// Chats P1, step A3: idle structured agents closed as a rest (CC-1), a socket on a resting chat that starts nothing
// (CC-3), the warm that starts one with no turn (CC-4), and the start's adapter rule on the chat socket.
//
// The decision is pure and tested first. Then agents-api runs for real against a seed of its own, as in
// chat-p1-start-seed.test.mjs: the real sessions.sh under the test's folder, a tmux that is never there, and fake
// `claude` and `agy`, with the idle clock at STATE_API_STRUCTURED_IDLE_MS (3 s, so a pass every 500 ms).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  chatSocketQuery, chatSocketMessage, chatSocketRefusal, chatSocketRetry, CHAT_SOCKET_COMMANDS, CHAT_SOCKET_RETRY_LONGEST_MS, CHAT_SOCKET_RETRY_VISIBLE_MS,
} from '../chat-socket.mjs';
import { ProviderAdapter, ProviderAdapterManager, ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { IDLE_MS, PASS_MS, decideStructured, readStructured } from '../seed/agent/structured-idle.mjs';
import { projectKey } from '../seed/agent/adapter-history.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';
import { pageTurns } from './page-turns-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'b51e'.repeat(16);
const PROJ = '-workspace-conversations';
const IDLE = 3_000;
/** How long an idle test waits for a rest: what a loaded run needs. A rest is bounded below by agents-api's own times. */
const SLOW = 30_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ── The decision ──────────────────────────────────────────────────────────────────────────────── */

const NOW = Date.parse('2026-12-16T12:00:00Z');
const at = (ms) => new Date(ms).toISOString();
const ENDED = [
  'a line cut in half',
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'FAKE hello' }, timestamp: at(NOW - 3_600_000) }),
  JSON.stringify({
    type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE hi' }], stop_reason: 'end_turn' }, timestamp: at(NOW - 3_600_000),
  }),
].join('\n');

/** One that may close: idle an hour, an MCP server under it, nothing waiting. */
const quiet = (over = {}) => ({
  cli: 'agy', running: false, requests: 0, followUps: 0, queued: false, children: ['node /x/figma-mcp.sh'], activity: [NOW - 3_600_000], sessionId: 'FAKE-s', tail: null, crons: 0, ...over,
});

test('decideStructured: an idle agy closes, and so does an idle claude whose transcript ended its turn', () => {
  assert.equal(IDLE_MS, 30 * 60_000, 'the pane\'s thirty minutes, unless a test says otherwise');
  assert.equal(PASS_MS, 5 * 60_000);
  assert.equal(decideStructured(quiet(), NOW), '');
  assert.equal(decideStructured(quiet({ cli: 'claude', tail: ENDED }), NOW), '');
  // A claude with no session has had no message: there is no transcript to read, and nothing in one to wait for.
  assert.equal(decideStructured(quiet({ cli: 'claude', sessionId: '', tail: null }), NOW), '');
});

test('decideStructured: each refusal holds it', () => {
  const held = [
    [{ running: true }, 'a turn is running'],
    [{ requests: 1 }, 'a request is open'],
    [{ followUps: 2 }, 'a follow-up is queued'],
    [{ queued: true }, 'a message is queued'],
    [{ activity: [NOW - 3_600_000, NOW - 60_000] }, 'active in the last 30 minutes'],
    [{ activity: [NOW - 3_600_000, NaN] }, 'its last activity could not be read'],
    [{ activity: [] }, 'its last activity could not be read'],
    [{ children: ['node /x/figma-mcp.sh', 'npm run build'] }, 'something is running under the CLI'],
    [{ children: null }, 'its processes could not be read'],
    [{ cli: 'claude', tail: null }, 'its transcript could not be read'],
    [{ cli: 'claude', tail: ENDED, crons: 1 }, 'a cron has not been deleted'],
    [{
      cli: 'claude',
      tail: `${ ENDED }\n${ JSON.stringify({
        type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'FAKE-t1', name: 'Bash', input: {} }] }, timestamp: at(NOW - 3_500_000),
      }) }`,
    }, 'a tool call has no result yet'],
  ];

  for (const [over, why] of held) {
    assert.equal(decideStructured(quiet(over), NOW), why, JSON.stringify(over));
  }
  // An agy's transcript is not read: its own state says whether a turn runs.
  assert.equal(decideStructured(quiet({ tail: 'not JSON at all' }), NOW), '');
  // Mutations: drop any one of the checks above - its row closes instead.
});

test('decideStructured: thirty minutes to the second', () => {
  for (const [ago, why] of [[IDLE_MS - 1_000, 'active in the last 30 minutes'], [IDLE_MS, ''], [IDLE_MS + 1_000, '']]) {
    assert.equal(decideStructured(quiet({ activity: [NOW - ago] }), NOW), why, `${ ago } ms ago`);
  }
  // Mutation: `<` to `<=` - exactly thirty minutes stays.
});

test('readStructured: what the adapter and agents-api know, and nothing read that cannot be', () => {
  const adapter = {
    adapter:    'stream-json',
    updatedAt:  NOW - 900,
    eventAt:    NOW - 700,
    proc:       { pid: 30 },
    opts:       { home: '/nowhere-home', cwd: '/nowhere/conversations' },
    _activeTurn: null,
    state:      {
      phase: 'idle', activeRequests: [{ id: 1 }], queuedFollowUps: [{}, {}], sessionId: 'FAKE-s',
    },
  };
  const all = [{ pid: 31, parent: 30, args: 'node mcp' }, { pid: 32, parent: 31, args: 'sleep 9' }, { pid: 40, parent: 1, args: 'other' }];
  const read = readStructured(adapter, { queued: true, commandAt: NOW - 600, all });

  assert.deepEqual(read, {
    cli: 'claude', running: false, requests: 1, followUps: 2, queued: true, children: ['node mcp', 'sleep 9'], activity: [NOW - 900, NOW - 700, NOW - 600], sessionId: 'FAKE-s', spoken: false, tail: null, crons: 1, started: NaN, subagents: [],
  });
  // No turn and no transcript: never spoken to. A turn, or a transcript claude wrote, and it has been.
  assert.equal(readStructured({ ...adapter, state: { ...adapter.state, turns: [{ role: 'user' }] } }, { all }).spoken, true);
  assert.deepEqual(readStructured({ ...adapter, _activeTurn: {} }, { all }).running, true);
  assert.deepEqual(readStructured({ ...adapter, adapter: 'acp', _activePrompt: {} }, { all }).running, true);
  assert.deepEqual(readStructured({ ...adapter, state: { ...adapter.state, phase: 'working' } }, { all }).running, true);
  assert.deepEqual(readStructured(adapter, { all: null }).children, null, 'ps unread: kept');
  assert.deepEqual(readStructured({ ...adapter, _exited: true }, { all }).children, [], 'a CLI that has gone has nothing under it');
  assert.deepEqual(readStructured(adapter, { all }).activity, [NOW - 900, NOW - 700], 'no socket command: not a NaN');
  assert.equal(readStructured({ ...adapter, adapter: 'acp' }, { all }).cli, 'agy');
  assert.equal(readStructured({ ...adapter, adapter: 'acp' }, { all }).tail, null, 'agy\'s transcript is not read');
  // cronsIn answers 1 for a file it cannot read, as rest-idle.mjs does: a claude whose transcript is gone stays.
});

