// Live dev Phase 5c (agents/docs/live-dev/plan.md §8 and §9, "Phase 5c, as built"): the install hand-off, the runner's checks
// after it, and the pin rollback.
//
//   1. The hand-off's rules (release-install.mjs): install-local.sh's body and loop, the record in dev-release, who
//      claims, a quiet claim taken over, the pin cleared by the next release installed, what every tab is told.
//   2. The page's hand-off, run: release-install.ts over a fake Steve with resourceVersions. One tab claims, refreshes
//      the ClusterRepo, asks for the upgrade with install-local.sh's body, reads the UIPlugin until it reports the
//      version and records `installed`; of two tabs at once exactly one upgrades and the other writes nothing more; a
//      fresh claim is left alone and a quiet one taken over; six refusals are `failed`; a UIPlugin already past it is
//      `skipped`; a rollback keeps the pin; the first page of the release says it loaded; a live build does nothing;
//      the owner's Clear.
//   3. The pinned tab (plan §9, 5a's gap): over a later release's cluster, a tab whose release the pin names writes what
//      it would write over an older one's; a later stamp over its own keys is put right without a roll; the version
//      order is untouched without a pin.
//   4. The runner after the install (release-verify.mjs): the four checks, the rollback's target, every step from
//      `ready` to `verified` or `rolled-back`, dev-api restoring its own source, the Ship check's email, the charts
//      author's pairing, and the next release waiting for one to settle.
//   5. The same, run from server.mjs over a fake cluster: the look after the install, the pin written and cleared, the
//      restore, and Ship's refusal.
//   6. The Live tab's Ship view and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  RELEASE_INSTALL_KEY, RELEASE_INSTALL_ATTEMPTS, RELEASE_INSTALL_REFRESH_WAIT_MS, RELEASE_INSTALL_POLL_MS, RELEASE_INSTALL_POLLS, RELEASE_INSTALL_PAUSE_MS,
  RELEASE_INSTALL_STALE_MS, releaseInstallUpgradeBody, releaseInstallOf, releaseInstallWanted, releaseInstallDecide, releaseInstallClaim, releaseInstallData,
  releaseInstallLoadDue, releaseInstallNews,
} from '../release-install.mjs';
import { releasePinHere, releasePinOf, releasePinLine } from '../release-pin.mjs';
import {
  RELEASE_VERIFY_MS, RELEASE_VERIFY_SETTLING, RELEASE_VERIFY_AGGREGATOR, releaseVerifyChecks, releaseVerifyRollbackTo, releaseVerifyNext, releaseVerifyRestore,
  releaseVerifyGitEmail, releaseVerifyShipRefusal, releaseVerifyOwnerRefusal, RELEASE_VERIFY_OWNER_KEYS, releaseVerifyTarget,
} from '../dev-api/release-verify.mjs';
import * as runner from '../dev-api/release-runner.mjs';
import { releaseCopyKeep, releaseCopyList, RELEASE_COPY_SERVICES, RELEASE_COPY_LABEL } from '../dev-api/release-copies.mjs';
import { liveReleaseView } from '../live-release.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR } from './after-p5b-share.mjs';
import { UI_AGG_NAME, UI_AGG_SERVICE_PORT, UI_AGG_STATE_PATH, UI_AGG_APISERVICE } from '../ui-aggregator-api/names.mjs';
import { SITES } from './page-write-sites.mjs';
import {
  variantFile, load, stampedBy, OURS, K, VL,
} from './livedev-installers.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED, LIVEDEV_P5B_DEV_API } from './livedev-p5c-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p5c-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const freshDir = (name = 'd') => {
  const dir = path.join(scratch, `${ name }-${ ++dirs }`);

  fs.mkdirSync(dir, { recursive: true });

  return dir;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const clone = (o) => JSON.parse(JSON.stringify(o));
const scriptOf = (vue) => /<script>\n([\s\S]*?)<\/script>/.exec(vue)[1];
const fail = (status, message = `HTTP ${ status }`) => Object.assign(new Error(message), { status });
const iso = (ms) => new Date(ms).toISOString();

function built(stubs, code, expression) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ expression };`)(...names.map((n) => stubs[n]));
}

function gitShow(rev, file) {
  try {
    return execFileSync('git', ['-c', 'safe.directory=*', '-C', ROOT, 'show', `${ rev }:${ file }`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

// ── 1. The hand-off's rules ─────────────────────────────────────────────────────────────────────────

test('the upgrade is install-local.sh\'s: its body byte for byte, its loop\'s numbers, its repository, chart and namespace', () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'install-local.sh'), 'utf8');
  const body = /-d "(\{\\"charts\\".*\})"\)$/m.exec(script)[1].replace(/\\"/g, '"');

  assert.equal(releaseInstallUpgradeBody('0.3.900'), body.replace('$V', '0.3.900'), 'the same bytes the workstation sends');
  assert.match(script, /\/v1\/catalog\.cattle\.io\.clusterrepos\/dev-extension\?action=upgrade"/);
  assert.match(script, /for attempt in 1 2 3 4 5 6; do/);
  assert.equal(RELEASE_INSTALL_ATTEMPTS, 6);
  assert.match(script, /forceUpdate[^\n]*\n\s+\|\| \{[^\n]*\n\s+sleep 8\n/);
  assert.equal(RELEASE_INSTALL_REFRESH_WAIT_MS, 8_000);
  assert.match(script, /for j in \$\(seq 1 30\); do[\s\S]*?sleep 10\n\s+done/);
  assert.equal(RELEASE_INSTALL_POLLS, 30);
  assert.equal(RELEASE_INSTALL_POLL_MS, 10_000);
  assert.match(script, /fi\n {2}sleep 10\ndone/);
  assert.equal(RELEASE_INSTALL_PAUSE_MS, 10_000);
  // The page's roads are the ones install-local.sh takes, on Rancher's own origin, as the person.
  const ts = read('release-install.ts');

  assert.match(ts, /const UPGRADE = `\/v1\/catalog\.cattle\.io\.clusterrepos\/\$\{ RELEASE_INSTALL_REPO \}\?action=upgrade`;/);
  assert.match(ts, /const REPO = `\$\{ clusterBase\('local'\) \}\/v1\/catalog\.cattle\.io\.clusterrepos\/\$\{ RELEASE_INSTALL_REPO \}`;/);
  assert.match(ts, /const PLUGIN = `\$\{ clusterBase\('local'\) \}\/v1\/catalog\.cattle\.io\.uiplugins\/\$\{ RELEASE_INSTALL_NAMESPACE \}\/\$\{ RELEASE_INSTALL_CHART \}`;/);
  assert.match(ts, /spec: \{ forceUpdate: new Date\(\)\.toISOString\(\)\.replace\(/, 'forceUpdate a time, as `date -u +%Y-%m-%dT%H:%M:%SZ`');
});

test('the record in dev-release: read only when it is one; anything else is no claim', () => {
  const record = {
    version: '0.3.900', purpose: 'release', state: 'installing', by: 'a', from: '0.3.899', startedAt: 'x', at: 'y', attempt: 2, loadedAt: '', loadedBy: '', why: '', took: '',
  };

  assert.deepEqual(releaseInstallOf({ data: { [RELEASE_INSTALL_KEY]: JSON.stringify(record) } }), record);
  for (const bad of [null, {}, { data: {} }, { data: { install: 'not json' } }, { data: { install: JSON.stringify({ ...record, version: 'v1' }) } },
    { data: { install: JSON.stringify({ ...record, purpose: 'other' }) } }, { data: { install: JSON.stringify({ ...record, state: 'thinking' }) } }]) {
    assert.equal(releaseInstallOf(bad), null, JSON.stringify(bad));
  }
  assert.equal(releaseInstallOf({ data: { install: JSON.stringify({ ...record, from: 'nope', why: 'w'.repeat(900) }) } }).from, '');
  assert.equal(releaseInstallOf({ data: { install: JSON.stringify({ ...record, why: 'w'.repeat(900) }) } }).why.length, 400);
});

test('what /live asks of an admin page: a ready release, or the rollback to the pin until its upgrade is recorded; nothing else', () => {
  assert.deepEqual(releaseInstallWanted({ state: 'ready', version: '0.3.900' }), { version: '0.3.900', purpose: 'release' });
  assert.deepEqual(releaseInstallWanted({ state: 'installing', version: '0.3.900' }), { version: '0.3.900', purpose: 'release' }, 'a claim that may have gone quiet');
  for (const state of ['idle', 'queued', 'waiting', 'building', 'published', 'failed', 'skipped', 'dropped', 'verifying', 'verified', 'rolled-back', 'unverified', 'install-failed', 'rollback-failed', 'superseded']) {
    assert.equal(releaseInstallWanted({ state, version: '0.3.900', rollback: { to: '0.3.899' } }), null, state);
  }
  const back = { state: 'rolling-back', version: '0.3.900', rollback: { to: '0.3.899', reason: 'r' } };

  assert.deepEqual(releaseInstallWanted(back), { version: '0.3.899', purpose: 'rollback' });
  assert.deepEqual(releaseInstallWanted({ ...back, install: { purpose: 'rollback', version: '0.3.899', state: 'installing' } }), { version: '0.3.899', purpose: 'rollback' });
  assert.equal(releaseInstallWanted({ ...back, install: { purpose: 'rollback', version: '0.3.899', state: 'installed' } }), null, 'recorded: nothing more');
  assert.equal(releaseInstallWanted({ ...back, install: { purpose: 'rollback', version: '0.3.899', state: 'failed' } }), null);
  assert.equal(releaseInstallWanted({ state: 'ready', version: 'nope' }), null);
  assert.equal(releaseInstallWanted(null), null);
});

test('the claim: taken when nobody has it, left while another tab keeps it fresh, taken over once it is quiet; done and failed are final', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const wanted = { version: '0.3.900', purpose: 'release' };
  const record = (more) => ({
    version: '0.3.900', purpose: 'release', state: 'installing', by: 'tab-a', at: iso(now - 10_000), ...more,
  });

  assert.equal(releaseInstallDecide({ record: null, wanted, now }).act, 'claim');
  assert.equal(releaseInstallDecide({ record: record({ version: '0.3.899' }), wanted, now }).act, 'claim', 'another release\'s record is replaced');
  assert.equal(releaseInstallDecide({ record: record({ purpose: 'rollback' }), wanted, now }).act, 'claim');
  const held = releaseInstallDecide({ record: record(), wanted, now });

  assert.equal(held.act, 'held');
  assert.equal(held.until, now - 10_000 + RELEASE_INSTALL_STALE_MS);
  const quiet = releaseInstallDecide({ record: record({ at: iso(now - RELEASE_INSTALL_STALE_MS - 1) }), wanted, now });

  assert.equal(quiet.act, 'claim');
  assert.equal(quiet.took, 'tab-a');
  assert.match(quiet.why, /went quiet 180 s ago: its page closed mid-install/);
  assert.equal(releaseInstallDecide({ record: record({ state: 'installed' }), wanted, now }).act, 'done');
  assert.equal(releaseInstallDecide({ record: record({ state: 'skipped' }), wanted, now }).act, 'done');
  assert.equal(releaseInstallDecide({ record: record({ state: 'failed', why: 'no' }), wanted, now }).act, 'failed');
  assert.equal(releaseInstallDecide({ record: null, wanted: null, now }).act, 'none');
  assert.deepEqual(releaseInstallClaim({
    wanted, tab: 'tab-b', from: '0.3.899', now, took: 'tab-a',
  }), {
    version: '0.3.900', purpose: 'release', state: 'installing', by: 'tab-b', from: '0.3.899', startedAt: iso(now), at: iso(now), attempt: 0, loadedAt: '', loadedBy: '', why: '', took: 'tab-a',
  });
});

test('the record written beside the pin: a release installed later than the pin clears it in the same write; a rollback never', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const installed = {
    version: '0.3.902', purpose: 'release', state: 'installed', by: 'a',
  };
  const data = { pin: '0.3.900', reason: 'checks', at: 'then' };

  assert.deepEqual(releaseInstallData(data, installed, now), {
    pin: '', reason: 'cleared: 0.3.902 was installed after the pin to 0.3.900', at: iso(now), install: JSON.stringify(installed),
  });
  assert.equal(releaseInstallData(data, { ...installed, state: 'installing' }, now).pin, '0.3.900', 'only once it is installed');
  assert.equal(releaseInstallData(data, { ...installed, version: '0.3.899' }, now).pin, '0.3.900', 'not by an earlier release');
  assert.equal(releaseInstallData(data, { ...installed, version: '0.3.900', purpose: 'rollback' }, now).pin, '0.3.900', 'the rollback to it keeps it');
  assert.deepEqual(releaseInstallData(null, installed, now), { install: JSON.stringify(installed) });
});

test('the first page of the release just installed says so; every admin tab is told once what happened, and not about its own release', () => {
  const verifying = {
    state: 'verifying', version: '0.3.900', install: { purpose: 'release', version: '0.3.900', state: 'installed', loadedAt: '' },
  };

  assert.equal(releaseInstallLoadDue(verifying, '0.3.900'), true);
  assert.equal(releaseInstallLoadDue(verifying, '0.3.899'), false, 'a tab of another release');
  assert.equal(releaseInstallLoadDue({ ...verifying, install: { ...verifying.install, loadedAt: 'x' } }, '0.3.900'), false, 'said already');
  assert.equal(releaseInstallLoadDue({ ...verifying, state: 'ready' }, '0.3.900'), false);
  const back = {
    state: 'rolling-back', version: '0.3.900', rollback: { to: '0.3.899', reason: 'labels' }, install: { purpose: 'rollback', version: '0.3.899', state: 'installed', loadedAt: '' },
  };

  assert.equal(releaseInstallLoadDue(back, '0.3.899'), true);
  assert.equal(releaseInstallLoadDue(back, '0.3.900'), false);
  assert.deepEqual(releaseInstallNews(verifying, '0.3.899'), {
    key: 'installed 0.3.900', kind: 'success', title: '0.3.900 installed', message: '0.3.900 is installed: reload this page to run it.',
  });
  assert.equal(releaseInstallNews(verifying, '0.3.900'), null, 'a tab already on it');
  assert.equal(releaseInstallNews({ ...verifying, install: { ...verifying.install, state: 'installing' } }, '0.3.899'), null);
  assert.equal(releaseInstallNews({ ...back, install: { purpose: 'rollback', version: '0.3.899', state: 'installing' } }, '0.3.900').title, '0.3.900 failed its checks');
  assert.equal(releaseInstallNews(back, '0.3.900').title, 'Rolled back to 0.3.899');
  assert.equal(releaseInstallNews(back, '0.3.899'), null);
  assert.equal(releaseInstallNews({ state: 'ready', version: '0.3.900' }, '0.3.899'), null);
});

// ── 2. The page's hand-off, run ─────────────────────────────────────────────────────────────────────

const RECORD = `${ K }/v1/configmaps/dev-system/dev-release`;
const REPO = `${ K }/v1/catalog.cattle.io.clusterrepos/dev-extension`;
const PLUGIN = `${ K }/v1/catalog.cattle.io.uiplugins/cattle-ui-plugin-system/dev-extension`;
const UPGRADE = '/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade';
const MIGRATIONS = '/dev-api/system/migrations';

/** The chart repository's index as Rancher answers `?link=index`: every release a test names, each needing nothing. */
const INDEX = { entries: { 'dev-extension': Array.from({ length: 200 }, (_, i) => ({ version: `0.3.${ 800 + i }`, annotations: {} })) } };

/**
 * Steve as the hand-off sees it: dev-release with resourceVersions, the ClusterRepo and its index, the catalog's action
 * and the UIPlugin; and dev-api's GET /system/migrations (`migrations`, or none: a 404), which multi-user's hold reads,
 * and its GET /system/agent-pods (`agentPods`, or none: a 404) with the Deployments' scale, which a rollback stops (P3.12).
 */
function fakeSteve({
  data = null, plugin = '0.3.899', answers = [], flipAfter = 1, index = INDEX, migrations = null, agentPods = null,
} = {}) {
  const s = {
    cm: data ? { id: 'dev-system/dev-release', metadata: { namespace: 'dev-system', name: 'dev-release', resourceVersion: '10' }, data: clone(data) } : null, rv: 10, log: [], plugin, answers: [...answers], pending: '', flip: 0, growls: [], index, migrations, agentPods,
  };

  s.fetch = async(tab, url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();

    s.log.push({
      tab, method, url, body: init.body || '',
    });
    await settle();
    if (url === RECORD && method === 'GET') {
      if (!s.cm) {
        throw fail(404);
      }

      return clone(s.cm);
    }
    if (url === RECORD && method === 'PUT') {
      const body = JSON.parse(init.body);

      if (!s.cm || body.metadata.resourceVersion !== s.cm.metadata.resourceVersion) {
        throw fail(409, 'the object has been modified');
      }
      s.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++s.rv) } };

      return clone(s.cm);
    }
    if (url === `${ K }/v1/configmaps` && method === 'POST') {
      if (s.cm) {
        throw fail(409, 'already exists');
      }
      const body = JSON.parse(init.body);

      s.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++s.rv) } };

      return clone(s.cm);
    }
    if (url === REPO && method === 'PATCH') {
      return {};
    }
    if (url === `${ REPO }?link=index` && method === 'GET') {
      return clone(s.index);
    }
    if (url === MIGRATIONS && method === 'GET') {
      if (!s.migrations) {
        throw fail(404);
      }

      return { migrations: clone(s.migrations) };
    }
    if (url === '/dev-api/system/agent-pods' && method === 'GET') {
      if (!s.agentPods) {
        throw fail(404);
      }

      return clone(s.agentPods);
    }
    if (/^\/k8s\/clusters\/local\/apis\/apps\/v1\/namespaces\/[^/]+\/deployments\/[^/]+\/scale$/.test(url) && method === 'PATCH') {
      return {};
    }
    if (url === UPGRADE && method === 'POST') {
      const answer = s.answers.length ? s.answers.shift() : 201;

      if (answer !== 201) {
        throw fail(answer, 'the catalog said no');
      }
      s.pending = JSON.parse(init.body).charts[0].version;
      s.flip = flipAfter;

      return {};
    }
    if (url === PLUGIN && method === 'GET') {
      if (s.pending && s.flip-- <= 0) {
        s.plugin = s.pending;
        s.pending = '';
      }

      return { spec: { plugin: { version: s.plugin } } };
    }
    throw fail(404);
  };
  s.record = () => releaseInstallOf(s.cm);
  s.writes = (tab) => s.log.filter((r) => r.method !== 'GET' && (!tab || r.tab === tab));

  return s;
}

let tabs = 0;

/**
 * release-install.ts as a tab of release `version` runs it, built for `channel`, over `steve`: its imports the page's own
 * plain modules where they are plain, stand-ins for Steve, the growl and the probe. Timers of ten seconds or less (the
 * loop's sleeps) run at once; longer ones (a look again once a claim could be stale) are kept, not run.
 */
async function tabOf(steve, { version = '0.3.899', channel = 'stable' } = {}) {
  const dir = freshDir('tab');
  const name = `tab-${ ++tabs }`;
  const later = [];

  for (const file of ['release-install.mjs', 'release-pin.mjs', 'dev-log.mjs', 'finish-update.mjs', 'go-back-agents.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
  }
  globalThis.__p5c = globalThis.__p5c || {};
  globalThis.__p5c[name] = { steve, later, probe: null };
  const me = `globalThis.__p5c[${ JSON.stringify(name) }]`;

  fs.writeFileSync(path.join(dir, 'channel.mjs'), `export const CHANNEL = ${ JSON.stringify(channel) };`);
  fs.writeFileSync(path.join(dir, 'api.mjs'), `export const OUR_VERSION = ${ JSON.stringify(version) }; export const DEV_API = '/dev-api'; export function clusterBase(c) { return '/k8s/clusters/' + c; } export function devFetch(url, init) { return ${ me }.steve.fetch(${ JSON.stringify(name) }, url, init); }`);
  fs.writeFileSync(path.join(dir, 'dashboard.mjs'), `export function dashboardStore() { return { dispatch(type, news) { ${ me }.steve.growls.push([${ JSON.stringify(name) }, type, news.title]); return Promise.resolve(); } }; }`);
  fs.writeFileSync(path.join(dir, 'calls.mjs'), `export function setReleaseInstallProbe(p) { ${ me }.probe = p; }`);
  const code = [
    `const setTimeout = (fn, ms) => { if (ms <= 10000) { return globalThis.setTimeout(fn, 0); } ${ me }.later.push(ms); return 0; };`,
    'const clearTimeout = (t) => globalThis.clearTimeout(t);',
    stripTypeScriptTypes(read('release-install.ts'))
      .replace('from \'./channel\';', 'from \'./channel.mjs\';').replace('from \'./api\';', 'from \'./api.mjs\';').replace('from \'./dashboard-app\';', 'from \'./dashboard.mjs\';')
      .replace('from \'./page-calls\';', 'from \'./calls.mjs\';'),
  ].join('\n');

  fs.writeFileSync(path.join(dir, 'release-install.mjs.ts.mjs'), code);
  const mod = await import(pathToFileURL(path.join(dir, 'release-install.mjs.ts.mjs')).href);
  const held = globalThis.__p5c[name];

  // What the tab tells the person: since the notifications work it goes to the inbox (onReleaseNews), not a growl.
  mod.onReleaseNews((news) => steve.growls.push([name, `growl/${ news.kind || 'info' }`, news.title]));

  return {
    name,
    mod,
    later,
    probe: () => held.probe(),
    /** Hand it a /live release and wait until its hand-off has ended. */
    async hear(release) {
      mod.releaseHandOff(release);
      for (let i = 0; i < 4000 && held.probe().running; i++) {
        await settle();
      }
      for (let i = 0; i < 20; i++) {
        await settle();
      }
    },
  };
}

test('one admin tab installs a ready release as the person: the claim, the refresh, install-local\'s upgrade, the UIPlugin, then `installed`', async() => {
  const steve = fakeSteve({ plugin: '0.3.899', flipAfter: 2 });
  const tab = await tabOf(steve);

  await tab.hear({ state: 'ready', version: '0.3.900' });
  const writes = steve.writes().map((r) => `${ r.method } ${ r.url }`);

  assert.deepEqual(writes, [
    `POST ${ K }/v1/configmaps`, // the claim, with no dev-release yet: a create, which a second tab's would meet as 409
    `PUT ${ RECORD }`, // attempt 1, said in the claim
    `PATCH ${ REPO }`,
    `POST ${ UPGRADE }`,
    `PUT ${ RECORD }`, // installed
  ]);
  const claim = JSON.parse(JSON.parse(steve.writes()[0].body).data.install);

  assert.equal(claim.by, tab.mod.RELEASE_INSTALL_TAB);
  assert.equal(claim.from, '0.3.899');
  assert.equal(claim.state, 'installing');
  assert.equal(steve.writes()[3].body, releaseInstallUpgradeBody('0.3.900'), 'install-local.sh\'s body');
  assert.deepEqual(JSON.parse(steve.writes()[2].body).spec.forceUpdate.length, 20, 'a time to the second, as install-local.sh writes it');
  const record = steve.record();

  assert.equal(record.state, 'installed');
  assert.equal(record.version, '0.3.900');
  assert.equal(record.purpose, 'release');
  assert.equal(record.attempt, 1);
  assert.equal(steve.plugin, '0.3.900');
  // The UIPlugin read until it reported the version: three reads, the first before the upgrade (is it there already?).
  assert.equal(steve.log.filter((r) => r.url === PLUGIN).length, 4);
  assert.deepEqual(steve.growls, [[tab.name, 'growl/success', '0.3.900 installed']]);
  assert.deepEqual(tab.probe().steps.map((s) => s.what), ['claimed', 'upgrade attempt 1', 'installed', 'recorded installed']);
  // Handed the same release again (/live pushes it once more): nothing.
  await tab.hear({ state: 'installing', version: '0.3.900' });
  assert.equal(steve.writes().length, 5);
});

test('two admin tabs at once: exactly one claims and upgrades; the other is told 409 and writes nothing more', async() => {
  for (const data of [null, { pin: '' }]) {
    const steve = fakeSteve({ data, plugin: '0.3.899' });
    const a = await tabOf(steve);
    const b = await tabOf(steve);

    a.mod.releaseHandOff({ state: 'ready', version: '0.3.900' });
    b.mod.releaseHandOff({ state: 'ready', version: '0.3.900' });
    await Promise.all([a.hear({ state: 'ready', version: '0.3.900' }), b.hear({ state: 'ready', version: '0.3.900' })]);
    const upgrades = steve.log.filter((r) => r.url === UPGRADE);
    const refreshes = steve.log.filter((r) => r.url === REPO);

    assert.equal(upgrades.length, 1, `one upgrade (${ data ? 'dev-release there' : 'none yet' })`);
    assert.equal(refreshes.length, 1);
    const winner = upgrades[0].tab;
    const loser = winner === a.name ? b : a;

    assert.equal(steve.record().state, 'installed');
    assert.equal(steve.record().by, (winner === a.name ? a : b).mod.RELEASE_INSTALL_TAB);
    assert.equal(steve.writes(loser.name).length, 1, 'the loser\'s one write is its claim, refused');
    assert.deepEqual(loser.probe().steps.map((s) => s.what), ['lost']);
    assert.ok(loser.later.length >= 1, 'it looks again only once the winner\'s claim could have gone quiet');
  }
});

test('a fresh claim of another tab is left alone; one quiet for three minutes (its tab closed) is taken over and finished', async() => {
  const old = Date.now() - RELEASE_INSTALL_STALE_MS - 5_000;
  const claimed = (at) => ({
    install: JSON.stringify({
      version: '0.3.900', purpose: 'release', state: 'installing', by: 'gone-tab', from: '0.3.899', startedAt: iso(old), at: iso(at), attempt: 2,
    }),
  });
  const fresh = fakeSteve({ data: claimed(Date.now() - 5_000) });
  const tab = await tabOf(fresh);

  await tab.hear({ state: 'installing', version: '0.3.900' });
  assert.deepEqual(fresh.writes(), [], 'held: nothing written');
  assert.deepEqual(tab.probe().steps.map((s) => s.what), ['held']);
  assert.ok(tab.later.some((ms) => ms > RELEASE_INSTALL_STALE_MS - 10_000), 'it looks again when the claim would be stale');
  const quiet = fakeSteve({ data: claimed(old) });
  const next = await tabOf(quiet);

  await next.hear({ state: 'installing', version: '0.3.900' });
  assert.equal(quiet.log.filter((r) => r.url === UPGRADE).length, 1);
  assert.equal(quiet.record().state, 'installed');
  assert.equal(quiet.record().by, next.mod.RELEASE_INSTALL_TAB);
  assert.equal(quiet.record().took, 'gone-tab');
  assert.match(next.probe().steps[0].detail, /taken over from gone-tab/);
});

test('six upgrades refused is `failed`, said with install-local.sh; a UIPlugin already past the release is `skipped`; one already on it is `installed`', async() => {
  const refused = fakeSteve({ answers: [500, 500, 500, 500, 500, 500] });
  const tab = await tabOf(refused);

  await tab.hear({ state: 'ready', version: '0.3.900' });
  assert.equal(refused.log.filter((r) => r.url === UPGRADE).length, 6);
  assert.equal(refused.log.filter((r) => r.url === REPO).length, 6);
  assert.equal(refused.record().state, 'failed');
  assert.equal(refused.record().why, 'the UIPlugin did not report 0.3.900 after 6 upgrades');
  assert.deepEqual(refused.growls.map((g) => g[2]), ['0.3.900 was not installed']);
  // Not tried again by this tab, nor by the next page that hears it: a failed install is said, not looped.
  await tab.hear({ state: 'installing', version: '0.3.900' });
  const another = await tabOf(refused);

  await another.hear({ state: 'installing', version: '0.3.900' });
  assert.equal(refused.log.filter((r) => r.url === UPGRADE).length, 6);
  assert.deepEqual(another.probe().steps.map((s) => s.what), ['failed']);

  const past = fakeSteve({ plugin: '0.3.901' });
  const pastTab = await tabOf(past);

  await pastTab.hear({ state: 'ready', version: '0.3.900' });
  assert.equal(past.log.filter((r) => r.url === UPGRADE || r.url === REPO).length, 0, 'never downgraded');
  assert.equal(past.record().state, 'skipped');
  assert.match(past.record().why, /the UIPlugin runs 0\.3\.901, later than 0\.3\.900/);

  const there = fakeSteve({ plugin: '0.3.900' });
  const thereTab = await tabOf(there);

  await thereTab.hear({ state: 'ready', version: '0.3.900' });
  assert.equal(there.log.filter((r) => r.url === UPGRADE).length, 0);
  assert.equal(there.record().state, 'installed', 'installed by hand already: the record says so');
});

test('the rollback: the release the pin names, upgraded back to as the person; the pin stays; a release installed later than a pin clears it', async() => {
  // The agents phase 3 started that 0.3.899 does not know: Cam's runs and is stopped first; the adopted pod, Dana's
  // (already stopped) and Eli's (started by 0.3.899 itself) are left alone (P3.12).
  const agentPods = [
    { owner: 'Alex', userId: 'u-a', pod: 'dev-agents/agent', state: 'running', running: 1, runs: 0, adopted: true, version: '0.3.900' },
    { owner: 'Cam', userId: 'u-c', pod: 'dev-u-u-c/agent', state: 'running', running: 2, runs: 1, adopted: false, version: '0.3.900' },
    { owner: 'Dana', userId: 'u-d', pod: 'dev-u-u-d/agent', state: 'stopped', running: 0, runs: 0, adopted: false, version: '0.3.900' },
    { owner: 'Eli', userId: 'u-e', pod: 'dev-u-u-e/agent', state: 'running', running: 0, runs: 0, adopted: false, version: '0.3.899' },
  ];
  const steve = fakeSteve({ data: { pin: '0.3.899', reason: '0.3.900 failed its checks', at: 'then' }, plugin: '0.3.900', agentPods });
  const tab = await tabOf(steve, { version: '0.3.900' });

  await tab.hear({ state: 'rolling-back', version: '0.3.900', rollback: { to: '0.3.899', reason: 'labels' } });
  const scaled = steve.log.filter((r) => r.method === 'PATCH' && r.url.endsWith('/scale'));

  assert.deepEqual(scaled.map((r) => [r.url, r.body]), [['/k8s/clusters/local/apis/apps/v1/namespaces/dev-u-u-c/deployments/agent/scale', '{"spec":{"replicas":0}}']]);
  assert.ok(steve.log.indexOf(scaled[0]) < steve.log.findIndex((r) => r.url === UPGRADE), 'stopped before the upgrade');
  assert.equal(steve.log.find((r) => r.url === UPGRADE).body, releaseInstallUpgradeBody('0.3.899'));
  assert.equal(steve.plugin, '0.3.899');
  assert.equal(steve.record().purpose, 'rollback');
  assert.equal(steve.record().state, 'installed');
  assert.equal(steve.cm.data.pin, '0.3.899', 'the pin stays: the pinned release\'s tabs put it back');
  assert.deepEqual(steve.growls.map((g) => g[2]), ['0.3.900 failed its checks', 'Rolled back to 0.3.899'], 'told it is rolling back, then that it is done');

  // The next release, installed over the pin: the pin goes in the same write as `installed`.
  const next = fakeSteve({ data: { pin: '0.3.899', reason: 'r', at: 'then' }, plugin: '0.3.899', agentPods });
  const nextTab = await tabOf(next);

  await nextTab.hear({ state: 'ready', version: '0.3.901' });
  assert.equal(next.record().state, 'installed');
  assert.deepEqual(next.log.filter((r) => /agent-pods|\/scale$/.test(r.url)), [], 'a release forward stops no agent');
  assert.equal(next.cm.data.pin, '');
  assert.match(next.cm.data.reason, /^cleared: 0\.3\.901 was installed after the pin to 0\.3\.899$/);
});

test('the first page of the installed release says it loaded, once; a tab of another release does not; a live build does nothing at all', async() => {
  const installed = {
    version: '0.3.900', purpose: 'release', state: 'installed', by: 'x', from: '0.3.899', at: iso(Date.now()),
  };
  const steve = fakeSteve({ data: { install: JSON.stringify(installed) }, plugin: '0.3.900' });
  const release = { state: 'verifying', version: '0.3.900', install: releaseInstallOf(steve.cm) };
  const other = await tabOf(steve, { version: '0.3.899' });

  await other.hear(release);
  assert.deepEqual(steve.writes(), []);
  assert.deepEqual(steve.growls.map((g) => g.slice(1)), [['growl/success', '0.3.900 installed']], 'told to reload, once');
  await other.hear(release);
  assert.equal(steve.growls.length, 1);
  const first = await tabOf(steve, { version: '0.3.900' });

  await first.hear(release);
  assert.equal(steve.writes().length, 1);
  assert.match(steve.record().loadedAt, /^\d{4}-/);
  assert.equal(steve.record().loadedBy, first.mod.RELEASE_INSTALL_TAB);
  await first.hear({ ...release });
  assert.equal(steve.writes().length, 1, 'once');
  // A live build: never a claim, never a write, not even a read.
  const live = fakeSteve();
  const liveTab = await tabOf(live, { channel: 'live' });

  await liveTab.hear({ state: 'ready', version: '0.3.900' });
  assert.deepEqual(live.log, []);
});

test('the owner\'s Clear from the Ship view: the pin off with the resourceVersion read, why said, the install record kept', async() => {
  const data = { pin: '0.3.899', reason: 'r', install: JSON.stringify({ version: '0.3.899', purpose: 'rollback', state: 'installed' }) };
  const steve = fakeSteve({ data });
  const tab = await tabOf(steve, { version: '0.3.899' });

  assert.equal(await tab.mod.clearReleasePin(), 'The pin to 0.3.899 is cleared: installs follow the version order from the next page load.');
  assert.equal(steve.cm.data.pin, '');
  assert.equal(steve.cm.data.reason, 'cleared from the Ship view (it pinned 0.3.899)');
  assert.equal(steve.cm.data.install, data.install);
  assert.equal(await tab.mod.clearReleasePin(), 'There is no pin to clear.');
  assert.equal(steve.writes().length, 1);
});

test('the hand-off\'s writes are C4\'s install sites, each first silent in a live build; only an admin\'s stable tab hands /live to it', () => {
  assert.deepEqual(SITES['release-install.ts:writeReleaseRecord'], ['install']);
  assert.deepEqual(SITES['release-install.ts:refreshChartRepo'], ['install']);
  assert.deepEqual(SITES['release-install.ts:askUpgrade'], ['install']);
  const feed = read('live-feed.ts');

  // followSlot is the admin's stable tab's watch (whenAdmin(followSlot)); a live tab's follows the pill alone.
  assert.match(feed, /following = watch\('\/live', \(record: Json\) => \{\n(\s+last = record;\n)?\s+ensureLivePlugin\(record\)\.catch\(\(\) => undefined\);\n\s+releaseHandOff\(record\?\.release\);/);
  assert.match(feed, /whenAdmin\(followSlot\);/);
  assert.doesNotMatch(feed.slice(feed.indexOf('function followAsLiveTab('), feed.indexOf('\n}\n', feed.indexOf('function followAsLiveTab('))), /releaseHandOff/);
  // No catalog call anywhere else in the page.
  // live-tab.ts and LivePanel.vue went with the Live tab (always on, 2026-11-16).
  for (const file of ['api.ts', 'live-feed.ts', 'components/LiveMenu.vue']) {
    assert.doesNotMatch(read(file), /clusterrepos|action=upgrade/, file);
  }
});

// ── 3. The pinned tab ──────────────────────────────────────────────────────────────────────────────

const writtenObjects = (run) => run.T.writes.map((w) => w.split(' ').slice(0, 2).join(' ')).sort();

test('a pin naming this release over a later release\'s cluster: this tab writes what it writes over an older release\'s, putting every later stamp back', async() => {
  const now = variantFile('this', { api: read('api.ts'), ensure: read('ensure.ts'), apps: read('apps.ts') });
  const older = await load(now, stampedBy('0.3.808'), { run: 'p5c-older' });
  const later = await load(now, stampedBy('9.9.9'), { pin: OURS, run: 'p5c-later-pinned' });

  assert.deepEqual(writtenObjects(later), writtenObjects(older), 'the same objects written');
  for (const object of ['configmaps/dev-system/dev-api', 'configmaps/dev-system/external-services-api', 'configmaps/dev-system/ui-aggregator-api', 'configmaps/dev-agents/dev-agent', 'apps.deployments/dev-agents/dev-agent']) {
    assert.equal(later.state.get(`${ K }/v1/${ object }`).metadata.labels[VL], OURS, `${ object } stamped ${ OURS } again`);
  }
  assert.equal(later.state.get(`${ K }/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`).metadata.labels[VL], OURS);
  assert.ok(later.T.writes.some((w) => w.startsWith('save app:rancher-dev')), 'an App a later release wrote, rewritten');
  assert.deepEqual(later.fns.pinnedInstalls(), [], 'nothing held back');
  // Without the pin the same cluster is left alone, as before; with it, once put back, a second load writes nothing.
  const unpinned = await load(now, stampedBy('9.9.9'), { run: 'p5c-later-free' });

  assert.ok(!unpinned.T.writes.some((w) => /PUT .*configmaps|save app:/.test(w)), 'no pin: a later release\'s left alone');
  const again = await load(now, Object.fromEntries(later.state), { pin: OURS, run: 'p5c-again' });

  assert.ok(!again.T.writes.some((w) => /^PUT /.test(w)), `idempotent: nothing written over what it put back (${ again.T.writes.filter((w) => /^PUT/.test(w)) })`);
  // And a pin naming this release over an older cluster changes nothing (tests/livedev-phase5a.test.mjs holds it byte for byte).
});

test('a later stamp over this release\'s own keys, under a pin naming it: the label put right, nothing rolled; without the pin, left', async() => {
  const now = variantFile('this', { api: read('api.ts'), ensure: read('ensure.ts'), apps: read('apps.ts') });
  const world = () => ({
    [`${ K }/v1/configmaps/dev-system/external-services-api`]: { metadata: { namespace: 'dev-system', name: 'external-services-api', resourceVersion: '7', labels: { [VL]: '9.9.9', app: 'external-services-api' } }, data: { 'server.mjs': 'ext source', version: OURS } },
  });
  const pinned = await load(now, world(), { pin: OURS, run: 'p5c-label' });
  const put = pinned.T.writes.filter((w) => w.startsWith(`PUT ${ K }/v1/configmaps/dev-system/external-services-api`));

  assert.equal(put.length, 1);
  assert.equal(pinned.state.get(`${ K }/v1/configmaps/dev-system/external-services-api`).metadata.labels[VL], OURS);
  assert.deepEqual(pinned.state.get(`${ K }/v1/configmaps/dev-system/external-services-api`).data, { 'server.mjs': 'ext source', version: OURS }, 'its keys as they were');
  const free = await load(now, world(), { run: 'p5c-label-free' });

  assert.equal(free.T.writes.filter((w) => w.includes('external-services-api')).length, 0);
  // The helper's answer is what its caller rolls on: a label put right is no new source.
  assert.match(read('api.ts'), /\/\/ The label alone put right is no new source, so nothing is rolled for it\.\n\s+return written && changed;/);
});

test('every version comparison of the installers gives way to a pin naming this release, and only to it', () => {
  const api = read('api.ts');
  const body = (file, name) => {
    const text = read(file);
    const at = text.search(new RegExp(`^(?:export )?(?:async )?function ${ name }\\(`, 'm'));

    return text.slice(at, text.indexOf('\n}\n', at));
  };

  for (const [file, name] of [['api.ts', 'ensureSourceConfigMap'], ['api.ts', 'ensureVersioned'], ['api.ts', 'ensureUiAggregatorApi'], ['api.ts', 'ensureUiAggregatorApiService'], ['ensure.ts', 'replaceIfStale']]) {
    const text = body(file, name).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    const compares = text.split('\n').filter((line) => line.includes('laterThan('));

    assert.ok(compares.length > 0, `${ file }:${ name } compares versions`);
    for (const line of compares) {
      assert.match(line, /pinnedHere\(\)|putBack/, `${ file }:${ name }: ${ line.trim() }`);
    }
  }
  assert.match(read('apps.ts'), /shouldRewrite\(existing\.metadata\?\.annotations\?\.\[DEFINITION_STAMP\], fingerprint, pinnedHere\(\)\)/);
  assert.match(read('apps.ts'), /return pinned \|\| !olderThan\(extensionVersion\(\), wroteVersion\);/);
  assert.match(api, /export function pinnedHere\(\): boolean \{\n\s+return releasePinHere\(releasePinKnown, OUR_VERSION\);\n\}/);
  assert.equal(releasePinHere(releasePinOf({ data: { pin: '0.3.900' } }), '0.3.900'), true);
  assert.equal(releasePinHere(releasePinOf({ data: { pin: '0.3.900' } }), '0.3.901'), false);
  assert.equal(releasePinHere(releasePinOf(null), '0.3.900'), false);
  assert.equal(releasePinHere(releasePinOf({ data: { pin: '0.3.900' } }), ''), false);
  assert.equal(releasePinLine(releasePinOf({ data: { pin: '0.3.900' } }), '0.3.900'), 'Pinned to 0.3.900, this release: its installs put it back over any later release\'s.');
});

// ── 4. The runner after the install: release-verify.mjs ────────────────────────────────────────────

const V = '0.3.900';
const facts = (more = {}) => ({
  labels:     Object.fromEntries(RELEASE_COPY_SERVICES.map((s) => [s, V])),
  devApi:     [{ pod: 'dev-api-1', ready: true, release: V }, { pod: 'dev-api-0', ready: false, release: '' }],
  aggregator: { ready: true, release: V, error: '' },
  seed:       {
    ok: true, seed: '..2026_11_16_20_00_00.1', label: '0.3.802', error: '',
  },
  ...more,
});

test('the four checks: the source labels, every Ready dev-api\'s GET /, the aggregator\'s /status.release, agents-api\'s seed', () => {
  const ok = releaseVerifyChecks(V, facts());

  assert.equal(ok.ok, true);
  assert.deepEqual(ok.checks.map((c) => c.name), ['labels', 'dev-api', 'aggregator', 'seed']);
  assert.equal(ok.checks[0].said, 'dev-api 0.3.900, external-services-api 0.3.900, ui-aggregator-api 0.3.900');
  assert.equal(ok.checks[1].said, 'dev-api-1 says 0.3.900', 'a pod not Ready is not asked');
  assert.equal(ok.checks[3].said, 'agents-api runs the seed mounted now, which 0.3.802 wrote');
  const failing = (more) => releaseVerifyChecks(V, facts(more)).checks.filter((c) => !c.ok).map((c) => c.name);

  assert.deepEqual(failing({ labels: { ...facts().labels, 'external-services-api': '9.9.9' } }), ['labels']);
  assert.deepEqual(failing({ devApi: [{ pod: 'a', ready: true, release: V }, { pod: 'b', ready: true, release: '0.3.899' }] }), ['dev-api']);
  assert.deepEqual(failing({ devApi: [] }), ['dev-api']);
  assert.deepEqual(failing({ aggregator: { ready: true, release: '0.3.899' } }), ['aggregator']);
  assert.deepEqual(failing({ aggregator: { ready: false, release: V } }), ['aggregator']);
  assert.deepEqual(failing({ seed: { ...facts().seed, seed: 'stale ..a ..b' } }), ['seed']);
  assert.deepEqual(failing({ seed: { ...facts().seed, ok: false } }), ['seed']);
  assert.deepEqual(failing({ seed: { ...facts().seed, label: '9.9.9' } }), ['seed']);
  assert.equal(releaseVerifyChecks(V, facts({ devApi: [{ pod: 'a', ready: true, release: '0.3.901' }] })).superseded, true);
  // The aggregator is read as the page's gate reads it: its own `release` field, since step C1; nothing added to it.
  assert.equal(RELEASE_VERIFY_AGGREGATOR, `/api/v1/namespaces/dev-system/services/https:${ UI_AGG_NAME }:${ UI_AGG_SERVICE_PORT }/proxy${ UI_AGG_STATE_PATH }`);
  assert.match(read('ui-aggregator-api/aggregator.mjs'), /\n\s+release: {6}version,\n/);
});

test('where a failed release goes back to: the newest verified, else the release whose tab installed it; earlier, and still in the index', () => {
  const versions = ['0.3.900', '0.3.899', '0.3.898'];

  assert.equal(releaseVerifyRollbackTo({
    version: V, good: '0.3.898', from: '0.3.899', versions,
  }), '0.3.898');
  assert.equal(releaseVerifyRollbackTo({
    version: V, good: '', from: '0.3.899', versions,
  }), '0.3.899');
  assert.equal(releaseVerifyRollbackTo({
    version: V, good: '0.3.890', from: '0.3.899', versions,
  }), '0.3.899', 'a good release charts no longer keeps is passed over');
  assert.equal(releaseVerifyRollbackTo({
    version: V, good: V, from: '0.3.901', versions: [...versions, '0.3.901'],
  }), '', 'never itself or a later one');
  assert.equal(releaseVerifyRollbackTo({ version: V, versions }), '');
});

test('from ready to settled: needs an admin page, installing, a quiet claim, installed and waiting for a page, verified with the pin cleared', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const ready = { state: 'ready', version: V };
  const rec = (more) => ({
    version: V, purpose: 'release', state: 'installing', by: 'tab', from: '0.3.899', at: iso(now - 5_000), attempt: 1, loadedAt: '', ...more,
  });

  let next = releaseVerifyNext({ release: ready, now });

  assert.equal(next.release.state, 'ready');
  assert.match(next.release.why, /It needs an admin page: an open one installs it as you, else the next one to load\./);
  assert.equal(next.again, 5_000);
  next = releaseVerifyNext({ release: ready, record: rec(), now });
  assert.equal(next.release.state, 'installing');
  assert.equal(next.release.why, 'tab is installing 0.3.900 (attempt 1).');
  next = releaseVerifyNext({ release: ready, record: rec({ at: iso(now - 4 * 60_000) }), now });
  assert.match(next.release.why, /went quiet: the next admin page takes it over/);
  next = releaseVerifyNext({ release: ready, record: rec({ state: 'failed', why: 'six refusals' }), now });
  assert.equal(next.release.state, 'install-failed');
  assert.match(next.release.why, /scripts\/install-local\.sh 0\.3\.900/);
  assert.equal(releaseVerifyNext({ release: ready, record: rec({ state: 'skipped', why: 'later' }), now }).release.state, 'superseded');
  assert.equal(releaseVerifyNext({ release: ready, now, mine: '0.3.901' }).release.state, 'superseded', 'dev-api already past it: nothing to install');
  // Installed, no page of it loaded yet: checks, and no deadline.
  next = releaseVerifyNext({
    release: { ...ready, state: 'installing' }, record: rec({ state: 'installed' }), facts: facts({ labels: { 'dev-api': '0.3.899' } }), now,
  });
  assert.equal(next.release.state, 'verifying');
  assert.equal(next.release.deadline, '');
  assert.match(next.release.why, /No page has loaded it yet: reload one/);
  // Long after, still unloaded: never failed for that.
  assert.equal(releaseVerifyNext({
    release: { ...ready, ...next.release }, record: rec({ state: 'installed' }), facts: facts({ labels: { 'dev-api': '0.3.899' } }), now: now + 60 * 60_000,
  }).release.state, 'verifying');
  // Loaded, all four pass: verified, good, and a pin to another release cleared.
  next = releaseVerifyNext({
    release: { ...ready, state: 'verifying' }, record: rec({ state: 'installed', loadedAt: iso(now) }), facts: facts(), now, pin: '0.3.898',
  });
  assert.equal(next.release.state, 'verified');
  assert.equal(next.good, V);
  assert.equal(next.clearPin, true);
  assert.equal(next.pin, null);
  assert.equal(next.again, 0);
  assert.equal(releaseVerifyNext({
    release: { ...ready, state: 'verifying' }, record: rec({ state: 'installed', loadedAt: iso(now) }), facts: facts(), now,
  }).clearPin, false, 'no pin, nothing to clear');
  // A later dev-api answering: not judged.
  assert.equal(releaseVerifyNext({
    release: { ...ready, state: 'verifying' }, record: rec({ state: 'installed', loadedAt: iso(now) }), facts: facts({ devApi: [{ pod: 'a', ready: true, release: '0.3.901' }] }), now,
  }).release.state, 'superseded');
});

test('checks still failing ten minutes after the first page loaded: the pin to the last good release, with the reason; nothing to go back to is said', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const loadedAt = iso(now - RELEASE_VERIFY_MS - 1);
  const record = {
    version: V, purpose: 'release', state: 'installed', by: 'tab', from: '0.3.899', at: loadedAt, loadedAt,
  };
  const stuck = facts({ labels: { ...facts().labels, 'external-services-api': '9.9.9' } });
  const within = releaseVerifyNext({
    release: { state: 'verifying', version: V }, record: { ...record, loadedAt: iso(now - 60_000) }, facts: stuck, now, versions: [V, '0.3.899'],
  });

  assert.equal(within.release.state, 'verifying');
  assert.match(within.release.why, /Checking 0\.3\.900: 3 of 4 pass \(labels not yet\), until /);
  assert.equal(within.again, 15_000);
  const failed = releaseVerifyNext({
    release: { state: 'verifying', version: V }, record, facts: stuck, now, versions: [V, '0.3.899'], good: '',
  });

  assert.equal(failed.release.state, 'rolling-back');
  assert.equal(failed.release.rollback.to, '0.3.899');
  assert.equal(failed.pin.pin, '0.3.899');
  assert.match(failed.pin.reason, /^0\.3\.900 failed its checks within 10 minutes: labels \(dev-api 0\.3\.900, external-services-api 9\.9\.9, ui-aggregator-api 0\.3\.900\)$/);
  assert.equal(failed.release.rollback.reason, failed.pin.reason);
  assert.equal(failed.again, 5_000);
  const nowhere = releaseVerifyNext({
    release: { state: 'verifying', version: V }, record: { ...record, from: '' }, facts: stuck, now, versions: [V],
  });

  assert.equal(nowhere.release.state, 'unverified');
  assert.equal(nowhere.pin, null);
  assert.match(nowhere.release.why, /There is no earlier release to roll back to/);
});

test('the rollback followed: the upgrade back, then the pinned release\'s checks; rolled back, or said that it did not take', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const release = {
    state: 'rolling-back', version: V, rollback: { to: '0.3.899', reason: 'labels', at: iso(now) }, install: { purpose: 'release', version: V, state: 'installed' },
  };
  const back = (more) => ({
    version: '0.3.899', purpose: 'rollback', state: 'installed', by: 'tab', at: iso(now), loadedAt: iso(now), ...more,
  });

  assert.deepEqual(releaseVerifyTarget(release), { version: '0.3.899', purpose: 'rollback' });
  let next = releaseVerifyNext({ release, record: releaseInstallOf({ data: { install: JSON.stringify({ version: V, purpose: 'release', state: 'installed' }) } }), now });

  assert.equal(next.release.state, undefined, 'still rolling back');
  assert.match(next.release.why, /Pinned to 0\.3\.899: an admin page upgrades back to it as you/);
  next = releaseVerifyNext({ release, record: back({ state: 'installing' }), now });
  assert.match(next.release.why, /tab is upgrading back to 0\.3\.899/);
  const backFacts = facts({
    labels: Object.fromEntries(RELEASE_COPY_SERVICES.map((s) => [s, '0.3.899'])), devApi: [{ pod: 'a', ready: true, release: '0.3.899' }], aggregator: { ready: true, release: '0.3.899' },
  });

  next = releaseVerifyNext({
    release, record: back(), facts: backFacts, now, mine: V,
  });
  assert.equal(next.release.state, 'rolled-back');
  assert.match(next.release.why, /The pin stays until the next release is installed, or you clear it\./);
  assert.equal(next.pin, null);
  assert.equal(next.clearPin, false);
  // The pinned release's labels still a later release's after its ten minutes: the rollback did not take.
  next = releaseVerifyNext({
    release, record: back({ loadedAt: iso(now - RELEASE_VERIFY_MS - 1) }), facts: facts(), now,
  });
  assert.equal(next.release.state, 'rollback-failed');
  assert.match(next.release.why, /scripts\/install-local\.sh 0\.3\.899/);
  assert.equal(next.pin, null, 'never a second pin');
  assert.equal(releaseVerifyNext({ release, record: back({ state: 'failed', why: 'x' }), now }).release.state, 'rollback-failed');
});

test('checkedAt moves only when the checks say something new, so a look that found the same pushes nothing', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const record = {
    version: V, purpose: 'release', state: 'installed', loadedAt: iso(now),
  };
  const first = releaseVerifyNext({
    release: { state: 'verifying', version: V }, record, facts: facts({ aggregator: { ready: false, release: '' } }), now,
  });
  const second = releaseVerifyNext({
    release: { state: 'verifying', version: V, ...first.release }, record, facts: facts({ aggregator: { ready: false, release: '' } }), now: now + 15_000,
  });

  assert.equal(second.release.checkedAt, first.release.checkedAt);
  assert.equal(JSON.stringify(second.release), JSON.stringify(first.release));
});

test('dev-api puts its own source back only when the pin names its release, it knows it runs it, a later release\'s source is there, no successor is Ready, and its copy is whole', () => {
  const ok = {
    pin: '0.3.899', mine: '0.3.899', verified: true, label: V, othersReady: 0, copyIntact: true,
  };

  assert.equal(releaseVerifyRestore(ok).act, 'restore');
  assert.match(releaseVerifyRestore(ok).why, /0\.3\.900's dev-api never became Ready/);
  for (const [change, why] of [[{ pin: '' }, /no pin/], [{ pin: V }, /names 0\.3\.900, not 0\.3\.899/], [{ verified: false }, /does not know/], [{ label: '0.3.899' }, /already/],
    [{ label: '0.3.898' }, /not a later release's/], [{ othersReady: 1 }, /became Ready: the pinned release's tab puts the source back/], [{ copyIntact: false }, /no whole copy/]]) {
    const decision = releaseVerifyRestore({ ...ok, ...change });

    assert.equal(decision.act, 'none', JSON.stringify(change));
    assert.match(decision.why, why);
  }
});

test('Ship stops before it is sent when the checkout has no commit email, naming GIT_EMAIL; a checkout with one goes', () => {
  assert.equal(releaseVerifyGitEmail('[core]\n\tbare = false\n[user]\n\tname = Somebody\n\temail = somebody@example.invalid\n'), 'somebody@example.invalid');
  assert.equal(releaseVerifyGitEmail('[User]\n  Email="quoted@example.invalid" ; a comment\n'), 'quoted@example.invalid');
  assert.equal(releaseVerifyGitEmail('[user]\n\tname = Somebody\n[remote "origin"]\n\temail = not-the-user@example.invalid\n'), '');
  assert.equal(releaseVerifyGitEmail('# [user]\n# email = x\n'), '');
  assert.equal(releaseVerifyShipRefusal({ workspace: 'lte-x', local: '[user]\n\temail = a@example.invalid\n' }), '');
  assert.equal(releaseVerifyShipRefusal({ workspace: 'lte-x', global: '[user]\n\temail = a@example.invalid\n' }), '', 'the HOME\'s config counts');
  const no = releaseVerifyShipRefusal({ workspace: 'lte-x', local: '[user]\n\tname = Somebody\n' });

  assert.match(no, /^Ship stopped before anything was sent: lte-x's checkout has no commit email, so its agent could not commit the release\./);
  assert.match(no, /from GIT_EMAIL in your secret stores, which is not set: set it there and open the workspace once/);
  assert.match(releaseVerifyShipRefusal({ workspace: 'lte-x', storeHas: true }), /which is set: open the workspace once so its checkout is prepared again/);
  // The store's own values a release needs: the git identity and the attribution choice always, the VPN's server for a VPN user.
  assert.deepEqual(RELEASE_VERIFY_OWNER_KEYS, ['GIT_NAME', 'GIT_EMAIL', 'AGENT_ATTRIBUTION']);
  assert.equal(releaseVerifyOwnerRefusal({ GIT_NAME: true, GIT_EMAIL: true, AGENT_ATTRIBUTION: true }), '');
  assert.match(releaseVerifyOwnerRefusal({ GIT_NAME: true }), /no GIT_EMAIL, AGENT_ATTRIBUTION, which this release reads/);
  assert.match(releaseVerifyOwnerRefusal({ GIT_NAME: true, GIT_EMAIL: true, AGENT_ATTRIBUTION: true, VPN_USERNAME: true }), /no VPN_REMOTE, which/);
  // No address is the runner's to choose: the source stays GIT_EMAIL, the owner's open decision.
  assert.doesNotMatch(read('dev-api/release-verify.mjs'), /@(?!example\.invalid)[a-z0-9-]+\.[a-z]{2,}/i);
});

test('the charts commit\'s author: the owner\'s GIT_NAME and GIT_EMAIL together, else the runner\'s own name and address together', () => {
  const author = (gitName, gitEmail) => runner.releaseRunnerJob({
    version: V, sha: 'a'.repeat(40), workspace: 'lte-x', helper: 'h', gitName, gitEmail,
  }).spec.template.spec.initContainers[2].env.filter((e) => /^GIT_/.test(e.name)).map((e) => e.value);

  assert.deepEqual(author('Owner', 'owner@example.invalid'), ['Owner', 'owner@example.invalid']);
  assert.deepEqual(author('Owner', ''), ['Dev extension release runner', 'dev-api@dev-system.invalid'], 'never the owner\'s name beside the runner\'s address');
  assert.deepEqual(author('', 'owner@example.invalid'), ['Dev extension release runner', 'dev-api@dev-system.invalid']);
  assert.deepEqual(author('', ''), [runner.RELEASE_RUNNER_AUTHOR.name, runner.RELEASE_RUNNER_AUTHOR.email]);
});

test('one release in the cluster at a time: the next Ship waits while one is installed, checked or rolled back', () => {
  const state = (s) => ({ release: { state: s, version: V }, shipped: [{ sha: 'b'.repeat(40), state: 'pending', version: '0.3.901', at: iso(Date.now()) }] });
  const index = { versions: [V], newest: V, error: '' };

  for (const s of RELEASE_VERIFY_SETTLING) {
    const decision = runner.releaseRunnerDecide({ state: state(s), index });

    assert.equal(decision.act, 'wait', s);
    assert.match(decision.why, new RegExp(`0\\.3\\.900 is still being installed and checked \\(${ s }\\): 0\\.3\\.901 waits for it\\.`));
  }
  for (const s of ['verified', 'rolled-back', 'unverified', 'install-failed', 'rollback-failed', 'superseded', 'failed']) {
    assert.equal(runner.releaseRunnerDecide({ state: state(s), index }).act, 'start', s);
  }
  assert.deepEqual(RELEASE_VERIFY_SETTLING, ['ready', 'installing', 'verifying', 'rolling-back']);
  for (const s of ['installing', 'verifying', 'verified', 'rolling-back', 'rolled-back', 'unverified', 'install-failed', 'rollback-failed', 'superseded']) {
    assert.ok(runner.RELEASE_RUNNER_STATES.includes(s), s);
  }
  // /live carries what the Ship view draws of it.
  const view = runner.releaseRunnerView({
    state: {
      shipped: [], good: { version: '0.3.899', at: 'x' }, pin: { pin: '0.3.899', reason: 'r', at: 'y' }, release: {
        state: 'rolling-back', version: V, install: { purpose: 'rollback', version: '0.3.899', state: 'installing' }, checks: [{ name: 'labels', ok: false, said: 's' }], deadline: 'd', rollback: { to: '0.3.899', reason: 'r', at: 'z' },
      },
    },
  });

  assert.deepEqual([view.state, view.install.state, view.checks.length, view.deadline, view.rollback.to, view.good.version, view.pin.pin], ['rolling-back', 'installing', 1, 'd', '0.3.899', '0.3.899', '0.3.899']);
});

// ── 5. Run from server.mjs ───────────────────────────────────────────────────────────────────────

/** dev-api's look after the install, its restore and Ship's check, from server.mjs, over a fake cluster. */
function verifyRig({
  state, configMap = null, labels = {}, pods = [], aggregator = { ready: true, release: V }, agents = { ok: true, seed: '..x' }, seedLabel = '0.3.802', mine = V, verified = true,
  index = [V, '0.3.899'], own = { name: 'dev-api-old', hash: 'old' }, source = null, root = freshDir('release'), workspaces = freshDir('ws'), store = {},
}) {
  const rig = {
    saved: clone(state), cm: configMap ? clone(configMap) : null, rv: 50, writes: [], timers: [], logs: [], source: source ? clone(source) : null,
  };
  const meta = (labelsOf) => ({ metadata: { labels: labelsOf } });
  const k8s = async(p, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();

    if (method !== 'GET') {
      rig.writes.push({ method, path: p, body: init.body ? JSON.parse(init.body) : null });
    }
    if (p === '/api/v1/namespaces/dev-system/configmaps/dev-release') {
      if (method === 'GET') {
        if (!rig.cm) {
          throw fail(404);
        }

        return clone(rig.cm);
      }
      const body = JSON.parse(init.body);

      if (!rig.cm || body.metadata.resourceVersion !== rig.cm.metadata.resourceVersion) {
        throw fail(409);
      }
      rig.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++rig.rv) } };

      return clone(rig.cm);
    }
    if (p === '/api/v1/namespaces/dev-system/configmaps' && method === 'POST') {
      if (rig.cm) {
        throw fail(409);
      }
      const body = JSON.parse(init.body);

      rig.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++rig.rv) } };

      return clone(rig.cm);
    }
    if (p === '/api/v1/namespaces/dev-system/configmaps/dev-api' && !init.headers) {
      if (method === 'PUT') {
        rig.source = JSON.parse(init.body);

        return rig.source;
      }

      return clone(rig.source);
    }
    const label = /^\/api\/v1\/namespaces\/dev-system\/configmaps\/([a-z-]+)$/.exec(p);

    if (label && init.headers) {
      return meta({ [RELEASE_COPY_LABEL]: labels[label[1]] || '' });
    }
    if (p === '/api/v1/namespaces/dev-agents/configmaps/agent') {
      return meta({ [RELEASE_COPY_LABEL]: seedLabel });
    }
    if (p === '/api/v1/namespaces/dev-system/pods?labelSelector=app%3Ddev-api') {
      return { items: clone(pods) };
    }
    if (p === `/api/v1/namespaces/dev-system/pods/${ own.name }`) {
      return { metadata: { name: own.name, labels: { 'pod-template-hash': own.hash } } };
    }
    if (p === RELEASE_VERIFY_AGGREGATOR) {
      return clone(aggregator);
    }
    throw fail(404, `the rig has no ${ p }`);
  };
  const stubs = {
    NAMESPACE:                 'dev-system',
    RELEASE_PIN_NAME:          'dev-release',
    PORT:                      8080,
    AGENT_NAMESPACE:           'dev-agents',
    AUTO_HOST:                 own.name,
    RELEASE_ROOT:              root,
    WORKSPACES_ROOT:           workspaces,
    RELEASE_COPY_SERVICES,
    RELEASE_COPY_LABEL,
    RELEASE_VERIFY_SETTLING,
    RELEASE_VERIFY_CHECK_MS:   15_000,
    RELEASE_VERIFY_AGGREGATOR,
    releaseCopyIo:             {
      fs, path, crypto, zlib,
    },
    releaseCopyList,
    releaseCopyState:          { release: mine, verified },
    releaseInstallOf,
    releasePinOf,
    releaseVerifyTarget,
    releaseVerifyNext,
    releaseVerifyRestore,
    releaseVerifyShipRefusal,
    releaseVerifyOwnerRefusal,
    RELEASE_VERIFY_OWNER_KEYS,
    k8s,
    fs,
    path,
    AbortSignal,
    fetch:                     async(url) => {
      const pod = pods.find((p) => url === `http://${ p.status?.podIP }:8080/`);

      return { json: async() => ({ api: 'ok', release: pod?.release ?? '' }) };
    },
    agentsApiStatus:           async() => clone(agents),
    releaseRunnerLoad:         () => clone(rig.saved),
    releaseRunnerSave:         (s) => {
      rig.saved = clone(s);
    },
    releaseRunnerIndex:        async() => ({ versions: index, newest: index[0], error: '' }),
    releaseRunnerPass:         async() => {},
    secretFromStores:          async(key) => store[key] || '',
    // Ship's check reads the workspace owner's store (multi-user P2.12); this rig's store is nobody's in particular.
    workspaceOwnerOf:          () => '',
    failure:                   (status, message) => fail(status, message),
    setTimeout:                (fn, ms) => {
      rig.timers.push(ms);

      return rig.timers.length;
    },
    clearTimeout:              () => {},
    console:                   { log: (line) => rig.logs.push(line), error: (line) => rig.logs.push(line) },
  };
  const start = server.indexOf('const RELEASE_VERIFY_RECORD = ');
  const code = server.slice(start, server.indexOf('\n// -- The release runner (live dev, Phase 5b) ', start));

  Object.assign(rig, built(stubs, code, '{ releaseVerifyLook, releaseVerifyRestoreLook, releaseVerifyShipCheck, releaseVerifyHeld }'), { root, workspaces });

  return rig;
}

