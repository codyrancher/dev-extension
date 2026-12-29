// "Start the review" only on a PR the person never reviewed (2026-11-27). rancher/security-ui-exts#867: the person
// approved, the author pushed and asked them again, and Next up offered a new agent review: dev-api took the person's
// review from latestReviews, which left them out once asked again, so the queue said they had never reviewed it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reviewingItems, workspaceItems, nextUpRowActions, myReviewOf } from '../next-up.mjs';
import { myWorkShow, myWorkMyReview, MY_WORK_PR_FIELDS, MY_WORK_SHOW_VERSION, myWorkShowStale } from '../dev-api/my-work-queue.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', rel), 'utf8');
const read2 = read;
const ME = 'octocat';
const APPROVED_AT = '2026-11-19T15:22:00Z';
const PUSHED_AT = '2026-11-27T21:16:00Z';
const PR = {
  key: 'rancher/security-ui-exts#867', repo: 'rancher/security-ui-exts', number: 867, title: 'Image details', url: 'https://github.com/rancher/security-ui-exts/pull/867',
  author: 'rushk014', reviewDecision: 'APPROVED', reviewRequested: true, pushedAt: PUSHED_AT, updatedAt: PUSHED_AT, createdAt: '2026-11-10T00:00:00Z',
};
const cards = (rows, opts) => reviewingItems(rows, [], opts).map((i) => [i.task, nextUpRowActions(i).primary.label]);

test('dev-api: the person\'s review comes from their reviews when latestReviews leaves them out (asked again)', () => {
  const node = {
    __typename:    'PullRequest',
    latestReviews: { nodes: [{ author: { login: 'reviewer-one' }, state: 'APPROVED', submittedAt: '2026-11-19T15:50:00Z' }] },
    reviews: {
      nodes: [
        { author: { login: 'Octocat' }, state: 'COMMENTED', submittedAt: '2026-11-18T10:00:00Z' },
        { author: { login: ME }, state: 'APPROVED', submittedAt: APPROVED_AT },
        { author: { login: 'reviewer-one' }, state: 'APPROVED', submittedAt: '2026-11-19T15:50:00Z' },
        { author: { login: ME }, state: 'PENDING', submittedAt: null },
      ],
    },
    reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: ME } }] },
  };
  const show = myWorkShow(node, ME);

  assert.equal(show.reviewedAt, APPROVED_AT, 'their last submitted review; a pending one is not submitted');
  assert.equal(show.myReviewState, 'APPROVED');
  assert.deepEqual(show.reviewers, [ME], 'asked again');
  // A comment after an approval is still an approval, as GitHub's decision counts it; the time is the comment's.
  assert.deepEqual(myWorkMyReview({ reviews: { nodes: [...node.reviews.nodes, { author: { login: ME }, state: 'COMMENTED', submittedAt: '2026-11-20T09:00:00Z' }] } }, ME),
    { submittedAt: '2026-11-20T09:00:00Z', state: 'APPROVED' });
  // latestReviews stays the fallback (a PR with more than a hundred reviews).
  assert.deepEqual(myWorkMyReview({ latestReviews: { nodes: [{ author: { login: ME }, state: 'CHANGES_REQUESTED', submittedAt: APPROVED_AT }] } }, ME), { submittedAt: APPROVED_AT, state: 'CHANGES_REQUESTED' });
  assert.equal(myWorkMyReview({ reviews: { nodes: [] } }, ME), null, 'never reviewed');
  // No read of its own: reviews(last: 100) across a batch timed the poll out at GitHub (504, 0.3.864).
  assert.doesNotMatch(MY_WORK_PR_FIELDS, /reviews\(last: 100\)/);
  assert.ok(MY_WORK_SHOW_VERSION >= 3 && myWorkShowStale({ show: { v: 2 } }), 'shows built before are read again');
});

test('re-requested after the person\'s approval, with a push: starts review-again and creates a workspace if none exists', () => {
  assert.deepEqual(cards([{ ...PR, reviewedAt: APPROVED_AT, myReviewState: 'APPROVED' }]), [['review-response', 'See the new commits']]);
  const [card] = reviewingItems([{ ...PR, reviewedAt: APPROVED_AT, myReviewState: 'APPROVED' }]);
  const { primary } = nextUpRowActions(card);

  assert.equal(card.needs, 'Asked again: new commits since your review', 'clear it is a re-look');
  assert.equal(primary.rule, 'start', 'creates a workspace and starts the new-commits review when no workspace exists');
  assert.equal(primary.id, 'review-again', 'runs review-again, not a fresh review');
});

