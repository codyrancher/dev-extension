import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ACP_PROTOCOL_VERSION,
  AgyAcpAdapter,
  agyPresenceLockPath,
  buildAcpPromptBlocks,
  buildRolloverContext,
  isInlineMediaLimitError,
  resolveAgyModel,
  waitForPresenceLockRelease,
} from '../seed/agent/agy-acp-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';

/**
 * In-memory mock ACP stdio server with injectable JSON-RPC handlers.
 */
function createMockAcpServer(handlers = {}) {
  const proc = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  proc.stdin = stdin;
  proc.stdout = stdout;
  proc.stderr = stderr;
  proc.pid = 42424;

  const received = [];
  const signals = [];
  let buf = '';
  let exited = false;

  const send = (obj) => {
    if (!stdout.destroyed) {
      stdout.write(`${ JSON.stringify(obj) }\n`);
    }
  };

  const exit = (code = 0, signal = null) => {
    if (exited) {
      return;
    }
    exited = true;
    stdout.end();
    stderr.end();
    proc.emit('exit', code, signal);
    proc.emit('close', code, signal);
  };

  proc.kill = (sig = 'SIGTERM') => {
    signals.push(sig);
    if (handlers.onKill) {
      handlers.onKill(sig, { exit, send });
    } else {
      exit(0, sig);
    }
  };

  stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx = buf.indexOf('\n');

    while (idx !== -1) {
      const line = buf.slice(0, idx).trim();

      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);

        received.push(msg);
        handleMessage(msg);
      }
      idx = buf.indexOf('\n');
    }
  });

  stdin.on('end', () => {
    if (handlers.onStdinEnd) {
      handlers.onStdinEnd({ exit, send });
    } else if (!handlers.ignoreStdinEnd) {
      setTimeout(() => exit(0, null), 10);
    }
  });

  const handleMessage = (msg) => {
    // Client response to a server->client request
    if (msg.id !== undefined && msg.method === undefined) {
      if (handlers.onClientResponse) {
        handlers.onClientResponse(msg, { send, exit });
      }

      return;
    }
    const { id, method, params } = msg;

    if (handlers[method]) {
      handlers[method]({ id, method, params }, { send, exit });

      return;
    }

    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result:  {
          protocolVersion:   ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession:         true,
            sessionCapabilities: { resume: {}, load: {}, close: {} },
            promptCapabilities:  { image: true, embeddedContext: true },
          },
          agentInfo:   { name: 'Mock ACP Server', version: '1.0.0' },
          authMethods: [{ id: 'oauth-personal', name: 'Google' }],
        },
      });

      return;
    }
    if (method === 'session/new') {
      send({
        jsonrpc: '2.0',
        id,
        result:  {
          sessionId: 'sess-mock-1',
          models:    { currentModelId: 'gemini-2.5-pro' },
          modes:     { currentModeId: 'code' },
        },
      });

      return;
    }
    if (method === 'session/close') {
      send({ jsonrpc: '2.0', id, result: {} });

      return;
    }
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unhandled method: ${ method }` } });
    }
  };

  return {
    proc,
    received,
    signals,
    send,
    exit,
    spawn: () => proc,
  };
}

test('buildAcpPromptBlocks builds text, image, and resource blocks', () => {
  const blocks = buildAcpPromptBlocks('Look at this screenshot', [
    { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    { type: 'resource', uri: 'file:///tmp/a.txt', text: 'hello' },
  ]);

  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0], { type: 'text', text: 'Look at this screenshot' });
  assert.deepEqual(blocks[1], { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
  assert.equal(blocks[2].type, 'resource');
  assert.equal(blocks[2].resource.uri, 'file:///tmp/a.txt');
});

test('AgyAcpAdapter runs full JSON-RPC lifecycle with streaming deltas, tool calls, and clean close', async() => {
  const mock = createMockAcpServer({
    'session/prompt': ({ id, params }, { send }) => {
      assert.equal(params.sessionId, 'sess-mock-1');
      assert.equal(params.prompt[0].text, 'Explain ACP');
      assert.equal(params.prompt[1].type, 'image');

      // Send thought + split NDJSON text chunks + tool call + tool update
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: 'sess-mock-1',
          update:    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } },
        },
      });
      // Write split chunk manually to verify NDJSON buffering
      const chunkLine = `${ JSON.stringify({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: 'sess-mock-1',
          update:    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP is ' } },
        },
      }) }\n`;

      mock.proc.stdout.write(chunkLine.slice(0, 25));
      mock.proc.stdout.write(chunkLine.slice(25));

      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: 'sess-mock-1',
          update:    {
            sessionUpdate: 'tool_call',
            toolCallId:    'tc-1',
            title:         'read_file',
            kind:          'read',
            status:        'in_progress',
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: 'sess-mock-1',
          update:    {
            sessionUpdate: 'tool_call_update',
            toolCallId:    'tc-1',
            status:        'completed',
            rawOutput:     'ok',
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: 'sess-mock-1',
          update:    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'structured.' } },
        },
      });
      send({
        jsonrpc: '2.0',
        id,
        result:  { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } },
      });
    },
  });

  const adapter = new AgyAcpAdapter({
    id:         'conv-1',
    spawn:      mock.spawn,
    isLockHeld: () => false,
  });
  const events = [];

  adapter.on('event', (e) => events.push(e));

  const started = await adapter.startSession();

  assert.equal(started.sessionId, 'sess-mock-1');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.model, 'gemini-2.5-pro');
  assert.equal(adapter.state.mode, 'code');
  assert.equal(adapter.state.dialog, null);

  const turn = await adapter.sendTurn('Explain ACP', [{ data: 'AA==', mimeType: 'image/png' }]);

  assert.equal(turn.queued, false);
  assert.equal(turn.stopReason, 'end_turn');
  assert.equal(turn.text, 'ACP is structured.');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.dialog, null);
  assert.deepEqual(adapter.state.usage, { inputTokens: 10, outputTokens: 5 });

  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_START), true);
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_DELTA && e.channel === 'thought'), true);
  assert.equal(events.find((e) => e.type === ADAPTER_EVENT_TYPES.TOOL_CALL && e.toolCall.toolCallId === 'tc-1').toolCall.textAt, 'ACP is '.length, 'after what it had said');
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TOOL_RESULT && e.toolCall.status === 'completed'), true);
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_END), true);

  const closed = await adapter.close();

  assert.deepEqual(closed, { closed: true, lockReleased: true });
  assert.equal(adapter.state.phase, 'gone');
  assert.equal(mock.received.some((m) => m.method === 'session/close'), true);
});

test('AgyAcpAdapter tracks permission and ask_question requests by requestId with zero phantom dialogs', async() => {
  let promptRpcId = null;
  const clientResponses = [];

  const mock = createMockAcpServer({
    'session/prompt': ({ id }, { send }) => {
      promptRpcId = id;
      // 1. Server sends permission request with id 901
      send({
        jsonrpc: '2.0',
        id:      901,
        method:  'session/request_permission',
        params:  {
          sessionId: 'sess-mock-1',
          toolCall:  { toolCallId: 'tc-rm', title: 'Run shell command', kind: 'execute' },
          options:   [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      });
    },
    onClientResponse: (msg, { send }) => {
      clientResponses.push(msg);
      if (msg.id === 901) {
        // 2. After permission answered, server sends structured ask_question with id 902
        send({
          jsonrpc: '2.0',
          id:      902,
          method:  'session/ask_question',
          params:  {
            sessionId: 'sess-mock-1',
            questions: [{
              question: 'Which cluster?',
              header:   'Cluster',
              options:  [{ label: 'local' }, { label: 'prod' }],
            }],
          },
        });
      } else if (msg.id === 902) {
        // 3. Finish turn
        send({
          jsonrpc: '2.0',
          id:      promptRpcId,
          result:  { stopReason: 'end_turn' },
        });
      }
    },
  });

  const adapter = new AgyAcpAdapter({
    id:         'conv-req',
    spawn:      mock.spawn,
    isLockHeld: () => false,
  });

  await adapter.startSession();
  assert.equal(adapter.state.dialog, null);

  const requestOpened = [];

  adapter.on('event', (ev) => {
    if (ev.type === ADAPTER_EVENT_TYPES.REQUEST_OPEN) {
      requestOpened.push(ev.request);
    }
  });

  const turnPromise = adapter.sendTurn('Deploy app');

  // Wait for permission request to arrive
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(adapter.state.phase, 'permission');
  assert.equal(adapter.state.activeRequests.length, 1);
  assert.equal(adapter.state.dialog?.requestId, '901');
  assert.equal(adapter.state.dialog?.kind, 'permission');

  // Rejecting unknown requestId fails cleanly
  await assert.rejects(() => adapter.respondToRequest('999', 'allow_once'), /No active request/);

  // Answer permission request by exact requestId
  await adapter.respondToRequest('901', 'allow_once');

  // Wait for ask_question to arrive
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(adapter.state.phase, 'question');
  assert.equal(adapter.state.dialog?.requestId, '902');
  assert.equal(adapter.state.dialog?.kind, 'question');

  // Answer structured question by exact requestId
  await adapter.respondToUserInput('902', { 'Which cluster?': 'local' });

  const done = await turnPromise;

  assert.equal(done.stopReason, 'end_turn');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.activeRequests.length, 0);
  assert.equal(adapter.state.dialog, null);
  assert.equal(requestOpened.length, 2);

  assert.deepEqual(clientResponses[0], {
    jsonrpc: '2.0',
    id:      901,
    result:  { outcome: { outcome: 'selected', optionId: 'allow_once' } },
  });
  assert.deepEqual(clientResponses[1], {
    jsonrpc: '2.0',
    id:      902,
    result:  { answers: { 'Which cluster?': 'local' } },
  });

  await adapter.close();
});

test('AgyAcpAdapter queues follow-ups while running and auto-flushes sequentially', async() => {
  const prompts = [];
  let releaseFirst = null;

  const mock = createMockAcpServer({
    'session/prompt': ({ id, params }, { send }) => {
      const text = params.prompt[0].text;

      prompts.push(text);
      if (prompts.length === 1) {
        releaseFirst = () => {
          send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
        };
      } else {
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      }
    },
  });

  const adapter = new AgyAcpAdapter({
    id:         'conv-queue',
    spawn:      mock.spawn,
    isLockHeld: () => false,
  });

  await adapter.startSession();

  const firstPromise = adapter.sendTurn('first turn');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'working');

  const queued = await adapter.sendTurn('second turn');

  assert.equal(queued.queued, true);
  assert.equal(queued.position, 1);
  assert.equal(adapter.state.queuedFollowUps.length, 1);

  releaseFirst();
  await firstPromise;

  // Give microtask queue flush a tick to run second turn
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(prompts, ['first turn', 'second turn']);
  assert.equal(adapter.state.queuedFollowUps.length, 0);
  assert.equal(adapter.state.phase, 'idle');

  await adapter.close();
});

test('AgyAcpAdapter interruptTurn sends session/cancel and unblocks open requests', async() => {
  let promptRpcId = null;
  let sawCancel = false;
  const clientResponses = [];

  const mock = createMockAcpServer({
    'session/prompt': ({ id }, { send }) => {
      promptRpcId = id;
      send({
        jsonrpc: '2.0',
        id:      777,
        method:  'session/request_permission',
        params:  { sessionId: 'sess-mock-1', options: [{ optionId: 'allow', name: 'Allow' }] },
      });
    },
    'session/cancel': (_, { send }) => {
      sawCancel = true;
      send({ jsonrpc: '2.0', id: promptRpcId, result: { stopReason: 'cancelled' } });
    },
    onClientResponse: (msg) => clientResponses.push(msg),
  });

  const adapter = new AgyAcpAdapter({
    id:         'conv-int',
    spawn:      mock.spawn,
    isLockHeld: () => false,
  });

  await adapter.startSession();
  const turnPromise = adapter.sendTurn('long running');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'permission');

  const interrupted = await adapter.interruptTurn();

  assert.deepEqual(interrupted, { interrupted: true });
  const done = await turnPromise;

  assert.equal(sawCancel, true);
  assert.equal(done.stopReason, 'cancelled');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.dialog, null);
  assert.deepEqual(clientResponses[0], {
    jsonrpc: '2.0',
    id:      777,
    result:  { outcome: { outcome: 'cancelled' } },
  });

  await adapter.close();
});

test('AgyAcpAdapter handles session/resume fallback to session/load and crash recovery', async() => {
  const methodsCalled = [];
  const mock = createMockAcpServer({
    'session/resume': ({ id }, { send }) => {
      methodsCalled.push('session/resume');
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'resume unavailable' } });
    },
    'session/load': ({ id, params }, { send }) => {
      methodsCalled.push('session/load');
      assert.equal(params.sessionId, 'existing-uuid');
      send({ jsonrpc: '2.0', id, result: {} });
    },
    'session/prompt': () => {
      // Simulate unexpected crash mid-turn
      setTimeout(() => mock.exit(1, null), 15);
    },
  });

  const adapter = new AgyAcpAdapter({
    id:         'conv-crash',
    sessionId:  'existing-uuid',
    spawn:      mock.spawn,
    isLockHeld: () => false,
  });

  const started = await adapter.startSession();

  assert.equal(started.sessionId, 'existing-uuid');
  assert.deepEqual(methodsCalled, ['session/resume', 'session/load']);

  await assert.rejects(() => adapter.sendTurn('trigger crash'), /ACP process exited/);
  assert.equal(adapter.state.phase, 'gone');
  assert.equal(adapter.state.dialog, null);
  assert.match(adapter.state.error, /ACP process exited/);
});

test('AgyAcpAdapter pause() waits for presence/<id>.lock release before returning', async() => {
  const mock = createMockAcpServer();
  let checks = 0;

  const adapter = new AgyAcpAdapter({
    id:           'conv-lock',
    spawn:        mock.spawn,
    lockPollMs:   15,
    lockTimeoutMs: 1000,
    isLockHeld:   () => {
      checks += 1;

      return checks < 3; // Held for first 2 polls, released on 3rd
    },
  });

  await adapter.startSession();
  const paused = await adapter.pause();

  assert.deepEqual(paused, { paused: true, lockReleased: true });
  assert.equal(checks, 3);
  assert.equal(adapter.paused, true);

  // Also test real filesystem waitForPresenceLockRelease helper
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lock-test-'));

  try {
    const lockPath = agyPresenceLockPath('test-id', { home: tmpDir });

    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, 'locked');
    setTimeout(() => fs.rmSync(lockPath, { force: true }), 40);

    const res = await waitForPresenceLockRelease(lockPath, {
      timeoutMs:  1000,
      pollMs:     15,
      isLockHeld: (p) => fs.existsSync(p),
    });

    assert.equal(res.released, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AgyAcpAdapter live handshake against real agy acp binary (when installed)', async(t) => {
  const agyBin = process.env.AGY_BIN || 'agy';
  const probe = spawnSync(agyBin, ['--version'], { encoding: 'utf8' });

  if (probe.error || probe.status !== 0) {
    t.skip(`agy binary not available in PATH (${ probe.error?.message || `exit ${ probe.status }` })`);

    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acp-live-'));
  const adapter = new AgyAcpAdapter({
    id:            'live-handshake-test',
    bin:           agyBin,
    cwd:           tmpDir,
    rpcTimeoutMs:  15_000,
    lockTimeoutMs: 5_000,
  });

  try {
    const started = await adapter.startSession();

    assert.ok(started.sessionId, 'expected non-empty sessionId from live agy acp');
    assert.equal(adapter.state.phase, 'idle');
    assert.ok(started.capabilities, 'expected agentCapabilities from initialize');

    const closed = await adapter.close();

    assert.equal(closed.closed, true);
    assert.equal(closed.lockReleased, true);
  } finally {
    await adapter.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AgyAcpAdapter automatically rolls over to a fresh session on 24 MB inline media limit error', async() => {
  assert.equal(isInlineMediaLimitError(new Error('*modelapicpa.ModelAwareError')), true);
  assert.equal(isInlineMediaLimitError(new Error('inline media exceeds 25165824 bytes')), true);
  assert.equal(isInlineMediaLimitError(new Error('ordinary network timeout')), false);

  const handoff = buildRolloverContext([
    { role: 'user', text: 'Render drawer-wow' },
    { role: 'assistant', text: 'Rendered drawer-wow-guide.mp4' },
  ]);

  assert.match(handoff, /24 MB inline media limit/);
  assert.match(handoff, /User: Render drawer-wow/);
  assert.match(handoff, /Assistant: Rendered drawer-wow-guide\.mp4/);

  const tmpSessions = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rollover-'));
  let sessionCount = 0;
  let promptCalls = [];

  const mock = createMockAcpServer({
    'session/new': ({ id }, { send }) => {
      sessionCount += 1;
      send({ jsonrpc: '2.0', id, result: { sessionId: `sess-${ sessionCount }` } });
    },
    'session/prompt': ({ id, params }, { send }) => {
      promptCalls.push(params);
      if (params.sessionId === 'sess-1' && promptCalls.length === 2) {
        send({
          jsonrpc: '2.0',
          id,
          error:   { code: -32000, message: 'Error types: *modelapicpa.ModelAwareError (exceeds 25165824 bytes)' },
        });

        return;
      }
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  {
          sessionId: params.sessionId,
          update:    {
            sessionUpdate: 'agent_message_chunk',
            content:       { type: 'text', text: params.sessionId === 'sess-2' ? 'Recovered cleanly!' : 'First reply' },
          },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    },
  });

  try {
    const adapter = new AgyAcpAdapter({
      id:          'conv-rollover',
      sessionsDir: tmpSessions,
      spawn:       mock.spawn,
      isLockHeld:  () => false,
    });
    const starts = [];

    adapter.on('event', (e) => e.type === ADAPTER_EVENT_TYPES.TURN_START && starts.push(e.text));

    await adapter.startSession();
    assert.equal(adapter.state.sessionId, 'sess-1');

    // First turn succeeds normally.
    await adapter.sendTurn('First message');
    assert.equal(adapter.state.turns.at(-1).text, 'First reply');

    // Second turn hits 24 MB inline media limit -> auto rolls over to sess-2 with text handoff & succeeds!
    const res = await adapter.sendTurn('Continue drawer animation');

    assert.equal(res.rolledOver, true);
    assert.equal(res.text, 'Recovered cleanly!');
    assert.equal(adapter.state.sessionId, 'sess-2');
    assert.equal(adapter.state.phase, 'idle');
    assert.equal(adapter.state.error, '');
    assert.equal(fs.readFileSync(path.join(tmpSessions, 'conv-rollover.id'), 'utf8').trim(), 'sess-2');
    assert.equal(promptCalls.length, 3);
    assert.equal(promptCalls[2].sessionId, 'sess-2');
    assert.match(promptCalls[2].prompt[0].text, /First message/);
    assert.equal(promptCalls[2].prompt[1].text, 'Continue drawer animation');
    // Its retry in the new session is the same turn: one start for each message.
    assert.deepEqual(starts, ['First message', 'Continue drawer animation']);

    await adapter.close();
  } finally {
    fs.rmSync(tmpSessions, { recursive: true, force: true });
  }
});

test('AgyAcpAdapter persists <id>.id, folds model/effort/mode flags + RPCs, hydrates history, and separates multi-step thoughts', async() => {
  assert.equal(resolveAgyModel('gemini-4-carbon-medium', 'high'), 'gemini-4-carbon-high');
  assert.equal(resolveAgyModel('gemini-4-carbon', 'high'), 'gemini-4-carbon');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rework-'));
  const home = path.join(tmpDir, 'home');
  const sessionsDir = path.join(tmpDir, 'sessions');

  fs.mkdirSync(sessionsDir, { recursive: true });

  // Pre-seed an on-disk Antigravity transcript for resume hydration
  const sessId = 'agy-hist-77';
  const transcriptPath = path.join(home, '.gemini', 'antigravity-cli', 'brain', sessId, '.system_generated', 'logs', 'transcript.jsonl');

  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(transcriptPath, [
    JSON.stringify({ step_index: 1, source: 'USER', type: 'USER_INPUT', content: 'Earlier question' }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: 'Prior thought', content: 'Earlier answer' }),
  ].join('\n') + '\n', 'utf8');

  const rpcCalls = [];
  const mock = createMockAcpServer({
    'session/resume': ({ id, params }, { send }) => {
      rpcCalls.push({ method: 'session/resume', params });
      send({
        jsonrpc: '2.0',
        id,
        result:  { sessionId: params.sessionId, models: { currentModelId: 'default-model' }, modes: { currentModeId: 'default' } },
      });
    },
    'session/set_model': ({ id, params }, { send }) => {
      rpcCalls.push({ method: 'session/set_model', params });
      send({ jsonrpc: '2.0', id, result: {} });
    },
    'session/set_mode': ({ id, params }, { send }) => {
      rpcCalls.push({ method: 'session/set_mode', params });
      send({ jsonrpc: '2.0', id, result: {} });
    },
    'session/prompt': ({ id, params }, { send }) => {
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  { sessionId: params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'First thought.' } } },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Read foo.ts', kind: 'read', status: 'in_progress' } },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: 'ok' } },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  { sessionId: params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Second thought after tool.' } } },
      });
      send({
        jsonrpc: '2.0',
        method:  'session/update',
        params:  { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All done.' } } },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    },
  });

  try {
    let spawnedArgs = [];
    const adapter = new AgyAcpAdapter({
      id:                         'conv-agy-rework',
      sessionId:                  sessId,
      sessionsDir,
      home,
      model:                      'gemini-4-carbon-medium',
      effort:                     'high',
      mode:                       'planning',
      dangerouslySkipPermissions: true,
      spawn:                      (bin, args, opts) => {
        spawnedArgs = args;

        return mock.spawn(bin, args, opts);
      },
      isLockHeld:                 () => false,
    });

    await adapter.startSession();

    const args = spawnedArgs;

    assert.ok(args.includes('--dangerously-skip-permissions'));
    assert.equal(args.some((a) => a.startsWith('--model')), false, 'agy acp does not accept --model CLI flag');
    assert.equal(args.some((a) => a.startsWith('--effort')), false, 'agy acp does not accept --effort CLI flag');
    assert.equal(args.includes('--mode'), false, 'agy acp does not accept --mode CLI flag');

    // <id>.id persisted immediately on startSession
    assert.equal(fs.readFileSync(path.join(sessionsDir, 'conv-agy-rework.id'), 'utf8').trim(), sessId);

    // Post-open setModel/setMode invoked because sessionResult differed
    assert.ok(rpcCalls.some((c) => c.method === 'session/set_model' && c.params.modelId === 'gemini-4-carbon-high'));
    assert.ok(rpcCalls.some((c) => c.method === 'session/set_mode' && c.params.modeId === 'planning'));

    // Prior turns hydrated from transcript.jsonl
    assert.equal(adapter.state.turns.length, 2);
    assert.equal(adapter.state.turns[0].text, 'Earlier question');
    assert.equal(adapter.state.turns[1].thought, 'Prior thought');
    assert.equal(adapter.state.turns[1].text, 'Earlier answer');

    // Multi-step thoughts separated by \n\n across tool_call/tool_call_update
    await adapter.sendTurn('Next step');
    const lastTurn = adapter.state.turns.at(-1);

    assert.equal(lastTurn.thought, 'First thought.\n\nSecond thought after tool.');
    assert.equal(lastTurn.text, 'All done.');

    await adapter.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ── A prompt agy is still answering on a machine (C9, 0.3.10044) ─────────────────────────────────────────────────── */

/** An adapter on `mock` as a machine chat's next agents-api makes it: the state the last one kept, prompt 7 running. */
function keptAdapter(mock, live, more = {}) {
  mock.proc.live = Promise.resolve(live);

  return new AgyAcpAdapter({
    id:         'm-rig-1',
    sessionId:  'sess-kept',
    spawn:      mock.spawn,
    isLockHeld: () => false,
    kept:       {
      phase:  'working',
      turnId: 'turn-kept',
      model:  'kept-model',
      turns:  [{ id: 'user-turn-kept', role: 'user', text: 'twelve steps' }, {
        id: 'turn-kept', role: 'assistant', text: 'Done 1. Done 2.', toolCalls: [], status: 'working',
      }],
      rpc:    8,
      prompt: 7,
      init:   { agentCapabilities: { loadSession: true }, agentInfo: { name: 'kept agy' } },
    },
    ...more,
  });
}

test('AgyAcpAdapter: a kept prompt agy is still answering is asked nothing at the attach, and its answer ends its turn', async() => {
  const mock = createMockAcpServer();
  // A model asked of the attach is not set mid-prompt either.
  const adapter = keptAdapter(mock, true, { model: 'another-model' });
  const started = await adapter.startSession();

  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(mock.received.map((m) => m.method), [], 'no initialize, no session/resume, no set_model');
  assert.equal(started.sessionId, 'sess-kept');
  assert.deepEqual([started.agentInfo, started.capabilities], [{ name: 'kept agy' }, { loadSession: true }]);
  assert.deepEqual([adapter.state.phase, adapter.state.turnId], ['working', 'turn-kept']);
  mock.send({ jsonrpc: '2.0', id: 7, result: { stopReason: 'end_turn' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([adapter.state.phase, adapter.state.turnId, adapter.state.turns.at(-1).status], ['idle', null, 'completed']);
  // What it said at its initialize is kept again for the next one.
  let saved;

  mock.proc.emit('keep', (state) => (saved = state));
  assert.deepEqual(saved.init, { agentCapabilities: { loadSession: true }, agentInfo: { name: 'kept agy' } });
  await adapter.close();
});

test('AgyAcpAdapter: a question open on a machine when agents-api restarted is still answered by the form agy sent', async() => {
  const first = createMockAcpServer({
    initialize:       ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: {} }),
    'session/new':    ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-kept' } }),
    'session/prompt': (_, { send }) => {
      send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Run ask_question', name: 'ask_question', status: 'pending' } } });
      send({
        jsonrpc: '2.0', id: '1', method: 'elicitation/create', params: {
          toolCallId: 'call_1', message: 'The agent has a question.', requestedSchema: { type: 'object', properties: { q1: { type: 'string', title: 'Which fruit?', oneOf: [{ const: '1', title: 'apple' }, { const: '2', title: 'pear' }] }, q1_other: { type: 'string' } } },
        },
      });
    },
  });
  const before = new AgyAcpAdapter({ id: 'm-rig-1', spawn: first.spawn, isLockHeld: () => false });
  let kept;

  await before.startSession();
  before.sendTurn('ask me').catch(() => {});
  await new Promise((r) => setTimeout(r, 30));
  first.proc.emit('keep', (state) => (kept = JSON.parse(JSON.stringify(state))));
  const second = createMockAcpServer();
  const after = keptAdapter(second, true, { kept });

  await after.startSession();
  assert.equal(after.state.phase, 'question');
  await after.respondToUserInput(after.state.activeRequests[0].requestId, { 'Which fruit?': 'pear' });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(second.received, [{ jsonrpc: '2.0', id: '1', result: { action: 'accept', content: { q1: '2' } } }]);
  assert.equal(after.state.turns.at(-1).toolCalls[0].rawOutput, '"Which fruit?"="pear"');
  await Promise.all([before.close(), after.close()]);
});

test('AgyAcpAdapter: a kept prompt whose agy was started again (a new holder) is opened as any start is, and its turn is interrupted', async() => {
  const mock = createMockAcpServer({
    'session/resume': ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: {} }),
  });
  const adapter = keptAdapter(mock, false);

  // What the old agy had asked is nobody's to answer.
  adapter.state.activeRequests = [{ requestId: 'call_1-1', rpcId: '1', kind: 'question', method: 'elicitation/create', questions: [] }];
  await adapter.startSession();
  assert.deepEqual([adapter.state.activeRequests, adapter.state.dialog], [[], null]);
  assert.deepEqual(mock.received.map((m) => m.method).slice(0, 2), ['initialize', 'session/resume']);
  assert.equal(mock.received[0].id, 8, 'ids go on from the kept one');
  // The prompt went with the agy that ended: its turn says so, and nothing waits for it.
  assert.deepEqual([adapter.state.phase, adapter.state.turnId, adapter.state.turns.at(-1).status], ['idle', null, 'interrupted']);
  await adapter.close();
});

test('AgyAcpAdapter: a turn agy cancels by itself is interrupted, one Stop cancelled is cancelled', async() => {
  for (const [stop, answer, status] of [
    [false, { result: { stopReason: 'cancelled' } }, 'interrupted'],
    [false, { error: { code: -32800, message: 'Request cancelled' } }, 'interrupted'],
    [true, { result: { stopReason: 'cancelled' } }, 'cancelled'],
    [true, { error: { code: -32800, message: 'Request cancelled' } }, 'cancelled'],
  ]) {
    let prompt;
    const mock = createMockAcpServer({
      'session/prompt': ({ id }) => {
        prompt = id;
      },
      'session/cancel': () => {},
    });
    const adapter = new AgyAcpAdapter({ id: 'conv-cut', spawn: mock.spawn, isLockHeld: () => false });

    await adapter.startSession();
    const turn = adapter.sendTurn('long running');

    await new Promise((r) => setTimeout(r, 15));
    stop && await adapter.interruptTurn();
    mock.send({ jsonrpc: '2.0', id: prompt, ...answer });
    await turn;
    assert.equal(adapter.state.turns.at(-1).status, status, JSON.stringify(answer));
    assert.equal(adapter.state.phase, 'idle');
    await adapter.close();
  }
  // And a kept one, ended by agy (the resume an older agents-api sent).
  const mock = createMockAcpServer();
  const adapter = keptAdapter(mock, true);

  await adapter.startSession();
  mock.send({ jsonrpc: '2.0', id: 7, result: { stopReason: 'cancelled' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(adapter.state.turns.at(-1).status, 'interrupted');
  await adapter.close();
});

test('AgyAcpAdapter: agy gone in the middle of a turn is interrupted, a Stop then is cancelled, and an error agy answers is an error (10045)', async() => {
  const internal = { code: -32603, message: 'Internal error: FAKE tool crashed' };

  for (const [stop, end, status] of [[false, 'exit', 'interrupted'], [true, 'exit', 'cancelled'], [false, 'error', 'error']]) {
    let prompt;
    const mock = createMockAcpServer({
      'session/prompt': ({ id }) => {
        prompt = id;
      },
      'session/cancel': () => {},
    });
    const adapter = new AgyAcpAdapter({ id: 'conv-gone', spawn: mock.spawn, isLockHeld: () => false });

    await adapter.startSession();
    const turn = adapter.sendTurn('long running').catch((e) => e);

    await new Promise((r) => setTimeout(r, 15));
    stop && await adapter.interruptTurn();
    end === 'exit' ? mock.exit(1, null) : mock.send({ jsonrpc: '2.0', id: prompt, error: internal });
    await turn;
    assert.deepEqual([adapter.state.turns.length, adapter.state.turns.at(-1).status], [2, status], `${ stop ? 'Stop, then ' : '' }${ end }`);
    assert.equal(adapter.state.phase, end === 'exit' ? 'gone' : 'idle');
    await adapter.close();
  }
  // A kept prompt (C9's attach to an agy still answering it): the same.
  for (const [stop, end, status] of [[false, 'exit', 'interrupted'], [true, 'exit', 'cancelled'], [false, 'error', 'error']]) {
    const mock = createMockAcpServer({ 'session/cancel': () => {} });
    const adapter = keptAdapter(mock, true);

    await adapter.startSession();
    stop && await adapter.interruptTurn();
    end === 'exit' ? mock.exit(1, null) : mock.send({ jsonrpc: '2.0', id: 7, error: internal });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([adapter.state.turnId, adapter.state.turns.at(-1).status], [null, status], `kept: ${ stop ? 'Stop, then ' : '' }${ end }`);
    await adapter.close();
  }
  // And the media limit's retry in a fresh session.
  for (const [stop, end, status] of [[false, 'exit', 'interrupted'], [true, 'exit', 'cancelled'], [false, 'error', 'error']]) {
    let sessions = 0;
    let retry;
    const mock = createMockAcpServer({
      'session/new': ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: { sessionId: `sess-${ ++sessions }` } }),
      'session/prompt': ({ id, params }, { send }) => (params.sessionId === 'sess-1'
        ? send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Error types: *modelapicpa.ModelAwareError (exceeds 25165824 bytes)' } })
        : (retry = id)),
      'session/cancel': () => {},
    });
    const adapter = new AgyAcpAdapter({ id: 'conv-rollover-gone', spawn: mock.spawn, isLockHeld: () => false });

    await adapter.startSession();
    const turn = adapter.sendTurn('a big picture').catch((e) => e);

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(retry, 'the retry is asked');
    stop && await adapter.interruptTurn();
    end === 'exit' ? mock.exit(1, null) : mock.send({ jsonrpc: '2.0', id: retry, error: internal });
    await turn;
    assert.equal(adapter.state.turns.at(-1).status, status, `retry: ${ stop ? 'Stop, then ' : '' }${ end }`);
    await adapter.close();
  }
});

test('AgyAcpAdapter: a turn retried in a fresh session after the media limit, and cancelled there by agy, is interrupted', async() => {
  let sessions = 0;
  const mock = createMockAcpServer({
    'session/new': ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: { sessionId: `sess-${ ++sessions }` } }),
    'session/prompt': ({ id, params }, { send }) => send(params.sessionId === 'sess-1'
      ? { jsonrpc: '2.0', id, error: { code: -32000, message: 'Error types: *modelapicpa.ModelAwareError (exceeds 25165824 bytes)' } }
      : { jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } }),
  });
  const adapter = new AgyAcpAdapter({ id: 'conv-rollover-cut', spawn: mock.spawn, isLockHeld: () => false });

  await adapter.startSession();
  assert.equal((await adapter.sendTurn('a big picture')).rolledOver, true);
  assert.equal(adapter.state.turns.at(-1).status, 'interrupted');
  await adapter.close();
});

test('AgyAcpAdapter: a session agy opens only once its backend has answered, a minute on, is opened; one it never opens fails at two minutes in all, as a reopen does (10046)', async(t) => {
  const io = async() => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  // `promise` on the mocked clock, moved on half a second at a time: what it came to, and when.
  const timed = async(promise) => {
    let out;

    promise.then((value) => (out = { value, at: Date.now() }), (error) => (out = { error, at: Date.now() }));
    for (let ms = 0; !out && ms <= 300_000; ms += 500) {
      await io();
      out || t.mock.timers.tick(500);
    }
    await io();

    return out;
  };
  const later = (ms, answer) => ({ id }, { send }) => setTimeout(() => send({ jsonrpc: '2.0', id, ...answer }), ms);
  const opened = { result: { models: { currentModelId: 'gemini-2.5-pro' } } };
  const silent = () => {};
  const loadOnly = ({ id }, { send }) => send({ jsonrpc: '2.0', id, result: { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: { loadSession: true } } });

  for (const [name, handlers, reopen, at] of [
    ['resumed a minute on', { 'session/resume': later(60_000, opened) }, true, 60_000],
    ['loaded a minute on', { initialize: loadOnly, 'session/load': later(60_000, opened) }, true, 60_000],
    ['resume refused at once, loaded a minute on', { 'session/resume': later(0, { error: { code: -32002, message: 'Session not found' } }), 'session/load': later(60_000, opened) }, true, 60_000],
    ['a new one a minute on', { 'session/new': later(60_000, { result: { sessionId: 'sess-slow' } }) }, false, 60_000],
  ]) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const mock = createMockAcpServer(handlers);
    const adapter = new AgyAcpAdapter({ id: 'conv-slow-open', spawn: mock.spawn, isLockHeld: () => false });
    const got = await timed(adapter.startSession(reopen ? { sessionId: 'sess-old', createIfMissing: false } : {}));

    assert.equal(got.error, undefined, `${ name }: ${ got.error?.message }`);
    assert.ok(got.at >= at && got.at < at + 1_000, `${ name }: opened at ${ got.at / 1000 } s`);
    assert.deepEqual([adapter.state.phase, adapter.state.sessionId], ['idle', reopen ? 'sess-old' : 'sess-slow'], name);
    t.mock.timers.reset();
    await adapter.close();
  }
  // Never: one budget for the open, whichever of resume and load it asks, and the reopen's failure at its end.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const mock = createMockAcpServer({ 'session/resume': silent, 'session/load': silent });
  const adapter = new AgyAcpAdapter({ id: 'conv-never-open', cwd: '/work/here', spawn: mock.spawn, isLockHeld: () => false });
  const got = await timed(adapter.startSession({ sessionId: 'sess-old', createIfMissing: false, mcpServers: [{ name: 'docs' }] }));

  t.mock.timers.reset();
  assert.ok(got.at >= 120_000 && got.at < 125_000, `failed at ${ got.at / 1000 } s`);
  assert.deepEqual([got.error?.code, got.error?.message], ['resume-failed', 'ACP RPC "session/load" timed out after 120000ms']);
  assert.deepEqual([adapter.state.phase, adapter.state.closedReason], ['gone', 'resume-failed']);
  const asked = { sessionId: 'sess-old', cwd: '/work/here', mcpServers: [{ name: 'docs' }] };

  assert.deepEqual(mock.received.filter((m) => m.method.startsWith('session/')).map((m) => [m.method, m.params]), [['session/resume', asked], ['session/load', asked]]);
  await adapter.close();
});

test('AgyAcpAdapter: what a machine holds is said when it changes, not on each line of a start it holds, as a state then would end the page\'s waking (10046)', async() => {
  const mock = createMockAcpServer();
  const adapter = new AgyAcpAdapter({ id: 'conv-held', spawn: mock.spawn, isLockHeld: () => false });
  const said = [];

  adapter.on('state', (st) => said.push(st.machineHeld));
  await adapter.startSession();
  said.length = 0;
  for (const texts of [[], [], ['hello'], ['hello'], [], []]) {
    mock.proc.emit('held', texts);
  }
  assert.deepEqual(said, [['hello'], []]);
  await adapter.close();
});

test('AgyAcpAdapter: a kept prompt whose machine does not answer fails the start as an initialize would, asking agy nothing', async() => {
  const mock = createMockAcpServer();
  const adapter = keptAdapter(mock, true, { rpcTimeoutMs: 50 });

  mock.proc.live = new Promise(() => {});
  await assert.rejects(() => adapter.startSession(), /^Error: ACP RPC "initialize" timed out after 50ms$/);
  assert.deepEqual(mock.received, []);
});
