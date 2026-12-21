// A failure is its hook's version, not its words (10033's surprise 18). A page whose setup throws, and whose template
// then reads a name setup would have returned, fails twice in every mount: "N2 fails on purpose", then "boom is not
// defined". The loader compared each error with the last one written, so the two took turns: every mount told dev-api
// twice and wrote the failure unseen again, and after the menu was opened, a trip to My Work and back pulsed it again.
// The same run saw a snapshot drawn after a newer one: about 10 s after a save of v4, the tab mounted v4, then v3, then
// v4 again. The loader, its runtime, DevShell's page and dev-api are hooks-loader-rig.mjs's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { makeLoaderRig, mountShellPage, pass } from './hooks-loader-rig.mjs';

const at = (n) => new Date(1_700_000_000_000 + n * 60_000).toISOString();
const page = (version) => `<template><div>{{ boom }}</div></template>
<script>
export default {
  setup() {
    globalThis.__twoErrors.mounts.push(${ version });
    if (globalThis.__twoErrors.fail) {
      throw new Error('N2 fails on purpose');
    }

    return { boom: 'Drawn at version ${ version }' };
  },
};
</script>`;
/** The page as dev-api lists it at `version`, saved at minute `saved`. */
const record = (version, saved = version, extra = {}) => ({
  id: 'two-errors', kind: 'page', title: 'Two errors', path: 'two-errors', enabled: true, version, updatedAt: at(saved), source: page(version), ...extra,
});

const { rig, loader } = await makeLoaderRig();

globalThis.__twoErrors = { mounts: [], fail: true };
rig.records = [record(1)];
const {
  host, app, mount, button, go,
} = await mountShellPage(loader, '/dev/c/_/two-errors');
const said = (id = 'two-errors') => rig.posts.filter(([hook]) => hook === id).map(([, st]) => st);
const errors = (id = 'two-errors') => rig.errors.filter(([hook]) => hook === id).map(([, words]) => words);
const status = (id = 'two-errors') => loader.hooksState.statuses[id];
const mounts = () => globalThis.__twoErrors.mounts;
/** A snapshot as the watch delivers one, without the rig's dev-api having it. */
const deliver = (records) => rig.watchers['/me/hooks']({ hooks: records });
let stop = () => undefined;

after(() => {
  stop();
  try {
    app.unmount();
  } catch {
    // Already unmounted.
  }
});

test('a mount that fails twice is told once, with its first error', async() => {
  stop = loader.startHooksLoader({ owner: 'person-a' });
  mount();
  await pass(1500);
  assert.deepEqual(mounts(), [1], 'mounted once');
  assert.deepEqual(errors(), ['N2 fails on purpose', 'boom is not defined'], 'and it failed twice');
  assert.deepEqual(said(), [{ state: 'runtime-error', version: 1, error: 'N2 fails on purpose' }]);
  assert.equal(status().runtimeError, 'N2 fails on purpose');
  assert.deepEqual(button(), { pulse: true, failing: '1 hook failing' });
});

test('once seen, it stays seen through pushes, a reopen and trips to My Work and back, and is not told again', async() => {
  loader.markHookFailuresSeen(); // the menu or the drawer opened
  for (let i = 0; i < 3; i++) {
    rig.push();
    await pass(300);
  }
  assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, 'after pushes');
  for (let trip = 1; trip <= 3; trip++) {
    await go('/dev/c/_/my-work');
    assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, `on My Work, trip ${ trip }`);
    await go('/dev/c/_/two-errors');
    await pass(100);
    assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, `back on the page, trip ${ trip }`);
    if (trip === 1) {
      loader.markHookFailuresSeen(); // and opened again
    }
  }
  assert.deepEqual(mounts(), [1, 1, 1, 1], 'drawn again on each return');
  assert.equal(errors().length, 8, 'failing twice each time');
  assert.equal(said().length, 1, 'told once');
  assert.equal(status().runtimeError, 'N2 fails on purpose', 'with its first words');
});

