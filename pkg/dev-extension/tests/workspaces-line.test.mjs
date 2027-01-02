// What waits in line on the Workspaces page (designs/capacity/design.md, section 4), and Pause in place of Stop: a group
// of its own in place order, its button what can be done about its place, and nothing at work paused with one press.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flush, click } from './sfc-mount-rig.mjs';
import { roomModule } from './room-rig.mjs';
import { page, mounted } from './workspaces-page-rig.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';

const AT = Date.now();
const settle = () => flush(12);

async function shown(t, options) {
  // Whether the sheet was opened in this spell is kept for the tab.
  window.sessionStorage.clear();
  const { Page, calls } = page(options);
  const it = mounted(Page);

  t.after(() => it.unmount());
  await settle();
  const group = () => it.host.querySelector('[data-testid="dev-workspaces-group-in-line"]');

  return {
    ...it, calls, group, rows: () => [...group().querySelectorAll('[data-row]')].map((el) => el.dataset.row), row: (name) => it.host.querySelector(`[data-row="${ name }"]`),
  };
}

test('thirteen in line: in place order, each saying its place, and counted in the lede', async(t) => {
  const capacity = roomPreviewCapacity('line-13', AT);
  const room = roomModule();
  const list = [{ name: 'lte-a', state: 'stopped', title: 'Paused one' }, ...capacity.line.map((line) => ({ name: line.workspace, title: line.about, state: 'stopped', createdAt: line.since, line })).reverse()];
  const it = await shown(t, { list, room });

  assert.deepEqual(it.rows(), capacity.line.map((line) => line.workspace));
  const third = it.row('lte-issue-103');

  assert.match(third.querySelector('[data-testid="dev-workspaces-run-lte-issue-103"]').textContent, /3rd in line/);
  assert.equal(third.querySelector('[data-col="1"]').textContent.trim(), '', 'no stage');
  assert.deepEqual([...third.querySelectorAll('button')].map((b) => b.dataset.id), ['take-out'], 'its place\'s own button, not Open');
  assert.match(it.host.querySelector('[data-stub="Page"]').getAttribute('lede'), /13 in line/);
  assert.ok(it.row('lte-a') && !it.group().contains(it.row('lte-a')));

  // It started: the list's next frame is not here yet, and the row already leaves the group.
  room.push({ ...capacity, line: capacity.line.slice(1), ended: [{ id: capacity.line[0].id, how: 'started' }] });
  await settle();
  assert.equal(it.rows().length, 12);
});

test('one taken out before it was made says so, with nothing to start or pause', async(t) => {
  const it = await shown(t, { list: [{ name: 'lte-a', state: 'creating', title: 'Menu stays open', takenOut: true }, { name: 'lte-b', state: 'stopped' }] });
  const row = it.row('lte-a');

  assert.equal(it.host.querySelector('[data-stub="Page"]').getAttribute('lede'), '2 workspaces · 1 paused · 1 not made');

  assert.equal(it.group(), null);
  assert.equal(row.querySelector('[data-testid="dev-workspaces-run-lte-a"]').textContent.trim(), 'Not made');
  assert.deepEqual([...row.querySelectorAll('button')].map((b) => b.dataset.id), ['open', 'pin', 'delete']);
});

test('on a phone three of them, and a press for the rest', async(t) => {
  const list = roomPreviewCapacity('line-13', AT).line.map((line) => ({ name: line.workspace, state: 'stopped', line }));
  const it = await shown(t, { list, narrow: true });

  assert.equal(it.rows().length, 3);
  const more = it.group().querySelector('[data-testid="dev-workspaces-line-more"]');

  assert.equal(more.textContent.trim(), 'Show 10 more');
  click(more);
  await settle();
  assert.equal(it.rows().length, 13);
});

