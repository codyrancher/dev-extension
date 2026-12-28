// Lap 3b of the fresh-install loop (2026-12-03): Rancher v2.15.3 over an 8 Mbit/s link. node:24 took 11 minutes to
// download and the shared browser's 1.1 GB was cut off twice. One reading of "downloading" for setup's rows, the bell
// and Tools; setup finishing by itself once the aggregator's pod is Ready; no time left once a download is past its
// usual time; and a download cut off saying so, naming the right button. Each test names the problem it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  installDownloadOf, installPodPull, installPullInterrupted, installPullFailure, installPodFailure, installRowIsSlow, installRowRetrying,
  installRowMessage, installDownloadLine, installDownloadWords, installBrowserLine, installBrowserToolsLine, installBrowserComing, installCounter,
  installImageSize, INSTALL_PULL_SETTLE_MS,
} from '../install-messages.mjs';
import { installStepStuck, installPhaseNext, INSTALL_TYPICAL_MS } from '../install-phase.mjs';
import { inboxItems } from '../inbox-items.mjs';
import { previewSetupRows, previewBrowserRow, SETUP_PREVIEWS } from '../install-previews.mjs';
import { installCreates } from '../install-objects.mjs';
import { fnFrom } from './livedev-installers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const BROWSER_IMAGE = 'lscr.io/linuxserver/chromium@sha256:03e51eb010a4c3ff93ae0440c5b5d22ff5ae0a3c2898e292cf4d0bcd1ef9088e';
// containerd's words for lap 3b's reset, with documentation addresses.
const RESET = `failed to pull and unpack image "${ BROWSER_IMAGE }": failed to copy: read tcp 10.42.0.15:56474->203.0.113.9:443: read: connection reset by peer`;
const UNREACHABLE = 'failed to pull and unpack image "docker.io/library/node:24": failed to resolve reference "docker.io/library/node:24": failed to do request: Head "https://registry-1.docker.io/v2/library/node/manifests/24": dial tcp 203.0.113.7:443: i/o timeout';
const at = (hms) => Date.parse(`2026-12-03T${ hms }Z`);
const iso = (hms) => `2026-12-03T${ hms }Z`;

/** A pod waiting on its image, as the kubelet leaves it: ContainerCreating, or a stale ImagePullBackOff while it tries again. */
const waitingPod = (name, image, reason = 'ContainerCreating') => ({
  metadata: { name, labels: { app: name.replace(/-[a-z0-9]+$/, '') } },
  status:   { containerStatuses: [{ name: 'c', image, state: { waiting: { reason, message: reason === 'ImagePullBackOff' ? `Back-off pulling image "${ image }"` : '' } } }] },
});
const event = (pod, reason, message, first, last = first, count = 1) => ({
  involvedObject: { name: pod }, reason, message, firstTimestamp: iso(first), lastTimestamp: iso(last), count,
});

// ── P3, P4: what is downloading ─────────────────────────────────────────────────────────────────────────────────────

test('P3: a pod pulling its image is downloading, with what, how big and since when, until it is pulled', () => {
  const pod = waitingPod('dev-api-7d9', 'node:24');
  const pulling = event('dev-api-7d9', 'Pulling', 'Pulling image "node:24"', '06:04:12');
  const now = at('06:10:12');
  const download = installDownloadOf([pod], [pulling], now);

  assert.deepEqual(download, {
    image: 'node:24', size: '410 MB', since: at('06:04:12'), tries: 1, pulling: true, interrupted: '',
  });
  assert.equal(installDownloadLine(download, now), 'node:24 (410 MB) · 6 min so far');
  assert.equal(installDownloadWords(download), 'Downloading');
  // Pulled, or a container already running: nothing is downloading, whatever events are left.
  assert.equal(installDownloadOf([pod], [pulling, event('dev-api-7d9', 'Pulled', 'Successfully pulled image "node:24" in 11m17s', '06:15:27')], now), null);
  assert.equal(installDownloadOf([{ ...pod, status: { containerStatuses: [{ state: { running: {} } }] } }], [pulling], now), null);
  assert.equal(installDownloadOf([{ ...pod, metadata: { ...pod.metadata, deletionTimestamp: iso('06:05:00') } }], [pulling], now), null);
  // Another pod's events are not this row's.
  assert.equal(installDownloadOf([pod], [event('agent-1', 'Pulling', 'Pulling image "node:24"', '06:04:12')], now), null);
  assert.equal(installImageSize(BROWSER_IMAGE), '1.1 GB');
  assert.equal(installImageSize('busybox'), '');
});

