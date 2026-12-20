import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asksFromConversations, askDestination, conversationQuestion } from '../ask-chips.mjs';
import { agentTitle } from '../next-up.mjs';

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
    'Badge colors', QUESTION, QUESTION, QUESTION, '127', 'Color',
  ], 'its title; its question; a structured chat\'s open question; its number is no title; a command is no name; the header last');
  assert.equal(chips[6].length, 80, 'a long question cut for a chip');
  assert.ok(chips[6].endsWith('…'));

  // The same words as Next up's card for a conversation with no subject (next-up.mjs agentTitle).
  for (const c of [{ id: 'agent-124', question: { questions: [{ question: QUESTION }] } }, { id: 'agent-125', ask: { tool: 'AskUserQuestion', text: QUESTION } }]) {
    assert.equal(agentTitle(c, { drawer: true }), conversationQuestion(c));
  }
});
