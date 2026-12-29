// agy's ask_question in a structured chat: it asks with a form (ACP's elicitation/create) once the client says it takes
// them, and writes the question into the chat and ends its turn when not, which the person saw as text they could not answer
// (2026-12-28). The forms and what agy 1.6.4 did with each answer were taken down from the real one: `accept` with a field
// per question, the person's own words in `q1_other` beside or in place of a choice, and "A1: User Skipped" for a question
// left out, a `decline` and a `cancel`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { hydrateAgyTurns } from '../seed/agent/adapter-history.mjs';
import { adapterAsk } from '../agent-conversations.mjs';
import { normalizeAdapterTurn } from '../chat-adapter.ts';
import { askRecord } from '../chat-ask-record.mjs';
import { connected, flush, makeRig, socketOf, typed, turnsOf } from './chat-p1-page-rig.mjs';

const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'machine-stubs', 'agy');
const CALL = 'call_100';
const other = (title) => ({ type: 'string', title: 'Other', description: `Optional free-form answer to: ${ title }` });
const one = (title, labels) => ({ type: 'string', title, oneOf: labels.map((label, i) => ({ const: String(i + 1), title: label })) });
const several = (title, labels) => ({ type: 'array', title, items: { anyOf: labels.map((label, i) => ({ const: String(i + 1), title: label })) } });
const COLOR = one('Which color?', ['Blue (Recommended)', 'Green', 'Red, or orange']);
const PAGES = several('Which pages?', ['Home', 'Home, signed out', 'Settings', 'Search']);
const TWO = { q1: COLOR, q1_other: other('Which color?'), q2: PAGES, q2_other: other('Which pages?') };

/** What an answered question leaves in the chat, each question with its answer: the record claude's leaves. */
const leftBy = (turn) => askRecord(normalizeAdapterTurn(turn).tools[0], 'Antigravity')?.pairs.map((p) => [p.asked, p.said]);

/** An adapter mid-turn whose agy has asked with a form of `properties`, and what the adapter writes back. */
function asked(properties, more = {}) {
  const adapter = new AgyAcpAdapter({ id: 'conv-form', spawn: () => null, isLockHeld: () => false, ...more });
  const written = [];

  adapter.started = true;
  adapter._writeJson = (msg) => written.push(msg);
  adapter._message({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: CALL, title: 'Run ask_question', name: 'ask_question', status: 'pending', kind: 'other', rawInput: { questions: Object.values(properties || {}).filter((f) => f.oneOf || f.items).map((f) => ({ question: f.title })) } } } });
  adapter._message({
    id: '1', method: 'elicitation/create', params: { sessionId: 's', toolCallId: CALL, mode: 'form', message: 'The agent has a question.', requestedSchema: { type: 'object', properties } },
  });

  return { adapter, written, request: adapter.state.activeRequests[0], left: () => leftBy(adapter.state.turns.at(-1)) };
}

/** An agy chat on the page with `request` open. */
async function pageWith(request) {
  const mod = await makeRig({ adapter: 'acp', cliName: 'agy' });

  await connected(mod);
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'acp', state: { phase: 'question', turns: [], activeRequests: [request] } });
  await flush();

  return mod;
}

const card = (mod) => mod.pane.value.dialog;
const pick = async(mod, key) => {
  await mod.choose(card(mod).options.find((o) => o.key === key));
  await flush();
};
const answers = (mod) => mod.rig.frames.filter((f) => f.cmd === 'respond_input');

test('two questions of agy\'s are stepped on the page\'s card as any other\'s, and go back by the form\'s fields', async() => {
  const { adapter, written, request, left } = asked(TWO);

  assert.equal(adapter.state.phase, 'question');
  const mod = await pageWith(request);

  assert.deepEqual([card(mod).prompt, card(mod).step, card(mod).options.map((o) => o.label)], ['Which color?', { at: 1, of: 2 }, ['Blue (Recommended)', 'Green', 'Red, or orange', 'Other']]);
  await pick(mod, 'Red, or orange');
  assert.deepEqual([card(mod).prompt, card(mod).press, card(mod).options.map((o) => o.label)], ['Which pages?', 'toggle', ['Home', 'Home, signed out', 'Settings', 'Search']]);
  await pick(mod, 'Search');
  await pick(mod, 'Home, signed out');
  await mod.nextQuestion();
  await flush();
  assert.equal(card(mod).kind, 'review');
  assert.deepEqual(answers(mod), [], 'nothing goes before the end');
  await pick(mod, 'submit');
  const [sent] = answers(mod);

  await adapter.respondToUserInput(sent.requestId, sent.answers);
  assert.deepEqual(written, [{ jsonrpc: '2.0', id: '1', result: { action: 'accept', content: { q1: '3', q2: ['2', '4'] } } }]);
  assert.deepEqual([adapter.state.activeRequests, adapter.state.dialog], [[], null]);
  // agy says the call completed, and nothing of what was answered.
  adapter._message({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: CALL, title: 'Run ask_question', name: 'ask_question', status: 'completed' } } });
  assert.deepEqual(left(), [['Antigravity asked: Which color?', 'You answered: Red, or orange'], ['Antigravity asked: Which pages?', 'You answered: Home, signed out, Search']]);
});

test('the person\'s own words go in the form\'s field for them: Other\'s box, or a message typed below', async() => {
  const { adapter, written, request, left } = asked({ q1: COLOR, q1_other: other('Which color?') });
  const mod = await pageWith(request);

  await typed(mod, 'Purple,\nplease');
  const [sent] = answers(mod);

  assert.deepEqual(turnsOf(mod), [], 'an answer, not a message');
  await adapter.respondToUserInput(sent.requestId, sent.answers);
  assert.deepEqual(written[0].result, { action: 'accept', content: { q1_other: 'Purple,\nplease' } });
  assert.equal(left()[0][1], 'You answered: Purple,\nplease');

  const both = asked(TWO);

  await both.adapter.respondToUserInput(both.request.requestId, { 'Which color?': 'Blue (Recommended), Green', 'Which pages?': 'Home, and the login page' });
  assert.deepEqual(both.written[0].result.content, { q1_other: 'Blue (Recommended), Green', q2_other: 'Home, and the login page' }, 'one choice only is one label; words that are no labels are words');
});

