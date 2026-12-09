import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import {
  buildGeminiAuthTokenRequest,
  buildGeminiFunctionDeclarations,
  buildGeminiLiveLockedSetup,
  buildGeminiSetupMessage,
  buildGeminiTranslateSetup,
  GEMINI_LIVE_MODELS,
  GEMINI_TRANSLATE_LANGUAGES,
  geminiConstrainedWsUrl,
  geminiSetupFieldMask,
  geminiToolResponseMessage,
  normalizeGeminiThinkingLevel,
  normalizeGeminiVoice,
  parseGeminiDuration,
  parseGeminiServerMessage,
  parseGeminiVoiceCatalog,
  normalizeGeminiUsage,
  addGeminiUsage,
  estimateGeminiLiveCost,
  GEMINI_LIVE_PRICING
} from '../shared/gemini-live.ts';
import { VoiceReceiptBuilder, voiceReceiptCost } from '../shared/voice-receipts.ts';
import {
  ID_VERIFICATION_TOOL_NAME,
  ID_VERIFICATION_TOOL_PARAMETERS,
  ID_VISUAL_FLAGS,
  maskLicenseNumber,
  redactIdVerificationParams
} from '../shared/id-verification.ts';
import { GEMINI_VIDEO_CAPTURE, normalizeGeminiVideoQuality } from '../shared/gemini-live.ts';

test('Gemini 4 Live locked setup carries model, voice, thinking, proactivity and VAD', () => {
  const setup = buildGeminiLiveLockedSetup({
    instructions: '  Help callers with orders. ',
    voice: 'Kore',
    providerConfig: { thinking_level: 'high', speech_language: 'en-IN', proactive_video: true },
    vadEnabled: true,
    silenceDurationMs: 600,
    prefixPaddingMs: 200
  }) as any;
  assert.equal(setup.model, 'models/gemini-4-live');
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.equal(setup.generationConfig.speechConfig.languageCode, 'en-IN');
  assert.deepEqual(setup.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH' });
  assert.deepEqual(setup.proactivity, { proactiveAudio: true, proactiveVideo: true });
  assert.equal(setup.systemInstruction.parts[0].text, 'Help callers with orders.');
  assert.deepEqual(setup.realtimeInputConfig.automaticActivityDetection, { silenceDurationMs: 600, prefixPaddingMs: 200 });
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} });
  assert.deepEqual(setup.inputAudioTranscription, {});
  // Affective dialog is removed on Gemini 4 Live and must not be sent.
  assert.equal('enableAffectiveDialog' in setup.generationConfig, false);

  const minimal = buildGeminiLiveLockedSetup({ voice: '<script>', providerConfig: { thinking_level: 'XHIGH' } }) as any;
  assert.equal(minimal.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal('thinkingConfig' in minimal.generationConfig, false, 'MINIMAL is the default and is omitted');
  assert.equal('proactivity' in minimal, false, 'proactive audio is always on and must not be set false');
  assert.equal('systemInstruction' in minimal, false);
  const guarded = buildGeminiLiveLockedSetup({ instructions: 'Answer from the policy docs.', ragMode: 'guardrail' }) as any;
  assert.match(guarded.systemInstruction.parts[0].text, /^Answer from the policy docs\.\n\nIf relevant knowledge .* answer that yet\."$/);
  assert.equal(normalizeGeminiThinkingLevel('medium'), 'MEDIUM');
  assert.equal(normalizeGeminiThinkingLevel('XHIGH'), 'MINIMAL');
  assert.equal(normalizeGeminiVoice(' Sulafat '), 'Sulafat');
});

