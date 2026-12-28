// Live reload (the owner's word, 2026-11-17: "Can we get live reload working?"; agents/docs/live-dev/plan.md, "Live reload"):
// a live tab reloads itself onto each build the tool serves, never under the person, and a tab that wanted live and
// fell back to stable goes live again on a build it has not tried. Each build is tried once per tab.
//
// The rules (live-reload.mjs) run as they are; the page's half (live-reload.ts), the gate (channel.ts) and the feed
// that hands it /live (live-feed.ts) run for real in tests/live-page.mjs's page, over stubs of the page's roads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  liveReloadStep, liveReloadWait, liveReloadForm, LIVE_RELOAD_IDLE_MS, LIVE_RELOAD_RECHECK_MS, LIVE_RELOAD_SAID,
} from '../live-reload.mjs';
import { LIVE_LIBRARY } from '../live-tool.mjs';
import { shellStore } from './shell-store.mjs';
import { page, chromeTimers } from './live-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const PKG_JSON = JSON.parse(read('package.json'));
const NS = 'dev-lte-live-extension-live';
const TRIED = 'dev.channel.tried';

/** A /live record: the slot held on lte-live, serving `serving`, the newest attempt `build` in `state`. */
function record({
  serving = 1, build = serving, state = 'ok', plugin = 'present', removing = false, bound = true,
} = {}) {
  return {
    kind:  'extension-live',
    state,
    bound: bound ? { workspace: 'lte-live', namespace: NS, removing } : null,
    tool:  { namespace: NS },
    build: {
      state, build, current: serving, serving,
    },
    plugin,
  };
}

// ── 1. The rules ─────────────────────────────────────────────────────────────────────────────────

test('the step: a live tab reloads onto any build but its own; a fallen-back tab retries once the UIPlugin is there; a tried build never again', () => {
  const live = { active: 'live', wanted: 'live', running: 3 };
  const back = { active: 'stable', wanted: 'live', running: 0 };
  const act = (tab, rec, tried = 0) => liveReloadStep({ ...tab, tried, record: rec });

  assert.deepEqual(act(live, record({ serving: 4 })), { act: 'reload', build: 4, building: false });
  assert.equal(act(live, record({ serving: 3 })).act, 'none', 'the build it runs');
  assert.deepEqual(act({ ...live, running: 50 }, record({ serving: 1 })), { act: 'reload', build: 1, building: false }, 'the numbers start again when lte-live is made again');
  assert.equal(act(live, record({ serving: 4 }), 4).act, 'none', 'reloaded for #4 and still on #3: no second reload');
  assert.deepEqual(act(live, record({ serving: 4, build: 5, state: 'building' })), { act: 'reload', build: 4, building: true }, 'waits for the build after it');
  assert.equal(act({ ...live, running: 0 }, record({ serving: 4 })).act, 'none', 'a page that does not know its build leaves it to the Dev menu');
  assert.equal(act(live, record({ serving: 0, build: 1, state: 'building' })).act, 'none');
  assert.equal(act(live, record({ serving: 4, removing: true })).act, 'none', 'the slot is going');
  assert.equal(act(live, record({ serving: 4, bound: false })).act, 'none');
  assert.equal(act(live, null).act, 'none');

  assert.deepEqual(act(back, record({ serving: 6 })), { act: 'retry', build: 6, building: false });
  assert.equal(act(back, record({ serving: 6 }), 6).act, 'none', 'the build it fell back from');
  assert.equal(act(back, record({ serving: 6, plugin: 'absent' })).act, 'none', 'no live UIPlugin: the reload would only fall back again');
  assert.equal(act({ active: 'stable', wanted: 'stable' }, record({ serving: 6 })).act, 'none', 'a stable tab stays stable');
});

