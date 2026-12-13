// Live dev Phase 3: the live UIPlugin, the served wrapper's fallback check, the badge and the switch
// (agents/docs/live-dev/plan.md §6.2-6.5, decision A, "Phase 3, as built" and "Always on").
//
// What is checked here, in node (the Chrome rig, scripts/livedev-p2-rig.sh, runs the real bundles):
//   - the URL fix first: `?dev-channel=` taken out of the route the shell navigates to first, so its router never
//     holds it; replaced through the router where it does; every reload of the gate marked, so a parameter left in
//     the address is not obeyed on the reload that was meant to leave it; a live build that claims the page and
//     throws, with the parameter present: one reload, then stable with the reason, and no loop;
//   - the UIPlugin a tab creates (live-plugin.mjs, and live-feed.ts run for real over stubs of the page's roads):
//     its body, created as the person through Steve once a build is served, once per binding, never by a live build;
//   - dev-api's patch and delete, by name only, on the Lease holder, from the stop, the sweep and the start;
//   - the Role's rules: get, patch and delete on that one name, no create;
//   - nothing leasing the build any more (always on, 2026-11-16): no tab renews it, and no tab starts it;
//   - the served wrapper's fallback check, run in a VM as a tab runs it;
//   - the badge: "Live" in a live tab and nothing in a stable one, and the Dev menu's moves (Open live tab,
//     switch to live) that took over the stable tab's offer;
//   - static: no browser host function kept as a property in live-feed.ts; the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LIVE_LIBRARY, LIVE_SERVE, liveConfigFiles } from '../live-tool.mjs';
import {
  LIVE_PLUGIN_NAME, LIVE_PLUGIN_NAMESPACE, LIVE_PLUGIN_VERSION, livePluginRepos, LIVE_PLUGIN_RULES,
  livePluginEndpoint, livePluginNamespaceOf, livePluginBody, livePluginState, livePluginAction, livePluginWanted,
} from '../live-plugin.mjs';
import { liveSlotRepos, liveSlotRecord, liveSlotUrl } from '../dev-api/live-slot.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { SITES } from './page-write-sites.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED, LIVEDEV_P1_DEV_API } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { shellStore } from './shell-store.mjs';
import { page, chromeTimers } from './live-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const PKG_JSON = JSON.parse(read('package.json'));
const NS = 'dev-lte-dx-p3-extension-live';
const ENDPOINT = `/k8s/clusters/local/api/v1/namespaces/${ NS }/services/http:${ NS }:80/proxy/entry.js`;
const PLUGIN_PATH = `/apis/catalog.cattle.io/v1/namespaces/cattle-ui-plugin-system/uiplugins/dev-extension-live`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── A page to run the gate and the feed in ──────────────────────────────────────────────────────

// The page and Chrome's timers: tests/live-page.mjs, shared with Phase 3b.

// The shell's store: tests/shell-store.mjs, shared with Phase 3b, which made it model the shell's reactivity (the
// schemas through schemaFor are not reactive, `managementReady` is), the reason 0.3.806's pill offered nothing.

// ── The gate and the feed, as the page runs them ────────────────────────────────────────────────

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p3-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
fs.copyFileSync(path.join(PKG, 'live-tool.mjs'), path.join(scratch, 'live-tool.mjs'));
fs.copyFileSync(path.join(PKG, 'live-plugin.mjs'), path.join(scratch, 'live-plugin.mjs'));
fs.copyFileSync(path.join(PKG, 'dev-settings.mjs'), path.join(scratch, 'dev-settings.mjs'));
fs.copyFileSync(path.join(PKG, 'live-feed.mjs'), path.join(scratch, 'live-feed.mjs'));
// Live reload (2026-11-17), run for real: the feed hands it every push, and tests/live-reload.test.mjs holds what it does.
for (const file of ['live-reload.mjs', 'live-menu.mjs', 'release-pin.mjs']) {
  fs.copyFileSync(path.join(PKG, file), path.join(scratch, file));
}
fs.writeFileSync(path.join(scratch, 'live-reload.ts.mjs'), stripTypeScriptTypes(read('live-reload.ts')).replace('from \'./channel\';', 'from \'./channel.mjs\';'));
fs.writeFileSync(path.join(scratch, 'channel.mjs'), stripTypeScriptTypes(read('channel.ts')));
fs.writeFileSync(path.join(scratch, 'index.mjs'), stripTypeScriptTypes(read('index.ts')).replace(/^import type [^\n]*\n/m, '').replace('from \'./channel\'', 'from \'./channel.mjs\''));
// live-feed.ts with the page's roads replaced by stubs that record what the feed asks of them.
const STUBS = {
  '@shell/store/type-map': 'export function isAdminUser(getters) { const s = getters[\'management/schemaFor\']; return [\'management.cattle.io.setting\'].every((t) => (s(t).resourceMethods || []).includes(\'PUT\')); }',
  './events':              'export function watch(path, fn, opts) { const w = { path, fn, opts, on: true }; globalThis.__p3.watches.push(w); return () => { w.on = false; }; }',
  './api':                 'export function clusterBase(c) { return \'/k8s/clusters/\' + c; } export async function devFetch(url, init) { globalThis.__p3.fetched.push({ url, init }); const a = globalThis.__p3.answer; if (a && a.status) { throw Object.assign(new Error(\'HTTP \' + a.status), { status: a.status }); } return {}; } export function workspaceNameError() { return \'\'; } export async function createWorkspace(store, name) { globalThis.__p3.tools.push([\'create\', name]); return name; }',
  './tools':               'export async function startTool(ws, kind, minutes) { globalThis.__p3.tools.push([\'start\', ws, kind, minutes]); return { kind, workspace: ws, running: true }; } export async function renewTool(ws, kind, minutes) { globalThis.__p3.tools.push([\'renew\', ws, kind, minutes]); return {}; } export async function stopTool(ws, kind) { globalThis.__p3.tools.push([\'stop\', ws, kind]); }',
  './dashboard-app':       'export function dashboardStore() { return globalThis.__p3.store; }',
  './config/constants':    'export const DEFAULT_LEASE_MINUTES = 90;',
  // Phase 5c: the feed hands each /live push to the install hand-off, run for real in tests/livedev-phase5c.test.mjs.
  './release-install':     'export function releaseHandOff(release) { (globalThis.__p3.handOffs ||= []).push(release); }',
};

