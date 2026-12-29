/**
 * The pull request view asks for what an action needs before it runs it (2026-11-26): the coding agent
 * for anything that starts one, GitHub for anything posted there as the person. setup-status.ts's
 * requireSetup prompts in place and answers false on a cancel, and a false answer runs nothing.
 *
 * And the rail's own sections hold a reply drafted to a review's summary, as the view does, so their
 * counts and "Send the replies" agree with it.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** The body of `head`'s function in `src`, to its first line that closes a top-level block. */
function fnOf(src, head) {
  const at = src.indexOf(head);

  assert.ok(at >= 0, `${ head } is there`);

  return src.slice(at, src.indexOf('\n}\n', at) + 2);
}

/** That the function asks for `needs` first, and returns when it is refused. */
function gated(body, needs) {
  const list = needs.map((n) => `'${ n }'`).join(', ');

  assert.match(body, new RegExp(`if \\((?:[^\\n]*&& )?!await requireSetup\\(\\[${ list }\\], [^\\n]+\\)\\) \\{\\n\\s+return;`), `${ body.split('\n')[0] } asks for ${ list }`);
}

test('the pull request view: the agent and GitHub for a review and for CI, the agent for a new discussion, GitHub for what it posts', () => {
  const pr = read('components/WorkspacePr.vue');

  assert.match(pr, /import \{ requireSetup \} from '\.\.\/setup-status';/);
  gated(fnOf(pr, 'async function startReview()'), ['github', 'agent']);
  gated(fnOf(pr, 'async function triageCi()'), ['github', 'agent', 'author']);
  gated(fnOf(pr, 'async function discuss(c: LocalComment)'), ['agent']);
  gated(fnOf(pr, 'async function pressDiscuss('), ['agent']);
  gated(fnOf(pr, 'async function discussComposer()'), ['agent']);
  // Posting the findings and sending the replies are FindingsSection's, which the face calls through refs.
  assert.doesNotMatch(pr, /async function (doSubmit|sendReplies|shipIt)\(/);
  gated(fnOf(pr, 'async function shipWithout()'), ['github']);
  gated(fnOf(pr, 'async function rerunFailed()'), ['github']);
  gated(fnOf(pr, 'async function doMerge(way: MergeWayId)'), ['github']);
  // Opening one it already had again starts nothing, so it is not asked for.
  assert.match(fnOf(pr, 'async function discuss(c: LocalComment)'), /if \(!discussionSessions\.get\(c\.id\) && !await requireSetup\(\['agent'\]/);
  assert.match(fnOf(pr, 'async function pressDiscuss('), /if \(open && !threadSessions\[key\] && !earlierDiscussion\(key\) && !await requireSetup\(\['agent'\]/);
  // The panel's toggle back to a running review asks nothing: the gate is past it.
  const review = fnOf(pr, 'async function startReview()');

  assert.ok(review.indexOf('if (reviewLive.value)') < review.indexOf('requireSetup('));
});

test('the cards: GitHub for a reply, an edit or a delete there, and for asking a reviewer; the agent for a discussion opened in the reviews dialog or the pull request view', () => {
  const card = read('components/pr/ThreadCard.vue');

  gated(fnOf(card, 'async function sendReply()'), ['github']);
  gated(fnOf(card, 'async function saveMsgEdit('), ['github']);
  gated(fnOf(card, 'async function dropMsg('), ['github']);
  // A draft's mark, wording and discard are dev-api's, and ask for nothing.
  assert.doesNotMatch(fnOf(card, 'async function markDraft('), /requireSetup/);
  assert.match(read('components/pr/Reviewers.vue'), /if \(!await requireSetup\(\['github'\], `Asking for a review on #\$\{ this\.pr \} is done on GitHub as you\.`\)\) \{\n\s+return;/);
  assert.match(read('components/ApprovalDetails.vue'), /if \(open && !this\.sessions\[key\] && !await requireSetup\(\['agent'\]/);
  // The pull request view's own gate (above) is the one a finding's or a thread's discussion passes since the rail's
  // findings sheet went (2026-12-06).
  assert.doesNotMatch(read('components/WorkspaceRail.vue'), /setDiscussing/);
});

test('the rail holds a reply drafted to a review summary in a card of its own, drawn bare, and the view keeps it under its review in the feed and in its tracker', () => {
  const rail = read('workspace-rail.ts');

  assert.match(rail, /if \(!held\.has\(Number\(r\.id\)\)\) \{\n\s+loose\.set\(Number\(r\.in_reply_to\)/);
  assert.match(rail, /reviewReply: true, label: "Drafted in answer to a review's summary"/);
  // A review's own words are a thread of the walk, not bare (2026-12-05); its drafts alone are.
  assert.match(read('components/review/FindingsSection.vue'), /<ThreadCard[\s\S]{0,200}:bare="!!c\.reviewReply && !c\.review"/);
  // The tracker takes every card with drafts, a review summary's included (allCards); the feed, all but those.
  assert.match(read('components/WorkspacePr.vue'), /const allCards = computed<Json\[\]>\(\(\) => \(detail\.value \? railThreads\(detail\.value, 0, kinds\.value, true\) : \[\]\)\);/);
  assert.match(read('components/WorkspacePr.vue'), /const threadCards = computed<Json\[\]>\(\(\) => allCards\.value\.filter\(\(c: Json\) => !c\.reviewReply\)\);/);
  assert.match(read('components/pr/ThreadCard.vue'), /v-if="bare && c\.label"/);
});
