// An own pull request whose reviewer asked for changes and is asked to look again waits on them: not "Re-request
// review…", not "Changes requested" (rancher/dashboard#20199, 2026-12-24). GitHub keeps its decision at
// CHANGES_REQUESTED until they review again, and leaves whoever is asked now out of `latestReviews`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { myWorkShow, MY_WORK_PR_FIELDS, MY_WORK_SHOW_VERSION, myWorkShowStale } from '../dev-api/my-work-queue.mjs';
import { mineItems, nextUp, nextUpRowActions, prepLineOf, readyToAskAgain } from '../next-up.mjs';
import { changesStand, prDecision, prReviewers } from '../next-up-refs.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { TONE_RANK } from '../workbench-order.mjs';
import { ATTENTION_RANK } from '../stage-derive.mjs';

const ME = 'octo-user';
const conn = (nodes) => ({ nodes });
const review = (login, state, submittedAt = '2026-12-23T21:26:32Z') => ({ author: { login }, state, submittedAt });

/** GitHub's own answer for a pull request, as the poll reads it, and the queue's row of it. */
const node = ({ asked = [], latest = [], opinions = [], decision = 'CHANGES_REQUESTED' } = {}) => ({
  __typename: 'PullRequest', author: { login: ME }, reviewDecision: decision, mergeStateStatus: 'BLOCKED', bodyText: 'x'.repeat(80), createdAt: '2026-12-22T22:10:48Z',
  repository: { nameWithOwner: 'octo/app' }, reviewRequests: conn(asked.map((login) => ({ requestedReviewer: { login } }))),
  latestReviews: conn(latest), latestOpinionatedReviews: conn(opinions), reviews: conn([...opinions, review(ME, 'COMMENTED', '2026-12-24T17:22:49Z')]),
  commits: conn([]), comments: conn([]), myWorkHead: conn([{ commit: { committedDate: '2026-12-23T21:33:31Z' } }]),
});
const rowOf = (of) => ({ ...myWorkShow(node(of), ME), repo: 'octo/app', number: 7, title: 'Merge the tabs', url: 'u', draft: false, state: 'OPEN' });
const cards = (row) => nextUp(mineItems([row], { workspaceOf: () => 'lte-issue-5' })).items;

const AGAIN = { asked: ['octo-reviewer'], opinions: [review('octo-reviewer', 'CHANGES_REQUESTED')] };

test('the queue keeps whose change request stands, asked again or not, and rows from before it are read again', () => {
  assert.deepEqual([rowOf(AGAIN).changesBy, rowOf(AGAIN).reviews, rowOf(AGAIN).reviewers], [['octo-reviewer'], [], ['octo-reviewer']]);
  assert.deepEqual(rowOf({ opinions: [review('octo-reviewer', 'APPROVED')] }).changesBy, []);
  assert.deepEqual(myWorkShow({ ...node(), latestOpinionatedReviews: undefined }, ME).changesBy, []);
  assert.ok(MY_WORK_PR_FIELDS.includes('latestOpinionatedReviews(first: 10) { nodes { author { login } state } }'));
  assert.ok(MY_WORK_SHOW_VERSION >= 25 && myWorkShowStale({ show: { v: 24 } }));
  assert.match(fs.readFileSync(new URL('../dev-api/my-work-queue.mjs', import.meta.url), 'utf8'), /changesBy: {6}show\.changesBy \|\| \[\],/, 'and the row the page gets has it');
});

test('asked again: it waits on the reviewer, and nothing says to ask them or that changes are requested', () => {
  const [card, ...more] = cards(rowOf(AGAIN));

  assert.deepEqual([card.task, more.length], ['pr-ongoing', 0]);
  assert.equal(TONE_RANK[nextUpTone(card).tone], ATTENTION_RANK.theirs, 'under Waiting on others');
  assert.doesNotMatch(JSON.stringify(nextUpRowActions(card)), /[Rr]e-request/);
  assert.deepEqual(prDecision(rowOf(AGAIN), { me: ME }).map((b) => [b.label, b.tone]), [['Waiting for review', 'waiting']]);
  assert.deepEqual(prReviewers(rowOf(AGAIN), { me: ME }).map((p) => p.title), ['@octo-reviewer was asked to look again'], 'not "has not reviewed yet"');
  assert.deepEqual(cards({ ...rowOf(AGAIN), reviewers: ['Octo-Reviewer'] }).map((i) => i.task), ['pr-ongoing'], 'a login is one in any case');
});

