// Drafted replies posted as comments from the pull request view's main button (the person, 2026-12-04: "Replies needs
// the ability to just post as comment as well, not just findings"). A reply send was already a review that comments
// (dev-api's replyDraftsSend submits with event COMMENT), but the main button offered it only as its face, which the
// findings took first. Now the caret offers the reply sends whenever replies are drafted, findings and replies can go
// together as comments only, and the Replies tab's face is sending them. GitHub is a fake here: nothing is posted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { prFace, prMenu } from '../components/pr/pr-view.mjs';
import {
  replyEffect, bothEffect, replySendQuestion, bothQuestion, postBothAsComments, postCount,
} from '../review-post.mjs';
import {
  SHIPPED_ACTIONS, ACTION_CONTEXTS, actionButton, defaultSelection, prActionId, addReason, actionOf,
} from '../action-registry.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const labels = (rows) => rows.filter((r) => !r.divider).map((r) => r.label);
const row = (rows, id) => rows.find((r) => r.id === id);

const meta = {
  author: 'dev', state: 'OPEN', url: 'https://github.com/o/r/pull/879', ci: { failing: 0, pending: 0, total: 3 }, reviewers: [], approvedBy: [],
};
// Someone else's pull request, as #879 was: one finding and one reply, both marked good, the agent's run idle.
const theirs = {
  own: false, hosted: true, viewer: 'me', meta, reviewers: [], eligible: [], filed: true, prLevelFinding: true, runExists: true, runIdle: true,
  findings: { all: 1, good: 1, ready: true, skipped: 0 }, replies: { all: 1, good: 1, ready: true },
};

test('what a reply send did before, and still does: one review whose event is COMMENT, so never a verdict', () => {
  const server = read('dev-api/server.mjs');
  const send = server.slice(server.indexOf('async function replyDraftsReview('), server.indexOf('async function replyDraftsRerequest('));

  assert.match(send, /submitPullRequestReview\(input: \{ pullRequestReviewId: \$review, event: COMMENT, body: \$body \}\)/);
  assert.doesNotMatch(send, /APPROVE|REQUEST_CHANGES/, 'no verdict is ever sent with replies');
  // Each press's write: the replies alone, with review asked for again, or only the asking.
  const section = read('components/review/FindingsSection.vue');

  assert.match(section, /const opts = how === 'send' \? \{\} : \{ rerequest: how === 'rerequest' \? 'only' : true \};\n\s+const done = await sendReplyDrafts\(this\.prNumber, this\.repo, note\.trim\(\) \? \{ \.\.\.opts, body: note\.trim\(\) \} : opts\);/);
});

test('the caret offers the reply sends whenever replies are drafted, with what each records', () => {
  const rows = prMenu(theirs);

  assert.equal(prFace(theirs).id, 'post-findings', 'the Conversation tab: the findings come first, as they did');
  assert.deepEqual(row(rows, 'send-replies'), { id: 'send-replies', label: 'Send 1 reply', description: 'Comments on GitHub with 1 reply, without a verdict' });
  assert.deepEqual(row(rows, 'post-all-comments'), {
    id: 'post-all-comments', label: 'Post 1 finding and 1 reply as comments only', description: 'Comments on GitHub with 1 finding and 1 reply, without a verdict',
  });
  // Beside replies, the findings' own rows say they post the findings alone.
  assert.deepEqual(labels(rows).filter((l) => /^Post /.test(l)), ['Post 1 finding and approve', 'Post 1 finding as comments only', 'Post 1 finding and 1 reply as comments only']);
  // Plurals, honest counts.
  const many = { ...theirs, findings: { all: 3, good: 3, ready: true }, replies: { all: 2, good: 2, ready: true } };

  assert.equal(row(prMenu(many), 'send-replies').label, 'Send 2 replies');
  assert.equal(row(prMenu(many), 'post-all-comments').label, 'Post 3 findings and 2 replies as comments only');
  assert.equal(row(prMenu(many), 'post-all-comments').description, 'Comments on GitHub with 3 findings and 2 replies, without a verdict');
  assert.equal(postCount(1, 'reply', 'replies'), '1 reply');
  assert.equal(postCount(0, 'finding'), '0 findings');
  // No replies: the findings' rows read as they always have, and there is nothing to post together.
  const alone = prMenu({ ...theirs, replies: null });

  assert.deepEqual(labels(alone).slice(0, 2), ['Post and approve', 'Post as comments only']);
  assert.ok(!row(alone, 'post-all-comments') && !row(alone, 'send-replies'));
});

