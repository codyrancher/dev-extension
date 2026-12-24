import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  ClaudeStreamAdapter,
  buildClaudeContentBlocks,
} from '../seed/agent/claude-stream-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';

/**
 * In-memory mock `claude --print --input-format stream-json --output-format stream-json` process.
 */
function createMockClaudeProcess(handlers = {}) {
  const proc = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  proc.stdin = stdin;
  proc.stdout = stdout;
  proc.stderr = stderr;
  proc.pid = 51515;

  const received = [];
  const signals = [];
  let spawnedWith = null;
  let buf = '';
  let exited = false;
  let stdinEnded = false;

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
    } else if (sig !== 'SIGINT') {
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

        // claude answers the start's `initialize` (_answered) before anything else; `silent` is one that never does.
        if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
          if (!handlers.silent) {
            setImmediate(() => send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }));
          }
          idx = buf.indexOf('\n');
          continue;
        }
        received.push(msg);
        if (handlers.onMessage) {
          handlers.onMessage(msg, { send, exit, proc });
        }
      }
      idx = buf.indexOf('\n');
    }
  });

  stdin.on('end', () => {
    stdinEnded = true;
    if (handlers.onStdinEnd) {
      handlers.onStdinEnd({ exit, send });
    } else if (!handlers.ignoreStdinEnd) {
      setTimeout(() => exit(0, null), 10);
    }
  });

  const spawn = (bin, args, opts) => {
    spawnedWith = { bin, args, opts };

    return proc;
  };

  return {
    proc,
    received,
    signals,
    getSpawned: () => spawnedWith,
    wasStdinEnded: () => stdinEnded,
    send,
    exit,
    spawn,
  };
}

test('buildClaudeContentBlocks builds text, base64 image, and resource blocks', () => {
  const blocks = buildClaudeContentBlocks('Check this diff', [
    { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    { type: 'resource', text: 'extra context' },
  ]);

  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0], { type: 'text', text: 'Check this diff' });
  assert.deepEqual(blocks[1], {
    type:   'image',
    source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
  });
  assert.deepEqual(blocks[2], { type: 'text', text: 'extra context' });
});

