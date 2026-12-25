// Recorded claude sessions (claude 2.1.353, Builder D's reference-clients spike) replayed through P1's
// ClaudeStreamAdapter: every frame classed, the invariants the page relies on, and the page's view against a golden
// (`<recording>.view.json`; UPDATE_REPLAY=1 rewrites them). The recordings are D's, pruned to what the adapter reads,
// with neutral paths and claude's thinking blanked to its length.
//
// Not here, each for a reason the pm has:
//   - D's `probe`: its frames are the account's settings, models and sign-in, which are not fixture material, and its
//     one view check is the mode a `set_permission_mode` leaves, read from `system/status`, which is P2's.
//   - D's `agy-a` and `agy-b`: an agy replay (the same harness over AgyAcpAdapter) is still to be written; P2's.
//   - D's golden views: P2's adapter made them. Here the view is P1's, which differs only in the mode label (`manual`
//     against `default`, and the plan mode claude leaves), P2's mode work.
//   - The known gaps COVERAGE lists (slash-command output, rate limits, redacted thinking): ruled into
//     phases by the pm, and listed by the last test so a new one is seen.
//
// `subagent-background` and `subagent-background-ask` are the real claude 2.1.353 binary's own stream (bypass, and the
// default mode, where each subagent asks for its Bash) against a stand-in Messages API on localhost: two background
// subagents, a main turn that ends while they run, and the turn claude starts by itself at each one's notification.
// `background-command` is the same for one Bash run in the background (its prompt's words put in after).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { replay, COVERAGE, FakeTransport } from './claude-replay.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { callEnded, interruptedLine } from '../chat-interrupted.mjs';
import { fnOf } from './chat-p1-page-rig.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'claude', 'stream');
const RECORDINGS = fs.readdirSync(DIR).filter((f) => f.endsWith('.ndjson')).sort();
const run = (name) => replay(path.join(DIR, `${ name }.ndjson`), ClaudeStreamAdapter);
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** chat-conversation.ts's normalizeAdapterTurn, which every state frame's turns go through, as a module of its own. */
async function pageNormalize() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-normalize-'));
  const file = path.join(dir, 'normalize.ts');

  fs.writeFileSync(file, [
    `import { formatToolOutput } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-format.mjs')).href) };`,
    `import { isCompactText, noteOf } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-transcript.mjs')).href) };`,
    'type ChatMessage = any; type ChatToolCall = any;',
    fnOf(fs.readFileSync(path.join(PKG, 'chat-conversation.ts'), 'utf8'), 'export function normalizeAdapterTurn('),
  ].join('\n'));
  try {
    return (await import(pathToFileURL(file).href)).normalizeAdapterTurn;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const normalizeAdapterTurn = await pageNormalize();

test('the corpus is there: every scenario D recorded for claude but the probe, and the background work', () => {
  assert.deepEqual(RECORDINGS.map((f) => f.replace(/\.ndjson$/, '')).sort(), [
    'ask', 'compact', 'interrupt-control', 'interrupt-sigint', 'interrupt-sigint-2', 'kill', 'long-output', 'max-turns',
    'permission', 'permission-deny', 'plan', 'resume', 'subagent', 'subagent-background', 'subagent-background-ask',
    'background-command',
  ].sort());
});

for (const file of RECORDINGS) {
  const name = file.replace(/\.ndjson$/, '');

  test(`replay ${ name }: every frame classed, the invariants hold, and the page sees its golden view`, async() => {
    const got = await run(name);
    const golden = path.join(DIR, `${ name }.view.json`);

    assert.deepEqual(got.unknown, [], 'frames in no class: handled, ignored or a known gap');
    assert.deepEqual(got.problems, []);
    if (process.env.UPDATE_REPLAY === '1' || !fs.existsSync(golden)) {
      fs.writeFileSync(golden, `${ JSON.stringify(got.view, null, 1) }\n`);
    }
    assert.deepEqual(got.view, JSON.parse(fs.readFileSync(golden, 'utf8')));
  });
}

test('Stop is the interrupt request: claude stays up, the turn ends stopped with its tool, and the next message is the same claude\'s', async() => {
  const got = await run('interrupt-control');
  const [user, stopped, user2, next] = got.view.turns;

  assert.deepEqual(got.signals, [], 'no SIGINT: claude is not ended');
  assert.deepEqual(got.writes.map((w) => w.type + (w.request ? `/${ w.request.subtype }` : '')), ['user', 'control_request/interrupt', 'user']);
  assert.equal(got.view.turns.length, 4, 'no empty turns from the frames after the Stop');
  assert.equal(user.role, 'user');
  assert.deepEqual([stopped.status, stopped.toolCalls.map((c) => [c.title, c.status])], ['cancelled', [['Bash', 'cancelled']]]);
  assert.equal(user2.text, 'Reply with one word: back.');
  assert.deepEqual([next.status, next.text], ['completed', 'back']);
  assert.equal(got.events.filter((e) => e.type === 'error').length, 0, 'a Stop is no error');
  assert.deepEqual(got.events.filter((e) => e.type === 'turn_end').map((e) => e.stopReason), ['cancelled', 'end_turn']);
  const ended = got.events.findIndex((e) => e.type === 'session_closed');

  assert.ok(ended === -1 || ended > got.events.findIndex((e) => e.stopReason === 'end_turn'), 'claude ends when the host ends it, after the next turn');
});

test('Stop on a claude recorded with SIGINT: stopped, and its exit after is said as the CLI gone, not as the turn failing', async() => {
  const got = await run('interrupt-sigint');

  assert.deepEqual(got.view.turns.slice(1).map((t) => [t.status, t.toolCalls.map((c) => c.status)]), [['cancelled', ['cancelled']]]);
  assert.equal(got.view.phase, 'gone');
  assert.deepEqual(got.events.filter((e) => e.type === 'error').map((e) => e.failure), ['cli-exited']);
});

test('a crash mid-tool ends the tool with its turn: nothing left spinning, the call cut off and not failed, and the turn said interrupted, with Continue', async() => {
  const got = await run('kill');

  assert.equal(got.view.phase, 'gone');
  assert.deepEqual(got.view.turns.slice(1).map((t) => [t.status, t.toolCalls.map((c) => [c.title, c.status, c.output])]), [['interrupted', [['Bash', 'interrupted', '']]]]);
  // As the page reads it (normalizeAdapterTurn, its own): no result and no error, so the call is drawn "Interrupted" in
  // the idle tone, not as a command that failed; and the turn's line, not a silent end.
  const turn = normalizeAdapterTurn({ ...got.view.turns.at(-1), id: 'a-kill' }, 1);
  const [call] = turn.tools;

  assert.deepEqual([call.result, call.isError], [undefined, false]);
  assert.deepEqual(callEnded(call.result, null, turn.ended), { word: 'Interrupted', part: 'interrupted' });
  assert.deepEqual(interruptedLine(turn, { latest: true }), { words: 'Interrupted before replying.', canContinue: true });
});

test('an error result carries its code, and claude\'s diagnostics only on the event, for the log', async() => {
  const got = await run('max-turns');
  const errors = got.events.filter((e) => e.type === 'error');

  assert.deepEqual([got.view.errorCode, got.view.error], ['max-turns', 'Claude stream turn failed']);
  assert.deepEqual(errors.map((e) => [e.code, e.detail]), [['max-turns', 'Reached maximum number of turns (1)']]);
  assert.equal(JSON.stringify(got.view).includes('Reached maximum'), false);
});

test('the known gaps, by name: a new one is a pm\'s ruling, not a surprise', async() => {
  const gaps = new Set();

  for (const file of RECORDINGS) {
    for (const key of (await replay(path.join(DIR, file), ClaudeStreamAdapter)).gaps) {
      gaps.add(key);
    }
  }
  assert.deepEqual([...gaps].sort(), [
    'rate_limit_event', 'system/thinking_tokens', 'user/local-command',
  ]);
});

/** A claude the test speaks for: started over a FakeTransport, its frames sent by `say`, a tick after each. */
async function claudeHere(opts = {}) {
  const transport = new FakeTransport();
  const adapter = new ClaudeStreamAdapter({
    id: 'here', transport, home: '/nonexistent', ...opts,
  });
  const events = [];

  adapter.on('error', () => {});
  adapter.on('event', (e) => events.push(e));
  await adapter.startSession({ transport, home: '/nonexistent' });
  const tick = () => new Promise((r) => setImmediate(r));
  const say = async(...frames) => {
    for (const f of frames) {
      transport.stdout.emit('data', `${ JSON.stringify(f) }\n`);
      await tick();
    }
  };

  return {
    adapter, transport, events, say, tick,
  };
}
const SAID = (text) => ({ type: 'user', isReplay: true, message: { role: 'user', content: [{ type: 'text', text }] } });
const BASH = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fake1', name: 'Bash', input: { command: 'sleep 30' } }] } };
const REJECTED = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake1', content: 'The user doesn\'t want to proceed with this tool use.', is_error: true }] } };
const ABORTED = {
  type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools', errors: ['[ede_diagnostic] FAKE'], result: '',
};

