// A start is over once the CLI has answered it: claude's answer to `initialize`, agy's to ACP `initialize` and its
// session. Before that the adapter says nothing; a CLI that exits first, or never answers, fails the start with
// START_FAILED and its own words, its state gone, and no error event (the page says it in the status row, ST-9).
// Measured on claude 2.1.353 (chats, a scratch working directory): initialize answered 263-304 ms after the spawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { claudeTranscriptPath } from '../seed/agent/adapter-history.mjs';

import { ClaudeStreamAdapter, START_FAILED, RESUME_NOT_FOUND } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter, START_FAILED as AGY_START_FAILED } from '../seed/agent/agy-acp-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A process the test speaks for: `take(msg, p)` is each stdin line; `p.say`, `p.words` (stderr) and `p.exit`. */
function fakeProc(take, signals = []) {
  const proc = new EventEmitter();
  let buf = '';
  let gone = false;

  proc.pid = 4747;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = new PassThrough();
  proc.say = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);
  proc.words = (text) => proc.stderr.write(text);
  proc.exit = (code = 1, signal = null) => {
    if (!gone) {
      gone = true;
      setImmediate(() => {
        proc.emit('exit', code, signal);
        proc.emit('close', code, signal);
      });
    }
  };
  proc.kill = (sig) => {
    signals.push(sig);
    proc.exit(null, sig);
  };
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);

      buf = buf.slice(i + 1);
      if (line.trim()) {
        take(JSON.parse(line), proc);
      }
    }
  });
  proc.stdin.on('finish', () => proc.exit(0));

  return proc;
}

const isInit = (msg) => msg.type === 'control_request' && msg.request?.subtype === 'initialize';
const answer = (msg, p) => p.say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });

/** An adapter over the claudes `kinds` makes, one per start, with what it said. */
function claude(kinds, opts = {}) {
  const spawned = [];
  const signals = [];
  const adapter = new ClaudeStreamAdapter({
    id: 'unit-sa', exitGraceMs: 30, killGraceMs: 30, ...opts, spawn: (bin, args) => {
      const kind = kinds[spawned.length];

      spawned.push(args.filter((a) => a === '--resume' || a === '--session-id'));

      return fakeProc(kind, signals);
    },
  });
  const states = [];
  const events = [];

  adapter.on('state', (s) => states.push(s.phase));
  adapter.on('event', (e) => events.push(e.type));

  return {
    adapter, spawned, signals, states, events,
  };
}

test('claude: the start is over once claude has answered initialize, and says idle then, not before', async() => {
  let held = null;
  const c = claude([(msg, p) => {
    if (isInit(msg)) {
      held = () => answer(msg, p);
    }
  }]);
  let over = false;
  const starting = c.adapter.startSession({}).then(() => {
    over = true;
  });

  await sleep(50);
  assert.ok(held, 'initialize was asked');
  assert.deepEqual([over, c.states], [false, []], 'still starting, and nothing said');
  held();
  await starting;
  assert.deepEqual(c.states, ['idle']);
  assert.equal(c.adapter.state.phase, 'idle');
  await c.adapter.close();
});

test('claude: one that exits before it answers fails the start with START_FAILED and its words, gone, and no error event', async() => {
  const c = claude([(msg, p) => {
    p.words('error: unknown option \'--FAKE\'\n');
    setTimeout(() => p.exit(1), 5);
  }]);
  const err = await c.adapter.startSession({}).then(() => null, (e) => e);

  assert.equal(err?.code, START_FAILED);
  assert.equal(err.message, 'error: unknown option \'--FAKE\'');
  assert.deepEqual(c.states, ['gone'], 'one state, gone, never idle');
  assert.equal(c.adapter.state.error, 'error: unknown option \'--FAKE\'');
  assert.deepEqual(c.events.filter((t) => t === ADAPTER_EVENT_TYPES.ERROR || t === ADAPTER_EVENT_TYPES.SESSION_CLOSED), []);
  assert.equal(c.adapter.started, false);
  await assert.rejects(() => c.adapter.sendTurn('FAKE after'), /not active/);
});

