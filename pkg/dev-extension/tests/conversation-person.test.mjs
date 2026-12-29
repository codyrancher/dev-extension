// Two people's conversations in one workspace. dev-api lists the other's to read, and the first of each has the same id:
// a collaborator's tab drew what its owner's agent was doing, and "Stop the agent" named conversations of somebody else.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { conversationsByPerson, conversationsOfAll, conversationTheirs } from '../conversation-person.mjs';
import { runStateOf } from '../workspace-inventory.mjs';
import { moduleOf } from './module-of.mjs';

const own = { id: 'p-lte-issue-101-1', workspace: 'lte-issue-101', state: 'idle', alive: true, owner: 'local---u-bo' };
const theirs = {
  id: 'p-lte-issue-101-1', workspace: 'lte-issue-101', state: 'working', alive: true, owner: 'local---u-alex', ownerDisplayName: 'Alex Chen', readOnly: true,
};
const ended = {
  id: 'p-lte-issue-102-1', workspace: 'lte-issue-102', state: 'ended', readOnly: true, owner: 'local---u-bo', endedByShare: { by: 'Kai Ito' },
};
const sent = (...conversations) => ({ ok: true, watchedAt: '2026-12-29T10:00:00Z', conversations });

test('another person\'s is what is only to read, but for one\'s own that ended with their access', () => {
  assert.deepEqual([own, theirs, ended, null].map(conversationTheirs), [false, true, false, false]);
  assert.deepEqual(conversationsByPerson(sent(theirs, own, ended)), { ...sent(own, ended), others: [theirs] });
  const alone = sent(own);

  assert.equal(conversationsByPerson(alone), alone);
});

/** conversations.ts over a dev-api whose document is `at.sent`. */
function page(at) {
  const heard = [];
  let push = () => {};
  const conv = moduleOf('conversations.ts', {
    conversationsByPerson,
    DEV_API:   '',
    devFetch:  async() => at.sent,
    watchPath: (path, take) => (push = take, () => {}),
    pushed:    () => true,
  }, ['onConversations', 'conversationStatesById', 'conversationsHeard']);

  conv.onConversations((answer) => heard.push(answer));

  return { conv, heard, push: (doc) => push(doc) };
}

test('what a tab draws is what one\'s own conversation is doing, whichever of the two moved last', async() => {
  for (const rows of [[theirs, own], [own, theirs]]) {
    const at = { sent: sent(...rows) };
    const { conv, heard, push } = page(at);

    assert.deepEqual([...await conv.conversationStatesById('lte-issue-101')], [[own.id, 'idle']]);
    assert.deepEqual(conv.conversationsHeard.answer.conversations, [own]);
    assert.deepEqual(conv.conversationsHeard.answer.others, [theirs]);
    push(at.sent);
    assert.equal(heard.length, 1, 'the same document again is no news');
    push(sent(own));
    assert.equal(heard.length, 2);
  }
});

test('a workspace is at work when anybody\'s agent in it is, and what can be stopped is one\'s own', () => {
  const workspace = { name: 'lte-issue-101', state: 'running', leased: true };
  const run = (...rows) => runStateOf(workspace, conversationsOfAll(conversationsByPerson(sent(...rows))));

  assert.deepEqual(run(theirs), { state: 'running', live: [] });
  assert.deepEqual(run(theirs, own), { state: 'running', live: [own.id] });
});

test('a question to somebody else is none to the person who looks', () => {
  const asks = { ...theirs, state: 'input' };

  assert.deepEqual(conversationsOfAll(conversationsByPerson(sent({ ...own, state: 'input' }, asks))).map((c) => c.state), ['input', 'idle']);
  assert.deepEqual(conversationsOfAll(null), []);
});