test('a Stop claude does not answer is ended here with SIGINT after stopGraceMs, and what claude says after lands on that turn', async() => {
  const c = await claudeHere({ stopGraceMs: 30 });
  const sent = c.adapter.sendTurn('FAKE run it');

  await c.say(SAID('FAKE run it'), BASH);
  await c.adapter.interruptTurn();
  assert.deepEqual(c.transport.signals, [], 'claude is asked first');
  const ended = await sent;

  assert.deepEqual([ended.stopReason, c.transport.signals], ['cancelled', ['SIGINT']]);
  assert.deepEqual([c.adapter.state.phase, c.adapter.state.turns.length], ['idle', 2]);
  // Late: the rejected result goes to the stopped turn's call, the result to nobody. No turn is made for either.
  await c.say(REJECTED, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }, ABORTED);
  const turns = c.adapter.snapshot().turns;

  assert.equal(turns.length, 2, 'no phantom turns');
  assert.deepEqual([turns[1].status, turns[1].toolCalls.map((t) => t.status)], ['cancelled', ['cancelled']]);
  assert.equal(c.events.filter((e) => e.type === 'error').length, 0);
  assert.equal(c.adapter.state.error, '');
});

test('claude ending a turn as aborted is a stop whoever asked, and a claude gone mid-stop leaves it stopped, not failed', async() => {
  const own = await claudeHere();
  const ran = own.adapter.sendTurn('FAKE run it');

  await own.say(SAID('FAKE run it'), BASH, REJECTED, ABORTED);
  assert.equal((await ran).stopReason, 'cancelled', 'no Stop of ours, and still not an error');
  assert.equal(own.events.filter((e) => e.type === 'error').length, 0);

  const gone = await claudeHere();
  const going = gone.adapter.sendTurn('FAKE run it');

  await gone.say(SAID('FAKE run it'), BASH);
  await gone.adapter.interruptTurn();
  gone.transport.emit('exit', null, 'SIGKILL');
  await gone.tick();
  assert.equal((await going).stopReason, 'cancelled');
  const turn = gone.adapter.snapshot().turns[1];

  assert.deepEqual([turn.status, turn.toolCalls[0].status, gone.adapter.state.phase], ['cancelled', 'cancelled', 'gone']);
  assert.deepEqual(gone.events.filter((e) => e.type === 'error').map((e) => e.failure), ['cli-exited'], 'the CLI gone is said, as always');
});

