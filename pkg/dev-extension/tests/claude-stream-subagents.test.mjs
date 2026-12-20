// A structured claude chat's subagents, as the page lists them: `state.subagents`, the `{ rows, turnAt }` block agents-api
// sends a tmux read as `frame.subagents` (subagents.mjs's rows), from claude's own stream. The recordings are the real
// claude 2.1.353 binary against a stand-in Messages API (claude-replay-corpus.test.mjs says how): two subagents started
// in the background, the main turn ending while they run, and claude starting a turn of its own at each notification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeTransport } from './claude-replay.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { claudeTranscriptPath } from '../seed/agent/adapter-history.mjs';
import { wireRow } from '../subagents.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'claude', 'stream');
const tick = () => new Promise((r) => setImmediate(r));

/**
 * A recording played into an adapter frame by frame, the clock at each frame's own time, the host's answers given as
 * the recording gave them. `steps[i]` is the state after record i; `at(pred)` the first record index matching.
 */
async function play(name, { until = () => Infinity } = {}) {
  const rec = fs.readFileSync(path.join(DIR, `${ name }.ndjson`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const stopAt = until(rec);
  const transport = new FakeTransport();
  let clock = Date.parse(rec.find((r) => r.f?.written_at)?.f.written_at);
  const adapter = new ClaudeStreamAdapter({
    id: 'subagents', transport, home: '/nonexistent', now: () => clock,
  });

  adapter.on('error', () => {});
  await adapter.startSession({ transport, home: '/nonexistent' });
  const steps = [];
  const sent = [];

  for (const [i, r] of rec.entries()) {
    if (i > stopAt) {
      break;
    }
    const when = r.f?.written_at || r.f?.timestamp;

    clock = when ? Math.max(clock, Date.parse(when)) : clock;
    if (r.k === 'in' && r.f?.type === 'user') {
      sent.push(adapter.sendTurn(r.f.message.content[0].text).catch(() => {}));
    } else if (r.k === 'in' && r.f?.type === 'control_response') {
      sent.push(adapter.respondToRequest(r.f.response.request_id, 'allow').catch(() => {}));
    } else if (r.k === 'out' && r.f) {
      transport.stdout.emit('data', `${ JSON.stringify(r.f) }\n`);
    }
    await tick();
    steps[i] = adapter.snapshot();
  }

  return {
    adapter, transport, rec, steps, sent,
    at:    (pred) => rec.findIndex(pred),
    rows:  (i) => steps[i].subagents?.rows || [],
    row:   (i, id) => (steps[i].subagents?.rows || []).find((r) => r.launchId === id),
  };
}
const out = (type, subtype) => (r) => r.k === 'out' && r.f?.type === type && (!subtype || r.f.subtype === subtype);
const ONE = 'toolu_main_agent_one';
const TWO = 'toolu_main_agent_two';

test('a subagent is listed from task_started, by its description and type, live while it runs and done at its notification', async() => {
  const p = await play('subagent-background');
  const started = p.at(out('system', 'task_started'));
  const first = p.row(started, ONE);

  assert.equal(p.rows(started - 1).length, 0, 'nothing before claude says the task started');
  assert.deepEqual([first.id, first.name, first.description, first.type, first.kind, first.cli], [p.rec[started].f.task_id, 'Echo one', 'Echo one', 'general-purpose', 'agent', 'claude']);
  assert.equal(first.state, 'starting');
  const bash = p.at((r) => out('assistant')(r) && r.f.parent_tool_use_id === ONE);

  assert.equal(p.row(bash, ONE).state, 'working');
  assert.equal(p.row(bash, ONE).activity.label.length > 0, true, 'what it is doing');
  const noted = p.at((r) => out('system', 'task_notification')(r) && r.f.tool_use_id === ONE);

  assert.equal(p.row(noted - 2, ONE).state, 'working', 'still working until claude says it ended');
  assert.deepEqual([p.row(noted, ONE).state, p.row(noted, ONE).endedAt], ['done', p.rec[noted].f.written_at]);
  assert.deepEqual(p.row(noted, ONE).result, { summary: 'Subagent one is finished: from-one.', full: 'Subagent one is finished: from-one.', outputFile: p.rec[noted].f.output_file }, 'its report whole, for the page to fold');
  assert.equal(p.row(noted, TWO).state, 'working', 'the other one is still going');
  const last = p.steps.length - 1;

  assert.deepEqual(p.rows(last).map((r) => [r.launchId, r.state]), [[ONE, 'done'], [TWO, 'done']]);
});

test('the main turn ends with them running: idle, both rows live, and turnAt the person\'s message', async() => {
  const before = Date.now();
  const p = await play('subagent-background');
  const ended = p.at(out('result'));
  const s = p.steps[ended];

  assert.equal(s.phase, 'idle');
  // claude ends it before either has said a word: both started, neither over.
  assert.deepEqual(p.rows(ended).map((r) => [r.launchId, r.state]), [[ONE, 'starting'], [TWO, 'starting']]);
  assert.equal(s.subagents.turnAt, new Date(s.turns.find((t) => t.role === 'user').createdAt).toISOString());
  assert.ok(Date.parse(s.subagents.turnAt) >= before);
  assert.deepEqual(p.adapter.snapshot().subagents, p.adapter.state.subagents, 'every state the page is sent carries them');
});

test('claude\'s own turn at a notification: working with no message of the person\'s, completed at its result, and no subagent words in any turn', async() => {
  const p = await play('subagent-background');
  const firstEnd = p.at(out('result'));
  const own = p.rec.findIndex((r, i) => i > firstEnd && out('stream_event')(r));
  const s = p.steps[own];

  assert.equal(s.phase, 'working');
  assert.equal(s.turns.at(-1).id, s.turnId);
  assert.deepEqual([s.turns.at(-1).role, s.turns.at(-1).status], ['assistant', 'working']);
  assert.equal(s.turns.filter((t) => t.role === 'user').length, 1, 'no message the person did not send');
  const last = p.steps.at(-1);

  assert.equal(last.phase, 'idle');
  assert.deepEqual(last.turns.map((t) => [t.role, t.status, t.text]), [
    ['user', undefined, 'Start two background subagents, then say they are running.'],
    ['assistant', 'completed', 'Both subagents are still running.'],
    ['assistant', 'completed', 'A subagent reported back.'],
    ['assistant', 'completed', 'A subagent reported back.'],
  ]);
  assert.deepEqual(last.turns[1].toolCalls.map((c) => c.title), ['Agent', 'Agent'], 'the subagents\' Bash calls are theirs');
});

test('a subagent\'s ask: its row waits while the request is open, and works again once it is answered', async() => {
  const p = await play('subagent-background-ask');
  const asked = p.at((r) => out('control_request')(r) && r.f.request.agent_id === p.row(p.steps.length - 1, ONE).id);
  const req = p.steps[asked].activeRequests.find((q) => q.requestId === p.rec[asked].f.request_id);

  assert.equal(req.agentId, p.rec[asked].f.request.agent_id, 'the request names its subagent');
  assert.equal(p.row(asked, ONE).state, 'waiting');
  assert.notEqual(p.row(asked, TWO).state, 'waiting');
  const answered = p.at((r) => r.k === 'in' && r.f?.response?.request_id === req.requestId);

  assert.equal(p.row(answered, ONE).state, 'working');
});

test('a command run in the background is a row too, as on tmux: its id from claude\'s answer, working, then done', async() => {
  const p = await play('background-command');
  const ended = p.at(out('result'));
  const row = p.row(ended, 'toolu_main_bash_bg');

  assert.deepEqual([row.id, row.kind, row.name, row.state], ['b2cwylmfb', 'shell', 'Wait, then say done', 'working']);
  const noted = p.at(out('system', 'task_notification'));

  assert.deepEqual([p.row(noted, 'toolu_main_bash_bg').state, p.row(noted, 'toolu_main_bash_bg').durationMs], ['done', 3018]);
  assert.equal(p.steps.at(-1).turns.at(-1).text, 'The command finished.', 'and claude\'s word on it is a turn of its own');
});

/** A claude this test speaks for, with its clock. */
async function claudeHere(opts = {}) {
  const transport = new FakeTransport();
  const adapter = new ClaudeStreamAdapter({
    id: 'here', transport, home: '/nonexistent', ...opts,
  });

  adapter.on('error', () => {});
  await adapter.startSession({ transport, home: '/nonexistent', ...opts });
  const say = async(...frames) => {
    for (const f of frames) {
      transport.stdout.emit('data', `${ JSON.stringify(f) }\n`);
      await tick();
    }
  };

  return { adapter, transport, say };
}
const T = '2026-12-20T10:00:00.000Z';
const AGENT = (id = 'toolu_fake_agent', extra = {}) => ({
  type: 'assistant', timestamp: T, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'Fake look', subagent_type: 'Explore', run_in_background: true, ...extra } }] },
});
const STARTED = (taskId = 'afake000000000001', id = 'toolu_fake_agent') => ({
  type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: id, description: 'Fake look', task_type: 'local_agent', written_at: T,
});
const SUB_BASH = (callId = 'toolu_fake_sub_1', parent = 'toolu_fake_agent') => ({
  type: 'assistant', timestamp: T, parent_tool_use_id: parent, message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: 'mkdir fake', description: 'Make fake' } }] },
});
const ASK = (extra = {}) => ({
  type: 'control_request', request_id: 'fake-ask-1', request: {
    subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'mkdir fake' }, ...extra,
  },
});

