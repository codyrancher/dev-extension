// A workspace's page while its conversations are first read: it said "No conversation has been started in this workspace
// yet." beside a bright New conversation, then drew the real tabs; a press in between started a second conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rail = fs.readFileSync(path.join(here, '..', 'components/WorkspaceRail.vue'), 'utf8');

/** One member of the rail, as a function to call on a stand-in `this`. */
function member(head, deps = {}) {
  const at = rail.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);
  const body = rail.slice(at + 5, rail.indexOf('\n    },\n', at) + 6);

  return new Function(...Object.keys(deps), `return ({ ${ body } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

function page() {
  const kept = {};
  const answers = [];
  const deps = {
    listConversations: async() => {
      const next = answers.shift();

      if (next === null) {
        throw new Error('away');
      }

      return next;
    },
    readKept: (key) => kept[key], writeKept: (key, value) => { kept[key] = value; },
  };
  const it = {
    workspace: { name: 'w' }, conversations: [], conversationsRead: '', currentConversation: '', phoneRestored: true, mine: (list) => list,
    get railConversations() { return this.conversations; },
    loadConversations: member('async loadConversations({ wake = false } = {})', deps), openConversations: member('async openConversations()'), readConversationsAgain: member('readConversationsAgain()'),
  };

  return { it, answers, held: () => member('rowsHeld()', deps).call(it) };
}

test('the list says it is read only once a read has answered, and a failure only when none ever has', async() => {
  const { it, answers } = page();

  answers.push(null, [{ id: 'a' }], null);
  assert.equal(it.conversationsRead, '');
  await it.loadConversations();
  assert.equal(it.conversationsRead, 'failed');
  const again = it.readConversationsAgain();

  assert.equal(it.conversationsRead, '', 'being read again');
  await again;
  assert.equal(it.conversationsRead, 'ok');
  await it.loadConversations();
  assert.deepEqual([it.conversationsRead, it.conversations.length], ['ok', 1], 'a later failure leaves what is on screen');
});

test('a phone holds as many rows as it last had here, until the read answers', async() => {
  const { it, answers, held } = page();

  assert.equal(held(), 1, 'never seen here: one');
  answers.push([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  await it.loadConversations();
  assert.equal(held(), 0);
  it.conversationsRead = '';
  assert.equal(held(), 3);
});

test('neither the desktop\'s pane nor the phone\'s list calls the workspace empty before then', () => {
  const says = [...rail.matchAll(/<UiEmptyState\n\s+(v-[a-z-]+="[^"]*")\n\s+:description="emptyWords"/g)].map((m) => m[1]);

  assert.deepEqual(says, [
    'v-if="isViewer && conversationsRead === \'ok\' && !railConversations.length && !closedConversations.length"', 'v-else-if="!railConversations.length"',
  ]);
  assert.match(rail, /v-else-if="conversationsRead === 'failed'"[\s\S]{0,600}<Box\n\s+v-else-if="!conversationsRead && !railConversations\.length"[\s\S]{0,600}<UiEmptyState\n\s+v-else-if="!railConversations\.length"/);
});