test('approved by the person with nothing new: no start; asked again with nothing pushed: a light Look again', () => {
  const quiet = { ...PR, pushedAt: '2026-11-19T10:00:00Z', reviewedAt: APPROVED_AT, myReviewState: 'APPROVED' };

  assert.deepEqual(cards([{ ...quiet, reviewRequested: false }]), [], 'nothing new: no card');
  assert.deepEqual(cards([quiet]), [['review-look-again', 'Look again']]);
  const [again] = reviewingItems([quiet]);
  const actions = nextUpRowActions(again);

  assert.equal(actions.primary.rule, 'pr');
  assert.ok(!actions.primary.starts, 'never a start');
  assert.deepEqual(actions.primary.link, { open: 'pr', focus: 'filter:since-review' }, 'the conversation since their review');
  assert.ok(!actions.menu.some((m) => m.id === 'look-first'));
});

test('never reviewed and asked: Start the review, from a fresh row, or once the PR\'s own reviews confirm it', () => {
  const subject = 'rancher/security-ui-exts#867';
  const never = { ...PR, reviewDecision: '', approved: false, reviewedAt: '', myReviewState: '', fresh: true };

  assert.deepEqual(cards([never]), [['review-asked', 'Start the review']], 'a fresh row on a PR nobody has reviewed');
  // Another reviewer approved, or the repository wants a review: the PR's reviews confirm it first.
  for (const decided of [{ reviewDecision: 'APPROVED', approved: true }, { reviewDecision: 'REVIEW_REQUIRED' }]) {
    assert.deepEqual(cards([{ ...never, ...decided }]), [['review-asked', '']], `${ decided.reviewDecision }: a placeholder first`);
    assert.deepEqual(cards([{ ...never, ...decided }], { context: { [subject]: { mine: null } } }), [['review-asked', 'Start the review']]);
  }
});

test('a row whose show is stale (dev-api 0.3.865) is never taken for "never reviewed", whatever it says', () => {
  const subject = 'rancher/security-ui-exts#867';
  // #867 on the installed 0.3.865: the show read before v3, so reviewedAt and myReviewState came back empty.
  const stale = { ...PR, reviewedAt: '', myReviewState: '', fresh: false };

  for (const row of [stale, { ...stale, fresh: undefined }, { ...stale, reviewDecision: '', approved: false }]) {
    const [card] = reviewingItems([row]);

    assert.deepEqual([card.task, nextUpRowActions(card).primary.label, nextUpRowActions(card).primary.disabled], ['review-asked', '', true]);
  }
  assert.deepEqual(cards([stale], { context: { [subject]: { mine: { at: APPROVED_AT, state: 'APPROVED' } } } }), [['review-response', 'See the new commits']]);
  // rancher/dashboard#16169 (the HPA fix): asked, two reviews by others, none the person's - a start, once confirmed.
  const hpa = { ...PR, key: 'rancher/dashboard#16169', repo: 'rancher/dashboard', number: 16169, reviewDecision: 'REVIEW_REQUIRED', approved: false, reviewedAt: '', myReviewState: '', fresh: false };

  assert.deepEqual(cards([hpa], { context: { 'rancher/dashboard#16169': { mine: null } } }), [['review-asked', 'Start the review']]);
});

test('dev-api: a batch GitHub could not answer is read again in sevens, never taken for one with nothing in it', async () => {
  const { myWorkNodesRead, MY_WORK_NODES_RETRY, myWorkQueue } = await import('../dev-api/my-work-queue.mjs');
  const ids = Array.from({ length: 25 }, (_, i) => `n${ i }`);
  const node = (id) => ({ id, __typename: 'PullRequest' });
  const calls = [];
  // The whole batch comes back cut off (external-services-api parses it as {}); sevens answer, one with a NOT_FOUND.
  const read = async(part) => {
    calls.push(part.length);
    if (part.length > MY_WORK_NODES_RETRY) {
      return {};
    }

    return part.includes('n8') ? { data: { nodes: part.map((id) => (id === 'n8' ? null : node(id))) }, errors: [{ type: 'NOT_FOUND', path: ['nodes', 1] }] } : { data: { nodes: part.map(node) } };
  };
  const got = await myWorkNodesRead(read, ids);

  assert.deepEqual(calls, [25, 7, 7, 7, 4], 'once whole, then in sevens');
  assert.deepEqual(got.nodes.map((n) => n?.id || null), ids.map((id) => (id === 'n8' ? null : id)));
  assert.deepEqual([...got.notFound], [8], 'gone where GitHub said so, at its place in the batch');
  assert.equal(got.unread, 0);
  // A 5xx is read smaller too; a seven that fails again is left as it was (unread), for the next poll.
  const flaky = async(part) => {
    if (part.length > MY_WORK_NODES_RETRY || part[0] === 'n7') {
      throw new Error('GitHub 504: no answer');
    }

    return { data: { nodes: part.map(node) } };
  };
  const partly = await myWorkNodesRead(flaky, ids);

  assert.equal(partly.unread, 7);
  assert.deepEqual(partly.nodes.slice(7, 14), Array(7).fill(null));
  // A batch that answers whole is one read; an error that is not GitHub's (no token) is still the poll's.
  calls.length = 0;
  await myWorkNodesRead(async(part) => {
    calls.push(part.length);

    return { data: { nodes: part.map(node) } };
  }, ids);
  assert.deepEqual(calls, [25]);
  await assert.rejects(myWorkNodesRead(async() => {
    throw new Error('No GitHub token, or GitHub would not say whose it is.');
  }, ids), /No GitHub token/);
  // The poll uses it, and the queue says which rows were read with the current show.
  const server = read2('dev-api/server.mjs');

  assert.match(server, /const answer = await myWorkNodesRead\(\(part\) => graphqlPartial\(GITHUB_NODES_QUERY, \{ ids: part \}\), batch\);/);
  const github = {
    login: ME, members: { requested: ['a', 'b'] },
    items: {
      a: { id: 'a', kind: 'pr', repo: 'o/r', number: 1, show: { v: MY_WORK_SHOW_VERSION, author: 'x' } },
      b: { id: 'b', kind: 'pr', repo: 'o/r', number: 2, show: { v: 2, author: 'x' } },
    },
  };

  assert.deepEqual(myWorkQueue({ github, status: {} }).reviewing.map((r) => [r.number, r.fresh]), [[1, true], [2, false]]);
});

