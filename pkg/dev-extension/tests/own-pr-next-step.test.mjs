// The person, 2026-12-28: "If a workspace is sitting in pr and it has failing CI we should see it in my work after reviews
// in priority. If CI is passing and we haven't re-requested a review that should be in my-work coming after the CI failing in
// priority, I need to re-request the review to get it off my work." From the queue's rows and the workspaces' statuses to
// the sections as My Work draws them, through the widget's own methods.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import {
  nextUp, workspaceItems, mineItems, reviewingItems, otherItems, placedAs, nextUpRowActions, prepLineOf, doneMatches, TASKS,
} from '../next-up.mjs';
import {
  nextUpRefs, nextUpMilestone, milestoneDue, repoBadge, codePrs, updatedLine, prDecision, prReviewers,
} from '../next-up-refs.mjs';
import { nextUpRepoOf } from '../next-up-filter.mjs';
import { nextUpBoards, issueLabels } from '../next-up-labels.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { issueTracks, isDocsRepo } from '../link-rules.mjs';
import { attentionRank, ATTENTION_RANK, CHECKS_LABEL, askableAgain, fixWork } from '../stage-derive.mjs';
import { rerequestEligible, reviewerStates } from '../components/pr/pr-view.mjs';
import {
  workbenchRank, workbenchOrder, workbenchSections, workbenchWithin, workbenchEpic, spread,
} from '../workbench-order.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const AT = Date.now();
const ago = (min) => new Date(AT - min * 60_000).toISOString();
const REPO = 'example-org/app';
const ME = 'a-person';
const GREEN = { failing: 0, pending: 0, total: 4 };
const RED = { failing: 2, pending: 0, total: 4 };
const RUNNING = { failing: 0, pending: 2, total: 4 };
const review = (login, state, min = 300) => ({ login, state, at: ago(min) });
const DISMISSED = [review('a-reviewer', 'DISMISSED')];

/** An open pull request of the person's, as the queue's row has it: green, waiting on the reviewer asked. */
const pr = (number, extra = {}) => ({
  repo: REPO, number, title: `FAKE PR ${ number }`, author: ME, url: '', draft: false, approved: false, reviewDecision: 'REVIEW_REQUIRED', mergeState: 'BLOCKED', updatedAt: ago(number), createdAt: ago(9000), pushedAt: ago(100), commentedAt: '', heardAt: '', reviewers: ['a-reviewer'], reviews: [], changesBy: [], body: 'x'.repeat(80), checks: GREEN, ...extra,
});
/** The picture's: open, green, its one review dismissed, and nobody asked. */
const forgotten = (number, extra = {}) => pr(number, { reviewers: [], reviews: DISMISSED, ...extra });
const changes = (number, extra = {}) => pr(number, {
  reviewers: [], reviewDecision: 'CHANGES_REQUESTED', reviews: [review('a-reviewer', 'CHANGES_REQUESTED', 50)], changesBy: ['a-reviewer'], ...extra,
});
const theirs = (number) => ({
  repo: REPO, number, title: 'FAKE theirs', author: 'a-teammate', reviewRequested: true, updatedAt: ago(number),
});
const fix = (n, extra) => ({
  kind: 'fix', stage: 'review', tone: 'waiting', label: 'waiting for a reviewer', agent: 'idle', title: `FAKE fix ${ n }`, pr: n, readAt: AT - 60_000, ...extra,
});

/** NextUpWidget's own method or computed `signature`, run with `globals` as its module's imports. */
function widget(signature, globals = {}) {
  const source = read('components/home/widgets/NextUpWidget.vue');
  const start = source.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `NextUpWidget has ${ signature }`);
  const body = source.slice(start + signature.length + 7, source.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim()).filter(Boolean);
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

function fromStatus(name) {
  const source = read('workspace-status.ts');
  const at = source.indexOf(`export function ${ name }(`);

  // eslint-disable-next-line no-new-func
  return new Function('attentionTone', 'CHECKS_LABEL', `${ stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 3)).replace('export function', 'function') }\nreturn ${ name };`);
}

const attentionTone = fromStatus('attentionTone')(undefined, CHECKS_LABEL);
const attentionReason = fromStatus('attentionReason')(attentionTone, CHECKS_LABEL);

/**
 * My Work over the queue (`mine`, `reviewing`, `issues`) and the workspaces' `statuses` (each on its pull request), with
 * what was read of the pull requests (`context`) and what was just finished: `{ items, sections, at(number) }`.
 */
