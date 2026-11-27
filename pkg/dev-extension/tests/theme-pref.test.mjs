/**
 * The theme is the person's account setting, as in Rancher (2026-11-27), and the one write refused is the
 * one nobody made by hand: theme-pref.mjs says why.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  guardedThemeDefinition, normalTheme, themeWriteAllowed, THEMES, GUARDED,
} from '../theme-pref.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Rancher's own definition of the pref, as `shell/store/prefs.ts` creates it. */
const RANCHER = {
  def:              'auto',
  options:          THEMES,
  parseJSON:        true,
  asCookie:         true,
  asUserPreference: true,
  mangleRead:       (x) => x.replace(/^ui-/, ''),
  mangleWrite:      (x) => `ui-${ x }`,
};

test('a press in a visible tab of a browser nobody automates saves to the account, as Rancher does', () => {
  assert.equal(themeWriteAllowed({ webdriver: false, active: true, visible: true }), true);
  // A browser without navigator.userActivation keeps Rancher's behavior rather than losing the account.
  assert.equal(themeWriteAllowed({ webdriver: false, active: undefined, visible: true }), true);
  assert.equal(themeWriteAllowed(), true);
});

test('script alone, a hidden tab or an automated browser does not reach the account', () => {
  // `prefs/set` from page script: no press, so no transient activation.
  assert.equal(themeWriteAllowed({ webdriver: false, active: false, visible: true }), false);
  assert.equal(themeWriteAllowed({ webdriver: true, active: true, visible: true }), false);
  assert.equal(themeWriteAllowed({ webdriver: false, active: true, visible: false }), false);
});

test('the guarded pref is Rancher\'s own, with the account write asked at the moment of writing', () => {
  let allowed = true;
  const guarded = guardedThemeDefinition(RANCHER, () => allowed);

  // Everything the cookie, the account and the Preferences page read is exactly what Rancher declared.
  assert.equal(guarded.asCookie, true);
  assert.equal(guarded.parseJSON, true);
  assert.equal(guarded.def, 'auto');
  assert.deepEqual(guarded.options, THEMES);
  assert.equal(guarded.mangleWrite('dark'), 'ui-dark');
  assert.equal(guarded.mangleRead('ui-dark'), 'dark');
  // The shell's `set` reads `asUserPreference` when it writes: it is the guard's answer then.
  assert.equal(guarded.asUserPreference, true);
  allowed = false;
  assert.equal(guarded.asUserPreference, false);
  allowed = true;
  assert.equal(guarded.asUserPreference, true);
  // Rancher's own object is not touched.
  assert.equal(RANCHER.asUserPreference, true);
});

test('a definition left local by the older bundle saves to the account again', () => {
  // theme-local.ts registered `asUserPreference: false`; a page that evaluated it first is put right.
  const guarded = guardedThemeDefinition({ ...RANCHER, asUserPreference: false }, () => true);

  assert.equal(guarded.asUserPreference, true);
});

test('guarded once per page, and a missing pref is left to Rancher', () => {
  const guarded = guardedThemeDefinition(RANCHER, () => true);

  assert.equal(guarded[GUARDED], true);
  assert.equal(guardedThemeDefinition(guarded, () => true), null);
  assert.equal(guardedThemeDefinition(undefined, () => true), null);
  assert.equal(guardedThemeDefinition(null, () => true), null);
});

test('one spelling for the account\'s copy and the cookie\'s', () => {
  assert.equal(normalTheme('ui-dark'), 'dark');
  assert.equal(normalTheme('  ui-light '), 'light');
  assert.equal(normalTheme(undefined), '');
});

test('nothing in the page re-asserts a per-browser theme or reads the color scheme itself', () => {
  // The old re-assert put this browser's cookie back over the account's value on every preference read.
  assert.equal(fs.existsSync(path.join(PKG, 'theme-local.ts')), false);
  const guard = fs.readFileSync(path.join(PKG, 'theme-guard.ts'), 'utf8');

  assert.doesNotMatch(guard, /cookies\/get|prefs\/load|store\.watch/);
  assert.match(fs.readFileSync(path.join(PKG, 'main.ts'), 'utf8'), /guardThemeWrites\(\);/);
  // Rancher decides light, dark or auto (and the OS scheme under auto); this product only follows the body class.
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);

      if (/^(node_modules|tests|\.shell|\.live)$/.test(name)) {
        continue;
      }
      if (fs.statSync(abs).isDirectory()) {
        walk(abs);
      } else if (/\.(vue|ts|mjs|css|scss)$/.test(name) && !/\.generated\.ts$/.test(name) && /prefers-color-scheme/.test(fs.readFileSync(abs, 'utf8'))) {
        hits.push(path.relative(PKG, abs));
      }
    }
  };

  walk(PKG);
  assert.deepEqual(hits, []);
});

