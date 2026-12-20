/**
 * The stand-in `claude` and `agy` (tests/fixtures/machine-stubs), which the test machine's `stub` user runs and A's
 * tests spawn. They stand for the real CLIs in the drop, restart and exactly-once checks (spec C5-C10), so they are
 * held here to what those checks read: a message answered once and said back once, counted across a resume, a
 * 10 MB message whole, a stop that looks like the real one, and a transcript the adapters' history reads back. The
 * last two tests drive them with the real adapters, so a change to either side that parts them fails here.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { hydrateAgyTurns, hydrateClaudeTurns } from '../seed/agent/adapter-history.mjs';
import { AgyAcpAdapter, agyPresenceLockPath, isPresenceLockHeld } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter, RESUME_NOT_FOUND } from '../seed/agent/claude-stream-adapter.mjs';

const STUBS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'machine-stubs');
const CLAUDE = path.join(STUBS, 'claude');
const AGY = path.join(STUBS, 'agy');
const STREAM = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'];
const TEN_MB = 10 * 1024 * 1024;
// A stand-in that stops answering fails its test in 30 s rather than holding the file open.
const it = (name, fn) => test(name, { timeout: 30_000 }, fn);

/** A fresh home and folder, gone after the test. */
function place(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-stubs-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'work', 'repo');

  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const children = [];

  // A stand-in left running by a failed assertion would hold the test file open.
  t.after(() => {
    for (const c of children) {
      c.kill('SIGKILL');
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { home, cwd, env: { PATH: process.env.PATH, HOME: home }, children };
}

/** One run of a stand-in: frames as they come, a wait for the next that matches, and its exit. */
function run(bin, args, { cwd, env, children }) {
  const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });

  children.push(child);
  const frames = [];
  const waiters = [];
  let stderr = '';
  let seen = 0;

  child.stderr.on('data', (d) => {
    stderr += d;
  });
  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    try {
      frames.push(JSON.parse(line));
    } catch {
      frames.push({ text: line });
    }
    for (const w of [...waiters]) {
      w.check();
    }
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal, stderr })));

  return {
    child,
    frames,
    exited,
    send(obj) {
      child.stdin.write(`${ typeof obj === 'string' ? obj : JSON.stringify(obj) }\n`);
    },
    /** The next frame after the last one waited for that matches, within `ms`. */
    next(match, ms = 5000) {
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            for (let i = seen; i < frames.length; i++) {
              if (match(frames[i])) {
                seen = i + 1;
                waiters.splice(waiters.indexOf(w), 1);
                clearTimeout(w.timer);
                resolve(frames[i]);

                return;
              }
            }
          },
        };

        w.timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          reject(new Error(`no matching frame in ${ ms } ms; last frames: ${ JSON.stringify(frames.slice(-4)).slice(0, 600) }`));
        }, ms);
        waiters.push(w);
        w.check();
      });
    },
  };
}

const user = (content) => ({ type: 'user', message: { role: 'user', content } });
const isResult = (f) => f.type === 'result';
const replyFor = (n, raw, content) => `stub reply ${ n }: ${ Buffer.byteLength(JSON.stringify(content)) } bytes, sha256 ${ crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16) }`;

it('claude: each message is said back once and answered once, and the count goes on across a resume', async(t) => {
  const p = place(t);
  const id = crypto.randomUUID();
  const first = run(CLAUDE, [...STREAM, '--session-id', id], p);
  const msg = user([{ type: 'text', text: 'the same words' }]);
  const raw = JSON.stringify(msg);

  first.send(raw);
  assert.equal((await first.next(isResult)).result, replyFor(1, raw, msg.message.content));
  first.send(raw);
  assert.equal((await first.next(isResult)).result, replyFor(2, raw, msg.message.content), 'a message sent twice is answered twice');
  first.child.stdin.end();
  assert.equal((await first.exited).code, 0);
  assert.equal(first.frames.filter((f) => f.type === 'user' && f.isReplay).length, 2, 'said back once per message');
  assert.equal(first.frames.filter((f) => f.type === 'system' && f.subtype === 'init').length, 2, 'an init per turn');
  assert.ok(first.frames.every((f) => f.session_id === id));

  const again = run(CLAUDE, [...STREAM, '--resume', id], p);
  const later = user('later');

  again.send(later);
  assert.equal((await again.next(isResult)).result, replyFor(3, JSON.stringify(later), 'later'));
  again.child.stdin.end();
  assert.equal((await again.exited).code, 0);

  const turns = hydrateClaudeTurns(id, { home: p.home, cwd: p.cwd });

  assert.deepEqual(turns.filter((x) => x.role === 'user').map((x) => x.text), ['the same words', 'the same words', 'later']);
  assert.deepEqual(turns.filter((x) => x.role === 'assistant').map((x) => x.text.split(':')[0]), ['stub reply 1', 'stub reply 2', 'stub reply 3']);
});