// A subagent's own transcript, beside the chat's: every line a sidechain's, as the CLI writes it.
const sideLine = (o) => JSON.stringify({ isSidechain: true, agentId: 'FAKE-v1', timestamp: at(NOW - 3_000_000), ...o });
const SUB_BUSY = [
  sideLine({ type: 'user', message: { content: 'FAKE verify' } }),
  sideLine({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'FAKE-b1', name: 'Bash', input: {} }] } }),
].join('\n');
const SUB_DONE = `${ SUB_BUSY }\n${ [
  sideLine({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'FAKE-b1', content: 'ok' }] } }),
  sideLine({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'FAKE done' }] } }),
].join('\n') }`;

test('decideStructured: a claude chat with a subagent still working stays, however quiet; one whose subagents are done, or died with an earlier claude, closes', () => {
  const started = NOW - 7_200_000;
  const chat = (...subagents) => decideStructured(quiet({ cli: 'claude', tail: ENDED, started, subagents }), NOW);

  assert.equal(chat({ id: 'FAKE-v1', wroteMs: NOW - 3_000_000, tail: SUB_BUSY }), 'subagent FAKE-v1 is still working');
  assert.equal(chat({ id: 'FAKE-v1', wroteMs: NOW - 3_000_000, tail: null }), 'subagent FAKE-v1 is still working', 'unread: kept');
  assert.equal(chat({ id: 'FAKE-v1', wroteMs: NOW - 3_000_000, tail: SUB_DONE }), '');
  assert.equal(chat({ id: 'FAKE-v1', wroteMs: started - 1_000, tail: SUB_BUSY }), '', 'an earlier claude\'s');
  assert.equal(chat(), '');
  // Mutation: the subagent check left out of decideStructured - the first row closes.
});

test('readStructured: the subagents beside the chat\'s transcript, against when its claude started by ps', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-sub-'));
  const cwd = '/nowhere/conversations';
  const sub = path.join(home, '.claude', 'projects', projectKey(cwd), 'FAKE-s', 'subagents');
  const adapter = {
    adapter: 'stream-json', updatedAt: NOW - 3_600_000, proc: { pid: 30 }, opts: { home, cwd }, state: { phase: 'idle', sessionId: 'FAKE-s', turns: [{ role: 'user' }] },
  };
  const all = [{ pid: 30, parent: 1, elapsed: 7_200, args: 'claude -p' }];

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, '..', '..', 'FAKE-s.jsonl'), ENDED);
  fs.writeFileSync(path.join(sub, 'agent-FAKE-v1.jsonl'), SUB_BUSY);
  fs.utimesSync(path.join(sub, 'agent-FAKE-v1.jsonl'), (NOW - 3_000_000) / 1000, (NOW - 3_000_000) / 1000);
  const read = readStructured(adapter, { all, now: NOW });

  assert.equal(read.started, NOW - 7_201_000, 'at the earliest second');
  assert.deepEqual(read.subagents.map((s) => [s.id, s.wroteMs, s.tail === SUB_BUSY]), [['FAKE-v1', NOW - 3_000_000, true]]);
  assert.equal(decideStructured(read, NOW), 'subagent FAKE-v1 is still working');
  assert.deepEqual(readStructured({ ...adapter, _exited: true }, { all, now: NOW }).subagents, [], 'an exited claude\'s went with it');
  assert.deepEqual(readStructured(adapter, { all: null, now: NOW }).subagents, [], 'ps unread, which keeps it anyway');
  // Mutations: started not from ps; subagents never read; an exited claude's read.
});

test('chatSocketMessage takes `warm` with an id and nothing else', () => {
  assert.ok(CHAT_SOCKET_COMMANDS.includes('warm'));
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'warm' })), { cmd: 'warm' });
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'warm', cmdId: 'w-1' })), { cmd: 'warm', cmdId: 'w-1' });
  assert.equal(chatSocketMessage(JSON.stringify({ cmd: 'warm', text: 'FAKE' })), null);
  assert.equal(chatSocketMessage(JSON.stringify({ cmd: 'warm', cmdId: 'w-2', adapter: 'acp' })), null);
  // Mutation: leave `warm` out of the list - the first two are null.
});

test('a dropped socket on a page in view is tried again within 5 s; one out of view, or refused, waits as before', () => {
  const steps = (visible) => [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => chatSocketRetry({ attempt, random: 1, visible }));

  assert.equal(CHAT_SOCKET_RETRY_VISIBLE_MS, 5_000);
  assert.deepEqual(steps(true), [1000, 2000, 4000, 5000, 5000, 5000, 5000, 5000]);
  assert.deepEqual(steps(false), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  assert.equal(chatSocketRetry({ attempt: 9, random: 0, visible: true }), 2500, 'still spread over the upper half');
  assert.equal(chatSocketRetry({ attempt: 1, refused: chatSocketRefusal({ status: 429 }).frame, random: 1, visible: true }), CHAT_SOCKET_RETRY_LONGEST_MS);
  // One that names its wait (a seed without the route: 5 s) is not asked sooner, and in view stops doubling there.
  const lacking = chatSocketRefusal({ status: 404, lacking: true }).frame;

  assert.deepEqual([true, false].map((visible) => chatSocketRetry({
    attempt: 6, refused: lacking, random: 1, visible,
  })), [5000, 32000]);
  assert.equal(chatSocketRetry({ attempt: 1, refused: lacking, random: 0, visible: true }), 5000);
  assert.equal(chatSocketRetry({ attempt: 1, refused: chatSocketRefusal({ status: 400, error: 'Bad sub.' }).frame, visible: true }), -1);
  // Mutations: cap a refusal that names no wait - the 429 waits 5 s; no cap - attempt 4 waits 8 s.
});

/* ── CC-1: a close says why, in process ───────────────────────────────────────────────────────── */

function fakeProc({ take = () => {} } = {}) {
  const proc = new EventEmitter();
  let buf = '';
  let exited = false;

  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4343;
  proc.stdin = new Writable({
    write(chunk, enc, done) {
      buf += chunk.toString('utf8');
      for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);

        buf = buf.slice(i + 1);
        const msg = JSON.parse(line);
        const say = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);

        // claude's answer to the start's initialize (claude-stream-adapter.mjs, _answered).
        if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
          say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
        } else {
          take(msg, say);
        }
      }
      setImmediate(done);
    },
  });
  proc.kill = (sig) => {
    if (sig !== 'SIGINT' && !exited) {
      exited = true;
      proc.stdout.end();
      proc.emit('exit', 0, null);
      proc.emit('close', 0, null);
    }
  };
  proc.stdin.on('finish', () => setImmediate(proc.kill));

  return proc;
}

function acpAnswering() {
  return fakeProc({
    take: (msg, send) => {
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.id !== undefined) {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'unit-idle' } });
      }
    },
  });
}

const RUNTIMES = {
  'stream-json': (opts) => new ClaudeStreamAdapter({ ...opts, spawn: () => fakeProc() }),
  acp:           (opts) => new AgyAcpAdapter({ ...opts, spawn: () => acpAnswering(), isLockHeld: () => false }),
};

/** A manager over a scratch sessions folder, one conversation attached, and every frame its subscriber saw. */
async function attached(mode, id) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-idle-unit-'));
  const mgr = new ProviderAdapterManager({ sessionsDir: dir });
  const seen = [];

  mgr.register(mode, RUNTIMES[mode]);
  mgr.subscribe(id, (msg) => seen.push(msg));
  await mgr.attach(id, { adapter: mode });

  return { dir, mgr, seen };
}

