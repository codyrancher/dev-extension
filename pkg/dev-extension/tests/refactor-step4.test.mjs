// Step 4 of the data-model refactor: dead and per-tab paths deleted, pod names memoised, the
// sidebar's sweep trimmed (docs/data-model/refactor-plan.md, proposed-model.md §6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionOf } from '../dev-api/automation-rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');

/** One top-level function of a file, from its first line to the `}` that closes it. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 3);
}

// ── 1. The review-claim path ─────────────────────────────────────────────────────────────────

test('no run is ever a review, so the claim path that started them from a tab is gone', () => {
  for (const action of ['review', 'agent', undefined]) {
    assert.equal(actionOf({ action }), 'agent', `${ action } runs as an agent`);
  }
  assert.equal(actionOf({ action: 'script' }), 'script');

  for (const gone of ['claimableReviews', 'claimAutoRun', 'reportAutoRun', 'startWaitingReviews', 'startReviewHere', 'REVIEW_CLAIM_', '/automations/claims', '/claim', 'needsDashboard']) {
    assert.ok(!server.includes(gone), `dev-api has no ${ gone }`);
  }
  const defs = source('agent-defs.ts');

  assert.doesNotMatch(defs, /tickAgents|claimReviews|startPrReview/);
  assert.doesNotMatch(source('components/DevSidebar.vue'), /tickAgents/);
  assert.doesNotMatch(source('components/automations/RunLog.vue'), /needsDashboard/);
});

test('a review run left on the disk from before is settled like any run that never started', async() => {
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  const runs = [
    { id: 'r1', kind: 'review', state: 'requested', startedAt: old, needsDashboard: true, note: '' },
    { id: 'r2', kind: 'review', state: 'starting', startedAt: new Date().toISOString(), note: '' },
  ];
  const updates = [];
  const settle = new Function(
    'autoRunNames', 'autoRuns', 'autoPath', 'updateAutoRun', 'LIVE_RUN_STATES',
    `${ fnOf(server, 'async function settleAutoRuns() {') }\nreturn settleAutoRuns;`,
  )(
    () => ['nightly'],
    () => runs,
    () => '/nowhere',
    (name, id, change) => updates.push({ id, ...change }),
    new Set(['requested', 'starting', 'running', 'waiting']),
  );

  await settle();
  assert.deepEqual(updates.map((u) => [u.id, u.state]), [['r1', 'failed']], 'the old one fails; the new one is left its five minutes');
});

// ── 2. /workspaces/coded ─────────────────────────────────────────────────────────────────────

test('the tab no longer asks dev-api which checkouts have commits; dev-api\'s statuses carry it', () => {
  const statuses = source('workspace-status.ts');

  assert.ok(!server.includes('/workspaces/coded') && !server.includes('workspaces\\/coded'), 'no route, no OpenAPI entry');
  assert.doesNotMatch(statuses, /refreshCoded|\/workspaces\/coded|CODED_EVERY_MS/);
  // What is left reads `coded` only where this tab derives the stage itself, fed by the page's own git.
  assert.equal((statuses.match(/coded\[name\] \|\| false/g) || []).length, 3);
  assert.match(source('workspace-rail.ts'), /noteCoded\(workspace, /);
  // And dev-api still reads it off the disk for every workspace, into the statuses it pushes.
  assert.match(server, /const state = branchState\(WORKSPACES_ROOT, w\.name, \{ fs, path \}\);/);
  assert.match(server, /fixWork\(pr \? i\.detail : null, agent, !!i\.coded\)/);
});
