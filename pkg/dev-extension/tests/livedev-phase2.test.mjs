// Live dev Phase 2: the entry gate (agents/docs/live-dev/plan.md §6.3, §6.4 and "Phase 2, as built").
//
// What is checked here, in node (the Chrome rig, scripts/livedev-p2-rig.sh, runs the real bundles):
//   - channel.ts run for real against a stand-in browser whose every host function refuses a wrong `this`, as
//     Chrome's do: the URL parameter (saved, then stripped, the rest of the URL as it was), sessionStorage as
//     the one place the channel is read from, the shared state and its read-only view, the stable gate's
//     decision in each case (no live plugin, live on its way, live started, live declined, live broken, not
//     signed in yet), the bounded wait, the fallback note and its reload, and the live badge (a live tab's only:
//     "Live", top-right, a click back to stable; a stable tab draws nothing since 2026-11-16);
//   - index.ts run for real over that: which build starts the product, and that a gate in trouble leaves a
//     stable tab its product;
//   - the installers' silence: every `install` and `reconciler` site of step C4's table, and every entry point
//     that drives them, does nothing in a live build;
//   - the channel's definitions: 'stable' in the release's vue.config.js, 'live' only in the live tool's;
//   - static: what index.ts evaluates, and no browser host function kept as a property in the gate's files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SITES } from './page-write-sites.mjs';
import { LIVE_LIBRARY, liveConfigFiles } from '../live-tool.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const NOT_RUNNING = 'the live build is not running';
const STATE = Symbol.for('dev-extension.channel');

// ── A browser to run the gate in ────────────────────────────────────────────────────────────────

/**
 * A stand-in for the page, as much of it as the gate touches. Each host function checks its `this` the way
 * Chrome does ("Illegal invocation"), so code that keeps one as a property of something else fails here
 * as it would in Chrome, and not only there.
 */
function browser({ url = '/dashboard/home', storage = {}, refuseStorage = false } = {}) {
  const log = { replaced: [], reloads: 0, navigations: [], timers: [], cleared: [], writes: [], opened: [] };
  const illegal = (name) => new TypeError(`Failed to execute '${ name }': Illegal invocation`);
  const store = new Map(Object.entries(storage));
  const sessionStorage = {
    getItem(key) {
      if (this !== sessionStorage) {
        throw illegal('getItem');
      }
      if (refuseStorage) {
        throw new Error('SecurityError: storage is refused');
      }

      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      if (this !== sessionStorage) {
        throw illegal('setItem');
      }
      if (refuseStorage) {
        throw new Error('SecurityError: storage is refused');
      }
      log.writes.push([key, String(value)]);
      store.set(key, String(value));
    },
    removeItem(key) {
      if (this !== sessionStorage) {
        throw illegal('removeItem');
      }
      if (refuseStorage) {
        throw new Error('SecurityError: storage is refused');
      }
      log.writes.push([key, null]);
      store.delete(key);
    },
  };
  const at = new URL(url, 'https://rancher.test');
  const location = {
    get pathname() {
      return at.pathname;
    },
    get search() {
      return at.search;
    },
    get hash() {
      return at.hash;
    },
    get href() {
      return at.href;
    },
    reload() {
      if (this !== location) {
        throw illegal('reload');
      }
      log.reloads++;
    },
    replace(to) {
      if (this !== location) {
        throw illegal('replace');
      }
      log.navigations.push(to);
    },
  };
  const history = {
    state: { position: 3, current: at.pathname + at.search },
    replaceState(state, title, to) {
      if (this !== history) {
        throw illegal('replaceState');
      }
      log.replaced.push({ state, to });
      history.state = state;
      const next = new URL(to, at.href);

      at.search = next.search;
      at.hash = next.hash;
      at.pathname = next.pathname;
    },
  };
  const elements = new Map();
  const element = (tag) => {
    const listeners = {};
    const el = {
      tagName:  tag.toUpperCase(),
      id:       '',
      style:    { cssText: '' },
      dataset:  {},
      children: [],
      attrs:    {},
      type:     '',
      set textContent(text) {
        el.children = [];
        el._text = text;
      },
      get textContent() {
        return el._text ?? el.children.map((c) => c.textContent).join('');
      },
      setAttribute(name, value) {
        if (this !== el) {
          throw illegal('setAttribute');
        }
        el.attrs[name] = value;
      },
      appendChild(child) {
        if (this !== el) {
          throw illegal('appendChild');
        }
        el.children.push(child);
        child.parent = el;
        if (child.id) {
          elements.set(child.id, child);
        }

        return child;
      },
      // A live tab that falls back to stable takes its badge off the page.
      remove() {
        if (this !== el) {
          throw illegal('remove');
        }
        if (el.parent) {
          el.parent.children = el.parent.children.filter((c) => c !== el);
          el.parent = null;
        }
        if (el.id && elements.get(el.id) === el) {
          elements.delete(el.id);
        }
      },
      addEventListener(type, fn) {
        if (this !== el) {
          throw illegal('addEventListener');
        }
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener(type, fn) {
        if (this !== el) {
          throw illegal('removeEventListener');
        }
        listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
      },
      fire(type) {
        for (const fn of [...(listeners[type] || [])]) {
          fn({ type, target: el });
        }
      },
      listeners,
      querySelector(selector) {
        const m = /\[data-action="?(\w+)"?\]/.exec(selector);

        return m ? el.children.find((c) => c.dataset.action === m[1]) || null : null;
      },
    };

    return el;
  };
  const body = element('body');
  const document = {
    body,
    documentElement: element('html'),
    getElementById(id) {
      if (this !== document) {
        throw illegal('getElementById');
      }

      return elements.get(id) || null;
    },
    createElement(tag) {
      if (this !== document) {
        throw illegal('createElement');
      }
      const el = element(tag);

      return el;
    },
  };
  // A page answers window[id] with the element of that id until something assigns the name: Chrome's
  // named access, which the gate has to tell from a plugin's global.
  // The window's own events and window.open (Open live tab), refusing a wrong `this`.
  const windowListeners = {};
  const windowOwn = {
    sessionStorage,
    location,
    history,
    addEventListener(type, fn) {
      if (this !== window) {
        throw illegal('addEventListener');
      }
      (windowListeners[type] = windowListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (this !== window) {
        throw illegal('removeEventListener');
      }
      windowListeners[type] = (windowListeners[type] || []).filter((f) => f !== fn);
    },
    dispatchEvent(event) {
      if (this !== window) {
        throw illegal('dispatchEvent');
      }
      for (const fn of [...(windowListeners[event.type] || [])]) {
        fn(event);
      }

      return true;
    },
    open(url, target, features) {
      if (this !== window) {
        throw illegal('open');
      }
      log.opened.push({ url, target, features });

      return null;
    },
  };
  const window = new Proxy(windowOwn, {
    get: (target, key) => (key in target || typeof key !== 'string' ? target[key] : elements.get(key)),
  });

  // An element appended under body is findable by id from then on, as in a page.
  const append = body.appendChild;

  body.appendChild = function(child) {
    if (this !== body) {
      throw illegal('appendChild');
    }
    const out = append.call(body, child);

    if (child.id) {
      elements.set(child.id, child);
    }

    return out;
  };
  const addScript = (id, { ran = false } = {}) => {
    const script = element('script');

    script.id = id;
    elements.set(id, script);
    if (ran) {
      window[id] = { default() {} };
    }

    return script;
  };

  return { window, document, log, store, addScript, elements, at };
}

/** Chrome's timers: a call with `this` bound to anything but the window is refused. */
function chromeTimers(log) {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const pending = new Map();
  let next = 1;

  globalThis.setTimeout = function(fn, ms) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Failed to execute \'setTimeout\' on \'Window\': Illegal invocation');
    }
    const id = next++;

    pending.set(id, fn);
    log.timers.push({ id, ms });

    return id;
  };
  globalThis.clearTimeout = function(id) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Failed to execute \'clearTimeout\' on \'Window\': Illegal invocation');
    }
    log.cleared.push(id);
    pending.delete(id);
  };

  return {
    // Fire every pending timer, as if its time had come.
    elapse() {
      for (const [id, fn] of [...pending]) {
        pending.delete(id);
        fn();
      }
    },
    restore() {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    },
  };
}

