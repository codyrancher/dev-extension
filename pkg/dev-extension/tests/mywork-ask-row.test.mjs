// My Work's row for a structured claude chat waiting on its person (verifier's run on a test Rancher, 2026-12-20): with
// an AskUserQuestion open it showed claude's last words before the question, because a structured chat's question
// reaches its transcript only with its answer. The row now says what the adapter's open request asks, read as the
// chat's card reads it (chat-conversation.ts dialogFromAdapterRequests): the question's text, a permission's command
// or description from `toolCall.rawInput`, and "Plan ready" for a plan. Each request here is the one
// claude-stream-adapter.mjs makes of claude's can_use_tool. It travels state-api.mjs's adapterFactOverlay, then the
// listing's record (agent-conversations.mjs), then dev-api's row (agents-listing.mjs), then the conversations document
// (server.mjs absorb), and reaches Next up's row (next-up.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { adapterAsk, foldConversations } from '../agent-conversations.mjs';
import { agentsListingRow } from '../dev-api/agents-listing.mjs';
import { agentItems, prepLineOf } from '../next-up.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const QUESTIONS = [
  { question: 'Which color should the badge be?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] },
  { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small' }, { label: 'Large' }] },
];
const SAID = 'I read the three components and the badge styles. Here is what I found before deciding.';

/** The request claude-stream-adapter.mjs opens for claude's can_use_tool of `tool`. */
function requestFor(tool, input, id = 'cr-1') {
  const adapter = new ClaudeStreamAdapter({ id: 'agent-7', spawn: () => null });

  adapter._writeJson = () => {};
  adapter._handleControlRequest({
    type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${ id }` },
  });

  return adapter.state.activeRequests[0];
}

/** state-api.mjs's adapterFactOverlay, over a manager holding one structured chat with `requests` open. */
function overlay(phase, requests) {
  const src = read('seed/agent/state-api.mjs');
  const start = src.indexOf('function adapterFactOverlay(');
  const text = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const adapter = { getState: () => ({ phase, activeRequests: requests, turns: [{}], updatedAt: '2026-12-20T10:00:00.000Z' }) };
  const manager = { sessions: new Map([['agent-7', adapter]]), restoring: new Set() };

  // eslint-disable-next-line no-new-func
  return new Function('adapterManager', `return (${ text });`)(manager)('agent-7', null);
}

/** The listing's record for that chat, from the overlay's fact (foldConversations), with what it held before. */
function recordOf(fact, held = new Map()) {
  const dir = {
    id: 'agent-7', born: '2026-12-20T09:00:00.000Z', stamped: false, title: '', cli: 'claude', adapter: 'stream-json',
  };
  const at = Date.parse('2026-12-20T10:00:01.000Z');

  return foldConversations(held, { dirs: [dir], facts: new Map([['agent-7', fact]]), at, now: at }).conversations[0];
}

/** Next up's card for the conversation dev-api's document holds, its row spread over what it held (server.mjs foldOne). */
function cardOf(row, extra = {}) {
  const c = {
    ...row, state: 'input', said: SAID, question: null, changedAt: new Date().toISOString(), ...extra,
  };
  const [item] = agentItems([c], { now: Date.now() });

  return { item, line: prepLineOf(item)?.text };
}

test('each open request in the row\'s words: the question\'s text, the call\'s command or description, and Plan ready', () => {
  assert.deepEqual(adapterAsk([requestFor('AskUserQuestion', { questions: QUESTIONS })]), {
    tool: 'AskUserQuestion', text: 'Which color should the badge be?',
  }, 'the first question, which the card asks first');
  assert.deepEqual(adapterAsk([requestFor('ExitPlanMode', { plan: '## Steps\n\n1. Make it.' })]), { tool: 'ExitPlanMode', text: 'Plan ready' });
  assert.deepEqual(adapterAsk([requestFor('Bash', { command: 'yarn test --watch=false', description: 'Run the unit tests' })]), {
    tool: 'Bash', text: 'yarn test --watch=false',
  }, 'the command, from the call\'s input');
  assert.equal(adapterAsk([requestFor('Task', { description: 'Search the repository for badge styles', prompt: 'Find every…' })]).text,
    'Search the repository for badge styles', 'its description when it has no command');
  assert.equal(adapterAsk([requestFor('Bash', { command: `echo ${ 'x'.repeat(400) }` })]).text.length, 300, 'cut to the row\'s length');
  assert.equal(adapterAsk([requestFor('Bash', { command: `echo ${ 'x'.repeat(400) }` })]).text.endsWith('…'), true);
  assert.equal(adapterAsk([]), null);
  assert.equal(adapterAsk(undefined), null);
  assert.equal(adapterAsk([requestFor('ExitPlanMode', { plan: 'p' }), requestFor('Bash', { command: 'ls' }, 'cr-2')]).text, 'Plan ready', 'the first open request, as the card shows');
});

test('the chat\'s open request travels the listing to dev-api\'s row, and goes when it is answered', () => {
  const asked = requestFor('AskUserQuestion', { questions: QUESTIONS });
  const fact = overlay('question', [asked]);

  assert.deepEqual(fact.activeRequests, [asked], 'the overlay hands the fold what is open');
  assert.equal(overlay('working', [asked]).activeRequests, undefined, 'and nothing while it works');
  assert.deepEqual(overlay('permission', [requestFor('Bash', { command: 'ls' })]).activeRequests.length, 1);

  const held = new Map();
  const record = recordOf(fact, held);

  assert.equal(record.state, 'input');
  assert.deepEqual(record.ask, { tool: 'AskUserQuestion', text: 'Which color should the badge be?' });
  const rev = record.rev;

  assert.equal(recordOf(fact, held).rev, rev, 'the same request in the next listing moves nothing');
  const next = recordOf(overlay('question', [requestFor('Bash', { command: 'git status' }, 'cr-9')]), held);

  assert.equal(next.ask.text, 'git status');
  assert.notEqual(next.rev, rev, 'a second request while it waits moves the record, so a reader of revs sees it');

  const row = agentsListingRow(record);

  assert.deepEqual(row.ask, record.ask, 'dev-api\'s row keeps it');
  assert.equal(agentsListingRow({ ...record, ask: undefined }).ask, undefined, 'none open, none kept');
  assert.equal(agentsListingRow({ ...record, ask: { tool: 'a b', text: 'x' } }).ask, undefined, 'a tool that is not a name is not one');
  assert.equal(agentsListingRow({ ...record, ask: { tool: 'Bash', text: 'y'.repeat(400) } }).ask.text.length, 300);
  assert.equal(agentsListingRow({ ...record, ask: { tool: 'Bash' } }).ask, undefined, 'nor one with no words');

  // dev-api folds the row over what it held, so an answered request must be taken off, and its going is a change.
  const absorb = read('dev-api/server.mjs');
  const body = absorb.slice(absorb.indexOf('async function absorb('), absorb.indexOf('\n}\n', absorb.indexOf('async function absorb(')));

  assert.match(body, /const next = foldOne\(base, row, state, now\);\s+\/\/[^\n]*\n\s+if \(!row\.ask\) \{\n\s+delete next\.ask;\n\s+\}/);
  assert.match(body, /JSON\.stringify\(next\.ask \|\| null\) !== JSON\.stringify\(before\.ask \|\| null\)/);
});

test('My Work\'s row says the question, not what claude said before it; a permission its command; a plan Plan ready', () => {
  const ask = (request) => agentsListingRow(recordOf(overlay(request.kind, [request]))).ask;
  const question = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', ask: ask(requestFor('AskUserQuestion', { questions: QUESTIONS })) });

  assert.equal(question.item.task, 'agent-question', 'a question, though its transcript has no question yet');
  assert.equal(question.line, 'Which color should the badge be?');
  assert.equal(question.item.title, 'Which color should the badge be?', 'and, with no subject, its title is the question too');

  const plan = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', ask: ask(requestFor('ExitPlanMode', { plan: '## Steps' })) });

  assert.equal(plan.item.task, 'agent-plan');
  assert.equal(plan.line, 'Plan ready');
  assert.notEqual(plan.item.title, 'Plan ready', 'a plan\'s words are not a title');

  const permission = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', ask: ask(requestFor('Bash', { command: 'yarn lint', description: 'Lint' })) });

  assert.equal(permission.item.task, 'agent-permission');
  assert.equal(permission.line, 'yarn lint');

  const titled = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', title: 'Badge colors', ask: ask(requestFor('AskUserQuestion', { questions: QUESTIONS })) });

  assert.equal(titled.item.title, 'Badge colors', 'a subject is still the title');
  assert.equal(titled.line, 'Which color should the badge be?');

  // A terminal's conversation has no `ask`: its row is as it was.
  const pane = cardOf({ id: 'agent-8', kind: 'drawer', workspace: '' }, { question: { tool: 'AskUserQuestion', header: 'Color', options: [] } });

  assert.equal(pane.item.task, 'agent-question');
  assert.equal(pane.line, SAID);
});

test('the page\'s conversation type names the field', () => {
  assert.match(read('conversations.ts'), /ask\?: \{ tool: string; text: string \};/);
});
