// What a Next up card shows about its GitHub work (next-up-refs.mjs): the repository and its color, the issue over the
// pull request with when each changed, and the pull request's review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REPO_HUES, ownerHue, repoBadge, githubRef, closedIssueRef, prIssueRef, nextUpRefs, nextUpRefList, prReviewers, prDecision, REVIEWER_STATES,
  agoWords, updatedLine, reviewerName, codePrs, nextUpMilestone, milestoneDue,
} from '../next-up-refs.mjs';
import { mineItems, reviewingItems, otherItems, workspaceItems } from '../next-up.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills-priv' }));

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const pr = (number, extra = {}) => ({
  repo: 'rancher/dashboard', number, title: `PR ${ number }`, url: `https://github.com/rancher/dashboard/pull/${ number }`, updatedAt: ago(30), createdAt: ago(600), pushedAt: ago(30), fresh: true, reviewers: [], body: 'x'.repeat(80), ...extra,
});
const refs = (list) => list.map((r) => `${ r.kind } ${ r.ref }`);

// ── Colors ──

test('an owner\'s hue is one of five, never green, red or gray, the same every time; the products get their own', () => {
  assert.deepEqual(REPO_HUES, ['blue', 'teal', 'mauve', 'violet', 'orange']);
  assert.deepEqual(['rancher', 'harvester', 'longhorn'].map(ownerHue), ['blue', 'teal', 'orange']);
  assert.equal(ownerHue('Rancher'), ownerHue('rancher'));
  for (const owner of ['octo-org', 'octo-user', 'someone-else']) {
    assert.ok(REPO_HUES.includes(ownerHue(owner)), owner);
  }
});

test('a repository badge: owner, name, its owner\'s hue as a token; none without owner/name', () => {
  assert.deepEqual(repoBadge('Harvester/harvester-ui-extension'), {
    full: 'harvester/harvester-ui-extension', owner: 'harvester', name: 'harvester-ui-extension', hue: 'teal', color: 'var(--dev-hue-teal)',
  });
  assert.equal(repoBadge(''), null);
  assert.equal(repoBadge('dashboard'), null);
});

// ── References ──

test('a reference is its kind, number, owner/name#n, GitHub link and last change; none without a number or repository', () => {
  assert.deepEqual(githubRef('issue', 'rancher/dashboard', 15411, '', '2026-12-01T10:00:00Z'), {
    kind: 'issue', number: 15411, repo: 'rancher/dashboard', ref: 'rancher/dashboard#15411', url: 'https://github.com/rancher/dashboard/issues/15411', updatedAt: '2026-12-01T10:00:00Z',
  });
  assert.equal(githubRef('pr', 'rancher/dashboard', 18229).url, 'https://github.com/rancher/dashboard/pull/18229');
  assert.equal(githubRef('pr', 'rancher/dashboard', 0), null);
  assert.equal(githubRef('pr', '', 5), null);
});

test('a PR\'s issue: the one it closes, else its "Related Issue", each in the repository its link names', () => {
  assert.equal(closedIssueRef({ issue: { number: 7, url: 'https://github.com/harvester/harvester/issues/7' } }, 'harvester/harvester-ui-extension').ref, 'harvester/harvester#7');
  assert.equal(closedIssueRef({ issue: { number: 9 } }, 'rancher/dashboard').ref, 'rancher/dashboard#9');
  assert.equal(closedIssueRef({}, 'rancher/dashboard'), null);
  const harvester = { relatedIssue: { number: 12118, url: 'https://github.com/harvester/harvester/issues/12118' } };

  assert.equal(prIssueRef(harvester, 'harvester/harvester-ui-extension').ref, 'harvester/harvester#12118');
  assert.equal(prIssueRef({ ...harvester, issue: { number: 3, url: 'https://github.com/harvester/harvester/issues/3' } }, 'x/y').number, 3, 'Fixes #n wins');
  assert.equal(prIssueRef(harvester, 'x/y', { 'harvester/harvester#12118': { updatedAt: '2026-11-30T00:00:00Z' } }).updatedAt, '2026-11-30T00:00:00Z');
});

test('the person\'s own PR shows the issue it closes on top, then the PR with its last change', () => {
  const [card] = mineItems([pr(18229, { issue: { number: 15411, url: 'https://github.com/rancher/dashboard/issues/15411' }, checks: { failing: 2, pending: 0, total: 4 } })]);
  const list = nextUpRefList(card);

  assert.deepEqual(refs(list), ['issue rancher/dashboard#15411', 'pr rancher/dashboard#18229']);
  assert.ok(list[1].updatedAt);
});

