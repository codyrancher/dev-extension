// The Workspaces page's other scopes: Shared with me and All are lists of their own (the event socket carries the
// person's own only), so an action or somebody else's change shows only when they are read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { identityQuoted } from '../workspace-identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '../pages/WorkspacesPage.vue'), 'utf8');

function method(head) {
  const at = source.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);

  return source.slice(at + 1, source.indexOf('\n    },\n', at) + 7);
}

/** The page's reads and actions over lists a test sets. */
function page({ scope, isAdmin = true, lists }) {
  const calls = [];
  const deps = {
    listAllWorkspaces:    async() => lists.mine,
    listWorkspacesAll:    async() => (calls.push('all'), lists.all),
    listSharedWorkspaces: async() => (calls.push('shared'), lists.shared),
    workspaceStatuses:    async() => {},
    deleteWorkspace:      async() => {},
    identityQuoted,
    inventoryOrder:       (a, b) => a.name.localeCompare(b.name),
  };
  const heads = ['take(rows)', 'dropDeleted(list, rows)', 'async read()', 'async readScope()', 'async readAll()', 'async readShared()', 'async run(row, action, said = (why) => `${ identityQuoted(row.title) }: ${ why }`)', 'async adminAct(row, actionId)', 'ownerGroups(source = this.shown)'];
  const methods = new Function(...Object.keys(deps), `return {\n${ heads.map(method).join('') }};`)(...Object.values(deps));

  return {
    ...methods, checked: (row, question) => question, calls, scope, isAdmin, workspaces: [], sharedWorkspaces: [], allWorkspaces: [], deleting: {}, busy: {}, mineRows: [], askText: async({ work }) => {
      await work('why');

      return 'why';
    },
  };
}

test('stopping a workspace shared with the person reads Shared with me again, so its row says stopped', async() => {
  const lists = { mine: [], all: [], shared: [{ name: 's', state: 'running' }] };
  const view = page({ scope: 'shared', isAdmin: false, lists });

  await view.readShared();
  await view.run({ name: 's', title: 's' }, async() => {
    lists.shared = [{ name: 's', state: 'stopped' }];
  });
  assert.equal(view.sharedWorkspaces[0].state, 'stopped');
  assert.match(source, /this\.stopScope = everyWhileShown\(\(\) => this\.readScope\(\), SCOPE_MS\);/, 'and while it is on show, for what its owner does');
  assert.match(source, /beforeUnmount\(\) \{[\s\S]{0,300}this\.stopScope\?\.\(\);/);
});

test('somebody else\'s workspace an administrator deletes is drawn as going until All has dropped it', async() => {
  const lists = { mine: [{ name: 'own' }], all: [{ name: 'own' }, { name: 'theirs' }], shared: [] };
  const view = page({ scope: 'all', lists });

  await view.adminAct({ name: 'theirs', title: 'theirs', ownerName: 'A Person' }, 'admin-delete');
  assert.ok(view.deleting.theirs, 'still in All while its namespace goes, though never in the administrator\'s own list');
  lists.all = [{ name: 'own' }];
  await view.readScope();
  assert.deepEqual(view.deleting, {});
});

test('a workspace deleted from Mine stops being drawn as going once that list has dropped it', () => {
  const view = page({ scope: 'mine', lists: { mine: [], all: [], shared: [] } });

  view.deleting = { own: 'mine' };
  view.take([{ name: 'own' }]);
  assert.ok(view.deleting.own);
  view.take([]);
  assert.deepEqual(view.deleting, {});
});

test('the owner groups: You first, then by name, with what they are to the person in Shared with me', () => {
  const row = (name, owner, more = {}) => ({ name, ownerName: owner, workspace: { owner }, isMine: false, ...more });
  const view = page({ scope: 'all', lists: {} });

  view.shown = [row('c', 'Zed'), row('b', 'Zed'), row('a', 'Ann', { ownerRemoved: true }), row('m', 'Me', { isMine: true })];
  assert.deepEqual(view.ownerGroups().map((g) => [g.label, g.rows.map((r) => r.name)]), [['You', ['m']], ['Ann · no longer has access', ['a']], ['Zed', ['b', 'c']]]);
  view.scope = 'shared';
  view.shown = [row('c', 'Zed', { shareRole: 'collaborator' }), row('a', 'Ann', { shareRole: 'viewer' }), row('g', 'Gone', { shareRole: 'viewer', ownerRemoved: true })];
  assert.deepEqual(view.ownerGroups().map((g) => g.label), ['Ann · Viewer', 'Gone · no longer has access', 'Zed · Collaborator']);
});