/** A stand-in for the shell's store: the two getters the gate reads, and Vuex's watch. */
function shellStore({ fromHeader = 'true', loggedIn = false } = {}) {
  const auth = { fromHeader, loggedIn };
  const watchers = [];
  const getters = {
    get 'auth/fromHeader'() {
      return auth.fromHeader;
    },
    get 'auth/loggedIn'() {
      return auth.loggedIn;
    },
  };
  const store = {
    getters,
    watch(fn, cb) {
      if (this !== store) {
        throw new TypeError('store.watch called off its store');
      }
      const w = { fn, cb, last: fn({}, getters) };

      watchers.push(w);

      return () => watchers.splice(watchers.indexOf(w), 1);
    },
  };

  return {
    internal: { store, app: {} },
    signIn() {
      auth.fromHeader = 'true';
      auth.loggedIn = true;
      for (const w of [...watchers]) {
        const now = w.fn({}, getters);

        if (now !== w.last) {
          w.last = now;
          w.cb(now);
        }
      }
    },
    watchers,
  };
}

// The gate's modules, type-stripped, as the page runs them: one copy per build channel, because CHANNEL is
// fixed when the module is evaluated (in the bundle, when it is compiled).
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p2-'));

for (const file of ['live-tool.mjs', 'node-busy.mjs']) {
  fs.copyFileSync(path.join(PKG, file), path.join(scratch, file));
}
fs.writeFileSync(path.join(scratch, 'channel.mjs'), stripTypeScriptTypes(read('channel.ts')).replace('from \'./live-tool.mjs\'', 'from \'./live-tool.mjs\''));
fs.writeFileSync(path.join(scratch, 'index.mjs'), stripTypeScriptTypes(read('index.ts'))
  .replace(/^import type [^\n]*\n/m, '')
  .replace('from \'./channel\'', 'from \'./channel.mjs\''));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));

let copies = 0;

/** A fresh copy of channel.ts and index.ts for one page, built for `channel`. */
async function gateFor(channel) {
  const dir = path.join(scratch, `copy-${ ++copies }`);

  fs.mkdirSync(dir);
  for (const file of ['live-tool.mjs', 'node-busy.mjs', 'channel.mjs', 'index.mjs']) {
    fs.copyFileSync(path.join(scratch, file), path.join(dir, file));
  }
  const before = process.env.DEV_CHANNEL;

  process.env.DEV_CHANNEL = channel;
  try {
    const channelModule = await import(pathToFileURL(path.join(dir, 'channel.mjs')).href);
    const indexModule = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);

    return { ...channelModule, gate: indexModule.default };
  } finally {
    if (before === undefined) {
      delete process.env.DEV_CHANNEL;
    } else {
      process.env.DEV_CHANNEL = before;
    }
  }
}

/** Put a page in place for one test: the globals, Chrome's timers, and `require('./main')`, recorded. */
function onPage(page) {
  const timers = chromeTimers(page.log);
  const started = [];

  globalThis.window = page.window;
  globalThis.document = page.document;
  globalThis.require = (what) => {
    assert.equal(what, './main');

    return { default: (plugin) => started.push(plugin) };
  };

  return {
    started,
    timers,
    done() {
      timers.restore();
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.require;
    },
  };
}

/** The live badge as the person sees it, or null when the page has none: which state drew it, its word, its tooltip. */
const pill = (page) => {
  const el = page.document.getElementById('dev-channel-pill');

  return el ? { state: el.dataset.state, text: el.textContent, tip: el.dataset.tip } : null;
};
const view = (page) => JSON.parse(JSON.stringify(page.window.__devChannel ?? null));

