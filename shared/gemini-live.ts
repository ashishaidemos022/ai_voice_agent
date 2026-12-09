// Shared helpers for Gemini 4 Live and Gemini 4 Live Translate (Gemini Live API, v1beta).
//   Docs: https://aistudio.google.com/docs/live-api
//         https://aistudio.google.com/docs/live-api/live-translate
// Wire field names match the BidiGenerateContent protocol as serialized by @google/genai.
// Kept free of browser/Deno globals so the UI, the edge function and node tests can share it.
// No enums or parameter properties: node runs this file with --experimental-strip-types.

export const GEMINI_LIVE_MODELS = {
  live: 'gemini-4-live',
  translate: 'gemini-4-live-translate'
} as const;

export const GEMINI_API_VERSION = 'v1beta';
export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com';
export const GEMINI_WS_BASE_URL = 'wss://generativelanguage.googleapis.com';

/** Mic audio is sent at the capture rate; the Live API resamples when needed. */
export const GEMINI_OUTPUT_SAMPLE_RATE = 24000;
export const GEMINI_TRANSLATE_INPUT_SAMPLE_RATE = 16000;
/** Live Translate recommends ~100 ms of audio per realtimeInput message. */
export const GEMINI_TRANSLATE_CHUNK_MS = 100;
/** The Live API accepts at most one video frame per second. */
export const GEMINI_VIDEO_FRAME_INTERVAL_MS = 1000;

/**
 * Camera capture per agent. 'high' is for reading small print (ID documents): 1280 px frames
 * at better JPEG quality, plus mediaResolution HIGH so Gemini keeps the detail. It costs more
 * image tokens per frame, so it is opt-in via voice_provider_config.video_quality.
 */
export const GEMINI_VIDEO_CAPTURE = {
  standard: { maxWidth: 640, jpegQuality: 0.7, idealWidth: 640, idealHeight: 480 },
  high: { maxWidth: 1280, jpegQuality: 0.85, idealWidth: 1920, idealHeight: 1080 }
} as const;
export type GeminiVideoQuality = keyof typeof GEMINI_VIDEO_CAPTURE;

export function normalizeGeminiVideoQuality(value: unknown): GeminiVideoQuality {
  return value === 'high' ? 'high' : 'standard';
}

export const GEMINI_THINKING_LEVELS = [
  { value: 'MINIMAL', label: 'Minimal · lowest latency (default)' },
  { value: 'LOW', label: 'Low · light reasoning' },
  { value: 'MEDIUM', label: 'Medium · balanced' },
  { value: 'HIGH', label: 'High · multi-step reasoning and tools' }
] as const;
export type GeminiThinkingLevel = typeof GEMINI_THINKING_LEVELS[number]['value'];

/**
 * The 30 long-standing Gemini prebuilt voices. Gemini 4 Live adds 2,000+ more presets; the
 * settings page loads the full catalogue from GET /v1beta/voices?type=prebuilt through the
 * gemini-live edge function and accepts any voice name, so this list is only the fallback.
 */
