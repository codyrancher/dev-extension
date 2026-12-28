// A conversation this person may only read (another's, in a shared workspace, or their own that ended with their share)
// had a box to type into and buttons to press, each refused once used. Its row in the listing says so, for every place
// that draws a chat: whose it is stands where the box was, and there is no Stop, Continue, sign-in or terminal.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { read } from './sfc-mount-rig.mjs';
import { ID, openChat } from './chat-whole-rig.mjs';

const pane = read('components/ChatPane.vue');
let open = null;

afterEach(() => open?.done());

const typedBy = async(row) => {
  open?.done();
  open = await openChat({ source: { adapter: 'stream-json' }, list: { conversations: row ? [{ id: ID, ...row }] : [] } });

  return open.chat.typedBy.value;
};

test('who may type is said by the conversation\'s row, and nobody is named while there is none', async() => {
  assert.equal(await typedBy(null), '', 'not listed yet');
  assert.equal(await typedBy({ owner: 'fake-me' }), '', 'the person\'s own');
  assert.equal(await typedBy({ owner: 'fake-other', readOnly: true, ownerDisplayName: 'Fake Other' }), 'Fake');
  assert.equal(await typedBy({ owner: 'fake-other', readOnly: true }), 'its owner');
  assert.equal(await typedBy({ owner: 'fake-me', readOnly: true, endedByShare: { kind: 'removed' } }), 'nobody');
});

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
