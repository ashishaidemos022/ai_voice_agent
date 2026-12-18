import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { LiveVoiceCoordinator } from '../src/lib/live-voice-coordinator.ts';
import { liveVoiceSession } from '../shared/live-voice.ts';
import { gptLiveSession } from '../shared/gpt-live.ts';
import { isGPTLiveModel, normalizeOpenAIVoiceModel, supportsGPTLiveVideo } from '../shared/openai-models.ts';

function coordinator() {
  const sent: string[] = [], spoken: string[] = [], queued: string[] = []; let interrupted = 0;
  const flow = new LiveVoiceCoordinator({ submit: text => sent.push(text), speak: text => spoken.push(text), queued: text => queued.push(text), interrupt: () => interrupted++ });
  return { flow, sent, spoken, queued, interrupts: () => interrupted };
}

test('live speech submits automatically and duplicate transcript events send once', () => {
  const { flow, sent, spoken } = coordinator();
  flow.speechStarted(); flow.transcript('My budget?', 'one'); flow.transcript('My budget?', 'one');
  assert.deepEqual(sent, ['My budget?']);
  flow.sync(true); flow.sync(false, { id: 'answer', content: '$600.' });
  assert.deepEqual(spoken, ['$600.']);
  flow.sync(false, { id: 'answer', content: '$600.' }); assert.equal(spoken.length, 1);
});

test('barge-in suppresses stale speech and serializes new questions behind running tools', () => {
  const { flow, sent, spoken, interrupts } = coordinator();
  flow.speechStarted(); flow.transcript('First question', 'one'); flow.sync(true);
  flow.speechStarted(); flow.transcript('Actually, compare the shoes', 'two');
  assert.deepEqual(sent, ['First question']);
  flow.sync(false, { id: 'old', content: 'Obsolete answer' });
  assert.deepEqual(spoken, []); assert.equal(interrupts(), 2);
  assert.deepEqual(sent, ['First question', 'Actually, compare the shoes']);
  flow.sync(true); flow.sync(false, { id: 'new', content: 'Comparison' });
  assert.deepEqual(spoken, ['Comparison']);
});

test('an answer cannot begin speaking during an unfinished utterance or after disconnect', () => {
  const { flow, sent, spoken } = coordinator();
  flow.speechStarted(); flow.transcript('First', 'one'); flow.sync(true);
  flow.speechStarted(); flow.sync(false, { id: 'old', content: 'stale' });
  assert.deepEqual(spoken, []);
  flow.close(); flow.transcript('late transcription', 'two'); flow.sync(false, { id: 'later', content: 'late answer' });
  assert.deepEqual(sent, ['First']); assert.deepEqual(spoken, []);
});

test('live transport starts with VAD interruption enabled but autonomous answers disabled', () => {
  const session = liveVoiceSession();
  assert.equal(session.audio.input.transcription.model, 'gpt-transcribe');
  assert.equal(session.audio.input.transcription.language, 'en');
  assert.equal(session.audio.input.turn_detection.threshold, 0.75);
  assert.equal(session.audio.input.turn_detection.silence_duration_ms, 700);
  assert.deepEqual(session.include, ['item.input_audio_transcription.logprobs']);
  assert.equal(session.audio.input.turn_detection.create_response, false);
  assert.equal(session.audio.input.turn_detection.interrupt_response, true);
  assert.deepEqual(session.tools, []); assert.equal(session.tool_choice, 'none');
  assert.deepEqual(session.output_modalities, ['audio']);
});

