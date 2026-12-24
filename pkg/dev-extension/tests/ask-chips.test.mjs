import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASK_CHIP_SETTLE_MS, asksFromConversations, askDestination, asksToRun, conversationQuestion, nextAskSettleMs,
} from '../ask-chips.mjs';
import { agentTitle } from '../next-up.mjs';
import {
  Vue, compile, stub, mount,
} from './sfc-mount-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('asksFromConversations returns live input conversations and filters by workspace', () => {
  const payload = {
    conversations: [
      { id: 'p-lte-3d-1', workspace: 'lte-3d', title: '1', state: 'input', alive: true },
      { id: 'p-lte-3d-2', workspace: 'lte-3d', title: '2', state: 'idle', alive: true },
      { id: 'p-lte-other-1', workspace: 'lte-other', title: '', state: 'input', alive: true },
      { id: 'agent-1', workspace: '', title: 'Global', state: 'input', alive: true },
      { id: 'p-dead-1', workspace: 'lte-3d', title: 'Dead', state: 'input', alive: false },
      { id: 'p-ended-1', workspace: 'lte-3d', title: 'Ended', state: 'input', alive: true, endedByShare: { kind: 'removed' } },
    ],
  };

  assert.deepEqual(asksFromConversations(payload).map((a) => ({ id: a.id, workspace: a.workspace, title: a.title })), [
    { id: 'p-lte-3d-1', workspace: 'lte-3d', title: '1' },
    { id: 'p-lte-other-1', workspace: 'lte-other', title: '1' },
    { id: 'agent-1', workspace: '', title: 'Global' },
  ]);

  assert.deepEqual(asksFromConversations(payload, { workspace: 'lte-3d' }).map((a) => a.id), ['p-lte-3d-1']);
});

test('askDestination routes workspace asks to workspace conversation and drawer asks to agent panel', () => {
  assert.deepEqual(askDestination({ id: 'p-lte-3d-1', workspace: 'lte-3d' }), {
    kind:      'workspace',
    workspace: 'lte-3d',
    view:      { open: 'conversation', focus: 'p-lte-3d-1' },
  });
  assert.deepEqual(askDestination({ id: 'agent-1', workspace: '' }), {
    kind: 'drawer',
    id:   'agent-1',
  });
  assert.equal(askDestination({ id: '' }), null);
});

test('WorkspaceRail opens phoneChat on mobile goToAsk and both WorkspaceRail and MyWork reuse ConversationAskChips', () => {
  const rail = read('components/WorkspaceRail.vue');
  const myWork = read('pages/MyWork.vue');
  const chips = read('components/ConversationAskChips.vue');

  assert.match(rail, /if \(this\.narrow\) \{\n\s+this\.openPhoneChat\(\{ id: ask\.id \}\);\n\n\s+return;\n\s+\}/);
  assert.match(rail, /<ConversationAskChips\n\s+:asks="asks"/);
  assert.match(myWork, /<ConversationAskChips\n\s+show-workspace/);
  assert.match(chips, /workspaceRoute\(dest\.workspace, dest\.view\)/);
  assert.match(chips, /openAgentPanel\(dest\.id\)/);
});

test('a chip names its conversation by its own title, else by what it asks, as Next up\'s card does; its number last', () => {
  const asking = (c) => ({ state: 'input', alive: true, workspace: '', ...c });
  const QUESTION = 'Which color should the badge be?';
  const chips = asksFromConversations([
    asking({ id: 'agent-123', title: 'Badge colors', question: { questions: [{ question: QUESTION }] } }),
    asking({ id: 'agent-124', question: { tool: 'AskUserQuestion', header: 'Color', questions: [{ question: `  ${ QUESTION }\n` }] } }),
    asking({ id: 'agent-125', ask: { tool: 'AskUserQuestion', text: QUESTION } }),
    asking({ id: 'agent-126', title: '126', ask: { tool: 'AskUserQuestion', text: QUESTION } }),
    asking({ id: 'agent-127', ask: { tool: 'Bash', text: 'yarn lint' } }),
    asking({ id: 'agent-128', question: { tool: 'AskUserQuestion', header: 'Color' } }),
    asking({ id: 'agent-129', ask: { tool: 'AskUserQuestion', text: `${ 'word '.repeat(30) }end?` } }),
  ]).map((a) => a.title);

  assert.deepEqual(chips.slice(0, 6), [
    'Badge colors', QUESTION, QUESTION, QUESTION, 'Claude asks to run Bash', 'Color',
  ], 'its title; its question; a structured chat\'s open question; its number is no title; a permission as its card names it, not its command; the header last');
  assert.equal(chips[6].length, 80, 'a long question cut for a chip');
  assert.ok(chips[6].endsWith('…'));

  // The same words as Next up's card for a conversation with no subject (next-up.mjs agentTitle).
  for (const c of [{ id: 'agent-124', question: { questions: [{ question: QUESTION }] } }, { id: 'agent-125', ask: { tool: 'AskUserQuestion', text: QUESTION } }]) {
    assert.equal(agentTitle(c, { drawer: true }), conversationQuestion(c));
  }
});