test('a Harvester PR shows the issue of its "Related Issue" section', () => {
  const [card] = reviewingItems([pr(1216, { repo: 'harvester/harvester-ui-extension', url: 'https://github.com/harvester/harvester-ui-extension/pull/1216', reviewRequested: true, relatedIssue: { number: 12118, url: 'https://github.com/harvester/harvester/issues/12118' } })], []);

  assert.deepEqual(refs(nextUpRefList(card)), ['issue harvester/harvester#12118', 'pr harvester/harvester-ui-extension#1216']);
});

test('a PR that closes nothing shows only the PR; a review request too', () => {
  const [own] = mineItems([pr(20, { checks: { failing: 1, pending: 0, total: 2 } })]);
  const [review] = reviewingItems([pr(21, { reviewRequested: true })], []);

  assert.deepEqual(refs(nextUpRefList(own)), ['pr rancher/dashboard#20']);
  assert.deepEqual(refs(nextUpRefList(review)), ['pr rancher/dashboard#21']);
});

test('an assigned issue shows only the issue, with its last change', () => {
  const [card] = otherItems({ issues: [{ repo: 'rancher/dashboard', number: 30, title: 'An issue', url: 'https://github.com/rancher/dashboard/issues/30', updatedAt: '2026-11-29T00:00:00Z' }] });

  assert.deepEqual(nextUpRefList(card).map((r) => [r.ref, r.updatedAt]), [['rancher/dashboard#30', '2026-11-29T00:00:00Z']]);
});

test('a fix workspace shows its issue and its PR (with the queue\'s row of it); a review workspace its PR', () => {
  const workspaces = [{ name: 'lte-issue-14142', repo: 'rancher/dashboard' }, { name: 'lte-pr-19955', repo: 'rancher/dashboard' }];
  const statuses = {
    'lte-issue-14142': { kind: 'fix', stage: 'feedback', pr: 20009, title: 'A fix' },
    'lte-pr-19955':    { kind: 'review', stage: 'response', pr: 19955, title: 'A review' },
  };
  const workspaceRows = Object.fromEntries(workspaces.map((w) => [w.name, w]));
  const prRows = { 'rancher/dashboard#20009': pr(20009, { updatedAt: '2026-12-01T09:00:00Z', reviewDecision: 'APPROVED' }) };
  const cards = workspaceItems({ statuses, workspaces });
  const context = { statuses, workspaceRows, prRows };

  assert.deepEqual(cards.map((c) => refs(nextUpRefList(c, context))), [
    ['issue rancher/dashboard#14142', 'pr rancher/dashboard#20009'],
    ['pr rancher/dashboard#19955'],
  ]);
  const fix = nextUpRefs(cards[0], context);

  assert.equal(fix.pr.updatedAt, '2026-12-01T09:00:00Z');
  assert.equal(fix.prRow.reviewDecision, 'APPROVED');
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
  assert.deepEqual(nextUpRefs(null), { issue: null, pr: null, prRow: null });
});

// ── Review ──

test('reviewers: each one\'s latest verdict, whoever is asked and has none, asked again after a review; the author left out; changes first', () => {
  const people = prReviewers({
    author:    'author-a',
    reviewers: ['rev-again', 'rev-waiting'],
    reviews:   [
      { login: 'rev-approve', state: 'APPROVED' }, { login: 'rev-again', state: 'CHANGES_REQUESTED' }, { login: 'rev-changes', state: 'CHANGES_REQUESTED' },
      { login: 'author-a', state: 'COMMENTED' }, { login: 'rev-comment', state: 'COMMENTED' },
    ],
  });

  assert.deepEqual(people.map((p) => `${ p.login }:${ p.state }`), ['rev-changes:changes', 'rev-approve:approved', 'rev-again:again', 'rev-waiting:awaiting', 'rev-comment:commented']);
  assert.equal(people[0].avatar, 'https://github.com/rev-changes.png?size=40');
  assert.equal(people[0].title, '@rev-changes requested changes');
  assert.ok(Object.values(REVIEWER_STATES).every((s) => s.icon && s.tone && s.label));
  assert.deepEqual(prReviewers({}), []);
  // A team asked by name has no avatar.
  assert.equal(prReviewers({ reviewers: ['octo-org/ui'] })[0].avatar, '');
});