test('the waits, in order: hidden, building, a form, unsent text, typing, a key or click just now', () => {
  assert.equal(liveReloadWait({}), '');
  assert.equal(liveReloadWait({ idleMs: LIVE_RELOAD_IDLE_MS }), '');
  assert.equal(liveReloadWait({ idleMs: LIVE_RELOAD_IDLE_MS - 1 }), 'busy');
  assert.equal(liveReloadWait({ typing: true, idleMs: 0 }), 'typing');
  assert.equal(liveReloadWait({ unsent: true, typing: true }), 'unsent');
  assert.equal(liveReloadWait({ form: true, unsent: true }), 'form');
  assert.equal(liveReloadWait({ building: true, form: true }), 'building');
  assert.equal(liveReloadWait({ hidden: true, building: true }), 'hidden');
  assert.deepEqual(LIVE_RELOAD_SAID, ['form', 'unsent', 'typing'], 'the badge says only the waits that last');

  assert.equal(liveReloadForm('/dashboard/c/local/explorer/configmap/create', ''), true);
  assert.equal(liveReloadForm('/dashboard/c/local/explorer/configmap/default/x', '?mode=edit'), true);
  assert.equal(liveReloadForm('/dashboard/c/local/explorer/configmap/default/x', '?as=yaml&mode=clone'), true);
  assert.equal(liveReloadForm('/dashboard/c/local/explorer/configmap/default/x', '?mode=view'), false);
  assert.equal(liveReloadForm('/dashboard/dev/c/_/workspaces/lte-issue-19742', ''), false);
  assert.equal(liveReloadForm('/dashboard/dev/c/_/created', '?modes=edit'), false);
});

// ── 2. The page ─────────────────────────────────────────────────────────────────────────────────

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'live-reload-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
for (const file of ['live-tool.mjs', 'node-busy.mjs', 'live-plugin.mjs', 'dev-settings.mjs', 'live-feed.mjs', 'live-menu.mjs', 'release-pin.mjs', 'live-reload.mjs']) {
  fs.copyFileSync(path.join(PKG, file), path.join(scratch, file));
}
fs.writeFileSync(path.join(scratch, 'channel.mjs'), stripTypeScriptTypes(read('channel.ts')));
fs.writeFileSync(path.join(scratch, 'live-reload.ts.mjs'), stripTypeScriptTypes(read('live-reload.ts')).replace('from \'./channel\';', 'from \'./channel.mjs\';'));

const STUBS = {
  '@shell/store/type-map': 'stub-admin.mjs',
  './events':              'stub-events.mjs',
  './api':                 'stub-api.mjs',
  './dashboard-app':       'stub-dashboard.mjs',
  './release-install':     'stub-release.mjs',
  './channel':             'channel.mjs',
  './live-reload':         'live-reload.ts.mjs',
};

fs.writeFileSync(path.join(scratch, 'stub-admin.mjs'), 'export function isAdminUser(getters) { const s = getters[\'management/schemaFor\']; return [\'management.cattle.io.setting\'].every((t) => ((s(t) || {}).resourceMethods || []).includes(\'PUT\')); }');
fs.writeFileSync(path.join(scratch, 'stub-events.mjs'), 'export function watch(path, fn, opts) { const w = { path, fn, opts, on: true }; globalThis.__lr.watches.push(w); return () => { w.on = false; }; }');
fs.writeFileSync(path.join(scratch, 'stub-api.mjs'), 'export function clusterBase(c) { return \'/k8s/clusters/\' + c; } export async function devFetch(url, init) { globalThis.__lr.fetched.push({ url, init }); return {}; }');
fs.writeFileSync(path.join(scratch, 'stub-dashboard.mjs'), 'export function dashboardStore() { return globalThis.__lr.store; }');
fs.writeFileSync(path.join(scratch, 'stub-release.mjs'), 'export function releaseHandOff(release) { globalThis.__lr.handOffs.push(release); }');
fs.writeFileSync(path.join(scratch, 'feed.ts.mjs'), Object.entries(STUBS).reduce(
  (code, [from, to]) => code.replace(new RegExp(`from '${ from.replace(/[./@]/g, (c) => `\\${ c }`) }';`, 'g'), `from './${ to }';`),
  stripTypeScriptTypes(read('live-feed.ts')),
));

let copies = 0;

/** A fresh copy of the gate, the feed and live reload for one bundle on one page, built for `channel`. */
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

    return { gate, feed };
  } finally {
    if (before === undefined) {
      delete process.env.DEV_CHANNEL;
    } else {
      process.env.DEV_CHANNEL = before;
    }
  }
}