test('tools are BLOCKING at minimal thinking and NON_BLOCKING above it', () => {
  const tools = [
    { name: 'lookup_order', description: 'Find an order', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
    { name: 'bad name!', description: 'dropped' }
  ];
  const minimal = buildGeminiFunctionDeclarations(tools, 'MINIMAL') as any[];
  assert.equal(minimal.length, 1);
  assert.equal(minimal[0].behavior, 'BLOCKING');
  assert.deepEqual(minimal[0].parametersJsonSchema.properties.id, { type: 'string' });
  assert.equal((buildGeminiFunctionDeclarations(tools, 'LOW') as any[])[0].behavior, 'NON_BLOCKING');

  const message = JSON.parse(buildGeminiSetupMessage({ model: 'models/gemini-4-live' }, { functionDeclarations: minimal, resumable: true, resumptionHandle: 'h-1' }));
  assert.equal(message.setup.tools[0].functionDeclarations[0].name, 'lookup_order');
  assert.deepEqual(message.setup.sessionResumption, { handle: 'h-1' });
  assert.deepEqual(JSON.parse(buildGeminiSetupMessage({ model: 'm' }, { resumable: true })).setup.sessionResumption, {});
  assert.equal('sessionResumption' in JSON.parse(buildGeminiSetupMessage({ model: 'm' })).setup, false, 'resumption is opt-in (not used by translate)');
});

test('ephemeral token request locks every setup field like @google/genai', () => {
  const setup = buildGeminiLiveLockedSetup({ instructions: 'Hi', voice: 'Puck', providerConfig: { thinking_level: 'LOW' } });
  const mask = geminiSetupFieldMask(setup);
  for (const field of ['model', 'generationConfig.responseModalities', 'generationConfig.speechConfig', 'generationConfig.thinkingConfig', 'systemInstruction.parts', 'inputAudioTranscription', 'contextWindowCompression.slidingWindow']) {
    assert.ok(mask.split(',').includes(field), `${field} locked`);
  }
  assert.ok(!mask.includes('tools') && !mask.includes('sessionResumption'), 'client may add tools and resumption');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const body = buildGeminiAuthTokenRequest(setup, now) as any;
  assert.equal(body.uses, 1);
  assert.equal(body.expireTime, '2026-12-09T12:30:00.000Z');
  assert.equal(body.newSessionExpireTime, '2026-12-09T12:02:00.000Z');
  assert.equal(body.bidiGenerateContentSetup, setup);
  assert.equal(body.fieldMask, mask);
  assert.equal(
    geminiConstrainedWsUrl('auth_tokens/abc'),
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fabc'
  );
});

test('Gemini 4 Live Translate setup and language validation', () => {
  const setup = buildGeminiTranslateSetup({ targetLanguage: 'pt-BR', voice: 'Charon', echoTargetLanguage: true }) as any;
  assert.equal(setup.model, `models/${GEMINI_LIVE_MODELS.translate}`);
  assert.deepEqual(setup.generationConfig.translationConfig, { targetLanguageCode: 'pt-BR', echoTargetLanguage: true });
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
  assert.equal('tools' in setup || 'thinkingConfig' in setup.generationConfig, false, 'translate has no tools or thinking');
  assert.throws(() => buildGeminiTranslateSetup({ targetLanguage: 'tlh' }), /does not support/);
  assert.throws(() => buildGeminiTranslateSetup({ targetLanguage: 'English' }), /code/);
  assert.ok(GEMINI_TRANSLATE_LANGUAGES.length >= 70);
  assert.equal(new Set(GEMINI_TRANSLATE_LANGUAGES.map((language) => language.code)).size, GEMINI_TRANSLATE_LANGUAGES.length);
});

test('server messages flatten into ordered events', () => {
  const events = parseGeminiServerMessage(JSON.stringify({
    serverContent: {
      inputTranscription: { text: 'where is ' },
      modelTurn: { parts: [{ thought: true, text: 'hidden' }, { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] },
      outputTranscription: { text: 'It ships' },
      turnComplete: true,
      interactionStatus: 'IN_PROGRESS'
    },
    usageMetadata: { promptTokenCount: 10, responseTokenCount: 4, totalTokenCount: 14 }
  }));
  // usage first: it rides on the same message as turnComplete/IDLE (verified live) and belongs to that turn.
  assert.deepEqual(events.map((event) => event.type), ['usage', 'input_transcript', 'audio', 'output_transcript', 'interaction_status', 'turn_complete']);
  assert.deepEqual(events[2], { type: 'audio', data: 'AAAA', sampleRate: 24000 });
  assert.deepEqual(parseGeminiServerMessage(JSON.stringify({ toolCall: { functionCalls: [{ id: 'c1', name: 'lookup_order', args: { id: '7' } }] } })),
    [{ type: 'tool_call', calls: [{ id: 'c1', name: 'lookup_order', args: { id: '7' } }] }]);
  assert.deepEqual(parseGeminiServerMessage(JSON.stringify({ goAway: { timeLeft: '9.5s' }, sessionResumptionUpdate: { newHandle: 'h2', resumable: true } })),
    [{ type: 'go_away', timeLeftMs: 9500 }, { type: 'resumption_update', handle: 'h2', resumable: true }]);
  assert.deepEqual(parseGeminiServerMessage(JSON.stringify({ toolCallCancellation: { ids: ['c1'] } })), [{ type: 'tool_call_cancellation', ids: ['c1'] }]);
  assert.deepEqual(parseGeminiServerMessage('not json'), []);
  assert.equal(parseGeminiDuration('30s'), 30000);
});

test('tool responses carry id, name and an object response', () => {
  // scheduling is a FunctionResponse field, a sibling of response (per @google/genai types).
  assert.deepEqual(JSON.parse(geminiToolResponseMessage('c1', 'lookup_order', '{"status":"shipped"}', 'WHEN_IDLE')),
    { toolResponse: { functionResponses: [{ id: 'c1', name: 'lookup_order', response: { status: 'shipped' }, scheduling: 'WHEN_IDLE' }] } });
  assert.equal('scheduling' in JSON.parse(geminiToolResponseMessage('c1', 'x', {})).toolResponse.functionResponses[0], false);
  assert.deepEqual(JSON.parse(geminiToolResponseMessage('c2', 'count', 3)).toolResponse.functionResponses[0].response, { result: 3 });
  assert.deepEqual(JSON.parse(geminiToolResponseMessage('c3', 'say', 'plain text')).toolResponse.functionResponses[0].response, { result: 'plain text' });
});

test('voice catalogue parsing tolerates response shapes', () => {
  assert.deepEqual(parseGeminiVoiceCatalog({ voices: [
    { name: 'voices/Puck', displayName: 'Puck', description: 'Upbeat' },
    { voiceName: 'Kore', languageCode: 'en-US' },
    { name: 'voices/Puck' },
    { nothing: true }
  ] }), [
    { value: 'Puck', label: 'Puck', description: 'Upbeat' },
    { value: 'Kore', label: 'Kore', description: 'en-US' }
  ]);
  assert.deepEqual(parseGeminiVoiceCatalog(null), []);
});

// ---- Browser modules against a scripted Live API -------------------------------------------

type FakeSocket = {
  url: string;
  sent: any[];
  readyState: number;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  onerror?: () => void;
  server: (message: unknown) => void;
  closed?: { code?: number; reason?: string };
};

async function loadBrowserModule(entry: string) {
  const bundle = await build({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{ name: 'browser-boundaries', setup(builder) {
      builder.onResolve({ filter: /(?:tools-registry|audio-manager|benchmark-instrumentation|supabase)$/ }, (args) => ({ path: args.path, namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: [
        'export const getToolSchemas=()=>[{type:"function",name:"lookup_order",description:"Find an order",parameters:{type:"object",properties:{id:{type:"string"}}}}];',
        'export const getAudioManager=()=>globalThis.geminiTestAudio;',
        'export const emitBenchmarkEvent=()=>{}; export const emitBenchmarkMilestone=()=>{};',
        'export const supabase={};'
      ].join('\n') }));
    } }]
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
}

function installFakeBrowser() {
  const runtime = globalThis as any;
  const original = { WebSocket: runtime.WebSocket, window: runtime.window, audio: runtime.geminiTestAudio };
  const sockets: FakeSocket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 0; sent: any[] = []; url: string;
    onopen?: () => void; onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number; reason: string }) => void; onerror?: () => void;
    closed?: { code?: number; reason?: string };
    constructor(url: string) {
      this.url = url; sockets.push(this as unknown as FakeSocket);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(payload: string) { this.sent.push(JSON.parse(payload)); }
    close(code?: number, reason?: string) {
      if (this.readyState === 3) return;
      this.readyState = 3; this.closed = { code, reason };
      queueMicrotask(() => this.onclose?.({ code: code ?? 1005, reason: reason ?? '' }));
    }
    server(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }
  runtime.WebSocket = Socket;
  runtime.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  const audio = { captured: null as null | ((data: Int16Array) => void), isReady: () => true, initialize: async () => {}, startCapture: async (cb: (data: Int16Array) => void) => { audio.captured = cb; }, stopCapture: () => { audio.captured = null; }, getWaveformData: () => null, getVolume: () => 0, getOutputVolume: () => 0 };
  runtime.geminiTestAudio = audio;
  return {
    sockets, audio,
    restore() { runtime.WebSocket = original.WebSocket; runtime.window = original.window; runtime.geminiTestAudio = original.audio; }
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('GeminiLiveAdapter: setup, transcripts, async tools, interaction status, barge-in and resumption', async () => {
  const browser = installFakeBrowser();
  try {
    const { GeminiLiveAdapter } = await loadBrowserModule('src/lib/voice-adapters/gemini-live-adapter.ts');
    let tokenCalls = 0;
    const setup = buildGeminiLiveLockedSetup({ instructions: 'Help', voice: 'Kore', providerConfig: { thinking_level: 'LOW' } });
    const adapter = new GeminiLiveAdapter(
      { model: 'gemini-4-live', voice: 'Kore', instructions: 'Help', temperature: 0.7, max_response_output_tokens: 1024, voice_provider: 'gemini_live', voice_provider_config: { thinking_level: 'LOW' } },
      { getToken: async () => ({ token: `auth_tokens/t${++tokenCalls}`, ws_url: `wss://gemini.test/ws?access_token=t${tokenCalls}`, expires_at: null, model: 'gemini-4-live', setup, thinking_level: 'LOW', proactive_video: false }) }
    );
    const events: any[] = [];
    for (const type of ['connected', 'speech.started', 'speech.stopped', 'transcript.delta', 'transcript.done', 'response.created', 'audio.delta', 'audio.done', 'response.done', 'function_call', 'interruption', 'agent_state', 'error', 'disconnected']) {
      adapter.on(type, (event: any) => events.push({ type, ...event }));
    }

    const connecting = adapter.connect();
    await flush();
    const first = browser.sockets[0];
    assert.equal(first.url, 'wss://gemini.test/ws?access_token=t1');
    assert.equal(first.sent[0].setup.model, 'models/gemini-4-live');
    assert.equal(first.sent[0].setup.tools[0].functionDeclarations[0].behavior, 'NON_BLOCKING');
    assert.deepEqual(first.sent[0].setup.sessionResumption, {});
    first.server({ setupComplete: {} });
    await connecting;
    assert.ok(adapter.isConnected());
    assert.ok(events.some((event) => event.type === 'connected'));

    await adapter.startCapture();
    browser.audio.captured!(new Int16Array([1, -1, 2, -2]));
    assert.equal(first.sent.at(-1).realtimeInput.audio.mimeType, 'audio/pcm;rate=24000');

    first.server({ serverContent: { inputTranscription: { text: 'Where is ' } } });
    first.server({ serverContent: { inputTranscription: { text: 'order 7?' } } });
    first.server({ toolCall: { functionCalls: [{ id: 'call-1', name: 'lookup_order', args: { id: '7' } }] } });
    first.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] }, outputTranscription: { text: 'Let me check.' }, turnComplete: true, interactionStatus: 'IN_PROGRESS' } });

    const userDone = events.find((event) => event.type === 'transcript.done' && event.role === 'user');
    assert.equal(userDone.transcript, 'Where is order 7?');
    const call = events.find((event) => event.type === 'function_call').call;
    assert.deepEqual(JSON.parse(call.arguments), { id: '7' });
    assert.ok(events.some((event) => event.type === 'audio.delta' && event.delta === 'AAAA'));
    assert.equal(events.filter((event) => event.type === 'response.done').length, 0, 'IN_PROGRESS keeps the response open');

    adapter.sendFunctionCallOutput(call.id, { status: 'shipped' });
    // Gemini 4 Live rejects FunctionResponse.scheduling (verified against the live API).
    assert.deepEqual(first.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'call-1', name: 'lookup_order', response: { status: 'shipped' } }] } });
    adapter.sendFunctionCallOutput(call.id, { status: 'again' });
    assert.equal(first.sent.at(-1).toolResponse.functionResponses[0].response.status, 'shipped', 'each call is answered once');

    first.server({ serverContent: { outputTranscription: { text: ' It shipped.' } } });
    // The real wire shape: usage arrives together with turnComplete and IDLE.
    first.server({
      serverContent: { turnComplete: true, interactionStatus: 'IDLE' },
      usageMetadata: { promptTokenCount: 30, responseTokenCount: 12, totalTokenCount: 50, thoughtsTokenCount: 8, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 20 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 12 }] }
    });
    const done = events.filter((event) => event.type === 'response.done');
    assert.equal(done.length, 1);
    // The earlier tool turn had no usage message; the closing turn's usage lands on this response.
    assert.deepEqual(done[0].response.usage, {
      input_tokens: 30, output_tokens: 20, total_tokens: 50,
      input_token_details: { text_tokens: 10, audio_tokens: 20, image_tokens: 0 },
      output_token_details: { text_tokens: 8, audio_tokens: 12, reasoning_tokens: 8 }
    });
    const assistantDone = events.filter((event) => event.type === 'transcript.done' && event.role === 'assistant').map((event) => event.transcript);
    assert.deepEqual(assistantDone, ['Let me check.', 'It shipped.']);

    // Barge-in: audio after `interrupted` is dropped for the rest of that turn.
    first.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BBBB' } }] } } });
    first.server({ serverContent: { interrupted: true } });
    first.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'CCCC' } }] } } });
    assert.ok(events.some((event) => event.type === 'interruption'));
    assert.ok(!events.some((event) => event.type === 'audio.delta' && event.delta === 'CCCC'));
    first.server({ serverContent: { turnComplete: true } });

    // Mid-session context goes through contextUpdate, never as a spoken user turn.
    adapter.sendSystemMessage('Caller is a VIP.');
    assert.match(first.sent.at(-1).contextUpdate.systemInstruction.parts[0].text, /Help[\s\S]*Caller is a VIP\./);

    // goAway: a fresh token and socket, resuming with the latest handle.
    first.server({ sessionResumptionUpdate: { newHandle: 'handle-9', resumable: true } });
    first.server({ goAway: { timeLeft: '5s' } });
    await flush(); await flush();
    const second = browser.sockets[1];
    assert.equal(tokenCalls, 2);
    assert.deepEqual(second.sent[0].setup.sessionResumption, { handle: 'handle-9' });
    second.server({ setupComplete: {} });
    await flush();
    assert.equal(events.filter((event) => event.type === 'connected').length, 1, 'resumption is transparent');
    assert.ok(!events.some((event) => event.type === 'disconnected'));
    browser.audio.captured!(new Int16Array([5, 6]));
    assert.ok(second.sent.at(-1).realtimeInput.audio, 'mic keeps flowing to the resumed session');

    adapter.stopCapture();
    assert.deepEqual(second.sent.at(-1), { realtimeInput: { audioStreamEnd: true } });
    adapter.disconnect();
    assert.equal(second.closed?.code, 1000);
    assert.ok(events.some((event) => event.type === 'disconnected' && event.reason === 'user'));
  } finally {
    browser.restore();
  }
});