test('P3: a downloading row is not slow past twice its usual time, says Downloading, and is not offered Retry; the clock restarts when it ends', () => {
  const now = at('06:10:12');
  const row = {
    id: 'devApi', status: 'running', startedAt: now - 6 * 60_000, typicalMs: INSTALL_TYPICAL_MS.devApi, optional: false, resourceLabel: 'deployment/dev-api',
  };
  const downloading = { ...row, downloading: installDownloadOf([waitingPod('dev-api-7d9', 'node:24')], [event('dev-api-7d9', 'Pulling', 'Pulling image "node:24"', '06:04:12')], now) };

  assert.equal(installRowIsSlow(row, now), true, 'the same row with nothing downloading is slow');
  assert.equal(installRowIsSlow(downloading, now), false);
  assert.equal(installRowRetrying(downloading), false);
  assert.equal(installRowMessage(downloading, now), null, 'nothing under it: no "taking longer", no Retry');
  assert.equal(installDownloadWords(downloading.downloading), 'Downloading');
  assert.equal(installCounter({
    done: 3, total: 8, downloading: 5,
  }), '3 of 8 ready · 5 downloading');
  // Setup's page: Retry setup is offered for a failed, slow or cut-off row, never one downloading; the counter says them.
  const setup = read('components/setup/ClusterSetup.vue');

  assert.match(setup, /return rows\.find\(\(r\) => r\.status === 'failed'\) \|\| rows\.find\(\(r\) => installRowIsSlow\(r, this\.now\)\) \|\| rows\.find\(\(r\) => installRowRetrying\(r\)\);/);
  assert.match(setup, /const downloading = this\.rows\.filter\(\(r\) => r\.status === 'running' && r\.downloading\?\.pulling\)\.length;/);
  assert.doesNotMatch(setup, /installRowSlow\(\{/, 'every slow check goes through the row, download and all');
  const rows = read('components/setup/SetupRows.vue');

  assert.match(rows, /const doing = installDownloadLine\(row\.downloading, this\.now\) \|\| row\.doing \|\| '';/);
  assert.match(rows, /if \(row\.status === 'running' && row\.downloading && !this\.removal && !this\.slow\(row\)\) \{\n\s+return installDownloadWords\(row\.downloading\);/);
  // The readiness reads: a download before any failure, and its usual time counted from the end of the download.
  const readiness = read('install-readiness.ts');
  const settle = readiness.slice(readiness.indexOf('function settleService('), readiness.indexOf('\n}\n', readiness.indexOf('function settleService(')));

  assert.ok(settle.indexOf('} else if (download) {') < settle.indexOf('} else if (failure) {'));
  assert.match(settle, /if \(downloaded && row\.status === 'running'\) \{\n\s+row\.startedAt = Date\.now\(\);/);
  assert.match(readiness, /const download = read\.state === 'ready' \? null : installDownloadOf\(pods, events\[ns\], Date\.now\(\)\);/);
});

test('P4: one reading everywhere: a downloading browser is not stuck, does not make the phase degraded, and the bell says nothing of it', () => {
  const now = at('06:27:55');
  const browser = {
    id: 'browser', label: 'Shared browser', status: 'running', optional: true, startedAt: at('06:04:15'), typicalMs: INSTALL_TYPICAL_MS.browser, reason: '', detail: '',
    downloading: installDownloadOf([waitingPod('github-browser-5f', BROWSER_IMAGE)], [event('github-browser-5f', 'Pulling', `Pulling image "${ BROWSER_IMAGE }"`, '06:04:16')], now),
  };
  const ready = ['cluster', 'rbac', 'extApi', 'devApi', 'uiAgg', 'apps', 'agent'].map((id) => ({ id, label: id, status: 'ready', startedAt: 0 }));
  const bell = (row) => inboxItems({
    install: {
      checked: true, phase: 'ready', devApiReachable: true, steps: [...ready, { ...row, stuck: installStepStuck(row, now) }], setupDoneAt: at('06:26:46'),
    },
    now,
  }).filter((i) => i.id === 'setup-browser');

  assert.equal(installStepStuck(browser, now), false);
  assert.equal(installStepStuck({ ...browser, downloading: null }, now), true, 'what the bell called "stuck at Shared browser"');
  assert.deepEqual(bell(browser), []);
  assert.equal(installPhaseNext({
    phase: 'ready', reachable: true, checked: true, steps: [...ready, browser], problems: {}, failingSince: 0,
  }, now).phase, 'ready');
  // Once the pull fails outright, the bell says it stopped there.
  const failed = { ...browser, status: 'failed', downloading: null, reason: 'dial tcp: lookup lscr.io: no such host' };

  assert.match(bell(failed)[0].title, /^Setting up Workbench stopped at Shared browser/);
  // Tools reads the same row: it says what downloads and for how long, and gives way to nothing else about the browser.
  assert.equal(installBrowserComing(browser), true);
  assert.equal(installBrowserToolsLine(browser, now), 'The shared browser is still downloading lscr.io/linuxserver/chromium (1.1 GB), 23 min so far. Workbench works without it.');
  assert.equal(installBrowserComing({ ...browser, status: 'ready' }), false);
  const tools = read('pages/Tools.vue');

  assert.match(tools, /browserBadge\(\) \{\n\s+if \(sharedBrowserRow\(\)\?\.status === 'failed'\) \{\n\s+return \{ label: 'Failed', tone: 'attention' \};\n\s+\}\n\s+if \(this\.browserComing\) \{\n\s+return \{ label: 'Starting', tone: 'muted' \};\n\s+\}\n\s+if \(this\.browserDown\) \{\n\s+return \{ label: 'Not answering'/, 'no "not answering" beside "still downloading"');
  assert.match(tools, /browserDown\(\) \{\n\s+return !this\.browserSaid && this\.contextsReading === 'down';/, 'down is never while the row is coming (lap5-fixes.test.mjs)');
  assert.match(tools, /browserFace\(\) \{\n\s+if \(this\.browserComing \|\| this\.browserDown\) \{\n\s+return null;\n\s+\}/, 'no sign-in for a browser not there yet');
  assert.match(tools, /<UiStatusLine\n\s+v-else-if="!browserComing && sessionLine\.text"/, 'nor its signed-out line');
  // Its line is installBrowserToolsLine's, through the account Settings reads too (lap 4's N1, lap4-fixes.test.mjs).
  assert.match(read('components/setup/SharedBrowserState.vue'), /return installBrowserAccount\(this\.row, this\.now, \{ starting: this\.starting \}\);/);
});

// ── P5: a download cut off ──────────────────────────────────────────────────────────────────────────────────────────

test('P5: a download reset partway is said as interrupted and being retried, with the shared browser\'s own button; a refused one keeps the registry advice', () => {
  const reset = installPullFailure(RESET, { image: BROWSER_IMAGE, container: 'github-browser' });

  assert.equal(reset.id, 'pull-interrupted');
  assert.equal(reset.what, 'The download of lscr.io/linuxserver/chromium, the image of the github-browser container (1.1 GB) was interrupted partway, and is being retried.');
  assert.match(reset.fix, /tries again by itself within five minutes\. Over a slow link a download this large can be cut off more than once\. Press Retry setup/);
  assert.doesNotMatch(`${ reset.what } ${ reset.fix }`, /Let this node reach|could not reach/);
  // What stays the registry's fault: a name that does not resolve, a refused or timed-out connection, a rate limit,
  // a missing image, and a reset before any layer was copied (a firewall's).
  assert.equal(installPullFailure(UNREACHABLE, { image: 'node:24' }).id, 'pull-unreachable');
  assert.equal(installPullFailure('failed to copy: httpReadSeeker: failed open: failed to do request: Get "https://pkg-containers.githubusercontent.com/x": dial tcp: lookup pkg-containers.githubusercontent.com: no such host', { image: BROWSER_IMAGE }).id, 'pull-unreachable');
  assert.equal(installPullFailure('failed to copy: httpReadSeeker: failed open: unexpected status code https://ghcr.io/v2/x/blobs/sha256:1: 429 Too Many Requests', { image: BROWSER_IMAGE }).id, 'pull-rate');
  assert.equal(installPullFailure('failed to resolve reference "docker.io/library/node:24": failed to do request: Head "https://registry-1.docker.io/v2/library/node/manifests/24": read tcp 10.42.0.15:1->203.0.113.7:443: read: connection reset by peer', { image: 'node:24' }).id, 'pull-unreachable');
  assert.equal(installPullInterrupted('failed to copy: unexpected EOF'), true);
  assert.equal(installPullInterrupted('failed to copy: read tcp 10.42.0.15:1->203.0.113.9:443: read: i/o timeout'), true);

  // On setup and on Tools, a row Retry setup does not cover names its own button, for a reset and for a refusal alike.
  const browser = {
    id: 'browser', status: 'running', optional: true, resourceLabel: 'deployment/github-browser', startedAt: 1, typicalMs: 90_000,
    downloading: {
      image: 'lscr.io/linuxserver/chromium', size: '1.1 GB', since: at('06:04:16'), tries: 1, pulling: false, interrupted: RESET,
    },
  };
  const message = installRowMessage(browser, at('06:40:30'));

  assert.equal(message.id, 'pull-interrupted');
  assert.match(message.fix, /Press Retry the shared browser to try again now\.$/);
  assert.doesNotMatch(message.fix, /Retry setup/);
  assert.equal(message.quote, RESET);
  const refused = installRowMessage({ ...browser, status: 'failed', downloading: null, failure: installPullFailure(UNREACHABLE, { image: BROWSER_IMAGE }) }, at('06:40:30'));

  assert.match(refused.fix, /Let this node reach them, then press Retry the shared browser\./);
  assert.match(installRowMessage({ ...browser, optional: false }, at('06:40:30')).fix, /Press Retry setup to try again now\.$/, 'a row setup waits on keeps Retry setup');
  assert.match(read('components/setup/SharedBrowserState.vue'), /return installRowMessage\(this\.row, this\.now\);/, 'Tools takes the fix from the same place');
});

test('P5: lap 3b\'s second try reads as downloading again, though the pod still says ImagePullBackOff; Retry hurries only a try that has not begun', () => {
  const pod = waitingPod('github-browser-5f', BROWSER_IMAGE, 'ImagePullBackOff');
  const name = 'github-browser-5f';
  const history = [
    event(name, 'Pulling', `Pulling image "${ BROWSER_IMAGE }"`, '06:04:16', '06:40:41', 2),
    event(name, 'Failed', `Failed to pull image "${ BROWSER_IMAGE }": ${ RESET }`, '06:40:27'),
    event(name, 'Failed', 'Error: ErrImagePull', '06:40:27'),
    event(name, 'BackOff', `Back-off pulling image "${ BROWSER_IMAGE }"`, '06:40:28', '06:40:39', 2),
    event(name, 'Failed', 'Error: ImagePullBackOff', '06:40:28', '06:40:39', 2),
  ];
  const again = installDownloadOf([pod], history, at('06:49:00'));

  assert.equal(installPodPull(name, history).kind, 'pulling');
  assert.equal(again.pulling, true);
  assert.equal(again.tries, 2);
  assert.equal(again.since, at('06:04:16'));
  assert.match(again.interrupted, /connection reset by peer/);
  assert.equal(installDownloadLine(again, at('06:49:00')), 'lscr.io/linuxserver/chromium (1.1 GB) · trying again; the last try was interrupted · 44 min so far');
  assert.equal(installDownloadWords(again), 'Downloading');
  // Between the reset and the next try: waiting out the back-off, still a download, and the one moment Retry helps.
  const backoff = installDownloadOf([pod], [event(name, 'Pulling', `Pulling image "${ BROWSER_IMAGE }"`, '06:04:16'), ...history.slice(1)], at('06:40:35'));

  assert.equal(backoff.pulling, false);
  assert.equal(backoff.since, at('06:04:16'));
  assert.equal(installDownloadWords(backoff), 'Download interrupted', 'not "Downloading" while nothing downloads');
  assert.equal(installDownloadLine(backoff, at('06:40:35')), 'lscr.io/linuxserver/chromium (1.1 GB) · 36 min so far');
  assert.equal(installRowRetrying({ status: 'running', downloading: backoff }), true);
  // Read from the pod's status and its events alone, as before, the reset is no longer "could not reach lscr.io".
  assert.equal(installPodFailure({ pods: [pod], events: history }, { service: 'The shared browser' }).id, 'pull-interrupted');
  // Retry deletes a pod waiting on its image only when the kubelet is not pulling for it, which would throw that try away.
  const readiness = read('install-readiness.ts');

  assert.match(readiness, /if \(waiting && installPodPull\(pod\?\.metadata\?\.name, events\)\?\.kind !== 'pulling'\) \{/);
  assert.match(readiness, /if \(!\(row\?\.status === 'failed' && \/\^pull-\/\.test\(row\.failure\?\.id \|\| ''\)\) && !installRowRetrying\(row\)\) \{/);
});

test('P5: a registry that cannot be reached stays a failure while the kubelet tries again, until a try has run a minute', () => {
  const pod = waitingPod('dev-api-7d9', 'node:24', 'ImagePullBackOff');
  const history = [
    event('dev-api-7d9', 'Pulling', 'Pulling image "node:24"', '06:04:12', '06:09:00', 4),
    event('dev-api-7d9', 'Failed', `Failed to pull image "node:24": ${ UNREACHABLE }`, '06:04:42', '06:08:30', 3),
  ];

  assert.equal(installDownloadOf([pod], history, at('06:09:20')), null, 'twenty seconds into a try: still "could not reach"');
  assert.equal(installPodFailure({ pods: [pod], events: history }, {}).id, 'pull-unreachable');
  assert.equal(installDownloadOf([pod], history, at('06:09:00') + INSTALL_PULL_SETTLE_MS).pulling, true, 'a try that has run a minute is getting somewhere');
  // A try that fails in the same second it began is not taken as one still going.
  const instant = [event('dev-api-7d9', 'Pulling', 'Pulling image "node:24"', '06:09:00'), event('dev-api-7d9', 'Failed', `Failed to pull image "node:24": ${ RESET }`, '06:09:00')];

  assert.equal(installPodPull('dev-api-7d9', instant).kind, 'failed');
});

// ── P2: the estimate ────────────────────────────────────────────────────────────────────────────────────────────────

test('P2: a time left for the shared browser only within its usual time; past it, how long it has been downloading', () => {
  const row = (minutes, downloading = null) => ({
    id: 'browser', status: 'running', optional: true, typicalMs: INSTALL_TYPICAL_MS.browser, firstStartedAt: at('06:04:15'), startedAt: at('06:04:15'), downloading: downloading && { ...downloading, since: at('06:04:15') },
    now: at('06:04:15') + minutes * 60_000,
  });
  const line = (r) => installBrowserLine(r, r.now);
  const pulling = {
    image: 'lscr.io/linuxserver/chromium', size: '1.1 GB', tries: 1, pulling: true, interrupted: '',
  };

  assert.equal(line(row(0.25, pulling)), 'Workbench is ready. The shared browser finishes downloading in the background (about 2 min).');
  // Lap 3b: 22 minutes in, where the old estimate said "about 1 min".
  assert.equal(line(row(22.5, pulling)), 'Workbench is ready. The shared browser is still downloading (22 min so far); Workbench works without it.');
  assert.doesNotMatch(line(row(1.6, pulling)), /about/, 'no estimate at all once past its usual time');
  assert.equal(line(row(36, { ...pulling, pulling: false, interrupted: RESET })), 'Workbench is ready. The shared browser\'s download was interrupted and is being retried; Workbench works without it.');
  assert.match(read('components/setup/ClusterSetup.vue'), /return installBrowserLine\(this\.browserRow, this\.now\);/);
  assert.doesNotMatch(read('components/setup/ClusterSetup.vue'), /browserMinutes/);
});

// ── P1: setup finishes by itself ────────────────────────────────────────────────────────────────────────────────────

/** api.ts's ensureUiAggregatorApiService and askUiAggregatorApiService with their state, cut out and run over a fake aggregator. */
async function aggregatorAsk({ channel = 'stable' } = {}) {
  const api = read('api-bootstrap.ts');
  const state = stripTypeScriptTypes(api.slice(api.indexOf('const UI_AGG_RETRY_S = ['), api.indexOf('let uiAggAsking = false;') + 'let uiAggAsking = false;'.length));
  const T = {
    serving: false, reads: 0, writes: [], timers: [], notes: [],
  };
  const source = [
    'const T = globalThis.__lap3;',
    `const CHANNEL = '${ channel }';`,
    'const OUR_VERSION = \'0.3.900\'; const DEV_SYSTEM_NAMESPACE = \'dev-system\'; const UI_AGG_NAME = \'ui-aggregator-api\'; const UI_AGG_SERVICE_PORT = 8443;',
    'const UI_AGG_STATE_PATH = \'/status\'; const UI_AGG_GROUP = \'ui.dev-extension.internal\'; const UI_AGG_APISERVICE = \'v1alpha1.ui.dev-extension.internal\';',
    'const setTimeout = (fn, ms) => { T.timers.push(ms); return T.timers.length; };',
    'const clearTimeout = () => {};',
    'async function installPinned() { return false; }',
    'function laterThan() { return false; } function pinnedHere() { return false; }',
    'function noteInstall(key, why) { T.notes.push(why); }',
    'async function devFetch() { T.reads++; await null; return T.serving ? { ready: true, caBundle: \'Q0E=\', release: \'0.3.900\' } : Promise.reject(new Error(\'no endpoints available\')); }',
    'async function ensureVersioned(type, ns, name, body) { T.writes.push(`${ type }/${ name }`); }',
    state,
    fnFrom(api, 'ensureUiAggregatorApiService'),
    fnFrom(api, 'askUiAggregatorApiService'),
    'T.fns = { ensureUiAggregatorApiService, askUiAggregatorApiService };',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lap3-agg-'));
  const file = path.join(dir, 'agg.mjs');

  fs.writeFileSync(file, source);
  globalThis.__lap3 = T;
  await import(pathToFileURL(file).href);
  fs.rmSync(dir, { recursive: true, force: true });

  return T;
}

test('P1: once the retries are over, the readiness reads\' ask makes the APIService as soon as the aggregator\'s pod serves', async() => {
  const T = await aggregatorAsk();
  const { ensureUiAggregatorApiService, askUiAggregatorApiService } = T.fns;
  const objects = { apiService: () => ({}) };

  // The page's install, and every retry of its schedule, while node:24 still downloads: nothing is written.
  for (let i = 0; i < 20; i++) {
    await ensureUiAggregatorApiService(objects, '/k8s/clusters/local');
  }
  assert.deepEqual(T.writes, []);
  assert.deepEqual(T.timers, [5, 5, 5, 5, 5, 5, 10, 20, 40, 80, 160].map((s) => s * 1000), 'the schedule is still bounded: about 5 min 40 s');
  assert.match(T.notes.at(-1), /waiting for ui-aggregator-api to serve .*no endpoints available/);
  // Eleven minutes in, its pod is Ready: the next read's ask writes it, with no Retry and no reload.
  T.serving = true;
  askUiAggregatorApiService();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(T.writes, ['apiregistration.k8s.io.apiservices/v1alpha1.ui.dev-extension.internal']);
  // Made: later asks read nothing and write nothing.
  const reads = T.reads;

  askUiAggregatorApiService();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(T.reads, reads);
  assert.equal(T.writes.length, 1);
});

test('P1: the ask is one at a time, writes nothing before this page\'s install asked, and nothing in a live tab', async() => {
  const T = await aggregatorAsk();
  const objects = { apiService: () => ({}) };

  T.serving = true;
  T.fns.askUiAggregatorApiService();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(T.reads, 0, 'nothing pending: the install pass never asked, or already made it');
  T.serving = false;
  await T.fns.ensureUiAggregatorApiService(objects, '/k8s/clusters/local');
  T.serving = true;
  const first = T.fns.ensureUiAggregatorApiService(objects, '/k8s/clusters/local');

  T.fns.askUiAggregatorApiService();
  await first;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(T.writes.length, 1, 'a retry and an ask at once write it once');

  const live = await aggregatorAsk({ channel: 'live' });

  await live.fns.ensureUiAggregatorApiService(objects, '/k8s/clusters/local');
  const reads = live.reads;

  live.serving = true;
  live.fns.askUiAggregatorApiService();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(live.reads, reads);
  assert.deepEqual(live.writes, []);
});

test('P1: the readiness reads ask whenever the pod is Ready and the APIService is not, and keep reading past fifteen minutes while setup runs or anything downloads', () => {
  const readiness = read('install-readiness.ts');
  const agg = readiness.slice(readiness.indexOf('if (step === \'uiAgg\' && read.state === \'ready\') {'), readiness.indexOf('settleService(step, name, read, failure, download);'));

  assert.match(agg, /if \(api && api\.state !== 'ready'\) \{[\s\S]*askUiAggregatorApiService\(\);\n\s+\}/);
  // An APIService made a moment ago is not "not answering" because its row started eleven minutes before.
  assert.match(agg, /const since = Math\.max\(row\.startedAt \|\| 0, Date\.parse\(apiService\?\.metadata\?\.creationTimestamp \|\| ''\) \|\| 0\);/);
  assert.match(readiness, /\} else if \(moving && keepReading\(\)\) \{\n\s+loop = setTimeout\(again, VERIFY_SLOW_EVERY_MS\);/);
  assert.match(readiness, /function keepReading\(\): boolean \{\n\s+return \(!!installState\.setupStartedAt && !installState\.setupDoneAt\) \|\| installState\.steps\.some\(\(s\) => !!s\.downloading\);/);
  assert.match(read('api-bootstrap.ts'), /export function askUiAggregatorApiService\(\): void \{\n\s+if \(CHANNEL === 'live' \|\| !uiAggPending\) \{\n\s+return;/);
});

// ── What setup creates, and the previews that draw all of this ──────────────────────────────────────────────────────

test('P3: What setup creates names node:24 and its size beside the browser\'s', () => {
  const creates = installCreates();

  assert.match(creates.find((c) => c.id === 'services').text, /node:24, a 410 MB download\./);
  assert.match(creates.find((c) => c.id === 'browser').text, /A 1\.1 GB download\./);
});

test('the previews draw the slow link: rows downloading past their usual time, a browser cut off, and the ready card 22 minutes in', () => {
  const now = at('06:10:12');

  for (const id of ['progress-downloading', 'progress-browser-interrupted', 'ready-browser-long', 'ready-browser-again', 'ready-browser-interrupted']) {
    assert.ok(SETUP_PREVIEWS.includes(id), id);
  }
  const rows = previewSetupRows('downloading', now);

  assert.equal(rows.filter((r) => r.downloading).length, 5);
  assert.equal(rows.filter((r) => installRowIsSlow(r, now)).length, 0, 'six minutes in, none is slow');
  assert.equal(installRowRetrying(previewSetupRows('browser-interrupted', now).find((r) => r.id === 'browser')), true);
  assert.match(installBrowserLine(previewSetupRows('ready-browser-long', now).find((r) => r.id === 'browser'), now), /still downloading \(22 min so far\)/);
  assert.equal(previewBrowserRow('?browser-preview=downloading', now).downloading.pulling, true);
  assert.equal(previewBrowserRow('?browser-preview=interrupted', now).downloading.pulling, false);
  assert.match(installRowMessage(previewBrowserRow('?browser-preview=failed', now), now).what, /could not reach lscr\.io/);
  assert.equal(previewBrowserRow('?browser-preview=signed-out', now), null);
});