test('a subagent\'s ask with no agent_id still waits on its row, by the call it is for; one with agent_id by that alone', async() => {
  const now = () => Date.parse(T);
  const byCall = await claudeHere({ now });

  await byCall.say(AGENT(), STARTED(), SUB_BASH(), ASK({ tool_use_id: 'toolu_fake_sub_1' }));
  assert.equal(byCall.adapter.state.subagents.rows[0].state, 'waiting');
  const byName = await claudeHere({ now });

  await byName.say(AGENT(), STARTED(), ASK({ tool_use_id: 'toolu_unknown', agent_id: 'afake000000000001' }));
  assert.equal(byName.adapter.state.subagents.rows[0].state, 'waiting');
});

test('a subagent\'s ask open when claude starts a turn of its own: the chat waits on the ask, not "working"', async() => {
  const c = await claudeHere({ now: () => Date.parse(T) });

  await c.say(AGENT(), STARTED(), SUB_BASH(), ASK({ tool_use_id: 'toolu_fake_sub_1', agent_id: 'afake000000000001' }));
  await c.say({ type: 'system', subtype: 'init', permissionMode: 'default' }, { type: 'stream_event', event: { type: 'message_start' } });
  assert.equal(c.adapter.state.phase, 'permission');
  assert.ok(c.adapter.state.turnId, 'its turn is going');
});

