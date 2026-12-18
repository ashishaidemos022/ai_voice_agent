import type { RealtimeConfig } from '../../types/voice-agent';
import { getAudioManager } from '../audio-manager';
import { getToolSchemas } from '../tools-registry';
import { emitBenchmarkEvent, emitBenchmarkMilestone } from '../benchmark-instrumentation';
import type { GeminiLiveTokenResponse } from '../gemini-live-client';
import type { VoiceAdapter, VoiceEventType } from './types';
import {
  buildGeminiFunctionDeclarations,
  buildGeminiSetupMessage,
  describeGeminiClose,
  GEMINI_LIVE_MODELS,
  GEMINI_VIDEO_CAPTURE,
  GEMINI_VIDEO_FRAME_INTERVAL_MS,
  normalizeGeminiVideoQuality,
  geminiAudioMessage,
  geminiAudioStreamEndMessage,
  geminiContextUpdateMessage,
  geminiSystemInstruction,
  geminiTextMessage,
  GEMINI_GREETING_CUE,
  geminiToolResponseMessage,
  geminiVideoMessage,
  normalizeGeminiThinkingLevel,
  normalizeGeminiUsage,
  addGeminiUsage,
  type GeminiNormalizedUsage,
  parseGeminiServerMessage,
  type GeminiServerEvent
} from '../../../shared/gemini-live';
import { pcm16ToBase64 } from '../../../shared/realtime-translation';

type AgentState = 'idle' | 'listening' | 'speaking' | 'thinking' | 'interrupted';

type GeminiLiveAdapterOptions = {
  /** Mints a fresh single-use token; called for the first connection and every resumption. */
  getToken: () => Promise<GeminiLiveTokenResponse>;
  /** Mic sample rate delivered by the AudioManager worklet. */
  inputSampleRate?: number;
};

const SETUP_TIMEOUT_MS = 12_000;
const MAX_CONTEXT_NOTES = 8;

/**
 * Gemini 4 Live voice agent over the Live API WebSocket (BidiGenerateContentConstrained).
 * Mic capture and 24 kHz playback go through the shared AudioManager, like the xAI path;
 * this adapter translates between the Live API protocol and the workspace's voice events.
 */
export type GeminiCameraStatus = 'off' | 'starting' | 'live' | 'error';

/** What the call UI needs to render the camera tile Gemini is watching. */
export interface GeminiCameraState {
  status: GeminiCameraStatus;
  stream: MediaStream | null;
  facingMode: 'user' | 'environment';
  /** Frames sent to Gemini this call, and when the last one left (ms since epoch). */
  framesSent: number;
  lastFrameAt: number | null;
  error: string | null;
  /** Proactive video: Gemini may speak up about what it sees without being asked. */
  proactive: boolean;
  /** More than one camera is available, so the tile offers a flip button. */
  canSwitch: boolean;
  /** Document agents (video_quality high): show the preview unmirrored so printed text reads correctly. */
  documentMode: boolean;
  /** Which model is watching. Gemini when omitted. */
  provider?: 'gemini' | 'gpt-live';
  /** What is being shared: the camera (default) or a screen/window (GPT-Live only). */
  source?: 'camera' | 'screen';
  /** The browser can share a screen and the provider accepts it. */
  canScreenShare?: boolean;
}

export class GeminiLiveAdapter implements VoiceAdapter {
  private config: RealtimeConfig;
  private readonly options: GeminiLiveAdapterOptions;
  private socket: WebSocket | null = null;
  private ready = false;
  private closedByClient = false;
  private generation = 0;
  private handlers = new Map<string, Set<(event: any) => void>>();
  private resumptionHandle: string | null = null;
  private resuming = false;
  private thinkingLevel = 'MINIMAL';
  private proactiveVideo = false;
  private capturing = false;

  // Turn state
  private userText = '';
  private userItemId: string | null = null;
  private assistantText = '';
  private assistantItemId: string | null = null;
  private responseActive = false;
  private responseInterrupted = false;
  private suppressAudio = false;
  private interactionInProgress = false;
  private pendingUsage: GeminiNormalizedUsage | null = null;
  private toolNames = new Map<string, string>();
  private contextNotes: string[] = [];
  private notesSinceLastTurn = false;
  private modelTurnOpen = false;
  private speechStoppedEmitted = false;
  private resumeAttempts: number[] = [];

