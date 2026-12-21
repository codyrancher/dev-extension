// F-6 turns hooks off in a tab whose last load stopped while its hooks were starting, since a hook that hangs a tab
// hangs every reload of it too. Its marker used to go up before the loader fetched the hooks runtime and the ui chunk,
// so a load stalled on the network counted as a hang: during a Rancher outage a reload turned hooks off in the
// person's tab. The loader and its runtime are the real ones (hooks-loader-rig.mjs); each chunk waits for the test to
// let it through, and a reload is the loader imported afresh over the same sessionStorage.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { makeLoaderRig, pass } from './hooks-loader-rig.mjs';

const BOOTING = 'dev.hooks.booting';

// The rig's document has an opaque origin, where sessionStorage throws; a tab's own outlives a reload.
const stored = new Map();

Object.defineProperty(window, 'sessionStorage', {
  configurable: true,
  value:        {
    getItem:    (key) => (stored.has(key) ? stored.get(key) : null),
    setItem:    (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  },
});

const { rig, dir } = await makeLoaderRig();

function swap(src, from, to) {
  assert.equal(src.split(from).length, 2, `the anchor is in the rig's loader once: ${ from.slice(0, 60) }`);

  return src.replace(from, () => to);
}

const runtimeImport = `import(${ JSON.stringify(pathToFileURL(path.join(dir, 'runtime.ts')).href) })`;
let gated = fs.readFileSync(path.join(dir, 'loader.ts'), 'utf8');

gated = swap(gated, runtimeImport, `(globalThis as any).__chunks.runtime.then(() => ${ runtimeImport })`);
gated = swap(gated, 'const uiMod = ({} as Record<string, unknown>);', 'const uiMod = await (globalThis as any).__chunks.ui.then(() => ({} as Record<string, unknown>));');
fs.writeFileSync(path.join(dir, 'gated.ts'), gated);

/** Holds both chunks on the network until the test opens each. */
function hold() {
  const chunks = {};
  const open = {};

  for (const name of ['runtime', 'ui']) {
    chunks[name] = new Promise((resolve) => {
      open[name] = resolve;
    });
  }
  globalThis.__chunks = chunks;

  return open;
}

let tabs = 0;
const stops = [];

/** A tab loading Workbench: a loader of its own, as a reload makes, started as DevShell starts it. */
async function load() {
  const loader = await import(`${ pathToFileURL(path.join(dir, 'gated.ts')).href }?tab=${ ++tabs }`);

  stops.push(loader.startHooksLoader({ owner: 'person-a' }));

  return loader;
}

rig.records = [{
  id: 'a-page', kind: 'page', title: 'A page', path: 'a-page', enabled: true, version: 1, source: '<template><div>A page</div></template>',
}];

afterEach(async() => {
  stops.splice(0).forEach((stop) => stop());
  await pass(20);
  stored.clear();
  rig.compiles = [];
});

for (const chunk of ['runtime', 'ui']) {
  test(`a reload while the ${ chunk } chunk is still on its way leaves hooks on`, async() => {
    const open = hold();

    if (chunk === 'ui') {
      open.runtime();
    }
    await load();
    await pass(30);
    assert.deepEqual(rig.compiles, [], 'still waiting on the network');
    assert.equal(stored.get(BOOTING), undefined, 'nothing of the hooks\' own has started');

    const reloaded = await load();

    assert.equal(reloaded.hooksState.tabState, 'on');
    assert.notEqual(reloaded.hooksState.tabSource, 'hung');
    open.runtime();
    open.ui();
    await pass(30);
    assert.ok(rig.compiles.includes('a-page'), 'once the network answers, the hooks start');
    assert.equal(stored.get(BOOTING), undefined, 'and the marker is down once they have');
  });
}

test('a reload while the hooks themselves are starting still turns them off in the tab', async() => {
  const open = hold();
  const marks = [];

  open.runtime();
  open.ui();
  rig.compiles.push = function push(id) {
    marks.push(stored.get(BOOTING));

    return Array.prototype.push.call(this, id);
  };
  await load();
  await pass(30);
  assert.ok(marks.length > 0 && marks.every((mark) => mark === '1'), `the marker is up while a hook is built: ${ marks }`);
  assert.equal(stored.get(BOOTING), undefined, 'and down once it is mounted');

  // The tab stops while the hook is being built: nothing takes the marker down.
  stored.set(BOOTING, '1');
  const reloaded = await load();

  assert.deepEqual([reloaded.hooksState.tabState, reloaded.hooksState.tabSource], ['off', 'hung']);
  assert.equal(stored.get(BOOTING), undefined, 'said once: the reload after it starts as usual');
});