it('claude: refuses a resume it has no transcript of, and a session id it has', async(t) => {
  const p = place(t);
  const missing = run(CLAUDE, [...STREAM, '--resume', crypto.randomUUID()], p);

  missing.send(user('hello'));
  const refused = await missing.next(isResult);

  assert.equal(refused.startup_failure_reason, RESUME_NOT_FOUND);
  assert.equal(refused.is_error, true);
  assert.equal((await missing.exited).code, 1);

  const id = crypto.randomUUID();
  const made = run(CLAUDE, [...STREAM, '--session-id', id], p);

  made.send(user('hello'));
  await made.next(isResult);
  made.child.stdin.end();
  await made.exited;
  const second = run(CLAUDE, [...STREAM, '--session-id', id], p);

  second.child.stdin.end();
  const taken = await second.exited;

  assert.equal(taken.code, 1);
  // The words claude-stream-adapter.mjs reads as SESSION_IN_USE.
  assert.match(taken.stderr, /Session ID \S+ is already in use/);
});

it('claude: an interrupt stops the turn as claude stops one, the next message still runs, and SIGINT exits 0', async(t) => {
  const p = place(t);
  const c = run(CLAUDE, STREAM, p);

  c.send(user('STUB_SLOW 50 20'));
  await c.next((f) => f.type === 'stream_event' && f.event?.delta?.text === 'tick 1/50\n');
  c.send({ type: 'control_request', request_id: 'r1', request: { subtype: 'interrupt' } });
  const ack = await c.next((f) => f.type === 'control_response');

  assert.deepEqual(ack.response, { subtype: 'success', request_id: 'r1', response: { still_queued: [] } });
  const stopped = await c.next(isResult);

  assert.equal(stopped.subtype, 'error_during_execution');
  assert.equal(stopped.terminal_reason, 'aborted_streaming');
  assert.ok(c.frames.filter((f) => f.event?.delta?.text?.startsWith('tick ')).length < 50, 'the ticks stopped');

  c.send(user('after'));
  assert.match((await c.next(isResult)).result, /^stub reply 2: /);

  c.send(user('STUB_HANG'));
  await c.next((f) => f.event?.delta?.text === 'holding\n');
  c.child.kill('SIGINT');
  assert.equal((await c.next(isResult)).terminal_reason, 'aborted_streaming');
  assert.equal((await c.exited).code, 0);
});

it('claude: a message sent mid-turn waits for the turn, and stdin closing lets the queue finish', async(t) => {
  const p = place(t);
  const c = run(CLAUDE, STREAM, p);

  c.send(user('STUB_SLOW 3 30'));
  c.send(user('second'));
  c.child.stdin.end();
  assert.equal((await c.next(isResult)).result, 'tick 1/3\ntick 2/3\ntick 3/3\n');
  assert.match((await c.next(isResult)).result, /^stub reply 2: /);
  assert.equal((await c.exited).code, 0);
});

it('claude: a 10 MB message arrives whole', async(t) => {
  const p = place(t);
  const c = run(CLAUDE, STREAM, p);
  const text = crypto.randomBytes(TEN_MB / 2).toString('hex');
  const msg = user([{ type: 'text', text }]);
  const raw = JSON.stringify(msg);

  c.send(raw);
  assert.equal((await c.next(isResult, 20_000)).result, replyFor(1, raw, msg.message.content));
  c.child.stdin.end();
  await c.exited;
});