function board({
  mine = [], reviewing = [], issues = [], statuses = {}, context = {}, finished = [], now = AT,
}) {
  const names = Object.keys(statuses);
  const workspaceOf = (row) => names.find((name) => statuses[name].pr === row.number) || '';
  const { items, groups } = nextUp([
    ...workspaceItems({ statuses, context, workspaces: names.map((name) => ({ name, repo: REPO, identity: { kind: 'fix', issue: 1 }, owner: '' })) }),
    ...mineItems(mine, { workspaceOf, context }),
    ...reviewingItems(reviewing),
    ...otherItems({ issues }),
  ], { finished, now });
  const infoOf = widget('infoOf(item)', {
    nextUpRefs, prDecision, prReviewers, attentionTone, attentionReason, agentBackgroundOf: () => false, nextUpMilestone, milestoneDue, repoBadge, nextUpRepoOf, codePrs, issueTracks, nextUpBoards, issueLabels, updatedLine, nextUpTone,
  });
  const prRows = Object.fromEntries([...mine, ...reviewing].map((row) => [`${ REPO }#${ row.number }`, row]));
  const self = {
    live: groups, frozen: null, whole: {}, resolved: {}, started: {}, made: {}, cleared: {}, work: { login: ME }, filterContext: {}, openByIssue: new Map(),
    data: { statuses, context, heard: true, conversations: [] }, workspaceRows: Object.fromEntries(names.map((name) => [name, { name, repo: REPO }])), queueRows: { prRows, issueRows: {} },
    infoOf,
    rankOf:          widget('rankOf(item)', { workbenchRank, attentionRank }),
    withinOf:        widget('withinOf(item)', { workbenchWithin, workbenchEpic, placedAs }),
    docsIssueOf:     widget('docsIssueOf(item)', { isDocsRepo }),
    workspaceNameOf: widget('workspaceNameOf(item)'),
  };
  const computed = (signature, globals) => Object.defineProperty(self, signature.replace('()', ''), { get: () => widget(signature, globals).call(self) });

  computed('refsContext()');
  computed('ordered()', { workbenchOrder });
  computed('flat()');
  computed('sections()', { workbenchSections });
  const sections = Object.fromEntries(self.sections.map((s) => [s.id, s]));
  const placed = (number) => self.sections.flatMap((s) => s.items.map((i) => [s.id, i])).filter(([, i]) => i.number === number).map(([id, i]) => `${ id }: ${ i.task }`).join(', ');

  return { items, sections, at: placed, shown: (id) => (sections[id]?.shown || []).map((i) => `${ i.task } ${ i.number }`) };
}

test('Your turn: reviews for others, a red pull request of theirs, the one to ask again on, then the rest', () => {
  const drawn = board({
    reviewing: [theirs(301)],
    mine:      [pr(11, { mergeState: 'DIRTY' }), changes(12), forgotten(13), pr(14, { checks: RED }), pr(15, { reviewers: [] }), pr(16, { checks: RED, draft: true })],
  });

  assert.deepEqual(drawn.shown('mine'), ['review-asked 301', 'pr-red 14', 'rerequest 13', 'changes-requested 12', 'conflicts 11', 'needs-reviewers 15']);
  assert.deepEqual(drawn.sections.mine.items.at(-1).task, 'pr-red', 'a draft\'s red checks stay where they were, with the stuck ones');
  // The same order from Next up's own table.
  assert.deepEqual(drawn.items.map((i) => i.number), [301, 14, 13, 12, 11, 16, 15]);
});

test('the picture\'s: green, its one review dismissed, nobody asked, is a re-request from the queue\'s row alone', () => {
  const card = board({ mine: [forgotten(13, { commentedAt: ago(10), heardAt: ago(280) })] }).items[0];

  assert.equal(card.task, 'rerequest', 'before anything of the pull request is read');
  assert.equal(nextUpRowActions(card).primary.label, 'Re-request review…');
  assert.equal(prepLineOf(card, {}).text, '@a-reviewer reviewed it · nobody is asked now');
  assert.deepEqual(prDecision(forgotten(13), { me: ME }).map((b) => [b.label, b.tone]), [['Nobody asked', 'attention']], 'its badge does not say it waits for a review');
  assert.deepEqual(prDecision(pr(13), { me: ME }).map((b) => b.label), ['Waiting for review']);
  // Read, with the one thread they answered: the same card.
  const threads = [{ resolved: false, lastAuthor: ME, body: 'Done.' }];

  assert.equal(board({ mine: [forgotten(13)], context: { [`${ REPO }#13`]: { again: ['a-reviewer'], threads } } }).at(13), 'mine: rerequest');
});