test('GeminiLiveAdapter surfaces a rejected setup as a connect error', async () => {
  const browser = installFakeBrowser();
  try {
    const { GeminiLiveAdapter } = await loadBrowserModule('src/lib/voice-adapters/gemini-live-adapter.ts');
    const adapter = new GeminiLiveAdapter(
      { model: 'gemini-4-live', voice: 'Puck', instructions: '', temperature: 0.7, max_response_output_tokens: 1024 },
      { getToken: async () => ({ token: 't', ws_url: 'wss://gemini.test/ws', expires_at: null, model: 'gemini-4-live', setup: { model: 'models/gemini-4-live' } }) }
    );
    const connecting = adapter.connect();
    await flush();
    browser.sockets[0].close(1007, 'Invalid voice');
    await assert.rejects(connecting, /rejected the session setup: Invalid voice/);
  } finally {
    browser.restore();
  }
});

test('GeminiTranslationStream: 100 ms chunks, live captions, finals, floor handover and fatal close', async () => {
  const browser = installFakeBrowser();
  try {
    const { GeminiTranslationStream } = await loadBrowserModule('src/lib/gemini-translation-client.ts');
    const setup = buildGeminiTranslateSetup({ targetLanguage: 'hi', voice: 'Puck' });
    const states: string[] = [];
    const messages: any[] = [];
    const stream = new GeminiTranslationStream(
      async () => ({ token: 't', ws_url: 'wss://gemini.test/translate', expires_at: null, model: 'gemini-4-live-translate', setup }),
      { onState: (state: string) => states.push(state), onMessage: (message: any) => messages.push(message) }
    );
    const connecting = stream.connect();
    await connecting;
    await flush();
    const socket = browser.sockets[0];
    assert.equal(socket.sent[0].setup.generationConfig.translationConfig.targetLanguageCode, 'hi');
    assert.equal('sessionResumption' in socket.sent[0].setup, false);
    stream.pushPcm(new Int16Array(800)); // queued while connecting
    socket.server({ setupComplete: {} });
    assert.equal(stream.state, 'live');
    stream.pushPcm(new Int16Array(800));
    const audio = socket.sent.filter((message) => message.realtimeInput?.audio);
    assert.equal(audio.length, 1, '1,600 samples = one 100 ms chunk at 16 kHz');
    assert.equal(audio[0].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');

    socket.server({ serverContent: { inputTranscription: { text: 'How are ' } } });
    socket.server({ serverContent: { inputTranscription: { text: 'you?' }, outputTranscription: { text: 'आप कैसे' } } });
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] }, outputTranscription: { text: ' हैं?' } } });
    socket.server({ serverContent: { turnComplete: true } });
    assert.deepEqual(messages.filter((message) => message.message_type !== 'audio').map((message) => [message.message_type, message.text]), [
      ['partial_transcript', 'How are'],
      ['partial_transcript', 'How are you?'],
      ['partial_translation', 'आप कैसे'],
      ['partial_translation', 'आप कैसे हैं?'],
      ['final_transcript', 'How are you?'],
      ['translation', 'आप कैसे हैं?']
    ]);
    assert.deepEqual(messages.find((message) => message.message_type === 'audio'), { message_type: 'audio', data: 'AAAA', sample_rate: 24000 });

    stream.pushPcm(new Int16Array(100));
    stream.flushWithSilence();
    assert.deepEqual(socket.sent.at(-1), { realtimeInput: { audioStreamEnd: true } });
    assert.equal(socket.sent.at(-2).realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');

    socket.onclose?.({ code: 1008, reason: 'API key not valid' });
    assert.equal(stream.state, 'error');
    assert.equal(stream.fatal, true);
    assert.deepEqual(states.slice(0, 2), ['connecting', 'live']);
  } finally {
    browser.restore();
  }
});

