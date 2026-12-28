// A turn cut off in its first words (V28): claude and agy write a message to their transcripts only once it is complete, so
// what was said of it is kept beside the chat (`<id>.cut`) and put back where the chat is read from its transcript. What a
// restart of agents-api gives the page is in restore-rig.test.mjs; here is where each goes, and what is left as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { claudeHistory, DEFAULT_MAX_BYTES, hydrateClaudeTurns } from '../seed/agent/adapter-history.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (second) => Date.parse('2026-01-02T10:00:00.000Z') + (second * 1000);
const iso = (second) => new Date(at(second)).toISOString();

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-turns-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

const asked = (second, content, more = {}) => ({ type: 'user', uuid: `u-${ second }`, timestamp: iso(second), message: { role: 'user', content }, ...more });
const replied = (second, text, stop = 'end_turn', more = {}) => ({
  type:      'assistant',
  uuid:      `a-${ second }`,
  timestamp: iso(second),
  message:   {
    id: `msg_${ second }`, role: 'assistant', model: 'claude-stand-in-5', stop_reason: stop, content: [{ type: 'text', text }], ...more,
  },
});
const kept = (from, until, text) => ({
  from: at(from), at: at(until), text, thought: '',
});

/** The turns read back from these lines, with these kept, as `[role, text, status]`; both reads of a transcript, which must agree. */
async function read(t, lines, cut, more = {}) {
  const dir = folder(t);
  const filePath = path.join(dir, 'transcript.jsonl');
  const file = path.join(dir, 'sample.cut');

  fs.writeFileSync(filePath, `${ lines.map((l) => JSON.stringify(l)).join('\n') }\n`);
  cut && fs.writeFileSync(file, JSON.stringify(cut));
  const drawn = (turns) => turns.map((x) => (x.role === 'user' ? x.text : [x.text, x.status]));
  const turns = drawn(hydrateClaudeTurns('', { filePath, cut: file, ...more }));

  assert.deepEqual(drawn(await claudeHistory(filePath, { upTo: fs.statSync(filePath).size, cut: file, ...more })), turns);

  return turns;
}

test('what was kept of a turn goes under what it answers, wherever that is by now', async(t) => {
  const lines = [asked(0, 'one'), asked(60, 'two'), replied(61, 'Two.')];

  assert.deepEqual(await read(t, lines, [kept(0, 20, 'So far')]), ['one', ['So far', 'interrupted'], 'two', ['Two.', 'completed']]);
  // Queued while the first ran, so given to the claude after it.
  assert.deepEqual(await read(t, [...lines, asked(90, 'three')], [kept(0, 20, 'So far'), kept(90, 95, 'And')]), [
    'one', ['So far', 'interrupted'], 'two', ['Two.', 'completed'], 'three', ['And', 'interrupted'],
  ]);
});

test('a turn the transcript has too is one turn: its words, the longer of the two, and how it ended', async(t) => {
  // Cut in its second message: the first is written.
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(5, 'First.', 'tool_use')], [kept(0, 20, 'First.\n\nThen')]), ['one', ['First.\n\nThen', 'interrupted']]);
  // Finished while agents-api went: what was kept is less than it said.
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(21, 'All of it.')], [kept(0, 20, 'All')]), ['one', ['All of it.', 'completed']]);
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(21, 'All of it.')], [kept(0, 20, 'All of it.')]), ['one', ['All of it.', 'completed']]);
  // Cut during a command, and the chat went on since.
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(5, 'First.', 'tool_use'), asked(60, 'two'), replied(61, 'Two.')], [kept(0, 20, 'First.')]), [
    'one', ['First.', 'interrupted'], 'two', ['Two.', 'completed'],
  ]);
  // Its message never reached the transcript: the reply before it is another turn's, and stays.
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(5, 'One.')], [kept(30, 40, 'Something longer')]), ['one', ['One.', 'completed']]);
});