test('a permission\'s chip is named as its card is, by whose it is, and says no more; a plan\'s and a question\'s say they need an answer', () => {
  const asking = (c) => ({ state: 'input', alive: true, workspace: '', ...c });
  const [bash, agy, plan, titled, wordless] = asksFromConversations([
    asking({ id: 'agent-153', cli: 'claude', ask: { tool: 'Bash', text: 'yarn lint' } }),
    asking({ id: 'agent-154', cli: 'agy', ask: { tool: 'Write', text: 'Badge.vue' } }),
    asking({ id: 'agent-155', ask: { tool: 'ExitPlanMode', text: 'Plan ready' }, question: { tool: 'AskUserQuestion', header: 'Color' } }),
    asking({ id: 'agent-156', title: 'Badge colors', ask: { tool: 'Bash', text: 'yarn lint' } }),
    asking({ id: 'agent-157', ask: { tool: 'AskUserQuestion', text: '' } }),
  ]);

  assert.deepEqual([bash.title, bash.sentence], ['Claude asks to run Bash', true]);
  assert.deepEqual([agy.title, agy.sentence], ['Antigravity asks to run Write', true]);
  assert.deepEqual([plan.title, plan.sentence], ['A plan to approve', false], 'the open request, not a question read before it');
  assert.deepEqual([titled.title, titled.sentence], ['Badge colors', false], 'its own title first, which does not say it asks');
  assert.deepEqual([wordless.title, wordless.sentence], ['157', false], 'a question with no words is no permission: its number');
  assert.equal(asksToRun('', 'Claude'), 'Claude asks for permission', 'no tool known');
  assert.equal(asksToRun('Bash'), 'Claude asks to run Bash');
  assert.equal(conversationQuestion({ ask: { tool: 'Write', text: 'x' }, question: { tool: 'ExitPlanMode', header: 'A plan to approve' } }), '', 'a permission asks nothing, whatever was read before it');
  assert.equal(conversationQuestion({ ask: { tool: 'AskUserQuestion', text: '  Which\n size? ' }, question: { header: 'Color' } }), 'Which size?');

  const Chips = compile('components/ConversationAskChips.vue', {
    Row:                   stub('Row'),
    UiChip:                stub('UiChip', { tag: 'button' }),
    UiIcon:                stub('UiIcon'),
    UiText:                stub('UiText', { tag: 'span' }),
    ASK_CHIP_SETTLE_MS,
    asksFromConversations,
    askDestination,
    nextAskSettleMs,
    onConversations:       () => () => {},
    workspaceRoute:        () => ({}),
    openAgentPanel:        async() => {},
  });
  const view = mount(() => Vue.h(Chips, { asks: [bash, plan, { id: 'agent-9', title: 'Handed in' }] }));
  const words = [...view.host.querySelectorAll('[data-testid="conversation-ask-chips-item"]')].map((n) => [...n.querySelectorAll('[data-stub="UiText"]')].map((t) => t.textContent.trim()).join(' '));

  assert.deepEqual(words, ['Claude asks to run Bash', 'A plan to approve needs an answer', 'Handed in needs an answer'], 'a list handed in without `sentence` says it');
  view.unmount();
});