/** A scratch home where claude has written `sessionId`'s transcript (at its first message): a session to resume. */
function spokenHome(sessionId, cwd = '/workspaces/demo/dashboard') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-spoken-'));

  if (sessionId) {
    fs.mkdirSync(path.join(home, '.claude/projects', cwd.replace(/\//g, '-')), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude/projects', cwd.replace(/\//g, '-'), `${ sessionId }.jsonl`), '{}\n');
  }

  return { home, cwd };
}

test('ClaudeStreamAdapter spawns with expected stream-json and resume flags without disabling persistence', async() => {
  const mock = createMockClaudeProcess();
  const adapter = new ClaudeStreamAdapter({
    id:             'conv-flags',
    ...spokenHome('claude-sess-123'),
    sessionId:      'claude-sess-123',
    model:          'claude-sonnet-4-6',
    effort:         'high',
    permissionMode: 'acceptEdits',
    spawn:          mock.spawn,
  });

  await adapter.startSession();
  const { bin, args } = mock.getSpawned();

  assert.equal(bin, 'claude');
  assert.deepEqual(args, [
    '--print',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--replay-user-messages',
    '--resume', 'claude-sess-123',
    '--model', 'claude-sonnet-4-6',
    '--effort', 'high',
    '--permission-mode', 'acceptEdits',
    // The page answers claude's asks (Surprise 10, claude-stream-asks.test.mjs).
    '--permission-prompt-tool', 'stdio',
  ]);
  assert.equal(args.includes('--no-session-persistence'), false);

  await adapter.close();
});

test('ClaudeStreamAdapter parses streaming deltas, tool_use, tool_result, and result usage into canonical events', async() => {
  const mock = createMockClaudeProcess({
    onMessage: (msg, { send, proc }) => {
      assert.equal(msg.type, 'user');
      assert.equal(msg.message.role, 'user');
      assert.equal(msg.message.content[0].text, 'Inspect repo');
      assert.equal(msg.message.content[1].type, 'image');

      // 1. system/init
      send({
        type:           'system',
        subtype:        'init',
        session_id:     'sess-claude-001',
        model:          'claude-opus-4-6',
        permissionMode: 'default',
      });

      // 2. stream_event thinking_delta + split-chunk text_delta
      send({
        type:  'stream_event',
        event: {
          type:  'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Checking files...' },
        },
      });
      const splitLine = `${ JSON.stringify({
        type:  'stream_event',
        event: {
          type:  'content_block_delta',
          delta: { type: 'text_delta', text: 'Found ' },
        },
      }) }\n`;

      proc.stdout.write(splitLine.slice(0, 20));
      proc.stdout.write(splitLine.slice(20));

      // 3. assistant tool_use + final text (should not duplicate streamed text)
      send({
        type:    'assistant',
        message: {
          role:    'assistant',
          content: [
            { type: 'text', text: 'Found ' },
            { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/tmp/a.js' } },
          ],
        },
      });

      // 4. user tool_result
      send({
        type:    'user',
        message: {
          role:    'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'export const x = 1;', is_error: false },
          ],
        },
      });

      // 5. second text delta + final result
      send({
        type:  'stream_event',
        event: {
          type:  'content_block_delta',
          delta: { type: 'text_delta', text: '1 file.' },
        },
      });
      send({
        type:           'result',
        subtype:        'success',
        is_error:       false,
        session_id:     'sess-claude-001',
        result:         'Found 1 file.',
        total_cost_usd: 0.012,
        duration_ms:    450,
        usage:          { input_tokens: 100, output_tokens: 25 },
      });
    },
  });

  const adapter = new ClaudeStreamAdapter({
    id:    'conv-stream',
    spawn: mock.spawn,
  });
  const events = [];

  adapter.on('event', (ev) => events.push(ev));

  await adapter.startSession();
  const done = await adapter.sendTurn('Inspect repo', [{ data: 'AA==', mimeType: 'image/png' }]);

  assert.equal(done.queued, false);
  assert.equal(done.stopReason, 'end_turn');
  assert.equal(done.text, 'Found 1 file.');
  assert.equal(adapter.state.sessionId, 'sess-claude-001');
  assert.equal(adapter.state.model, 'claude-opus-4-6');
  assert.equal(adapter.state.mode, 'default');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.dialog, null);
  assert.equal(adapter.state.usage.totalCostUsd, 0.012);
  assert.equal(adapter.state.usage.input_tokens, 100);

  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_START), true);
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_DELTA && e.channel === 'thought'), true);
  assert.equal(events.find((e) => e.type === ADAPTER_EVENT_TYPES.TOOL_CALL && e.toolCall.toolCallId === 'toolu_1').toolCall.textAt, 'Found '.length, 'after what it had said');
  assert.equal(adapter.state.turns.at(-1).toolCalls[0].textAt, 'Found '.length);
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TOOL_RESULT && e.toolCall.status === 'completed' && e.toolCall.rawOutput === 'export const x = 1;'), true);
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_END), true);

  await adapter.close();
  assert.equal(adapter.state.phase, 'gone');
});

test('ClaudeStreamAdapter tracks control_request permissions and questions by requestId', async() => {
  const controlResponses = [];

  const mock = createMockClaudeProcess({
    onMessage: (msg, { send }) => {
      if (msg.type === 'user') {
        send({
          type:       'control_request',
          request_id: 'cr-perm-1',
          request:    {
            subtype:     'can_use_tool',
            tool_name:   'Bash',
            tool_use_id: 'tu-bash',
            input:       { command: 'npm test' },
          },
        });
      } else if (msg.type === 'control_response') {
        controlResponses.push(msg);
        if (msg.response.request_id === 'cr-perm-1') {
          send({
            type:       'control_request',
            request_id: 'cr-ask-2',
            request:    {
              subtype:   'ask_user_question',
              tool_name: 'AskUserQuestion',
              questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
            },
          });
        } else if (msg.response.request_id === 'cr-ask-2') {
          send({ type: 'result', subtype: 'success', is_error: false, result: 'Done' });
        }
      }
    },
  });

  const adapter = new ClaudeStreamAdapter({ id: 'conv-ctrl', spawn: mock.spawn });

  await adapter.startSession();
  assert.equal(adapter.state.dialog, null);

  const turnPromise = adapter.sendTurn('Run tests');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'permission');
  assert.equal(adapter.state.dialog?.requestId, 'cr-perm-1');

  await assert.rejects(() => adapter.respondToRequest('nope', 'allow'), /No active request/);
  await adapter.respondToRequest('cr-perm-1', 'allow');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'question');
  assert.equal(adapter.state.dialog?.requestId, 'cr-ask-2');

  await adapter.respondToUserInput('cr-ask-2', { 'Proceed?': 'Yes' });

  const done = await turnPromise;

  assert.equal(done.text, 'Done');
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.dialog, null);
  assert.equal(controlResponses.length, 2);
  assert.equal(controlResponses[0].response.response.behavior, 'allow');
  assert.deepEqual(controlResponses[1].response.response.answers, { 'Proceed?': 'Yes' });

  await adapter.close();
});