/**
 * Rancher's `prefs/set` and `loadServer` (node_modules/@rancher/shell/store/prefs.js, shell 3.0.11, lines
 * 289-345 and 433-490), reduced to what touches the account: a write saves the whole `userpreferences`
 * document read just before it, with only its own key changed, and a write before login is kept and saved
 * by the next `loadServer`. Run with the guarded theme pref, to show what reaches the account.
 */
function rancherPrefs(definitions, account) {
  const saved = [];
  let beforeLogin = {};
  let loggedIn = false;
  const server = () => ({ data: { ...account }, save() { saved.push({ ...this.data }); Object.assign(account, this.data); } });
  const loadServer = () => {
    const doc = server();

    if (Object.keys(beforeLogin).length) {
      Object.assign(doc.data, beforeLogin);
      doc.save();
      beforeLogin = {};
    }

    return doc;
  };

  return {
    saved,
    login() {
      loggedIn = true;
      loadServer();
    },
    set(key, value) {
      const definition = definitions[key];

      if (definition.asUserPreference) {
        if (!loggedIn) {
          beforeLogin[key] = value;

          return;
        }
        const doc = loadServer();

        doc.data[key] = definition.mangleWrite ? JSON.stringify(definition.mangleWrite(value)) : JSON.stringify(value);
        doc.save();
      }
    },
  };
}

test('a theme write nobody pressed for never reaches the account: not by itself, not riding another key\'s save, not from before login', () => {
  let pressed = false;
  const definitions = {
    theme:          guardedThemeDefinition(RANCHER, () => pressed),
    'last-visited': { asUserPreference: true },
  };
  const account = { theme: '"ui-dark"' };
  const prefs = rancherPrefs(definitions, account);

  // Before login, from script: not kept for the first save after it.
  prefs.set('theme', 'light');
  prefs.login();
  assert.equal(account.theme, '"ui-dark"');
  // Logged in, from script: nothing saved.
  prefs.set('theme', 'light');
  assert.equal(prefs.saved.length, 0);
  // Another key's save carries the account's theme as it was read, not the tab's.
  prefs.set('last-visited', { name: 'home' });
  assert.equal(prefs.saved.length, 1);
  assert.equal(prefs.saved[0].theme, '"ui-dark"');
  // The person's own press saves, as in Rancher.
  pressed = true;
  prefs.set('theme', 'light');
  assert.equal(account.theme, '"ui-light"');
});

test('a tab marked as automation never saves a theme to the account, even from a real click', () => {
  // A capture tool clicks with real input over CDP: the press is trusted, the tab is visible, nothing automates the
  // browser. Its marker (visit-gate.mjs) is what tells it from the person.
  assert.equal(themeWriteAllowed({ automated: true, webdriver: false, active: true, visible: true }), false);
  let marked = true;
  const definitions = { theme: guardedThemeDefinition(RANCHER, () => themeWriteAllowed({ automated: marked, active: true, visible: true })) };
  const account = { theme: '"ui-dark"' };
  const prefs = rancherPrefs(definitions, account);

  prefs.login();
  prefs.set('theme', 'light');
  assert.equal(account.theme, '"ui-dark"');
  assert.equal(prefs.saved.length, 0);
  // The same press in an unmarked tab is the person's, and saves.
  marked = false;
  prefs.set('theme', 'light');
  assert.equal(account.theme, '"ui-light"');
});

test('the guard asks visit-gate.mjs whether the tab is marked, at install (to keep ?dev-automation=1) and at each write', () => {
  const guard = fs.readFileSync(path.join(PKG, 'theme-guard.ts'), 'utf8');

  assert.match(guard, /import \{ automationOf \} from '\.\/visit-gate\.mjs';/);
  assert.match(guard, /automated: !!automationOf\(window\),/);
  assert.match(guard, /installed = true;\n(\s+\/\/[^\n]*\n)*\s+automationOf\(window\);/);
});

test('the markers visit-gate.mjs knows all count', async () => {
  const { automationOf } = await import('../visit-gate.mjs');
  const store = new Map();
  const win = (over = {}) => ({
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    location:       { search: '' },
    navigator:      { webdriver: false, userAgent: 'Chrome' },
    ...over,
  });

  assert.equal(!!automationOf(win({ __devAutomation: true })), true);
  assert.equal(!!automationOf(win({ location: { search: '?dev-automation=1' } })), true);
  // The address marker is kept for the tab, so a later write still sees it after the address changes.
  assert.equal(!!automationOf(win()), true);
  store.clear();
  assert.equal(!!automationOf(win()), false);
});
