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
import {
  LOGIN_LANDING_BACK_KEY, LOGIN_LANDING_DISPATCHER, landingPathOf, loginLanding, pageToRemember, workbenchPath,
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

test('the page hooks: keep each Workbench page, redirect only from the dispatcher, write nothing but this tab\'s note', () => {
  const ts = code('login-landing.ts');

  // A guard with a third parameter is a `next` guard, and returning an answer from it would hang the navigation.
  assert.match(ts, /router\.beforeEach\(\(to: Json, from: Json\) => \{/);
  assert.match(ts, /router\.afterEach\(\(to: Json, _from: Json, failure: Json\) => \{\n\s+if \(!failure\) \{\n\s+remember\(to\);/);
  assert.match(ts, /function remember\(page: Json\): void \{\n\s+if \(pageToRemember\(page\?\.path, \{ product: DEV_PRODUCT, home: HOME_PAGE \}\)\) \{\n\s+try \{\n\s+tabStore\(\)\?\.setItem\(LOGIN_LANDING_BACK_KEY, /);
  // The page a tab was opened on is kept too: it arrived before the hooks did when the bundle came late.
  assert.match(ts, /remember\(router\.currentRoute\?\.value\);/);
  // The shell's store carries its router from before any extension loads; the mounted app came too late.
  assert.match(ts, /const router = store\?\.\$router;/);
  assert.doesNotMatch(ts, /whenDashboardStore|setInterval/);
  assert.match(ts, /return window\.sessionStorage;/, 'this tab only: a new tab starts on Workbench\'s landing');
  assert.match(ts, /narrow: {3}isNarrow\(\),/, 'the same 760px query every phone rule uses');
  assert.match(ts, /asked: {4}knownPath\(router, store\?\.state\?\.prefs\?\.authRedirect\),/);
  assert.equal((ts.match(/replace: true/g) || []).length, 2, 'Back never returns to the dispatcher, which would send it on again');
  assert.match(ts, /name: HOME_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \}/);
  for (const write of [/prefs\/set/, /\bfetch\b/, /dispatch\(/, /localStorage/, /userpreferences/]) {
    assert.doesNotMatch(ts, write, `${ write }: the account's landing page and every other preference stay as the person set them`);
  }
  assert.doesNotMatch(code('login-landing.mjs'), /window|document|sessionStorage/, 'the rules are plain functions');
  // Started by the product's init, which the login page runs too and which comes before the shell's first navigation:
  // a cold `/dashboard/` is the dispatcher itself. Taken off with the extension.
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
