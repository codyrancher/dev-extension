// Live dev Phase 3b: the pill's offer that never drew in the real dashboard, and live dev in the Dev menu
// (agents/docs/live-dev/plan.md, "Phase 3b, as built").
//
// What is checked here, in node (the Chrome rig, scripts/livedev-p2-rig.sh, runs the real bundles):
//   - the trap, in a stand-in store with the shell's reactivity at its worst (tests/shell-store.mjs): the
//     function-valued `management/schemaFor` throws before loadManagement, and a watcher through it never runs again
//     when the schemas arrive; the feed's follow asks once `state.managementReady` is true, and no `store.watch` in the
//     page's live code reads the schemas;
//   - the Dev menu's Live section: its states (live-menu.mjs) for nobody but an admin, with the build starting,
//     building, failed, serving, moving and in a live tab; and the component itself (LiveMenu.vue's script, run over
//     the real channel.ts, live-feed.ts and live-menu.mjs): it follows /live while the feed alone makes the UIPlugin,
//     once, and it moves a tab with Switch, Open live tab, Back to stable and Reload;
//   - the browser's two traps: no host function kept as a property, and `window[id]` named access never taken for
//     the live library having run.
//
// The build became always on (2026-11-16): dev-api keeps it running on lte-live, so the section's Start, Stop and New
// experiment went, and with them the experiments it listed; and the pill's offer to go live, whose trap this phase
// fixed, went with the pill (a live tab's "Live" badge is drawn by the gate alone; tests/live-always.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LIVE_LIBRARY, LIVE_TOOL_KIND } from '../live-tool.mjs';
import { liveMenuView, liveTabOf } from '../live-menu.mjs';
import { livePluginBody } from '../live-plugin.mjs';
import { buildStockMenuEntries } from '../hooks/nav-surface.mjs';
import { shellStore, ADMIN_SCHEMAS } from './shell-store.mjs';
import { page, chromeTimers } from './live-page.mjs';
import { pageFiles } from './page-write-sites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const PKG_JSON = JSON.parse(read('package.json'));
const WS = 'lte-live';
const NS = `dev-${ WS }-extension-live`;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const scriptOf = (vue) => /<script>\n([\s\S]*?)<\/script>/.exec(vue)[1];

// ── The page's live code, run over stubs of its roads ───────────────────────────────────────────────

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p3b-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
for (const file of ['live-tool.mjs', 'live-plugin.mjs', 'dev-settings.mjs', 'live-feed.mjs', 'live-menu.mjs', 'release-pin.mjs', 'live-release.mjs', 'live-reload.mjs']) {
  fs.copyFileSync(path.join(PKG, file), path.join(scratch, file));
}
fs.writeFileSync(path.join(scratch, 'channel.mjs'), stripTypeScriptTypes(read('channel.ts')));
// Live reload (2026-11-17), run for real: the feed hands it every push, and tests/live-reload.test.mjs holds what it does.
fs.writeFileSync(path.join(scratch, 'live-reload.ts.mjs'), stripTypeScriptTypes(read('live-reload.ts')).replace('from \'./channel\';', 'from \'./channel.mjs\';'));

/** Replace each `from '<path>';` named in `map` with its stand-in, in code that is otherwise the page's own. */
function rewire(code, map) {
  return Object.entries(map).reduce((text, [from, to]) => text.replace(new RegExp(`from '${ from.replace(/[./@]/g, (c) => `\\${ c }`) }';`, 'g'), `from '${ to }';`), code);
}