test('claude: one that never answers is ended after readyMs, and the start fails the same way', async() => {
  const c = claude([() => {}], { readyMs: 80 });
  const err = await c.adapter.startSession({}).then(() => null, (e) => e);

  assert.equal(err?.code, START_FAILED);
  assert.match(err.message, /^Claude stream process error: no answer within 0 s of its start$/);
  assert.equal(c.adapter._exited, true, 'ended');
  assert.deepEqual(c.states, ['gone']);
});

test('claude: a resume it refuses at its start is started again once as --session-id; refused again, the start fails', async(t) => {
  // A transcript where the adapter looks, so it asks for --resume; claude finds none.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-sa-'));
  const cwd = path.join(home, 'work');
  const file = claudeTranscriptPath('FAKE-s', { home, cwd });

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}\n');
  const refuses = (msg, p) => {
    p.say({ type: 'result', subtype: 'error_during_execution', is_error: true, startup_failure_reason: RESUME_NOT_FOUND, errors: ['FAKE'] });
    p.words('No conversation found with session ID: FAKE-s\n');
    setTimeout(() => p.exit(1), 5);
  };
  const ok = claude([refuses, (msg, p) => (isInit(msg) ? answer(msg, p) : null)], { sessionId: 'FAKE-s', home, cwd });

  await ok.adapter.startSession({ sessionId: 'FAKE-s', home, cwd });
  assert.deepEqual(ok.spawned, [['--resume'], ['--session-id']]);
  assert.deepEqual(ok.states, ['idle'], 'the refusal is not said');
  await ok.adapter.close();

  const no = claude([refuses, refuses, refuses], { sessionId: 'FAKE-s', home, cwd });
  const err = await no.adapter.startSession({ sessionId: 'FAKE-s', home, cwd }).then(() => null, (e) => e);

  assert.equal(err?.code, START_FAILED);
  assert.equal(err.message, 'No conversation found with session ID: FAKE-s');
  assert.equal(no.spawned.length, 2, 'once again, and no more');
});

/** agy over one process: `take` as fakeProc's. */
function agy(take) {
  const adapter = new AgyAcpAdapter({ id: 'unit-sa-agy', isLockHeld: () => false, spawn: () => fakeProc(take) });
  const states = [];
  const events = [];

  adapter.on('state', (s) => states.push(s.phase));
  adapter.on('event', (e) => events.push(e.type));

  return { adapter, states, events };
}

test('agy: one that exits during its start fails it with START_FAILED and its words, gone, and no error event', async() => {
  const a = agy((msg, p) => {
    if (msg.method === 'initialize') {
      p.words('FAKE agy: not signed in\n');
      setTimeout(() => p.exit(1), 5);
    }
  });
  const err = await a.adapter.startSession({}).then(() => null, (e) => e);

  assert.equal(AGY_START_FAILED, START_FAILED);
  assert.equal(err?.code, START_FAILED);
  assert.equal(err.message, 'FAKE agy: not signed in');
  assert.deepEqual(a.states, ['gone']);
  assert.deepEqual(a.events.filter((t) => t === ADAPTER_EVENT_TYPES.ERROR || t === ADAPTER_EVENT_TYPES.SESSION_CLOSED), []);
});

test('agy: idle only once initialize and its session have been answered', async() => {
  let held = null;
  const a = agy((msg, p) => {
    if (msg.method === 'initialize') {
      p.say({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    } else if (msg.method === 'session/new') {
      held = () => p.say({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'FAKE-agy-sa' } });
    }
  });
  const starting = a.adapter.startSession({});

  await sleep(50);
  assert.ok(held);
  assert.deepEqual(a.states, []);
  held();
  await starting;
  assert.equal(a.states.at(-1), 'idle');
  await a.adapter.close();
});