export const GEMINI_FALLBACK_VOICES = [
  { value: 'Puck', label: 'Puck', description: 'Upbeat · default' },
  { value: 'Zephyr', label: 'Zephyr', description: 'Bright' },
  { value: 'Charon', label: 'Charon', description: 'Informative' },
  { value: 'Kore', label: 'Kore', description: 'Firm' },
  { value: 'Fenrir', label: 'Fenrir', description: 'Excitable' },
  { value: 'Leda', label: 'Leda', description: 'Youthful' },
  { value: 'Orus', label: 'Orus', description: 'Firm' },
  { value: 'Aoede', label: 'Aoede', description: 'Breezy' },
  { value: 'Callirrhoe', label: 'Callirrhoe', description: 'Easy-going' },
  { value: 'Autonoe', label: 'Autonoe', description: 'Bright' },
  { value: 'Enceladus', label: 'Enceladus', description: 'Breathy' },
  { value: 'Iapetus', label: 'Iapetus', description: 'Clear' },
  { value: 'Umbriel', label: 'Umbriel', description: 'Easy-going' },
  { value: 'Algieba', label: 'Algieba', description: 'Smooth' },
  { value: 'Despina', label: 'Despina', description: 'Smooth' },
  { value: 'Erinome', label: 'Erinome', description: 'Clear' },
  { value: 'Algenib', label: 'Algenib', description: 'Gravelly' },
  { value: 'Rasalgethi', label: 'Rasalgethi', description: 'Informative' },
  { value: 'Laomedeia', label: 'Laomedeia', description: 'Upbeat' },
  { value: 'Achernar', label: 'Achernar', description: 'Soft' },
  { value: 'Alnilam', label: 'Alnilam', description: 'Firm' },
  { value: 'Schedar', label: 'Schedar', description: 'Even' },
  { value: 'Gacrux', label: 'Gacrux', description: 'Mature' },
  { value: 'Pulcherrima', label: 'Pulcherrima', description: 'Forward' },
  { value: 'Achird', label: 'Achird', description: 'Friendly' },
  { value: 'Zubenelgenubi', label: 'Zubenelgenubi', description: 'Casual' },
  { value: 'Vindemiatrix', label: 'Vindemiatrix', description: 'Gentle' },
  { value: 'Sadachbia', label: 'Sadachbia', description: 'Lively' },
  { value: 'Sadaltager', label: 'Sadaltager', description: 'Knowledgeable' },
  { value: 'Sulafat', label: 'Sulafat', description: 'Warm' }
] as const;
export const GEMINI_DEFAULT_VOICE = 'Puck';

export type GeminiVoiceOption = { value: string; label: string; description?: string };

