// A PR's CI as a verdict, and one registry of known flakes (2026-11-20): the agents' ci-watch.mjs kept its own
// known-flakes.json, which the review panel's Restart CI could not see. dev-api holds the registry (seeded with
// what that file held), reads a red check's failing assertion from its job log the way ci-watch.mjs does, and
// reruns the failed jobs; the CI chip says when every red check is a known flake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CI_FLAKES_SEED, ciAssertionText, ciFlakeMatch, ciFlakeInvalid, ciRunOf, ciVerdictOf,
} from '../dev-api/ci-flakes.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the failing assertion, read from a job log as ci-watch.mjs reads it', () => {
  const log = '\x1b[31mnoise\x1b[0m\n  Error: Chart \'rancher-gatekeeper\' is missing from the unfiltered catalog index.\n  ✖  opa-gatekeeper.spec.ts\n  ✖  opa-gatekeeper.spec.ts';

  assert.equal(ciAssertionText(log), 'Error: Chart \'rancher-gatekeeper\' is missing from the unfiltered catalog index. | ✖  opa-gatekeeper.spec.ts');
  assert.equal(ciAssertionText(''), '');
});

test('a known flake is its job and its assertion both, as the skills\' file had it', () => {
  const kubewarden = 'e2e-test (admin, @adminUser, @extensions)';

  assert.equal(ciFlakeMatch(CI_FLAKES_SEED, kubewarden, '1) "before all" hook for "Should install Kubewarden"')?.id, 'kubewarden-install');
  assert.equal(ciFlakeMatch(CI_FLAKES_SEED, kubewarden, 'AssertionError: expected 3 to equal 4'), null, 'the same job failing for another reason is not the flake');
  assert.equal(ciFlakeMatch(CI_FLAKES_SEED, 'unit-test', 'Should install Kubewarden'), null);
  assert.equal(ciFlakeMatch([{ job: '(', assertion: '.' }], 'x', 'y'), null, 'a bad pattern matches nothing');
});

test('an entry is two patterns that compile', () => {
  assert.equal(ciFlakeInvalid({ job: '^e2e', assertion: 'Timed out' }), '');
  assert.match(ciFlakeInvalid({ job: '(', assertion: 'x' }), /not a regular expression that compiles/);
  assert.match(ciFlakeInvalid({ job: '^e2e' }), /`assertion` is a regular expression/);
});

test('the verdict', () => {
  assert.equal(ciRunOf('https://github.com/rancher/dashboard/actions/runs/44724771485/job/136261944365'), '44724771485');
  assert.deepEqual(ciVerdictOf({ pending: 0, failing: 1, total: 39 }, [{ flake: { id: 'k' } }]), {
    state: 'failing', flakesOnly: true, pending: 0, total: 39,
  });
  assert.equal(ciVerdictOf({ pending: 0, failing: 1, total: 39 }, [{ flake: null }]).flakesOnly, false);
  assert.equal(ciVerdictOf({ pending: 2, failing: 0, total: 39 }).state, 'pending');
  assert.equal(ciVerdictOf({ pending: 0, failing: 0, total: 39 }).state, 'green');
  assert.equal(ciVerdictOf(null).state, 'none');
});

test('dev-api: the verdict, the rerun counting the flakes it reruns, the registry, and the page using them', () => {
  const server = read('dev-api/server.mjs');
  const store = read('dev-api/tours-flakes.mjs');

  assert.match(server, /\['GET', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/ci\\\/verdict\$\//);
  assert.match(store, /path: `\/repos\/\$\{ repo \}\/actions\/runs\/\$\{ run \}\/rerun-failed-jobs`/);
  assert.match(store, /await ciFlakeSeen\(id, \{ repo, pr: num \}\)/);
  assert.match(store, /return Array\.isArray\(doc\?\.flakes\) \? doc\.flakes : CI_FLAKES_SEED;/, 'seeded until written');
  assert.ok(uiAggDevApiAllowed('POST', '/my-work/pr/rancher/dashboard/19838/ci/rerun'));
  assert.ok(!uiAggDevApiAllowed('POST', '/ci/flakes'), 'the registry is triage\'s, not a page\'s');
  assert.match(read('components/WorkspaceRail.vue'), /label: `Checks \$\{ ci\.failing \} failing\$\{ read\?\.flakesOnly \? ' · known flake' : '' \}`,/);
});
