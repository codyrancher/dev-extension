// In review, CI's colour (2026-11-20): a fix waiting for its reviewer read "waiting for a reviewer" in the waiting
// colour whatever its checks did. CI running is blue, as an agent at work; CI that failed is orange, as an agent's
// question - the person's to act on, and first in the nav.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixWork, attentionRank, ATTENTION_RANK, CHECKS_LABEL } from '../stage-derive.mjs';
import { stageFacts } from '../stage-facts.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pr = (ci, extra = {}) => ({
  meta: { number: 7, state: 'OPEN', reviewers: ['alice'], ...(ci ? { ci } : {}), ...extra }, reviews: [], threads: [], discussion: [], reviewComments: [],
});

test('In review takes its colour from CI: running is working, failed is asking, done is waiting (or attention without a reviewer)', () => {
  assert.deepEqual(fixWork(pr({ pending: 12, failing: 0, total: 40 }), 'none'), { label: 'Checks 12 running', tone: 'working', stage: 'review' });
  assert.deepEqual(fixWork(pr({ pending: 3, failing: 1, total: 40 }), 'none'), { label: '1 check failing', tone: 'asking', stage: 'review' }, 'red wins over running');
  assert.deepEqual(fixWork(pr({ pending: 0, failing: 0, total: 40 }), 'none'), { label: 'waiting for a reviewer', tone: 'waiting', stage: 'review' });
  assert.deepEqual(fixWork(pr({ pending: 0, failing: 0, total: 40 }, { reviewers: [] }), 'none'), {
    label: 'needs a reviewer', tone: 'attention', stage: 'review', stageLabel: 'Needs reviewer',
  }, 'no reviewer assigned needs attention');
  assert.equal(fixWork(pr(), 'none').tone, 'waiting', 'no checks read yet');
  assert.equal(fixWork(pr({ pending: 1, failing: 0, total: 1 }), 'working').tone, 'working', 'an agent at work is still its own');
});

test('a failed CI goes to the top with an agent\'s question, and the dot says why', () => {
  assert.equal(attentionRank(fixWork(pr({ pending: 0, failing: 2, total: 40 }), 'none')), ATTENTION_RANK.asking);
  assert.equal(attentionRank(fixWork(pr({ pending: 5, failing: 0, total: 40 }), 'none')), ATTENTION_RANK.moving);
  const status = fs.readFileSync(path.join(PKG, 'workspace-status.ts'), 'utf8');

  assert.match(status, /if \(CHECKS_LABEL\.test\(status\.label \|\| ''\)\) \{\n\s+return status\.tone === 'asking' \? `\$\{ status\.label \}: restart them or fix them`/);
});

test('a draft whose checks fail says so, as My Work does, rather than to read it and mark it ready', () => {
  const draft = (ci) => fixWork(pr(ci, { draft: true }), 'none');

  assert.deepEqual(draft({ pending: 0, failing: 2, total: 40 }), { label: '2 checks failing', tone: 'asking', stage: 'draft' });
  assert.deepEqual(draft({ pending: 0, failing: 0, total: 40 }), { label: 'read it and mark it ready', tone: 'attention', stage: 'draft' });
  // Until the store has the pull request the status's own words stand in, a dev-api of the release before's too.
  for (const label of ['1 check failing', '3 checks failing', 'Checks 3 failing', 'CI 3 failing']) {
    assert.ok(CHECKS_LABEL.test(label), label);
    assert.equal(stageFacts({ status: { kind: 'fix', stage: 'draft', pr: 7, label } }).ci, 'failing', label);
  }
  assert.equal(stageFacts({ status: { kind: 'fix', stage: 'review', pr: 7, label: 'Checks 3 running' } }).ci, '');
});