/** Optional accent/locale for Gemini 4 Live speech output (speechConfig.languageCode). */
export const GEMINI_SPEECH_LANGUAGES = [
  { value: '', label: 'Automatic (follow the caller)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'en-IN', label: 'English (India)' },
  { value: 'hi-IN', label: 'Hindi (India)' },
  { value: 'id-ID', label: 'Indonesian' },
  { value: 'ko-KR', label: 'Korean' },
  { value: 'pt-BR', label: 'Portuguese (Brazil)' },
  { value: 'es-US', label: 'Spanish (US)' },
  { value: 'fr-FR', label: 'French' },
  { value: 'de-DE', label: 'German' },
  { value: 'ja-JP', label: 'Japanese' }
] as const;

/** Target languages documented for Gemini 4 Live Translate (BCP-47). The source is auto-detected. */
export const GEMINI_TRANSLATE_LANGUAGES = [
  { code: 'af', label: 'Afrikaans' }, { code: 'ak', label: 'Akan' }, { code: 'sq', label: 'Albanian' },
  { code: 'am', label: 'Amharic' }, { code: 'ar', label: 'Arabic' }, { code: 'hy', label: 'Armenian' },
  { code: 'az', label: 'Azerbaijani' }, { code: 'eu', label: 'Basque' }, { code: 'be', label: 'Belarusian' },
  { code: 'bn', label: 'Bengali' }, { code: 'bg', label: 'Bulgarian' }, { code: 'my', label: 'Burmese' },
  { code: 'ca', label: 'Catalan' }, { code: 'zh-Hans', label: 'Chinese (Simplified)' }, { code: 'zh-Hant', label: 'Chinese (Traditional)' },
  { code: 'hr', label: 'Croatian' }, { code: 'cs', label: 'Czech' }, { code: 'da', label: 'Danish' },
  { code: 'nl', label: 'Dutch' }, { code: 'en', label: 'English' }, { code: 'et', label: 'Estonian' },
  { code: 'fil', label: 'Filipino' }, { code: 'fi', label: 'Finnish' }, { code: 'fr', label: 'French' },
  { code: 'gl', label: 'Galician' }, { code: 'ka', label: 'Georgian' }, { code: 'de', label: 'German' },
  { code: 'el', label: 'Greek' }, { code: 'gu', label: 'Gujarati' }, { code: 'ha', label: 'Hausa' },
  { code: 'he', label: 'Hebrew' }, { code: 'hi', label: 'Hindi' }, { code: 'hu', label: 'Hungarian' },
  { code: 'is', label: 'Icelandic' }, { code: 'id', label: 'Indonesian' }, { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' }, { code: 'jv', label: 'Javanese' }, { code: 'kn', label: 'Kannada' },
  { code: 'kk', label: 'Kazakh' }, { code: 'km', label: 'Khmer' }, { code: 'rw', label: 'Kinyarwanda' },
  { code: 'ko', label: 'Korean' }, { code: 'lo', label: 'Lao' }, { code: 'lv', label: 'Latvian' },
  { code: 'lt', label: 'Lithuanian' }, { code: 'mk', label: 'Macedonian' }, { code: 'ms', label: 'Malay' },
  { code: 'ml', label: 'Malayalam' }, { code: 'mr', label: 'Marathi' }, { code: 'mn', label: 'Mongolian' },
  { code: 'ne', label: 'Nepali' }, { code: 'nb', label: 'Norwegian (Bokmål)' }, { code: 'fa', label: 'Persian' },
  { code: 'pl', label: 'Polish' }, { code: 'pt-BR', label: 'Portuguese (Brazil)' }, { code: 'pt-PT', label: 'Portuguese (Portugal)' },
  { code: 'pa', label: 'Punjabi' }, { code: 'ro', label: 'Romanian' }, { code: 'ru', label: 'Russian' },
  { code: 'sr', label: 'Serbian' }, { code: 'sd', label: 'Sindhi' }, { code: 'si', label: 'Sinhala' },
  { code: 'sk', label: 'Slovak' }, { code: 'sl', label: 'Slovenian' }, { code: 'es', label: 'Spanish' },
  { code: 'su', label: 'Sundanese' }, { code: 'sw', label: 'Swahili' }, { code: 'sv', label: 'Swedish' },
  { code: 'ta', label: 'Tamil' }, { code: 'te', label: 'Telugu' }, { code: 'th', label: 'Thai' },
  { code: 'tr', label: 'Turkish' }, { code: 'uk', label: 'Ukrainian' }, { code: 'ur', label: 'Urdu' },
  { code: 'uz', label: 'Uzbek' }, { code: 'vi', label: 'Vietnamese' }, { code: 'zu', label: 'Zulu' }
] as const;

export function geminiTranslateLanguageLabel(code: string): string {
  return GEMINI_TRANSLATE_LANGUAGES.find((language) => language.code === code)?.label ?? code;
}

const VOICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

export function normalizeGeminiVoice(value: unknown): string {
  const voice = `${value ?? ''}`.trim();
  return VOICE_NAME_PATTERN.test(voice) ? voice : GEMINI_DEFAULT_VOICE;
}

export function normalizeGeminiThinkingLevel(value: unknown): GeminiThinkingLevel {
  const level = `${value ?? ''}`.trim().toUpperCase();
  return (GEMINI_THINKING_LEVELS.find((entry) => entry.value === level)?.value) ?? 'MINIMAL';
}

export function isGeminiLiveModel(model: unknown): boolean {
  return typeof model === 'string' && model.startsWith('gemini-');
}

/** Provider-specific settings stored in va_agent_configs.voice_provider_config. */
export type GeminiLiveProviderConfig = {
  thinking_level?: string;
  speech_language?: string;
  proactive_video?: boolean;
  /** 'high' sends sharper camera frames for reading documents; see GEMINI_VIDEO_CAPTURE. */
  video_quality?: string;
  /** Speak a greeting as soon as the call connects instead of waiting for the caller. */
  greet_on_connect?: boolean;
};

export type GeminiToolSchema = {
  name: string;
  description?: string;
  parameters?: unknown;
};

export type GeminiLiveAgentInput = {
  instructions?: string | null;
  /** 'guardrail' adds the same knowledge-base refusal rule the OpenAI realtime path uses. */
  ragMode?: string | null;
  voice?: string | null;
  providerConfig?: GeminiLiveProviderConfig | null;
  /** Silence before the model's turn ends; maps to automaticActivityDetection.silenceDurationMs. */
  silenceDurationMs?: number | null;
  prefixPaddingMs?: number | null;
  vadEnabled?: boolean;
};

type Json = Record<string, unknown>;

export const GEMINI_RAG_GUARDRAIL_INSTRUCTION = 'If relevant knowledge from the approved knowledge base is unavailable, respond with "I do not have enough knowledge to answer that yet."';

/** The agent's system instruction, with the knowledge guardrail when the agent uses it. */
export function geminiSystemInstruction(instructions: string | null | undefined, ragMode?: string | null): string {
  const base = `${instructions ?? ''}`.trim();
  if (ragMode !== 'guardrail') return base;
  return base ? `${base}\n\n${GEMINI_RAG_GUARDRAIL_INSTRUCTION}` : GEMINI_RAG_GUARDRAIL_INSTRUCTION;
}

/**
 * The part of the Gemini 4 Live setup that the server locks into the ephemeral token:
 * model, voice, thinking level, instructions, transcription and proactivity. The browser adds
 * tools and the session-resumption handle on top of it.
 */
export function buildGeminiLiveLockedSetup(input: GeminiLiveAgentInput): Json {
  const config = input.providerConfig || {};
  const thinkingLevel = normalizeGeminiThinkingLevel(config.thinking_level);
  const speechLanguage = `${config.speech_language ?? ''}`.trim();
  const speechConfig: Json = {
    voiceConfig: { prebuiltVoiceConfig: { voiceName: normalizeGeminiVoice(input.voice) } }
  };
  if (speechLanguage && /^[a-z]{2,3}-[A-Z]{2}$/.test(speechLanguage)) speechConfig.languageCode = speechLanguage;
  const generationConfig: Json = { responseModalities: ['AUDIO'], speechConfig };
  // MINIMAL is the model default; omitting it keeps the request valid on every 4 Live variant.
  if (thinkingLevel !== 'MINIMAL') generationConfig.thinkingConfig = { thinkingLevel };
  // Verified accepted by gemini-4-live; keeps small print in camera frames legible.
  if (normalizeGeminiVideoQuality(config.video_quality) === 'high') generationConfig.mediaResolution = 'MEDIA_RESOLUTION_HIGH';
  const setup: Json = {
    model: `models/${GEMINI_LIVE_MODELS.live}`,
    generationConfig,
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // Sliding-window compression lifts the 15 min audio / 2 min audio+video session caps.
    contextWindowCompression: { slidingWindow: {} }
  };
  const instructions = geminiSystemInstruction(input.instructions, input.ragMode);
  if (instructions) setup.systemInstruction = { parts: [{ text: instructions }] };
  // Proactive audio is permanently on for Gemini 4 Live (setting it false is an error), so it is
  // only sent alongside proactive video, which requires it.
  if (config.proactive_video) setup.proactivity = { proactiveAudio: true, proactiveVideo: true };
  const detection: Json = {};
  if (input.vadEnabled === false) detection.disabled = true;
  if (Number.isFinite(input.silenceDurationMs) && (input.silenceDurationMs as number) > 0) detection.silenceDurationMs = Math.round(input.silenceDurationMs as number);
  if (Number.isFinite(input.prefixPaddingMs) && (input.prefixPaddingMs as number) >= 0) detection.prefixPaddingMs = Math.round(input.prefixPaddingMs as number);
  if (Object.keys(detection).length) setup.realtimeInputConfig = { automaticActivityDetection: detection };
  return setup;
}

/** Tool declarations: BLOCKING at MINIMAL thinking, NON_BLOCKING (asynchronous) above it, as the docs require. */
export function buildGeminiFunctionDeclarations(tools: GeminiToolSchema[], thinkingLevel: unknown): Json[] {
  const behavior = normalizeGeminiThinkingLevel(thinkingLevel) === 'MINIMAL' ? 'BLOCKING' : 'NON_BLOCKING';
  return tools
    .filter((tool) => tool && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description || tool.name,
      parametersJsonSchema: tool.parameters && typeof tool.parameters === 'object'
        ? tool.parameters
        : { type: 'object', properties: {} },
      behavior
    }));
}

