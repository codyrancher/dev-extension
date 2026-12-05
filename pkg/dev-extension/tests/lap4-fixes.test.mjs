// Lap 4 of the fresh-install loop (2026-12-03): Rancher v2.15.3 over an 8 Mbit/s link, Workbench 0.3.883 from the
// public Helm index. Three minor problems: Settings offered the shared browser's GitHub sign-in while the browser was
// still downloading (N1), and on a phone a Tools card's image name sat above its row (N2) and the browser's tabs line
// ran off the card, cut mid-word (N3). Each test names the problem it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  installBrowserAccount, installBrowserComing, installBrowserToolsLine, installRowMessage, INSTALL_BROWSER_TAIL,
} from '../install-messages.mjs';
import { previewBrowserRow } from '../install-previews.mjs';
import { connectionGroups, connectionSharedRow } from '../connections.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const NOW = Date.parse('2026-12-03T08:20:13Z');

/** What Tools draws for a browser row: SharedBrowserState's state and sentence, and whether the card hides its sign-in. */
const tools = (row) => {
  const account = installBrowserAccount(row, NOW);

  return { state: account.state, sentence: account.sentence, hidesSignIn: installBrowserComing(row) };
};

/** Settings' GitHub browser session row for the same row, as ConnectionsSection builds it. */
const settings = (row, { set = false, admin = true } = {}) => {
  const groups = connectionGroups({ browser: { set, meta: { identity: set ? '@octocat' : '' }, setup: installBrowserAccount(row, NOW, { tail: '' }) } }, { admin, now: NOW });

  return groups.services.find((g) => g.id === 'github').rows.find((r) => r.id === 'browser');
};

// ── N1: one reading of the shared browser, on Tools and on Settings ────────────────────────────────────────────────

test('N1: while the shared browser downloads, Settings says what Tools says and offers no sign-in', () => {
  const row = previewBrowserRow('?browser-preview=downloading', NOW);
  const onTools = tools(row);
  const onSettings = settings(row);

  assert.equal(onTools.state, 'coming');
  assert.equal(onTools.hidesSignIn, true);
  assert.equal(onTools.sentence, `The shared browser is still downloading lscr.io/linuxserver/chromium (1.1 GB), 22 min so far. ${ INSTALL_BROWSER_TAIL }`);
  assert.equal(onTools.sentence, installBrowserToolsLine(row, NOW), 'Tools\' line is unchanged');

  assert.equal(onSettings.status, onTools.state);
  assert.equal(onSettings.statusText, 'Downloading', 'setup\'s own word for the row');
  assert.equal(onSettings.face, null, 'no Sign in, so no github.com username and password sheet');
  assert.deepEqual(onSettings.caret, []);
  assert.equal(onSettings.note, 'The shared browser is still downloading lscr.io/linuxserver/chromium (1.1 GB), 22 min so far. Sign in to github.com once it is up.');
  // A browser that is only starting says so the same way.
  const starting = { ...row, downloading: null };

  assert.equal(settings(starting).statusText, 'Starting');
  assert.match(settings(starting).note, /^The shared browser is starting\. Sign in to github\.com once it is up\.$/);
  assert.equal(tools(starting).state, 'coming');
});

test('N1: a browser that failed, or whose download was cut off, is said the same on both, with Retry and no sign-in', () => {
  const failed = previewBrowserRow('?browser-preview=failed', NOW);
  const cut = previewBrowserRow('?browser-preview=interrupted', NOW);

  for (const [row, state, words, head] of [
    [failed, 'failed', 'Failed', 'The shared browser did not start.'],
    [cut, 'retrying', 'Download interrupted', 'The shared browser\'s download was interrupted, and is being retried.'],
  ]) {
    const onTools = tools(row);
    const onSettings = settings(row);
    const fix = installRowMessage(row, NOW).fix;

    assert.equal(onTools.state, state);
    assert.equal(onTools.hidesSignIn, true);
    assert.equal(onTools.sentence, `${ head } ${ INSTALL_BROWSER_TAIL }`);
    assert.equal(onSettings.status, state);
    assert.equal(onSettings.statusText, words);
    assert.equal(onSettings.tone, 'attention');
    assert.equal(onSettings.note, `${ head } ${ fix } Sign in to github.com once it is up.`);
    assert.match(fix, /Retry the shared browser/, 'the fix names the button beside it');
    assert.deepEqual(onSettings.face, { id: 'retry-browser', label: 'Retry the shared browser' });
    assert.equal(settings(row, { admin: false }).face, null);
  }
});

