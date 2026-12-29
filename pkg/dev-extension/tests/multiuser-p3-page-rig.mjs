// Multi-user phase 3, N=45: the page as a person who is not an administrator loads it, run for real and every request
// it makes recorded. D's N=45 found Workbench's drawer-only page calling administrator routes within seconds of a load
// (my-work/queue, workspaces/setup, workspaces/{name}/status, registrar, and the aggregator's workspaces and
// workspacestatuses) while it drew "Workbench's pages aren't open to you"; a lexical list of which modules are gated
// had said they were not reached. This runs the page instead. Not a test file: tests/multiuser-p3-page-calls.test.mjs
// runs it in a child process per scenario, so its DOM, its timers and its module state stay its own, and reads what it
// prints.
//
// What runs is the bundle's own code, compiled the way the build compiles it (multiuser-p3-page-rig-hooks.mjs): main.ts
// as the plugin loader calls it (overlay.ts's chord and restored drawer among what it starts), both products' init,
// the route table, DevShell and the page under it, AgentPanel when the drawer comes back open. Around it, the shell's
// part, in its order: the plugin loads, the app mounts with the store, the router and the shell's fetch mixin, and the
// first navigation runs the `products` guard (each product's init, which installs the login landing), then the
// `clusters` guard, which waits for loadManagement before the route resolves; the landing's beforeResolve runs last.
// Rancher's store is a stand-in with the getters the page reads and the shell's reactivity: `managementReady` is
// reactive, and `management/schemaFor` throws until it is set, as the shell's does before its schemas load.
//
// Every fetch, websocket, event stream and hub subscription is recorded with the time, the road (the aggregator's
// devapis proxy, dev-api's service proxy, the aggregator's own lists), the dev-api route, the page's install state at
// that moment and the stack that made it (the initiator D's tool could not show). dev-api answers as it does for a
// person who is not an administrator: their own routes, and 403 "Only an administrator can use this yet." for the
// rest; the aggregator's lists 503, as on the test site.
//
//   node --no-warnings multiuser-p3-page-rig.mjs '<scenario JSON>'
//
// Scenario: `size` (desktop 1440x900 or phone 390x844), `path` (the address loaded), `admin` (the shell's answer),
// `drawer` (the agent drawer kept open from the last visit, and its tab), `conversationsOpen` (the phone's
// Conversations kept open in the tab), `managementAfterRoute` (the route resolves before the shell's management store,
// the window before the admin answer), `visit` and `dwellMs` (routes walked in the tab), `managementMs` (how long loadManagement
// takes), `runMs` (how long the page runs), `own` (the dev-api routes open to the person, `METHOD /path` with `{x}` for
// a segment), `textMax` (how much of the page's text is kept). Prints one line, `PAGE-RIG <json>`.
//
// `globalThis.pageRigWorld`, set by a rig that imports this one (own-workspace-rig.mjs), answers in this file's place:
// `ready`, `answer`, `socket`, `pushed`, `dispatch`, `schema` and `done`, each optional, undefined to leave it to this one.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const scenario = {
  size: 'desktop', path: '/dashboard/dev/c/_/my-work', admin: false, drawer: null, managementMs: 1500, runMs: 8000, own: [], ...JSON.parse(process.argv[2] || '{}'),
};
const SIZES = { desktop: [1440, 900], phone: [390, 844] };
const [width, height] = SIZES[scenario.size] || SIZES.desktop;
const ORIGIN = 'https://rancher.test';
const T0 = Date.now();
const out = {
  scenario, calls: [], errors: [], missingGetters: [], dispatches: [], text: '',
};

Error.stackTraceLimit = 60;
process.env.NODE_ENV = process.env.PAGE_RIG_DEV ? 'development' : 'production';