/**
 * The setup message the browser sends first: locked setup + tools, and (for resumable agent
 * sessions) sessionResumption with the latest handle so the server issues resumption updates.
 */
export function buildGeminiSetupMessage(lockedSetup: Json, options: { functionDeclarations?: Json[]; resumable?: boolean; resumptionHandle?: string | null } = {}): string {
  const setup: Json = { ...lockedSetup };
  if (options.functionDeclarations?.length) setup.tools = [{ functionDeclarations: options.functionDeclarations }];
  if (options.resumable) setup.sessionResumption = options.resumptionHandle ? { handle: options.resumptionHandle } : {};
  return JSON.stringify({ setup });
}

export type GeminiTranslateInput = {
  targetLanguage: string;
  voice?: string | null;
  echoTargetLanguage?: boolean;
};

export function normalizeGeminiTranslateInput(input: Partial<GeminiTranslateInput>): Required<GeminiTranslateInput> {
  const target = `${input.targetLanguage ?? ''}`.trim();
  if (!LANGUAGE_CODE_PATTERN.test(target)) throw new Error('target language must be a code such as "es" or "pt-BR"');
  if (!GEMINI_TRANSLATE_LANGUAGES.some((language) => language.code === target)) {
    throw new Error(`Gemini 4 Live Translate does not support target language "${target}"`);
  }
  return {
    targetLanguage: target,
    voice: normalizeGeminiVoice(input.voice),
    echoTargetLanguage: Boolean(input.echoTargetLanguage)
  };
}