for (const mode of ['stream-json', 'acp']) {
  test(`${ mode }: a close with a reason is a rest, and one without is today's close`, async(t) => {
    for (const reason of ['idle', 'rest', undefined]) {
      const { dir, mgr, seen } = await attached(mode, `agent-${ reason || 'none' }`);

      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      await mgr.close(`agent-${ reason || 'none' }`, reason ? { reason } : {});
      const state = seen.filter((m) => m.kind === 'adapter_state').at(-1).state;
      const closed = seen.filter((m) => m.event?.type === ADAPTER_EVENT_TYPES.SESSION_CLOSED);

      assert.equal(state.phase, 'gone');
      assert.deepEqual(closed.map((m) => m.event.reason), [reason || 'closed'], `${ reason }: one SESSION_CLOSED`);
      if (reason) {
        assert.equal(state.resting, true);
        assert.equal(state.closedReason, reason);
      } else {
        assert.equal('resting' in state, false, 'a close is not a rest');
        assert.equal('closedReason' in state, false);
      }
    }
  });
}

test('the base adapter closes the same way, and its clock moves with its state', async() => {
  class Bare extends ProviderAdapter {}
  const plain = new Bare({ id: 'agent-b1', adapter: 'acp' });
  const rested = new Bare({ id: 'agent-b2', adapter: 'acp' });
  const reasons = [];

  plain.on('event', (e) => reasons.push(e.reason));
  rested.on('event', (e) => reasons.push(e.reason));
  await plain.close();
  await rested.close('rest');
  assert.deepEqual(reasons, ['closed', 'rest']);
  assert.equal(plain.state.resting, undefined);
  assert.deepEqual([rested.state.resting, rested.state.closedReason, rested.state.phase], [true, 'rest', 'gone']);
  const before = rested.updatedAt;

  await sleep(5);
  rested.updateState({ model: 'FAKE-model' });
  assert.ok(rested.updatedAt > before, 'a state change is activity');
  rested.updateState({ resting: false });
  assert.equal('resting' in rested.state, false);
});

test('a structured attach takes `.resting` off; a failed one leaves it, and `starting` is the attach in flight', async(t) => {
  const { dir, mgr } = await attached('stream-json', 'agent-r0');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'agent-r1.resting'), 'then\n');
  const going = mgr.attach('agent-r1', { adapter: 'stream-json' });

  assert.ok(mgr.starting('agent-r1'), 'in flight');
  await going;
  assert.equal(mgr.starting('agent-r1'), null);
  assert.equal(fs.existsSync(path.join(dir, 'agent-r1.resting')), false);
  mgr.register('acp', () => new AgyAcpAdapter({ id: 'agent-r2', spawn: () => acpAnswering(), isLockHeld: () => false }));
  fs.writeFileSync(path.join(dir, 'agent-r2.resting'), 'then\n');
  await assert.rejects(mgr.attach('agent-r2', { adapter: 'acp', createIfMissing: false }));
  assert.equal(fs.existsSync(path.join(dir, 'agent-r2.resting')), true, 'still resting');
});

/* ── agents-api, for real ──────────────────────────────────────────────────────────────────────── */

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function sessionsShAt(root, seedDir) {
  const real = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8');
  const moved = real
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ root }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seedDir }/sessions.sh`);

  assert.ok(!/\/workspace\//.test(moved.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')), 'no line of the copy names the pod\'s /workspace');

  return moved;
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

// As long as a loaded run (the full suite, six at once) needs for what is coming: a wait is never the thing tested.
async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(20);
  }
}

/**
 * A fake `claude` for stream-json: it logs each start and each user line it reads to `<log>/<id>.claude.log`.
 * `<log>/<id>.mode` `exits` exits 1 at its start with words of its own, answering nothing; `slow-init` answers the
 * start's initialize in 800 ms. Both fakes keep a child while `<log>/<id>.hold` is there (`hold`).
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const log = (o) => fs.appendFileSync(path.join(process.env.FAKE_LOG_DIR, id + '.claude.log'), JSON.stringify(o) + '\\n');
let mode = 'normal';
try { mode = fs.readFileSync(path.join(process.env.FAKE_LOG_DIR, id + '.mode'), 'utf8').trim(); } catch {}
log({ spawn: process.argv.slice(2), pid: process.pid });
// <log>/<id>.hold: a child under the CLI while the file is there, which the idle pass reads as work and never rests.
const holding = path.join(process.env.FAKE_LOG_DIR, id + '.hold');
if (fs.existsSync(holding)) require('node:child_process').spawn('sh', ['-c', 'while [ -f "$0" ]; do sleep 0.05; done', holding], { stdio: 'ignore' });
if (mode === 'exits') {
  process.stderr.write('FAKE claude: no way to start here\\n');
  process.exit(1);
}
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  // claude answers the start's initialize (claude-stream-adapter.mjs, _answered) before any message.
  if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {
    const answer = () => { log({ answered: 'initialize' }); send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }); };
    if (mode === 'slow-init') setTimeout(answer, 800); else answer();
    return;
  }
  if (msg.type !== 'user') return;
  const text = (msg.message.content || []).map((b) => b.text || '').join('');
  log({ said: text });
  // As claude does: the message said back as it is read (--replay-user-messages), the turn's answer a moment later.
  if (process.argv.includes('--replay-user-messages')) send({ ...msg, isReplay: true });
  setTimeout(() => {
    send({ type: 'system', subtype: 'init', session_id: 'claude-' + id, model: 'fake-model' });
    send({ type: 'result', subtype: 'success', session_id: 'claude-' + id, result: 'Fake' });
  }, 50);
});
`;

/** A fake `agy acp`, logging each method; `<log>/<id>.mode` `fail-reopen` fails resume and load, `slow-init` answers initialize in 800 ms. */
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const dir = process.env.FAKE_LOG_DIR;
const log = (o) => fs.appendFileSync(path.join(dir, id + '.agy.log'), JSON.stringify(o) + '\\n');
let mode = 'normal';
try { mode = fs.readFileSync(path.join(dir, id + '.mode'), 'utf8').trim(); } catch {}
// <log>/<id>.hold: a child under the CLI while the file is there, which the idle pass reads as work and never rests.
const holding = path.join(process.env.FAKE_LOG_DIR, id + '.hold');
if (fs.existsSync(holding)) require('node:child_process').spawn('sh', ['-c', 'while [ -f "$0" ]; do sleep 0.05; done', holding], { stdio: 'ignore' });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (!msg.method) return;
  log({ method: msg.method, hidden: process.env.AGY_CLI_HIDE_ACCOUNT_INFO || '' });
  if (msg.method === 'initialize') {
    setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, sessionCapabilities: { resume: {}, close: {}, load: {} } } }), mode === 'slow-init' ? 800 : 0);
  } else if ((msg.method === 'session/resume' || msg.method === 'session/load') && mode === 'fail-reopen') {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'Session not found' } });
  } else if (msg.method.startsWith('session/') && msg.method !== 'session/prompt') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'acp-new-' + id } });
    if (msg.method === 'session/close') setTimeout(() => process.exit(0), 20);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

const SEED_MODULES = [
  'seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs',
  'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-adapter.mjs', 'seed/agent/removal-asks.mjs', 'seed/agent/claude-stream-connection.mjs',
  'seed/agent/structured-idle.mjs', 'seed/agent/rest-idle.mjs', 'agy-state.mjs', 'agy-listing.mjs',
  'seed/claude-platform-env.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs',
  'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs',
  'dev-api/ws-frame.mjs',
];

let tmp;
let api;

/**
 * agents-api over the test's folder, started again by `relaunch` over the same folder. `idle` is its idle clock: IDLE
 * for the tests of the clock, and an hour for the rest, which no idle pass may race however loaded the run is.
 */
