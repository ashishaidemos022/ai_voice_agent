import { useState, useEffect, useCallback, useRef } from 'react';
import { AudioManager, getAudioManager } from '../lib/audio-manager';
import { startMicrophone } from '../lib/microphone-start';
import { AgentState, RealtimeAPIClient } from '../lib/realtime-client';
import { PersonaPlexVoiceAdapter } from '../lib/voice-adapters/personaplex-adapter';
import { GeminiLiveAdapter } from '../lib/voice-adapters/gemini-live-adapter';
import { requestGeminiAgentToken } from '../lib/gemini-live-client';
import { ElevenLabsVoiceAdapter } from '../lib/voice-adapters/elevenlabs-adapter';
import { ElevenLabsAgentAdapter } from '../lib/voice-adapters/elevenlabs-agent-adapter';
import type { VoiceAdapter } from '../lib/voice-adapters/types';
import { supabase } from '../lib/supabase';
import { publishVoiceEvalSignal } from '../lib/voice-eval/signal-bus';
import { executeTool, loadMCPTools, redactSensitiveToolParams, registerAdapterCheckpointTool, registerRagKnowledgeTool } from '../lib/tools-registry';
import { Message, RealtimeConfig, VoiceToolEvent } from '../types/voice-agent';
import { runRagAugmentation } from '../lib/rag-service';
import { resolveModelPolicyRoute } from '../../shared/model-policy-routing';
import type { RagAugmentationResult, RagMode } from '../types/rag';
import type { AgentModelPolicyConfig, ModelRouteMetric } from '../types/agent-model-policy';
import { estimateRealtimeResponseCost, VoiceReceiptBuilder, type VoiceTurnReceipt } from '../../shared/voice-receipts';
import { configPresetToRealtimeConfig, getConfigPresetById } from '../lib/config-service';
import { useAuth } from '../context/AuthContext';
import { normalizeUsage, recordUsageEvent } from '../lib/usage-tracker';
import { requestPersonaPlexGatewayToken } from '../lib/personaplex-gateway';
import { requestElevenLabsGatewayToken } from '../lib/elevenlabs-gateway';
import {
  finalizeElevenLabsAgentUsage,
  requestElevenLabsAgentSignedUrl
} from '../lib/elevenlabs-agent';
import { requestRealtimeWebSocketSecret } from '../lib/realtime-session';
import { isGPTLiveModel } from '../../shared/openai-models';
import { DEFAULT_ADAPTER_SYSTEM_PROMPT } from '../../shared/adapter-system-prompt';
import { estimateInklingSmallCostUsd } from '../lib/model-route-metrics';
import { formatA2UIEventMessage, type A2UIEvent } from '../lib/a2ui';
import {
  emitBenchmarkEvent,
  emitBenchmarkMilestone,
  getBenchmarkTrace,
  recordBenchmarkWaveform
} from '../lib/benchmark-instrumentation';
import { loadBenchmarkAudio, saveBenchmarkPcm16Output } from '../lib/benchmark-audio-store';
import {
  EMPTY_VOICE_METRICS,
  VoiceMetricsCollector,
  type VoiceMetricsSnapshot,
  type VoiceTurnMetric
} from '../lib/voice-metrics';

type LiveTranscripts = {
  user: Record<string, string>;
  assistant: Record<string, string>;
  activeUserId: string | null;
  activeAssistantId: string | null;
};

export type VoiceProviderMetrics = {
  scribeMs: number | null;
  llmMs: number | null;
  ttsMs: number | null;
  scribeConfidence: number | null;
  creditsUsed: number | null;
  outputAudioBufferDurationMs: number | null;
  inputAudioTokens: number | null;
  outputAudioTokens: number | null;
  voiceDurationSeconds: number | null;
};

const EMPTY_PROVIDER_METRICS: VoiceProviderMetrics = {
  scribeMs: null,
  llmMs: null,
  ttsMs: null,
  scribeConfidence: null,
  creditsUsed: null,
  outputAudioBufferDurationMs: null,
  inputAudioTokens: null,
  outputAudioTokens: null,
  voiceDurationSeconds: null
};

const DEFAULT_MODEL_POLICY: AgentModelPolicyConfig = {
  mode: 'rag',
  adapter: null,
  adapterSystemPrompt: DEFAULT_ADAPTER_SYSTEM_PROMPT
};

