import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAudioManager, AudioManager } from '../lib/audio-manager';
import { RealtimeAPIClient, AgentState } from '../lib/realtime-client';
import { PersonaPlexVoiceAdapter } from '../lib/voice-adapters/personaplex-adapter';
import { ElevenLabsVoiceAdapter } from '../lib/voice-adapters/elevenlabs-adapter';
import { ElevenLabsAgentAdapter } from '../lib/voice-adapters/elevenlabs-agent-adapter';
import type { VoiceAdapter } from '../lib/voice-adapters/types';
import { executeTool, registerToolsFromServer } from '../lib/tools-registry';
import type { RealtimeConfig } from '../types/voice-agent';
import { buildEmbedFunctionUrl, resolveEmbedApiBase, resolveEmbedUsageBase } from './embed-api';
import { requestPersonaPlexEmbedToken } from './personaplex-gateway';
import { requestElevenLabsEmbedToken } from './elevenlabs-gateway';
import { requestElevenLabsAgentEmbedSignedUrl } from '../lib/elevenlabs-agent';
import { formatA2UIEventMessage, type A2UIEvent } from '../lib/a2ui';
import { OPENAI_MODELS } from '../../shared/openai-models';

type TranscriptBuffers = {
  user: Record<string, string>;
  assistant: Record<string, string>;
  activeUserId: string | null;
  activeAssistantId: string | null;
};

export type VoiceEmbedAppearance = {
  logo_url?: string | null;
  brand_name?: string | null;
  accent_color?: string | null;
  background_color?: string | null;
  surface_color?: string | null;
  text_color?: string | null;
  button_color?: string | null;
  button_text_color?: string | null;
  helper_text_color?: string | null;
  corner_radius?: number | null;
  font_family?: string | null;
  wave_color?: string | null;
  bubble_color?: string | null;
};

export type VoiceEmbedMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  thinking?: boolean;
};

export type UseVoiceEmbedResult = {
  agentMeta: {
    name: string;
    summary?: string | null;
    voice?: string | null;
    voice_provider?: 'openai_realtime' | 'xai_realtime' | 'gemini_live' | 'personaplex' | 'elevenlabs_tts' | 'elevenlabs_agent' | null;
    a2ui_enabled?: boolean;
  } | null;
  isLoadingMeta: boolean;
  isInitializing: boolean;
  isConnected: boolean;
  isRecording: boolean;
  agentState: AgentState;
  waveformData: Uint8Array | null;
  volume: number;
  messages: VoiceEmbedMessage[];
  liveUserTranscript: string;
  liveAssistantTranscript: string;
  error: string | null;
  fallbackReason: string | null;
  sessionId: string | null;
  agentConfigId: string | null;
  rtcEnabled: boolean;
  appearance: VoiceEmbedAppearance | null;
  toggleRecording: () => Promise<void>;
  stopSession: () => void;
  resetConversation: () => void;
  sendA2UIEvent: (event: A2UIEvent) => void;
};

const REQUEST_HEADERS = {
  'Content-Type': 'application/json'
};
const SUPPORTED_REALTIME_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
const DEFAULT_TURN_DETECTION: NonNullable<RealtimeConfig['turn_detection']> = {
  type: 'server_vad',
  threshold: 0.75,
  prefix_padding_ms: 150,
  silence_duration_ms: 700
};
const sanitizeVoice = (voice?: string | null) => {
  if (!voice) return 'alloy';
  const normalized = voice.toLowerCase();
  return SUPPORTED_REALTIME_VOICES.includes(normalized) ? normalized : 'alloy';
};
const resolveTurnDetection = (raw: any): RealtimeConfig['turn_detection'] => {
  if (raw === null) return null;
  if (typeof raw === 'undefined') return DEFAULT_TURN_DETECTION;
  if (raw.type !== 'server_vad') return DEFAULT_TURN_DETECTION;
  return {
    type: 'server_vad',
    threshold: raw.threshold ?? DEFAULT_TURN_DETECTION.threshold,
    prefix_padding_ms: raw.prefix_padding_ms ?? DEFAULT_TURN_DETECTION.prefix_padding_ms,
    silence_duration_ms: raw.silence_duration_ms ?? DEFAULT_TURN_DETECTION.silence_duration_ms
  };
};
const EMBED_LOG_PREFIX = '[voice-embed]';

