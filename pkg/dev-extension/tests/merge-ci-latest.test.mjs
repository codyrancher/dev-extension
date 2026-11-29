// Merge refused rancher/dashboard#19879 as "CI is red" (2026-11-19) while the CI beside the button read
// passing and GitHub's page agreed. Its Description check failed twice, then passed after the
// description was fixed; every edit of a pull request's body runs that workflow again, and GitHub's
// check-runs list for the commit keeps every run. The CI shown counted the newest run of each check;
// Merge counted them all. Both read ci-runs.mjs now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ciFromRest, latestRuns } from '../ci-runs.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const run = (name, conclusion, completedAt, status = 'completed') => ({
  name, status, conclusion, completed_at: completedAt, started_at: completedAt,
});

// #19879's head commit, as GitHub listed it: the oldest Description runs failed, the newest passed.
const PR_19879 = {
  check_runs: [
    run('Description', 'success', '2026-11-19T02:01:21Z'),
    run('Description', 'success', '2026-11-19T02:01:19Z'),
    run('Description', 'failure', '2026-11-19T01:33:34Z'),
    run('Description', 'failure', '2026-11-19T01:25:20Z'),
    run('Linked Issue', 'success', '2026-11-19T02:01:21Z'),
    run('agent', 'skipped', '2026-11-19T02:01:13Z'),
  ],
};

test('a check that failed and then passed is a pass, as GitHub shows it', () => {
  assert.deepEqual(ciFromRest(PR_19879, { statuses: [] }), {
    pending: 0, failing: 0, total: 3, failingUrl: null,
  });
  assert.equal(latestRuns(PR_19879).find((r) => r.name === 'Description').conclusion, 'success');
});

test('one whose newest run failed, or is running again, still stops a merge', () => {
  const failedLast = { check_runs: [run('Description', 'success', '2026-11-19T01:00:00Z'), run('Description', 'failure', '2026-11-19T02:00:00Z')] };
  const rerunning = { check_runs: [run('build', 'failure', '2026-11-19T01:00:00Z'), run('build', null, '2026-11-19T02:00:00Z', 'in_progress')] };

  assert.equal(ciFromRest(failedLast, null).failing, 1);
  assert.equal(ciFromRest(rerunning, null).pending, 1);
  assert.equal(ciFromRest(rerunning, null).failing, 0);
});

test('Merge and the CI shown read the same rule', () => {
  const reviews = read('reviews.ts');
  const merge = reviews.slice(reviews.indexOf('export async function mergePr('), reviews.indexOf('export interface MergeStep'));

  assert.match(reviews, /import \{ ciFromRest \} from '\.\/ci-runs\.mjs';/);
  assert.match(merge, /const ci = ciFromRest\(checks, status\);\n\n\s+if \(ci\?\.failing\) \{\n\s+throw new Error\('Checks are failing on this PR\. Fix or re-run them first\.'\);/);
  assert.doesNotMatch(merge, /check_runs/, 'never every run the commit has had');
  assert.match(read('ext-api/github-store.mjs'), /^import \{ latestRuns, ciFromRest \} from '\.\.\/ci-runs\.mjs';$/m);
  assert.doesNotMatch(read('ext-api/github-store.mjs'), /export function (latestRuns|ciFromRest)\(/, 'one copy');
});
