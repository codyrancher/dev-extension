// A message sent while claude's turn runs (2026-12-25): claude is given it at once and reads it at its next step, as the
// terminal and the VS Code extension have it, where one held here until the turn ended waited for the whole of it. The
// claude here says what 2.1.358 was recorded saying: command_lifecycle for every message, each said back as it is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { claudeTranscriptPath } from '../seed/agent/adapter-history.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (content) => [].concat(content || []).map((b) => b.text || '').join('');

/** A claude driven by the test: `got` is every message it was written, `say` a line of its output. */
function claude({ lifecycle = true, ...opts } = {}) {
  const at = { got: [], procs: [] };
  const spawn = () => {
    const proc = new EventEmitter();
    let buf = '';

    Object.assign(proc, { pid: 4100 + at.procs.length, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    proc.kill = () => {
      proc.emit('exit', 1, null);
      proc.emit('close', 1, null);
    };
    proc.stdin.on('data', (chunk) => {
      buf += chunk;
      for (let i; (i = buf.indexOf('\n')) !== -1; buf = buf.slice(i + 1)) {
        const msg = JSON.parse(buf.slice(0, i));

        if (msg.request?.subtype === 'initialize') {
          at.say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
        } else if (msg.type === 'control_request') {
          at.asked = msg.request.subtype;
        } else if (msg.type === 'user') {
          at.got.push(msg);
          lifecycle && at.say({ type: 'command_lifecycle', command_uuid: msg.uuid, state: 'queued' });
        }
      }
    });
    proc.stdin.on('finish', () => setImmediate(proc.kill));
    at.procs.push(proc);
    at.proc = proc;

    return proc;
  };

  at.say = (o) => at.proc.stdout.write(`${ JSON.stringify(o) }\n`);
  at.life = (msg, state) => lifecycle && at.say({ type: 'command_lifecycle', command_uuid: msg.uuid, state });
  // Read: said back, and started.
  at.reads = (msg) => {
    at.say({ ...msg, isReplay: true });
    at.life(msg, 'started');
  };
  at.runs = (id, name = 'Bash') => at.say({ type: 'assistant', message: { id: `m-${ id }`, content: [{ type: 'tool_use', id, name, input: { command: id } }] } });
  at.answers = (id) => at.say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `out ${ id }` }] } });
  at.says = (text) => at.say({ type: 'assistant', message: { id: `m-${ text }`, content: [{ type: 'text', text }] } });
  at.ends = (more = {}) => at.say({ type: 'result', subtype: 'success', is_error: false, result: '', ...more });
  at.adapter = new ClaudeStreamAdapter({ id: 'unit-mid-1', spawn, exitGraceMs: 50, killGraceMs: 50, ...opts });
  at.shape = () => at.adapter.state.turns.map((t) => (t.role === 'user' ? `you: ${ t.text }` : `claude: ${ [...t.toolCalls.map((c) => `${ c.toolCallId }=${ c.status }`), t.text].filter(Boolean).join(' ') } (${ t.status })`));
  at.queue = () => at.adapter.state.queuedFollowUps.map((q) => q.text);

  return at;
}

/** Started, its first message read and its first command running. */
async function working(opts) {
  const c = claude(opts);

  await c.adapter.startSession({});
  c.first = c.adapter.sendTurn('FAKE first');
  c.first.catch(() => {});
  await tick();
  c.reads(c.got[0]);
  c.runs('one');
  await tick();

  return c;
}

test('claude is given a message sent mid-turn at once, and it is said where claude read it: the turn goes on after it', async() => {
  const c = await working();
  const ends = [];

  c.adapter.on('event', (e) => e.type === 'turn_end' && ends.push(e));
  assert.deepEqual(await c.adapter.sendTurn('FAKE second').then((q) => [q.queued, q.position]), [true, 1]);
  await tick();
  assert.deepEqual(c.got.map((m) => textOf(m.message.content)), ['FAKE first', 'FAKE second'], 'written while the turn runs');
  assert.deepEqual(c.queue(), ['FAKE second'], 'and queued until claude reads it');
  const began = c.adapter.state.turns.at(-1).createdAt;

  c.answers('one');
  c.reads(c.got[1]);
  c.runs('two');
  await tick();
  assert.deepEqual(c.queue(), []);
  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=completed (completed)', 'you: FAKE second', 'claude: two=in_progress (working)']);
  const running = c.adapter.state.turns.at(-1);

  assert.deepEqual([c.adapter.state.phase, c.adapter.state.turnId, running.since], ['working', running.id, began], 'one turn, its time from its start');
  assert.equal(ends.length, 0, 'nothing says it ended');
  c.answers('two');
  c.says('Both done.');
  c.ends();
  await c.first;
  assert.deepEqual(c.shape().slice(2), ['you: FAKE second', 'claude: two=completed Both done. (completed)']);
  assert.deepEqual([c.adapter.state.phase, ends.length], ['idle', 1]);
  await c.adapter.close();
});

