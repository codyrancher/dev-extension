// Live dev Phase 2's Chrome rig: the entry gate (index.ts, channel.ts) run the way Chrome runs it, against the
// real bundles, through a fake of @rancher/shell 3.0.11's plugin loader. Not a test file: it needs Chrome, so
// scripts/livedev-p2-rig.sh builds the bundles and runs this in the Playwright image, and it prints what it
// saw and exits 1 when a scenario does not hold.
//
//   node livedev-p2-rig.mjs --out <dir with stable/, live/, live-config/, base/> --modules <node_modules>
//
// The fake loader is the shell's own text: loadPluginAsync and loadAsync are read out of
// @rancher/shell/core/extension-manager-impl.js and put into the page as they are, so the script elements,
// their `async`, the id check that skips a plugin already on the page, `default(plugin, internal)` called
// from the load event and the error path are Rancher's. Around them, what the shell does and in its order:
// the boot lists the plugins and loads them all in one forEach, the app mounts, the router's first
// navigation marks a person with a session signed in; a local login sets the auth header, loads the plugins
// a second time and only then navigates (pages/auth/login.vue). The store is a stand-in with the two
// getters the gate reads.
//
// Each scenario runs in a fresh browser context and records, from before any script runs: every
// setTimeout and setInterval with the bundle that registered it (from the stack: each bundle is served
// from its own path), every <style> with the bundle that made it, what each bundle's plugin object was
// asked to register, page errors, and every write the page sent. Then it reads window.__devChannel, the
// pill, the URL and sessionStorage.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const OUT = arg('--out', '/out');
const MODULES = arg('--modules', path.join(here, '..', '..', '..', 'node_modules'));
const CHROME = arg('--chrome', fs.readdirSync('/ms-playwright').filter((d) => /^chromium-\d+$/.test(d)).map((d) => `/ms-playwright/${ d }/chrome-linux/chrome`)[0]);
const VERSION = process.env.RIG_VERSION || JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version;
const ONLY = (process.env.RIG_ONLY || '').split(',').filter(Boolean);
const PORT = 18300;
const SERVE_PORT = 18321;
const CDP_PORT = 9555;
const ORIGIN = `http://127.0.0.1:${ PORT }`;
const STABLE_ID = `dev-extension-${ VERSION }`;
const LIVE_ID = 'dev-extension-live-1.0.0';
const WATCHDOG_MS = 20_000;
const NOT_RUNNING = 'the live build is not running';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── The shell's loader, as the shell has it ──────────────────────────────────────────────────────

const managerSource = fs.readFileSync(path.join(MODULES, '@rancher/shell/core/extension-manager-impl.js'), 'utf8');
const loaderStart = managerSource.indexOf('    loadPluginAsync(plugin) {');
const loaderEnd = managerSource.indexOf('    /**\n     * Load the builtin extensions');

if (loaderStart < 0 || loaderEnd < loaderStart || !managerSource.slice(loaderStart, loaderEnd).includes('loadAsync(id, mainFile) {')) {
  console.error('rig: the shell\'s loadPluginAsync and loadAsync were not where 3.0.11 has them');
  process.exit(2);
}
const SHELL_LOADER = managerSource.slice(loaderStart, loaderEnd);
const shellVersion = JSON.parse(fs.readFileSync(path.join(MODULES, '@rancher/shell/package.json'), 'utf8')).version;

/**
 * The page's own half of the shell: the store's stand-in, the plugin object that records what it is asked,
 * the boot, the mount and first navigation, and the local login. `/*SHELL_LOADER*\/` is the shell's text.
 */