fs.writeFileSync(path.join(scratch, 'feed.ts.mjs'), Object.entries(STUBS).reduce(
  (code, [from], i) => code.replace(new RegExp(`from '${ from.replace(/[./]/g, (c) => `\\${ c }`) }';`, 'g'), `from './stub-${ i }.mjs';`),
  stripTypeScriptTypes(read('live-feed.ts')).replace(/from '\.\/channel';/g, 'from \'./channel.mjs\';').replace('from \'./live-reload\';', 'from \'./live-reload.ts.mjs\';'),
));
Object.values(STUBS).forEach((code, i) => fs.writeFileSync(path.join(scratch, `stub-${ i }.mjs`), code));

let copies = 0;

/** A fresh copy of the gate and the feed for one page, built for `channel` (fixed when the bundle is compiled). */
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
    const index = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);
    const feed = await import(pathToFileURL(path.join(dir, 'feed.ts.mjs')).href);

    return { ...gate, gate: index.default, feed };
  } finally {
    if (before === undefined) {
      delete process.env.DEV_CHANNEL;
    } else {
      process.env.DEV_CHANNEL = before;
    }
  }
}

/** Put a page in place: the globals, Chrome's timers, `require` (main and package.json), and the stubs' record. */
function onPage(p, { admin = false } = {}) {
  const timers = chromeTimers(p.log);
  const started = [];
  const shell = shellStore({ admin });

  globalThis.window = p.window;
  globalThis.document = p.document;
  globalThis.require = (what) => {
    if (what === './package.json') {
      return PKG_JSON;
    }
    assert.equal(what, './main');

    return { default: (plugin) => started.push(plugin) };
  };
  globalThis.__p3 = {
    watches: [], fetched: [], tools: [], store: shell.store, answer: null,
  };

  return {
    started,
    timers,
    shell,
    stubs: globalThis.__p3,
    internal: { store: shell.store, app: {} },
    done() {
      timers.restore();
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.require;
      delete globalThis.__p3;
    },
  };
}

/** A /live record: held by `ws` at NS, serving `serving`, newest `build` in `state`; the plugin as dev-api read it. */
function record({
  ws = 'lte-dx-p3', serving = 1, build = serving, state = 'ok', plugin = 'absent', expires = new Date(Date.now() + 80 * 60_000).toISOString(), removing = false,
} = {}) {
  return {
    kind:  'extension-live',
    state,
    bound: {
      workspace: ws, namespace: NS, since: '', expires, removing,
    },
    tool:  { namespace: NS, entry: ENDPOINT },
    build: {
      state, build, current: serving, serving,
    },
    plugin,
  };
}

// ── 1. The URL fix ──────────────────────────────────────────────────────────────────────────────

test('the parameter is taken out of the route the shell navigates to first, so its router never holds it', async() => {
  const p = page({ url: '/dashboard/c/local/dev/my-work?q=a%20b&dev-channel=live#top' });
  const tab = onPage(p);

  try {
    const { wantedChannel } = await bundleFor('stable');
    // What shell 3.0.11's extendApp keeps before any plugin runs: a copy of router.resolve() of the address.
    const context = {
      route: {
        fullPath: '/c/local/dev/my-work?q=a%20b&dev-channel=live#top', href: '/dashboard/c/local/dev/my-work?q=a%20b&dev-channel=live#top', path: '/c/local/dev/my-work', query: { q: 'a b', 'dev-channel': 'live' }, hash: '#top',
      },
    };

    context.query = context.route.query;
    assert.equal(wantedChannel({ store: tab.shell.store, app: { context } }), 'live');
    assert.equal(p.at.search, '?q=a%20b', 'the address bar at once');
    assert.equal(context.route.fullPath, '/c/local/dev/my-work?q=a%20b#top', 'the route the first navigation replaces to');
    assert.equal(context.route.href, '/dashboard/c/local/dev/my-work?q=a%20b#top');
    assert.deepEqual(context.route.query, { q: 'a b' });
    assert.deepEqual(context.query, { q: 'a b' });
    assert.equal(p.stored.get('dev.channel'), 'live');
  } finally {
    tab.done();
  }
});

test('after the first navigation: a router still holding the parameter is replaced through itself; else the address bar alone', async() => {
  const p = page({ url: '/dashboard/home?dev-channel=live&x=1' });
  const tab = onPage(p);

  try {
    const { wantedChannel } = await bundleFor('stable');
    let ready = null;
    const replaced = [];
    const router = {
      currentRoute: { value: { path: '/home', query: { 'dev-channel': 'live', x: '1' }, hash: '' } },
      isReady() {
        return new Promise((resolve) => {
          ready = resolve;
        });
      },
      replace(to) {
        replaced.push(to);

        return Promise.resolve();
      },
    };

    wantedChannel({ app: { router } });
    ready();
    await settle();
    assert.deepEqual(replaced, [{ path: '/home', query: { x: '1' }, hash: '' }], 'its state and the address move together');

    // The router took the stripped route: only the address bar, should something have written it back.
    const p2 = page({ url: '/dashboard/home?dev-channel=live' });

    globalThis.window = p2.window;
    const fresh = await bundleFor('stable');
    const router2 = { currentRoute: { value: { path: '/home', query: {}, hash: '' } }, isReady: () => Promise.resolve(), replace: () => assert.fail('no replace') };

    fresh.wantedChannel({ app: { router: router2 } });
    p2.window.history.replaceState(null, '', '/dashboard/home?dev-channel=live');
    await settle();
    assert.equal(p2.at.search, '');
  } finally {
    tab.done();
  }
});

