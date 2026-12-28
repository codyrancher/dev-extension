// What a hook leaves in the page, and how often its code runs. dev-api publishes /me/hooks after every change and every
// status report, so a loader that ran everything again on each push restarted a widget's timers and lost what was on it,
// and one that only ever added stylesheets left a deleted hook's rules on Workbench's pages until a reload.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { makeLoaderRig, pass } from './hooks-loader-rig.mjs';

const at = (n) => new Date(1_700_000_000_000 + n * 60_000).toISOString();
const { rig, loader } = await makeLoaderRig();

globalThis.__ran = [];
const ran = (name) => globalThis.__ran.filter((n) => n === name).length;
const hook = (id, kind, source, extra = {}) => ({
  id, kind, title: id, version: 1, enabled: true, updatedAt: at(1), source, ...extra,
});
const widget = (id, script = 'export default {};', extra = {}) => hook(id, 'widget', `<template><div>${ id }</div></template>
<script>
globalThis.__ran.push('${ id }');
${ script }
</script>
<style>.${ id } { color: red; }</style>`, extra);
const styles = () => [...document.head.querySelectorAll('style[data-hook-style]')].map((el) => el.getAttribute('data-hook-style')).sort();
const show = async(records) => {
  rig.records = records;
  rig.push();
  await pass(60);
};
const stop = loader.startHooksLoader({ owner: 'person-a' });

after(stop);

test('a hook that is turned off, deleted, or switched off with the rest takes its styles with it', async() => {
  await show([widget('one'), widget('two'), widget('three')]);
  assert.deepEqual(styles(), ['one', 'three', 'two']);

  await show([widget('one'), widget('two', undefined, { enabled: false })]);
  assert.deepEqual(styles(), ['one'], 'two is off and three is deleted');

  await loader.toggleHooksInTab(false);
  assert.deepEqual(styles(), [], 'hooks are off in this tab');
  await loader.toggleHooksInTab(true);
  assert.deepEqual(styles(), ['one']);
});

test('a push that changes nothing about a hook does not run it again or make its host mount it again', async() => {
  await show([widget('kept')]);
  const first = loader.resolveWidgetHookById('kept').entry;
  const runs = ran('kept');

  await show([widget('kept')]);
  await show([widget('kept'), widget('another')]);
  const now = loader.resolveWidgetHookById('kept').entry;

  assert.equal(ran('kept'), runs, 'its code ran once');
  assert.equal(now.component, first.component, 'the same component, which Vue patches');
  assert.equal(now.renderKey, first.renderKey);

  await show([widget('kept', 'export default {};', { version: 2, updatedAt: at(2) })]);
  assert.equal(ran('kept'), runs + 1, 'a new version runs');
  assert.equal(loader.resolveWidgetHookById('kept').entry.renderKey, first.renderKey + 1);
});

test('a hook that fails as it runs is tried once per version, not once per push', async() => {
  const broken = widget('broken', 'throw new Error("broken on purpose");');

  await show([broken]);
  await show([broken]);
  await show([broken, widget('kept', 'export default {};', { version: 2, updatedAt: at(2) })]);
  assert.equal(ran('broken'), 1);
  assert.equal(loader.hooksState.statuses.broken.error, 'broken on purpose');
});

test('a widget whose new version fails goes on showing the last one, with its styles', async() => {
  await show([widget('held')]);
  await show([widget('held', 'throw new Error("no");', { version: 2, updatedAt: at(2) })]);
  assert.equal(loader.resolveWidgetHookById('held').entry.version, 1);
  assert.equal(loader.hooksState.statuses.held.showingVersion, 1);
  assert.deepEqual(styles(), ['held']);
});

test('a hook deleted and made again under the same id starts clean', async() => {
  await show([widget('again', 'throw new Error("the first one");')]);
  loader.markHookFailuresSeen('again');
  await show([]);
  assert.equal(loader.hooksState.statuses.again, undefined, 'nothing is said of a hook that is gone');

  const told = rig.posts.length;

  await show([widget('again', 'throw new Error("the second one");', { updatedAt: at(9) })]);
  assert.equal(loader.hooksState.statuses.again.seenFailure, false, 'its failure is news');
  assert.equal(rig.posts.length, told + 1, 'and dev-api is told');
});

test('a module two hooks import runs once, and they share it; turned off, it says so', async() => {
  const shared = (extra = {}) => hook('shared', 'module', "globalThis.__ran.push('shared');\nexport const box = { n: 0 };", extra);
  const uses = (id) => widget(id, "import { box } from './shared';\nexport default { box };");

  await show([uses('left'), uses('right'), shared()]);
  const box = (id) => loader.resolveWidgetHookById(id).entry.rawComponent.box;

  assert.equal(ran('shared'), 1);
  assert.equal(box('left'), box('right'));
  await show([uses('left'), widget('right', "import { box } from './shared';\nexport default { box, two: true };", { version: 2, updatedAt: at(3) }), shared()]);
  assert.equal(ran('shared'), 1, 'one importer saved again shares the same run');
  assert.equal(box('left'), box('right'));

  await show([uses('left'), shared({ enabled: false, updatedAt: at(4) })]);
  assert.match(loader.hooksState.statuses.left.error, /"\.\/shared" is turned off/);
});

test('a nav hook that throws as the bar is drawn is a failure the person is shown', async() => {
  await show([hook('nav', 'nav', 'export function bar(entries) { return entries.missing.list; }')]);
  assert.equal(loader.hooksState.statuses.nav.state, 'ok', 'it compiles');
  rig.nav.onError(new Error('entries.missing is undefined')); // what nav-surface.mjs does when bar() throws
  assert.equal(loader.hooksState.statuses.nav.state, 'runtime-error');
});

test('a hook turned off while the person types goes at once; a new version waits', async() => {
  await show([widget('typed-by'), widget('typed-in')]);
  const input = document.body.appendChild(document.createElement('input'));

  input.focus();
  await show([widget('typed-by'), widget('typed-in', 'export default {};', { version: 2, updatedAt: at(3) })]);
  assert.equal(loader.resolveWidgetHookById('typed-in').entry.version, 1, 'not under their hands');
  await show([widget('typed-by'), widget('typed-in', 'export default {};', { version: 2, updatedAt: at(4), enabled: false })]);
  assert.deepEqual(styles(), ['typed-by']);
  input.remove();
});