test('two read together stand together, and a call answered after them is still its own turn\'s', async() => {
  const c = await working();

  await c.adapter.sendTurn('FAKE second');
  await c.adapter.sendTurn('FAKE third');
  await tick();
  c.reads(c.got[1]);
  c.reads(c.got[2]);
  c.answers('one');
  c.says('Seen.');
  await tick();
  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=completed (completed)', 'you: FAKE second', 'you: FAKE third', 'claude: Seen. (working)']);
  await c.adapter.close();
});

test('one claude had no step left to read it at starts the next turn, and the chat is never idle between the two', async() => {
  const c = await working();
  const phases = [];

  await c.adapter.sendTurn('FAKE late');
  await tick();
  c.adapter.on('state', (s) => phases.push(s.phase));
  c.answers('one');
  c.says('First done.');
  c.ends();
  // claude's word that it goes on can be a read later than the turn's end.
  await tick();
  assert.deepEqual([c.got.length, c.queue()], [2, ['FAKE late']]);
  c.life(c.got[1], 'started');
  c.say({ type: 'system', subtype: 'init' });
  c.reads(c.got[1]);
  c.says('Late done.');
  await tick();
  assert.deepEqual(c.shape().slice(-2), ['you: FAKE late', 'claude: Late done. (working)']);
  assert.ok(phases.length && phases.every((p) => p === 'working'), phases.join());
  assert.equal(c.got.length, 2, 'not sent a second time');
  c.ends();
  await tick();
  assert.deepEqual([c.adapter.state.phase, c.adapter.turnRunning()], ['idle', false]);
  await c.adapter.close();
});

test('a Stop ends the turn and claude goes on with what was queued; one sent meanwhile goes behind it', async() => {
  const c = await working();

  await c.adapter.sendTurn('FAKE instead');
  await tick();
  await c.adapter.interruptTurn();
  await tick();
  assert.equal(c.asked, 'interrupt');
  c.say({ type: 'result', subtype: 'error_during_execution', terminal_reason: 'aborted_tools' });
  await tick();
  assert.deepEqual([c.adapter.turnRunning(), c.adapter.state.phase], [false, 'working'], 'stopped, with one to begin');
  assert.equal((await c.adapter.sendTurn('FAKE after')).queued, true);
  await tick();
  c.reads(c.got[1]);
  c.says('Instead done.');
  await tick();
  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=cancelled (cancelled)', 'you: FAKE instead', 'claude: Instead done. (working)']);
  assert.deepEqual([c.got.length, c.queue()], [3, ['FAKE after']]);
  await c.adapter.close();
});

test('a claude that says nothing of what it does with a message is given the next only once its turn ends', async() => {
  const c = await working({ lifecycle: false });

  await c.adapter.sendTurn('FAKE second');
  await tick();
  assert.equal(c.got.length, 1, 'held here, as before');
  c.answers('one');
  c.says('First done.');
  c.ends();
  await tick();
  assert.deepEqual(c.got.map((m) => textOf(m.message.content)), ['FAKE first', 'FAKE second']);
  await c.adapter.close();
});

test('claude gone before it read a message: the next claude is sent it, once', async() => {
  const c = await working();

  await c.adapter.sendTurn('FAKE second');
  await tick();
  c.proc.kill();
  await tick();
  assert.deepEqual([c.adapter.state.phase, c.queue()], ['gone', ['FAKE second']]);
  await c.adapter.startSession({});
  await tick();
  assert.deepEqual(c.got.map((m) => textOf(m.message.content)), ['FAKE first', 'FAKE second', 'FAKE second'], 'to each claude once');
  c.reads(c.got[2]);
  c.says('Second done.');
  c.ends();
  await tick();
  assert.deepEqual([c.adapter.state.phase, c.queue(), c.shape().slice(-2)], ['idle', [], ['you: FAKE second', 'claude: Second done. (completed)']]);
  await c.adapter.close();
});