test('asksFromConversations settleMs hides fresh input pulses, handles ISO/numeric timestamps and clock skew, and nextAskSettleMs returns shortest delay', () => {
  assert.equal(ASK_CHIP_SETTLE_MS, 1_500);
  const T = Date.parse('2026-12-21T15:10:00.000Z');
  const iso = (ms) => new Date(ms).toISOString();
  const list = [
    { id: 'fresh-iso', workspace: 'ws-a', title: 'Fresh ISO', state: 'input', alive: true, hookAt: iso(T - 300) },
    { id: 'edge-1499', workspace: 'ws-a', title: 'Edge 1499', state: 'input', alive: true, changedAt: T - 1_499 },
    { id: 'settled-1500', workspace: 'ws-a', title: 'Settled 1500', state: 'input', alive: true, at: iso(T - 1_500) },
    { id: 'no-ts', workspace: 'ws-a', title: 'No timestamp', state: 'input', alive: true },
    { id: 'bad-ts', workspace: 'ws-a', title: 'Bad timestamp', state: 'input', alive: true, hookAt: 'not-a-date' },
    { id: 'minor-drift', workspace: 'ws-a', title: 'Minor drift', state: 'input', alive: true, hookAt: iso(T + 500) },
    { id: 'far-future', workspace: 'ws-a', title: 'Far future skew', state: 'input', alive: true, hookAt: iso(T + 2_001) },
    { id: 'other-ws-fresh', workspace: 'ws-b', title: 'Other ws', state: 'input', alive: true, hookAt: iso(T - 1_400) },
    { id: 'dead-fresh', workspace: 'ws-a', title: 'Dead', state: 'input', alive: false, hookAt: iso(T - 100) },
  ];

  // Default settleMs = 0 shows all live input rows immediately.
  assert.equal(asksFromConversations(list, { now: T }).length, 8);

  // With settleMs = 1500: fresh-iso, edge-1499, minor-drift, and other-ws-fresh are hidden;
  // settled-1500, no-ts, bad-ts, and far-future (clock skew > 2s) appear immediately.
  assert.deepEqual(
    asksFromConversations(list, { workspace: 'ws-a', now: T, settleMs: ASK_CHIP_SETTLE_MS }).map((a) => a.id),
    ['settled-1500', 'no-ts', 'bad-ts', 'far-future'],
  );

  // Shortest remaining delay in ws-a is edge-1499 (1 ms).
  assert.equal(nextAskSettleMs(list, { workspace: 'ws-a', now: T, settleMs: ASK_CHIP_SETTLE_MS }), 1);
  // Across ws-b only: other-ws-fresh has 100 ms remaining.
  assert.equal(nextAskSettleMs(list, { workspace: 'ws-b', now: T, settleMs: ASK_CHIP_SETTLE_MS }), 100);
  // Once 1 ms passes, edge-1499 appears and shortest remaining in ws-a is fresh-iso (1199 ms).
  assert.equal(nextAskSettleMs(list, { workspace: 'ws-a', now: T + 1, settleMs: ASK_CHIP_SETTLE_MS }), 1_199);
  // Minor future drift (+500 ms) waits settleMs + 500 = 2000 ms; once settled, nextAskSettleMs is 0.
  assert.equal(nextAskSettleMs([list[5]], { workspace: 'ws-a', now: T, settleMs: ASK_CHIP_SETTLE_MS }), 2_000);
  assert.equal(nextAskSettleMs([list[5]], { workspace: 'ws-a', now: T + 2_000, settleMs: ASK_CHIP_SETTLE_MS }), 0);
  // Far future skew (> 2000 ms) returns 0 (shown immediately).
  assert.equal(nextAskSettleMs([list[6]], { workspace: 'ws-a', now: T, settleMs: ASK_CHIP_SETTLE_MS }), 0);
});

test('ConversationAskChips self-fed mode settles fresh asks, clears timer on unmount, and keeps explicit :asks synchronous', async() => {
  let push = null;
  const Chips = compile('components/ConversationAskChips.vue', {
    Row:                   stub('Row'),
    UiChip:                stub('UiChip', { tag: 'button' }),
    UiIcon:                stub('UiIcon'),
    UiText:                stub('UiText', { tag: 'span' }),
    ASK_CHIP_SETTLE_MS,
    asksFromConversations,
    askDestination,
    nextAskSettleMs,
    onConversations:       (fn) => {
      push = fn;

      return () => {
        push = null;
      };
    },
    workspaceRoute:        () => ({}),
    openAgentPanel:        async() => {},
  });

  const view = mount(() => Vue.h(Chips, { showWorkspace: true }));

  // Fresh ask (40 ms shy of ASK_CHIP_SETTLE_MS) is hidden initially, then appears once settled.
  push({
    conversations: [{
      id: 'p-ws-1', workspace: 'ws', title: 'Need input', state: 'input', alive: true, hookAt: new Date(Date.now() - (ASK_CHIP_SETTLE_MS - 40)).toISOString(),
    }],
  });
  await Vue.nextTick();
  assert.equal(view.host.querySelectorAll('[data-testid="conversation-ask-chips-item"]').length, 0, 'hidden before settle');

  await new Promise((r) => setTimeout(r, 90));
  await Vue.nextTick();
  assert.equal(view.host.querySelectorAll('[data-testid="conversation-ask-chips-item"]').length, 1, 'visible after settle');

  // Leaving input removes the chip immediately.
  push({
    conversations: [{
      id: 'p-ws-1', workspace: 'ws', title: 'Need input', state: 'idle', alive: true, hookAt: new Date().toISOString(),
    }],
  });
  await Vue.nextTick();
  assert.equal(view.host.querySelectorAll('[data-testid="conversation-ask-chips-item"]').length, 0, 'removed immediately on idle');

  // Push a brand-new ask (timer pending for ~1.5 s) and unmount — timer must be cleared so process exits cleanly.
  push({
    conversations: [{
      id: 'p-ws-2', workspace: 'ws', title: 'Fresh', state: 'input', alive: true, hookAt: new Date().toISOString(),
    }],
  });
  await Vue.nextTick();
  view.unmount();

  const src = read('components/ConversationAskChips.vue');

  assert.match(src, /beforeUnmount\(\)\s*\{[^}]*this\.clearSettleTimer\(\);/, 'clears settle timer in beforeUnmount');
  assert.match(src, /clearTimeout\(this\.settleTimer\)/, 'uses plain clearTimeout');
  assert.match(src, /setTimeout\(\(\) => \{/, 'uses plain setTimeout');
});