const SHELL_JS = String.raw`(function () {
  'use strict';
  const S = window.__rigScenario;
  const rig = window.__rig;
  const UI_PLUGIN_BASE_URL = '/v1/uiplugins';
  const DEVELOPER_LOAD_NAME_SUFFIX = '-developer-load';
  let _lastLoaded = 0;
  const plugins = {};
  const auth = { loggedIn: false, fromHeader: null };
  const watchers = [];
  const getters = new Proxy({}, { get: (t, key) => (key === 'auth/loggedIn' ? auth.loggedIn : key === 'auth/fromHeader' ? auth.fromHeader : undefined) });
  const store = {
    getters,
    state: {},
    watch(fn, cb) {
      const w = { fn, cb, last: fn(store.state, getters) };
      watchers.push(w);
      return () => { const at = watchers.indexOf(w); if (at >= 0) watchers.splice(at, 1); };
    },
    dispatch(type) { rig.dispatched.push(String(type)); return Promise.resolve(); },
    commit(type) { rig.committed.push(String(type)); },
  };
  // Vue runs a watcher's callback after the change, in a microtask: so does this.
  function setAuth(patch) {
    Object.assign(auth, patch);
    Promise.resolve().then(() => {
      for (const w of watchers.slice()) {
        const now = w.fn(store.state, getters);
        if (now !== w.last) { const was = w.last; w.last = now; w.cb(now, was); }
      }
    });
  }
  function summary(value, depth) {
    if (typeof value === 'function') return 'fn';
    if (!value || typeof value !== 'object') return value === undefined ? 'undefined' : value;
    if (depth > 3) return '…';
    if (Array.isArray(value)) return value.map((v) => summary(v, depth + 1));
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = summary(value[key], depth + 1);
    return out;
  }
  class Plugin {
    constructor(id) {
      const calls = rig.plugins[id] = [];
      const target = { id, name: id };
      return new Proxy(target, {
        get(t, key) {
          if (key in t) return t[key];
          if (typeof key === 'symbol' || key === 'then' || key === 'toJSON') return undefined;
          return (...args) => { calls.push([String(key)].concat(args.map((a) => summary(a, 0)))); };
        },
        set(t, key, value) { calls.push(['set ' + String(key), summary(value, 0)]); t[key] = value; return true; },
      });
    }
  }
  const app = { router: null };
  const $extension = {
    internal() {
      return { app, store, $axios: null, redirect() {}, plugins: this };
    },

/*SHELL_LOADER*/
    applyPlugin(plugin) { rig.applied.push(plugin.id); },
  };
  // plugins/plugin.js: every listed plugin in one synchronous forEach, then wait for them all.
  async function loadPlugins(entries) {
    const hash = {};
    entries.forEach((plugin) => { hash[plugin.name] = $extension.loadPluginAsync(plugin); });
    const names = Object.keys(hash);
    const settled = await Promise.allSettled(names.map((name) => hash[name]));
    settled.forEach((res, i) => { if (res.status === 'rejected') rig.loadErrors.push(names[i] + ': ' + String(res.reason && res.reason.message)); });
  }
  function mount() {
    // What Vue leaves on the element it mounted, as much of it as page code reads: the store, and the
    // context overlay.ts and page-marks.ts copy into the apps they mount.
    document.getElementById('app').__vue_app__ = {
      _context: { components: {}, directives: {}, provides: {}, mixins: [] },
      config: { globalProperties: { $store: store, $extension: $extension, $plugin: $extension } },
    };
  }
  async function boot() {
    const boots = Number(sessionStorage.getItem('rig.boots') || 0) + 1;
    sessionStorage.setItem('rig.boots', String(boots));
    const signedIn = !!S.signedIn || sessionStorage.getItem('rig.signedIn') === '1';
    // The listing's answer carries X-Api-Cattle-Auth, which the store keeps before any plugin runs.
    auth.fromHeader = signedIn ? 'true' : 'false';
    await loadPlugins(signedIn ? S.listing.signedIn : S.listing.anonymous);
    mount();
    // The router's first navigation: its guard marks a person with a session signed in.
    if (signedIn) setAuth({ loggedIn: true });
    window.__rigBooted = true;
  }
  // pages/auth/login.vue, a local login: the session, the second loadPlugins, then the navigation.
  window.rigLogin = async function () {
    sessionStorage.setItem('rig.signedIn', '1');
    auth.fromHeader = 'true';
    await loadPlugins(S.listing.signedIn);
    setAuth({ loggedIn: true });
    window.__rigLoggedIn = true;
  };
  boot();
})();
`.replace('/*SHELL_LOADER*/', () => SHELL_LOADER);