test('ClaudeStreamAdapter queues follow-ups while running and auto-flushes sequentially', async() => {
  const seenPrompts = [];
  let finishFirst = null;

  const mock = createMockClaudeProcess({
    onMessage: (msg, { send }) => {
      if (msg.type !== 'user') {
        return;
      }
      const text = msg.message.content[0].text;

      seenPrompts.push(text);
      if (seenPrompts.length === 1) {
        finishFirst = () => send({ type: 'result', subtype: 'success', is_error: false, result: 'First done' });
      } else {
        send({ type: 'result', subtype: 'success', is_error: false, result: 'Second done' });
      }
    },
  });

  const adapter = new ClaudeStreamAdapter({ id: 'conv-q', spawn: mock.spawn });

  await adapter.startSession();
  const firstPromise = adapter.sendTurn('first');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'working');

  const queued = await adapter.sendTurn('second');

  assert.equal(queued.queued, true);
  assert.equal(queued.position, 1);

  finishFirst();
  await firstPromise;
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(seenPrompts, ['first', 'second']);
  assert.equal(adapter.state.queuedFollowUps.length, 0);
  assert.equal(adapter.state.phase, 'idle');

  await adapter.close();
});

test('ClaudeStreamAdapter interruptTurn sends SIGINT, cancels open requests, and resolves cleanly', async() => {
  const mock = createMockClaudeProcess({
    onMessage: (msg, { send }) => {
      if (msg.type === 'user') {
        send({
          type:       'control_request',
          request_id: 'cr-block',
          request:    { subtype: 'can_use_tool', tool_name: 'Bash' },
        });
      }
    },
  });

  const adapter = new ClaudeStreamAdapter({ id: 'conv-int', spawn: mock.spawn });

  await adapter.startSession();
  const turnPromise = adapter.sendTurn('wait forever');

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(adapter.state.phase, 'permission');

  const res = await adapter.interruptTurn();

  assert.deepEqual(res, { interrupted: true });
  const done = await turnPromise;

  assert.equal(done.stopReason, 'cancelled');
  assert.equal(mock.signals.includes('SIGINT'), true);
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.dialog, null);
  assert.equal(mock.received.some((m) => m.type === 'control_response' && m.response.response.behavior === 'deny'), true);

  await adapter.close();
});

test('ClaudeStreamAdapter surfaces error results and recovers from unexpected process crash', async() => {
  const mock = createMockClaudeProcess({
    onMessage: (msg, { send, exit }) => {
      const text = msg.message.content[0].text;

      if (text === 'bad') {
        send({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'API rate limit' });
      } else if (text === 'crash') {
        // Taken (said back), then gone: a turn claude had is not sent again.
        send({ ...msg, isReplay: true });
        setTimeout(() => exit(1, null), 10);
      }
    },
  });

  const adapter = new ClaudeStreamAdapter({ id: 'conv-err', spawn: mock.spawn });

  await adapter.startSession();
  await assert.rejects(() => adapter.sendTurn('bad'), /API rate limit/);
  assert.equal(adapter.state.phase, 'idle');
  assert.equal(adapter.state.error, 'API rate limit');

  await assert.rejects(() => adapter.sendTurn('crash'), /Claude stream process exited/);
  assert.equal(adapter.state.phase, 'gone');
  assert.equal(adapter.state.dialog, null);
});