export function useVoiceAgent(modelPolicy: AgentModelPolicyConfig = DEFAULT_MODEL_POLICY) {
  const { vaUser } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isStartingRecording, setIsStartingRecording] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [waveformData, setWaveformData] = useState<Uint8Array | null>(null);
  const [volume, setVolume] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [config, setConfig] = useState<RealtimeConfig | null>(null);
  const [activeConfigId, setActiveConfigId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<AgentState>('idle');
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [liveAssistantTranscript, setLiveAssistantTranscript] = useState('');
  const [toolEvents, setToolEvents] = useState<VoiceToolEvent[]>([]);
  const [ragResult, setRagResult] = useState<RagAugmentationResult | null>(null);
  const [ragInvoked, setRagInvoked] = useState(false);
  const [ragError, setRagError] = useState<string | null>(null);
  const [isRagLoading, setIsRagLoading] = useState(false);
  const [voiceMetrics, setVoiceMetrics] = useState<VoiceMetricsSnapshot>(EMPTY_VOICE_METRICS);
  const [providerMetrics, setProviderMetrics] = useState<VoiceProviderMetrics>(EMPTY_PROVIDER_METRICS);
  const [modelRouteMetrics, setModelRouteMetrics] = useState<Partial<Record<'rag' | 'adapter', ModelRouteMetric>>>({});
  const [modelRouteTurns, setModelRouteTurns] = useState<ModelRouteMetric[]>([]);
  const [activeModelRoute, setActiveModelRoute] = useState<'voice' | 'rag' | 'adapter'>('voice');
  const [voiceReceipts, setVoiceReceipts] = useState<VoiceTurnReceipt[]>([]);
  const [adapterError, setAdapterError] = useState<string | null>(null);

  const audioManagerRef = useRef<AudioManager | null>(null);
  const realtimeClientRef = useRef<VoiceAdapter | null>(null);
  const audioIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const configRef = useRef<RealtimeConfig | null>(null);
  const transcriptsRef = useRef<LiveTranscripts>({
    user: {},
    assistant: {},
    activeUserId: null,
    activeAssistantId: null
  });
  const messagesRef = useRef<Message[]>([]);
  const savedMessagesRef = useRef<Set<string>>(new Set());
  const isCleaningUpRef = useRef(false);
  const micStartedRef = useRef(false);
  const micStartPendingRef = useRef(false);
  const micStartGenerationRef = useRef(0);
  const isRecordingRef = useRef(false);
  const agentStateRef = useRef<AgentState>('idle');
  // Previous agent_state event value, updated synchronously per event (agentStateRef lags via an effect).
  const lastAgentStateEventRef = useRef<AgentState>('idle');
  const sessionMetadataRef = useRef<Record<string, any>>({});
  const shouldPersistSession = useRef(true);
  const ragMetadataRef = useRef<{
    enabled: boolean;
    mode: RagMode;
    spaceIds: string[];
    model: string | null;
  }>({
    enabled: false,
    mode: 'assist',
    spaceIds: [],
    model: null
  });
  const activeConfigIdRef = useRef<string | null>(null);
  const ragResponsePendingRef = useRef(false);
  const modelPolicyRef = useRef(modelPolicy);
  const assistantTextBufferRef = useRef('');
  const usedAssistantTextRef = useRef(false);
  const benchmarkOutputChunksRef = useRef<string[]>([]);
  const receiptPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const receiptBuilderRef = useRef<VoiceReceiptBuilder | null>(null);
  if (!receiptBuilderRef.current) {
    receiptBuilderRef.current = new VoiceReceiptBuilder(
      () => {
        const policy = modelPolicyRef.current;
        const voiceConfig = configRef.current;
        const provider = voiceConfig?.voice_provider || 'openai_realtime';
        return {
          policyMode: policy.mode,
          voiceModel: provider === 'openai_realtime' ? voiceConfig?.model || null : provider,
          checkpoint: policy.adapter && policy.mode !== 'rag'
            ? { id: policy.adapter.id, name: policy.adapter.name, backend: policy.adapter.backend, artifactSha256: policy.adapter.artifactSha256 || null }
            : null
        };
      },
      (receipts) => {
        setVoiceReceipts(receipts);
        // Receipts change on every usage/timing event; batch the metadata write.
        if (receiptPersistTimerRef.current) clearTimeout(receiptPersistTimerRef.current);
        receiptPersistTimerRef.current = setTimeout(() => {
          const currentSessionId = sessionIdRef.current;
          if (!currentSessionId) return;
          const nextMetadata = { ...sessionMetadataRef.current, voice_receipts: receipts.slice(-100) };
          sessionMetadataRef.current = nextMetadata;
          void supabase
            .from('va_sessions')
            .update({ session_metadata: nextMetadata, updated_at: new Date().toISOString() })
            .eq('id', currentSessionId)
            .then(({ error: receiptError }) => {
              if (receiptError) console.warn('[useVoiceAgent] failed to persist voice receipts', receiptError);
            });
        }, 500);
      }
    );
  }
  const metricsCollectorRef = useRef<VoiceMetricsCollector | null>(null);
  if (!metricsCollectorRef.current) {
    metricsCollectorRef.current = new VoiceMetricsCollector(
      setVoiceMetrics,
      (turn: VoiceTurnMetric, turns: VoiceTurnMetric[]) => {
        receiptBuilderRef.current?.audioTurnCompleted(turn);
        publishVoiceEvalSignal({ kind: 'turn_metric', at: performance.now(), firstAudioMs: turn.firstAudioMs, bargeInMs: turn.bargeInMs, toolCallMs: turn.toolCallMs });
        const currentSessionId = sessionIdRef.current;
        if (!currentSessionId) return;
        const nextMetadata = {
          ...sessionMetadataRef.current,
          voice_metrics: {
            version: 1,
            clock: 'performance.now',
            time_origin_ms: performance.timeOrigin,
            turns
          }
        };
        sessionMetadataRef.current = nextMetadata;
        void supabase
          .from('va_sessions')
          .update({ session_metadata: nextMetadata, updated_at: new Date().toISOString() })
          .eq('id', currentSessionId)
          .then(({ error: metricError }) => {
            if (metricError) console.warn('[useVoiceAgent] failed to persist turn metrics', metricError);
          });
      }
    );
  }

  const createSession = useCallback(async (sessionConfig: RealtimeConfig, configId: string | null) => {
    if (!configId) {
      throw new Error('An agent configuration must be selected before starting a session.');
    }

    const policy = modelPolicyRef.current;
    const sessionMetadata = {
      config: sessionConfig,
      configId,
      model_policy: {
        mode: policy.mode,
        adapter: policy.adapter ? {
          id: policy.adapter.id,
          name: policy.adapter.name,
          dataset_name: policy.adapter.datasetName,
          backend: policy.adapter.backend,
          artifact_sha256: policy.adapter.artifactSha256 || null
        } : null
      },
      model_policy_turns: []
    };
    const { data, error: dbError } = await supabase
      .from('va_sessions')
      .insert({
        agent_id: configId,
        session_metadata: sessionMetadata,
        status: 'active'
      })
      .select()
      .single();

    if (dbError) {
      console.error('Failed to create session:', dbError);
      return null;
    }

    sessionMetadataRef.current = sessionMetadata;
    return data.id;
  }, []);

  const updateSessionMessageCount = useCallback(async (count: number) => {
    const currentSessionId = sessionIdRef.current;
    if (!currentSessionId) return;
    try {
      await supabase
        .from('va_sessions')
        .update({
          message_count: count,
          updated_at: new Date().toISOString()
        })
        .eq('id', currentSessionId);
    } catch (err) {
      console.warn('Failed to update session message count', err);
    }
  }, []);

  const recordModelRouteMetric = useCallback((metric: ModelRouteMetric) => {
    const stage = {
      model: metric.model ?? null,
      latencyMs: metric.latencyMs,
      providerLatencyMs: metric.providerLatencyMs ?? null,
      inputTokens: metric.inputTokens ?? null,
      outputTokens: metric.outputTokens ?? null,
      costUsd: metric.costUsd ?? null,
      costKind: metric.costKind || 'unavailable'
    };
    if (metric.route === 'rag') receiptBuilderRef.current?.retrieval(stage, metric.query);
    else receiptBuilderRef.current?.adapter(stage, metric.query);
    setModelRouteMetrics((current) => ({ ...current, [metric.route]: metric }));
    setModelRouteTurns((current) => [...current, metric].slice(-50));
    const currentSessionId = sessionIdRef.current;
    if (!currentSessionId) return;
    const priorTurns = Array.isArray(sessionMetadataRef.current.model_policy_turns)
      ? sessionMetadataRef.current.model_policy_turns
      : [];
    const nextMetadata = {
      ...sessionMetadataRef.current,
      model_policy: {
        mode: modelPolicyRef.current.mode,
        adapter: modelPolicyRef.current.adapter ? {
          id: modelPolicyRef.current.adapter.id,
          name: modelPolicyRef.current.adapter.name,
          dataset_name: modelPolicyRef.current.adapter.datasetName,
          backend: modelPolicyRef.current.adapter.backend,
          artifact_sha256: modelPolicyRef.current.adapter.artifactSha256 || null
        } : null
      },
      model_policy_turns: [...priorTurns, metric].slice(-50)
    };
    sessionMetadataRef.current = nextMetadata;
    void supabase
      .from('va_sessions')
      .update({ session_metadata: nextMetadata, updated_at: new Date().toISOString() })
      .eq('id', currentSessionId)
      .then(({ error: routeError }) => {
        if (routeError) console.warn('[useVoiceAgent] failed to persist model route', routeError);
      });
  }, []);

  const resetModelRouteMetrics = useCallback(() => {
    receiptBuilderRef.current?.reset();
    setModelRouteMetrics({});
    setModelRouteTurns([]);
    setActiveModelRoute('voice');
  }, []);

  const persistMessage = useCallback(
    async (role: 'user' | 'assistant' | 'system', content: string, toolCalls: any[] = []) => {
      const currentSessionId = sessionIdRef.current;
      if (!currentSessionId || !content.trim()) return;

      const key = `${role}:${content.trim()}`;
      if (savedMessagesRef.current.has(key)) {
        return;
      }
      savedMessagesRef.current.add(key);

      try {
        const { data, error: insertError } = await supabase
          .from('va_messages')
          .insert({
            session_id: currentSessionId,
            role,
            content,
            tool_calls: toolCalls
          })
          .select()
          .single();

        if (insertError) {
          console.error('Failed to add message to database:', insertError);
          setError(`Failed to save transcript: ${insertError.message}`);
          return;
        }

        setMessages((prev) => {
          const next = [...prev, data];
          messagesRef.current = next;
          updateSessionMessageCount(next.length);
          return next;
        });
      } catch (err: any) {
        console.error('Failed to persist message', err);
      }
    },
    [updateSessionMessageCount]
  );

  const sendA2UIEvent = useCallback(
    (event: A2UIEvent) => {
      const client = realtimeClientRef.current;
      if (!client || typeof client.sendUserMessage !== 'function') {
        setError('A2UI events are not supported for this session.');
        return;
      }
      const content = formatA2UIEventMessage(event);
      client.sendUserMessage(content);
      void persistMessage('user', content);
    },
    [persistMessage]
  );

  const resetTranscripts = useCallback(() => {
    transcriptsRef.current = {
      user: {},
      assistant: {},
      activeUserId: null,
      activeAssistantId: null
    };
    setLiveUserTranscript('');
    setLiveAssistantTranscript('');
  }, []);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    modelPolicyRef.current = modelPolicy;
    if (!isGPTLiveModel(configRef.current?.model)) return;
    const metadata = ragMetadataRef.current;
    const agentConfigId = activeConfigIdRef.current;
    const adapterEnabled =
      (modelPolicy.mode === 'adapter' || modelPolicy.mode === 'automatic') && Boolean(modelPolicy.adapter);
    registerRagKnowledgeTool({
      enabled: modelPolicy.mode !== 'adapter' && metadata.enabled && Boolean(agentConfigId),
      agentConfigId: agentConfigId || '',
      ragMode: metadata.mode,
      spaceIds: metadata.spaceIds,
      model: metadata.model
    });
    registerAdapterCheckpointTool({
      enabled: adapterEnabled,
      jobId: modelPolicy.adapter?.id,
      systemPrompt: modelPolicy.adapterSystemPrompt,
      backend: modelPolicy.adapter?.backend
    });
    const client = realtimeClientRef.current;
    // GPT-Live tool schemas are fixed when the session is created. Reconnect
    // after an explicit policy change so the unavailable route is not exposed.
    if (client?.isConnected()) client.disconnect();
  }, [modelPolicy.mode, modelPolicy.adapter?.id, modelPolicy.adapterSystemPrompt]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    agentStateRef.current = agentState;
  }, [agentState]);

  const mergeRealtimeConfig = useCallback((prev: RealtimeConfig | null, next: RealtimeConfig): RealtimeConfig => {
    const fallback = prev ?? next;
    return {
      ...fallback,
      ...next,
      voice_provider: next.voice_provider ?? fallback?.voice_provider ?? 'openai_realtime',
      voice_provider_key_id: next.voice_provider_key_id ?? fallback?.voice_provider_key_id ?? null,
      voice_provider_config: next.voice_provider_config ?? fallback?.voice_provider_config ?? {},
      voice_persona_prompt: next.voice_persona_prompt ?? fallback?.voice_persona_prompt ?? null,
      voice_id: next.voice_id ?? fallback?.voice_id ?? null,
      voice_sample_rate_hz: next.voice_sample_rate_hz ?? fallback?.voice_sample_rate_hz ?? null,
      a2ui_enabled: next.a2ui_enabled ?? fallback?.a2ui_enabled ?? false,
      rag_enabled: next.rag_enabled ?? fallback?.rag_enabled ?? false,
      rag_mode: next.rag_mode ?? fallback?.rag_mode ?? 'assist',
      rag_default_model: next.rag_default_model ?? fallback?.rag_default_model ?? null,
      knowledge_vector_store_ids: next.knowledge_vector_store_ids ?? fallback?.knowledge_vector_store_ids,
      knowledge_space_ids: next.knowledge_space_ids ?? fallback?.knowledge_space_ids
    };
  }, []);

  const syncRagMetadata = useCallback((cfg?: RealtimeConfig | null) => {
    if (!cfg) {
      ragMetadataRef.current = {
        enabled: false,
        mode: 'assist',
        spaceIds: [],
        model: null
      };
      return;
    }
    ragMetadataRef.current = {
      enabled: Boolean(cfg.rag_enabled),
      mode: (cfg.rag_mode as RagMode) || 'assist',
      spaceIds: cfg.knowledge_space_ids || [],
      model: cfg.rag_default_model || null
    };
  }, []);

  const hydrateConfigFromPreset = useCallback(
    async (configId: string, baseConfig: RealtimeConfig): Promise<RealtimeConfig> => {
      try {
        const preset = await getConfigPresetById(configId);
        if (!preset) {
          return baseConfig;
        }
        const presetConfig = configPresetToRealtimeConfig(preset);
        const merged = mergeRealtimeConfig(baseConfig, presetConfig);
        console.log('[useVoiceAgent] Hydrated authoritative runtime config from preset', {
          configId,
          model: merged.model,
          voiceProvider: merged.voice_provider,
          knowledgeSpaces: merged.knowledge_space_ids?.length || 0,
          vectorStores: merged.knowledge_vector_store_ids?.length || 0,
          ragEnabled: merged.rag_enabled
        });
        return merged;
      } catch (err) {
        console.warn('[useVoiceAgent] Failed to hydrate config with preset metadata', err);
        return baseConfig;
      }
    },
    [mergeRealtimeConfig]
  );

  const runAdapterAugmentation = useCallback(async (query: string) => {
    const policy = modelPolicyRef.current;
    const adapter = policy.adapter;
    if (!adapter) throw new Error('Select a completed trained adapter before using this route.');
    const client = realtimeClientRef.current;
    ragResponsePendingRef.current = true;
    client?.cancelResponse({ suppressState: true });
    setAgentState('thinking');
    setIsRagLoading(true);
    setRagInvoked(false);
    setRagResult(null);
    setRagError(null);
    setAdapterError(null);
    const startedAt = performance.now();
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) throw new Error('Sign in again to invoke the trained adapter.');
    const response = await fetch(`/api/open-weight-training?jobId=${encodeURIComponent(adapter.id)}&action=completion`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: policy.adapterSystemPrompt || DEFAULT_MODEL_POLICY.adapterSystemPrompt },
          { role: 'user', content: query }
        ],
        temperature: 0,
        max_tokens: 256
      })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Adapter request failed (${response.status})`);
    const answer = String(body.choices?.[0]?.message?.content || '').trim();
    if (!answer) throw new Error('The trained adapter returned an empty answer.');
    const latencyMs = Math.round(performance.now() - startedAt);
    const inputTokens = Number.isFinite(body.usage?.prompt_tokens) ? body.usage.prompt_tokens : null;
    const outputTokens = Number.isFinite(body.usage?.completion_tokens) ? body.usage.completion_tokens : null;
    const reportedCost = Number.isFinite(body.viaana?.cost_usd) ? body.viaana.cost_usd : null;
    const estimatedCost = adapter.backend === 'tinker'
      ? estimateInklingSmallCostUsd(inputTokens, outputTokens)
      : null;
    setActiveModelRoute('adapter');
    recordModelRouteMetric({
      route: 'adapter',
      label: adapter.name,
      query,
      model: body.model || (adapter.backend === 'tinker' ? 'thinkingmachines/Inkling-Small' : null),
      checkpoint: adapter.artifactSha256 || adapter.id,
      latencyMs,
      providerLatencyMs: Number.isFinite(body.viaana?.latency_ms) ? body.viaana.latency_ms : null,
      inputTokens,
      outputTokens,
      costUsd: reportedCost ?? estimatedCost,
      costKind: reportedCost != null ? 'reported' : estimatedCost != null ? 'estimated' : 'unavailable',
      recordedAt: new Date().toISOString()
    });
    ragResponsePendingRef.current = false;
    setIsRagLoading(false);
    if (client?.speakAnswer) {
      client.speakAnswer(answer);
    } else if (client) {
      client.sendSystemMessage(`The trained adapter produced this authoritative answer. Repeat it exactly and add nothing:\n${answer}`);
      client.requestResponse();
    }
  }, [recordModelRouteMetric]);

  const maybeRunRagAugmentation = useCallback(async (transcriptText: string) => {
    const query = (transcriptText || '').trim();
    if (!query) {
      setRagInvoked(false);
      setRagResult(null);
      setRagError(null);
      ragResponsePendingRef.current = false;
      return;
    }
    const policy = modelPolicyRef.current;
    const policyRoute = resolveModelPolicyRoute(policy.mode, Boolean(policy.adapter), query);
    console.log('[useVoiceAgent] model policy route', {
      mode: policy.mode,
      route: policyRoute,
      adapterId: policy.adapter?.id || null,
      query: query.slice(0, 120)
    });
    if (policyRoute === 'voice') {
      setRagInvoked(false);
      setRagResult(null);
      setRagError(null);
      ragResponsePendingRef.current = false;
      return;
    }
    let adapterFailed = false;
    if (policyRoute === 'adapter') {
      try {
        await runAdapterAugmentation(query);
        return;
      } catch (err: unknown) {
        adapterFailed = true;
        console.error('[useVoiceAgent] trained adapter failed', err);
        setAdapterError(err instanceof Error ? err.message : 'Trained adapter request failed');
        ragResponsePendingRef.current = false;
        setIsRagLoading(false);
        if (policy.mode === 'adapter') {
          setAgentState('idle');
          return;
        }
      }
    } else if (policyRoute === 'adapter-unavailable') {
      realtimeClientRef.current?.cancelResponse({ suppressState: true });
      setAdapterError('Select a completed trained adapter before using this route.');
      setIsRagLoading(false);
      setAgentState('idle');
      return;
    }
    if (configRef.current?.voice_provider === 'elevenlabs_agent') {
      // Direct ElevenLabs Agents own their reasoning and knowledge pipeline.
      // Injecting the workspace RAG response after ElevenLabs has ended the
      // user turn would make the provider comparison invalid.
      setRagInvoked(false);
      setRagResult(null);
      setRagError(null);
      ragResponsePendingRef.current = false;
      return;
    }
    const metadata = ragMetadataRef.current;
    const agentConfigId = activeConfigIdRef.current;
    if (!metadata.enabled || !metadata.spaceIds.length || !agentConfigId) {
      setRagInvoked(false);
      setRagResult(null);
      setRagError(null);
      ragResponsePendingRef.current = false;
      return;
    }
    const client = realtimeClientRef.current;
    ragResponsePendingRef.current = true;
    if (client) {
      client.cancelResponse({ suppressState: true });
    }
    setAgentState('thinking');
    setIsRagLoading(true);
    setRagInvoked(true);
    try {
      const ragContext = await runRagAugmentation({
        agentConfigId,
        query,
        ragMode: metadata.mode,
        spaceIds: metadata.spaceIds,
        conversationId: sessionIdRef.current || undefined,
        model: metadata.model || undefined
      });
      console.log('[useVoiceAgent] RAG augmentation success', {
        presetId: agentConfigId,
        citations: ragContext.citations.length,
        guardrail: ragContext.guardrailTriggered
      });
      setRagResult(ragContext);
      setActiveModelRoute('rag');
      recordModelRouteMetric({
        route: 'rag',
        label: 'Knowledge RAG',
        query,
        model: ragContext.model || metadata.model,
        checkpoint: null,
        latencyMs: ragContext.latencyMs || 0,
        inputTokens: Number(ragContext.tokenUsage?.input_tokens ?? ragContext.tokenUsage?.prompt_tokens) || null,
        outputTokens: Number(ragContext.tokenUsage?.output_tokens ?? ragContext.tokenUsage?.completion_tokens) || null,
        costUsd: Number.isFinite(ragContext.estimatedCostUsd) ? ragContext.estimatedCostUsd : null,
        costKind: Number.isFinite(ragContext.estimatedCostUsd) ? 'estimated' : 'unavailable',
        recordedAt: ragContext.createdAt
      });
      if (adapterFailed) receiptBuilderRef.current?.route('rag', 'adapter');
      setRagError(null);
      const knowledgeLines = ragContext.citations
        .map((citation, index) => {
          const label = `[${index + 1}]`;
          const snippet = citation.snippet || '';
          const title = citation.title ? ` • ${citation.title}` : '';
          return `${label} ${snippet}${title}`;
        })
        .filter(Boolean);
      if (client) {
        if (knowledgeLines.length) {
          client.sendSystemMessage(
            `Knowledge retrieved for this turn:\n${knowledgeLines.join('\n')}\nUse these citations when answering.`
          );
        }
        if (ragContext.answer) {
          const citationNumbers = ragContext.citations.length
            ? `Citations: ${ragContext.citations.map((_, idx) => `[${idx + 1}]`).join(' ')}`
            : '';
          client.sendSystemMessage(
            `Synthesized answer for this user turn:\n${ragContext.answer}\n${citationNumbers}\nRespond by conveying this synthesized answer, paraphrasing only for conversational tone.`
          );
        }
      }
    } catch (err: any) {
      console.error('[useVoiceAgent] RAG augmentation failed', err);
      setRagResult(null);
      setRagError(err?.message || 'Knowledge search failed');
    } finally {
      setIsRagLoading(false);
      const shouldRestart = ragResponsePendingRef.current;
      ragResponsePendingRef.current = false;
      if (shouldRestart && client) {
        client.requestResponse();
      }
    }
  }, [recordModelRouteMetric, runAdapterAugmentation]);

  const attachRealtimeHandlers = useCallback(() => {
    const client = realtimeClientRef.current;
    const audioManager = audioManagerRef.current;
    if (!client) return;
    lastAgentStateEventRef.current = 'idle';

    client.on('connected', () => {
      if (realtimeClientRef.current !== client) return;
      console.log('[useVoiceAgent] realtime event: connected');
      setError(null);
      setIsConnected(true);
      setAgentState('idle');
    });

    client.on('disconnected', (event) => {
      if (realtimeClientRef.current !== client) return;
      console.warn('[useVoiceAgent] realtime event: disconnected', event);
      setIsConnected(false);
      setAgentState('idle');
      micStartGenerationRef.current++;
      micStartPendingRef.current = false;
      micStartedRef.current = false;
      isRecordingRef.current = false;
      client.stopCapture?.();
      setIsStartingRecording(false);
      setIsRecording(false);
      if (configRef.current?.voice_provider === 'elevenlabs_agent' && event?.reason !== 'user') {
        const detailMessage =
          event?.details?.message ||
          event?.details?.closeReason ||
          event?.details?.context?.reason ||
          event?.details?.reason;
        setError(
          detailMessage
            ? `ElevenLabs Agent disconnected: ${detailMessage}`
            : 'ElevenLabs Agent disconnected unexpectedly. Verify the API key and Agent access, then start again.'
        );
        const disconnectedSessionId = sessionIdRef.current;
        if (disconnectedSessionId) {
          void supabase
            .from('va_sessions')
            .update({ status: 'ended', updated_at: new Date().toISOString() })
            .eq('id', disconnectedSessionId)
            .then(({ error: sessionError }) => {
              if (sessionError) {
                console.warn('[useVoiceAgent] failed to close disconnected session row', sessionError);
              }
            });
        }
      }
    });

    client.on('speech.started', () => {
      receiptBuilderRef.current?.userSpeechStarted();
      publishVoiceEvalSignal({ kind: 'caller_speech_start', at: performance.now() });
    });
    client.on('speech.stopped', () => {
      receiptBuilderRef.current?.userSpeechEnded();
      publishVoiceEvalSignal({ kind: 'caller_speech_stop', at: performance.now() });
    });
    client.on('usage.reported', (event: { usage?: { voice_duration_seconds?: number | null } }) => {
      receiptBuilderRef.current?.voiceDuration(event?.usage?.voice_duration_seconds);
    });

    client.on('agent_state', (event) => {
      console.log('[useVoiceAgent] agent_state update', event);
      if (event.state === 'speaking') {
        receiptBuilderRef.current?.agentAudioStarted();
        // GPT-Live re-sends 'speaking' on every caption delta; only a transition into speaking is an audio start.
        if (lastAgentStateEventRef.current !== 'speaking') {
          publishVoiceEvalSignal({ kind: 'agent_audio_start', at: performance.now() });
        }
      }
      // Leaving 'speaking' is the agent's audio stop (the synthetic caller's turn detector and barge-in scoring use it).
      if (event.state !== 'speaking' && lastAgentStateEventRef.current === 'speaking') {
        publishVoiceEvalSignal({ kind: 'agent_audio_stop', at: performance.now() });
      }
      lastAgentStateEventRef.current = event.state;
      setAgentState(event.state);
      if (event.state === 'listening' && audioManager) {
        audioManager.stopPlayback();
      }
    });

    client.on('error', (event: any) => {
      console.error('[useVoiceAgent] Realtime API error:', event.error);
      setError(event.error);
      emitBenchmarkEvent('session.error', { message: event.error });
    });

    client.on('audio.delta', async (event: any) => {
      console.debug('[useVoiceAgent] audio.delta received');
      if (getBenchmarkTrace()) benchmarkOutputChunksRef.current.push(event.delta);
      if (audioManager) {
        await audioManager.playAudioData(event.delta);
      }
    });

    client.on('audio.done', () => {
      const trace = getBenchmarkTrace();
      const chunks = benchmarkOutputChunksRef.current;
      benchmarkOutputChunksRef.current = [];
      if (trace && chunks.length) {
        void saveBenchmarkPcm16Output(trace.runId, chunks).catch((error) =>
          console.warn('[VoiceBenchmark] failed to preserve PCM output', error)
        );
      }
    });

    client.on('transcript.delta', (event: any) => {
      console.debug('[useVoiceAgent] transcript.delta', {
        role: event.role,
        itemId: event.itemId
      });
      const isUser = event.role === 'user';
      // GPT-Live has no server VAD events; its last caller caption approximates end of speech.
      if (isUser && isGPTLiveModel(configRef.current?.model)) receiptBuilderRef.current?.userSpeechEnded();
      if (!isUser && assistantTextBufferRef.current.length > 0) {
        return;
      }
      const buffer = isUser ? transcriptsRef.current.user : transcriptsRef.current.assistant;
      const fallbackId = isUser ? 'user-default' : 'assistant-default';
      const itemId =
        event.itemId ||
        (isUser ? transcriptsRef.current.activeUserId : transcriptsRef.current.activeAssistantId) ||
        fallbackId;

      if (isUser) {
        transcriptsRef.current.activeUserId = itemId;
      } else {
        transcriptsRef.current.activeAssistantId = itemId;
      }

      buffer[itemId] = (buffer[itemId] || '') + event.delta;

      if (event.role === 'user') {
        setLiveUserTranscript(buffer[itemId]);
        setAgentState('listening');
      } else {
        setLiveAssistantTranscript(buffer[itemId]);
      }
    });

    client.on('transcript.done', async (event: any) => {
      console.debug('[useVoiceAgent] transcript.done', {
        role: event.role,
        itemId: event.itemId
      });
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

      if (!transcriptText || !transcriptText.trim()) {
        delete buffers[itemId];
        if (isUser && transcriptsRef.current.activeUserId === itemId) {
          transcriptsRef.current.activeUserId = null;
          setLiveUserTranscript('');
        } else if (!isUser && transcriptsRef.current.activeAssistantId === itemId) {
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
        return;
      }

      if (isUser) {
        emitBenchmarkEvent('transcript.user_final', {
          transcript: transcriptText
        });
        publishVoiceEvalSignal({ kind: 'caller_transcript', at: performance.now(), text: transcriptText });
        receiptBuilderRef.current?.userTurn(transcriptText);
        // Start policy routing before the database write. In direct-agent
        // sessions this synchronously interrupts the provider's native answer,
        // preventing its opening words from racing the adapter response.
        const policyRoutePromise = !isGPTLiveModel(configRef.current?.model)
          ? maybeRunRagAugmentation(transcriptText)
          : null;
        await persistMessage('user', transcriptText);
        if (policyRoutePromise) await policyRoutePromise;
        delete transcriptsRef.current.user[itemId];
        if (transcriptsRef.current.activeUserId === itemId) {
          transcriptsRef.current.activeUserId = null;
          setLiveUserTranscript('');
        }
      } else {
        metricsCollectorRef.current?.setAssistantTranscript(transcriptText);
        emitBenchmarkEvent('transcript.assistant_final', {
          transcript: transcriptText
        });
        publishVoiceEvalSignal({ kind: 'agent_transcript', at: performance.now(), text: transcriptText });
        await persistMessage('assistant', transcriptText);
        delete transcriptsRef.current.assistant[itemId];
        if (transcriptsRef.current.activeAssistantId === itemId) {
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
      }
      setIsProcessing(false);
    });

    client.on('transcript.reset', (event: any) => {
      if (event.role === 'user') {
        if (event.itemId) {
          delete transcriptsRef.current.user[event.itemId];
          if (transcriptsRef.current.activeUserId === event.itemId) {
            transcriptsRef.current.activeUserId = null;
            setLiveUserTranscript('');
          }
        } else {
          transcriptsRef.current.user = {};
          transcriptsRef.current.activeUserId = null;
          setLiveUserTranscript('');
        }
      } else {
        if (assistantTextBufferRef.current.length > 0) {
          return;
        }
        if (event.itemId) {
          delete transcriptsRef.current.assistant[event.itemId];
          if (transcriptsRef.current.activeAssistantId === event.itemId) {
            transcriptsRef.current.activeAssistantId = null;
            setLiveAssistantTranscript('');
          }
        } else {
          transcriptsRef.current.assistant = {};
          transcriptsRef.current.activeAssistantId = null;
          setLiveAssistantTranscript('');
        }
      }
    });

    client.on('text.delta', (event: any) => {
      emitBenchmarkMilestone('response.first_text', {
        source: 'normalized-text'
      });
      assistantTextBufferRef.current += event.delta || '';
      setLiveAssistantTranscript(assistantTextBufferRef.current);
    });

    client.on('text.done', async (event: any) => {
      const transcriptText = (event.text || assistantTextBufferRef.current || '').trim();
      assistantTextBufferRef.current = '';
      if (!transcriptText) return;
      usedAssistantTextRef.current = true;
      publishVoiceEvalSignal({ kind: 'agent_transcript', at: performance.now(), text: transcriptText });
      metricsCollectorRef.current?.setAssistantTranscript(transcriptText);
      await persistMessage('assistant', transcriptText);
      setLiveAssistantTranscript('');
    });

    client.on('response.created', () => {
      benchmarkOutputChunksRef.current = [];
      setIsProcessing(true);
      setAgentState('thinking');
      setLiveAssistantTranscript('');
      assistantTextBufferRef.current = '';
      usedAssistantTextRef.current = false;
    });

    client.on('response.done', async (event: any) => {
      setIsProcessing(false);
      setAgentState('idle');
      setLiveAssistantTranscript('');
      // Attach usage before markResponseDone, which may close the audio turn.
      receiptBuilderRef.current?.responseUsage(event?.response?.usage);
      metricsCollectorRef.current?.markResponseDone();
      const usage = normalizeUsage(event?.response?.usage);
      if (usage && vaUser?.id) {
        await recordUsageEvent({
          userId: vaUser.id,
          source: 'voice',
          model: configRef.current?.model || null,
          usage,
          // Gemini bills audio, text and camera tokens at different rates; price the split.
          costUsd: configRef.current?.voice_provider === 'gemini_live'
            ? estimateRealtimeResponseCost('gemini_live', event?.response?.usage)
            : undefined,
          metadata: {
            session_id: sessionIdRef.current,
            agent_preset_id: activeConfigIdRef.current
          }
        });
      }
    });

    client.on('provider.metrics', (event: any) => {
      setProviderMetrics((current) => ({ ...current, ...(event?.metrics || {}) }));
    });

    client.on('interruption', () => {
      emitBenchmarkEvent('interruption.requested');
      if (audioManager) {
        audioManager.stopPlayback();
      }
      setAgentState('interrupted');
      setIsProcessing(false);
      resetTranscripts();
    });

    client.on('function_call', async (event: any) => {
      const { id, name, arguments: argsStr } = event.call;
      const currentSessionId = sessionIdRef.current;
      let parsedArgs: Record<string, any> = {};
      try {
        parsedArgs = argsStr ? JSON.parse(argsStr) : {};
      } catch (parseError) {
        console.warn('[useVoiceAgent] Failed to parse tool arguments', parseError);
      }
      const toolEventId = id || crypto.randomUUID();
      metricsCollectorRef.current?.toolDispatched(toolEventId);
      // Personal data (e.g. a license read off the camera) never reaches the feed, logs or evals.
      const displayArgs = redactSensitiveToolParams(name, parsedArgs);
      publishVoiceEvalSignal({ kind: 'tool_call', at: performance.now(), callId: toolEventId, name, args: displayArgs });
      const startedAt = new Date().toISOString();
      setToolEvents((prev) => [
        ...prev,
        {
          id: toolEventId,
          toolName: name,
          status: 'running',
          request: displayArgs,
          createdAt: startedAt
        }
      ]);

      try {
        setIsProcessing(true);
        console.log('[useVoiceAgent] Function call received', {
          name,
          args: displayArgs
        });
        const result = await executeTool(name, parsedArgs, {
          sessionId: currentSessionId || undefined
        });
        if (name === 'search_knowledge_base') {
          const ragMetric = result as RagAugmentationResult;
          setRagResult(ragMetric);
          setRagInvoked(true);
          setActiveModelRoute('rag');
          recordModelRouteMetric({
            route: 'rag',
            label: 'Knowledge RAG',
            query: String(parsedArgs.query || ragMetric.question || ''),
            model: ragMetric.model || null,
            checkpoint: null,
            latencyMs: Number(ragMetric.latencyMs) || 0,
            inputTokens: Number(ragMetric.tokenUsage?.input_tokens ?? ragMetric.tokenUsage?.prompt_tokens) || null,
            outputTokens: Number(ragMetric.tokenUsage?.output_tokens ?? ragMetric.tokenUsage?.completion_tokens) || null,
            costUsd: Number.isFinite(ragMetric.estimatedCostUsd) ? ragMetric.estimatedCostUsd : null,
            costKind: Number.isFinite(ragMetric.estimatedCostUsd) ? 'estimated' : 'unavailable',
            recordedAt: ragMetric.createdAt || new Date().toISOString()
          });
        } else if (name === 'query_trained_checkpoint') {
          const checkpointResult = result as Record<string, any>;
          const metrics = checkpointResult._metrics || {};
          setActiveModelRoute('adapter');
          recordModelRouteMetric({
            route: 'adapter',
            label: modelPolicyRef.current.adapter?.name || 'Trained adapter',
            query: String(parsedArgs.query || ''),
            model: checkpointResult.model || null,
            checkpoint: checkpointResult.checkpoint || modelPolicyRef.current.adapter?.id || null,
            latencyMs: Number(metrics.latency_ms) || 0,
            providerLatencyMs: Number(metrics.provider_latency_ms) || null,
            inputTokens: Number.isFinite(metrics.input_tokens) ? metrics.input_tokens : null,
            outputTokens: Number.isFinite(metrics.output_tokens) ? metrics.output_tokens : null,
            costUsd: Number.isFinite(metrics.cost_usd) ? metrics.cost_usd : null,
            costKind: metrics.cost_kind || 'unavailable',
            recordedAt: new Date().toISOString()
          });
        }
        setToolEvents((prev) =>
          prev.map((tool) =>
            tool.id === toolEventId
              ? {
                  ...tool,
                  status: 'succeeded',
                  response: result,
                  completedAt: new Date().toISOString()
                }
              : tool
          )
        );
        client.sendFunctionCallOutput(id, result);
        publishVoiceEvalSignal({ kind: 'tool_result', at: performance.now(), callId: toolEventId, ok: true, result });
        metricsCollectorRef.current?.toolReturned(toolEventId);
      } catch (toolError: any) {
        console.error('Tool execution error:', toolError);
        const message = toolError?.message || 'Tool execution failed';
        setToolEvents((prev) =>
          prev.map((tool) =>
            tool.id === toolEventId
              ? {
                  ...tool,
                  status: 'failed',
                  error: message,
                  completedAt: new Date().toISOString()
                }
              : tool
          )
        );
        client.sendFunctionCallOutput(id, { error: message });
        publishVoiceEvalSignal({ kind: 'tool_result', at: performance.now(), callId: toolEventId, ok: false, result: { error: message } });
        metricsCollectorRef.current?.toolReturned(toolEventId);
      } finally {
        setIsProcessing(false);
      }
    });
  }, [persistMessage, recordModelRouteMetric, resetTranscripts, vaUser?.id]);

  const startMetering = useCallback(() => {
    if (audioIntervalRef.current) clearInterval(audioIntervalRef.current);
    audioIntervalRef.current = window.setInterval(() => {
      const client = realtimeClientRef.current;
      const waveform = client?.getWaveformData
        ? client.getWaveformData()
        : audioManagerRef.current?.getWaveformData();
      const inputLevel = client?.getVolume
        ? client.getVolume()
        : (audioManagerRef.current?.getVolume() ?? 0);
      const outputLevel = client?.getOutputVolume
        ? client.getOutputVolume()
        : (audioManagerRef.current?.getOutputVolume() ?? 0);
      if (waveform) setWaveformData(new Uint8Array(waveform));
      setVolume(inputLevel);
      if (isRecordingRef.current) recordBenchmarkWaveform('user', inputLevel);
      metricsCollectorRef.current?.sample(
        inputLevel,
        outputLevel,
        isRecordingRef.current,
        agentStateRef.current
      );
    }, 40);
  }, []);

  const startRecording = useCallback(async () => {
    const client = realtimeClientRef.current;
    if (!client?.isConnected()) {
      setError('The voice connection is not ready. Reconnect the agent, then unmute.');
      return;
    }
    if (isRecordingRef.current || micStartedRef.current || micStartPendingRef.current) return;
    const generation = ++micStartGenerationRef.current;
    micStartPendingRef.current = true;
    setIsStartingRecording(true);
    setError(null);

    try {
      if (typeof client.startCapture === 'function') {
        await startMicrophone(() => client.startCapture!(), () => client.stopCapture?.());
      } else {
        if (!audioManagerRef.current) {
          audioManagerRef.current = getAudioManager();
        }
        const manager = audioManagerRef.current;
        await startMicrophone(() => manager.startCapture((audioData: Int16Array) => {
          if (generation === micStartGenerationRef.current && realtimeClientRef.current === client) client.sendAudio(audioData);
        }), () => manager.stopCapture());
      }

      if (generation !== micStartGenerationRef.current || realtimeClientRef.current !== client || !client.isConnected()) return;
      isRecordingRef.current = true;
      setIsRecording(true);
      micStartedRef.current = true;
    } catch (err) {
      if (generation !== micStartGenerationRef.current || realtimeClientRef.current !== client) return;
      console.error('Failed to start recording:', err);
      micStartedRef.current = false;
      isRecordingRef.current = false;
      setIsRecording(false);
      setError(err instanceof Error ? `Unable to unmute: ${err.message}` : 'Unable to unmute. Check microphone access and try again.');
    } finally {
      if (generation === micStartGenerationRef.current) {
        micStartPendingRef.current = false;
        setIsStartingRecording(false);
      }
    }
  }, []);

  const stopRecording = useCallback(() => {
    micStartGenerationRef.current++;
    micStartPendingRef.current = false;
    setIsStartingRecording(false);
    if (realtimeClientRef.current?.stopCapture) {
      realtimeClientRef.current.stopCapture();
    } else {
      audioManagerRef.current?.stopCapture();
    }
    isRecordingRef.current = false;
    setIsRecording(false);
    micStartedRef.current = false;
  }, []);

  const toggleRecording = useCallback(() => {
    if (micStartPendingRef.current) return;
    if (isRecordingRef.current) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [startRecording, stopRecording]);

  const interrupt = useCallback(() => {
    if (realtimeClientRef.current) {
      realtimeClientRef.current.cancelResponse();
    }
    if (audioManagerRef.current) {
      audioManagerRef.current.stopPlayback();
    }
    resetTranscripts();
    setAgentState('interrupted');
    setIsProcessing(false);
  }, [resetTranscripts]);

  const initialize = useCallback(
    async (initConfig: RealtimeConfig, configId: string | null = null) => {
      console.log('[useVoiceAgent] initialize called', {
        configId,
        hasExistingSession: !!sessionIdRef.current
      });
      try {
        setError(null);
        if (!configId) {
          throw new Error('Select an agent preset before starting the voice agent.');
        }
        const baseConfig = mergeRealtimeConfig(config, initConfig);
        const hydratedConfig = await hydrateConfigFromPreset(configId, baseConfig);
        metricsCollectorRef.current?.reset();
        setProviderMetrics(EMPTY_PROVIDER_METRICS);
        setConfig(hydratedConfig);
        setActiveConfigId(configId);
        activeConfigIdRef.current = configId;
        syncRagMetadata(hydratedConfig);
        resetTranscripts();
        savedMessagesRef.current.clear();
        messagesRef.current = [];
        setMessages([]);
        setToolEvents([]);
        setRagResult(null);
        setRagError(null);
        setRagInvoked(false);
        setIsRagLoading(false);
        setAdapterError(null);
        setActiveModelRoute('voice');

        await loadMCPTools(configId, vaUser?.id);
        if (isGPTLiveModel(hydratedConfig.model)) {
          const policy = modelPolicyRef.current;
          registerRagKnowledgeTool({
            enabled: policy.mode !== 'adapter' && Boolean(hydratedConfig.rag_enabled),
            agentConfigId: configId,
            ragMode: hydratedConfig.rag_mode || 'assist',
            spaceIds: hydratedConfig.knowledge_space_ids || [],
            model: hydratedConfig.rag_default_model
          });
          registerAdapterCheckpointTool({
            enabled: (policy.mode === 'adapter' || policy.mode === 'automatic') && Boolean(policy.adapter),
            jobId: policy.adapter?.id,
            systemPrompt: policy.adapterSystemPrompt,
            backend: policy.adapter?.backend
          });
        }

        if (realtimeClientRef.current) {
          console.log('[useVoiceAgent] disposing previous realtime client instance');
          stopRecording();
          realtimeClientRef.current.disconnect();
          realtimeClientRef.current = null;
        }

        const previousSessionId = sessionIdRef.current;
        if (previousSessionId) {
          const { error: previousSessionError } = await supabase
            .from('va_sessions')
            .update({ status: 'ended', updated_at: new Date().toISOString() })
            .eq('id', previousSessionId);
          if (previousSessionError) {
            console.warn('[useVoiceAgent] failed to close previous session row', previousSessionError);
          }
          sessionIdRef.current = null;
          setSessionId(null);
        }

        const sid = await createSession(hydratedConfig, configId);
        if (!sid) throw new Error('Failed to create session');

        sessionIdRef.current = sid;
        setSessionId(sid);
        console.log('[useVoiceAgent] session row created', { sessionId: sid });
        const benchmarkTrace = getBenchmarkTrace();
        if (benchmarkTrace) {
          void supabase
            .from('voice_benchmark_runs')
            .update({
              session_id: sid,
              status: 'running',
              started_at: new Date().toISOString()
            })
            .eq('id', benchmarkTrace.runId)
            .then(({ error: benchmarkError }) => {
              if (benchmarkError && !/does not exist|schema cache/i.test(benchmarkError.message)) {
                console.warn('[VoiceBenchmark] failed to attach runtime session', benchmarkError.message);
              }
            });
        }

        const provider = hydratedConfig.voice_provider ?? 'openai_realtime';
        const runtimeBenchmarkTrace = getBenchmarkTrace();
        const benchmarkRunId = runtimeBenchmarkTrace?.remoteSnapshotReady ? runtimeBenchmarkTrace.runId : undefined;

        if (!audioManagerRef.current) {
          audioManagerRef.current = getAudioManager();
        }
        if (audioManagerRef.current && (provider === 'personaplex' || provider === 'elevenlabs_tts' || provider === 'xai_realtime' || provider === 'gemini_live')) {
          if (audioManagerRef.current.isReady()) {
            console.warn('[useVoiceAgent] AudioManager already ready - reusing singleton');
          } else {
            console.log('[useVoiceAgent] Initializing AudioManager singleton');
            await audioManagerRef.current.initialize();
          }
        }

        let gatewaySession: { token: string; gateway_ws_url: string } | null = null;
        let elevenLabsSession: {
          token: string;
          gateway_ws_url: string;
        } | null = null;
        let realtimeWebSocketToken: string | null = null;
        if (provider === 'personaplex') {
          gatewaySession = await requestPersonaPlexGatewayToken({
            agentId: configId,
            sessionId: sid,
            origin: window.location.origin
          });
        } else if (provider === 'elevenlabs_tts') {
          const [gateway, realtimeSecret] = await Promise.all([
            requestElevenLabsGatewayToken({
              agentId: configId,
              sessionId: sid,
              origin: window.location.origin,
              benchmarkRunId
            }),
            requestRealtimeWebSocketSecret(configId, benchmarkRunId)
          ]);
          elevenLabsSession = gateway;
          realtimeWebSocketToken = realtimeSecret.token;
        } else if (provider === 'xai_realtime') {
          const realtimeSecret = await requestRealtimeWebSocketSecret(configId, benchmarkRunId);
          realtimeWebSocketToken = realtimeSecret.token;
        }

        realtimeClientRef.current =
          provider === 'personaplex'
            ? new PersonaPlexVoiceAdapter(hydratedConfig, {
                gatewayUrl: gatewaySession?.gateway_ws_url || '',
                token: gatewaySession?.token || '',
                agentId: configId,
                sessionId: sid
              })
            : provider === 'elevenlabs_tts'
              ? new ElevenLabsVoiceAdapter(
                  hydratedConfig,
                  {
                    gatewayUrl: elevenLabsSession?.gateway_ws_url || '',
                    token: elevenLabsSession?.token || '',
                    agentId: configId,
                    sessionId: sid
                  },
                  {
                    apiKey: realtimeWebSocketToken || undefined
                  }
                )
              : provider === 'elevenlabs_agent'
                ? new ElevenLabsAgentAdapter(hydratedConfig, {
                    userId: vaUser?.id,
                    finalizeUsage: async (conversationId) => {
                      const usage = await finalizeElevenLabsAgentUsage({
                        configId,
                        sessionId: sid,
                        conversationId
                      });
                      console.log('[useVoiceAgent] ElevenLabs usage finalized', usage);
                      return usage;
                    },
                    getSignedUrl: () =>
                      requestElevenLabsAgentSignedUrl({
                        agentId: configId,
                        sessionId: sid,
                        origin: window.location.origin
                      })
                  })
                : provider === 'xai_realtime'
                  ? new RealtimeAPIClient(hydratedConfig, {
                      apiKey: realtimeWebSocketToken || undefined,
                      provider: 'xai'
                    })
                : provider === 'gemini_live'
                  ? new GeminiLiveAdapter(hydratedConfig, {
                      // A fresh single-use token per connection, including session resumptions.
                      getToken: () => requestGeminiAgentToken(configId)
                    })
                : await (async () => {
                    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
                    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
                    const {
                      data: { session }
                    } = await supabase.auth.getSession();
                    if (!supabaseUrl || !anonKey || !session?.access_token) {
                      throw new Error('Authenticated Realtime session configuration is unavailable');
                    }
                    const sessionUrl = new URL(`${supabaseUrl.replace(/\/$/, '')}/functions/v1/realtime-session`);
                    sessionUrl.searchParams.set('agent_id', configId);
                    const policy = modelPolicyRef.current;
                    sessionUrl.searchParams.set('model_policy', policy.mode);
                    if (policy.adapter?.id) sessionUrl.searchParams.set('adapter_id', policy.adapter.id);
                    if (benchmarkRunId) {
                      sessionUrl.searchParams.set('benchmark_run_id', benchmarkRunId);
                    }
                    return new RealtimeAPIClient(hydratedConfig, {
                      webrtc: {
                        sessionUrl: sessionUrl.toString(),
                        headers: {
                          apikey: anonKey,
                          Authorization: `Bearer ${session.access_token}`
                        }
                      }
                    });
                  })();

        attachRealtimeHandlers();
        const connectTimeoutMs = 15000;
        let connectTimeout: number | null = null;
        const connectPromise = realtimeClientRef.current.connect();
        const timeoutPromise = new Promise<void>((_, reject) => {
          connectTimeout = window.setTimeout(() => {
            reject(new Error('Realtime connection timeout'));
          }, connectTimeoutMs);
        });
        try {
          await Promise.race([connectPromise, timeoutPromise]);
        } finally {
          if (connectTimeout) {
            window.clearTimeout(connectTimeout);
            connectTimeout = null;
          }
        }
        console.log('[useVoiceAgent] realtime socket connected');
        startMetering();
        setAgentState('idle');
        const activeBenchmark = getBenchmarkTrace();
        if (
          activeBenchmark?.autoInjectAudio &&
          activeBenchmark.inputAudioAssetKey &&
          realtimeClientRef.current.injectAudio
        ) {
          const encodedAudio = await loadBenchmarkAudio(activeBenchmark.inputAudioAssetKey);
          if (encodedAudio) {
            await realtimeClientRef.current.injectAudio(encodedAudio);
          }
        }
      } catch (err: any) {
        console.error('[useVoiceAgent] Failed to initialize agent:', err);

        const failedSessionId = sessionIdRef.current;
        if (failedSessionId) {
          const { error: failedSessionError } = await supabase
            .from('va_sessions')
            .update({ status: 'ended', updated_at: new Date().toISOString() })
            .eq('id', failedSessionId);
          if (failedSessionError) {
            console.warn('[useVoiceAgent] failed to close unsuccessful session row', failedSessionError);
          }
          sessionIdRef.current = null;
          setSessionId(null);
        }

        if (audioManagerRef.current && !audioManagerRef.current.isCurrentlyInitializing()) {
          audioManagerRef.current.close(true);
          audioManagerRef.current = null;
        }
        const errorMessage =
          err.name === 'NotAllowedError'
            ? 'Microphone permission denied. Please allow microphone access to use the voice agent.'
            : err.name === 'NotFoundError'
              ? 'No microphone found. Please connect a microphone to use the voice agent.'
              : `Failed to initialize: ${err.message}`;
        setError(errorMessage);
        throw err;
      }
    },
    [
      attachRealtimeHandlers,
      config,
      createSession,
      hydrateConfigFromPreset,
      mergeRealtimeConfig,
      resetTranscripts,
      startMetering,
      stopRecording,
      syncRagMetadata,
      vaUser?.id
    ]
  );

  const getAdapter = useCallback(() => realtimeClientRef.current, []);

  const cleanup = useCallback(async () => {
    if (isCleaningUpRef.current) return;
    isCleaningUpRef.current = true;
    console.log('[useVoiceAgent] cleanup start', {
      sessionId: sessionIdRef.current,
      realtimeConnected: realtimeClientRef.current?.isConnected() ?? false
    });

    stopRecording();
    if (audioIntervalRef.current) {
      clearInterval(audioIntervalRef.current);
      audioIntervalRef.current = null;
    }

    if (realtimeClientRef.current) {
      try {
        realtimeClientRef.current.disconnect();
        console.log('[useVoiceAgent] realtime socket closed during cleanup');
      } catch (cleanupErr) {
        console.warn('Error during realtime client disconnect:', cleanupErr);
      }
      realtimeClientRef.current = null;
    }

    if (audioManagerRef.current) {
      try {
        if (audioManagerRef.current.isCurrentlyInitializing()) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        audioManagerRef.current.close(true);
      } catch (cleanupErr) {
        console.warn('Error during audio manager cleanup:', cleanupErr);
      }
      audioManagerRef.current = null;
    }

    const currentSessionId = sessionIdRef.current;
    if (currentSessionId) {
      try {
        await supabase
          .from('va_sessions')
          .update({
            status: 'ended',
            updated_at: new Date().toISOString()
          })
          .eq('id', currentSessionId);
        console.log('[useVoiceAgent] session marked ended', {
          sessionId: currentSessionId
        });
      } catch (err) {
        console.warn('Error updating session status:', err);
      }
    }

    sessionIdRef.current = null;
    setSessionId(null);
    setMessages([]);
    messagesRef.current = [];
    setToolEvents([]);
    setRagResult(null);
    setRagError(null);
    setRagInvoked(false);
    setIsRagLoading(false);
    setVoiceMetrics(EMPTY_VOICE_METRICS);
    setProviderMetrics(EMPTY_PROVIDER_METRICS);
    syncRagMetadata(config);
    resetTranscripts();
    setIsProcessing(false);
    setAgentState('idle');
    setIsConnected(false);
    micStartedRef.current = false;
    isCleaningUpRef.current = false;
    shouldPersistSession.current = true;
  }, [config, resetTranscripts, stopRecording, syncRagMetadata]);

  useEffect(() => {
    return () => {
      console.log('[useVoiceAgent] unmount effect fired', {
        shouldPersist: shouldPersistSession.current
      });
      if (!shouldPersistSession.current) {
        cleanup();
      }
    };
  }, [cleanup]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleBeforeUnload = () => {
      shouldPersistSession.current = false;
      console.log('[useVoiceAgent] beforeunload triggered cleanup');
      cleanup();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [cleanup]);

  useEffect(() => {
    if (sessionIdRef.current && realtimeClientRef.current) {
      if (!realtimeClientRef.current.isConnected()) {
        console.log('[useVoiceAgent] attempting socket reconnect on remount', {
          sessionId: sessionIdRef.current
        });
        realtimeClientRef.current.reconnect().catch((err) => {
          console.warn('Failed to reconnect realtime client on mount', err);
        });
      } else {
        console.log('[useVoiceAgent] realtime client already connected on remount');
      }
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      console.log('[useVoiceAgent] visibilitychange', document.visibilityState);
      if (
        document.visibilityState === 'visible' &&
        sessionIdRef.current &&
        realtimeClientRef.current &&
        !realtimeClientRef.current.isConnected()
      ) {
        console.log('[useVoiceAgent] visibilitychange triggered reconnect', {
          sessionId: sessionIdRef.current
        });
        realtimeClientRef.current.reconnect().catch((err) => {
          console.warn('Failed to reconnect realtime client after visibility change', err);
        });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const updateConfig = useCallback(
    (newConfig: RealtimeConfig) => {
      setConfig((prev) => {
        const merged = mergeRealtimeConfig(prev, newConfig);
        syncRagMetadata(merged);
        if (realtimeClientRef.current && isConnected) {
          realtimeClientRef.current.updateSessionConfig(merged);
        }
        return merged;
      });
    },
    [isConnected, mergeRealtimeConfig, syncRagMetadata]
  );

  const setActiveConfig = useCallback((configId: string | null) => {
    setActiveConfigId(configId);
    activeConfigIdRef.current = configId;
  }, []);

  return {
    isConnected,
    isRecording,
    isStartingRecording,
    messages,
    waveformData,
    volume,
    sessionId,
    isProcessing,
    config,
    error,
    agentState,
    liveUserTranscript,
    liveAssistantTranscript,
    activeConfigId,
    toolEvents,
    ragResult,
    ragInvoked,
    ragError,
    isRagLoading,
    voiceMetrics,
    providerMetrics,
    modelRouteMetrics,
    modelRouteTurns,
    voiceReceipts,
    activeModelRoute,
    adapterError,
    setConfig: updateConfig,
    setActiveConfig,
    resetModelRouteMetrics,
    initialize,
    toggleRecording,
    interrupt,
    sendA2UIEvent,
    cleanup,
    getAdapter
  };
}