test('GeminiLiveAdapter: a synchronous cancel on the user transcript drops the native answer, and the next turn plays', async () => {
  const browser = installFakeBrowser();
  try {
    const { GeminiLiveAdapter } = await loadBrowserModule('src/lib/voice-adapters/gemini-live-adapter.ts');
    const adapter = new GeminiLiveAdapter(
      { model: 'gemini-4-live', voice: 'Puck', instructions: 'Help', temperature: 0.7, max_response_output_tokens: 1024, voice_provider_config: { thinking_level: 'LOW' } },
      { getToken: async () => ({ token: 't', ws_url: 'wss://gemini.test/ws', expires_at: null, model: 'gemini-4-live', setup: { model: 'models/gemini-4-live' }, thinking_level: 'LOW' }) }
    );
    const audio: string[] = [];
    const userFinals: string[] = [];
    adapter.on('audio.delta', (event: { delta: string }) => audio.push(event.delta));
    // Like useVoiceAgent's RAG/policy routing: cancel synchronously inside transcript.done.
    adapter.on('transcript.done', (event: { role: string; transcript: string }) => {
      if (event.role !== 'user') return;
      userFinals.push(event.transcript);
      if (event.transcript.includes('refund policy')) adapter.cancelResponse({ suppressState: true });
    });
    const connecting = adapter.connect();
    await flush();
    const socket = browser.sockets[0];
    socket.server({ setupComplete: {} });
    await connecting;

    socket.server({ serverContent: { inputTranscription: { text: 'What is the refund policy?' } } });
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'NATIVE1' } }] } } });
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'NATIVE2' } }] } } });
    assert.deepEqual(userFinals, ['What is the refund policy?']);
    assert.deepEqual(audio, [], 'the cancel applies to the turn that published the transcript');

    // The cancelled turn completes while the interaction is still IN_PROGRESS (async tools):
    // the next model turn must not stay muted.
    socket.server({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
    adapter.sendSystemMessage('Knowledge retrieved: refunds within 30 days.');
    adapter.requestResponse();
    assert.match(socket.sent.at(-1).realtimeInput.text, /latest context/);
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'RAG1' } }] } } });
    assert.deepEqual(audio, ['RAG1']);

    // Speech during an in-progress interaction is finalized at the next model turn.
    socket.server({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
    socket.server({ serverContent: { inputTranscription: { text: 'And for sale items?' } } });
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'NEXT' } }] } } });
    assert.deepEqual(userFinals, ['What is the refund policy?', 'And for sale items?']);
    assert.deepEqual(audio, ['RAG1', 'NEXT']);
    adapter.disconnect();
  } finally {
    browser.restore();
  }
});