test('the badges say where the person stands: asked, asked again, reviewed and waiting; GitHub\'s verdict only when it is one', () => {
  const me = 'octo-user';
  const labels = (pr) => prDecision(pr, { me }).map((b) => `${ b.label }:${ b.tone }`);
  const theirs = { author: 'author-a', reviewDecision: 'REVIEW_REQUIRED' };

  // Amber, the person's turn; orange is an agent asking (2026-12-01).
  assert.deepEqual(labels({ ...theirs, reviewRequested: true }), ['Your review needed:attention']);
  assert.deepEqual(labels({ ...theirs, reviewers: ['Octo-User'], myReviewState: 'COMMENTED' }), ['Re-review requested:attention']);
  assert.deepEqual(labels({ ...theirs, myReviewState: 'APPROVED' }), ['You reviewed:waiting']);
  assert.match(prDecision({ ...theirs, myReviewState: 'APPROVED' }, { me })[0].title, /You approved it; it waits until you are asked to look again/);
  assert.deepEqual(labels({ ...theirs, reviews: [{ login: 'octo-user', state: 'CHANGES_REQUESTED' }], reviewDecision: 'CHANGES_REQUESTED' }), ['You reviewed:waiting', 'Changes requested:error']);
  assert.deepEqual(labels({ ...theirs, draft: true }), ['Draft:muted'], 'neither asked nor reviewed, and GitHub\'s "Review required" is not theirs');
});

test('the person\'s own pull request: a draft, then GitHub\'s decision, "Review required" said as waiting', () => {
  const me = 'octo-user';
  const labels = (pr) => prDecision({ author: me, ...pr }, { me }).map((b) => b.label);

  assert.deepEqual(labels({ draft: true, reviewDecision: 'CHANGES_REQUESTED' }), ['Draft', 'Changes requested']);
  assert.deepEqual(labels({ reviewDecision: 'APPROVED' }), ['Approved']);
  assert.deepEqual(labels({ reviewDecision: 'REVIEW_REQUIRED' }), ['Waiting for review']);
  assert.deepEqual(labels({ draft: true, reviewDecision: 'REVIEW_REQUIRED' }), ['Draft'], 'a draft is not waiting for review');
  assert.deepEqual(labels({ reviewDecision: '' }), []);
  assert.deepEqual(prDecision(null), []);
});

// ── When ──

test('how long ago, in words', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = (ms) => new Date(now - ms).toISOString();

  assert.equal(agoWords(at(20_000), now), 'just now');
  assert.equal(agoWords(at(60_000), now), 'a minute ago');
  assert.equal(agoWords(at(5 * 60_000), now), '5 minutes ago');
  assert.equal(agoWords(at(60 * 60_000), now), 'an hour ago');
  assert.equal(agoWords(at(3 * 3600_000), now), '3 hours ago');
  assert.equal(agoWords(at(24 * 3600_000), now), 'a day ago');
  assert.equal(agoWords(at(42 * 86400_000), now), '42 days ago');
  assert.equal(agoWords(at(70 * 86400_000), now), '2 months ago');
  assert.equal(agoWords(at(400 * 86400_000), now), 'a year ago');
  assert.equal(agoWords('', now), '');
});

test('the updated line says the PR\'s, else the issue\'s, and its title gives both dates', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const refs = [
    { kind: 'issue', number: 1, updatedAt: '2026-11-28T12:00:00Z' },
    { kind: 'pr', number: 2, updatedAt: '2026-10-20T12:00:00Z' },
  ];
  const line = updatedLine(refs, now, (w) => w.slice(0, 10));

  assert.equal(line.text, 'Updated 42 days ago');
  assert.equal(line.title, 'Issue #1 updated 2026-11-28\nPR #2 updated 2026-10-20');
  assert.equal(updatedLine([refs[0]], now, (w) => w.slice(0, 10)).text, 'Updated 3 days ago');
  assert.equal(updatedLine([refs[0]], now, (w) => w.slice(0, 10)).title, 'Issue #1 updated 2026-11-28');
  assert.equal(updatedLine([{ kind: 'pr', number: 3, updatedAt: '' }], now), null);
  assert.equal(updatedLine([], now), null);
});

test('a reviewer is named "you", "Copilot", a bot without its [bot], else by login', () => {
  assert.equal(reviewerName('Octo-User', 'octo-user'), 'you');
  assert.equal(reviewerName('copilot-pull-request-reviewer'), 'Copilot');
  assert.equal(reviewerName('Copilot'), 'Copilot');
  assert.equal(reviewerName('renovate[bot]'), 'renovate');
  assert.equal(reviewerName('rev-a', 'octo-user'), 'rev-a');
  const [mine] = prReviewers({ reviews: [{ login: 'octo-user', state: 'APPROVED' }] }, { me: 'octo-user' });

  assert.deepEqual([mine.name, mine.title], ['you', 'You approved']);
});