test('with nothing kept, the last thing asked and not answered is cut off, and what asks nothing is not', async(t) => {
  assert.deepEqual(await read(t, [asked(0, 'one')]), ['one', ['', 'interrupted']]);
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(5, 'First.', 'tool_use')]), ['one', ['First.', 'interrupted']]);
  // A machine's claude, which may be at it still.
  assert.deepEqual(await read(t, [asked(0, 'one')], null, { running: true }), ['one']);
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(5, 'First.', 'tool_use')], null, { running: true }), ['one', ['First.', 'completed']]);
  // Its copy here is never beyond the tail, so the whole read, which does not ask whether claude is at it, never runs.
  assert.ok(Number(/tail -c (\d+)/.exec(fs.readFileSync(new URL('../seed/agent/machine-transport.mjs', import.meta.url), 'utf8'))[1]) <= DEFAULT_MAX_BYTES);
  const skill = '<command-message>sample</command-message>\n<command-name>/sample</command-name>';

  assert.deepEqual(await read(t, [asked(0, skill)]), [skill, ['', 'interrupted']]);
  // claude's own word for the reply it never gave, written on its next start.
  assert.deepEqual(await read(t, [asked(0, 'one'), replied(30, 'No response requested.', 'stop_sequence', { model: '<synthetic>' })]), ['one', ['', 'interrupted']]);
  for (const own of [
    '[Request interrupted by user]', '<local-command-stdout>Done</local-command-stdout>', '<command-name>/cost</command-name>\n<command-message>cost</command-message>',
    '<task-notification><status>completed</status></task-notification>', 'This session is being continued from a previous conversation that ran out of context.',
  ]) {
    assert.deepEqual(await read(t, [asked(0, own)]), [own]);
  }
});

const crashed = {
  ClaudeStreamAdapter: (adapter) => Object.assign(adapter, { _resolveExit() {} })._handleProcessExit(1, null, null),
  AgyAcpAdapter:       (adapter) => Object.assign(adapter, { _exited: true })._promptFailed(adapter._activePrompt, new Error('gone')).catch(() => {}),
};

for (const [Adapter, running, stop] of [[ClaudeStreamAdapter, '_activeTurn', 'stopping'], [AgyAcpAdapter, '_activePrompt', 'stop']]) {
  test(`${ Adapter.name }: what a turn had said is on disk before its CLI is told to go, and only a turn cut off is kept`, async(t) => {
    const dir = folder(t);
    const file = path.join(dir, 'sample.cut');
    const letGo = async(turn, more = {}, ending = (adapter) => adapter.close()) => {
      const adapter = new Adapter({ id: 'sample', sessionsDir: dir, ...more });

      adapter[running] = { handed: true, assistantTurn: { createdAt: 1, text: 'So far', thought: '' }, reject() {}, ...turn };
      const closing = ending(adapter);
      // Read at once: agents-api can be ended while the CLI is still going.
      const now = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];

      await closing;

      return now.map((c) => [c.from, c.text]);
    };

    // Not one the person stopped, one its CLI never took, or a machine's, which goes on there.
    assert.deepEqual(await letGo({ [stop]: true }), []);
    assert.deepEqual(await letGo({ handed: false, userTurn: {} }), []);
    assert.deepEqual(await letGo({}, { machine: { name: 'sample' } }), []);
    assert.deepEqual(await letGo({}), [[1, 'So far']]);
    // The same turn again is the same turn; another is another.
    assert.deepEqual(await letGo({ assistantTurn: { createdAt: 1, text: 'So far, more', thought: '' } }), [[1, 'So far, more']]);
    assert.deepEqual(await letGo({ assistantTurn: { createdAt: 2, text: '', thought: '' } }), [[1, 'So far, more'], [2, '']]);
    // A CLI that crashed: the chat says so now, and has to after the next restart.
    assert.deepEqual(await letGo({ assistantTurn: { createdAt: 3, text: 'Then', thought: '', toolCalls: [] } }, {}, crashed[Adapter.name]), [[1, 'So far, more'], [2, ''], [3, 'Then']]);
  });
}

test('state-api.sh stop: the server is let finish keeping what its chats had said before what is left is killed', async(t) => {
  const dir = folder(t);
  const seed = path.join(dir, 'seed');
  const env = { ...process.env, SEED: seed, STATE_API_RUN: path.join(dir, 'run'), STATE_API_PORT: '1' };
  const script = (word) => spawnSync('/bin/sh', [path.join(PKG, 'seed/agent/state-api.sh'), word], { env, encoding: 'utf8', timeout: 20_000 });

  fs.mkdirSync(seed);
  // A server under load: 700 ms before it has kept what it has to.
  fs.writeFileSync(path.join(seed, 'state-api.mjs'), `
import fs from 'node:fs';
process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync('${ dir }/kept', ''); process.exit(0); }, 700));
fs.writeFileSync('${ dir }/up', '');
setInterval(() => {}, 1000);
`);
  t.after(() => script('stop'));
  assert.match(script('start').stdout, /state-api started/);
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, 'up')); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(script('stop').status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'kept')), 'it was killed first');
  assert.match(script('status').stdout, /not running/);
});