test('GeminiLiveAdapter camera: proactive auto-start, frames, mute keeps video, toggle, flip, denial', async () => {
  const browser = installFakeBrowser();
  const runtime = globalThis as any;
  const original = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), document: runtime.document };
  const opened: any[] = [];
  let deny = false;
  const makeStream = (facingMode: string) => {
    const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
    const stream = { facingMode, track, getTracks: () => [track], getVideoTracks: () => [track] };
    opened.push(stream);
    return stream;
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: {
      getUserMedia: async ({ video }: any) => {
        if (deny) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        return makeStream(video.facingMode);
      },
      enumerateDevices: async () => [{ kind: 'videoinput' }, { kind: 'videoinput' }, { kind: 'audioinput' }]
    } }
  });
  runtime.document = { createElement: (tag: string) => tag === 'video'
    ? { muted: false, playsInline: false, srcObject: null, videoWidth: 1280, videoHeight: 720, play: async () => {} }
    : { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,SlBFRw==' } };
  const intervals: Array<() => void> = [];
  runtime.window.setInterval = (fn: () => void) => { intervals.push(fn); return intervals.length; };
  runtime.window.clearInterval = (id: number) => { intervals[id - 1] = () => {}; };
  try {
    const { GeminiLiveAdapter } = await loadBrowserModule('src/lib/voice-adapters/gemini-live-adapter.ts');
    const adapter = new GeminiLiveAdapter(
      { model: 'gemini-4-live', voice: 'Puck', instructions: 'Help', temperature: 0.7, max_response_output_tokens: 1024, voice_provider_config: { proactive_video: true } },
      { getToken: async () => ({ token: 't', ws_url: 'wss://gemini.test/ws', expires_at: null, model: 'gemini-4-live', setup: { model: 'models/gemini-4-live' }, thinking_level: 'MINIMAL', proactive_video: true }) }
    );
    const states: any[] = [];
    const unsubscribe = adapter.subscribeCamera((state: any) => states.push(state));
    assert.equal(states[0].status, 'off');
    assert.equal(states[0].proactive, true);
    assert.equal(states[0].documentMode, false, 'standard-quality agents keep the mirrored selfie view');
    const connecting = adapter.connect();
    await flush();
    const socket = browser.sockets[0];
    socket.server({ setupComplete: {} });
    await connecting;

    await adapter.startCapture();
    await flush(); await flush();
    let camera = adapter.getCameraState();
    assert.equal(camera.status, 'live', 'a proactive-video agent opens the camera with the call');
    assert.equal(camera.facingMode, 'user');
    assert.equal(camera.canSwitch, true);
    assert.ok(states.some((state) => state.status === 'starting'));

    intervals.at(-1)!();
    intervals.at(-1)!();
    assert.equal(socket.sent.filter((message: any) => message.realtimeInput?.video).length, 2);
    assert.deepEqual(socket.sent.at(-1), { realtimeInput: { video: { data: 'SlBFRw==', mimeType: 'image/jpeg' } } });
    assert.equal(adapter.getCameraState().framesSent, 2);
    assert.ok(adapter.getCameraState().lastFrameAt);

    adapter.stopCapture();
    assert.equal(adapter.getCameraState().status, 'live', 'muting the mic does not blank the camera');

    await adapter.switchCamera();
    await flush(); await flush();
    assert.equal(opened[0].track.stopped, true);
    assert.equal(adapter.getCameraState().facingMode, 'environment');
    assert.equal(opened.at(-1).facingMode, 'environment');
    assert.equal(adapter.getCameraState().status, 'live');

    await adapter.setCameraEnabled(false);
    assert.equal(adapter.getCameraState().status, 'off');
    assert.equal(adapter.getCameraState().stream, null);
    assert.equal(opened.at(-1).track.stopped, true);
    await adapter.startCapture();
    assert.equal(adapter.getCameraState().status, 'off', 'an explicit camera-off survives unmuting');

    deny = true;
    await adapter.setCameraEnabled(true);
    assert.equal(adapter.getCameraState().status, 'error');
    assert.match(adapter.getCameraState().error, /permission was denied/);

    deny = false;
    await adapter.setCameraEnabled(true);
    assert.equal(adapter.getCameraState().status, 'live');
    adapter.disconnect();
    assert.equal(adapter.getCameraState().status, 'off');
    assert.equal(adapter.getCameraState().framesSent, 0);
    assert.equal(opened.at(-1).track.stopped, true);
    unsubscribe();
  } finally {
    if (original.navigator) Object.defineProperty(globalThis, 'navigator', original.navigator);
    runtime.document = original.document;
    browser.restore();
  }
});