test('every reload of the gate is marked, and the load after it does not obey a parameter left in the address', async() => {
  const p = page({ url: '/dashboard/home', storage: { 'dev.channel': 'live', 'dev.channel.fallback': 'the live build failed to start: boom' } });
  const tab = onPage(p);

  try {
    const { reloadPage, wantedChannel, storedFallback, RELOAD_KEY, RELOAD_FRESH_MS } = await bundleFor('stable');

    reloadPage();
    assert.equal(p.log.reloads, 1);
    assert.ok(Number(p.stored.get(RELOAD_KEY)) > Date.now() - 1000, 'marked before it reloads');
    // The next load, with the parameter back in its address (whatever wrote it there).
    p.window.history.replaceState(null, '', '/dashboard/home?dev-channel=live');
    assert.equal(wantedChannel(), 'live');
    assert.equal(storedFallback(), 'the live build failed to start: boom', 'the fallback is kept: the leftover is not a retry');
    assert.equal(p.at.search, '', 'and it is taken off');
    assert.equal(p.stored.has(RELOAD_KEY), false, 'the marker speaks once');
    // A marker older than a reload takes belongs to a load the gate never reached: a parameter then is an ask.
    p.stored.set(RELOAD_KEY, String(Date.now() - RELOAD_FRESH_MS - 1));
    p.window.history.replaceState(null, '', '/dashboard/home?dev-channel=live');
    wantedChannel();
    assert.equal(storedFallback(), '', 'asking again is the retry');
    // Stable ↩ and Retry live go through the same reload, marked, to the address without the parameter.
    p.window.history.replaceState(null, '', '/dashboard/home?dev-channel=live&a=1');
    reloadPage();
    assert.deepEqual(p.log.navigations, ['/dashboard/home?a=1']);
    assert.ok(p.stored.get(RELOAD_KEY));
  } finally {
    tab.done();
  }
});

test('a live build that claims the page and throws, with the parameter present: one reload, then stable with the reason, and no loop', async() => {
  const url = '/dashboard/c/local/dev/my-work?dev-channel=live';
  const p = page({ url });
  const tab = onPage(p);

  try {
    // Load 1: both bundles, live first; its product throws while starting.
    const stable = await bundleFor('stable');
    const live = await bundleFor('live');
    const script = p.addScript(LIVE_LIBRARY);
    const context = { route: { fullPath: '/c/local/dev/my-work?dev-channel=live', query: { 'dev-channel': 'live' } } };
    const internal = { ...tab.internal, app: { context } };

    globalThis.require = (what) => (what === './main' ? { default: () => { throw new Error('boom'); } } : PKG_JSON);
    assert.throws(() => live.gate({ id: 'live' }, internal), /boom/);
    p.window[LIVE_LIBRARY] = { default() {} };
    stable.gate({ id: 'stable' }, internal);
    script.fire('load');
    assert.equal(p.log.reloads, 1, 'one reload');
    assert.equal(context.route.fullPath, '/c/local/dev/my-work', 'the router was never going to write it back');
    assert.equal(p.stored.get('dev.channel.fallback'), 'the live build failed to start: boom');

    // Load 2, in the worst case: the address still carries the parameter.
    const p2 = page({ url, storage: Object.fromEntries(p.stored) });

    globalThis.window = p2.window;
    globalThis.document = p2.document;
    const started = [];

    globalThis.require = (what) => (what === './main' ? { default: (plugin) => started.push(plugin.id) } : PKG_JSON);
    const stable2 = await bundleFor('stable');
    const live2 = await bundleFor('live');

    p2.addScript(LIVE_LIBRARY);
    stable2.gate({ id: 'stable' }, tab.internal);
    live2.gate({ id: 'live' }, tab.internal);
    assert.deepEqual(started, ['stable'], 'stable starts; the live bundle declines (and its wrapper would not have run it)');
    assert.equal(p2.log.reloads + p2.log.navigations.length, 0, 'no second reload');
    // A tab that fell back is a stable tab: no badge, and the reason kept on __devChannel.
    assert.equal(p2.pill(), null);
    assert.deepEqual(JSON.parse(JSON.stringify(p2.window.__devChannel)), { active: 'stable', wanted: 'live', fallback: 'the live build failed to start: boom' });
    assert.equal(p2.at.search, '');
  } finally {
    tab.done();
  }
});

// ── 2. The UIPlugin a tab creates ───────────────────────────────────────────────────────────────