test('a new version is news: told, and unseen', async() => {
  rig.records = [record(2)];
  rig.push();
  await pass(500);
  assert.equal(mounts().at(-1), 2);
  assert.deepEqual(said(), [
    { state: 'runtime-error', version: 1, error: 'N2 fails on purpose' },
    { state: 'runtime-error', version: 2, error: 'N2 fails on purpose' },
  ]);
  assert.deepEqual(button(), { pulse: true, failing: '1 hook failing' });
  loader.markHookFailuresSeen();
});

test('a version that fails another way, as a module it imports changes, is still the failure the person saw', async() => {
  const uses = { id: 'uses-shared', kind: 'page', title: 'Uses shared', path: 'uses-shared', enabled: true, version: 1, updatedAt: at(3), source: "<template><div>{{ answer }}</div></template>\n<script>\nimport { answer } from './shared';\n\nexport default {\n  setup() {\n    if (!answer) {\n      throw new Error('No answer');\n    }\n\n    return { answer };\n  },\n};\n</script>" };
  const shared = (version, source) => ({
    id: 'shared', kind: 'module', title: 'Shared', enabled: true, version, updatedAt: at(3 + version), source,
  });

  rig.records = [record(2), uses];
  rig.push();
  await pass(300);
  assert.deepEqual([status('uses-shared').state, status('uses-shared').error], ['failed', 'Module hook "./shared" was not found']);
  assert.equal(said('uses-shared').length, 1);
  loader.markHookFailuresSeen();

  rig.records = [record(2), uses, shared(1, "throw new Error('Shared broke');")];
  rig.push();
  await pass(300);
  assert.deepEqual([status('uses-shared').state, status('uses-shared').error, status('uses-shared').seenFailure], ['failed', 'Shared broke', true], 'failing another way: still seen');
  assert.equal(said('uses-shared').length, 1, 'and not told again');

  rig.records = [record(2), uses, shared(2, 'export const answer = 0;')];
  rig.push();
  await pass(300);
  await go('/dev/c/_/uses-shared');
  await pass(100);
  assert.deepEqual([status('uses-shared').state, status('uses-shared').runtimeError, status('uses-shared').seenFailure], ['runtime-error', 'No answer', true], 'compiling, then failing in setup: the same version, still seen');
  assert.deepEqual(button(), { pulse: false, failing: '2 hooks failing' });
  assert.deepEqual(said('uses-shared').map((st) => st.state), ['failed', 'runtime-error'], 'told that it now fails when drawn');

  rig.records = [record(2), { ...uses, version: 2, updatedAt: at(6), source: '<script setup>\nconst x = 1;\n</script>' }, shared(2, 'export const answer = 0;')];
  rig.push();
  await pass(300);
  assert.deepEqual([status('uses-shared').state, status('uses-shared').version, status('uses-shared').seenFailure], ['failed', 2, false], 'its next version not compiling is news');
  assert.deepEqual(button(), { pulse: true, failing: '2 hooks failing' });
  loader.markHookFailuresSeen();

  await go('/dev/c/_/two-errors');
  rig.records = [record(2)];
  rig.push();
  await pass(300);
});