// ── The browser ──────────────────────────────────────────────────────────────────────────────────────────────────

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="app"></div></body></html>', { url: `${ ORIGIN }${ scenario.path }`, pretendToBeVisual: true });
const { window } = dom;
const world = globalThis.pageRigWorld || {};

Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
window.matchMedia = (query) => {
  const q = String(query);
  const max = /max-width:\s*(\d+)px/.exec(q);
  const min = /min-width:\s*(\d+)px/.exec(q);
  let matches = !!(max || min);

  if (max) {
    matches = width <= Number(max[1]);
  }
  if (min) {
    matches = matches && width >= Number(min[1]);
  }
  if (/pointer:\s*coarse|hover:\s*none/.test(q)) {
    matches = scenario.size === 'phone';
  }
  if (/prefers-/.test(q)) {
    matches = false;
  }

  return {
    matches, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  };
};

class Observer {
  observe() {}

  unobserve() {}

  disconnect() {}

  takeRecords() {
    return [];
  }
}

window.ResizeObserver = Observer;
window.IntersectionObserver = Observer;
window.scrollTo = () => {};
window.HTMLElement.prototype.scrollIntoView = function() {};
window.HTMLElement.prototype.scrollTo = function() {};
window.HTMLElement.prototype.focus = window.HTMLElement.prototype.focus || function() {};
world.ready?.({ window, scenario, out });

// ── What the page sends ──────────────────────────────────────────────────────────────────────────────────────────

const ownRoutes = (scenario.own || []).map((call) => {
  const [method, shape] = String(call).split(' ');

  return { method, re: new RegExp(`^${ shape.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{x\}/g, '[^/]+') }$`) };
});
const isOwn = (method, route) => ownRoutes.some((r) => r.method === method && r.re.test(route));

const DEVAPIS = /^\/k8s\/clusters\/local\/apis\/(ui\.dev-extension[^/]*)\/v1alpha1\/namespaces\/dev-system\/devapis\/([^/?]+)\/proxy(\/[^?]*)?/;
const SERVICE = /^\/k8s\/clusters\/[^/]+\/api\/v1\/namespaces\/dev-system\/services\/http:dev-api:8080\/proxy(\/[^?]*)?/;
const STREAMS = /^\/k8s\/clusters\/local\/apis\/(ui\.dev-extension[^/]*)\/v1alpha1\/namespaces\/dev-system\/streams\/[^/?]+\/proxy(\/[^?]*)?/;
const AGGREGATOR = /^\/k8s\/clusters\/local\/apis\/(ui\.dev-extension[^/]*)\/v1alpha1(?:\/namespaces\/[^/]+)?\/([a-z]+)(\/[^?]*)?/;
const DISCOVERY = /^\/k8s\/clusters\/local\/apis\/(ui\.dev-extension[^/?]*)\/?(\?.*)?$/;
const K8S_CLUSTER = /^\/k8s\/clusters\/([^/]+)\/(v1|api|apis)(\/[^?]*)?/;
const STEVE_V1 = /^\/v1(\/[^?]*)?/;
const NORMAN_V3 = /^\/v3(\/[^?]*)?/;

/** A request's road and, for dev-api, its route. */
function classify(method, url) {
  const where = String(url).replace(/^(?:https?|wss?):\/\/[^/]+/, '');
  let m = DISCOVERY.exec(where);

  if (m) {
    return { kind: 'discovery', where, group: m[1] };
  }
  m = DEVAPIS.exec(where);
  if (m) {
    return { kind: 'dev-api', road: 'aggregator', where, route: `/${ m[2] }${ m[3] || '' }`.replace(/\/$/, '') || '/' };
  }
  m = STREAMS.exec(where);
  if (m) {
    // The aggregator's stream proxy encodes query parameters as a trailing base64 segment on terminal/chat routes.
    const route = (m[2] || '/').replace(/(.)\/$/, '$1').replace(/^(\/conversations\/[^/]+\/(?:terminal|chat))\/[^/]+$/, '$1');

    return { kind: 'dev-api', road: 'aggregator stream', where, route };
  }
  m = SERVICE.exec(where);
  if (m) {
    return { kind: 'dev-api', road: 'service', where, route: (m[1] || '/').replace(/(.)\/$/, '$1') };
  }
  m = AGGREGATOR.exec(where);
  if (m) {
    return { kind: 'aggregator', where, route: `/${ m[2] }${ m[3] || '' }` };
  }
  if (K8S_CLUSTER.test(where)) {
    return { kind: 'k8s', where, route: where.split('?')[0] };
  }
  if (STEVE_V1.test(where)) {
    return { kind: 'steve', where, route: where.split('?')[0] };
  }
  if (NORMAN_V3.test(where)) {
    return { kind: 'v3', where, route: where.split('?')[0] };
  }

  return { kind: 'other', where };
}

