// Two phone problems of 2026-12-05. The loading circle every page load starts on scrolled on a phone: Rancher draws it
// `position: absolute` and `100vh` tall, and `vh` there is the height with the address bar hidden, so it fits only
// once Workbench's sheet makes it fixed and `dvh` tall (design/login.css), as Rancher's signed-out layout and
// Workbench's own frame (ui/layout/AppShell.vue) now are. And a phone that logged in landed on whichever Rancher page
// the account last visited anywhere, Rancher's desktop layout, instead of the Workbench page it was on
// (login-landing.mjs, login-landing.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  LOGIN_LANDING_BACK_KEY, LOGIN_LANDING_DISPATCHER, LOGIN_LANDING_RANCHER_HOME, installLoginLanding, landingPathOf, loginLanding,
  pageToRemember, workbenchPath,
} from '../login-landing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const SHELL = path.join(REPO, 'node_modules', '@rancher', 'shell');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
const css = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');

// ── The loading circle and the frames around it: fit the visible height, add nothing to the page's ──────────────

/** The declarations of the rule whose selector is exactly `selector`, at the sheet's top level (no @media), in order. */
function topLevelRule(sheet, selector) {
  const text = css(sheet);
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      if (depth === 0 && text.slice(start, i).trim() === selector) {
        const end = text.indexOf('}', i);

        return text.slice(i + 1, end).split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
          const at = d.indexOf(':');

          return [d.slice(0, at).trim(), d.slice(at + 1).trim()];
        });
      }
      depth++;
    } else if (text[i] === '}') {
      depth--;
      start = i + 1;
    } else if (depth === 0 && text[i] === ';') {
      start = i + 1;
    }
  }

  return null;
}

/**
 * How far a page made of this one box scrolls on a phone with its address bar showing, as Chrome for Android draws it:
 * `vh` is the large viewport (bar hidden), `dvh` and `svh` the visible one, and the page is never shorter than the
 * visible height. A fixed box adds nothing to the page's height; an absolute or static one adds its own. The last
 * declaration of a property wins, as the browser keeps the last one it understands.
 */
function phoneOverflow(declarations, { visible = 844, bar = 56 } = {}) {
  const value = Object.fromEntries(declarations);
  const large = visible + bar;
  const px = (h) => {
    const m = /^([0-9.]+)(vh|dvh|svh|lvh|px)$/.exec(String(h || ''));

    if (!m) {
      return 0;
    }

    return Number(m[1]) * ({ vh: large, lvh: large, dvh: visible, svh: visible, px: 100 }[m[2]]) / 100;
  };

  if (value.position === 'fixed') {
    return 0;
  }

  return Math.max(0, Math.round(px(value.height) - visible));
}

test('Rancher\'s own loading circle is 100vh and absolute, so on a phone with its address bar showing it scrolls by the bar', (t) => {
  const html = path.join(SHELL, 'public', 'index.html');

  if (!fs.existsSync(html)) {
    t.skip('no node_modules here');

    return;
  }
  const rancher = topLevelRule(/<style>([\s\S]*?)<\/style>/.exec(fs.readFileSync(html, 'utf8'))[1], '.initial-load-spinner-container');

  assert.ok(rancher, 'the shell still draws the circle in this container');
  assert.equal(phoneOverflow(rancher), 56, 'the bar\'s height, which is what the person scrolled');
  // Our selector has to outrank a single class that comes later in the document.
  assert.match(fs.readFileSync(html, 'utf8'), /<div id="app">\s*<div class="initial-load-spinner-container">/);
});

test('Workbench\'s sheet makes the circle fixed and the visible height, at every width, so the page cannot scroll', () => {
  const sheet = read('design/login.css');
  const rule = topLevelRule(sheet, '#app > .initial-load-spinner-container');

  assert.ok(rule, 'at the top level of login.css: a desktop is untouched because dvh is vh there, and a phone on its side or a tablet needs it too');
  assert.equal(phoneOverflow(rule), 0);
  assert.equal(phoneOverflow(rule, { visible: 390 }), 0, 'a phone on its side');
  const names = rule.map(([p]) => p);

  assert.deepEqual(rule.filter(([p]) => p === 'height').map(([, v]) => v), ['100vh', '100dvh'], 'dvh, with vh first for a browser without it');
  assert.ok(rule.some(([p, v]) => p === 'inset' && v === '0'), 'from the top-left corner to the bottom-right one');
  assert.ok(rule.some(([p, v]) => p === 'width' && v === 'auto'), 'not 100vw, which counts a desktop scrollbar');
  assert.ok(rule.some(([p, v]) => p === 'overflow' && v === 'hidden'));
  assert.ok(names.indexOf('position') >= 0 && rule[names.indexOf('position')][1] === 'fixed');
  // login.css is loaded on every page the product starts on, the login page included.
  assert.match(read('main.ts'), /^import '\.\/design\/login\.css';$/m);
});