/** Run before any of the page's scripts, in every document of the scenario (a reload too). */
function instrument(scenario) {
  return `(() => {
  window.__rigScenario = ${ JSON.stringify(scenario) };
  const rig = window.__rig = { timers: [], cleared: [], plugins: {}, applied: [], dispatched: [], committed: [], loaded: [], loadErrors: [], errors: [] };
  Error.stackTraceLimit = 100;
  // Which bundle is on the stack: each is served from a path of its own.
  const by = () => {
    const m = /\\/plugin\\/(stable|base)\\/|\\/(live|live-raw|live-declining)\\//.exec(String(new Error().stack || ''));
    return m ? (m[1] || 'live') : 'page';
  };
  // Kept one by one and called with the caller's own this, so a call Chrome would refuse is still refused.
  const st = window.setTimeout, si = window.setInterval, ct = window.clearTimeout, ci = window.clearInterval;
  window.setTimeout = function (fn, ms) { const id = st.apply(this, arguments); rig.timers.push({ kind: 'timeout', by: by(), ms: Number(ms) || 0, id }); return id; };
  window.setInterval = function (fn, ms) { const id = si.apply(this, arguments); rig.timers.push({ kind: 'interval', by: by(), ms: Number(ms) || 0, id }); return id; };
  window.clearTimeout = function (id) { rig.cleared.push({ by: by(), id }); return ct.apply(this, arguments); };
  window.clearInterval = function (id) { rig.cleared.push({ by: by(), id }); return ci.apply(this, arguments); };
  const ce = Document.prototype.createElement;
  Document.prototype.createElement = function (tag) {
    const el = ce.apply(this, arguments);
    if (String(tag).toLowerCase() === 'style' || String(tag).toLowerCase() === 'link') el.setAttribute('data-rig-by', by());
    return el;
  };
  window.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t !== window && t.tagName) rig.errors.push({ kind: 'resource', what: t.tagName + ' ' + (t.src || t.href || '') });
    else rig.errors.push({ kind: 'error', what: String(e.message || '').slice(0, 300), where: String(e.filename || '').replace(/^.*\\//, '') });
  }, true);
  window.addEventListener('unhandledrejection', (e) => rig.errors.push({ kind: 'rejection', what: String((e.reason && (e.reason.message || e.reason)) || '').slice(0, 300) }));
  // The order the plugins' scripts finished loading in: captured on the document, before the script's own onload.
  document.addEventListener('load', (e) => { const t = e.target; if (t && t.tagName === 'SCRIPT' && t.dataset.purpose === 'extension') rig.loaded.push(t.id); }, true);
})();`;
}

// ── The server: the rig page, the bundles, and a record of every other request ───────────────────

