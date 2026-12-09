// Gemini Live broker: Gemini 4 Live (voice agents) and Gemini 4 Live Translate.
//
// The browser talks to the Gemini Live API directly over WebSocket using a single-use
// ephemeral token (auth_tokens/...) minted here with the user's stored Google AI key. The key
// never leaves this function; each token locks the model, voice, instructions and translation
// target the server approved (fieldMask), expires within minutes and opens one session.
//
//   action "agent_token"     { agent_id }                           → token for gemini-4-live
//   action "translate_token" { target_language, voice, echo, provider_key_id? } → token for gemini-4-live-translate
//   action "voices"          { provider_key_id? }                   → prebuilt voice catalogue
//
// All actions require the caller's Supabase JWT, and the agent and key must belong to the caller.
import { createClient } from 'npm:@supabase/supabase-js@2.112.2';
import {
  buildGeminiAuthTokenRequest,
  buildGeminiLiveLockedSetup,
  buildGeminiTranslateSetup,
  GEMINI_API_BASE_URL,
  GEMINI_API_VERSION,
  GEMINI_LIVE_MODELS,
  geminiConstrainedWsUrl,
  normalizeGeminiThinkingLevel,
  parseGeminiVoiceCatalog
} from '../../../shared/gemini-live.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey'
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const API_BASE_URL = (Deno.env.get('GEMINI_API_BASE_URL') || GEMINI_API_BASE_URL).replace(/\/$/, '');
const API_VERSION = Deno.env.get('GEMINI_LIVE_API_VERSION') || GEMINI_API_VERSION;
const WS_BASE_URL = (Deno.env.get('GEMINI_WS_BASE_URL') || API_BASE_URL.replace(/^http/, 'ws')).replace(/\/$/, '');

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Supabase service role credentials are missing');
}

const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

async function requireUser(req: Request): Promise<string> {
  const accessToken = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!accessToken) throw new HttpError(401, 'Missing Authorization header');
  const { data: { user }, error } = await adminClient.auth.getUser(accessToken);
  if (error || !user) throw new HttpError(401, 'Unauthorized');
  const { data: vaUser } = await adminClient
    .from('va_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!vaUser?.id) throw new HttpError(403, 'User profile not found');
  return vaUser.id as string;
}

/** Resolves a Google AI key owned by the caller: the requested one, else the newest. */
async function resolveGoogleKey(userId: string, providerKeyId?: string | null): Promise<string> {
  const query = adminClient
    .from('va_provider_keys')
    .select('id, user_id, provider, encrypted_key')
    .eq('user_id', userId)
    .eq('provider', 'google');
  const { data, error } = providerKeyId
    ? await query.eq('id', providerKeyId).limit(1)
    : await query.order('created_at', { ascending: false }).limit(1);
  if (error) throw new HttpError(500, 'Unable to load Google AI key');
  const row = data?.[0];
  if (!row) throw new HttpError(404, 'Add a Google AI (Gemini) API key in the agent settings first');
  let apiKey = '';
  try {
    apiKey = atob(row.encrypted_key || '').trim();
  } catch {
    // handled below
  }
  if (!apiKey) throw new HttpError(500, 'Stored Google AI key is invalid');
  return apiKey;
}