test('ClaudeStreamAdapter: claude gone in the middle of a turn it had is interrupted, a Stop then is cancelled, an error result an error (10045)', async() => {
  for (const [stop, end, status] of [[false, 'exit', 'interrupted'], [true, 'exit', 'cancelled'], [false, 'error', 'error']]) {
    const mock = createMockClaudeProcess({
      onMessage: (msg, { send }) => {
        // Taken (said back), and then nothing until the test says how it ends.
        msg.type === 'user' && send({ ...msg, isReplay: true });
      },
    });
    const adapter = new ClaudeStreamAdapter({ id: 'conv-gone', spawn: mock.spawn });

    await adapter.startSession();
    const turn = adapter.sendTurn('long running').catch((e) => e);

    await new Promise((r) => setTimeout(r, 15));
    stop && await adapter.interruptTurn();
    end === 'exit' ? mock.exit(1, null) : mock.send({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'FAKE API error' });
    await turn;
    assert.deepEqual([adapter.state.turns.length, adapter.state.turns.at(-1).status], [2, status], `${ stop ? 'Stop, then ' : '' }${ end }`);
    await adapter.close();
  }
  // A turn kept from the last agents-api on a machine (C9), claude gone while this one has it: the same.
  const mock = createMockClaudeProcess();
  const adapter = new ClaudeStreamAdapter({
    id:      'm-rig-1',
    spawn:   mock.spawn,
    machine: true,
    kept:    {
      phase: 'working', turnId: 'turn-kept', turns: [{ id: 'user-turn-kept', role: 'user', text: 'twelve steps' }, { id: 'turn-kept', role: 'assistant', text: 'Done 1.', status: 'working' }],
    },
  });

  await adapter.startSession();
  assert.equal(adapter.state.phase, 'working');
  mock.exit(1, null);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual([adapter.state.phase, adapter.state.turnId, adapter.state.turns.at(-1).status], ['gone', null, 'interrupted']);
  await adapter.close();
});