const requests = [];
const TYPES = { '.js': 'application/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>gate rig</title>
<script src="/rig/vendor/vue.js"></script><script src="/rig/vendor/js-yaml.js"></script><script src="/rig/vendor/jszip.js"></script>
<script>window.__jsyaml = window.jsyaml; window.__jszip = window.JSZip;</script>
</head><body><div id="app"></div><script src="/rig/shell.js"></script></body></html>`;
// A live entry that runs and never claims the page: what a live build whose gate declines looks like to the stable gate.
const DECLINING = `window[${ JSON.stringify(LIVE_ID) }] = { default: function () {} };`;
const currentLive = () => JSON.parse(fs.readFileSync(path.join(OUT, 'live', 'current.json'), 'utf8')).build;

function sendFile(res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not here"}');

    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async(req, res) => {
  const url = new URL(req.url, ORIGIN);
  const delay = Number(url.searchParams.get('delay')) || 0;
  const p = decodeURIComponent(url.pathname);

  if (delay) {
    await wait(delay);
  }
  if (p === '/rig/page.html') {
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' });
    res.end(PAGE);
  } else if (p === '/rig/shell.js') {
    res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' });
    res.end(SHELL_JS);
  } else if (p === '/rig/vendor/vue.js') {
    sendFile(res, path.join(MODULES, 'vue/dist/vue.global.prod.js'));
  } else if (p === '/rig/vendor/js-yaml.js') {
    sendFile(res, path.join(MODULES, 'js-yaml/dist/js-yaml.min.js'));
  } else if (p === '/rig/vendor/jszip.js') {
    sendFile(res, path.join(MODULES, 'jszip/dist/jszip.min.js'));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/stable/`)) {
    sendFile(res, path.join(OUT, 'stable', path.basename(p)));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/base/`)) {
    sendFile(res, path.join(OUT, 'base', path.basename(p)));
  } else if (p === '/live-raw/entry.js') {
    sendFile(res, path.join(OUT, 'live', 'builds', String(currentLive()), 'entry.js'));
  } else if (p.startsWith('/live-raw/')) {
    sendFile(res, path.join(OUT, 'live', 'files', p.slice('/live-raw/'.length)));
  } else if (p === '/live-declining/entry.js') {
    res.writeHead(200, { 'content-type': TYPES['.js'] });
    res.end(DECLINING);
  } else if (p.startsWith('/live/')) {
    // The tool's own server, with its wrapper: what Phase 3 serves through Rancher's proxy.
    const upstream = http.request({ host: '127.0.0.1', port: SERVE_PORT, path: p.slice('/live'.length), method: req.method, headers: { 'accept-encoding': 'identity' } }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });

    upstream.on('error', () => res.writeHead(502).end());
    upstream.end();
  } else {
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"the rig serves nothing here"}');
  }
});

// ── CDP ───────────────────────────────────────────────────────────────────────────────────────────

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const waiting = new Map();
  const listeners = [];
  let n = 0;

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);

    if (m.id && waiting.has(m.id)) {
      const [resolve, reject] = waiting.get(m.id);

      waiting.delete(m.id);
      m.error ? reject(new Error(`${ m.error.message } ${ m.error.data || '' }`)) : resolve(m.result);
    } else if (m.method) {
      for (const fn of listeners) {
        fn(m);
      }
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++n;

    waiting.set(id, [resolve, reject]);
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });

  return { send, on: (fn) => listeners.push(fn), close: () => ws.close() };
}

function pageOf(browser, sessionId) {
  const events = [];

  browser.on((m) => {
    if (m.sessionId === sessionId) {
      events.push(m);
    }
  });
  const send = (method, params) => browser.send(method, params, sessionId);
  // A page in the middle of a reload answers nothing; asking again is the wait.
  const js = async(expression) => {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });

        if (!r.exceptionDetails) {
          return r.result.value;
        }
      } catch (e) {
        // The context went away with the document.
      }
      await wait(100);
    }

    return undefined;
  };
  const until = async(expression, ms) => {
    const t0 = Date.now();

    while (Date.now() - t0 < ms) {
      if (await js(`!!(${ expression })`)) {
        return Date.now() - t0;
      }
      await wait(100);
    }

    return -1;
  };

  return { send, js, until, events };
}

// ── The scenarios ─────────────────────────────────────────────────────────────────────────────────

const stableEntry = (delay = 0, dir = 'stable') => ({
  name: 'dev-extension', version: VERSION, endpoint: '', metadata: { main: `${ dir }/${ STABLE_ID }.umd.min.js${ delay ? `?delay=${ delay }` : '' }` },
});
const liveEntry = (delay = 0, road = 'live-raw') => ({
  name: 'dev-extension-live', version: '1.0.0', endpoint: `/${ road }/entry.js${ delay ? `?delay=${ delay }` : '' }`, metadata: { direct: 'true' },
});
const SLOW = 2500;

/*
 * Each: the listing anonymous and signed in, whether the boot has a session, the URL's query, the steps
 * after the boot, and what must hold. `stable` and `live` name the bundle that must have started its
 * product (`one`) and the one that must have started nothing (`other`).
 */
const SCENARIOS = [
  {
    name: 'base-stable', why: '0.3.804 without the gate, a stable tab: the registrations a stable tab makes today',
    signedIn: true, listing: { signedIn: [stableEntry(0, 'base')] }, one: 'base',
  },
  {
    name: 'stable-stable-first', why: 'a stable tab, both plugins listed, the stable bundle downloaded first',
    signedIn: true, listing: { signedIn: [stableEntry(0), liveEntry(SLOW)] }, one: 'stable', other: 'live', order: ['stable', 'live'],
    channel: { active: 'stable', wanted: 'stable' }, pill: null, sameAsBase: true, writes: 'some',
  },
  {
    name: 'stable-live-first', why: 'a stable tab, both listed, the live bundle downloaded first',
    signedIn: true, listing: { signedIn: [stableEntry(SLOW), liveEntry(0)] }, one: 'stable', other: 'live', order: ['live', 'stable'],
    channel: { active: 'stable', wanted: 'stable' }, pill: null, sameAsBase: true,
  },
  {
    name: 'live-stable-first', why: '?dev-channel=live, both listed, the stable bundle downloaded first: stable waits, live starts',
    signedIn: true, query: '?dev-channel=live&keep=1', listing: { signedIn: [stableEntry(0), liveEntry(SLOW)] }, one: 'live', other: 'stable', order: ['stable', 'live'],
    channel: { active: 'live', wanted: 'live' }, pill: 'live', url: '/rig/page.html?keep=1', stored: 'live', watchdogCleared: true, sameAsBase: true, writes: 'none',
  },
  {
    name: 'live-live-first', why: 'a live tab, both listed, the live bundle downloaded first',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(SLOW), liveEntry(0)] }, one: 'live', other: 'stable', order: ['live', 'stable'],
    channel: { active: 'live', wanted: 'live' }, pill: 'live', url: '/rig/page.html', stored: 'live', writes: 'none',
  },
  {
    name: 'live-not-running', why: 'a live tab with no live plugin listed (Phase 2 as released): stable starts at once and says so; kept across a reload',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0)] }, one: 'stable',
    channel: { active: 'stable', wanted: 'live', fallback: NOT_RUNNING }, pill: 'off', pillText: NOT_RUNNING, stored: 'live', sameAsBase: true, reloadKeeps: true,
  },
  {
    name: 'stable-login', why: 'a stable tab on the login page, then a local login whose second loadPlugins lists the live plugin',
    signedIn: false, listing: { anonymous: [stableEntry(0)], signedIn: [stableEntry(0), liveEntry(0)] }, login: true, one: 'stable', other: 'live',
    channel: { active: 'stable', wanted: 'stable' }, pill: null, sameAsBase: true,
  },
  {
    name: 'live-login', why: 'a live tab on the login page: nothing starts; after a local login the live plugin arrives and starts',
    signedIn: false, query: '?dev-channel=live', listing: { anonymous: [stableEntry(0)], signedIn: [stableEntry(0), liveEntry(0)] }, login: true, one: 'live', other: 'stable',
    beforeLogin: { products: [], pill: 'signin' }, channel: { active: 'live', wanted: 'live' }, pill: 'live', writes: 'none',
  },
  {
    name: 'live-login-not-running', why: 'a live tab on the login page, a local login with no live plugin: one reload, then stable with the reason',
    signedIn: false, query: '?dev-channel=live', listing: { anonymous: [stableEntry(0)], signedIn: [stableEntry(0)] }, login: true, one: 'stable',
    beforeLogin: { products: [], pill: 'signin' }, reloads: 1, channel: { active: 'stable', wanted: 'live', fallback: NOT_RUNNING }, pill: 'fallback', pillText: NOT_RUNNING, stored: 'live', storedFallback: NOT_RUNNING,
  },
  {
    name: 'live-entry-fails', why: 'a live tab whose live entry does not load (404), stable first: one reload, then stable with the reason',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0), { ...liveEntry(SLOW), endpoint: `/live-missing/entry.js?delay=${ SLOW }` }] }, one: 'stable',
    reloads: 1, channel: { active: 'stable', wanted: 'live', fallback: 'the live build could not be loaded' }, pill: 'fallback', stored: 'live',
  },
  {
    name: 'live-declines-stable-first', why: 'a live tab whose live entry runs and never starts, stable first: stable waits, then one reload to stable',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0), liveEntry(SLOW, 'live-declining')] }, one: 'stable',
    reloads: 1, channel: { active: 'stable', wanted: 'live', fallback: 'the live build did not start' }, pill: 'fallback', stored: 'live',
  },
  {
    name: 'live-declines-live-first', why: 'the same with the live entry first: stable starts in place, no reload',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(SLOW), liveEntry(0, 'live-declining')] }, one: 'stable',
    reloads: 0, channel: { active: 'stable', wanted: 'live', fallback: 'the live build did not start' }, pill: 'fallback', stored: 'live',
  },
  {
    name: 'live-back-to-stable', why: 'a live tab with no live plugin, then the pill\'s Stable ↩: one reload, a stable tab with no pill',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0)] }, one: 'stable', pressStable: true,
    reloads: 1, channel: { active: 'stable', wanted: 'stable' }, pill: null, stored: 'stable',
  },
  {
    name: 'wrapped-stable', why: 'a stable tab with the live entry served by the tool\'s own serve.js wrapper: the branch\'s code is not even evaluated',
    signedIn: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] }, one: 'stable', other: 'live',
    channel: { active: 'stable', wanted: 'stable' }, pill: null, wrapperEmpty: true,
  },
  {
    name: 'wrapped-live', why: 'a live tab through the serve.js wrapper: live starts, the pill says its build',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0), liveEntry(SLOW, 'live')] }, one: 'live', other: 'stable',
    channel: { active: 'live', wanted: 'live' }, pill: 'live', pillText: 'LIVE #', watchdogCleared: true, writes: 'none',
  },
];

const SNAPSHOT = `(() => {
  const r = window.__rig || {};
  const pill = document.getElementById('dev-channel-pill');
  return {
    url: location.pathname + location.search,
    channel: window.__devChannel === undefined ? null : JSON.parse(JSON.stringify(window.__devChannel)),
    stored: { channel: sessionStorage.getItem('dev.channel'), fallback: sessionStorage.getItem('dev.channel.fallback') },
    boots: Number(sessionStorage.getItem('rig.boots') || 0),
    pill: pill ? { state: pill.dataset.state, text: (pill.querySelector('[data-part=text]') || pill).textContent, buttons: [...pill.querySelectorAll('button')].map((b) => b.dataset.action) } : null,
    plugins: r.plugins || {},
    applied: r.applied || [],
    styles: [...document.querySelectorAll('style, link[rel=stylesheet]')].map((s) => s.getAttribute('data-rig-by') || 'unknown'),
    timers: r.timers || [], cleared: (r.cleared || []).map((c) => c.id),
    errors: r.errors || [], loaded: r.loaded || [], loadErrors: r.loadErrors || [],
    liveGlobal: window[${ JSON.stringify(LIVE_ID) }] ? Object.keys(window[${ JSON.stringify(LIVE_ID) }]).sort().join(',') : null,
    liveDefault: window[${ JSON.stringify(LIVE_ID) }] ? String(window[${ JSON.stringify(LIVE_ID) }].default).replace(/\s+/g, ' ').slice(0, 60) : null,
  };
})()`;

const bundleOf = (id) => (id === LIVE_ID ? 'live' : 'stable');

async function runScenario(browser, sc) {
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const page = pageOf(browser, sessionId);
  const console_ = [];

  browser.on((m) => {
    if (m.sessionId === sessionId && m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      console_.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    }
  });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: instrument({ signedIn: sc.signedIn, listing: { anonymous: [], signedIn: [], ...sc.listing } }) });
  requests.length = 0;
  const t0 = Date.now();

  await page.send('Page.navigate', { url: `${ ORIGIN }/rig/page.html${ sc.query || '' }` });
  const booted = await page.until('window.__rigBooted === true', 30_000);
  const out = { name: sc.name, why: sc.why, bootedMs: booted };

  // Long enough for the gate's own waits to show, and for the product's first timers.
  await wait(1500);
  if (sc.login) {
    out.beforeLogin = await page.js(SNAPSHOT);
    await page.js('window.rigLogin()');
    await page.until('window.__rigLoggedIn === true || window.__rigBooted === true && Number(sessionStorage.getItem("rig.boots")) > 1', 30_000);
    await wait(1500);
  }
  if (sc.pressStable) {
    out.beforePress = await page.js(SNAPSHOT);
    await page.js('document.querySelector(\'#dev-channel-pill [data-action="stable"]\').click()');
  }
  if (sc.reloads || sc.pressStable) {
    await page.until(`Number(sessionStorage.getItem('rig.boots')) >= ${ 1 + (sc.reloads || 0) } && window.__rigBooted === true`, 40_000);
    await wait(2000);
  }
  out.after = await page.js(SNAPSHOT);
  if (sc.reloadKeeps) {
    await page.send('Page.reload');
    await page.until('Number(sessionStorage.getItem(\'rig.boots\')) >= 2 && window.__rigBooted === true', 30_000);
    await wait(1500);
    out.reloaded = await page.js(SNAPSHOT);
  }
  out.ms = Date.now() - t0;
  out.writes = requests.filter((r) => r.method !== 'GET' && r.method !== 'HEAD').map((r) => `${ r.method } ${ r.path }`);
  out.consoleErrors = console_;
  await browser.send('Target.disposeBrowserContext', { browserContextId });

  return out;
}

// ── What must hold ────────────────────────────────────────────────────────────────────────────────

function judge(sc, out, base) {
  const fails = [];
  const check = (ok, what) => {
    if (!ok) {
      fails.push(what);
    }
  };
  const s = out.after;

  if (!s) {
    return ['no snapshot'];
  }
  const products = Object.entries(s.plugins).filter(([, calls]) => calls.some((c) => c[0] === 'addProduct')).map(([id]) => (id === LIVE_ID ? 'live' : sc.one === 'base' ? 'base' : 'stable'));

  out.products = products;
  check(products.length === 1 && products[0] === sc.one, `exactly one product, ${ sc.one }'s (got ${ JSON.stringify(products) })`);
  const timersBy = (who) => s.timers.filter((t) => t.by === who);

  out.timersByBundle = Object.fromEntries(['stable', 'live', 'base', 'page'].map((who) => [who, timersBy(who).length]));
  out.stylesByBundle = s.styles.reduce((m, who) => ({ ...m, [who]: (m[who] || 0) + 1 }), {});
  if (sc.other) {
    const theirs = timersBy(sc.other);
    const cleared = new Set(s.cleared);
    // The stable gate's one bound on a live script still downloading, gone the moment it ran.
    const watchdog = theirs.filter((t) => t.kind === 'timeout' && t.ms === WATCHDOG_MS && cleared.has(t.id));
    const rest = theirs.filter((t) => !watchdog.includes(t));

    out.otherTimers = { all: theirs.length, watchdogCleared: watchdog.length };
    check(rest.length === 0, `no timers from ${ sc.other } (got ${ JSON.stringify(rest.slice(0, 5)) })`);
    check(watchdog.length === (sc.watchdogCleared ? 1 : 0), `${ sc.other }'s gate watchdog: ${ sc.watchdogCleared ? 'one, cleared' : 'none' } (got ${ watchdog.length })`);
    check(!s.styles.includes(sc.other), `no <style> from ${ sc.other }`);
    const theirCalls = Object.entries(s.plugins).filter(([id]) => bundleOf(id) === sc.other).flatMap(([, calls]) => calls);

    check(theirCalls.length === 0, `${ sc.other }'s plugin registered nothing (got ${ theirCalls.length } calls)`);
  }
  if (sc.channel) {
    check(JSON.stringify(s.channel) === JSON.stringify(sc.channel), `__devChannel ${ JSON.stringify(sc.channel) } (got ${ JSON.stringify(s.channel) })`);
  }
  if ('pill' in sc) {
    check((s.pill?.state ?? null) === sc.pill, `pill ${ sc.pill } (got ${ JSON.stringify(s.pill) })`);
    if (sc.pill) {
      check(s.pill?.buttons.includes('stable'), 'the pill has Stable ↩');
    }
    if (sc.pill === 'fallback') {
      check(s.pill?.buttons.includes('retry'), 'the pill has Retry live');
    }
  }
  if (sc.pillText) {
    check((s.pill?.text || '').includes(sc.pillText), `pill says "${ sc.pillText }" (got ${ JSON.stringify(s.pill?.text) })`);
  }
  if (sc.url) {
    check(s.url === sc.url, `the URL without ?dev-channel= (got ${ s.url })`);
  }
  if (sc.query) {
    check(!/dev-channel=/.test(s.url), `?dev-channel= taken off the URL (got ${ s.url })`);
  }
  if (sc.stored) {
    check(s.stored.channel === sc.stored, `sessionStorage dev.channel ${ sc.stored } (got ${ s.stored.channel })`);
  }
  if (sc.storedFallback) {
    check(s.stored.fallback === sc.storedFallback, `sessionStorage dev.channel.fallback (got ${ s.stored.fallback })`);
  }
  if (sc.order) {
    const order = s.loaded.map((id) => bundleOf(id));

    check(JSON.stringify(order.slice(0, 2)) === JSON.stringify(sc.order), `downloaded in the order ${ sc.order } (got ${ order })`);
  }
  check(s.boots === 1 + (sc.reloads || 0), `${ sc.reloads || 0 } reload(s) (got ${ s.boots - 1 })`);
  if (sc.beforeLogin) {
    const b = out.beforeLogin;
    const before = Object.entries(b.plugins).filter(([, calls]) => calls.some((c) => c[0] === 'addProduct'));

    check(before.length === sc.beforeLogin.products.length, `before the login: no product (got ${ before.map(([id]) => id) })`);
    check((b.pill?.state ?? null) === sc.beforeLogin.pill, `before the login: pill ${ sc.beforeLogin.pill } (got ${ JSON.stringify(b.pill) })`);
    check(b.styles.filter((w) => w === 'stable' || w === 'live').length === 0, `before the login: no product stylesheet (got ${ JSON.stringify(b.styles) })`);
    check(b.timers.filter((t) => t.by === 'stable' || t.by === 'live').length === 0, `before the login: no product timers (got ${ JSON.stringify(b.timers.filter((t) => t.by !== 'page')) })`);
  }
  if (sc.reloadKeeps) {
    const r = out.reloaded;

    check(r && JSON.stringify(r.channel) === JSON.stringify(sc.channel), `after a reload, __devChannel the same (got ${ JSON.stringify(r?.channel) })`);
    check(r && r.stored.channel === 'live', 'after a reload, sessionStorage still says live');
    check(r && r.pill?.state === sc.pill, 'after a reload, the same pill');
  }
  if (sc.wrapperEmpty) {
    check(s.liveGlobal === 'default' && s.liveDefault === 'function () {}', `the wrapper gave the stable tab an empty live plugin (global ${ s.liveGlobal }: ${ s.liveDefault })`);
  }
  if (sc.sameAsBase && base) {
    const mine = Object.entries(s.plugins).find(([id]) => s.plugins[id].some((c) => c[0] === 'addProduct'))?.[1];

    check(JSON.stringify(mine) === JSON.stringify(base), `the same plugin registrations as the baseline (${ mine?.length } calls against ${ base.length })`);
  }
  if (sc.writes === 'none') {
    check(out.writes.length === 0, `no write from the live product (got ${ JSON.stringify(out.writes.slice(0, 5)) })`);
  }
  if (sc.writes === 'some') {
    check(out.writes.length > 0, 'the stable product\'s installers wrote (the check can see writes)');
  }
  check(!s.errors.some((e) => /Illegal invocation/.test(e.what)) && !out.consoleErrors.some((e) => /Illegal invocation/.test(e)), 'no "Illegal invocation"');

  return fails;
}

