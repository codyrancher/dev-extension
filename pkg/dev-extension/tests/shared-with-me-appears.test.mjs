// What a Workspaces page that stays open hears of other people's workspaces.
//
// V92: a paused one read "Resting" on Shared with me and on All, and All offered to pause it again: neither list says how
// a workspace is, and `/registrar`, which does and is pushed, was read for the person's own alone.
//
// V87: "Shared with me" did not come to a Workspaces page that was already open. What is shared was read as the page
// opened and while that tab was on show, and the tab is drawn only once something is: somebody waiting on the page for a
// colleague to add them saw nothing until they loaded it again.
import test from 'node:test';
import assert from 'node:assert/strict';

import { flush } from './sfc-mount-rig.mjs';
import { mounted, page } from './workspaces-page-rig.mjs';

const own = { name: 'lte-own', title: 'Mine', state: 'running', replicas: 1, ready: 1, owner: 'u-alex' };
const theirs = {
  name: 'lte-theirs', title: 'Theirs', state: 'running', replicas: 1, ready: 1, owner: 'u-bo', ownerDisplayName: 'Bo Park', shareRole: 'viewer', seen: false,
};

/** The page open over `list` (and `all`, as an administrator), and `turn(shared)`: its next turn, with that shared by then. */
async function open(t, list, query = {}, { all = null, shared = [] } = {}) {
  let reads = 0;
  const turns = [];
  const { Page } = page({
    list, all, me: { owner: 'u-alex', adopted: true }, over: {
      everyWhileShown:      (run) => (turns.push(run), () => {}),
      listSharedWorkspaces: async() => (reads++, shared),
    },
  });
  const it = mounted(Page, query);

  t.after(() => it.unmount());
  await flush(12);

  return {
    view:  it.view,
    route: it.route,
    tabs:  () => it.view.scopeTabs.map((tab) => tab.id),
    reads: () => reads,
    turn:  async(next) => {
      shared = next;
      turns.forEach((run) => run());
      await flush(12);
    },
  };
}

test('something shared while the page is open brings the tab at the next turn, and it goes with the last of it', async(t) => {
  const at = await open(t, [own]);

  assert.deepEqual([at.tabs(), at.reads()], [['mine'], 1], 'one read as it opens');
  await at.turn([theirs]);
  assert.deepEqual(at.tabs(), ['mine', 'shared']);
  assert.equal(at.view.scopeTabs[1].pulse, true, 'marked as new');
  assert.equal(at.view.scope, 'mine', 'and the person stays where they are');
  await at.turn([]);
  assert.deepEqual(at.tabs(), ['mine']);
});

test('on All an administrator hears of it too', async(t) => {
  const at = await open(t, [own]);

  at.view.scope = 'all';
  await flush(12);
  await at.turn([theirs]);
  assert.deepEqual(at.tabs().filter((id) => id !== 'all'), ['mine', 'shared']);
});

test('somebody with none of their own is taken to it once, and not again after they went back', async(t) => {
  const at = await open(t, []);

  await at.turn([theirs]);
  assert.equal(at.view.scope, 'shared');
  at.view.scope = 'mine';
  await flush(12);
  await at.turn([theirs]);
  assert.equal(at.view.scope, 'mine');
});

test('an address that names a tab is not left for another', async(t) => {
  const at = await open(t, [], { tab: 'mine' });

  await at.turn([theirs]);
  assert.equal(at.view.scope, 'mine');
});

test('the bell\'s Open is Shared with me again, after the person went to another tab', async(t) => {
  const at = await open(t, [own], { tab: 'shared' }, { shared: [theirs] });

  assert.equal(at.view.scope, 'shared');
  at.view.scope = 'mine';
  await flush(12);
  assert.deepEqual(at.route.query, {}, 'the address says no other tab than the one on show');
  at.route.query = { tab: 'shared' };
  await flush(12);
  assert.equal(at.view.scope, 'shared');
});

/** As GET /workspaces?scope=all and scope=shared answer it: whose it is, and not a word of how it is. */
const listed = ({ name, owner, ownerDisplayName, shareRole, seen }) => ({ name, owner, ownerDisplayName, shareRole, seen });
/** Every action a row's button offers. */
const rowIds = (row) => [...(row.button?.options || []), ...(row.button?.menu || [])].map((action) => action.id);
const said = (row) => [row.title, row.runLabel, row.runWhat];

test('somebody else\'s paused workspace says so on Shared with me and on All, as soon as it is paused', async(t) => {
  const paused = { ...theirs, state: 'stopped' };
  const at = await open(t, [own, theirs], {}, { all: [own, theirs].map(listed), shared: [listed(theirs)] });

  at.view.scope = 'all';
  await flush(12);
  const all = () => at.view.rows.find((row) => row.name === 'lte-theirs');

  assert.equal(all().title, 'Theirs');
  assert.deepEqual(all().workspace.state, 'running');
  assert.ok(rowIds(all()).includes('pause'));
  at.view.take([own, paused]);
  assert.deepEqual(said(all()), ['Theirs', 'Paused', 'It is paused']);
  assert.ok(rowIds(all()).includes('admin-start') && !rowIds(all()).includes('pause'), 'Start is what is offered then');

  at.view.scope = 'shared';
  await flush(12);
  assert.deepEqual(said(at.view.rows[0]), ['Theirs', 'Paused', 'It is paused'], 'a viewer\'s look at it starts nothing');
  assert.equal(at.view.rows[0].inSharedScope, true);
  assert.equal(at.view.rows[0].shareRole, 'viewer');
});

test('one a collaborator pauses is theirs to open again', async(t) => {
  const row = { ...theirs, shareRole: 'collaborator' };
  const at = await open(t, [own, { ...row, state: 'stopped' }], { tab: 'shared' }, { shared: [listed(row)] });

  assert.deepEqual(said(at.view.rows[0]).slice(1, 3), ['Paused', 'It is paused; opening it starts it again']);
});