it('claude: asks the host with control requests, takes its answers, and asks nothing in bypass mode', async(t) => {
  const p = place(t);
  const c = run(CLAUDE, STREAM, p);

  c.send(user('STUB_ASK'));
  const asked = await c.next((f) => f.type === 'control_request');

  assert.equal(asked.request.subtype, 'can_use_tool');
  assert.equal(asked.request.tool_name, 'AskUserQuestion');
  const answers = { 'Which fruit?': 'pear' };

  c.send({ type: 'control_response', response: { subtype: 'success', request_id: asked.request_id, response: { behavior: 'allow', updatedInput: { ...asked.request.input, answers } } } });
  assert.equal((await c.next(isResult)).result, `answer: ${ JSON.stringify(answers) }`);

  c.send(user('STUB_PERMISSION'));
  const perm = await c.next((f) => f.type === 'control_request');

  assert.equal(perm.request.tool_name, 'Bash');
  c.send({ type: 'control_response', response: { subtype: 'success', request_id: perm.request_id, response: { behavior: 'deny', message: 'not now' } } });
  assert.equal((await c.next(isResult)).result, 'denied: not now');

  c.send(user('STUB_PLAN'));
  const plan = await c.next((f) => f.type === 'control_request');

  assert.equal(plan.request.tool_name, 'ExitPlanMode');
  c.send({ type: 'control_response', response: { subtype: 'success', request_id: plan.request_id, response: { behavior: 'allow', updatedInput: plan.request.input } } });
  assert.equal((await c.next(isResult)).result, 'plan approved');

  c.send(user('STUB_PERMISSION'));
  const open = await c.next((f) => f.type === 'control_request');

  c.send({ type: 'control_request', request_id: 'r2', request: { subtype: 'interrupt' } });
  assert.equal((await c.next((f) => f.type === 'control_cancel_request')).request_id, open.request_id, 'an interrupt withdraws the open request');
  assert.equal((await c.next(isResult)).terminal_reason, 'aborted_streaming');

  c.send(user('STUB_ASK'));
  const left = await c.next((f) => f.type === 'control_request');

  c.child.stdin.end();
  assert.equal((await c.next((f) => f.type === 'control_cancel_request')).request_id, left.request_id, 'and so does stdin closing');
  assert.equal((await c.exited).code, 0);

  const bypass = run(CLAUDE, [...STREAM, '--dangerously-skip-permissions'], p);

  bypass.send(user('STUB_PERMISSION'));
  assert.equal((await bypass.next(isResult)).result, 'ran');
  assert.equal(bypass.frames.some((f) => f.type === 'control_request'), false);
  bypass.child.stdin.end();
  await bypass.exited;
});

it('claude: a crash mid-turn exits with its code and no result; the host and env are reported without values', async(t) => {
  const p = place(t);
  const crash = run(CLAUDE, STREAM, p);

  crash.send(user('STUB_EXIT 3'));
  assert.equal((await crash.exited).code, 3);
  assert.equal(crash.frames.some(isResult), false);

  const env = { ...p.env, STUB_TEST_VALUE: 'must-not-show-7f3a' };
  const c = run(CLAUDE, STREAM, { ...p, env });

  c.send(user('STUB_HOSTNAME'));
  assert.equal((await c.next(isResult)).result, `${ os.hostname() }\n${ fs.realpathSync(p.cwd) }`);
  c.send(user('STUB_ENV'));
  const dump = (await c.next(isResult)).result;

  assert.ok(JSON.parse(dump).envNames.includes('STUB_TEST_VALUE'));
  assert.equal(dump.includes('must-not-show-7f3a'), false, 'names only, never values');
  assert.equal((await run(CLAUDE, ['--version'], p).exited).code, 0);
  c.child.stdin.end();
  await c.exited;
});

/** An ACP client over one agy stand-in run. */
function acp(p, args = ['acp', '--stdio']) {
  const a = run(AGY, args, p);
  let id = 0;

  a.call = async(method, params) => {
    const n = ++id;

    a.send({ jsonrpc: '2.0', id: n, method, params });

    return a.next((f) => f.id === n && !f.method);
  };
  a.notify = (method, params) => a.send({ jsonrpc: '2.0', method, params });
  a.prompt = (sessionId, text) => {
    const n = ++id;

    a.send({ jsonrpc: '2.0', id: n, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } });

    return n;
  };
  a.said = () => a.frames.filter((f) => f.params?.update?.sessionUpdate === 'agent_message_chunk').map((f) => f.params.update.content.text).join('');

  return a;
}