// ── Run ───────────────────────────────────────────────────────────────────────────────────────────

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
const serve = spawn(process.execPath, [path.join(OUT, 'live-config', 'serve.js')], {
  env: { ...process.env, LIVE_DIR: path.join(OUT, 'live'), LIVE_PORT: String(SERVE_PORT) }, stdio: ['ignore', 'ignore', 'inherit'],
});
const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', `--remote-debugging-port=${ CDP_PORT }`,
  '--user-data-dir=/tmp/rig-chrome', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
let version = null;

for (let i = 0; i < 100 && !version; i++) {
  await wait(200);
  version = await fetch(`http://127.0.0.1:${ CDP_PORT }/json/version`).then((r) => r.json()).catch(() => null);
}
if (!version) {
  console.error('rig: Chrome did not start');
  process.exit(2);
}
const browser = await cdp(version.webSocketDebuggerUrl);
const results = [];
let failed = 0;
let base = null;

console.log(`rig: ${ version.Browser }, @rancher/shell ${ shellVersion }'s loader, ${ STABLE_ID } (stable and base) and ${ LIVE_ID } build #${ currentLive() }`);
for (const sc of SCENARIOS) {
  if (ONLY.length && !ONLY.includes(sc.name) && sc.name !== 'base-stable') {
    continue;
  }
  const out = await runScenario(browser, sc);
  const fails = judge(sc, out, base);

  if (sc.name === 'base-stable') {
    base = Object.values(out.after.plugins).find((calls) => calls.some((c) => c[0] === 'addProduct')) || null;
    out.baseCalls = base?.length || 0;
  }
  out.fails = fails;
  failed += fails.length ? 1 : 0;
  results.push(out);
  const s = out.after || {};

  console.log(`${ fails.length ? 'FAIL' : 'ok  ' } ${ sc.name }: ${ sc.why }`);
  console.log(`       products ${ JSON.stringify(out.products) } | __devChannel ${ JSON.stringify(s.channel) } | pill ${ s.pill ? `${ s.pill.state } "${ s.pill.text }"` : 'none' } | url ${ s.url } | reloads ${ (s.boots || 1) - 1 }`);
  console.log(`       timers by bundle ${ JSON.stringify(out.timersByBundle) }${ out.otherTimers ? ` (${ sc.other }: ${ JSON.stringify(out.otherTimers) })` : '' } | <style> by bundle ${ JSON.stringify(out.stylesByBundle) } | writes ${ out.writes.length } | load order ${ JSON.stringify((s.loaded || []).map((id) => (sc.one === 'base' ? 'base' : bundleOf(id)))) } | ${ out.ms } ms`);
  if (out.baseCalls) {
    console.log(`       baseline: ${ out.baseCalls } plugin registrations recorded`);
  }
  if ((s.errors || []).length || (s.loadErrors || []).length) {
    console.log(`       page errors ${ JSON.stringify((s.errors || []).slice(0, 4)) } | load errors ${ JSON.stringify(s.loadErrors) }`);
  }
  for (const f of fails) {
    console.log(`       ✖ ${ f }`);
  }
}
fs.writeFileSync(path.join(OUT, 'rig-results.json'), JSON.stringify({ base: process.env.RIG_BASE || '', version: VERSION, chrome: version.Browser, results }, null, 1));
console.log(failed ? `rig: ${ failed } of ${ results.length } scenarios did not hold` : `rig: all ${ results.length } scenarios hold`);
browser.close();
chrome.kill('SIGKILL');
serve.kill('SIGKILL');
server.close();
process.exit(failed ? 1 : 0);