test('a docs card\'s code line: merged first, an open one as its card says it, a closed one not at all', () => {
  const tracks = (prs) => ({ code: { state: 'x', prs }, docs: null });
  const rows = { 'harvester/harvester-ui-extension#9': { repo: 'harvester/harvester-ui-extension', number: 9, author: 'octo-me', reviewDecision: 'APPROVED' } };
  const lines = codePrs(tracks([
    { repo: 'harvester/harvester-ui-extension', number: 9, state: 'OPEN' },
    { repo: 'harvester/harvester-ui-extension', number: 4, state: 'CLOSED' },
    { repo: 'Harvester/Harvester-UI-Extension', number: 1263, state: 'MERGED', merged: true, url: 'https://github.com/harvester/harvester-ui-extension/pull/1263' },
  ]), { prRows: rows, me: 'octo-me' });

  assert.deepEqual(lines.map((l) => [l.text, l.badges.map((b) => b.label)]), [['harvester-ui-extension #1263', ['Merged']], ['harvester-ui-extension #9', ['Approved']]]);
  assert.equal(lines[1].url, 'https://github.com/harvester/harvester-ui-extension/pull/9');
  assert.deepEqual(codePrs(tracks([{ repo: 'o/r', number: 2, state: 'OPEN' }]))[0].badges.map((b) => b.label), ['Open'], 'no row: plainly open');
  assert.deepEqual(codePrs(tracks([])), [], 'no code PR yet');
  assert.equal(codePrs(null), null, 'no issue to read it from');
});

test('every GitHub or Jira card has its milestone, the plan\'s first: the issue\'s, the closed issue\'s, the PR\'s own', () => {
  const ms = (title) => ({ milestone: title, milestoneUrl: `https://github.com/o/r/milestone/${ title }`, milestoneDue: '' });
  const issueCard = { origin: 'issue', repo: 'harvester/harvester', number: 7, data: { issue: { number: 7, ...ms('v1.8.0') } } };

  assert.equal(nextUpMilestone(issueCard).title, 'v1.8.0');
  const pr = (row) => ({ origin: 'pr', repo: 'rancher/dashboard', number: 9, data: { pr: row } });

  assert.equal(nextUpMilestone(pr({ issue: { number: 3, url: 'https://github.com/rancher/dashboard/issues/3', ...ms('v2.17.0') }, ...ms('v2.16.1') })).title, 'v2.17.0', 'the issue it closes');
  assert.equal(nextUpMilestone(pr({ ...ms('v2.16.1') })).title, 'v2.16.1', 'its own');
  assert.equal(nextUpMilestone(pr({ relatedIssue: { number: 5, url: 'https://github.com/harvester/harvester/issues/5', ...ms('v1.11.0') } })).title, 'v1.11.0', 'the issue its Related Issue names');
  const assignedRow = { 'harvester/harvester#12': { number: 12, ...ms('v1.9.0') } };

  assert.equal(nextUpMilestone(pr({ relatedIssue: { number: 12, url: 'https://github.com/harvester/harvester/issues/12' } }), { issueRows: assignedRow }).title, 'v1.9.0', 'the assigned issue its Related Issue names');
  assert.deepEqual(nextUpMilestone(pr({})), {
    title: '', url: '', due: '', none: 'No milestone',
  });
  assert.equal(nextUpMilestone({ origin: 'bot', repo: 'rancher/dashboard', number: 19557, data: { pr: { number: 19557, ...ms('v2.17.0') } } }).title, 'v2.17.0', 'a Dependabot bump\'s own');
  assert.equal(nextUpMilestone({ origin: 'bug', data: { bug: { fixVersions: ['v2.13.1', 'v2.12.5'] } } }).title, 'v2.13.1');
  assert.equal(nextUpMilestone({ origin: 'bug', data: { bug: {} } }).none, 'No fix version');
  assert.equal(nextUpMilestone({ origin: 'agent', task: 'agent-question' }), null, 'not GitHub\'s or Jira\'s work');
});

test('a milestone\'s due date: overdue, soon, or the day', () => {
  const now = Date.parse('2026-12-01T15:00:00Z');

  assert.deepEqual(milestoneDue('2026-11-30T08:00:00Z', now), { text: 'overdue', tone: 'error' });
  assert.deepEqual(milestoneDue('2026-12-01T08:00:00Z', now), { text: 'due today', tone: 'attention' });
  assert.deepEqual(milestoneDue('2026-12-02T08:00:00Z', now), { text: 'due tomorrow', tone: 'attention' });
  assert.deepEqual(milestoneDue('2026-12-15T08:00:00Z', now), { text: 'due in 14 days', tone: 'attention' });
  assert.deepEqual(milestoneDue('2026-12-22T08:00:00Z', now), { text: 'due Dec 22', tone: 'muted' });
  assert.deepEqual(milestoneDue('2027-01-22T08:00:00Z', now), { text: 'due Jan 22, 2027', tone: 'muted' });
  assert.equal(milestoneDue('', now), null);
});
