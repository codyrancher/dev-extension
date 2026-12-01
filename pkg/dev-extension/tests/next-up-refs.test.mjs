// Next up's reference column (next-up-refs.mjs): each card's issue and pull request, issue first, as GitHub links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  githubRef, closedIssueRef, nextUpRefs, nextUpRefList,
} from '../next-up-refs.mjs';
import { mineItems, reviewingItems, otherItems, workspaceItems } from '../next-up.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills-priv' }));

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const pr = (number, extra = {}) => ({
  repo: 'rancher/dashboard', number, title: `PR ${ number }`, url: `https://github.com/rancher/dashboard/pull/${ number }`, updatedAt: ago(30), createdAt: ago(600), pushedAt: ago(30), fresh: true, reviewers: [], body: 'x'.repeat(80), ...extra,
});
const refs = (list) => list.map((r) => `${ r.kind } ${ r.ref }`);

test('a reference is its kind, number, owner/name#n and GitHub link; none without a number or repository', () => {
  assert.deepEqual(githubRef('issue', 'rancher/dashboard', 15411), {
    kind: 'issue', number: 15411, repo: 'rancher/dashboard', ref: 'rancher/dashboard#15411', url: 'https://github.com/rancher/dashboard/issues/15411',
  });
  assert.equal(githubRef('pr', 'rancher/dashboard', 18229).url, 'https://github.com/rancher/dashboard/pull/18229');
  assert.equal(githubRef('pr', 'rancher/dashboard', 0), null);
  assert.equal(githubRef('pr', '', 5), null);
});

test('the issue a PR closes is in the repository its link names', () => {
  assert.equal(closedIssueRef({ issue: { number: 7, url: 'https://github.com/harvester/harvester/issues/7' } }, 'harvester/harvester-ui-extension').ref, 'harvester/harvester#7');
  assert.equal(closedIssueRef({ issue: { number: 9 } }, 'rancher/dashboard').ref, 'rancher/dashboard#9');
  assert.equal(closedIssueRef({}, 'rancher/dashboard'), null);
});

test('the person\'s own PR shows the issue it closes on top, then the PR', () => {
  const [card] = mineItems([pr(18229, { issue: { number: 15411, url: 'https://github.com/rancher/dashboard/issues/15411' }, checks: { failing: 2, pending: 0, total: 4 } })]);

  assert.deepEqual(refs(nextUpRefList(card)), ['issue rancher/dashboard#15411', 'pr rancher/dashboard#18229']);
});

test('a PR that closes nothing shows only the PR; a review request too', () => {
  const [own] = mineItems([pr(20, { checks: { failing: 1, pending: 0, total: 2 } })]);
  const [review] = reviewingItems([pr(21, { reviewRequested: true })], []);

  assert.deepEqual(refs(nextUpRefList(own)), ['pr rancher/dashboard#20']);
  assert.deepEqual(refs(nextUpRefList(review)), ['pr rancher/dashboard#21']);
});

test('an assigned issue shows only the issue', () => {
  const [card] = otherItems({ issues: [{ repo: 'rancher/dashboard', number: 30, title: 'An issue', url: 'https://github.com/rancher/dashboard/issues/30' }] });

  assert.deepEqual(refs(nextUpRefList(card)), ['issue rancher/dashboard#30']);
});

test('a fix workspace shows its issue and, once it has one, its PR; a review workspace its PR', () => {
  const workspaces = [{ name: 'lte-issue-14142', repo: 'rancher/dashboard' }, { name: 'lte-pr-19955', repo: 'rancher/dashboard' }];
  const statuses = {
    'lte-issue-14142': { kind: 'fix', stage: 'feedback', pr: 20009, title: 'A fix' },
    'lte-pr-19955':    { kind: 'review', stage: 'response', pr: 19955, title: 'A review' },
  };
  const workspaceRows = Object.fromEntries(workspaces.map((w) => [w.name, w]));
  const cards = workspaceItems({ statuses, workspaces });

  assert.deepEqual(cards.map((c) => refs(nextUpRefList(c, { statuses, workspaceRows }))), [
    ['issue rancher/dashboard#14142', 'pr rancher/dashboard#20009'],
    ['pr rancher/dashboard#19955'],
  ]);
  // A fix with no PR yet: only its issue.
  assert.deepEqual(refs(nextUpRefList({ origin: 'workspace', workspace: 'lte-issue-14142' }, { statuses: {}, workspaceRows })), ['issue rancher/dashboard#14142']);
});

test('an agent in a workspace shows that workspace\'s; the drawer, advisories, the pool and Jira show none', () => {
  const workspaceRows = { 'lte-issue-14142': { name: 'lte-issue-14142', repo: 'rancher/dashboard' } };
  const statuses = { 'lte-issue-14142': { kind: 'fix', pr: 20009 } };

  assert.deepEqual(refs(nextUpRefList({ origin: 'workspace', workspace: 'lte-issue-14142', task: 'agent-question' }, { statuses, workspaceRows })), ['issue rancher/dashboard#14142', 'pr rancher/dashboard#20009']);
  for (const origin of ['drawer', 'alert', 'pool', 'bug']) {
    assert.deepEqual(nextUpRefList({ origin, workspace: '' }), [], origin);
  }
  assert.deepEqual(nextUpRefs(null), { issue: null, pr: null });
});