const podsOf = (...releases) => releases.map((release, i) => ({
  metadata: { name: `dev-api-${ i }`, labels: { 'pod-template-hash': i ? 'new' : 'old' } }, status: { podIP: `10.0.0.${ i + 1 }`, conditions: [{ type: 'Ready', status: release ? 'True' : 'False' }] }, release,
}));
const cmWith = (data) => ({ metadata: { namespace: 'dev-system', name: 'dev-release', resourceVersion: '40' }, data });

test('server.mjs: a ready release waits for a page, follows the claim, checks once installed, and is verified; the pin left by a rollback is cleared', async() => {
  const rig = verifyRig({ state: { shipped: [], release: { state: 'ready', version: V } }, mine: '0.3.899' });

  await rig.releaseVerifyLook();
  assert.equal(rig.saved.release.state, 'ready');
  assert.deepEqual(rig.timers, [5_000]);
  assert.deepEqual(rig.writes, []);
  const installing = {
    version: V, purpose: 'release', state: 'installing', by: 'tab', from: '0.3.899', at: iso(Date.now()), attempt: 1,
  };

  rig.cm = cmWith({ install: JSON.stringify(installing), pin: '0.3.898', reason: 'an older rollback', at: 'then' });
  await rig.releaseVerifyLook();
  assert.equal(rig.saved.release.state, 'installing');
  assert.equal(rig.saved.pin.pin, '0.3.898', 'the pin as last read, for the Ship view');
  rig.cm = cmWith({
    ...rig.cm.data, install: JSON.stringify({ ...installing, state: 'installed', loadedAt: iso(Date.now()) }),
  });
  rig.cm.metadata.resourceVersion = '41';
  Object.assign(rig, { saved: rig.saved });
  // The checks read the cluster: labels, each dev-api pod's GET /, the aggregator, the seed.
  const all = verifyRig({
    state: rig.saved, configMap: rig.cm, labels: Object.fromEntries(RELEASE_COPY_SERVICES.map((s) => [s, V])), pods: podsOf(V, ''),
  });

  await all.releaseVerifyLook();
  assert.equal(all.saved.release.state, 'verified');
  assert.deepEqual(all.saved.release.checks.map((c) => [c.name, c.ok]), [['labels', true], ['dev-api', true], ['aggregator', true], ['seed', true]]);
  assert.equal(all.saved.good.version, V);
  assert.equal(all.writes.length, 1, 'the pin cleared');
  assert.equal(all.cm.data.pin, '');
  assert.equal(all.cm.data.reason, `cleared: ${ V } passed its checks`);
  assert.equal(all.cm.data.install, rig.cm.data.install, 'the install record kept');
  assert.equal(all.saved.pin, null);
  assert.ok(all.logs.some((l) => /release runner: 0\.3\.900 verified/.test(l)));
});

