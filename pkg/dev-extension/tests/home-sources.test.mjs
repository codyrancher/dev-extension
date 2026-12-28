// What My Work's widgets read is one store for the tab (home/home-data.ts): it goes on following its sources when the
// component that first asked for them goes while another still uses them, and reads the followed issues when the
// person's list of them changes.
import test from 'node:test';
import assert from 'node:assert/strict';

import { homeDataRig } from './home-data-rig.mjs';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const ROWS = [{ name: 'lte-mine', owner: 'me' }, { name: 'lte-theirs', owner: 'them' }];

test('leaving My Work while the Assistant\'s board still uses its workspaces: the list still becomes the viewer\'s own when GET /me says whose they are', async(t) => {
  const { it, vue, home, useSources } = await homeDataRig({ list: ROWS });
  // A component's hooks run in its scope, which stops with it.
  const page = vue.effectScope();
  const leave = page.run(() => useSources(['workspaces']));

  t.after(useSources(['workspaces']));

  await settle();
  assert.deepEqual(home.workspaces.map((w) => w.name), ['lte-mine', 'lte-theirs'], 'nobody known yet: every row');
  leave();
  page.stop();
  it.meNow.record = { owner: 'me' };
  await settle();
  assert.deepEqual(home.workspaces.map((w) => w.name), ['lte-mine']);
});

test('an issue followed anywhere is read at once, a change to anything else reads none, and nothing is read after the last user', async(t) => {
  const { it, home, useSources } = await homeDataRig({ prefs: { trackedIssues: ['example/app#1'] } });
  const release = useSources(['prefs', 'followed']);

  t.after(release);

  await settle();
  assert.deepEqual(it.asked, ['issues example/app 1'], 'read once, when the preferences land');
  it.push.prefs({ trackedIssues: ['example/app#1', 'example/app#2'] });
  await settle();
  assert.deepEqual(it.asked.slice(1), ['issues example/app 1,2']);
  assert.deepEqual(home.followed.map((i) => i.number), [1, 2]);
  const { push } = it;

  push.prefs({ trackedIssues: ['example/app#1', 'example/app#2'], seenSince: 5 });
  await settle();
  assert.equal(it.asked.length, 2);
  const late = push.prefs;

  release();
  late({ trackedIssues: [] });
  await settle();
  assert.equal(it.asked.length, 2);
});