async function startAgents({ name = 'agents', idle = IDLE } = {}) {
  const root = path.join(tmp, name);
  const seed = path.join(root, 'seed');
  const w = path.join(root, 'agent');
  const home = path.join(w, '.home');
  const logs = path.join(root, 'logs');
  const bin = path.join(root, 'bin');

  for (const d of [seed, logs, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(home, '.local/bin'), path.join(root, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const file of SEED_MODULES) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  write(path.join(seed, 'sessions.sh'), sessionsShAt(w, seed));
  write(path.join(seed, 'shell.sh'), `#!/bin/sh\necho "$*" >> ${ logs }/shell.log\n`);
  // Each structured start's preparation (A5), counted: one start, one run.
  // `<log>/slow`: a refresh that takes 400 ms, so a second caller lands while the first start is still preparing.
  write(path.join(seed, 'rancher-credential.sh'), `#!/bin/sh\n[ -f ${ logs }/slow ] && sleep 0.4\necho "$1" >> ${ logs }/credential.log\n`);
  write(path.join(seed, 'pty-relay.py'), 'import sys\nsys.exit(0)\n');
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(home, '.local/bin/claude'), FAKE_CLAUDE);
  write(path.join(home, '.local/bin/agy'), FAKE_AGY);
  write(path.join(root, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(root, 'token'), TOKEN, 0o600);

  const agents = {
    w, home, logs, stderr: '', child: null, port: 0,
  };

  agents.launch = async() => {
    const port = await freePort();
    const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
      env: {
        ...process.env,
        PATH:                          `${ bin }:${ process.env.PATH }`,
        AGY_BIN:                       path.join(home, '.local/bin/agy'),
        CLAUDE_BIN:                    path.join(home, '.local/bin/claude'),
        FAKE_LOG_DIR:                  logs,
        STATE_API_PORT:                String(port),
        STATE_API_SEED:                seed,
        STATE_API_TOKEN_FILE:          path.join(root, 'token'),
        STATE_API_AGENT_ROOT:          w,
        STATE_API_WORKSPACES:          path.join(root, 'workspaces'),
        STATE_API_PROC:                path.join(root, 'proc'),
        STATE_API_STRUCTURED_IDLE_MS:  String(idle),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    child.stderr.on('data', (chunk) => {
      agents.stderr += chunk.toString('utf8');
    });
    Object.assign(agents, { child, port });
    await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
  };
  agents.stop = () => new Promise((resolve) => {
    if (agents.child.exitCode !== null) {
      return resolve();
    }
    agents.child.on('exit', resolve);
    agents.child.kill('SIGKILL');
  });
  agents.post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ agents.port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  agents.get = async(route) => {
    const res = await fetch(`http://127.0.0.1:${ agents.port }${ route }`, { headers: { 'x-state-token': TOKEN } });

    return { status: res.status, body: await res.json() };
  };
  agents.made = async(body = {}) => {
    const made = await agents.post('/conversations/new', body);

    assert.equal(made.status, 200, JSON.stringify(made.body));

    return made.body.id;
  };
  agents.file = (rel) => {
    try {
      return fs.readFileSync(path.join(w, rel), 'utf8');
    } catch {
      return null;
    }
  };
  agents.log = (id, cli) => {
    try {
      return fs.readFileSync(path.join(logs, `${ id }.${ cli }.log`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  agents.credentials = () => (fs.existsSync(path.join(logs, 'credential.log')) ? fs.readFileSync(path.join(logs, 'credential.log'), 'utf8').split('\n').filter(Boolean).length : 0);
  agents.chat = (id, over = {}) => {
    const url = `ws://127.0.0.1:${ agents.port }/conversations/chat?id=${ id }&${ chatSocketQuery({
      off: 0, soff: 0, sub: '', proj: PROJ, home, cli: 'claude', adapter: 'stream-json', ...over,
    }) }`;
    const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
    const seen = { ws, frames: [] };

    const had = pageTurns();

    ws.onmessage = (event) => seen.frames.push(had({ ...JSON.parse(event.data), at: Date.now() }));
    ws.onerror = () => {};
    seen.send = (value) => ws.send(JSON.stringify(value));
    seen.find = (check, what, ms) => until(() => seen.frames.find(check), what, ms);
    seen.ack = (cmdId, ms) => seen.find((f) => f.kind === 'adapter_ack' && f.cmdId === cmdId, `the ack of ${ cmdId }`, ms);
    seen.states = () => seen.frames.filter((f) => f.kind === 'adapter_state').map((f) => f.state);

    return seen;
  };
  /** A claude conversation that has run and was rested: its flag, its session, a transcript of two turns, `.resting`. */
  agents.restingClaude = async() => {
    const id = await agents.made({ adapter: 'stream-json' });
    const sid = `FAKE-sid-${ id }`;
    const transcript = path.join(home, '.claude', 'projects', projectKey(path.join(w, 'conversations')), `${ sid }.jsonl`);
    const stamp = at(Date.now() - 3_600_000);

    write(transcript, [
      { type: 'user', message: { role: 'user', content: 'FAKE earlier question' }, timestamp: stamp },
      {
        type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE earlier answer' }], stop_reason: 'end_turn' }, timestamp: stamp,
      },
    ].map((o) => JSON.stringify(o)).join('\n').concat('\n'), 0o644);
    write(path.join(w, 'sessions', `${ id }.id`), `${ sid }\n`, 0o644);
    write(path.join(w, 'sessions', `${ id }.resting`), `${ stamp }\n`, 0o644);

    return id;
  };
  await agents.launch();

  return agents;
}

const resting = (id, a = api) => fs.existsSync(path.join(a.w, 'sessions', `${ id }.resting`));
/** When agents-api rested it, by its own clock (`.resting` holds the time): what the idle tests bound, not a wall race. */
const restedAt = (id, a = api) => Date.parse(fs.readFileSync(path.join(a.w, 'sessions', `${ id }.resting`), 'utf8').trim());
const registered = (id, a = api) => {
  try {
    return id in JSON.parse(fs.readFileSync(path.join(a.w, 'sessions', '.structured-active.json'), 'utf8')).sessions;
  } catch {
    return false;
  }
};
const listedResting = async(id, a = api) => (await a.get(`/conversations/one?id=${ id }`)).body.conversation?.resting === true;
/**
 * Work under the conversation's CLI from its start until `release`: no idle pass rests it meanwhile, however late the
 * run is, so what a test checks while it runs never races the idle clock. Its activity is its own, as before.
 */
const hold = (id, a = api) => {
  const file = path.join(a.logs, `${ id }.hold`);

  write(file, 'held\n', 0o644);

  return () => fs.rmSync(file, { force: true });
};
// The agents-api of the tests that are not about the idle clock.
let calm;

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-idle-'));
  fs.chmodSync(tmp, 0o755);
  api = await startAgents();
  calm = await startAgents({ name: 'calm', idle: 3_600_000 });
});

after(async() => {
  await api?.stop();
  await calm?.stop();
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('an idle agent is rested: its chat says idle, `.resting` is written, the listing says resting, and a restart leaves it', async() => {
  const id = await api.made({ adapter: 'acp' });
  const release = hold(id);
  const startedAt = Date.now();

  assert.equal((await api.post('/conversations/start', { id, adapter: 'acp' })).status, 200);
  assert.ok(registered(id), 'running, and recorded for a restart');
  // What its CLI's hook writes (chat-hook.mjs, MC_SESSION), which is what the listing lists a conversation by.
  write(path.join(api.w, 'sessions', `${ id }.state.json`), `${ JSON.stringify({ event: 'Stop', at: new Date().toISOString() }) }\n`, 0o644);
  const chat = api.chat(id, { adapter: 'acp', cli: 'agy' });
  // A tab left open asks for reads and is answered; none of that is somebody doing something.
  let n = 0;
  const asking = setInterval(() => chat.ws.readyState === 1 && chat.send({ ask: ++n }), 200);

  await chat.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the chat to attach');
  release();
  try {
    await until(() => resting(id), 'the idle pass to rest it', SLOW);
  } finally {
    clearInterval(asking);
  }
  assert.ok(restedAt(id) - startedAt >= IDLE, 'not before its thirty minutes');
  const rested = await chat.find((f) => f.kind === 'adapter_state' && f.state.resting, 'the rested state');

  assert.deepEqual([rested.state.phase, rested.state.closedReason], ['gone', 'idle']);
  // Sent just after the rested state (closedAs), so waited for: a loaded run can read the one frame without the other.
  await chat.find((f) => f.event?.type === ADAPTER_EVENT_TYPES.SESSION_CLOSED && f.event.reason === 'idle', 'the close, said as idle');
  // Logged once the close is done, which is after `.resting` and the chat's state.
  await until(() => new RegExp(`RESTED ${ id } acp idle`).test(api.stderr), 'its RESTED line');
  assert.equal(registered(id), false, 'the registry lost it');
  await until(() => listedResting(id), 'the listing to say resting');
  chat.ws.close();
  const starts = api.log(id, 'agy').filter((l) => l.method === 'initialize').length;

  await api.stop();
  await api.launch();
  await until(() => listedResting(id), 'the listing after the restart to say resting');
  // Not restored because the registry lost it (above); this is a second look, a while after agents-api is up.
  await sleep(600);
  assert.equal(api.log(id, 'agy').filter((l) => l.method === 'initialize').length, starts, 'not restored');
  // Mutations: skip writing `.resting` - neither the file nor the listing; keep the registry entry - `registered`;
  // count asks or anything sent on the socket as activity - it never rests; close with no reason - no `idle`.
});

test('`/conversations/rest` on a structured conversation rests it with the reason `rest`', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'stream-json' });
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'the chat to attach');
  assert.equal((await api.post('/conversations/rest', { id })).status, 200);
  const rested = await chat.find((f) => f.kind === 'adapter_state' && f.state.resting, 'the rested state');

  assert.equal(rested.state.closedReason, 'rest');
  assert.ok(resting(id, api));
  // Logged once the close is done, which is after the chat's state.
  await until(() => new RegExp(`RESTED ${ id } stream-json rest`).test(api.stderr), 'its RESTED line');
  chat.ws.close();
  // Mutation: drop the reason - no `resting` in the state.
});

test('an agy that was ended with its question open asks nobody anything once its chat is up again', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'acp' });
  const sid = `FAKE-agy-${ id }`;
  const steps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'FAKE ask me' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'FAKE which?', options: ['a', 'b'] }] } }] },
  ];

  write(path.join(api.w, 'sessions', `${ id }.id`), `${ sid }\n`, 0o644);
  write(path.join(api.w, '.home', '.gemini', 'antigravity-cli', 'brain', sid, '.system_generated', 'logs', 'transcript.jsonl'), steps.map((s) => JSON.stringify(s)).join('\n'), 0o644);
  assert.equal((await api.post('/conversations/start', { id, adapter: 'acp' })).status, 200);
  const one = async() => (await api.get(`/conversations/one?id=${ id }`)).body.conversation;

  await until(async() => (await one())?.alive, 'the listing to have it up');
  assert.notEqual((await one()).state, 'input', 'its transcript never gets an answer, and no card is open to give one');
  // Mutation: readIdentity's `asking` for a structured chat too - `input`, with nothing to answer.
});