/** Gemini 4 Live Translate setup. Translate is audio-only: no tools, thinking or text input. */
export function buildGeminiTranslateSetup(input: Partial<GeminiTranslateInput>): Json {
  const normalized = normalizeGeminiTranslateInput(input);
  return {
    model: `models/${GEMINI_LIVE_MODELS.translate}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: normalized.voice } } },
      translationConfig: {
        targetLanguageCode: normalized.targetLanguage,
        echoTargetLanguage: normalized.echoTargetLanguage
      }
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {}
  };
}

/** FieldMask paths for every field in the setup, two levels deep, as @google/genai computes them. */
export function geminiSetupFieldMask(setup: Json): string {
  const fields: string[] = [];
  for (const [key, value] of Object.entries(setup)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0) {
      fields.push(...Object.keys(value).map((child) => `${key}.${child}`));
    } else {
      fields.push(key);
    }
  }
  return fields.join(',');
}

/**
 * REST body for POST /v1beta/auth_tokens. The token is single use (one WebSocket), must be
 * used within newSessionMinutes, and locks every field in lockedSetup so a leaked token can
 * only open the session the server approved.
 */
export function buildGeminiAuthTokenRequest(lockedSetup: Json, now = Date.now(), options: { expireMinutes?: number; newSessionMinutes?: number } = {}): Json {
  const expireMinutes = options.expireMinutes ?? 30;
  const newSessionMinutes = options.newSessionMinutes ?? 2;
  return {
    uses: 1,
    expireTime: new Date(now + expireMinutes * 60_000).toISOString(),
    newSessionExpireTime: new Date(now + newSessionMinutes * 60_000).toISOString(),
    bidiGenerateContentSetup: lockedSetup,
    fieldMask: geminiSetupFieldMask(lockedSetup)
  };
}

/** WebSocket URL for a browser holding an ephemeral token (auth_tokens/...). */
export function geminiConstrainedWsUrl(token: string, base = GEMINI_WS_BASE_URL, apiVersion = GEMINI_API_VERSION): string {
  return `${base}/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`;
}

/** Extracts {value,label,description} voices from GET /v1beta/voices, tolerating shape changes. */
export function parseGeminiVoiceCatalog(payload: unknown): GeminiVoiceOption[] {
  const root = payload && typeof payload === 'object' ? payload as Json : {};
  const list = Array.isArray(root.voices) ? root.voices : Array.isArray(payload) ? payload : [];
  const seen = new Set<string>();
  const voices: GeminiVoiceOption[] = [];
  for (const entry of list as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Json;
    const raw = [item.voiceName, item.voice_name, item.displayName, item.name]
      .find((value) => typeof value === 'string' && value.trim()) as string | undefined;
    if (!raw) continue;
    const value = raw.replace(/^voices\//, '').trim();
    if (!VOICE_NAME_PATTERN.test(value) || seen.has(value)) continue;
    seen.add(value);
    const labels = [item.description, item.languageCode, item.gender, item.style]
      .filter((part) => typeof part === 'string' && part.trim()) as string[];
    voices.push({
      value,
      label: typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim() : value,
      description: labels.join(' · ') || undefined
    });
  }
  return voices;
}

// ---- Server → client messages ----------------------------------------------------------

export type GeminiFunctionCall = { id: string; name: string; args: Record<string, unknown> };

/** A server message flattened into the events the adapters act on, in protocol order. */
export type GeminiServerEvent =
  | { type: 'setup_complete' }
  | { type: 'audio'; data: string; sampleRate: number }
  | { type: 'text'; text: string }
  | { type: 'input_transcript'; text: string }
  | { type: 'input_transcript_interim'; text: string }
  | { type: 'output_transcript'; text: string }
  | { type: 'interrupted' }
  | { type: 'activity_start' }
  | { type: 'activity_end' }
  | { type: 'generation_complete' }
  | { type: 'turn_complete' }
  | { type: 'interaction_status'; status: string }
  | { type: 'tool_call'; calls: GeminiFunctionCall[] }
  | { type: 'tool_call_cancellation'; ids: string[] }
  | { type: 'go_away'; timeLeftMs: number | null }
  | { type: 'resumption_update'; handle: string | null; resumable: boolean }
  | { type: 'usage'; usage: Json }
  | { type: 'error'; message: string };

function sampleRateFromMime(mimeType: unknown): number {
  const match = /rate=(\d+)/.exec(`${mimeType ?? ''}`);
  return match ? Number(match[1]) : GEMINI_OUTPUT_SAMPLE_RATE;
}

/** "1.5s" / "30s" protobuf Duration → milliseconds. */
export function parseGeminiDuration(value: unknown): number | null {
  const match = /^(\d+(?:\.\d+)?)s$/.exec(`${value ?? ''}`.trim());
  return match ? Math.round(Number(match[1]) * 1000) : null;
}

export function parseGeminiServerMessage(raw: string): GeminiServerEvent[] {
  let message: Json;
  try {
    message = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!message || typeof message !== 'object') return [];
  const events: GeminiServerEvent[] = [];
  if (message.setupComplete) events.push({ type: 'setup_complete' });
  // Server VAD edges; only some API surfaces send them, so consumers must not depend on them.
  const activity = message.voiceActivity as Json | undefined;
  if (activity?.voiceActivityType === 'ACTIVITY_START') events.push({ type: 'activity_start' });
  if (activity?.voiceActivityType === 'ACTIVITY_END') events.push({ type: 'activity_end' });
  // usageMetadata arrives in the same message as turnComplete/interactionStatus IDLE (verified
  // live), so it must be seen before the events that close the response it belongs to.
  if (message.usageMetadata && typeof message.usageMetadata === 'object') events.push({ type: 'usage', usage: message.usageMetadata as Json });
  const content = message.serverContent as Json | undefined;
  if (content && typeof content === 'object') {
    const transcription = (value: unknown) => {
      const text = value && typeof value === 'object' ? (value as Json).text : null;
      return typeof text === 'string' && text ? text : null;
    };
    const interim = transcription(content.interimInputTranscription);
    if (interim) events.push({ type: 'input_transcript_interim', text: interim });
    const input = transcription(content.inputTranscription);
    if (input) events.push({ type: 'input_transcript', text: input });
    if (content.interrupted) events.push({ type: 'interrupted' });
    const turn = content.modelTurn as Json | undefined;
    if (turn && Array.isArray(turn.parts)) {
      for (const part of turn.parts as Json[]) {
        if (!part || typeof part !== 'object' || part.thought) continue;
        const inline = part.inlineData as Json | undefined;
        if (inline && typeof inline.data === 'string' && `${inline.mimeType ?? ''}`.startsWith('audio/')) {
          events.push({ type: 'audio', data: inline.data, sampleRate: sampleRateFromMime(inline.mimeType) });
        } else if (typeof part.text === 'string' && part.text) {
          events.push({ type: 'text', text: part.text });
        }
      }
    }
    const output = transcription(content.outputTranscription);
    if (output) events.push({ type: 'output_transcript', text: output });
    if (content.generationComplete) events.push({ type: 'generation_complete' });
    // Status before turnComplete: with thinking, a turn can end while the interaction (async
    // tool work) is still IN_PROGRESS, and consumers decide on turnComplete using the status.
    if (typeof content.interactionStatus === 'string') events.push({ type: 'interaction_status', status: content.interactionStatus });
    if (content.turnComplete) events.push({ type: 'turn_complete' });
  }
  const toolCall = message.toolCall as Json | undefined;
  if (toolCall && Array.isArray(toolCall.functionCalls)) {
    const calls = (toolCall.functionCalls as Json[])
      .filter((call) => call && typeof call.name === 'string')
      .map((call) => ({
        id: typeof call.id === 'string' && call.id ? call.id : `${call.name}-${Math.random().toString(36).slice(2)}`,
        name: call.name as string,
        args: call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {}
      }));
    if (calls.length) events.push({ type: 'tool_call', calls });
  }
  const cancellation = message.toolCallCancellation as Json | undefined;
  if (cancellation && Array.isArray(cancellation.ids)) {
    events.push({ type: 'tool_call_cancellation', ids: (cancellation.ids as unknown[]).filter((id): id is string => typeof id === 'string') });
  }
  const goAway = message.goAway as Json | undefined;
  if (goAway) events.push({ type: 'go_away', timeLeftMs: parseGeminiDuration(goAway.timeLeft) });
  const resumption = message.sessionResumptionUpdate as Json | undefined;
  if (resumption) {
    events.push({
      type: 'resumption_update',
      handle: typeof resumption.newHandle === 'string' && resumption.newHandle ? resumption.newHandle : null,
      resumable: Boolean(resumption.resumable)
    });
  }
  const error = message.error as Json | undefined;
  if (error && typeof error === 'object') events.push({ type: 'error', message: `${error.message ?? error.status ?? 'Gemini Live error'}` });
  return events;
}

/** Close codes/reasons from the Live API are user-meaningful (e.g. 1007 invalid setup, 1008 policy). */
export function describeGeminiClose(code: number, reason: string): string {
  const detail = reason ? `: ${reason}` : '';
  if (code === 1008) return `Gemini rejected the session (policy${detail || ': check the API key, model access and token'})`;
  if (code === 1007) return `Gemini rejected the session setup${detail}`;
  if (code === 1011) return `Gemini Live internal error${detail}`;
  return `Gemini Live connection closed (${code}${detail})`;
}

// ---- Client → server messages ----------------------------------------------------------

export function geminiAudioMessage(base64Pcm: string, sampleRate: number): string {
  return JSON.stringify({ realtimeInput: { audio: { data: base64Pcm, mimeType: `audio/pcm;rate=${sampleRate}` } } });
}

export function geminiVideoMessage(base64Jpeg: string): string {
  return JSON.stringify({ realtimeInput: { video: { data: base64Jpeg, mimeType: 'image/jpeg' } } });
}

export function geminiAudioStreamEndMessage(): string {
  return JSON.stringify({ realtimeInput: { audioStreamEnd: true } });
}

/** Sent once on a fresh connect when greet_on_connect is set; the model answers with its greeting. */
export const GEMINI_GREETING_CUE = '(The call has just connected and the caller is listening. Greet them now, warmly and briefly, as your instructions describe.)';

export function geminiTextMessage(text: string): string {
  return JSON.stringify({ realtimeInput: { text } });
}

/** Mid-session instruction update (BidiGenerateContentContextUpdate). */
export function geminiContextUpdateMessage(systemInstruction: string): string {
  return JSON.stringify({ contextUpdate: { systemInstruction: { parts: [{ text: systemInstruction }] } } });
}

export function geminiToolResponseMessage(id: string, name: string, output: unknown, scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT'): string {
  let response: Json;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    response = { ...(output as Json) };
  } else if (typeof output === 'string') {
    try {
      const parsed = JSON.parse(output);
      response = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: parsed };
    } catch {
      response = { result: output };
    }
  } else {
    response = { result: output ?? null };
  }
  // scheduling is a FunctionResponse field (sibling of response). Gemini 4 Live rejects it at
  // setup-time validation, so the adapter never passes it; kept for other Live models.
  return JSON.stringify({ toolResponse: { functionResponses: [scheduling ? { id, name, response, scheduling } : { id, name, response }] } });
}

// ---- Pricing (paid tier, USD per 1M tokens) -------------------------------------------------
// Gemini 4 Live bills per token, by modality. Rates as listed for gemini-4-live on the Gemini API
// pricing page (checked via its published rate sheet on 2026-12-07); thinking tokens bill as text
// output. Update here if Google changes them.
export const GEMINI_LIVE_PRICING_EFFECTIVE_DATE = '2026-12-07';
export const GEMINI_LIVE_PRICING = {
  textInputPer1M: 0.75,
  audioInputPer1M: 3.0,
  imageInputPer1M: 1.0,
  textOutputPer1M: 4.5,
  audioOutputPer1M: 12.0
} as const;

/** The app's provider-neutral usage shape (OpenAI Realtime style), with Gemini's image tokens. */
export type GeminiNormalizedUsage = {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_token_details: { text_tokens: number; audio_tokens: number; image_tokens: number };
  output_token_details: { text_tokens: number; audio_tokens: number; reasoning_tokens: number };
};

type ModalityCount = { modality?: string; tokenCount?: number };
const tokens = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

function splitByModality(total: number, details: unknown) {
  let audio = 0;
  let image = 0;
  let text = 0;
  for (const entry of Array.isArray(details) ? (details as ModalityCount[]) : []) {
    const count = tokens(entry?.tokenCount);
    const modality = `${entry?.modality || ''}`.toUpperCase();
    if (modality === 'AUDIO') audio += count;
    else if (modality === 'IMAGE' || modality === 'VIDEO') image += count;
    else text += count;
  }
  // Counts the breakdown leaves out (e.g. the system instruction) bill as text.
  text += Math.max(0, total - audio - image - text);
  return { audio, image, text };
}

/**
 * Converts one Live API usageMetadata message (per model turn, verified against the live API)
 * into the app's usage shape. Thinking tokens count as text output; tool-use prompt tokens as
 * text input.
 */
export function normalizeGeminiUsage(meta: unknown): GeminiNormalizedUsage | null {
  if (!meta || typeof meta !== 'object') return null;
  const usage = meta as Record<string, unknown>;
  const prompt = tokens(usage.promptTokenCount);
  const response = tokens(usage.responseTokenCount ?? usage.candidatesTokenCount);
  const thoughts = tokens(usage.thoughtsTokenCount);
  const toolPrompt = tokens(usage.toolUsePromptTokenCount);
  const input = splitByModality(prompt, usage.promptTokensDetails);
  const output = splitByModality(response, usage.responseTokensDetails ?? usage.candidatesTokensDetails);
  const inputTokens = prompt + toolPrompt;
  const outputTokens = response + thoughts;
  if (!inputTokens && !outputTokens) return null;
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: tokens(usage.totalTokenCount) || inputTokens + outputTokens,
    input_token_details: { text_tokens: input.text + toolPrompt, audio_tokens: input.audio, image_tokens: input.image },
    output_token_details: { text_tokens: output.text + output.image + thoughts, audio_tokens: output.audio, reasoning_tokens: thoughts }
  };
}

export function addGeminiUsage(a: GeminiNormalizedUsage | null, b: GeminiNormalizedUsage | null): GeminiNormalizedUsage | null {
  if (!a) return b;
  if (!b) return a;
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    input_token_details: {
      text_tokens: a.input_token_details.text_tokens + b.input_token_details.text_tokens,
      audio_tokens: a.input_token_details.audio_tokens + b.input_token_details.audio_tokens,
      image_tokens: a.input_token_details.image_tokens + b.input_token_details.image_tokens
    },
    output_token_details: {
      text_tokens: a.output_token_details.text_tokens + b.output_token_details.text_tokens,
      audio_tokens: a.output_token_details.audio_tokens + b.output_token_details.audio_tokens,
      reasoning_tokens: a.output_token_details.reasoning_tokens + b.output_token_details.reasoning_tokens
    }
  };
}

/** Estimated USD cost of a normalized Gemini 4 Live usage record. */
export function estimateGeminiLiveCost(usage: Partial<GeminiNormalizedUsage> | null | undefined): number | null {
  if (!usage) return null;
  const input = usage.input_token_details;
  const output = usage.output_token_details;
  // Without a modality split, price conservatively as audio (the dominant, dearer modality).
  const inputText = input ? tokens(input.text_tokens) : 0;
  const inputAudio = input ? tokens(input.audio_tokens) : tokens(usage.input_tokens);
  const inputImage = input ? tokens(input.image_tokens) : 0;
  const outputText = output ? tokens(output.text_tokens) : 0;
  const outputAudio = output ? tokens(output.audio_tokens) : tokens(usage.output_tokens);
  const p = GEMINI_LIVE_PRICING;
  return (
    inputText * p.textInputPer1M +
    inputAudio * p.audioInputPer1M +
    inputImage * p.imageInputPer1M +
    outputText * p.textOutputPer1M +
    outputAudio * p.audioOutputPer1M
  ) / 1_000_000;
}
