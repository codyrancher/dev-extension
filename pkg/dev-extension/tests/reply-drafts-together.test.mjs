// The PR panel's drafted replies, judged and sent as the findings are (2026-11-19): an agent's draft
// reply had its own Send it, so answering a round of feedback posted a comment per thread. Now each draft
// is marked good (its `status`), the pager counts them, and once every one is marked they go out together
// as ONE review of the person's - and or a review is asked for again. Never one comment at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askableAgain } from '../stage-derive.mjs';
import { prFace } from '../components/pr/pr-view.mjs';

import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const send = server.slice(server.indexOf('async function replyDraftsSend('), server.indexOf('async function replyDraftsRerequest('));

test('dev-api: a draft is marked good or not, and an agent\'s rewording makes it unjudged again', () => {
  assert.match(server, /if \(body\?\.status === 'approved' \|\| body\?\.status === 'pending'\) \{\n\s+draft\.status = body\.status;/);
  assert.match(server, /const agent = !!\(await callerOf\(req\)\)\.workspace;/);
  assert.match(server, /if \(agent && text !== draft\.body\) \{\n\s+draft\.status = 'pending';/, 'words the person has not seen are not approved');
});

test('the send: refused until every reply is marked good, then one review with each reply in its thread', () => {
  assert.match(send, /if \(!only && unjudged\.length\) \{\n\s+throw failure\(409, `Mark every reply good first/);
  assert.match(send, /addPullRequestReview\(input: \{ pullRequestId: \$pr \}\)/);
  assert.match(send, /addPullRequestReviewThreadReply\(input: \{ pullRequestReviewId: \$review, pullRequestReviewThreadId: \$thread, body: \$body \}\)/);
  assert.match(send, /submitPullRequestReview\(input: \{ pullRequestReviewId: \$review, event: COMMENT, body: \$body \}\)/);
  assert.match(send, /\} catch \(e\) \{\n\s+await graphql\('mutation\(\$review: ID!\) \{ deletePullRequestReview/, 'never left pending: one stranded review blocks every later submit');
  assert.match(send, /return reviewDocs\.turn\(repo, num, async\(\) => \{/, 'one send at a time: a second press finds nothing left');
  assert.match(send, /await saveReplyDrafts\(repo, num, \(await replyDrafts\(repo, num\)\)\.filter\(\(d\) => !drafts\.some\(\(sent\) => sent\.id === d\.id\)\)\);/);
  assert.match(server, /\['POST', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/reply-drafts\\\/send\$\/, async\(m, url, body\) => \{/);
  assert.ok(uiAggDevApiAllowed('POST', '/my-work/pr/rancher/dashboard/19913/reply-drafts/send'));
});

test('a review asked for again: of whoever commented, asked for changes or was dismissed, never the author, the asker or a bot', async() => {
  const ask = server.slice(server.indexOf('async function replyDraftsRerequest('), server.indexOf('\n}\n', server.indexOf('async function replyDraftsRerequest(')) + 2);
  const asking = async(reviews) => {
    const wrote = [];
    const run = new Function('ghRest', 'ghWrite', 'failure', 'askableAgain', `${ ask }\nreturn replyDraftsRerequest;`)(
      async(method, url) => (/\/reviews\?/.test(url) ? reviews : { user: { login: 'author' } }),
      async(call) => wrote.push(call), (status, message) => Object.assign(new Error(message), { status }), askableAgain,
    );
    const who = await run('owner/name', 7, 'asker').catch((e) => e.status);

    return { who, wrote };
  };
  const review = (login, state, at) => ({ user: { login }, state, submitted_at: `2026-01-0${ at }T00:00:00Z` });

  // A push dismisses an approval: with that one alone it answered 409, on the pull request that most needs it.
  const dismissed = await asking([review('one', 'DISMISSED', 1)]);

  assert.deepEqual(dismissed.who, ['one']);
  assert.deepEqual(dismissed.wrote, [{
    method: 'POST', path: '/repos/owner/name/pulls/7/requested_reviewers', body: { reviewers: ['one'] }, item: { repo: 'owner/name', number: 7 },
  }]);
  assert.deepEqual((await asking([
    review('one', 'CHANGES_REQUESTED', 1), review('two', 'COMMENTED', 1), review('three', 'DISMISSED', 1), review('three', 'APPROVED', 2),
    review('author', 'COMMENTED', 1), review('asker', 'COMMENTED', 1), review('helper[bot]', 'COMMENTED', 1),
  ])).who, ['one', 'two']);
  const none = await asking([review('one', 'APPROVED', 1)]);

  assert.equal(none.who, 409);
  assert.deepEqual(none.wrote, []);
});

test('the panel: Mark good on each draft, no Send it, the count and Send the replies once all are good', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /Send it'/, 'nothing sends a reply on its own');
  assert.doesNotMatch(read('reviews.ts'), /export async function sendReplyDraft\(/);
  // Each draft's buttons are the thread card's (ThreadCard), which the pull request view's walk draws.
  const card = read('components/pr/ThreadCard.vue');

  assert.match(card, /data-testid="dev-draft-good"[\s\S]*?@click="markDraft\(t\)"/);
  assert.match(card, /\{\{ t\.rd\.status === 'approved' \? 'Marked good' : 'Mark good' \}\}/);
  // The walk counts them and the view's face sends them (the findings sheet's footer went, 2026-12-06): "Review N
  // replies", then "Send N replies"; the caret's "Send and re-request review".
  const findings = read('review-findings.ts');
  const section = read('components/review/FindingsSection.vue');
  const pr = read('components/WorkspacePr.vue');

  assert.match(findings, /const good = drafts\.filter\(\(d\) => d\.status === 'approved'\)\.length;\n\n\s+return \{ all: drafts\.length, good, ready: good === drafts\.length \};/);
  const face = (own, good) => prFace({
    own, hosted: true, viewer: 'me', reviewers: [], filed: true, replies: { all: 2, good }, meta: { author: own ? 'me' : 'dev', state: 'OPEN', url: 'u', ci: {} },
  });

  for (const own of [true, false]) {
    assert.deepEqual([face(own, 1).id, face(own, 1).label, face(own, 1).variant], ['go-replies', 'Review 1 reply', 'secondary']);
    assert.deepEqual([face(own, 2).id, face(own, 2).label, face(own, 2).variant], ['send-replies', 'Send 2 replies', 'primary']);
  }
  // The face's press asks first (the walk's send), as every post does; sendReplies is what a yes runs.
  assert.match(pr, /case 'send-replies':\n\s+withWalk\(\(walk\) => walk\.send\('send'\)\);/);
  assert.match(pr, /case 'send-rerequest':\n\s+withWalk\(\(walk\) => walk\.send\('sendRerequest'\)\);/);
  assert.match(section, /const opts = how === 'send' \? \{\} : \{ rerequest: how === 'rerequest' \? 'only' : true \};\n\s+const done = await sendReplyDrafts\(this\.prNumber, this\.repo, note\.trim\(\) \? \{ \.\.\.opts, body: note\.trim\(\) \} : opts\);/);
  // A thread still to go until every reply in it is marked good: the walk's own boxes.
  assert.match(findings, /if \(c\.drafts\?\.length\) \{\n\s+return c\.drafts\.every\(\(d\) => d\.status === 'approved'\) \? 'good' : 'todo';/);
  assert.match(read('workspace-rail.ts'), /status: r\.status === 'approved' \? 'approved' as const : 'pending' as const,/);
});

// A draft answering what has no thread (2026-11-26): rancher/dashboard#19956 had one reply drafted to a review's own
// summary and no inline comments at all, and the send refused it as answering "a thread no longer on the pull request".
const planSource = server.slice(server.indexOf('function replyDraftsPlan('), server.indexOf('/** POST /my-work/pr/{n}/reply-drafts/send'));
// eslint-disable-next-line no-new-func
const { replyDraftsPlan, replyDraftsQuoted } = new Function(`${ planSource }\nreturn { replyDraftsPlan, replyDraftsQuoted };`)();

test('the send places each draft: in its thread, quoted under a review summary or a PR comment it answers, or refused as gone', () => {
  const pr = {
    reviewThreads: { nodes: [{ id: 'T1', comments: { nodes: [{ databaseId: 11 }, { databaseId: 12 }] } }] },
    reviews:       { nodes: [{ databaseId: 6043251896, url: 'https://github.com/r/pull/1#pullrequestreview-6043251896', body: 'Two things left:\r\n\r\n- one\n- two\n- three', author: { login: 'reviewer-three' } }] },
    comments:      { nodes: [{ databaseId: 77, url: 'https://github.com/r/pull/1#issuecomment-77', body: 'Retried the run.', author: { login: 'github-actions' } }] },
  };
  const drafts = [
    { id: 1, in_reply_to: 6043251896, body: 'The reload test now waits for the save.' },
    { id: 2, in_reply_to: 12, body: 'Fixed in the thread.' },
    { id: 3, in_reply_to: 77, body: 'Thanks.' },
    { id: 4, in_reply_to: 999, body: 'Gone.' },
  ];
  const plan = replyDraftsPlan(drafts, pr);

  assert.deepEqual(plan.inThreads.map((p) => [p.draft.id, p.thread]), [[2, 'T1']]);
  assert.deepEqual(plan.quoted.map((p) => [p.draft.id, p.to.kind]), [[1, 'review'], [3, 'comment']]);
  assert.deepEqual(plan.lost.map((d) => d.id), [4]);

  const body = replyDraftsQuoted('Thanks for the review.', plan.quoted);

  assert.equal(body, [
    'Thanks for the review.',
    '',
    "> [reviewer-three's review](https://github.com/r/pull/1#pullrequestreview-6043251896):",
    '> Two things left:',
    '> - one',
    '> - two',
    '> …',
    '',
    'The reload test now waits for the save.',
    '',
    "> [github-actions's comment](https://github.com/r/pull/1#issuecomment-77):",
    '> Retried the run.',
    '',
    'Thanks.',
  ].join('\n'));
  assert.equal(replyDraftsQuoted('', []), '', 'nothing to say is no body, as before');
});

test('#19956: a review-summary draft on a pull request with no inline comments is sent, not refused', () => {
  const pr = { reviewThreads: { nodes: [] }, reviews: { nodes: [{ databaseId: 6043251896, url: 'u', body: 'Changes', author: { login: 'reviewer-three' } }] }, comments: { nodes: [] } };
  const plan = replyDraftsPlan([{ id: 1, in_reply_to: 6043251896, body: 'Done.' }], pr);

  assert.equal(plan.lost.length, 0);
  assert.equal(plan.inThreads.length, 0);
  assert.equal(plan.quoted.length, 1);
  assert.match(send, /const \{ inThreads, quoted, lost \} = replyDraftsPlan\(drafts, pr\);/);
  assert.match(send, /const said = replyDraftsQuoted\(body, quoted\);/);
  assert.match(server, /reviews\(last: 100\) \{ nodes \{ databaseId url body author \{ login \} \} \}/);
});