test('the UIPlugin body: the build\'s version, the tool\'s entry through the service proxy, direct and uncached, the package\'s API range', () => {
  const body = livePluginBody({ namespace: NS, annotations: PKG_JSON.rancher.annotations });

  assert.deepEqual(body, {
    apiVersion: 'catalog.cattle.io/v1',
    kind:       'UIPlugin',
    metadata:   { name: 'dev-extension-live', namespace: 'cattle-ui-plugin-system', labels: { 'dev.rancher.io/live': 'true' } },
    spec:       {
      plugin: {
        name:     'dev-extension-live',
        version:  '1.0.0',
        endpoint: ENDPOINT,
        noCache:  true,
        noAuth:   false,
        metadata: {
          direct:                                   'true',
          developer:                                'true',
          'catalog.cattle.io/ui-extensions-version': PKG_JSON.rancher.annotations['catalog.cattle.io/ui-extensions-version'],
          'catalog.cattle.io/rancher-version':       PKG_JSON.rancher.annotations['catalog.cattle.io/rancher-version'],
          'catalog.cattle.io/display-name':         'Workbench (live)',
        },
      },
    },
  });
  // Rancher's loader gives the script the id `${name}-${version}` and waits for that global: the build's library.
  assert.equal(`${ LIVE_PLUGIN_NAME }-${ LIVE_PLUGIN_VERSION }`, LIVE_LIBRARY);
  // The endpoint is the proxy path dev-api reports for the tool (podTool's), plus entry.js.
  assert.match(server, /proxy: {4}`\/k8s\/clusters\/local\/api\/v1\/namespaces\/\$\{ namespace \}\/services\/\$\{ scheme \}:\$\{ namespace \}:\$\{ port \}\/proxy\/`,/);
  assert.equal(livePluginEndpoint(NS), `/k8s/clusters/local/api/v1/namespaces/${ NS }/services/http:${ NS }:80/proxy/entry.js`);
  assert.equal(liveSlotRecord({ binding: { workspace: 'w', namespace: NS }, tool: { proxy: `/k8s/clusters/local/api/v1/namespaces/${ NS }/services/http:${ NS }:80/proxy/` } }).tool.entry, ENDPOINT);
  assert.equal(livePluginNamespaceOf(ENDPOINT), NS);
  assert.equal(liveSlotUrl(NS), `http://${ NS }.${ NS }.svc:80`);
  // One repository, named the same in the page and in dev-api: the cluster's extensionRepo setting.
  devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension' }));
  assert.deepEqual(livePluginRepos(), liveSlotRepos());
  assert.deepEqual(livePluginRepos(), ['octo-org/dev-extension']);
  devSettingsUse(devSettingsFrom({}));
  assert.deepEqual(livePluginRepos(), liveSlotRepos());
  // Shell 3.0.11 loads a direct plugin from its endpoint itself (the rig runs that text).
  const loader = fs.readFileSync(path.join(PKG, '..', '..', 'node_modules', '@rancher', 'shell', 'core', 'extension-manager-impl.js'), 'utf8');

  assert.match(loader, /if \(plugin\?\.metadata\?\.direct === 'true'\) \{\n\s*url = plugin\.endpoint;/);
});

test('a tab creates it as the person, through Steve, once the slot serves a build and dev-api read none, once per binding', async() => {
  const p = page();
  const tab = onPage(p, { admin: true });

  try {
    const { feed } = await bundleFor('stable');

    assert.equal(livePluginWanted(record({ serving: 0, state: 'building' })), false, 'not before the first build is served');
    assert.equal(livePluginWanted(record({ plugin: 'present' })), false);
    assert.equal(livePluginWanted(record({ removing: true })), false);
    assert.equal(livePluginWanted({ ...record(), plugin: undefined }), false, 'a dev-api older than Phase 3 says nothing: not "absent"');
    assert.equal(livePluginWanted(record()), true);

    assert.equal(await feed.ensureLivePlugin(record({ serving: 0, state: 'building' })), 'not wanted');
    assert.equal(await feed.ensureLivePlugin(record()), 'created');
    assert.equal(await feed.ensureLivePlugin(record()), 'asked already', 'one ask per binding, whatever the answer');
    assert.equal(tab.stubs.fetched.length, 1);
    const [{ url, init }] = tab.stubs.fetched;

    assert.equal(url, '/k8s/clusters/local/v1/catalog.cattle.io.uiplugins');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), livePluginBody({ namespace: NS, annotations: PKG_JSON.rancher.annotations }));
    // Another tab got there first: an answer, not a failure.
    tab.stubs.answer = { status: 409 };
    assert.equal(await feed.ensureLivePlugin({ ...record(), tool: { namespace: 'dev-other-extension-live' } }), 'present');
  } finally {
    tab.done();
  }
});

test('an admin\'s stable tab follows the always-on build and creates the UIPlugin when a build is served; it starts nothing', async() => {
  const p = page();
  const tab = onPage(p, { admin: true });

  try {
    const { feed } = await bundleFor('stable');

    // There is no Start any more: dev-api keeps the build running, and every admin's stable tab follows it.
    assert.equal(feed.startLiveSlot, undefined);
    feed.startLiveFeed();
    assert.deepEqual(tab.stubs.watches.map((w) => w.path), ['/live']);
    const [w] = tab.stubs.watches;

    w.fn(record({ serving: 0, state: 'building' }));
    await settle();
    assert.equal(tab.stubs.fetched.length, 0, 'not while the first build runs');
    w.fn(record());
    await settle();
    assert.equal(tab.stubs.fetched.length, 1);
    assert.equal(tab.stubs.fetched[0].init.method, 'POST');
    assert.deepEqual(tab.stubs.tools, [], 'no tool started, stopped or renewed');
    feed.startLiveFeed();
    assert.equal(tab.stubs.watches.length, 1, 'one watch per tab');
  } finally {
    tab.done();
  }
});

test('a non-admin\'s stable tab follows nothing until the shell says admin; a live build never creates the UIPlugin', async() => {
  const p = page();
  const tab = onPage(p, { admin: false });

  try {
    const { feed } = await bundleFor('stable');

    feed.startLiveFeed();
    assert.equal(tab.stubs.watches.length, 0, 'decision 5: an admin\'s');
    tab.shell.becomeAdmin();
    assert.deepEqual(tab.stubs.watches.map((w) => w.path), ['/live']);

    const live = await bundleFor('live');

    assert.equal(await live.feed.ensureLivePlugin({ ...record(), tool: { namespace: 'dev-x-extension-live' } }), 'skipped', 'installers are silent in a live build');
    assert.equal(tab.stubs.fetched.length, 0);
  } finally {
    tab.done();
  }
});

// ── 3. dev-api's patch and delete, and the Role ─────────────────────────────────────────────────