test('Gemini usage is split by modality and priced per token type', () => {
  // A real usageMetadata message from gemini-4-live (LOW thinking, one spoken reply).
  const real = normalizeGeminiUsage({ promptTokenCount: 69, responseTokenCount: 77, totalTokenCount: 187, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 44 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 77 }], thoughtsTokenCount: 41 });
  assert.deepEqual(real, {
    input_tokens: 69, output_tokens: 118, total_tokens: 187,
    input_token_details: { text_tokens: 69, audio_tokens: 0, image_tokens: 0 },
    output_token_details: { text_tokens: 41, audio_tokens: 77, reasoning_tokens: 41 }
  });
  const p = GEMINI_LIVE_PRICING;
  const expected = (69 * p.textInputPer1M + 41 * p.textOutputPer1M + 77 * p.audioOutputPer1M) / 1e6;
  assert.ok(Math.abs(estimateGeminiLiveCost(real)! - expected) < 1e-12);

  // Camera frames bill at the image rate; audio in at the audio rate; tool-use prompt as text.
  const withCamera = normalizeGeminiUsage({ promptTokenCount: 1300, toolUsePromptTokenCount: 50, responseTokenCount: 200, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1000 }, { modality: 'IMAGE', tokenCount: 258 }, { modality: 'TEXT', tokenCount: 42 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 200 }] })!;
  assert.deepEqual(withCamera.input_token_details, { text_tokens: 92, audio_tokens: 1000, image_tokens: 258 });
  assert.equal(withCamera.input_tokens, 1350);
  const summed = addGeminiUsage(real, withCamera)!;
  assert.equal(summed.output_token_details.audio_tokens, 277);
  assert.equal(normalizeGeminiUsage({}), null);
  // A split-less record is priced conservatively as audio.
  assert.equal(estimateGeminiLiveCost({ input_tokens: 1_000_000, output_tokens: 1_000_000 }), p.audioInputPer1M + p.audioOutputPer1M);

  // End to end into the conversation receipt.
  const receipts: any[][] = [];
  const builder = new VoiceReceiptBuilder(() => ({ policyMode: 'rag', voiceModel: 'gemini_live', checkpoint: null }), (list) => receipts.push(list));
  builder.userTurn('Hi there');
  builder.responseUsage(withCamera as any);
  builder.responseUsage(real as any);
  const latest = receipts.at(-1)!.at(-1);
  assert.equal(latest.voiceUsage.inputImageTokens, 258);
  assert.equal(latest.voiceUsage.inputAudioTokens, 1000);
  assert.equal(latest.voiceUsage.outputAudioTokens, 277);
  const cost = voiceReceiptCost(latest);
  assert.ok(Math.abs(cost.total - (estimateGeminiLiveCost(withCamera)! + estimateGeminiLiveCost(real)!)) < 1e-12);
  assert.ok(cost.total > 0);
  assert.equal(cost.estimated, true);
});

