import { useState, useEffect, useCallback, useRef } from 'react';
import { useVoiceAgent } from '../hooks/useVoiceAgent';
import { chooseModelPolicy, chooseTrainedAdapter } from '../../shared/model-policy-selection';
import { resolveAdapterSystemPrompt } from '../../shared/adapter-system-prompt';
import { RealtimeConfig, Message } from '../types/voice-agent';
import { getAllTools, loadMCPTools } from '../lib/tools-registry';
import { configPresetToRealtimeConfig, getAllConfigPresets, AgentConfigPreset } from '../lib/config-service';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useAgentState } from '../state/agentState';
import { BookOpenCheck, BrainCircuit, Loader2, Mic, MicOff, RefreshCw, Sparkles } from 'lucide-react';

import { MainLayout } from './layout/MainLayout';
import { Sidebar } from './layout/Sidebar';
import { TopBar } from './layout/TopBar';
import { WorkspaceSidePanels } from './layout/WorkspaceSidePanels';
import { VoiceInteractionArea } from './voice/VoiceInteractionArea';
import { useGeminiCamera } from '../hooks/useGeminiCamera';
import { GeminiCameraStage } from './voice/GeminiCameraStage';
import { VoiceEmbedPanel } from './voice/VoiceEmbedPanel';
import { VoiceConversationReceipt } from './voice/VoiceConversationReceipt';
import type { VoiceTurnReceipt } from '../../shared/voice-receipts';
import { ConversationThread } from './conversation/ConversationThread';
import { ToolsList } from './tools/ToolsList';
import { ToolExecutionFeed } from './tools/ToolExecutionFeed';
import { EvaluatorPanel } from './voice-eval/EvaluatorPanel';
import { Button } from './ui/Button';
import { SessionHistory } from './session/SessionHistory';
import { WebSearchSkillCard } from './settings/WebSearchSkillCard';
import { SettingsPanel } from './panels/SettingsPanel';
import { MCPPanel } from './panels/MCPPanel';
import { N8NPanel } from './panels/N8NPanel';
import { Card } from './ui/Card';
import { UsageDashboard } from './usage/UsageDashboard';
import { EmbedUsageDashboard } from './usage/EmbedUsageDashboard';
import { WelcomeHero } from './welcome/WelcomeHero';
import { StartSessionButton } from './welcome/StartSessionButton';
import { cn } from '../lib/utils';
import { OPENAI_MODELS } from '../../shared/openai-models';
import type { AgentModelPolicy, VoiceAdapterCheckpoint } from '../types/agent-model-policy';

const defaultConfig: RealtimeConfig = {
  model: OPENAI_MODELS.realtime.default,
  voice: 'alloy',
  voice_provider: 'openai_realtime',
  voice_persona_prompt: null,
  voice_id: null,
  voice_sample_rate_hz: null,
  a2ui_enabled: false,
  instructions: 'You are a helpful AI voice assistant. You can help users with various tasks, answer questions, and execute tools when needed. Be conversational and friendly.',
  temperature: 0.8,
  max_response_output_tokens: 4096,
  turn_detection: {
    type: 'server_vad',
    threshold: 0.75,
    prefix_padding_ms: 150,
    silence_duration_ms: 700
  }
};

const MODEL_POLICY_KEY = 'viaana-agent-model-policy-v1';
const ADAPTER_SELECTION_KEY = 'viaana-agent-adapter-v1';

const formatRelative = (dateString?: string | null) => {
  if (!dateString) return 'moments ago';
  const date = new Date(dateString);
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
};

const isActiveMcpStatus = (status?: string | null) => {
  if (!status) return false;
  return status === 'active' || status === 'connected';
};

function mergeRealtimeConfig(prev: RealtimeConfig | null, next: RealtimeConfig): RealtimeConfig {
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
    rag_mode: next.rag_mode ?? fallback?.rag_mode,
    rag_default_model: next.rag_default_model ?? fallback?.rag_default_model ?? null,
    knowledge_vector_store_ids: next.knowledge_vector_store_ids ?? fallback?.knowledge_vector_store_ids,
    knowledge_space_ids: next.knowledge_space_ids ?? fallback?.knowledge_space_ids
  };
}

type VoiceAgentProps = {
  onNavigateRoutedVoice?: (agentId: string | null) => void;
  onNavigateChat?: () => void;
  onNavigateVoiceLab?: () => void;
  onNavigateTranslation?: () => void;
  onNavigateOpenWeightLab?: () => void;
  onOpenKnowledgeBase?: () => void;
  showCreateAgent?: boolean;
  onOpenCreateAgent?: () => void;
  onCloseCreateAgent?: () => void;
  showSkills?: boolean;
  onOpenSkills?: () => void;
  onCloseSkills?: () => void;
  showUsage?: boolean;
  onOpenUsage?: () => void;
  onCloseUsage?: () => void;
  showEmbedUsage?: boolean;
  onOpenEmbedUsage?: () => void;
  onCloseEmbedUsage?: () => void;
};

type MCPConnectionSummary = {
  id: string;
  name: string;
  status?: string | null;
  toolCount: number;
  tools: string[];
};

type AdapterRegistryJob = {
  id: string;
  name: string;
  dataset_name: string;
  backend?: 'local' | 'tinker';
  status: string;
  artifact_sha256?: string;
  completed_at?: number;
};

