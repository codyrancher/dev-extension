// Another person's rows under All (V63): their pages refuse everybody they are not shared with, an administrator too, so
// nothing on such a row leads there, and its button is what an administrator can do with it instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flush, click } from './sfc-mount-rig.mjs';
import { page, mounted } from './workspaces-page-rig.mjs';

const me = { owner: 'u-alex', adopted: true };
const theirs = (name, over = {}) => ({ name, title: `Work on ${ name }`, state: 'running', replicas: 1, ready: 1, owner: 'u-bo', ownerDisplayName: 'Bo Park', ...over });
const own = theirs('lte-own', { owner: 'u-alex', ownerDisplayName: 'Alex Example' });

async function shown(t, all, options = {}) {
  const { Page, calls } = page({ list: [own], all: [own, ...all], me, ...options });
  const it = mounted(Page);

  t.after(() => it.unmount());
  await flush(12);
  it.view.scope = 'all';
  await flush(12);
  const row = (name) => it.host.querySelector(`[data-row="${ name }"]`);

  return {
    ...it, calls, row,
    buttons: (name) => [...row(name).querySelectorAll('button')].map((b) => b.textContent.trim()),
    pushed:  () => it.pushed.map((to) => to.params?.workspace || to),
  };
}

test('no Open on a row the viewer cannot open: Pause while it runs, Start while it is paused, Delete behind the caret', async(t) => {
  for (const narrow of [false, true]) {
    const it = await shown(t, [theirs('lte-up'), theirs('lte-off', { state: 'stopped', replicas: 0, ready: 0 })], { narrow });

    assert.deepEqual(it.buttons('lte-up'), ['Pause…', 'Pin to top', 'Delete the workspace…']);
    assert.deepEqual(it.buttons('lte-off'), ['Start…', 'Pin to top', 'Delete the workspace…']);
    assert.deepEqual(it.view.rows.find((row) => row.name === 'lte-up').button.menu.map((item) => item.id), ['pin', 'pin-divider', 'admin-delete'], 'pin first, divider, then delete');
    assert.equal(it.row('lte-up').querySelector('[data-label]').dataset.label, 'Pause Work on lte-up');
    // Its name and the row around it lead nowhere either.
    assert.equal(it.row('lte-up').querySelector('[data-stub="UiLink"]'), null);
    assert.match(it.row('lte-up').querySelector('[data-testid="dev-workspaces-row-lte-up"]').textContent, /Work on lte-up/);
    assert.equal(it.row('lte-up').dataset.still, 'true');
    click(it.row('lte-up'));
    assert.deepEqual(it.pushed(), []);

    // The administrator's own, in the same list, opens as ever.
    assert.equal(it.buttons('lte-own')[0], 'Open');
    assert.ok(it.row('lte-own').querySelector('[data-stub="UiLink"]'));
    assert.equal(it.row('lte-own').dataset.still, 'false');
    click(it.row('lte-own'));
    assert.deepEqual(it.pushed(), ['lte-own']);
  }
});

test('the button asks why, as its row in the caret did', async(t) => {
  const it = await shown(t, [theirs('lte-off', { state: 'stopped', replicas: 0, ready: 0 })]);

  click(it.row('lte-off').querySelector('button'));
  await flush();
  assert.equal(it.calls.asked.title, 'Start Bo Park\'s workspace?');
  assert.equal(it.calls.asked.inputLabel, 'Why');
});

test('one that is shared with the administrator opens from All too', async(t) => {
  const it = await shown(t, [theirs('lte-up')], { shared: [theirs('lte-up', { shareRole: 'viewer' })] });

  assert.deepEqual(it.buttons('lte-up'), ['Open', 'Pin to top', 'Pause the workspace…', 'Delete the workspace…']);
});

test('no button that does nothing: one never made has only Delete, and one that goes, or whose owner left, has none', async(t) => {
  const it = await shown(t, [
    theirs('lte-unmade', { state: 'creating', takenOut: true }), theirs('lte-going'), theirs('lte-left', { owner: 'u-kai', ownerDisplayName: 'Kai Ito', ownerRemoved: true }),
  ]);

  assert.deepEqual(it.buttons('lte-unmade'), ['Delete…', 'Pin to top']);
  assert.equal(it.row('lte-unmade').querySelector('[data-label]').getAttribute('variant'), 'danger');
  assert.deepEqual(it.buttons('lte-left'), []);
  it.view.deleting = { 'lte-going': 'all' };
  await flush();
  assert.deepEqual(it.buttons('lte-going'), []);
});

test('nothing on such a row says that something new waits behind it', async(t) => {
  const it = await shown(t, [theirs('lte-up')], { fresh: ['lte-up', 'lte-own'] });

  assert.deepEqual(it.view.rows.map((row) => [row.name, row.fresh]).sort(), [['lte-own', true], ['lte-up', false]]);
});

test('a machine\'s workspace opens as ever, its Remove behind the caret', async(t) => {
  const it = await shown(t, []);

  it.view.scope = 'mine';
  it.view.machines = [{ id: 'm-1', name: 'home', user: 'dev', state: 'connected', workspaces: [{ name: 'site', folder: '/home/dev/site' }] }];
  await flush();
  assert.deepEqual(it.buttons('machine:site'), ['Open', 'Pin to top', 'Remove the workspace…']);
  click(it.row('machine:site').querySelector('button'));
  assert.deepEqual(it.pushed(), ['/dev/c/_/machine-workspaces/site']);
});