test('a socket on a resting chat shows its transcript and starts nothing; interrupt is idle; a send starts it once', async() => {
  const api = calm;

  const id = await api.restingClaude();
  const chat = api.chat(id);
  const first = await chat.find((f) => f.kind === 'adapter_state', 'its state');

  assert.deepEqual([first.state.phase, first.state.resting, first.state.closedReason, first.state.adapter], ['gone', true, 'rest', 'stream-json']);
  assert.deepEqual(first.state.turns.map((t) => t.text), ['FAKE earlier question', 'FAKE earlier answer']);
  chat.send({ cmd: 'interrupt', cmdId: 'i-1' });
  const stopped = await chat.ack('i-1');

  assert.deepEqual([stopped.ok, stopped.idle], [true, true]);
  await sleep(400);
  assert.deepEqual(api.log(id, 'claude'), [], 'no claude for opening it, or for a stop');
  assert.ok(resting(id, api));
  chat.send({ cmd: 'send_turn', cmdId: 's-1', text: 'FAKE after the rest' });
  assert.equal((await chat.ack('s-1')).ok, true);
  await until(() => api.log(id, 'claude').some((l) => l.said === 'FAKE after the rest'), 'claude to read it');
  await sleep(200);
  const log = api.log(id, 'claude');

  assert.equal(log.filter((l) => l.spawn).length, 1, 'one claude');
  assert.match(log.find((l) => l.spawn).spawn.join(' '), new RegExp(`--resume FAKE-sid-${ id }\\b`), 'its own session');
  assert.equal(log.filter((l) => l.said).length, 1, 'said once');
  assert.equal(resting(id, api), false, 'not resting now');
  // Not said waking by agents-api, as a send to an agent that went is (10046): the page says it waking itself, and a
  // start failing before it has an adapter would say nothing after.
  assert.equal(chat.frames.some((f) => f.state?.waking), false);
  // What the page gates `warm` on: the first frame says it, and so does every state; nothing else carries it.
  const FEATURES = ['adapter-at-birth', 'warm'];

  assert.deepEqual(chat.frames[0].features, FEATURES, 'the first frame');
  assert.ok(chat.frames.filter((f) => f.kind === 'adapter_state').every((f) => JSON.stringify(f.features) === JSON.stringify(FEATURES)));
  assert.ok(chat.frames.slice(1).some((f) => f.kind !== 'adapter_state'));
  assert.ok(chat.frames.slice(1).filter((f) => f.kind !== 'adapter_state').every((f) => !('features' in f)));
  chat.ws.close();
  // Mutations: attach on open anyway - a claude before any command; leave out `turns`; attach for interrupt; keep
  // `.resting` on attach; no features on a later state.
});

test('a resting chat with a long transcript shows its end, then all of it; woken, its agent has all of it too, and no old message is sent', async() => {
  const api = calm;
  const id = await api.restingClaude();
  const transcript = path.join(api.home, '.claude', 'projects', projectKey(path.join(api.w, 'conversations')), `FAKE-sid-${ id }.jsonl`);
  const stamp = at(Date.now() - 3_600_000);

  // One answer longer than the end a first paint reads: what came before it is out of that.
  fs.appendFileSync(transcript, `${ [
    { type: 'user', message: { role: 'user', content: 'FAKE later question' }, timestamp: stamp },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(2_200_000) }] }, timestamp: stamp },
    { type: 'user', message: { role: 'user', content: 'FAKE last question' }, timestamp: stamp },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE last answer' }], stop_reason: 'end_turn' }, timestamp: stamp },
  ].map((o) => JSON.stringify(o)).join('\n') }\n`);
  const asked = (state) => state.turns.filter((t) => t.role === 'user').map((t) => t.text);
  const ALL = ['FAKE earlier question', 'FAKE later question', 'FAKE last question'];
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state' && asked(f.state).length === 3, 'all of it');
  assert.deepEqual(chat.states().map(asked), [['FAKE last question'], ALL]);
  assert.ok(chat.states().every((s) => s.phase === 'gone' && s.resting === true));
  assert.deepEqual(api.log(id, 'claude'), [], 'nothing started for it');
  chat.send({ cmd: 'send_turn', cmdId: 's-long', text: 'FAKE after the rest' });
  assert.equal((await chat.ack('s-long')).ok, true);
  await chat.find((f) => f.kind === 'adapter_state' && !f.state.resting && asked(f.state).length === 4, 'the agent\'s own state with all of it');
  assert.deepEqual(asked(chat.states().at(-1)), [...ALL, 'FAKE after the rest']);
  assert.equal(api.log(id, 'claude').filter((l) => l.said).length, 1);
  chat.ws.close();
});

