// Lap 6 of the fresh-install test (2026-12-05, v2.15.3 over a link throttled to 8 Mbit/s): T2, a fresh Tools load said
// "not answering: redeploy github-browser" while the browser downloaded, because setup's row was not read yet; T3, What's
// new was an empty sheet naming a Live tab a new person does not have; T4, setup called the templates row slow at 33 s
// and made Retry setup the main button, though it was Ready by itself at 51 s. (T1 is agent-signin-install,
// agent-tools and terminal-tools-install.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  installBrowserReading, INSTALL_BROWSER_ROW_WAIT_MS, INSTALL_BROWSER_ANSWER_MS, installRetryMain, INSTALL_RETRY_MAIN_MS, installRowIsSlow,
} from '../install-messages.mjs';
import { INSTALL_TYPICAL_MS } from '../install-phase.mjs';
import { whatsNewShown, releaseTourId } from '../whats-new.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/* ── T2 ───────────────────────────────────────────────────────────────────────────────────── */

const NOT_ANSWERING = { reachable: false, contexts: [] };
const ANSWERED = { reachable: true, contexts: [] };

test('T2: a browser that does not answer before setup\'s row is read is being checked, not down, for a minute', () => {
  const opened = 1_000_000;
  const pending = { id: 'browser', status: 'pending', runningSince: 0 };
  const read17 = { value: NOT_ANSWERING, at: opened + 17_000 };

  // Lap 6: 16 to 18 s of "not answering" while the row was unread and the image downloading.
  assert.equal(installBrowserReading(pending, read17, { openedAt: opened, now: opened + 17_000 }), 'checking');
  assert.equal(installBrowserReading(null, read17, { openedAt: opened, now: opened + 17_000 }), 'checking', 'no row at all is unread too');
  // The row arrives: downloading, so the row speaks.
  assert.equal(installBrowserReading({ ...pending, status: 'running', downloading: { pulling: true } }, read17, { openedAt: opened, now: opened + 18_000 }), 'coming');
  // A tab whose row never arrives (a Live tab, or not an admin's) says what the read says once the minute is up.
  assert.equal(installBrowserReading(pending, { value: NOT_ANSWERING, at: opened + INSTALL_BROWSER_ROW_WAIT_MS }, { openedAt: opened, now: opened + INSTALL_BROWSER_ROW_WAIT_MS }), 'down');
  // A browser that answers is up whatever the row says, so a steady fresh load is unchanged.
  assert.equal(installBrowserReading(pending, { value: ANSWERED, at: opened + 1000 }, { openedAt: opened, now: opened + 1000 }), 'up');
  // Theirs is made by their first sign-in to it: nothing is starting, from the first second on.
  assert.equal(installBrowserReading(pending, { value: { ...NOT_ANSWERING, none: true }, at: opened + 1000 }, { openedAt: opened, now: opened + 1000 }), 'none');
  // Without openedAt (a caller that does not wait), as before.
  assert.equal(installBrowserReading(pending, read17, { now: opened + 17_000 }), 'down');
  // A row that has been read and is Ready long ago is down, as before: the wait is for an unread row only.
  assert.equal(installBrowserReading({ id: 'browser', status: 'ready', runningSince: opened - 10 * INSTALL_BROWSER_ANSWER_MS }, read17, { openedAt: opened, now: opened + 17_000 }), 'down');
});