/** The page's globals, Chrome's timers, a clock the test moves, and the stubs' record. */
function onPage(p, { admin = true } = {}) {
  const timers = chromeTimers(p.log);
  const shell = shellStore({ admin });
  const realNow = Date.now;
  let now = realNow();

  Date.now = () => now;
  globalThis.window = p.window;
  globalThis.document = p.document;
  globalThis.require = (what) => {
    assert.equal(what, './package.json');

    return PKG_JSON;
  };
  globalThis.__lr = {
    watches: [], fetched: [], handOffs: [], store: shell.store,
  };

  return {
    timers,
    stubs:    globalThis.__lr,
    internal: { store: shell.store, app: {} },
    advance(ms) {
      now += ms;
    },
    /** One /live push to the page's one watch. */
    push(rec) {
      const live = globalThis.__lr.watches.filter((w) => w.on && w.path === '/live');

      assert.equal(live.length, 1, 'the page follows /live once');
      live[0].fn(rec);
    },
    done() {
      Date.now = realNow;
      timers.restore();
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.require;
      delete globalThis.__lr;
    },
  };
}

/** A live tab running build `build`: the live bundle claimed the page, the stable gate stepped aside and drew the badge. */
async function liveTab(p, tab, build = 3) {
  const live = await bundleFor('live');
  const stable = await bundleFor('stable');

  p.addScript(LIVE_LIBRARY);
  p.window.__devLiveConfig = { build };
  assert.equal(live.gate.liveMayStart(tab.internal), true);
  p.window[LIVE_LIBRARY] = { default() {} };
  assert.equal(stable.gate.stableMayStart(tab.internal), false);
  assert.equal(p.pill()?.state, 'live');
  live.feed.startLiveFeed();

  return live;
}

/** A box on the page, as much of an element as live-reload.ts reads. */
function box(tagName, { value = '', type = 'text', dialog = false, className = '' } = {}) {
  return {
    tagName, type, value, className, isConnected: true, isContentEditable: false,
    closest(selector) {
      assert.equal(selector, 'dialog, [role="dialog"], [aria-modal="true"]');

      return dialog ? {} : null;
    },
  };
}

const badgeOf = (p) => p.elements.get('dev-channel-pill');
const typeInto = (p, el) => p.docListeners.input.forEach((fn) => fn({ type: 'input', target: el }));

test('an admin\'s live tab follows /live for the reload alone, and reloads once onto a new build, noting it tried', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    await liveTab(p, tab, 3);
    tab.push(record({ serving: 3, plugin: 'absent' }));
    assert.equal(p.log.reloads, 0, 'the build it runs');
    assert.deepEqual(tab.stubs.fetched, [], 'a live build never creates the UIPlugin');
    assert.deepEqual(tab.stubs.handOffs, [], 'nor hands the release on');
    tab.push(record({ serving: 4 }));
    assert.equal(p.log.reloads, 1);
    assert.equal(p.stored.get(TRIED), '4');
    assert.equal(p.stored.get('dev.channel'), 'live', 'still a live tab');
    assert.ok(p.stored.get('dev.channel.reload'), 'the gate\'s own reload, marked as every one is');
    // The page came back still on #3 (here, the same page): #4 is not tried again.
    tab.push(record({ serving: 4 }));
    assert.equal(p.log.reloads, 1);
    tab.push(record({ serving: 5 }));
    assert.equal(p.log.reloads, 2);
    assert.equal(p.stored.get(TRIED), '5');
  } finally {
    tab.done();
  }
});

test('a hidden tab reloads when shown, once for however many builds came; a compiling build is waited for', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    await liveTab(p, tab, 3);
    p.setVisible(false);
    tab.push(record({ serving: 4 }));
    tab.push(record({ serving: 5 }));
    assert.equal(p.log.reloads, 0);
    assert.equal(tab.timers.pending.size, 0, 'nothing polls while hidden');
    p.setVisible(true);
    assert.equal(p.log.reloads, 1);
    assert.equal(p.stored.get(TRIED), '5');

    tab.push(record({ serving: 6, build: 7, state: 'building' }));
    assert.equal(p.log.reloads, 1, 'not onto #6 while #7 compiles');
    assert.equal(tab.timers.pending.size, 0, 'the end of a build comes with its push');
    tab.push(record({ serving: 7 }));
    assert.equal(p.log.reloads, 2);
    assert.equal(p.stored.get(TRIED), '7');
  } finally {
    tab.done();
  }
});

