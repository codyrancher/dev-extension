// Live Hooks Phase 1 (B1) contract tests: @workbench/hooks v1 surface (U-2, N-5),
// page-lookup.mjs (Q1 (a)), and per-tab ?dev-hooks=on|off state (LH1.2, S-8 prep).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOK_API_MAJOR,
  HOOK_API_VERSION,
  HOOK_API_SURFACE_V1,
  STOCK_BAR_IDS,
  STOCK_MENU_IDS,
  KEPT_MENU_IDS,
  STOCK_ROUTES,
  deepFreeze,
  createHookStorage,
  createHookApi,
} from '../hooks/api-adapter.ts';
import {
  PROTECTED_HOOK_PATHS,
  normalizeHookPath,
  isProtectedHookPath,
  registerHookPage,
  resolveHookPage,
  listHookPages,
  clearHookPages,
  resolvePageOverride,
} from '../hooks/page-lookup.mjs';
import {
  HOOKS_PARAM,
  HOOKS_KEY,
  HOOKS_VERSION,
  withoutHooksParam,
  withoutHooksParamIn,
  hooksParam,
  readHooksTabState,
  setHooksTabState,
  initHooksTabState,
} from '../hooks/tab-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.join(here, '..');
const repoRoot = path.join(pkgRoot, '..', '..');
const readPkg = (rel) => fs.readFileSync(path.join(pkgRoot, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

/** Minimal per-tab window mock with strict receiver checks for Chrome parity. */
function fakeTabWindow({
  pathname = '/dashboard/dev/c/_/my-work',
  search = '',
  hash = '',
  storage = {},
  automation = false,
  webdriver = false,
  ua = 'Mozilla/5.0 Chrome/156',
} = {}) {
  const store = { ...storage };
  const replaced = [];

  const sessionStorage = {
    getItem(key) {
      if (this !== sessionStorage) {
        throw new TypeError('Illegal invocation');
      }

      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    setItem(key, value) {
      if (this !== sessionStorage) {
        throw new TypeError('Illegal invocation');
      }
      store[key] = String(value);
    },
    removeItem(key) {
      if (this !== sessionStorage) {
        throw new TypeError('Illegal invocation');
      }
      delete store[key];
    },
  };

  const history = {
    state: { key: 'initial' },
    replaceState(state, _title, url) {
      if (this !== history) {
        throw new TypeError('Illegal invocation');
      }
      replaced.push({ state, url });
      const [beforeHash, nextHash = ''] = String(url).split('#');
      const [nextPath, nextQuery = ''] = beforeHash.split('?');

      win.location.pathname = nextPath;
      win.location.search = nextQuery ? `?${ nextQuery }` : '';
      win.location.hash = nextHash ? `#${ nextHash }` : '';
    },
  };

  const win = {
    location:  { pathname, search, hash },
    history,
    sessionStorage,
    navigator: { webdriver, userAgent: ua },
    store,
    replaced,
  };

  if (automation) {
    win.__devAutomation = true;
  }

  return win;
}

// ── N-5 & U-2: @workbench/hooks v1 surface contract ─────────────────────────────────────────

test('N-5: stock bar, menu, and kept ids match spec.md §5.2 in exact order', () => {
  assert.deepEqual([...STOCK_BAR_IDS], [
    'my-work',
    'workspaces',
    'conversations',
    'automations',
    'tools',
    'notes',
    'releases',
    'settings',
  ]);
  assert.deepEqual([...STOCK_MENU_IDS], [
    'home',
    'whats-new',
    'tour',
    'interrupt-duty',
    'live',
    'hooks',
    'login',
    'back-to-rancher',
  ]);
  assert.deepEqual([...KEPT_MENU_IDS], ['hooks', 'live', 'back-to-rancher']);
  assert.equal(Object.isFrozen(STOCK_BAR_IDS), true);
  assert.equal(Object.isFrozen(STOCK_MENU_IDS), true);
  assert.equal(Object.isFrozen(KEPT_MENU_IDS), true);
});

test('U-2: STOCK_ROUTES locks all 14 stock child routes in config/constants.ts and routing/index.ts', () => {
  const routeKeys = Object.keys(STOCK_ROUTES);

  assert.equal(routeKeys.length, 14);
  assert.equal(Object.isFrozen(STOCK_ROUTES), true);

  const constantsSrc = readPkg('config/constants.ts');
  const routingSrc = readPkg('routing/index.ts');

  for (const desc of Object.values(STOCK_ROUTES)) {
    assert.equal(Object.isFrozen(desc), true);
    assert.ok(desc.routeName.startsWith('dev-c-cluster-'), `unexpected routeName ${ desc.routeName }`);
    const baseSegment = desc.path.replace(/\/:[^/]+/g, '');

    assert.ok(
      constantsSrc.includes(`'${ baseSegment }'`),
      `config/constants.ts should define path literal '${ baseSegment }'`,
    );
  }
  assert.ok(routingSrc.includes('MY_WORK_ROUTE'), 'routing/index.ts should register stock routes');
  assert.ok(routingSrc.includes('SETUP_ROUTE'), 'routing/index.ts should register setup route');
});

test('U-2: surface.d.ts declares every v1 member and matches createHookApi() 1:1', () => {
  assert.equal(HOOK_API_MAJOR, 1);
  assert.equal(HOOK_API_VERSION, '1.1');
  assert.equal(HOOK_API_SURFACE_V1.major, 1);
  assert.equal(HOOK_API_SURFACE_V1.version, '1.1');

  const dts = readPkg('hooks/surface.d.ts');

  assert.ok(dts.includes("declare module '@workbench/hooks'"), 'surface.d.ts must declare @workbench/hooks');

  const api = createHookApi();
  const expectedMembers = Object.keys(HOOK_API_SURFACE_V1.members);

  assert.deepEqual(Object.keys(api), expectedMembers);

  for (const [name, spec] of Object.entries(HOOK_API_SURFACE_V1.members)) {
    assert.ok(
      new RegExp(`\\breadonly ${ name }\\s*:`).test(dts),
      `WorkbenchHookApi in surface.d.ts missing member "${ name }"`,
    );
    assert.ok(
      new RegExp(`export const ${ name }\\s*:`).test(dts),
      `@workbench/hooks module declaration missing export "${ name }"`,
    );

    const val = api[name];

    if (spec.kind === 'string') {
      assert.equal(typeof val, 'string', `${ name } must be a string`);
    } else if (spec.kind === 'function') {
      assert.equal(typeof val, 'function', `${ name } must be a function`);
      assert.equal(val.length, spec.arity, `${ name } arity must stay ${ spec.arity } in v1`);
    } else if (spec.kind === 'object' || spec.kind === 'ref') {
      assert.ok(val && typeof val === 'object', `${ name } must be an object`);
      assert.equal(Object.isFrozen(val), true, `${ name } must be frozen`);

      if (spec.methods) {
        for (const [method, arity] of Object.entries(spec.methods)) {
          assert.equal(typeof val[method], 'function', `${ name }.${ method } must be a function`);
          assert.equal(val[method].length, arity, `${ name }.${ method } arity must stay ${ arity } in v1`);
        }
      }
      if (spec.props) {
        for (const prop of spec.props) {
          assert.ok(prop in val, `${ name } must expose property "${ prop }"`);
        }
      }
    }
  }
});

test('U-2: createHookApi returns a deeply frozen surface with zero secret/token/internal leaks', async() => {
  const api = createHookApi({
    me: async() => ({
      owner:        'local---u-abc',
      principal:    'local://u-abc',
      name:         'Test User',
      admin:        false,
      token:        'should-not-leak',
      secret:       'should-not-leak',
      refreshToken: 'should-not-leak',
    }),
    settings: {
      extensionRepo: 'example/workbench',
      skillsRepo:    'example/skills',
      githubToken:   'ghp_must_not_leak',
      apiSecret:     'secret_must_not_leak',
      nested:        { ok: true, password: 'nope', kubeconfig: 'nope' },
    },
    // Extra internal fields that must never leak onto the returned api object.
    _internal:       { kubeconfig: 'raw' },
    token:           'bearer-xyz',
    saveSecrets:     () => 'nope',
    readSecretStore: () => 'nope',
  });

  // Top-level and nested objects are frozen and refuse mutation.
  assert.equal(Object.isFrozen(api), true);
  assert.throws(() => {
    api.version = '2.0';
  }, TypeError);
  assert.throws(() => {
    api.settings.extensionRepo = 'hijacked';
  }, TypeError);
  assert.throws(() => {
    api.routes['my-work'].path = 'hijacked';
  }, TypeError);

  // No unknown/internal/secret keys on top-level api.
  assert.equal('_internal' in api, false);
  assert.equal('token' in api, false);
  assert.equal('saveSecrets' in api, false);
  assert.equal('readSecretStore' in api, false);

  // Secret keys stripped from settings, non-secret keys preserved and frozen.
  assert.equal(api.settings.extensionRepo, 'example/workbench');
  assert.equal(api.settings.skillsRepo, 'example/skills');
  assert.equal('githubToken' in api.settings, false);
  assert.equal('apiSecret' in api.settings, false);
  assert.equal(api.settings.nested.ok, true);
  assert.equal('password' in api.settings.nested, false);
  assert.equal('kubeconfig' in api.settings.nested, false);
  assert.equal(Object.isFrozen(api.settings.nested), true);

  // me() returns frozen safe fields only.
  const who = await api.me();

  assert.deepEqual(who, {
    owner:     'local---u-abc',
    principal: 'local://u-abc',
    name:      'Test User',
    admin:     false,
  });
  assert.equal(Object.isFrozen(who), true);
  assert.equal('token' in who, false);
  assert.equal('secret' in who, false);
  assert.equal('refreshToken' in who, false);
});

test('api-adapter gates writes behind visitGate while allowing reads immediately', async() => {
  let openVisit;
  const visitedPromise = new Promise((resolve) => {
    openVisit = resolve;
  });
  const calls = [];
  const api = createHookApi({
    visitGate: { whenVisited: () => visitedPromise },
    devApi:    async(p, init) => {
      calls.push({ fn: 'devApi', path: p, method: init?.method || 'GET' });

      return { ok: true };
    },
    prefs: {
      get:   async() => ({ theme: 'dark' }),
      patch: async(ops) => {
        calls.push({ fn: 'prefs.patch', ops });

        return { ok: true };
      },
    },
  });

  // GET passes immediately without waiting for visit.
  await api.devApi('/workspaces');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');

  // POST and prefs.patch wait until visit opens.
  let postDone = false;
  let patchDone = false;
  const pPost = api.devApi('/workspaces', { method: 'POST' }).then(() => {
    postDone = true;
  });
  const pPatch = api.prefs.patch([{ op: 'set', path: 'x', value: 1 }]).then(() => {
    patchDone = true;
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(postDone, false);
  assert.equal(patchDone, false);
  assert.equal(calls.length, 1);

  openVisit();
  await Promise.all([pPost, pPatch]);
  assert.equal(postDone, true);
  assert.equal(patchDone, true);
  assert.equal(calls.length, 3);
});

test('api-adapter storage stub isolates values and unstable.require throws in Phase 1', async() => {
  const storage = createHookStorage();
  const payload = { count: 1, items: ['a'] };

  await storage.set('k1', payload);
  payload.count = 999;
  payload.items.push('mutated');

  const loaded = await storage.get('k1');

  assert.deepEqual(loaded, { count: 1, items: ['a'] });
  assert.deepEqual(await storage.keys(), ['k1']);

  await storage.delete('k1');
  assert.equal(await storage.get('k1'), undefined);
  assert.deepEqual(await storage.keys(), []);

  const api = createHookApi();

  assert.throws(() => api.unstable.require('./api'), /not enabled yet/);

  // deepFreeze handles cycles cleanly.
  const cyclic = { a: 1 };

  cyclic.self = cyclic;
  assert.equal(Object.isFrozen(deepFreeze(cyclic)), true);
});

// ── page-lookup.mjs (Q1 (a)) ────────────────────────────────────────────────────────────────

test('page-lookup.mjs normalizes paths, protects hooks/setup, and returns null when empty', () => {
  clearHookPages();

  assert.deepEqual([...PROTECTED_HOOK_PATHS], ['hooks', 'setup']);
  assert.equal(normalizeHookPath('/dashboard/dev/c/_/my-work?tab=1#top'), 'my-work');
  assert.equal(normalizeHookPath('/dev/c/local/workspaces/lte-foo/'), 'workspaces/lte-foo');
  assert.equal(normalizeHookPath(['reports', 'weekly']), 'reports/weekly');
  assert.equal(normalizeHookPath(''), '');

  assert.equal(isProtectedHookPath('hooks'), true);
  assert.equal(isProtectedHookPath('hooks/reports'), true);
  assert.equal(isProtectedHookPath('/dashboard/dev/c/_/hooks/editor'), true);
  assert.equal(isProtectedHookPath('setup'), true);
  assert.equal(isProtectedHookPath('setup/connect'), true);
  assert.equal(isProtectedHookPath('my-work'), false);
  assert.equal(isProtectedHookPath('hooks-custom'), false);

  // Q1 (a): unmatched paths return null when no hooks are registered.
  assert.equal(resolveHookPage('my-work'), null);
  assert.equal(resolveHookPage('does-not-exist'), null);
  assert.equal(resolvePageOverride('/dashboard/dev/c/_/my-work'), null);
  assert.equal(resolvePageOverride('does-not-exist', null), null);
  assert.deepEqual([...listHookPages()], []);
});

test('page-lookup.mjs registers, resolves exact/param paths, and refuses protected paths', () => {
  clearHookPages();
  try {
    assert.throws(() => registerHookPage('', { title: 'Empty' }), /non-empty/);
    assert.throws(() => registerHookPage('hooks', { title: 'Hijack' }), /protected/);
    assert.throws(() => registerHookPage('hooks/edit', { title: 'Hijack' }), /protected/);
    assert.throws(() => registerHookPage('setup', { title: 'Hijack' }), /protected/);
    assert.throws(() => registerHookPage('reports', null), /object/);

    const reg1 = registerHookPage('/reports/', { id: 'h1', title: 'Reports' });
    const reg2 = registerHookPage('workspaces/:workspace', { id: 'h2', title: 'Custom Workspace' });

    assert.equal(Object.isFrozen(reg1), true);
    assert.equal(reg1.path, 'reports');
    assert.equal(resolveHookPage('reports')?.id, 'h1');
    assert.equal(resolveHookPage('/dashboard/dev/c/_/reports?x=1')?.id, 'h1');
    assert.equal(resolveHookPage('workspaces/lte-abc')?.id, 'h2');
    assert.equal(resolveHookPage('unknown'), null);
    assert.equal(listHookPages().length, 2);

    // External registry override still blocks protected paths.
    const ext = new Map([
      ['hooks', { id: 'bad' }],
      ['custom', { id: 'ok' }],
    ]);

    assert.equal(resolvePageOverride('hooks', ext), null);
    assert.equal(resolvePageOverride('custom', ext)?.id, 'ok');
    assert.equal(resolvePageOverride('missing', ext), null);
  } finally {
    clearHookPages();
  }

  assert.equal(listHookPages().length, 0);
  assert.equal(resolveHookPage('reports'), null);
});

// ── tab-state.mjs (?dev-hooks=on|off, E2E default off, tab isolation) ───────────────────────

test('tab-state.mjs parses & strips ?dev-hooks=off while preserving other params and hash', () => {
  assert.equal(withoutHooksParam('?a=hello%20world&dev-hooks=off&b=2'), '?a=hello%20world&b=2');
  assert.equal(withoutHooksParam('?dev-hooks=on'), '');
  assert.equal(withoutHooksParamIn('/dashboard/dev/c/_/my-work?foo=1&dev-hooks=off#sec'), '/dashboard/dev/c/_/my-work?foo=1#sec');
  assert.equal(hooksParam('?dev-hooks=off'), 'off');
  assert.equal(hooksParam('?dev-hooks=on'), 'on');
  assert.equal(hooksParam('?dev-hooks=bogus'), null);

  const win = fakeTabWindow({
    search: '?foo=hello%20world&dev-hooks=off&bar=1',
    hash:   '#top',
  });
  const pendingInternal = {
    app: {
      context: {
        route: {
          fullPath: '/dashboard/dev/c/_/my-work?foo=hello%20world&dev-hooks=off&bar=1#top',
          href:     '/dashboard/dev/c/_/my-work?foo=hello%20world&dev-hooks=off&bar=1#top',
          query:    { foo: 'hello world', 'dev-hooks': 'off', bar: '1' },
        },
        query: { foo: 'hello world', 'dev-hooks': 'off', bar: '1' },
      },
    },
  };

  const view = initHooksTabState(win, pendingInternal);

  assert.deepEqual(view, { state: 'off', source: 'query', version: HOOKS_VERSION });
  assert.equal(Object.isFrozen(view), true);
  assert.deepEqual(win.__devHooks, { state: 'off', source: 'query', version: HOOKS_VERSION });
  assert.equal(Object.isFrozen(win.__devHooks), true);
  assert.equal(win.store[HOOKS_KEY], 'off');
  assert.equal(win.location.search, '?foo=hello%20world&bar=1');
  assert.equal(win.location.hash, '#top');
  assert.equal(pendingInternal.app.context.route.fullPath, '/dashboard/dev/c/_/my-work?foo=hello%20world&bar=1#top');
  assert.equal(HOOKS_PARAM in pendingInternal.app.context.route.query, false);
});

test('tab-state.mjs persists within one tab across reloads and never leaks to unrelated tabs', () => {
  const tabA = fakeTabWindow({ search: '?dev-hooks=off' });

  initHooksTabState(tabA);
  assert.equal(readHooksTabState(tabA), 'off');

  // Simulated navigation/reload in the same tab keeps sessionStorage['dev.hooks'] = 'off'.
  tabA.location.pathname = '/dashboard/dev/c/_/tools';
  tabA.location.search = '';
  const afterReload = initHooksTabState(tabA);

  assert.deepEqual(afterReload, { state: 'off', source: 'session', version: HOOKS_VERSION });

  // Unrelated tab has its own empty sessionStorage and defaults to 'on'.
  const tabB = fakeTabWindow();
  const viewB = initHooksTabState(tabB);

  assert.deepEqual(viewB, { state: 'on', source: 'default', version: HOOKS_VERSION });
  assert.equal(readHooksTabState(tabB), 'on');

  // Switching tabA back on via ?dev-hooks=on overrides sessionStorage.
  tabA.location.search = '?dev-hooks=on';
  const reenabled = initHooksTabState(tabA);

  assert.deepEqual(reenabled, { state: 'on', source: 'query', version: HOOKS_VERSION });
  assert.equal(tabA.store[HOOKS_KEY], 'on');
});

test('tab-state.mjs ignores and strips invalid ?dev-hooks values', () => {
  const win = fakeTabWindow({
    search:  '?dev-hooks=bogus&keep=1',
    storage: { [HOOKS_KEY]: 'off' },
  });
  const view = initHooksTabState(win);

  assert.deepEqual(view, { state: 'off', source: 'session', version: HOOKS_VERSION });
  assert.equal(win.location.search, '?keep=1');
  assert.equal(win.store[HOOKS_KEY], 'off');
});

test('tab-state.mjs defaults to hooks-off under E2E/automation unless explicitly opted in', () => {
  const e2eTab = fakeTabWindow({ automation: true });
  const view = initHooksTabState(e2eTab);

  assert.deepEqual(view, { state: 'off', source: 'automation', version: HOOKS_VERSION });
  assert.equal(readHooksTabState(e2eTab), 'off');

  // Headless / webdriver tabs also default to hooks-off.
  const webdriverTab = fakeTabWindow({ webdriver: true });

  assert.equal(readHooksTabState(webdriverTab), 'off');
  assert.equal(initHooksTabState(webdriverTab).source, 'automation');

  // Explicit ?dev-hooks=on lets an E2E spec opt in for that tab.
  const optInTab = fakeTabWindow({ automation: true, search: '?dev-hooks=on' });
  const optInView = initHooksTabState(optInTab);

  assert.deepEqual(optInView, { state: 'on', source: 'query', version: HOOKS_VERSION });
  assert.equal(readHooksTabState(optInTab), 'on');

  // Programmatic toggle updates window.__devHooks and rejects invalid states.
  const toggled = setHooksTabState(optInTab, 'off');

  assert.deepEqual(toggled, { state: 'off', source: 'api', version: HOOKS_VERSION });
  assert.deepEqual(optInTab.__devHooks, { state: 'off', source: 'api', version: HOOKS_VERSION });
  assert.throws(() => setHooksTabState(optInTab, 'maybe'), /Invalid hooks tab state/);
});

test('LH1.2 wiring: main.ts initializes tab state and E2E drivers default to hooks-off', () => {
  const mainSrc = readPkg('main.ts');
  const cdpSrc = readRepo('e2e/lib/cdp-driver.mjs');
  const paritySrc = readRepo('e2e/visual-parity.mjs');

  assert.ok(mainSrc.includes("from './hooks/tab-state.mjs'"), 'main.ts must import tab-state.mjs');
  assert.ok(mainSrc.includes('initHooksTabState(window, internal)'), 'main.ts must call initHooksTabState(window, internal)');
  assert.ok(cdpSrc.includes("'dev.hooks'"), 'cdp-driver.mjs must default dev.hooks to off for automated tabs');
  assert.ok(paritySrc.includes('dev-hooks='), 'visual-parity.mjs must pass dev-hooks=off by default');
});
