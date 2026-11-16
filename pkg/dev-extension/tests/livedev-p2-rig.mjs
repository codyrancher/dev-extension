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
//
// Since live dev Phase 3 the page also runs vue-router, from this checkout's global build, the way shell
// 3.0.11's extendApp drives it (initialize/app-extended.js): the address resolved and kept on the context
// before any plugin runs, the first navigation a replace to that route's fullPath once every plugin has
// loaded, and, where a scenario asks, a later navigation that keeps the query (the shell's applyQuery). That
// is the order that wrote `?dev-channel=` back in the real dashboard (Phase 2's live check). What the rig does
// not model: Rancher's own guards and pages (which of them wrote the address back there was never read), an
// SSO bounce, a cluster switch. Phase 3's scenarios are flows of their own (`script`): the URL against Phase 2's
// bundle and this tree's, a live product that throws at init, the wrapper in a fallen-back tab, the pill's
// offer and Open live tab, and "#2 ready" from a stand-in for dev-api's GET /live.
//
// Since live dev Phase 3b the store has the shell's reactivity (see SHELL_JS): the root state's managementReady is
// reactive and set by a loadManagement that follows the first navigation, and the schemas isAdminUser reads are not
// reactive through `management/schemaFor`, which throws before they load. On that model Phase 3's bundle (0.3.806)
// never offers live, as it did not in Rancher (`pill-offer-p3`). And the page mounts the Dev product's own page
// template, DevShell.vue, from the routes the product that started registered (rigMountShell), so the dropdown's Live
// section is driven as the bundle has it: Start through the tools route, the UIPlugin made once, the switch into a
// live tab and back, and nothing for a non-admin or past a phone's width.
//
// Since live dev Phase 4 the terminal drawer is opened by its own chord (overlay.ts, as a person presses it), so its
// pinned Live tab runs as the bundle has it: the section, Ask's request on the wire, the build log, Changes and Ship
// drawn in Chrome, and a tab hidden by the page's own visibility reading nothing. Since Phase 5b Ship is a button: its
// request on the wire, and the release as /live's `release` moves (`drawer-ship`).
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
// A second serve.js over a copy of the live build, whose number Phase 3's "#2 ready" moves.
const NEWS_PORT = 18322;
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
  // A tab the page opened itself (Open live tab) has no instrumentation of its own: it reads the scenario the
  // first tab left in this context's localStorage, and keeps a record of its own.
  const S = window.__rigScenario || JSON.parse(localStorage.getItem('rig.scenario') || '{}');
  const rig = window.__rig || (window.__rig = { timers: [], cleared: [], plugins: {}, applied: [], dispatched: [], committed: [], loaded: [], loadErrors: [], errors: [] });
  const UI_PLUGIN_BASE_URL = '/v1/uiplugins';
  const DEVELOPER_LOAD_NAME_SUFFIX = '-developer-load';
  let _lastLoaded = 0;
  const plugins = {};
  // The store, with the shell's reactivity (live dev Phase 3b): Vuex 4's store.watch is Vue's watch over the store's
  // state and getters, so this is too, on the page's own Vue. The root state's managementReady and the auth module's
  // state are reactive, as the shell's are. Before loadManagement, management/schemaFor throws, as the shell's does:
  // the gate runs before it, and that throw is what took 0.3.806's offer away. After it, what that function-valued
  // getter reads is kept here outside anything reactive, the worst the shell's schema cache could do, so only a
  // watcher of a reactive value passes. The stand-in this replaces answered at once and re-ran every watcher on any
  // change, which is why 0.3.806's pill passed here and drew nothing in Rancher.
  const V = window.Vue;
  const ADMIN_SCHEMAS = ['management.cattle.io.setting', 'management.cattle.io.feature', 'catalog.cattle.io.app', 'catalog.cattle.io.clusterrepo', 'catalog.cattle.io.operation'];
  const auth = V.reactive({ loggedIn: false, fromHeader: null });
  const rootState = V.reactive({ managementReady: false });
  let schemas = null;
  const schemaFor = (type) => {
    if (!schemas) throw new Error("Schemas aren't loaded yet");
    return schemas.get(type);
  };
  const rancherById = (type, id) => (type === 'principal' ? { id, loginName: S.admin ? 'rig-admin' : 'rig-user' } : null);
  const getters = new Proxy({}, {
    get: (t, key) => (key === 'auth/loggedIn' ? auth.loggedIn : key === 'auth/fromHeader' ? auth.fromHeader : key === 'management/schemaFor' ? schemaFor
      : key === 'auth/principalId' ? 'local://u-rig' : key === 'rancher/byId' ? rancherById : undefined),
  });
  const store = {
    getters,
    state: rootState,
    watch(fn, cb, options) { return V.watch(() => fn(rootState, getters), cb, Object.assign({}, options)); },
    dispatch(type) { rig.dispatched.push(String(type)); return Promise.resolve(); },
    commit(type) { rig.committed.push(String(type)); },
  };
  function setAuth(patch) {
    Object.assign(auth, patch);
  }
  // loadManagement, as the shell's guards start it on the first navigation: the schemas, then managementReady.
  function loadManagement() {
    schemas = new Map(ADMIN_SCHEMAS.map((type) => [type, { id: type, resourceMethods: S.admin ? ['GET', 'PUT', 'DELETE'] : ['GET'] }]));
    rootState.managementReady = true;
  }
  // What the live diagnostic on 0.3.806 read: the store says ready, and the five schemas say admin.
  rig.store = () => ({ managementReady: rootState.managementReady, admin: !!schemas && ADMIN_SCHEMAS.every((t) => schemas.get(t).resourceMethods.includes('PUT')) });
  function summary(value, depth) {
    if (typeof value === 'function') return 'fn';
    if (!value || typeof value !== 'object') return value === undefined ? 'undefined' : value;
    if (depth > 3) return '…';
    if (Array.isArray(value)) return value.map((v) => summary(v, depth + 1));
    const out = {};
    // A component's scope id is a hash of its file, not something it registers: a change to the file moves it.
    for (const key of Object.keys(value).sort()) out[key] = key === '__scopeId' ? 'scope id' : summary(value[key], depth + 1);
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
          return (...args) => {
            // A product that throws while it starts (Phase 3): the scenario names the bundle and the call.
            if (S.throwIn && S.throwIn.id === id && S.throwIn.call === String(key)) throw new Error('the rig made ' + S.throwIn.call + ' throw');
            calls.push([String(key)].concat(args.map((a) => summary(a, 0))));
            // The routes themselves, for rigMountShell (Phase 3b): the product's page template is one of them.
            if (key === 'addRoutes') (rig.routes = rig.routes || {})[id] = args[0];
          };
        },
        set(t, key, value) { calls.push(['set ' + String(key), summary(value, 0)]); t[key] = value; return true; },
      });
    }
  }
  // The shell's router (config/router/index.js), and extendApp's context: the address resolved before any
  // plugin runs, as a plain copy (initialize/entry-helpers.js getRouteData).
  const VR = window.VueRouter;
  const router = VR.createRouter({ history: VR.createWebHistory('/'), routes: [{ path: '/:all(.*)*', name: 'all', component: { render: () => null } }] });
  const resolved = router.resolve(location.pathname + location.search + location.hash);
  const context = { route: { ...resolved, meta: [] } };
  context.query = context.route.query;
  const app = { router, store, context };
  rig.router = router;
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
    // extendApp's first navigation, after every plugin: a replace to the route it resolved before them.
    rig.firstNavigation = context.route.fullPath;
    try {
      await router.replace(context.route.fullPath);
    } catch (e) {
      rig.loadErrors.push('first navigation: ' + String(e && e.message));
    }
    mount();
    // The router's first navigation: its guard marks a person with a session signed in, and the clusters guard starts
    // loadManagement, whose schemas arrive a moment later.
    if (signedIn) {
      setAuth({ loggedIn: true });
      setTimeout(loadManagement, 150);
    }
    // A later navigation that keeps the query, as the shell's applyQuery does: what the router holds comes back.
    if (S.laterQuery) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await router.replace({ query: { ...router.currentRoute.value.query, rig: '1' } }).catch(() => {});
    }
    window.__rigBooted = true;
  }
  // pages/auth/login.vue, a local login: the session, the second loadPlugins, then the navigation.
  window.rigLogin = async function () {
    sessionStorage.setItem('rig.signedIn', '1');
    auth.fromHeader = 'true';
    await loadPlugins(S.listing.signedIn);
    setAuth({ loggedIn: true });
    setTimeout(loadManagement, 150);
    window.__rigLoggedIn = true;
  };
  /*
   * The Dev product's page template, mounted the way the shell mounts a route's component (Phase 3b): DevShell.vue, as
   * the product that started on this page registered it through addRoutes, in an app of the page's own Vue with this
   * store and this router, so its dropdown and the Live section in it are the bundle's own code in Chrome. Its routes
   * join the router so the menu's links resolve; their pages, and DevShell's heavy children (the sidebar, the
   * terminal drawer, the growls), are stand-ins that draw nothing. Answers what it did.
   */
  window.rigMountShell = function () {
    const [owner] = Object.keys(rig.routes || {});
    const top = owner && rig.routes[owner].map((r) => r.route || r).find((r) => r.component && r.component.name === 'DevShell');
    if (!top) return 'no DevShell among the routes';
    const Stub = { render: () => null };
    const strip = (r) => ({ ...r, component: Stub, children: (r.children || []).map(strip) });
    if (!router.hasRoute(top.name)) router.addRoute(strip(top));
    const Shell = { ...top.component, components: { ...top.component.components } };
    for (const name of ['WindowManager', 'ActionMenu', 'PromptRemove', 'ModalManager', 'GrowlManager', 'DevSidebar', 'GlobalConversations', 'CreateWorkspaceModal', 'VpnLogin']) Shell.components[name] = Stub;
    const host = document.createElement('div');
    host.id = 'rig-shell';
    document.body.appendChild(host);
    const shellApp = V.createApp(Shell);
    shellApp.config.globalProperties.$store = store;
    shellApp.config.errorHandler = (err) => rig.errors.push({ kind: 'vue', what: String(err && (err.stack || err.message) || err).slice(0, 300) });
    shellApp.use(router);
    shellApp.mount(host);
    return 'mounted ' + owner;
  };
  /*
   * What app.use(router) leaves on Rancher's own app (Phase 4): RouterLink and RouterView, the router's provides, and
   * $router and $route, put on the stand-in, for an app that adopts its context the way the terminal drawer does
   * (overlay.ts adoptDashboardContext). Asked for by the drawer's scenario only, so every other scenario's page is as
   * it was. Answers the components it added.
   */
  window.rigRouterContext = function () {
    const shadow = V.createApp({});
    shadow.use(router);
    const host = document.getElementById('app').__vue_app__;
    Object.assign(host._context.components, shadow._context.components);
    Object.assign(host._context.provides, shadow._context.provides);
    Object.defineProperties(host.config.globalProperties, Object.getOwnPropertyDescriptors(shadow.config.globalProperties));
    return Object.keys(shadow._context.components).sort().join(',');
  };
  boot();
})();
`.replace('/*SHELL_LOADER*/', () => SHELL_LOADER);

/** Run before any of the page's scripts, in every document of the scenario (a reload too). */
function instrument(scenario) {
  return `(() => {
  window.__rigScenario = ${ JSON.stringify(scenario) };
  try { localStorage.setItem('rig.scenario', JSON.stringify(window.__rigScenario)); } catch (e) {}
  // What the tab held before the scenario (a fallback noted on an earlier load): written once, on the first document.
  try {
    if (!sessionStorage.getItem('rig.seeded')) {
      sessionStorage.setItem('rig.seeded', '1');
      for (const [k, v] of Object.entries(window.__rigScenario.seed || {})) sessionStorage.setItem(k, v);
    }
  } catch (e) {}
  const rig = window.__rig = { timers: [], cleared: [], plugins: {}, applied: [], dispatched: [], committed: [], loaded: [], loadErrors: [], errors: [] };
  Error.stackTraceLimit = 100;
  // Which bundle is on the stack: each is served from a path of its own.
  const by = () => {
    const m = /\\/plugin\\/(stable|base|p2|p3)\\/|\\/(live|live-raw|live-declining|live-news)\\//.exec(String(new Error().stack || ''));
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
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>gate rig</title>
<script src="/rig/vendor/vue.js"></script><script src="/rig/vendor/vue-router.js"></script><script src="/rig/vendor/js-yaml.js"></script><script src="/rig/vendor/jszip.js"></script>
<script>window.__jsyaml = window.jsyaml; window.__jszip = window.JSZip;</script>
</head><body><div id="app"></div><script src="/rig/shell.js"></script></body></html>`;
// A live entry that runs and never claims the page: what a live build whose gate declines looks like to the stable gate.
const DECLINING = `window[${ JSON.stringify(LIVE_ID) }] = { default: function () {} };`;
// dev-api's service-proxy road, as the page's DEV_API names it, and the GET /live the rig answers there.
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
let rigLive = null;
const NEWS_DIR = path.join(OUT, 'live-news');
const NEWS_NS = 'dev-lte-rig-extension-live';
// dev-api's /registrar as the rig answers it: the workspaces the Dev menu's Live section offers to start on.
let rigRegistrar = [];
// The live tool's log as dev-api's tool log route answers it (Phase 4's drawer: Build log).
let rigLog = '';
// The release pin as `dev-system/dev-release` answers it (Phase 5a): a version, or null for no ConfigMap at all.
let rigPin = null;
// The conversation dev-api's workspace service answers an Ask with (Phase 4's drawer: Ask).
const RIG_ASKED = 'p-lte-rig_live-1';
const RIG_EXPERIMENT = {
  name: 'lte-rig', repo: 'codyrancher/dev-extension-priv', app: 'lte-workspace', identity: { kind: 'other', leased: true }, cluster: 'local', namespace: 'dev-lte-rig', state: 'running',
};
const RIG_OTHER = {
  name: 'lte-pr-1', repo: 'rancher/dashboard', app: 'lte-workspace', identity: { kind: 'review', pr: 1, leased: true }, cluster: 'local', namespace: 'dev-lte-pr-1', state: 'running',
};
/** /live with nothing holding the slot. */
const SLOT_OFF = {
  kind: 'extension-live', state: 'off', limit: 1, bound: null, tool: null, build: null, following: null, plugin: 'absent',
};

/** A /live record of the rig's slot: the build served, the newest compile and its state, the UIPlugin as dev-api read it. */
function slot({
  serving = 1, build = serving, state = 'ok', plugin = 'present', minutes = 30,
} = {}) {
  return {
    kind:  'extension-live',
    state,
    limit: 1,
    bound: {
      workspace: 'lte-rig', namespace: NEWS_NS, since: '', expires: new Date(Date.now() + minutes * 60_000).toISOString(), removing: false,
    },
    tool:  { namespace: NEWS_NS, entry: `/k8s/clusters/local/api/v1/namespaces/${ NEWS_NS }/services/http:${ NEWS_NS }:80/proxy/entry.js` },
    build: {
      state, build, current: serving, serving,
    },
    plugin,
  };
}

/** A /live record of the rig's slot: serving `serving`, its lease ending in `minutes`. */
function slotRecord(serving, minutes = 30) {
  return slot({ serving, minutes });
}

/** Lay the news copy's build `n` as its current one: the same code under a new number, as a save that changed nothing would. */
function newsBuild(n) {
  const from = path.join(OUT, 'live', 'builds', String(currentLive()));
  const to = path.join(NEWS_DIR, 'builds', String(n));

  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(path.join(from, 'entry.js'), path.join(to, 'entry.js'));
  fs.writeFileSync(path.join(to, 'build.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(from, 'build.json'), 'utf8')), build: n }));
  fs.writeFileSync(path.join(NEWS_DIR, 'current.json'), JSON.stringify({ build: n }));
  fs.writeFileSync(path.join(NEWS_DIR, 'status.json'), JSON.stringify({ state: 'ok', build: n }));
}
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
  } else if (p === '/rig/vendor/vue-router.js') {
    sendFile(res, path.join(MODULES, 'vue-router/dist/vue-router.global.prod.js'));
  } else if (p === '/rig/vendor/js-yaml.js') {
    sendFile(res, path.join(MODULES, 'js-yaml/dist/js-yaml.min.js'));
  } else if (p === '/rig/vendor/jszip.js') {
    sendFile(res, path.join(MODULES, 'jszip/dist/jszip.min.js'));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/stable/`)) {
    sendFile(res, path.join(OUT, 'stable', path.basename(p)));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/base/`)) {
    sendFile(res, path.join(OUT, 'base', path.basename(p)));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/p2/`)) {
    sendFile(res, path.join(OUT, 'p2', path.basename(p)));
  } else if (p.startsWith(`/v1/uiplugins/dev-extension/${ VERSION }/plugin/p3/`)) {
    sendFile(res, path.join(OUT, 'p3', path.basename(p)));
  } else if (p === `${ DEV_API }/live`) {
    // dev-api's GET /live, as the scenario sets it: what the live product's feed reads with no socket.
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(rigLive ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(rigLive || { error: 'no slot here' }));
  } else if (req.method === 'POST' && /\/tools\/[a-z0-9-]+\/extension-live\/renew$/.test(p)) {
    // The slot's lease, renewed by a visible live tab: through the aggregator's road (404 here), then dev-api's.
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(p.includes('/devapis/') ? 404 : 200, { 'content-type': 'application/json' });
    res.end('{}');
  } else if (p === `${ DEV_API }/registrar`) {
    // The workspace list, as the page reads it when the aggregator is not there (the rig answers that road 404).
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      rev: 1, changedAt: new Date().toISOString(), checkedAt: new Date().toISOString(), workspaces: rigRegistrar,
    }));
  } else if ((req.method === 'POST' || req.method === 'DELETE') && /\/tools\/[a-z0-9-]+\/extension-live$/.test(p)) {
    // The slot's start and stop (Phase 3b's menu): through the aggregator's road (404 here), then dev-api's.
    requests.push({ method: req.method, path: p, at: Date.now() });
    const viaAggregator = p.includes('/devapis/');

    res.writeHead(viaAggregator ? 404 : 200, { 'content-type': 'application/json' });
    res.end(viaAggregator ? '{"error":"the rig serves nothing here"}' : JSON.stringify({ kind: 'extension-live', workspace: /\/tools\/([a-z0-9-]+)\//.exec(p)[1], running: req.method === 'POST' }));
  } else if (req.method === 'GET' && /\/tools\/[a-z0-9-]+\/extension-live\/logs$/.test(p)) {
    // The live tool's log, as `tools logs` and the drawer's Build log read it (Phase 4).
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ kind: 'extension-live', workspace: /\/tools\/([a-z0-9-]+)\//.exec(p)[1], pod: 'rig', log: rigLog }));
  } else if (req.method === 'POST' && /\/workspaces$|\/devapis\/workspaces\/proxy$/.test(p)) {
    // dev-api's workspace service, which the drawer's Ask sends to (Phase 4): the aggregator's road (404 here), then
    // dev-api's, which answers with the conversation the question went to. The body is kept, to read what was sent.
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const viaAggregator = p.includes('/devapis/');

    requests.push({
      method: req.method, path: p, at: Date.now(), body,
    });
    let asked = {};

    try {
      asked = JSON.parse(body);
    } catch (e) {
      // Not JSON: answered below all the same, and the scenario reads the body as it came.
    }
    res.writeHead(viaAggregator ? 404 : 200, { 'content-type': 'application/json' });
    res.end(viaAggregator ? '{"error":"the rig serves nothing here"}' : JSON.stringify({
      name: asked.name, created: false, app: 'lte-workspace', repo: 'codyrancher/dev-extension-priv', conversation: { id: RIG_ASKED, title: 'Live dev', reused: false, delivery: 'queued' }, setup: null,
    }));
  } else if (p === '/k8s/clusters/local/v1/configmaps/dev-system/dev-release') {
    // The release pin (Phase 5a), read once a page load by the installers, as the person through Steve.
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(rigPin ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(rigPin ? { id: 'dev-system/dev-release', data: { pin: rigPin } } : { error: 'no pin here' }));
  } else if (req.method === 'POST' && p === '/k8s/clusters/local/v1/catalog.cattle.io.uiplugins') {
    // The live UIPlugin, made by the tab as the person, through Steve (decision A).
    requests.push({ method: req.method, path: p, at: Date.now() });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{}');
  } else if (p.startsWith('/live-news/')) {
    const upstream = http.request({ host: '127.0.0.1', port: NEWS_PORT, path: p.slice('/live-news'.length), method: req.method, headers: { 'accept-encoding': 'identity' } }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });

    upstream.on('error', () => res.writeHead(502).end());
    upstream.end();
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
    // A write's object is named too (Phase 5a): the installers write into the same collections, and which object a
    // POST made is in its body.
    let name = '';

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];

      for await (const chunk of req) {
        chunks.push(chunk);
      }
      try {
        name = String(JSON.parse(Buffer.concat(chunks).toString('utf8'))?.metadata?.name || '');
      } catch (e) {
        // Not JSON: named by its path alone.
      }
    }
    requests.push({
      method: req.method, path: p, at: Date.now(), name,
    });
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
    name: 'wrapped-stable', why: 'a stable tab with the live entry served by the tool\'s own serve.js wrapper: the branch\'s code is not even evaluated (and a non-admin gets no offer)',
    signedIn: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] }, one: 'stable', other: 'live',
    channel: { active: 'stable', wanted: 'stable' }, pill: null, wrapperEmpty: true, liveRuntime: false,
  },
  {
    name: 'wrapped-live', why: 'a live tab through the serve.js wrapper: live starts, the pill says its build',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0), liveEntry(SLOW, 'live')] }, one: 'live', other: 'stable',
    channel: { active: 'live', wanted: 'live', build: 1 }, pill: 'live', pillText: 'LIVE #1', watchdogCleared: true, writes: 'none', liveRuntime: true,
  },
  // ── Phase 3 ──────────────────────────────────────────────────────────────────────────────────────
  {
    name: 'wrapped-fallen-back', why: 'a live tab that fell back on an earlier load, the live entry through the wrapper: the wrapper declines, none of the branch\'s code is evaluated',
    signedIn: true, seed: { 'dev.channel': 'live', 'dev.channel.fallback': 'an earlier failure' }, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] }, one: 'stable', other: 'live',
    channel: { active: 'stable', wanted: 'live', fallback: 'an earlier failure' }, pill: 'fallback', pillText: 'an earlier failure', wrapperEmpty: true, liveRuntime: false,
  },
  {
    name: 'url-router-p2', why: 'Phase 2 as released, ?dev-channel=live&keep=1, no live plugin: the shell\'s router writes the parameter back (the bug, reproduced in the model)',
    signedIn: true, query: '?dev-channel=live&keep=1', laterQuery: true, listing: { signedIn: [stableEntry(0, 'p2')] },
    script: async({ load }) => ({ after: await load() }),
    verify: (out, expect) => {
      expect(/dev-channel=live/.test(out.after.firstNavigation || ''), `the shell's first navigation carries the parameter (${ out.after.firstNavigation })`);
      expect(out.after.routerQuery?.['dev-channel'] === 'live', `the router holds it (${ JSON.stringify(out.after.routerQuery) })`);
      expect(/dev-channel=live/.test(out.after.url), `a later navigation that keeps the query writes it back into the address (${ out.after.url })`);
    },
  },
  {
    name: 'url-router', why: 'this tree, the same: the parameter is out of the route the shell navigates to first, so its router never holds it',
    signedIn: true, query: '?dev-channel=live&keep=1', laterQuery: true, listing: { signedIn: [stableEntry(0)] },
    script: async({ load }) => ({ after: await load() }),
    verify: (out, expect) => {
      expect(out.after.firstNavigation === '/rig/page.html?keep=1', `the first navigation without it (${ out.after.firstNavigation })`);
      expect(out.after.routerQuery && !('dev-channel' in out.after.routerQuery) && out.after.routerQuery.keep === '1', `the router never held it (${ JSON.stringify(out.after.routerQuery) })`);
      expect(out.after.url === '/rig/page.html?keep=1&rig=1', `the address after a later navigation keeps the rest and not it (${ out.after.url })`);
      expect(JSON.stringify(out.after.channel) === JSON.stringify({ active: 'stable', wanted: 'live', fallback: NOT_RUNNING }), `__devChannel ${ JSON.stringify(out.after.channel) }`);
      expect(out.after.stored.channel === 'live', 'the channel kept in sessionStorage');
    },
  },
  ...['stable', 'live'].map((first) => ({
    name: `live-throws-${ first }-first`,
    why:  `?dev-channel=live, a live product that claims the page and throws at init, ${ first } downloaded first: one reload, then stable with the reason, and no loop`,
    signedIn: true, query: '?dev-channel=live', throwIn: { id: LIVE_ID, call: 'addProduct' },
    listing: { signedIn: first === 'stable' ? [stableEntry(0), liveEntry(SLOW)] : [stableEntry(SLOW), liveEntry(0)] },
    script: async({ load, page, snap }) => {
      const first_ = await load({ boots: 2 });

      // Long enough for a loop to show itself: a second reload would have happened by now.
      await wait(8000);

      return { first: first_, after: await snap(), boots: await page.js('Number(sessionStorage.getItem(\'rig.boots\'))') };
    },
    verify: (out, expect) => {
      const a = out.after;
      const products = Object.entries(a.plugins).filter(([, calls]) => calls.some((c) => c[0] === 'addProduct')).map(([id]) => bundleOf(id));

      expect(out.boots === 2, `exactly one reload (boots ${ out.boots })`);
      expect(JSON.stringify(products) === '["stable"]', `one product, stable's (${ JSON.stringify(products) })`);
      expect(a.channel?.active === 'stable' && a.channel?.wanted === 'live' && /^the live build failed to start: the rig made addProduct throw/.test(a.channel?.fallback || ''), `__devChannel ${ JSON.stringify(a.channel) }`);
      expect(a.pill?.state === 'fallback' && a.pill.buttons.includes('retry') && a.pill.buttons.includes('stable'), `the pill: ${ JSON.stringify(a.pill) }`);
      expect(a.url === '/rig/page.html', `no parameter in the address (${ a.url })`);
      expect(/^the live build failed to start/.test(a.stored.fallback || ''), 'the reason kept');
      expect(!(a.firstNavigation || '').includes('dev-channel'), 'the router never held it');
    },
  })),
  {
    name: 'pill-offer-open-live', why: 'an admin\'s stable tab with the live plugin: the pill offers Live and Open live tab; Open live tab is a new live tab on #1; Live, then Stable ↩, each one reload',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    script: async({ load, page, snap, opened, booted }) => {
      const before = await load();

      // A press, as Chrome counts one: window.open without a user gesture would meet the popup blocker.
      await page.send('Runtime.evaluate', { expression: 'document.querySelector(\'#dev-channel-pill [data-action="open"]\').click()', userGesture: true });
      const other = await opened();
      const otherBooted = other ? await other.until('window.__rigBooted === true && !!window.__devChannel && !!window.__devChannel.active', 30_000) : -1;

      await wait(1500);
      const inNew = other ? await other.js(SNAPSHOT) : null;
      const stillStable = await snap();

      await page.js('document.querySelector(\'#dev-channel-pill [data-action="live"]\').click()');
      const live = await booted(2);

      await page.js('document.querySelector(\'#dev-channel-pill [data-action="stable"]\').click()');
      const back = await booted(3);

      return {
        before, inNew, otherBooted, stillStable, live, back,
      };
    },
    verify: (out, expect) => {
      const products = (s) => Object.entries(s?.plugins || {}).filter(([, calls]) => calls.some((c) => c[0] === 'addProduct')).map(([id]) => bundleOf(id));

      expect(out.before.pill?.state === 'stable' && out.before.pill.text === 'STABLE · live #1' && JSON.stringify(out.before.pill.buttons) === '["live","open"]', `the offer: ${ JSON.stringify(out.before.pill) }`);
      expect(JSON.stringify(out.before.channel) === JSON.stringify({ active: 'stable', wanted: 'stable' }) && !out.before.liveRuntime, 'a stable tab, the branch not evaluated');
      expect(out.inNew && out.otherBooted >= 0, 'Open live tab opened a tab');
      expect(JSON.stringify(out.inNew?.channel) === JSON.stringify({ active: 'live', wanted: 'live', build: 1 }), `the new tab is live on #1: ${ JSON.stringify(out.inNew?.channel) }`);
      expect(out.inNew?.pill?.state === 'live' && out.inNew.pill.text === 'LIVE #1', `its pill: ${ JSON.stringify(out.inNew?.pill) }`);
      expect(out.inNew?.url === '/rig/page.html' && JSON.stringify(products(out.inNew)) === '["live"]', `its address without the parameter (${ out.inNew?.url }), its product live's (${ JSON.stringify(products(out.inNew)) })`);
      expect(out.stillStable.stored.channel === null && out.stillStable.boots === 1, 'this tab stayed as it was');
      expect(out.live?.boots === 2 && JSON.stringify(out.live.channel) === JSON.stringify({ active: 'live', wanted: 'live', build: 1 }) && out.live.pill?.text === 'LIVE #1', `Live: one reload, live on #1 (${ JSON.stringify(out.live?.channel) }, ${ JSON.stringify(out.live?.pill) })`);
      expect(out.back?.boots === 3 && JSON.stringify(out.back.channel) === JSON.stringify({ active: 'stable', wanted: 'stable' }) && out.back.pill?.state === 'stable', `Stable ↩: one reload, stable, the offer again (${ JSON.stringify(out.back?.channel) }, ${ JSON.stringify(out.back?.pill) })`);
      // Phase 3b: the offer came after the store loaded the admin's schemas, and the stable tab follows the slot.
      expect(out.before.store?.managementReady && out.before.store?.admin, `the store loaded the admin's schemas (${ JSON.stringify(out.before.store) })`);
      expect(out.liveReads > 0, `the stable tab follows /live (${ out.liveReads } reads)`);
    },
  },
  {
    name: 'live-news', why: 'a live tab on #1: the slot serves #2 and the tab hears it from GET /live: "#2 ready", no reload by itself; Reload gives LIVE #2; the visible tab renews the lease',
    signedIn: true, query: '?dev-channel=live', listing: { signedIn: [stableEntry(0), liveEntry(0, 'live-news')] },
    before: () => {
      fs.rmSync(NEWS_DIR, { recursive: true, force: true });
      fs.mkdirSync(NEWS_DIR, { recursive: true });
      fs.cpSync(path.join(OUT, 'live', 'files'), path.join(NEWS_DIR, 'files'), { recursive: true });
      newsBuild(1);
      rigLive = slotRecord(1);
    },
    script: async({ load, page, snap, booted }) => {
      const one = await load();
      const renewedAt = await until(() => requests.some((r) => r.method === 'POST' && /\/renew$/.test(r.path)), 15_000);

      newsBuild(2);
      rigLive = slotRecord(2);
      // What a page does when it comes back into view with no socket: it reads what it watches (events.ts).
      await page.js('document.dispatchEvent(new Event(\'visibilitychange\')); true');
      const heard = await page.until('(document.querySelector(\'#dev-channel-pill [data-part=text]\') || {}).textContent === \'LIVE #1 · #2 ready\'', 20_000);

      await wait(3000);
      const ready = await snap();

      await page.js('document.querySelector(\'#dev-channel-pill [data-action="reload"]\').click()');
      const two = await booted(2);

      rigLive = null;

      return {
        one, renewedAt, heard, ready, two,
      };
    },
    verify: (out, expect) => {
      expect(out.one.pill?.text === 'LIVE #1' && out.one.channel?.build === 1, `LIVE #1 (${ JSON.stringify(out.one.pill) }, ${ JSON.stringify(out.one.channel) })`);
      expect(out.one.visibility === 'visible', `the tab is visible (${ out.one.visibility })`);
      expect(out.renewedAt >= 0, 'the visible live tab renewed the slot\'s lease');
      expect(out.heard >= 0, `"#2 ready" heard from GET /live (${ out.heard } ms)`);
      expect(JSON.stringify(out.ready.pill?.buttons) === '["reload","stable"]' && out.ready.boots === 1, `ready, and nothing reloaded by itself (${ JSON.stringify(out.ready.pill) }, boots ${ out.ready.boots })`);
      expect(out.two?.boots === 2 && out.two.pill?.text === 'LIVE #2' && JSON.stringify(out.two.channel) === JSON.stringify({ active: 'live', wanted: 'live', build: 2 }), `Reload: LIVE #2 (${ JSON.stringify(out.two?.pill) }, ${ JSON.stringify(out.two?.channel) })`);
      // The renewal through the aggregator's road (devapis/tools/proxy/<ws>/...), which the rig answers 404, then dev-api's.
      expect(out.writes.length > 0 && out.writes.every((w) => /^POST .*\/lte-rig\/extension-live\/renew$/.test(w)), `the only writes are the lease's renewal (${ JSON.stringify(out.writes) })`);
    },
  },
  // ── Phase 3b ─────────────────────────────────────────────────────────────────────────────────────
  {
    name: 'pill-offer-p3', why: 'Phase 3 as released (0.3.806), an admin\'s stable tab with the live plugin: the store loads the admin\'s schemas and the pill never offers live (the bug, reproduced in the model)',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0, 'p3'), liveEntry(0, 'live')] },
    script: async({ load }) => ({ after: await load() }),
    verify: (out, expect) => {
      expect(out.after.store?.managementReady && out.after.store?.admin, `the store is ready and its five schemas say admin, as the live diagnostic read them (${ JSON.stringify(out.after.store) })`);
      expect(JSON.stringify(out.after.channel) === JSON.stringify({ active: 'stable', wanted: 'stable' }), `a stable tab (${ JSON.stringify(out.after.channel) })`);
      expect(out.after.pill === null, `no offer (${ JSON.stringify(out.after.pill) })`);
    },
  },
  {
    name: 'menu-start', why: 'an admin\'s stable tab, nothing holding the slot: the Dev menu\'s Live section offers the experiment; Start is one start through the tools route; the section follows /live through building #1 to ok #1; the tab makes the UIPlugin once; then Switch is offered; Stop is one stop',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0)] },
    before: () => {
      rigLive = SLOT_OFF;
      rigRegistrar = [RIG_EXPERIMENT, RIG_OTHER];
    },
    script: async({ load, page, snap }) => {
      const before = await load();
      const mounted = await openMenu(page);

      await page.js(VISIBLE);
      const idle = await menuWait(page, (m) => m.live?.kind === 'idle' && m.live.starts.length > 0, 15_000);
      const pressed = await page.js(press('dev-menu-live-start', '[data-workspace="lte-rig"]'));
      const startedIn = await until(() => requests.some((r) => r.method === 'POST' && /\/tools\/lte-rig\/extension-live$/.test(r.path) && !r.path.includes('/devapis/')), 10_000);
      const starting = await page.js(MENU);

      rigLive = slot({
        serving: 0, build: 1, state: 'building', plugin: 'absent',
      });
      await page.js(VISIBLE);
      const building = await menuWait(page, (m) => m.live?.kind === 'building', 10_000);

      rigLive = slot({ serving: 1, plugin: 'absent' });
      await page.js(VISIBLE);
      const createdIn = await until(() => requests.some((r) => r.method === 'POST' && r.path === '/k8s/clusters/local/v1/catalog.cattle.io.uiplugins'), 10_000);
      const making = await menuWait(page, (m) => /making the live UIPlugin/.test(m.live?.detail || ''), 10_000);

      rigLive = slot({ serving: 1, plugin: 'present' });
      await page.js(VISIBLE);
      const served = await menuWait(page, (m) => m.live?.actions.includes('switch'), 10_000);

      await wait(1500);
      const stopped = await page.js(press('dev-menu-live-stop'));
      const stoppedIn = await until(() => requests.some((r) => r.method === 'DELETE' && /\/tools\/lte-rig\/extension-live$/.test(r.path) && !r.path.includes('/devapis/')), 10_000);

      rigLive = null;
      rigRegistrar = [];

      return {
        before, mounted, idle, pressed, startedIn, starting, building, createdIn, making, served, stopped, stoppedIn, after: await snap(),
      };
    },
    verify: (out, expect) => {
      const writesTo = (re) => out.writes.filter((w) => re.test(w));

      expect(out.mounted === `mounted ${ STABLE_ID }`, `DevShell from the stable product (${ out.mounted })`);
      expect(out.idle.live?.kind === 'idle' && out.idle.live.state === 'Start live dev' && JSON.stringify(out.idle.live.starts) === '["lte-rig"]' && JSON.stringify(out.idle.live.actions) === '["new"]', `idle: the experiment of this repository only, and New experiment (${ JSON.stringify(out.idle.live) })`);
      expect(out.idle.items.includes('Focus') && out.idle.items.includes('Back to Rancher'), `the menu's own entries around it (${ JSON.stringify(out.idle.items) })`);
      expect(out.pressed && out.startedIn >= 0, 'Start pressed, and the start reached dev-api');
      expect(out.starting.live?.kind === 'starting' && out.starting.live.state === 'Live · lte-rig', `starting (${ JSON.stringify(out.starting.live) })`);
      const starts = writesTo(/^POST .*\/tools\/(proxy\/)?lte-rig\/extension-live$/);

      expect(starts.length === 2 && starts[0].includes('/devapis/') && !starts[1].includes('/devapis/'), `one start: the aggregator's road (404 here), then dev-api's (${ JSON.stringify(starts) })`);
      expect(out.building.live?.detail === 'building #1' && out.building.ms >= 0, `building #1 (${ JSON.stringify(out.building.live) })`);
      expect(writesTo(/^POST \/k8s\/clusters\/local\/v1\/catalog\.cattle\.io\.uiplugins$/).length === 1 && out.createdIn >= 0, 'the tab made the live UIPlugin once');
      expect(out.making.live?.state === 'Live #1 · lte-rig' && !out.making.live.actions.includes('switch'), `ok #1, no switch until the UIPlugin is there (${ JSON.stringify(out.making.live) })`);
      expect(out.served.live?.detail === 'ok #1' && JSON.stringify(out.served.live.actions) === '["switch","open","workspace","stop"]', `served: Switch, Open live tab, the workspace, Stop (${ JSON.stringify(out.served.live) })`);
      const stops = writesTo(/^DELETE .*\/tools\/(proxy\/)?lte-rig\/extension-live$/);

      expect(out.stopped && stops.length === 2 && stops[0].includes('/devapis/') && !stops[1].includes('/devapis/'), `one stop, the same two roads (${ JSON.stringify(stops) })`);
      expect(out.after.boots === 1 && out.after.channel?.active === 'stable', 'nothing reloaded');
      expect(!(out.after.errors || []).some((e) => e.kind === 'vue'), `no Vue errors (${ JSON.stringify((out.after.errors || []).filter((e) => e.kind === 'vue')) })`);
    },
  },
  {
    name: 'menu-switch', why: 'an admin\'s stable tab while the slot serves #1: the Dev menu says Live #1 · lte-rig; Switch this tab to live is one reload into live; the live product\'s menu says Live #1, then "#2 ready · reload" without reloading; Back to stable is one reload into stable',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    before: () => {
      rigLive = slot({ serving: 1 });
      rigRegistrar = [RIG_EXPERIMENT];
    },
    script: async({ load, page, snap, booted }) => {
      const stable = await load();
      const mounted = await openMenu(page);

      await page.js(VISIBLE);
      const offered = await menuWait(page, (m) => m.live?.actions.includes('switch'), 15_000);
      const pressed = await page.js(press('dev-menu-live-switch'));
      const live = await booted(2);
      const liveMounted = await openMenu(page);
      const liveMenu = await menuWait(page, (m) => m.live?.kind === 'live-tab', 15_000);

      rigLive = slot({ serving: 2 });
      await page.js(VISIBLE);
      const ready = await menuWait(page, (m) => m.live?.detail === '#2 ready', 15_000);

      await wait(3000);
      const waited = await snap();
      const back = await page.js(press('dev-menu-live-stable'));
      const stableAgain = await booted(3);
      const againMounted = await openMenu(page);

      await page.js(VISIBLE);
      const again = await menuWait(page, (m) => m.live?.kind === 'serving', 15_000);

      rigLive = null;
      rigRegistrar = [];

      return {
        stable, mounted, offered, pressed, live, liveMounted, liveMenu, ready, waited, back, stableAgain, againMounted, again,
      };
    },
    verify: (out, expect) => {
      expect(out.mounted === `mounted ${ STABLE_ID }` && out.liveMounted === `mounted ${ LIVE_ID }` && out.againMounted === `mounted ${ STABLE_ID }`, `DevShell from each tab's own product (${ out.mounted }, ${ out.liveMounted }, ${ out.againMounted })`);
      expect(out.offered.live?.state === 'Live #1 · lte-rig' && out.offered.live.detail === 'ok #1' && JSON.stringify(out.offered.live.actions) === '["switch","open","workspace","stop"]', `the stable tab's section (${ JSON.stringify(out.offered.live) })`);
      expect(out.pressed && out.live?.boots === 2 && JSON.stringify(out.live.channel) === JSON.stringify({ active: 'live', wanted: 'live', build: 1 }) && out.live.url === '/rig/page.html', `Switch this tab to live: one reload, live on #1, no parameter (${ JSON.stringify(out.live?.channel) }, ${ out.live?.url })`);
      expect(out.live?.pill?.state === 'live' && out.live.stored.channel === 'live', 'the pill says LIVE, the tab keeps the channel');
      expect(out.liveMenu.live?.state === 'Live #1' && JSON.stringify(out.liveMenu.live.actions) === '["stable"]', `the live product's section (${ JSON.stringify(out.liveMenu.live) })`);
      expect(JSON.stringify(out.ready.live?.actions) === '["reload","stable"]' && out.ready.items.includes('#2 ready · reload'), `"#2 ready · reload" (${ JSON.stringify(out.ready.live) })`);
      expect(out.waited.boots === 2, `nothing reloaded by itself (boots ${ out.waited.boots })`);
      expect(out.back && out.stableAgain?.boots === 3 && JSON.stringify(out.stableAgain.channel) === JSON.stringify({ active: 'stable', wanted: 'stable' }) && out.stableAgain.stored.channel === 'stable', `Back to stable: one reload, stable (${ JSON.stringify(out.stableAgain?.channel) })`);
      expect(out.again.live?.kind === 'serving', 'the stable tab\'s section again');
      expect(!out.writes.some((w) => /\/tools\/(proxy\/)?lte-rig\/extension-live$|uiplugins/.test(w)), `the switches wrote nothing of the slot's (${ JSON.stringify(out.writes.filter((w) => /tools|uiplugins/.test(w))) })`);
      expect(![out.stable, out.live, out.waited, out.stableAgain].some((v) => (v?.errors || []).some((e) => e.kind === 'vue')), 'no Vue errors');
    },
  },
  {
    name: 'menu-non-admin', why: 'a non-admin\'s stable tab with the live plugin: the Dev menu opens with its entries and no Live section, and nothing follows /live',
    signedIn: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    before: () => {
      rigLive = slot({ serving: 1 });
      rigRegistrar = [RIG_EXPERIMENT];
    },
    script: async({ load, page }) => {
      const after = await load();
      const mounted = await openMenu(page);

      await page.js(VISIBLE);
      await wait(2000);
      const menu = await page.js(MENU);

      rigLive = null;
      rigRegistrar = [];

      return { after, mounted, menu };
    },
    verify: (out, expect) => {
      expect(out.mounted === `mounted ${ STABLE_ID }`, `DevShell mounted (${ out.mounted })`);
      expect(out.menu.open && out.menu.items.includes('Focus') && out.menu.items.includes('Back to Rancher'), `the menu opened with its entries, the positive case first (${ JSON.stringify(out.menu.items) })`);
      expect(out.menu.live === null, `no Live section (${ JSON.stringify(out.menu.live) })`);
      expect(out.after.pill === null && out.after.store?.managementReady && !out.after.store?.admin, `no pill; the store loaded, not an admin (${ JSON.stringify(out.after.store) })`);
      expect(out.liveReads === 0, `nothing follows /live (${ out.liveReads } reads)`);
    },
  },
  {
    name: 'menu-phone', why: 'the same at a phone\'s width (390 px): the menu and its Live section inside the window, every row at least 44 px and all one height',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    before: () => {
      rigLive = slot({
        serving: 3, build: 4, state: 'failed', plugin: 'present',
      });
      rigLive.build.errors = [{ file: 'pkg/dev-extension/components/SomeVeryLongComponentNameThatWouldWidenAMenu.vue', message: 'Unexpected token, expected "," (123:45) in a line long enough to need wrapping on a phone' }];
      rigRegistrar = [RIG_EXPERIMENT];
    },
    script: async({ load, page }) => {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
      });
      await load();
      await openMenu(page);
      await page.js(VISIBLE);
      const menu = await menuWait(page, (m) => m.live?.kind === 'serving', 15_000);

      await page.send('Emulation.clearDeviceMetricsOverride');
      rigLive = null;
      rigRegistrar = [];

      return { menu };
    },
    verify: (out, expect) => {
      const m = out.menu;

      expect(m.viewport === 390 && m.live, `the section at 390 px (${ m.viewport })`);
      expect(m.panel && m.panel.left >= 0 && m.panel.right <= 390, `the menu inside the window (${ JSON.stringify(m.panel) })`);
      expect(m.live?.rect.right <= 390 && m.live?.wider === 0, `nothing in the section past the window's edge (${ JSON.stringify(m.live?.rect) }, ${ m.live?.wider } wider)`);
      // One height for every row, the link as well as the buttons: an anchor is content-box unless told, and was 56 px here.
      expect(m.live?.rows.length >= 4 && m.live.rows.every((h) => h >= 44) && new Set(m.live.rows).size === 1, `every row at least 44 px, all one height (${ JSON.stringify(m.live?.rows) })`);
      expect(m.heights.length >= 7 && new Set(m.heights).size === 1 && m.heights[0] >= 44, `the menu's own rows the same: Dev, Focus, Back to Rancher and the Live rows (${ JSON.stringify(m.items) } ${ JSON.stringify(m.heights) })`);
      expect(/^ok #3 · #4 failed: pkg\/dev-extension\/components\/SomeVery/.test(m.live?.detail || ''), `the failed compile's first error, wrapped (${ m.live?.detail })`);
    },
  },
  // ── Phase 5a ─────────────────────────────────────────────────────────────────────────────────────
  {
    name: 'menu-pinned', why: 'an admin\'s stable tab, first with no pin: no pin said, the agent\'s installer writes, the pin read once; then reloaded while dev-system/dev-release pins another release: the Dev menu\'s Live section says so, __devCalls.pin() names the installer it held back, nothing is written, and the pin was read once',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0)] },
    before: () => {
      rigPin = null;
      rigLive = SLOT_OFF;
      rigRegistrar = [RIG_EXPERIMENT];
    },
    script: async({ load, page }) => {
      const PIN_PATH = '/k8s/clusters/local/v1/configmaps/dev-system/dev-release';
      const probeOf = 'JSON.parse(JSON.stringify((window.__devCalls && window.__devCalls.pin && window.__devCalls.pin()) || null))';
      // The installers run after the sign-in, beside the menu: given until the pin has been read and they have answered.
      const settled = async(test) => {
        let probe = null;

        for (let i = 0; i < 60 && !test(probe); i++) {
          await wait(250);
          probe = await page.js(probeOf);
        }
        await wait(1500);

        return page.js(probeOf);
      };
      const since = (from) => ({
        pinReads: requests.slice(from).filter((r) => r.method === 'GET' && r.path === PIN_PATH).length,
        named:    requests.slice(from).filter((r) => r.method !== 'GET' && r.method !== 'HEAD').map((r) => `${ r.method } ${ r.path } ${ r.name || '' }`.trim()),
      });

      // No pin first: the positive case, and what the same load writes in this rig.
      const first = await load();
      const mountedFirst = await openMenu(page);

      await page.js(VISIBLE);
      const plain = await menuWait(page, (m) => m.live?.kind === 'idle', 15_000);
      const probePlain = await settled((p) => !!p?.read);
      const unpinned = since(0);

      // Then pinned, after a reload: the pin is read once a page load, so the next load is the one that obeys it.
      const mark = requests.length;

      rigPin = '0.0.1';
      const after = await load({ boots: 2 });
      const mounted = await openMenu(page);

      await page.js(VISIBLE);
      const menu = await menuWait(page, (m) => !!m.live?.pin, 15_000);
      const probe = await settled((p) => (p?.skipped || []).length > 0);
      const pinned = since(mark);

      rigPin = null;
      rigLive = null;
      rigRegistrar = [];

      return {
        first, mountedFirst, plain, probePlain, unpinned, after, mounted, menu, probe, pinned,
      };
    },
    verify: (out, expect) => {
      // What only the version-ordered installers write. In this rig the shell runs main.ts's ensureAgent after the
      // sign-in, and records the product's init (installDevResources) without running it: the node tests run those.
      const AGENT_WRITES = /^(POST|PUT) \/k8s\/clusters\/local\/v1\/(namespaces|serviceaccounts|rbac\.authorization\.k8s\.io\.clusterrolebindings|configmaps|apps\.deployments|services)\S* (dev-agents|agent|agents-api|dev-agents-cluster-admin)$/;
      const ORDERED_WRITES = [AGENT_WRITES, /ui-aggregator-api|apiregistration|customresourcedefinitions/, /^(POST|PUT) \S*configmaps\S* (dev-api|external-services-api)$/];
      const agentHeld = 'Namespace dev-agents, ServiceAccount agent, ClusterRoleBinding dev-agents-cluster-admin, ConfigMap agent, Deployment agent, Service agents-api';

      expect(out.mountedFirst === `mounted ${ STABLE_ID }` && out.mounted === `mounted ${ STABLE_ID }`, `DevShell from the stable product, both loads (${ out.mountedFirst }, ${ out.mounted })`);
      // No pin: nothing said, nothing held back, and the agent's installer writes (the check can see its writes).
      expect(out.plain.live?.kind === 'idle' && out.plain.live.pin === '', `no pin: the section with no pin line (${ JSON.stringify(out.plain.live) })`);
      expect(out.probePlain?.read?.state === 'none' && out.probePlain.stops === false && (out.probePlain.skipped || []).length === 0, `no pin: __devCalls.pin() read none and held nothing back (${ JSON.stringify(out.probePlain) })`);
      expect(out.unpinned.named.some((w) => AGENT_WRITES.test(w)), `no pin: the agent's installer wrote (${ JSON.stringify(out.unpinned.named) })`);
      expect(out.unpinned.pinReads === 1, `no pin: the pin read once, the menu's ask included (${ out.unpinned.pinReads })`);
      // Pinned to another release: said, held back, nothing written, read once.
      expect(out.menu.live?.kind === 'idle' && out.menu.live.pin === 'pinned to 0.0.1 · this tab installs nothing' && out.menu.live.pinStops === 'true', `pinned: the section says so under the slot's line (${ JSON.stringify(out.menu.live) })`);
      expect(out.probe?.stops === true && out.probe.read?.pin === '0.0.1' && out.probe.release === VERSION, `pinned: __devCalls.pin() read 0.0.1, this tab ${ VERSION } (${ JSON.stringify(out.probe) })`);
      expect(JSON.stringify(out.probe?.skipped) === JSON.stringify([agentHeld]), `pinned: the agent's installer held back, by its objects (${ JSON.stringify(out.probe?.skipped) })`);
      expect(!out.pinned.named.some((w) => ORDERED_WRITES.some((re) => re.test(w))), `pinned: nothing of the version-ordered installers' written (${ JSON.stringify(out.pinned.named) })`);
      expect(out.pinned.named.length === 0, `pinned: nothing written at all by this idle tab (${ JSON.stringify(out.pinned.named) })`);
      expect(out.pinned.pinReads === 1, `pinned: the pin read once for the load (${ out.pinned.pinReads })`);
      expect(out.after.boots === 2 && out.after.channel?.active === 'stable', `one reload, the check's own (${ out.after.boots - 1 })`);
    },
  },
  // ── Phase 4 ──────────────────────────────────────────────────────────────────────────────────────
  {
    name: 'drawer-live', why: 'an admin\'s stable tab while the slot serves #1 and #2 failed: the chord opens the drawer on its pinned Live tab, which says what the Dev menu says; Ask is one POST /workspaces with the context line; Build log marks the first error; Changes and Ship draw; hidden, the tab reads nothing, and on coming back it reads what moved; nothing reloads',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    before: () => {
      rigLive = slot({ serving: 1, build: 2, state: 'failed' });
      rigLive.build.errors = [{ file: 'pkg/dev-extension/index.ts', message: 'Unexpected token (3:28)' }];
      rigRegistrar = [RIG_EXPERIMENT];
      rigLog = [
        '[extension-live] building /workspaces/lte-rig/dashboard/pkg/dev-extension, watching it for changes',
        '[extension-live] #1 ok in 21.6 s at 1234abcd',
        '[extension-live] #2 failed in 2.0 s; build #1 is still served',
        'pkg/dev-extension/index.ts: Unexpected token (3:28)',
      ].join('\n');
    },
    script: async({ load, page, snap }) => {
      const before = await load();
      // The Dev product's routes joined to the router (the section's link to the experiment resolves by name), and the
      // router's context on the app the drawer adopts, as Rancher's has it.
      const routes = await page.js('window.rigMountShell()');
      const routerContext = await page.js('window.rigRouterContext()');

      await page.js(CHORD);
      const drawn = await page.until('!!document.querySelector(\'[data-testid="live-panel"]\')', 15_000);

      await page.js(VISIBLE);
      const tab = await drawerWait(page, (d) => d.live?.kind === 'serving' && d.ask, 15_000);

      await page.js(press('live-view-log'));
      const log = await drawerWait(page, (d) => !!d.log?.first, 10_000);

      await page.js(press('live-view-changes'));
      // The rig has no workspace pod to read a diff in, so the view ends by saying why: drawn, and settled.
      const changes = await drawerWait(page, (d) => d.changes !== null && !/Reading the checkout/.test(d.changes), 15_000);

      await page.js(press('live-view-ship'));
      const ship = await drawerWait(page, (d) => !!d.ship, 5_000);

      // Hidden, on the Build log: the slot moves on, a visibility event comes, the drawer's own beat passes (12 s), and
      // nothing is read. Before Ask, so no conversation's terminal is up: the rig has no agent pod for one to find, and
      // a terminal waiting for its pod is the terminal's business, not this tab's.
      await page.js(press('live-view-log'));
      await wait(1000);
      const hiddenFrom = requests.length;

      await page.js(HIDE);
      rigLive = slot({ serving: 3 });
      rigLog = `${ rigLog }\n[extension-live] #3 ok in 6.1 s`;
      await page.js(VISIBLE);
      await wait(13_000);
      // The rig has no hub, so the page's event stream keeps asking for one; that is the socket's own retry, which
      // the cluster does not see while its hub is up, and it is not one of the tab's reads.
      const hiddenReads = requests.slice(hiddenFrom).filter((r) => !/\/streams\/|\/events/.test(r.path)).map((r) => `${ r.method } ${ r.path }`);
      const hiddenSnap = await page.js(DRAWER);

      await page.js(SHOW);
      const back = await drawerWait(page, (d) => /^Live #3/.test(d.live?.title || '') && d.log && !d.log.first && d.log.lines === 5, 15_000);

      // Ask: the box filled as a person types, then Send.
      await page.js(press('live-view-conversation'));
      const typed = await page.js(`(() => {
        const box = document.querySelector('[data-testid="live-ask-text"]');
        if (!box) return false;
        box.value = 'Make the pills collapse when there are more than five';
        box.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);

      await wait(200);
      await page.js(press('live-ask-send'));
      const askedIn = await until(() => requests.some((r) => r.method === 'POST' && /\/proxy\/workspaces$/.test(r.path) && !r.path.includes('/devapis/')), 10_000);
      const asked = await drawerWait(page, (d) => /^Sent to Live dev/.test(d.note), 10_000);
      const after = await snap();

      rigLive = null;
      rigRegistrar = [];

      return {
        before, routes, routerContext, drawn, tab, typed, askedIn, asked, log, changes, ship, hiddenReads, hiddenSnap, back, after,
        askBodies: requests.filter((r) => r.method === 'POST' && /\/workspaces$|\/devapis\/workspaces\/proxy$/.test(r.path)).map((r) => ({ path: r.path, body: r.body })),
      };
    },
    verify: (out, expect) => {
      expect(out.routes === `mounted ${ STABLE_ID }` && out.routerContext === 'RouterLink,RouterView', `the router's context, as Rancher's app has it (${ out.routes }, ${ out.routerContext })`);
      expect(out.drawn >= 0, 'the chord opened the drawer, with the Live tab in it');
      expect(out.tab.tab?.first && out.tab.tab.active && /^Live/.test(out.tab.tab.text) && out.tab.tab.tone === 'failed', `pinned first, in front, its dot the section's (${ JSON.stringify(out.tab.tab) })`);
      expect(out.tab.live?.title === 'Live #1 · lte-rig' && /^ok #1 · #2 failed: pkg\/dev-extension\/index\.ts: Unexpected token/.test(out.tab.live.detail) && JSON.stringify(out.tab.live.actions) === '["switch","open","workspace","stop"]', `the Dev menu's section, inline (${ JSON.stringify(out.tab.live) })`);
      expect(out.tab.context === 'context: route /rig/page.html · this tab stable ' + VERSION + ' · the slot serves #1', `the context line (${ out.tab.context })`);
      expect(out.tab.buttonHeights.length > 0 && out.tab.buttonHeights.every((h) => h <= 34), `no button at Rancher's 40px line-height (${ JSON.stringify(out.tab.buttonHeights) })`);
      expect(out.typed && out.askedIn >= 0, 'Ask sent');
      const bodies = out.askBodies;

      expect(bodies.length === 2 && bodies[0].path.includes('/devapis/') && !bodies[1].path.includes('/devapis/') && bodies[0].body === bodies[1].body, `one Ask: the aggregator's road (404 here), then dev-api's, the same body (${ JSON.stringify(bodies.map((b) => b.path)) })`);
      let body = null;

      try {
        body = JSON.parse(bodies[1]?.body || 'null');
      } catch (e) {
        body = null;
      }
      expect(body && body.name === 'lte-rig' && body.create === false && body.message?.title === 'Live dev' && body.message.prompt === 'Make the pills collapse when there are more than five'
        && body.message.find === 'any' && body.message.open === 'send' && body.message.from === 'live'
        && body.message.context === `Asked from the Live tab of the Dev extension's drawer, which sends this line with the question: route /rig/page.html · this tab stable ${ VERSION } · the slot serves #3.`, `the body on the wire, the context as it read when sent (${ JSON.stringify(body) })`);
      expect(out.asked.note === 'Sent to Live dev: its agent starts with it.' && out.asked.conversation === RIG_ASKED, `the conversation it went to is drawn (${ out.asked.note }, ${ out.asked.conversation })`);
      expect(out.log.log?.first === 'pkg/dev-extension/index.ts: Unexpected token (3:28)' && /^#2 failed: pkg\/dev-extension\/index\.ts: Unexpected token/.test(out.log.log.banner) && out.log.log.lines === 4, `Build log: the first error marked, /live's above it (${ JSON.stringify(out.log.log) })`);
      expect(out.changes.ms >= 0 && /no running pod|could not|not/i.test(out.changes.changes || ''), `Changes drew, and with no workspace pod in the rig says why there is nothing (${ out.changes.changes })`);
      // Phase 5b made Ship a button; pressing it is drawer-ship's.
      expect(/^Ship sends lte-rig's agent the release checklist/.test(out.ship.ship) && out.ship.shipButtons === 1 && out.ship.shipTitle === 'Nothing shipped yet', `Ship: the button and no release yet (${ out.ship.ship.slice(0, 60) }, ${ out.ship.shipTitle })`);
      expect(out.hiddenReads.length === 0, `hidden: no read for 13 s, past the drawer's 12 s beat (${ JSON.stringify(out.hiddenReads) })`);
      expect(/^Live #1/.test(out.hiddenSnap.live?.title || ''), `hidden: still saying #1 (${ out.hiddenSnap.live?.title })`);
      expect(out.back.ms >= 0 && /^Live #3/.test(out.back.live?.title || '') && out.back.log?.lines === 5 && !out.back.log.first, `seen again: #3, and the log read again, its newest compile ok so nothing marked (${ JSON.stringify(out.back.live) }, ${ JSON.stringify(out.back.log) })`);
      expect(out.after.boots === 1 && out.after.channel?.active === 'stable', 'nothing reloaded');
      expect(!out.consoleErrors.some((e) => /\[Vue warn\]|Error/.test(e)) && !(out.after.errors || []).some((e) => e.kind === 'error' || e.kind === 'rejection' && /Live|live-|drawer/i.test(e.what)), `no page or Vue errors from the drawer (${ JSON.stringify(out.consoleErrors.slice(0, 3)) } ${ JSON.stringify((out.after.errors || []).slice(0, 3)) })`);
    },
  },
  // ── Phase 5b ─────────────────────────────────────────────────────────────────────────────────────
  {
    name: 'drawer-ship', why: 'an admin\'s stable tab while the slot serves #2: the Live tab\'s Ship is one POST /workspaces with the ship template, says where it went, and draws the release from /live\'s `release` as the runner moves it (building, failed, ready), not offered again while one is on its way; nothing reloads',
    signedIn: true, admin: true, listing: { signedIn: [stableEntry(0), liveEntry(0, 'live')] },
    before: () => {
      rigLive = slot({ serving: 2 });
      rigLive.release = { state: 'idle' };
      rigRegistrar = [RIG_EXPERIMENT];
      rigLog = '[extension-live] #2 ok in 6.1 s';
    },
    script: async({ load, page, snap }) => {
      const release = (r) => {
        rigLive = { ...rigLive, release: r };
      };
      // /live read again as a tab coming back reads it: the rig has no hub to push it.
      const reread = async() => {
        await page.js(HIDE);
        await wait(300);
        await page.js(SHOW);
      };

      await load();
      await page.js('window.rigMountShell()');
      await page.js('window.rigRouterContext()');
      await page.js(CHORD);
      await page.until('!!document.querySelector(\'[data-testid="live-panel"]\')', 15_000);
      await page.js(VISIBLE);
      await drawerWait(page, (d) => d.live?.kind === 'serving' && d.ask, 15_000);
      await page.js(press('live-view-ship'));
      const idle = await drawerWait(page, (d) => !!d.shipSend, 5_000);
      const from = requests.length;

      await page.js(press('live-ship-send'));
      const sent = await drawerWait(page, (d) => /^Sent the ship checklist/.test(d.shipNote), 10_000);
      const bodies = requests.slice(from).filter((r) => r.method === 'POST' && /\/workspaces$|\/devapis\/workspaces\/proxy$/.test(r.path)).map((r) => ({ path: r.path, body: r.body }));

      release({
        state: 'building', version: '0.3.812', sha: 'a'.repeat(40), job: 'dev-release-0-3-812', namespace: 'dev-lte-rig', step: 'build', outcome: 'building',
        steps: [{ name: 'fetch', state: 'ok' }, { name: 'build', state: 'running' }, { name: 'site', state: 'waiting' }, { name: 'push', state: 'waiting' }],
        log: '== fetch ==\n[release] checked out aaaa: Release 0.3.812\n== build ==\n[release] tests: node --test pkg/dev-extension/tests/*.test.mjs',
      });
      await reread();
      const building = await drawerWait(page, (d) => d.shipState === 'building', 10_000);
      // Pressed while it builds: nothing sent.
      const during = requests.length;

      await page.js(press('live-ship-send'));
      await wait(500);
      const pressedWhileBusy = requests.slice(during).filter((r) => r.method === 'POST').length;

      release({
        state: 'failed', version: '0.3.812', sha: 'a'.repeat(40), job: 'dev-release-0-3-812', namespace: 'dev-lte-rig', step: 'build', outcome: 'failed', why: 'the tests failed (exit 1): nothing was published.',
        steps: [{ name: 'fetch', state: 'ok' }, { name: 'build', state: 'failed' }, { name: 'site', state: 'waiting' }, { name: 'push', state: 'waiting' }],
        log: '== build ==\nℹ fail 1\n✖ failing tests:\n✖ two\n[release] FAILED: the tests failed (exit 1); nothing was published',
      });
      await reread();
      const failed = await drawerWait(page, (d) => d.shipState === 'failed', 10_000);

      release({
        state: 'ready', version: '0.3.813', sha: 'b'.repeat(40), job: 'dev-release-0-3-813', namespace: 'dev-lte-rig', outcome: 'ready', why: 'dev-extension-repo lists 0.3.813. Install it from the workstation: scripts/install-local.sh 0.3.813.',
        steps: [{ name: 'fetch', state: 'ok' }, { name: 'build', state: 'ok' }, { name: 'site', state: 'ok' }, { name: 'push', state: 'ok' }], log: '[release] pushed charts: dev-extension 0.3.813',
      });
      await reread();
      const ready = await drawerWait(page, (d) => d.shipState === 'ready', 10_000);
      const after = await snap();

      rigLive = null;
      rigRegistrar = [];

      return {
        idle, sent, bodies, building, pressedWhileBusy, failed, ready, after,
      };
    },
    verify: (out, expect) => {
      expect(out.idle.ms >= 0 && out.idle.shipSend?.text === 'Ship' && !out.idle.shipSend.disabled && out.idle.shipTitle === 'Nothing shipped yet', `Ship offered, no release yet (${ JSON.stringify(out.idle.shipSend) }, ${ out.idle.shipTitle })`);
      expect(out.bodies.length === 2 && out.bodies[0].path.includes('/devapis/') && !out.bodies[1].path.includes('/devapis/') && out.bodies[0].body === out.bodies[1].body, `one Ship: the aggregator's road (404 here), then dev-api's, the same body (${ JSON.stringify(out.bodies.map((b) => b.path)) })`);
      let body = null;

      try {
        body = JSON.parse(out.bodies[1]?.body || 'null');
      } catch (e) {
        body = null;
      }
      expect(JSON.stringify(body) === JSON.stringify({
        name: 'lte-rig', create: false, message: {
          title: 'Live dev', template: 'ship', from: 'live', find: 'any', open: 'send',
        },
      }), `the ship template on the wire, no words of the page's own (${ JSON.stringify(body) })`);
      expect(out.sent.shipNote === 'Sent the ship checklist to Live dev: its agent starts with it. The release below follows what its agent pushes.', `where it went (${ out.sent.shipNote })`);
      expect(out.building.ms >= 0 && out.building.shipTitle === 'Building 0.3.812 · install, test, build' && out.building.shipSend?.disabled === true
        && JSON.stringify(out.building.shipSteps) === JSON.stringify(['fetch:ok', 'build:running', 'site:waiting', 'push:waiting']) && /\[release\] tests: node --test/.test(out.building.shipLog), `building: the step, the steps, the log, Ship not offered (${ out.building.shipTitle }, ${ JSON.stringify(out.building.shipSteps) })`);
      expect(out.pressedWhileBusy === 0, `pressed while building: nothing sent (${ out.pressedWhileBusy })`);
      expect(out.failed.ms >= 0 && out.failed.shipTitle === '0.3.812 failed: nothing was published' && out.failed.shipDetail === 'the tests failed (exit 1): nothing was published.' && /\[release\] FAILED: the tests failed/.test(out.failed.shipLog) && out.failed.shipSend?.disabled === false, `failed: why, the log, Ship offered again (${ out.failed.shipTitle }, ${ out.failed.shipDetail })`);
      expect(out.ready.ms >= 0 && out.ready.shipTitle === '0.3.813 ready to install' && /scripts\/install-local\.sh 0\.3\.813/.test(out.ready.shipDetail), `ready: the install is the workstation's (${ out.ready.shipTitle }, ${ out.ready.shipDetail })`);
      expect(out.ready.buttonHeights.length > 0 && out.ready.buttonHeights.every((h) => h <= 34), `no button at Rancher's 40px line-height (${ JSON.stringify(out.ready.buttonHeights) })`);
      expect(out.after.boots === 1 && out.after.channel?.active === 'stable', 'nothing reloaded');
      expect(!out.consoleErrors.some((e) => /\[Vue warn\]|Error/.test(e)) && !(out.after.errors || []).some((e) => e.kind === 'error' || e.kind === 'rejection' && /Live|live-|drawer|ship/i.test(e.what)), `no page or Vue errors from the drawer (${ JSON.stringify(out.consoleErrors.slice(0, 3)) } ${ JSON.stringify((out.after.errors || []).slice(0, 3)) })`);
    },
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
    // The live build's webpack runtime leaves its chunk-loading array on the window: proof its code ran.
    liveRuntime: Object.keys(window).some((k) => /^webpackChunkdev_extension_live/.test(k)),
    firstNavigation: r.firstNavigation || null,
    routerQuery: r.router ? JSON.parse(JSON.stringify(r.router.currentRoute.value.query)) : null,
    visibility: document.visibilityState,
    store: r.store ? r.store() : null,
  };
})()`;

/** The Dev dropdown, as a person sees it (Phase 3b): its entries, its place, and the Live section's state and moves. */
const MENU = `(() => {
  const menu = document.querySelector('[data-testid="dev-menu"]');
  const live = document.querySelector('[data-testid="dev-menu-live"]');
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
  const text = (el) => (el ? el.textContent.trim().replace(/\\s+/g, ' ') : '');
  return {
    open: !!menu,
    items: menu ? [...menu.querySelectorAll('a, button')].map(text) : [],
    heights: menu ? [...menu.querySelectorAll('a, button')].map((e) => rect(e).height) : [],
    panel: menu ? rect(menu) : null,
    viewport: window.innerWidth,
    live: live ? {
      kind: live.dataset.kind,
      state: text(live.querySelector('[data-testid="dev-menu-live-state"]')),
      detail: text(live.querySelector('[data-testid="dev-menu-live-detail"]')),
      pin: text(live.querySelector('[data-testid="dev-menu-live-pin"]')),
      pinStops: (live.querySelector('[data-testid="dev-menu-live-pin"]') || { dataset: {} }).dataset.stops || '',
      starts: [...live.querySelectorAll('[data-testid="dev-menu-live-start"]')].map((b) => b.dataset.workspace),
      actions: [...live.querySelectorAll('a[data-testid], button[data-testid]')].map((e) => e.dataset.testid.replace('dev-menu-live-', '')).filter((a) => a !== 'start'),
      rows: [...live.querySelectorAll('.live-menu__item')].map((e) => rect(e).height),
      rect: rect(live),
      wider: [...live.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5).length,
    } : null,
  };
})()`;
const VISIBLE = 'document.dispatchEvent(new Event(\'visibilitychange\')); true';
// Phase 4: the terminal drawer's chord, as overlay.ts hears it, and a tab hidden and shown again as page code reads it.
const CHORD = 'window.dispatchEvent(new KeyboardEvent(\'keydown\', { ctrlKey: true, shiftKey: true, code: \'Backquote\', key: \'~\', bubbles: true })); true';
const HIDE = `(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  document.dispatchEvent(new Event('visibilitychange'));
  return true;
})()`;
const SHOW = '(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event(\'visibilitychange\')); return true; })()';
/** The drawer's Live tab, as a person sees it (Phase 4): its header, the section, Ask, and the view that is open. */
const DRAWER = `(() => {
  const tab = document.querySelector('[data-testid="drawer-live-tab"]');
  const panel = document.querySelector('[data-testid="live-panel"]');
  const live = panel && panel.querySelector('[data-testid="dev-menu-live"]');
  const text = (el) => (el ? el.textContent.trim().replace(/\\s+/g, ' ') : '');
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const strip = tab ? [...tab.closest('ul').children].filter((li) => li.classList.contains('tab')) : [];
  const ship = panel && panel.querySelector('[data-testid="live-ship"]');
  const log = panel && panel.querySelector('[data-testid="live-log"]');
  return {
    tab: tab ? { text: text(tab), tone: tab.dataset.tone, first: !!strip[0] && strip[0].contains(tab), active: !!tab.closest('li.tab.active') } : null,
    live: live ? {
      kind: live.dataset.kind,
      title: text(live.querySelector('[data-testid="dev-menu-live-state"]')),
      detail: text(live.querySelector('[data-testid="dev-menu-live-detail"]')),
      actions: [...live.querySelectorAll('a[data-testid], button[data-testid]')].map((e) => e.dataset.testid.replace('dev-menu-live-', '')),
    } : null,
    ask: !!(panel && panel.querySelector('[data-testid="live-ask"]')),
    context: text(panel && panel.querySelector('[data-testid="live-ask-context"]')),
    note: text(panel && panel.querySelector('[data-testid="live-ask-note"]')),
    error: text(panel && panel.querySelector('[data-testid="live-ask-error"]')),
    conversation: (panel && panel.querySelector('[data-testid="live-conversation"]') || {}).dataset?.conversation || '',
    log: shown(log) ? { lines: log.querySelectorAll('.live-panel__line').length, first: text(log.querySelector('[data-first="true"]')), banner: text(log.querySelector('[data-testid="live-log-first-error"]')) } : null,
    changes: shown(panel && panel.querySelector('[data-testid="live-changes"]')) ? text(panel.querySelector('[data-testid="live-changes"]')).slice(0, 200) : null,
    ship: shown(ship) ? text(ship) : '',
    shipButtons: ship ? ship.parentElement.querySelectorAll('button').length : 0,
    // Phase 5b: the Ship button, what it said, and the release as /live's \`release\` has it.
    shipSend: (() => { const b = panel && panel.querySelector('[data-testid="live-ship-send"]'); return b ? { text: text(b), disabled: b.disabled } : null; })(),
    shipNote: text(panel && panel.querySelector('[data-testid="live-ship-note"]')),
    shipError: text(panel && panel.querySelector('[data-testid="live-ship-error"]')),
    shipState: (panel && panel.querySelector('[data-testid="live-ship-release"]') || { dataset: {} }).dataset.state || '',
    shipTitle: text(panel && panel.querySelector('[data-testid="live-ship-title"]')),
    shipDetail: text(panel && panel.querySelector('[data-testid="live-ship-detail"]')),
    shipSteps: panel ? [...panel.querySelectorAll('[data-testid="live-ship-steps"] li')].map((li) => li.dataset.step + ':' + li.dataset.state) : [],
    shipLog: text(panel && panel.querySelector('[data-testid="live-ship-log"]')),
    buttonHeights: panel ? [...panel.querySelectorAll('button')].filter(shown).map((b) => Math.round(b.getBoundingClientRect().height)) : [],
  };
})()`;

/** The drawer's Live tab once `test` holds of it, within `ms`; `ms` in the answer is how long it took, or -1. */
async function drawerWait(page, test, ms) {
  const t0 = Date.now();
  let drawer = null;

  while (Date.now() - t0 < ms) {
    drawer = await page.js(DRAWER);
    if (drawer && test(drawer)) {
      return { ...drawer, ms: Date.now() - t0 };
    }
    await wait(150);
  }

  return { ...(drawer || {}), ms: -1 };
}
const press = (testid, extra = '') => `(() => { const b = document.querySelector('[data-testid="${ testid }"]${ extra }'); if (!b) return false; b.click(); return true; })()`;

/** Mount DevShell from the product that started, and open its dropdown. What rigMountShell said. */
async function openMenu(page) {
  const mounted = await page.js('window.rigMountShell()');

  await page.until('!!document.querySelector(\'[data-testid="dev-menu-toggle"]\')', 10_000);
  await page.js(press('dev-menu-toggle'));
  await page.until('!!document.querySelector(\'[data-testid="dev-menu"]\')', 10_000);

  return mounted;
}

/** The dropdown once `test` holds of it, within `ms`; `ms` in the answer is how long it took, or -1. */
async function menuWait(page, test, ms) {
  const t0 = Date.now();
  let menu = null;

  while (Date.now() - t0 < ms) {
    menu = await page.js(MENU);
    if (menu && test(menu)) {
      return { ...menu, ms: Date.now() - t0 };
    }
    await wait(150);
  }

  return { ...(menu || {}), ms: -1 };
}

const bundleOf = (id) => (id === LIVE_ID ? 'live' : 'stable');

/** What the page is told about the scenario: its listing and the shell's and the person's particulars. */
function scenarioOf(sc) {
  return {
    signedIn: sc.signedIn, listing: { anonymous: [], signedIn: [], ...sc.listing }, seed: sc.seed || null, admin: !!sc.admin, throwIn: sc.throwIn || null, laterQuery: !!sc.laterQuery,
  };
}

/** Wait for `test` (a function here, not in the page) to hold, up to `ms`: how long it took, or -1. */
async function until(test, ms) {
  const t0 = Date.now();

  while (Date.now() - t0 < ms) {
    if (test()) {
      return Date.now() - t0;
    }
    await wait(100);
  }

  return -1;
}

/** The page targets Chrome has made, for a tab the page opens itself (Open live tab). */
const created = [];

/**
 * A Phase 3 scenario: a flow of its own (`sc.script`), handed the page and the steps every flow takes - load the
 * page and wait for the boots, read the snapshot, wait for a reload, find a tab the page opened - and judged by
 * `sc.verify`.
 */
async function runFlow(browser, sc) {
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
  rigLive = null;
  rigRegistrar = [];
  rigLog = '';
  sc.before?.();
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  // A tab in front of someone: events.ts reads nothing for a hidden one, and the lease is a visible tab's to renew.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: instrument(scenarioOf(sc)) });
  requests.length = 0;
  const t0 = Date.now();
  const snap = () => page.js(SNAPSHOT);
  const booted = async(n) => {
    await page.until(`Number(sessionStorage.getItem('rig.boots')) >= ${ n } && window.__rigBooted === true`, 40_000);
    await wait(2000);

    return snap();
  };
  const load = async({ boots = 1 } = {}) => {
    await page.send('Page.navigate', { url: `${ ORIGIN }/rig/page.html${ sc.query || '' }` });

    return booted(boots);
  };
  const opened = async() => {
    const seen = created.length;
    let found = null;

    await until(() => {
      found = created.slice(0).find((t) => t.browserContextId === browserContextId && t.type === 'page' && t.targetId !== targetId);

      return !!found || created.length < seen;
    }, 15_000);
    if (!found) {
      return null;
    }
    const attached = await browser.send('Target.attachToTarget', { targetId: found.targetId, flatten: true });
    const other = pageOf(browser, attached.sessionId);

    await other.send('Runtime.enable');

    return other;
  };
  const out = { name: sc.name, why: sc.why, ...(await sc.script({ load, page, snap, booted, opened })) };

  out.ms = Date.now() - t0;
  out.writes = requests.filter((r) => r.method !== 'GET' && r.method !== 'HEAD').map((r) => `${ r.method } ${ r.path }`);
  // How often the page read dev-api's /live: a stable tab reads it only when it follows the slot (an admin's).
  out.liveReads = requests.filter((r) => r.method === 'GET' && r.path === `${ DEV_API }/live`).length;
  out.consoleErrors = console_;
  await browser.send('Target.disposeBrowserContext', { browserContextId });

  return out;
}

async function runScenario(browser, sc) {
  if (sc.script) {
    return runFlow(browser, sc);
  }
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
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: instrument(scenarioOf(sc)) });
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

  if (sc.verify) {
    sc.verify(out, check);
    const snaps = Object.values(out).filter((v) => v && typeof v === 'object' && Array.isArray(v.errors));

    check(!snaps.some((v) => v.errors.some((e) => /Illegal invocation/.test(e.what))) && !out.consoleErrors.some((e) => /Illegal invocation/.test(e)), 'no "Illegal invocation"');

    return fails;
  }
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
  if ('liveRuntime' in sc) {
    check(s.liveRuntime === sc.liveRuntime, `the live build's runtime ${ sc.liveRuntime ? 'ran' : 'never ran' } (got ${ s.liveRuntime })`);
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

fs.mkdirSync(NEWS_DIR, { recursive: true });
const newsServe = spawn(process.execPath, [path.join(OUT, 'live-config', 'serve.js')], {
  env: { ...process.env, LIVE_DIR: NEWS_DIR, LIVE_PORT: String(NEWS_PORT) }, stdio: ['ignore', 'ignore', 'inherit'],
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

browser.on((m) => {
  if (m.method === 'Target.targetCreated') {
    created.push(m.params.targetInfo);
  }
});
await browser.send('Target.setDiscoverTargets', { discover: true });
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
  if (sc.script) {
    // A flow: each snapshot it took, in order, then what it wrote.
    for (const [key, v] of Object.entries(out)) {
      if (v && typeof v === 'object' && 'channel' in v && 'pill' in v) {
        console.log(`       ${ key }: url ${ v.url } | __devChannel ${ JSON.stringify(v.channel) } | pill ${ v.pill ? `${ v.pill.state } "${ v.pill.text }" ${ JSON.stringify(v.pill.buttons) }` : 'none' } | boots ${ v.boots } | first navigation ${ v.firstNavigation } | live runtime ${ v.liveRuntime }`);
      } else if (typeof v === 'number') {
        console.log(`       ${ key }: ${ v }`);
      }
    }
    console.log(`       writes ${ JSON.stringify(out.writes) } | ${ out.ms } ms`);
    for (const f of fails) {
      console.log(`       ✖ ${ f }`);
    }
    continue;
  }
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
newsServe.kill('SIGKILL');
server.close();
process.exit(failed ? 1 : 0);
