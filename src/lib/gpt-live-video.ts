import type { GeminiCameraState } from './voice-adapters/gemini-live-adapter';

export type LiveVideoSource = 'camera' | 'screen';

/**
 * GPT-Live 1.2 video over WebRTC. The offer carries one send-only H.264 video transceiver; the
 * camera and screen share take turns on its sender via replaceTrack, and the microphone track is
 * untouched. Video is billed only while a track is attached.
 */
export class GPTLiveVideoController {
  private sender: RTCRtpSender | null = null;
  private track: MediaStreamTrack | null = null;
  private generation = 0;
  private listeners = new Set<(state: GeminiCameraState) => void>();
  private state: GeminiCameraState = {
    status: 'off',
    stream: null,
    facingMode: 'user',
    framesSent: 0,
    lastFrameAt: null,
    error: null,
    proactive: false,
    canSwitch: false,
    documentMode: false,
    provider: 'gpt-live',
    source: 'camera',
    canScreenShare: typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia)
  };

  /** Tells the live model what it is (or is no longer) looking at. */
  private readonly notify: (text: string) => void;

  constructor(notify: (text: string) => void) {
    this.notify = notify;
  }

  /** Adds the video transceiver. Call before createOffer. */
  attach(pc: RTCPeerConnection): void {
    const transceiver = pc.addTransceiver('video', { direction: 'sendonly' });
    preferH264(transceiver);
    this.sender = transceiver.sender;
  }

  getState(): GeminiCameraState {
    return this.state;
  }

  subscribe(listener: (state: GeminiCameraState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => { this.listeners.delete(listener); };
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    if (enabled) await this.start('camera');
    else await this.stop('camera');
  }

  async setScreenShareEnabled(enabled: boolean): Promise<void> {
    if (enabled) await this.start('screen');
    else await this.stop('screen');
  }

  async switchCamera(): Promise<void> {
    const facingMode = this.state.facingMode === 'user' ? 'environment' : 'user';
    this.setState({ facingMode });
    if (this.isActive() && this.state.source === 'camera') await this.start('camera', { silent: true });
  }

  /** Stops capture and forgets the sender (the peer connection is closing). */
  detach(): void {
    this.generation += 1;
    this.releaseTrack();
    this.sender = null;
    this.setState({ status: 'off', stream: null, error: null, source: 'camera' });
  }

  private isActive(): boolean {
    return this.state.status === 'live' || this.state.status === 'starting';
  }

  private async start(source: LiveVideoSource, options: { silent?: boolean } = {}): Promise<void> {
    if (!this.sender) {
      this.setState({ status: 'error', error: 'Video is available once the GPT-Live 1.2 call is connected.' });
      return;
    }
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (source === 'camera' ? !media?.getUserMedia : !media?.getDisplayMedia) {
      this.setState({ status: 'error', error: source === 'camera' ? 'This browser cannot open a camera.' : 'This browser cannot share a screen.' });
      return;
    }
    const generation = ++this.generation;
    const previousSource = this.isActive() ? this.state.source : null;
    this.setState({ status: 'starting', source, error: null });
    try {
      const stream = source === 'camera'
        ? await media!.getUserMedia({
          audio: false,
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 }, facingMode: this.state.facingMode }
        })
        : await media!.getDisplayMedia({ video: true, audio: false });
      const track = stream.getVideoTracks()[0];
      if (generation !== this.generation || !this.sender || !track) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (source === 'screen') track.contentHint = 'detail';
      await this.sender.replaceTrack(track);
      this.releaseTrack();
      this.track = track;
      // The camera unplugged, permission revoked, or the browser's own "Stop sharing" button.
      track.onended = () => {
        if (this.track === track) void this.stop(source, { reason: 'ended' });
      };
      let canSwitch = false;
      if (source === 'camera') {
        const devices = await media!.enumerateDevices().catch(() => []);
        canSwitch = devices.filter((device) => device.kind === 'videoinput').length > 1;
      }
      this.setState({ status: 'live', stream, canSwitch, error: null, lastFrameAt: Date.now() });
      if (!options.silent || previousSource !== source) {
        this.notify(source === 'camera'
          ? 'The caller has turned on their camera and you can now see it. Use what you see when it helps.'
          : 'The caller is now sharing their screen with you. You can see it; small text may be hard to read.');
      }
    } catch (error) {
      if (generation !== this.generation) return;
      const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
      const message = name === 'NotAllowedError'
        ? source === 'camera'
          ? 'Camera permission was denied. Allow it in the browser address bar, then try again.'
          : 'Screen sharing was cancelled.'
        : name === 'NotFoundError'
          ? 'No camera was found.'
          : error instanceof Error ? error.message : 'Video unavailable';
      // The previous track is still on the sender, so the model is still watching it: say so
      // instead of showing the tile as off (a cancelled picker or denied permission on a switch).
      if (this.track && previousSource) {
        this.setState({ status: 'live', source: previousSource, error: null });
        if (!(source === 'screen' && name === 'NotAllowedError')) console.warn('[GPT-Live video]', message);
        return;
      }
      if (source === 'screen' && name === 'NotAllowedError') {
        this.setState({ status: 'off', source: 'camera', error: null });
        return;
      }
      this.setState({ status: 'error', stream: null, error: message });
    }
  }

  private async stop(source: LiveVideoSource, options: { reason?: 'ended' } = {}): Promise<void> {
    if (this.state.source !== source && this.isActive()) return;
    this.generation += 1;
    const wasLive = Boolean(this.track);
    try {
      await this.sender?.replaceTrack(null);
    } catch {
      // The connection is already closing.
    }
    this.releaseTrack();
    this.setState({
      status: options.reason === 'ended' && source === 'camera' ? 'error' : 'off',
      stream: null,
      error: options.reason === 'ended' && source === 'camera' ? 'The camera stopped.' : null
    });
    if (wasLive) {
      this.notify(source === 'camera'
        ? 'The caller turned their camera off. You can no longer see them.'
        : 'The caller stopped sharing their screen. You can no longer see it.');
    }
  }

  private releaseTrack(): void {
    if (this.track) {
      this.track.onended = null;
      this.track.stop();
    }
    this.track = null;
    this.state.stream?.getTracks().forEach((t) => t.stop());
  }

  private setState(patch: Partial<GeminiCameraState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener(this.state));
  }
}

/** GPT-Live requires H.264 in the video m-line; put it first where the browser lets us. */
function preferH264(transceiver: RTCRtpTransceiver): void {
  if (typeof transceiver.setCodecPreferences !== 'function' || typeof RTCRtpSender === 'undefined') return;
  const codecs = RTCRtpSender.getCapabilities?.('video')?.codecs;
  if (!codecs?.length) return;
  const h264 = codecs.filter((codec) => codec.mimeType.toLowerCase() === 'video/h264');
  if (!h264.length) return;
  const rest = codecs.filter((codec) => codec.mimeType.toLowerCase() !== 'video/h264');
  try {
    transceiver.setCodecPreferences([...h264, ...rest]);
  } catch (error) {
    console.warn('[GPT-Live video] could not prefer H.264', error);
  }
}
