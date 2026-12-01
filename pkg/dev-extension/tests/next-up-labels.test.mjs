// A Next up card's place in the plan (next-up-labels.mjs): its board column and its labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_COLORS, nextUpBoards, issueLabels, LABEL_ORDER, IGNORED_BOARDS,
} from '../next-up-labels.mjs';

const board = (name, color, project = 'UI Project Board', boards) => ({
  name, color, project, url: 'u', boards: boards || [{ project, name }],
});

test('a card\'s board column, in the board\'s own color, named by its board on hover', () => {
  assert.deepEqual(nextUpBoards({ data: { issue: { projectStatus: board('QA Review', 'YELLOW') } } }), [
    {
      project: 'UI Project Board', name: 'QA Review', color: BOARD_COLORS.YELLOW, title: 'UI Project Board · QA Review',
    },
  ]);
  assert.equal(nextUpBoards({ data: { issue: { projectStatus: board('Odd', 'TEAL') } } })[0].color, BOARD_COLORS.GRAY, 'a color GitHub may add: gray');
  assert.deepEqual(nextUpBoards({ data: { issue: { projectStatus: null } } }), []);
  assert.deepEqual(nextUpBoards({ origin: 'pr', data: { pr: {} } }), [], 'no issue: no board');
});

test('another board saying something else is said too, gray, two at most; a pull request reads its issue\'s', () => {
  const both = board('Triaged', 'GREEN', 'Product Backlog Triage', [{ project: 'Product Backlog Triage', name: 'Triaged' }, { project: 'Harvester Sprint', name: 'Ready For Testing' }, { project: 'C', name: 'D' }]);

  assert.deepEqual(nextUpBoards({ data: { issue: { projectStatus: both } } }).map((b) => [b.name, b.color]), [['Triaged', BOARD_COLORS.GREEN], ['Ready For Testing', BOARD_COLORS.GRAY]]);
  const rows = { 'rancher/dashboard#19972': { projectStatus: board('Review', 'ORANGE') } };

  assert.equal(nextUpBoards({ origin: 'pr', data: { pr: {} } }, { issueRows: rows }, 'rancher/dashboard#19972')[0].name, 'Review');
});

test('labels: scoped ones split at their first slash, in the order a person reads them, in GitHub\'s colors', () => {
  const pills = issueLabels({
    labels: ['area/ui', 'reproduce/always', 'needs-info', 'severity/4', 'kind/bug', 'require/doc', 'QA/dev-automation', 'Epic', 'zz/other', 'area/fleet/gitrepo', 'JIRA'],
    labelColors: { 'kind/bug': 'd73a4a', 'area/ui': 'c5def5', Epic: 'nothex' },
  });

  // The JIRA label first, then the areas (the person, 2026-12-01), then the rest as they were.
  assert.deepEqual(pills.map((p) => `${ p.scope }|${ p.value }`), [
    '|JIRA', 'area|fleet/gitrepo', 'area|ui', 'kind|bug', 'severity|4', '|Epic', '|needs-info', 'require|doc', 'QA|dev-automation', 'reproduce|always', 'zz|other',
  ]);
  assert.deepEqual(pills.find((p) => p.name === 'kind/bug'), {
    name: 'kind/bug', scope: 'kind', value: 'bug', color: '#d73a4a', title: 'kind/bug',
  });
  assert.equal(pills.find((p) => p.name === 'Epic').color, '', 'not a color: none');
  assert.deepEqual(issueLabels({ labels: ['/odd', 'odd/'] }).map((p) => [p.scope, p.value]), [['', '/odd'], ['', 'odd/']]);
  assert.deepEqual(issueLabels(null), []);
  assert.ok(LABEL_ORDER.indexOf('area') < LABEL_ORDER.indexOf('kind'));
});

test('the ECM Feature Plan says nothing: the next board leads, in its own color', () => {
  const status = {
    name: 'Todo', color: 'GRAY', project: 'ECM Feature Plan', url: 'https://github.com/orgs/rancher/projects/99',
    boards: [
      { project: 'ECM Feature Plan', name: 'Todo', color: 'GRAY', url: 'https://github.com/orgs/rancher/projects/99' },
      { project: 'UI Project Board', name: 'Working', color: 'YELLOW', url: 'https://github.com/orgs/rancher/projects/57' },
    ],
  };

  assert.deepEqual(IGNORED_BOARDS, ['https://github.com/orgs/rancher/projects/99']);
  assert.deepEqual(nextUpBoards({ data: { issue: { projectStatus: status } } }).map((b) => [b.name, b.color]), [['Working', BOARD_COLORS.YELLOW]]);
  assert.deepEqual(nextUpBoards({ data: { issue: { projectStatus: { ...status, boards: [status.boards[0]] } } } }), [], 'on that board alone: nothing');
});

test('a review\'s issue, not the person\'s, says its column: the one the PR closes, else the one it names', () => {
  const board = (name, color) => ({
    name, color, project: 'Harvester Sprint', url: 'https://github.com/orgs/harvester/projects/7', boards: [{ name, color, project: 'Harvester Sprint', url: 'https://github.com/orgs/harvester/projects/7' }],
  });
  const review = { origin: 'pr', task: 'review-asked', data: { pr: { relatedIssue: { number: 12118, board: board('Review', 'ORANGE') } } } };

  assert.deepEqual(nextUpBoards(review).map((b) => [b.name, b.color]), [['Review', BOARD_COLORS.ORANGE]]);
  const both = { issue: { number: 1, board: board('Ready For Testing', 'GREEN') }, relatedIssue: { number: 2, board: board('Review', 'ORANGE') } };

  assert.equal(nextUpBoards({ origin: 'workspace' }, {}, '', both)[0].name, 'Ready For Testing', 'the closed issue first, from the workspace\'s PR row');
});