test('server.mjs: checks failing past the deadline write the pin as dev-api, with the resourceVersion read; the rollback\'s upgrade is the page\'s', async() => {
  const loadedAt = iso(Date.now() - RELEASE_VERIFY_MS - 1_000);
  const record = {
    version: V, purpose: 'release', state: 'installed', by: 'tab', from: '0.3.899', at: loadedAt, loadedAt,
  };
  const rig = verifyRig({
    state:  { shipped: [], release: { state: 'verifying', version: V } },
    configMap: cmWith({ install: JSON.stringify(record) }),
    labels: { 'dev-api': V, 'external-services-api': '9.9.9', 'ui-aggregator-api': V },
    pods:   podsOf(V),
  });

  await rig.releaseVerifyLook();
  assert.equal(rig.saved.release.state, 'rolling-back');
  assert.equal(rig.saved.release.rollback.to, '0.3.899');
  assert.deepEqual(rig.writes.map((w) => `${ w.method } ${ w.path }`), ['PUT /api/v1/namespaces/dev-system/configmaps/dev-release']);
  assert.equal(rig.writes[0].body.metadata.resourceVersion, '40');
  assert.equal(rig.cm.data.pin, '0.3.899');
  assert.match(rig.cm.data.reason, /external-services-api 9\.9\.9/);
  assert.equal(rig.cm.data.install, JSON.stringify(record));
  assert.equal(rig.saved.pin.pin, '0.3.899');
  assert.ok(!rig.writes.some((w) => /catalog|uiplugin|clusterrepo/i.test(w.path)), 'dev-api makes no catalog call');
  assert.match(server.slice(server.indexOf('const RELEASE_VERIFY_RECORD = '), server.indexOf('\n// -- The release runner (live dev, Phase 5b) ')), /^(?![\s\S]*catalog\.cattle\.io)/, 'none in its code either');
  // With no dev-release at all, the pin is a create.
  const empty = verifyRig({
    state: { shipped: [], release: { state: 'verifying', version: V } }, configMap: null, labels: { 'dev-api': V, 'external-services-api': '9.9.9', 'ui-aggregator-api': V }, pods: podsOf(V),
  });

  // No record means not installed: nothing pinned, waiting for a page.
  await empty.releaseVerifyLook();
  assert.equal(empty.saved.release.state, 'ready');
  assert.deepEqual(empty.writes, []);
});