// ── The URL parameter and sessionStorage ────────────────────────────────────────────────────────

test('?dev-channel= is taken off the URL with every other parameter left exactly as written', async() => {
  const { withoutChannelParam, channelParam } = await gateFor('stable');

  assert.equal(withoutChannelParam(''), '');
  assert.equal(withoutChannelParam('?dev-channel=live'), '');
  assert.equal(withoutChannelParam('?a=1&dev-channel=live&b=2'), '?a=1&b=2');
  assert.equal(withoutChannelParam('?q=a%20b+c&dev-channel=stable'), '?q=a%20b+c', 'the rest keeps its own encoding');
  assert.equal(withoutChannelParam('?dev-channel'), '');
  assert.equal(withoutChannelParam('?dev-channel=live&dev-channel=stable&x'), '?x');
  assert.equal(withoutChannelParam('?x=dev-channel%3Dlive'), '?x=dev-channel%3Dlive', 'only the parameter of that name');
  assert.equal(withoutChannelParam('?dev%2Dchannel=live'), '', 'its name encoded is the same name');
  assert.equal(channelParam('?dev-channel=live'), 'live');
  assert.equal(channelParam('?a=1&dev-channel=stable'), 'stable');
  assert.equal(channelParam('?dev-channel=LIVE'), null, 'only the two names');
  assert.equal(channelParam('?dev-channel=live&dev-channel=stable'), 'stable', 'the last one, as the browser reads it');
  assert.equal(channelParam(''), null);
});

test('the channel is read from sessionStorage; ?dev-channel=live only sets it, forgets a fallback, and is stripped from the URL at once', async() => {
  const page = browser({ url: '/dashboard/c/local/explorer?q=1&dev-channel=live#pods', storage: { 'dev.channel.fallback': 'an old reason' } });
  const tab = onPage(page);

  try {
    const { wantedChannel } = await gateFor('stable');

    assert.equal(wantedChannel(), 'live');
    assert.equal(page.store.get('dev.channel'), 'live');
    assert.equal(page.store.has('dev.channel.fallback'), false, 'asking again is the retry');
    assert.deepEqual(page.log.replaced.map((r) => r.to), ['/dashboard/c/local/explorer?q=1#pods']);
    assert.equal(page.log.replaced[0].state, page.window.history.state, 'the router\'s history state is kept');
    // The other bundle, on the same page, reads the same without touching the URL again.
    const other = await gateFor('live');

    assert.equal(other.wantedChannel(), 'live');
    assert.equal(page.log.replaced.length, 1);
    assert.equal(view(page).wanted, 'live');
  } finally {
    tab.done();
  }
  // A reload, a route change or a cluster switch: a new page with the same tab's storage and no parameter.
  const again = browser({ url: '/dashboard/c/c-abc12/explorer', storage: { 'dev.channel': 'live' } });
  const next = onPage(again);

  try {
    assert.equal((await gateFor('stable')).wantedChannel(), 'live');
    assert.deepEqual(again.log.replaced, []);
    assert.deepEqual(again.log.writes, [], 'nothing written: the URL asked for nothing');
  } finally {
    next.done();
  }
});

test('?dev-channel=stable sets stable; an unknown value is stripped and not saved; storage that refuses means stable', async() => {
  for (const [url, storage, want, stored] of [
    ['/x?dev-channel=stable', { 'dev.channel': 'live', 'dev.channel.fallback': 'r' }, 'stable', 'stable'],
    ['/x?dev-channel=bogus', { 'dev.channel': 'live' }, 'live', 'live'],
    ['/x?dev-channel=bogus', {}, 'stable', undefined],
  ]) {
    const page = browser({ url, storage });
    const tab = onPage(page);

    try {
      assert.equal((await gateFor('stable')).wantedChannel(), want, url);
      assert.equal(page.store.get('dev.channel'), stored, url);
      assert.equal(page.at.search, '', `${ url }: stripped whatever it said`);
    } finally {
      tab.done();
    }
  }
  const refused = browser({ url: '/x?dev-channel=live', refuseStorage: true });
  const tab = onPage(refused);

  try {
    assert.equal((await gateFor('stable')).wantedChannel(), 'stable', 'a channel storage cannot hold is not a channel');
    assert.equal(refused.at.search, '', 'and the parameter goes, so a reload cannot ask again');
  } finally {
    tab.done();
  }
});

test('the shared state: the first claim wins, and window.__devChannel is a read-only view of it that both bundles share', async() => {
  const page = browser();
  const tab = onPage(page);

  try {
    const one = await gateFor('stable');
    const two = await gateFor('live');

    one.wantedChannel();
    assert.equal(one.claimPage('stable'), true);
    assert.equal(two.claimPage('live'), false, 'the other bundle, a separate copy of the module, sees the claim');
    assert.equal(one.claimPage('stable'), false, 'and a second claim of the same channel is refused too');
    assert.deepEqual(view(page), { active: 'stable', wanted: 'stable' });
    assert.ok(Object.isFrozen(page.window.__devChannel));
    assert.throws(() => {
      'use strict';
      page.window.__devChannel = { active: 'live' };
    }, TypeError);
    assert.throws(() => {
      'use strict';
      page.window.__devChannel.active = 'live';
    }, TypeError);
    assert.equal(page.window.__devChannel.active, 'stable');
    assert.equal(Object.keys(page.window).includes('__devChannel'), false, 'not enumerable');
    assert.equal(page.window[STATE].active, 'stable');
  } finally {
    tab.done();
  }
});

test('signedIn: what the shell knows when a plugin starts - its auth header at boot, its sign-in after a local login', async() => {
  const { signedIn } = await gateFor('stable');

  assert.equal(signedIn(undefined), true, 'no store: decide now');
  assert.equal(signedIn({ store: { getters: { 'auth/fromHeader': 'true' } } }), true);
  assert.equal(signedIn({ store: { getters: { 'auth/fromHeader': 'none' } } }), true, 'Rancher without auth');
  assert.equal(signedIn({ store: { getters: { 'auth/fromHeader': 'false' } } }), false, 'the login page: X-Api-Cattle-Auth: false');
  assert.equal(signedIn({ store: { getters: { 'auth/fromHeader': null } } }), true, 'no header: decide now');
  assert.equal(signedIn({ store: { getters: { 'auth/fromHeader': 'false', 'auth/loggedIn': true } } }), true);
});