test('GPT-Live uses a dedicated conversation model with Responses delegation', () => {
  const session = gptLiveSession({
    model: 'gpt-live-1',
    instructions: 'Use the workspace policies.',
    conversationInstructions: 'Sound calm and delegate account work.',
    voice: 'meridian',
    backendModel: 'gpt-5.6-sol',
    tools: [{
      type: 'function',
      name: 'lookup_order',
      description: 'Look up an order',
      parameters: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] }
    }]
  });
  assert.equal('type' in session, false, 'WebRTC session creation rejects session.type');
  assert.equal(session.model, 'gpt-live-1');
  assert.equal(session.audio.output.voice, 'meridian');
  assert.match(session.instructions, /Sound calm and delegate account work\./);
  assert.match(session.instructions, /Agent instructions \(authoritative\):\nUse the workspace policies\./);
  assert.match(session.instructions, /lookup_order: Look up an order/);
  assert.equal(session.delegation.type, 'responses');
  assert.equal(session.delegation.responses.model, 'gpt-5.6-sol');
  assert.equal(session.delegation.responses.instructions, 'Use the workspace policies.');
  assert.equal(session.delegation.responses.tools[0].name, 'lookup_order');
  assert.equal(session.delegation.responses.parallel_tool_calls, true);
  assert.equal(gptLiveSession({ voice: 'alloy' }).audio.output.voice, 'quartz');
  assert.equal('speech_eagerness' in session, false, 'gpt-live-1 has no speech_eagerness');
  assert.doesNotMatch(session.instructions, /share their camera/);
});

test('GPT-Live 1.2 is the default and adds speech eagerness, video guidance and new voices', () => {
  const session = gptLiveSession({ voice: 'aabha', speechEagerness: 'LOW' });
  assert.equal(session.model, 'gpt-live-1.2');
  assert.equal(session.speech_eagerness, 'low');
  assert.equal(session.audio.output.voice, 'aabha');
  assert.match(session.instructions, /share their camera or their screen/);
  assert.equal('speech_eagerness' in gptLiveSession({ model: 'gpt-live-1.2', speechEagerness: 'turbo' }), false);
  assert.equal(gptLiveSession({ model: 'gpt-live-1', voice: 'aabha', speechEagerness: 'high' }).audio.output.voice, 'quartz');
  assert.equal('speech_eagerness' in gptLiveSession({ model: 'gpt-live-1', speechEagerness: 'high' }), false);
  assert.equal(gptLiveSession({ backendModel: 'gpt-6.3-astra' }).delegation.responses.model, 'gpt-6.3-astra');
});

test('stored GPT-Live versions are kept; only 1.2 negotiates video', () => {
  assert.equal(isGPTLiveModel('gpt-live-1'), true);
  assert.equal(isGPTLiveModel('GPT-Live-1.2'), true);
  assert.equal(isGPTLiveModel('gpt-live-1.1'), false);
  assert.equal(normalizeOpenAIVoiceModel('gpt-live-1'), 'gpt-live-1');
  assert.equal(normalizeOpenAIVoiceModel('gpt-live-1.2'), 'gpt-live-1.2');
  assert.equal(normalizeOpenAIVoiceModel('gpt-realtime'), 'gpt-realtime-2.1');
  assert.equal(supportsGPTLiveVideo('gpt-live-1.2'), true);
  assert.equal(supportsGPTLiveVideo('gpt-live-1'), false);
  assert.equal(supportsGPTLiveVideo('gpt-realtime-2.1'), false);
});

