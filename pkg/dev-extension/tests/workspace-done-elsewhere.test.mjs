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

// Its issue closed (the status's `issueState`, dev-api's status tick): rancher/dashboard#20010 closed on 2026-12-08, left
// the queue's open assigned issues that `issueDone` reads, and "Read the change" came back (backport-done spec v1).
test('its issue closed, whatever closed it: no card, though nothing says its code is done; nor a stalled one', () => {
  const closed = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], issueState: 'closed' } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: closed, issueDone: () => false }), []);
  const stalled = { 'lte-issue-20010': { ...closed['lte-issue-20010'], stage: 'assess' } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: stalled, issueDone: () => false }), [], 'nor a stalled card');
});

test('its issue open, or its state not read yet, and its code not done: the card stays', () => {
  for (const issueState of ['open', '', undefined]) {
    const shown = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], issueState } };

    assert.deepEqual(workspaceItems({ workspaces, statuses: shown, issueDone: () => false }).map((i) => i.task), ['no-pr'], String(issueState));
  }
});

test('with a pull request of its own, its issue closed: that pull request\'s card, as before', () => {
  const withPr = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], stage: 'feedback', pr: 20012, issueState: 'closed' } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: withPr, issueDone: () => false }).map((i) => i.task), ['fix-feedback']);
  // A stage held by hand: a pull request never derives assess or code (stage-derive.mjs fixWork), so this is the only way
  // its own pull request's workspace can be stalled; it is, closed issue or not.
  const held = { 'lte-issue-20010': { ...statuses['lte-issue-20010'], stage: 'code', pr: 20012, issueState: 'closed' } };

  assert.deepEqual(workspaceItems({ workspaces, statuses: held, issueDone: () => false }).map((i) => i.task), ['stalled']);
});