test('never under the person: unsent text, a field with text, a Rancher form, a key just now; the badge says the waits that last', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    await liveTab(p, tab, 3);
    // A message half written in the composer, focus since moved elsewhere.
    const composer = box('TEXTAREA', { value: 'half a messa' });

    typeInto(p, composer);
    tab.advance(LIVE_RELOAD_IDLE_MS);
    tab.push(record({ serving: 4 }));
    assert.equal(p.log.reloads, 0);
    assert.equal(badgeOf(p).textContent, 'Live ↻');
    assert.match(badgeOf(p).dataset.tip, /^#4 is ready: this tab loads it when the text you typed is sent or cleared\. Click to go back to stable\.$/);
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 0, 'still there');
    // Sent: the composer is empty, and focus is still in it, which is no reason to wait.
    composer.value = '';
    p.document.activeElement = composer;
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 1);

    // A field with text in it, focused; a search box typed into elsewhere is no wait.
    const filter = box('INPUT', { value: 'lte-' });

    typeInto(p, filter);
    p.document.activeElement = box('INPUT', { value: 'abc' });
    tab.advance(LIVE_RELOAD_IDLE_MS);
    tab.push(record({ serving: 5 }));
    assert.equal(p.log.reloads, 1);
    assert.match(badgeOf(p).dataset.tip, /when you leave the field you are typing in/);
    p.document.activeElement = null;
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 2, 'the filter outside a dialog held nothing up');
    assert.equal(badgeOf(p).textContent, 'Live ↻', 'a reloading page keeps its words; the next load draws the badge anew');

    // An input typed into in a dialog (a token in Settings) holds it, until the dialog goes.
    const token = box('INPUT', { value: 'secret', type: 'password', dialog: true });

    typeInto(p, token);
    tab.advance(LIVE_RELOAD_IDLE_MS);
    tab.push(record({ serving: 6 }));
    assert.equal(p.log.reloads, 2);
    token.isConnected = false;
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 3);

    // A key just now: a moment, and the badge says nothing for it.
    p.docListeners.keydown.forEach((fn) => fn({ type: 'keydown' }));
    tab.push(record({ serving: 7 }));
    assert.equal(p.log.reloads, 3);
    assert.equal(badgeOf(p).textContent, 'Live', 'a wait over in seconds is not worth the badge');
    tab.advance(LIVE_RELOAD_IDLE_MS);
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 4);

    // A terminal's keys are the shell's: xterm's textarea never holds a reload.
    typeInto(p, box('TEXTAREA', { value: 'ls', className: 'xterm-helper-textarea' }));
    tab.advance(LIVE_RELOAD_IDLE_MS);
    tab.push(record({ serving: 8 }));
    assert.equal(p.log.reloads, 5);
  } finally {
    tab.done();
  }
});