test('N1: once the browser is up, Tools and Settings both go back to the session: Sign in, or Edit', () => {
  for (const row of [{ ...previewBrowserRow('?browser-preview=downloading', NOW), status: 'ready', downloading: null }, null]) {
    assert.equal(tools(row).state, '');
    assert.equal(tools(row).hidesSignIn, false);
    const out = settings(row);

    assert.equal(out.statusText, 'Signed out');
    assert.deepEqual(out.face, { id: 'connect', label: 'Sign in' });
    assert.equal(out.note, undefined);
    assert.deepEqual(settings(row, { set: true }).face, { id: 'edit', label: 'Edit' });
    assert.equal(settings(row, { set: true }).statusText, 'Connected');
  }
  // Without a reading at all (a page that has not read setup), the row is the session's, as before.
  assert.deepEqual(connectionSharedRow('browser', { set: false }).face, { id: 'connect', label: 'Sign in' });
});

test('N1: Tools, its browser state and Settings read the one row, through sharedBrowserRow', () => {
  const state = read('install-state.ts');

  assert.match(state, /export function sharedBrowserRow\(\): InstallStep \| null \{\n\s+return \(previewBrowserRow\(window\.location\.search\) as InstallStep \| null\) \|\| arrivingRow\(window\.location\.search\) \|\| installState\.steps\.find\(\(s\) => s\.id === 'browser'\) \|\| null;/);
  assert.match(read('pages/Tools.vue'), /return installBrowserComing\(sharedBrowserRow\(\)\) \|\| this\.browserStarting;/);
  const shared = read('components/setup/SharedBrowserState.vue');

  assert.match(shared, /return this\.preview \|\| sharedBrowserRow\(\);/);
  assert.match(shared, /return installBrowserAccount\(this\.row, this\.now, \{ starting: this\.starting \}\);/);
  assert.doesNotMatch(shared, /did not start\.'|was interrupted, and is being retried/, 'its words are install-messages.mjs\'s');
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(section, /return installBrowserAccount\(sharedBrowserRow\(\), this\.now, \{ tail: '', starting: this\.browserStarting \}\);/);
  assert.match(section, /states\.browser = \{ \.\.\.states\.browser, setup: this\.browserSetup \};/);
  assert.match(section, /action === 'retry-browser' && !previewBrowserRow\(window\.location\.search\)\) \{\n(?:\s+\/\/.*\n)?\s+await retryClusterInstall\(\);/, 'a preview presses nothing');
  assert.match(section, /browserSessionPreview\(window\.location\.search, answer\)/, '?browser-preview=signed-out draws a new Rancher\'s session, as on Tools');
  // A row with nothing to press draws no button.
  const row = read('components/connect/ConnectionRow.vue');

  assert.match(row, /v-if="activeFace && !narrow"\n\s+#actions/);
  assert.match(row, /v-else-if="activeFace"\n\s+#detail/);
});

// ── N2, N3: a phone's Tools page ─────────────────────────────────────────────────────────────────────────────────────

test('N2: a link given a touch target\'s height keeps its words in the middle of it, in UiLink', () => {
  const link = read('ui/base/UiLink.vue');
  const phone = link.slice(link.indexOf('@media (max-width: 760px)'));

  assert.match(phone, /\.ui-link \{ align-content: center; \}/);
  assert.doesNotMatch(phone, /\.ui-link \{[^}]*display/, 'a link in a sentence stays inline');
});

test('N3: on a phone a table cell\'s truncated line wraps whole, and a Stack in a cell keeps to the cell, in UiTable', () => {
  const table = read('components/ui/DevTable.vue');
  const phone = table.slice(table.indexOf('@media (max-width: 760px)'));

  assert.match(phone, /\.dev-table :deep\(tbody td \.ui-text--truncate\) \{\n\s+white-space:\s+normal;\n\s+overflow-wrap: anywhere;/);
  assert.match(phone, /\.dev-table :deep\(tbody td > \.stack\) \{ flex-wrap: nowrap; \}/);
  assert.match(phone, /\.dev-table :deep\(tbody td > \.stack button\) \{ flex: 0 0 auto; \}/);
  // What it fixes: Tools' tabs are a Stack of Rows, each a truncated title and its Close.
  assert.match(read('pages/Tools.vue'), /<template #cell:tabs="\{ row \}">[\s\S]*?<Stack\n\s+v-else\n\s+gap="1"\n\s+>\n\s+<Row[\s\S]*?<UiText\n\s+truncate/);
});
