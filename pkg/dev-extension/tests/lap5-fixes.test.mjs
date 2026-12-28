// Lap 5 of the fresh-install loop (2026-12-04): Rancher v2.15.3 over an 8 Mbit/s link, Workbench 0.3.885 from the
// public Helm index. Tools, open as the shared browser arrived, said "The shared browser is not answering." beside
// Sign in for at least 39 s (R2); and the README's Reload, pressed while Rancher still cached the bundle, did not load
// Workbench (R1, for now a line in both READMEs). Each test names the problem it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  installBrowserAccount, installBrowserArrived, installBrowserComing, installBrowserPhase, installBrowserReading, installPodsRunningSince,
  INSTALL_BROWSER_ANSWER_MS, INSTALL_BROWSER_TAIL,
} from '../install-messages.mjs';
import { previewArrivingRow, previewBrowserRow, PREVIEW_ARRIVES_MS } from '../install-previews.mjs';
import { connectionGroups } from '../connections.mjs';
import { releasePromoteReadme } from '../release-promote.mjs';
import { releaseNotesForbiddenIn } from '../release-notes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const readRoot = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const at = (hms) => Date.parse(`2026-12-04T${ hms }Z`);
const NOT_ANSWERING = { reachable: false, detail: 'The shared browser is not answering.', contexts: [], shared: [] };
const ANSWERED = { reachable: true, contexts: [], shared: [{ id: 'T1', title: 'GitHub', url: 'https://github.com/' }] };

/** Lap 5's row: 41 minutes into the browser's download, then Ready once its container started at 04:27:31. */
const downloading = { ...previewBrowserRow('?browser-preview=downloading', at('04:27:34')) };
const arrived = {
  ...downloading, status: 'ready', downloading: null, startedAt: 0, runningSince: at('04:27:31'),
};

/** Settings' GitHub browser session row, as ConnectionsSection builds it. */
const settingsRow = (row, starting) => connectionGroups({ browser: { set: false, meta: {}, setup: installBrowserAccount(row, at('04:27:40'), { tail: '', starting }) } }, { admin: true, now: at('04:27:40') })
  .services.find((g) => g.id === 'github').rows.find((r) => r.id === 'browser');

// ── R2: the shared browser arriving while Tools or Settings is open ───────────────────────────────────────────────────

test('R2: downloading to up, with the failed read from the download held over, never says "not answering"', () => {
  // Every read while the image downloaded said it was not answering, and the hub sends a path again only when its
  // answer changes, so the last of them is what the page still holds when the row turns Ready.
  const held = { value: NOT_ANSWERING, at: at('04:27:20') };

  assert.equal(installBrowserPhase(downloading), 'downloading');
  assert.equal(installBrowserReading(downloading, held, { upAt: 0, now: at('04:27:34') }), 'coming', 'the row speaks while it downloads');
  assert.equal(installBrowserAccount(downloading, at('04:27:34')).state, 'coming');

  // 04:27:35: the page sees the row Ready, and reads the browser again at once.
  const upAt = at('04:27:35');

  assert.equal(installBrowserPhase(arrived), 'there');
  assert.equal(installBrowserArrived('downloading', 'there'), true);
  assert.equal(installBrowserReading(arrived, held, { upAt, now: upAt }), 'reading', 'the held read is not drawn: nothing, until the new one is in');
  // Lap 5 drew exactly this read as a fault, beside Sign in.
  assert.equal(installBrowserReading(arrived, held, { upAt: 0, now: upAt }), 'starting', 'even unstamped, a pod a few seconds old is starting');

  // The new read: Chromium is still starting inside the new container (lap 5: 30 to 60 s after it started).
  const fresh = { value: NOT_ANSWERING, at: at('04:27:36') };

  assert.equal(installBrowserReading(arrived, fresh, { upAt, now: at('04:27:36') }), 'starting');
  assert.equal(installBrowserReading(arrived, fresh, { upAt, now: at('04:28:14') }), 'starting', 'still starting where lap 5 left Tools');
  const tools = installBrowserAccount(arrived, at('04:27:36'), { starting: true });

  assert.deepEqual({ state: tools.state, words: tools.words }, { state: 'coming', words: 'Starting' });
  assert.equal(tools.sentence, `Your agents' browser is starting. ${ INSTALL_BROWSER_TAIL }`);
  const settings = settingsRow(arrived, true);

  assert.equal(settings.statusText, 'Starting');
  assert.equal(settings.note, 'Your agents\' browser is starting. Sign in to github.com once it is up.');
  assert.equal(settings.face, null, 'no Sign in while it starts');

  // It answers: the session and the contexts are drawn.
  assert.equal(installBrowserReading(arrived, { value: ANSWERED, at: at('04:28:05') }, { upAt, now: at('04:28:05') }), 'up');
  assert.equal(installBrowserAccount(arrived, at('04:28:05')).state, '');
  assert.deepEqual(settingsRow(arrived, false).face, { id: 'connect', label: 'Sign in' });
});

