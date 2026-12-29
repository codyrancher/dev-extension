// Chats P1, N=2 problem 2: a claude chat that never got a message. claude names its session as it starts and the
// adapter keeps the id in `<id>.id`, but claude writes no transcript until the first message, and 2.1.350 refuses
// `--resume` of an id it has none of: it answers the first message with an error `result`, says "No conversation found
// with session ID" and exits 1. So every start after a rest, a crash or an agents-api restart lost the next message,
// acked SENT. Now (1) a session with no transcript starts as `--session-id <same id>`; (2) a message claude exits
// before taking goes again on a new start, named the other way if claude refused the first, and is not sent, with
// its code, if that one does not take it either; (3) the idle pass closes a claude that was never spoken to.
//
// The fake claude below does what claude 2.1.351 was measured doing in a scratch home (no sign-in): the refusal's
// `result` frame (`startup_failure_reason: 'resume_target_not_found'`) and stderr line, `--session-id` of a spoken
// session refused on stderr ("Error: Session ID <id> is already in use."), the transcript written at the first message,
// and the message said back with `--replay-user-messages`.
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

import { chatSocketQuery } from '../chat-socket.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';
import { ClaudeStreamAdapter, NOT_SENT } from '../seed/agent/claude-stream-adapter.mjs';
import { IDLE_MS, decideStructured, readStructured } from '../seed/agent/structured-idle.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'c1e9'.repeat(16);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const argv = process.argv.slice(2);
const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : '');
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/\\//g, '-'));
const file = (sid) => path.join(dir, sid + '.jsonl');
const logFile = process.env.FAKE_LOG || path.join(process.env.FAKE_LOG_DIR || '/nonexistent', (process.env.MC_SESSION || 'none') + '.claude.log');
const log = (o) => { try { fs.appendFileSync(logFile, JSON.stringify(o) + '\\n'); } catch {} };
let mode = process.env.FAKE_MODE || 'normal';
try { mode = fs.readFileSync(path.join(process.env.FAKE_LOG_DIR, process.env.MC_SESSION + '.mode'), 'utf8').trim(); } catch {}
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
log({ spawn: argv });
const resume = after('--resume');
const named = after('--session-id');
if (named && fs.existsSync(file(named))) {
  process.stderr.write('Error: Session ID ' + named + ' is already in use.\\n');
  process.exit(1);
}
const sid = resume || named || crypto.randomUUID();
const refused = resume && !fs.existsSync(file(resume));
// The session named as claude starts, before any message (its startup hooks say it).
if (!refused) send({ type: 'system', subtype: 'hook_response', session_id: sid });
// As 2.1.353 does, measured: a resume of a session it has none of is refused as it starts, message or none, and the
// start's \`initialize\` is never answered.
if (refused) {
  send({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: sid, errors: ['No conversation found with session ID: ' + sid], startup_failure_reason: 'resume_target_not_found' });
  process.stderr.write('No conversation found with session ID: ' + sid + '\\n');
  setTimeout(() => process.exit(1), 20);
}
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  // claude answers the start's \`initialize\` (claude-stream-adapter.mjs, _answered) before any message.
  if (!refused && msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') { send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }); return; }
  if (msg.type !== 'user') return;
  if (refused) {
    send({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: sid, errors: ['No conversation found with session ID: ' + sid], startup_failure_reason: 'resume_target_not_found' });
    process.stderr.write('No conversation found with session ID: ' + sid + '\\n');
    setTimeout(() => process.exit(1), 20);
    return;
  }
  // 'dead' never takes a message; a '.die' file beside the log makes the next claude crash on its next one.
  const die = (process.env.FAKE_LOG || '') + '.die';
  if (mode === 'dead' || (process.env.FAKE_LOG && fs.existsSync(die))) {
    if (mode !== 'dead') fs.rmSync(die);
    process.stderr.write('FAKE claude cannot go on\\n');
    setTimeout(() => process.exit(1), 20);
    return;
  }
  const text = (msg.message.content || []).map((b) => b.text || '').join('');
  log({ said: text, sid });
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file(sid), JSON.stringify({ type: 'user', sessionId: sid, message: msg.message }) + '\\n');
  send({ type: 'system', subtype: 'init', session_id: sid, model: 'fake-model' });
  if (argv.includes('--replay-user-messages')) send({ ...msg, session_id: sid, isReplay: true });
  // Thinking, and not done yet.
  if (text.includes('HOLD')) return;
  setTimeout(() => {
    send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fake: ' + text } } });
    send({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: 'Fake: ' + text });
  }, 30);
});
`;

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

async function until(check, what, ms = 8_000) {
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

let tmp;
let bin;
// Every adapter a test makes, closed at the end whatever the test did, so no fake claude outlives the file.
const made = [];

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-unspoken-'));
  fs.chmodSync(tmp, 0o755);
  bin = path.join(tmp, 'bin/claude');
  write(bin, FAKE_CLAUDE);
});

/** One conversation's places: claude's home and working directory, the sessions folder, and the fake's log. */
function place(name, { claudeHome } = {}) {
  const root = path.join(tmp, name);
  const at = {
    home: path.join(root, 'home'), cwd: path.join(root, 'work'), sessionsDir: path.join(root, 'sessions'), log: path.join(root, 'claude.log'),
  };

  for (const d of [at.home, at.cwd, at.sessionsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  at.claudeHome = claudeHome || at.home;
  at.spawns = () => (fs.existsSync(at.log) ? fs.readFileSync(at.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.spawn).map((l) => l.spawn) : []);
  at.transcript = (sid) => path.join(at.claudeHome, '.claude/projects', at.cwd.replace(/\//g, '-'), `${ sid }.jsonl`);
  at.idFile = () => fs.readFileSync(path.join(at.sessionsDir, 'FAKE-c.id'), 'utf8').trim();

  return at;
}

/** A claude adapter as agents-api makes one, over the real fake claude. `claudeHome` is the HOME claude runs with. */
function adapterAt(at, { sessionId, mode = 'normal' } = {}) {
  const adapter = new ClaudeStreamAdapter({
    id:          'FAKE-c',
    bin,
    cwd:         at.cwd,
    home:        at.home,
    sessionsDir: at.sessionsDir,
    env:         { ...process.env, HOME: at.claudeHome, FAKE_LOG: at.log, FAKE_MODE: mode },
    exitGraceMs: 200,
    killGraceMs: 200,
    ...(sessionId ? { sessionId, createIfMissing: false } : {}),
  });
  const events = [];

  made.push(adapter);
  adapter.on('event', (e) => events.push(e));

  return { adapter, events };
}

/** A turn sent as submitTurn sends it: what the hand-off said, and how the send ended. */
function sent(adapter, text) {
  const handed = [];
  const done = adapter.sendTurn(text, [], { handed: (info) => handed.push(info) }).then((r) => ({ ok: r }), (e) => ({ err: e }));

  return { handed, done };
}

/** How a start named its session: `--resume <id>`, `--session-id <id>`, or nothing (a new one). */
const flagOf = (args) => {
  const at = args.findIndex((a) => a === '--resume' || a === '--session-id');

  return at === -1 ? [] : args.slice(at, at + 2);
};

test('(1) a chat that never got a message starts again as the same session, once, and its first message is taken', async() => {
  const at = place('never');
  const born = adapterAt(at);

  await born.adapter.startSession();
  const sid = await until(() => fs.existsSync(path.join(at.sessionsDir, 'FAKE-c.id')) && at.idFile(), 'claude to name its session');

  await born.adapter.close('rest');
  assert.equal(fs.existsSync(at.transcript(sid)), false, 'no message, no transcript');

  // After the rest (or a crash, or agents-api restarting): `<id>.id` read back.
  const back = adapterAt(at, { sessionId: sid });

  await back.adapter.startSession({ ...back.adapter.opts });
  const turn = sent(back.adapter, 'FAKE first words');
  const { ok, err } = await turn.done;

  assert.equal(err, undefined, String(err));
  assert.equal(ok.text, 'Fake: FAKE first words');
  assert.deepEqual(at.spawns().map(flagOf), [[], ['--session-id', sid]], 'one start, naming the same session');
  assert.equal(turn.handed.length, 1);
  assert.equal(at.idFile(), sid, 'the same conversation');
  assert.ok(fs.existsSync(at.transcript(sid)));
  await back.adapter.close('rest');

  // Spoken now: resumed.
  const again = adapterAt(at, { sessionId: sid });

  await again.adapter.startSession({ ...again.adapter.opts });
  assert.deepEqual(flagOf(await until(() => at.spawns()[2], 'the third start')), ['--resume', sid]);
  await again.adapter.close();
  // Mutation: `--resume` whatever the transcript says (the second start is a refused one and a retry) - fails.
});

test('(2) a start claude refuses sends the message again on one that names the session the other way, acked once', async() => {
  // The adapter guesses spoken (a transcript where it looks) but claude has none: `--resume`, refused as measured.
  const guessedSpoken = place('guessed-spoken', { claudeHome: path.join(tmp, 'guessed-spoken', 'claude-home') });

  fs.mkdirSync(guessedSpoken.claudeHome, { recursive: true });
  write(path.join(guessedSpoken.home, '.claude/projects', guessedSpoken.cwd.replace(/\//g, '-'), 'FAKE-1111.jsonl'), '{}\n', 0o644);
  const one = adapterAt(guessedSpoken, { sessionId: 'FAKE-1111' });

  await one.adapter.startSession({ ...one.adapter.opts });
  const first = sent(one.adapter, 'FAKE after a refused resume');

  assert.equal((await first.done).ok?.text, 'Fake: FAKE after a refused resume');
  assert.deepEqual(guessedSpoken.spawns().map(flagOf), [['--resume', 'FAKE-1111'], ['--session-id', 'FAKE-1111']]);
  assert.equal(first.handed.length, 1, 'acked once, when the second claude had it');
  assert.equal(one.events.filter((e) => e.type === ADAPTER_EVENT_TYPES.TURN_START).length, 1);
  assert.deepEqual(one.events.filter((e) => e.type === ADAPTER_EVENT_TYPES.ERROR), [], 'nothing said as an error');
  assert.deepEqual(one.adapter.state.turns.filter((t) => t.role === 'user').map((t) => t.text), ['FAKE after a refused resume']);
  // That claude, which has answered, crashes before reading the next message: sent again on a start that resumes the
  // session it now has, whatever claude refused before.
  write(`${ guessedSpoken.log }.die`, '', 0o644);
  const later = sent(one.adapter, 'FAKE after a crash');

  assert.equal((await later.done).ok?.text, 'Fake: FAKE after a crash');
  assert.deepEqual(guessedSpoken.spawns().slice(2).map(flagOf), [['--resume', 'FAKE-1111']]);
  assert.equal(later.handed.length, 1);
  await one.adapter.close();

  // The adapter guesses never spoken but claude has the transcript: `--session-id`, refused as in use; then resumed.
  const guessedNot = place('guessed-not', { claudeHome: path.join(tmp, 'guessed-not', 'claude-home') });

  write(guessedNot.transcript('FAKE-2222'), '{}\n', 0o644);
  const two = adapterAt(guessedNot, { sessionId: 'FAKE-2222' });

  await two.adapter.startSession({ ...two.adapter.opts });
  const second = sent(two.adapter, 'FAKE after a refused name');

  assert.equal((await second.done).ok?.text, 'Fake: FAKE after a refused name');
  assert.deepEqual(guessedNot.spawns().map(flagOf), [['--session-id', 'FAKE-2222'], ['--resume', 'FAKE-2222']]);
  assert.equal(second.handed.length, 1);
  await two.adapter.close();
  // Mutations: read the refusal's `result` as an answer (acked SENT, then lost); start the retry as the first was;
  // miss the in-use refusal on stderr; keep a refusal for every later start; hand a turn on its write - each fails.
});

test('(2) a message is sent once claude has read it, before it answers', async() => {
  const at = place('held');
  const { adapter, events } = adapterAt(at);

  await adapter.startSession();
  const turn = sent(adapter, 'FAKE HOLD on');

  await until(() => turn.handed.length, 'the message to be taken');
  await sleep(100);
  assert.equal(events.filter((e) => e.type === ADAPTER_EVENT_TYPES.TURN_START).length, 1);
  assert.deepEqual(adapter.state.turns.map((t) => [t.role, t.text]), [['user', 'FAKE HOLD on'], ['assistant', '']], 'said once');
  await adapter.close();
  // Mutation: start claude without saying messages back (never acked until it answers) - fails.
});

test('(2) a message claude never takes, on its start and on one more, is not sent, with its code, and never acked', async() => {
  const at = place('dead');
  const { adapter, events } = adapterAt(at, { mode: 'dead' });

  await adapter.startSession();
  const turn = sent(adapter, 'FAKE never taken');
  const { err } = await turn.done;

  assert.equal(err?.code, NOT_SENT, String(err));
  assert.match(err.message, /not sent/);
  assert.deepEqual(turn.handed, [], 'never SENT');
  assert.equal(at.spawns().length, 2, 'once more, and no more');
  assert.equal(events.some((e) => e.type === ADAPTER_EVENT_TYPES.TURN_START), false);
  assert.deepEqual(events.filter((e) => e.type === ADAPTER_EVENT_TYPES.ERROR).map((e) => e.failure), [NOT_SENT], 'said once, as not sent');
  assert.deepEqual([adapter.state.turns, adapter.state.phase], [[], 'gone']);
  await adapter.close();
  // Mutations: no second start; hand the turn on its write (SENT, then lost); reject without the code - each fails.
});

/**
 * A claude in this process, for what a real one does too rarely to catch: `epipe`, one whose stdin fails every write
 * after its start (it has gone, and its exit is not in yet); `mute`, one that exits on its first message without
 * reading it; `taking`, one that says each message back and answers it; `crashing`, one that says it back and then
 * exits. Each answers its start's initialize (claude-stream-adapter.mjs, _answered): each is up before it fails.
 */
function inProcess(kind) {
  const proc = new EventEmitter();
  let gone = false;

  proc.pid = 4242;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.exit = (code, signal = null) => {
    if (!gone) {
      gone = true;
      proc.stdout.end();
      proc.stderr.end();
      setImmediate(() => {
        proc.emit('exit', code, signal);
        proc.emit('close', code, signal);
      });
    }
  };
  proc.kill = (signal) => proc.exit(null, signal);
  const answered = (line) => {
    const msg = JSON.parse(line);

    if (msg.type !== 'control_request' || msg.request?.subtype !== 'initialize') {
      return false;
    }
    setImmediate(() => proc.stdout.write(`${ JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) }\n`));

    return true;
  };

  if (kind === 'epipe') {
    proc.stdin = new Writable({ write: (chunk, enc, done) => (answered(chunk.toString('utf8').trim()) ? done() : done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))) });
  } else {
    proc.stdin = new PassThrough();
    proc.stdin.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        if (answered(line)) {
          continue;
        }
        const msg = JSON.parse(line);

        if (kind === 'mute') {
          proc.exit(1);
        } else if (msg.type === 'user') {
          const say = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);

          say({ ...msg, isReplay: true });
          if (kind === 'crashing') {
            setTimeout(() => proc.exit(1), 10);
            continue;
          }
          say({ type: 'result', subtype: 'success', is_error: false, result: `Fake: ${ msg.message.content[0].text }` });
        }
      }
    });
  }

  return proc;
}

/** An adapter whose starts are, in order, the claudes named; a start past them, or named `missing`, fails to spawn. */
function adapterOver(...kinds) {
  const spawned = [];
  const adapter = new ClaudeStreamAdapter({
    id:          'FAKE-m',
    exitGraceMs: 50,
    killGraceMs: 50,
    spawn:       () => {
      const kind = kinds[spawned.length];

      spawned.push(kind);
      if (!kind || kind === 'missing') {
        throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
      }

      return inProcess(kind);
    },
  });
  const events = [];

  made.push(adapter);
  adapter.on('event', (e) => events.push(e));

  return { adapter, events, spawned };
}

test('(2) a write that fails because claude has gone sends the message again on a new start', { timeout: 10_000 }, async() => {
  const { adapter, spawned, events } = adapterOver('epipe', 'taking');

  await adapter.startSession();
  const turn = sent(adapter, 'FAKE into a closed pipe');
  const { ok, err } = await turn.done;

  assert.equal(err, undefined, String(err));
  assert.equal(ok.text, 'Fake: FAKE into a closed pipe');
  assert.deepEqual([spawned, turn.handed.length], [['epipe', 'taking'], 1]);
  assert.deepEqual(events.filter((e) => e.type === ADAPTER_EVENT_TYPES.ERROR), []);
  await adapter.close();
  // Mutation: reject a failed write at once (the raw EPIPE, with no second start) - fails.
});

test('(2) a second start that cannot be written to, or cannot start at all, leaves the message not sent', { timeout: 10_000 }, async() => {
  for (const second of ['epipe', 'missing']) {
    const { adapter, spawned, events } = adapterOver('mute', second);

    await adapter.startSession();
    const turn = sent(adapter, `FAKE then ${ second }`);
    const { err } = await turn.done;

    assert.equal(err?.code, NOT_SENT, `${ second }: ${ err }`);
    assert.deepEqual([spawned, turn.handed], [['mute', second], []]);
    assert.deepEqual(events.filter((e) => e.type === ADAPTER_EVENT_TYPES.ERROR).map((e) => e.failure), [NOT_SENT], second);
    assert.equal(adapter.state.phase, 'gone', second);
    // Gone, not idle: the next message finds no claude, and says so, rather than being written to none.
    await assert.rejects(() => adapter.sendTurn('FAKE next'), /not active/);
    assert.equal(adapter.state.phase, 'gone', second);
    await adapter.close();
  }
  // Mutations: pass the second start's own failure on as it is (no code); keep listening to the claude that went;
  // leave the adapter idle after a start that failed - each fails.
});

test('(2) a message the second start took and then lost is said as lost, not as unsent', { timeout: 10_000 }, async() => {
  const { adapter, spawned } = adapterOver('mute', 'crashing');

  await adapter.startSession();
  const turn = sent(adapter, 'FAKE taken then lost');
  const { err } = await turn.done;

  assert.match(String(err), /Claude stream process exited/);
  assert.equal(err.code, undefined);
  assert.deepEqual([spawned, turn.handed.length], [['mute', 'crashing'], 1]);
  await adapter.close();
  // Mutation: say every failure of the second start as not sent - fails.
});

test('(3) the idle pass may close a claude that never got a message; one that did is read as before', async() => {
  const at = place('idle');
  const { adapter } = adapterAt(at);

  await adapter.startSession();
  await until(() => adapter.state.sessionId, 'its session');
  const now = Date.now() + IDLE_MS + 60_000;
  const quiet = readStructured(adapter, { queued: false, all: [] });

  assert.deepEqual([quiet.sessionId !== '', quiet.spoken, quiet.tail], [true, false, null]);
  assert.equal(decideStructured(quiet, now), '', 'nothing to wait for');

  await sent(adapter, 'FAKE spoken').done;
  const spoken = readStructured(adapter, { queued: false, all: [] });

  assert.equal(spoken.spoken, true);
  assert.equal(decideStructured({ ...spoken, tail: null }, now), 'its transcript could not be read', 'a spoken one is read as before');
  // A claude whose transcript is gone but has turns is kept, as before.
  fs.rmSync(at.transcript(adapter.state.sessionId));
  assert.equal(readStructured(adapter, { queued: false, all: [] }).spoken, true);
  await adapter.close();
  // A transcript that cannot be read may be there: kept, as anything unread is.
  const locked = path.join(tmp, 'locked');

  fs.mkdirSync(path.join(locked, '.claude/projects/-x'), { recursive: true });
  fs.chmodSync(path.join(locked, '.claude/projects'), 0o000);
  try {
    assert.equal(readStructured({ adapter: 'stream-json', state: { sessionId: 'FAKE-x' }, opts: { home: locked, cwd: '/x' } }, { all: [] }).spoken, true);
  } finally {
    fs.chmodSync(path.join(locked, '.claude/projects'), 0o755);
  }
  // Mutations: keep a claude with a session and no transcript; read only the transcript; any stat failure as never
  // written - each fails.
});

/* ── Through agents-api: a rest, a warm, a send, and a send that is not sent ──────────────────── */

const SEED_MODULES = [
  'seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs',
  'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-adapter.mjs', 'seed/agent/removal-asks.mjs', 'seed/agent/claude-stream-connection.mjs',
  'seed/agent/structured-idle.mjs', 'seed/agent/rest-idle.mjs',
  'seed/claude-platform-env.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs',
  'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs',
  'dev-api/ws-frame.mjs',
];

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

let api;

/** agents-api over a folder of its own: the real sessions.sh moved under it, no tmux, and the fake claude. */
async function startAgents() {
  const root = path.join(tmp, 'agents');
  const seed = path.join(root, 'seed');
  const w = path.join(root, 'agent');
  const home = path.join(w, '.home');
  const logs = path.join(root, 'logs');
  const tools = path.join(root, 'bin');

  for (const d of [seed, logs, tools, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(home, '.local/bin'), path.join(root, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const file of SEED_MODULES.filter((f) => fs.existsSync(path.join(PKG, f)))) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  const sessions = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`);

  write(path.join(seed, 'sessions.sh'), sessions);
  write(path.join(seed, 'shell.sh'), `#!/bin/sh\necho "$*" >> ${ logs }/shell.log\n`);
  write(path.join(seed, 'pty-relay.py'), 'import sys\nsys.exit(0)\n');
  write(path.join(tools, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(tools, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(home, '.local/bin/claude'), FAKE_CLAUDE);
  write(path.join(root, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(root, 'token'), TOKEN, 0o600);

  const port = await freePort();
  const env = { ...process.env };

  for (const k of Object.keys(env).filter((k) => k.startsWith('KUBERNETES_'))) {
    delete env[k];
  }
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...env,
      PATH:                 `${ tools }:${ process.env.PATH }`,
      CLAUDE_BIN:           path.join(home, '.local/bin/claude'),
      FAKE_LOG_DIR:         logs,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(root, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: path.join(root, 'workspaces'),
      STATE_API_PROC:       path.join(root, 'proc'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const agents = {
    child, w, logs, stderr: '',
  };

  child.stderr.on('data', (chunk) => {
    agents.stderr += chunk.toString('utf8');
  });
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
  agents.post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  agents.idOf = (id) => {
    try {
      return fs.readFileSync(path.join(w, 'sessions', `${ id }.id`), 'utf8').trim();
    } catch {
      return '';
    }
  };
  agents.log = (id) => {
    try {
      return fs.readFileSync(path.join(logs, `${ id }.claude.log`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  agents.chat = (id) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
      off: 0, soff: 0, sub: '', proj: '-x', home, cli: 'claude', adapter: 'stream-json',
    }) }`, { headers: { 'x-state-token': TOKEN } });
    const seen = { ws, frames: [] };

    ws.onmessage = (event) => seen.frames.push(JSON.parse(event.data));
    ws.onerror = () => {};
    seen.send = (value) => ws.send(JSON.stringify(value));
    seen.open = () => until(() => ws.readyState === WebSocket.OPEN && seen.frames.length, 'the socket to open');
    seen.ack = (cmdId, ms = 10_000) => until(() => seen.frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === cmdId), `the ack of ${ cmdId }`, ms);

    return seen;
  };

  return agents;
}

before(async() => {
  api = await startAgents();
});

after(async() => {
  await Promise.all(made.map((a) => a.close().catch(() => {})));
  if (api?.child.exitCode === null) {
    await new Promise((resolve) => {
      api.child.on('exit', resolve);
      api.child.kill('SIGKILL');
    });
  }
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A chat made and started structured, as an empty drawer or chat is since P1, and claude's session named. */
async function bornChat() {
  const made = await api.post('/conversations/new', { adapter: 'stream-json' });

  assert.equal(made.status, 200, JSON.stringify(made.body));
  const { id } = made.body;
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  await until(() => api.idOf(id), 'claude to name its session');

  return id;
}

test('through agents-api: a rested chat that never got a message warms as the same session and takes its message', async() => {
  const id = await bornChat();
  const sid = api.idOf(id);

  assert.equal((await api.post('/conversations/rest', { id })).status, 200);
  const chat = api.chat(id);

  await chat.open();
  chat.send({ cmd: 'warm', cmdId: 'w-1' });
  assert.equal((await chat.ack('w-1')).ok, true);
  await until(() => api.log(id).filter((l) => l.spawn).length === 2, 'the warm start');
  assert.deepEqual(flagOf(api.log(id).filter((l) => l.spawn)[1].spawn), ['--session-id', sid]);
  chat.send({ cmd: 'send_turn', cmdId: 's-1', text: 'FAKE warmed words' });
  const ack = await chat.ack('s-1');

  assert.deepEqual([ack.ok, ack.accepted], [true, true], JSON.stringify(ack));
  await until(() => chat.frames.some((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end'), 'the turn to end');
  assert.deepEqual(api.log(id).filter((l) => l.said).map((l) => [l.said, l.sid]), [['FAKE warmed words', sid]]);
  assert.equal(api.log(id).filter((l) => l.spawn).length, 2, 'no refused start');
  chat.ws.close();
});

test('through agents-api: a message no start takes is acked not sent, with its code, on the socket and on /conversations/type', async() => {
  const id = await bornChat();

  write(path.join(api.logs, `${ id }.mode`), 'dead\n', 0o644);
  assert.equal((await api.post('/conversations/rest', { id })).status, 200);
  const chat = api.chat(id);

  await chat.open();
  chat.send({ cmd: 'send_turn', cmdId: 's-2', text: 'FAKE lost before' });
  const ack = await chat.ack('s-2', 15_000);

  assert.deepEqual([ack.ok, ack.code], [false, NOT_SENT], JSON.stringify(ack));
  assert.equal(chat.frames.some((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_start'), false);
  chat.ws.close();
  const typed = await api.post('/conversations/type', { id, text: 'FAKE lost again' });

  assert.deepEqual([typed.status, typed.body.code, typed.body.said], [500, NOT_SENT, undefined], JSON.stringify(typed.body));
  // Mutation: leave `not-sent` out of the codes agents-api passes on - fails.
});
