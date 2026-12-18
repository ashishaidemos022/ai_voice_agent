import { motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  AudioWaveform,
  BrainCircuit,
  Clock3,
  Mic,
  MicOff,
  PauseCircle,
  Radio,
  Video,
  VideoOff,
  MonitorUp,
  Wrench,
  Zap
} from 'lucide-react';
import { AgentState } from '../../lib/realtime-client';
import { isGPTLiveModel, normalizeGPTLiveModel, OPENAI_MODELS, supportsGPTLiveVideo } from '../../../shared/openai-models';
import { sanitizeSpeechEagerness } from '../../../shared/gpt-live';
import { normalizeXAIVoice, normalizeXAIVoiceModel } from '../../../shared/xai-voice-models';
import { GEMINI_LIVE_MODELS } from '../../../shared/gemini-live';
import { elevenLabsRealtimeLabel, effectiveElevenLabsRealtimeModel } from '../../../shared/elevenlabs-realtime-models';
import type { RealtimeConfig } from '../../types/voice-agent';
import type { VoiceMetricsSnapshot, VoiceTurnMetric } from '../../lib/voice-metrics';
import type { VoiceProviderMetrics } from '../../hooks/useVoiceAgent';
import { AIAvatar } from './AIAvatar';
import { AgentStatusBar } from './AgentStatusBar';
import type { GeminiCameraControls } from '../../hooks/useGeminiCamera';

interface VoiceInteractionAreaProps {
  agentState: AgentState;
  isRecording: boolean;
  isStartingRecording?: boolean;
  isConnected: boolean;
  waveformData: Uint8Array | null;
  volume: number;
  config: RealtimeConfig;
  sessionElapsedSeconds: number;
  turnCount: number;
  voiceMetrics: VoiceMetricsSnapshot;
  providerMetrics: VoiceProviderMetrics;
  onToggle: () => void;
  /** Present during a Gemini Live call: drives the Camera on/off control (the view is rendered by the page). */
  camera?: GeminiCameraControls | null;
}

type RuntimeStage = {
  label: string;
  model: string;
  detail: string;
  icon: typeof Mic;
  accent: string;
};

type RuntimeProfile = {
  provider: string;
  architecture: string;
  summary: string;
  transport: string;
  audio: string;
  turnTaking: string;
  stages: RuntimeStage[];
};

const stateLabel: Record<AgentState, string> = {
  idle: 'Idle',
  listening: 'Listening',
  thinking: 'Reasoning',
  speaking: 'Speaking',
  interrupted: 'Interrupted'
};

const formatDuration = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const formatMetricMs = (value: number | null) => {
  if (value === null || !Number.isFinite(value)) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
};

const formatMetricWpm = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : `${Math.round(value)} wpm`;

const lastValue = (turns: VoiceTurnMetric[], key: keyof VoiceTurnMetric) => {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const value = turns[index][key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
};

const p50Value = (turns: VoiceTurnMetric[], key: keyof VoiceTurnMetric) => {
  if (turns.length < 3) return null;
  const values = turns
    .map((turn) => turn[key])
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b);
  if (values.length < 3) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
};