test('a snapshot older than one already applied changes nothing: an earlier version, or the same one saved earlier', async() => {
  rig.records = [record(3)];
  rig.push();
  await pass(300);
  rig.records = [record(4)];
  rig.push();
  await pass(300);
  assert.equal(mounts().at(-1), 4);
  const before = () => [mounts().length, rig.posts.length, rig.compiles.length, loader.hooksState.versionBump, loader.hooksState.hooks[0].version, status().version];
  const was = before();

  deliver([record(3)]); // the poll that began before v4 was saved
  await pass(300);
  assert.deepEqual(before(), was, 'v3 after v4: not drawn, not told, not even listed');

  rig.records = [record(4, 6, { enabled: false })];
  rig.push();
  await pass(200);
  assert.equal(host.textContent, 'a stock page', 'turned off');
  deliver([record(4, 5)]); // on, as it was before it was turned off
  await pass(200);
  assert.deepEqual([host.textContent, loader.hooksState.hooks[0].enabled], ['a stock page', false], 'an enable since undone is not drawn again');
  const told = rig.posts.length;

  rig.records = [record(4, 7)];
  rig.push();
  await pass(300);
  assert.equal(mounts().at(-1), 4, 'turned on again later: drawn');
  assert.equal(rig.posts.length, told, 'and its version\'s failure was told already');

  rig.records = [record(1, 8)]; // deleted and made again: version 1, saved later
  rig.push();
  await pass(300);
  assert.equal(mounts().at(-1), 1, 'a hook made again is newer, though its version is lower');
  assert.deepEqual([said().at(-1), button().pulse], [{ state: 'runtime-error', version: 1, error: 'N2 fails on purpose' }, true], 'and its failure is news');
});

test('a snapshot that finishes after a later one was drawn is not drawn', async() => {
  // A list without a page's source makes the tab fetch it: the older snapshot is still fetching when the newer comes.
  rig.details = { 'two-errors': { source: page(2) } };
  rig.slow = 200;
  const older = loader.applyHooksSnapshot([{ ...record(2, 9), source: '' }], { isLiveUpdate: true });

  rig.slow = 0;
  await loader.applyHooksSnapshot([record(3, 10)], { isLiveUpdate: true });
  await pass(50);
  assert.equal(mounts().at(-1), 3);
  const told = rig.posts.length;

  await older;
  await pass(100);
  assert.deepEqual([mounts().at(-1), loader.hooksState.hooks[0].version, rig.posts.length], [3, 3, told], 'v2 came last and is not drawn');
});

test('hooks turned off in the tab while a snapshot waits stay off', async() => {
  rig.details = { 'two-errors': { source: page(4) } };
  rig.slow = 200;
  const mounted = mounts().length;
  const older = loader.applyHooksSnapshot([{ ...record(4, 11), source: '' }], { isLiveUpdate: true });

  rig.slow = 0;
  await loader.toggleHooksInTab(false);
  await older;
  await pass(100);
  assert.deepEqual([host.textContent, mounts().length], ['a stock page', mounted], 'the snapshot that waited does not draw the page back');

  await loader.toggleHooksInTab(true);
  await pass(300);
  assert.equal(mounts().at(-1), 4, 'on again: drawn');
  loader.markHookFailuresSeen();
  assert.equal(button().pulse, false);
});

test('another person starts from nothing: their hook is drawn and its failure is news, at versions the last person had', async() => {
  stop();
  rig.records = [record(4, 0)]; // theirs: the same id and version, saved before the last person's
  stop = loader.startHooksLoader({ owner: 'person-b' });
  await pass(500);
  assert.deepEqual([mounts().at(-1), loader.hooksState.hooks[0].updatedAt], [4, at(0)], 'drawn');
  assert.deepEqual(button(), { pulse: true, failing: '1 hook failing' }, 'unseen: the last person saw theirs');
});

test('a failure dev-api refused to keep is told on the next snapshot, and then not again', async() => {
  const toldOfFive = () => said().filter((st) => st.version === 5).length;

  rig.refuse = 1;
  rig.records = [record(5, 12)];
  rig.push();
  await pass(300);
  assert.equal(toldOfFive(), 1, 'tried, and refused: dev-api kept nothing and published nothing');
  for (let i = 0; i < 3; i++) {
    rig.push();
    await pass(200);
  }
  assert.equal(toldOfFive(), 2, 'told on the next snapshot, though the page is not mounted again, and then not again');
  assert.equal(rig.statusOf['two-errors'].state, 'runtime-error');
});