test('server.mjs: the old dev-api puts its own source back from its copy when the pin names it and its successor never became Ready, once', async() => {
  const root = freshDir('release');
  const keys = {
    'server.mjs': 'loader', 'server.mjs.gz.b64': 'payload of 0.3.899', 'seed.json.gz.b64': 'seed', version: '0.3.899',
  };

  releaseCopyKeep({
    fs, path, crypto, zlib,
  }, {
    root, version: '0.3.899', service: 'dev-api', files: keys,
  });
  const source = {
    metadata: {
      namespace: 'dev-system', name: 'dev-api', resourceVersion: '9', labels: { app: 'dev-api', [RELEASE_COPY_LABEL]: V },
    },
    data: { 'server.mjs': 'loader', 'server.mjs.gz.b64': 'payload of 0.3.900', version: V },
  };
  const make = (pods) => verifyRig({
    state: { shipped: [] }, configMap: cmWith({ pin: '0.3.899' }), mine: '0.3.899', root, source, pods, own: { name: 'dev-api-0', hash: 'old' },
  });
  const rig = make(podsOf('0.3.899', ''));

  await rig.releaseVerifyRestoreLook();
  assert.deepEqual(rig.writes.map((w) => `${ w.method } ${ w.path }`), ['PUT /api/v1/namespaces/dev-system/configmaps/dev-api']);
  assert.deepEqual(rig.source.data, keys, 'the copy\'s keys, every one');
  assert.equal(rig.source.metadata.labels[RELEASE_COPY_LABEL], '0.3.899');
  assert.equal(rig.source.metadata.labels.app, 'dev-api', 'its other labels kept');
  assert.equal(rig.source.metadata.resourceVersion, '9', 'with the resourceVersion read');
  assert.ok(rig.logs.some((l) => /put 0\.3\.899's own source back/.test(l)));
  rig.source = clone(source);
  await rig.releaseVerifyRestoreLook();
  assert.equal(rig.writes.length, 1, 'once for the same source');
  // A successor that became Ready: the page's to put back, not this process's.
  const ready = make(podsOf('0.3.899', V));

  await ready.releaseVerifyRestoreLook();
  assert.deepEqual(ready.writes, []);
  // No pin, or one naming another release: nothing, after one read.
  const free = verifyRig({
    state: { shipped: [] }, configMap: cmWith({ pin: '' }), mine: '0.3.899', root, source, pods: podsOf('0.3.899', ''), own: { name: 'dev-api-0', hash: 'old' },
  });

  await free.releaseVerifyRestoreLook();
  assert.deepEqual(free.writes, []);
  // Every process looks, every minute (not the holder alone: the old pod may not hold the Lease).
  assert.match(server, /setInterval\(\(\) => releaseVerifyRestoreLook\(\)\.catch\([^\n]*\), RELEASE_VERIFY_RESTORE_MS\);/);
});

test('server.mjs: Ship\'s check reads the checkout\'s config and its HOME\'s, never following a link, and refuses with 409 before anything is sent', async() => {
  const workspaces = freshDir('ws');
  const store = {};
  const rig = verifyRig({ state: { shipped: [] }, workspaces, store });

  fs.mkdirSync(path.join(workspaces, 'lte-x', 'dashboard', '.git'), { recursive: true });
  fs.writeFileSync(path.join(workspaces, 'lte-x', 'dashboard', '.git', 'config'), '[user]\n\tname = Owner\n');
  await assert.rejects(rig.releaseVerifyShipCheck('lte-x'), (e) => e.status === 409 && /GIT_EMAIL in your secret stores, which is not set/.test(e.message));
  fs.mkdirSync(path.join(workspaces, 'lte-x', '.home'));
  fs.symlinkSync('/etc/hostname', path.join(workspaces, 'lte-x', '.home', '.gitconfig'));
  await assert.rejects(rig.releaseVerifyShipCheck('lte-x'), /no commit email/, 'a link is no answer');
  fs.writeFileSync(path.join(workspaces, 'lte-x', 'dashboard', '.git', 'config'), '[user]\n\tname = Owner\n\temail = owner@example.invalid\n');
  // Then the shipper's own values this release reads (P1, 2026-11-28): each one missing stops it, named.
  await assert.rejects(rig.releaseVerifyShipCheck('lte-x'), (e) => e.status === 409 && /your secret store has no GIT_NAME, GIT_EMAIL, AGENT_ATTRIBUTION,/.test(e.message));
  Object.assign(store, { GIT_NAME: 'Mona Lisa', GIT_EMAIL: 'octocat@example.com', AGENT_ATTRIBUTION: 'none', VPN_USERNAME: 'mona' });
  await assert.rejects(rig.releaseVerifyShipCheck('lte-x'), /your secret store has no VPN_REMOTE,/, 'a VPN user needs its server');
  store.VPN_REMOTE = 'vpn.example.com:1194/udp';
  await rig.releaseVerifyShipCheck('lte-x');
  // Called from the ship template's branch, after the repository's check and before the prompt is written.
  const branch = server.slice(server.indexOf('async function templatePrompt('), server.indexOf('if (template === \'fix\')', server.indexOf('async function templatePrompt(')));

  assert.ok(branch.indexOf('await releaseVerifyShipCheck(workspace);') > branch.indexOf(`A "ship" message is for a checkout of`));
  assert.ok(branch.indexOf('await releaseVerifyShipCheck(workspace);') < branch.indexOf('releaseRunnerShipPrompt('));
});

test('server.mjs: the verify look runs after the runner\'s own, on the holder, in the one pass; `ready` hands over to it', () => {
  assert.match(server, /releaseRunnerHeld\.running = releaseRunnerLook\(\)\.then\(\(\) => releaseVerifyLook\(\)\)\.finally\(/);
  assert.match(server, /state: 'ready', listedAt: now, why: `dev-extension-repo lists \$\{ state\.release\.version \}\. It needs an admin page[^`]*` \}\);\n\s+\/\/ Phase 5c[^\n]*\n\s+releaseVerifyKick\(1_000\);/);
  // No route, no RBAC, no aggregator entry: the page installs through Steve, and dev-api reads what it already may.
  assert.doesNotMatch(read('dev-api/release-verify.mjs'), /k8s\(|fetch\(/);
});

// ── 6. The release's view (the Ship view's, the Dev menu's Live section's since the Live tab went), and the sizes ────────────────────────────────────────────────────────────────

test('the Live section draws each state after ready, the install, the checks, the pin and the owner\'s Clear', async() => {
  const view = (release) => liveReleaseView(release);
  const titles = {
    ready:             ['0.3.900 ready: an admin page installs it', 'busy', true],
    installing:        ['Installing 0.3.900', 'busy', true],
    verifying:         ['0.3.900 installed · checking', 'busy', true],
    verified:          ['Stable is 0.3.900. All checks passed.', 'ok', false],
    'rolling-back':    ['0.3.900 failed its checks: rolling back to 0.3.899', 'failed', true],
    'rolled-back':     ['Rolled back to 0.3.899', 'failed', false],
    unverified:        ['0.3.900 failed its checks: nothing to roll back to', 'failed', false],
    'install-failed':  ['0.3.900 was not installed', 'failed', false],
    'rollback-failed': ['The rollback to 0.3.899 failed', 'failed', false],
    superseded:        ['0.3.900 was overtaken by a later release', 'off', false],
  };

  for (const [state, want] of Object.entries(titles)) {
    const v = view({ state, version: V, rollback: { to: '0.3.899' } });

    assert.deepEqual([v.title, v.tone, v.busy], want, state);
  }
  const drawn = view({
    state: 'verifying', version: V, install: { purpose: 'release', version: V, state: 'installed', by: 'tab-1', loadedAt: 'then' }, checks: [{ name: 'labels', ok: false, said: 'dev-api 0.3.899' }, { name: 'seed', ok: true, said: 's' }], pin: { pin: '0.3.899', reason: 'r' },
  });

  assert.equal(drawn.install, 'Install of 0.3.900: installed by tab-1; first loaded then');
  assert.deepEqual(drawn.checks, [{
    name: 'labels', ok: false, label: 'source labels', said: 'dev-api 0.3.899',
  }, {
    name: 'seed', ok: true, label: 'agents-api\'s seed', said: 's',
  }]);
  assert.equal(drawn.pin, 'Pinned to 0.3.899: r');
  // The template draws them (the section is the owner's: liveMenuView draws nothing for anyone else), and Clear is the
  // hand-off module's.
  const vue = read('components/LiveMenu.vue');

  for (const id of ['dev-menu-live-release', 'dev-menu-live-pin-now', 'dev-menu-live-unpin']) {
    assert.match(vue, new RegExp(`data-testid="${ id }"`), id);
  }
  // Only the lines that say something is wrong: the release's why, its install and its checks are not drawn (2026-11-26).
  for (const id of ['dev-menu-live-release-detail', 'dev-menu-live-release-install', 'dev-menu-live-release-check', 'dev-menu-live-detail', 'dev-menu-live-backends', 'dev-menu-live-pin-note']) {
    assert.doesNotMatch(vue, new RegExp(`data-testid="${ id }"`), id);
  }
  assert.match(vue, /v-if="view\.pin && view\.pinStops"\n\s*size="xs"\n\s*tone="attention"/, 'a pin only when it stops installs');
  assert.match(scriptOf(vue), /import \{ readReleaseRecord, clearReleasePin \} from '\.\.\/release-install';/);
  // The section's own methods, run: Clear once, then the pin read again.
  const dir = freshDir('menu');
  const calls = [];

  globalThis.__p5cPanel = { calls, pin: '0.3.899' };
  for (const file of ['live-menu.mjs', 'release-pin.mjs', 'live-release.mjs', 'live-feed.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, 'admin.mjs'), 'export function isAdminUser() { return true; }');
  fs.writeFileSync(path.join(dir, 'events.mjs'), 'export function watch() { return () => {}; }');
  fs.writeFileSync(path.join(dir, 'api.mjs'), 'export const OUR_VERSION = \'0.3.899\'; export function releasePin() { return Promise.resolve(null); }');
  fs.writeFileSync(path.join(dir, 'channel.mjs'), 'export function switchToLive() {} export function backToStable() {} export function openLiveTab() {} export function reloadPage() {}');
  fs.writeFileSync(path.join(dir, 'constants.mjs'), 'export const DEV_PRODUCT = \'dev\'; export const BLANK_CLUSTER = \'_\'; export const WORKSPACE_ROUTE = \'w\';');
  fs.writeFileSync(path.join(dir, 'settings.mjs'), 'export const settingsSource = { read: false, version: 0, settings: {} };');
  fs.writeFileSync(path.join(dir, 'ui.mjs'), 'export const Box = {}; export const Divider = {}; export const Row = {}; export const Stack = {}; export const UiButton = {}; export const UiDot = {}; export const UiIcon = {}; export const UiLink = {}; export const UiMenuItem = {}; export const UiText = {};');
  fs.writeFileSync(path.join(dir, 'install.mjs'), 'export async function readReleaseRecord() { globalThis.__p5cPanel.calls.push(\'read\'); return { pin: globalThis.__p5cPanel.pin, reason: \'r\', at: \'t\' }; } export async function clearReleasePin() { globalThis.__p5cPanel.calls.push(\'clear\'); globalThis.__p5cPanel.pin = \'\'; await new Promise((resolve) => setTimeout(resolve, 5)); return \'cleared\'; }');
  fs.writeFileSync(path.join(dir, 'menu.mjs'), scriptOf(vue)
    .replace('from \'@shell/store/type-map\';', 'from \'./admin.mjs\';').replace('from \'../events\';', 'from \'./events.mjs\';').replace('from \'../api\';', 'from \'./api.mjs\';')
    .replace('from \'../channel\';', 'from \'./channel.mjs\';').replace('from \'../live-menu.mjs\';', 'from \'./live-menu.mjs\';').replace('from \'../live-release.mjs\';', 'from \'./live-release.mjs\';')
    .replace('from \'../release-install\';', 'from \'./install.mjs\';').replace('from \'../live-feed.mjs\';', 'from \'./live-feed.mjs\';').replace('from \'../config/constants\';', 'from \'./constants.mjs\';')
    .replace('from \'../ui\';', 'from \'./ui.mjs\';').replace('from \'../settings-source\';', 'from \'./settings.mjs\';'));
  globalThis.window = { location: { pathname: '/dashboard/x', search: '' } };
  try {
    const options = (await import(pathToFileURL(path.join(dir, 'menu.mjs')).href)).default;
    const vm = { $emit() {}, $store: { state: { managementReady: true }, getters: {} } };

    Object.assign(vm, options.data.call(vm));
    for (const [name, get] of Object.entries(options.computed)) {
      Object.defineProperty(vm, name, { get: () => get.call(vm) });
    }
    for (const [name, fn] of Object.entries(options.methods)) {
      vm[name] = fn.bind(vm);
    }
    vm.record = { bound: { workspace: 'lte-live', removing: false }, build: { serving: 3, build: 3 }, release: { state: 'rolled-back', version: V, rollback: { to: '0.3.899' } } };
    assert.equal(vm.release.title, 'Rolled back to 0.3.899');
    await vm.readPin();
    assert.equal(vm.pinLine, 'Pinned to 0.3.899: r (t)');
    assert.equal(vm.pinNow, '0.3.899', 'so Clear is offered');
    await vm.readPin();
    assert.deepEqual(calls, ['read'], 'read once per move of the release');
    await Promise.all([vm.unpin(), vm.unpin()]);
    assert.deepEqual(calls, ['read', 'clear', 'read'], 'one Clear, then read again');
    assert.equal(vm.pinLine, '');
    assert.equal(vm.pinNow, '', 'and Clear is not offered again');
  } finally {
    delete globalThis.window;
    delete globalThis.__p5cPanel;
  }
});

test('the sizes: dev-api as sent under its budget and grown by Phase 5c\'s pieces alone; the aggregator and external-services-api untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  assert.equal(JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length - AFTER_P5B_AGGREGATOR, 91_420, 'ui-aggregator-api as the PUT carries it: 580 bytes left of 92,000, untouched (what came after measured out)');
  // Phase 5c changed none of these. What came after it did (tests/after-p5b-share.mjs: the aggregator's secret store
  // owner, external-services-api's review threads, the agent seed's chat read and live guide), and the last one held to
  // Phase 5b's copy, agent-seed.generated.ts, changed for the e2e runner (CLAUDE.dev.md, 2026-11-18), so none is now.
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // About 412,700 since P1 put the settings, a tool's own password and the aggregator's names in (2026-11-28).
  // About 420,000 since Next up's links, milestones and board rule (2026-12-01): its line moved to 425,000.
  // About 438,400 since the Releases page's route (2026-12-04): its line moved to 445,000.
  // About 452,700 since multi-user's route guard (phase 1's P1.1, 2026-12-08): its line moved to 460,000.
  // About 483,000 since multi-user phase 1's second wave (the migrations, the proof's wiring, the tree links; 2026-12-08): its line moved to 495,000.
  // About 499,000 since multi-user phase 1's third wave (the NetworkPolicies, the grants migration, the workspace image's publication; 2026-12-08): its line moved to 515,000.
  // About 515,700 with main's workspace start merged in (2026-12-10): main's own growth (about 4,850, for which main
  // moved its line from 445,000 to 450,000) took it past 515,000, so its line moved by main's same 5,000, to 520,000.
  // About 515,700 before multi-user phase 2, whose plan adds about 65,000 as sent (about 581,000 after it): its line
  // moved to 590,000 (coordinator decision 5, 2026-12-09).
  // Multi-user phase 3 (its decision 11, 2026-12-11): about 593,200 as sent in R1's wave 3, about 607,000 after R1 by its
  // plan's estimate: its line moved to 640,000.
  // Multi-user phase 5 (Q1, 2026-12-12): about 622,100 before phase 5, whose People, projects, PV/PVC, admission, and
  // downstream proof additions put R1 near 653,000 as sent: its line moved to 700,000.
  // Live hooks phase 2 (LH2.0, 2026-12-13): about 669,800 before live hooks phase 2, whose hook store, versioning,
  // validator, rate limiter, private hooks workspace, and guide put dev-api near 710,000 as sent: its line moved to 760,000.
  // The budget is 900,000.
  assert.ok(devApiAsSent() < 760_000, `about 358,600, about 376,300 since the browser contexts and the GitHub sign-in (2026-11-19), about 392,400 since the CLI launch options (2026-11-20), and about 400,100 since the workspace ordering & needs-reviewer stage (2026-11-24), and about 430,000 since the Assistant, its feed and its suggested work (2026-12-02), and about 438,400 since the Releases page (2026-12-04), and about 447,300 since a workspace's start (2026-12-09), about 515,700 before multi-user phase 2, about 581,000 after it (${ devApiAsSent() })`);
  const devSource = devApiSource();
  const share = livedevP5cShare(devSource);

  assert.ok(share > 24_000 && share < 36_000, `Phase 5c's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= LIVEDEV_P5B_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it Phase 5c's`);
  for (const name of ['function releaseVerifyNext(', 'function releaseInstallOf(', 'async function releaseVerifyLook(', 'async function releaseVerifyRestoreLook(', 'async function releaseVerifyShipCheck(']) {
    assert.ok(devSource.includes(name), name);
  }
  // The page's hand-off rules are the bundle's one copy: dev-api reads the record with the page's own reader.
  assert.equal(devSource.split('function releaseInstallOf(').length, 2);
});