test('what dev-api does to the UIPlugin: delete with no slot or its tool gone, patch to a new binding, nothing else', () => {
  const binding = { workspace: 'lte-b', namespace: 'dev-lte-b-extension-live', removing: false };
  const at = (ns, version = '1.0.0') => ({ spec: { plugin: { name: 'dev-extension-live', version, endpoint: livePluginEndpoint(ns) } } });

  assert.equal(livePluginAction({ binding, plugin: null }).act, 'none', 'dev-api never creates it');
  assert.equal(livePluginAction({ binding: null, plugin: at(binding.namespace) }).act, 'delete');
  assert.equal(livePluginAction({ binding: { ...binding, removing: true }, plugin: at(binding.namespace) }).act, 'delete');
  assert.equal(livePluginAction({ binding, plugin: at(binding.namespace), gone: binding.namespace }).act, 'delete', 'a stop the informer has not seen yet');
  assert.equal(livePluginAction({ binding, plugin: at(binding.namespace), gone: 'dev-lte-a-extension-live' }).act, 'none', 'another workspace\'s stop leaves the slot\'s alone');
  assert.deepEqual(livePluginAction({ binding, plugin: at('dev-lte-a-extension-live') }).patch, { spec: { plugin: { endpoint: livePluginEndpoint(binding.namespace), version: '1.0.0' } } });
  assert.equal(livePluginAction({ binding, plugin: at(binding.namespace, '1.0.7') }).act, 'patch');
  assert.equal(livePluginAction({ binding, plugin: at(binding.namespace) }).act, 'none');
  assert.equal(livePluginState(undefined, binding), 'unknown');
  assert.equal(livePluginState(null, binding), 'absent');
  assert.equal(livePluginState(at(binding.namespace), binding), 'present');
  assert.equal(livePluginState(at('dev-lte-a-extension-live'), binding), 'stale');
});

/** One top-level function of server.mjs, from its first line to the line that closes it. */
function slice(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 3);
}

function keeper({ holder = true, plugin = null, bound = null } = {}) {
  const calls = [];
  const names = {
    auto:                  { holder },
    LIVE_PLUGIN_NAME,
    LIVE_PLUGIN_NAMESPACE,
    livePluginAction,
    liveSlotBound:         async() => bound,
    hubPublish:            () => calls.push('publish'),
    k8s:                   async(p, init = {}) => {
      calls.push(`${ init.method || 'GET' } ${ p }${ init.body ? ` ${ init.body }` : '' }`);
      if (!init.method && p === PLUGIN_PATH) {
        if (plugin) {
          return plugin;
        }
        throw Object.assign(new Error('404'), { status: 404 });
      }

      return {};
    },
  };
  // eslint-disable-next-line no-new-func
  const keep = new Function(...Object.keys(names), `${ slice('async function liveSlotPluginRead(') }\n${ slice('async function liveSlotPluginKeep(') }\nreturn liveSlotPluginKeep;`)(...Object.values(names));

  return { keep, calls };
}