test('when it shows: reviewed before in any way but an approval, nobody asked, and no check failing or running', () => {
  const at = (row) => board({ mine: [row] }).at(13);

  assert.equal(at(forgotten(13, { reviews: [review('a-reviewer', 'COMMENTED')] })), 'mine: rerequest', 'only commented');
  assert.equal(at(forgotten(13, { checks: null })), 'mine: rerequest', 'no checks at all');
  assert.equal(at(forgotten(13, { reviewers: ['b-reviewer'] })), 'theirs: pr-ongoing', 'a second reviewer is still asked');
  assert.equal(at(forgotten(13, { checks: RUNNING })), 'theirs: pr-ongoing', 'its checks run');
  assert.equal(at(forgotten(13, { checks: RED })), 'mine: pr-red', 'red first');
  assert.equal(at(forgotten(13, { draft: true })), 'done: draft-green', 'a draft asks nobody');
  assert.equal(at(forgotten(13, { approved: true, reviewDecision: 'APPROVED', mergeState: 'CLEAN' })), 'done: merge');
  assert.equal(at(forgotten(13, { reviews: [review('a-tool[bot]', 'COMMENTED'), review('copilot-pull-request-reviewer', 'COMMENTED')] })), 'mine: needs-reviewers', 'a bot is nobody to ask');
  assert.equal(at(changes(13, { pushedAt: ago(10) })), 'mine: rerequest', 'pushed since the changes were asked for');
  assert.equal(at(changes(13, { pushedAt: ago(10), checks: RUNNING })), 'theirs: pr-ongoing', 'pushed, and its checks run');
});

test('on one pull request the next step wins: conflicts, red checks, what the reviewers said, then asking again', () => {
  const red = board({ mine: [changes(14, { checks: RED, mergeState: 'DIRTY' })] });

  assert.equal(red.at(14), 'mine: conflicts', 'its checks can\'t pass before the conflicts are gone');
  assert.equal(placedAs(red.items[0]), 'pr-red', 'and it keeps the place its failing checks have');
  assert.deepEqual(red.items[0].chips, ['changes-requested', 'pr-red'].map((task) => TASKS[task].label), 'the rest are said on the card');
  // Asked for after the last push: the changes come first.
  assert.equal(board({ mine: [changes(14)] }).at(14), 'mine: changes-requested');
  // It does not merge: asking somebody to read it again is not the step yet, and the card says it is left.
  const dirty = board({ mine: [forgotten(13, { mergeState: 'DIRTY' })] });

  assert.equal(dirty.at(13), 'mine: conflicts');
  assert.deepEqual(dirty.items[0].chips, [TASKS.rerequest.label]);
  // A thread the person has not answered, in its workspace's words or as read for the card.
  const feedback = { 'lte-issue-1': fix(13, { stage: 'feedback', tone: 'attention', label: '1 thread to answer' }) };
  const threads = [{ resolved: false, lastAuthor: 'a-reviewer', body: 'Why?' }];

  assert.equal(board({ mine: [forgotten(13)], statuses: feedback }).at(13), 'mine: fix-feedback');
  assert.equal(board({ mine: [forgotten(13)], context: { [`${ REPO }#13`]: { again: ['a-reviewer'], threads } } }).at(13), 'mine: fix-feedback');
  assert.equal(board({ mine: [changes(13, { pushedAt: ago(10) })], context: { [`${ REPO }#13`]: { again: ['a-reviewer'], threads } } }).at(13), 'mine: changes-requested');
  // Its agent asked something first: the agent is the one stopped.
  assert.equal(board({ mine: [pr(14, { checks: RED })], statuses: { 'lte-issue-1': fix(14, { tone: 'asking', label: '2 checks failing', agent: 'input' }) } }).at(14), 'asking: pr-red');
});