const STUBS = {
  'stub-admin.mjs':     'export function isAdminUser(getters) { const s = getters[\'management/schemaFor\']; return [\'management.cattle.io.setting\'].every((t) => ((s(t) || {}).resourceMethods || []).includes(\'PUT\')); }',
  'stub-events.mjs':    'export function watch(path, fn, opts) { const w = { path, fn, opts, on: true }; globalThis.__3b.watches.push(w); return () => { w.on = false; }; }',
  'stub-dashboard.mjs': 'export function dashboardStore() { return globalThis.__3b.store; }',
  // Phase 5c: the feed hands each /live push to the install hand-off, run for real in tests/livedev-phase5c.test.mjs.
  // and the Live section's pin line and Clear (always on: the Ship view's, until the Live tab went).
  'stub-release-install.mjs': 'export function releaseHandOff() {} export async function readReleaseRecord() { return { configMap: null, record: null, pin: \'\', reason: \'\', at: \'\' }; } export async function clearReleasePin() { return \'\'; }',
  'stub-constants.mjs': 'export const DEFAULT_LEASE_MINUTES = 90; export const DEV_PRODUCT = \'dev\'; export const BLANK_CLUSTER = \'_\'; export const WORKSPACE_ROUTE = \'dev-c-cluster-workspaces-workspace\';',
  'stub-ui.mjs':        'export const Box = {}; export const Divider = {}; export const Row = {}; export const Stack = {}; export const UiButton = {}; export const UiDot = {}; export const UiIcon = {}; export const UiLink = {}; export const UiMenuItem = {}; export const UiText = {};',
  // Phase 5a: the release pin as api.ts's one read a load answers it, null (nothing drawn) unless a test sets one.
  // The cluster's settings as a page holds them before the first read: every key unset, the menu shown as before.
  'stub-settings.mjs':  'export const settingsSource = { read: false, version: 0, settings: {} };',
  'stub-api.mjs':       'export const OUR_VERSION = \'0.3.809\'; export function releasePin() { return Promise.resolve(globalThis.__3b.pin || null); }',
  // api.ts's two the feed uses, around a devFetch that records what goes on the wire.
  'api-real.mjs':       [
    'export function clusterBase(c) { return \'/k8s/clusters/\' + c; }',
    'export async function devFetch(url, init) { globalThis.__3b.fetched.push({ url, init }); const a = globalThis.__3b.answer; if (a && a.status) { throw Object.assign(new Error(\'HTTP \' + a.status), { status: a.status }); } return {}; }',
  ].join('\n'),
};

Object.entries(STUBS).forEach(([file, code]) => fs.writeFileSync(path.join(scratch, file), code));
fs.writeFileSync(path.join(scratch, 'feed.ts.mjs'), rewire(stripTypeScriptTypes(read('live-feed.ts')), {
  '@shell/store/type-map': './stub-admin.mjs', './channel': './channel.mjs', './events': './stub-events.mjs', './api': './api-real.mjs', './dashboard-app': './stub-dashboard.mjs', './release-install': './stub-release-install.mjs', './live-reload': './live-reload.ts.mjs',
}));
fs.writeFileSync(path.join(scratch, 'menu.vue.mjs'), rewire(scriptOf(read('components/LiveMenu.vue')), {
  '@shell/store/type-map': './stub-admin.mjs', '../events': './stub-events.mjs', '../api': './stub-api.mjs', '../channel': './channel.mjs', '../live-menu.mjs': './live-menu.mjs', '../live-feed.mjs': './live-feed.mjs', '../config/constants': './stub-constants.mjs', '../live-release.mjs': './live-release.mjs', '../release-install': './stub-release-install.mjs', '../ui': './stub-ui.mjs', '../settings-source': './stub-settings.mjs',
}));

let copies = 0;

/** A fresh copy of the gate, the feed and the menu for one page, built for `channel` (fixed when a bundle is compiled). */
async function bundleFor(channel) {
  const dir = path.join(scratch, `copy-${ ++copies }`);

  fs.mkdirSync(dir);
  for (const file of fs.readdirSync(scratch).filter((f) => f.endsWith('.mjs'))) {
    fs.copyFileSync(path.join(scratch, file), path.join(dir, file));
  }
  const before = process.env.DEV_CHANNEL;

  process.env.DEV_CHANNEL = channel;
  try {
    const gate = await import(pathToFileURL(path.join(dir, 'channel.mjs')).href);
    const feed = await import(pathToFileURL(path.join(dir, 'feed.ts.mjs')).href);
    const menu = (await import(pathToFileURL(path.join(dir, 'menu.vue.mjs')).href)).default;

    return { gate, feed, menu };
  } finally {
    if (before === undefined) {
      delete process.env.DEV_CHANNEL;
    } else {
      process.env.DEV_CHANNEL = before;
    }
  }
}