test('warm starts a resting chat with no turn: resting, waking, then its own state; with something kept for it, nothing', async() => {
  const api = calm;

  const id = await api.restingClaude();

  write(path.join(api.w, '.queue', id), 'FAKE kept message', 0o644);
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  // Whoever has only begun to write would have it delivered, maybe while writing against it (capacity spec, G2).
  chat.send({ cmd: 'warm', cmdId: 'w-0' });
  const refused = await chat.ack('w-0');

  assert.deepEqual([refused.ok, refused.kept, resting(id, api)], [true, true, true]);
  assert.equal(chat.states().some((s) => s.waking === true), false, 'and it is not said to wake');
  assert.equal(api.file(`.queue/${ id }`), 'FAKE kept message', 'the queue is the start\'s, not the warm\'s');
  fs.rmSync(path.join(api.w, '.queue', id));
  chat.send({ cmd: 'warm', cmdId: 'w-1' });
  const acked = await chat.ack('w-1');

  assert.equal(acked.ok, true, acked.error);
  const states = chat.states();
  const waking = states.findIndex((s) => s.waking === true);

  assert.equal(states[0].resting, true);
  assert.ok(waking > 0, 'waking after resting');
  assert.deepEqual([states[waking].phase, states[waking].resting], ['gone', false]);
  const after = states.slice(waking + 1);

  assert.ok(after.length && after.every((s) => s.waking === undefined), 'its own state, with no waking');
  assert.equal(after.at(-1).phase, 'idle');
  assert.equal(after.at(-1).turns.length, 2, 'with its history');
  assert.equal(resting(id, api), false);
  await until(() => api.log(id, 'claude').some((l) => l.spawn), 'claude to start');
  chat.send({ cmd: 'warm', cmdId: 'w-2' });
  assert.deepEqual([(await chat.ack('w-2')).ok, (await chat.ack('w-2')).already], [true, true]);
  await sleep(300);
  assert.equal(api.log(id, 'claude').filter((l) => l.spawn).length, 1, 'a second warm starts nothing');
  assert.equal(api.log(id, 'claude').some((l) => l.said), false, 'no turn');
  chat.ws.close();
  // Mutations: send a turn; skip the waking state; keep `.resting`; attach again on the second warm; start it although
  // something is kept.
});

test('a socket opened while a warm wakes a resting chat says waking at once, and waits on that start: one claude, one preparation (10046)', async(t) => {
  const api = calm;

  const id = await api.restingClaude();
  const first = api.chat(id);

  write(path.join(api.logs, 'slow'), '', 0o644);
  t.after(() => fs.rmSync(path.join(api.logs, 'slow'), { force: true }));
  await first.find((f) => f.kind === 'adapter_state', 'its resting state');
  const prepared = api.credentials();

  first.send({ cmd: 'warm', cmdId: 'w-9' });
  await first.find((f) => f.state?.waking, 'the waking state');
  const opened = Date.now();
  const second = api.chat(id);
  const state = await second.find((f) => f.kind === 'adapter_state', 'its first state');

  assert.ok(Date.now() - opened < 1_000);
  assert.deepEqual([state.state.waking, state.state.resting], [true, false], 'waking, not at rest');
  assert.equal((await first.ack('w-9')).ok, true);
  await second.find((f) => f.state?.phase === 'idle', 'the agent');
  await sleep(200);
  assert.equal(api.log(id, 'claude').filter((l) => l.spawn).length, 1, 'one claude');
  assert.equal(api.credentials() - prepared, 1, 'one preparation');
  first.ws.close();
  second.ws.close();
});

test('a send 50 ms after a warm waits on the same start: one claude, one turn, one preparation', async(t) => {
  const api = calm;

  const id = await api.restingClaude();
  const chat = api.chat(id);

  write(path.join(api.logs, 'slow'), '', 0o644);
  t.after(() => fs.rmSync(path.join(api.logs, 'slow'), { force: true }));

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  const prepared = api.credentials();

  chat.send({ cmd: 'warm', cmdId: 'w-3' });
  await sleep(50);
  chat.send({ cmd: 'send_turn', cmdId: 's-3', text: 'FAKE while waking' });
  const sent = await chat.ack('s-3');
  const warmed = await chat.ack('w-3');

  assert.equal(sent.ok, true, sent.error);
  assert.ok(chat.frames.indexOf(sent) > chat.frames.indexOf(warmed), 'acked after the start');
  await until(() => api.log(id, 'claude').some((l) => l.said), 'claude to read it');
  await sleep(200);
  assert.equal(api.log(id, 'claude').filter((l) => l.spawn).length, 1);
  assert.equal(api.log(id, 'claude').filter((l) => l.said === 'FAKE while waking').length, 1);
  assert.equal(api.credentials() - prepared, 1, 'the credential refreshed once for the one start');
  chat.ws.close();
  // Mutation: each caller starts on its own (no `wakes`) - two preparations.
});

test('a send while another start is attaching waits on that start, and prepares nothing of its own', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'acp' });

  write(path.join(api.w, 'sessions', `${ id }.id`), 'acp-old-1\n', 0o644);
  write(path.join(api.w, 'sessions', `${ id }.resting`), 'then\n', 0o644);
  write(path.join(api.logs, `${ id }.mode`), 'slow-init', 0o644);
  const chat = api.chat(id, { adapter: 'acp', cli: 'agy' });

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  const prepared = api.credentials();
  const start = api.post('/conversations/start', { id, adapter: 'acp' });

  await until(() => api.log(id, 'agy').some((l) => l.method === 'initialize'), 'the start to be attaching');
  chat.send({ cmd: 'send_turn', cmdId: 's-6', text: 'FAKE during the start' });
  const sent = await chat.ack('s-6');

  assert.equal(sent.ok, true, sent.error);
  assert.equal((await start).status, 200);
  // The ack says agents-api wrote the turn; the fake logs it once it has read it, which load can put after the ack.
  await until(() => api.log(id, 'agy').some((l) => l.method === 'session/prompt'), 'agy to read the turn');
  assert.deepEqual(api.log(id, 'agy').map((l) => l.method), ['initialize', 'session/load', 'session/prompt'], 'one agy, the turn after its session');
  assert.equal(api.credentials() - prepared, 1, 'the start\'s preparation only');
  chat.ws.close();
  // Mutation: wake without `starting()` - it takes the adapter before its session is open, or prepares a second time.
});

