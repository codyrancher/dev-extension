// A nav hook runs while the bar is drawn. One that throws there, or gives back no list, leaves Workbench's own bar and
// menu, and says so: it used to leave them silently, so a person's bar changed back with nothing anywhere to say why.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { registerNavHook, resolveNavBar, resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';
import { failingHookRowLabel } from '../hooks/ui-state.mjs';

afterEach(() => registerNavHook(null));

const settled = () => new Promise((resolve) => setImmediate(resolve));

test('a bar or menu that throws, or returns no list, is the original, and is reported after the draw', async() => {
  const stock = { bar: resolveNavBar({}), menu: resolveWorkbenchMenu({}) };
  const heard = [];

  registerNavHook({
    bar:     (entries) => entries.missing.list,
    menu:    () => undefined,
    onError: (err) => heard.push(err.message),
  });
  assert.deepEqual(resolveNavBar({}), stock.bar);
  assert.deepEqual(resolveWorkbenchMenu({}), stock.menu);
  assert.deepEqual(heard, [], 'not during the draw: saying it changes what the bar is drawn from');
  await settled();
  assert.equal(heard.length, 2);
  assert.match(heard[0], /undefined/);
  assert.match(heard[1], /return the list of entries/);
});

test('its failing row says what is showing instead, not that an error came after it opened', () => {
  assert.equal(failingHookRowLabel({ id: 'nav', kind: 'nav' }, { state: 'runtime-error' }), 'Bar and menu: the original is showing');
});