/** Put a page in place: the globals, Chrome's timers, `require` for package.json, and the stubs' record. */
function onPage(p, store) {
  const timers = chromeTimers(p.log);

  globalThis.window = p.window;
  globalThis.document = p.document;
  globalThis.require = (what) => {
    assert.equal(what, './package.json');

    return PKG_JSON;
  };
  globalThis.__3b = {
    watches: [], fetched: [], store, answer: null,
  };

  return {
    stubs: globalThis.__3b,
    done() {
      timers.restore();
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.require;
      delete globalThis.__3b;
    },
  };
}

/**
 * LiveMenu.vue's script as Vue would run it, as much as this needs: its data, its computed values read live, its
 * methods bound, `admin`'s immediate watch, and `$store` and `$emit`.
 */
function mountMenu(options, store) {
  const vm = { emitted: [] };

  Object.assign(vm, options.data.call(vm));
  for (const [name, get] of Object.entries(options.computed)) {
    Object.defineProperty(vm, name, { get: () => get.call(vm) });
  }
  for (const [name, fn] of Object.entries(options.methods)) {
    vm[name] = fn.bind(vm);
  }
  Object.assign(vm, {
    $store: store, $emit: (...args) => vm.emitted.push(args),
  });
  options.watch.admin.handler.call(vm, vm.admin);

  return vm;
}

/** A /live record: held by `ws`, serving `serving`, newest `build` in `state`; the plugin as dev-api read it. */
function record({
  ws = WS, serving = 1, build = serving, state = 'ok', plugin = 'present', removing = false, errors = [], why = '',
} = {}) {
  return {
    kind:  'extension-live',
    state,
    limit: 1,
    bound: {
      workspace: ws, namespace: `dev-${ ws }-extension-live`, since: '', expires: new Date(Date.now() + 80 * 60_000).toISOString(), removing,
    },
    tool:  { namespace: `dev-${ ws }-extension-live`, entry: `/k8s/clusters/local/api/v1/namespaces/dev-${ ws }-extension-live/services/http:dev-${ ws }-extension-live:80/proxy/entry.js` },
    build: {
      state, build, current: serving, serving, errors, why,
    },
    plugin,
  };
}
const OFF = {
  kind: 'extension-live', state: 'off', limit: 1, bound: null, tool: null, build: null, plugin: 'absent',
};
// ── 1. The trap, and the signal the fix watches ─────────────────────────────────────────────────

test('the shell\'s store as modelled: a watcher through schemaFor never runs again, one on managementReady does', () => {
  const shell = shellStore({ admin: false });
  const { store } = shell;
  const heard = { schemas: [], ready: [] };
  // 0.3.806's offerLive and whenAdmin, as they read: is the person an admin, through the function-valued getter (the
  // offer went with the pill when the build became always on; the feed's whenAdmin is the one that asks now).
  const adminThroughSchemaFor = (getters) => {
    try {
      return ADMIN_SCHEMAS.every((type) => (getters['management/schemaFor'](type)?.resourceMethods || []).includes('PUT'));
    } catch (e) {
      return false;
    }
  };

  assert.throws(() => store.getters['management/schemaFor']('management.cattle.io.setting'), /Schemas aren't loaded yet/, 'before loadManagement it throws, as the shell\'s does');
  store.watch((_state, getters) => adminThroughSchemaFor(getters), (now) => heard.schemas.push(now));
  store.watch((state) => !!state.managementReady, (now) => heard.ready.push(now));
  shell.loadManagement(true);
  assert.equal(adminThroughSchemaFor(store.getters), true, 'the person is an admin now, read once');
  assert.deepEqual(heard, { schemas: [], ready: [true] }, 'only the watcher of managementReady ran');
});