test('a tab of the release before answers the first question by the request, and what is left out reads as not answered', async() => {
  const { adapter, written, request, left } = asked(TWO);

  await adapter.respondToUserInput(request.requestId, { [request.requestId]: 'Green' });
  assert.deepEqual(written[0].result, { action: 'accept', content: { q1: '2' } });
  assert.deepEqual(left().map((p) => p[1]), ['You answered: Green', 'Not answered.']);
});

test('each ask has an id of its own, though agy numbers its requests from 1 at each start', () => {
  const { adapter, request } = asked(TWO);

  assert.equal(request.requestId, `${ CALL }-1`);
  assert.deepEqual(request.toolCall, { toolCallId: CALL });
  adapter._message({ id: '2', method: 'elicitation/create', params: { requestedSchema: { properties: { q1: COLOR, q1_other: other('Which color?') } } } });
  assert.equal(adapter.state.activeRequests[1].requestId, '2');
});

test('My Work, the bell and the Assistant say agy\'s question and its choices, as they say claude\'s', () => {
  assert.deepEqual(adapterAsk([asked(TWO).request]), { tool: 'AskUserQuestion', text: 'Which color?', options: ['Blue (Recommended)', 'Green', 'Red, or orange'] });
});

test('dismissed, it is declined; stopped, it is taken back before the Stop, and nothing is left open', async() => {
  const dismissed = asked(TWO);

  await dismissed.adapter.respondToRequest(dismissed.request.requestId, 'cancel');
  assert.deepEqual(dismissed.written, [{ jsonrpc: '2.0', id: '1', result: { action: 'decline' } }]);

  const stopped = asked(TWO);

  await stopped.adapter.interruptTurn();
  assert.deepEqual(stopped.written.map((m) => m.result || m.method), [{ action: 'cancel' }, 'session/cancel']);
  assert.deepEqual(stopped.adapter.state.activeRequests, []);
});

test('a form the card can draw is drawn; one it cannot is declined at once, and the chat says so', async() => {
  const { adapter, written, request } = asked({ name: { type: 'string', title: 'Whose table?' } });
  const mod = await pageWith(request);

  assert.deepEqual([card(mod).prompt, card(mod).options.map((o) => o.key)], ['Whose table?', ['Leave it blank', 'other']]);
  await mod.choose({ ...card(mod).options[1], text: 'Sam' });
  await adapter.respondToUserInput(answers(mod)[0].requestId, answers(mod)[0].answers);
  assert.deepEqual(written[0].result, { action: 'accept', content: { name: 'Sam' } });

  for (const properties of [{ name: { type: 'string' }, seats: { type: 'object' } }, { notes: { type: 'array', items: { type: 'string' } } }, {}, undefined]) {
    const no = asked(properties);

    assert.deepEqual(no.written, [{ jsonrpc: '2.0', id: '1', result: { action: 'decline' } }], JSON.stringify(properties));
    assert.deepEqual(no.adapter.state.activeRequests, []);
    assert.match(no.adapter.state.turns.at(-1).text, /Workbench can't show this form, so it was declined: The agent has a question\./);
  }
});

test('a chat opened again reads what was answered from agy\'s transcript in the same words', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-form-'));
  const filePath = path.join(dir, 'transcript_full.jsonl');
  const questions = [{ question: 'Which color?', options: ['Blue', 'Green'], is_multi_select: false }, { question: 'Which pages?', options: ['Home'], is_multi_select: true }];
  const read = (content) => {
    fs.writeFileSync(filePath, [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'ask me' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { questions } }] },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: `Created At: 2026-12-29T10:14:47Z\nCompleted At: 2026-12-29T10:14:48Z\n${ content }` },
    ].map((s) => JSON.stringify(s)).join('\n'));

    return leftBy(hydrateAgyTurns('s', { filePath }).at(-1)).map((p) => p[1]);
  };

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(read('A1: Green,\nbut a dark one\nA2: User Skipped'), ['You answered: Green,\nbut a dark one', 'Not answered.']);
  assert.deepEqual(read('A1: Green\nA2: Home'), ['You answered: Green', 'You answered: Home']);
  assert.deepEqual(read('Step was canceled'), ['Not answered.', 'Not answered.']);
});

test('the stand-in over its real stdio: told of forms, asked, answered, and on with the turn', async(t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-form-home-'));
  const adapter = new AgyAcpAdapter({ id: 'conv-stub', bin: STUB, cwd: home, home, env: { PATH: process.env.PATH, HOME: home } });

  t.after(async() => {
    await adapter.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await adapter.startSession({ cwd: home });
  let ended = false;
  const turn = adapter.sendTurn('STUB_ASK').finally(() => (ended = true));

  while (!adapter.state.activeRequests.length && !ended) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(ended, false, 'asked, not written into the chat');
  const [request] = adapter.state.activeRequests;

  assert.equal(request.prompt, 'Which fruit?');
  await adapter.respondToUserInput(request.requestId, { 'Which fruit?': 'pear' });
  assert.equal((await turn).text, 'answer: {"q1":"2"}');
  assert.deepEqual(leftBy(adapter.state.turns.at(-1)), [['Antigravity asked: Which fruit?', 'You answered: pear']]);
  assert.equal(adapter.state.phase, 'idle');
});