// ── The gate: which build starts ────────────────────────────────────────────────────────────────

test('a stable tab: the release starts its product at once, and the gate leaves nothing else behind', async() => {
  const page = browser();
  const tab = onPage(page);

  try {
    const { gate } = await gateFor('stable');
    const plugin = { id: 'stable' };

    gate(plugin, shellStore().internal);
    assert.deepEqual(tab.started, [plugin]);
    assert.deepEqual(view(page), { active: 'stable', wanted: 'stable' });
    assert.equal(pill(page), null, 'no pill');
    assert.deepEqual(page.log.timers, [], 'no timer');
    assert.deepEqual(page.log.writes, [], 'nothing written to sessionStorage');
    assert.deepEqual(page.log.replaced, [], 'the URL untouched');
    // The live build, also on the page, in the same tab: it starts nothing.
    const live = await gateFor('live');

    live.gate({ id: 'live' }, shellStore().internal);
    assert.equal(tab.started.length, 1);
  } finally {
    tab.done();
  }
});

test('a live tab with no live plugin (Phase 2 as released): stable starts at once, says the live build is not running, and keeps nothing', async() => {
  const page = browser({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(page);

  try {
    const { gate } = await gateFor('stable');

    gate({ id: 'stable' }, shellStore().internal);
    assert.equal(tab.started.length, 1);
    assert.deepEqual(view(page), { active: 'stable', wanted: 'live', fallback: NOT_RUNNING });
    // A stable tab draws nothing: why it is not live is on __devChannel, and going live is the Dev menu's.
    assert.equal(pill(page), null);
    assert.equal(page.log.reloads + page.log.navigations.length, 0, 'no reload');
    assert.deepEqual(page.log.timers, []);
    assert.deepEqual(page.log.writes, [], 'nothing kept: the next load looks again');
  } finally {
    tab.done();
  }
});

test('a live tab with the live script still downloading: stable steps aside and waits, bounded; live starts and the bound goes', async() => {
  const page = browser({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(page);

  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');
    const script = page.addScript(LIVE_LIBRARY);

    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab.started, []);
    assert.equal(pill(page).state, 'waiting');
    assert.deepEqual(page.log.timers.map((t) => t.ms), [20_000], 'one timer: the bound');
    assert.deepEqual(Object.keys(script.listeners).sort(), ['error', 'load']);
    // Rancher's onload runs first and starts the plugin; then the gate's listener.
    page.window[LIVE_LIBRARY] = { default() {} };
    live.gate({ id: 'live' }, shellStore().internal);
    script.fire('load');
    assert.equal(tab.started.length, 1);
    assert.equal(tab.started[0].id, 'live');
    assert.deepEqual(view(page), { active: 'live', wanted: 'live' });
    assert.equal(pill(page).state, 'live');
    assert.deepEqual(page.log.cleared, [page.log.timers[0].id], 'the bound cleared');
    assert.deepEqual(script.listeners.load, []);
    assert.equal(page.log.reloads + page.log.navigations.length, 0);
  } finally {
    tab.done();
  }
});

test('the live script fails, or does not answer within the bound, or runs and does not start: the reason is kept and the page reloads to stable', async() => {
  for (const [how, expected] of [
    ['error', 'the live build could not be loaded'],
    ['timeout', 'the live build did not start within 20 s'],
    ['declined', 'the live build did not start'],
  ]) {
    const page = browser({ url: '/dashboard/home?dev-channel=live', storage: {} });
    const tab = onPage(page);

    try {
      const { gate } = await gateFor('stable');
      const script = page.addScript(LIVE_LIBRARY);

      gate({ id: 'stable' }, shellStore().internal);
      assert.deepEqual(tab.started, [], how);
      if (how === 'error') {
        script.fire('error');
      } else if (how === 'timeout') {
        tab.timers.elapse();
      } else {
        page.window[LIVE_LIBRARY] = { default() {} };
        script.fire('load');
      }
      assert.equal(page.store.get('dev.channel.fallback'), expected, how);
      assert.equal(view(page).fallback, expected);
      assert.equal(page.log.reloads, 1, `${ how }: one reload`);
      assert.deepEqual(page.log.navigations, [], 'the parameter was already stripped, so a plain reload');
      assert.equal(pill(page), null, 'the waiting badge is taken off as the tab falls back');
    } finally {
      tab.done();
    }
    // The load after the reload: stable at once, the reason kept on __devChannel, no badge, and the live build refused.
    const after = browser({ storage: { 'dev.channel': 'live', 'dev.channel.fallback': expected } });
    const next = onPage(after);

    try {
      const stable = await gateFor('stable');
      const live = await gateFor('live');

      after.addScript(LIVE_LIBRARY);
      live.gate({ id: 'live' }, shellStore().internal);
      stable.gate({ id: 'stable' }, shellStore().internal);
      assert.deepEqual(next.started.map((p) => p.id), ['stable'], `${ how }: stable alone, whichever ran first`);
      assert.deepEqual(view(after), { active: 'stable', wanted: 'live', fallback: expected });
      assert.equal(pill(after), null);
      assert.deepEqual(after.log.timers, [], 'no wait');
      assert.equal(after.log.reloads, 0, 'and no second reload');
    } finally {
      next.done();
    }
  }
});

test('the live build ran first: started (stable steps aside), declined (stable starts in place), broken after claiming (reload)', async() => {
  // Started.
  let page = browser({ storage: { 'dev.channel': 'live' } });
  let tab = onPage(page);

  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');

    page.addScript(LIVE_LIBRARY, { ran: true });
    live.gate({ id: 'live' }, shellStore().internal);
    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab.started.map((p) => p.id), ['live']);
    assert.equal(pill(page).state, 'live');
    assert.deepEqual(page.log.timers, [], 'nothing to wait for');
  } finally {
    tab.done();
  }
  // Declined: it ran and claimed nothing, so nothing of it started.
  page = browser({ storage: { 'dev.channel': 'live' } });
  tab = onPage(page);
  try {
    const stable = await gateFor('stable');

    page.addScript(LIVE_LIBRARY, { ran: true });
    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab.started.map((p) => p.id), ['stable']);
    assert.equal(page.store.get('dev.channel.fallback'), 'the live build did not start');
    assert.equal(page.log.reloads, 0, 'in place');
  } finally {
    tab.done();
  }
  // Broken: it claimed the page and threw while starting, so part of it may be running: reload.
  page = browser({ storage: { 'dev.channel': 'live' } });
  tab = onPage(page);
  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');

    page.addScript(LIVE_LIBRARY, { ran: true });
    globalThis.require = () => ({
      default() {
        throw new Error('boom in main');
      },
    });
    assert.throws(() => live.gate({ id: 'live' }, shellStore().internal), /boom in main/, 'the shell sees the throw');
    assert.equal(view(page).failed, 'boom in main');
    globalThis.require = () => ({ default: (plugin) => tab.started.push(plugin) });
    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab.started, []);
    assert.equal(page.store.get('dev.channel.fallback'), 'the live build failed to start: boom in main');
    assert.equal(page.log.reloads, 1);
  } finally {
    tab.done();
  }
});

