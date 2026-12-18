import { useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  Copy,
  Maximize2,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UploadCloud,
  Trash2,
  Wand2,
  Workflow,
  X
} from 'lucide-react';
import { RealtimeConfig } from '../../types/voice-agent';
import {
  AgentConfigPreset,
  configPresetToRealtimeConfig,
  deleteConfigPreset,
  getAllConfigPresets,
  realtimeConfigToPreset,
  saveConfigPreset,
  updateConfigPreset
} from '../../lib/config-service';
import { inviteUserByEmail } from '../../lib/invite-service';
import { supabase } from '../../lib/supabase';
import { RightPanel } from '../layout/RightPanel';
import { Button } from '../ui/Button';
import { Card, CardHeader } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { ToolSelectionPanel } from '../settings/ToolSelectionPanel';
import { isGPTLiveModel, OPENAI_MODELS, supportsGPTLiveVideo } from '../../../shared/openai-models';
import { ELEVENLABS_REALTIME_MODELS } from '../../../shared/elevenlabs-realtime-models';
import {
  normalizeXAIVoiceLanguage,
  normalizeXAIVoice,
  normalizeXAIVoiceModel,
  XAI_VOICE_LANGUAGES,
  XAI_VOICE_MODELS,
  XAI_VOICES
} from '../../../shared/xai-voice-models';
import {
  GEMINI_FALLBACK_VOICES,
  GEMINI_LIVE_MODELS,
  GEMINI_SPEECH_LANGUAGES,
  GEMINI_THINKING_LEVELS,
  normalizeGeminiThinkingLevel,
  normalizeGeminiVoice,
  type GeminiVoiceOption
} from '../../../shared/gemini-live';
import { listGeminiVoices } from '../../lib/gemini-live-client';
import {
  listElevenLabsAgents,
  listElevenLabsVoices,
  syncElevenLabsAgent,
  type ElevenLabsAgentSummary,
  type ElevenLabsVoiceSummary
} from '../../lib/elevenlabs-agent';

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  config: RealtimeConfig;
  onConfigChange: (config: RealtimeConfig) => void;
  activeConfigId: string | null;
  onActiveConfigChange: (configId: string | null) => void;
  userId: string;
  providerKeyId: string | null;
  onPresetsRefresh?: () => Promise<void> | void;
  onToolsChanged?: () => Promise<void> | void;
  onProfileRefresh?: () => Promise<void> | void;
  embedded?: boolean;
  onBack?: () => void;
}

type ProviderKeyRow = {
  id: string;
  provider: 'openai' | 'xai' | 'elevenlabs' | 'google';
  key_alias: string;
  last_four: string | null;
  created_at: string;
};

const DEFAULT_INSTRUCTIONS =
  'You are a helpful AI voice assistant. You can help users with various tasks, answer questions, and execute tools when needed. Be conversational and friendly.';

const ELEVENLABS_EXPRESSIVE_PROMPT_GUIDANCE = `Expressive speech guidelines:
- Match your tone and pacing to the user's emotional context.
- When a user is frustrated, sound calm, reassuring, and empathetic.
- When sharing good news, respond with genuine warmth and enthusiasm.
- When explaining important details, speak clearly and at a measured pace.
- You may use [laughs], [whispers], [sighs], [slow], and [excited] sparingly when they improve the delivery.`;

const ELEVENLABS_EXPRESSION_TESTS = {
  neutral: 'Tell me that my reservation is confirmed and include the departure time.',
  expressive: 'Great news—I just booked my dream trip! Celebrate with me, then quietly tell me the departure time.'
};

// Voice options (OpenAI supported). Premium voices are labeled.
const VOICE_OPTIONS = [
  { value: 'alloy', label: 'Alloy', description: 'Balanced, default choice' },
  { value: 'verse', label: 'Verse', description: 'Expressive and dynamic' },
  { value: 'shimmer', label: 'Shimmer', description: 'Warm and gentle' },
  { value: 'echo', label: 'Echo', description: 'Clear and energetic' },
  { value: 'ash', label: 'Ash (premium)', description: 'Premium: crisp and modern' },
  { value: 'ballad', label: 'Ballad (premium)', description: 'Premium: narrative, steady cadence' },
  { value: 'coral', label: 'Coral (premium)', description: 'Premium: bright, approachable' },
  { value: 'sage', label: 'Sage (premium)', description: 'Premium: calm and measured' },
  { value: 'marin', label: 'Marin (premium)', description: 'Premium: smooth, contemporary' },
  { value: 'cedar', label: 'Cedar (premium)', description: 'Premium: warm and grounded' }
];

const GPT_LIVE_VOICE_OPTIONS = [
  { value: 'quartz', label: 'Quartz', description: 'Australian English · feminine' },
  { value: 'ripple', label: 'Ripple', description: 'Australian English · masculine' },
  { value: 'vesper', label: 'Vesper', description: 'British English · masculine' },
  { value: 'willow', label: 'Willow', description: 'Irish English · feminine' },
  { value: 'stone', label: 'Stone', description: 'Irish English · masculine' },
  { value: 'gleam', label: 'Gleam', description: 'North American English · feminine' },
  { value: 'meridian', label: 'Meridian', description: 'North American English · masculine' },
  { value: 'bossa', label: 'Bossa', description: 'Brazilian Portuguese · feminine' },
  { value: 'tempo', label: 'Tempo', description: 'Brazilian Portuguese · masculine' },
  { value: 'beacon', label: 'Beacon', description: 'Filipino English · masculine' },
  { value: 'delta', label: 'Delta', description: 'Southern U.S. English · feminine' },
  { value: 'cinder', label: 'Cinder', description: 'Southern U.S. English · masculine' }
];

/** GPT-Live 1.2 adds these to the original 12 (OpenAI live-conversations voice table, Dec 2026). */
const GPT_LIVE_1_2_VOICE_OPTIONS = [
  ...GPT_LIVE_VOICE_OPTIONS,
  { value: 'marin', label: 'Marin', description: 'OpenAI default voice' },
  { value: 'pearl', label: 'Pearl', description: 'Australian English · feminine' },
  { value: 'halo', label: 'Halo', description: 'British English · feminine' },
  { value: 'aabha', label: 'Aabha', description: 'Indian English · feminine' },
  { value: 'yomna', label: 'Yomna', description: 'Egyptian Arabic · feminine' },
  { value: 'nader', label: 'Nader', description: 'Egyptian Arabic · masculine' },
  { value: 'calandria', label: 'Calandria', description: 'Argentine Spanish · feminine' },
  { value: 'compas', label: 'Compás', description: 'Argentine Spanish · masculine' },
  { value: 'hornero', label: 'Hornero', description: 'Argentine Spanish · masculine' },
  { value: 'luciernaga', label: 'Luciérnaga', description: 'Mexican Spanish · feminine' },
  { value: 'destello', label: 'Destello', description: 'Mexican Spanish · masculine' },
  { value: 'senda', label: 'Senda', description: 'Spain Spanish · feminine' },
  { value: 'lino', label: 'Lino', description: 'Spain Spanish · masculine' },
  { value: 'nuri', label: 'Nuri', description: 'German · feminine' },
  { value: 'juni', label: 'Juni', description: 'German · feminine' },
  { value: 'flitz', label: 'Flitz', description: 'German · masculine' },
  { value: 'brise', label: 'Brise', description: 'French · feminine' },
  { value: 'sillage', label: 'Sillage', description: 'French · masculine' },
  { value: 'nira', label: 'Nira', description: 'Hindi · feminine' },
  { value: 'harema', label: 'Harema', description: 'Japanese · feminine' },
  { value: 'shida', label: 'Shida', description: 'Japanese · masculine' },
  { value: 'noeul', label: 'Noeul', description: 'Korean · feminine' },
  { value: 'sandeul', label: 'Sandeul', description: 'Korean · masculine' },
  { value: 'bailin', label: 'Bailin', description: 'Mandarin Chinese · feminine' },
  { value: 'tanyang', label: 'Tanyang', description: 'Mandarin Chinese · masculine' },
  { value: 'yaz', label: 'Yaz', description: 'Turkish · feminine' },
  { value: 'orkun', label: 'Orkun', description: 'Turkish · masculine' }
];

const gptLiveVoiceOptionsFor = (model?: string | null) =>
  supportsGPTLiveVideo(model) ? GPT_LIVE_1_2_VOICE_OPTIONS : GPT_LIVE_VOICE_OPTIONS;

const VOICE_PROVIDERS = [
  {
    value: 'openai_realtime',
    label: 'OpenAI Realtime',
    description: 'Low-latency realtime voice with tool calling.'
  },
  {
    value: 'xai_realtime',
    label: 'Grok Voice (direct)',
    description: 'Native xAI speech-to-speech with Grok reasoning and tool calling.'
  },
  {
    value: 'gemini_live',
    label: 'Gemini 4 Live (direct)',
    description: 'Google native-audio speech-to-speech with thinking, tools, and proactive video.'
  },
  {
    value: 'personaplex',
    label: 'NVIDIA PersonaPlex',
    description: 'Full-duplex speech-to-speech at 24kHz (hosted endpoint required).'
  },
  {
    value: 'elevenlabs_tts',
    label: 'ElevenLabs TTS',
    description: 'OpenAI realtime input + ElevenLabs voice output via gateway.'
  },
  {
    value: 'elevenlabs_agent',
    label: 'ElevenLabs Agent (direct)',
    description: 'End-to-end ElevenLabs conversation, VAD, reasoning, and voice.'
  }
];

const PERSONAPLEX_VOICE_OPTIONS = [
  { value: 'NATF0', label: 'NATF0', description: 'Natural female 0' },
  { value: 'NATF1', label: 'NATF1', description: 'Natural female 1' },
  { value: 'NATF2', label: 'NATF2', description: 'Natural female 2' },
  { value: 'NATF3', label: 'NATF3', description: 'Natural female 3' },
  { value: 'NATM0', label: 'NATM0', description: 'Natural male 0' },
  { value: 'NATM1', label: 'NATM1', description: 'Natural male 1' },
  { value: 'NATM2', label: 'NATM2', description: 'Natural male 2' },
  { value: 'NATM3', label: 'NATM3', description: 'Natural male 3' },
  { value: 'VARF0', label: 'VARF0', description: 'Varied female 0' },
  { value: 'VARF1', label: 'VARF1', description: 'Varied female 1' },
  { value: 'VARF2', label: 'VARF2', description: 'Varied female 2' },
  { value: 'VARF3', label: 'VARF3', description: 'Varied female 3' },
  { value: 'VARF4', label: 'VARF4', description: 'Varied female 4' },
  { value: 'VARM0', label: 'VARM0', description: 'Varied male 0' },
  { value: 'VARM1', label: 'VARM1', description: 'Varied male 1' },
  { value: 'VARM2', label: 'VARM2', description: 'Varied male 2' },
  { value: 'VARM3', label: 'VARM3', description: 'Varied male 3' },
  { value: 'VARM4', label: 'VARM4', description: 'Varied male 4' }
];

const BASE_DEFAULT_CONFIG: RealtimeConfig = {
  model: OPENAI_MODELS.realtime.default,
  voice: 'alloy',
  voice_provider: 'openai_realtime',
  voice_persona_prompt: null,
  voice_id: null,
  voice_sample_rate_hz: null,
  a2ui_enabled: false,
  instructions: DEFAULT_INSTRUCTIONS,
  temperature: 0.8,
  max_response_output_tokens: 4096,
  turn_detection: {
    type: 'server_vad',
    threshold: 0.5,
    prefix_padding_ms: 300,
    silence_duration_ms: 500
  }
};

