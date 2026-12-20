// A page hook that throws is mounted once, said once, and seen once (10031's surprise 17). It used to loop: the throw
// wrote a status, the status POST made dev-api publish /me/hooks, the tab's watch applied the snapshot again, the
// snapshot compiled the page into a new component and wrote its status back to ok, and DevShell mounted the new
// component, which threw again. About 1,680 POSTs in 25 s on the verifier's tab, and since each pass wrote the status
// afresh, "seen" never held: about 2 s after the drawer opened, the ☰ named and pulsed the failure again. Off the page
// nothing pulsed at all, because the last pass had left it ok. The loader and its runtime are the real ones
// (hooks-loader-rig.mjs), dev-api publishes after a status as it does, and the page is DevShell's own pageOverride on a
// route that moves client-side.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { makeLoaderRig, pass, PKG } from './hooks-loader-rig.mjs';
import { hooksSwitchView } from '../hooks/ui-state.mjs';
import { resolvePageOverride } from '../hooks/page-lookup.mjs';

const Vue = await import('vue');
const { h, createApp, reactive, nextTick } = Vue;
const shell = fs.readFileSync(path.join(PKG, 'pages/DevShell.vue'), 'utf8');

/** One of DevShell's computeds, with `names` given to it. */
function member(head, names = {}) {
  const at = shell.indexOf(`\n    ${ head }`, shell.indexOf('  computed: {'));

  assert.ok(at >= 0, `DevShell has ${ head }`);
  const body = shell.slice(at + 5, shell.indexOf('\n    },', at) + 6);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(names), `return function ${ body }`)(...Object.values(names));
}

// The page throws in setup, with the words the test sets, and counts each time it is mounted.
const PAGE = `<template><div>never drawn</div></template>
<script>
export default {
  setup() {
    globalThis.__hookPage.mounts++;
    throw new Error(globalThis.__hookPage.word);
  },
};
</script>`;

const { rig, loader } = await makeLoaderRig();

globalThis.__hookPage = { mounts: 0, word: 'The page broke' };
rig.records = [{ id: 'my-page', kind: 'page', title: 'My page', path: 'my-page', enabled: true, version: 1, source: PAGE }];

// DevShell's page: its own pageOverride and activePageHook, drawn as its template draws them (no key on the component).
const route = reactive({ path: '/dev/c/_/my-page' });
const Host = {
  data: () => ({ hooksState: loader.hooksState }),
  computed: {
    activePageHook: member('activePageHook() {', { resolveActivePageHook: loader.resolveActivePageHook }),
    pageOverride:   member('pageOverride() {', { resolvePageOverride }),
  },
  render() {
    return this.pageOverride && this.pageOverride.component ? h(this.pageOverride.component, this.pageOverride.props || {}) : h('main', 'a stock page');
  },
};
const host = document.createElement('div');

document.body.appendChild(host);
const app = createApp(Host);

app.config.globalProperties.$route = route;
app.config.errorHandler = () => undefined; // as the shell's: an error a boundary let through is not this test's

/** What the Workbench menu button would do now: whether it pulses for a hook, and what it says. */
const button = () => {
  const row = hooksSwitchView(loader.hooksState, null, { admin: true });

  return { pulse: Boolean(row?.pulse), failing: row?.failing?.label || '' };
};
const go = async(to) => {
  route.path = to;
  await nextTick();
  await pass(20);
};

test('DevShell draws the override as the component itself, so the same component is never mounted twice', () => {
  assert.match(shell, /<component\n\s+:is="pageOverride\.component"\n\s+v-else-if="pageOverride && pageOverride\.component"\n\s+v-bind="pageOverride\.props \|\| \{\}"\n\s+\/>/);
});

let stop = () => undefined;

// A run that fails part way must not leave the fake hub pushing: the process would never end.
after(() => {
  stop();
  try {
    app.unmount();
  } catch {
    // Already unmounted by the last test.
  }
});

test('a page hook that throws is mounted once and reported once, however long the tab stays on it', async() => {
  stop = loader.startHooksLoader({ owner: 'person-a' });
  app.mount(host);
  await pass(2000);
  assert.equal(globalThis.__hookPage.mounts, 1, 'mounted once');
  assert.deepEqual(rig.posts, [['my-page', { state: 'runtime-error', version: 1, error: 'The page broke' }]], 'one POST, of the failure');
  assert.equal(loader.hooksState.statuses['my-page'].state, 'runtime-error');
  // Pushes with nothing new (another tab's POST, the 5 s poll) do not mount it again or say it again.
  for (let i = 0; i < 5; i++) {
    rig.push();
    await pass(10);
  }
  assert.deepEqual([globalThis.__hookPage.mounts, rig.posts.length], [1, 1]);
  assert.deepEqual(rig.compiles, ['my-page'], 'compiled once: a snapshot that changes nothing keeps the component');
  assert.deepEqual(button(), { pulse: true, failing: '1 hook failing' }, 'unseen: the button pulses for it');
});

