import {
  buildGeminiSetupMessage,
  describeGeminiClose,
  GEMINI_TRANSLATE_CHUNK_MS,
  GEMINI_TRANSLATE_INPUT_SAMPLE_RATE,
  geminiAudioMessage,
  geminiAudioStreamEndMessage,
  parseGeminiServerMessage,
  type GeminiServerEvent
} from '../../shared/gemini-live';
import { Pcm16Batcher, pcm16ToBase64, type TranslationServerMessage } from '../../shared/realtime-translation';
import type { GeminiLiveTokenResponse } from './gemini-live-client';
import type { TranslationStreamState } from './realtime-translation-client';

type StreamCallbacks = {
  onState: (state: TranslationStreamState, detail?: string) => void;
  onMessage: (message: TranslationServerMessage) => void;
};

const SETUP_TIMEOUT_MS = 12_000;
const MAX_PENDING = 50;

/**
 * One direction of a conversation on Gemini 4 Live Translate: 16 kHz mic audio in any
 * language → speech in the target language. Mirrors TranslationStream (ElevenLabs) so the
 * Live Translation page can drive either engine, and maps Gemini's incremental
 * transcriptions onto the same partial/final caption messages.
 */
export class GeminiTranslationStream {
  private socket: WebSocket | null = null;
  private batcher = new Pcm16Batcher((GEMINI_TRANSLATE_INPUT_SAMPLE_RATE * GEMINI_TRANSLATE_CHUNK_MS) / 1000);
  private pending: string[] = [];
  private generation = 0;
  private sourceText = '';
  private translatedText = '';
  private hopping = false;
  state: TranslationStreamState = 'idle';
  fatal = false;

  constructor(
    private readonly getToken: () => Promise<GeminiLiveTokenResponse>,
    private readonly callbacks: StreamCallbacks
  ) {}

  private setState(state: TranslationStreamState, detail?: string) {
    this.state = state;
    this.callbacks.onState(state, detail);
  }

  async connect(): Promise<void> {
    if (this.state === 'connecting' || this.state === 'live') return;
    this.fatal = false;
    this.setState('connecting');
    await this.open();
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    let token: GeminiLiveTokenResponse;
    try {
      token = await this.getToken();
    } catch (error) {
      if (generation !== this.generation) return;
      const message = error instanceof Error ? error.message : 'Unable to start Gemini translation';
      // 4xx from the token broker (missing key, unsupported language) will not fix itself.
      this.fatal = /API key|not support|invalid|Add a Google/i.test(message);
      this.hopping = false;
      this.setState('error', message);
      return;
    }
    if (generation !== this.generation) return;

    const socket = new WebSocket(token.ws_url);
    this.socket = socket;
    let ready = false;
    const timer = window.setTimeout(() => {
      if (!ready && generation === this.generation) {
        this.hopping = false;
        socket.close();
        this.setState('error', 'Gemini Live Translate did not confirm the session in time');
      }
    }, SETUP_TIMEOUT_MS);

    socket.onopen = () => socket.send(buildGeminiSetupMessage(token.setup));
    socket.onmessage = async (event) => {
      if (generation !== this.generation) return;
      const raw = typeof event.data === 'string' ? event.data : await (event.data as Blob).text();
      for (const serverEvent of parseGeminiServerMessage(raw)) {
        if (serverEvent.type === 'setup_complete') {
          ready = true;
          window.clearTimeout(timer);
          this.hopping = false;
          if (this.state !== 'live') this.setState('live');
          this.drainPending();
          continue;
        }
        this.handle(serverEvent);
      }
    };
    socket.onclose = (event) => {
      window.clearTimeout(timer);
      if (generation !== this.generation) return;
      this.socket = null;
      if (this.hopping) return;
      this.finalize();
      this.pending = [];
      if (event.code === 1000) {
        this.setState('closed');
        return;
      }
      if (event.code === 1007 || event.code === 1008) this.fatal = true;
      this.setState('error', describeGeminiClose(event.code, event.reason));
    };
    socket.onerror = () => {
      // onclose follows with the code and reason.
    };
  }

  private handle(event: GeminiServerEvent) {
    switch (event.type) {
      case 'input_transcript':
        this.sourceText += event.text;
        this.callbacks.onMessage({ message_type: 'partial_transcript', text: this.sourceText.trim() });
        break;
      case 'output_transcript':
        this.translatedText += event.text;
        this.callbacks.onMessage({ message_type: 'partial_translation', text: this.translatedText.trim() });
        break;
      case 'audio':
        this.callbacks.onMessage({ message_type: 'audio', data: event.data, sample_rate: event.sampleRate });
        break;
      case 'turn_complete':
        this.finalize();
        break;
      case 'go_away':
        // Connection lifetime reached: hop to a fresh session. Translation carries no state
        // across turns, so no resumption handle is needed; audio queues while reconnecting.
        this.hop();
        break;
      case 'error':
        this.callbacks.onMessage({ message_type: 'error', error: event.message });
        break;
      default:
        break;
    }
  }

  /** Commits the in-progress caption pair as final text. */
  private finalize() {
    const source = this.sourceText.trim();
    const translated = this.translatedText.trim();
    this.sourceText = '';
    this.translatedText = '';
    if (source) this.callbacks.onMessage({ message_type: 'final_transcript', text: source });
    if (translated) this.callbacks.onMessage({ message_type: 'translation', text: translated });
  }

  private hop() {
    if (this.hopping) return;
    this.hopping = true;
    this.finalize();
    const previous = this.socket;
    this.socket = null;
    void this.open().then(() => {
      try { previous?.close(1000, 'go-away'); } catch { /* already closed */ }
    });
  }

  private drainPending() {
    while (this.pending.length && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(this.pending.shift()!);
    }
  }

  private send(payload: string) {
    const open = this.socket?.readyState === WebSocket.OPEN && this.state === 'live' && !this.hopping;
    if (open) this.socket!.send(payload);
    else if ((this.state === 'connecting' || this.hopping) && this.pending.length < MAX_PENDING) this.pending.push(payload);
  }

  /** Feed 16 kHz mono PCM16 frames of any size; they are re-chunked to ~100 ms. */
  pushPcm(frame: Int16Array) {
    for (const chunk of this.batcher.push(frame)) {
      this.send(geminiAudioMessage(pcm16ToBase64(chunk), GEMINI_TRANSLATE_INPUT_SAMPLE_RATE));
    }
  }

  /** Speaker handed over the floor: send what is buffered and mark the audio stream ended. */
  flushWithSilence() {
    const rest = this.batcher.flush();
    if (rest) this.send(geminiAudioMessage(pcm16ToBase64(rest), GEMINI_TRANSLATE_INPUT_SAMPLE_RATE));
    this.send(geminiAudioStreamEndMessage());
  }

  close() {
    this.generation += 1;
    this.hopping = false;
    const socket = this.socket;
    this.socket = null;
    this.pending = [];
    this.batcher.reset();
    this.finalize();
    if (socket) {
      try { socket.close(1000, 'client-ended'); } catch { /* ignore */ }
    }
    this.setState('closed');
  }
}