test('not asked again, or only somebody else asked: the change request is still the person\'s to answer', () => {
  const standing = [review('octo-reviewer', 'CHANGES_REQUESTED')];
  const alone = rowOf({ latest: standing, opinions: standing });
  const other = rowOf({ asked: ['octo-second'], latest: standing, opinions: standing });
  // They commented after it: their latest review is the comment, and their verdict still stands.
  const commented = rowOf({ asked: ['octo-second'], latest: [review('octo-reviewer', 'COMMENTED')], opinions: standing });
  const oneOfTwo = rowOf({ asked: ['octo-reviewer'], opinions: [...standing, review('octo-second', 'CHANGES_REQUESTED')] });

  for (const row of [alone, other, commented, oneOfTwo]) {
    assert.equal(changesStand(row), true);
    assert.deepEqual(prDecision(row, { me: ME }).map((b) => b.label), ['Changes requested']);
  }
  assert.deepEqual([other, commented, oneOfTwo].map((row) => cards(row)[0].task), Array(3).fill('changes-requested'));
  assert.equal(cards(alone)[0].task, 'rerequest', 'pushed since, and nobody asked');
  // A row read before the queue kept whose it is: as before, until it is read again.
  assert.equal(changesStand({ reviewDecision: 'CHANGES_REQUESTED', reviewers: ['octo-reviewer'] }), true);
  assert.equal(changesStand({ reviewDecision: 'APPROVED', changesBy: ['octo-reviewer'] }), false);
  assert.equal(changesStand(null), false);
});

test('a feedback card never offers to ask somebody who is asked already', () => {
  const threads = [{ resolved: false, lastAuthor: ME, body: 'Fixed.' }];
  const card = { task: 'fix-feedback', origin: 'workspace', why: '1 comment to answer', data: {} };

  assert.equal(readyToAskAgain({ threads }, ME), true, 'who is not read yet');
  assert.equal(readyToAskAgain({ threads, again: ['octo-reviewer'] }, ME), true);
  assert.equal(readyToAskAgain({ threads, again: [] }, ME), false);
  assert.equal(readyToAskAgain({}, ME), false);
  assert.equal(prepLineOf(card, { threads, again: [], me: ME }).text, '1 comment to answer', 'what its workspace says waits');

  // The card's own read, less whoever its pull request's row says was asked since.
  const widget = fs.readFileSync(new URL('../components/home/widgets/NextUpWidget.vue', import.meta.url), 'utf8');
  const at = widget.indexOf('    askContextOf(item) {\n');
  // eslint-disable-next-line no-new-func
  const askContextOf = new Function('item', widget.slice(widget.indexOf('{\n', at) + 2, widget.indexOf('\n    },\n', at)));
  const self = (reviewers) => ({ data: { context: { s: { threads, again: ['octo-reviewer', 'octo-second'] } } }, prOf: () => ({ reviewers }) });

  assert.deepEqual(askContextOf.call(self(['Octo-Reviewer']), { subject: 's' }).again, ['octo-second']);
  assert.deepEqual(askContextOf.call(self(undefined), { subject: 's' }).again, ['octo-reviewer', 'octo-second']);
  assert.deepEqual(askContextOf.call(self([]), { subject: 'none' }), {});
  assert.match(widget, /const context = this\.askContextOf\(item\);\n\s+const facts = ownFactsOf\(/, 'and its button is decided by that read');
  assert.match(widget, /prepLineOf\(this\.withPr\(item\), \{ \.\.\.this\.askContextOf\(item\), me: /);
});