test('a subagent a subagent started is listed under it, with its own frames its own', async() => {
  const c = await claudeHere({ now: () => Date.parse(T) });
  const inner = {
    type: 'assistant', timestamp: T, parent_tool_use_id: 'toolu_fake_agent', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fake_inner', name: 'Agent', input: { description: 'Inner look' } }] },
  };

  await c.say(AGENT(), STARTED(), inner, { ...STARTED('afake000000000002', 'toolu_fake_inner'), description: 'Inner look', spawn_depth: 2 }, SUB_BASH('toolu_fake_inner_1', 'toolu_fake_inner'));
  const [outer, nested] = c.adapter.state.subagents.rows;

  assert.deepEqual([nested.id, nested.parentId, nested.depth, outer.children], ['afake000000000002', 'afake000000000001', 2, 1]);
  assert.deepEqual([outer.toolUses, nested.toolUses], [1, 1], 'each one\'s calls its own');
});

test('frames under a call that is no subagent\'s stay on the main turn', async() => {
  const c = await claudeHere();
  const sent = c.adapter.sendTurn('FAKE go');

  await tick();
  await c.say({
    type: 'assistant', parent_tool_use_id: 'toolu_fake_skill', message: { role: 'assistant', content: [{ type: 'text', text: 'Inner words' }] },
  }, { type: 'result', subtype: 'success', result: '', stop_reason: 'end_turn' });
  await sent;
  assert.equal(c.adapter.state.turns.at(-1).text, 'Inner words');
  assert.equal(c.adapter.state.subagents, undefined, 'no rows for a chat that ran none');
});