test('dev-api patches and deletes the UIPlugin by its name only, on the Lease holder only, and never creates one', async() => {
  const plugin = { spec: { plugin: { version: '1.0.0', endpoint: livePluginEndpoint('dev-lte-a-extension-live') } } };
  const b = { workspace: 'lte-b', namespace: 'dev-lte-b-extension-live', removing: false };

  let k = keeper({ plugin, bound: b });

  await k.keep();
  assert.deepEqual(k.calls, [`GET ${ PLUGIN_PATH }`, `PATCH ${ PLUGIN_PATH } ${ JSON.stringify({ spec: { plugin: { endpoint: livePluginEndpoint(b.namespace), version: '1.0.0' } } }) }`, 'publish']);
  k = keeper({ plugin, bound: b });
  await k.keep({ gone: b.namespace });
  assert.deepEqual(k.calls, [`GET ${ PLUGIN_PATH }`, `DELETE ${ PLUGIN_PATH }`, 'publish'], 'the stop: its tool is gone');
  k = keeper({ plugin, bound: null });
  await k.keep({ binding: b });
  assert.equal(k.calls[1].startsWith('PATCH'), true, 'a start moves it to the namespace it just made, which the informer may not show yet');
  k = keeper({ plugin: null, bound: null });
  await k.keep();
  assert.deepEqual(k.calls, [`GET ${ PLUGIN_PATH }`], 'none there: nothing, and certainly no create');
  k = keeper({ holder: false, plugin, bound: null });
  await k.keep();
  assert.deepEqual(k.calls, [], 'not the holder: not a writer');

  // Every UIPlugin request in dev-api names one object: the live one, or Dev's own, which it only reads (onboarding
  // P4, the default skills repository); none is a create or a list.
  const uses = [...server.matchAll(/\/uiplugins[^`'\n]*/g)].map((m) => m[0]);

  assert.deepEqual([...new Set(uses)].sort(), ['/uiplugins/${ DEV_SETTINGS_PLUGIN.name }', '/uiplugins/${ LIVE_PLUGIN_NAME }']);
  assert.equal((server.match(/uiplugins\/\$\{ DEV_SETTINGS_PLUGIN\.name \}/g) || []).length, 1, 'read once, in aiSkillsDefaultRefresh');
  assert.match(server, /const plugin = await k8s\(`\/apis\/catalog\.cattle\.io\/v1\/namespaces\/\$\{ DEV_SETTINGS_PLUGIN\.namespace \}\/uiplugins\/\$\{ DEV_SETTINGS_PLUGIN\.name \}`\)\.catch/, 'a GET, no method');
  assert.doesNotMatch(server, /method: 'POST'[^\n]*uiplugins|uiplugins[^\n]*method: 'POST'/);
});

test('the stop, the sweep and the start bring the UIPlugin with the tool', () => {
  const stop = slice('async function stopTool(');
  const reap = slice('async function reapTools(');
  const start = slice('async function startTool(');

  assert.match(stop, /if \(kind === LIVE_SLOT_KIND\) \{\n\s*await liveSlotPluginKeep\(\{ gone: toolNs\(workspace, kind\) \}\);\n\s*\}/);
  assert.match(reap, /if \(kind === LIVE_SLOT_KIND\) \{\n\s*liveGone = ns\.metadata\.name;\n\s*\}/);
  assert.match(reap, /await liveSlotPluginKeep\(\{ gone: liveGone \}\);\n\}\n$/, 'every sweep: a UIPlugin left with no slot goes too');
  assert.match(start, /await liveSlotPluginKeep\(\{ binding: \{ workspace, namespace: toolNs\(workspace, kind\), removing: false \} \}\);/);
  // GET /live says what dev-api read, only while the slot is held (no read with nothing to keep).
  assert.match(slice('async function liveSlotAnswer('), /plugin: binding \? livePluginState\(await liveSlotPluginRead\(\), binding\) : '',/);
});

test('the Role: get, patch and delete on the one name in cattle-ui-plugin-system, bound to dev-api, installed by the page; no create', () => {
  assert.deepEqual(LIVE_PLUGIN_RULES, [
    {
      apiGroups: ['catalog.cattle.io'], resourceNames: ['dev-extension-live'], resources: ['uiplugins'], verbs: ['delete', 'get', 'patch'],
    },
    // Onboarding P4: read only, Dev's own UIPlugin, for the default skills repository its chart names.
    {
      apiGroups: ['catalog.cattle.io'], resourceNames: ['dev-extension'], resources: ['uiplugins'], verbs: ['get'],
    },
  ]);
  for (const rule of LIVE_PLUGIN_RULES) {
    assert.ok(!rule.verbs.includes('create') && !rule.verbs.includes('list') && !rule.verbs.includes('*'));
    assert.deepEqual(Object.keys(rule), [...Object.keys(rule)].sort(), 'keys as Steve hands them back, so a load does not see a change');
  }
  const api = read('api.ts');
  const block = api.slice(api.indexOf('if (!cluster || cluster === DEFAULT_CLUSTER) {'), api.indexOf('// The script, rewritten whenever it differs'));

  assert.match(block, /ensureApiRules\('rbac\.authorization\.k8s\.io\.roles', `\$\{ LIVE_PLUGIN_NAMESPACE \}\/\$\{ API_NAME \}`, \{[^]*rules: {6}LIVE_PLUGIN_RULES,/);
  assert.match(block, /ensureApi\('rbac\.authorization\.k8s\.io\.rolebindings', LIVE_PLUGIN_NAMESPACE, API_NAME, \{[^]*roleRef: {4}\{ apiGroup: 'rbac\.authorization\.k8s\.io', kind: 'Role', name: API_NAME \},\n\s*subjects: {3}\[\{ kind: 'ServiceAccount', name: API_NAME, namespace \}\],/);
  // dev-api's ClusterRole still names no catalog.cattle.io rule: the reach is this Role's alone.
  const clusterRole = api.slice(api.indexOf('ensureApiRules(\'rbac.authorization.k8s.io.clusterroles\', API_NAME'), api.indexOf('ensureApiRules(\'rbac.authorization.k8s.io.clusterroles\', API_NAME') + 12000);

  assert.doesNotMatch(clusterRole.slice(0, clusterRole.indexOf('});\n')), /catalog\.cattle\.io/);
  // The Role and its binding are install sites: silent in a live build (ensureRules and ensure are guarded).
  assert.deepEqual(SITES['live-feed.ts:createLivePlugin'], ['install']);
});

// ── 4. Nothing leases the build ────────────────────────────────────────────────────────────────
//
// A visible live tab renewed the slot's lease, which was what ended a slot nobody looked at (liveRenewDue). The build
// is always on since 2026-11-16: the sweep never ends its lease (tests/live-always.test.mjs), so no tab renews it.

test('no tab renews or starts the build: a non-admin\'s live tab follows nothing, and a stable tab\'s follow asks only for the UIPlugin', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    const live = await bundleFor('live');

    live.gate({ id: 'live' }, tab.internal);
    assert.equal(p.window.__devChannel.active, 'live');
    live.feed.startLiveFeed();
    // An admin's live tab follows /live for live reload alone (tests/live-reload.test.mjs); this person is not one.
    assert.deepEqual(tab.stubs.watches, [], 'a live build writes nothing the release owns, and a non-admin\'s follows nothing');
    assert.equal(tab.timers.pending.size, 0, 'no beat');
    assert.deepEqual(tab.stubs.tools, []);

    const p2 = page();
    const tab2 = onPage(p2, { admin: true });

    try {
      const stable = await bundleFor('stable');

      stable.gate({ id: 'stable' }, tab2.internal);
      stable.feed.startLiveFeed();
      tab2.stubs.watches[0].fn(record({ plugin: 'present', expires: new Date(Date.now() + 10 * 60_000).toISOString() }));
      assert.deepEqual(tab2.stubs.tools, []);
      assert.equal(tab2.stubs.fetched.length, 0, 'the UIPlugin is there: nothing to ask');
    } finally {
      tab2.done();
    }
  } finally {
    tab.done();
  }
  assert.doesNotMatch(read('live-feed.ts'), /renewTool|startTool|stopTool|visibilitychange/);
});

// ── 5. The served wrapper ───────────────────────────────────────────────────────────────────────

/** serve.js, run as the pod runs it, over `dir`. */
async function serving(dir) {
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-serve-'));

  fs.writeFileSync(path.join(code, 'serve.js'), LIVE_SERVE);
  const child = spawn(process.execPath, [path.join(code, 'serve.js')], { env: { ...process.env, LIVE_DIR: dir, LIVE_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';

  child.stdout.on('data', (c) => {
    out += c;
  });
  for (let i = 0; i < 100 && !/on :(\d+)/.test(out); i++) {
    await wait(50);
  }

  return {
    url:  `http://127.0.0.1:${ /on :(\d+)/.exec(out)[1] }`,
    stop: () => {
      child.kill('SIGKILL');
      fs.rmSync(code, { recursive: true, force: true });
    },
  };
}

const get = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => {
    const chunks = [];

    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  }).on('error', reject);
});