test('R2: a browser that has had its time and still does not answer is said to, from a read taken since it came up', () => {
  const upAt = at('04:27:35');
  const fresh = { value: NOT_ANSWERING, at: at('04:27:36') };
  const due = arrived.runningSince + INSTALL_BROWSER_ANSWER_MS;

  assert.equal(installBrowserReading(arrived, fresh, { upAt, now: due - 1 }), 'starting');
  assert.equal(installBrowserReading(arrived, fresh, { upAt, now: due }), 'down');
  // A page opened long after it came up (no arrival seen) says a real fault at once.
  assert.equal(installBrowserReading(arrived, fresh, { upAt: 0, now: at('05:30:00') }), 'down');
  // A row read without a pod start (a page that saw it arrive) counts from when it did.
  const unknown = { ...arrived, runningSince: 0 };

  assert.equal(installBrowserReading(unknown, fresh, { upAt, now: upAt + INSTALL_BROWSER_ANSWER_MS - 1 }), 'starting');
  assert.equal(installBrowserReading(unknown, fresh, { upAt: 0, now: upAt }), 'down', 'and with neither, as before');
  // Nothing read at all is still reading, whatever the clock.
  assert.equal(installBrowserReading(arrived, { value: null, at: 0 }, { upAt: 0, now: due }), 'reading');
  assert.equal(installBrowserReading(arrived, null, { upAt: 0, now: due }), 'reading');
});

test('R2: only the row stopping its download, or arriving, makes a page read the browser again', () => {
  assert.equal(installBrowserArrived('downloading', 'coming'), true, 'the download is done: what was read during it is old');
  assert.equal(installBrowserArrived('coming', 'there'), true);
  assert.equal(installBrowserArrived('there', 'coming'), false, 'a page load\'s install pass marks the row running first');
  assert.equal(installBrowserArrived('coming', 'downloading'), false);
  assert.equal(installBrowserArrived('there', 'there'), false);
  assert.equal(installBrowserArrived(undefined, 'there'), false, 'not on the page\'s first look');
  assert.equal(installBrowserPhase({ status: 'failed' }), 'coming');
  assert.equal(installBrowserPhase({ status: 'pending' }), 'there', 'a row this page does not read says nothing of the browser');
  assert.equal(installBrowserPhase(null), 'there');
  assert.equal(installBrowserComing(arrived), false);
});

test('R2: the row knows when its pod started running, from the newest running container', () => {
  const pod = (...starts) => ({
    status: {
      containerStatuses: starts.map((startedAt) => (startedAt ? { state: { running: { startedAt } } } : { state: { waiting: { reason: 'ContainerCreating' } } })),
    },
  });

  assert.equal(installPodsRunningSince([pod('2026-12-04T04:27:31Z')]), at('04:27:31'));
  assert.equal(installPodsRunningSince([pod('2026-12-04T04:00:00Z', '2026-12-04T04:27:31Z'), pod(null)]), at('04:27:31'), 'a restart starts it again');
  assert.equal(installPodsRunningSince([pod(null)]), 0);
  assert.equal(installPodsRunningSince([]), 0);
  assert.equal(installPodsRunningSince(undefined), 0);

  const readiness = read('install-readiness.ts');

  assert.match(readiness, /settleService\(step, name, read, failure, download\);\n(?:\s+\/\/.*\n)?\s+row\.runningSince = row\.status === 'ready' \? installPodsRunningSince\(pods\) : 0;/);
  assert.match(read('install-state.ts'), /downloading: null, runningSince: 0,/, 'every row starts with none');
});