export function SettingsPanel({
  isOpen,
  onClose,
  config,
  onConfigChange,
  activeConfigId,
  onActiveConfigChange,
  userId,
  providerKeyId,
  onPresetsRefresh,
  onToolsChanged,
  onProfileRefresh,
  embedded = false,
  onBack
}: SettingsPanelProps) {
  const [presets, setPresets] = useState<AgentConfigPreset[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [localProviderKeyId, setLocalProviderKeyId] = useState<string | null>(providerKeyId);
  const [localElevenLabsKeyId, setLocalElevenLabsKeyId] = useState<string | null>(null);
  const [localXAIKeyId, setLocalXAIKeyId] = useState<string | null>(null);
  const [localGoogleKeyId, setLocalGoogleKeyId] = useState<string | null>(null);
  const [geminiVoices, setGeminiVoices] = useState<GeminiVoiceOption[]>([...GEMINI_FALLBACK_VOICES]);
  const [geminiVoicesNote, setGeminiVoicesNote] = useState<string | null>(null);
  const [geminiVoiceSearch, setGeminiVoiceSearch] = useState('');
  const [providerKeys, setProviderKeys] = useState<ProviderKeyRow[]>([]);
  const [keyAlias, setKeyAlias] = useState('Primary');
  const [apiKey, setApiKey] = useState('');
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keySuccessMessage, setKeySuccessMessage] = useState<string | null>(null);
  const [elevenLabsAgents, setElevenLabsAgents] = useState<ElevenLabsAgentSummary[]>([]);
  const [isLoadingElevenLabsAgents, setIsLoadingElevenLabsAgents] = useState(false);
  const [elevenLabsAgentsError, setElevenLabsAgentsError] = useState<string | null>(null);
  const [elevenLabsVoices, setElevenLabsVoices] = useState<ElevenLabsVoiceSummary[]>([]);
  const [isLoadingElevenLabsVoices, setIsLoadingElevenLabsVoices] = useState(false);
  const [elevenLabsVoicesError, setElevenLabsVoicesError] = useState<string | null>(null);
  const [elevenLabsVoiceSearch, setElevenLabsVoiceSearch] = useState('');
  const [isPublishingElevenLabs, setIsPublishingElevenLabs] = useState(false);
  const [elevenLabsPublishError, setElevenLabsPublishError] = useState<string | null>(null);
  const [elevenLabsPublishSuccess, setElevenLabsPublishSuccess] = useState<string | null>(null);
  const [copiedExpressionTest, setCopiedExpressionTest] = useState<'neutral' | 'expressive' | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccessMessage, setInviteSuccessMessage] = useState<string | null>(null);
  const [isInviting, setIsInviting] = useState(false);
  const [showInstructionsDialog, setShowInstructionsDialog] = useState(false);
  const activePreset = presets.find((p) => p.id === activeConfigId);
  const providerKeyById = useMemo(() => {
    return new Map(providerKeys.map((key) => [key.id, key]));
  }, [providerKeys]);
  const latestOpenAIKeyId = providerKeys.find((key) => key.provider === 'openai')?.id ?? null;
  const latestElevenLabsKeyId = providerKeys.find((key) => key.provider === 'elevenlabs')?.id ?? null;
  const latestElevenLabsKey = providerKeys.find((key) => key.provider === 'elevenlabs') ?? null;
  const latestXAIKeyId = providerKeys.find((key) => key.provider === 'xai')?.id ?? null;
  const latestXAIKey = providerKeys.find((key) => key.provider === 'xai') ?? null;
  const latestGoogleKeyId = providerKeys.find((key) => key.provider === 'google')?.id ?? null;
  const latestGoogleKey = providerKeys.find((key) => key.provider === 'google') ?? null;
  const effectiveOpenAIKeyId = localProviderKeyId ?? providerKeyId ?? latestOpenAIKeyId;
  const effectiveElevenLabsKeyId = localElevenLabsKeyId ?? latestElevenLabsKeyId;
  const resolvedProvider = config.voice_provider ?? 'openai_realtime';
  const isPersonaPlex = resolvedProvider === 'personaplex';
  const isElevenLabsTts = resolvedProvider === 'elevenlabs_tts';
  const isElevenLabsAgent = resolvedProvider === 'elevenlabs_agent';
  const isXAI = resolvedProvider === 'xai_realtime';
  const isGemini = resolvedProvider === 'gemini_live';
  const isGPTLive = resolvedProvider === 'openai_realtime' && isGPTLiveModel(config.model);
  const isAppManagedElevenLabs = isElevenLabsAgent
    && config.voice_provider_config?.configuration_authority === 'app_managed';
  const isElevenLabsRealtime = isAppManagedElevenLabs && Boolean(config.voice_provider_config?.realtime_model);
  const hasInvalidElevenLabsMaxTokens = isElevenLabsRealtime
    && config.voice_provider_config?.realtime_model === 'eleven_realtime_v1_max'
    && config.max_response_output_tokens !== -1
    && (!Number.isInteger(config.max_response_output_tokens) || config.max_response_output_tokens < 1024);
  const isElevenLabs = isElevenLabsTts || isElevenLabsAgent;
  const requiresProviderKey = isElevenLabs || isXAI || isGemini;
  const rawVoiceProviderKeyId = config.voice_provider_key_id ?? null;
  const isVoiceProviderKeyElevenLabs = rawVoiceProviderKeyId
    ? providerKeyById.get(rawVoiceProviderKeyId)?.provider === 'elevenlabs'
    : false;
  const effectiveVoiceProviderKeyId = isElevenLabs
    ? (isVoiceProviderKeyElevenLabs ? rawVoiceProviderKeyId : (effectiveElevenLabsKeyId ?? null))
    : isXAI
      ? (providerKeyById.get(rawVoiceProviderKeyId || '')?.provider === 'xai'
          ? rawVoiceProviderKeyId
          : (localXAIKeyId ?? latestXAIKeyId))
      : isGemini
        ? (providerKeyById.get(rawVoiceProviderKeyId || '')?.provider === 'google'
            ? rawVoiceProviderKeyId
            : (localGoogleKeyId ?? latestGoogleKeyId))
        : null;
  const providerKeyLabel = isElevenLabs ? 'an ElevenLabs' : isGemini ? 'a Google AI (Gemini)' : 'an xAI';
  const filteredGeminiVoices = useMemo(() => {
    const search = geminiVoiceSearch.trim().toLowerCase();
    const list = search
      ? geminiVoices.filter((voice) => `${voice.label} ${voice.value} ${voice.description || ''}`.toLowerCase().includes(search))
      : geminiVoices;
    return list.slice(0, 500);
  }, [geminiVoiceSearch, geminiVoices]);
  const hasRequiredProviderKey = !requiresProviderKey || Boolean(effectiveVoiceProviderKeyId);
  const hasDirectAgentId = !isElevenLabsAgent || isAppManagedElevenLabs || Boolean(
    `${config.voice_provider_config?.agent_id || ''}`.trim()
  );
  const filteredElevenLabsVoices = useMemo(() => {
    const search = elevenLabsVoiceSearch.trim().toLowerCase();
    if (!search) return elevenLabsVoices;
    return elevenLabsVoices.filter((voice) => [
        voice.name,
        voice.category,
        voice.description,
        ...Object.values(voice.labels || {})
      ].some((value) => `${value || ''}`.toLowerCase().includes(search)));
  }, [elevenLabsVoiceSearch, elevenLabsVoices]);
  const selectedElevenLabsVoice = elevenLabsVoices.find((voice) => voice.voice_id === config.voice_id);

  useEffect(() => {
    if (embedded || isOpen) {
      void loadPresets();
      void loadProviderKeys();
    }
  }, [embedded, isOpen]);

  useEffect(() => {
    setLocalProviderKeyId(providerKeyId);
  }, [providerKeyId]);

  const geminiVoiceKeyId = isGemini ? effectiveVoiceProviderKeyId : null;
  useEffect(() => {
    if (!geminiVoiceKeyId) return;
    let cancelled = false;
    listGeminiVoices(geminiVoiceKeyId)
      .then((voices) => {
        if (cancelled) return;
        if (voices.length) {
          setGeminiVoices(voices);
          setGeminiVoicesNote(`${voices.length} prebuilt Gemini voices.`);
        } else {
          setGeminiVoicesNote('Showing the 30 core Gemini voices.');
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setGeminiVoicesNote(`Showing the 30 core Gemini voices; the full catalogue did not load (${error instanceof Error ? error.message : 'unknown error'}).`);
      });
    return () => { cancelled = true; };
  }, [geminiVoiceKeyId]);

  useEffect(() => {
    if (!showInstructionsDialog) return;

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowInstructionsDialog(false);
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showInstructionsDialog]);

  useEffect(() => {
    if (!isElevenLabsAgent || !effectiveVoiceProviderKeyId) {
      setElevenLabsAgents([]);
      setElevenLabsAgentsError(null);
      return;
    }
    let cancelled = false;
    setIsLoadingElevenLabsAgents(true);
    setElevenLabsAgentsError(null);
    void listElevenLabsAgents(effectiveVoiceProviderKeyId)
      .then((agents) => {
        if (!cancelled) setElevenLabsAgents(agents.filter((agent) => !agent.archived));
      })
      .catch((error) => {
        if (!cancelled) setElevenLabsAgentsError(error?.message || 'Unable to load ElevenLabs Agents');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingElevenLabsAgents(false);
      });
    return () => { cancelled = true; };
  }, [effectiveVoiceProviderKeyId, isElevenLabsAgent]);

  useEffect(() => {
    if (!isElevenLabs || !effectiveVoiceProviderKeyId) {
      setElevenLabsVoices([]);
      setElevenLabsVoicesError(null);
      return;
    }
    let cancelled = false;
    setIsLoadingElevenLabsVoices(true);
    setElevenLabsVoicesError(null);
    void listElevenLabsVoices(effectiveVoiceProviderKeyId)
      .then((voices) => {
        if (!cancelled) setElevenLabsVoices(voices);
      })
      .catch((error) => {
        if (!cancelled) setElevenLabsVoicesError(error?.message || 'Unable to load ElevenLabs voices');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingElevenLabsVoices(false);
      });
    return () => { cancelled = true; };
  }, [effectiveVoiceProviderKeyId, isElevenLabs]);

  useEffect(() => {
    if (activeConfigId && activePreset) {
      const presetConfig = configPresetToRealtimeConfig(activePreset);
      setHasUnsavedChanges(JSON.stringify(presetConfig) !== JSON.stringify(config));
    } else {
      setHasUnsavedChanges(false);
    }
  }, [config, activeConfigId, activePreset]);

  const loadPresets = async () => {
    setIsLoading(true);
    try {
      const data = await getAllConfigPresets();
      setPresets(data);
    } catch (error) {
      console.error('Failed to load presets:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const loadProviderKeys = async () => {
    if (!userId) return;
    try {
      const { data, error } = await supabase
        .from('va_provider_keys')
        .select('id, provider, key_alias, last_four, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
      if (error) {
        throw error;
      }
      const rows = (data || []) as ProviderKeyRow[];
      setProviderKeys(rows);
      setLocalProviderKeyId((current) => current ?? rows.find((key) => key.provider === 'openai')?.id ?? null);
      setLocalElevenLabsKeyId((current) => current ?? rows.find((key) => key.provider === 'elevenlabs')?.id ?? null);
      setLocalXAIKeyId((current) => current ?? rows.find((key) => key.provider === 'xai')?.id ?? null);
      setLocalGoogleKeyId((current) => current ?? rows.find((key) => key.provider === 'google')?.id ?? null);
    } catch (error) {
      console.error('Failed to load provider keys:', error);
    }
  };

  const handlePresetSelect = (presetId: string) => {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    const newConfig = configPresetToRealtimeConfig(preset);
    onConfigChange(newConfig);
    onActiveConfigChange(presetId);
    setHasUnsavedChanges(false);
  };

  const handleSaveNewPreset = async () => {
    if (!newPresetName.trim()) {
      setSaveError('Please enter a preset name');
      return;
    }
    if (!hasRequiredProviderKey && requiresProviderKey) {
      setSaveError(`Add ${providerKeyLabel} API key before saving presets.`);
      return;
    }
    if (!hasDirectAgentId) {
      setSaveError('Select an ElevenLabs Agent before saving this preset.');
      return;
    }

    setIsLoading(true);
    setSaveError(null);
    try {
      const isFirstPreset = presets.length === 0;
      const presetData = {
        ...realtimeConfigToPreset(
          { ...config, voice_provider_key_id: effectiveVoiceProviderKeyId },
          newPresetName.trim()
        ),
        is_default: isFirstPreset
      };
      const savedPreset = await saveConfigPreset(
        presetData,
        userId,
        !isElevenLabs && !isXAI && !isGemini ? (effectiveOpenAIKeyId ?? undefined) : undefined
      );
      if (isFirstPreset) {
        const { error: profileError } = await supabase
          .from('va_users')
          .update({
            onboarding_state: 'ready',
            default_agent_id: savedPreset.id
          })
          .eq('id', userId);
        if (profileError) {
          throw profileError;
        }
        await onProfileRefresh?.();
      }
      await loadPresets();
      await onPresetsRefresh?.();
      onActiveConfigChange(savedPreset.id);
      setShowSaveDialog(false);
      setNewPresetName('');
      setHasUnsavedChanges(false);
    } catch (error) {
      console.error('Failed to save preset:', error);
      setSaveError('Failed to save preset. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveProviderKey = async (provider: 'openai' | 'xai' | 'elevenlabs' | 'google') => {
    if (!apiKey.trim()) {
      setKeyError(`Please provide your ${provider === 'elevenlabs' ? 'ElevenLabs' : provider === 'xai' ? 'xAI' : provider === 'google' ? 'Google AI (Gemini)' : 'OpenAI'} API key`);
      return;
    }

    setIsSavingKey(true);
    setKeyError(null);
    setKeySuccessMessage(null);

    try {
      const masked = apiKey.trim();
      const encoded = btoa(masked);
      const lastFour = masked.slice(-4);
      const normalizedAlias = keyAlias || 'Primary';

      const insertPayload = {
        user_id: userId,
        provider,
        key_alias: normalizedAlias,
        encrypted_key: encoded,
        last_four: lastFour
      };

      const { data: existingKey, error: existingKeyError } = await supabase
        .from('va_provider_keys')
        .select('id')
        .eq('user_id', userId)
        .eq('provider', provider)
        .eq('key_alias', normalizedAlias)
        .maybeSingle();

      if (existingKeyError) {
        throw existingKeyError;
      }

      const keyWrite = existingKey
        ? supabase
          .from('va_provider_keys')
          .update({
            encrypted_key: encoded,
            last_four: lastFour,
            updated_at: new Date().toISOString()
          })
          .eq('id', existingKey.id)
        : supabase
          .from('va_provider_keys')
          .insert(insertPayload);

      const { data: providerKeyRow, error: providerKeyError } = await keyWrite
        .select('id, provider, last_four')
        .single();

      if (providerKeyError) {
        throw providerKeyError;
      }

      if (providerKeyRow.provider === 'openai') {
        setLocalProviderKeyId(providerKeyRow.id);
      }
      if (providerKeyRow.provider === 'elevenlabs') {
        setLocalElevenLabsKeyId(providerKeyRow.id);
      }
      if (providerKeyRow.provider === 'xai') {
        setLocalXAIKeyId(providerKeyRow.id);
      }
      if (isElevenLabs && providerKeyRow.provider === 'elevenlabs') {
        onConfigChange({ ...config, voice_provider_key_id: providerKeyRow.id });
      }
      if (isXAI && providerKeyRow.provider === 'xai') {
        onConfigChange({ ...config, voice_provider_key_id: providerKeyRow.id });
      }
      if (providerKeyRow.provider === 'google') {
        setLocalGoogleKeyId(providerKeyRow.id);
        if (isGemini) onConfigChange({ ...config, voice_provider_key_id: providerKeyRow.id });
      }
      setApiKey('');
      setKeySuccessMessage(`Key saved and verified (••••${providerKeyRow.last_four}).`);
      await loadProviderKeys();
      await onProfileRefresh?.();
    } catch (error: any) {
      console.error('Failed to save provider key:', error);
      setKeyError(error.message || 'Failed to save key');
    } finally {
      setIsSavingKey(false);
    }
  };

  const handleInvite = async () => {
    if (!inviteEmail.trim()) {
      setInviteError('Please enter an email address.');
      return;
    }
    setIsInviting(true);
    setInviteError(null);
    setInviteSuccessMessage(null);
    try {
      await inviteUserByEmail(inviteEmail);
      setInviteSuccessMessage(`Invitation sent to ${inviteEmail.trim()}.`);
      setInviteEmail('');
    } catch (error: any) {
      console.error('Failed to send invite:', error);
      setInviteError(error.message || 'Failed to send invite.');
    } finally {
      setIsInviting(false);
    }
  };

  const handleDuplicate = () => {
    const fallbackName = activePreset?.name ? `${activePreset.name} Copy` : 'New Agent Copy';
    setNewPresetName(fallbackName);
    setShowSaveDialog(true);
    setSaveError(null);
  };

  const handleUpdateCurrentPreset = async () => {
    if (!activeConfigId) return;
    if (!hasRequiredProviderKey && requiresProviderKey) {
      setSaveError(`Add ${providerKeyLabel} API key before saving presets.`);
      return;
    }
    if (!hasDirectAgentId) {
      setSaveError('Select an ElevenLabs Agent before updating this preset.');
      return;
    }
    setIsLoading(true);
    setSaveError(null);
    try {
      const name = presets.find((p) => p.id === activeConfigId)?.name || 'Unnamed';
      const updates = realtimeConfigToPreset(
        { ...config, voice_provider_key_id: effectiveVoiceProviderKeyId },
        name
      );
      await updateConfigPreset(activeConfigId, updates);
      await loadPresets();
      await onPresetsRefresh?.();
      setHasUnsavedChanges(false);
    } catch (error) {
      console.error('Failed to update preset:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    if (!confirm('Are you sure you want to delete this preset?')) return;
    setIsLoading(true);
    try {
      await deleteConfigPreset(presetId);
      if (activeConfigId === presetId) {
        onActiveConfigChange(null);
      }
      await loadPresets();
      await onPresetsRefresh?.();
    } catch (error) {
      console.error('Failed to delete preset:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetToDefault = () => {
    onConfigChange({ ...config, instructions: DEFAULT_INSTRUCTIONS });
  };

  const characterCount = config.instructions.length;
  const wordCount = config.instructions.trim()
    ? config.instructions.trim().split(/\s+/).length
    : 0;
  const elevenLabsConfig = (config.voice_provider_config || {}) as Record<string, any>;
  const elevenLabsSync = (elevenLabsConfig.app_managed || {}) as Record<string, any>;
  const elevenLabsSyncedAt = typeof elevenLabsSync.synced_at === 'string'
    ? elevenLabsSync.synced_at
    : null;
  const isElevenLabsSyncStale = isAppManagedElevenLabs && (
    !elevenLabsSyncedAt
    || hasUnsavedChanges
    || Boolean(
      activePreset?.updated_at
      && Date.parse(activePreset.updated_at) > Date.parse(elevenLabsSyncedAt) + 1000
    )
  );
  const elevenLabsModelId = `${elevenLabsConfig.model_id || ''}`;
  const isElevenLabsExpressiveMode = elevenLabsModelId
    ? elevenLabsModelId === 'eleven_v3' || elevenLabsModelId === 'eleven_v3_conversational'
    : Boolean(elevenLabsConfig.expressive_mode);
  const updateElevenLabsConfig = (patch: Record<string, any>) => {
    onConfigChange({
      ...config,
      voice_provider_config: {
        ...elevenLabsConfig,
        ...patch
      }
    });
  };
  const setElevenLabsExpressiveMode = (enabled: boolean) => {
    const nextConfig: Record<string, any> = {
      expressive_mode: enabled
    };
    if (enabled) {
      nextConfig.model_id = 'eleven_v3';
    } else if ((elevenLabsConfig.model_id ?? '') === 'eleven_v3') {
      nextConfig.model_id = 'eleven_flash_v2_5';
    }
    updateElevenLabsConfig(nextConfig);
  };

  const applyElevenLabsExpressivePrompt = () => {
    if (config.instructions.includes('Expressive speech guidelines:')) return;
    onConfigChange({
      ...config,
      instructions: `${config.instructions.trim()}\n\n${ELEVENLABS_EXPRESSIVE_PROMPT_GUIDANCE}`
    });
  };

  const copyExpressionTest = async (variant: 'neutral' | 'expressive') => {
    try {
      await navigator.clipboard.writeText(ELEVENLABS_EXPRESSION_TESTS[variant]);
      setCopiedExpressionTest(variant);
      window.setTimeout(() => setCopiedExpressionTest(null), 1800);
    } catch (error) {
      console.error('Unable to copy expression test prompt:', error);
    }
  };

  const handlePublishElevenLabs = async () => {
    if (!activeConfigId) {
      setElevenLabsPublishError('Save this preset before publishing it to ElevenLabs.');
      return;
    }
    if (hasUnsavedChanges) {
      setElevenLabsPublishError('Save your latest changes before publishing.');
      return;
    }
    if (!effectiveVoiceProviderKeyId) {
      setElevenLabsPublishError('Add an ElevenLabs API key before publishing.');
      return;
    }
    setIsPublishingElevenLabs(true);
    setElevenLabsPublishError(null);
    setElevenLabsPublishSuccess(null);
    try {
      const result = await syncElevenLabsAgent(activeConfigId);
      onConfigChange({
        ...config,
        voice_provider_config: result.voice_provider_config
      });
      await loadPresets();
      await onPresetsRefresh?.();
      setHasUnsavedChanges(false);
      setElevenLabsPublishSuccess(
        `${result.created ? 'Created' : 'Published'} Agent ${result.agent_id} with ${result.tool_count} tool${result.tool_count === 1 ? '' : 's'}.`
      );
    } catch (error: any) {
      console.error('Failed to publish ElevenLabs Agent:', error);
      setElevenLabsPublishError(error?.message || 'Unable to publish the ElevenLabs Agent.');
    } finally {
      setIsPublishingElevenLabs(false);
    }
  };

  const content = (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-white/10 bg-slate-950/60 backdrop-blur flex items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-white/50">
            <Sparkles className="w-4 h-4" />
            <span>Agent preset</span>
          </div>
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-semibold text-white font-display">{activePreset?.name || 'New agent preset'}</h2>
            {activePreset?.is_default && <Badge variant="secondary">Default</Badge>}
            {hasUnsavedChanges && <Badge variant="warning">Unsaved</Badge>}
          </div>
          <p className="text-sm text-white/60">
            Configure persona, response style, voice, and automations. Changes apply after you save.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {embedded && onBack && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="text-white/70 hover:text-cyan-100 hover:bg-white/5"
            >
              Back to workspace
            </Button>
          )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
              onActiveConfigChange(null);
              onConfigChange(BASE_DEFAULT_CONFIG);
              setShowSaveDialog(true);
              setNewPresetName('');
              setSaveError(null);
              setHasUnsavedChanges(true);
              }}
              disabled={isLoading}
              className="border-white/15 bg-transparent text-white/80 hover:border-cyan-300/60 hover:text-cyan-100 hover:bg-white/5"
            >
              <Plus className="w-3 h-3" />
              New preset
            </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDuplicate}
            disabled={isLoading || !activePreset}
            className="text-white/70 hover:text-cyan-100 hover:bg-white/5"
          >
            <Copy className="w-3 h-3" />
            Duplicate preset
          </Button>
          <Button
            size="sm"
            onClick={handleUpdateCurrentPreset}
            disabled={isLoading || !activeConfigId || !hasUnsavedChanges || !hasRequiredProviderKey}
            className="bg-[#90E5E6] text-slate-950 hover:brightness-105 shadow-[0_10px_30px_rgba(144,229,230,0.35)]"
          >
            <Save className="w-3 h-3" />
            Save changes
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-cyan-500/10 text-cyan-200 flex items-center justify-center border border-cyan-400/30">
                  <BadgeCheck className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Invite</p>
                  <h3 className="text-lg font-semibold text-white">Invite teammates</h3>
                  <p className="text-sm text-white/60">
                    Send a VIAANA invite link so teammates can join your workspace.
                  </p>
                </div>
              </div>
              <div className="flex flex-col md:flex-row gap-3">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => {
                    setInviteEmail(e.target.value);
                    if (inviteError) setInviteError(null);
                  }}
                  placeholder="teammate@company.com"
                  className="flex-1 px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                  disabled={isInviting}
                />
                <Button
                  size="sm"
                  onClick={handleInvite}
                  disabled={isInviting}
                  className="bg-cyan-500/80 hover:bg-cyan-400 text-white"
                >
                  {isInviting ? 'Sending...' : 'Send invite'}
                </Button>
              </div>
              {inviteError && <p className="text-xs text-rose-300">{inviteError}</p>}
              {inviteSuccessMessage && <p className="text-xs text-emerald-200">{inviteSuccessMessage}</p>}
              <p className="text-xs text-white/40">
                Invite links expire automatically. Ask teammates to accept promptly.
              </p>
            </CardHeader>
          </Card>
          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="flex flex-col gap-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Preset lifecycle</p>
                  <h3 className="text-lg font-semibold text-white">Select or manage presets</h3>
                  <p className="text-sm text-white/60">
                    Switch between saved agents or capture the current setup as a new preset.
                  </p>
                </div>
                {activeConfigId && (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => handleDeletePreset(activeConfigId)}
                      disabled={isLoading}
                    >
                      <Trash2 className="w-4 h-4" />
                      Delete
                    </Button>
                    <Button size="sm" variant="outline" onClick={handleResetToDefault} className="border-white/15 bg-transparent text-white/80 hover:border-cyan-300/60 hover:text-cyan-100 hover:bg-white/5">
                      <RotateCcw className="w-4 h-4" />
                      Reset instructions
                    </Button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="col-span-2 space-y-2">
                  <label className="text-xs font-semibold text-white/70">Active preset</label>
                  <select
                    value={activeConfigId || ''}
                    onChange={(e) => handlePresetSelect(e.target.value)}
                    className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    disabled={isLoading}
                  >
                    <option value="">Select a preset...</option>
                    {presets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name} {preset.is_default ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                  {showSaveDialog && (
                    <div className="rounded-lg border border-white/10 bg-white/5 p-3 space-y-2">
                      <label className="text-xs font-semibold text-white/70">Save as new preset</label>
                      <input
                        value={newPresetName}
                        onChange={(e) => setNewPresetName(e.target.value)}
                        placeholder="e.g. Support Agent, Sales Concierge"
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        disabled={isLoading}
                      />
                      {saveError && <p className="text-xs text-rose-300">{saveError}</p>}
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setShowSaveDialog(false);
                            setNewPresetName('');
                            setSaveError(null);
                          }}
                          className="text-white/70 hover:text-white hover:bg-white/5"
                        >
                          Cancel
                        </Button>
                        <Button size="sm" onClick={handleSaveNewPreset} disabled={isLoading} className="bg-cyan-500/80 hover:bg-cyan-400 text-white">
                          Save preset
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="h-full rounded-lg border border-dashed border-white/15 bg-white/5 p-3">
                  <p className="text-xs font-semibold text-white/70 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-300" />
                    Snapshot
                  </p>
                  <p className="text-xs text-white/50 mt-1">
                    Model: <span className="font-medium text-white/80">{config.model}</span>
                  </p>
                  <p className="text-xs text-white/50">
                    Updated: {activePreset?.updated_at ? new Date(activePreset.updated_at).toLocaleString() : '—'}
                  </p>
                  <p className="text-xs text-white/50">Max tokens: {config.max_response_output_tokens}</p>
                </div>
              </div>
            </CardHeader>
          </Card>

          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-200 flex items-center justify-center border border-indigo-400/30">
                  <Wand2 className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Behavior</p>
                  <h3 className="text-lg font-semibold text-white">Persona & tone</h3>
                  <p className="text-sm text-white/60">Guide the agent’s reasoning style, role, and safety posture.</p>
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-white/80">System instructions</label>
                  <div className="flex gap-2">
                    <Badge variant="secondary" className="text-[11px]">
                      Characters: {characterCount}
                    </Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowInstructionsDialog(true)}
                      className="text-white/70 hover:text-cyan-100 hover:bg-white/5"
                      aria-haspopup="dialog"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      Expand
                    </Button>
                    <Button variant="ghost" size="sm" onClick={handleResetToDefault} className="text-white/70 hover:text-cyan-100 hover:bg-white/5">
                      <RotateCcw className="w-3 h-3" />
                      Reset
                    </Button>
                  </div>
                </div>
                <textarea
                  value={config.instructions}
                  onChange={(e) => onConfigChange({ ...config, instructions: e.target.value })}
                  rows={8}
                  className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-white font-mono text-xs"
                  placeholder="Define the persona, boundaries, and style..."
                />
                <p className="text-xs text-white/50">
                  Use concise directives, add safety rules, and keep language consistent.
                </p>
                {isAppManagedElevenLabs && isElevenLabsExpressiveMode && (
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-violet-400/25 bg-violet-500/10 p-3">
                    <div>
                      <p className="text-xs font-semibold text-violet-100">Expressive prompt guidance</p>
                      <p className="text-xs text-white/55 mt-1">
                        Give V3 explicit tone, pacing, and emotional-tag rules so its expressive behavior is repeatable.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={applyElevenLabsExpressivePrompt}
                      disabled={config.instructions.includes('Expressive speech guidelines:')}
                      className="border-violet-300/30 bg-transparent text-violet-100 hover:bg-violet-400/10"
                    >
                      <Wand2 className="w-3 h-3" />
                      {config.instructions.includes('Expressive speech guidelines:') ? 'Guidance added' : 'Add guidance'}
                    </Button>
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.a2ui_enabled ?? false}
                    onChange={(event) =>
                      onConfigChange({
                        ...config,
                        a2ui_enabled: event.target.checked
                      })
                    }
                    className="w-4 h-4 text-cyan-400 border-white/20 rounded focus:ring-cyan-400"
                  />
                  <span className="text-sm font-semibold text-white/80">Enable A2UI (agent-generated UI)</span>
                </label>
                <p className="text-xs text-white/50">
                  Let the agent return interactive UI blocks alongside text responses.
                </p>
              </div>
            </CardHeader>
          </Card>

          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="col-span-1 flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-200 flex items-center justify-center border border-amber-400/30">
                  <SlidersHorizontal className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Response controls</p>
                  <h3 className="text-lg font-semibold text-white">Model tuning</h3>
                  <p className="text-sm text-white/60">Balance creativity vs. determinism for this agent.</p>
                </div>
              </div>
              <div className="col-span-2 grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="text-sm font-semibold text-white/80">
                    {isGemini ? 'Gemini voice model' : isXAI ? 'Grok voice model' : 'OpenAI voice model'}
                  </label>
                  <select
                    value={isGemini ? GEMINI_LIVE_MODELS.live : isXAI ? normalizeXAIVoiceModel(config.model) : config.model}
                    onChange={(e) => {
                      const model = e.target.value;
                      onConfigChange({
                        ...config,
                        model,
                        voice: isGemini
                          ? normalizeGeminiVoice(config.voice)
                          : isXAI
                          ? normalizeXAIVoice(config.voice)
                          : isGPTLiveModel(model)
                          ? (gptLiveVoiceOptionsFor(model).some((option) => option.value === config.voice) ? config.voice : 'quartz')
                          : (VOICE_OPTIONS.some((option) => option.value === config.voice) ? config.voice : 'alloy')
                      });
                    }}
                    className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                  >
                    {isGemini ? (
                      <option value={GEMINI_LIVE_MODELS.live}>Gemini 4 Live · native audio, thinking, proactive video</option>
                    ) : isXAI ? (
                      <>
                        <option value={XAI_VOICE_MODELS.default}>Grok Voice latest · currently 3.0</option>
                        <option value={XAI_VOICE_MODELS.flagship}>Grok Voice 3.0 · pinned</option>
                      </>
                    ) : (
                      <>
                        <option value={OPENAI_MODELS.live.default}>GPT-Live 1.2 · full duplex + live video</option>
                        <option value={OPENAI_MODELS.live.previous}>GPT-Live 1 · full duplex, audio only</option>
                        <option value={OPENAI_MODELS.realtime.default}>GPT Realtime 2.1 · best quality</option>
                        <option value={OPENAI_MODELS.realtime.economy}>GPT Realtime 2.1 mini · lower cost</option>
                      </>
                    )}
                  </select>
                  <p className="text-xs text-white/50 mt-1">
                    {isGemini
                      ? 'Google’s Dec 2026 native-audio model: ~0.39 s to first audio and 2,000+ preset voices.'
                      : isXAI
                      ? 'Use Grok Voice 3.0 to pin this release, or latest to follow xAI’s current model.'
                      : isGPTLive
                        ? supportsGPTLiveVideo(config.model)
                          ? 'GPT-Live 1.2 hears, sees the caller’s camera or shared screen, and speaks; a Responses model handles delegated work. $0.05/min audio, $0.07/min while video is shared.'
                          : 'GPT-Live handles the conversation while a Responses model handles delegated work.'
                        : 'Realtime 2.1 is the recommended production default.'}
                  </p>
                </div>
                {isGemini ? (
                  <div>
                    <label className="text-sm font-semibold text-white/80">Thinking level</label>
                    <select
                      value={normalizeGeminiThinkingLevel(config.voice_provider_config?.thinking_level)}
                      onChange={(e) => onConfigChange({
                        ...config,
                        voice_provider_config: {
                          ...(config.voice_provider_config || {}),
                          thinking_level: e.target.value
                        }
                      })}
                      className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    >
                      {GEMINI_THINKING_LEVELS.map((level) => (
                        <option key={level.value} value={level.value}>{level.label}</option>
                      ))}
                    </select>
                    <p className="text-xs text-white/50 mt-1">
                      Above minimal, tool calls run asynchronously: Gemini acknowledges the caller and keeps talking while tools finish.
                    </p>
                  </div>
                ) : isXAI ? (
                  <div>
                    <label className="text-sm font-semibold text-white/80">Reasoning effort</label>
                    <select
                      value={config.voice_provider_config?.reasoning_effort === 'none' ? 'none' : 'high'}
                      onChange={(e) => onConfigChange({
                        ...config,
                        voice_provider_config: {
                          ...(config.voice_provider_config || {}),
                          reasoning_effort: e.target.value
                        }
                      })}
                      className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    >
                      <option value="high">High · deeper reasoning</option>
                      <option value="none">None · lowest latency</option>
                    </select>
                    <p className="text-xs text-white/50 mt-1">Controls Grok reasoning for each voice turn.</p>
                  </div>
                ) : isGPTLive ? (
                  <div>
                    <label className="text-sm font-semibold text-white/80">Delegated backend</label>
                    <select
                      value={config.voice_provider_config?.backend_model || OPENAI_MODELS.chat.default}
                      onChange={(e) => onConfigChange({
                        ...config,
                        voice_provider_config: {
                          ...(config.voice_provider_config || {}),
                          backend_model: e.target.value
                        }
                      })}
                      className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    >
                      <option value={OPENAI_MODELS.chat.default}>GPT 5.6 Terra · balanced</option>
                      <option value={OPENAI_MODELS.chat.frontier}>GPT 5.6 Sol · deeper reasoning</option>
                      <option value={OPENAI_MODELS.chat.astra}>GPT-6.3 Astra · flagship reasoning, slower</option>
                      <option value={OPENAI_MODELS.chat.economy}>GPT 5.6 Luna · lower latency</option>
                    </select>
                    <p className="text-xs text-white/50 mt-1">
                      {config.voice_provider_config?.backend_model === OPENAI_MODELS.chat.astra
                        ? 'Astra is OpenAI’s flagship ($8 / $40 per 1M tokens) and the slowest option; callers wait while it works. Backend usage is billed separately from the live voice session.'
                        : 'Backend usage is billed separately from the live voice session.'}
                    </p>
                    {supportsGPTLiveVideo(config.model) && (
                      <div className="mt-3">
                        <label className="text-sm font-semibold text-white/80">Speech eagerness</label>
                        <select
                          value={config.voice_provider_config?.speech_eagerness || 'medium'}
                          onChange={(e) => onConfigChange({
                            ...config,
                            voice_provider_config: {
                              ...(config.voice_provider_config || {}),
                              speech_eagerness: e.target.value
                            }
                          })}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        >
                          <option value="low">Low · waits longer before speaking</option>
                          <option value="medium">Medium · default</option>
                          <option value="high">High · jumps in quickly</option>
                        </select>
                        <p className="text-xs text-white/50 mt-1">How quickly the agent starts talking. Set at call start; changes apply to the next call.</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <label className="text-sm font-semibold text-white/80 flex items-center justify-between">
                      Temperature
                      <span className="text-xs text-white/50">{config.temperature.toFixed(1)}</span>
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.1"
                      value={config.temperature}
                      onChange={(e) =>
                        onConfigChange({
                          ...config,
                          temperature: parseFloat(e.target.value)
                        })
                      }
                      className="w-full accent-cyan-300"
                    />
                    <p className="text-xs text-white/50 mt-1">Higher is more creative; lower is more deterministic.</p>
                  </div>
                )}
                <div>
                  <label className="text-sm font-semibold text-white/80 flex items-center justify-between">
                    Max response tokens
                    <span className="text-xs text-white/50">{config.max_response_output_tokens}</span>
                  </label>
                  <input
                    type="number"
                    min={isElevenLabsRealtime && config.voice_provider_config?.realtime_model === 'eleven_realtime_v1_max' ? 1024 : 256}
                    max={16000}
                    step={128}
                    value={config.max_response_output_tokens}
                    disabled={isXAI || isGemini}
                    onChange={(e) =>
                      onConfigChange({
                        ...config,
                        max_response_output_tokens: parseInt(e.target.value || '0', 10)
                      })
                    }
                    className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white disabled:opacity-50"
                  />
                  <p className="text-xs text-white/50 mt-1">
                    {isXAI ? 'Managed by the Grok Voice API.' : isGemini ? 'Managed by the Gemini Live API.' : 'Keep within model limits to avoid truncation.'}
                  </p>
                </div>
              </div>
            </CardHeader>
          </Card>

          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="col-span-1 flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-200 flex items-center justify-center border border-emerald-400/30">
                    <Workflow className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Voice & pacing</p>
                    <h3 className="text-lg font-semibold text-white">Voice + turn detection</h3>
                    <p className="text-sm text-white/60">Choose the voice provider and how the agent listens and responds.</p>
                  </div>
                </div>
                <div className="col-span-2 grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="text-sm font-semibold text-white/80">Voice provider</label>
                    <select
                      value={resolvedProvider}
                      onChange={(e) => {
                        const nextProvider = e.target.value as RealtimeConfig['voice_provider'];
                        const nextIsXAI = nextProvider === 'xai_realtime';
                        const nextIsGemini = nextProvider === 'gemini_live';
                        const isGeminiVoiceName = GEMINI_FALLBACK_VOICES.some((voice) => voice.value === config.voice);
                        onConfigChange({
                          ...config,
                          voice_provider: nextProvider,
                          voice_provider_key_id: nextProvider === 'elevenlabs_tts' || nextProvider === 'elevenlabs_agent'
                            ? (effectiveElevenLabsKeyId ?? null)
                            : nextIsXAI
                              ? (localXAIKeyId ?? latestXAIKeyId)
                              : nextIsGemini
                                ? (localGoogleKeyId ?? latestGoogleKeyId)
                                : null,
                          voice_provider_config: config.voice_provider_config ?? {},
                          model: nextIsXAI
                            ? XAI_VOICE_MODELS.default
                            : nextIsGemini
                              ? GEMINI_LIVE_MODELS.live
                            : config.model.startsWith('grok-voice-') || config.model.startsWith('gemini-')
                              ? OPENAI_MODELS.realtime.default
                              : config.model,
                          voice: nextIsXAI
                            ? 'eve'
                            : nextIsGemini
                              ? (isGeminiVoiceName ? config.voice : 'Puck')
                            : XAI_VOICES.some((voice) => voice.value === config.voice) || isGeminiVoiceName
                              ? 'alloy'
                              : config.voice,
                          voice_sample_rate_hz: nextProvider === 'personaplex'
                            ? (config.voice_sample_rate_hz ?? 24000)
                            : (config.voice_sample_rate_hz ?? null),
                          voice_id: nextProvider === 'personaplex'
                            ? (config.voice_id ?? 'NATF0')
                            : (config.voice_id ?? null)
                        });
                      }}
                      className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    >
                      {VOICE_PROVIDERS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label} — {option.description}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-semibold text-white/80">
                      {isPersonaPlex
                        ? 'PersonaPlex voice ID'
                        : isXAI
                          ? 'Grok voice'
                        : isGemini
                          ? 'Gemini voice'
                        : isElevenLabsTts
                          ? 'ElevenLabs voice ID'
                          : isElevenLabsAgent
                            ? isAppManagedElevenLabs
                              ? 'ElevenLabs voice'
                              : 'Voice override (optional)'
                            : 'Voice'}
                    </label>
                    {isElevenLabs ? (
                      <div className="space-y-2">
                        <input
                          type="search"
                          value={elevenLabsVoiceSearch}
                          onChange={(e) => setElevenLabsVoiceSearch(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && filteredElevenLabsVoices[0]) {
                              e.preventDefault();
                              onConfigChange({ ...config, voice_id: filteredElevenLabsVoices[0].voice_id });
                              setElevenLabsVoiceSearch('');
                            }
                            if (e.key === 'Escape') setElevenLabsVoiceSearch('');
                          }}
                          placeholder="Search voices by name, accent, or style"
                          disabled={!effectiveVoiceProviderKeyId || isLoadingElevenLabsVoices}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        />
                        {elevenLabsVoiceSearch.trim() && (
                          <div
                            role="listbox"
                            aria-label="ElevenLabs voice search results"
                            className="max-h-56 overflow-y-auto rounded-lg border border-cyan-300/25 bg-slate-950 shadow-xl divide-y divide-white/5"
                          >
                            {filteredElevenLabsVoices.length ? filteredElevenLabsVoices.map((voice) => {
                              const details = [voice.category, voice.labels?.accent, voice.labels?.gender]
                                .filter(Boolean)
                                .join(' · ');
                              return (
                                <button
                                  key={voice.voice_id}
                                  type="button"
                                  role="option"
                                  aria-selected={voice.voice_id === config.voice_id}
                                  onClick={() => {
                                    onConfigChange({ ...config, voice_id: voice.voice_id });
                                    setElevenLabsVoiceSearch('');
                                  }}
                                  className={`w-full px-3 py-2 text-left hover:bg-cyan-400/10 transition-colors ${voice.voice_id === config.voice_id ? 'bg-cyan-400/10' : ''}`}
                                >
                                  <span className="block text-sm font-semibold text-white">{voice.name}</span>
                                  <span className="block text-[11px] text-white/50">
                                    {details || voice.description || voice.voice_id}
                                  </span>
                                </button>
                              );
                            }) : (
                              <p className="px-3 py-3 text-xs text-white/50">No matching voices.</p>
                            )}
                          </div>
                        )}
                        <select
                          value={config.voice_id ?? ''}
                          onChange={(e) => onConfigChange({ ...config, voice_id: e.target.value || null })}
                          disabled={!effectiveVoiceProviderKeyId || isLoadingElevenLabsVoices}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        >
                          <option value="">
                            {isLoadingElevenLabsVoices
                              ? 'Loading ElevenLabs voices…'
                              : isElevenLabsAgent && !isAppManagedElevenLabs
                                ? 'Use the Agent default voice'
                                : 'Select an ElevenLabs voice'}
                          </option>
                          {config.voice_id && !elevenLabsVoices.some((voice) => voice.voice_id === config.voice_id) && (
                            <option value={config.voice_id}>Current voice — {config.voice_id}</option>
                          )}
                          {selectedElevenLabsVoice
                            && elevenLabsVoiceSearch.trim()
                            && !filteredElevenLabsVoices.some((voice) => voice.voice_id === selectedElevenLabsVoice.voice_id) && (
                              <option value={selectedElevenLabsVoice.voice_id}>
                                Current: {selectedElevenLabsVoice.name}
                              </option>
                            )}
                          {filteredElevenLabsVoices.map((voice) => {
                            const details = [voice.category, voice.labels?.accent, voice.labels?.gender]
                              .filter(Boolean)
                              .join(' · ');
                            return (
                              <option key={voice.voice_id} value={voice.voice_id}>
                                {voice.name}{details ? ` — ${details}` : ''}
                              </option>
                            );
                          })}
                        </select>
                        {elevenLabsVoicesError && (
                          <p className="text-xs text-rose-300">{elevenLabsVoicesError}</p>
                        )}
                        {!isLoadingElevenLabsVoices && !elevenLabsVoicesError && (
                          <p className="text-[11px] text-white/45">
                            {filteredElevenLabsVoices.length} of {elevenLabsVoices.length} available voices
                          </p>
                        )}
                        {selectedElevenLabsVoice && (
                          <div className="rounded-lg border border-white/10 bg-slate-950/60 p-2 space-y-1.5">
                            <p className="text-xs text-white/70">
                              <span className="font-semibold text-white">{selectedElevenLabsVoice.name}</span>
                              {selectedElevenLabsVoice.description ? ` — ${selectedElevenLabsVoice.description}` : ''}
                            </p>
                            {selectedElevenLabsVoice.preview_url && (
                              <audio
                                key={selectedElevenLabsVoice.preview_url}
                                controls
                                preload="none"
                                src={selectedElevenLabsVoice.preview_url}
                                className="w-full h-8"
                              >
                                Voice preview is not supported by this browser.
                              </audio>
                            )}
                          </div>
                        )}
                      </div>
                    ) : isGemini ? (
                      <div className="space-y-2">
                        <input
                          type="search"
                          value={geminiVoiceSearch}
                          onChange={(e) => setGeminiVoiceSearch(e.target.value)}
                          placeholder={`Search ${geminiVoices.length} Gemini voices`}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        />
                        <select
                          value={normalizeGeminiVoice(config.voice)}
                          onChange={(e) => onConfigChange({ ...config, voice: e.target.value })}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        >
                          {!filteredGeminiVoices.some((voice) => voice.value === normalizeGeminiVoice(config.voice)) && (
                            <option value={normalizeGeminiVoice(config.voice)}>Selected · {normalizeGeminiVoice(config.voice)}</option>
                          )}
                          {filteredGeminiVoices.map((voice) => (
                            <option key={voice.value} value={voice.value}>
                              {voice.label}{voice.description ? ` — ${voice.description}` : ''}
                            </option>
                          ))}
                        </select>
                        {geminiVoicesNote && <p className="text-xs text-white/50">{geminiVoicesNote}</p>}
                      </div>
                    ) : (
                      <select
                        value={isPersonaPlex ? (config.voice_id ?? 'NATF0') : isXAI ? normalizeXAIVoice(config.voice) : config.voice}
                        onChange={(e) => {
                          if (isPersonaPlex) {
                            onConfigChange({ ...config, voice_id: e.target.value });
                          } else {
                            onConfigChange({ ...config, voice: e.target.value });
                          }
                        }}
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      >
                        {isXAI && config.voice && !XAI_VOICES.some((voice) => voice.value === normalizeXAIVoice(config.voice)) && (
                          <option value={config.voice}>Saved voice · {config.voice}</option>
                        )}
                        {(isPersonaPlex ? PERSONAPLEX_VOICE_OPTIONS : isXAI ? XAI_VOICES : isGPTLive ? gptLiveVoiceOptionsFor(config.model) : VOICE_OPTIONS).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label} — {option.description}
                          </option>
                        ))}
                      </select>
                    )}
                    {isXAI && <p className="text-xs text-white/50">28 multilingual voices for Grok Voice 3.0, including Iris, Celeste, Aurora, and Carina.</p>}
                  </div>
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.turn_detection !== null}
                        onChange={() =>
                          onConfigChange({
                            ...config,
                            turn_detection: config.turn_detection
                              ? null
                              : {
                                  type: 'server_vad',
                                  threshold: 0.5,
                                  prefix_padding_ms: 300,
                                  silence_duration_ms: 500
                                }
                          })
                        }
                        className="w-4 h-4 text-cyan-400 border-white/20 rounded focus:ring-cyan-400"
                      />
                      <span className="text-sm font-semibold text-white/80">Voice activity detection</span>
                    </label>
                    <p className="text-xs text-white/50">Let the agent auto-respond when you pause speaking.</p>
                  </div>
                </div>
              </div>
              {isPersonaPlex && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-semibold text-white/80">Persona / role prompt</label>
                    <textarea
                      value={config.voice_persona_prompt ?? ''}
                      onChange={(e) =>
                        onConfigChange({
                          ...config,
                          voice_persona_prompt: e.target.value
                        })
                      }
                      rows={4}
                      placeholder="Describe the persona, role, and context PersonaPlex should adopt."
                      className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white resize-none"
                    />
                    <p className="text-xs text-white/50 mt-1">Used as the PersonaPlex text prompt (streaming speech-to-speech).</p>
                  </div>
                  <div className="space-y-3">
                    <div className="rounded-lg border border-white/10 bg-slate-900/60 px-3 py-2 text-sm text-white/80">
                      Sample rate: {config.voice_sample_rate_hz ?? 24000} Hz
                    </div>
                    <p className="text-xs text-white/50">
                      PersonaPlex runs at 24kHz mono audio. Your gateway should enforce resampling before streaming.
                    </p>
                  </div>
                </div>
              )}
              {isXAI && (
                <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/5 p-4 space-y-3">
                  <div>
                    <label className="text-sm font-semibold text-white/80">Grok conversation language</label>
                    <select
                      value={normalizeXAIVoiceLanguage(config.voice_provider_config?.xai_language)}
                      onChange={(e) => onConfigChange({
                        ...config,
                        voice_provider_config: {
                          ...(config.voice_provider_config ?? {}),
                          xai_language: e.target.value
                        }
                      })}
                      className="mt-1 w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                    >
                      {XAI_VOICE_LANGUAGES.map((language) => (
                        <option key={language.value} value={language.value}>{language.label}</option>
                      ))}
                    </select>
                    <p className="text-xs text-white/50 mt-1">
                      Auto-detect follows the language of each utterance and supports mid-conversation switching.
                    </p>
                  </div>
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                    <div>
                      <p className="text-xs uppercase tracking-[0.2em] text-cyan-200/70">Direct connection</p>
                      <h4 className="text-sm font-semibold text-white">xAI API key</h4>
                      <p className="text-xs text-white/60">
                        The key stays server-side. The browser receives only a short-lived xAI client secret.
                      </p>
                    </div>
                    {latestXAIKey ? (
                      <div className="text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-400/30 rounded-lg px-3 py-1.5">
                        Saved: {latestXAIKey.key_alias} {latestXAIKey.last_four ? `••••${latestXAIKey.last_four}` : ''}
                      </div>
                    ) : (
                      <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-lg px-3 py-1.5">
                        Required before saving this preset
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-white/70">Key label</label>
                      <input
                        value={keyAlias}
                        onChange={(e) => setKeyAlias(e.target.value)}
                        placeholder="Primary, Production, etc."
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        disabled={isSavingKey}
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="text-xs font-semibold text-white/70">API key</label>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder="xai-..."
                          className="flex-1 px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white font-mono"
                          disabled={isSavingKey}
                        />
                        <Button
                          size="sm"
                          onClick={() => handleSaveProviderKey('xai')}
                          disabled={isSavingKey || !apiKey.trim()}
                          className="bg-cyan-500/80 hover:bg-cyan-400 text-white"
                        >
                          {isSavingKey ? 'Saving...' : (latestXAIKey ? 'Update key' : 'Save key')}
                        </Button>
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] text-white/50">Used only by the Supabase function that mints ephemeral xAI credentials.</p>
                  {keyError && <p className="text-xs text-rose-300">{keyError}</p>}
                  {keySuccessMessage && <p className="text-xs text-emerald-200">{keySuccessMessage}</p>}
                </div>
              )}
              {isGemini && (
                <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/5 p-4 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="text-sm font-semibold text-white/80">Speech accent</label>
                      <select
                        value={`${config.voice_provider_config?.speech_language || ''}`}
                        onChange={(e) => onConfigChange({
                          ...config,
                          voice_provider_config: {
                            ...(config.voice_provider_config ?? {}),
                            speech_language: e.target.value
                          }
                        })}
                        className="mt-1 w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      >
                        {GEMINI_SPEECH_LANGUAGES.map((language) => (
                          <option key={language.value} value={language.value}>{language.label}</option>
                        ))}
                      </select>
                      <p className="text-xs text-white/50 mt-1">Pins the voice to a locale, e.g. an Indian or British English accent.</p>
                    </div>
                    <div className="space-y-1">
                      <label className="flex items-center gap-2 cursor-pointer mt-6">
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice_provider_config?.proactive_video)}
                          onChange={(e) => onConfigChange({
                            ...config,
                            voice_provider_config: {
                              ...(config.voice_provider_config ?? {}),
                              proactive_video: e.target.checked
                            }
                          })}
                          className="w-4 h-4 text-cyan-400 border-white/20 rounded focus:ring-cyan-400"
                        />
                        <span className="text-sm font-semibold text-white/80">Proactive video (preview)</span>
                      </label>
                      <p className="text-xs text-white/50">
                        Shares your camera at 1 frame per second while the mic is on. Gemini can speak up when the scene changes. Increases cost.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                    <div>
                      <p className="text-xs uppercase tracking-[0.2em] text-cyan-200/70">Direct connection</p>
                      <h4 className="text-sm font-semibold text-white">Google AI (Gemini) API key</h4>
                      <p className="text-xs text-white/60">
                        The key stays server-side. The browser receives only a single-use Gemini token locked to this agent’s setup.
                      </p>
                    </div>
                    {latestGoogleKey ? (
                      <div className="text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-400/30 rounded-lg px-3 py-1.5">
                        Saved: {latestGoogleKey.key_alias} {latestGoogleKey.last_four ? `••••${latestGoogleKey.last_four}` : ''}
                      </div>
                    ) : (
                      <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-lg px-3 py-1.5">
                        Required before saving this preset
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-white/70">Key label</label>
                      <input
                        value={keyAlias}
                        onChange={(e) => setKeyAlias(e.target.value)}
                        placeholder="Primary, Production, etc."
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                        disabled={isSavingKey}
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="text-xs font-semibold text-white/70">API key</label>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder="AIza..."
                          className="flex-1 px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white font-mono"
                          disabled={isSavingKey}
                        />
                        <Button
                          size="sm"
                          onClick={() => handleSaveProviderKey('google')}
                          disabled={isSavingKey || !apiKey.trim()}
                          className="bg-cyan-500/80 hover:bg-cyan-400 text-white"
                        >
                          {isSavingKey ? 'Saving...' : (latestGoogleKey ? 'Update key' : 'Save key')}
                        </Button>
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] text-white/50">
                    Create one in Google AI Studio. The same key powers Gemini 4 Live Translate on the Live Translation page.
                  </p>
                  {keyError && <p className="text-xs text-rose-300">{keyError}</p>}
                  {keySuccessMessage && <p className="text-xs text-emerald-200">{keySuccessMessage}</p>}
                </div>
              )}
              {isElevenLabs && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2 rounded-xl border border-cyan-400/20 bg-cyan-500/5 p-4 space-y-3">
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                      <div>
                        <p className="text-xs uppercase tracking-[0.2em] text-cyan-200/70">Credentials</p>
                        <h4 className="text-sm font-semibold text-white">ElevenLabs API key</h4>
                        <p className="text-xs text-white/60">
                          The key stays server-side and is exchanged for short-lived provider credentials.
                        </p>
                      </div>
                      {latestElevenLabsKey ? (
                        <div className="text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-400/30 rounded-lg px-3 py-1.5">
                          Saved: {latestElevenLabsKey.key_alias} {latestElevenLabsKey.last_four ? `••••${latestElevenLabsKey.last_four}` : ''}
                        </div>
                      ) : (
                        <div className="text-xs text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-lg px-3 py-1.5">
                          Required before saving this preset
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="text-xs font-semibold text-white/70">Key label</label>
                        <input
                          value={keyAlias}
                          onChange={(e) => setKeyAlias(e.target.value)}
                          placeholder="Primary, Production, etc."
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                          disabled={isSavingKey}
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="text-xs font-semibold text-white/70">API key</label>
                        <div className="flex gap-2">
                          <input
                            type="password"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder="xi-api-key..."
                            className="flex-1 px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white font-mono"
                            disabled={isSavingKey}
                          />
                          <Button
                            size="sm"
                            onClick={() => handleSaveProviderKey('elevenlabs')}
                            disabled={isSavingKey || !apiKey.trim()}
                            className="bg-cyan-500/80 hover:bg-cyan-400 text-white"
                          >
                            {isSavingKey ? 'Saving...' : (latestElevenLabsKey ? 'Update key' : 'Save key')}
                          </Button>
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] text-white/50">Stored server-side and masked after saving.</p>
                    {keyError && <p className="text-xs text-rose-300">{keyError}</p>}
                    {keySuccessMessage && <p className="text-xs text-emerald-200">{keySuccessMessage}</p>}
                  </div>
                  {isElevenLabsAgent && (
                    <div className="md:col-span-2 rounded-xl border border-violet-400/20 bg-violet-500/5 p-4 space-y-4">
                      <div>
                        <p className="text-xs uppercase tracking-[0.2em] text-violet-200/70">Direct agent</p>
                        <h4 className="text-sm font-semibold text-white">ElevenLabs Agent</h4>
                        <p className="text-xs text-white/60">
                          Audio connects directly to ElevenLabs. Choose whether ElevenLabs or this app is the source of truth for the agent profile.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => updateElevenLabsConfig({
                            configuration_authority: 'app_managed',
                            sync_local_instructions: false
                          })}
                          className={`text-left rounded-xl border p-3 transition-colors ${isAppManagedElevenLabs
                            ? 'border-violet-300/70 bg-violet-400/15'
                            : 'border-white/10 bg-slate-900/50 hover:border-white/25'}`}
                        >
                          <span className="block text-sm font-semibold text-white">App-managed profile</span>
                          <span className="block text-xs text-white/55 mt-1">
                            Publish this preset, voice, turn settings, and selected tools to ElevenLabs.
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updateElevenLabsConfig({
                            configuration_authority: 'provider_managed',
                            sync_local_instructions: false
                          })}
                          className={`text-left rounded-xl border p-3 transition-colors ${!isAppManagedElevenLabs
                            ? 'border-violet-300/70 bg-violet-400/15'
                            : 'border-white/10 bg-slate-900/50 hover:border-white/25'}`}
                        >
                          <span className="block text-sm font-semibold text-white">ElevenLabs-managed profile</span>
                          <span className="block text-xs text-white/55 mt-1">
                            Use an agent configured manually in the ElevenLabs dashboard.
                          </span>
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="text-sm font-semibold text-white/80">
                            {isAppManagedElevenLabs ? 'Deployment target (optional)' : 'Agent'}
                          </label>
                          <select
                            value={elevenLabsConfig.agent_id ?? ''}
                            onChange={(e) => updateElevenLabsConfig({ agent_id: e.target.value })}
                            disabled={!effectiveVoiceProviderKeyId || isLoadingElevenLabsAgents}
                            className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                          >
                            <option value="">
                              {isLoadingElevenLabsAgents
                                ? 'Loading agents…'
                                : isAppManagedElevenLabs
                                  ? 'Create a new Agent when published'
                                  : 'Select an ElevenLabs Agent'}
                            </option>
                            {elevenLabsAgents.map((agent) => (
                              <option key={agent.agent_id} value={agent.agent_id}>
                                {agent.name || 'Unnamed agent'} — {agent.agent_id}
                              </option>
                            ))}
                          </select>
                          {elevenLabsAgentsError && (
                            <p className="text-xs text-rose-300 mt-1">{elevenLabsAgentsError}</p>
                          )}
                          {!isLoadingElevenLabsAgents && effectiveVoiceProviderKeyId && elevenLabsAgents.length === 0 && !elevenLabsAgentsError && (
                            <p className="text-xs text-amber-200/90 mt-1">
                              {isAppManagedElevenLabs
                                ? 'No existing Agents found. Publishing will create one.'
                                : 'No Agents were found. Create one in ElevenLabs, then reopen settings to refresh.'}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="text-sm font-semibold text-white/80">Language</label>
                          <input
                            value={elevenLabsConfig.language ?? (isAppManagedElevenLabs ? 'en' : '')}
                            onChange={(e) => updateElevenLabsConfig({ language: e.target.value })}
                            placeholder="For example en"
                            className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-sm font-semibold text-white/80">First message</label>
                        <input
                          value={elevenLabsConfig.first_message ?? ''}
                          onChange={(e) => updateElevenLabsConfig({ first_message: e.target.value })}
                          placeholder={isAppManagedElevenLabs ? 'The opening message for this agent' : 'Optional; use the ElevenLabs Agent default'}
                          className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                        />
                      </div>
                      {isAppManagedElevenLabs ? (
                        <>
                          <div>
                            <label htmlFor="elevenlabs-voice-mode" className="text-sm font-semibold text-white/80">Voice mode / model</label>
                            <select
                              id="elevenlabs-voice-mode"
                              value={elevenLabsConfig.realtime_model ?? ''}
                              onChange={(e) => onConfigChange({
                                ...config,
                                max_response_output_tokens: e.target.value === 'eleven_realtime_v1_max'
                                  && config.max_response_output_tokens !== -1
                                  ? Math.max(1024, config.max_response_output_tokens)
                                  : config.max_response_output_tokens,
                                voice_provider_config: { ...elevenLabsConfig, realtime_model: e.target.value || null }
                              })}
                              className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                            >
                              <option value="">Custom — choose LLM and TTS</option>
                              {ELEVENLABS_REALTIME_MODELS.map((model) => (
                                <option key={model.id} value={model.id}>{model.label}</option>
                              ))}
                            </select>
                            <p className="text-xs text-white/55 mt-1">
                              Mini prioritizes latency and cost. Max reasons through complex instructions and multi-step tools.
                              Realtime manages the LLM, TTS, expressive mode, and ASR; your prompt, voice, and tools still apply.
                              Save and publish to apply this choice. Requires ElevenLabs workspace access to Realtime.
                            </p>
                            {isElevenLabsRealtime && (
                              <p className="text-xs text-amber-200 mt-1">
                                Max requires at least 1,024 response tokens. For HIPAA or Zero Retention Mode, use Max in the US or EU.
                                Max is unavailable in India and Singapore. Agent transfers must stay within Realtime mode.
                              </p>
                            )}
                            {hasInvalidElevenLabsMaxTokens && (
                              <p className="text-xs text-rose-300 mt-1">Set Max response tokens to at least 1,024 before publishing Max.</p>
                            )}
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div>
                              <label className="text-sm font-semibold text-white/80">LLM</label>
                              <select
                                value={elevenLabsConfig.llm ?? 'gpt-5.4-mini'}
                                disabled={isElevenLabsRealtime}
                                onChange={(e) => updateElevenLabsConfig({ llm: e.target.value })}
                                className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                              >
                                <option value="gpt-5.4-mini">GPT-5.4 mini</option>
                                <option value="gpt-5.4">GPT-5.4</option>
                                <option value="gpt-5.6-luna">GPT-5.6 Luna</option>
                                <option value="gpt-5.6-terra">GPT-5.6 Terra</option>
                                <option value="gpt-5.6-sol">GPT-5.6 Sol</option>
                                <option value="gemini-3.5-flash">Gemini 3.5 Flash</option>
                                <option value="claude-sonnet-4-6">Claude Sonnet 4.6</option>
                              </select>
                            </div>
                            <div>
                              <label className="text-sm font-semibold text-white/80">Turn eagerness</label>
                              <select
                                value={elevenLabsConfig.turn_eagerness ?? 'normal'}
                                onChange={(e) => updateElevenLabsConfig({ turn_eagerness: e.target.value })}
                                className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                              >
                                <option value="low">Low — wait longer</option>
                                <option value="normal">Normal</option>
                                <option value="high">High — respond sooner</option>
                              </select>
                            </div>
                            <label className="flex items-center gap-2 cursor-pointer rounded-lg border border-white/10 bg-slate-900/50 px-3 py-2 mt-5">
                              <input
                                type="checkbox"
                                checked={Boolean(elevenLabsConfig.speculative_turn)}
                                onChange={(e) => updateElevenLabsConfig({ speculative_turn: e.target.checked })}
                                className="w-4 h-4 text-violet-400 border-white/20 rounded focus:ring-violet-400"
                              />
                              <span className="text-sm font-semibold text-white/80">Speculative turn</span>
                            </label>
                          </div>
                          {!isElevenLabsRealtime && <div className="rounded-xl border border-violet-300/25 bg-slate-950/50 p-4 space-y-4">
                            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                              <div>
                                <p className="text-sm font-semibold text-white">Voice model & expression</p>
                                <p className="text-xs text-white/55 mt-1">
                                  V3 Conversational enables ElevenLabs Expressive Mode. Flash prioritizes minimum latency.
                                </p>
                              </div>
                              <label className="flex items-center gap-2 cursor-pointer rounded-lg border border-white/10 bg-slate-900/70 px-3 py-2">
                                <input
                                  type="checkbox"
                                  checked={isElevenLabsExpressiveMode}
                                  onChange={(e) => setElevenLabsExpressiveMode(e.target.checked)}
                                  className="w-4 h-4 text-violet-400 border-white/20 rounded focus:ring-violet-400"
                                />
                                <span className="text-sm font-semibold text-white/80">Expressive Mode</span>
                              </label>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                              <div>
                                <label className="text-xs font-semibold text-white/70">TTS model</label>
                                <select
                                  value={isElevenLabsExpressiveMode ? 'eleven_v3' : 'eleven_flash_v2_5'}
                                  onChange={(e) => setElevenLabsExpressiveMode(e.target.value === 'eleven_v3')}
                                  className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                                >
                                  <option value="eleven_v3">V3 Conversational — expressive</option>
                                  <option value="eleven_flash_v2_5">Flash v2.5 — lowest latency</option>
                                </select>
                              </div>
                              <div>
                                <label className="text-xs font-semibold text-white/70">Stability profile</label>
                                <select
                                  value={elevenLabsConfig.voice_settings?.stability ?? 0.5}
                                  onChange={(e) => updateElevenLabsConfig({
                                    voice_settings: {
                                      ...(elevenLabsConfig.voice_settings || {}),
                                      stability: Number(e.target.value)
                                    }
                                  })}
                                  className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                                >
                                  <option value={0.35}>Expressive — 0.35</option>
                                  <option value={0.5}>Balanced — 0.50</option>
                                  <option value={0.75}>Consistent — 0.75</option>
                                </select>
                              </div>
                              <div>
                                <label className="text-xs font-semibold text-white/70">Speaking speed</label>
                                <select
                                  value={elevenLabsConfig.voice_settings?.speed ?? 1}
                                  onChange={(e) => updateElevenLabsConfig({
                                    voice_settings: {
                                      ...(elevenLabsConfig.voice_settings || {}),
                                      speed: Number(e.target.value)
                                    }
                                  })}
                                  className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-violet-400/60 focus:border-violet-300 bg-slate-900 text-sm text-white"
                                >
                                  <option value={0.9}>Measured — 0.90×</option>
                                  <option value={1}>Natural — 1.00×</option>
                                  <option value={1.1}>Energetic — 1.10×</option>
                                </select>
                              </div>
                            </div>

                            {isElevenLabsExpressiveMode && (
                              <div className="rounded-lg border border-emerald-400/20 bg-emerald-500/5 p-3">
                                <p className="text-xs font-semibold text-emerald-100">A/B expression check</p>
                                <p className="text-xs text-white/50 mt-1 mb-3">
                                  Start the agent and send both prompts. Keep the voice and all other settings unchanged.
                                </p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                  {(['neutral', 'expressive'] as const).map((variant) => (
                                    <button
                                      key={variant}
                                      type="button"
                                      onClick={() => void copyExpressionTest(variant)}
                                      className="text-left rounded-lg border border-white/10 bg-slate-900/70 p-3 hover:border-violet-300/40 transition-colors"
                                    >
                                      <span className="flex items-center justify-between gap-2 text-xs font-semibold text-white/80 capitalize">
                                        {variant} prompt
                                        <Copy className="w-3 h-3 text-white/45" />
                                      </span>
                                      <span className="block text-[11px] text-white/50 mt-1">
                                        {ELEVENLABS_EXPRESSION_TESTS[variant]}
                                      </span>
                                      {copiedExpressionTest === variant && (
                                        <span className="block text-[11px] text-emerald-200 mt-1">Copied</span>
                                      )}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>}
                          <div className="rounded-xl border border-violet-300/25 bg-slate-950/50 p-4 space-y-3">
                            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2">
                                  <p className="text-sm font-semibold text-white">ElevenLabs deployment</p>
                                  <Badge variant={isElevenLabsSyncStale ? 'warning' : 'secondary'}>
                                    {isElevenLabsSyncStale ? 'Publish needed' : 'In sync'}
                                  </Badge>
                                </div>
                                <p className="text-xs text-white/55 mt-1">
                                  Your saved prompt, voice, model, pacing, and selected client tools are compiled into the remote Agent.
                                </p>
                                {elevenLabsSyncedAt && (
                                  <p className="text-[11px] text-white/45 mt-1">
                                    Last published {new Date(elevenLabsSyncedAt).toLocaleString()} · {elevenLabsSync.tool_count ?? 0} tools
                                  </p>
                                )}
                                {(elevenLabsSync.effective_realtime_model || elevenLabsSync.effective_tts_model_id) && (
                                  <p className="text-[11px] text-violet-200/80 mt-1 font-mono">
                                    Effective model: {elevenLabsSync.effective_realtime_model || elevenLabsSync.effective_tts_model_id}
                                    {elevenLabsSync.remote_version_id ? ` · Version ${elevenLabsSync.remote_version_id}` : ''}
                                  </p>
                                )}
                              </div>
                              <Button
                                size="sm"
                                onClick={handlePublishElevenLabs}
                                disabled={isPublishingElevenLabs || !activeConfigId || hasUnsavedChanges || !effectiveVoiceProviderKeyId || hasInvalidElevenLabsMaxTokens}
                                className="bg-violet-400 text-slate-950 hover:bg-violet-300"
                              >
                                <UploadCloud className="w-3 h-3" />
                                {isPublishingElevenLabs
                                  ? 'Publishing…'
                                  : elevenLabsConfig.agent_id
                                    ? 'Publish changes'
                                    : 'Create & publish'}
                              </Button>
                            </div>
                            {!activeConfigId && <p className="text-xs text-amber-200">Save this preset to enable publishing.</p>}
                            {hasUnsavedChanges && activeConfigId && <p className="text-xs text-amber-200">Save changes before publishing.</p>}
                            {elevenLabsPublishError && <p className="text-xs text-rose-300">{elevenLabsPublishError}</p>}
                            {elevenLabsPublishSuccess && <p className="text-xs text-emerald-200">{elevenLabsPublishSuccess}</p>}
                          </div>
                        </>
                      ) : (
                        <label className="flex items-start gap-2 cursor-pointer rounded-lg border border-white/10 bg-slate-900/50 px-3 py-2">
                          <input
                            type="checkbox"
                            checked={elevenLabsConfig.sync_local_instructions === true}
                            onChange={(e) => updateElevenLabsConfig({ sync_local_instructions: e.target.checked })}
                            className="w-4 h-4 mt-0.5 text-violet-400 border-white/20 rounded focus:ring-violet-400"
                          />
                          <span>
                            <span className="block text-sm font-semibold text-white/80">Apply runtime overrides from this preset</span>
                            <span className="block text-xs text-white/50">
                              Requires prompt, first-message, language, and voice overrides in the ElevenLabs Agent security settings.
                            </span>
                          </span>
                        </label>
                      )}
                    </div>
                  )}
                  {isElevenLabsTts && (
                    <>
                  <div className="space-y-3">
                    <label className="flex items-center gap-2 cursor-pointer rounded-lg border border-white/10 bg-slate-900/50 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={isElevenLabsExpressiveMode}
                        onChange={(e) => setElevenLabsExpressiveMode(e.target.checked)}
                        className="w-4 h-4 text-cyan-400 border-white/20 rounded focus:ring-cyan-400"
                      />
                      <span className="text-sm font-semibold text-white/80">Expressive mode (Eleven v3)</span>
                    </label>
                    {isElevenLabsExpressiveMode && (
                      <p className="text-xs text-amber-200/90">
                        Expressive mode increases latency and is best for premium/non-realtime responses.
                      </p>
                    )}
                    <div>
                      <label className="text-sm font-semibold text-white/80">Model ID</label>
                      <input
                        value={elevenLabsConfig.model_id ?? (isElevenLabsExpressiveMode ? 'eleven_v3' : 'eleven_flash_v2_5')}
                        onChange={(e) => updateElevenLabsConfig({ model_id: e.target.value })}
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="text-sm font-semibold text-white/80">Output format</label>
                      <select
                        value={elevenLabsConfig.output_format ?? 'pcm_24000'}
                        onChange={(e) => updateElevenLabsConfig({ output_format: e.target.value })}
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      >
                        <option value="pcm_16000">PCM 16kHz</option>
                        <option value="pcm_22050">PCM 22.05kHz</option>
                        <option value="pcm_24000">PCM 24kHz</option>
                        <option value="pcm_44100">PCM 44.1kHz</option>
                      </select>
                    </div>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <label className="text-sm font-semibold text-white/80">Stability (0-1)</label>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        value={elevenLabsConfig.voice_settings?.stability ?? 0.5}
                        onChange={(e) => updateElevenLabsConfig({
                          voice_settings: {
                            ...(elevenLabsConfig.voice_settings || {}),
                            stability: Number(e.target.value || 0.5)
                          }
                        })}
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="text-sm font-semibold text-white/80">Similarity Boost (0-1)</label>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        value={elevenLabsConfig.voice_settings?.similarity_boost ?? 0.75}
                        onChange={(e) => updateElevenLabsConfig({
                          voice_settings: {
                            ...(elevenLabsConfig.voice_settings || {}),
                            similarity_boost: Number(e.target.value || 0.75)
                          }
                        })}
                        className="w-full px-3 py-2 border border-white/10 rounded-lg focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300 bg-slate-900 text-sm text-white"
                      />
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(elevenLabsConfig.voice_settings?.use_speaker_boost ?? false)}
                        onChange={(e) => updateElevenLabsConfig({
                          voice_settings: {
                            ...(elevenLabsConfig.voice_settings || {}),
                            use_speaker_boost: e.target.checked
                          }
                        })}
                        className="w-4 h-4 text-cyan-400 border-white/20 rounded focus:ring-cyan-400"
                      />
                      <span className="text-sm font-semibold text-white/80">Use speaker boost (adds latency)</span>
                    </label>
                  </div>
                    </>
                  )}
                </div>
              )}
            </CardHeader>
          </Card>

          <Card className="border-white/10 shadow-[0_12px_40px_rgba(3,6,15,0.5)]">
            <CardHeader className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 text-white flex items-center justify-center border border-white/10">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <p className="text-xs uppercase text-white/50 tracking-[0.2em]">Automations</p>
                  <h3 className="text-lg font-semibold text-white">Tools & n8n workflows</h3>
                  <p className="text-sm text-white/60">
                    Choose which MCP tools and n8n webhooks the agent can call. Changes save immediately to the preset.
                  </p>
                </div>
              </div>
              <ToolSelectionPanel configId={activeConfigId} onToolsChanged={onToolsChanged} />
            </CardHeader>
          </Card>

          <div className="flex items-center justify-between text-xs text-white/50 px-1">
            <span className="flex items-center gap-1">
              <BadgeCheck className="w-4 h-4 text-emerald-300" />
              Provider key: {providerKeyId || 'Not set'}
            </span>
            <span>
              Created: {activePreset?.created_at ? new Date(activePreset.created_at).toLocaleString() : '—'}
            </span>
          </div>
      </div>
    </div>
  );

  const instructionsDialog = showInstructionsDialog ? (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-md sm:p-8"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setShowInstructionsDialog(false);
      }}
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="system-instructions-dialog-title"
        className="flex h-[82vh] max-h-[840px] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950/95 shadow-[0_30px_100px_rgba(0,0,0,0.7)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4 sm:px-7">
          <div>
            <p className="text-xs uppercase tracking-[0.22em] text-cyan-200/70">Agent behavior</p>
            <h2 id="system-instructions-dialog-title" className="mt-1 text-xl font-semibold text-white font-display">
              System instructions
            </h2>
            <p className="mt-1 text-sm text-white/50">Read and edit the complete prompt in a focused view.</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="hidden text-[11px] sm:inline-flex">
              {wordCount.toLocaleString()} words · {characterCount.toLocaleString()} characters
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowInstructionsDialog(false)}
              className="text-white/70 hover:bg-white/10 hover:text-white"
              aria-label="Close system instructions"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 p-5 sm:p-7">
          <textarea
            autoFocus
            value={config.instructions}
            onChange={(event) => onConfigChange({ ...config, instructions: event.target.value })}
            className="min-h-0 flex-1 resize-none rounded-xl border border-white/10 bg-slate-900/90 px-5 py-4 font-mono text-sm leading-7 text-white shadow-inner outline-none transition focus:border-cyan-300/70 focus:ring-2 focus:ring-cyan-400/40"
            placeholder="Define the persona, boundaries, and style..."
            aria-label="System instructions editor"
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-white/45">
              Changes stay in sync with the agent configuration. Press Esc or click outside to close.
            </p>
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleResetToDefault}
                className="text-white/65 hover:bg-white/5 hover:text-cyan-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset to default
              </Button>
              <Button type="button" size="sm" onClick={() => setShowInstructionsDialog(false)}>
                Done
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  ) : null;

  if (embedded) {
    return (
      <>
        <div className="h-full w-full bg-slate-950/40 text-white">
          {content}
        </div>
        {instructionsDialog}
      </>
    );
  }

  return (
    <>
      <RightPanel
        isOpen={isOpen}
        onClose={onClose}
        title="Agent Configuration"
        subtitle={hasUnsavedChanges ? 'Unsaved changes' : activePreset?.name || 'New preset'}
        width="920px"
      >
        {content}
      </RightPanel>
      {instructionsDialog}
    </>
  );
}
