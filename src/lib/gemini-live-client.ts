import { supabase } from './supabase';
import type { GeminiVoiceOption } from '../../shared/gemini-live';

export type GeminiLiveTokenResponse = {
  token: string;
  ws_url: string;
  expires_at: string | null;
  model: string;
  setup: Record<string, unknown>;
  thinking_level?: string;
  proactive_video?: boolean;
};

async function callGeminiLive<T>(body: Record<string, unknown>): Promise<T> {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  const { data: { session } } = await supabase.auth.getSession();
  if (!supabaseUrl || !anonKey || !session?.access_token) throw new Error('Your session expired. Please sign in again.');
  const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/functions/v1/gemini-live`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${session.access_token}`
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || `Gemini Live request failed (${response.status})`);
  return payload as T;
}

/** Single-use ephemeral token for a Gemini 4 Live agent session. */
export function requestGeminiAgentToken(agentId: string): Promise<GeminiLiveTokenResponse> {
  return callGeminiLive<GeminiLiveTokenResponse>({ action: 'agent_token', agent_id: agentId });
}

/** Single-use ephemeral token for one Gemini 4 Live Translate direction. */
export function requestGeminiTranslateToken(params: {
  providerKeyId?: string | null;
  targetLanguage: string;
  voice: string;
  echoTargetLanguage?: boolean;
}): Promise<GeminiLiveTokenResponse> {
  return callGeminiLive<GeminiLiveTokenResponse>({
    action: 'translate_token',
    provider_key_id: params.providerKeyId || undefined,
    target_language: params.targetLanguage,
    voice: params.voice,
    echo_target_language: Boolean(params.echoTargetLanguage)
  });
}

const voiceCache = new Map<string, Promise<GeminiVoiceOption[]>>();

/** Prebuilt Gemini voice catalogue for the caller's key (cached per key for the page lifetime). */
export function listGeminiVoices(providerKeyId?: string | null): Promise<GeminiVoiceOption[]> {
  const cacheKey = providerKeyId || 'latest';
  let pending = voiceCache.get(cacheKey);
  if (!pending) {
    pending = callGeminiLive<{ voices?: GeminiVoiceOption[] }>({ action: 'voices', provider_key_id: providerKeyId || undefined })
      .then((payload) => payload.voices || []);
    pending.catch(() => voiceCache.delete(cacheKey));
    voiceCache.set(cacheKey, pending);
  }
  return pending;
}