test('feedback with every thread answered asks again, and stands with the re-requests', () => {
  const statuses = { 'lte-issue-1': fix(13, { stage: 'feedback', tone: 'attention', label: 'changes requested by a-reviewer' }) };
  const context = { [`${ REPO }#13`]: { again: ['a-reviewer'], threads: [{ resolved: false, lastAuthor: ME, body: 'Done.' }] } };
  const mine = [changes(13), changes(12)];
  const drawn = board({ mine, statuses, context });

  assert.deepEqual(drawn.shown('mine'), ['changes-requested 13', 'changes-requested 12']);
  assert.equal(drawn.items[0].step, 'rerequest');
  assert.equal(placedAs(drawn.items.find((i) => i.number === 13)), 'rerequest');
  assert.equal(placedAs(board({ mine: [changes(13, { checks: RUNNING })], statuses, context }).items[0]), 'changes-requested', 'not while its checks run');
  assert.equal(placedAs(board({ mine: [changes(13, { commentedAt: ago(5), heardAt: ago(5) })], statuses, context }).items[0]), 'changes-requested', 'nor with a comment to answer');
});

test('red checks are Your turn in My Work, whatever the sidebar draws them as; an agent at work on them is not', () => {
  const failing = (extra) => ({ 'lte-issue-1': fix(14, { tone: 'asking', label: '2 checks failing', ...extra }) });
  const mine = [pr(14, { checks: RED })];

  assert.equal(attentionRank(failing()['lte-issue-1']), ATTENTION_RANK.asking, 'the sidebar keeps its own order');
  assert.equal(board({ mine, statuses: failing() }).at(14), 'mine: pr-red');
  assert.equal(board({ mine, statuses: failing({ agent: 'working' }) }).at(14), 'moving: pr-red', 'its agent is on the checks');
  assert.equal(board({ mine: [changes(14)], statuses: { 'lte-issue-1': fix(14, { stage: 'feedback', tone: 'attention', agent: 'working' }) } }).at(14), 'moving: changes-requested', 'or on the feedback');
  // An agent's own red draft, likewise not among the agents that ask.
  assert.equal(board({ mine: [pr(14, { checks: RED, draft: true })], statuses: failing({ stage: 'draft' }) }).at(14), 'mine: pr-red');
});

test('a press that asks takes the card away at once, and a slow read does not bring it back', () => {
  const statuses = { 'lte-issue-1': fix(13, { tone: 'attention', label: 'nobody is asked to look again' }) };
  const finished = [{ detail: { task: 'reviewers-requested', repo: REPO, number: 13 }, at: AT }];

  assert.equal(board({ mine: [forgotten(13)], statuses }).at(13), 'mine: rerequest');
  assert.equal(board({ mine: [forgotten(13)], statuses, finished }).at(13), '');
  // The queue is read before its workspace: waiting on the reviewer, not back in Your turn for the workspace's old word.
  assert.equal(board({ mine: [pr(13)], statuses, finished }).at(13), 'theirs: pr-ongoing');
  // They look again and only comment: news since the press, with no push.
  const later = [review('a-reviewer', 'COMMENTED', -5)];

  assert.equal(board({ mine: [forgotten(13, { reviews: later })], finished }).at(13), 'mine: rerequest');
  // Sending replies asks nobody, so it does not take the re-request away.
  assert.equal(doneMatches({ task: 'rerequest', repo: REPO, number: 13 }, { task: 'replies-sent', repo: REPO, number: 13 }), false);
});

test('asked again from a feedback card: gone until its workspace is read again, then as that says', () => {
  const at = (readAt, row) => board({
    mine: [row], finished: [{ detail: { task: 'reviewers-requested', repo: REPO, number: 13 }, at: AT }], statuses: { 'lte-issue-1': fix(13, { stage: 'feedback', tone: 'attention', label: 'changes requested by a-reviewer', readAt }) },
  }).at(13);

  assert.equal(at(AT - 1000, changes(13)), '', 'neither has heard');
  assert.equal(at(AT - 1000, changes(13, { reviewers: ['a-reviewer'] })), '', 'the queue has');
  assert.equal(at(AT + 1000, changes(13, { reviewers: ['a-reviewer'] })), 'mine: fix-feedback', 'read since, and still feedback');
});

test('checks that fail again after a rerun come back with no push', () => {
  const finished = [{ detail: { task: 'ci-rerun', repo: REPO, number: 14 }, at: AT }];
  const at = (minutes) => board({ mine: [pr(14, { checks: RED })], finished, now: AT + minutes * 60_000 }).at(14);

  assert.deepEqual([at(0), at(9), at(11)], ['', '', 'mine: pr-red']);
});