test('an init with no turn after it, and one the person\'s message took over, leave no turn of claude\'s own for a stray frame', async() => {
  const lone = await claudeHere();

  await lone.say({ type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', result: '' });
  await lone.say({ type: 'stream_event', event: { type: 'message_start' } });
  assert.equal(lone.adapter.state.phase, 'idle');
  const taken = await claudeHere();

  await taken.say({ type: 'system', subtype: 'init' });
  const sent = taken.adapter.sendTurn('FAKE mine');

  await tick();
  await taken.say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }, { type: 'result', subtype: 'success', result: 'ok' });
  await sent;
  await taken.say({ type: 'stream_event', event: { type: 'message_start' } });
  assert.equal(taken.adapter.state.phase, 'idle');
});

test('claude gone with a subagent still running: its row is stopped, as nothing outlives it', async() => {
  // Both at their Bash, the main turn over.
  const p = await play('subagent-background', { until: (rec) => rec.findIndex((r) => out('user')(r) && r.f.parent_tool_use_id) - 1 });

  assert.deepEqual(p.adapter.state.subagents.rows.map((r) => r.state), ['working', 'working']);
  p.transport.emit('exit', 1, null);
  await tick();
  assert.deepEqual(p.adapter.state.subagents.rows.map((r) => r.state), ['stopped', 'stopped']);
});

test('a chat opened again on a fresh adapter lists its transcript\'s subagents, ended, and keeps when the person last asked', async() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-home-'));
  const cwd = path.join(home, 'work');
  const sessionId = '00000000-0000-4000-8000-00000000fake';
  const file = claudeTranscriptPath(sessionId, { home, cwd });
  const line = (type, at, content) => JSON.stringify({ type, timestamp: at, sessionId, message: { role: type, content } });
  const agent = (id, description) => ({ type: 'tool_use', id, name: 'Agent', input: { description, subagent_type: 'Explore', run_in_background: true } });

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${ [
    line('user', '2026-12-20T09:00:00.000Z', 'Look at two things'),
    line('assistant', '2026-12-20T09:00:01.000Z', [agent('toolu_fake_a', 'First look'), agent('toolu_fake_b', 'Second look')]),
    line('user', '2026-12-20T09:00:02.000Z', [{ type: 'tool_result', tool_use_id: 'toolu_fake_a', content: 'Async agent launched successfully.\nagentId: afake00000000000a (internal)' }]),
    line('user', '2026-12-20T09:00:02.500Z', [{ type: 'tool_result', tool_use_id: 'toolu_fake_b', content: 'Async agent launched successfully.\nagentId: afake00000000000b (internal)' }]),
    line('user', '2026-12-20T09:00:09.000Z', '<task-notification>\n<task-id>afake00000000000a</task-id>\n<status>completed</status>\n<summary>Agent "First look" completed</summary>\n<result>Found it.</result>\n</task-notification>'),
  ].join('\n') }\n`);
  const c = await claudeHere({ sessionId, home, cwd });
  const block = c.adapter.state.subagents;

  assert.equal(block.turnAt, '2026-12-20T09:00:00.000Z');
  assert.deepEqual(block.rows.map((r) => [r.id, r.name, r.state, r.result?.full || '']), [
    ['afake00000000000a', 'First look', 'done', 'Found it.'],
    ['afake00000000000b', 'Second look', 'stopped', ''],
  ]);
  fs.rmSync(home, { recursive: true, force: true });
});

test('a row on the wire, a tmux read\'s or a structured chat\'s, cuts its report to 1500 characters', () => {
  const row = wireRow({ id: 'a1', result: { summary: 's', full: 'x'.repeat(2000), outputFile: '' } });

  assert.equal(row.result.full.length, 1500);
  assert.equal(wireRow({ id: 'a2', result: null }).result, null);
});