test('seen stays seen across pushes, a reopen of the menu and a return to the page, until the error or the version changes', async() => {
  loader.markHookFailuresSeen(); // the menu or the drawer opened
  assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' });
  const pushes = [];

  for (let i = 0; i < 5; i++) {
    pushes.push(loader.hooksState.versionBump);
    rig.push();
    await pass(440); // to past the 2.1 s at which the verifier saw it pulse again
  }
  assert.ok(new Set([...pushes, loader.hooksState.versionBump]).size > 1, 'the pushes were applied');
  assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, 'still seen after pushes');

  await go('/dev/c/_/my-work');
  assert.equal(host.textContent, 'a stock page');
  assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, 'off the page, still failing and still seen');
  await go('/dev/c/_/my-page');
  assert.equal(globalThis.__hookPage.mounts, 2, 'back on the page, it is drawn again');
  assert.deepEqual([rig.posts.length, button()], [1, { pulse: false, failing: '1 hook failing' }], 'the same failure: not said again, still seen');

  await go('/dev/c/_/my-work');
  globalThis.__hookPage.word = 'The page broke another way';
  await go('/dev/c/_/my-page');
  assert.deepEqual([rig.posts.length, rig.posts.at(-1)[1].error, button().pulse], [2, 'The page broke another way', true], 'a new error is new: said, and unseen');
  loader.markHookFailuresSeen();

  rig.records = [{ ...rig.records[0], version: 2 }];
  rig.push();
  await pass(500);
  assert.equal(globalThis.__hookPage.mounts, 4, 'a new version is mounted, once');
  assert.deepEqual([rig.posts.length, rig.posts.at(-1)[1].version, button().pulse], [3, 2, true], 'and its failure is new');
});

test('off the page, a failure not seen yet pulses, from the moment it happened', async() => {
  loader.markHookFailuresSeen();
  globalThis.__hookPage.word = 'Broke on its third version';
  rig.records = [{ ...rig.records[0], version: 3 }];
  rig.push();
  await pass(300);
  await go('/dev/c/_/my-work'); // client-side, before the menu or drawer is opened
  for (let i = 0; i < 3; i++) {
    rig.push();
    await pass(10);
  }
  assert.deepEqual(button(), { pulse: true, failing: '1 hook failing' });
  assert.equal(rig.posts.length, 4);
});

test('a page that does not compile is said once and, once seen, stays seen through the snapshots its POST causes', async() => {
  rig.records = [...rig.records, { id: 'bad-page', kind: 'page', title: 'Bad page', path: 'bad-page', enabled: true, version: 1, source: '<script setup>\nconst x = 1;\n</script>' }];
  rig.push();
  await pass(1000);
  const said = rig.posts.filter(([id]) => id === 'bad-page');

  assert.equal(said.length, 1, 'said once, though every POST publishes /me/hooks again');
  assert.equal(said[0][1].state, 'failed');
  assert.deepEqual(button(), { pulse: true, failing: '2 hooks failing' });
  loader.markHookFailuresSeen();
  for (let i = 0; i < 3; i++) {
    rig.push();
    await pass(20);
  }
  assert.deepEqual(button(), { pulse: false, failing: '2 hooks failing' }, 'compiling it again, and failing the same way, keeps it seen');

  // A POST that fails was not said: the next snapshot says it.
  rig.refuse = 1;
  rig.records = [...rig.records, { id: 'odd-page', kind: 'page', title: 'Odd page', path: 'odd-page', enabled: true, version: 1, source: '<script setup>\n</script>' }];
  rig.push();
  await pass(100);
  assert.equal(rig.posts.filter(([id]) => id === 'odd-page').length, 1, 'tried, and refused');
  rig.push();
  await pass(300);
  assert.equal(rig.posts.filter(([id]) => id === 'odd-page').length, 2, 'said on the next snapshot, and then not again');
  rig.records = rig.records.filter((r) => r.id !== 'odd-page');
  rig.push();
  await pass(50);
});

test('a page is compiled again when its source, a module or the person changes, and only then', async() => {
  const compiled = () => rig.compiles.filter((id) => id === 'my-page').length;
  const before = compiled();

  rig.records = rig.records.map((r) => (r.id === 'my-page' ? { ...r, source: r.source.replace('never drawn', 'never drawn, still') } : r));
  rig.push();
  await pass(100);
  assert.equal(compiled(), before + 1, 'the same version with other words');
  rig.records = [...rig.records, { id: 'shared', kind: 'module', title: 'Shared', enabled: true, version: 1, source: 'export const answer = 1;' }];
  rig.push();
  await pass(100);
  assert.equal(compiled(), before + 2, 'a module it may import');
  rig.push();
  await pass(100);
  assert.equal(compiled(), before + 2, 'and nothing else');

  // A version that works is not failing, though the version before it was.
  rig.records = rig.records.map((r) => (r.id === 'my-page' ? { ...r, version: 4, source: '<template><div>Fixed</div></template>' } : r));
  rig.push();
  await go('/dev/c/_/my-page');
  assert.equal(host.textContent, 'Fixed');
  assert.deepEqual(button(), { pulse: false, failing: '1 hook failing' }, 'only the page that does not compile');
  await go('/dev/c/_/my-work');

  // Another person signs in: nothing of the last one's compiled or said is kept.
  const posts = rig.posts.length;

  stop();
  stop = loader.startHooksLoader({ owner: 'person-b' });
  await pass(300);
  assert.equal(compiled(), before + 4, 'compiled for them');
  assert.ok(rig.posts.length > posts, 'their failure is said to dev-api, though it reads as the last person\'s did');
});