it('agy: a session holds its presence lock, answers each prompt once, and a load replays it', async(t) => {
  const p = place(t);
  const a = acp(p);

  assert.equal((await a.call('initialize', { protocolVersion: 1, clientCapabilities: {} })).result.agentCapabilities.loadSession, true);
  const { sessionId } = (await a.call('session/new', { cwd: p.cwd, mcpServers: [] })).result;
  const lock = agyPresenceLockPath(sessionId, { home: p.home });

  assert.equal(isPresenceLockHeld(lock), true, 'held while the session is open');
  const prompt = [{ type: 'text', text: 'one' }];
  const n = a.prompt(sessionId, 'one');

  assert.equal((await a.next((f) => f.id === n)).result.stopReason, 'end_turn');
  assert.equal(a.said(), `stub reply 1: ${ Buffer.byteLength(JSON.stringify(prompt)) } bytes, sha256 ${ crypto.createHash('sha256').update(JSON.stringify(prompt)).digest('hex').slice(0, 16) }`);
  await a.call('session/close', { sessionId });
  assert.equal(fs.existsSync(lock), false, 'released on close');
  a.child.stdin.end();
  assert.equal((await a.exited).code, 0);

  const b = acp(p);

  await b.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  assert.equal((await b.call('session/resume', { sessionId: crypto.randomUUID(), cwd: p.cwd, mcpServers: [] })).error.code, -32603);
  assert.ok((await b.call('session/load', { sessionId, cwd: p.cwd, mcpServers: [] })).result);
  const replayed = b.frames.filter((f) => f.method === 'session/update').map((f) => [f.params.update.sessionUpdate, f.params.update.content?.text.slice(0, 12)]);

  assert.deepEqual(replayed, [['user_message_chunk', 'one'], ['agent_message_chunk', 'stub reply 1']]);
  const m = b.prompt(sessionId, 'two');

  await b.next((f) => f.id === m);
  assert.match(b.said(), /stub reply 2: /);
  b.child.stdin.end();
  await b.exited;
  assert.equal(fs.existsSync(lock), false, 'released when stdin closes');
  assert.deepEqual(hydrateAgyTurns(sessionId, { home: p.home }).filter((x) => x.role === 'user').map((x) => x.text), ['one', 'two']);
});

it('agy: a prompt mid-turn ends the one before with end_turn at once, and session/cancel ends a turn', async(t) => {
  const p = place(t);
  const a = acp(p);

  await a.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = (await a.call('session/new', { cwd: p.cwd, mcpServers: [] })).result;
  const slow = a.prompt(sessionId, 'STUB_SLOW 50 20');

  await a.next((f) => f.params?.update?.content?.text === 'tick 1/50\n');
  const steer = a.prompt(sessionId, 'steer');
  const early = await a.next((f) => f.id === slow || f.id === steer);

  assert.equal(early.id, slow, 'the earlier prompt is answered first');
  assert.equal(early.result.stopReason, 'end_turn');
  assert.equal((await a.next((f) => f.id === steer)).result.stopReason, 'end_turn');

  const hang = a.prompt(sessionId, 'STUB_HANG');

  await a.next((f) => f.params?.update?.content?.text === 'holding\n');
  a.notify('session/cancel', { sessionId });
  assert.equal((await a.next((f) => f.id === hang)).result.stopReason, 'cancelled');
  a.child.stdin.end();
  await a.exited;
});