function InputSparkline({ levels, micLive }: { levels: number[]; micLive: boolean }) {
  const width = 112;
  const height = 24;
  const samples = levels.length ? levels : [0];
  const points = samples.map((level, index) => {
    const x = samples.length === 1 ? 0 : (index / (samples.length - 1)) * width;
    const y = height - Math.min(1, level * 12) * (height - 2) - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const hasSignal = levels.some((level) => level >= 0.01);
  return (
    <div className="flex items-center gap-2" title="Local microphone RMS over the last 10 seconds">
      <div>
        <p className="text-[9px] uppercase tracking-[0.14em] text-white/35">Mic · 10s</p>
        <p className={`text-[9px] ${micLive && !hasSignal ? 'text-rose-300' : 'text-white/45'}`}>
          {micLive ? (hasSignal ? 'signal live' : 'no signal') : 'paused'}
        </p>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-6 w-28 overflow-visible" role="img" aria-label="Microphone input sparkline">
        <path d={`M0 ${height - 1} H${width}`} stroke="rgba(255,255,255,0.1)" strokeWidth="1" />
        <polyline
          points={points}
          fill="none"
          stroke={micLive && !hasSignal ? '#fb7185' : '#67e8f9'}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

const normalizeElevenLabsModel = (model?: string | null) => {
  if (model === 'eleven_v3') return 'eleven_v3_conversational';
  return model || 'eleven_flash_v2_5';
};

const formatAudioFormat = (format?: string | null) => {
  const [codec = 'pcm', rawRate = '24000'] = `${format || 'pcm_24000'}`.split('_');
  const rate = Number(rawRate);
  const rateLabel = Number.isFinite(rate) && rate >= 1000 ? `${rate / 1000} kHz` : `${rawRate} Hz`;
  return `${codec === 'ulaw' ? 'μ-law' : codec.toUpperCase()} · ${rateLabel}`;
};

function runtimeProfile(config: RealtimeConfig): RuntimeProfile {
  const provider = config.voice_provider ?? 'openai_realtime';
  const providerConfig = config.voice_provider_config || {};
  const silenceMs = config.turn_detection?.silence_duration_ms ?? 700;

  if (provider === 'gemini_live') {
    const thinking = `${providerConfig.thinking_level || 'MINIMAL'}`.toLowerCase();
    return {
      provider: 'Google',
      architecture: 'Gemini 4 Live · native audio',
      summary: providerConfig.proactive_video
        ? 'One native-audio Gemini session hears, sees the camera, reasons, calls tools, and speaks; it can speak up when the scene changes.'
        : 'One native-audio Gemini session hears, reasons, calls tools, and speaks, with built-in barge-in.',
      transport: 'WebSocket · single-use ephemeral token',
      audio: `PCM 24 kHz in/out${providerConfig.proactive_video ? ' · camera 1 fps' : ''}`,
      turnTaking: config.turn_detection ? `Gemini automatic activity detection · ${silenceMs} ms silence` : 'Gemini automatic activity detection',
      stages: [
        {
          label: 'Listening',
          model: GEMINI_LIVE_MODELS.live,
          detail: 'Native audio understanding with live transcription',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Reasoning',
          model: GEMINI_LIVE_MODELS.live,
          detail: `Thinking ${thinking} · ${thinking === 'minimal' ? 'blocking' : 'asynchronous'} tool calls`,
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Native speech output',
          model: GEMINI_LIVE_MODELS.live,
          detail: `Gemini voice · ${config.voice || 'Puck'}`,
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  if (provider === 'xai_realtime') {
    return {
      provider: 'xAI',
      architecture: 'Grok Voice · direct speech to speech',
      summary: 'A native Grok voice model handles transcription, reasoning, tool use, and speech in one realtime session.',
      transport: 'WebSocket · ephemeral session',
      audio: 'PCM 24 kHz · bidirectional streaming',
      turnTaking: `xAI server VAD · ${silenceMs} ms silence`,
      stages: [
        {
          label: 'Transcription',
          model: 'grok-transcribe',
          detail: 'xAI streaming transcription',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Realtime intelligence',
          model: normalizeXAIVoiceModel(config.model),
          detail: 'Native Grok reasoning and tool calling',
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Native speech output',
          model: normalizeXAIVoiceModel(config.model),
          detail: `Grok voice · ${normalizeXAIVoice(config.voice)}`,
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  if (provider === 'elevenlabs_agent') {
    const realtimeModel = effectiveElevenLabsRealtimeModel(providerConfig);
    const effectiveModel = providerConfig.app_managed?.effective_tts_model_id
      || normalizeElevenLabsModel(providerConfig.model_id);
    const llm = realtimeModel ? elevenLabsRealtimeLabel(realtimeModel) : providerConfig.llm || 'ElevenLabs-managed LLM';
    const transcriptionModel = realtimeModel ? 'ElevenLabs managed STT' : providerConfig.asr_model_id
      || (effectiveModel === 'eleven_v3_conversational' ? 'scribe_v2_realtime' : 'ElevenLabs managed STT');
    const outputFormat = formatAudioFormat(providerConfig.output_format);
    return {
      provider: 'ElevenLabs',
      architecture: realtimeModel ? 'Direct agent · Realtime' : 'Direct agent · full stack',
      summary: 'ElevenLabs owns transcription, turn-taking, reasoning orchestration, and speech synthesis.',
      transport: 'WebSocket · signed session',
      audio: `${outputFormat} output · 25 ms input chunks`,
      turnTaking: `ElevenLabs turn model · ${providerConfig.turn_eagerness || 'normal'}`,
      stages: [
        {
          label: 'Speech recognition',
          model: transcriptionModel,
          detail: !realtimeModel && effectiveModel === 'eleven_v3_conversational' ? 'Expressive Mode turn signals' : 'Native conversational input',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Intelligence',
          model: llm,
          detail: 'ElevenLabs Agent orchestration',
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Speech synthesis',
          model: realtimeModel || effectiveModel,
          detail: `Voice · ${config.voice_id || config.voice || 'provider default'}`,
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  if (provider === 'elevenlabs_tts') {
    const ttsModel = normalizeElevenLabsModel(providerConfig.model_id);
    return {
      provider: 'OpenAI + ElevenLabs',
      architecture: 'Cascaded · split providers',
      summary: 'OpenAI handles listening and reasoning; text is streamed to ElevenLabs for speech.',
      transport: 'Dual WebSocket · secure gateway',
      audio: `${formatAudioFormat(providerConfig.output_format)} output`,
      turnTaking: `OpenAI server VAD · ${silenceMs} ms silence`,
      stages: [
        {
          label: 'Speech recognition',
          model: OPENAI_MODELS.transcription.accurate,
          detail: 'OpenAI streaming transcription',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Intelligence',
          model: config.model,
          detail: 'OpenAI text-mode Realtime',
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Speech synthesis',
          model: ttsModel,
          detail: `ElevenLabs voice · ${config.voice_id || 'provider default'}`,
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  if (provider === 'personaplex') {
    return {
      provider: 'NVIDIA',
      architecture: 'PersonaPlex · full duplex',
      summary: 'One full-duplex speech model listens and responds continuously without a cascaded LLM/TTS path.',
      transport: 'WebSocket · hosted gateway',
      audio: `Opus input · PCM 48 kHz playback`,
      turnTaking: 'Full duplex · continuous interaction',
      stages: [
        {
          label: 'Audio input',
          model: 'PersonaPlex ASR',
          detail: 'Streaming Opus capture',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Speech intelligence',
          model: config.model || 'PersonaPlex',
          detail: 'Unified full-duplex model',
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Audio output',
          model: config.voice_id || config.voice || 'PersonaPlex voice',
          detail: 'Streaming PCM playback',
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  if (isGPTLiveModel(config.model)) {
    const backendModel = `${providerConfig.backend_model || OPENAI_MODELS.chat.default}`;
    const liveModel = normalizeGPTLiveModel(config.model);
    const video = supportsGPTLiveVideo(liveModel);
    const eagerness = video ? sanitizeSpeechEagerness(providerConfig.speech_eagerness) ?? 'medium' : null;
    return {
      provider: 'OpenAI',
      architecture: video ? 'GPT-Live 1.2 · full duplex video + delegation' : 'GPT-Live · full duplex + delegation',
      summary: video
        ? 'GPT-Live 1.2 listens, watches the camera or a shared screen, and speaks at once, delegating deeper reasoning to a separate Responses model.'
        : 'GPT-Live manages overlapping speech and delegates deeper reasoning to a separate Responses model.',
      transport: 'WebRTC · authenticated server session',
      audio: video ? 'WebRTC negotiated audio · H.264 video' : 'WebRTC negotiated audio',
      turnTaking: eagerness ? `Full duplex · ${eagerness} speech eagerness` : 'Full duplex · native interruption handling',
      stages: [
        {
          label: 'Live conversation',
          model: liveModel,
          detail: video ? 'Simultaneous listening, watching and speaking' : 'Simultaneous listening and speaking',
          icon: Mic,
          accent: 'text-cyan-200'
        },
        {
          label: 'Delegated reasoning',
          model: backendModel,
          detail: 'Managed Responses delegation',
          icon: BrainCircuit,
          accent: 'text-violet-200'
        },
        {
          label: 'Native speech output',
          model: liveModel,
          detail: `GPT-Live voice · ${config.voice}`,
          icon: AudioWaveform,
          accent: 'text-amber-200'
        }
      ]
    };
  }

  return {
    provider: 'OpenAI',
    architecture: 'Native Realtime · speech to speech',
    summary: 'A single OpenAI Realtime model reasons over live audio and produces speech directly.',
    transport: 'WebRTC · ephemeral session',
    audio: 'WebRTC negotiated audio',
    turnTaking: `OpenAI server VAD · ${silenceMs} ms silence`,
    stages: [
      {
        label: 'Transcription',
        model: OPENAI_MODELS.transcription.accurate,
        detail: 'Input transcript stream',
        icon: Mic,
        accent: 'text-cyan-200'
      },
      {
        label: 'Realtime intelligence',
        model: config.model,
        detail: 'Native multimodal reasoning',
        icon: BrainCircuit,
        accent: 'text-violet-200'
      },
      {
        label: 'Native speech output',
        model: config.model,
        detail: `OpenAI voice · ${config.voice}`,
        icon: AudioWaveform,
        accent: 'text-amber-200'
      }
    ]
  };
}

function buildWaveHeights(waveformData: Uint8Array | null, volume: number) {
  const bars = 22;
  if (!waveformData || waveformData.length === 0) {
    return Array.from({ length: bars }, (_, idx) => Math.max(8, (Math.sin(idx * 1.3) * 10 + 28) * (0.35 + volume)));
  }
  const chunk = Math.floor(waveformData.length / bars) || 1;
  return Array.from({ length: bars }, (_, index) => {
    const slice = waveformData.slice(index * chunk, index * chunk + chunk);
    const avg = slice.reduce((sum, value) => sum + Math.abs(value - 128), 0) / Math.max(1, slice.length);
    return 10 + avg * 0.65 + volume * 26;
  });
}

export function VoiceInteractionArea({
  agentState,
  isRecording,
  isStartingRecording = false,
  isConnected,
  waveformData,
  volume,
  config,
  sessionElapsedSeconds,
  turnCount,
  voiceMetrics,
  providerMetrics,
  onToggle,
  camera = null
}: VoiceInteractionAreaProps) {
  const videoActive = camera ? camera.state.status === 'live' || camera.state.status === 'starting' : false;
  const cameraOn = videoActive && (camera?.state.source ?? 'camera') === 'camera';
  const screenOn = videoActive && camera?.state.source === 'screen';
  const heights = buildWaveHeights(waveformData, volume);
  const isActive = agentState === 'listening' || agentState === 'speaking';
  const profile = runtimeProfile(config);
  const turns = voiceMetrics.turns;
  const lastFirstAudio = lastValue(turns, 'firstAudioMs');
  const lastDeadAir = lastValue(turns, 'deadAirMs');
  const lastBargeIn = lastValue(turns, 'bargeInMs');
  const lastToolCall = lastValue(turns, 'toolCallMs');
  const lastSpeechRate = lastValue(turns, 'speechRateWpm');
  const liveDeadAir = voiceMetrics.liveDeadAirMs;
  const deadAirTone = liveDeadAir !== null && liveDeadAir >= 3000
    ? 'text-rose-300'
    : liveDeadAir !== null && liveDeadAir >= 1500
      ? 'text-amber-300'
      : 'text-white';
  const stats = [
    {
      label: 'First audio',
      value: formatMetricMs(voiceMetrics.liveFirstAudioMs ?? lastFirstAudio),
      p50: formatMetricMs(p50Value(turns, 'firstAudioMs')),
      icon: Clock3,
      valueClass: 'text-white'
    },
    {
      label: 'Dead air',
      value: formatMetricMs(liveDeadAir ?? lastDeadAir),
      p50: formatMetricMs(p50Value(turns, 'deadAirMs')),
      icon: PauseCircle,
      valueClass: deadAirTone
    },
    {
      label: 'Barge-in',
      value: formatMetricMs(lastBargeIn),
      p50: formatMetricMs(p50Value(turns, 'bargeInMs')),
      icon: Radio,
      valueClass: 'text-white',
      flash: voiceMetrics.bargeInFlash
    },
    {
      label: 'Tool call',
      value: formatMetricMs(lastToolCall),
      p50: formatMetricMs(p50Value(turns, 'toolCallMs')),
      icon: Wrench,
      valueClass: 'text-white'
    },
    {
      label: 'Speech rate',
      value: formatMetricWpm(lastSpeechRate),
      p50: formatMetricWpm(p50Value(turns, 'speechRateWpm')),
      icon: Activity,
      valueClass: 'text-white'
    }
  ];

  const providerRows = config.voice_provider === 'elevenlabs_agent'
    ? [
        ['Scribe', formatMetricMs(providerMetrics.scribeMs)],
        ['LLM', formatMetricMs(providerMetrics.llmMs)],
        ['TTS', formatMetricMs(providerMetrics.ttsMs)],
        ['Scribe confidence', providerMetrics.scribeConfidence === null ? '—' : `${Math.round(providerMetrics.scribeConfidence * 100)}%`],
        ['Credits used', providerMetrics.creditsUsed === null ? '—' : providerMetrics.creditsUsed.toLocaleString()]
      ]
    : isGPTLiveModel(config.model)
      ? [['Voice duration', providerMetrics.voiceDurationSeconds === null ? '—' : `${providerMetrics.voiceDurationSeconds.toFixed(0)} s`]]
      : [
        ['output_audio_buffer', formatMetricMs(providerMetrics.outputAudioBufferDurationMs)],
        ['Audio tokens in', providerMetrics.inputAudioTokens === null ? '—' : providerMetrics.inputAudioTokens.toLocaleString()],
        ['Audio tokens out', providerMetrics.outputAudioTokens === null ? '—' : providerMetrics.outputAudioTokens.toLocaleString()]
      ];

  return (
    <section className="relative w-full flex-none rounded-3xl overflow-hidden bg-slate-950 shadow-2xl border border-white/10">
      <div className="absolute inset-0 opacity-80" style={{ backgroundImage: 'radial-gradient(circle at 8% 12%, rgba(34,211,238,0.12), transparent 28%), radial-gradient(circle at 78% 5%, rgba(139,92,246,0.16), transparent 32%), radial-gradient(circle at 90% 85%, rgba(245,158,11,0.08), transparent 28%)' }} />
      <div className="relative p-5 lg:p-6 space-y-5">
        <header className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <AIAvatar state={agentState} isConnected={isConnected} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <span className="text-[10px] uppercase tracking-[0.24em] text-cyan-200/70">Live voice runtime</span>
                <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] uppercase tracking-[0.16em] text-white/65">
                  {profile.provider}
                </span>
                <span className="rounded-full border border-violet-400/20 bg-violet-500/10 px-2 py-0.5 text-[10px] uppercase tracking-[0.14em] text-violet-100">
                  {profile.architecture}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <h2 className="text-xl lg:text-2xl font-semibold text-white">{stateLabel[agentState]}</h2>
                <span className={`h-2 w-2 rounded-full ${isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
              </div>
              <p className="text-xs lg:text-sm text-white/55 mt-1 max-w-2xl">{profile.summary}</p>
            </div>
          </div>
          <AgentStatusBar state={agentState} isConnected={isConnected} />
        </header>

        <div className="rounded-2xl border border-white/10 bg-white/[0.035] p-3.5 lg:p-4">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <p className="text-[10px] uppercase tracking-[0.22em] text-white/40">Active model pipeline</p>
              <p className="text-xs text-white/55 mt-1">Exact configured model at each stage</p>
            </div>
            <div className="hidden md:flex items-center gap-2 text-[10px] uppercase tracking-[0.15em] text-white/45">
              <Zap className="w-3.5 h-3.5 text-amber-200" />
              {profile.transport}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] gap-2 items-stretch">
            {profile.stages.map((stage, index) => {
              const StageIcon = stage.icon;
              return (
                <div key={stage.label} className="contents">
                  <div className="min-w-0 rounded-xl border border-white/10 bg-slate-900/80 px-3.5 py-3">
                    <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.16em] text-white/40">
                      <StageIcon className={`w-3.5 h-3.5 ${stage.accent}`} />
                      {stage.label}
                    </div>
                    <p className="mt-1.5 text-sm font-semibold text-white truncate" title={stage.model}>{stage.model}</p>
                    <p className="mt-0.5 text-[11px] text-white/45 truncate" title={stage.detail}>{stage.detail}</p>
                  </div>
                  {index < profile.stages.length - 1 && (
                    <div className="hidden md:flex items-center justify-center px-0.5 text-white/20">
                      <ArrowRight className="w-4 h-4" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          {stats.map((stat) => {
            const StatIcon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                animate={stat.flash ? { borderColor: ['rgba(255,255,255,0.08)', 'rgba(34,211,238,0.8)', 'rgba(255,255,255,0.08)'] } : undefined}
                transition={{ duration: 0.55 }}
                className="rounded-xl border border-white/[0.08] bg-white/[0.035] px-3 py-2.5"
              >
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-white/40">
                  <StatIcon className="w-3.5 h-3.5 text-cyan-200/65" />
                  {stat.label}
                </div>
                <p className={`text-base font-semibold mt-1 tabular-nums transition-colors ${stat.valueClass}`}>{stat.value}</p>
                <p className="text-[10px] text-white/35 tabular-nums min-h-4">
                  {stat.p50 === '—' ? (turns.length < 3 ? 'p50 after 3 turns' : '') : `p50 ${stat.p50}`}
                </p>
              </motion.div>
            );
          })}
        </div>

        <details className="group rounded-xl border border-white/[0.08] bg-white/[0.025]">
          <summary className="cursor-pointer list-none px-3.5 py-2.5 flex items-center justify-between text-xs text-white/60">
            <span className="uppercase tracking-[0.16em]">{profile.provider} · provider diagnostics</span>
            <span className="text-white/30 group-open:rotate-180 transition-transform">⌄</span>
          </summary>
          <div className={`grid gap-px border-t border-white/[0.08] bg-white/[0.06] ${providerRows.length >= 5 ? 'md:grid-cols-5' : 'md:grid-cols-3'}`}>
            {providerRows.map(([label, value]) => (
              <div key={label} className="bg-slate-950 px-3.5 py-3">
                <p className="text-[10px] uppercase tracking-[0.14em] text-white/35">{label}</p>
                <p className="mt-1 text-sm font-medium text-white tabular-nums">{value}</p>
              </div>
            ))}
          </div>
        </details>

        <div className="relative rounded-2xl border border-white/10 bg-gradient-to-r from-slate-900/95 via-indigo-950/90 to-slate-900/95 overflow-hidden min-h-[108px]">
          <div className="absolute inset-0 grid items-center gap-[4px] px-5 opacity-70" style={{ gridTemplateColumns: `repeat(${heights.length}, minmax(0, 1fr))` }}>
            {heights.map((height, index) => (
              <motion.div
                key={index}
                className={`rounded-full ${isActive ? 'bg-gradient-to-t from-cyan-400/50 to-violet-300' : 'bg-white/10'}`}
                animate={{ height: Math.max(5, Math.min(54, height)) }}
                transition={{ type: 'spring', stiffness: 130, damping: 22, delay: index * 0.006 }}
              />
            ))}
          </div>

          <div className="absolute inset-x-3 bottom-3 z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl border border-white/10 bg-slate-950/80 backdrop-blur px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-white/55">
              <span className="flex items-center gap-1.5"><Radio className="w-3 h-3 text-emerald-300" />{profile.transport}</span>
              <span>{formatDuration(sessionElapsedSeconds)} session</span>
              <span>{turnCount} {turnCount === 1 ? 'turn' : 'turns'}</span>
              <span>{profile.audio}</span>
              <span>{profile.turnTaking}</span>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-auto">
              {camera && (
                <button
                  type="button"
                  onClick={camera.toggle}
                  disabled={!isConnected}
                  className={`h-9 rounded-xl flex items-center justify-center gap-2 px-3 text-xs font-semibold text-white shadow-lg transition hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-40 ${cameraOn ? 'bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-300/30' : 'bg-white/10 hover:bg-white/20 border border-white/15'}`}
                  aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'}
                  aria-pressed={cameraOn}
                >
                  {cameraOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                  {cameraOn ? 'Camera on' : 'Camera off'}
                </button>
              )}
              {camera?.toggleScreen && (
                <button
                  type="button"
                  onClick={camera.toggleScreen}
                  disabled={!isConnected}
                  className={`h-9 rounded-xl flex items-center justify-center gap-2 px-3 text-xs font-semibold text-white shadow-lg transition hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-40 ${screenOn ? 'bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-300/30' : 'bg-white/10 hover:bg-white/20 border border-white/15'}`}
                  aria-label={screenOn ? 'Stop sharing screen' : 'Share screen'}
                  aria-pressed={screenOn}
                >
                  <MonitorUp className="w-4 h-4" />
                  {screenOn ? 'Sharing screen' : 'Share screen'}
                </button>
              )}
              <InputSparkline levels={voiceMetrics.inputLevels} micLive={isRecording} />
              <span className={`text-[10px] font-medium ${isRecording ? 'text-emerald-200' : 'text-rose-200'}`}>
                {isStartingRecording ? 'Starting microphone…' : isRecording ? 'Mic live' : 'Mic muted'}
              </span>
              <button
                type="button"
                onClick={onToggle}
                disabled={!isConnected || isStartingRecording}
                className={`h-9 rounded-xl flex items-center justify-center gap-2 px-3 text-xs font-semibold text-white shadow-lg transition hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-40 ${isRecording ? 'bg-white/10 hover:bg-white/20 border border-white/15' : 'bg-rose-500 hover:bg-rose-400'}`}
                aria-label={isStartingRecording ? 'Unmuting microphone' : isRecording ? 'Mute microphone' : 'Unmute microphone'}
                aria-pressed={!isRecording}
              >
                {isRecording ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                {isStartingRecording ? 'Unmuting…' : isRecording ? 'Mute' : 'Unmute'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
