import { normalizeGPTLiveModel, OPENAI_MODELS, supportsGPTLiveVideo } from './openai-models.ts';

/** The original GPT-Live 1 voice set. */
export const GPT_LIVE_VOICES = [
  'quartz',
  'ripple',
  'vesper',
  'willow',
  'stone',
  'gleam',
  'meridian',
  'bossa',
  'tempo',
  'beacon',
  'delta',
  'cinder'
] as const;

/**
 * The GPT-Live 1.2 voice table (developers.openai.com live-conversations guide, Dec 2026), plus the
 * documented default `marin`. The docs do not say which of these also work on gpt-live-1, so
 * gpt-live-1 agents keep the original 12.
 */
export const GPT_LIVE_1_2_VOICES = [
  ...GPT_LIVE_VOICES,
  'marin',
  'yomna', 'nader',
  'pearl', 'halo', 'aabha',
  'calandria', 'compas', 'hornero', 'luciernaga', 'destello', 'senda', 'lino',
  'nuri', 'juni', 'flitz',
  'brise', 'sillage',
  'nira',
  'harema', 'shida',
  'noeul', 'sandeul',
  'bailin', 'tanyang',
  'yaz', 'orkun'
] as const;

export const GPT_LIVE_SPEECH_EAGERNESS = ['low', 'medium', 'high'] as const;
export type GPTLiveSpeechEagerness = (typeof GPT_LIVE_SPEECH_EAGERNESS)[number];

export function gptLiveVoicesFor(model?: string | null): readonly string[] {
  return supportsGPTLiveVideo(model) ? GPT_LIVE_1_2_VOICES : GPT_LIVE_VOICES;
}

export function sanitizeGPTLiveVoice(voice?: string | null, model?: string | null): string {
  const candidate = voice?.trim().toLowerCase();
  return candidate && gptLiveVoicesFor(model).includes(candidate) ? candidate : 'quartz';
}

/** Returns a valid speech_eagerness, or undefined to leave OpenAI's default (medium). */
export function sanitizeSpeechEagerness(value?: unknown): GPTLiveSpeechEagerness | undefined {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return GPT_LIVE_SPEECH_EAGERNESS.includes(candidate as GPTLiveSpeechEagerness)
    ? candidate as GPTLiveSpeechEagerness
    : undefined;
}

const VIDEO_INSTRUCTIONS =
  'Video: the caller can share their camera or their screen with you during the call. You will be told when sharing starts and stops. Only describe what you can actually see; if the picture is unclear, too small or blurry, ask them to move closer, hold still or improve the lighting instead of guessing. Brief movements and small text can be missed.';

export function gptLiveSession(config: {
  model?: string | null;
  instructions?: string | null;
  conversationInstructions?: string | null;
  voice?: string | null;
  backendModel?: string | null;
  speechEagerness?: unknown;
  tools?: Array<{
    type: 'function';
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  }>;
} = {}) {
  const model = normalizeGPTLiveModel(config.model);
  const videoCapable = supportsGPTLiveVideo(model);
  const backendInstructions = config.instructions?.trim() ||
    'Help the user complete their request. Return concise, grounded results suitable for a spoken conversation.';
  const personaInstructions = config.conversationInstructions?.trim();
  const toolCapabilities = (config.tools || [])
    .map((tool) => `- ${tool.name}: ${tool.description?.trim() || 'Use this backend capability when relevant.'}`)
    .join('\n');
  const conversationInstructions = [
    personaInstructions && personaInstructions !== backendInstructions ? personaInstructions : null,
    `Agent instructions (authoritative):\n${backendInstructions}`,
    `Delegation policy:\nBackend tools:\n${toolCapabilities || '- Careful reasoning and tasks governed by the agent instructions.'}\n\nDelegate before answering when a request needs a backend tool, application data, an action, or careful reasoning. Do not guess while waiting for the backend. For simple conversation, answer directly while following the authoritative agent instructions.`,
    videoCapable ? VIDEO_INSTRUCTIONS : null
  ].filter(Boolean).join('\n\n');
  // speech_eagerness is a GPT-Live 1.2 startup field; it cannot be changed mid-session.
  const speechEagerness = videoCapable ? sanitizeSpeechEagerness(config.speechEagerness) : undefined;

  return {
    model,
    instructions: conversationInstructions,
    ...(speechEagerness ? { speech_eagerness: speechEagerness } : {}),
    audio: {
      output: { voice: sanitizeGPTLiveVoice(config.voice, model) }
    },
    delegation: {
      type: 'responses',
      responses: {
        model: config.backendModel?.trim() || OPENAI_MODELS.chat.default,
        instructions: backendInstructions,
        tools: config.tools || [],
        tool_choice: 'auto',
        parallel_tool_calls: true
      }
    }
  };
}
