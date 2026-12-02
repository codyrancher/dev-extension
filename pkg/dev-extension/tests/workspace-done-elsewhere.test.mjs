// A fix workspace whose issue was fixed without it (next-up.mjs workspaceItems `issueDone`): no card, as once its own
// pull request merged (rancher/dashboard#20010, 2026-12-01: the project bot's backport merged, the workspace's commit
// never pushed, and the card said "Finished work with no PR · Read the change").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceItems } from '../next-up.mjs';

const workspaces = [{ name: 'lte-issue-20010', repo: 'rancher/dashboard' }];
const statuses = { 'lte-issue-20010': { kind: 'fix', stage: 'code', agent: 'finished', title: 'Fix #20010' } };

test('its issue\'s code not done: the finished work is still the person\'s to turn into a PR', () => {
  assert.deepEqual(workspaceItems({ workspaces, statuses }).map((i) => i.task), ['no-pr']);
  assert.deepEqual(workspaceItems({ workspaces, statuses, issueDone: () => false }).map((i) => i.task), ['no-pr']);
});

test('its issue\'s code done elsewhere: no card; asked with the workspace', () => {
  const asked = [];

  assert.deepEqual(workspaceItems({ workspaces, statuses, issueDone: (w) => asked.push(w.name) > 0 }), []);
  assert.deepEqual(asked, ['lte-issue-20010']);
  const stalled = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], stage: 'assess' } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: stalled, issueDone: () => true }), [], 'nor a stalled card');
});

test('a workspace with its own pull request is that pull request\'s, whatever its issue', () => {
  const withPr = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], stage: 'feedback', pr: 20012 } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: withPr, issueDone: () => true }).map((i) => i.task), ['fix-feedback']);
});
