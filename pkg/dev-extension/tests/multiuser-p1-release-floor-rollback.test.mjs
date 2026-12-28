// Multi-user phase 1's floor on the automatic rollback (release-floor.mjs; handoffs/p1-design-b.md): a release that
// fails its checks has run here, so from R1 on nothing older than R1 is gone back to, whatever `listed` or the charts
// index still holds. R1's own failure, pressed from a page that keeps no floor, lands in "no earlier release"; a
// release before R1 rolls back as it always did; phase 1 releases go back to each other. A mutation of
// release-verify.mjs shows the tests fail when the rollback reads the versions as handed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { releaseVerifyRollbackTo, releaseVerifyNext, RELEASE_VERIFY_MS } from '../dev-api/release-verify.mjs';
import { RELEASE_COPY_SERVICES } from '../dev-api/release-copies.mjs';
import { RELEASE_PHASE1_R1 } from '../release-floor.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'release-verify.mjs');
const step = (version, n) => version.replace(/\d+$/, (last) => String(Number(last) + n));
const R1 = RELEASE_PHASE1_R1;
const BEFORE = step(R1, -1);
const OLDER = step(R1, -4);
const AFTER = step(R1, 1);
const LATER = step(R1, 2);
// The charts index, as the owner's runner reads it: every version, before R1 included.
const INDEX = [LATER, AFTER, R1, BEFORE, OLDER];

test('R1 failing goes back to nothing before it, from `listed` or the index; earlier releases and later ones as before', () => {
  assert.equal(releaseVerifyRollbackTo({ version: R1, good: BEFORE, from: BEFORE, versions: [R1, BEFORE] }), '', 'R1\'s own failure');
  assert.equal(releaseVerifyRollbackTo({ version: R1, good: OLDER, from: BEFORE, versions: INDEX }), '', 'the owner\'s runner, from the index');
  // A release before R1 keeps the rule it always had.
  assert.equal(releaseVerifyRollbackTo({ version: BEFORE, good: OLDER, from: '', versions: INDEX }), OLDER);
  // Phase 1 releases go back to each other; one before R1 is passed over for the next candidate.
  assert.equal(releaseVerifyRollbackTo({ version: AFTER, good: R1, from: R1, versions: INDEX }), R1);
  assert.equal(releaseVerifyRollbackTo({ version: LATER, good: BEFORE, from: AFTER, versions: INDEX }), AFTER);
  assert.equal(releaseVerifyRollbackTo({ version: LATER, good: BEFORE, from: OLDER, versions: INDEX }), '');
});

test('the runner says so: R1 failing its checks is unverified with no pin, not pinned to the release before it', () => {
  const now = Date.parse('2026-12-09T20:00:00Z');
  const loadedAt = new Date(now - RELEASE_VERIFY_MS - 1).toISOString();
  const facts = {
    labels:     { ...Object.fromEntries(RELEASE_COPY_SERVICES.map((s) => [s, R1])), 'external-services-api': BEFORE },
    devApi:     [{ pod: 'dev-api-1', ready: true, release: R1 }],
    aggregator: { ready: true, release: R1, error: '' },
    seed:       {
      ok: true, seed: '..2026_12_09_20_00_00.1', sum: { loaded: 'a1', held: 'a1' }, label: R1, error: '',
    },
  };
  const next = releaseVerifyNext({
    release: { state: 'verifying', version: R1 },
    record:  {
      version: R1, purpose: 'release', state: 'installed', by: 'tab', from: BEFORE, at: loadedAt, loadedAt,
    },
    facts,
    now,
    good:     BEFORE,
    versions: INDEX,
  });

  assert.equal(next.release.state, 'unverified');
  assert.equal(next.pin, null);
  assert.match(next.release.why, /There is no earlier release to roll back to/);
});

test('mutation: a rollback that reads the versions as handed in goes back before R1', async() => {
  const source = fs.readFileSync(MODULE, 'utf8');
  const from = '&& offered.includes(candidate)';

  assert.equal(source.split(from).length, 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-release-floor-mutant-'));
  const file = path.join(dir, 'release-verify.mjs');

  fs.writeFileSync(file, source.replace(from, '&& versions.includes(candidate)')
    .replace("'./release-copies.mjs'", `'${ pathToFileURL(path.join(here, '..', 'dev-api', 'release-copies.mjs')).href }'`)
    .replace("'../release-floor.mjs'", `'${ pathToFileURL(path.join(here, '..', 'release-floor.mjs')).href }'`)
    .replace("'../release-track.mjs'", `'${ pathToFileURL(path.join(here, '..', 'release-track.mjs')).href }'`));
  const mutant = await import(pathToFileURL(file).href);

  assert.equal(mutant.releaseVerifyRollbackTo({ version: R1, good: BEFORE, from: BEFORE, versions: [R1, BEFORE] }), BEFORE, 'what the first test refuses');
});