test('Rancher\'s signed-out layout and Workbench\'s own frame are the visible height too', () => {
  const sheet = read('design/login.css');

  for (const selector of ['main.main-layout > .dashboard-root:not(.dev-root)', 'main.main-layout:has(> .dashboard-root:not(.dev-root))']) {
    const rule = topLevelRule(sheet, selector);

    assert.ok(rule, `${ selector }: a rule of its own, so a browser that does not know :has() keeps the other`);
    assert.deepEqual(rule.filter(([p]) => p === 'height').map(([, v]) => v), ['100vh', '100dvh'], selector);
    assert.equal(phoneOverflow([['position', 'absolute'], ...rule]), 0, selector);
  }

  // AppShell, every Workbench page's frame, is Rancher's absolute `.dashboard-root`: before, 100vh scrolled a phone on
  // its side by the bar, where mobile.css's phone-width cap does not reach.
  const shell = /<style lang="scss" scoped>\n\.ui-shell \{([\s\S]*?)\n\n/.exec(read('ui/layout/AppShell.vue'))[1];
  const decls = css(shell.replace(/\/\/[^\n]*/g, '')).split(';').map((d) => d.trim()).filter(Boolean).map((d) => d.split(/:\s*/));

  assert.deepEqual(decls.filter(([p]) => p === 'height').map(([, v]) => v), ['100vh', '100dvh']);
  assert.equal(phoneOverflow([['position', 'absolute'], ...decls]), 0);
  assert.equal(phoneOverflow([['position', 'absolute'], ...decls], { visible: 390 }), 0);
});

// ── After a login, a phone lands on Workbench ─────────────────────────────────────────────────────────────────────

const PHONE = { narrow: true, product: 'dev', home: 'home' };

test('which pages are Workbench\'s, and which of them is one to come back to', () => {
  assert.equal(workbenchPath('/dev/c/_/my-work'), true);
  assert.equal(workbenchPath('/dev/c/_/workspaces/lte-issue-1?tab=pr#x'), true);
  assert.equal(workbenchPath('/dev/c/_'), true);
  assert.equal(workbenchPath('/c/local/explorer'), false);
  assert.equal(workbenchPath('/home'), false);
  assert.equal(workbenchPath('/devx/c/_/my-work'), false);
  assert.equal(workbenchPath('/apps/c/_/x', 'apps'), true, 'the product is a parameter');
  assert.equal(pageToRemember('/dev/c/_/my-work'), true);
  assert.equal(pageToRemember('/dev/c/_/strata/note/n1'), true);
  assert.equal(pageToRemember('/dev/c/_/home'), false, 'the landing only decides and moves on');
  assert.equal(pageToRemember('/dev/c/_/home/?x=1'), false);
  assert.equal(pageToRemember('/c/local/explorer'), false);
  assert.equal(pageToRemember(''), false);
  assert.equal(landingPathOf('/dev/c/_/my-work?a=1#b'), '/dev/c/_/my-work');
  assert.equal(LOGIN_LANDING_DISPATCHER, 'index');
  assert.match(LOGIN_LANDING_BACK_KEY, /^dev\./);
});

test('on a phone, the after-login dispatcher goes back to the Workbench page this tab was on', () => {
  const back = '/dev/c/_/workspaces/lte-issue-1?tab=pr';

  assert.deepEqual(loginLanding({ ...PHONE, fromName: 'auth-login', toName: 'index', toPath: '/', back }), { path: back });
  assert.deepEqual(loginLanding({ ...PHONE, fromName: 'auth-verify', toName: 'index', toPath: '/', back }), { path: back }, 'GitHub\'s way back');
  assert.deepEqual(loginLanding({ ...PHONE, fromName: '', toName: 'index', toPath: '/', back }), { path: back }, 'opening /dashboard/ in this tab');
  assert.equal(loginLanding({ ...PHONE, toName: 'index', toPath: '/', back: '' }), null, 'no page of its own: Rancher picks, checked below');
  assert.equal(loginLanding({ ...PHONE, toName: 'index', toPath: '/', back: '/dev/c/_/home' }), null);
  assert.equal(loginLanding({ ...PHONE, toName: 'index', toPath: '/', back: '/c/local/explorer' }), null);
});

test('on a phone, a page the person opened before signing in comes first, and a Rancher one is Rancher\'s to honor', () => {
  const back = '/dev/c/_/my-work';

  assert.deepEqual(loginLanding({ ...PHONE, toName: 'index', asked: '/dev/c/_/strata', back }), { path: '/dev/c/_/strata' });
  assert.equal(loginLanding({ ...PHONE, toName: 'index', asked: '/c/local/explorer', back }), null);
  assert.equal(loginLanding({ ...PHONE, fromName: 'index', toPath: '/c/local/explorer', asked: '/c/local/explorer?q=1', back }), null);
  assert.deepEqual(loginLanding({ ...PHONE, fromName: 'index', toPath: '/home', asked: '/c/local/explorer' }), { landing: true }, 'Rancher went somewhere else');
});

test('on a phone, a Rancher page picked by the dispatcher becomes Workbench\'s landing; a Workbench page is kept', () => {
  for (const toPath of ['/home', '/c/local/explorer', '/c/_/manager/provisioning.cattle.io.cluster']) {
    assert.deepEqual(loginLanding({ ...PHONE, fromName: 'index', toName: 'c-cluster-explorer', toPath }), { landing: true }, toPath);
  }
  assert.equal(loginLanding({ ...PHONE, fromName: 'index', toName: 'dev-c-cluster-tools', toPath: '/dev/c/_/tools' }), null);
  assert.equal(loginLanding({ ...PHONE, fromName: 'index', toName: 'dev-c-cluster-home', toPath: '/dev/c/_/home' }), null);
  // A tab whose hooks came after its first navigation (the live build, opened at /dashboard/) sees only this one.
  assert.deepEqual(loginLanding({ ...PHONE, fromName: 'index', toPath: '/c/local/explorer', back: '/dev/c/_/strata' }), { path: '/dev/c/_/strata' });
  assert.deepEqual(loginLanding({ ...PHONE, fromName: 'index', toPath: '/c/local/explorer', back: '/dev/c/_/home' }), { landing: true });
});

test('nothing changes on a wider screen, or for a Rancher page the person goes to themselves', () => {
  const desk = { ...PHONE, narrow: false, back: '/dev/c/_/my-work' };

  assert.equal(loginLanding({ ...desk, toName: 'index' }), null, 'a desktop, or a phone asking for desktop sites, keeps the account\'s landing page');
  assert.equal(loginLanding({ ...desk, fromName: 'index', toPath: '/home' }), null);
  assert.equal(loginLanding({ ...PHONE, fromName: 'dev-c-cluster-my-work', toName: 'c-cluster-explorer', toPath: '/c/local/explorer' }), null, 'Back to Rancher');
  assert.equal(loginLanding({ ...PHONE, fromName: 'auth-login', toName: 'auth-setup', toPath: '/auth/setup' }), null, 'a first login\'s new password');
  assert.equal(loginLanding(), null);
});

test('every way a phone comes in lands on Workbench; a Rancher page named in the address or asked for stays Rancher\'s', () => {
  const back = '/dev/c/_/strata';
  const LANDING = { landing: true };
  // [what, the navigation, the answer]: the cases of 2026-12-06, in the order a phone meets them.
  const cases = [
    ['a new tab, a home-screen icon or a reload of / and /dashboard/: the dispatcher picks', { first: true, toName: 'index', toPath: '/' }, null],
    ['...and the Rancher page it picks becomes Workbench\'s landing', { fromName: 'index', toName: 'c-cluster-explorer', toPath: '/c/local/explorer' }, LANDING],
    ['...or the tab\'s own page, before Rancher loads anything', { first: true, toName: 'index', toPath: '/', back }, { path: back }],
    ['...and a Workbench page it picks (last visited) is kept', { fromName: 'index', toName: 'dev-c-cluster-tools', toPath: '/dev/c/_/tools' }, null],
    ['a new tab, a home-screen icon or a reload of /dashboard/home', { first: true, toName: 'home', toPath: '/home' }, LANDING],
    ['...or the tab\'s own page', { first: true, toName: 'home', toPath: '/home', back }, { path: back }],
    ['a form login', { fromName: 'auth-login', toName: 'index', toPath: '/' }, null],
    ['...after the session guard\'s timed-out logout', { fromName: 'auth-login', toName: 'index', toPath: '/', back }, { path: back }],
    ['GitHub\'s way back through /verify-auth', { fromName: 'auth-verify', toName: 'index', toPath: '/' }, null],
    ['a first login\'s new password', { fromName: 'auth-setup', toName: 'index', toPath: '/' }, null],
    ['/dashboard/ opened signed out, then the form: the dispatcher asked for is no page', { fromName: 'auth-login', toName: 'index', toPath: '/', asked: '/', askedName: 'index' }, null],
    ['...and Rancher\'s Home it sends on to (its own loop guard) is not either', { fromName: 'index', toName: 'home', toPath: '/home', asked: '/', askedName: 'index' }, LANDING],
    ['/dashboard/home opened signed out, then the form', { fromName: 'index', toName: 'home', toPath: '/home', asked: '/home', askedName: 'home' }, LANDING],
    ['a sign-in page that opens Rancher\'s Home', { fromName: 'auth-login', toName: 'home', toPath: '/home' }, LANDING],
    ['a Workbench page opened signed out', { fromName: 'auth-login', toName: 'index', toPath: '/', asked: back, askedName: 'dev-c-cluster-strata' }, { path: back }],
    ['a Rancher page opened signed out stays Rancher\'s', { fromName: 'auth-login', toName: 'index', toPath: '/', asked: '/c/local/explorer', askedName: 'c-cluster-explorer', back }, null],
    ['...through the dispatcher too', { fromName: 'index', toName: 'c-cluster-explorer', toPath: '/c/local/explorer', asked: '/c/local/explorer', askedName: 'c-cluster-explorer', back }, null],
    ['a Rancher page named in the address, or reloaded, stays Rancher\'s', { first: true, toName: 'c-cluster-explorer', toPath: '/c/local/explorer', back }, null],
    ['Rancher\'s Home pressed in an open tab stays Rancher\'s', { fromName: 'c-cluster-explorer', toName: 'home', toPath: '/home', back }, null],
    ['Back to Rancher from Workbench stays Rancher\'s', { fromName: 'dev-c-cluster-my-work', toName: 'c-cluster-explorer', toPath: '/c/local/explorer' }, null],
    ['the login page with a session still valid is Rancher\'s sign-in, not a page', { first: true, toName: 'auth-login', toPath: '/auth/login' }, null],
    ['a Workbench page opened cold', { first: true, toName: 'dev-c-cluster-my-work', toPath: '/dev/c/_/my-work' }, null],
  ];

  for (const [what, nav, answer] of cases) {
    assert.deepEqual(loginLanding({ ...PHONE, ...nav }), answer, what);
    assert.equal(loginLanding({ ...PHONE, ...nav, narrow: false }), null, `${ what }: a desktop, or a phone asking for desktop sites, changes nothing`);
  }
  assert.equal(LOGIN_LANDING_RANCHER_HOME, 'home');
});

test('the page hooks: the rules\' install, with this tab\'s note and the 760px query, and nothing written', () => {
  const ts = code('login-landing.ts');
  const mjs = code('login-landing.mjs');

  // Two parameters and an answer: a guard with a third parameter is a `next` guard, which this one would hang.
  assert.match(mjs, /const offGuard = router\.beforeResolve\(\(to, from\) => \{/);
  assert.doesNotMatch(mjs, /router\.beforeEach\(/, 'a beforeEach added inside the first navigation misses it');
  assert.match(mjs, /const offAfter = router\.afterEach\(\(to, _from, failure\) => \{\n\s+if \(!failure\) \{\n\s+keepPage\(to\);/);
  // The page a tab was opened on is kept too: it arrived before the hooks did when the bundle came late.
  assert.match(mjs, /keepPage\(router\.currentRoute\?\.value\);/);
  assert.match(mjs, /first: {5}!from\?\.matched\?\.length,/, 'the router\'s start matches no route');
  assert.equal((mjs.match(/replace: true/g) || []).length, 2, 'Back never returns to the entry, which would send it on again');
  assert.doesNotMatch(mjs, /window|document|sessionStorage/, 'the rules and the install are plain functions');
  // The shell's store carries its router from before any extension loads; the mounted app came too late.
  assert.match(ts, /const router = store\?\.\$router;/);
  assert.match(ts, /typeof router\.beforeResolve !== 'function'/);
  assert.doesNotMatch(ts, /whenDashboardStore|setInterval/);
  assert.match(ts, /return window\.sessionStorage;/, 'this tab only: a new tab starts on Workbench\'s landing');
  assert.match(ts, /narrow: {2}isNarrow,/, 'the same 760px query every phone rule uses');
  assert.match(ts, /asked: {3}\(\) => store\?\.state\?\.prefs\?\.authRedirect,/);
  assert.match(ts, /landing: \{ name: HOME_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \},/);
  for (const write of [/prefs\/set/, /dispatch\(/, /localStorage/, /userpreferences/]) {
    assert.doesNotMatch(ts + mjs, write, `${ write }: the account's landing page and every other preference stay as the person set them`);
  }
  // One request, a read: the timed-out login page asks Rancher whether its session is live (login-stale-return.test.mjs).
  assert.deepEqual(ts.match(/\bfetch\(/g), ['fetch('], 'one request');
  assert.match(ts, /fetch\('\/v3\/users\?me=true', \{ credentials: 'same-origin', cache: 'no-store', headers: \{ accept: 'application\/json' \} \}\)/);
  assert.doesNotMatch(ts + mjs, /\bmethod:|\bbody:/, 'and nothing sent');
  assert.doesNotMatch(mjs, /\bfetch\b/);
  // Started by the product's init, which the shell runs inside its own guard of the tab's first navigation, on the
  // login page too. Taken off with the extension.
  const product = code('product.ts');
  const main = code('main.ts');

  assert.match(product, /^import \{ startLoginLanding \} from '\.\/login-landing';$/m);
  assert.match(product, /export function init\(\$plugin: IPlugin, store: any\) \{\n\s+startLoginLanding\(store\);\n\s+devProduct\(\$plugin, store\);/);
  assert.match(main, /^import \{ stopLoginLanding \} from '\.\/login-landing';$/m);
  assert.match(main, /\n\s+plugin\.addUninstallHook\(stopLoginLanding\);/);
  assert.doesNotMatch(main, /startLoginLanding/);
  const constants = read('config/constants.ts');

  assert.match(constants, /export const DEV_PRODUCT = 'dev';/);
  assert.match(constants, /export const HOME_PAGE = 'home';/);
});

// ── The hooks on the real router, installed the way the shell installs them ──────────────────────────────────────

const repoRequire = createRequire(path.join(REPO, 'package.json'));

function vueRouter() {
  try {
    return repoRequire('vue-router');
  } catch (e) {
    return null;
  }
}

const LANDING_ROUTE = { name: 'dev-c-cluster-home', params: { product: 'dev', cluster: '_' } };

/**
 * One page load of the shell, as far as the hooks' timing goes (shell 3.0.11 and Rancher 2.15.1's
 * initialize/app-extended.js and config/router/navigation-guards): its guards are on the router before any extension
 * loads; the `products` guard runs each product's init once, inside the first navigation, after a microtask
 * (extension-manager-impl's `await p`); then the first navigation; and Rancher's index page replaces itself with the
 * account's landing page (prefs/afterLoginRoute: the page asked for before signing in, else last visited) as it mounts.
 */
async function shellLoad(VR, {
  start, narrow = true, signedIn = true, back = '', lastVisited = { name: 'c-cluster-explorer', params: { cluster: 'local' } }, probes = null,
}) {
  const C = { render: () => null };
  const router = VR.createRouter({
    history: VR.createMemoryHistory(),
    routes:  [
      { path: '/', name: 'index', component: C },
      { path: '/home', name: 'home', component: C },
      { path: '/c/:cluster/explorer', name: 'c-cluster-explorer', component: C },
      { path: '/auth/login', name: 'auth-login', component: C },
      { path: '/auth/verify', name: 'auth-verify', component: C },
      { path: '/:product/c/:cluster/home', name: 'dev-c-cluster-home', component: C },
      { path: '/:product/c/:cluster/strata', name: 'dev-c-cluster-strata', component: C },
    ],
  });
  const tab = { kept: back, session: signedIn, authRedirect: null, dispatched: null, seen: [] };
  let products = false;

  // authentication: a page that needs a session, without one, goes to the login page, remembered as asked for.
  router.beforeEach((to) => {
    if (tab.session || String(to.name).startsWith('auth')) {
      return true;
    }
    tab.authRedirect = to;

    return to.name === 'index' ? '/auth/login' : '/auth/login?timed-out';
  });
  // products: every product's init, once, inside the first navigation.
  router.beforeEach(async() => {
    if (!products) {
      products = true;
      await Promise.resolve();
      probes?.(router, tab);
      installLoginLanding(router, {
        narrow:  () => narrow,
        asked:   () => tab.authRedirect,
        back:    () => tab.kept,
        keep:    (page) => {
          tab.kept = page;
        },
        landing: LANDING_ROUTE,
        product: 'dev',
        home:    'home',
      });
    }

    return true;
  });
  router.afterEach((to, _from, failure) => {
    if (failure) {
      return;
    }
    tab.seen.push(to.fullPath);
    if (to.name === 'index') {
      const pick = tab.authRedirect || lastVisited;

      tab.dispatched = Promise.resolve().then(() => router.replace(router.resolve(pick).fullPath === '/' ? { name: 'home' } : pick));
    }
  });

  const settle = async() => {
    while (tab.dispatched) {
      const waiting = tab.dispatched;

      tab.dispatched = null;
      await waiting;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    return router.currentRoute.value.fullPath;
  };

  await router.replace(start);

  return {
    router, tab, settle,
    // Rancher's local login form: the session, then the dispatcher.
    async form() {
      tab.session = true;
      await router.push({ name: 'index' });

      return settle();
    },
  };
}

test('installed from the product\'s init, the redirect sees the tab\'s first navigation: a beforeEach would not', async(t) => {
  const VR = vueRouter();

  if (!VR) {
    t.skip('no node_modules here');

    return;
  }
  // Two probes added at the same moment as the hooks, just before them.
  const saw = { beforeEach: [], beforeResolve: [] };
  const load = await shellLoad(VR, {
    start:  '/home',
    probes: (router) => {
      router.beforeEach((to) => {
        saw.beforeEach.push(to.fullPath);
      });
      router.beforeResolve((to) => {
        saw.beforeResolve.push(to.fullPath);
      });
    },
  });

  assert.equal(await load.settle(), '/dev/c/_/home');
  assert.deepEqual(saw.beforeEach, ['/dev/c/_/home'], 'vue-router had taken the first navigation\'s beforeEach list before the init ran');
  assert.deepEqual(saw.beforeResolve, ['/home', '/dev/c/_/home'], 'and reads the beforeResolve list only after every beforeEach has passed');
});

test('on the real router, each way in lands where the rules say', async(t) => {
  const VR = vueRouter();

  if (!VR) {
    t.skip('no node_modules here');

    return;
  }
  const strata = '/dev/c/_/strata';
  const land = async(options, then = null) => {
    const load = await shellLoad(VR, options);

    await load.settle();

    return then ? then(load) : load.router.currentRoute.value.fullPath;
  };

  // A new tab, a home-screen icon, a reload, with a session.
  assert.equal(await land({ start: '/' }), '/dev/c/_/home', '/ and /dashboard/: the dispatcher\'s Rancher page becomes the landing');
  assert.equal(await land({ start: '/', back: strata }), strata);
  assert.equal(await land({ start: '/', lastVisited: { name: 'dev-c-cluster-strata', params: { product: 'dev', cluster: '_' } } }), strata, 'a Workbench page last visited is kept');
  assert.equal(await land({ start: '/home' }), '/dev/c/_/home', '/dashboard/home');
  assert.equal(await land({ start: '/home', back: strata }), strata);
  assert.equal(await land({ start: '/c/local/explorer', back: strata }), '/c/local/explorer', 'a Rancher page named in the address');
  assert.equal(await land({ start: '/', back: strata }, async(load) => {
    assert.ok(!load.tab.seen.includes('/'), 'the tab\'s own page wins before Rancher\'s dispatcher runs');

    return load.router.currentRoute.value.fullPath;
  }), strata);

  // Signed out: the login page, then the form.
  assert.equal(await land({ start: '/', signedIn: false }, (load) => load.form()), '/dev/c/_/home');
  assert.equal(await land({ start: '/home', signedIn: false }, (load) => load.form()), '/dev/c/_/home', 'Rancher\'s Home asked for is no page');
  assert.equal(await land({ start: '/c/local/explorer', signedIn: false }, (load) => load.form()), '/c/local/explorer', 'a Rancher page asked for');
  assert.equal(await land({ start: strata, signedIn: false }, (load) => load.form()), strata, 'a Workbench page asked for');
  // GitHub's way back and the timed-out logout are full loads: nothing is asked for, the tab keeps its own page.
  assert.equal(await land({ start: '/auth/verify?code=c', signedIn: false }, async(load) => {
    load.tab.session = true;
    await load.router.replace('/');

    return load.settle();
  }), '/dev/c/_/home');
  assert.equal(await land({ start: '/auth/login?timed-out', signedIn: false, back: strata }, (load) => load.form()), strata);

  // Once the tab is open, Rancher's pages are the person's.
  assert.equal(await land({ start: strata }, async(load) => {
    await load.router.push('/c/local/explorer');
    await load.router.push('/home');

    return load.router.currentRoute.value.fullPath;
  }), '/home');

  // A desktop changes nothing.
  assert.equal(await land({ start: '/', narrow: false }), '/c/local/explorer');
  assert.equal(await land({ start: '/home', narrow: false }), '/home');
  assert.equal(await land({ start: '/home', narrow: false, signedIn: false }, (load) => load.form()), '/home');
});

test('the shell\'s login paths all pass through its `index` dispatcher, which picks the account\'s landing page', (t) => {
  if (!fs.existsSync(path.join(SHELL, 'pages', 'index.vue'))) {
    t.skip('no node_modules here');

    return;
  }
  const shell = (rel) => fs.readFileSync(path.join(SHELL, rel), 'utf8');

  assert.match(shell('pages/auth/login.vue'), /this\.\$router\.push\(\{ name: 'index' \}\);/, 'a local user\'s form');
  assert.match(shell('pages/auth/verify.vue'), /const backTo = this\.\$route\.query\[BACK_TO\] \|\| '\/';[\s\S]*?this\.\$router\.replace\(backTo\);/, 'GitHub\'s way back');
  assert.match(shell('pages/index.vue'), /const afterLoginRouteObject = this\.\$store\.getters\['prefs\/afterLoginRoute'\];/);
  assert.match(shell('pages/index.vue'), /return this\.\$router\.replace\(afterLoginRouteObject\);/);
  assert.match(shell('store/prefs.js'), /case \(afterLoginRoutePref === 'last-visited'\): \{\n\s+if \(state\.authRedirect\) \{\n\s+return state\.authRedirect;/);
  // The session guard's logout is a full load of the login page: nothing of the page is kept but this tab's storage.
  assert.match(shell('store/index.js'), /document\.location\.href = `\$\{ base \}auth\/login\?\$\{ QUERY \}`;/);
  // The dispatcher redirects as it mounts, and the store has the router before the extensions load: what the hooks'
  // timing rests on.
  assert.match(shell('pages/index.vue'), /export default \{\n\s+beforeMount\(\) \{/);
  const app = shell('initialize/app-extended.js');

  assert.ok(app.indexOf('store.$router = router;') < app.indexOf('await installInjectedPlugins(appPartials, vueApp);'));
  assert.ok(app.indexOf('await installInjectedPlugins(appPartials, vueApp);') < app.indexOf('router.replace(appPartials.context.route.fullPath)'));
});