test('a Rancher form holds the reload until the person leaves it', async() => {
  const p = page({ url: '/dashboard/c/local/explorer/configmap/create', storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    await liveTab(p, tab, 3);
    tab.push(record({ serving: 4 }));
    assert.equal(p.log.reloads, 0);
    assert.match(badgeOf(p).dataset.tip, /when you leave this form/);
    p.window.history.replaceState(null, '', '/dashboard/c/local/explorer/configmap');
    tab.timers.elapse(LIVE_RELOAD_RECHECK_MS);
    assert.equal(p.log.reloads, 1);
  } finally {
    tab.done();
  }
});

test('no reload when the tab cannot keep the note of what it tried: the note is what stops a loop', async() => {
  const p = page({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(p);

  try {
    await liveTab(p, tab, 3);
    const set = p.stored.set.bind(p.stored);

    p.stored.set = (key, value) => (key === TRIED ? p.stored : set(key, value));
    tab.push(record({ serving: 4 }));
    assert.equal(p.log.reloads, 0);
  } finally {
    tab.done();
  }
});

test('a tab that fell back goes live again on a build it has not tried, once the UIPlugin is there', async() => {
  // The gate notes the build that threw: live claimed #5 and threw while starting.
  const p0 = page({ storage: { 'dev.channel': 'live' } });
  const tab0 = onPage(p0);

  try {
    const live = await bundleFor('live');
    const stable = await bundleFor('stable');

    p0.addScript(LIVE_LIBRARY);
    p0.window.__devLiveConfig = { build: 5 };
    assert.equal(live.gate.liveMayStart(tab0.internal), true);
    live.gate.noteLiveFailure(new Error('boom'));
    p0.window[LIVE_LIBRARY] = { default() {} };
    assert.equal(stable.gate.stableMayStart(tab0.internal), false);
    assert.equal(p0.log.reloads, 1, 'the fallback\'s one reload');
    assert.equal(p0.stored.get(TRIED), '5', 'the build it fell back from');
    assert.match(p0.stored.get('dev.channel.fallback'), /boom/);
  } finally {
    tab0.done();
  }

  // The load after it: stable, with the note; its admin feed follows /live.
  const p = page({ storage: { 'dev.channel': 'live', 'dev.channel.fallback': 'the live build failed to start: boom', [TRIED]: '5' } });
  const tab = onPage(p);

  try {
    const stable = await bundleFor('stable');

    assert.equal(stable.gate.stableMayStart(tab.internal), true);
    stable.feed.startLiveFeed();
    tab.push(record({ serving: 5 }));
    assert.equal(p.log.reloads, 0, 'the build that threw');
    tab.push(record({ serving: 6, plugin: 'absent' }));
    assert.equal(p.log.reloads, 0, 'no live UIPlugin yet');
    tab.push(record({ serving: 6 }));
    assert.equal(p.log.reloads, 1);
    assert.equal(p.stored.get('dev.channel'), 'live');
    assert.equal(p.stored.get('dev.channel.fallback'), undefined, 'the note goes, as Live in the Dev menu takes it');
    assert.equal(p.stored.get(TRIED), '6');
    assert.equal(tab.stubs.handOffs.length, 3, 'the stable tab still hands every push to the release');
  } finally {
    tab.done();
  }
});

test('a stable tab that wants stable listens for nothing and never reloads; a non-admin\'s live tab follows nothing', async() => {
  const p = page();
  const tab = onPage(p);

  try {
    const stable = await bundleFor('stable');

    assert.equal(stable.gate.stableMayStart(tab.internal), true);
    stable.feed.startLiveFeed();
    tab.push(record({ serving: 9 }));
    assert.equal(p.log.reloads, 0);
    assert.deepEqual(Object.keys(p.docListeners), [], 'no listener for keys, clicks or input');
  } finally {
    tab.done();
  }

  const p2 = page({ storage: { 'dev.channel': 'live' } });
  const tab2 = onPage(p2, { admin: false });

  try {
    const live = await bundleFor('live');

    p2.addScript(LIVE_LIBRARY);
    p2.window.__devLiveConfig = { build: 3 };
    assert.equal(live.gate.liveMayStart(tab2.internal), true);
    live.feed.startLiveFeed();
    assert.deepEqual(tab2.stubs.watches, [], 'decision 5: the live section and its watch are admins\'');
  } finally {
    tab2.done();
  }
});

// ── 3. Static ───────────────────────────────────────────────────────────────────────────────────

test('live-reload.ts keeps no browser host function as a property and calls timers bare; the live tab\'s watch hands nothing to the release', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|fetch|queueMicrotask|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|getItem|setItem|removeItem|getElementById|createElement|open|closest';
  const code = read('live-reload.ts').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

  assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), 'a host function kept as a value');
  assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, 'a timer called as a method');
  assert.doesNotMatch(code, /drawPill|dev-channel-pill|createElement/, 'the badge is the gate\'s: live reload only words it, through noteOnBadge');

  const feed = read('live-feed.ts');
  const asLive = feed.slice(feed.indexOf('function followAsLiveTab('), feed.indexOf('\n}\n', feed.indexOf('function followAsLiveTab(')));

  assert.match(asLive, /liveReloadSeen\(record\);/);
  assert.doesNotMatch(asLive, /releaseHandOff|ensureLivePlugin/);
  assert.match(feed, /if \(CHANNEL === 'live'\) \{\n\s+whenAdmin\(followAsLiveTab\);/);
});