test('a live tab on the login page: nothing starts; after the local sign-in the live plugin has started, or the page reloads to stable', async() => {
  // The live plugin arrives with the shell's second loadPlugins, before the navigation that marks the sign-in.
  let page = browser({ storage: { 'dev.channel': 'live' } });
  let tab = onPage(page);

  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');
    const shell = shellStore({ fromHeader: 'false' });

    stable.gate({ id: 'stable' }, shell.internal);
    assert.deepEqual(tab.started, []);
    assert.equal(pill(page).state, 'signin');
    assert.equal(shell.watchers.length, 1, 'watching the store, not polling');
    assert.deepEqual(page.log.timers, []);
    page.addScript(LIVE_LIBRARY, { ran: true });
    live.gate({ id: 'live' }, shell.internal);
    shell.signIn();
    assert.deepEqual(tab.started.map((p) => p.id), ['live']);
    assert.equal(pill(page).state, 'live');
    assert.equal(shell.watchers.length, 0);
    assert.equal(page.log.reloads, 0);
  } finally {
    tab.done();
  }
  // No live plugin: the shell has finished its second load when it marks the sign-in, so nothing is coming.
  page = browser({ storage: { 'dev.channel': 'live' } });
  tab = onPage(page);
  try {
    const stable = await gateFor('stable');
    const shell = shellStore({ fromHeader: 'false' });

    stable.gate({ id: 'stable' }, shell.internal);
    shell.signIn();
    assert.deepEqual(tab.started, []);
    assert.equal(page.store.get('dev.channel.fallback'), NOT_RUNNING);
    assert.equal(page.log.reloads, 1);
    assert.deepEqual(page.log.timers, [], 'decided at once: nothing on its way');
  } finally {
    tab.done();
  }
});

