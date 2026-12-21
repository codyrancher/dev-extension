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
import {
  agentsListingRow, agentsListingReborn, agentsListingState, agentsListingUnseen,
} from '../dev-api/agents-listing.mjs';
import {
  agentItems, prepLineOf, nextUp, nextUpRowActions, snoozeKeyOf,
} from '../next-up.mjs';
import { asksFromConversations } from '../ask-chips.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { FakeTransport } from './claude-replay.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const QUESTIONS = [
  { question: 'Which color should the badge be?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] },
  { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small' }, { label: 'Large' }] },
];
const SAID = 'I read the three components and the badge styles. Here is what I found before deciding.';

/** The request claude-stream-adapter.mjs opens for claude's can_use_tool of `tool` (`body`: more of the request's own). */
function requestFor(tool, input, id = 'cr-1', body = {}) {
  const adapter = new ClaudeStreamAdapter({ id: 'agent-7', spawn: () => null });

  adapter._writeJson = () => {};
  adapter._handleControlRequest({
    type: 'control_request', request_id: id, request: {
      subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${ id }`, ...body,
    },
  });

  return adapter.state.activeRequests[0];
}

/** state-api.mjs's adapterFactOverlay, over a manager holding one structured chat with `requests` open. */
function overlay(phase, requests, updatedAt = '2026-12-20T10:00:00.000Z') {
  const src = read('seed/agent/state-api.mjs');
  const start = src.indexOf('function adapterFactOverlay(');
  const text = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const adapter = { getState: () => ({ phase, activeRequests: requests, turns: [{}], updatedAt }) };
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
    tool: 'AskUserQuestion', text: 'Which color should the badge be?', options: ['Red', 'Blue'],
  }, 'the first question, which the card asks first, and its own choices');
  assert.deepEqual(adapterAsk([requestFor('ExitPlanMode', { plan: '## Steps\n\n1. Make it.' })]), {
    tool: 'ExitPlanMode', text: 'Plan ready', options: ['Approve', 'No, keep planning'],
  }, 'a plan\'s choices as its card names them');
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

test('a row that answers in place gets the choices: a question\'s own, not its Other; a permission none (B\'s Assistant row)', () => {
  assert.ok(!('options' in adapterAsk([requestFor('Bash', { command: 'ls' })])), 'a permission is answered in its card');
  assert.ok(!('options' in adapterAsk([requestFor('AskUserQuestion', { questions: [{ question: 'Anything else?', options: [] }] })])), 'none, no key');
  // agy's question (agy-acp-adapter.mjs): its options by name, with a row that wants words left out as claude's Other is.
  assert.deepEqual(adapterAsk([{
    requestId: 'q-1', kind: 'question', prompt: 'Which branch?', questions: [], options: [{ optionId: 'a', name: 'main' }, { optionId: 'b', name: 'release' }, { optionId: 'o', name: 'Other', input: true }], toolCall: null,
  }]), { tool: 'AskUserQuestion', text: 'Which branch?', options: ['main', 'release'] });
  // Mutations: options on a permission; an empty list kept; Other kept; agy's names not read.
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
  assert.deepEqual(record.ask, { tool: 'AskUserQuestion', text: 'Which color should the badge be?', options: ['Red', 'Blue'] });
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
  assert.equal(permission.item.title, SAID, 'claude\'s own permission: its words before the call, which are about it');

  const titled = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', title: 'Badge colors', ask: ask(requestFor('AskUserQuestion', { questions: QUESTIONS })) });

  assert.equal(titled.item.title, 'Badge colors', 'a subject is still the title');
  assert.equal(titled.line, 'Which color should the badge be?');

  // A terminal's conversation has no `ask`: its row is as it was.
  const pane = cardOf({ id: 'agent-8', kind: 'drawer', workspace: '' }, { question: { tool: 'AskUserQuestion', header: 'Color', options: [] } });

  assert.equal(pane.item.task, 'agent-question');
  assert.equal(pane.line, SAID);
});

test('the page\'s conversation type names the field', () => {
  assert.match(read('conversations.ts'), /ask\?: \{ tool: string; text: string; subagent\?: true \};/);
});

/** server.mjs's `function name(` to the end of its body. */
function serverSlice(name) {
  const server = read('dev-api/server.mjs');
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/**
 * dev-api's fold (server.mjs absorb and foldOne) over a document in memory, on a clock the test moves. What it reads
 * of a transcript is `said` and the question its hook state still holds: a plan's, which is stale once the plan is
 * approved, as a state file is that the next request never rewrote.
 */
function devApi() {
  const clock = { t: Date.parse('2026-12-20T10:00:00Z') };
  const reads = [];
  let doc = { v: 1, items: {} };
  const said = { now: 'Here is the plan for the badge.' };
  const absorb = new Function(...[
    'conversationDoc', 'listingDocHeld', 'agentsListingRow', 'agentsListingReborn', 'agentsListingState', 'agentsListingUnseen', 'watch', 'hookGap',
    'SETTLED', 'detailOf', 'agentRootOf', 'ITEM_CAP', 'GONE_TTL_MS', 'writeConversations', 'console', 'Date',
  ], `${ serverSlice('absorb') }\n${ serverSlice('foldOne') }\nreturn absorb;`)(
    async() => doc, false, agentsListingRow, agentsListingReborn, agentsListingState, agentsListingUnseen, { first: false }, () => null,
    new Set(['input', 'idle', 'finished']),
    () => {
      reads.push(said.now);

      return { said: said.now, question: { tool: 'ExitPlanMode', header: 'A plan to approve', options: [] } };
    },
    () => '/agent-workspace', 400, 6 * 3600_000, async(next) => {
      doc = next;
    }, { log: () => {} },
    class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.t]));
      }

      static now() {
        return clock.t;
      }
    },
  );

  return {
    clock, reads, said, doc: () => doc.items['agent-7'], absorb: (record) => absorb([record], 'agent-x', 0, clock.t),
  };
}

test('a plan approved, then claude\'s Write asks within one listing: the row, its chip and its snooze are the Write\'s', async() => {
  const plan = requestFor('ExitPlanMode', { plan: '## Steps\n\n1. Make the badge.' });
  const write = requestFor('Write', { file_path: '/workspace/pkg/badge/Badge.vue', content: '<template />' }, 'cr-2', { description: 'Write pkg/badge/Badge.vue' });
  const held = new Map();
  const api = devApi();
  // What the page reads of dev-api's document, Next up's card, its face, and the ask chip.
  const now = () => {
    const c = { ...api.doc(), id: 'agent-7' };
    const [item] = agentItems([c], { now: api.clock.t });

    return {
      c, item, line: item && prepLineOf(item)?.text, face: item && nextUpRowActions(item).primary.label, chip: asksFromConversations([c])[0],
    };
  };

  await api.absorb(recordOf(overlay('working', []), held));
  api.clock.t += 60_000;
  await api.absorb(recordOf(overlay(plan.kind, [plan]), held));
  const asked = now();

  assert.deepEqual([asked.item.task, asked.item.title, asked.item.needs, asked.line, asked.face], ['agent-plan', 'A plan to approve', 'Plan to approve', 'Plan ready', 'Read the plan']);
  assert.deepEqual([asked.chip.title, asked.chip.sentence], ['A plan to approve', false]);
  assert.equal(asked.c.asks, 1);
  const snoozed = { [snoozeKeyOf(asked.item)]: new Date(api.clock.t + 3600_000).toISOString() };

  assert.equal(nextUp([asked.item], { snoozed, now: api.clock.t }).groups.flatMap((g) => g.items).length, 0, 'the plan snoozed');

  // Approved, and the Write's request opens before the next listing: the state never leaves `input`, and the hook
  // stamp stays where it was.
  api.clock.t += 5_000;
  api.said.now = 'The plan is approved. Writing the badge first.';
  await api.absorb(recordOf(overlay(write.kind, [write]), held));
  const again = now();

  assert.deepEqual([again.item.task, again.item.title, again.item.needs, again.line, again.face], [
    'agent-permission', 'The plan is approved. Writing the badge first.', 'Permission to give', 'Write pkg/badge/Badge.vue', 'Answer',
  ], 'the Write\'s kind, title, line and face, though the hook state still holds the plan\'s question');
  assert.deepEqual([again.chip.title, again.chip.sentence], ['Claude asks to run Write', true], 'its chip named as its card is');
  assert.equal(again.c.asks, 2, 'a new ask, counted');
  assert.equal(again.c.changedAt, new Date(api.clock.t).toISOString(), 'news from now');
  assert.equal(nextUp([again.item], { snoozed, now: api.clock.t }).groups.flatMap((g) => g.items).length, 1, 'a snooze of the plan does not hide the Write');
  assert.deepEqual(api.reads, ['Here is the plan for the badge.', 'The plan is approved. Writing the badge first.'], 'what it says, read again');

  // The same request in the next listing is not news again.
  api.clock.t += 5_000;
  await api.absorb(recordOf(overlay(write.kind, [write]), held));
  assert.deepEqual([api.doc().asks, api.doc().changedAt, api.reads.length], [2, again.c.changedAt, 2]);

  // Answered: the row goes, and the request with it.
  await api.absorb(recordOf(overlay('working', []), held));
  assert.equal(api.doc().ask, undefined);
  assert.equal(now().item, undefined);
});

test('a request first seen over a row that kept none (a dev-api from before asks were kept) is the ask already counted', async() => {
  const api = devApi();
  const plan = requestFor('ExitPlanMode', { plan: '## Steps' });
  const record = recordOf(overlay(plan.kind, [plan]));
  const { ask, ...without } = agentsListingRow(record);

  await api.absorb({ ...record, ask: undefined });
  assert.equal(api.doc().ask, undefined, 'held without it');
  assert.ok(without && ask);
  const before = { ...api.doc() };

  api.clock.t += 5_000;
  await api.absorb(record);
  assert.deepEqual(api.doc().ask, ask);
  assert.deepEqual([api.doc().asks, api.doc().changedAt, api.reads.length], [before.asks, before.changedAt, 1], 'not counted again, not news, not read again');
});

test('the next request with its own stamp, which the hook fold counts already: one ask, not two', async() => {
  const api = devApi();
  const plan = requestFor('ExitPlanMode', { plan: '## Steps' });
  const write = requestFor('Write', { file_path: '/workspace/Badge.vue', content: '' }, 'cr-2', { description: 'Write Badge.vue' });
  const held = new Map();

  await api.absorb(recordOf(overlay('working', [], '2026-12-20T09:59:00.000Z'), held));
  await api.absorb(recordOf(overlay(plan.kind, [plan], '2026-12-20T10:00:00.000Z'), held));
  assert.equal(api.doc().asks, 1);
  await api.absorb(recordOf(overlay(write.kind, [write], '2026-12-20T10:00:05.000Z'), held));
  assert.equal(api.doc().asks, 2, 'counted once, by the stamp or by the request');
  assert.deepEqual(api.doc().ask, { tool: 'Write', text: 'Write Badge.vue' });
});

/**
 * The recorded claude stream (the real 2.1.353 binary, claude-replay-corpus.test.mjs) played into an adapter up to the
 * first background subagent's can_use_tool: claude's own turn ended before it ("Both subagents are still running."),
 * so its last words are about something else.
 */
async function subagentAsk() {
  const dir = path.join(PKG, 'tests', 'fixtures', 'claude', 'stream');
  const rec = fs.readFileSync(path.join(dir, 'subagent-background-ask.ndjson'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const transport = new FakeTransport();
  const adapter = new ClaudeStreamAdapter({ id: 'agent-7', transport, home: '/nonexistent' });
  const tick = () => new Promise((r) => setImmediate(r));

  adapter.on('error', () => {});
  await adapter.startSession({ transport, home: '/nonexistent' });
  for (const r of rec) {
    if (r.k === 'in' && r.f?.type === 'user') {
      adapter.sendTurn(r.f.message.content[0].text).catch(() => {});
    } else if (r.k === 'out' && r.f) {
      transport.stdout.emit('data', `${ JSON.stringify(r.f) }\n`);
    }
    await tick();
    if (r.f?.type === 'control_request') {
      break;
    }
  }

  return adapter.snapshot();
}

test('a background subagent\'s ask, from claude\'s recorded stream: its row says a subagent asks to run Bash, never claude\'s last line', async() => {
  const state = await subagentAsk();
  const [request] = state.activeRequests;

  assert.equal(state.phase, 'permission');
  assert.equal(request.agentId, 'ad6642a0a159b0571', 'the recording\'s request is the subagent\'s');
  assert.deepEqual(adapterAsk(state.activeRequests), { tool: 'Bash', text: 'mkdir made-by-one', subagent: true });
  const record = recordOf(overlay(state.phase, state.activeRequests));
  const row = agentsListingRow(record);

  assert.deepEqual(row.ask, { tool: 'Bash', text: 'mkdir made-by-one', subagent: true }, 'dev-api\'s row says a subagent asks');
  const said = state.turns.at(-1).text;
  const card = cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', ask: row.ask }, { said });

  assert.equal(said, 'Both subagents are still running.', 'what claude said last, before the subagent asked');
  assert.equal(card.item.task, 'agent-permission');
  assert.equal(card.item.title, 'A subagent asks to run Bash');
  assert.equal(card.line, 'mkdir made-by-one', 'its line is the command, as the main chat\'s is');
  assert.equal(cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', title: 'Badge colors', ask: row.ask }, { said }).item.title, 'Badge colors', 'a subject is still the title');
  const [chip] = asksFromConversations([{ id: 'agent-7', state: 'input', alive: true, ask: row.ask }]);

  assert.deepEqual([chip.title, chip.sentence], ['A subagent asks to run Bash', true], 'its chip says the same');
  // Only a subagent's request is marked, whatever it asks, and dev-api keeps only a true mark.
  assert.equal('subagent' in adapterAsk([requestFor('Bash', { command: 'ls' })]), false);
  assert.deepEqual(adapterAsk([requestFor('AskUserQuestion', { questions: QUESTIONS }, 'cr-3', { agent_id: 'a1' })]), {
    tool: 'AskUserQuestion', text: 'Which color should the badge be?', options: ['Red', 'Blue'], subagent: true,
  });
  assert.deepEqual(adapterAsk([requestFor('ExitPlanMode', { plan: 'p' }, 'cr-4', { agent_id: 'a1' })]), {
    tool: 'ExitPlanMode', text: 'Plan ready', options: ['Approve', 'No, keep planning'], subagent: true,
  });
  assert.equal(agentsListingRow({ ...record, ask: { tool: 'Bash', text: 'ls', subagent: 'yes' } }).ask.subagent, undefined);
  const question = { tool: 'AskUserQuestion', text: 'Which folder?', subagent: true };

  assert.equal(cardOf({ id: 'agent-7', kind: 'drawer', workspace: '', ask: question }, { said }).item.title, 'Which folder?', 'a subagent\'s question is its title, as claude\'s is');
});
