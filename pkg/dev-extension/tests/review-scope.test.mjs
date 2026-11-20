// The review buttons ask dev-api first (2026-11-20): the same button was pressed two to four times on
// unchanged PRs, an agent started and paid for each. dev-api says whether anything landed, or anybody else
// said anything, since the last review (review-scope.mjs); the page asks before starting one anyway.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reviewScopeOf } from '../dev-api/review-scope.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const detail = (more = {}) => ({
  meta:           { headSha: 'abc123' },
  commits:        [{ sha: 'abc123', date: '2026-11-19T10:00:00Z' }],
  reviews:        [{ author: 'me', state: 'COMMENTED', submittedAt: '2026-11-19T12:00:00Z' }],
  discussion:     [],
  reviewComments: [{ author: 'me', createdAt: '2026-11-19T12:00:00Z' }],
  ...more,
});
const run = { state: 'complete', startedAt: '2026-11-19T11:00:00Z' };

test('nothing since: no commit, nobody else\'s word, since the later of the run and your own review', () => {
  assert.deepEqual(reviewScopeOf(detail(), run, 'me'), {
    unchanged: true, since: '2026-11-19T12:00:00.000Z', by: 'review', commits: 0, comments: 0, reviews: 0, head: 'abc123',
  });
  assert.equal(reviewScopeOf(detail({ reviews: [] }), run, 'me').by, 'run');
});

test('something to read: a commit landed (a rebase too), somebody commented, or somebody else reviewed', () => {
  assert.equal(reviewScopeOf(detail({ commits: [{ date: '2026-11-19T13:00:00Z' }] }), run, 'me').commits, 1);
  assert.equal(reviewScopeOf(detail({ discussion: [{ author: 'dev', createdAt: '2026-11-19T13:00:00Z' }] }), run, 'me').unchanged, false);
  assert.equal(reviewScopeOf(detail({ reviews: [...detail().reviews, { author: 'other', submittedAt: '2026-11-19T14:00:00Z' }] }), run, 'me').reviews, 1);
});

test('no review yet, or only one that did not finish: always worth running', () => {
  assert.equal(reviewScopeOf(detail({ reviews: [] }), null, 'me').unchanged, false);
  assert.equal(reviewScopeOf(detail({ reviews: [] }), { state: 'failed', startedAt: '2026-11-19T11:00:00Z' }, 'me').unchanged, false);
});

test('both review buttons ask before starting an agent, and a failed read never stops one', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /async startReview\(\) \{[\s\S]{0,200}if \(!await this\.reviewWorthStarting\(this\.pr\)\) \{/);
  assert.match(rail, /async reviewAgain\(\) \{\n\s+if \(!await this\.reviewWorthStarting\(this\.status\?\.pr \|\| this\.pr\)\) \{/);
  assert.match(rail, /const scope = pr \? await reviewScope\(pr, this\.repo\)\.catch\(\(\) => null\) : null;\n\n\s+if \(!scope\?\.unchanged\) \{\n\s+return true;/);
  assert.match(rail, /confirmLabel: 'Review anyway',/);
  assert.match(read('dev-api/server.mjs'), /\['GET', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/review-scope\$\/, async\(m, url\) => \{/);
});

test('the PR context asks for less: only the fields named, and nothing at all when nothing has moved (2026-11-20)', () => {
  const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');
  const ctx = server.slice(server.indexOf('async function prContext('), server.indexOf('\n}\n', server.indexOf('async function prContext(')));

  assert.match(ctx, /const rev = `\$\{ item\.rev \|\| 0 \}\.\$\{ reviewDocs\.doc\(repo, num\)\.rev \}`;\n\n\s+if \(params\?\.get\('since'\) === rev\) \{\n\s+return \{ unchanged: true, rev \};/);
  assert.match(ctx, /throw failure\(400, `No such field: \$\{ unknown\.join\(', '\) \}\. The fields are/);
  assert.match(ctx, /const want = \(field\) => !fields\.length \|\| fields\.includes\(field\);/, 'no fields: the whole answer, as before');
});
