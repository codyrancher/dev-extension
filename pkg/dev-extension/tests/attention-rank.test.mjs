// The nav's order inside each section: what needs me most first. See attentionRank in stage-derive.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attentionRank, ATTENTION_RANK, reviewWork, fixWork, STAGE_TONE,
} from '../stage-derive.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const { asking, mine, theirs, moving, done } = ATTENTION_RANK;

test('a question first, then mine to move on, then somebody else\'s, then in motion or unclear, then approved', () => {
  assert.deepEqual([asking, mine, theirs, moving, done], [1, 2, 3, 4, 5]);

  assert.equal(attentionRank({ agent: 'input', tone: 'waiting', stage: 'review' }), asking);
  assert.equal(attentionRank({ agent: 'input', tone: 'green', stage: 'approved' }), asking, 'a question blocks whatever the stage says');

  assert.equal(attentionRank({ agent: 'finished', tone: 'attention', stage: 'findings' }), mine, 'the agent is done; the next step is mine');
  assert.equal(attentionRank({ agent: 'none', tone: 'attention', stage: 'feedback' }), mine);
  assert.equal(attentionRank({ agent: 'idle', tone: 'attention', stage: 'draft' }), mine);

  assert.equal(attentionRank({ agent: 'none', tone: 'waiting', stage: 'review' }), theirs, 'waiting for a reviewer');
  assert.equal(attentionRank({ agent: 'idle', tone: 'waiting', stage: 'submitted' }), theirs, 'waiting for the developer');
  assert.equal(attentionRank({ agent: 'none', tone: 'waiting', stage: 'bug-waiting' }), theirs, 'waiting for the reporter');

  assert.equal(attentionRank({ agent: 'working', tone: 'attention', stage: 'feedback' }), moving, 'an agent at work on it is not mine yet');
  assert.equal(attentionRank({ agent: 'idle', tone: 'working', stage: 'agent' }), moving, 'a pass still running');
  assert.equal(attentionRank({ agent: 'none', tone: 'muted', stage: 'code' }), mine, 'idle with no PR yet: needs my attention to progress');
  assert.equal(attentionRank({ agent: 'none', tone: 'muted', stage: '' }), moving);
  assert.equal(attentionRank(null), moving, 'not read yet');

  assert.equal(attentionRank({ agent: 'none', tone: 'green', stage: 'approved' }), done);
  assert.equal(attentionRank({ agent: 'working', tone: 'green', stage: 'merged' }), done, 'approved is last even with an agent in it');
  assert.equal(attentionRank({ agent: 'none', tone: 'muted', stage: 'merged' }), done, 'closed');
  assert.equal(attentionRank({ agent: 'none', tone: 'green', stage: 'bug-prioritized' }), done);
});

test('every stage the rail derives lands in the rank its words say', () => {
  const pr = (meta = {}, more = {}) => ({ meta: { author: 'dev', ...meta }, viewer: 'me', ...more });

  assert.equal(attentionRank(fixWork(pr({ draft: true }), 'finished')), mine, 'a draft to mark ready');
  assert.equal(attentionRank(fixWork(pr(), 'none')), mine, 'in review with no reviewer assigned needs attention');
  assert.equal(fixWork(pr(), 'none').stageLabel, 'Needs reviewer');
  assert.equal(attentionRank(fixWork(pr({ reviewers: ['alice'] }), 'none')), theirs, 'waiting for an assigned reviewer');
  assert.equal(attentionRank(fixWork(pr({ approved: true }), 'none')), done, 'approved');
  assert.equal(attentionRank(fixWork(null, 'none')), mine, 'idle with no PR yet needs attention');
  assert.equal(attentionRank(reviewWork(pr({ approved: true }), 'none')), done);
  assert.equal(attentionRank(reviewWork(pr(), 'none')), mine, 'not started needs attention');
  // Each stage in its own tone, as a stored stage with no derived words is drawn.
  for (const [stage, tone] of Object.entries(STAGE_TONE)) {
    const rank = attentionRank({ agent: 'none', tone, stage });

    assert.equal(rank, { attention: mine, waiting: theirs, muted: mine, green: done }[tone], `${ stage } (${ tone })`);
  }
});

test('the nav sorts each section by it, NEW first inside a rank, then the list\'s own order', () => {
  const sidebar = source('components/DevSidebar.vue');
  const rows = sidebar.slice(sidebar.indexOf('    rowsFor(workspaces) {'), sidebar.indexOf('    rowLabel(workspace'));

  assert.match(rows, /attentionRank\(this\.statuses\[workspace\.name\]\)/);
  assert.match(rows, /\.sort\(\(a, b\) => a\.rank - b\.rank \|\| Number\(b\.fresh\) - Number\(a\.fresh\) \|\| a\.at - b\.at\)/, 'NEW first inside a rank');
  assert.match(rows, /fresh: this\.isUnread\(workspace\)/);
  assert.match(rows, /unread: this\.isUnread\(workspace\),/, 'the badge and the order read the same thing');
  // Every section is built by rowsFor, so every section is in that order.
  assert.match(sidebar, /rows: this\.rowsFor\(workspaces\.filter\(\(workspace\) => roleOf\(workspace\) === role\.id\)\)/);
});