test('Your turn\'s six hold a red pull request and a re-request, however many reviews and red ones there are', () => {
  const drawn = board({
    reviewing: [301, 302, 303, 304].map(theirs), mine: [forgotten(13), ...[21, 22, 23, 24].map((n) => pr(n, { checks: RED })), changes(12)],
  });

  assert.deepEqual(drawn.shown('mine'), ['review-asked 301', 'review-asked 302', 'review-asked 303', 'pr-red 21', 'pr-red 22', 'rerequest 13']);
  assert.equal(drawn.sections.mine.items.length, 10, 'and the rest behind Show more');
  // A milestone due soon still goes first, and leaves them their places.
  const soon = [1, 2, 3, 4, 5, 6].map((n) => ({
    repo: REPO, number: 100 + n, title: 'FAKE issue', url: '', assignedAt: ago(9000), createdAt: ago(9000), milestone: 'v9', milestoneDue: new Date(AT + 86_400_000).toISOString(),
  }));
  const due = board({ issues: soon, reviewing: [theirs(301)], mine: [forgotten(13), pr(21, { checks: RED })] }).shown('mine');

  assert.equal(due[0].split(' ')[0], 'issue-not-started');
  assert.deepEqual(due.slice(3), ['review-asked 301', 'pr-red 21', 'rerequest 13']);
  assert.deepEqual(spread(['a', 'a', 'a', 'b'], 3, (k) => k, ['c']), ['a', 'a', 'a', 'b'], 'nothing is held for a kind with no card');
});

test('one rule for who can be asked again: the queue\'s row, the pull request view and the workspace\'s words', () => {
  const said = (author, state, min) => ({ author, state, submittedAt: ago(min) });
  const history = [said('a-reviewer', 'APPROVED', 90), said('a-reviewer', 'COMMENTED', 80), said('b-reviewer', 'CHANGES_REQUESTED', 70), said('b-reviewer', 'COMMENTED', 60), said('c-reviewer', 'COMMENTED', 50), said(ME, 'COMMENTED', 40), said('a-tool[bot]', 'COMMENTED', 30), said('d-reviewer', 'PENDING', 20)];

  assert.deepEqual(askableAgain(history, ['C-Reviewer'], [ME]), ['b-reviewer'], 'a comment leaves an approval standing');
  assert.deepEqual(rerequestEligible(reviewerStates({ author: ME, reviewers: ['c-reviewer'] }, history), ME), ['b-reviewer']);
  // The queue's row until the pull request is read, that read after it, and a review newer than the read again the row.
  const again = (ctx, reviews) => board({ mine: [forgotten(13, { reviews })], context: { [`${ REPO }#13`]: ctx } }).at(13);

  assert.equal(again({ again: [], againAt: AT }, [review('a-tool', 'COMMENTED')]), 'mine: needs-reviewers');
  assert.equal(again({ again: [], againAt: AT - 9e6 }, [review('a-reviewer', 'COMMENTED', 5)]), 'mine: rerequest');
});

test('the workspace says nobody is asked to look again, not that it waits for a reviewer', () => {
  const words = (meta, reviews, agent = 'idle') => {
    const { label, tone, stage } = fixWork({ meta: { author: ME, ci: GREEN, reviewers: [], ...meta }, reviews, threads: [] }, agent);

    return [label, tone, stage];
  };
  const dismissed = [{ author: 'a-reviewer', state: 'DISMISSED', submittedAt: ago(9) }];

  assert.deepEqual(words({}, dismissed), ['nobody is asked to look again', 'attention', 'review']);
  assert.deepEqual(words({ reviewers: ['b-reviewer'] }, dismissed), ['waiting for a reviewer', 'waiting', 'review']);
  assert.deepEqual(words({ ci: RUNNING }, dismissed), ['Checks 2 running', 'working', 'review']);
  assert.deepEqual(words({ ci: RED }, dismissed), ['2 checks failing', 'asking', 'review']);
  assert.deepEqual(words({}, [{ ...dismissed[0], state: 'APPROVED' }]), ['waiting for a reviewer', 'waiting', 'review'], 'one approval of two');
  assert.deepEqual(words({}, []), ['needs a reviewer', 'attention', 'review']);
  assert.deepEqual(words({ draft: true }, dismissed)[2], 'draft');
});