async function mintToken(apiKey: string, lockedSetup: Record<string, unknown>) {
  const response = await fetch(`${API_BASE_URL}/${API_VERSION}/auth_tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(buildGeminiAuthTokenRequest(lockedSetup))
  });
  const text = await response.text();
  let payload: Record<string, any> = {};
  try {
    payload = JSON.parse(text);
  } catch {
    // non-JSON error body
  }
  if (!response.ok) {
    const message = payload?.error?.message || text.slice(0, 300) || `HTTP ${response.status}`;
    // Pass Google's status through so the UI can explain 400 (bad setup) vs 401/403 (key).
    throw new HttpError(response.status >= 400 && response.status < 500 ? response.status : 502, `Gemini token request failed: ${message}`);
  }
  if (typeof payload?.name !== 'string' || !payload.name) throw new HttpError(502, 'Gemini did not return an ephemeral token');
  return {
    token: payload.name as string,
    expires_at: typeof payload.expireTime === 'string' ? payload.expireTime : null,
    ws_url: geminiConstrainedWsUrl(payload.name, WS_BASE_URL, API_VERSION)
  };
}

async function handleAgentToken(userId: string, body: Record<string, any>) {
  const agentId = `${body.agent_id || ''}`.trim();
  if (!agentId) throw new HttpError(400, 'agent_id is required');
  const { data: agent, error } = await adminClient
    .from('va_agent_configs')
    .select('id,user_id,instructions,voice,voice_provider,voice_provider_key_id,voice_provider_config,turn_detection_enabled,turn_detection_config,rag_mode')
    .eq('id', agentId)
    .maybeSingle();
  if (error) throw new HttpError(500, 'Unable to load agent');
  if (!agent || agent.user_id !== userId) throw new HttpError(404, 'Agent not found');
  if (agent.voice_provider !== 'gemini_live') throw new HttpError(409, 'This agent does not use Gemini Live');
  const apiKey = await resolveGoogleKey(userId, agent.voice_provider_key_id);
  const turn = (agent.turn_detection_config || {}) as Record<string, any>;
  const providerConfig = (agent.voice_provider_config || {}) as Record<string, any>;
  const setup = buildGeminiLiveLockedSetup({
    instructions: agent.instructions,
    ragMode: agent.rag_mode,
    voice: agent.voice,
    providerConfig,
    vadEnabled: agent.turn_detection_enabled !== false,
    silenceDurationMs: Number(turn.silence_duration_ms),
    prefixPaddingMs: Number(turn.prefix_padding_ms)
  });
  const minted = await mintToken(apiKey, setup);
  return jsonResponse({
    ...minted,
    model: GEMINI_LIVE_MODELS.live,
    setup,
    thinking_level: normalizeGeminiThinkingLevel(providerConfig.thinking_level),
    proactive_video: Boolean(providerConfig.proactive_video)
  });
}

async function handleTranslateToken(userId: string, body: Record<string, any>) {
  let setup: Record<string, unknown>;
  try {
    setup = buildGeminiTranslateSetup({
      targetLanguage: body.target_language,
      voice: body.voice,
      echoTargetLanguage: body.echo_target_language === true
    });
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'Invalid translation settings');
  }
  const apiKey = await resolveGoogleKey(userId, body.provider_key_id || null);
  const minted = await mintToken(apiKey, setup);
  return jsonResponse({ ...minted, model: GEMINI_LIVE_MODELS.translate, setup });
}

async function handleVoices(userId: string, body: Record<string, any>) {
  const apiKey = await resolveGoogleKey(userId, body.provider_key_id || null);
  const response = await fetch(`${API_BASE_URL}/${API_VERSION}/voices?type=prebuilt&pageSize=1000`, {
    headers: { 'x-goog-api-key': apiKey }
  });
  if (!response.ok) {
    const text = await response.text();
    throw new HttpError(response.status >= 400 && response.status < 500 ? response.status : 502, `Gemini voices request failed: ${text.slice(0, 300)}`);
  }
  return jsonResponse({ voices: parseGeminiVoiceCatalog(await response.json()) });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const userId = await requireUser(req);
    if (body?.action === 'agent_token') return await handleAgentToken(userId, body);
    if (body?.action === 'translate_token') return await handleTranslateToken(userId, body);
    if (body?.action === 'voices') return await handleVoices(userId, body);
    return jsonResponse({ error: 'Unsupported action' }, 400);
  } catch (error) {
    if (error instanceof HttpError) return jsonResponse({ error: error.message }, error.status);
    console.error('[gemini-live]', error instanceof Error ? error.message : error);
    return jsonResponse({ error: 'Unexpected error' }, 500);
  }
});