test('while a reply is still to go its sends wait, saying on what, and nothing is posted together', () => {
  const mine = {
    ...theirs, own: true, viewer: 'dev', findings: null, eligible: ['reviewer-one'],
  };
  const rows = prMenu({ ...mine, replies: { all: 3, good: 1, ready: false } });

  assert.deepEqual(row(rows, 'send-replies'), { id: 'send-replies', label: 'Send 3 replies', disabled: true, description: 'Mark the other 2 good first' });
  assert.deepEqual(row(rows, 'send-rerequest'), { id: 'send-rerequest', label: 'Send and re-request review', disabled: true, description: 'Mark the other 2 good first' });
  assert.deepEqual(row(rows, 'rerequest-only'), { id: 'rerequest-only', label: 'Re-request review only…' }, 'the asking alone needs no reply marked');
  assert.ok(!row(rows, 'post-all-comments'));
  assert.equal(row(prMenu({ ...theirs, replies: { all: 2, good: 1 } }), 'send-replies').description, 'Mark the last one good first');
  // Findings still to go: their rows and the joint post wait, the reply send does not.
  const findingsToGo = prMenu({ ...theirs, findings: { all: 2, good: 1, ready: false } });

  assert.ok(!row(findingsToGo, 'post-all-comments') && !row(findingsToGo, 'post:postComments'));
  assert.equal(row(findingsToGo, 'send-replies').disabled, undefined);
});

test('send and re-request only where someone can be asked again, and never on a closed pull request', () => {
  assert.ok(!row(prMenu(theirs), 'send-rerequest'), 'nobody to ask again');
  assert.ok(!row(prMenu({ ...theirs, eligible: ['reviewer-one'] }), 'send-rerequest'), 'nor on somebody else\'s: they ask for their reviews');
  const asked = prMenu({
    ...theirs, own: true, viewer: 'dev', eligible: ['reviewer-one'],
  });

  assert.equal(row(asked, 'send-rerequest').description, 'Comments on GitHub with 1 reply, without a verdict, then asks for review again');
  for (const ended of [{ state: 'CLOSED' }, { state: 'CLOSED', merged: true }]) {
    const state = { ...theirs, tab: 'replies', meta: { ...meta, ...ended } };

    assert.equal(prFace(state).id, 'open-github');
    assert.deepEqual(prMenu(state), [], 'nothing to send on a pull request that has ended');
  }
});

test('the person\'s own pull request: findings post as comments only, never approved, and replies post together with them', () => {
  const own = {
    ...theirs, own: true, viewer: 'dev', meta: { ...meta, author: 'dev' },
  };
  const rows = prMenu(own);

  assert.equal(prFace(own).id, 'send-replies');
  assert.deepEqual(labels(rows).filter((l) => /^Post |Ship it|approve/.test(l)), ['Post 1 finding as comments only', 'Post 1 finding and 1 reply as comments only']);
});

test('the face: findings and drafted replies gone through together, one walk, until every one is marked good', () => {
  // The Findings and Replies tabs are the Conversation tab's walk since 2026-12-05: the face is the same on every tab.
  const face = (extra = {}) => prFace({ ...theirs, ...extra });

  // Every one marked good: the findings post, the replies' send in the caret.
  assert.equal(face().id, 'post-findings');
  // Still to go: through them together, as many as the boxes say, and secondary while a Mark good is on screen.
  assert.deepEqual(face({ findings: { all: 2, good: 0, ready: false }, replies: { all: 2, good: 1 } }), {
    id: 'go-findings', label: 'Review 2 findings and 1 reply', variant: 'secondary', external: false,
  });
  assert.equal(face({ findings: { all: 2, good: 0, ready: false } }).label, 'Review 2 findings');
  assert.deepEqual(face({ replies: { all: 2, good: 0 } }), {
    id: 'go-replies', label: 'Review 2 replies', variant: 'secondary', external: false,
  }, 'the findings marked and a reply still to go: nothing posts yet');
  // Replies alone: sent once they are marked, else gone through.
  assert.deepEqual(face({ findings: null }), {
    id: 'send-replies', label: 'Send 1 reply', variant: 'primary', external: false, description: 'Comments on GitHub with 1 reply, without a verdict',
  });
  assert.equal(face({ findings: null, replies: { all: 3, good: 1 } }).label, 'Review 2 replies');
  // Nothing posts while the agent is still adding to it; the new commits come first, and a face that writes waits on the items to go.
  assert.equal(face({ runActive: true }).id, 'show-agent');
  const reReview = { myReview: { state: 'COMMENTED', at: '2026-12-01T00:00:00Z' }, since: { shas: ['a'] }, findingAfterNewCommits: false };

  assert.equal(face(reReview).id, 'review-new-commits');
  assert.equal(face({ ...reReview, replies: { all: 2, good: 0 } }).variant, 'secondary');
  assert.ok(prMenu({ ...theirs, ...reReview }).some((r) => r.id === 'send-replies'));
  assert.equal(prActionId('post-all-comments'), 'post-all-comments');
  // The reply sends side by side on the button, the joint post right after the findings' comments-only row.
  const order = defaultSelection('pr-view');

  assert.deepEqual(order.slice(order.indexOf('send-replies'), order.indexOf('send-replies') + 3), ['send-replies', 'send-rerequest', 'rerequest-only']);
  assert.equal(order.indexOf('post-all-comments'), order.indexOf('post-comments-only') + 1);
});