test('R2: Tools reads both again as the browser arrives, forced, and draws only what it read since', () => {
  const tools = read('pages/Tools.vue');

  // The arrival: both paths read now, forced so that the same answer as before still reaches the page and is stamped.
  assert.match(tools, /browserPhase\(next, prev\) \{\n\s+if \(!installBrowserArrived\(prev, next\)\) \{\n\s+return;\n\s+\}\n\s+this\.browserNow = Date\.now\(\);\n\s+if \(next === 'there'\) \{\n\s+this\.browserUpAt = this\.browserNow;\n\s+\}\n\s+nudge\(BROWSER_CONTEXTS_PATH, \{ force: true \}\);\n\s+nudge\(BROWSER_SESSION_PATH, \{ force: true \}\);/);
  assert.match(tools, /return installBrowserPhase\(sharedBrowserRow\(\)\);/);
  // Each answer is stamped as it arrives.
  assert.match(tools, /this\.browserContexts = value \|\| null;\n\s+this\.browserContextsAt = this\.browserNow = Date\.now\(\);/);
  assert.match(tools, /this\.browserSession = browserSessionPreview\(window\.location\.search, value \|\| null\);\n\s+this\.browserSessionAt = this\.browserNow = Date\.now\(\);/);
  // Judged against the row, the arrival and the clock.
  assert.match(tools, /return installBrowserReading\(sharedBrowserRow\(\), \{ value: this\.browserContexts, at: this\.browserContextsAt \}, \{ upAt: this\.browserUpAt, openedAt: this\.browserOpenedAt, now: this\.browserNow \}\);/);
  assert.match(tools, /return installBrowserReading\(sharedBrowserRow\(\), \{ value: this\.browserSession, at: this\.browserSessionAt \}, \{ upAt: this\.browserUpAt, openedAt: this\.browserOpenedAt, now: this\.browserNow \}\);/);
  // Starting is said by SharedBrowserState, and hides what it hides while the row is coming.
  assert.match(tools, /<SharedBrowserState\b[^>]*:starting="browserStarting"\s*\/>/);
  assert.match(tools, /return installBrowserComing\(sharedBrowserRow\(\)\) \|\| this\.browserStarting;/);
  // The session's status and the one warning come only from a read since it came up; the contexts are not drawn.
  assert.match(tools, /return browserSessionLine\(\['up', 'down', 'none'\]\.includes\(this\.sessionReading\) \? this\.browserSession : null\);/);
  assert.match(tools, /browserBadge\(\) \{\n\s+if \(sharedBrowserRow\(\)\?\.status === 'failed'\) \{\n\s+return \{ label: 'Failed', tone: 'attention' \};\n\s+\}\n\s+if \(this\.browserComing\) \{\n\s+return \{ label: 'Starting', tone: 'muted' \};\n\s+\}\n\s+if \(this\.browserDown\) \{\n\s+return \{ label: 'Not answering'/);
  assert.match(tools, /<template v-if="browserDown">[\s\S]{0,80}<UiStatusLine\n\s+state="warn"\n\s+data-testid="tools-browser-down"\n\s+>\n\s+Your agents' browser is not answering\./);
  assert.match(tools, /browserFace\(\) \{\n\s+if \(this\.browserComing \|\| this\.browserDown\) \{\n\s+return null;\n\s+\}/, 'no Sign in or Open browser beside a browser that does not answer');
  assert.doesNotMatch(tools, /!browserContexts\.reachable|browserContextsShown/);
  // While it starts, read every few seconds, and stop once it answers or is down.
  assert.match(tools, /browserStarting\(on\) \{\n\s+clearInterval\(this\.browserTimer\);\n\s+this\.browserTimer = on \? setInterval\(\(\) => \{\n\s+this\.browserNow = Date\.now\(\);\n\s+nudge\(BROWSER_CONTEXTS_PATH\);\n\s+nudge\(BROWSER_SESSION_PATH\);\n\s+\}, INSTALL_BROWSER_ASK_EVERY_MS\) : null;/);
  assert.match(tools, /beforeUnmount\(\) \{\n(?:\s+this\.\w+\?\.\(\);\n)*\s+clearTimeout\(this\.masterTimer\);\n\s+clearInterval\(this\.browserTimer\);/);
  assert.match(read('components/setup/SharedBrowserState.vue'), /return installBrowserAccount\(this\.row, this\.now, \{ starting: this\.starting \}\);/);
});

test('R2: Settings (and setup, which draws the same section) reads the session again as the browser arrives', () => {
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(section, /browserPhase\(next, prev\) \{\n\s+if \(!installBrowserArrived\(prev, next\)\) \{\n\s+return;\n\s+\}\n\s+this\.now = Date\.now\(\);\n\s+if \(next === 'there'\) \{\n\s+this\.browserUpAt = this\.now;\n\s+\}\n\s+this\.readBrowserSession\(\);/);
  assert.match(section, /return installBrowserReading\(sharedBrowserRow\(\), \{ value: this\.browserSignin, at: this\.browserAskedAt \}, \{ upAt: this\.browserUpAt, openedAt: this\.openedAt, now: this\.now \}\);/);
  assert.match(section, /return !!this\.states && \['reading', 'starting', 'checking'\]\.includes\(this\.browserReading\);/);
  // load() stamps the read with when it was asked for, and a failed read is said as before, not as starting.
  assert.match(section, /const askedAt = Date\.now\(\);\n\s+const \[signin, vpn, ghAuth, ghSecret\] = await Promise\.all\(\[/);
  assert.match(section, /this\.browserSignin = signin \|\| \{\};\n\s+this\.browserAskedAt = askedAt;/);
  assert.match(section, /if \(this\.browserStarting && this\.now - this\.browserAskedAt >= INSTALL_BROWSER_ASK_EVERY_MS\) \{\n\s+this\.readBrowserSession\(\);/);
  // The setup page draws this section for its connections; its own browser line (the gate's ready card) is the row's
  // alone, and neither holds a read of the browser to go stale.
  assert.match(read('pages/Setup.vue'), /<ConnectionsSection bare \/>/);
  for (const page of ['pages/Setup.vue', 'components/setup/ClusterSetup.vue']) {
    assert.doesNotMatch(read(page), /BROWSER_SESSION_PATH|BROWSER_CONTEXTS_PATH|github\/signin/, page);
  }
});

test('R2: ?browser-preview=arriving downloads, then arrives with its pod just started, for a capture', () => {
  const origin = at('04:27:00');
  const before = previewArrivingRow('?browser-preview=arriving', origin + PREVIEW_ARRIVES_MS - 1, origin);
  const after = previewArrivingRow('?browser-preview=arriving', origin + PREVIEW_ARRIVES_MS, origin);

  assert.equal(installBrowserPhase(before), 'downloading');
  assert.equal(installBrowserPhase(after), 'there');
  assert.equal(after.runningSince, origin + PREVIEW_ARRIVES_MS);
  assert.equal(installBrowserReading(after, { value: NOT_ANSWERING, at: after.runningSince + 1 }, { upAt: after.runningSince, now: after.runningSince + 1 }), 'starting');
  assert.equal(previewArrivingRow('?browser-preview=downloading', origin, origin), null);
  assert.equal(previewArrivingRow('', origin, origin), null);
  assert.match(read('install-state.ts'), /function arrivingRow\(search: string\): InstallStep \| null \{\n\s+if \(!arrivingFrom\) \{\n\s+if \(!previewArrivingRow\(search, 0, 0\)\) \{\n\s+return null;/, 'its clock ticks only for that preview');
});

// ── R1 (for now): the README says what to do when Workbench is not there after Reload ─────────────────────────────────

const RELOAD_AGAIN = 'If **Workbench** is not in the side menu after the reload, wait a few seconds and reload the page again.';

test('R1: both READMEs say to wait and reload the page when Workbench is not in the side menu after Reload', () => {
  const readme = readRoot('README.md');
  const chart = releasePromoteReadme(readRoot('scripts/chart-readme.md'), { repo: 'octo-org/dev-extension' });

  assert.ok(readme.includes(`4. Click the **Reload** button at the top of the Extensions page (*Extensions changed - reload required*). ${ RELOAD_AGAIN }\n5. Open **Workbench**`));
  assert.ok(chart.includes(`4. Click **Reload** at the top of the Extensions page, then open **Workbench** in the side menu and click **Set up Workbench**. ${ RELOAD_AGAIN }\n`));
  for (const text of [readme, chart]) {
    assert.equal((text.match(/reload the page again/g) || []).length, 1);
    assert.deepEqual(releaseNotesForbiddenIn(RELOAD_AGAIN), []);
    assert.equal(/[^\x09\x0a\x20-\x7e]/.test(RELOAD_AGAIN), false);
  }
});