  // Camera (sent at 1 fps; independent of the mic so muting does not blank the video)
  private videoStream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private videoTimer: number | null = null;
  private videoStarting = false;
  private cameraWanted = false;
  private cameraTouched = false;
  private cameraListeners = new Set<(state: GeminiCameraState) => void>();
  private camera: GeminiCameraState = {
    status: 'off', stream: null, facingMode: 'user', framesSent: 0, lastFrameAt: null, error: null, proactive: false, canSwitch: false, documentMode: false
  };

  constructor(config: RealtimeConfig, options: GeminiLiveAdapterOptions) {
    this.config = config;
    this.options = options;
    this.thinkingLevel = normalizeGeminiThinkingLevel(config.voice_provider_config?.thinking_level);
    this.proactiveVideo = Boolean(config.voice_provider_config?.proactive_video);
    this.camera = {
      ...this.camera,
      proactive: this.proactiveVideo,
      documentMode: normalizeGeminiVideoQuality(config.voice_provider_config?.video_quality) === 'high'
    };
  }

  async connect(): Promise<void> {
    this.closedByClient = false;
    emitBenchmarkEvent('session.connect_started', { provider: 'gemini_live', transport: 'websocket' });
    await this.open();
  }

  async reconnect(): Promise<void> {
    if (this.isConnected()) return;
    await this.open();
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    const token = await this.options.getToken();
    if (generation !== this.generation || this.closedByClient) return;
    this.thinkingLevel = normalizeGeminiThinkingLevel(token.thinking_level ?? this.thinkingLevel);
    this.proactiveVideo = token.proactive_video ?? this.proactiveVideo;
    if (this.camera.proactive !== this.proactiveVideo) this.setCamera({ proactive: this.proactiveVideo });
    const declarations = buildGeminiFunctionDeclarations(
      getToolSchemas().map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
      this.thinkingLevel
    );

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(token.ws_url);
      this.socket = socket;
      this.ready = false;
      let settled = false;
      const timer = window.setTimeout(() => fail(new Error('Gemini Live did not confirm the session setup in time')), SETUP_TIMEOUT_MS);
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try { socket.close(); } catch { /* already closed */ }
        reject(error);
      };