test('an older dev-api (no myReviewState): a decided PR waits for its own reviews before any start, then follows them', () => {
  const old = { ...PR, reviewedAt: '' };
  const [waiting] = reviewingItems([old]);
  const subject = 'rancher/security-ui-exts#867';

  assert.equal(waiting.data.checking, true);
  assert.deepEqual([nextUpRowActions(waiting).primary.label, nextUpRowActions(waiting).primary.disabled], ['', true], 'a placeholder that starts nothing');
  assert.deepEqual(cards([old], { context: { [subject]: { mine: { at: APPROVED_AT, state: 'APPROVED' } } } }), [['review-response', 'See the new commits']]);
  assert.deepEqual(cards([old], { context: { [subject]: { mine: null } } }), [['review-asked', 'Start the review']], 'read: never reviewed');
  // A row from the "reviewed by me" search is reviewed even when its time is not known yet: never a start.
  const searched = { ...old, reviewRequested: false };

  assert.deepEqual(myReviewOf(searched, {}), { at: '', state: '' });
  assert.equal(reviewingItems([searched])[0].data.checking, true);
  assert.deepEqual(cards([searched], { context: { [subject]: { mine: null } } }), [], 'no submitted review found: nothing to start');
  // The widget reads the person's reviews for a card that waits, and never runs a disabled face.
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /\['rerequest', 'needs-reviewers'\]\.includes\(item\.task\) \|\| item\.data\?\.checking \? \['reviews'\] : \[\]/);
  assert.match(widget, /async runPrimary\(item, primary\) \{\n\s+if \(primary\.disabled\) \{\n\s+return;/);
  assert.match(read('home/next-up-data.ts'), /out\.mine = myReviewIn\(d\.reviews, String\(d\.viewer\)\);/);
});

test('a review workspace not started is no start on a PR the person already reviewed themselves', () => {
  const statuses = { 'lte-pr-867': { kind: 'review', stage: 'agent', pr: 867, title: 'Image details' } };
  const workspaces = [{ name: 'lte-pr-867', repo: 'rancher/security-ui-exts' }];
  const tasks = (reviewed) => workspaceItems({ statuses, workspaces, reviewed }).map((i) => i.task);

  assert.deepEqual(tasks(new Set()), ['review-unstarted']);
  assert.deepEqual(tasks(new Set(['rancher/security-ui-exts#867'])), []);
});

// ── The person's own PRs (the PR view PM at 2776: "I can't even quickly see my pending/draft comments") ──

test('unsent drafted replies on an own PR at "In review": "Review 3 replies", the PR view\'s count, landing on the first to go; Send once all are good', async () => {
  const {
    mineItems, nextUp, draftsToGo, placedAs, TASKS,
  } = await import('../next-up.mjs');
  // rancher/dashboard#19955 at 2776: four drafts, one marked good, reviewer-one asked for changes and is asked again.
  const pr = {
    repo: 'rancher/dashboard', number: 19955, title: 'Disable locked roles', url: 'u', author: ME, draft: false, reviewDecision: 'CHANGES_REQUESTED', reviewers: ['reviewer-one'],
    pushedAt: '2026-11-26T04:32:52Z', commentedAt: '2026-11-24T11:47:18Z', checks: { failing: 0, pending: 0, total: 2 }, mergeState: 'BLOCKED', body: 'x'.repeat(80),
  };
  const subject = 'rancher/dashboard#19955';
  const drafts = [{ id: 1 }, { id: 3, status: 'approved' }, { id: 4 }, { id: 5 }];
  const items = mineItems([pr], { workspaceOf: () => 'lte-issue-11631', context: { [subject]: { drafts, draftsIn: 'earlier-rounds' } } });
  const [card] = nextUp(items).items;

  assert.equal(draftsToGo(drafts), 3, 'as the tracker says "3 to go"');
  assert.equal(card.task, 'reply-drafts', 'its one card, ahead of the changes asked for');
  // With red checks too the replies are still the step, as in its windows (own-next.mjs); the card has the red ones' place.
  const [red] = nextUp(mineItems([{ ...pr, checks: { failing: 2 } }], { workspaceOf: () => 'lte-issue-11631', context: { [subject]: { drafts } } })).items;

  assert.deepEqual([red.task, red.chips.includes(TASKS['pr-red'].label), placedAs(red), red.data.drafts.length], ['reply-drafts', true, 'pr-red', 4]);
  const actions = nextUpRowActions(card);

  assert.deepEqual([actions.primary.label, actions.primary.rule, actions.primary.link], ['Review 3 replies', 'workspace', { open: 'pr', focus: 'first:draft' }]);
  const good = drafts.map((d) => ({ ...d, status: 'approved' }));
  const [ready] = nextUp(mineItems([pr], { workspaceOf: () => 'lte-issue-11631', context: { [subject]: { drafts: good } } })).items;

  assert.deepEqual([nextUpRowActions(ready).primary.label, nextUpRowActions(ready).primary.link], ['Send 4 replies…', { open: 'pr', focus: 'send' }]);
  // Read for every own PR with a workspace, whatever is on show: a draft makes the card, so waiting for one never found it.
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /\.filter\(\(pr\) => workspaceOf\(prWork\(pr\)\.context, pr\.repo\)\)\n\s+\.map\(\(pr\) => \(\{\n\s+subject: [^\n]+need: \['drafts'\]/);
  assert.match(widget, /return \[\.\.\.this\.onShow, \.\.\.own\.slice\(0, OWN_PR_READS\)\];/);
  assert.match(widget, /contextRows: \{\n\s+immediate: true,\n\s+handler\(rows\) \{\n(?:\s+\/\/[^\n]*\n)*\s+if \(rows\.length && this\.statusesRead\) \{\n\s+readContext\(rows\);/);
});

test('an own PR whose reviewer\'s review was dismissed and nobody is asked: "Re-request review…" at the reviewers strip, not new reviewers', async () => {
  const { mineItems, nextUp, prepLineOf } = await import('../next-up.mjs');
  // rancher/dashboard#19667 at 2776: reviewer-two's last review DISMISSED, the decision back to REVIEW_REQUIRED, nobody asked.
  const pr = {
    repo: 'rancher/dashboard', number: 19667, title: 'Build with Vite', url: 'u', author: ME, draft: false, reviewDecision: 'REVIEW_REQUIRED', reviewers: [],
    pushedAt: '2026-11-26T03:24:17Z', commentedAt: '2026-11-03T22:21:52Z', mergeState: 'BLOCKED', body: 'x'.repeat(80),
  };
  const subject = 'rancher/dashboard#19667';
  const ws = () => 'lte-issue-7468';

  assert.deepEqual(mineItems([pr], { workspaceOf: ws }).map((i) => i.task), ['needs-reviewers'], 'until who reviewed is read');
  const [card] = nextUp(mineItems([pr], { workspaceOf: ws, context: { [subject]: { again: ['reviewer-two'] } } })).items;
  const actions = nextUpRowActions(card);

  assert.equal(card.task, 'rerequest');
  assert.deepEqual([actions.primary.label, actions.primary.rule, actions.primary.link], ['Re-request review…', 'workspace', { open: 'pr', focus: 'reviewers' }]);
  assert.equal(prepLineOf(card, { again: ['reviewer-two'] }).text, '@reviewer-two reviewed it · nobody is asked now');
  assert.ok(!mineItems([pr], { workspaceOf: ws, context: { [subject]: { again: ['reviewer-two'] } } }).some((i) => i.task === 'needs-reviewers'));
  // A dismissed review is one a re-request asks again, as the PR view's rerequestEligible counts it.
  assert.match(read('home/next-up-data.ts'), /askableAgain\(d\.reviews/);
  assert.match(read('components/pr/pr-view.mjs'), /return askableAgain\(reviewers/);
  // Who reviewed is read for a needs-reviewers card on show, as for a re-request.
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /\['rerequest', 'needs-reviewers'\]\.includes\(item\.task\) \|\| item\.data\?\.checking \? \['reviews'\] : \[\]/);
});