test('a claude chat read back from its transcript says the model its last reply ran on; what it is started with is unchanged', async() => {
  const { home, cwd } = spokenHome('');
  const transcript = path.join(home, '.claude/projects', cwd.replace(/\//g, '-'), 'claude-ran-1.jsonl');

  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, [
    { type: 'user', message: { role: 'user', content: 'Old prompt' } },
    { type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Old reply' }] } },
    { type: 'user', message: { role: 'user', content: 'Newer prompt, after /model' } },
    { type: 'assistant', message: { id: 'm2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Newer reply' }] } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');

  try {
    for (const [model, argv] of [['opus', ['--model', 'opus']], ['', []]]) {
      const mock = createMockClaudeProcess();
      const adapter = new ClaudeStreamAdapter({
        id: 'conv-ran', home, cwd, sessionId: 'claude-ran-1', model, spawn: mock.spawn,
      });

      await adapter.startSession();
      // Before its next reply: the chip says what ran, not the launch's alias marked unconfirmed (C9).
      assert.equal(adapter.state.model, 'claude-opus-5-5', `started on ${ model || 'no model' }`);
      const args = mock.getSpawned().args;
      const at = args.indexOf('--model');

      assert.deepEqual(at < 0 ? [] : args.slice(at, at + 2), argv, 'the argv is the launch\'s');
      await adapter.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('ClaudeStreamAdapter pause() ends stdin, waits for exit, and resumes with --resume <sessionId>', async() => {
  const spawnedMocks = [];
  const spawnFactory = (bin, args, opts) => {
    const m = createMockClaudeProcess({
      // First process ignores stdin end to verify SIGTERM escalation on pause()
      ignoreStdinEnd: spawnedMocks.length === 0,
      onMessage:      (msg, { send }) => {
        if (msg.type === 'user') {
          send({ type: 'system', subtype: 'init', session_id: 'persisted-uuid-9' });
          send({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
        }
      },
    });

    spawnedMocks.push(m);

    return m.spawn(bin, args, opts);
  };

  const adapter = new ClaudeStreamAdapter({
    id:          'conv-handoff',
    // claude has written the transcript by the time the turn below has run.
    ...spokenHome('persisted-uuid-9'),
    spawn:       spawnFactory,
    exitGraceMs: 40,
    killGraceMs: 100,
  });

  await adapter.startSession();
  await adapter.sendTurn('hello');
  assert.equal(adapter.state.sessionId, 'persisted-uuid-9');

  const paused = await adapter.pause();

  assert.deepEqual(paused, { paused: true, sessionId: 'persisted-uuid-9' });
  assert.equal(spawnedMocks[0].wasStdinEnded(), true);
  assert.equal(spawnedMocks[0].signals.includes('SIGTERM'), true);

  // Resume after tmux hand-off passes --resume persisted-uuid-9
  const resumed = await adapter.startSession();

  assert.equal(resumed.sessionId, 'persisted-uuid-9');
  assert.equal(spawnedMocks.length, 2);
  const resumeArgs = spawnedMocks[1].getSpawned().args;
  const resumeIdx = resumeArgs.indexOf('--resume');

  assert.ok(resumeIdx >= 0, 'expected --resume flag on respawn');
  assert.equal(resumeArgs[resumeIdx + 1], 'persisted-uuid-9');

  await adapter.close();
});

test('ClaudeStreamAdapter enforces permission parity, persists <id>.id, hydrates history, emits tool rawInput updates, and separates thoughts', async() => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-rework-'));
  const home = path.join(tmpDir, 'home');
  const sessionsDir = path.join(tmpDir, 'sessions');
  const cwd = '/workspaces/demo/dashboard';

  fs.mkdirSync(sessionsDir, { recursive: true });

  // 1. Verify exact permission-flag parity
  const bypassMock = createMockClaudeProcess();
  const bypassAdapter = new ClaudeStreamAdapter({
    id:                         'conv-bypass',
    dangerouslySkipPermissions: true,
    spawn:                      bypassMock.spawn,
  });

  await bypassAdapter.startSession();
  const bypassArgs = bypassMock.getSpawned().args;

  assert.ok(bypassArgs.includes('--dangerously-skip-permissions'));
  assert.equal(bypassArgs.includes('--permission-mode'), false);
  await bypassAdapter.close();

  const planMock = createMockClaudeProcess();
  const planAdapter = new ClaudeStreamAdapter({
    id:                              'conv-plan',
    dangerouslySkipPermissions:      true, // must NOT be emitted when explicit non-bypass mode is set
    allowDangerouslySkipPermissions: true,
    permissionMode:                  'plan',
    spawn:                           planMock.spawn,
  });

  await planAdapter.startSession();
  const planArgs = planMock.getSpawned().args;

  assert.ok(planArgs.includes('--allow-dangerously-skip-permissions'));
  assert.ok(planArgs.includes('--permission-mode') && planArgs[planArgs.indexOf('--permission-mode') + 1] === 'plan');
  assert.equal(planArgs.includes('--dangerously-skip-permissions'), false);
  await planAdapter.close();

  // 2. Verify history hydration + <id>.id persistence + rawInput TOOL_CALL update + \n\n thought boundary
  const resumeId = 'claude-hist-55';
  const transcriptPath = path.join(home, '.claude', 'projects', '-workspaces-demo-dashboard', `${ resumeId }.jsonl`);

  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(transcriptPath, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'Old prompt' } }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Old reply' }] } }),
  ].join('\n') + '\n', 'utf8');

  const events = [];
  const liveMock = createMockClaudeProcess({
    onMessage: (msg, { send }) => {
      if (msg.type === 'user') {
        send({ type: 'system', subtype: 'init', session_id: 'claude-live-88', model: 'claude-sonnet-4-6' });
        send({ type: 'stream_event', event: { type: 'message_start' } });
        send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Step 1 thought.' } } });
        send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tu-1', name: 'Read', input: {} } } });
        // Assistant message populates rawInput on existing tool call -> must emit TOOL_CALL update!
        send({
          type:    'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: '/tmp/foo.ts' } }],
          },
        });
        send({
          type:    'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'file contents', is_error: false }],
          },
        });
        send({ type: 'stream_event', event: { type: 'message_start' } });
        send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Step 2 thought.' } } });
        send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } } });
        send({ type: 'result', subtype: 'success', is_error: false });
      }
    },
  });

  try {
    const adapter = new ClaudeStreamAdapter({
      id:          'conv-claude-rework',
      sessionId:   resumeId,
      sessionsDir,
      home,
      cwd,
      spawn:       liveMock.spawn,
    });

    adapter.on('event', (ev) => events.push(ev));
    await adapter.startSession();

    // History hydrated before any new turn
    assert.equal(adapter.state.turns.length, 2);
    assert.equal(adapter.state.turns[0].text, 'Old prompt');
    assert.equal(adapter.state.turns[1].text, 'Old reply');

    await adapter.sendTurn('Run step');

    // Persisted updated session_id immediately
    assert.equal(fs.readFileSync(path.join(sessionsDir, 'conv-claude-rework.id'), 'utf8').trim(), 'claude-live-88');

    // Emitted second TOOL_CALL event when rawInput was populated on existing tool call, with name populated
    const toolCallEvents = events.filter((e) => e.type === ADAPTER_EVENT_TYPES.TOOL_CALL && e.toolCall?.toolCallId === 'tu-1');

    assert.equal(toolCallEvents.length, 2);
    assert.equal(toolCallEvents[0].toolCall.name, 'Read');
    assert.equal(toolCallEvents[1].toolCall.name, 'Read');
    assert.deepEqual(toolCallEvents[1].toolCall.rawInput, { file_path: '/tmp/foo.ts' });

    // Multi-step thoughts preserve \n\n boundary
    const lastTurn = adapter.state.turns.at(-1);

    assert.equal(lastTurn.thought, 'Step 1 thought.\n\nStep 2 thought.');
    assert.equal(lastTurn.text, 'Done.');

    await adapter.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