test('GPT-Live RAG and trained-checkpoint tools survive MCP registry refreshes', async () => {
  const runtime = globalThis as any;
  const previousSupabase = runtime.toolRegistryTestSupabase;
  const previousFetch = globalThis.fetch;
  runtime.toolRegistryTestSupabase = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async insert() { return { error: null }; },
        then(resolve: (value: any) => void) {
          resolve({ data: [], error: null });
        }
      };
    },
    functions: { invoke: async () => ({ data: {}, error: null }) },
    auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) }
  };
  globalThis.fetch = async () => Response.json({
    model: 'thinkingmachines/Inkling-Small',
    choices: [{ message: { content: 'Wren opens at 11:30 a.m.' } }],
    usage: { prompt_tokens: 100, completion_tokens: 25 },
    viaana: { latency_ms: 123 }
  });

  try {
    const built = await build({
      entryPoints: ['src/lib/tools-registry.ts'],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
      plugins: [{
        name: 'tool-registry-boundaries',
        setup(builder) {
          builder.onResolve(
            { filter: /^\.\/(supabase|mcp-api-client|mcp-normalizer|n8n-service|tool-utils|usage-tracker|rag-service)$/ },
            (args) => ({ path: args.path, namespace: 'mock' })
          );
          builder.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => {
            if (args.path === './supabase') return { contents: 'export const supabase = globalThis.toolRegistryTestSupabase;' };
            if (args.path === './mcp-api-client') return { contents: 'export const mcpApiClient = { executeTool: async () => ({ success: true }) };' };
            if (args.path === './mcp-normalizer') return { contents: 'export const normalizeMCPArguments = (_name, _schema, params) => params; export const resolveSchemaDefinition = value => value;' };
            if (args.path === './n8n-service') return { contents: 'export const triggerN8NWebhook = async () => ({});' };
            if (args.path === './tool-utils') return { contents: 'export const buildN8NToolName = value => value; export const normalizeIdentifier = value => value;' };
            if (args.path === './usage-tracker') return { contents: 'export const normalizeUsage = () => null; export const recordUsageEvent = async () => {};' };
            return { contents: 'export const runRagAugmentation = async args => ({ query: args.query, grounded: true });' };
          });
        }
      }]
    });
    const registry = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
    const ragConfig = {
      enabled: true,
      agentConfigId: 'agent_1',
      ragMode: 'guardrail',
      spaceIds: ['space_1']
    };

    registry.registerRagKnowledgeTool(ragConfig);
    registry.registerAdapterCheckpointTool({ enabled: false });
    assert.ok(registry.getToolSchemas().some((tool: any) => tool.name === 'search_knowledge_base'));
    assert.ok(!registry.getToolSchemas().some((tool: any) => tool.name === 'query_trained_checkpoint'));

    await registry.loadMCPTools('agent_1');
    assert.ok(registry.getToolSchemas().some((tool: any) => tool.name === 'search_knowledge_base'));
    assert.ok(!registry.getToolSchemas().some((tool: any) => tool.name === 'query_trained_checkpoint'));
    assert.deepEqual(
      await registry.executeTool('search_knowledge_base', { query: 'refund policy' }, { sessionId: 'session_1' }),
      { query: 'refund policy', grounded: true }
    );
    registry.registerRagKnowledgeTool({ ...ragConfig, enabled: false });
    registry.registerAdapterCheckpointTool({ enabled: true, jobId: 'train-tinker-wren', systemPrompt: 'Use Wren facts.', backend: 'tinker' });
    assert.ok(!registry.getToolSchemas().some((tool: any) => tool.name === 'search_knowledge_base'));
    assert.ok(registry.getToolSchemas().some((tool: any) => tool.name === 'query_trained_checkpoint'));
    const checkpointResult = await registry.executeTool('query_trained_checkpoint', { query: 'When does Wren open?' }, { sessionId: 'session_1' });
    assert.equal(checkpointResult.answer, 'Wren opens at 11:30 a.m.');
    assert.equal(checkpointResult.model, 'thinkingmachines/Inkling-Small');
    assert.equal(checkpointResult.checkpoint, 'train-tinker-wren');
    assert.deepEqual(
      { ...checkpointResult._metrics, latency_ms: 0 },
      {
        latency_ms: 0,
        provider_latency_ms: 123,
        input_tokens: 100,
        output_tokens: 25,
        cost_usd: 0.000094,
        cost_kind: 'estimated'
      }
    );

    registry.registerAdapterCheckpointTool({ enabled: false });
    assert.ok(!registry.getToolSchemas().some((tool: any) => tool.name === 'query_trained_checkpoint'));
  } finally {
    runtime.toolRegistryTestSupabase = previousSupabase;
    globalThis.fetch = previousFetch;
  }
});