test('a fallback that cannot be kept does not reload: the live badge stays, and its click is the way out', async() => {
  const page = browser({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(page);

  try {
    const { gate } = await gateFor('stable');
    const script = page.addScript(LIVE_LIBRARY);

    gate({ id: 'stable' }, shellStore().internal);
    // Storage stops taking writes (a full quota) between the gate and the failure.
    page.window.sessionStorage.setItem = function() {
      throw new Error('QuotaExceededError');
    };
    script.fire('error');
    assert.equal(page.log.reloads, 0);
    assert.deepEqual(pill(page), {
      state: 'stuck', text: 'Live', tip: 'The live build did not start (the live build could not be loaded). Click to go back to stable.',
    });
    // Storage still refuses, and the click reloads anyway: a tab whose storage takes no channel shows stable.
    page.document.getElementById('dev-channel-pill').fire('click');
    assert.equal(page.log.reloads, 1);
  } finally {
    tab.done();
  }
});

test('the live badge: "Live" in the top-right corner, a click sets the channel back and reloads without the parameter', async() => {
  const page = browser({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(page);

  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');

    page.addScript(LIVE_LIBRARY, { ran: true });
    live.gate({ id: 'live' }, shellStore().internal);
    stable.gate({ id: 'stable' }, shellStore().internal);
    const el = page.document.getElementById('dev-channel-pill');

    assert.deepEqual(pill(page), { state: 'live', text: 'Live', tip: 'This tab runs the live build. Click to go back to stable.' });
    assert.equal(el.tagName, 'BUTTON');
    assert.equal(el.attrs.type, 'button');
    assert.equal(el.children.length, 0, '"Live" and nothing else: no build number, no news, no buttons');
    // No header in this page, so where a 55px one would put it: level with its middle line.
    assert.match(el.style.cssText, /position:fixed;top:18px;right:8px/);
    assert.doesNotMatch(el.style.cssText, /left:|bottom:/);
    el.fire('click');
    assert.equal(page.store.get('dev.channel'), 'stable');
    assert.equal(page.log.reloads, 1);
    // A Rancher page that wrote the parameter back into the URL: the reload goes to the URL without it.
    page.window.history.replaceState(null, '', '/dashboard/home?dev-channel=live&a=1');
    const { reloadPage } = stable;

    reloadPage();
    assert.deepEqual(page.log.navigations, ['/dashboard/home?a=1']);
  } finally {
    tab.done();
  }
});

test('Retry live is gone with the pill\'s buttons: the Dev menu\'s switch to live forgets a fallback and reloads', async() => {
  const page = browser({ storage: { 'dev.channel': 'live', 'dev.channel.fallback': 'the live build did not start' } });
  const tab = onPage(page);

  try {
    const { gate, switchToLive } = await gateFor('stable');

    gate({ id: 'stable' }, shellStore().internal);
    assert.equal(pill(page), null, 'a tab that fell back is a stable tab, and draws nothing');
    switchToLive();
    assert.equal(page.store.has('dev.channel.fallback'), false);
    assert.equal(page.store.get('dev.channel'), 'live');
    assert.equal(page.log.reloads, 1);
  } finally {
    tab.done();
  }
});

test('the parameter is stripped again once the shell\'s router has made its first navigation, which writes the address it read back', async() => {
  const page = browser({ url: '/dashboard/home?dev-channel=live' });
  const tab = onPage(page);
  let ready = null;

  try {
    const { wantedChannel } = await gateFor('stable');
    const router = {
      isReady() {
        return new Promise((resolve) => {
          ready = resolve;
        });
      },
    };

    wantedChannel({ app: { router } });
    assert.equal(page.at.search, '');
    // The router's first navigation puts back what it read before any plugin ran.
    page.window.history.replaceState({ position: 1 }, '', '/dashboard/home?dev-channel=live');
    ready();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.at.search, '');
    assert.deepEqual(page.log.replaced.at(-1).state, { position: 1 }, 'the router\'s state kept');
  } finally {
    tab.done();
  }
});

test('a gate in trouble never leaves a stable tab without its product, and never lets a live build start', async() => {
  const page = browser({ storage: { 'dev.channel': 'live' } });
  const tab = onPage(page);

  try {
    const stable = await gateFor('stable');
    const live = await gateFor('live');

    // getElementById throws: the live tab's checks cannot run.
    page.document.getElementById = () => {
      throw new Error('a broken page');
    };
    live.gate({ id: 'live' }, shellStore().internal);
    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab.started.map((p) => p.id), ['live'], 'live wanted, live claimed before the stable gate broke: stable stays out');
  } finally {
    tab.done();
  }
  const page2 = browser({ storage: { 'dev.channel': 'live' } });
  const tab2 = onPage(page2);

  try {
    const stable = await gateFor('stable');

    page2.document.getElementById = () => {
      throw new Error('a broken page');
    };
    stable.gate({ id: 'stable' }, shellStore().internal);
    assert.deepEqual(tab2.started.map((p) => p.id), ['stable']);
    assert.equal(view(page2).active, 'stable');
  } finally {
    tab2.done();
  }
  // The live build's own gate: storage that throws leaves the page to stable.
  const page3 = browser({ storage: { 'dev.channel': 'live' }, refuseStorage: true });
  const tab3 = onPage(page3);

  try {
    const live = await gateFor('live');

    live.gate({ id: 'live' }, shellStore().internal);
    assert.deepEqual(tab3.started, []);
  } finally {
    tab3.done();
  }
});

test('the live build starts only where it is wanted and nothing has fallen back, and its gate is the build\'s own second line', async() => {
  for (const [storage, starts] of [
    [{}, false],
    [{ 'dev.channel': 'stable' }, false],
    [{ 'dev.channel': 'live', 'dev.channel.fallback': 'x' }, false],
    [{ 'dev.channel': 'live' }, true],
  ]) {
    const page = browser({ storage });
    const tab = onPage(page);

    try {
      (await gateFor('live')).gate({ id: 'live' }, shellStore().internal);
      assert.equal(tab.started.length, starts ? 1 : 0, JSON.stringify(storage));
      assert.equal(pill(page), null, 'the live build draws no pill: the stable bundle does');
    } finally {
      tab.done();
    }
  }
  const { CHANNEL } = await gateFor('anything else');

  assert.equal(CHANNEL, 'stable', 'a build that does not say is stable');
  assert.equal((await gateFor('live')).CHANNEL, 'live');
});

// ── The installers' silence ─────────────────────────────────────────────────────────────────────

const GUARD = /^\s*(?:\/\/[^\n]*\n\s*)*if \(CHANNEL === 'live'\) \{\n\s*return(?: [^;\n]+)?;\n\s*\}\n/;
/** The body of a function or method, from just after its head's `{`, as the C4 table names it. */
function bodyOf(file, name) {
  const text = read(file);
  const at = text.search(new RegExp(`^(?:export )?(?:async )?function\\*? ${ name }\\(|^\\s*(?:async\\s+)?${ name }\\([^)]*\\)\\s*(?::\\s*[^{=]+)?\\{\\s*$`, 'm'));

  assert.ok(at >= 0, `${ file }: ${ name }`);
  const open = text.indexOf('{\n', text.indexOf('(', at));

  return text.slice(open + 2);
}
/*
 * The entry points that drive the installers and reconcilers (plan §6.3's list): each returns before it
 * reads anything, so a live tab does not even ask. The write sites themselves are held below, from C4's
 * table, so a new installer is held the moment C4 classifies it.
 */
const ENTRY_POINTS = [
  'api-bootstrap.ts:installDevResources', 'api-bootstrap.ts:refreshWorkspaceApis', 'agent.ts:ensureAgent', 'certs.ts:ensureCertControllers',
  'apps.ts:reconcileUnrendered', 'apps.ts:rerenderIfStale', 'apps.ts:releaseTerminating', 'models/appsplus.io.appinstance.js:reconcile',
];

test('every install and reconciler site of step C4\'s table, and every entry point that drives them, does nothing in a live build', () => {
  const silent = Object.entries(SITES).filter(([, where]) => where.includes('install') || where.includes('reconciler')).map(([key]) => key);

  assert.deepEqual(silent.sort(), [
    'agent.ts:ensureAgentRequests',
    // Multi-user R2 (P2.15, pm B4): DEV_SECRET_OWNER taken off dev-api's Deployment.
    'api-bootstrap.ts:dropSecretOwnerEnv',
    'api-bootstrap.ts:ensure', 'api-bootstrap.ts:ensureGithubBrowser', 'api-bootstrap.ts:ensureGithubBrowserCurrent', 'api-bootstrap.ts:ensureRules', 'api-bootstrap.ts:ensureSourceConfigMap',
    // Multi-user P1's verification: external-services-api's pod template kept this release's.
    'api-bootstrap.ts:ensureTemplate', 'api-bootstrap.ts:ensureVersioned',
    // The overload release: what our pods ask of the node.
    'api-bootstrap.ts:patchContainer',
    'api-bootstrap.ts:reconcileApiMounts', 'api-bootstrap.ts:rollDeployment', 'apps-plus.ts:ensureAppsPlusCrds', 'apps.ts:ensureDefaultApp', 'apps.ts:stampRendered',
    'certs.ts:ensureCertController', 'certs.ts:ensureOn', 'ensure.ts:replaceIfStale',
    // P2: the Cluster check and setup's marker on dev-system.
    'install-readiness.ts:kickWaitingPods', 'install-setup.ts:adoptInstaller', 'install-setup.ts:ensureNamespace', 'install-setup.ts:markSetupDone', 'install-setup.ts:runClusterCheck', 'install-setup.ts:sendMarker',
    'live-feed.ts:createLivePlugin', 'models/appsplus.io.appinstance.js:applyClusterDocument',
    'models/appsplus.io.appinstance.js:pruneBundles', 'models/appsplus.io.appinstance.js:writeBundle', 'pod.ts:createIfAbsent',
    // Multi-user P3.13 (Q2): ValidatingAdmissionPolicy guarding agent-credential Secrets.
    'pod.ts:ensureAgentCredentialPolicy',
    'ranchers.ts:ensureRancherHosts', 'release-install.ts:askUpgrade', 'release-install.ts:refreshChartRepo',
    // Multi-user P3.12: Go back's stop of the agents the release gone back to does not know.
    'release-install.ts:stopAgentsBefore', 'release-install.ts:writeReleaseRecord',
  ], 'C4\'s install and reconciler sites, as Phase 2 found them, Phase 3 added (the live UIPlugin) and Phase 5c (the install hand-off): a new one is held below like these');
  for (const key of [...silent, ...ENTRY_POINTS]) {
    const [file, name] = key.split(':');

    assert.match(bodyOf(file, name), GUARD, `${ key } returns first thing in a live build`);
    // CHANNEL in a named import from channel.ts, alone or beside what else the file takes from it (live-feed.ts's whenManagementReady).
    assert.match(read(file), new RegExp(`^import \\{ (?:[\\w, ]+, )?CHANNEL(?:, [\\w, ]+)? \\} from '${ file.includes('/') ? '\\.\\./' : '\\./' }channel';$`, 'm'), `${ file } has CHANNEL from channel.ts`);
  }
  // The neutral answers: what a caller of each would make of "nothing was done".
  assert.match(bodyOf('api-bootstrap.ts', 'ensureSourceConfigMap'), /^[^]*?return false;/, 'no source written, so nothing to roll');
  assert.match(bodyOf('pod.ts', 'createIfAbsent'), /^[^]*?return 'present';/);
  assert.match(bodyOf('apps-plus.ts', 'ensureAppsPlusCrds'), /^[^]*?return false;/);
  assert.match(bodyOf('agent.ts', 'ensureAgent'), /^[^]*?return Promise\.resolve\(\);/);
  // CHANNEL has one source, and nothing in the page reads the define but channel.ts.
  for (const file of pageCode()) {
    const text = read(file);

    if (file !== 'channel.ts') {
      assert.doesNotMatch(text, /DEV_CHANNEL/, `${ file } reads the channel from channel.ts`);
      assert.doesNotMatch(text, /\bCHANNEL\s*=[^=]/, `${ file } does not redefine CHANNEL`);
    }
  }
  assert.match(read('channel.ts'), /^export const CHANNEL: Channel = process\.env\.DEV_CHANNEL === 'live' \? 'live' : 'stable';$/m);
});

function pageCode() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'assets', 'l10n', 'cards'].includes(entry.name) && !entry.name.startsWith('.')) {
          walk(rel);
        }
      } else if (/\.(ts|js|vue|mjs)$/.test(entry.name) && !/\.generated\.ts$|\.d\.ts$/.test(entry.name) && rel !== 'live-tool.mjs' && rel !== 'vue.config.js') {
        out.push(rel);
      }
    }
  };

  walk('');

  return out;
}