test('no offer any more: a stable tab on a page the live plugin is on draws nothing, admin or not, and leaves nothing watching', async() => {
  for (const [shell, admin, why] of [
    [shellStore({ admin: false }), true, 'an admin, once the schemas load'],
    [shellStore({ admin: false }), false, 'not an admin'],
    [shellStore({ admin: true }), true, 'loaded already: a second loadPlugins after a local login'],
  ]) {
    const p = page({ url: '/dashboard/c/local/dev/my-work' });
    const tab = onPage(p, shell.store);

    try {
      const { gate } = await bundleFor('stable');

      p.addScript(LIVE_LIBRARY);
      p.window.__devLiveConfig = { build: 3 };
      assert.equal(gate.stableMayStart({ store: shell.store, app: {} }), true, `${ why }: stable starts`);
      shell.loadManagement(admin);
      assert.equal(p.pill(), null, `${ why }: no badge and no offer in a stable tab`);
      assert.equal(shell.watching(), 0, `${ why }: the gate watches nothing`);
    } finally {
      tab.done();
    }
  }
});

test('the feed: an admin\'s stable tab follows /live once the store is ready, and a non-admin\'s never', async() => {
  for (const admin of [true, false]) {
    const p = page();
    const shell = shellStore({ admin: false });
    const tab = onPage(p, shell.store);

    try {
      const { feed } = await bundleFor('stable');

      feed.startLiveFeed();
      assert.equal(tab.stubs.watches.length, 0, 'nothing before the schemas');
      shell.loadManagement(admin);
      assert.deepEqual(tab.stubs.watches.map((w) => w.path), admin ? ['/live'] : [], admin ? 'an admin\'s tab follows the slot' : 'decision 5');
    } finally {
      tab.done();
    }
  }
});