test('the main button carries the rows\' descriptions and waits, on a phone\'s sheet as in the caret', () => {
  const own = {
    ...theirs, own: true, viewer: 'dev', eligible: ['reviewer-one'],
  };
  const state = { ...own, findings: null };
  const face = prFace(state);
  const offered = [face, ...prMenu(state).filter((r) => !r.divider)].map((r) => ({
    id: prActionId(r.id), host: r.id, label: r.label, description: r.description, disabled: r.disabled,
  })).filter((r) => r.id);
  const button = actionButton('pr-view', { offered, face: prActionId(face.id) });
  const item = (id) => button.items.find((i) => i.id === id);

  assert.equal(button.face.id, 'send-replies');
  assert.equal(button.face.description, 'Comments on GitHub with 1 reply, without a verdict');
  assert.deepEqual(button.items.map((i) => i.id).slice(0, 3), ['send-replies', 'send-rerequest', 'rerequest-only']);
  // With findings marked too, the joint post is on the button.
  const both = own;
  const bothItems = actionButton('pr-view', {
    offered: [prFace(both), ...prMenu(both).filter((r) => !r.divider)].map((r) => ({
      id: prActionId(r.id), host: r.id, label: r.label, description: r.description, disabled: r.disabled,
    })).filter((r) => r.id),
    face: prActionId(prFace(both).id),
  }).items;

  assert.equal(bothItems.find((i) => i.id === 'post-all-comments').label, 'Post 1 finding and 1 reply as comments only');
  assert.equal(bothItems.find((i) => i.id === 'post-all-comments').host, 'post-all-comments');
  // A waiting row stays waiting through the button; the face is never one.
  const waiting = { ...state, replies: { all: 2, good: 1 } };
  const waitingOffered = [prFace(waiting), ...prMenu(waiting).filter((r) => !r.divider)].map((r) => ({
    id: prActionId(r.id), host: r.id, label: r.label, description: r.description, disabled: r.disabled,
  })).filter((r) => r.id);
  const waitingButton = actionButton('pr-view', { offered: waitingOffered, face: prActionId(prFace(waiting).id) });

  assert.equal(waitingButton.items.find((i) => i.id === 'send-replies').disabled, true);
  assert.ok(!waitingButton.face.disabled);
  // The view passes them; ActionButton draws them on the menu and the sheet, the sheet's face row still saying so.
  const pr = read('components/WorkspacePr.vue');
  const ab = read('components/actions/ActionButton.vue');

  assert.match(pr, /id: prActionId\(r\.id\), host: r\.id, label: r\.label, description: r\.description, disabled: r\.disabled,/);
  assert.doesNotMatch(pr, /\s+tab: {20}tab\.value,\n/, 'the face is the same on every tab');
  assert.match(ab, /\.\.\.\(item\.disabled \? \{ disabled: true \} : \{\}\),/);
  assert.match(ab, /\.\.\.\(row\.description \? \{ description: row\.description \} : \{\}\), \.\.\.\(row\.disabled/, 'the sheet\'s rows too');
  const sheet = read('ui/base/UiActionSheet.vue');

  assert.match(sheet, /choose\(row\) \{\n\s+if \(row\.disabled\) \{\n\s+return;/);
  assert.match(sheet, /:aria-disabled="row\.disabled \? 'true' : undefined"/);
  // Rancher's buttons are nowrap: without this a row's second line ran off the sheet's edge on a phone.
  assert.match(sheet.slice(sheet.indexOf('.ui-action-sheet__row {')), /^\.ui-action-sheet__row \{[^}]*white-space: normal;/);
});

test('the view runs the joint post itself: the upload check and one question first, then the two writes as comments', () => {
  const pr = read('components/WorkspacePr.vue');
  const fn = pr.slice(pr.indexOf('async function postAllAsComments() {'), pr.indexOf('// ── Add a summary'));

  assert.match(pr, /case 'post-all-comments':\n\s+postAllAsComments\(\);/);
  assert.match(fn, /if \(postingBoth\.value \|\| !f\?\.ready \|\| !r\?\.ready\) \{/, 'only once both are marked good');
  const blocked = fn.indexOf('uploadBlocker(uploadsIn((walkItem.value?.items || []).filter((c: Json) => c.local)))');
  const asked = fn.indexOf('await askText(bothQuestion(number.value, f.all, r.all))');
  const wrote = fn.indexOf('await postBothAsComments(');

  assert.ok(blocked > 0 && asked > blocked && wrote > asked, 'uploads, then the question, then the writes');
  assert.match(fn, /post: \(event: 'COMMENT'\) => postFindings\(number\.value, repo\.value, event, note\),/);
  assert.match(fn, /send: \(opts: Json\) => sendReplyDrafts\(number\.value, repo\.value, opts\),/);
  assert.match(pr, /if \(walkRef\.value\?\.posting \|\| postingBoth\.value\) \{\n\s+return 'Posting…';/);
  // The face's Send asks first too, as the findings' post always did (FindingsSection `send`, through the walk's ref).
  assert.match(pr, /withWalk\(\(walk\) => walk\.send\('send'\)\);/);
});
