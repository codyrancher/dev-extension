// "updated … ago" beside My Work's Refresh, and "GitHub as of …" over Next up. Both came from the time of the last read
// alone, so once the reads stopped they said "just now" for as long as the tab was open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, read } from './sfc-mount-rig.mjs';
import { agoWords } from '../time-format.mjs';

const at = Date.parse('2026-12-27T10:00:00Z');
const minutes = (n) => at + (n * 60_000);
const home = { queue: { checkedAt: new Date(at).toISOString() } };
const clock = { value: at };

/** A page's own options, with every name it imports stubbed but the ones that matter here. */
async function options(file) {
  const deps = {};

  for (const [, names] of read(file).matchAll(/^import (?:\w+,? ?)?\{([^}]*)\} from/gm)) {
    names.split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach((n) => {
      deps[n] = {};
    });
  }
  for (const [, name] of read(file).matchAll(/^import (\w+)/gm)) {
    deps[name] = {};
  }

  return compile(file, {
    ...deps, home, agoWords, serviceState: () => 'ok', useNow: () => clock, defineAsyncComponent: () => ({}), readKept: () => null, factsFromKept: () => null, layoutPreview: () => null,
  });
}

test('My Work\'s "updated" grows while nothing new is read', async() => {
  const page = await options('pages/MyWork.vue');

  assert.equal(page.setup().now, clock, 'on the shared clock');
  assert.equal(page.computed.updated.call({ now: at }), 'just now');
  assert.equal(page.computed.updated.call({ now: minutes(42) }), '42 minutes ago');
});

test('"GitHub as of" shows once the read is ten minutes old, not beside an "updated" that says the same', async() => {
  const frame = await options('components/home/HomeFrame.vue');
  const age = (now, type = 'next-up') => frame.computed.githubAge.call({ widget: { type }, now, connected: true });

  assert.equal(frame.setup().now, clock, 'on the shared clock');
  assert.equal(age(minutes(9)), '');
  assert.equal(age(minutes(25)), 'GitHub as of 25 minutes ago');
  assert.equal(age(minutes(180)), 'GitHub as of 3 hours ago');
  assert.equal(age(minutes(25), 'workspaces'), '');
});