test('ST-9: a claude that exits at its start acks the warm start-failed with its words, after a resting state, never idle', async() => {
  const api = calm;

  const id = await api.restingClaude();

  write(path.join(api.logs, `${ id }.mode`), 'exits', 0o644);
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  chat.send({ cmd: 'warm', cmdId: 'w-x' });
  const acked = await chat.ack('w-x');

  assert.deepEqual([acked.ok, acked.code], [false, 'start-failed']);
  assert.match(acked.error, /FAKE claude: no way to start here/, 'claude\'s own words, for the log');
  const states = chat.frames.slice(0, chat.frames.indexOf(acked)).filter((f) => f.kind === 'adapter_state').map((f) => f.state);
  const waking = states.findIndex((s) => s.waking === true);

  assert.ok(waking > 0, 'waking');
  assert.equal(states.slice(waking).some((s) => s.phase === 'idle'), false, 'never said to be up');
  assert.deepEqual([states.at(-1).resting, states.at(-1).waking], [true, undefined], 'resting again before the ack');
  assert.ok(resting(id, api), '`.resting` stays');
  assert.equal(chat.frames.some((f) => f.kind === 'adapter_event' && f.event?.type === 'error'), false, 'no error line: the status row says it');
  // A warm again is another start, and fails the same way: nothing is left half-started.
  chat.send({ cmd: 'warm', cmdId: 'w-y' });
  assert.deepEqual([(await chat.ack('w-y')).ok, api.log(id, 'claude').filter((l) => l.spawn).length], [false, 2]);
  chat.ws.close();
  // Mutations: idle before the answer; no start-failed code; no state before the ack - each fails.
});

test('a warm is acked once claude has answered its start, and an ask meanwhile is answered with no state', async() => {
  const api = calm;

  const id = await api.restingClaude();

  write(path.join(api.logs, `${ id }.mode`), 'slow-init', 0o644);
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  const sentAt = Date.now();

  chat.send({ cmd: 'warm', cmdId: 'w-s' });
  await until(() => api.log(id, 'claude').some((l) => l.spawn), 'claude to start');
  chat.send({ ask: 41 });
  const asked = await chat.find((f) => f.asked === 41, 'the answer to ask 41');
  const acked = await chat.ack('w-s');
  const answeredAt = Date.now();

  assert.equal(acked.ok, true, acked.error);
  assert.equal(asked.kind, 'same', 'not the state it was made with');
  assert.ok(answeredAt - sentAt >= 800, `acked ${ answeredAt - sentAt } ms after the warm, claude answering in 800`);
  assert.deepEqual(api.log(id, 'claude').map((l) => Object.keys(l)[0]), ['spawn', 'answered']);
  const states = chat.frames.slice(0, chat.frames.indexOf(acked)).filter((f) => f.kind === 'adapter_state').map((f) => f.state);
  const idle = states.findIndex((s) => s.phase === 'idle');

  assert.ok(idle > states.findIndex((s) => s.waking === true), 'idle after waking');
  assert.ok(chat.frames.indexOf(asked) < chat.frames.findIndex((f) => f.kind === 'adapter_state' && f.state.phase === 'idle'), 'the ask came while it started');
  chat.ws.close();
  // Mutations: ack before the answer; answer the ask with the snapshot - each fails.
});

test('a failed agy warm acks resume-failed, and the chat is resting again', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'acp' });

  write(path.join(api.w, 'sessions', `${ id }.id`), 'acp-gone-1\n', 0o644);
  write(path.join(api.w, 'sessions', `${ id }.resting`), 'then\n', 0o644);
  write(path.join(api.logs, `${ id }.mode`), 'fail-reopen', 0o644);
  const chat = api.chat(id, { adapter: 'acp', cli: 'agy' });

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  chat.send({ cmd: 'warm', cmdId: 'w-4' });
  const acked = await chat.ack('w-4');

  assert.deepEqual([acked.ok, acked.code], [false, 'resume-failed']);
  const last = chat.frames.slice(0, chat.frames.indexOf(acked)).filter((f) => f.kind === 'adapter_state').at(-1).state;

  assert.deepEqual([last.resting, last.closedReason, last.waking], [true, 'rest', undefined]);
  assert.ok(resting(id, api), '`.resting` stays');
  assert.equal(api.log(id, 'agy').some((l) => l.method === 'session/new'), false);
  chat.ws.close();
  // Mutation: no resting state on failure - the last state is agy's own, with no `resting`.
});

test('B-1: an ask on a structured chat is answered with `asked`, and the send\'s ack and the states after it say so too', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'stream-json' });
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'its state');
  chat.send({ ask: 7 });
  const answered = await chat.find((f) => f.asked === 7, 'the answer to ask 7', 2_000);

  assert.equal(answered.kind, 'adapter_state');
  chat.send({ cmd: 'send_turn', cmdId: 's-7', text: 'FAKE after an ask' });
  const sent = await chat.ack('s-7');

  assert.deepEqual([sent.ok, sent.asked], [true, 7]);
  await until(() => chat.frames.slice(chat.frames.indexOf(sent) + 1).some((f) => f.kind === 'adapter_state'), 'a state after the ack');
  assert.equal(chat.frames.slice(chat.frames.indexOf(sent) + 1).find((f) => f.kind === 'adapter_state').asked, 7);
  chat.ws.close();

  const rest = api.chat(await api.restingClaude());

  await rest.find((f) => f.kind === 'adapter_state', 'its resting state');
  rest.send({ ask: 3 });
  assert.equal((await rest.find((f) => f.asked === 3, 'the resting chat\'s answer', 2_000)).kind, 'same');
  rest.ws.close();
  // Mutations: answer an ask with a bare state, as at 8ebc3d6df8 (the page waited out PUSH_ASK_MS); no `asked` on
  // acks; none on states.
});

test('ruling 8.4: the owner\'s Chat/Terminal switch may change the flag; a socket\'s ask and a start after it may not', async() => {
  const api = calm;

  const id = await api.made({ adapter: 'tmux' });
  const flag = () => (api.file(`sessions/${ id }.adapter`) || '').trim();

  write(path.join(api.w, '.panes', id), `${ id }\n/workspace/conversations\n/workspace/.home\nstart\n\nclaude\n`, 0o644);
  const pane = api.chat(id);

  await until(() => pane.frames.length, 'the pane\'s chat to answer');
  assert.equal(flag(), 'tmux', 'the socket\'s stream-json ask left it');
  pane.send({ cmd: 'handoff_to_tmux', cmdId: 'h-1' });
  assert.equal((await pane.ack('h-1')).ok, true);
  pane.send({ cmd: 'handoff_to_adapter', cmdId: 'h-2', adapter: 'stream-json' });
  const handed = await pane.ack('h-2', 20_000);

  assert.equal(handed.ok, true, handed.error);
  assert.equal(flag(), 'stream-json', 'the switch wrote it');
  await until(() => api.log(id, 'claude').some((l) => l.spawn), 'claude to start');
  pane.ws.close();
  const asking = api.chat(id, { adapter: 'acp', cli: 'agy' });

  await asking.find((f) => f.kind === 'adapter_state', 'its state');
  assert.equal(asking.frames.find((f) => f.kind === 'adapter_state').state.adapter, 'stream-json');
  assert.equal((await api.post('/conversations/start', { id, adapter: 'acp' })).status, 200);
  assert.equal(flag(), 'stream-json', 'an acp ask on the socket, and a start asking acp, left it');
  assert.deepEqual(api.log(id, 'agy'), []);
  // And back to the terminal from the chat's own socket.
  asking.send({ cmd: 'set_adapter', cmdId: 'h-3', adapter: 'tmux' });
  assert.equal((await asking.ack('h-3')).ok, true);
  assert.equal(flag(), 'tmux');
  asking.ws.close();
  // Mutations: route the hand-off, or the chat's set_adapter, through startAdapterOf - the flag stays where it was.
});