test('ID verification: high video quality, tool schema Gemini accepts, and redaction of personal data', async () => {
  const high = buildGeminiLiveLockedSetup({ instructions: 'Verify IDs', providerConfig: { thinking_level: 'LOW', proactive_video: true, video_quality: 'high' } }) as any;
  assert.equal(high.generationConfig.mediaResolution, 'MEDIA_RESOLUTION_HIGH');
  const standard = buildGeminiLiveLockedSetup({ instructions: 'x', providerConfig: { proactive_video: true } }) as any;
  assert.equal('mediaResolution' in standard.generationConfig, false, 'other agents keep default detail (fewer image tokens)');
  assert.equal(normalizeGeminiVideoQuality('high'), 'high');
  assert.equal(normalizeGeminiVideoQuality('ultra'), 'standard');
  assert.equal(GEMINI_VIDEO_CAPTURE.high.maxWidth, 1280);
  assert.equal(GEMINI_VIDEO_CAPTURE.standard.maxWidth, 640);
  // The token's field mask must cover the new generationConfig field so it is locked too.
  assert.ok(geminiSetupFieldMask(high).includes('generationConfig.mediaResolution'));

  const [declaration] = buildGeminiFunctionDeclarations([{ name: ID_VERIFICATION_TOOL_NAME, description: 'x', parameters: ID_VERIFICATION_TOOL_PARAMETERS }], 'LOW');
  assert.equal(declaration.name, 'verify_drivers_license');
  assert.equal(declaration.behavior, 'NON_BLOCKING');
  // Regression: a genuine card has no flags. The app's normalizer drops empty arrays, so
  // visual_flags must not be required or every clean card is rejected before the lookup.
  const { normalizeMCPArguments } = await import('../src/lib/mcp-normalizer.ts');
  const clean = normalizeMCPArguments(ID_VERIFICATION_TOOL_NAME, ID_VERIFICATION_TOOL_PARAMETERS as any, {
    license_number: 'D4829156', issuing_state: 'CA', first_name: 'Marisol', last_name: 'Rivera',
    date_of_birth: '1991-07-22', expiration_date: '2029-03-14', read_confidence: 'high', tilt_check_done: true, visual_flags: []
  }, { redactLogs: true });
  assert.equal(clean.license_number, 'D4829156');
  const flagEnum = (ID_VERIFICATION_TOOL_PARAMETERS.properties.visual_flags.items as any).enum;
  assert.deepEqual([...flagEnum].sort(), Object.keys(ID_VISUAL_FLAGS).sort());

  assert.equal(maskLicenseNumber('D482-9156'), '••••9156');
  assert.equal(maskLicenseNumber(''), '');
  const safe = redactIdVerificationParams({
    license_number: 'D4829156', issuing_state: 'CA', first_name: 'Marisol', last_name: 'Rivera',
    date_of_birth: '1991-07-22', expiration_date: '2029-03-14', document_discriminator: '20210314ZX93',
    read_confidence: 'high', tilt_check_done: true, visual_flags: ['displayed_on_screen']
  });
  assert.deepEqual(safe, {
    license_number: '••••9156', issuing_state: 'CA', first_name: '[redacted]', last_name: '[redacted]',
    date_of_birth: '[redacted]', expiration_date: '[redacted]', document_discriminator: '[redacted]',
    read_confidence: 'high', tilt_check_done: true, visual_flags: ['displayed_on_screen']
  });
  assert.equal(JSON.stringify(safe).includes('Rivera') || JSON.stringify(safe).includes('1991'), false);
});