      socket.onopen = () => {
        socket.send(buildGeminiSetupMessage(token.setup, {
          functionDeclarations: declarations,
          resumable: true,
          resumptionHandle: this.resumptionHandle
        }));
      };
      socket.onmessage = async (event) => {
        if (generation !== this.generation) return;
        const raw = typeof event.data === 'string' ? event.data : await (event.data as Blob).text();
        for (const serverEvent of parseGeminiServerMessage(raw)) {
          if (serverEvent.type === 'setup_complete' && !settled) {
            settled = true;
            window.clearTimeout(timer);
            this.ready = true;
            const resumed = this.resuming;
            this.resuming = false;
            emitBenchmarkEvent('session.connected', { provider: 'gemini_live', resumed });
            if (!resumed) {
              this.emit('connected', { type: 'connected' });
              this.emit('session.updated', { type: 'session.updated' });
              // Agents that open the conversation greet once, on the first connect only (a
              // resumed session continues mid-conversation). The short delay lets playback start.
              if (this.config.voice_provider_config?.greet_on_connect) {
                window.setTimeout(() => {
                  if (generation === this.generation && this.isConnected()) socket.send(geminiTextMessage(GEMINI_GREETING_CUE));
                }, 400);
              }
            }
            resolve();
            continue;
          }
          this.handleServerEvent(serverEvent);
        }
      };
      socket.onerror = () => {
        if (!settled) fail(new Error('Unable to reach Gemini Live'));
      };
      socket.onclose = (event) => {
        if (generation !== this.generation) return;
        this.socket = null;
        this.ready = false;
        const detail = describeGeminiClose(event.code, event.reason);
        if (!settled) {
          fail(new Error(detail));
          return;
        }
        if (this.closedByClient || this.resuming) return;
        // Unexpected drop (e.g. connection lifetime reached without goAway): resume if we can.
        if (this.resumptionHandle && event.code !== 1008 && event.code !== 1007) {
          void this.resume('unexpected-close');
          return;
        }
        if (event.code !== 1000) this.emit('error', { type: 'error', error: detail });
        this.emit('disconnected', { type: 'disconnected', reason: event.reason || `code ${event.code}` });
        this.emitAgentState('idle', 'gemini-closed');
      };
    });

    // After a resumption the camera picks up where it was.
    if (this.cameraWanted && !this.videoTimer) void this.startVideo();
  }

  /** Reconnects with the latest resumption handle; the conversation continues server-side. */
  private async resume(reason: string): Promise<void> {
    if (this.resuming || this.closedByClient) return;
    // A server that keeps dropping the session must not trap us in a reconnect loop.
    const now = Date.now();
    this.resumeAttempts = [...this.resumeAttempts.filter((at) => now - at < 60_000), now];
    if (this.resumeAttempts.length > 3) {
      this.emit('error', { type: 'error', error: 'Gemini Live keeps dropping the session; please start a new call.' });
      this.disconnect();
      return;
    }
    console.info('[GeminiLiveAdapter] resuming session', reason);
    this.resuming = true;
    const previous = this.socket;
    this.socket = null;
    this.ready = false;
    try {
      previous?.close(1000, 'resuming');
    } catch {
      // already closed
    }
    try {
      await this.open();
    } catch (error) {
      this.resuming = false;
      const message = error instanceof Error ? error.message : 'Gemini Live session could not be resumed';
      this.emit('error', { type: 'error', error: message });
      this.emit('disconnected', { type: 'disconnected', reason: 'resume-failed' });
    }
  }

  disconnect(): void {
    this.closedByClient = true;
    this.generation += 1;
    this.cameraWanted = false;
    this.cameraTouched = false;
    this.stopVideo();
    this.setCamera({ status: 'off', framesSent: 0, lastFrameAt: null, error: null });
    if (this.capturing) {
      getAudioManager().stopCapture();
      this.capturing = false;
    }
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    if (socket) {
      try { socket.close(1000, 'client-ended'); } catch { /* ignore */ }
    }
    this.toolNames.clear();
    this.resumptionHandle = null;
    this.emit('disconnected', { type: 'disconnected', reason: 'user' });
  }

  isConnected(): boolean {
    return this.ready && this.socket?.readyState === WebSocket.OPEN;
  }

  updateSessionConfig(newConfig: RealtimeConfig): void {
    const instructionsChanged = newConfig.instructions !== this.config.instructions;
    this.config = newConfig;
    if (instructionsChanged) this.sendInstructions();
  }

  sendAudio(audioData: Int16Array): void {
    if (!this.isConnected() || audioData.length === 0) return;
    this.socket!.send(geminiAudioMessage(pcm16ToBase64(audioData), this.options.inputSampleRate ?? 24000));
  }

  /** Gemini detects turns server-side; there is no buffer to commit or clear. */
  commitAudio(): void {}
  clearAudioBuffer(): void {}

  sendFunctionCallOutput(callId: string, output: any): void {
    const name = this.toolNames.get(callId);
    if (!name || !this.isConnected()) return; // cancelled by the model, or session gone
    this.toolNames.delete(callId);
    // Async (NON_BLOCKING) results are spoken once the model is idle instead of cutting off
    // the acknowledgement it already gave; BLOCKING calls resume the paused turn directly.
    // Gemini 4 Live rejects FunctionResponse.scheduling ("not supported for this model"); it
    // decides itself when to speak an async result.
    this.socket!.send(geminiToolResponseMessage(callId, name, output));
  }

  sendUserMessage(text: string): void {
    if (!text.trim() || !this.isConnected()) return;
    this.socket!.send(geminiTextMessage(text));
  }

  /**
   * Gemini has no system-message item; context is folded into the system instruction with a
   * contextUpdate so it informs later turns without triggering a reply on its own.
   */
  sendSystemMessage(text: string): void {
    const note = text.trim();
    if (!note) return;
    this.contextNotes = [...this.contextNotes, note].slice(-MAX_CONTEXT_NOTES);
    this.notesSinceLastTurn = true;
    this.sendInstructions();
  }

  cancelResponse(options?: { suppressState?: boolean }): void {
    // The Live API has no cancel message. Drop the rest of this turn's audio locally; the
    // model's own barge-in handling stops generation as soon as the caller speaks.
    if (!this.responseActive) return;
    this.suppressAudio = true;
    this.responseInterrupted = true;
    this.emit('interruption', { type: 'interruption' });
    if (!options?.suppressState) this.emitAgentState('interrupted', 'client-cancel');
  }

  requestResponse(): void {
    if (!this.notesSinceLastTurn || !this.isConnected()) return;
    this.notesSinceLastTurn = false;
    this.socket!.send(geminiTextMessage('Answer my last question now, using the latest context you were given.'));
  }

  speakAnswer(text: string): void {
    const answer = text.trim();
    if (!answer || !this.isConnected()) return;
    this.suppressAudio = false;
    this.socket!.send(geminiTextMessage(`Say the following answer to me exactly as written, adding nothing before or after it:\n${answer}`));
  }

  async startCapture(): Promise<void> {
    const manager = getAudioManager();
    if (!manager.isReady()) await manager.initialize();
    await manager.startCapture((data) => this.sendAudio(data));
    this.capturing = true;
    emitBenchmarkEvent('microphone.capture_started', { provider: 'gemini_live' });
    // Proactive-video agents open the camera with the call unless the caller already chose.
    if (this.proactiveVideo && !this.cameraTouched) this.cameraWanted = true;
    if (this.cameraWanted && !this.videoTimer) void this.startVideo();
  }

  stopCapture(): void {
    getAudioManager().stopCapture();
    this.capturing = false;
    // Tells the server-side VAD the stream paused so a trailing phrase is still answered.
    if (this.isConnected()) this.socket!.send(geminiAudioStreamEndMessage());
  }

  getWaveformData(): Uint8Array | null {
    return getAudioManager().getWaveformData();
  }

  getVolume(): number {
    return getAudioManager().getVolume();
  }

  getOutputVolume(): number {
    return getAudioManager().getOutputVolume();
  }

  /** The camera feed being sent to Gemini (for a local preview). */
  getVideoStream(): MediaStream | null {
    return this.videoStream;
  }

  getCameraState(): GeminiCameraState {
    return this.camera;
  }

  /** Calls the listener now and on every camera change; returns an unsubscribe. */
  subscribeCamera(listener: (state: GeminiCameraState) => void): () => void {
    this.cameraListeners.add(listener);
    listener(this.camera);
    return () => { this.cameraListeners.delete(listener); };
  }

  /** Turns the camera on or off mid-call. Gemini accepts video whether or not proactive video is on. */
  async setCameraEnabled(enabled: boolean): Promise<void> {
    this.cameraTouched = true;
    this.cameraWanted = enabled;
    if (!enabled) {
      this.stopVideo();
      this.setCamera({ status: 'off', error: null });
      return;
    }
    if (!this.videoTimer) await this.startVideo();
  }

  /** Flips between the front and back camera (phones and tablets). */
  async switchCamera(): Promise<void> {
    const facingMode = this.camera.facingMode === 'user' ? 'environment' : 'user';
    this.setCamera({ facingMode });
    if (!this.cameraWanted) return;
    this.stopVideo();
    await this.startVideo();
  }

  on(eventType: VoiceEventType, handler: (event: any) => void): void {
    if (!this.handlers.has(eventType)) this.handlers.set(eventType, new Set());
    this.handlers.get(eventType)!.add(handler);
  }

  off(eventType: VoiceEventType, handler: (event: any) => void): void {
    this.handlers.get(eventType)?.delete(handler);
  }

  // ---- internals -----------------------------------------------------------------------

  private emit(eventType: VoiceEventType, payload: any): void {
    this.handlers.get(eventType)?.forEach((handler) => handler(payload));
  }

  private emitAgentState(state: AgentState, reason?: string): void {
    this.emit('agent_state', { type: 'agent_state', state, reason });
  }

  private sendInstructions(): void {
    if (!this.isConnected()) return;
    const base = geminiSystemInstruction(this.config.instructions, this.config.rag_mode);
    const notes = this.contextNotes.length
      ? `\n\nAdditional context for this conversation (most recent last):\n${this.contextNotes.map((note) => `- ${note}`).join('\n')}`
      : '';
    this.socket!.send(geminiContextUpdateMessage(`${base}${notes}`.trim()));
  }

  private finalizeUserTurn(): void {
    if (!this.userItemId) return;
    const transcript = this.userText.trim();
    const itemId = this.userItemId;
    this.userItemId = null;
    this.userText = '';
    if (!this.speechStoppedEmitted) {
      emitBenchmarkEvent('vad.speech_stopped', { provider: 'gemini_live' });
      this.emit('speech.stopped', { type: 'speech.stopped' });
    }
    this.speechStoppedEmitted = false;
    if (transcript) {
      emitBenchmarkEvent('transcript.user_final', { transcript, provider: 'gemini_live' });
      this.emit('transcript.done', { type: 'transcript.done', transcript, role: 'user', itemId });
    }
  }

  private beginUserUtterance(): void {
    if (this.userItemId) return;
    // A new user utterance. If the model was mid-answer this is a barge-in; Gemini follows up
    // with serverContent.interrupted. Context notes from the previous turn are now consumed.
    this.userItemId = `gemini-user-${crypto.randomUUID()}`;
    this.userText = '';
    this.speechStoppedEmitted = false;
    this.notesSinceLastTurn = false;
    this.emit('speech.started', { type: 'speech.started' });
    emitBenchmarkMilestone('vad.speech_started', { provider: 'gemini_live' });
  }

  /**
   * Called on each model output. The first output of a model turn opens it: the response is
   * marked active BEFORE the user's final transcript is published, because listeners (RAG and
   * policy routing) may synchronously cancel, and that cancel must apply to this turn. A
   * response spans several model turns while async tool work keeps the interaction going.
   * Returns false when this turn's output is being dropped.
   */
  private openModelTurn(): boolean {
    if (!this.modelTurnOpen) {
      this.modelTurnOpen = true;
      this.assistantItemId = `gemini-${crypto.randomUUID()}`;
      this.assistantText = '';
      if (!this.responseActive) {
        this.responseActive = true;
        this.responseInterrupted = false;
        this.suppressAudio = false;
        emitBenchmarkMilestone('response.created', { response_id: this.assistantItemId, provider: 'gemini_live' });
        this.emit('response.created', { type: 'response.created', id: this.assistantItemId });
      }
      this.finalizeUserTurn();
    }
    return !this.suppressAudio;
  }

  private finishAssistantTranscript(): void {
    const transcript = this.assistantText.trim();
    if (transcript && this.assistantItemId) {
      this.emit('transcript.done', { type: 'transcript.done', transcript, role: 'assistant', itemId: this.assistantItemId });
    }
    this.assistantText = '';
  }

  private finishResponse(): void {
    this.modelTurnOpen = false;
    if (!this.responseActive) return;
    this.finishAssistantTranscript();
    this.emit('audio.done', { type: 'audio.done' });
    const usage = this.pendingUsage;
    this.pendingUsage = null;
    this.emit('response.done', {
      type: 'response.done',
      response: { provider: 'gemini_live', model: GEMINI_LIVE_MODELS.live, interrupted: this.responseInterrupted, usage: usage || undefined }
    });
    emitBenchmarkEvent('response.completed', { provider: 'gemini_live', interrupted: this.responseInterrupted });
    this.responseActive = false;
    this.responseInterrupted = false;
    this.suppressAudio = false;
    this.assistantItemId = null;
    this.emitAgentState('idle', 'gemini-turn-complete');
  }

  private handleServerEvent(event: GeminiServerEvent): void {
    switch (event.type) {
      case 'activity_start':
        this.beginUserUtterance();
        break;
      case 'activity_end':
        if (this.userItemId && !this.speechStoppedEmitted) {
          this.speechStoppedEmitted = true;
          emitBenchmarkEvent('vad.speech_stopped', { provider: 'gemini_live' });
          this.emit('speech.stopped', { type: 'speech.stopped' });
        }
        break;
      case 'input_transcript':
      case 'input_transcript_interim':
        this.beginUserUtterance();
        if (event.type === 'input_transcript') {
          this.userText += event.text;
          this.emit('transcript.delta', { type: 'transcript.delta', delta: event.text, role: 'user', itemId: this.userItemId });
        }
        break;
      case 'interrupted':
        emitBenchmarkEvent('interruption.requested', { provider: 'gemini_live' });
        this.responseInterrupted = true;
        this.suppressAudio = true;
        this.finishAssistantTranscript();
        this.emit('interruption', { type: 'interruption' });
        this.emitAgentState('interrupted', 'gemini-barge-in');
        break;
      case 'audio':
        if (!this.openModelTurn()) break;
        emitBenchmarkMilestone('audio.first_chunk', { source: 'gemini_live' });
        this.emitAgentState('speaking');
        this.emit('audio.delta', { type: 'audio.delta', delta: event.data });
        break;
      case 'output_transcript':
        if (!this.openModelTurn()) break;
        emitBenchmarkMilestone('response.first_text', { provider: 'gemini_live' });
        this.assistantText += event.text;
        this.emit('transcript.delta', { type: 'transcript.delta', delta: event.text, role: 'assistant', itemId: this.assistantItemId });
        break;
      case 'text':
        // Text parts only appear when the model also returns text; captions come from
        // outputTranscription, so these are ignored to avoid duplicates.
        break;
      case 'tool_call':
        this.openModelTurn();
        this.emitAgentState('thinking', 'gemini-tool-call');
        for (const call of event.calls) {
          this.toolNames.set(call.id, call.name);
          this.emit('function_call', {
            type: 'function_call',
            call: { id: call.id, name: call.name, arguments: JSON.stringify(call.args || {}) }
          });
        }
        break;
      case 'tool_call_cancellation':
        event.ids.forEach((id) => this.toolNames.delete(id));
        break;
      case 'interaction_status':
        this.interactionInProgress = event.status === 'IN_PROGRESS' || event.status === 'REQUIRES_ACTION';
        if (event.status === 'IDLE') this.finishResponse();
        break;
      case 'turn_complete':
        // The caller spoke but the model produced nothing this turn (e.g. proactive silence).
        if (this.userItemId && !this.modelTurnOpen) this.finalizeUserTurn();
        this.finishAssistantTranscript();
        this.modelTurnOpen = false;
        // A cancelled or interrupted turn is over; the next model turn plays normally.
        this.suppressAudio = false;
        // With thinking above MINIMAL a turn can complete while async tool work is still
        // running (interactionStatus IN_PROGRESS); IDLE then closes the response.
        if (!this.interactionInProgress) this.finishResponse();
        break;
      case 'generation_complete':
        break;
      case 'usage': {
        // usageMetadata is per model turn (verified live), and one response can span several
        // turns around async tool calls, so the modality split is summed until response.done.
        this.pendingUsage = addGeminiUsage(this.pendingUsage, normalizeGeminiUsage(event.usage));
        break;
      }
      case 'resumption_update':
        if (event.resumable && event.handle) this.resumptionHandle = event.handle;
        break;
      case 'go_away':
        // The connection is about to hit its lifetime; hop to a fresh one with the handle.
        void this.resume('go-away');
        break;
      case 'error':
        this.emit('error', { type: 'error', error: event.message });
        break;
      default:
        break;
    }
  }

  private setCamera(patch: Partial<GeminiCameraState>): void {
    this.camera = { ...this.camera, ...patch };
    this.cameraListeners.forEach((listener) => listener(this.camera));
  }

  private async startVideo(): Promise<void> {
    if (this.videoTimer || this.videoStarting || this.closedByClient) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setCamera({ status: 'error', error: 'This browser cannot open a camera.' });
      return;
    }
    this.videoStarting = true;
    this.setCamera({ status: 'starting', error: null });
    const capture = GEMINI_VIDEO_CAPTURE[normalizeGeminiVideoQuality(this.config.voice_provider_config?.video_quality)];
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: capture.idealWidth }, height: { ideal: capture.idealHeight }, frameRate: { ideal: 5 }, facingMode: this.camera.facingMode }
      });
      if (!this.cameraWanted || this.closedByClient) {
        stream.getTracks().forEach((track) => track.stop());
        this.setCamera({ status: 'off' });
        return;
      }
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      this.videoStream = stream;
      this.videoElement = video;
      // The camera can drop out underneath us (unplugged, revoked, taken by another app).
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (this.videoStream !== stream) return;
        this.stopVideo();
        this.setCamera({ status: 'error', error: 'The camera stopped.' });
      });
      const canvas = document.createElement('canvas');
      this.videoTimer = window.setInterval(() => {
        if (!this.isConnected() || !video.videoWidth) return;
        const scale = Math.min(1, capture.maxWidth / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', capture.jpegQuality);
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        if (!base64) return;
        this.socket?.send(geminiVideoMessage(base64));
        this.setCamera({ framesSent: this.camera.framesSent + 1, lastFrameAt: Date.now() });
      }, GEMINI_VIDEO_FRAME_INTERVAL_MS);
      let canSwitch = false;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices?.();
        canSwitch = (devices || []).filter((device) => device.kind === 'videoinput').length > 1;
      } catch {
        // device listing is best-effort
      }
      this.setCamera({ status: 'live', stream, canSwitch, error: null });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      const message = name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow it in the browser address bar, then try again.'
        : name === 'NotFoundError'
          ? 'No camera was found.'
          : error instanceof Error ? error.message : 'Camera unavailable';
      this.cameraWanted = false;
      this.setCamera({ status: 'error', stream: null, error: message });
    } finally {
      this.videoStarting = false;
    }
  }

  private stopVideo(): void {
    if (this.videoTimer) window.clearInterval(this.videoTimer);
    this.videoTimer = null;
    this.videoStream?.getTracks().forEach((track) => track.stop());
    this.videoStream = null;
    if (this.videoElement) this.videoElement.srcObject = null;
    this.videoElement = null;
    if (this.camera.stream) this.setCamera({ stream: null });
  }
}
