// 0.3.889 (2026-12-07) failed its checks half installed, and the rollback after it was reported broken for an hour after
// it had come right. Three rules keep that from happening again:
//   1. An update rolls the agent pod after the services (main.ts, install-state.ts): rolled first, it took down a page
//      driven from inside it after external-services-api and before dev-api and ui-aggregator-api.
//   2. A tab that upgrades back to the release it already runs runs its installers again before it says the rollback
//      loaded (release-install.ts, release-install.mjs): its installers ran before the pin, so 0.3.889's
//      external-services-api and seed stayed until another page loaded, after the checks had given up.
//   3. A rollback that failed its checks is checked again every minute, and settles as rolled back once they pass
//      (dev-api/release-verify.mjs, server.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { releaseInstallRerunDue } from '../release-install.mjs';
import {
  releaseVerifyNext, releaseVerifyRechecks, releaseVerifyTarget, RELEASE_VERIFY_MS, RELEASE_VERIFY_RECHECK_MS, RELEASE_VERIFY_SETTLING,
} from '../dev-api/release-verify.mjs';
import { RELEASE_COPY_SERVICES } from '../dev-api/release-copies.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const body = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

test('an update rolls the agent pod after the services installer; a setup makes it at once', () => {
  const main = read('main.ts');
  const agent = body(main, 'whenInstallAllowed(async() => {', 'await ensureAgent();');

  assert.match(agent, /if \(!\(await whenClusterChecked\(\)\)\) \{\s+return;\s+\}/);
  assert.match(agent, /if \(!setupRunning\(\)\) \{\s+await whenServicesInstalled\(AGENT_AFTER_SERVICES_MS\);\s+\}/, 'waits, outside a setup');
  assert.match(main, /const AGENT_AFTER_SERVICES_MS = 3 \* 60_000;/, 'bounded: a hung install never keeps the agent from being made');

  const state = read('install-state.ts');

  assert.match(state, /export function whenServicesInstalled\(ms: number\): Promise<void> \{\s+return Promise\.race\(\[servicesInstalled, new Promise<void>\(\(resolve\) => setTimeout\(resolve, ms\)\)\]\);/);
  assert.match(state, /export function setupRunning\(\): boolean \{\s+return !!installState\.setupStartedAt && !installState\.setupDoneAt;/);

  // Settled after ensureWorkspaceApi (external-services-api, dev-api, ui-aggregator-api), and where the install stops early.
  const install = body(read('api-bootstrap.ts'), 'export async function installDevResources(', '\n}\n');

  assert.ok(install.indexOf('resolveServicesInstalled();', install.indexOf('await ensureWorkspaceApi().then(')) > install.indexOf('await ensureWorkspaceApi().then('));
  assert.match(install, /resolveClusterChecked\(false\);\s+resolveServicesInstalled\(\);/, 'a refused cluster check settles it too');
});

test('the tab that upgrades back to the release it runs runs its installers again, once, before saying it loaded', () => {
  const at = '2026-12-07T16:22:50.470Z';
  const installed = Date.parse(at);
  const rollback = { version: '0.3.888', purpose: 'rollback', state: 'installed', at };

  assert.equal(releaseInstallRerunDue(rollback, installed - 60_000), true, 'open before the rollback was installed');
  assert.equal(releaseInstallRerunDue(rollback, installed + 1_000), false, 'loaded after it: its installers just ran');
  assert.equal(releaseInstallRerunDue({ ...rollback, purpose: 'release' }, installed - 60_000), false, 'a release is not judged');
  assert.equal(releaseInstallRerunDue({ ...rollback, at: '' }, installed - 60_000), false);
  assert.equal(releaseInstallRerunDue(rollback, 0), false);

  const say = body(read('release-install.ts'), 'async function sayLoaded(', '\nfunction lookAgainAt(');
  const rerun = say.indexOf('releaseInstallRerunDue(record, performance.timeOrigin)');

  assert.ok(rerun > 0 && rerun < say.indexOf('await installersRan(again)') && say.indexOf('await installersRan(again)') < say.indexOf('ranAt: new Date().toISOString()'), 'before ranAt starts the ten minutes');
  assert.match(say, /!rerunsMade\.has\(rerun\) && releaseInstallRerunDue\(record, performance\.timeOrigin\);[\s\S]*if \(again\) \{\s+rerunsMade\.add\(rerun\);/, 'once per install');
  assert.match(body(read('release-install.ts'), 'async function installersRan(', '\n}\n'), /import\(\/\* webpackMode: "eager" \*\/ '\.\/install-rerun'\)\.then\(\(\{ rerunInstallers \}\) => rerunInstallers\(\)\)/);
  assert.match(read('install-rerun.ts'), /forgetReleasePin\(\);\s+await rerunInstall\(\)\.catch\(\(\) => undefined\);\s+await ensureAgent\(\)\.catch\(\(\) => undefined\);/, 'the pin read again, the services, then the agent');
  assert.match(read('install-state.ts'), /export async function rerunInstall\(\): Promise<void> \{\s+await retryHandler\?\.\(\);\s+\}/, 'no Retry setup extras');
});

test('a rollback that failed its checks is checked every minute, and settles as rolled back once they pass', () => {
  const now = Date.parse('2026-12-07T17:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  const install = {
    version: '0.3.888', purpose: 'rollback', state: 'installed', by: 'tab', at: iso(now - 40 * 60_000), loadedAt: iso(now - 38 * 60_000),
  };
  const failed = {
    state: 'rollback-failed', version: '0.3.889', rollback: { to: '0.3.888', reason: 'labels', at: iso(now - 45 * 60_000) }, install, finishedAt: iso(now - 28 * 60_000),
  };
  const facts = (label) => ({
    labels:     Object.fromEntries(RELEASE_COPY_SERVICES.map((s) => [s, s === 'external-services-api' ? label : '0.3.888'])),
    devApi:     [{ pod: 'dev-api-1', ready: true, release: '0.3.888' }],
    aggregator: { ready: true, release: '0.3.888', error: '' },
    seed:       { ok: true, seed: '..2026_12_07_16_40_00.1', sum: { loaded: 'a1', held: 'a1' }, label: '0.3.888', error: '' },
  });

  assert.equal(releaseVerifyRechecks(failed), true);
  assert.deepEqual(releaseVerifyTarget(failed), { version: '0.3.888', purpose: 'rollback' });
  assert.equal(RELEASE_VERIFY_SETTLING.includes('rollback-failed'), false, 'it never holds up the next release');
  assert.equal(releaseVerifyRechecks({ ...failed, install: { ...install, state: 'failed' } }), false, 'an upgrade back that failed is not checked');
  assert.equal(releaseVerifyRechecks({ ...failed, state: 'rolled-back' }), false);

  // Still failing: the same state, looked at again in a minute, nothing logged, the time it failed kept.
  let next = releaseVerifyNext({ release: failed, record: install, facts: facts('0.3.889'), now });

  assert.equal(next.release.state, 'rollback-failed');
  assert.equal(next.again, RELEASE_VERIFY_RECHECK_MS);
  assert.equal(next.said, '');
  assert.equal(next.release.finishedAt, failed.finishedAt);

  // Passing now: rolled back, and the pinned release is good.
  next = releaseVerifyNext({ release: failed, record: install, facts: facts('0.3.888'), now });
  assert.equal(next.release.state, 'rolled-back');
  assert.equal(next.good, '0.3.888');
  assert.equal(next.again, 0);

  // The first failure still says so once, and asks for the next look.
  const rolling = { ...failed, state: 'rolling-back', finishedAt: '' };

  next = releaseVerifyNext({ release: rolling, record: { ...install, loadedAt: iso(now - RELEASE_VERIFY_MS - 1) }, facts: facts('0.3.889'), now });
  assert.equal(next.release.state, 'rollback-failed');
  assert.equal(next.said, 'the rollback to 0.3.888 did not take');
  assert.equal(next.again, RELEASE_VERIFY_RECHECK_MS);

  // dev-api's look takes it: the settling states or a failed rollback that is checked again.
  assert.match(read('dev-api/server.mjs'), /if \(!release \|\| !\(RELEASE_VERIFY_SETTLING\.includes\(release\.state\) \|\| releaseVerifyRechecks\(release\)\)\) \{/);
});