test('T2: Tools says Checking and offers nothing until the row is read, then the reads speak; Settings says Starting', () => {
  const tools = read('pages/Tools.vue');
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(tools, /\{ upAt: this\.browserUpAt, openedAt: this\.browserOpenedAt, now: this\.browserNow \}/);
  assert.match(tools, /browserChecking\(\) \{\n\s+if \(this\.browserComing\) \{\n\s+return false;\n\s+\}\n\s+if \(this\.contextsReading === 'checking' \|\| this\.sessionReading === 'checking'\) \{\n\s+return true;\n\s+\}\n\n\s+return this\.contextsReading === 'reading' && this\.browserNow - this\.browserOpenedAt < INSTALL_BROWSER_ROW_WAIT_MS;/);
  assert.match(tools, /if \(this\.browserChecking\) \{\n\s+return \{ label: 'Checking', tone: 'muted' \};\n\s+\}/);
  assert.match(tools, /browserFace\(\) \{\n\s+if \(this\.browserComing \|\| this\.browserDown\) \{\n\s+return null;\n\s+\}\n\s+if \(this\.browserChecking\) \{\n\s+return null;\n\s+\}/, 'no Open browser before anything is known (lap 6: 2 s of it)');
  assert.match(tools, /browserChecking: \{\n\s+immediate: true,/, 'its clock moves from the start, so the minute ends');
  assert.match(tools, /clearInterval\(this\.browserCheckTimer\);\n\s+clearTimeout\(this\.settleTimer\);/);
  // The old wording is the down state's only, and unchanged.
  assert.match(tools, /<template v-if="browserDown">[\s\S]{0,80}<UiStatusLine\n\s+state="warn"\n\s+data-testid="tools-browser-down"/);
  assert.match(section, /\{ upAt: this\.browserUpAt, openedAt: this\.openedAt, now: this\.now \}/);
  assert.match(section, /\['reading', 'starting', 'checking'\]\.includes\(this\.browserReading\)/);
});

/* ── T3 ───────────────────────────────────────────────────────────────────────────────────── */

test('T3: What\'s new is offered only when the installed version has a tour that plays in this tab', () => {
  const id = releaseTourId('0.3.889');
  const any = [{ id, channel: 'any' }];

  assert.equal(whatsNewShown([], { installed: '0.3.889' }), false, 'a fresh install: no tour, no item');
  assert.equal(whatsNewShown([{ id: releaseTourId('0.3.888'), channel: 'any' }], { installed: '0.3.889' }), false, 'an older version\'s tour is not this one');
  assert.equal(whatsNewShown(any, { installed: '0.3.889' }), true);
  assert.equal(whatsNewShown(any, { installed: '0.3.889', channel: 'live' }), true);
  assert.equal(whatsNewShown([{ id, channel: 'live' }], { installed: '0.3.889', channel: 'stable' }), false, 'nothing that only says "Plays in a Live tab"');
  assert.equal(whatsNewShown([{ id, channel: 'stable' }], { installed: '0.3.889', channel: 'stable' }), true);
  assert.equal(whatsNewShown(null, { installed: '0.3.889' }), false);
});

test('T3: the menu item and its pulse follow it, and the empty sheet names a Live tab only in one', () => {
  const shell = read('pages/DevShell.vue');
  const navSurface = read('hooks/nav-surface.mjs');
  const sheet = read('components/tour/WhatsNewSheet.vue');

  assert.match(shell, /resolveWorkbenchMenu\(\{[\s\S]*?whatsNewShown:\s+this\.whatsNewShown,/);
  assert.match(navSurface, /id:\s+'whats-new',[\s\S]*?kind:\s+'whats-new',[\s\S]*?visible:\s+whatsNewShown,/);
  assert.match(shell, /<UiMenuItem\n\s+v-else-if="entry\.kind === 'whats-new'"\n\s+data-testid="dev-menu-tours"/);
  assert.match(shell, /return whatsNewShown\(this\.tours, \{ installed: releaseNotice\.installed \|\| OUR_VERSION, channel: CHANNEL \}\);/);
  assert.match(shell, /return this\.whatsNewShown && !!unplayedWhatsNew\(/);
  assert.match(sheet, /return this\.admin && CHANNEL === 'live' \? 'Current Live changes, in the Workbench menu, asks/);
  assert.doesNotMatch(sheet, /'In a Live tab, Current Live changes/);
  assert.match(sheet, /: 'The tour of what each new version changed shows here once it is made\.';/);
});

/* ── T4 ───────────────────────────────────────────────────────────────────────────────────── */

test('T4: the templates row is slow only past two minutes, not at lap 6\'s 33 s', () => {
  assert.ok(INSTALL_TYPICAL_MS.apps >= 60_000);
  const now = 10_000_000;
  const row = (ms) => ({
    id: 'apps', status: 'running', startedAt: now - ms, typicalMs: INSTALL_TYPICAL_MS.apps, downloading: null,
  });

  assert.equal(installRowIsSlow(row(33_000), now), false, 'lap 6\'s "slow" at 33 s');
  assert.equal(installRowIsSlow(row(51_000), now), false, 'and it was Ready at 51 s');
  assert.equal(installRowIsSlow(row(2 * INSTALL_TYPICAL_MS.apps + 1), now), true);
});

test('T4: Retry setup is the main button for a failure or after a few minutes, and beside the rows before that', () => {
  const now = 10_000_000;

  assert.equal(INSTALL_RETRY_MAIN_MS, 3 * 60_000);
  assert.equal(installRetryMain(null, now), false);
  assert.equal(installRetryMain({ status: 'failed', startedAt: 0 }, now), true, 'a real failure, at once');
  assert.equal(installRetryMain({ status: 'running', startedAt: now - 2.5 * 60_000 }, now), false, 'slow, but not for long');
  assert.equal(installRetryMain({ status: 'running', startedAt: now - INSTALL_RETRY_MAIN_MS }, now), true);

  const setup = read('components/setup/ClusterSetup.vue');

  assert.match(setup, /retryMain\(\) \{\n\s+return installRetryMain\(this\.trouble, this\.now\);/);
  assert.match(setup, /:face="\{ id: 'retry', label: 'Retry setup' \}"\n\s+:menu="progressMenu"\n\s+:variant="retryMain \? 'primary' : 'secondary'"/);
});