it('agy: asks by elicitation when the client takes forms and in the chat when not; asks permission unless told to skip', async(t) => {
  const p = place(t);
  const a = acp(p);

  await a.call('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
  const { sessionId } = (await a.call('session/new', { cwd: p.cwd, mcpServers: [] })).result;
  const ask = a.prompt(sessionId, 'STUB_ASK');
  const form = await a.next((f) => f.method === 'elicitation/create');

  assert.deepEqual(Object.keys(form.params.requestedSchema.properties), ['q1', 'q1_other']);
  const call = a.frames.find((f) => f.params?.update?.sessionUpdate === 'tool_call');

  assert.equal(form.params.toolCallId, call.params.update.toolCallId, 'the form names the ask_question call');
  a.send({ jsonrpc: '2.0', id: form.id, result: { action: 'accept', content: { q1: '2' } } });
  await a.next((f) => f.id === ask);
  assert.equal(a.said(), 'answer: {"q1":"2"}');

  const perm = a.prompt(sessionId, 'STUB_PERMISSION');
  const asked = await a.next((f) => f.method === 'session/request_permission');

  a.send({ jsonrpc: '2.0', id: asked.id, result: { outcome: { outcome: 'selected', optionId: 'reject' } } });
  await a.next((f) => f.id === perm);
  assert.match(a.said(), /denied$/);
  a.child.stdin.end();
  await a.exited;

  const b = acp(p, ['acp', '--stdio', '--dangerously-skip-permissions']);

  await b.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const s2 = (await b.call('session/new', { cwd: p.cwd, mcpServers: [] })).result.sessionId;

  const q = b.prompt(s2, 'STUB_ASK');

  await b.next((f) => f.id === q);
  const r = b.prompt(s2, 'STUB_PERMISSION');

  await b.next((f) => f.id === r);
  assert.equal(b.said(), 'Which fruit? apple or pearran');
  assert.equal(b.frames.some((f) => f.method === 'elicitation/create' || f.method === 'session/request_permission'), false);
  b.child.stdin.end();
  await b.exited;
});

it('agy: a 10 MB prompt arrives whole', async(t) => {
  const p = place(t);
  const a = acp(p);
  const text = crypto.randomBytes(TEN_MB / 2).toString('hex');
  const prompt = [{ type: 'text', text }];

  await a.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = (await a.call('session/new', { cwd: p.cwd, mcpServers: [] })).result;

  const n = a.prompt(sessionId, text);

  await a.next((f) => f.id === n, 20_000);
  assert.equal(a.said(), `stub reply 1: ${ Buffer.byteLength(JSON.stringify(prompt)) } bytes, sha256 ${ crypto.createHash('sha256').update(JSON.stringify(prompt)).digest('hex').slice(0, 16) }`);
  a.child.stdin.end();
  await a.exited;
});

it('the claude stream adapter drives the claude stand-in: a turn, a stop, and its history on a restart', async(t) => {
  const p = place(t);
  const opts = { id: 'conv-stub', bin: CLAUDE, cwd: p.cwd, home: p.home, env: p.env, exitGraceMs: 500, killGraceMs: 500 };
  const first = new ClaudeStreamAdapter(opts);

  t.after(() => first.close?.('test end').catch(() => {}));
  await first.startSession();
  const done = await first.sendTurn('hello there');

  assert.equal(done.stopReason, 'end_turn');
  assert.match(done.text, /^stub reply 1: /);
  const sessionId = first.state.sessionId;

  assert.ok(sessionId);
  const held = first.sendTurn('STUB_HANG');

  await new Promise((r) => setTimeout(r, 300));
  await first.interruptTurn();
  await held.catch(() => {});
  assert.notEqual(first.state.phase, 'working', 'a stop leaves the chat not working');
  assert.equal(first.state.turns.at(-1).status === 'error', false, 'a stop is not an error');
  await first.close('restart');

  const second = new ClaudeStreamAdapter({ ...opts, sessionId });

  t.after(() => second.close?.('test end').catch(() => {}));
  await second.startSession();
  assert.ok(second.state.turns.some((x) => x.role === 'user' && x.text === 'hello there'), 'the first turn read back from the transcript');
  assert.match((await second.sendTurn('again')).text, /^stub reply 3: /, 'resumed, so the count goes on');
  await second.close('done');
});

it('the agy ACP adapter drives the agy stand-in: a turn, a cancel, and a reopen of the same session', async(t) => {
  const p = place(t);
  const opts = { id: 'conv-stub', bin: AGY, cwd: p.cwd, home: p.home, env: p.env, exitGraceMs: 500, killGraceMs: 500 };
  const first = new AgyAcpAdapter(opts);

  t.after(() => first.close?.('test end').catch(() => {}));
  const { sessionId } = await first.startSession();
  const done = await first.sendTurn('hello there');

  assert.equal(done.stopReason, 'end_turn');
  assert.match(first.state.turns.at(-1).text, /^stub reply 1: /);
  const held = first.sendTurn('STUB_HANG');

  await new Promise((r) => setTimeout(r, 300));
  await first.interruptTurn();
  assert.equal((await held).stopReason, 'cancelled');
  await first.close('restart');
  assert.equal(isPresenceLockHeld(agyPresenceLockPath(sessionId, { home: p.home })), false, 'the lock is free for the reopen');

  const second = new AgyAcpAdapter({ ...opts, sessionId, createIfMissing: false });

  t.after(() => second.close?.('test end').catch(() => {}));
  assert.equal((await second.startSession({ sessionId, createIfMissing: false })).sessionId, sessionId);
  assert.ok(second.state.turns.some((x) => x.role === 'user' && x.text === 'hello there'));
  await second.sendTurn('again');
  assert.match(second.state.turns.at(-1).text, /^stub reply 3: /);
  await second.close('done');
});