test('no store.watch in the page\'s live code reads the schemas: each watches a reactive value', () => {
  for (const file of ['channel.ts', 'live-feed.ts', 'components/LiveMenu.vue', 'live-menu.mjs']) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

    for (const m of code.matchAll(/store\.watch\(([^\n]*)/g)) {
      assert.doesNotMatch(m[1].split(/,\s*\(/)[0], /schemaFor|isAdminUser|adminNow|\badmin\(/, `${ file }: ${ m[0].trim() }`);
    }
  }
  assert.match(read('channel.ts'), /store\.watch\(\(state: Any\) => !!state\?\.managementReady,/, 'the signal: the shell\'s state.managementReady');
  assert.match(read('live-feed.ts'), /whenManagementReady\(store, \(\) => \{\n\s+if \(admin\(store\.getters\)\)/);
});

// ── 2. The Dev menu's Live section: its states ──────────────────────────────────────────────────

test('the section\'s states: nobody but an admin; the build starting, building, failed, serving, moving', () => {
  const stable = { active: 'stable', build: 0 };
  const view = (record, extra = {}) => liveMenuView({
    admin: true, tab: stable, record, ...extra,
  });
  const brief = (v) => ({
    kind: v.kind, tone: v.tone, title: v.title, detail: v.detail, actions: v.actions,
  });
  const starting = {
    kind: 'starting', tone: 'busy', title: 'Live dev', detail: 'dev-api is starting the live build', actions: [],
  };

  assert.equal(liveMenuView({ admin: false, tab: stable, record: record() }).show, false, 'a non-admin sees nothing new');
  assert.equal(liveMenuView({ admin: false, tab: { active: 'live', build: 4 }, record: record() }).show, false, 'not even in a live tab');
  assert.deepEqual(brief(view(undefined)), {
    kind: 'reading', tone: 'off', title: 'Live dev', detail: 'reading the live build', actions: [],
  });
  // Nothing holds the slot, or it is moving: dev-api brings it up on lte-live whatever any page does, and nothing is pressed.
  assert.deepEqual(brief(view(OFF)), starting);
  assert.deepEqual(brief(view(record({ serving: 3, removing: true }))), starting);
  assert.deepEqual(brief(view(record({ serving: 0, build: 0, state: 'starting' }))), {
    kind: 'starting', tone: 'busy', title: `Live · ${ WS }`, detail: 'starting', actions: ['workspace'],
  });
  assert.equal(view(record({
    serving: 0, build: 0, state: 'waiting', why: 'yarn install has not finished in the checkout',
  })).detail, 'waiting: yarn install has not finished in the checkout');
  assert.deepEqual(brief(view(record({ serving: 0, build: 1, state: 'building' }))), {
    kind: 'building', tone: 'busy', title: `Live · ${ WS }`, detail: 'building #1', actions: ['workspace'],
  });
  assert.deepEqual(brief(view(record({
    serving: 0, build: 1, state: 'failed', errors: [{ file: 'pkg/dev-extension/index.ts', message: 'Unexpected token (3:28)\n  at line 3' }],
  }))), {
    kind: 'failed', tone: 'failed', title: `Live · ${ WS }`, detail: '#1 failed: pkg/dev-extension/index.ts: Unexpected token (3:28)', actions: ['workspace'],
  });
  // Served: Live #n · the workspace, and the tab's moves.
  assert.deepEqual(brief(view(record({ serving: 3 }))), {
    kind: 'serving', tone: 'live', title: `Live #3 · ${ WS }`, detail: 'ok #3', actions: ['switch', 'open', 'workspace'],
  });
  assert.deepEqual(brief(view(record({ serving: 3, plugin: 'absent' }))), {
    kind: 'serving', tone: 'live', title: `Live #3 · ${ WS }`, detail: 'ok #3 · making the live UIPlugin', actions: ['workspace'],
  }, 'no switch until the UIPlugin is there: a reload would only fall back');
  assert.equal(view(record({ serving: 3, build: 4, state: 'building' })).detail, 'ok #3 · building #4');
  const broken = view(record({
    serving: 3, build: 4, state: 'failed', errors: [{ message: 'x'.repeat(400) }],
  }));

  assert.equal(broken.tone, 'failed');
  assert.ok(broken.detail.startsWith('ok #3 · #4 failed: xxx') && broken.detail.length < 200, 'the first error, cut short');
  assert.deepEqual(broken.actions, ['switch', 'open', 'workspace'], '#3 is still served');
});

test('the section in a live tab: Live #n and Back to stable; "#m ready · reload" when a newer build is served, never by itself', () => {
  const tab = { active: 'live', build: 7 };
  const brief = (r) => {
    const v = liveMenuView({ admin: true, tab, record: r });

    return {
      kind: v.kind, title: v.title, detail: v.detail, ready: v.ready, actions: v.actions,
    };
  };

  assert.deepEqual(brief(undefined), {
    kind: 'live-tab', title: 'Live #7', detail: '', ready: 0, actions: ['stable'],
  });
  assert.deepEqual(brief(record({ serving: 7 })), {
    kind: 'live-tab', title: 'Live #7', detail: '', ready: 0, actions: ['stable'],
  });
  assert.deepEqual(brief(record({ serving: 9 })), {
    kind: 'live-tab', title: 'Live #7', detail: '#9 ready', ready: 9, actions: ['reload', 'stable'],
  });
  assert.equal(brief(record({ serving: 7, build: 8, state: 'building' })).detail, '#8 building');
  assert.equal(brief(record({ serving: 7, build: 8, state: 'failed' })).detail, '#8 failed');
  assert.deepEqual(brief(OFF), {
    kind: 'live-tab', title: 'Live #7', detail: 'the live build is restarting', ready: 0, actions: ['stable'],
  });
  // Never the switching of a stable tab: that is not a live build's to do.
  for (const r of [OFF, record({ serving: 9 }), record({ serving: 0, state: 'building' })]) {
    assert.ok(liveMenuView({ admin: true, tab, record: r }).actions.every((a) => a === 'stable' || a === 'reload'));
  }
});

// The experiments and New experiment's request went when the build became always on (2026-11-16): it runs on lte-live
// alone, and nothing here makes a workspace.

// ── 3. The component: it follows the build, the feed makes the UIPlugin, and the tab's moves ─────

test('the section follows /live, and the feed alone makes the UIPlugin, once, when the always-on build first serves', async() => {
  const p = page();
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store);

  try {
    const { menu: options, feed } = await bundleFor('stable');
    const vm = mountMenu(options, shell.store);
    const [menuWatch] = tab.stubs.watches;

    assert.equal(menuWatch.path, '/live', 'the section follows /live');
    // Phase 5c's pin read and the owner's Clear (the Ship view's until the Live tab went) are the only others.
    assert.deepEqual(Object.keys(options.methods).sort(), ['has', 'liveDotTone', 'openTab', 'readPin', 'reload', 'switchHere', 'toStable', 'unpin'], 'nothing to start, stop or make');
    menuWatch.fn(OFF);
    assert.equal(vm.view.kind, 'starting');
    // The feed follows the build in an admin's stable tab (live-feed.ts's followSlot): the UIPlugin is its to create.
    feed.startLiveFeed();
    const following = tab.stubs.watches.filter((w) => w !== menuWatch);

    assert.deepEqual(following.map((w) => w.path), ['/live']);
    for (const r of [OFF, record({ serving: 0, build: 0, state: 'starting' }), record({ serving: 0, build: 1, state: 'building' }), record({ serving: 1, plugin: 'absent' }), record({ serving: 1, plugin: 'absent' })]) {
      menuWatch.fn(r);
      following[0].fn(r);
      await settle();
    }
    const creates = tab.stubs.fetched.filter((f) => f.init?.method === 'POST');

    assert.equal(creates.length, 1, 'one UIPlugin creation');
    assert.equal(creates[0].url, '/k8s/clusters/local/v1/catalog.cattle.io.uiplugins');
    assert.deepEqual(JSON.parse(creates[0].init.body), livePluginBody({ namespace: NS, annotations: PKG_JSON.rancher.annotations }));
    assert.deepEqual([vm.view.kind, vm.view.detail], ['serving', 'ok #1 · making the live UIPlugin']);
    // Started again (main.ts runs it once a sign-in): still one follow and one creation.
    feed.startLiveFeed();
    assert.equal(tab.stubs.watches.filter((w) => w !== menuWatch).length, 1);
    following[0].fn(record({ serving: 1, plugin: 'absent' }));
    await settle();
    assert.equal(tab.stubs.fetched.filter((f) => f.init?.method === 'POST').length, 1);
    assert.equal(tab.stubs.fetched.length, 1, 'and nothing else written: no start, no lease');
  } finally {
    tab.done();
  }
});

test('the menu moves a tab through channel.ts: Switch is one reload into live with no parameter, Open live tab a new tab, Back to stable and Reload one reload each', async() => {
  const p = page({ url: '/dashboard/dev/c/_/my-work?a=1' });
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store);

  try {
    const { menu: options, gate } = await bundleFor('stable');

    gate.stableMayStart({ store: shell.store, app: {} });
    const vm = mountMenu(options, shell.store);

    tab.stubs.watches[0].fn(record({ serving: 2 }));
    assert.deepEqual(vm.view.actions, ['switch', 'open', 'workspace']);
    assert.deepEqual(vm.workspaceTo, { name: 'dev-c-cluster-workspaces-workspace', params: { product: 'dev', cluster: '_', workspace: WS } });
    vm.openTab();
    assert.deepEqual(p.log.opened, [{ to: '/dashboard/dev/c/_/my-work?a=1&dev-channel=live', target: '_blank', features: 'noopener' }]);
    assert.equal(p.stored.get('dev.channel'), undefined, 'this tab stays as it was');
    vm.switchHere();
    assert.equal(p.stored.get('dev.channel'), 'live');
    assert.equal(p.log.reloads, 1, 'one reload');
    assert.deepEqual(p.log.navigations, [], 'and no address with the parameter');
    assert.ok(p.stored.get('dev.channel.reload'), 'marked as the gate\'s own reload');
  } finally {
    tab.done();
  }

  // The tab after the reload: the live bundle has the page, and the live product's menu draws it.
  const q = page({ storage: { 'dev.channel': 'live' } });
  const shell2 = shellStore({ admin: true });
  const tab2 = onPage(q, shell2.store);

  try {
    const live = await bundleFor('live');

    q.window.__devLiveConfig = { build: 7 };
    assert.equal(live.gate.liveMayStart({ store: shell2.store, app: {} }), true);
    const vm = mountMenu(live.menu, shell2.store);

    assert.deepEqual(vm.tab, { active: 'live', build: 7 });
    tab2.stubs.watches[0].fn(record({ serving: 9 }));
    assert.deepEqual([vm.view.title, vm.view.detail, vm.view.actions], ['Live #7', '#9 ready', ['reload', 'stable']]);
    assert.equal(q.log.reloads, 0, 'decision 6: nothing reloads by itself');
    vm.reload();
    assert.equal(q.log.reloads, 1);
    vm.toStable();
    assert.equal(q.stored.get('dev.channel'), 'stable');
    assert.equal(q.log.reloads, 2, 'Back to stable: one reload');
    assert.equal(tab2.stubs.fetched.length, 0, 'a live tab\'s menu writes nothing');
  } finally {
    tab2.done();
  }
});

test('a non-admin\'s menu draws nothing and follows nothing; nor does anyone\'s before the store is ready', async() => {
  for (const [shell, why] of [[shellStore({ admin: false, ready: true }), 'not an admin'], [shellStore({ admin: false }), 'not loaded']]) {
    const p = page();
    const tab = onPage(p, shell.store);

    try {
      const { menu: options } = await bundleFor('stable');
      const vm = mountMenu(options, shell.store);

      assert.equal(vm.admin, false, why);
      assert.equal(vm.view.show, false, why);
      assert.equal(tab.stubs.watches.length, 0, `${ why }: no /live watch`);
    } finally {
      tab.done();
    }
  }
});

// ── 4. The browser's traps, and where it is drawn ───────────────────────────────────────────────

test('no browser host function is kept as a property or called off its object in the menu\'s code', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|fetch|queueMicrotask|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|getItem|setItem|removeItem|getElementById|createElement|open';
  const files = {
    'components/LiveMenu.vue': scriptOf(read('components/LiveMenu.vue')), 'live-menu.mjs': read('live-menu.mjs'), 'live-feed.ts': read('live-feed.ts'), 'channel.ts': read('channel.ts'),
  };

  for (const [file, text] of Object.entries(files)) {
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

    assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), `${ file } keeps a host function as a value`);
    assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, `${ file } calls a timer as a method`);
    for (const m of code.matchAll(/([\w.$]*\.)?\b(open|dispatchEvent)\(/g)) {
      assert.equal(m[1], 'window.', `${ file }: ${ m[2] } on the window`);
    }
  }
  // The tab's moves are channel.ts's, called bare from the menu's own methods.
  assert.match(files['components/LiveMenu.vue'], /switchHere\(\) \{\n\s+switchToLive\(\);/);
  assert.match(files['components/LiveMenu.vue'], /openTab\(\) \{\n\s+openLiveTab\(\);/);
});

test('window[id] named access: the menu reads the tab from __devChannel, and the gate takes the live global only with a default function', () => {
  const p = page({ storage: { 'dev.channel': 'live' } });

  p.addScript(LIVE_LIBRARY);
  assert.equal(typeof p.window[LIVE_LIBRARY], 'object', 'the stand-in answers the library\'s name with its script element, as Chrome does');
  assert.deepEqual(liveTabOf(p.window), { active: 'stable', build: 0 }, 'a script on the page is not a live tab');
  assert.deepEqual(liveTabOf({ get __devChannel() { throw new Error('refused'); } }), { active: 'stable', build: 0 });
  for (const file of ['components/LiveMenu.vue', 'live-menu.mjs', 'live-feed.ts']) {
    assert.doesNotMatch(read(file).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''), /window\s*(?:as \w+\)?)?\s*\[/, `${ file } reads no window[name]`);
  }
  const reads = [...read('channel.ts').matchAll(/\(window as Any\)\[([A-Z_]+)\]/g)].map((m) => m[1]);

  assert.deepEqual(reads, ['LIVE_SCRIPT_ID'], 'channel.ts reads one global by name');
  assert.match(read('channel.ts'), /const global = \(window as Any\)\[LIVE_SCRIPT_ID\];\n\n\s+return global && typeof global\.default === 'function' \? 'declined' : 'pending';/);
});

test('the section is in the Dev dropdown, drawn by LiveMenu for an admin; no page code starts or stops the build', () => {
  const shellVue = read('pages/DevShell.vue');
  const navSurface = read('hooks/nav-surface.mjs');
  const popover = shellVue.slice(shellVue.indexOf('<UiPopover'), shellVue.indexOf('</UiPopover>'));

  // Since the onboarding work it is also told whether live differs from stable, which DevShell follows (live-differs.mjs); P4.8 gates it on install.admin === true via nav-surface.mjs.
  assert.match(shellVue, /resolveWorkbenchMenu\(\{[\s\S]*?admin:\s+this\.install\.admin === true,/);
  assert.match(navSurface, /const admin = ctx\.admin === true;/);
  assert.match(navSurface, /id:\s+'live',[\s\S]*?kind:\s+'live',[\s\S]*?visible:\s+admin,/);
  assert.match(popover, /v-for="entry in workbenchMenuEntries"/);
  assert.match(popover, /<LiveMenu\s+v-else-if="entry\.kind === 'live'"\s+:live-diff="liveDiff"\s+@close="menu = false"\s+\/>/);
  for (const hooksShown of [false, true]) {
    const ids = buildStockMenuEntries({ admin: true, labShown: true, hooksShown }).map((e) => e.id);

    assert.ok(ids.indexOf('live') > ids.indexOf('interrupt-duty') && ids.indexOf('live') < ids.indexOf('back-to-rancher'), 'after Interrupt duty, before the way back to Rancher');
  }
  assert.ok(popover.indexOf('<LiveMenu') > popover.indexOf("entry.kind === 'interrupt-duty'") && popover.indexOf('<LiveMenu') < popover.indexOf("entry.kind === 'back-to-rancher'"), 'rendered after Interrupt duty, before the way back to Rancher');
  const menuScript = scriptOf(read('components/LiveMenu.vue'));

  assert.match(menuScript, /if \(!this\.\$store\.state\?\.managementReady\) \{\n\s+return false;/, 'admin only once the store is ready');
  // Always on (2026-11-16): dev-api keeps it running, and its routes refuse a start or a stop of it from a page.
  const roads = pageFiles().filter((file) => /(startTool|stopTool|renewTool)\([^)]*(LIVE_TOOL_KIND|'extension-live')/.test(read(file)));

  assert.deepEqual(roads, [], 'no page code starts, stops or renews the build');
  assert.equal(LIVE_TOOL_KIND, 'extension-live');
  assert.doesNotMatch(menuScript, /startTool|stopTool|devFetch|createWorkspace\(/, 'the menu writes nothing');
});