test('an error\'s code goes with its words: the next turn clears both', async() => {
  const c = await claudeHere();
  // Settled as it happens, so its rejection is not left unheld while claude speaks.
  const failed = c.adapter.sendTurn('FAKE one').then(() => null, (e) => e);

  await c.say(SAID('FAKE one'), {
    type: 'result', subtype: 'error_max_budget_usd', is_error: true, errors: ['FAKE budget words'], result: '',
  });
  assert.ok(await failed instanceof Error);
  assert.deepEqual([c.adapter.state.errorCode, c.adapter.state.error], ['max-budget', 'Claude stream turn failed']);
  const next = c.adapter.sendTurn('FAKE two');

  assert.deepEqual([c.adapter.state.errorCode, c.adapter.state.error], [undefined, '']);
  await c.say(SAID('FAKE two'), { type: 'result', subtype: 'success', is_error: false, result: 'ok' });
  await next;
  // An error with no code of claude's own: claude's words, and 'failed'.
  const other = c.adapter.sendTurn('FAKE three').then(() => null, (e) => e);

  await c.say(SAID('FAKE three'), { type: 'result', subtype: 'success', is_error: true, result: 'FAKE API Error: overloaded' });
  assert.ok(await other instanceof Error);
  assert.deepEqual([c.adapter.state.errorCode, c.adapter.state.error], ['failed', 'FAKE API Error: overloaded']);
  // One that ends mid-tool ends its tool too.
  const mid = c.adapter.sendTurn('FAKE four').then(() => null, (e) => e);

  await c.say(SAID('FAKE four'), BASH, {
    type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'model_error', errors: ['FAKE'], result: '',
  });
  assert.ok(await mid instanceof Error);
  const turn = c.adapter.snapshot().turns.at(-1);

  assert.deepEqual([turn.status, turn.toolCalls.map((t) => t.status), c.adapter.state.errorCode], ['error', ['error'], 'execution']);
});