const ME = {
  owner: 'u-rigb', agentPod: true, adopted: false, moved: ['login', 'credential', 'prefs', 'conversations'],
};

/** What the services answer: as for this person. */
function answer(method, call) {
  const told = world.answer?.(method, call);

  if (told) {
    return told;
  }
  if (call.kind === 'discovery') {
    return call.group === 'ui.dev-extension.internal' ? [200, { kind: 'APIResourceList', groupVersion: `${ call.group }/v1alpha1`, resources: [] }] : [404, { message: 'not found' }];
  }
  if (call.kind === 'dev-api') {
    const route = call.route;

    if (!scenario.admin && !isOwn(method, route)) {
      return [403, { error: 'Only an administrator can use this yet.', answeredBy: 'dev-api' }];
    }
    if (route === '/me') {
      return [200, ME];
    }
    if (route === '/me/agent') {
      return [200, {
        state: 'running', owner: ME.owner, pod: `dev-u-${ ME.owner }/agent`, adopted: false,
      }];
    }
    if (route === '/agents-api/sessions') {
      const text = (scenario.sessions || []).map((s) => `${ s.id }\t${ s.title || s.id }${ s.cli ? `\t${ s.cli }` : '' }`).join('\n');

      return [200, { ok: true, version: 3, text }];
    }
    if (route === '/agents-api/origins') {
      const text = (scenario.sessions || []).map((s) => `${ s.id }\t${ s.by || 'panel' }`).join('\n');

      return [200, { ok: true, version: 3, text }];
    }
    if (route.startsWith('/agents-api/')) {
      return [200, { ok: true, version: 3, text: '' }];
    }
    if (route === '/conversations') {
      return [200, { conversations: scenario.sessions || [] }];
    }
    if (route === '/assistant') {
      return [200, { messages: [] }];
    }
    if (route === '/skills') {
      return [200, { skills: [] }];
    }
    if (route === '/strata/labels' || route === '/strata/notes' || /\/line-labels$/.test(route)) {
      return [200, []];
    }
    if (/^\/prefs\/[^/]+\/layout$/.test(route)) {
      return [200, { layout: '', source: 'default' }];
    }

    return [200, {}];
  }
  if (call.kind === 'aggregator') {
    return scenario.admin ? [200, { kind: 'List', items: [] }] : [503, {
      kind: 'Status', apiVersion: 'v1', status: 'Failure', message: 'read from dev-api, which could not be read', code: 503,
    }];
  }
  if (/^\/v3\/users/.test(call.where)) {
    return [200, { data: [{ id: ME.owner, username: 'rig-b' }] }];
  }
  if (/^\/(v1|v3)\/[^/?]+(\?.*)?$/.test(call.where)) {
    return [200, { data: [] }];
  }
  if (scenario.admin && /^\/k8s\/clusters\/local\/v1\/(?:namespaces\/dev-system|apps\.deployments\/dev-system\/dev-api)$/.test(call.where)) {
    return [200, { metadata: { name: call.where.split('/').pop(), annotations: {} } }];
  }

  return [404, { message: 'not found' }];
}

