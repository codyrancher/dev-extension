// A conversation this person may only read (another's, in a shared workspace, or their own that ended with their share)
// had a box to type into and buttons to press, each refused once used. Its row in the listing says so, for every place
// that draws a chat: whose it is stands where the box was, and there is no Stop, Continue, sign-in or terminal.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { read } from './sfc-mount-rig.mjs';
import { ID, openChat } from './chat-whole-rig.mjs';
import { moduleOf } from './module-of.mjs';
import { conversationsByPerson } from '../conversation-person.mjs';

const pane = read('components/ChatPane.vue');
let open = null;

afterEach(() => open?.done());

const typedBy = async(row, list = { conversations: row ? [{ id: ID, ...row }] : [] }) => {
  open?.done();
  open = await openChat({ source: { adapter: 'stream-json' }, list });

  return open.chat.typedBy.value;
};

test('who may type is said by the conversation\'s row, and nobody is named while there is none', async() => {
  assert.equal(await typedBy(null), '', 'not listed yet');
  assert.equal(await typedBy({ owner: 'fake-me' }), '', 'the person\'s own');
  assert.equal(await typedBy({ owner: 'fake-other', readOnly: true, ownerDisplayName: 'Fake Other' }), 'Fake');
  assert.equal(await typedBy({ owner: 'fake-other', readOnly: true }), 'its owner');
  assert.equal(await typedBy({ owner: 'fake-me', readOnly: true, endedByShare: { kind: 'removed' } }), 'nobody');
});

// V100. dev-api lists both, what moved last first, and conversations.ts keeps them apart as it hears them.
const heard = async(sent) => {
  const conv = moduleOf('conversations.ts', {
    conversationsByPerson, DEV_API: '', devFetch: async() => sent, watchPath: () => {}, pushed: () => true,
  }, ['heardConversations']);

  return conv.heardConversations();
};
const OWN = { id: ID, owner: 'fake-me', state: 'idle' };
const OTHERS = {
  id: ID, owner: 'fake-other', readOnly: true, ownerDisplayName: 'Fake Other', state: 'finished',
};

for (const [who, theirs] of [
  ['a collaborator, when the owner\'s agent spoke last', OTHERS],
  ['the owner, when a collaborator\'s agent spoke last', { ...OTHERS, ownerDisplayName: 'Second Person' }],
  ['the owner, when the collaborator\'s share has ended and their row is still listed', { ...OTHERS, state: 'gone', alive: false }],
]) {
  test(`one\'s own conversation is typed in though another person\'s has the same id: ${ who }`, async() => {
    for (const conversations of [[theirs, OWN], [OWN, theirs], [theirs]]) {
      assert.equal(await typedBy(null, await heard({ conversations })), '', conversations.length === 1 ? 'their own is not listed yet' : `${ conversations[0].owner } first`);
    }
  });
}

test('a reader has the line in place of the box, and none of the owner\'s buttons', () => {
  assert.match(pane, /v-if="typedBy"[\s\S]{0,250}data-testid="chat-reader-line"[\s\S]{0,250}<\/Box>\n {4}<slot\n {6}v-else\n {6}name="composer"/);
  for (const id of ['chat-stop', 'chat-continue-interrupted', 'chat-signin']) {
    assert.match(pane, new RegExp(`v-if="[^"]*&& !typedBy"[^>]*data-testid="${ id }"`), id);
  }
  assert.match(pane, /v-if="updateNotice\.action && !typedBy"/);
  assert.match(pane, /v-if="takenOver && !typedBy"/, 'Escape and Open the terminal');
  assert.match(pane, /<CredentialWait\n\s+v-for="w in \(typedBy \? \[\] : credentialWaitsByKey\[m\.key\] \|\| \[\]\)"/, 'a token of theirs is not the one that was refused');
  assert.equal(pane.match(/:waits-on="typedBy"/g).length, 2, 'both places a question is drawn');
  assert.match(read('components/PodTerminal.vue'), /showViewSwitch\(\) \{\n\s+return !this\.socketUrl && !this\.reader && /);
});

test('a picture dropped on a chat is attached by whoever may type there, and by nobody else', () => {
  const source = pane.slice(pane.indexOf('    onDrop(event) {'));
  const onDrop = new Function(`return function ${ source.slice(4, source.indexOf('\n    },') + 6) }`)();
  const drop = (reader) => {
    const did = [];

    onDrop.call({ typedBy: reader, attachImage: (one) => did.push(one.name) }, {
      dataTransfer: { files: [{ name: 'shot.png', type: 'image/png' }] }, preventDefault: () => did.push('kept on the page'),
    });

    return did;
  };

  assert.deepEqual(drop(''), ['kept on the page', 'shot.png']);
  assert.deepEqual(drop('Fake'), ['kept on the page']);
});