test('Make room is in the group\'s heading, at full width on a phone, while something may be paused', async(t) => {
  for (const narrow of [false, true]) {
    const room = roomModule();
    const capacity = roomPreviewCapacity('line-13', AT);
    const it = await shown(t, { list: capacity.line.map((line) => ({ name: line.workspace, state: 'stopped', line })), room, narrow });
    const button = () => it.group().querySelector('[data-testid="dev-workspaces-make-room"]');

    assert.equal(button(), null, 'not before the reading is here');
    room.push(capacity);
    await settle();
    assert.equal(button().textContent.trim(), 'Make room');
    assert.deepEqual([button().getAttribute('variant'), button().hasAttribute('block'), !!button().closest('[data-stub="Row"]')], ['secondary', narrow, !narrow]);
    click(button());
    await settle();
    assert.equal(room.room.sheet.open, true);
    assert.ok(!room.asked.some((call) => call.startsWith('POST')), 'and nothing is paused by it');

    room.push({ ...capacity, users: capacity.users.map((user) => ({ ...user, mayPause: false })) });
    await settle();
    assert.equal(button(), null, 'nothing here is this person\'s to pause');
  }
});

test('a title inside a sentence is in quotes: what an administrator is asked, and what went wrong with it', async(t) => {
  const { calls, Page } = page({ list: [{ name: 'lte-a', state: 'stopped', title: 'Menu stays open' }] });
  const it = mounted(Page);

  t.after(() => it.unmount());
  await settle();
  const row = { name: 'lte-a', title: 'Menu stays open', ownerName: 'Alex' };

  for (const [id, said] of [['admin-start', /^“Menu stays open” starts again\./], ['admin-delete', /(^|… )“Menu stays open” is deleted;/]]) {
    await it.view.adminAct(row, id);
    assert.match(calls.asked.message, said);
  }
  await it.view.run(row, async() => { throw new Error('It did not answer.'); });
  assert.equal(it.view.error, '“Menu stays open”: It did not answer.');
});

test('a pause that did not happen says which was not paused, and why', async(t) => {
  const it = await shown(t, {
    list: [], room: roomModule((path) => {
      if (path.endsWith('/pause')) {
        return { ask: false, doing: [] };
      }
      throw new Error('Its agent still runs: “Why is it red?”. Try again.');
    }),
  });

  await it.view.pauseRow({ name: 'lte-a', title: 'Menu stays open', isMine: true, inSharedScope: false, ownerName: 'Alex Example' });
  assert.equal(it.view.error, '“Menu stays open” was not paused. Its agent still runs: “Why is it red?”. Try again.');
});

test('one shared by somebody else says who has to open it for its agent to go on', async(t) => {
  const it = await shown(t, { list: [], room: roomModule((path) => (path.endsWith('/pause') ? { ask: true, doing: [{ kind: 'working' }] } : {})) });

  await it.view.pauseRow({ name: 'lte-theirs', title: 'Theirs', isMine: false, inSharedScope: true, ownerName: 'Alex Example' });
  assert.match(it.calls.asked.message, /It goes on when Alex opens the workspace and asks it to\./);
});

test('Pause asks when its agent has begun to work, and a no pauses nothing; Start waits for room and opens the sheet', async(t) => {
  const room = roomModule((path) => (path.endsWith('/pause') ? { ask: true, doing: [{ kind: 'working' }] } : {}));
  const [line] = roomPreviewCapacity('full', AT).line;
  const it = await shown(t, { list: [{ name: 'lte-up', state: 'running' }, { name: 'lte-off', state: 'stopped' }], room, started: { running: false, line } });

  click(it.row('lte-up').querySelector('[data-id="pause"]'));
  await settle();
  assert.match(it.calls.asked.message, /Its agent stops half way\./);
  assert.ok(!room.asked.some((call) => call.startsWith('POST')));
  click(it.row('lte-off').querySelector('[data-id="start"]'));
  await settle();
  assert.deepEqual(it.calls.starts, [['lte-off', 'wait']]);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(room.room.sheet.open, true);
});