export function useVoiceEmbedSession(publicId: string): UseVoiceEmbedResult {
  const [agentMeta, setAgentMeta] = useState<UseVoiceEmbedResult['agentMeta']>(null);
  const [isLoadingMeta, setIsLoadingMeta] = useState(true);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [agentState, setAgentState] = useState<AgentState>('idle');
  const [waveformData, setWaveformData] = useState<Uint8Array | null>(null);
  const [volume, setVolume] = useState(0);
  const [messages, setMessages] = useState<VoiceEmbedMessage[]>([]);
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [liveAssistantTranscript, setLiveAssistantTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [rtcEnabled, setRtcEnabled] = useState(true);
  const [agentConfigId, setAgentConfigId] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<VoiceEmbedAppearance | null>(null);

  const audioManagerRef = useRef<AudioManager | null>(null);
  const realtimeClientRef = useRef<VoiceAdapter | null>(null);
  const waveformIntervalRef = useRef<number | null>(null);
  const transcriptsRef = useRef<TranscriptBuffers>({
    user: {},
    assistant: {},
    activeUserId: null,
    activeAssistantId: null
  });
  const apiBase = useMemo(() => resolveEmbedApiBase(), []);
  const voiceEmbedUrl = useMemo(
    () => buildEmbedFunctionUrl(apiBase, 'voice-ephemeral-key'),
    [apiBase]
  );
  const usageBase = useMemo(() => resolveEmbedUsageBase(), []);
  const embedUsageUrl = useMemo(
    () => buildEmbedFunctionUrl(usageBase || apiBase, 'embed-usage'),
    [apiBase, usageBase]
  );
  const sessionStorageKey = useMemo(() => `va-voice-embed-session-${publicId}`, [publicId]);
  const clientSessionIdRef = useRef<string | null>(null);
  const userMicIntentRef = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  const agentConfigIdRef = useRef<string | null>(null);
  const modelRef = useRef<string | null>(null);
  const loadedToolsConfigRef = useRef<string | null>(null);
  const lastUserTextRef = useRef<string>('');
  const agentMetaRef = useRef<UseVoiceEmbedResult['agentMeta']>(null);
  const usageHandledRef = useRef(false);
  const usageBaseWarnedRef = useRef(false);
  const assistantTextBufferRef = useRef('');
  const usedAssistantTextRef = useRef(false);

  const updateSessionId = useCallback((value: string | null) => {
    sessionIdRef.current = value;
    setSessionId(value);
  }, []);

  const updateAgentConfigId = useCallback((value: string | null) => {
    agentConfigIdRef.current = value;
    setAgentConfigId(value);
  }, []);
  const hasActiveSessionRef = useRef(false);

  useEffect(() => {
    try {
      const cached = sessionStorageKey ? window.localStorage.getItem(sessionStorageKey) : null;
      if (cached) {
        clientSessionIdRef.current = cached;
      } else {
        const nextId = crypto.randomUUID();
        clientSessionIdRef.current = nextId;
        if (sessionStorageKey) {
          window.localStorage.setItem(sessionStorageKey, nextId);
        }
      }
    } catch (storageError) {
      console.warn('[voice-embed] failed to initialize session storage', storageError);
    }
  }, [sessionStorageKey]);

  const cleanupWaveformInterval = useCallback(() => {
    if (waveformIntervalRef.current) {
      window.clearInterval(waveformIntervalRef.current);
      waveformIntervalRef.current = null;
    }
  }, []);

  /**
   * Full audio shutdown: stop mic, stop playback, and close audio resources.
   * Used for explicit user stops, session end, or disconnects.
   */
  const stopAudioCapture = useCallback(
    (options?: { reason?: string }) => {
      console.debug(EMBED_LOG_PREFIX, 'Stopping audio capture (full)', {
        reason: options?.reason
      });

      if (realtimeClientRef.current?.stopCapture) {
        realtimeClientRef.current.stopCapture();
      } else if (audioManagerRef.current) {
        audioManagerRef.current.stopCapture();
      }

      if (audioManagerRef.current) {
        audioManagerRef.current.stopPlayback();
        audioManagerRef.current.close();
      }

      cleanupWaveformInterval();
      setIsRecording(false);
      setWaveformData(null);
      setVolume(0);
    },
    [cleanupWaveformInterval]
  );

  const disconnectRealtime = useCallback(() => {
    if (realtimeClientRef.current) {
      realtimeClientRef.current.disconnect();
      realtimeClientRef.current = null;
    }
  }, []);

  const resetTranscripts = useCallback(() => {
    transcriptsRef.current = {
      user: {},
      assistant: {},
      activeUserId: null,
      activeAssistantId: null
    };
    setLiveAssistantTranscript('');
    setLiveUserTranscript('');
  }, []);

  const resetConversation = useCallback(() => {
    resetTranscripts();
    setMessages([]);
    setError(null);
    updateSessionId(null);
  }, [resetTranscripts, updateSessionId]);

  const sendA2UIEvent = useCallback((event: A2UIEvent) => {
    const client = realtimeClientRef.current;
    if (!client || typeof client.sendUserMessage !== 'function') {
      setError('A2UI events are not supported for this session.');
      return;
    }
    const content = formatA2UIEventMessage(event);
    client.sendUserMessage(content);
    const nextMessage: VoiceEmbedMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      createdAt: new Date().toISOString()
    };
    setMessages((prev) => [
      ...prev,
      nextMessage
    ].slice(-30));
  }, []);

  function attachRealtimeHandlers(client: VoiceAdapter, audioManager: AudioManager) {
    client.on('connected', () => {
      console.debug(EMBED_LOG_PREFIX, 'Realtime connected');
      setIsConnected(true);
      setAgentState('idle');
    });

    client.on('disconnected', () => {
      console.warn(EMBED_LOG_PREFIX, 'Realtime disconnected');
      setIsConnected(false);
      setAgentState('idle');
      stopAudioCapture({ reason: 'socket-disconnected' });
    });

    client.on('agent_state', (event) => {
      console.debug(EMBED_LOG_PREFIX, 'Agent state update', {
        next: event.state,
        reason: event.reason,
        userIntent: userMicIntentRef.current
      });

      setAgentState(event.state);

      if (event.state === 'listening') {
        audioManager.stopPlayback();
      }
    });

    client.on('audio.delta', async (event: { delta: string }) => {
      try {
        console.debug(EMBED_LOG_PREFIX, 'Audio delta received', {
          chunkBytes: event.delta?.length || 0
        });
        await audioManager.playAudioData(event.delta);
      } catch (playError) {
        console.warn('[voice-embed] failed to play audio chunk', playError);
      }
    });

    client.on('audio.done', () => {
      console.debug(EMBED_LOG_PREFIX, 'Audio stream completed');
      // Do not stop playback here; let queued buffers finish naturally.
    });

    client.on('error', (event: any) => {
      const message = event?.error || 'Realtime error';
      console.error('[voice-embed] realtime error', message);
      setError(typeof message === 'string' ? message : JSON.stringify(message));
    });

    client.on('transcript.delta', (event: any) => {
      const isUser = event.role === 'user';
      if (!isUser && assistantTextBufferRef.current.length > 0) {
        return;
      }
      const buffers = isUser ? transcriptsRef.current.user : transcriptsRef.current.assistant;
      const activeId = isUser ? transcriptsRef.current.activeUserId : transcriptsRef.current.activeAssistantId;
      const fallbackId = isUser ? 'user-default' : 'assistant-default';
      const itemId = event.itemId || activeId || fallbackId;

      if (isUser) {
        transcriptsRef.current.activeUserId = itemId;
      } else {
        transcriptsRef.current.activeAssistantId = itemId;
      }

      buffers[itemId] = (buffers[itemId] || '') + (event.delta || '');
      if (isUser) {
        setLiveUserTranscript(buffers[itemId]);
        lastUserTextRef.current = buffers[itemId];
      } else {
        setLiveAssistantTranscript(buffers[itemId]);
      }
    });

    client.on('transcript.done', async (event: any) => {
      const isUser = event.role === 'user';
      if (!isUser && usedAssistantTextRef.current) {
        if (transcriptsRef.current.activeAssistantId) {
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
        return;
      }
      const buffers = isUser ? transcriptsRef.current.user : transcriptsRef.current.assistant;
      const activeId = isUser ? transcriptsRef.current.activeUserId : transcriptsRef.current.activeAssistantId;
      const itemId = event.itemId || activeId || (isUser ? 'user-default' : 'assistant-default');
      const transcriptText = event.transcript || buffers[itemId] || '';

      if (!transcriptText.trim()) {
        delete buffers[itemId];
        if (isUser && transcriptsRef.current.activeUserId === itemId) {
          transcriptsRef.current.activeUserId = null;
          setLiveUserTranscript('');
        }
        if (!isUser && transcriptsRef.current.activeAssistantId === itemId) {
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
        return;
      }

      if (isUser) {
        const nextMessage: VoiceEmbedMessage = {
          id: crypto.randomUUID(),
          role: 'user',
          content: transcriptText,
          createdAt: new Date().toISOString()
        };
        setMessages((prev) => [...prev, nextMessage].slice(-30));
        lastUserTextRef.current = transcriptText;
      }

      delete buffers[itemId];
      if (isUser) {
        if (transcriptsRef.current.activeUserId === itemId) {
          transcriptsRef.current.activeUserId = null;
          setLiveUserTranscript('');
        }
      } else {
        const nextMessage: VoiceEmbedMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: transcriptText,
          createdAt: new Date().toISOString()
        };
        setMessages((prev) => [...prev, nextMessage].slice(-30));
        if (transcriptsRef.current.activeAssistantId === itemId) {
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
      }
    });

    client.on('transcript.reset', (event: any) => {
      if (event.role === 'user') {
        transcriptsRef.current.user = {};
        transcriptsRef.current.activeUserId = null;
        setLiveUserTranscript('');
      } else {
        if (assistantTextBufferRef.current.length > 0) {
          return;
        }
        transcriptsRef.current.assistant = {};
        transcriptsRef.current.activeAssistantId = null;
        setLiveAssistantTranscript('');
      }
    });

    client.on('text.delta', (event: any) => {
      assistantTextBufferRef.current += event.delta || '';
      setLiveAssistantTranscript(assistantTextBufferRef.current);
    });

    client.on('text.done', async (event: any) => {
      const transcriptText = (event.text || assistantTextBufferRef.current || '').trim();
      assistantTextBufferRef.current = '';
      if (!transcriptText) return;
      usedAssistantTextRef.current = true;
      const nextMessage: VoiceEmbedMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: transcriptText,
        createdAt: new Date().toISOString()
      };
      setMessages((prev) => [...prev, nextMessage].slice(-30));
      setLiveAssistantTranscript('');
    });

    client.on('response.created', () => {
      setAgentState('thinking');
      usageHandledRef.current = false;
      assistantTextBufferRef.current = '';
      usedAssistantTextRef.current = false;
    });

    const reportUsage = async (usage: any) => {
      if (usageHandledRef.current) return;
      const sessionIdValue = sessionIdRef.current;
      if (!usage || !embedUsageUrl || !publicId || !sessionIdValue) return;
      if (!usageBaseWarnedRef.current) {
        const supabaseBase = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || '';
        if (supabaseBase) {
          try {
            const usageOrigin = new URL(embedUsageUrl).origin;
            const supabaseOrigin = new URL(supabaseBase).origin;
            if (usageOrigin !== supabaseOrigin) {
              usageBaseWarnedRef.current = true;
              console.warn('[voice-embed] embed-usage URL does not match Supabase origin', {
                usageOrigin,
                supabaseOrigin
              });
            }
          } catch {
            // ignore malformed URLs
          }
        }
      }
      usageHandledRef.current = true;
      try {
        await fetch(embedUsageUrl, {
          method: 'POST',
          headers: REQUEST_HEADERS,
          body: JSON.stringify({
            public_id: publicId,
            session_id: sessionIdValue,
            model: modelRef.current,
            usage
          })
        });
      } catch (err) {
        console.warn('[voice-embed] failed to record usage', err);
      }
    };

    client.on('response.done', (event: any) => {
      setAgentState('idle');
      setLiveAssistantTranscript('');
      reportUsage(event?.response?.usage);
    });

    client.on('usage.reported', (event: any) => {
      reportUsage(event?.usage);
    });

    client.on('function_call', async (event: any) => {
      const call = event?.call || {};
      const callId: string | undefined = call.id;
      const toolName: string | undefined = call.name;
      if (!toolName) {
        console.warn(EMBED_LOG_PREFIX, 'Function call missing tool name', { event });
        return;
      }

      let parsedArgs: Record<string, any> = {};
      try {
        if (typeof call.arguments === 'string') {
          parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
        } else if (call.arguments && typeof call.arguments === 'object') {
          parsedArgs = call.arguments;
        }
      } catch (parseError) {
        console.warn(EMBED_LOG_PREFIX, 'Failed to parse function call arguments', {
          toolName,
          raw: call.arguments,
          error: parseError
        });
      }

      const currentSessionId = sessionIdRef.current;
      if (!currentSessionId) {
        const message = 'Voice session missing for tool execution';
        console.warn(EMBED_LOG_PREFIX, message, { toolName });
        client.sendFunctionCallOutput(callId || crypto.randomUUID(), { error: message });
        return;
      }
      try {
        console.debug(EMBED_LOG_PREFIX, 'Executing tool for realtime function call', {
          toolName,
          parsedArgs,
          sessionId: currentSessionId
        });
        const result = await executeTool(toolName, parsedArgs, {
          sessionId: currentSessionId
        });
        client.sendFunctionCallOutput(callId || crypto.randomUUID(), result);
      } catch (toolError: any) {
        const message = toolError?.message || 'Tool execution failed';
        console.error(EMBED_LOG_PREFIX, 'Tool execution error', {
          toolName,
          error: message
        });
        setError(message);
        client.sendFunctionCallOutput(callId || crypto.randomUUID(), { error: message });
      }
    });
  }

  const ensureSession = useCallback(async () => {
    if (realtimeClientRef.current && audioManagerRef.current) {
      console.debug(EMBED_LOG_PREFIX, 'ensureSession noop - existing client');
      return;
    }
    console.debug(EMBED_LOG_PREFIX, 'ensureSession start', {
      publicId,
      hasClient: !!realtimeClientRef.current
    });
    setIsInitializing(true);
    setError(null);
    try {
      if (!voiceEmbedUrl) {
        throw new Error('Embed API base is missing');
      }
      const response = await fetch(voiceEmbedUrl, {
        method: 'POST',
        headers: REQUEST_HEADERS,
        body: JSON.stringify({
          public_id: publicId,
          client_session_id: clientSessionIdRef.current || undefined
        })
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to create realtime session');
      }
      updateSessionId(json.session_id || null);
      const nextConfigId: string | null = json?.agent?.id || agentConfigIdRef.current || null;
      updateAgentConfigId(nextConfigId);
      if (json?.tools) {
        registerToolsFromServer(json.tools);
        loadedToolsConfigRef.current = nextConfigId;
      } else if (loadedToolsConfigRef.current !== nextConfigId) {
        registerToolsFromServer([]);
        loadedToolsConfigRef.current = nextConfigId;
      }
      setRtcEnabled(Boolean(json?.settings?.rtc_enabled ?? true));
      setAppearance((json?.settings?.appearance as VoiceEmbedAppearance) || null);
      const provider = json?.agent?.voice_provider || 'openai_realtime';
      if (provider === 'personaplex' && !json?.agent?.voice_id) {
        throw new Error('PersonaPlex voice_id is missing for this embed preset');
      }
      if (provider === 'elevenlabs_tts') {
        if (!json?.agent?.voice_id) {
          throw new Error('ElevenLabs voice_id is missing for this embed preset');
        }
        if (!json?.token) {
          throw new Error('OpenAI realtime token is missing for ElevenLabs embed session');
        }
      }
      if (provider === 'xai_realtime' && !json?.token) {
        throw new Error('xAI realtime token is missing for this embed session');
      }
      const resolvedVoice = provider === 'personaplex'
        ? (json?.agent?.voice_id || null)
        : provider === 'elevenlabs_tts' || provider === 'elevenlabs_agent'
          ? (json?.agent?.voice_id || null)
          : provider === 'xai_realtime'
            ? (json?.agent?.voice || 'eve')
            : sanitizeVoice(json?.agent?.voice || null);
      setAgentMeta((prev) => ({
        name: json?.agent?.name || prev?.name || 'Voice Agent',
        summary: json?.agent?.summary || prev?.summary || null,
        voice: resolvedVoice || prev?.voice || null,
        voice_provider: provider,
        a2ui_enabled: Boolean(json?.agent?.a2ui_enabled)
      }));
      agentMetaRef.current = {
        name: json?.agent?.name || 'Voice Agent',
        summary: json?.agent?.summary || null,
        voice: resolvedVoice,
        voice_provider: provider,
        a2ui_enabled: Boolean(json?.agent?.a2ui_enabled)
      };

      const realtimeConfig: RealtimeConfig = {
        model: json?.agent?.model || OPENAI_MODELS.realtime.default,
        voice: provider === 'xai_realtime' ? (json?.agent?.voice || 'eve') : sanitizeVoice(json?.agent?.voice),
        voice_provider: provider,
        voice_provider_config: json?.agent?.voice_provider_config ?? {},
        voice_persona_prompt: json?.agent?.voice_persona_prompt ?? null,
        voice_id: json?.agent?.voice_id ?? null,
        voice_sample_rate_hz: json?.agent?.voice_sample_rate_hz ?? null,
        a2ui_enabled: Boolean(json?.agent?.a2ui_enabled),
        instructions: json?.agent?.instructions || 'You are a helpful AI voice assistant.',
        temperature: 0.8,
        max_response_output_tokens: 1024,
        turn_detection: resolveTurnDetection(json?.agent?.turn_detection)
      };

      const audioManager = getAudioManager();
      let realtimeClient: VoiceAdapter;
      if (provider === 'personaplex') {
        const gateway = await requestPersonaPlexEmbedToken({
          publicId,
          sessionId: json.session_id,
          origin: window.location.origin
        });
        realtimeClient = new PersonaPlexVoiceAdapter(realtimeConfig, {
          gatewayUrl: gateway.gateway_ws_url,
          token: gateway.token,
          agentId: nextConfigId || '',
          sessionId: json.session_id
        });
      } else if (provider === 'elevenlabs_tts') {
        const gateway = await requestElevenLabsEmbedToken({
          publicId,
          sessionId: json.session_id,
          origin: window.location.origin
        });
        realtimeClient = new ElevenLabsVoiceAdapter(realtimeConfig, {
          gatewayUrl: gateway.gateway_ws_url,
          token: gateway.token,
          agentId: nextConfigId || '',
          sessionId: json.session_id
        }, {
          apiKey: json.token
        });
      } else if (provider === 'elevenlabs_agent') {
        realtimeClient = new ElevenLabsAgentAdapter(realtimeConfig, {
          getSignedUrl: () => requestElevenLabsAgentEmbedSignedUrl({
            publicId,
            sessionId: json.session_id,
            origin: window.location.origin
          })
        });
      } else if (provider === 'xai_realtime') {
        realtimeClient = new RealtimeAPIClient(realtimeConfig, {
          apiKey: json.token,
          provider: 'xai',
          allowInterruptions: true
        });
      } else {
        const useWebRTC = Boolean(json?.settings?.rtc_enabled);
        const sessionUrl = new URL(voiceEmbedUrl);
        sessionUrl.searchParams.set('public_id', publicId);
        realtimeClient = new RealtimeAPIClient(realtimeConfig, useWebRTC
          ? {
              allowInterruptions: true,
              webrtc: { sessionUrl: sessionUrl.toString() }
            }
          : {
              apiKey: json.token,
              allowInterruptions: true
            });
      }
      modelRef.current = realtimeConfig.model;
      audioManagerRef.current = audioManager;
      realtimeClientRef.current = realtimeClient;
      attachRealtimeHandlers(realtimeClient, audioManager);
      await realtimeClient.connect();
      hasActiveSessionRef.current = true;
      console.debug(EMBED_LOG_PREFIX, 'Realtime session ready', {
        rtcEnabled: json?.settings?.rtc_enabled,
        model: realtimeConfig.model,
        voice: realtimeConfig.voice
      });
    } finally {
      setIsInitializing(false);
    }
  }, [publicId, updateAgentConfigId, updateSessionId, voiceEmbedUrl]);

  const beginCapture = useCallback(async () => {
    if (!realtimeClientRef.current || !audioManagerRef.current) {
      await ensureSession();
    }
    if (!audioManagerRef.current || !realtimeClientRef.current) {
      throw new Error('Voice session is not ready yet');
    }
    console.debug(EMBED_LOG_PREFIX, 'Starting capture');
    if (typeof realtimeClientRef.current.startCapture === 'function') {
      await realtimeClientRef.current.startCapture();
    } else {
      await audioManagerRef.current.initialize();
      await audioManagerRef.current.startCapture((data: Int16Array) => {
        realtimeClientRef.current?.sendAudio(data);
      });
    }
    setIsRecording(true);
    cleanupWaveformInterval();
    waveformIntervalRef.current = window.setInterval(() => {
      if (!audioManagerRef.current) return;
      const waveform = realtimeClientRef.current?.getWaveformData
        ? realtimeClientRef.current.getWaveformData()
        : audioManagerRef.current.getWaveformData();
      const currentVolume = realtimeClientRef.current?.getVolume
        ? realtimeClientRef.current.getVolume()
        : audioManagerRef.current.getVolume();
      if (waveform) {
        setWaveformData(new Uint8Array(waveform));
        setVolume(currentVolume);
      }
    }, 40);
    console.debug(EMBED_LOG_PREFIX, 'Capture running');
  }, [cleanupWaveformInterval, ensureSession]);

  const fetchMetadata = useCallback(async () => {
    if (!publicId) return;
    setIsLoadingMeta(true);
    setError(null);
    try {
      if (!voiceEmbedUrl) {
        throw new Error('Embed API base is missing');
      }
      const url = new URL(voiceEmbedUrl);
      url.searchParams.set('public_id', publicId);
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: REQUEST_HEADERS
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json?.error || 'Unable to load voice embed');
      }
      const provider = json?.agent?.voice_provider || 'openai_realtime';
      if ((provider === 'personaplex' || provider === 'elevenlabs_tts') && !json?.agent?.voice_id) {
        throw new Error(`${provider === 'personaplex' ? 'PersonaPlex' : 'ElevenLabs'} voice_id is missing for this embed preset`);
      }
      setAgentMeta((prev) => {
        const resolvedVoice = provider === 'personaplex'
          ? (json?.agent?.voice_id || prev?.voice || null)
          : provider === 'elevenlabs_tts' || provider === 'elevenlabs_agent'
            ? (json?.agent?.voice_id || prev?.voice || null)
            : provider === 'xai_realtime'
              ? (json?.agent?.voice || prev?.voice || 'eve')
              : sanitizeVoice(json?.agent?.voice || prev?.voice || null);
        return {
          name: json?.agent?.name || prev?.name || 'Voice Agent',
          summary: json?.agent?.summary || prev?.summary || null,
          voice: resolvedVoice,
          voice_provider: provider
        };
      });
      updateAgentConfigId(json?.agent?.id || null);
      setRtcEnabled(Boolean(json?.settings?.rtc_enabled ?? true));
      setAppearance((json?.settings?.appearance as VoiceEmbedAppearance) || null);
    } catch (metaError: any) {
      setError(metaError?.message || 'Failed to load voice embed');
    } finally {
      setIsLoadingMeta(false);
    }
  }, [publicId, updateAgentConfigId, voiceEmbedUrl]);

  useEffect(() => {
    fetchMetadata();
  }, [fetchMetadata]);

  const startRecording = useCallback(async () => {
    if (isRecording) return;
    try {
      userMicIntentRef.current = true;
      console.debug(EMBED_LOG_PREFIX, 'User toggled mic on');
      await beginCapture();
    } catch (recordError: any) {
      console.error('[voice-embed] startRecording error', recordError);
      const message = recordError?.message || 'Unable to access microphone';
      setError(message);
      if (/microphone/i.test(message) || /permission/i.test(message)) {
        setFallbackReason(message);
      }
      userMicIntentRef.current = false;
      stopAudioCapture({ reason: 'start-failed' });
      disconnectRealtime();
      throw recordError;
    }
  }, [beginCapture, disconnectRealtime, isRecording, setError, setFallbackReason, stopAudioCapture]);

  const stopRecording = useCallback(() => {
    userMicIntentRef.current = false;
    console.debug(EMBED_LOG_PREFIX, 'User toggled mic off');
    stopAudioCapture({ reason: 'user-toggle-off' });
  }, [stopAudioCapture]);

  const toggleRecording = useCallback(async () => {
    setError(null);
    setFallbackReason(null);
    if (isRecording || userMicIntentRef.current) {
      stopRecording();
      return;
    }
    try {
      await startRecording();
    } catch {
      // handled inside startRecording
    }
  }, [isRecording, startRecording, stopRecording]);

  const stopSessionInternal = useCallback(
    (source: string = 'manual') => {
      if (!hasActiveSessionRef.current) {
        console.debug(EMBED_LOG_PREFIX, 'stopSession skipped - no active session', { source });
        return;
      }
      hasActiveSessionRef.current = false;
      userMicIntentRef.current = false;
      console.debug(EMBED_LOG_PREFIX, 'Stopping embed session', { source });
      stopAudioCapture({ reason: `stop-session:${source}` });
      disconnectRealtime();
      resetTranscripts();
      setAgentState('idle');
      setIsConnected(false);
      updateSessionId(null);
    },
    [disconnectRealtime, resetTranscripts, stopAudioCapture, updateSessionId]
  );

  const stopSession = useCallback(() => {
    stopSessionInternal('manual');
  }, [stopSessionInternal]);

  // Always tear down the session when the component truly unmounts.
  const strictCleanupSkippedRef = useRef(false);
  useEffect(() => {
    return () => {
      if (strictCleanupSkippedRef.current) {
        stopSessionInternal('unmount');
      } else {
        strictCleanupSkippedRef.current = true;
      }
    };
  }, [stopSessionInternal]);

  // Ensure we stop cleanly on browser navigation/refresh.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return () => {};
    }
    const handleBeforeUnload = () => {
      stopSessionInternal('beforeunload');
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [stopSessionInternal]);

  return {
    agentMeta,
    isLoadingMeta,
    isInitializing,
    isConnected,
    isRecording,
    agentState,
    waveformData,
    volume,
    messages,
    liveUserTranscript,
    liveAssistantTranscript,
    error,
    fallbackReason,
    sessionId,
    agentConfigId,
    rtcEnabled,
    appearance,
    toggleRecording,
    stopSession,
    resetConversation,
    sendA2UIEvent
  };
}
