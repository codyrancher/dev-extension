// The Workspaces page's rows (2026-12-05): which group a workspace is in, whether it holds memory on the node, when it
// last moved, what it is about, and what can be done to it from the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INVENTORY_GROUPS, inventoryGroup, runStateOf, runStateWhat, lastMovedAt, workRefs, inventoryOrder, inventoryActions,
  deleteQuestion, runSummary, workspaceHits, wordsAfterStage, isWorkspaceRow,
} from '../workspace-inventory.mjs';

const leased = (name, over = {}) => ({
  name, state: 'running', replicas: 1, createdAt: '2026-12-01T00:00:00Z', identity: { kind: 'fix', issue: 1, leased: true }, ...over,
});

test('what needs you first, then agents at work, what waits in line, what waits on others, then the rest', () => {
  assert.deepEqual(INVENTORY_GROUPS.map((g) => g.id), ['needs', 'working', 'in-line', 'theirs', 'rest']);
  assert.equal(inventoryGroup({ stage: 'feedback', tone: 'attention' }, 'idle'), 'needs', 'feedback to answer');
  assert.equal(inventoryGroup({ stage: 'assess', tone: 'muted' }, 'idle'), 'needs', 'a stage nothing is moving is yours');
  assert.equal(inventoryGroup({ stage: 'review', tone: 'waiting' }, 'input'), 'needs', 'an agent asking, whatever the stage');
  assert.equal(inventoryGroup({ stage: 'findings', tone: 'attention' }, 'working'), 'working', 'work in flight is not asking for you yet');
  assert.equal(inventoryGroup(null, 'working'), 'working', 'a workspace with no stages and an agent at work');
  assert.equal(inventoryGroup({ stage: 'review', tone: 'waiting' }, 'idle'), 'theirs');
  assert.equal(inventoryGroup({ stage: 'submitted', tone: 'waiting' }, 'none'), 'theirs');
  assert.equal(inventoryGroup({ stage: 'merged', tone: 'green' }, 'idle'), 'rest');
  assert.equal(inventoryGroup(null, 'none'), 'rest');
  assert.equal(inventoryGroup(null, 'input'), 'needs');
});

test('running is an agent in memory (or a dev server of its own), resting is every conversation rested, stopped is the pod', () => {
  const conversations = [
    { id: 'a', workspace: 'lte-issue-1', alive: true, resting: false, state: 'idle' },
    { id: 'b', workspace: 'lte-issue-2', alive: false, resting: true, state: 'idle' },
    { id: 'c', workspace: 'lte-issue-2', alive: true, resting: false, state: 'gone' },
  ];

  assert.deepEqual(runStateOf(leased('lte-issue-1'), conversations), { state: 'running', live: ['a'] }, 'an idle agent still holds memory');
  assert.deepEqual(runStateOf(leased('lte-issue-2'), conversations), { state: 'resting', live: [] });
  assert.deepEqual(runStateOf(leased('lte-issue-3'), conversations), { state: 'resting', live: [] }, 'no conversation at all');
  assert.deepEqual(runStateOf(leased('lte-issue-1', { state: 'stopped' }), conversations), { state: 'stopped', live: [] });
  assert.deepEqual(runStateOf({ name: 'issue-9', state: 'running', identity: { kind: 'fix', issue: 9, leased: false } }, []), { state: 'running', live: [] }, 'its own dev server');
  assert.deepEqual(runStateOf(leased('lte-issue-1'), null), { state: '', live: [] }, 'not heard yet is not a guess');
  assert.deepEqual(runStateOf(leased('lte-issue-1', { state: 'starting' }), conversations), { state: 'starting', live: ['a'] });
  assert.equal(runStateOf(leased('x', { state: 'removing' }), conversations).state, 'removing');
  assert.match(runStateWhat({ state: 'running', live: [] }, { name: 'issue-9', identity: { kind: 'fix', leased: false } }), /dev server/);
  assert.match(runStateWhat({ state: 'resting', live: [] }, leased('x')), /conversation is kept/);
});