test('realtime endpoint isolates routed sessions without changing native session defaults', async () => {
  const runtime = globalThis as any;
  const previous = { Deno: runtime.Deno, db: runtime.liveTestDb, model: runtime.liveTestModel, selections: runtime.liveTestSelections, fetch: globalThis.fetch };
  let handler: (request: Request) => Promise<Response>;
  const requests: any[] = [];
  runtime.Deno = { env: { get: (key: string) => ['OPENAI_BASE_URL','XAI_BASE_URL'].includes(key) ? undefined : 'configured' }, serve: (fn: typeof handler) => { handler = fn; } };
  runtime.liveTestDb = { auth: { getUser: async (token: string) => ({ data: { user: token === 'valid' ? { id: 'auth' } : null } }) }, from(table: string) {
    const filters: Record<string,string> = {};
    return { select() { return this; }, eq(key: string, value: string) { filters[key] = value; return this; }, in() { return this; }, then(resolve: (value: any) => void) {
      if (table === 'va_agent_config_tools') return resolve({ data: runtime.liveTestSelections || [], error: null });
      return resolve({ data: [], error: null });
    }, async maybeSingle() {
      if (table === 'va_users') return { data: { id: 'owner' } };
      if (table === 'va_agent_configs') return { data: filters.id === 'agent' && filters.user_id === 'owner' ? { id: 'agent', model: runtime.liveTestModel, chat_model: 'gpt-5.6-sol', instructions: 'Original native instructions', voice: runtime.liveTestModel === 'gpt-live-1' ? 'meridian' : 'marin', voice_provider: 'openai_realtime', voice_persona_prompt: 'Keep the conversation calm.', turn_detection_enabled: true, rag_enabled: runtime.liveTestModel === 'gpt-live-1', rag_mode: 'guardrail', knowledge_spaces: runtime.liveTestModel === 'gpt-live-1' ? [{ space_id: 'space_1' }] : [] } : null };
      if (table === 'va_chat_sessions') return { data: filters.id === 'owned' && filters.user_id === 'owner' && filters.agent_preset_id === 'agent' ? { id: 'owned', status: 'active', metadata: { channel: 'routed_voice' } } : null };
      throw new Error(`Unexpected table ${table}`);
    } };
  } };
  globalThis.fetch = async (url, init) => {
    if (`${url}`.endsWith('/live/sessions')) {
      const payload = JSON.parse(init!.body as string);
      requests.push(payload);
      return new Response(JSON.stringify({ session: { id: 'live_123' }, transport: { type: 'webrtc', sdp: 'live-answer-sdp' } }), { status: 201 });
    }
    requests.push(JSON.parse((init!.body as FormData).get('session') as string));
    return new Response('answer-sdp');
  };
  try {
    const built = await build({ entryPoints: ['supabase/functions/realtime-session/index.ts'], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{ name: 'db', setup(builder) {
      builder.onResolve({ filter: /^npm:/ }, () => ({ path: 'db', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const createClient = () => globalThis.liveTestDb;' }));
    } }] });
    await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
    const request = (query = '', token = 'valid') => handler!(new Request(`https://test.invalid?agent_id=agent${query}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' }, body: 'offer-sdp' }));
    assert.equal((await request('&routed_session_id=owned', 'invalid')).status, 401);
    assert.equal((await request('&routed_session_id=foreign')).status, 403);
    assert.equal((await request('&routed_session_id=owned&benchmark_run_id=run')).status, 400);
    assert.equal(requests.length, 0);
    assert.equal((await request('&routed_session_id=owned')).status, 200);
    assert.deepEqual(requests[0], liveVoiceSession({voice:'marin'}));
    assert.equal((await request()).status, 200);
    assert.equal(requests[1].instructions, 'Original native instructions');
    assert.equal(requests[1].audio.output.voice, 'marin');
    assert.equal(requests[1].audio.input.turn_detection.create_response, undefined);
    const jsonRealtimeResponse = await handler!(new Request('https://test.invalid?agent_id=agent', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transport: 'webrtc', sdp: 'json-realtime-offer-sdp' })
    }));
    assert.equal(jsonRealtimeResponse.status, 200);
    assert.equal(requests[2].instructions, 'Original native instructions');
    runtime.liveTestModel = 'gpt-live-1';
    runtime.liveTestSelections = [{ tool_name: 'web_search', tool_source: 'client', user_id: 'owner' }];
    const liveResponse = await handler!(new Request('https://test.invalid?agent_id=agent&model_policy=adapter&adapter_id=train-tinker-wren', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transport: 'webrtc', sdp: 'live-offer-sdp' })
    }));
    assert.equal(liveResponse.status, 201);
    assert.equal(requests[3].transport.sdp, 'live-offer-sdp');
    assert.equal(requests[3].session.model, 'gpt-live-1');
    assert.equal(requests[3].session.audio.output.voice, 'meridian');
    assert.equal(requests[3].session.delegation.responses.model, 'gpt-5.6-sol');
    assert.deepEqual(
      requests[3].session.delegation.responses.tools.map((tool: any) => tool.name).sort(),
      ['query_trained_checkpoint', 'web_search']
    );
    assert.match(requests[3].session.instructions, /Agent instructions \(authoritative\):\nOriginal native instructions/);
    assert.match(requests[3].session.instructions, /get_current_time|web_search/);
    assert.doesNotMatch(requests[3].session.delegation.responses.instructions, /search_knowledge_base/);
    assert.match(requests[3].session.delegation.responses.instructions, /every substantive user request, call query_trained_checkpoint/);
    const ragResponse = await handler!(new Request('https://test.invalid?agent_id=agent&model_policy=rag', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transport: 'webrtc', sdp: 'rag-live-offer-sdp' })
    }));
    assert.equal(ragResponse.status, 201);
    assert.deepEqual(
      requests[4].session.delegation.responses.tools.map((tool: any) => tool.name).sort(),
      ['search_knowledge_base', 'web_search']
    );
    assert.match(requests[4].session.delegation.responses.instructions, /search_knowledge_base/);
    assert.doesNotMatch(requests[4].session.delegation.responses.instructions, /query_trained_checkpoint/);
  } finally { runtime.Deno = previous.Deno; runtime.liveTestDb = previous.db; runtime.liveTestModel = previous.model; runtime.liveTestSelections = previous.selections; globalThis.fetch = previous.fetch; }
});

test('WebRTC speech clears buffered audio and suppresses responses interrupted before creation', async () => {
  const built = await build({ entryPoints: ['src/lib/realtime-client.ts'], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{ name: 'browser-boundaries', setup(builder) {
    builder.onResolve({ filter: /(?:tools-registry|audio-manager|benchmark-instrumentation|benchmark-audio-store)$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const getToolSchemas=()=>[]; export const getAudioManager=()=>({}); export const beginBenchmarkTurn=()=>{}; export const emitBenchmarkEvent=()=>{}; export const emitBenchmarkMilestone=()=>{}; export const getBenchmarkTrace=()=>null; export const recordBenchmarkWaveform=()=>{}; export const saveBenchmarkOutputAudio=async()=>{};' }));
  } }] });
  const { RealtimeAPIClient } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
  const previousWindow = (globalThis as any).window;
  (globalThis as any).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  };
  const sent: any[] = [];
  const client = new RealtimeAPIClient({ model: 'test', instructions: 'native', voice: 'marin' }, { routedVoice: true, webrtc: { sessionUrl: 'https://test.invalid' } });
  client.dataChannel = { readyState: 'open', send: (text: string) => sent.push(JSON.parse(text)) };
  client.remoteAudio = { muted: false };
  client.sendSessionUpdate();
  assert.deepEqual(sent[0].session, liveVoiceSession({voice:'marin'}));
  client.interruptSpeech();
  assert.equal(sent.length, 1, 'no clear/cancel is sent for an empty output buffer');
  client.speakAnswer('First answer');
  assert.equal(sent.at(-1).response.conversation, 'none');
  assert.equal(client.remoteAudio.muted, false);
  client.interruptSpeech();
  assert.equal(client.remoteAudio.muted, true);
  client.handleServerMessage({ type: 'response.created', response: { id: 'old' } });
  assert.ok(sent.some(event => event.type === 'response.cancel'));
  client.speakAnswer('New answer');
  assert.equal(sent.filter(event => event.type === 'response.create').length, 1, 'waits for old generation to finish');
  client.handleServerMessage({ type: 'response.done', response: { id: 'old', status: 'cancelled' } });
  assert.equal(sent.filter(event => event.type === 'response.create').length, 2);
  assert.equal(client.remoteAudio.muted, false);
  client.handleServerMessage({ type: 'response.created', response: { id: 'new' } });
  client.handleServerMessage({ type: 'output_audio_buffer.started' });
  client.handleServerMessage({ type: 'response.done', response: { id: 'new' } });
  const before = sent.length;
  client.interruptSpeech();
  assert.equal(sent[before].type, 'output_audio_buffer.clear');
  assert.equal(client.remoteAudio.muted, true);
  const xaiSent: any[] = [];
  const xai = new RealtimeAPIClient({ model: 'grok-voice-latest', voice: 'Rex' }, { routedVoice: true, provider: 'xai' });
  xai.dataChannel = { readyState: 'open', send: (text: string) => xaiSent.push(JSON.parse(text)) };
  xai.sendSessionUpdate(); xai.speakAnswer('Saved size is US 10 wide.');
  assert.equal(xaiSent[0].session.voice, 'rex');
  assert.equal(xaiSent[0].session.turn_detection, null);
  assert.equal(xaiSent[1].item.type, 'force_message');
  assert.equal(xaiSent[1].item.interruptible, true);
  assert.ok(!xaiSent.some(event => event.type === 'response.create'));
  const liveEvents: any[] = [];
  const liveCommands: any[] = [];
  const live = new RealtimeAPIClient({ model: 'gpt-live-1', instructions: 'native', voice: 'quartz' }, { webrtc: { sessionUrl: 'https://test.invalid' } });
  for (const eventType of ['connected', 'session.updated', 'transcript.delta', 'transcript.done', 'usage.reported', 'function_call'] as const) {
    live.on(eventType, (event: any) => liveEvents.push(event));
  }
  live.dataChannel = { readyState: 'open', send: (text: string) => liveCommands.push(JSON.parse(text)), close: () => {} };
  live.handleServerMessage({ type: 'session.started', session: { id: 'live_123' } });
  assert.equal(live.isConnected(), true);
  live.handleServerMessage({ type: 'session.input_transcript.delta', delta: 'Hello', start_ms: 0, end_ms: 200 });
  live.handleServerMessage({ type: 'session.output_transcript.delta', delta: 'Hi there', start_ms: 150, end_ms: 400 });
  live.flushLiveTranscript('user');
  live.flushLiveTranscript('assistant');
  live.handleServerMessage({ type: 'session.usage.updated', usage: { seconds: 12 } });
  assert.ok(liveEvents.some((event) => event.type === 'session.updated'));
  assert.ok(liveEvents.some((event) => event.type === 'transcript.done' && event.role === 'user' && event.transcript === 'Hello'));
  assert.ok(liveEvents.some((event) => event.type === 'transcript.done' && event.role === 'assistant' && event.transcript === 'Hi there'));
  assert.ok(liveEvents.some((event) => event.type === 'usage.reported' && event.usage.voice_duration_seconds === 12));
  live.handleServerMessage({ type: 'response.event', delegation_id: 'delegation_1', event: { type: 'response.created', response: { id: 'response_1' } } });
  live.handleServerMessage({ type: 'response.event', delegation_id: 'delegation_1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name: 'lookup_one', arguments: '{"id":1}' } } });
  live.handleServerMessage({ type: 'response.event', delegation_id: 'delegation_1', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_2', name: 'lookup_two', arguments: '{"id":2}' } } });
  live.handleServerMessage({ type: 'response.event', delegation_id: 'delegation_1', event: { type: 'response.completed', response: { id: 'response_1', output: [] } } });
  assert.equal(liveEvents.filter((event) => event.type === 'function_call').length, 2);
  live.sendFunctionCallOutput('call_1', { ok: 1 });
  assert.equal(liveCommands.filter((event) => event.type === 'response.create').length, 0);
  live.sendFunctionCallOutput('call_2', { ok: 2 });
  assert.equal(liveCommands.filter((event) => event.type === 'response.item.create').length, 2);
  assert.equal(liveCommands.filter((event) => event.type === 'response.create').length, 1);
  live.disconnect();
  assert.equal(liveCommands.at(-1).type, 'session.close');
  live.forceDisconnect();
  (globalThis as any).window = previousWindow;
});
