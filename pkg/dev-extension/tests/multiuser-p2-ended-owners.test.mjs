// Multi-user phase 2, the Finish on N=14 (designs/multi-user/phase2-checks.md, "Finish on N=14", I1;
// handoffs/p2-fix-n14-c.md item 3): an ended conversation's row (`state: 'gone'`) got no owner, and `unowned` did not
// count it, so M9 read 0 while I1 found 4 unowned rows. Ended rows stay resumable until GONE_TTL_MS, so they are a
// person's like any other, and 2.6's table does not exempt them. Both skips are in server.mjs: the owners kind's
// `list`, which `unowned` counts too, and the merge that writes the owners into the held document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateP2OwnersUnowned } from '../dev-api/migrate-p2-owners.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-early1';
const ROWS = {
  'agent-1': { id: 'agent-1', state: 'idle', workspace: '' },
  'agent-4': {
    id: 'agent-4', state: 'gone', was: 'idle', workspace: ''
  },
  'p-lte-a-1': {
    id: 'p-lte-a-1', state: 'gone', was: 'stopped', workspace: 'lte-a'
  },
};

/** server.mjs's own function, by name. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `server.mjs has no ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

const line = (prefix) => {
  const at = server.indexOf(`\n${ prefix }`) + 1;

  return server.slice(at, server.indexOf('\n', at));
};

/** The owners kind's `list` for conversation rows, as ownersMigrationDeps writes it, over `items`. */
function conversationRows(items) {
  const deps = slice('ownersMigrationDeps');
  const at = deps.indexOf("kind:    'conversations',");
  const list = /list: +(async\(\) => [\s\S]*?),\n\s+write: /.exec(deps.slice(at))?.[1];

  assert.ok(at > 0 && list, 'the conversations kind and its list');

  // eslint-disable-next-line no-new-func
  return new Function('conversationDoc', `return ${ list };`)(async() => ({ items }));
}

test('the owners kind lists ended rows, so the migration stamps them and `unowned` counts them', async() => {
  const list = conversationRows(ROWS);

  assert.deepEqual((await list()).map((r) => r.ref), ['agent-1', 'agent-4', 'p-lte-a-1']);
  assert.deepEqual(await migrateP2OwnersUnowned([{ kind: 'conversations', batch: true, list }]), { conversations: 3 });
});

test('an owner set on an ended row is written into the held document', async() => {
  const stubs = {
    writeDoc:            async() => {},
    kickStatusTick:      () => {},
    hubPublish:          () => {},
    auto:                { holder: true },
    listingDocHeld:      true,
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    CONVERSATIONS_DOC:   'dev-conversations',
    CONVERSATIONS_KEY:   'conversations.json',
    CONVERSATION_LABELS: {},
  };
  const code = [
    `let memo = { at: 0, doc: ${ JSON.stringify({ items: ROWS }) } };`,
    'async function conversationDoc() { return memo.doc; }',
    line('const CONVERSATION_OWNERS_HOLD_MS'), line('const conversationOwnersWaiting'),
    slice('conversationOwnersMerge'), slice('conversationOwned'), slice('conversationOwnersSet'), slice('writeConversations'),
    'return { conversationOwnersSet, doc: () => memo.doc };',
  ].join('\n');
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const h = new Function(...keys, code)(...keys.map((k) => stubs[k]));

  await h.conversationOwnersSet({ 'agent-1': A, 'agent-4': A, 'p-lte-a-1': A });
  assert.deepEqual(Object.values(h.doc().items).map((r) => [r.id, r.state, r.owner]), [['agent-1', 'idle', A], ['agent-4', 'gone', A], ['p-lte-a-1', 'gone', A]]);
});
