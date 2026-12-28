// Unit tests for Workspaces page filters (consistent with My Work's NextUpFilterBar).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  workspaceRepoOf, parseWorkspaceFilter, workspaceFilterMatches,
  workspaceOptions, workspaceRepoGroups, workspaceStateLabel,
} from '../workspace-filter.mjs';

const makeRow = ({
  name, title = '', repo = '', role = 'developer', state = 'running', owner = 'u-1', ownerName = 'Alice', links = [],
}) => {
  const workspace = {
    name, title, repo, owner,
  };
  const status = links.length ? { links, title } : null;

  return {
    name,
    workspace,
    status,
    repo: workspaceRepoOf(workspace, status),
    role,
    ownerName,
    run:  { state, live: state === 'running' ? ['c-1'] : [] },
  };
};

test('workspaceRepoOf reads workspace.repo, falls back to status links, and defaults fix/review to rancher/dashboard', () => {
  assert.equal(workspaceRepoOf({ name: 'lte-custom', repo: 'Harvester/Harvester-UI-Extension' }), 'harvester/harvester-ui-extension');
  assert.equal(workspaceRepoOf({ name: 'lte-pr-42' }, { links: [{ url: 'https://github.com/longhorn/longhorn-ui/pull/42' }] }), 'longhorn/longhorn-ui');
  assert.equal(workspaceRepoOf({ name: 'lte-issue-123', identity: { kind: 'fix', issue: 123 } }), 'rancher/dashboard');
  assert.equal(workspaceRepoOf({ name: 'lte-notes', identity: { kind: 'other' } }), '');
});

test('parseWorkspaceFilter separates repo:, role:, state: qualifiers (including exclusions) from free text', () => {
  const parsed = parseWorkspaceFilter('repo:rancher/dashboard,harvester/* -state:stopped role:developer modal fix');

  assert.deepEqual(parsed.repos, { include: ['rancher/dashboard', 'harvester/*'], exclude: [] });
  assert.deepEqual(parsed.roles, { include: ['developer'], exclude: [] });
  assert.deepEqual(parsed.states, { include: [], exclude: ['paused'] }, 'the word from before it was called Paused still reads');
  assert.equal(parsed.text, 'modal fix');
});

test('workspaceFilterMatches combines free text, owner search in all scope, and qualifiers', () => {
  const rows = [
    makeRow({
      name: 'lte-issue-101', title: 'Fix modal focus', repo: 'rancher/dashboard', role: 'developer', state: 'running', ownerName: 'Alice',
    }),
    makeRow({
      name: 'lte-pr-202', title: 'Review table sort', repo: 'harvester/harvester-ui-extension', role: 'reviewer', state: 'resting', ownerName: 'Bob',
    }),
    makeRow({
      name: 'lte-issue-303', title: 'Dark mode contrast', repo: 'rancher/ui-internal-tools', role: 'developer', state: 'stopped', ownerName: 'Carol',
    }),
  ];

  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, 'repo:rancher/*')).map((r) => r.name), ['lte-issue-101', 'lte-issue-303']);
  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, 'repo:rancher/* state:running')).map((r) => r.name), ['lte-issue-101']);
  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, '-state:stopped role:developer')).map((r) => r.name), ['lte-issue-101']);
  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, 'role:reviewer table')).map((r) => r.name), ['lte-pr-202']);
  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, 'carol', { scope: 'mine' })).map((r) => r.name), []);
  assert.deepEqual(rows.filter((r) => workspaceFilterMatches(r, 'carol', { scope: 'all' })).map((r) => r.name), ['lte-issue-303']);
});

test('one that was not made is found as that, and never under Paused', () => {
  const rows = [makeRow({ name: 'lte-issue-101', state: 'stopped' }), { ...makeRow({ name: 'lte-issue-102', state: 'stopped' }), unmade: true }];
  const found = (query) => rows.filter((row) => workspaceFilterMatches(row, query)).map((row) => row.name);

  assert.deepEqual([found('state:paused'), found('state:not-made'), found('-state:paused')], [['lte-issue-101'], ['lte-issue-102'], ['lte-issue-102']]);
  assert.deepEqual(workspaceOptions(rows, '', 'state').items.map((it) => [it.id, it.label, it.count]), [['paused', 'Paused', 1], ['not-made', 'Not made', 1]]);
  assert.deepEqual(workspaceOptions(rows.slice(0, 1), '', 'state').items.length, 1, 'offered only where there is one');
  assert.equal(workspaceStateLabel('not-made'), 'Not made');
});

test('picker groups count within the rest of the active filter (ignoring their own qualifier)', () => {
  const rows = [
    makeRow({
      name: 'lte-issue-101', repo: 'rancher/dashboard', role: 'developer', state: 'running',
    }),
    makeRow({
      name: 'lte-pr-202', repo: 'harvester/harvester-ui-extension', role: 'reviewer', state: 'running',
    }),
    makeRow({
      name: 'lte-issue-303', repo: 'rancher/ui-internal-tools', role: 'developer', state: 'stopped',
    }),
  ];

  // With repo:harvester/harvester-ui-extension active, Repository picker still counts all matching repos
  // while State and Role pickers reflect the repo filter.
  const repoGroups = workspaceRepoGroups(rows, 'repo:harvester/harvester-ui-extension state:running');

  assert.equal(repoGroups.total, 2);
  assert.deepEqual(repoGroups.owners.map((o) => [o.owner, o.count]), [['rancher', 1], ['harvester', 1]]);

  const roleOpts = workspaceOptions(rows, 'repo:rancher/*', 'role');

  assert.equal(roleOpts.total, 2);
  assert.deepEqual(roleOpts.items.map((i) => [i.id, i.count]), [['developer', 2], ['reviewer', 0]]);

  const stateOpts = workspaceOptions(rows, 'role:developer state:running', 'state');

  assert.equal(stateOpts.total, 2);
  assert.deepEqual(stateOpts.items.map((i) => [i.id, i.count, i.chosen]), [['running', 1, true], ['paused', 1, false]]);
});