test('the served wrapper runs the build only in a tab that will start it: a fallen-back tab evaluates none of the branch\'s code', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-wrap-'));

  fs.mkdirSync(path.join(dir, 'builds', '5'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'builds', '5', 'entry.js'), `window.__branchRan = (window.__branchRan || 0) + 1;\nwindow[${ JSON.stringify(LIVE_LIBRARY) }] = { default: function () { return 5; } };\n// the end`);
  fs.writeFileSync(path.join(dir, 'builds', '5', 'build.json'), '{"build":5,"files":[]}');
  fs.writeFileSync(path.join(dir, 'current.json'), '{"build":5}');
  const s = await serving(dir);

  try {
    const body = await get(`${ s.url }/entry.js`);
    const tab = (search, storage = {}, { refuse = false } = {}) => {
      const window = {};
      const sessionStorage = {
        getItem: (k) => {
          if (refuse) {
            throw new Error('SecurityError');
          }

          return Object.hasOwn(storage, k) ? storage[k] : null;
        },
      };

      vm.runInContext(body, vm.createContext({
        window, self: window, location: { search }, sessionStorage, Date,
      }));

      return { ran: window.__branchRan || 0, plugin: window[LIVE_LIBRARY].default(), build: window.__devLiveConfig.build };
    };
    const fresh = String(Date.now());
    const old = String(Date.now() - 61_000);

    assert.deepEqual(tab('', { 'dev.channel': 'live' }), { ran: 1, plugin: 5, build: 5 }, 'a live tab');
    assert.equal(tab('', {}).ran, 0, 'a stable tab');
    assert.equal(tab('', { 'dev.channel': 'live', 'dev.channel.fallback': 'it threw' }).ran, 0, 'a tab that fell back runs none of it');
    assert.equal(tab('', { 'dev.channel': 'live', 'dev.channel.fallback': 'it threw' }).plugin, undefined, 'and gets the empty plugin');
    assert.equal(tab('?dev-channel=live', { 'dev.channel': 'live', 'dev.channel.fallback': 'it threw' }).ran, 1, 'asking again is the retry');
    assert.equal(tab('?dev-channel=live', { 'dev.channel': 'live', 'dev.channel.fallback': 'it threw', 'dev.channel.reload': fresh }).ran, 0, 'unless the gate just reloaded: a leftover');
    assert.equal(tab('?dev-channel=live', { 'dev.channel.fallback': 'x', 'dev.channel.reload': old }).ran, 1, 'a marker past its minute is no marker');
    assert.equal(tab('?a=1&dev-channel=stable', { 'dev.channel': 'live' }).ran, 0, 'the URL first');
    assert.equal(tab('?dev-channel=live&dev-channel=stable', {}).ran, 0, 'the last one, as the gate reads it');
    assert.equal(tab('?dev-channel=lively', { 'dev.channel': 'live' }).ran, 1, 'an unknown value is not an ask');
    assert.equal(tab('', { 'dev.channel': 'live' }, { refuse: true }).ran, 0, 'storage that refuses means stable');
    // It is in the tool's ConfigMap, so the pod's fingerprint moves with it: a start after the release replaces the pod.
    assert.ok(liveConfigFiles()['serve.js'].includes('dev.channel.fallback'));
    assert.doesNotMatch(LIVE_SERVE, /`|\$\{/, 'no backtick or placeholder: dev-api substitutes every string of a tool\'s templates');
  } finally {
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 6. The badge ────────────────────────────────────────────────────────────────────────────────
//
// The pill offered an admin's stable tab Live and Open live tab, and told a live tab "#n+1 ready". Since 2026-11-16 a
// stable tab draws nothing and a live tab's badge says "Live" and no more; the moves are the Dev menu's.

/** The badge's element, or null. */
const badge = (p) => p.pill()?.el || null;

test('a stable tab draws nothing, admin or not, live plugin on the page or not: going live is the Dev menu\'s', async() => {
  const p = page({ url: '/dashboard/c/local/dev/my-work?a=1#x' });
  const tab = onPage(p, { admin: false });

  try {
    const { gate, liveTabUrl, openLiveTab, switchToLive } = await bundleFor('stable');

    p.addScript(LIVE_LIBRARY);
    p.window.__devLiveConfig = { build: 3 };
    gate({ id: 'stable' }, tab.internal);
    assert.deepEqual(tab.started.map((x) => x.id), ['stable']);
    assert.equal(badge(p), null);
    tab.shell.becomeAdmin();
    assert.equal(badge(p), null, 'an admin\'s too: the offer to go live is gone');
    // The Dev menu's Open live tab and Switch this tab to live, the functions the pill's buttons were.
    assert.equal(liveTabUrl(), '/dashboard/c/local/dev/my-work?a=1&dev-channel=live#x');
    openLiveTab();
    assert.deepEqual(p.log.opened, [{ to: '/dashboard/c/local/dev/my-work?a=1&dev-channel=live#x', target: '_blank', features: 'noopener' }]);
    assert.equal(p.stored.get('dev.channel'), undefined, 'this tab stays stable');
    switchToLive();
    assert.equal(p.stored.get('dev.channel'), 'live');
    assert.equal(p.log.reloads, 1);
    assert.ok(p.stored.get('dev.channel.reload'));
  } finally {
    tab.done();
  }
});

test('a live tab: "Live" and nothing more; a non-admin\'s live product follows nothing and never reloads, and a click goes back', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    const stable = await bundleFor('stable');
    const live = await bundleFor('live');

    p.addScript(LIVE_LIBRARY);
    p.window.__devLiveConfig = { build: 7 };
    live.gate({ id: 'live' }, tab.internal);
    p.window[LIVE_LIBRARY] = { default() {} };
    stable.gate({ id: 'stable' }, tab.internal);
    assert.deepEqual(JSON.parse(JSON.stringify(p.window.__devChannel)), { active: 'live', wanted: 'live', build: 7 });
    const el = badge(p);

    assert.deepEqual([el.dataset.state, el.textContent, el.children.length], ['live', 'Live', 0], 'no build number, no news, no buttons');
    // A non-admin's live product follows nothing: an admin's follows /live for live reload (tests/live-reload.test.mjs).
    live.feed.startLiveFeed();
    assert.deepEqual(tab.stubs.watches, []);
    assert.equal(p.log.reloads, 0);
    el.fire('click');
    assert.equal(p.stored.get('dev.channel'), 'stable');
    assert.equal(p.log.reloads, 1);
  } finally {
    tab.done();
  }
});

// ── 7. Static ───────────────────────────────────────────────────────────────────────────────────

test('live-feed.ts keeps no browser host function as a property, calls timers bare, and is reached from main.ts after sign-in', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|fetch|queueMicrotask|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|getItem|setItem|removeItem|getElementById|createElement|open';

  for (const file of ['live-feed.ts', 'channel.ts']) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

    assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), `${ file } keeps a host function as a value`);
    assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, `${ file } calls a timer as a method`);
    for (const m of code.matchAll(/([\w.$]*\.)?\b(open|dispatchEvent)\(/g)) {
      assert.equal(m[1], 'window.', `${ file }: ${ m[2] } on the window`);
    }
  }
  assert.match(read('main.ts'), /whenLoggedIn\(startLiveFeed\);/);
  // The live product never draws the badge: it is the stable gate's, the way back a broken live build cannot take down.
  assert.doesNotMatch(read('live-feed.ts'), /drawPill|dev-channel-pill/);
});

test('the roads Phase 3 took are the aggregator\'s still: no aggregator change, and dev-api refuses the slot on them', () => {
  // The aggregator forwards the tools' writes as it did; dev-api answers the live kind with 409 since it is always on.
  assert.equal(uiAggDevApiAllowed('POST', '/tools/lte-dx-p3/extension-live'), true, 'what was Start');
  assert.equal(uiAggDevApiAllowed('DELETE', '/tools/lte-dx-p3/extension-live'), true, 'what was Stop');
  assert.equal(uiAggDevApiAllowed('POST', '/tools/lte-dx-p3/extension-live/renew'), true, 'what was a live tab\'s renewal');
  assert.doesNotMatch(read('ui-aggregator-api/dev-api-writes.mjs'), /uiplugin/i);
});

test('the sizes: dev-api as sent under its budget, grown by Phase 3\'s pieces and little else', () => {
  const devSource = devApiSource();
  const share = livedevP3Share(devSource);

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // About 332,600 since Phase 5a, whose pieces are measured out below as well.
  // About 412,700 since P1 put the settings, a tool's own password and the aggregator's names in (2026-11-28).
  // About 420,000 since Next up's links, milestones and board rule (2026-12-01): its line moved to 425,000.
  // About 438,400 since the Releases page's route (2026-12-04): its line moved to 445,000.
  // About 452,700 since multi-user's route guard (phase 1's P1.1, 2026-12-08): its line moved to 460,000.
  // About 483,000 since multi-user phase 1's second wave (the migrations, the proof's wiring, the tree links; 2026-12-08): its line moved to 495,000.
  // About 499,000 since multi-user phase 1's third wave (the NetworkPolicies, the grants migration, the workspace image's publication; 2026-12-08): its line moved to 515,000.
  // About 515,700 with main's workspace start merged in (2026-12-10): main's own growth (about 4,850, for which main
  // moved its line from 445,000 to 450,000) took it past 515,000, so its line moved by main's same 5,000, to 520,000.
  // About 515,700 before multi-user phase 2, whose plan adds about 65,000 as sent (about 581,000 after it): its line
  // moved to 590,000 (coordinator decision 5, 2026-12-09).
  // Multi-user phase 3 (its decision 11, 2026-12-11): about 593,200 as sent in R1's wave 3, about 607,000 after R1 by its
  // plan's estimate: its line moved to 640,000.
  // Multi-user phase 5 (Q1, 2026-12-12): about 622,100 before phase 5, whose People, projects, PV/PVC, admission, and
  // downstream proof additions put R1 near 653,000 as sent: its line moved to 700,000.
  // Live hooks phase 2 (LH2.0, 2026-12-13): about 669,800 before live hooks phase 2, whose hook store, versioning,
  // validator, rate limiter, private hooks workspace, and guide put dev-api near 710,000 as sent: its line moved to 760,000.
  // The budget is 900,000.
  assert.ok(devApiAsSent() < 760_000, `about 327,300, about 348,400 since Phase 5b, about 358,600 since Phase 5c, about 376,300 since the browser contexts and the GitHub sign-in (2026-11-19), about 392,400 since the CLI launch options (2026-11-20), and about 400,100 since the workspace ordering & needs-reviewer stage (2026-11-24), and about 430,000 since the Assistant, its feed and its suggested work (2026-12-02), and about 438,400 since the Releases page (2026-12-04), and about 447,300 since a workspace's start (2026-12-09), about 515,700 before multi-user phase 2, about 581,000 after it (${ devApiAsSent() })`);
  assert.ok(share > 3_000 && share < 6_000, `Phase 3's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= LIVEDEV_P1_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it Phase 3's`);
  // The page's pieces are not in dev-api: no tab code, no create.
  assert.ok(!devSource.includes('createLivePlugin') && !devSource.includes('liveRenewDue'));
});
