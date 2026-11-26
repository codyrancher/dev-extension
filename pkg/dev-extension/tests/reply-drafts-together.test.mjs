// The PR panel's drafted replies, judged and sent as the findings are (2026-11-19): an agent's draft
// reply had its own Send it, so answering a round of feedback posted a comment per thread. Now each draft
// is marked good (its `status`), the pager counts them, and once every one is marked they go out together
// as ONE review of the person's - and or a review is asked for again. Never one comment at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('a review asked for again: of those whose last review commented or asked for changes, never the author, the asker or a bot', () => {
  const ask = server.slice(server.indexOf('async function replyDraftsRerequest('), server.indexOf('\n}\n', server.indexOf('async function replyDraftsRerequest(')));

  assert.match(ask, /login !== author && login !== viewer && !\/\\\[bot\\\]\$\/\.test\(login\) && \['CHANGES_REQUESTED', 'COMMENTED'\]\.includes\(state\)/);
  assert.match(ask, /path: `\/repos\/\$\{ repo \}\/pulls\/\$\{ num \}\/requested_reviewers`, body: \{ reviewers: who \}/);
});

test('the panel: Mark good on each draft, no Send it, the count and Send the replies once all are good', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /Send it'/, 'nothing sends a reply on its own');
  assert.doesNotMatch(read('reviews.ts'), /export async function sendReplyDraft\(/);
  // Each draft's buttons are the thread card's (ThreadCard), which the rail and the pull request view share.
  const card = read('components/pr/ThreadCard.vue');

  assert.match(card, /data-testid="dev-draft-good"[\s\S]*?@click="markDraft\(t\)"/);
  assert.match(card, /\{\{ t\.rd\.status === 'approved' \? 'Marked good' : 'Mark good' \}\}/);
  assert.match(rail, /const good = drafts\.filter\(\(d\) => d\.status === 'approved'\)\.length;\n\n\s+return \{ all: drafts\.length, good, ready: good === drafts\.length \};/);
  assert.match(rail, /v-if="repliesToSend\(shownSection, item\)\?\.ready"[\s\S]*?data-testid="dev-replies-post"[\s\S]*?@pick="sendReplies"/);
  assert.match(rail, /sendReplyDrafts\(pr, this\.repo, how === 'send' \? \{\} : \{ rerequest: how === 'rerequest' \? 'only' : true \}\)/);
  assert.match(rail, /\{ id: 'sendRerequest', label: 'Send and re-request review', icon: 'icon-github' \}/);
  // Amber until marked good, green once every reply in the thread is - the findings' colours.
  assert.match(rail, /if \(c\.drafts\?\.length\) \{\n\s+return c\.drafts\.every\(\(d\) => d\.status === 'approved'\) \? 'sent' : 'pending';/);
  assert.match(read('workspace-rail.ts'), /status: r\.status === 'approved' \? 'approved' as const : 'pending' as const,/);
});
