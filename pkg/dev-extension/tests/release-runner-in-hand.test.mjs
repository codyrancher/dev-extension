// A ship while the release before it is still on its way to the pages (dev-api/release-runner.mjs,
// releaseRunnerView): /live's release keeps that release's state, so the admin pages - which install on
// `ready` (release-install.mjs) - still install it, and the sha shipped behind it is said in `pending`.
// On 2026-11-18 0.3.822, shipped while 0.3.821 was `ready`, turned the state to `waiting` and held 0.3.821
// out of every install, while 0.3.822 waited for 0.3.821 to be installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { releaseRunnerView } from '../dev-api/release-runner.mjs';
import { releaseInstallWanted } from '../release-install.mjs';

const SHA = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const pending = { sha: NEXT, workspace: 'lte-live', at: '2026-11-18T17:42:32.188Z', state: 'pending', version: '0.3.822', why: '0.3.821 is still being installed and checked (ready): 0.3.822 waits for it.' };
const view = (release) => releaseRunnerView({ state: { shipped: [pending], release: { version: '0.3.821', sha: SHA, ...release } } });

test('a release still in hand keeps its state with a ship waiting behind it, and the pages still install it', () => {
  const ready = view({ state: 'ready' });

  assert.equal(ready.state, 'ready');
  assert.equal(ready.version, '0.3.821');
  assert.equal(ready.pending.version, '0.3.822', 'the one behind is still said');
  assert.deepEqual(releaseInstallWanted(ready), { version: '0.3.821', purpose: 'release' });
  for (const state of ['published', 'installing', 'verifying', 'rolling-back']) {
    assert.equal(view({ state }).state, state, state);
  }
});

test('once the release is done with, or there is none, a ship waiting is said as before', () => {
  for (const state of ['verified', 'failed', 'skipped', 'rolled-back', 'unverified', 'install-failed']) {
    assert.equal(view({ state }).state, 'waiting', state);
  }
  assert.equal(releaseRunnerView({ state: { shipped: [pending] } }).state, 'waiting');
  assert.equal(releaseRunnerView({ state: { shipped: [{ ...pending, version: undefined }] } }).state, 'queued');
  // A build in progress is a build, whatever waits behind it.
  assert.equal(releaseRunnerView({ state: { shipped: [pending], release: { state: 'ready', version: '0.3.821' } }, lock: { version: '0.3.822' } }).state, 'building');
});