// ── The channel's definitions ───────────────────────────────────────────────────────────────────

test('the release\'s vue.config.js defines DEV_CHANNEL \'stable\'; the live tool\'s, wrapped over it, \'live\'', (t) => {
  const shell = path.join(REPO, 'node_modules', '@rancher', 'shell');

  if (!fs.existsSync(path.join(shell, 'pkg', 'vue.config.js')) || !fs.existsSync(path.join(REPO, 'node_modules', 'webpack-chain'))) {
    t.skip('no node_modules here');

    return;
  }
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-config-'));
  const pkg = path.join(top, 'pkg', 'dev-extension');
  const cfg = path.join(top, 'live-config');
  const cwd = process.cwd();
  const Chain = createRequire(path.join(REPO, 'package.json'))('webpack-chain');
  const defined = (config) => {
    const chain = new Chain();

    chain.plugin('define').use(class Define {}, [{ 'process.env': { NODE_ENV: '"production"', BASE_URL: '"/"' } }]);
    config.chainWebpack(chain);

    return chain.plugin('define').get('args')[0]['process.env'];
  };

  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(cfg);
  fs.copyFileSync(path.join(PKG, 'vue.config.js'), path.join(pkg, 'vue.config.js'));
  fs.symlinkSync(fs.realpathSync(shell), path.join(pkg, '.shell'));
  for (const [name, text] of Object.entries(liveConfigFiles())) {
    fs.writeFileSync(path.join(cfg, name), text);
  }
  try {
    process.chdir(pkg);
    const release = createRequire(path.join(pkg, 'x.js'))('./vue.config.js');

    assert.deepEqual(defined(release), { NODE_ENV: '"production"', BASE_URL: '"/"', DEV_CHANNEL: '"stable"' });
    // The release keeps everything the shell's config does: the analyzer it adds is still there.
    const chain = new Chain();

    chain.plugin('define').use(class Define {}, [{ 'process.env': {} }]);
    release.chainWebpack(chain);
    assert.equal(chain.plugins.has('webpack-bundle-analyzer'), true);
    const live = createRequire(path.join(cfg, 'x.js'))('./vue.config.js');

    assert.deepEqual(defined(live), { NODE_ENV: '"production"', BASE_URL: '"/"', DEV_CHANNEL: '"live"' });
  } finally {
    process.chdir(cwd);
    fs.rmSync(top, { recursive: true, force: true });
  }
});