export function VoiceAgent({
  onNavigateRoutedVoice,
  onNavigateChat,
  onNavigateVoiceLab,
  onNavigateTranslation,
  onNavigateOpenWeightLab,
  onOpenKnowledgeBase,
  showCreateAgent,
  onOpenCreateAgent,
  onCloseCreateAgent,
  showSkills,
  onOpenSkills,
  onCloseSkills,
  showUsage,
  onOpenUsage,
  onCloseUsage,
  showEmbedUsage,
  onOpenEmbedUsage,
  onCloseEmbedUsage
}: VoiceAgentProps = {}) {
  const { vaUser, providerKeys, refreshProfile, signOut } = useAuth();
  const {
    activeConfigId: persistedConfigId,
    setActiveConfigId: persistActiveConfigId,
    preferredModel,
    preferredVoice,
    setPreferredModel,
    setPreferredVoice,
    activePanel,
    setActivePanel
  } = useAgentState((state) => ({
    activeConfigId: state.activeConfigId,
    setActiveConfigId: state.setActiveConfigId,
    preferredModel: state.preferredModel,
    preferredVoice: state.preferredVoice,
    setPreferredModel: state.setPreferredModel,
    setPreferredVoice: state.setPreferredVoice,
    activePanel: state.activePanel,
    setActivePanel: state.setActivePanel
  }));
  const [isSettingsOpen, setIsSettingsOpen] = useState(activePanel === 'settings');
  const [isMCPPanelOpen, setIsMCPPanelOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('va-mcp-panel-open') === 'true';
  });
  const [isN8NPanelOpen, setIsN8NPanelOpen] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isSwitchingPreset, setIsSwitchingPreset] = useState(false);
  const [localWorkspaceView, setLocalWorkspaceView] = useState<'runtime' | 'configure' | 'skills' | 'usage' | 'embed-usage'>('runtime');
  const [currentConfig, setCurrentConfig] = useState<RealtimeConfig>(() => ({
    ...defaultConfig,
    model: preferredModel || defaultConfig.model,
    voice: preferredVoice || defaultConfig.voice
  }));
  const [activeConfigName, setActiveConfigName] = useState<string | undefined>();
  const [viewMode, setViewMode] = useState<'current' | 'history'>(activePanel === 'logs' ? 'history' : 'current');
  const [selectedHistoricalSessionId, setSelectedHistoricalSessionId] = useState<string | undefined>();
  const [historicalMessages, setHistoricalMessages] = useState<Message[]>([]);
  const [historicalReceipts, setHistoricalReceipts] = useState<VoiceTurnReceipt[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [pendingConfigId, setPendingConfigId] = useState<string | null>(persistedConfigId);
  const [presets, setPresets] = useState<AgentConfigPreset[]>([]);
  const [isWorkspaceView, setIsWorkspaceView] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('va-workspace-view') === 'true';
  });
  const [isEvaluatorOpen, setIsEvaluatorOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('va-evaluator-enabled') === 'true';
  });
  const [mcpConnectionSummary, setMcpConnectionSummary] = useState<MCPConnectionSummary[]>([]);
  const [isMcpSummaryLoading, setIsMcpSummaryLoading] = useState(false);
  const [sessionElapsedSeconds, setSessionElapsedSeconds] = useState(0);
  const [modelPolicyMode, setModelPolicyMode] = useState<AgentModelPolicy>(() => {
    if (typeof window === 'undefined') return 'rag';
    const stored = window.localStorage.getItem(MODEL_POLICY_KEY);
    return stored === 'adapter' || stored === 'automatic' ? stored : 'rag';
  });
  const [adapterJobs, setAdapterJobs] = useState<VoiceAdapterCheckpoint[]>([]);
  const [selectedAdapterId, setSelectedAdapterId] = useState(() => typeof window === 'undefined' ? '' : window.localStorage.getItem(ADAPTER_SELECTION_KEY) || '');
  const [adapterRegistryError, setAdapterRegistryError] = useState<string | null>(null);
  const [isAdapterRegistryLoading, setIsAdapterRegistryLoading] = useState(false);
  const [adapterRegistryRefreshKey, setAdapterRegistryRefreshKey] = useState(0);
  const consecutiveEmptyAdapterResponsesRef = useRef(0);
  const selectedAdapter = adapterJobs.find((job) => job.id === selectedAdapterId) || null;
  const selectedAdapterIsWren = /wren/i.test(`${selectedAdapter?.name || ''} ${selectedAdapter?.datasetName || ''}`);
  const resumeSessionRef = useRef<{ config: RealtimeConfig; presetId: string | null } | null>(null);
  const resolvePresetRuntimeConfig = useCallback((baseConfig: RealtimeConfig) => {
    // The saved preset is also loaded by the server when it creates the
    // provider session. Keep its transport-critical model and voice intact so
    // the browser and server always negotiate the same protocol.
    return { ...baseConfig };
  }, []);
  const rememberSessionConfig = useCallback((sessionConfig: RealtimeConfig, presetId: string | null) => {
    resumeSessionRef.current = { config: sessionConfig, presetId };
  }, []);
  const clearRememberedSession = useCallback(() => {
    resumeSessionRef.current = null;
  }, []);
  const availableTools = getAllTools();
  const toolSummary = {
    total: availableTools.length,
    mcpCount: availableTools.filter(tool => tool.source !== 'n8n').length,
    n8nCount: availableTools.filter(tool => tool.source === 'n8n').length,
    preview: availableTools.slice(0, 6)
  };

  const {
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
    voiceReceipts,
    activeModelRoute,
    adapterError,
    setConfig,
    setActiveConfig,
    resetModelRouteMetrics,
    initialize,
    toggleRecording,
    sendA2UIEvent,
    cleanup,
    getAdapter
  } = useVoiceAgent({
    mode: modelPolicyMode,
    adapter: selectedAdapter,
    adapterSystemPrompt: resolveAdapterSystemPrompt(selectedAdapter)
  });
  const geminiCamera = useGeminiCamera(getAdapter, isConnected);

  useEffect(() => {
    window.localStorage.setItem(MODEL_POLICY_KEY, modelPolicyMode);
  }, [modelPolicyMode]);

  useEffect(() => {
    if (selectedAdapterId) window.localStorage.setItem(ADAPTER_SELECTION_KEY, selectedAdapterId);
    else window.localStorage.removeItem(ADAPTER_SELECTION_KEY);
  }, [selectedAdapterId]);

  useEffect(() => {
    if (!vaUser?.id) return;
    let cancelled = false;
    const loadAdapters = async () => {
      if (!cancelled) setIsAdapterRegistryLoading(true);
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error('Sign in again to load trained adapters.');
      const response = await fetch('/api/open-weight-training', { headers: { Authorization: `Bearer ${token}` } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Adapter registry failed (${response.status})`);
      if (cancelled) return;
      const registryJobs = (Array.isArray(body.jobs) ? body.jobs : []) as AdapterRegistryJob[];
      const jobs = registryJobs
        .filter((job) => job.status === 'completed')
        .map((job): VoiceAdapterCheckpoint => ({
          id: job.id,
          name: job.name,
          datasetName: job.dataset_name,
          backend: job.backend === 'tinker' ? 'tinker' : 'local',
          artifactSha256: job.artifact_sha256,
          completedAt: job.completed_at
        }))
        .sort((a: VoiceAdapterCheckpoint, b: VoiceAdapterCheckpoint) => (b.completedAt || 0) - (a.completedAt || 0));
      if (jobs.length) {
        consecutiveEmptyAdapterResponsesRef.current = 0;
        setAdapterJobs(jobs);
        setSelectedAdapterId((current) => jobs.some((job: VoiceAdapterCheckpoint) => job.id === current) ? current : '');
      } else {
        consecutiveEmptyAdapterResponsesRef.current += 1;
        if (consecutiveEmptyAdapterResponsesRef.current >= 3) {
          setAdapterJobs([]);
          setSelectedAdapterId('');
        }
      }
      setAdapterRegistryError(null);
    };
    const refresh = () => loadAdapters()
      .catch((reason) => {
        if (!cancelled) setAdapterRegistryError(reason instanceof Error ? reason.message : 'Unable to load trained adapters');
      })
      .finally(() => {
        if (!cancelled) setIsAdapterRegistryLoading(false);
      });
    void refresh();
    const timer = window.setInterval(refresh, 10_000);
    const handleVisibility = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [vaUser?.id, adapterRegistryRefreshKey]);

  useEffect(() => {
    if (!sessionId) {
      setSessionElapsedSeconds(0);
      return;
    }
    const startedAt = performance.now();
    const updateElapsed = () => setSessionElapsedSeconds(Math.max(0, Math.floor((performance.now() - startedAt) / 1000)));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [sessionId]);

  const handleStart = useCallback(async (override?: { config: RealtimeConfig; presetId: string | null }) => {
    if (isInitializing) return;
    const configToUse = override?.config ?? currentConfig;
    const presetIdToUse = override?.presetId ?? pendingConfigId;
    if (!presetIdToUse) {
      console.warn('Attempted to start voice agent without a preset');
      return;
    }

    console.log('[VoiceAgent] handleStart', {
      presetId: presetIdToUse,
      overrideProvided: !!override,
      viewMode
    });
    setIsInitializing(true);
    try {
      if (!override?.config && !isInitialized) resetModelRouteMetrics();
      await initialize(configToUse, presetIdToUse);
      rememberSessionConfig(configToUse, presetIdToUse);
      setIsInitialized(true);
      setIsWorkspaceView(true);
    } catch (error) {
      console.error('Initialization error:', error);
    } finally {
      setIsInitializing(false);
    }
  }, [currentConfig, pendingConfigId, initialize, rememberSessionConfig, isInitializing, isInitialized, resetModelRouteMetrics]);

  const handleEnd = useCallback(async () => {
    console.log('[VoiceAgent] handleEnd invoked, cleaning up session');
    clearRememberedSession();
    await cleanup();
    setIsInitialized(false);
    setViewMode('current');
    setSelectedHistoricalSessionId(undefined);
    setHistoricalMessages([]);
  }, [cleanup, clearRememberedSession]);

  const verifySessionHasMessages = async (sessionId: string): Promise<number> => {
    try {
      const { count, error } = await supabase
        .from('va_messages')
        .select('*', { count: 'exact', head: true })
        .eq('session_id', sessionId);

      if (error) {
        console.error('❌ Error checking message count:', error);
        return 0;
      }

      console.log(`📊 Session ${sessionId} has ${count} messages in database`);
      return count || 0;
    } catch (error) {
      console.error('❌ Exception checking message count:', error);
      return 0;
    }
  };

  const handleSessionSelect = useCallback(async (sessionId: string, retryCount = 0) => {
    console.log('🔍 Session selected:', sessionId, 'Retry attempt:', retryCount);
    console.log('📊 Current state before load:', {
      viewMode,
      selectedHistoricalSessionId,
      historicalMessagesCount: historicalMessages.length
    });

    setIsLoadingHistory(true);
    setHistoryError(null);
    setHistoricalMessages([]);
    setSelectedHistoricalSessionId(sessionId);
    setViewMode('history');
    setHistoricalReceipts([]);
    void supabase
      .from('va_sessions')
      .select('session_metadata')
      .eq('id', sessionId)
      .maybeSingle()
      .then(({ data: sessionRow }) => {
        const receipts = sessionRow?.session_metadata?.voice_receipts;
        setHistoricalReceipts(Array.isArray(receipts) ? receipts : []);
      });

    try {
      const messageCount = await verifySessionHasMessages(sessionId);
      console.log(`📋 Verification: Session should have ${messageCount} messages`);

      if (messageCount === 0) {
        console.warn('⚠️ Session has no messages in database');
        setHistoricalMessages([]);
        setIsLoadingHistory(false);
        return;
      }

      console.log('📥 Fetching messages for session:', sessionId);
      console.log('🔍 Query details: table=va_messages, filter=session_id=', sessionId);

      const { data, error } = await supabase
        .from('va_messages')
        .select('id, session_id, role, content, audio_metadata, timestamp, tool_calls')
        .eq('session_id', sessionId)
        .order('timestamp', { ascending: true });

      console.log('📦 Raw Supabase response:', {
        dataLength: data?.length || 0,
        hasError: !!error,
        errorMessage: error?.message
      });

      if (error) {
        console.error('❌ Supabase query error:', {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code
        });

        if (retryCount < 2) {
          console.log(`🔄 Retrying query (attempt ${retryCount + 1})...`);
          await new Promise(resolve => setTimeout(resolve, 1000));
          return handleSessionSelect(sessionId, retryCount + 1);
        }

        setHistoryError(`Failed to load messages after ${retryCount + 1} attempts: ${error.message}`);
        setHistoricalMessages([]);
        return;
      }

      if (!data) {
        console.warn('⚠️ Query returned null data');
        setHistoricalMessages([]);
        return;
      }

      console.log(`✅ Retrieved ${data.length} messages from database (expected ${messageCount})`);

      if (data.length !== messageCount) {
        console.warn(`⚠️ Message count mismatch! Expected ${messageCount}, got ${data.length}`);
      }

      if (data.length > 0) {
        console.log('📋 First message sample:', JSON.stringify(data[0], null, 2));
        console.log('📋 Last message sample:', JSON.stringify(data[data.length - 1], null, 2));
      }

      const messages = data.map((msg, index) => {
        try {
          const transformed = {
            id: msg.id,
            session_id: msg.session_id,
            role: msg.role as 'user' | 'assistant' | 'system',
            content: msg.content || '',
            audio_metadata: msg.audio_metadata || {},
            timestamp: msg.timestamp,
            tool_calls: Array.isArray(msg.tool_calls) ? msg.tool_calls : []
          };
          console.log(`✅ Transformed message ${index + 1}/${data.length}:`, {
            id: transformed.id,
            role: transformed.role,
            contentLength: transformed.content.length,
            hasToolCalls: transformed.tool_calls.length > 0
          });
          return transformed;
        } catch (err) {
          console.error(`❌ Error transforming message ${index}:`, err, msg);
          throw err;
        }
      });

      console.log('✅ Successfully transformed all messages:', messages.length);
      console.log('📊 Message roles breakdown:', {
        user: messages.filter(m => m.role === 'user').length,
        assistant: messages.filter(m => m.role === 'assistant').length,
        system: messages.filter(m => m.role === 'system').length
      });

      setIsLoadingHistory(false);
      setHistoricalMessages(messages);
      console.log('✅ State updated with historical messages');
      console.log('📊 Final state check:', {
        historicalMessagesLength: messages.length,
        isLoadingHistory: false,
        viewMode: 'history'
      });
    } catch (error: any) {
      console.error('❌ Exception during message loading:', {
        error,
        message: error.message,
        stack: error.stack
      });
      setIsLoadingHistory(false);
      setHistoryError(`Error: ${error.message || 'Unknown error'}`);
      setHistoricalMessages([]);
      console.log('❌ Loading failed, state reset');
    }
  }, [viewMode, selectedHistoricalSessionId, historicalMessages.length]);

  const handleBackToCurrent = () => {
    console.log('⬅️ Returning to current session');
    setViewMode('current');
    setSelectedHistoricalSessionId(undefined);
    setHistoricalMessages([]);
    setHistoryError(null);
    setIsLoadingHistory(false);
  };

  const loadMcpConnectionSummary = useCallback(async () => {
    if (!vaUser?.id) {
      setMcpConnectionSummary([]);
      return;
    }

    setIsMcpSummaryLoading(true);
    try {
      const { data: connections, error } = await supabase
        .from('va_mcp_connections')
        .select('id,name,status,created_at')
        .order('created_at', { ascending: false });

      if (error) throw error;

      const activeConnections = (connections || []).filter((connection) => isActiveMcpStatus(connection.status));
      const connectionIds = activeConnections.map((connection) => connection.id);

      if (connectionIds.length === 0) {
        setMcpConnectionSummary([]);
        return;
      }

      const { data: tools, error: toolsError } = await supabase
        .from('va_mcp_tools')
        .select('connection_id,tool_name,is_enabled')
        .in('connection_id', connectionIds)
        .eq('is_enabled', true)
        .order('tool_name');

      if (toolsError) throw toolsError;

      const toolsByConnection = (tools || []).reduce<Record<string, string[]>>((acc, tool) => {
        if (!acc[tool.connection_id]) {
          acc[tool.connection_id] = [];
        }
        acc[tool.connection_id].push(tool.tool_name);
        return acc;
      }, {});

      const summary = activeConnections.map((connection) => {
        const toolNames = toolsByConnection[connection.id] || [];
        return {
          id: connection.id,
          name: connection.name,
          status: connection.status,
          toolCount: toolNames.length,
          tools: toolNames
        };
      });

      setMcpConnectionSummary(summary);
    } catch (error) {
      console.error('Failed to load MCP connection summary:', error);
    } finally {
      setIsMcpSummaryLoading(false);
    }
  }, [vaUser?.id]);

  const refreshTools = useCallback(async () => {
    const targetConfigId = isInitialized
      ? activeConfigId
      : (pendingConfigId || persistedConfigId);
    await loadMCPTools(targetConfigId || undefined, vaUser?.id);
    await loadMcpConnectionSummary();
  }, [isInitialized, activeConfigId, pendingConfigId, persistedConfigId, vaUser?.id, loadMcpConnectionSummary]);

  useEffect(() => {
    refreshTools();
  }, [refreshTools]);

  useEffect(() => {
    console.log('[VoiceAgent] hydrated persisted reactivity', {
      persistedConfigId,
      preferredModel,
      preferredVoice,
      activePanel
    });
  }, [persistedConfigId, preferredModel, preferredVoice, activePanel]);

  useEffect(() => {
    if (isSettingsOpen) {
      setActivePanel('settings');
    } else {
      setActivePanel(viewMode === 'history' ? 'logs' : 'session');
    }
  }, [isSettingsOpen, viewMode, setActivePanel]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isMCPPanelOpen) {
      window.localStorage.setItem('va-mcp-panel-open', 'true');
    } else {
      window.localStorage.removeItem('va-mcp-panel-open');
    }
  }, [isMCPPanelOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isEvaluatorOpen) window.localStorage.setItem('va-evaluator-enabled', 'true');
    else window.localStorage.removeItem('va-evaluator-enabled');
  }, [isEvaluatorOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isWorkspaceView) {
      window.localStorage.setItem('va-workspace-view', 'true');
    } else {
      window.localStorage.removeItem('va-workspace-view');
    }
  }, [isWorkspaceView]);

  useEffect(() => {
    if (showCreateAgent) {
      setIsWorkspaceView(true);
    }
  }, [showCreateAgent]);

  useEffect(() => {
    if (!isInitialized || !config) return;
    const presetId = activeConfigId || pendingConfigId || null;
    if (!presetId) return;
    rememberSessionConfig(config, presetId);
  }, [isInitialized, config, activeConfigId, pendingConfigId, rememberSessionConfig]);

  useEffect(() => {
    if (!isInitialized || isConnected || isInitializing || error) return;
    const snapshot = resumeSessionRef.current;
    if (!snapshot) return;
    console.log('[VoiceAgent] scheduling auto-resume attempt', {
      snapshotPreset: snapshot.presetId,
      activeConfigId: activeConfigId || pendingConfigId
    });
    const timer = setTimeout(() => {
      if (isConnected || isInitializing) return;
       console.log('[VoiceAgent] auto-resume firing', {
         snapshotPreset: snapshot.presetId
       });
      handleStart({ config: snapshot.config, presetId: snapshot.presetId });
    }, 1500);
    return () => clearTimeout(timer);
  }, [isInitialized, isConnected, isInitializing, error, handleStart]);

  const applyPresetToState = useCallback(async (
    preset: AgentConfigPreset,
    options: { restartSession?: boolean } = {}
  ) => {
    console.log('[VoiceAgent] applyPresetToState', {
      presetId: preset.id,
      restartSession: options.restartSession
    });
    const appliedConfig = resolvePresetRuntimeConfig(configPresetToRealtimeConfig(preset));
    setPendingConfigId(preset.id);
    persistActiveConfigId(preset.id);
    setActiveConfig(preset.id);
    setActiveConfigName(preset.name);
    setCurrentConfig(appliedConfig);

    if (options.restartSession && isInitialized) {
      setIsSwitchingPreset(true);
      try {
        await cleanup();
        setIsInitialized(false);
        await initialize(appliedConfig, preset.id);
        rememberSessionConfig(appliedConfig, preset.id);
        setIsInitialized(true);
        setViewMode('current');
        setSelectedHistoricalSessionId(undefined);
        setHistoricalMessages([]);
      } catch (error) {
        console.error('Failed to switch preset:', error);
      } finally {
        setIsSwitchingPreset(false);
      }
    }
  }, [resolvePresetRuntimeConfig, cleanup, initialize, isInitialized, persistActiveConfigId, setActiveConfig, rememberSessionConfig]);

  const refreshPresets = useCallback(async () => {
    try {
      const data = await getAllConfigPresets();
      setPresets(data);
      return data;
    } catch (error) {
      console.error('Failed to load presets:', error);
      return [];
    }
  }, []);

  useEffect(() => {
    if (!vaUser) return;

    (async () => {
      const data = await refreshPresets();
      if (!data.length) return;
      const storedPreset = persistedConfigId
        ? data.find(p => p.id === persistedConfigId)
        : null;
      const preferred = storedPreset
        || data.find(p => p.id === vaUser.default_agent_id)
        || data.find(p => p.is_default)
        || data[0];
      if (preferred) {
        await applyPresetToState(preferred, { restartSession: false });
      }
    })();
  }, [vaUser?.id, vaUser?.default_agent_id, refreshPresets, applyPresetToState, persistedConfigId]);

  const handleMCPConnectionsChanged = () => {
    refreshTools();
  };

  const handleN8NIntegrationsChanged = () => {
    refreshTools();
  };

  const handlePresetChange = async (presetId: string | null) => {
    console.log('[VoiceAgent] handlePresetChange', { presetId });
    if (!presetId) {
      setPendingConfigId(null);
      setActiveConfigName(undefined);
      persistActiveConfigId(null);
      return;
    }
    const preset = presets.find(p => p.id === presetId);
    if (!preset) return;

    await applyPresetToState(preset, { restartSession: true });
  };

  const handlePanelConfigChange = useCallback((newConfig: RealtimeConfig) => {
    console.log('[VoiceAgent] config change from settings panel', {
      model: newConfig.model,
      voice: newConfig.voice
    });
    if (newConfig.model && newConfig.model !== preferredModel) {
      setPreferredModel(newConfig.model);
    }
    if (newConfig.voice && newConfig.voice !== preferredVoice) {
      setPreferredVoice(newConfig.voice);
    }
    const merged = mergeRealtimeConfig(isInitialized ? config : currentConfig, newConfig);
    if (isInitialized) {
      setConfig(merged);
    } else {
      setCurrentConfig(merged);
    }
  }, [isInitialized, preferredModel, preferredVoice, setPreferredModel, setPreferredVoice, setConfig, config, currentConfig, setCurrentConfig]);

  const handleGoToWorkspace = () => {
    console.log('[VoiceAgent] switching to workspace view');
    setIsWorkspaceView(true);
    setActivePanel('session');
  };

  const handleReturnToWelcome = () => {
    console.log('[VoiceAgent] returning to welcome hero');
    setIsWorkspaceView(false);
    if (!isInitialized) {
      setViewMode('current');
      setSelectedHistoricalSessionId(undefined);
      setHistoricalMessages([]);
    }
    setActivePanel('session');
  };

  const isCreateAgentOpen = showCreateAgent ?? localWorkspaceView === 'configure';
  const isSkillsOpen = showSkills ?? localWorkspaceView === 'skills';
  const isUsageOpen = showUsage ?? localWorkspaceView === 'usage';
  const isEmbedUsageOpen = showEmbedUsage ?? localWorkspaceView === 'embed-usage';
  const handleOpenCreateAgent = () => {
    if (onOpenCreateAgent) {
      onOpenCreateAgent();
    } else {
      setLocalWorkspaceView('configure');
    }
  };
  const handleCloseCreateAgent = () => {
    if (onCloseCreateAgent) {
      onCloseCreateAgent();
    } else {
      setLocalWorkspaceView('runtime');
    }
  };
  const handleOpenSkills = () => {
    if (onOpenSkills) {
      onOpenSkills();
    } else {
      setLocalWorkspaceView('skills');
    }
  };
  const handleCloseSkills = () => {
    if (onCloseSkills) {
      onCloseSkills();
    } else {
      setLocalWorkspaceView('runtime');
    }
  };
  const handleOpenUsage = () => {
    if (onOpenUsage) {
      onOpenUsage();
    } else {
      setLocalWorkspaceView('usage');
    }
  };
  const handleCloseUsage = () => {
    if (onCloseUsage) {
      onCloseUsage();
    } else {
      setLocalWorkspaceView('runtime');
    }
  };
  const handleOpenEmbedUsage = () => {
    if (onOpenEmbedUsage) {
      onOpenEmbedUsage();
    } else {
      setLocalWorkspaceView('embed-usage');
    }
  };
  const handleCloseEmbedUsage = () => {
    if (onCloseEmbedUsage) {
      onCloseEmbedUsage();
    } else {
      setLocalWorkspaceView('runtime');
    }
  };

  const sidebar = (
    <Sidebar
      isConnected={isConnected}
      activeNav={
        isCreateAgentOpen
          ? 'create'
          : isSkillsOpen
            ? 'skills'
            : isUsageOpen
              ? 'usage'
              : isEmbedUsageOpen
                ? 'embed-usage'
                : 'voice'
      }
      onNavigateVoice={() => {
        handleCloseCreateAgent();
        handleCloseSkills();
        handleCloseUsage();
        handleCloseEmbedUsage();
      }}
      onNavigateChat={onNavigateChat}
      onNavigateVoiceLab={onNavigateVoiceLab}
      onNavigateTranslation={onNavigateTranslation}
      onNavigateOpenWeightLab={onNavigateOpenWeightLab}
      onNavigateSkills={() => {
        handleOpenSkills();
        handleCloseCreateAgent();
        handleCloseUsage();
        handleCloseEmbedUsage();
      }}
      onOpenKnowledgeBase={onOpenKnowledgeBase}
      onOpenUsage={handleOpenUsage}
      onOpenEmbedUsage={handleOpenEmbedUsage}
      onOpenSettings={() => {
        handleOpenCreateAgent();
        handleCloseSkills();
        handleCloseUsage();
        handleCloseEmbedUsage();
      }}
      allowVoiceNavWhenActive={isCreateAgentOpen}
    />
  );

  const showSidePanels = !isSkillsOpen && !isUsageOpen && !isEmbedUsageOpen;
  const sidePanels = showSidePanels ? (
    <WorkspaceSidePanels
      toolsCount={availableTools.length}
      historyContent={
        <SessionHistory
          onSessionSelect={handleSessionSelect}
          selectedSessionId={selectedHistoricalSessionId}
          currentSessionId={sessionId}
        />
      }
      toolsContent={<ToolsList mcpTools={availableTools} />}
      showHistory={!isCreateAgentOpen && !isSkillsOpen && !isUsageOpen && !isEmbedUsageOpen}
    />
  ) : null;

  const topBar = (
    <TopBar
      isInitialized={isInitialized}
      activeConfigName={activeConfigName}
      onSettingsClick={() => setIsSettingsOpen(true)}
      onMCPClick={() => setIsMCPPanelOpen(true)}
      onIntegrationsClick={() => setIsN8NPanelOpen(true)}
      onEndSession={handleEnd}
      viewMode={viewMode}
      onBackToCurrent={handleBackToCurrent}
      onSignOut={signOut}
      userEmail={vaUser?.email}
    />
  );
  const derivedPresetId = isInitialized ? activeConfigId : (pendingConfigId || persistedConfigId);
  const derivedProviderKeyId =
    presets.find(p => p.id === derivedPresetId)?.provider_key_id ||
    providerKeys[0]?.id ||
    null;
  const selectedPresetId = pendingConfigId || activeConfigId || persistedConfigId || null;
  const skillsConfigId = selectedPresetId;
  const showWorkspacePreview = isWorkspaceView && !isInitialized;

  return (
    <>
      {!isInitialized && !isWorkspaceView ? (
          <WelcomeHero
            onStart={handleStart}
            isInitializing={isInitializing}
            activeConfigName={activeConfigName}
            error={error}
            presets={presets.map(p => ({ id: p.id, name: p.name }))}
            selectedPresetId={pendingConfigId || activeConfigId || null}
            onPresetSelect={(id) => handlePresetChange(id)}
            onGoToWorkspace={handleGoToWorkspace}
          />
        ) : (
          <>
            <MainLayout sidebar={sidebar} topBar={topBar}>
              <div className="flex h-full overflow-hidden">
                <div className="flex-1 overflow-hidden">
                  {isCreateAgentOpen ? (
                    <div className="h-full overflow-hidden">
                      <SettingsPanel
                        embedded
                        isOpen
                        onClose={handleCloseCreateAgent}
                        onBack={handleCloseCreateAgent}
                        config={isInitialized && config ? config : currentConfig}
                        onConfigChange={handlePanelConfigChange}
                        activeConfigId={isInitialized ? activeConfigId : pendingConfigId}
                        onActiveConfigChange={(configId) => {
                          if (configId) {
                            handlePresetChange(configId);
                          }
                        }}
                        userId={vaUser?.id || ''}
                        providerKeyId={derivedProviderKeyId}
                        onProfileRefresh={refreshProfile}
                        onPresetsRefresh={async () => {
                          await refreshPresets();
                        }}
                        onToolsChanged={refreshTools}
                      />
                    </div>
                  ) : isSkillsOpen ? (
                    <div className="h-full overflow-hidden">
                      <div className="h-full flex flex-col p-6 gap-6 overflow-hidden">
                        <Card className="p-6 bg-slate-900/60 border-white/10">
                          <div className="flex items-start justify-between gap-4">
                            <div>
                              <p className="text-xs uppercase tracking-[0.3em] text-white/40">Skills</p>
                              <h2 className="text-2xl font-semibold text-white font-display">Automation Skills</h2>
                              <p className="text-sm text-white/60 mt-2">
                                Manage MCP connections and n8n webhook automations for this workspace.
                              </p>
                            </div>
                            <Button variant="ghost" size="sm" onClick={handleCloseSkills}>
                              Back to workspace
                            </Button>
                          </div>
                        </Card>

                        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-6">
                          <Card className="p-6 bg-slate-900/60 border-white/10 flex flex-col gap-4">
                            <div>
                              <p className="text-xs uppercase tracking-[0.3em] text-white/40">MCP Connections</p>
                              <h3 className="text-lg font-semibold text-white">Custom MCP tools</h3>
                              <p className="text-sm text-white/60 mt-2">
                                Connect servers and expose tools to your agents.
                              </p>
                            </div>
                            <div className="rounded-xl border border-white/10 bg-slate-950/40 p-3">
                              <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.2em] text-white/40">
                                <span>Active connections</span>
                                <span className="text-white/60">{mcpConnectionSummary.length}</span>
                              </div>
                              {isMcpSummaryLoading ? (
                                <div className="mt-3 flex items-center gap-2 text-xs text-white/50">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  Loading MCP tools...
                                </div>
                              ) : mcpConnectionSummary.length === 0 ? (
                                <p className="mt-3 text-xs text-white/50">No active MCP connections yet.</p>
                              ) : (
                                <div className="mt-3 space-y-2">
                                  {mcpConnectionSummary.map((connection) => (
                                    <div
                                      key={connection.id}
                                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2"
                                    >
                                      <div className="flex items-center justify-between text-sm">
                                        <span className="font-semibold text-white/90">{connection.name}</span>
                                        <span className="text-xs text-white/50">{connection.toolCount} tools</span>
                                      </div>
                                      {connection.tools.length > 0 ? (
                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                          {connection.tools.slice(0, 4).map((tool) => (
                                            <span
                                              key={tool}
                                              className="rounded-full border border-cyan-400/20 bg-cyan-500/10 px-2 py-0.5 text-[11px] text-cyan-100"
                                            >
                                              {tool}
                                            </span>
                                          ))}
                                          {connection.tools.length > 4 && (
                                            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/60">
                                              +{connection.tools.length - 4} more
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <p className="mt-2 text-xs text-white/40">No enabled tools yet.</p>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                            <Button size="xs" className="self-start px-4" onClick={() => setIsMCPPanelOpen(true)}>
                              Manage MCP Connections
                            </Button>
                          </Card>

                          <Card className="p-6 bg-slate-900/60 border-white/10 flex flex-col gap-4">
                            <div>
                              <p className="text-xs uppercase tracking-[0.3em] text-white/40">n8n Automations</p>
                              <h3 className="text-lg font-semibold text-white">Webhook workflows</h3>
                              <p className="text-sm text-white/60 mt-2">
                                Register n8n webhooks and enable them for agents.
                              </p>
                            </div>
                            <Button size="xs" className="self-start px-4" onClick={() => setIsN8NPanelOpen(true)}>
                              Manage n8n Webhooks
                            </Button>
                          </Card>

                          <WebSearchSkillCard
                            configId={skillsConfigId}
                            onUpdated={refreshTools}
                          />
                        </div>
                      </div>
                    </div>
                  ) : isUsageOpen ? (
                    <div className="h-full overflow-hidden p-6">
                      <UsageDashboard />
                    </div>
                  ) : isEmbedUsageOpen ? (
                    <div className="h-full overflow-hidden p-6">
                      <EmbedUsageDashboard />
                    </div>
                  ) : (
                    <div className="flex flex-col p-6 gap-6 h-full overflow-hidden">
                      <div className="flex-1 grid grid-cols-1 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)] gap-6 min-h-0 overflow-hidden">
                        <div className="flex flex-col gap-4 min-h-0 overflow-y-auto pr-1 pb-2 [&>*]:shrink-0">
                          {error && <p role="alert" className="rounded-xl border border-rose-300/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">{error}</p>}
                          <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-slate-950/60 px-4 py-3">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-400/30 flex items-center justify-center">
                                <Sparkles className="w-5 h-5 text-cyan-200" />
                              </div>
                              <div>
                                <p className="text-[11px] uppercase tracking-[0.3em] text-white/40">Active agent</p>
                                <p className="text-sm font-semibold text-white">
                                  {activeConfigName || 'Custom'}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              {isConnected && viewMode === 'current' && (
                                <button
                                  type="button"
                                  onClick={toggleRecording}
                                  disabled={isStartingRecording}
                                  aria-label={isStartingRecording ? 'Unmuting microphone' : isRecording ? 'Mute microphone' : 'Unmute microphone'}
                                  aria-pressed={!isRecording}
                                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${isRecording ? 'border-white/15 bg-white/5 text-white hover:bg-white/10' : 'border-rose-300/40 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25'}`}
                                >
                                  {isRecording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                                  {isStartingRecording ? 'Unmuting…' : isRecording ? 'Mute' : 'Unmute'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setIsEvaluatorOpen((open) => !open)}
                                aria-pressed={isEvaluatorOpen}
                                className={cn('rounded-lg border px-3 py-2 text-xs', isEvaluatorOpen ? 'border-cyan-300/60 bg-cyan-400/20 text-cyan-50' : 'border-white/15 bg-white/5 text-white/70')}
                              >
                                Evaluator {isEvaluatorOpen ? 'on' : 'off'}
                              </button>
                              {onNavigateRoutedVoice && <button type="button" disabled={isConnected || isInitializing} onClick={() => onNavigateRoutedVoice(selectedPresetId)} className="rounded-lg border border-cyan-300/40 bg-cyan-400/10 px-3 py-2 text-xs text-cyan-100 disabled:opacity-40">Live voice + memory</button>}
                              <span className="text-[11px] uppercase tracking-[0.2em] text-cyan-200 border border-cyan-400/30 bg-cyan-500/10 px-2 py-1 rounded-full">
                                Voice
                              </span>
                              <span
                                className={cn(
                                  'text-[11px] uppercase tracking-[0.2em] border px-2 py-1 rounded-full',
                                  isConnected
                                    ? 'border-emerald-400/60 text-emerald-200 bg-emerald-500/10'
                                    : 'border-white/20 text-white/50 bg-white/5'
                                )}
                              >
                                {isConnected ? 'Live' : isInitialized ? 'Idle' : 'Offline'}
                              </span>
                            </div>
                          </div>
                          {sessionId && (
                            <div className="text-[11px] text-white/30">
                              Session: {sessionId}
                              {isSwitchingPreset && <span className="ml-2 text-amber-300">Switching…</span>}
                            </div>
                          )}

                          {viewMode === 'current' ? (
                            <>
                              {showWorkspacePreview ? (
                                <Card className="p-6 space-y-5">
                                  <div>
                                    <p className="text-lg font-semibold text-white/90">Workspace view</p>
                                    <p className="text-sm text-white/50">
                                      You’re logged in and ready to start the agent whenever you pick a preset.
                                    </p>
                                  </div>
                                  <div>
                                    <label className="text-xs text-white/50 block mb-1">Choose a preset</label>
                                    <select
                                      value={selectedPresetId || ''}
                                      onChange={(e) => handlePresetChange(e.target.value)}
                                      className="w-full rounded-xl bg-slate-900 border border-slate-700 text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-400/60 focus:border-cyan-300"
                                    >
                                      <option value="">Select a preset</option>
                                      {presets.map(preset => (
                                        <option key={preset.id} value={preset.id}>{preset.name}</option>
                                      ))}
                                    </select>
                                    <p className="mt-2 text-xs text-white/40">
                                      Current: <span className="font-semibold text-cyan-200">{activeConfigName || 'None selected'}</span>
                                    </p>
                                  </div>
                                  <StartSessionButton
                                    onClick={handleStart}
                                    disabled={isInitializing || !selectedPresetId}
                                    loading={isInitializing}
                                  >
                                    {isInitializing ? 'Requesting Permissions...' : selectedPresetId ? 'Start Voice Agent' : 'Select a Preset to Continue'}
                                  </StartSessionButton>
                                  <button
                                    type="button"
                                    onClick={handleReturnToWelcome}
                                    className="text-xs text-cyan-300 underline underline-offset-2"
                                  >
                                    Return to welcome screen
                                  </button>
                                </Card>
                              ) : (
                                <>
                                  {/* Gemini calls put the camera beside the conversation, at the top, so
                                      the caller sees what Gemini sees without scrolling. */}
                                  <div className={cn('flex-none', geminiCamera && 'grid grid-cols-1 lg:grid-cols-2 gap-4')}>
                                    {geminiCamera && (
                                      <div className="h-[clamp(260px,40vh,520px)]">
                                        <GeminiCameraStage camera={geminiCamera} agentState={agentState} caption={liveAssistantTranscript} fill />
                                      </div>
                                    )}
                                    <div className={cn('min-h-[260px] overflow-hidden', geminiCamera ? 'h-[clamp(260px,40vh,520px)]' : 'h-[clamp(360px,48vh,560px)] min-h-[360px]')}>
                                      <ConversationThread
                                        key="current"
                                        messages={messages}
                                        isProcessing={isProcessing}
                                        liveAssistantTranscript={liveAssistantTranscript}
                                        liveUserTranscript={liveUserTranscript}
                                        agentState={agentState}
                                        a2uiEnabled={Boolean(config?.a2ui_enabled)}
                                        onA2UIEvent={sendA2UIEvent}
                                      />
                                    </div>
                                  </div>

                                  <VoiceInteractionArea
                                    agentState={agentState}
                                    isRecording={isRecording}
                                    isConnected={isConnected}
                                    onToggle={toggleRecording}
                                    isStartingRecording={isStartingRecording}
                                    waveformData={waveformData}
                                    volume={volume}
                                    config={config ?? currentConfig}
                                    sessionElapsedSeconds={sessionElapsedSeconds}
                                    turnCount={messages.filter((message) => message.role === 'user').length}
                                    voiceMetrics={voiceMetrics}
                                    providerMetrics={providerMetrics}
                                    camera={geminiCamera}
                                  />
                                </>
                              )}
                            </>
                          ) : (
                            <div className="flex-1 min-h-0 overflow-hidden">
                              <ConversationThread
                                key={`history-${selectedHistoricalSessionId}`}
                                messages={historicalMessages}
                                isProcessing={isProcessing}
                                isHistorical
                                isLoadingHistory={isLoadingHistory}
                                historyError={historyError}
                                agentState={agentState}
                                a2uiEnabled={Boolean(config?.a2ui_enabled)}
                                onA2UIEvent={sendA2UIEvent}
                              />
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col gap-4 min-h-0 overflow-y-auto pr-1 pb-2 [&>*]:shrink-0">
                          {isEvaluatorOpen && (
                            // Stays mounted while History is shown so switching views never aborts a live run.
                            <div hidden={viewMode !== 'current'}>
                              <EvaluatorPanel
                                isConnected={isConnected}
                                sessionId={sessionId}
                                agentConfigId={activeConfigId}
                                fingerprintInput={{
                                  instructions: currentConfig.instructions,
                                  model: currentConfig.model,
                                  voice: currentConfig.voice,
                                  provider: currentConfig.voice_provider || 'openai_realtime',
                                  toolNames: getAllTools().map((tool) => tool.name)
                                }}
                                getAdapter={getAdapter}
                                hangUp={() => { void handleEnd(); }}
                              />
                            </div>
                          )}
                          {viewMode === 'current' ? (
                            <>
                              <Card className="p-5 bg-slate-900/60 border-white/5 flex flex-col gap-4">
                                <div className="flex items-center gap-3">
                                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-300 to-orange-500">
                                    <BrainCircuit className="h-5 w-5 text-slate-950" />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="font-semibold text-white">Agent model policy</p>
                                    <p className="text-xs text-white/50">Choose where the spoken answer is generated</p>
                                  </div>
                                  <span className="rounded-full border border-amber-300/25 bg-amber-400/10 px-2 py-1 text-[10px] uppercase tracking-wider text-amber-100">
                                    {activeModelRoute === 'adapter' ? 'Adapter answered' : activeModelRoute === 'rag' ? 'RAG answered' : 'Voice ready'}
                                  </span>
                                </div>

                                <div className="grid grid-cols-3 gap-2 rounded-xl border border-white/10 bg-slate-950/60 p-1">
                                  {([
                                    ['rag', 'RAG'],
                                    ['adapter', 'Trained adapter'],
                                    ['automatic', 'Automatic']
                                  ] as const).map(([mode, label]) => (
                                    <button
                                      key={mode}
                                      type="button"
                                      onClick={() => {
                                        const selection = chooseModelPolicy(mode, selectedAdapterId);
                                        setModelPolicyMode(selection.mode);
                                        setSelectedAdapterId(selection.adapterId);
                                      }}
                                      disabled={mode === 'adapter' && !selectedAdapter}
                                      className={cn(
                                        'rounded-lg px-2 py-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-35',
                                        modelPolicyMode === mode ? 'bg-amber-300 text-slate-950' : 'text-white/50 hover:bg-white/5 hover:text-white'
                                      )}
                                    >
                                      {label}
                                    </button>
                                  ))}
                                </div>

                                <label className="text-xs text-white/50">
                                  <span className="flex items-center justify-between gap-3">
                                    <span>Trained checkpoint</span>
                                    <button
                                      type="button"
                                      onClick={() => setAdapterRegistryRefreshKey((value) => value + 1)}
                                      disabled={isAdapterRegistryLoading}
                                      className="inline-flex items-center gap-1 text-[10px] text-amber-100/70 hover:text-amber-100 disabled:opacity-40"
                                    >
                                      <RefreshCw className={cn('h-3 w-3', isAdapterRegistryLoading && 'animate-spin')} /> Refresh
                                    </button>
                                  </span>
                                  <select
                                    value={selectedAdapterId}
                                    onChange={(event) => {
                                      const selection = chooseTrainedAdapter(modelPolicyMode, event.target.value);
                                      setModelPolicyMode(selection.mode);
                                      setSelectedAdapterId(selection.adapterId);
                                    }}
                                    className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white focus:border-amber-300/50 focus:outline-none"
                                  >
                                    <option value="">{isAdapterRegistryLoading && !adapterJobs.length ? 'Loading trained adapters…' : adapterJobs.length ? 'Select an adapter' : 'No completed adapters'}</option>
                                    {adapterJobs.map((job) => (
                                      <option key={job.id} value={job.id}>{job.name} · {job.datasetName}</option>
                                    ))}
                                  </select>
                                </label>

                                {selectedAdapter ? (
                                  <div className="rounded-xl border border-emerald-300/15 bg-emerald-400/[0.04] p-3 text-xs text-white/55">
                                    <div className="flex items-center justify-between gap-3">
                                      <span className="font-medium text-emerald-100">{selectedAdapter.backend === 'tinker' ? 'Inkling-Small · Tinker' : 'Qwen · private GPU'}</span>
                                      <span className="font-mono text-[10px] text-white/35">{(selectedAdapter.artifactSha256 || selectedAdapter.id).slice(0, 12)}…</span>
                                    </div>
                                    <p className="mt-1">{selectedAdapterIsWren ? 'Grounded adapter mode sends the approved WREN fact sheet directly with the request. Inkling’s trained weights provide the brand behavior; no vector search is performed.' : 'Adapter mode skips document retrieval. The trained checkpoint generates the answer; the voice provider only speaks it.'}</p>
                                  </div>
                                ) : (
                                  <p className="text-xs leading-5 text-white/40">Train an adapter in Open Weight Lab to enable direct model answers. RAG remains available now.</p>
                                )}

                                {modelPolicyMode === 'automatic' && selectedAdapter && (
                                  <p className="text-[11px] leading-5 text-white/40">Automatic sends knowledge questions to the trained adapter and falls back to RAG if the checkpoint request fails. Greetings and small talk stay with the live voice model.</p>
                                )}

                                {(adapterRegistryError || adapterError) && <p className="text-xs text-rose-300">{adapterError || adapterRegistryError}</p>}

                                <VoiceConversationReceipt receipts={voiceReceipts} final={!isInitialized} />
                              </Card>

                              <ToolExecutionFeed
                                events={toolEvents}
                                toolSummary={toolSummary}
                                className="bg-slate-900/60"
                              />

                          <Card className="p-5 bg-slate-900/60 border-white/5 flex flex-col gap-4">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-400 to-cyan-500 flex items-center justify-center">
                                <BookOpenCheck className="w-5 h-5 text-slate-950" />
                              </div>
                              <div className="flex-1">
                                <p className="font-semibold text-white">Knowledge grounding</p>
                                <p className="text-xs text-white/50">Latest retrieval context + citations</p>
                              </div>
                              {isRagLoading && <Loader2 className="w-4 h-4 text-white/70 animate-spin" />}
                            </div>
                            <div className="flex items-center justify-between text-xs text-white/60">
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded-full border text-[11px] uppercase tracking-[0.2em]',
                                  ragInvoked
                                    ? 'border-emerald-400/70 text-emerald-200'
                                    : 'border-white/20 text-white/40'
                                )}
                              >
                                {ragInvoked ? 'RAG invoked' : 'RAG idle'}
                              </span>
                              {ragResult && (
                                <span className="text-[11px] text-white/40">
                                  Updated {formatRelative(ragResult.createdAt)}
                                </span>
                              )}
                            </div>
                            {ragError && (
                              <p className="text-xs text-rose-300">{ragError}</p>
                            )}
                            {ragResult ? (
                              <div className="space-y-3">
                                <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                                  <p className="text-[11px] uppercase tracking-[0.2em] text-white/40 mb-1">Synthesized answer</p>
                                  <p className="text-sm text-white/80 whitespace-pre-wrap">
                                    {ragResult.answer || 'No summary returned.'}
                                  </p>
                                  {ragResult.guardrailTriggered && (
                                    <p className="text-[11px] text-amber-300 mt-2">
                                      Guardrail enforced — insufficient citations.
                                    </p>
                                  )}
                                </div>
                                <div>
                                  <p className="text-xs uppercase text-white/40 mb-2">Citations</p>
                                  <div className="space-y-2">
                                    {ragResult.citations.length === 0 && (
                                      <p className="text-xs text-white/50">
                                        No citations returned for the last turn.
                                      </p>
                                    )}
                                    {ragResult.citations.map((citation, index) => (
                                      <div
                                        key={`${citation.file_id}-${index}`}
                                        className="rounded-xl border border-white/10 bg-black/20 p-3"
                                      >
                                        <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.2em] text-white/40 mb-1">
                                          <span>Ref {index + 1}</span>
                                          {citation.title && (
                                            <span className="text-[10px] text-white/60 normal-case">
                                              {citation.title}
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-sm text-white/80">{citation.snippet}</p>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <p className="text-sm text-white/50">
                                Connect knowledge spaces to this agent to see retrieved snippets every time a user speaks.
                              </p>
                            )}
                          </Card>

                          <VoiceEmbedPanel
                            agentConfigId={selectedPresetId}
                            agentName={activeConfigName}
                          />
                        </>
                      ) : (
                        <>
                          <Card className="p-6 flex items-center justify-center">
                            <div className="text-center">
                              <p className="text-white/70 mb-2">Viewing session history</p>
                              <p className="text-sm text-white/50">
                                Use the back button to return to live runtime
                              </p>
                            </div>
                          </Card>
                          <Card className="p-5 bg-slate-900/60 border-white/5">
                            <VoiceConversationReceipt receipts={historicalReceipts} historical />
                          </Card>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
            {!isSkillsOpen && sidePanels}
          </div>
        </MainLayout>

            <SettingsPanel
              isOpen={isSettingsOpen}
              onClose={() => setIsSettingsOpen(false)}
              config={isInitialized && config ? config : currentConfig}
              onConfigChange={handlePanelConfigChange}
              activeConfigId={isInitialized ? activeConfigId : pendingConfigId}
              onActiveConfigChange={(configId) => {
                if (configId) {
                  handlePresetChange(configId);
                }
              }}
              userId={vaUser?.id || ''}
              providerKeyId={derivedProviderKeyId}
              onProfileRefresh={refreshProfile}
              onPresetsRefresh={async () => {
                await refreshPresets();
              }}
              onToolsChanged={refreshTools}
            />

            <MCPPanel
              isOpen={isMCPPanelOpen}
              onClose={() => setIsMCPPanelOpen(false)}
              onConnectionsChanged={handleMCPConnectionsChanged}
            />
            <N8NPanel
              isOpen={isN8NPanelOpen}
              onClose={() => setIsN8NPanelOpen(false)}
              configId={derivedPresetId || null}
              onIntegrationsChanged={handleN8NIntegrationsChanged}
            />
          </>
        )}
    </>
  );
}