test('a warmed agent that gets no message rests again thirty minutes after the warm, and not before', async() => {
  const id = await api.restingClaude();
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'its resting state');
  // Before the warm is sent, so before agents-api's clock starts: a bound however late anything arrives.
  const sentAt = Date.now();

  chat.send({ cmd: 'warm', cmdId: 'w-5' });
  await chat.ack('w-5');
  // Woken: the warm's own state, as the chat was sent it before the ack. A look at `.resting` would race the clock.
  assert.ok(chat.states().some((st) => !st.resting && !st.waking && st.phase === 'idle'), 'woken');
  await until(() => resting(id), 'it to rest again', SLOW);
  // agents-api's own time for the rest (its mark) against the warm's send: a loaded run cannot make it early.
  assert.ok(restedAt(id) - sentAt >= IDLE, 'not before');
  // Logged once the close is done, which is after `.resting` and the chat's state.
  await until(() => new RegExp(`RESTED ${ id } stream-json idle`).test(api.stderr), 'its RESTED line');
  chat.ws.close();
});

test('a warm on a running agent is activity: it moves the clock though it starts nothing', async() => {
  const id = await api.made({ adapter: 'stream-json' });
  const release = hold(id);
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the chat to attach');
  // Past the start's own thirty minutes, held: the warm lands on a running agent whatever the load.
  await sleep(IDLE + 1_000);
  assert.equal(resting(id), false, 'held');
  // Before the warm is sent: agents-api moves its clock after this, however loaded the run is.
  const sentAt = Date.now();

  chat.send({ cmd: 'warm', cmdId: 'w-6' });
  assert.equal((await chat.ack('w-6')).already, true);
  release();
  await until(() => resting(id), 'it to rest', SLOW);
  // agents-api's own time for the rest against the warm's send, after the start's clock ran out: held by the warm.
  assert.ok(restedAt(id) - sentAt >= IDLE, 'held by the warm, not by its start');
  chat.ws.close();
  // Mutation: leave `warm` out of the activity clock - it rests at the first pass after the release.
});

test('Surprise 8: a chat opened on a running agent is handed it as it runs: nothing is prepared again, and no CLI starts', async() => {
  const api = calm;
  const id = await api.made({ adapter: 'stream-json' });
  const before = api.credentials();
  const first = api.chat(id);

  await first.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the first open to start it');
  assert.equal(api.credentials(), before + 1, 'its start was prepared first (A5)');
  for (const n of [1, 2, 3]) {
    const again = api.chat(id);

    await again.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', `open ${ n } to be sent its state`);
    again.ws.close();
  }
  // A start asked for on one already running in its mode has nothing to start either.
  assert.equal((await api.post('/conversations/start', { id, adapter: 'stream-json' })).status, 200);
  assert.equal(api.credentials(), before + 1, 'no open, and no start of the running one, prepares it again');
  assert.equal(api.log(id, 'claude').filter((l) => l.spawn).length, 1);
  first.ws.close();
  // Mutation: prepare before attach whatever it finds (as before) - each open runs the credential again.
});

test('Surprise 8: a chat opened on an agent whose CLI exited prepares it again before it starts it again', async() => {
  const api = calm;
  const id = await api.made({ adapter: 'stream-json' });
  const before = api.credentials();
  const first = api.chat(id);

  await first.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the first open to start it');
  const { pid } = api.log(id, 'claude').find((l) => l.spawn);

  process.kill(pid, 'SIGKILL');
  await first.find((f) => f.kind === 'adapter_state' && f.state.phase === 'gone', 'the exit, said');
  const again = api.chat(id);

  await until(() => api.log(id, 'claude').filter((l) => l.spawn).length === 2, 'claude to start again');
  await again.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the second open to be sent the new one');
  assert.equal(api.credentials(), before + 2, 'each start prepared first (A5)');
  first.ws.close();
  again.ws.close();
  // Mutation: never prepare a restart - one credential run for two starts.
});

test('a pod structured chat is named by its first message, until a rename (provider-adapter.mjs, _titled)', async() => {
  const api = calm;
  const id = await api.made({ adapter: 'stream-json' });
  const title = async() => (await api.get(`/conversations/one?id=${ id }`)).body.conversation?.title;
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'started');
  assert.equal(await title(), id.split('-').pop(), 'the ordinal while nothing has been sent');
  chat.send({ cmd: 'send_turn', cmdId: 'pt-1', text: 'Find out why the build on the release branch fails when the cache is cold, and fix it' });
  await chat.ack('pt-1');
  await until(async() => (await title()) === 'Find out why the build on the release branch fails when the…', 'named by its first message');
  assert.equal((await api.post('/conversations/rename', { id, title: 'Release build' })).status, 200);
  await until(async() => (await title()) === 'Release build', 'the rename first');
  chat.ws.close();
  // Mutation: readIdentity without .prompt-title - the ordinal stays.
});

test('claude\'s own title, when it writes one, comes before the first message\'s', async() => {
  const api = calm;
  const id = await api.restingClaude();
  const title = async() => (await api.get(`/conversations/one?id=${ id }`)).body.conversation?.title;
  const transcript = path.join(api.home, '.claude', 'projects', projectKey(path.join(api.w, 'conversations')), `FAKE-sid-${ id }.jsonl`);

  // What claude's SessionStart hook writes, naming the transcript the listing reads titles from.
  write(path.join(api.w, 'sessions', `${ id }.state.json`), JSON.stringify({ event: 'SessionStart', sessionId: `FAKE-sid-${ id }`, transcript }), 0o644);
  write(path.join(api.w, 'sessions', id, '.prompt-title'), 'FAKE first message', 0o644);
  await until(async() => (await title()) === 'FAKE first message', 'the first message, with no title of claude\'s');
  fs.appendFileSync(transcript, `${ JSON.stringify({ type: 'ai-title', aiTitle: 'FAKE claude title', sessionId: `FAKE-sid-${ id }` }) }\n`);
  await until(async() => (await title()) === 'FAKE claude title', 'claude\'s title first');
  // Mutation: the first message before claude's title.
});

test('the chat socket keeps the start\'s rule: the page cannot turn a conversation that has run into another runtime', async() => {
  const api = calm;

  const flagged = await api.made({ adapter: 'tmux' });
  const ran = await api.made();
  const agy = await api.made({ adapter: 'acp' });

  write(path.join(api.w, '.panes', ran), `${ ran }\n/workspace/conversations\n/workspace/.home\nstart\n\nclaude\n`, 0o644);
  const chats = [api.chat(flagged), api.chat(ran), api.chat(agy)];

  await until(() => api.log(agy, 'agy').some((l) => l.method === 'initialize'), 'its flag\'s runtime to start');
  await sleep(500);
  assert.deepEqual(api.log(flagged, 'claude'), [], 'a tmux flag wins over the ask');
  assert.deepEqual(api.log(ran, 'claude'), [], 'one that ran in a pane stays there');
  assert.equal(chats[0].frames.some((f) => f.kind === 'adapter_state'), false);
  assert.equal(chats[1].frames.some((f) => f.kind === 'adapter_state'), false);
  // A pane's chat says what this agents-api does too, on its first frame only.
  assert.deepEqual(chats[0].frames[0].features, ['adapter-at-birth', 'warm'], `a pane's chat's first frame (${ chats[0].frames[0].kind })`);
  assert.ok(chats[0].frames.slice(1).every((f) => !('features' in f)));
  assert.deepEqual(api.log(agy, 'claude'), [], 'an acp flag wins over a stream-json ask');
  assert.equal(api.log(agy, 'agy')[0].hidden, '1', 'and starts as agy, whatever the page\'s `cli` said');
  assert.equal(chats[2].frames.find((f) => f.kind === 'adapter_state')?.state.adapter, 'acp');
  chats.forEach((c) => c.ws.close());
  // Mutations: the ask wins over the flag (as before) - claude starts for `flagged` and `agy`; drop the has-run check -
  // claude starts for `ran`.
});