// ── Static: what the gate evaluates, and no host function as a property ──────────────────────────

test('index.ts evaluates only channel.ts (and the constants it names); the product is main.ts, reached by require alone', () => {
  const index = read('index.ts').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const imports = [...index.matchAll(/^import (type )?[^;]*? from '([^']+)';$/gm)].map((m) => `${ m[1] || '' }${ m[2] }`);

  assert.deepEqual(imports, ['type @shell/core/types', './channel'], 'a type import is erased: nothing of the shell is evaluated');
  assert.doesNotMatch(index, /^import '|\.css'/m, 'no stylesheet');
  assert.equal((index.match(/require\('\.\/main'\)\.default\(plugin(?:,\s*internal)?\)/g) || []).length, 2, 'one start for each build');
  assert.doesNotMatch(index, /require\((?!'\.\/main'\))/);
  assert.deepEqual([...read('channel.ts').matchAll(/^import [^;]*? from '([^']+)';$/gm)].map((m) => m[1]), ['./live-tool.mjs']);
  assert.deepEqual([...read('live-tool.mjs').matchAll(/^import [^;]*? from '([^']+)';$/gm)].map((m) => m[1]), ['./node-busy.mjs']);
  assert.doesNotMatch(read('node-busy.mjs'), /^import /m, 'and that imports nothing');
  assert.equal(read('channel.ts').includes('LIVE_SCRIPT_ID = LIVE_LIBRARY'), true, 'the live script\'s id is the UMD name Phase 1 builds');
  // main.ts is the product as index.ts had it: its stylesheets, and the call counter first.
  const main = read('main.ts');

  for (const sheet of ['./design/tokens.css', './design/mobile.css', './design/login.css']) {
    assert.ok(main.includes(`import '${ sheet }';`), sheet);
  }
  assert.match(main, /export default function\(plugin: IPlugin(?:,\s*internal\?: any)?\): void \{\n\s*\/\/ [^\n]*\n\s*countPageCalls\(\);/);
});

/*
 * 0.3.798 broke every pull request view in Chrome while every node test passed: a timer kept as a property of
 * an object and called as its method, which Chrome refuses. The gate is the code every tab runs, so its files
 * keep no browser function as a value at all, and call each on the object it belongs to.
 */
test('the gate\'s files keep no browser host function as a property, and call each on its own object', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|cancelAnimationFrame|fetch|queueMicrotask|requestIdleCallback|'
    + 'getComputedStyle|matchMedia|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|pushState|getItem|setItem|removeItem|'
    + 'getElementById|createElement|querySelector|querySelectorAll|appendChild|setAttribute|isReady|watch';
  const OWNERS = {
    reload:         /window\.location\.$/,
    replaceState:   /window\.history\.$/,
    pushState:      /window\.history\.$/,
    getItem:        /window\.sessionStorage\.$/,
    setItem:        /window\.sessionStorage\.$/,
    removeItem:     /window\.sessionStorage\.$/,
    getElementById: /\bdocument\.$/,
    createElement:  /\bdocument\.$/,
    isReady:        /\brouter\.$/,
    watch:          /\bstore\.$/,
  };

  for (const file of ['index.ts', 'channel.ts', 'main.ts']) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

    // Never a value: on the right of `:`, `=`, `,`, `(` or `return` without being called.
    assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), `${ file } keeps a host function as a value`);
    for (const [name, owner] of Object.entries(OWNERS)) {
      for (const m of code.matchAll(new RegExp(`([\\w.$]*\\.)?\\b${ name }\\(`, 'g'))) {
        const before = code.slice(Math.max(0, m.index - 40), m.index + (m[1] || '').length);

        assert.match(before, owner, `${ file }: ${ name } is called on its own object (${ code.slice(m.index - 30, m.index + name.length + 1).trim() })`);
      }
    }
    // Timers are called bare, as the window's own.
    assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, `${ file } calls a timer as a method`);
  }
});

test('the Chrome rig\'s loader is the shell\'s own text, where shell 3.0.11 has it, and the rig and its script are here', (t) => {
  const manager = path.join(REPO, 'node_modules', '@rancher', 'shell', 'core', 'extension-manager-impl.js');

  assert.ok(fs.existsSync(path.join(here, 'livedev-p2-rig.mjs')));
  if (!fs.existsSync(manager)) {
    t.skip('no node_modules here');

    return;
  }
  // What tests/livedev-p2-rig.mjs cuts out and runs in Chrome: a shell that moved it makes the rig stop, and this say so first.
  const text = fs.readFileSync(manager, 'utf8');
  const start = text.indexOf('    loadPluginAsync(plugin) {');
  const end = text.indexOf('    /**\n     * Load the builtin extensions');
  const loader = text.slice(start, end);

  assert.ok(start > 0 && end > start);
  assert.match(loader, /if \(document\.getElementById\(id\)\) \{\s+return resolve\(\);/, 'a plugin already on the page is skipped');
  assert.match(loader, /element\.async = true;/);
  assert.match(loader, /window\[id\]\.default\(plugin, this\.internal\(\)\);/, 'started from the load event, synchronously');
  assert.match(loader, /element\.onerror = \(e\) => \{\s+element\.parentElement\.removeChild\(element\);/);
});