test('agents-api restarted with a message still queued: it is on disk, sent by the next, and gone once read', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mid-turn-'));
  const file = path.join(dir, 'unit-mid-1.followups');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = await working({ sessionsDir: dir });

  await c.adapter.sendTurn('FAKE second');
  await tick();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await c.adapter.close();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((q) => [q.text, 'given' in q]), [['FAKE second', false]]);

  const next = claude({ sessionsDir: dir });

  await next.adapter.startSession({});
  await tick();
  assert.deepEqual(next.got.map((m) => textOf(m.message.content)), ['FAKE second']);
  assert.equal(fs.existsSync(file), false);
  await next.adapter.close();

  fs.writeFileSync(file, JSON.stringify([{ id: 'x', text: 'FAKE from days ago', queuedAt: Date.now() - 2 * 24 * 3600_000 }]));
  const later = claude({ sessionsDir: dir });

  await later.adapter.startSession({});
  await tick();
  assert.equal(later.got.length, 0, 'nobody waits for one that old');
  await later.adapter.close();
});

test('claude sums the conversation up in the middle of a turn: said there, with all that came before it kept', async() => {
  const c = await working();
  const summary = 'This session is being continued from a previous conversation that ran out of context. FAKE summary';

  c.answers('one');
  c.say({ type: 'system', subtype: 'compact_boundary' });
  c.say({ type: 'user', isSynthetic: true, isReplay: false, message: { role: 'user', content: summary } });
  // claude's other notes to itself stay its own.
  c.say({ type: 'user', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  c.runs('two');
  await tick();
  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=completed (completed)', `you: ${ summary }`, 'claude: two=in_progress (working)']);
  await c.adapter.close();
});

test('on a machine, one its claude read while agents-api was away is still said; its own first message is not said twice', async() => {
  const c = await working({ machine: 'FAKE' });

  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=in_progress (working)']);
  c.answers('one');
  c.say({ type: 'user', isReplay: true, uuid: 'from-before', message: { role: 'user', content: [{ type: 'text', text: 'FAKE sent before' }] } });
  c.says('Seen.');
  await tick();
  assert.deepEqual(c.shape(), ['you: FAKE first', 'claude: one=completed (completed)', 'you: FAKE sent before', 'claude: Seen. (working)']);
  await c.adapter.close();

  // In this pod claude goes with agents-api, so every message it reads is one the state has.
  const here = await working();

  here.say({ type: 'user', isReplay: true, uuid: 'unknown', message: { role: 'user', content: 'FAKE unknown' } });
  await tick();
  assert.deepEqual(here.shape(), ['you: FAKE first', 'claude: one=in_progress (working)']);
  await here.adapter.close();
});

test('on a machine, one read once the turn had ended is said before its answer, and a command\'s own lines are not', async() => {
  const c = await working({ machine: 'FAKE' });

  c.answers('one');
  c.ends();
  await tick();
  c.say({ type: 'system', subtype: 'init' });
  c.say({ type: 'user', isReplay: true, uuid: 'from-before', message: { role: 'user', content: 'FAKE sent before' } });
  c.say({ type: 'user', isReplay: true, uuid: 'its-own', message: { role: 'user', content: '<local-command-stdout>FAKE</local-command-stdout>' } });
  c.says('Seen.');
  await tick();
  assert.deepEqual(c.shape().slice(2), ['you: FAKE sent before', 'claude: Seen. (working)']);
  await c.adapter.close();
});

test('a start draws the end of a long conversation at once and all of it a moment later, with what was said meanwhile after it', async(t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mid-turn-home-'));
  const file = claudeTranscriptPath('s-long', { home, cwd: '/work/demo' });
  const lines = Array.from({ length: 40 }, (_, i) => [
    { type: 'user', uuid: `u-${ i }`, message: { role: 'user', content: `FAKE ask ${ i }` } },
    { type: 'assistant', uuid: `a-${ i }`, message: { id: `m-${ i }`, content: [{ type: 'text', text: `FAKE answer ${ i } ${ 'x'.repeat(100_000) }` }] } },
  ]).flat();

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${ lines.map((l) => JSON.stringify(l)).join('\n') }\n`);
  const c = claude({ home });

  await c.adapter.startSession({ sessionId: 's-long', cwd: '/work/demo' });
  assert.ok(c.adapter.state.turns.length < 60, 'its end, for the first paint');
  c.adapter.sendTurn('FAKE now').catch(() => {});
  await c.adapter.historyRead;
  const said = c.adapter.state.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text);

  assert.deepEqual(said, [...Array.from({ length: 40 }, (_, i) => `FAKE ask ${ i }`), 'FAKE now'], 'all of it, once each, in order');
  await tick();
  c.reads(c.got[0]);
  c.says('Here.');
  await tick();
  assert.equal(c.shape().at(-1), 'claude: Here. (working)', 'the running turn is still the one drawn');
  await c.adapter.close();
});

test('each call has when it began', async() => {
  const before = Date.now();
  const c = await working();
  const [call] = c.adapter.state.turns.at(-1).toolCalls;

  assert.ok(call.startedAt >= before && call.startedAt <= Date.now());
  await c.adapter.close();
});