test('it last moved when its agent, somebody on its PR or you last did something, or when it was made', () => {
  const ws = leased('lte-issue-1', { createdAt: '2026-12-01T00:00:00Z' });

  assert.equal(lastMovedAt(ws, null, null), Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(lastMovedAt(ws, { othersAt: Date.parse('2026-12-03T00:00:00Z'), spokeAt: Date.parse('2026-12-02T00:00:00Z') }, []), Date.parse('2026-12-03T00:00:00Z'));
  assert.equal(lastMovedAt(ws, null, [
    { workspace: 'lte-issue-1', changedAt: '2026-12-04T10:00:00Z' },
    { workspace: 'lte-issue-2', changedAt: '2026-12-05T10:00:00Z' },
  ]), Date.parse('2026-12-04T10:00:00Z'), 'only its own conversations');
  assert.equal(lastMovedAt({ name: 'x' }, null, null), 0);
});

test('what it is about: owner/name#n off the status links, the issue first with its PR after', () => {
  assert.deepEqual(workRefs([
    { label: 'Issue #18062', url: 'https://github.com/rancher/dashboard/issues/18062' },
    { label: 'PR #19204', url: 'https://github.com/rancher/dashboard/pull/19204' },
  ]).map((r) => r.label), ['rancher/dashboard#18062', 'PR #19204']);
  assert.deepEqual(workRefs([{ label: 'PR #877', url: 'https://github.com/rancher/security-ui-exts/pull/877' }]).map((r) => r.label), ['rancher/security-ui-exts#877'], 'a review is about its PR, in its own repository');
  assert.deepEqual(workRefs([{ label: 'SURE-1234', url: 'https://jira.example/browse/SURE-1234' }]).map((r) => r.label), ['SURE-1234']);
  assert.deepEqual(workRefs([]), []);
  assert.deepEqual(workRefs(undefined), []);
});

test('inside a group: an agent asking first, then what is new to you, then the most recently moved, then by name', () => {
  const rows = [
    { name: 'b', rank: 2, fresh: false, movedAt: 10 },
    { name: 'a', rank: 2, fresh: false, movedAt: 10 },
    { name: 'c', rank: 2, fresh: false, movedAt: 30 },
    { name: 'd', rank: 2, fresh: true, movedAt: 1 },
    { name: 'e', rank: 1, fresh: false, movedAt: 0 },
  ];

  assert.deepEqual(rows.sort(inventoryOrder).map((r) => r.name), ['e', 'd', 'c', 'a', 'b']);
});

test('a row offers what the old table, the workspace page and a conversation tab already do, delete last and red', () => {
  const ids = (run) => inventoryActions(run).map((a) => a.id);

  assert.deepEqual(ids({ state: 'running', live: ['a'] }), ['rest', 'pause', 'delete-divider', 'delete']);
  assert.deepEqual(ids({ state: 'running', live: [] }), ['pause', 'delete-divider', 'delete'], 'a dev server of its own: nothing to rest');
  assert.deepEqual(ids({ state: 'resting', live: [] }), ['pause', 'delete-divider', 'delete']);
  assert.deepEqual(ids({ state: 'stopped', live: [] }), ['start', 'delete-divider', 'delete']);
  assert.deepEqual(ids({ state: 'removing', live: [] }), []);
  const rest = inventoryActions({ state: 'running', live: ['a'] })[0];

  assert.equal(rest.label, 'Stop the agent', 'the name a conversation tab gives it');
  assert.equal(inventoryActions({ state: 'resting', live: [] }).at(-1).danger, true);
  assert.deepEqual(deleteQuestion('Menu stays open'), {
    title: 'Delete the workspace “Menu stays open”?', message: "The PR and the conversations' transcripts stay.", confirmLabel: 'Delete', danger: true,
  }, 'the workspace page asks the same');
});

test('the line about the node counts each state there is', () => {
  assert.equal(runSummary(['running', 'resting', 'resting', 'stopped', '']), '1 running · 2 resting · 1 paused');
  assert.equal(runSummary(['resting']), '1 resting');
  assert.equal(runSummary([]), '');
});

test('one in line has nothing running and no actions of its own, whatever its pod said last; one being deleted is that', () => {
  const line = { id: 'q-1', place: 3 };

  assert.deepEqual(runStateOf(leased('lte-issue-1', { state: 'stopped', line }), []), { state: 'in-line', live: [] });
  assert.deepEqual(runStateOf(leased('lte-issue-1', { state: 'creating', line }), null), { state: 'in-line', live: [] });
  assert.equal(runStateOf(leased('lte-issue-1', { state: 'removing', line }), []).state, 'removing');
  assert.deepEqual(inventoryActions({ state: 'in-line', live: [] }), []);
  assert.equal(runSummary(['running', 'in-line', 'in-line', 'stopped']), '1 running · 2 in line · 1 paused');
});

test('the search and the workspace filter are the nav\'s, shared', () => {
  const ws = { name: 'lte-issue-19380', title: 'Fix the thing', identity: { kind: 'fix', issue: 19380, leased: true } };

  assert.equal(workspaceHits(ws, null, ''), true);
  assert.equal(workspaceHits(ws, null, 'the thing'), true);
  assert.equal(workspaceHits(ws, { pr: 20001 }, '#20001'), true, 'by its PR, which is not in its name');
  assert.equal(workspaceHits(ws, null, 'other'), false);
  assert.equal(wordsAfterStage('Feedback · 6 threads to answer', 'Feedback'), '6 threads to answer');
  assert.equal(wordsAfterStage('Merged', 'Merged'), '');
  const apps = new Map([['lte-workspace', { id: 'lte-workspace', workspace: true }], ['rancher-share', { id: 'rancher-share', workspace: false }]]);

  assert.equal(isWorkspaceRow({ app: 'lte-workspace' }, apps, ['rancher-workspace']), true);
  assert.equal(isWorkspaceRow({ app: 'rancher-share' }, apps, ['rancher-workspace']), false);
  assert.equal(isWorkspaceRow({ app: 'rancher-workspace' }, apps, ['rancher-workspace']), true, 'a name it used to go by');
  assert.equal(isWorkspaceRow({ app: 'gone' }, apps, []), true, 'an App that is gone is still a workspace');
});
