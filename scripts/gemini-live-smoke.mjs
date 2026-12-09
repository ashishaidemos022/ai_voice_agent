// Live check for Gemini 4 Live and Gemini 4 Live Translate, using the same code path as the app:
// mint a single-use ephemeral token (setup locked via fieldMask), open the constrained
// WebSocket, send the setup the browser sends, and wait for real audio.
//
//   GEMINI_API_KEY=... npm run smoke:gemini-live [-- --voice Kore --target hi]
//
// 1. Gemini 4 Live: asks for a short spoken sentence → verifies 24 kHz audio + transcription.
// 2. Gemini 4 Live Translate: feeds that speech (resampled to 16 kHz) in, targeting --target →
//    verifies translated audio and reports which transcription fields carried what.
import { build } from 'esbuild';
import WebSocket from 'ws';

const option = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback);
const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
if (!apiKey) throw new Error('Set GEMINI_API_KEY');
const voice = option('--voice', 'Puck');
const target = option('--target', 'es');

const bundle = await build({ entryPoints: ['shared/gemini-live.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const gemini = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

async function mint(setup) {
  const response = await fetch(`${gemini.GEMINI_API_BASE_URL}/${gemini.GEMINI_API_VERSION}/auth_tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(gemini.buildGeminiAuthTokenRequest(setup))
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.name) throw new Error(`auth_tokens failed (${response.status}): ${JSON.stringify(body).slice(0, 400)}`);
  return body.name;
}

/** Opens a session, runs `drive(send)` after setupComplete, resolves when `done(state)` is true. */
function session(label, setup, token, drive, done, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(gemini.geminiConstrainedWsUrl(token));
    const state = { audio: [], sampleRate: 24000, input: '', output: '', text: '', firstAudioMs: null, started: 0, turnComplete: false };
    const timer = setTimeout(() => { socket.close(); reject(new Error(`${label}: timed out ${JSON.stringify({ ...state, audio: state.audio.length })}`)); }, timeoutMs);
    socket.on('open', () => socket.send(gemini.buildGeminiSetupMessage(setup)));
    socket.on('message', (data) => {
      for (const event of gemini.parseGeminiServerMessage(data.toString())) {
        if (event.type === 'setup_complete') {
          console.log(`✓ ${label}: setup accepted`);
          state.started = performance.now();
          drive((payload) => socket.send(payload));
        } else if (event.type === 'audio') {
          state.firstAudioMs ??= Math.round(performance.now() - state.started);
          state.sampleRate = event.sampleRate;
          state.audio.push(Buffer.from(event.data, 'base64'));
        } else if (event.type === 'input_transcript') state.input += event.text;
        else if (event.type === 'output_transcript') state.output += event.text;
        else if (event.type === 'text') state.text += event.text;
        else if (event.type === 'turn_complete') state.turnComplete = true;
        else if (event.type === 'error') reject(new Error(`${label}: ${event.message}`));
      }
      if (done(state)) {
        clearTimeout(timer);
        socket.close(1000);
        resolve(state);
      }
    });
    socket.on('close', (code, reason) => {
      clearTimeout(timer);
      if (code !== 1000 && code !== 1005) reject(new Error(`${label}: ${gemini.describeGeminiClose(code, reason.toString())}`));
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

// 1. Gemini 4 Live
const liveSetup = gemini.buildGeminiLiveLockedSetup({ instructions: 'You are a concise assistant. Reply in one short English sentence.', voice });
const live = await session('gemini-4-live', liveSetup, await mint(liveSetup), (send) => {
  send(gemini.geminiTextMessage('Please say exactly: "Good morning, where is the nearest train station?"'));
}, (state) => state.turnComplete && state.audio.length > 0);
const pcm24 = Buffer.concat(live.audio);
console.log(`✓ gemini-4-live: ${(pcm24.length / 2 / live.sampleRate).toFixed(2)} s of ${live.sampleRate} Hz audio, first audio ${live.firstAudioMs} ms`);
console.log(`  output transcription: ${JSON.stringify(live.output.trim())}`);

// 2. Gemini 4 Live Translate, fed the speech above at 16 kHz in 100 ms chunks.
const samples24 = new Int16Array(pcm24.buffer, pcm24.byteOffset, Math.floor(pcm24.length / 2));
const ratio = live.sampleRate / gemini.GEMINI_TRANSLATE_INPUT_SAMPLE_RATE;
const samples16 = new Int16Array(Math.floor(samples24.length / ratio));
for (let i = 0; i < samples16.length; i++) samples16[i] = samples24[Math.floor(i * ratio)];
const chunk = (gemini.GEMINI_TRANSLATE_INPUT_SAMPLE_RATE * gemini.GEMINI_TRANSLATE_CHUNK_MS) / 1000;
const translateSetup = gemini.buildGeminiTranslateSetup({ targetLanguage: target, voice });
const translated = await session('gemini-4-live-translate', translateSetup, await mint(translateSetup), (send) => {
  let offset = 0;
  const pump = setInterval(() => {
    if (offset >= samples16.length + chunk * 15) {
      clearInterval(pump);
      send(gemini.geminiAudioStreamEndMessage());
      return;
    }
    // Real-time pacing, then 1.5 s of silence so the last phrase is finalized.
    const slice = offset < samples16.length ? samples16.subarray(offset, offset + chunk) : new Int16Array(chunk);
    const bytes = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength);
    send(gemini.geminiAudioMessage(bytes.toString('base64'), gemini.GEMINI_TRANSLATE_INPUT_SAMPLE_RATE));
    offset += chunk;
  }, gemini.GEMINI_TRANSLATE_CHUNK_MS);
}, (state) => state.audio.length > 0 && state.output.length > 0 && (state.turnComplete || Buffer.concat(state.audio).length > 24000 * 2), 45000);
console.log(`✓ gemini-4-live-translate → ${target}: ${(Buffer.concat(translated.audio).length / 2 / translated.sampleRate).toFixed(2)} s of audio, first audio ${translated.firstAudioMs} ms after setup`);
console.log(`  inputTranscription (expect English source): ${JSON.stringify(translated.input.trim())}`);
console.log(`  outputTranscription (expect ${target} translation): ${JSON.stringify(translated.output.trim())}`);