let installState = null;

/** The page's own frames of the stack that made a request: the initiator. */
function initiator() {
  return String(new Error().stack || '').split('\n').slice(2)
    .filter((line) => line.includes(PKG) && !line.includes('/tests/'))
    .map((line) => line.replace(/^\s*at\s+/, '').replace(`${ PKG }/`, '').replace(/file:\/\//, '').replace(/\?[^:)]*/, ''))
    .slice(0, 12);
}

function record(kind, method, url, extra = {}) {
  const call = classify(method, url);
  const entry = {
    at:      Date.now() - T0,
    kind:    extra.kind || call.kind,
    method,
    route:   call.route || '',
    road:    call.road || '',
    where:   call.where,
    via:     kind,
    install: installState ? { admin: installState.admin, checked: installState.checked } : null,
    stack:   initiator(),
    ...extra,
  };

  out.calls.push(entry);

  return { call, entry };
}

async function rigFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : String(input?.url || input);
  const method = String(init?.method || 'GET').toUpperCase();
  const { call, entry } = record('fetch', method, url);
  const [status, body] = answer(method, { ...call, body: init?.body });

  entry.status = status;
  await new Promise((resolve) => setTimeout(resolve, 20));
  entry.answeredAt = Date.now() - T0;

  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A subscription on the hub is judged by dev-api as a GET of its path by the subscriber. */
function subscribed(paths, via) {
  for (const p of paths) {
    const route = String(p).split('?')[0];

    out.calls.push({
      at: Date.now() - T0, kind: 'hub', method: 'GET', route, road: via, where: route, via, install: installState ? { admin: installState.admin, checked: installState.checked } : null, stack: initiator(),
    });
  }
}

class RigSocket {
  constructor(url) {
    this.url = String(url);
    this.readyState = 0;
    this.subs = new Set();
    this.listeners = {};
    const { call, entry } = record('socket', 'GET', this.url);
    const told = world.socket?.(call);
    const refused = Number(told) || 0;

    if (refused) {
      entry.status = refused;
    }
    setTimeout(() => {
      if (refused) {
        this.readyState = 3;
        this.emit('error', {});
        this.emit('close', { code: 1006, reason: '' });
      } else if (this.readyState === 0) {
        this.readyState = 1;
        this.emit('open', {});
        // A command's whole output on its one channel (base64.channel.k8s.io), and then its end.
        if (told?.says) {
          this.emit('message', { data: `1${ Buffer.from(told.says).toString('base64') }` });
        }
        if (told === 'ends' || told?.says) {
          this.close();
        }
      }
    }, 10);
  }

  emit(type, event) {
    this[`on${ type }`]?.(event);
    for (const fn of this.listeners[type] || []) {
      fn(event);
    }
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
  }

  send(text) {
    try {
      const frame = JSON.parse(String(text));

      if (Array.isArray(frame?.sub)) {
        const fresh = frame.sub.filter((p) => !this.subs.has(p));

        subscribed(fresh, 'socket');
        world.pushed?.(fresh, (data) => setTimeout(() => this.readyState === 1 && this.emit('message', { data }), 10));
        this.subs = new Set(frame.sub);
      }
    } catch {
      // Not a frame of the hub's.
    }
  }

  close() {
    if (this.readyState < 2) {
      this.readyState = 3;
      setTimeout(() => this.emit('close', { code: 1000, reason: '' }), 0);
    }
  }
}
RigSocket.CONNECTING = 0;
RigSocket.OPEN = 1;
RigSocket.CLOSING = 2;
RigSocket.CLOSED = 3;

class RigEventSource {
  constructor(url) {
    this.url = String(url);
    this.readyState = 0;
    record('event-stream', 'GET', this.url);
    subscribed(new URL(this.url, ORIGIN).searchParams.getAll('sub'), 'event-stream');
  }

  addEventListener() {}

  removeEventListener() {}

  close() {
    this.readyState = 2;
  }
}

/** The shell's requests go by XMLHttpRequest (axios): recorded and answered the same way. */
class RigXhr {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.listeners = {};
  }

  open(method, url) {
    this.method = String(method || 'GET').toUpperCase();
    this.url = String(url);
    this.readyState = 1;
  }

  setRequestHeader() {}

  getAllResponseHeaders() {
    return 'content-type: application/json\r\n';
  }

  getResponseHeader(name) {
    return /content-type/i.test(name) ? 'application/json' : null;
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  removeEventListener() {}

  abort() {}

  send() {
    const { call, entry } = record('xhr', this.method, this.url);
    const [status, body] = answer(this.method, call);

    entry.status = status;
    setTimeout(() => {
      this.status = status;
      this.readyState = 4;
      this.responseText = JSON.stringify(body);
      this.response = this.responseText;
      for (const type of ['readystatechange', 'load', 'loadend']) {
        this[`on${ type }`]?.({});
        (this.listeners[type] || []).forEach((fn) => fn({}));
      }
    }, 20);
  }
}

window.fetch = rigFetch;
window.XMLHttpRequest = RigXhr;
window.WebSocket = RigSocket;
window.EventSource = RigEventSource;

// The globals the page's modules reach without `window.`.
for (const name of ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'Element', 'Node', 'Text', 'Comment', 'SVGElement', 'DocumentFragment', 'ShadowRoot', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'PointerEvent', 'StorageEvent', 'getComputedStyle', 'MutationObserver', 'DOMParser', 'getSelection', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia', 'ResizeObserver', 'IntersectionObserver', 'innerWidth', 'innerHeight', 'screen', 'scrollTo', 'Image', 'FileReader', 'Storage', 'NodeFilter', 'Range']) {
  if (name in window) {
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
  }
}
globalThis.fetch = rigFetch;
globalThis.XMLHttpRequest = RigXhr;
globalThis.WebSocket = RigSocket;
globalThis.EventSource = RigEventSource;
globalThis.window = window;

process.on('unhandledRejection', (e) => {
  out.errors.push(`unhandled: ${ String(e?.stack || e).split('\n').slice(0, 4).join(' | ') }`);
});
process.on('uncaughtException', (e) => {
  out.errors.push(`uncaught: ${ String(e?.stack || e).split('\n').slice(0, 4).join(' | ') }`);
});
console.error = (...args) => {
  out.errors.push(`console.error: ${ args.map((a) => String(a?.stack || a)).join(' ').split('\n').slice(0, 10).join(' | ') }`);
};
console.warn = () => {};
console.log = () => {};
console.info = () => {};
console.debug = () => {};

// The drawer as the last visit left it (drawer.ts's key).
if (scenario.drawer) {
  window.localStorage.setItem('extension-studio.agent.drawer', JSON.stringify({ open: true, active: scenario.drawer.active || '', placement: 'right', geometry: {} }));
  if (scenario.drawer.view && scenario.drawer.active) {
    window.localStorage.setItem(`agents.view.${ scenario.drawer.active }`, scenario.drawer.view);
  }
}
// The phone's Conversations kept open in this tab (DevShell's `conversations`, page-memory.mjs's key).
if (scenario.conversationsOpen) {
  window.sessionStorage.setItem('dev-extension.conversations-open', '1');
}

// ── The page's modules ───────────────────────────────────────────────────────────────────────────────────────────

await import('./multiuser-p3-page-rig-hooks.mjs');

const Vue = await import('vue');
const { createRouter, createWebHistory, RouterView } = await import('vue-router');
const fetchMixin = (await import('@shell/mixins/fetch.client.js')).default;

installState = (await import('../install-state.ts')).installState;

const ADMIN_SCHEMAS = ['management.cattle.io.setting', 'management.cattle.io.feature', 'catalog.cattle.io.app', 'catalog.cattle.io.clusterrepo', 'catalog.cattle.io.operation'];

/** The shell's isAdminUser, over the stand-in's schemas. */
globalThis.pageRig = {
  isAdminUser(getters) {
    return ADMIN_SCHEMAS.every((type) => (getters['management/schemaFor'](type)?.resourceMethods || []).includes('PUT'));
  },
};

// ── Rancher's store, as far as the page reads it ─────────────────────────────────────────────────────────────────

const state = Vue.reactive({
  managementReady: false, prefs: { authRedirect: '' }, auth: { loggedIn: true }, i18n: { selected: 'en-us' },
});
const missing = new Set();
const GETTERS = {
  'auth/loggedIn':          () => true,
  'auth/principalId':       () => `local://${ ME.owner }`,
  'auth/v3User':            () => ({ id: ME.owner, username: 'rig-b' }),
  'auth/me':                () => ({ id: ME.owner }),
  'auth/isAdmin':           () => scenario.admin,
  'management/schemaFor':   () => (type) => {
    if (!state.managementReady) {
      throw new TypeError(`schemaFor(${ type }): the management schemas have not loaded`);
    }
    if (world.schema?.(type) === null) {
      return null;
    }

    return { id: type, resourceMethods: scenario.admin ? ['GET', 'PUT', 'DELETE'] : ['GET'] };
  },
  'management/all':         () => () => [],
  'management/byId':        () => () => null,
  'management/canList':     () => () => false,
  'cluster/schemaFor':      () => () => null,
  'cluster/all':            () => () => [],
  'cluster/byId':           () => () => null,
  'rancher/byId':           () => () => null,
  'rancher/all':            () => () => [],
  'prefs/get':              () => (key) => ({ theme: 'light', 'pref-theme': 'light' }[key]),
  'prefs/theme':            () => 'light',
  'i18n/t':                 () => (key) => key,
  'i18n/exists':            () => () => false,
  'i18n/selectedLocaleLabel': () => 'English',
  'features/get':           () => () => false,
  currentCluster:           () => ({ id: 'local' }),
  clusterId:                () => 'local',
  currentProduct:           () => ({ name: 'dev' }),
  productId:                () => 'dev',
  isSingleProduct:          () => null,
  isRancher:                () => true,
  isExplorer:               () => false,
  'type-map/activeProducts': () => [],
  'type-map/isProductActive': () => () => true,
};
const getters = new Proxy({}, {
  get(_, key) {
    if (typeof key !== 'string') {
      return undefined;
    }
    if (GETTERS[key]) {
      return GETTERS[key]();
    }
    missing.add(key);

    return undefined;
  },
  has: (_, key) => !!GETTERS[key],
});
let managementLoading = null;
const store = {
  state,
  getters,
  commit() {},
  async dispatch(type, payload) {
    out.dispatches.push(String(type));
    if (type === 'loadManagement') {
      managementLoading ||= new Promise((resolve) => setTimeout(() => {
        state.managementReady = true;
        resolve();
      }, scenario.managementMs));

      return managementLoading;
    }
    if (/\/request$/.test(type)) {
      const url = String(payload?.url || payload?.opt?.url || '');
      const method = String(payload?.method || payload?.opt?.method || 'GET').toUpperCase();
      const { call, entry } = record('store', method, url);
      const [status, body] = answer(method, call);

      entry.status = status;
      if (status >= 400) {
        throw Object.assign(new Error(body?.error || body?.message || String(status)), { status, _status: status });
      }

      return body;
    }
    const found = world.dispatch?.(type, payload, record);

    if (found !== undefined) {
      return found;
    }
    if (/findAll$|findMatching$/.test(type)) {
      return [];
    }
    if (/\/find$/.test(type)) {
      throw Object.assign(new Error('not found'), { status: 404, _status: 404 });
    }

    return undefined;
  },
  watch(fn, cb, opts) {
    return Vue.watch(() => fn(state, getters), cb, opts);
  },
  $extension: { getPlugins: () => ({}) },
};

// ── The plugin, loaded as the shell loads it ─────────────────────────────────────────────────────────────────────

const routes = [];
const products = [];
const noop = () => undefined;
const dsl = new Proxy({}, { get: () => noop });
const plugin = new Proxy({
  id: 'dev-extension-0.0.0', name: 'dev-extension', metadata: {}, addRoutes: (list) => routes.push(...list), addProduct: (p) => products.push(p), DSL: () => dsl,
}, { get: (target, key) => (key in target ? target[key] : noop), set: (target, key, value) => { target[key] = value;

  return true; } });

try {
  (await import('../main.ts')).default(plugin);
} catch (e) {
  out.errors.push(`main: ${ String(e?.stack || e).split('\n').slice(0, 6).join(' | ') }`);
}

// ── The app and the first navigation ─────────────────────────────────────────────────────────────────────────────

const Blank = { name: 'RancherPage', render: () => Vue.h('main', { 'data-rancher-page': 'yes' }, 'Rancher') };
const router = createRouter({
  history: createWebHistory('/dashboard/'),
  routes:  [
    { path: '/', name: 'index', component: Blank },
    { path: '/home', name: 'home', component: Blank },
    { path: '/:rest(.*)*', name: 'not-found', component: Blank },
    ...routes.map((r) => r.route || r),
  ],
});
let productsStarted = false;

// The shell's `products` guard: each product's init, once, inside the first navigation.
router.beforeEach(() => {
  if (!productsStarted) {
    productsStarted = true;
    for (const product of products) {
      try {
        product?.init?.(plugin, store);
      } catch (e) {
        out.errors.push(`product init: ${ String(e?.stack || e).split('\n').slice(0, 4).join(' | ') }`);
      }
    }
  }
});
// The shell's `clusters` guard: the management store is loaded before any route of Rancher's resolves.
// `managementAfterRoute` lets the route resolve first, for the window in which the page does not know the answer yet.
router.beforeEach(async() => {
  const loading = store.dispatch('loadManagement');

  if (!scenario.managementAfterRoute) {
    await loading;
  }
});
store.$router = router;

const app = Vue.createApp({ name: 'RancherRoot', render: () => Vue.h(RouterView) });

app.mixin(fetchMixin);
app.use(router);
app.config.globalProperties.$store = store;
app.config.globalProperties.t = (key) => key;
app.config.globalProperties.$plugin = plugin;
app.config.errorHandler = (e, _vm, info) => {
  out.errors.push(`vue (${ info }): ${ String(e?.stack || e).split('\n').slice(0, 10).join(' | ') }`);
};
app.config.warnHandler = () => {};
app.provide('store', store);
app.mount('#app');

router.push(scenario.path.replace(/^\/dashboard/, '') || '/').catch((e) => {
  out.errors.push(`navigation: ${ String(e?.message || e) }`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `visit`: the other addresses the person goes to, one after another in the same tab, `dwellMs` apart.
for (const next of scenario.visit || []) {
  await sleep(scenario.dwellMs || 1500);
  out.calls.push({ at: Date.now() - T0, kind: 'visit', where: next });
  await router.push(next.replace(/^\/dashboard/, '')).catch((e) => {
    out.errors.push(`navigation to ${ next }: ${ String(e?.message || e) }`);
  });
}
await sleep(scenario.runMs);
await world.done?.({ window, sleep, router });

out.route = router.currentRoute.value.fullPath;
out.text = String(document.body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, scenario.textMax || 600);
out.missingGetters = [...missing];
out.missingImports = globalThis.pageRigMissingImports || [];
out.install = { admin: installState.admin, checked: installState.checked, noAccess: installState.noAccess };
process.stdout.write(`PAGE-RIG ${ JSON.stringify(out) }\n`);
process.exit(0);
