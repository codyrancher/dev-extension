// What a discussion is about, kept with it and shown with it (discussion-anchor.mjs, 2026-11-28): the snapshot's
// shape and where the preferences keep it, the decision between landing beside the anchor and showing it in the
// window, and the context block the window draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ANCHOR_PREFIX, anchorPrefKey, anchorOfTitle, anchorSnapshot, textOfHtml, rowsOfRail, rowsOfPatch, rowsOfHunk, rowsOfFile,
  anchorLookup, anchorReach, anchorShown, anchorWhere, revealDelta, ANCHOR_SINCE_SAID,
} from '../discussion-anchor.mjs';
import { prefsFromStored } from '../prefs-of.mjs';
import { prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';
import { isAnchored, conversationUnread } from '../conversation-unread.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

const PATCH = [
  '@@ -10,8 +10,9 @@ export default {',
  ' a10',
  ' a11',
  '-old12',
  '+new12',
  '+new13',
  ' a13',
  ' a14',
  ' a15',
  ' a16',
  ' a17',
].join('\n');

test('a title says what a discussion is about: a comment by kind and key, lines, a file, the change, a bug', () => {
  assert.deepEqual(anchorOfTitle('Discuss comment #7'), { kind: 'finding', key: '7', id: 7 });
  assert.deepEqual(anchorOfTitle('Discuss draft #7'), { kind: 'draft', key: 'rd7', id: 7 });
  assert.deepEqual(anchorOfTitle('Discuss reply #42'), { kind: 'reply', key: 'gh42', id: 42 });
  assert.deepEqual(anchorOfTitle('Discuss thread #42'), { kind: 'thread', key: 'gh42', id: 42 });
  assert.deepEqual(anchorOfTitle('Discuss shell/a.vue:12-14'), {
    kind: 'lines', path: 'shell/a.vue', line: 14, startLine: 12, side: 'RIGHT',
  });
  assert.deepEqual(anchorOfTitle('Discuss shell/a.vue:3 (removed)'), {
    kind: 'lines', path: 'shell/a.vue', line: 3, startLine: null, side: 'LEFT',
  });
  assert.deepEqual(anchorOfTitle('Discuss shell/a.vue'), { kind: 'file', path: 'shell/a.vue' });
  assert.deepEqual(anchorOfTitle('Discuss the change'), { kind: 'change', topic: '' });
  assert.deepEqual(anchorOfTitle('Discuss SURE-1234'), { kind: 'conclusion', bug: 'SURE-1234' });
  for (const title of ['Review #19799', 'Fix #14099', '', null, 'Discuss']) {
    assert.equal(anchorOfTitle(title), null, `${ title } is no discussion`);
  }
});

test('the snapshot: cleaned and capped, a known kind or nothing, and kept under anchor:<conversation> in the preferences', () => {
  const at = '2026-11-28T10:00:00.000Z';
  const snap = anchorSnapshot({
    kind: 'finding', repo: 'rancher/dashboard', pr: '19799', path: 'a.vue', line: 102, startLine: 'x', side: 'sideways', commentId: 7, author: 'agent',
    body: 'b'.repeat(5000), replyTo: { author: 'rev', body: '' }, rows: Array.from({ length: 20 }, (_, i) => ({ k: 'ctx', o: i, n: i, x: 'x'.repeat(500) })).concat([{ k: 'nope' }]), at,
  });

  assert.equal(snap.kind, 'finding');
  assert.equal(snap.pr, 19799);
  assert.equal(snap.startLine, 0, 'a line that is not a number is none');
  assert.equal(snap.side, 'RIGHT');
  assert.equal(snap.commentId, '7');
  assert.equal(snap.body.length, 1500, 'the comment is capped');
  assert.ok(!('replyTo' in snap), 'an empty quote is left out');
  assert.equal(snap.rows.length, 8, 'a hunk header and seven lines at most');
  assert.ok(snap.rows.every((r) => r.x.length <= 200));
  assert.equal(snap.at, at);
  assert.ok(JSON.stringify(snap).length < 4000, 'a few kilobytes at most');
  assert.equal(anchorSnapshot({ kind: 'other' }), null);
  assert.equal(anchorSnapshot(null), null);
  assert.equal(anchorSnapshot('Discuss comment #7'), null);

  // Kept beside the read marks: dev-api takes it as a member of `discussions`, and the page reads it back as stored.
  assert.equal(ANCHOR_PREFIX, 'anchor:');
  const key = anchorPrefKey('p-lte-pr-19799_rc-progress-bar-rc-progress-bar-vue-l102-5');
  const ops = [{ op: 'set', path: `discussions.${ key }`, value: { session: 'p-x', at, anchor: snap } }];

  assert.equal(prefsPatchCheck(ops), '');
  const stored = prefsPatchApply({ discussions: { 'rancher/dashboard#19799:9': { session: 's9', at } } }, ops);
  const prefs = prefsFromStored(stored);

  assert.deepEqual(prefs.discussions[key].anchor, snap, 'read back as it was written');
  assert.ok(!('anchor' in prefs.discussions['rancher/dashboard#19799:9']), 'an open discussion\'s entry is as it was');
  assert.ok(!('anchor' in prefsFromStored({ discussions: { [key]: { session: 'p-x', at, anchor: 'junk' } } }).discussions[key]), 'one that is no snapshot is dropped');
  assert.equal(anchorSnapshot(prefsFromStored({ discussions: { [key]: { session: 'p-x', at, anchor: { kind: 'junk' } } } }).discussions[key].anchor), null, 'and one of no known kind is nothing where it is read');
  // The anchor entry names its conversation, so it reads as an anchored discussion without its title.
  assert.equal(isAnchored({ id: 'p-x', title: '' }, prefs.discussions), true);
  assert.equal(conversationUnread({ id: 'p-x', state: 'idle', event: 'Stop', changedAt: '2026-11-27T00:00:00Z' }, prefs.discussions, 0, Date.parse('2026-11-28T00:00:00Z')), 'results', 'and it is not a read mark');
});

test('the code a snapshot keeps: three lines each side of the commented one, marked, from a rail row, a patch, a hunk or a file', () => {
  assert.equal(textOfHtml('<span class="hljs-k">if</span> (a &lt; b &amp;&amp; c &gt; &#39;d&#39;) &#x7b;'), 'if (a < b && c > \'d\') {');
  assert.deepEqual(rowsOfRail([{
    type: 'context', oldN: 1, newN: 1, html: '<b>x</b>', marked: false,
  }, {
    type: 'add', oldN: null, newN: 2, html: 'y &amp; z', marked: true,
  }]), [{
    k: 'ctx', o: 1, n: 1, x: 'x',
  }, {
    k: 'add', o: null, n: 2, x: 'y & z', m: true,
  }]);
  const rows = rowsOfPatch(PATCH, 13);

  assert.deepEqual(rows.map((r) => r.x), ['a11', 'old12', 'new12', 'new13', 'a13', 'a14', 'a15']);
  assert.deepEqual(rows.filter((r) => r.m).map((r) => r.n), [13], 'the commented line marked');
  assert.deepEqual(rowsOfPatch(PATCH, 12, 'LEFT').filter((r) => r.m).map((r) => r.x), ['old12'], 'the old side by its old number');
  assert.deepEqual(rowsOfPatch(PATCH, 99), [], 'a line not in the patch: nothing');
  const hunk = rowsOfHunk(PATCH.split('\n').slice(0, 6).join('\n'));

  assert.equal(hunk[hunk.length - 1].x, 'new13');
  assert.equal(hunk[hunk.length - 1].m, true, 'GitHub\'s hunk ends at the commented line');
  assert.deepEqual(rowsOfFile('l1\nl2\nl3\nl4\nl5', 2, 4, [3, 3]).map((r) => [r.n, r.x, !!r.m]), [[2, 'l2', false], [3, 'l3', true], [4, 'l4', false]]);
});

const DETAIL = {
  meta:           { title: 'Add RcProgressBar', headSha: 'abc' },
  files:          [{ path: 'a.vue', patch: PATCH }],
  localComments:  [
    {
      id: 7, path: 'a.vue', line: 13, side: 'RIGHT', body: 'At value 0', author: 'agent', submitted_at: '2026-11-12T19:22:17Z',
    },
    {
      id: 9, path: 'a.vue', line: 12, side: 'RIGHT', body: 'pending one', author: 'agent', submitted_at: null,
    },
  ],
  replyDrafts:    [{
    id: 7, in_reply_to: 501, body: 'It takes one now.', author: 'agent', status: 'pending',
  }, {
    id: 8, in_reply_to: 601, body: 'On a resolved one.', author: 'agent', status: 'pending',
  }],
  reviewComments: [
    {
      id: 501, path: 'a.vue', line: 13, side: 'RIGHT', author: 'rev', body: 'Does it support color?', inReplyTo: null, pending: false,
    },
    {
      id: 502, path: 'a.vue', line: 13, side: 'RIGHT', author: 'me', body: 'my pending reply', inReplyTo: 501, pending: true,
    },
    {
      id: 601, path: 'a.vue', line: 11, side: 'RIGHT', author: 'rev', body: 'resolved thread', inReplyTo: null, pending: false, diffHunk: PATCH,
    },
  ],
  discussion:     [{ id: 900, author: 'rev', body: 'A comment on the PR' }],
};
const THREADS = [{ commentId: 501, resolved: false }, { commentId: 601, resolved: true }];

test('what the pull request says of an anchor now, and whether the pull request view still draws it', () => {
  const look = (title, more = {}) => anchorLookup(anchorOfTitle(title), {
    repo: 'rancher/dashboard', pr: 19799, detail: DETAIL, threads: THREADS, ...more,
  });

  const posted = look('Discuss comment #7');

  assert.equal(posted.since, 'posted');
  assert.equal(posted.present, false, 'a posted finding is in no tracker');
  assert.equal(posted.anchor.body, 'At value 0');
  assert.deepEqual(posted.anchor.rows.filter((r) => r.m).map((r) => r.n), [13]);
  assert.equal(look('Discuss comment #9').since, '', 'an unsent finding');
  assert.equal(look('Discuss comment #9').present, true);
  assert.deepEqual(look('Discuss comment #4'), { anchor: null, since: 'deleted', present: false });

  const draft = look('Discuss draft #7');

  assert.equal(draft.present, true, 'its thread is open: the pull request view lands on it');
  assert.equal(draft.since, '');
  assert.deepEqual(draft.anchor.replyTo, { author: 'rev', body: 'Does it support color?' }, 'with the comment it answers');
  assert.equal(draft.anchor.path, 'a.vue');
  assert.equal(look('Discuss draft #8').since, 'resolved');
  assert.equal(look('Discuss draft #8').present, false);
  assert.equal(look('Discuss draft #99').since, 'deleted');

  const reply = look('Discuss reply #502');

  assert.equal(reply.since, '', 'still pending');
  assert.equal(reply.anchor.replyTo.body, 'Does it support color?');
  assert.equal(look('Discuss thread #601').since, 'resolved');
  assert.equal(look('Discuss thread #900').anchor.body, 'A comment on the PR', 'a thread under the pull request itself');
  assert.equal(look('Discuss thread #12345').since, 'deleted');

  const lines = look('Discuss a.vue:12-13');

  assert.equal(lines.present, false, 'lines land in the window');
  assert.ok(lines.anchor.rows.length);
  assert.deepEqual(look('Discuss b.vue:3', { file: 'b1\nb2\nb3\nb4\nb5\nb6\nb7' }).anchor.rows.map((r) => r.n), [1, 2, 3, 4, 5, 6], 'the file at the head when the patch has not got the line');
  assert.equal(look('Discuss b.vue:3').since, 'deleted', 'not in the pull request any more');
  assert.equal(look('Discuss the change').anchor.title, 'Add RcProgressBar');
  assert.deepEqual(anchorLookup(anchorOfTitle('Discuss comment #7'), { detail: null }), { anchor: null, since: '', present: false });
});

test('landing: beside the anchor where the page draws it, in the pull request view whenever there is one, else the window with it', () => {
  assert.equal(anchorReach({ inColumn: true, want: anchorOfTitle('Discuss comment #7'), pr: true }), 'column');
  // With a pull request every discussion is its view's, gone or not, lines too (the person, 2026-12-22).
  for (const title of ['Discuss draft #7', 'Discuss comment #9', 'Discuss thread #601', 'Discuss a.vue:12', 'Discuss a.vue', 'Discuss the change', 'Discuss SURE-1234']) {
    assert.equal(anchorReach({ want: anchorOfTitle(title), pr: true }), 'pr', title);
    assert.equal(anchorReach({ want: anchorOfTitle(title) }), 'window', `${ title }: no pull request`);
  }
  assert.equal(anchorReach({ want: null, pr: true }), 'window', 'not a discussion');

  // The rail: a link to a discussion off the page goes through landAway, and every window on a discussion reads its
  // anchor (a snapshot first, the pull request for what happened since), however it was opened.
  const rail = read('components/WorkspaceRail.vue');
  const away = rail.slice(rail.indexOf('    landAway('), rail.indexOf('    async loadWindowAnchor('));

  assert.match(away, /landAway\(id, title, key = discussionKey\(title\)\) \{\n\s+if \(anchorReach\(\{ want: anchorOfTitle\(title\) \|\| \(key \? \{ key \} : null\), pr: !!this\.status\?\.pr \}\) === 'pr'\) \{\n\s+this\.modal = 'pr';\n\s+this\.prFocus = `discussion:\$\{ key \? `\$\{ key \}@\$\{ id \}` : id \}`;/);
  assert.match(away, /this\.popped = true;/);
  assert.match(rail, /this\.landAway\(ask\.id, /, 'a question in a discussion off the page, the same way');
  assert.match(rail, /windowDiscussion\(\) \{\n\s+this\.loadWindowAnchor\(\);/);
  assert.match(rail, /const kept = await keptAnchor\(id\)\.catch\(\(\) => null\);/);
  // A drafted reply is found in its thread's card, as a pending reply is.
  assert.match(rail, /item\.items\.findIndex\(\(c\) => \(c\.drafts \|\| \[\]\)\.some\(\(r\) => String\(r\.id\) === draft\[1\]\)\)/);
  // Beside the anchor: its card's code and comment kept in view above the "New" divider, in the pull request view's
  // Conversation tab, where a finding's or a thread's discussion is drawn since the findings sheet went (2026-12-06).
  assert.match(read('components/WorkspacePr.vue'), /anchor: raise \? null : discussionAround\(box\),/);
  const attention = read('design/attention.ts');

  assert.match(attention, /const outer = contexts\.length && !\(box && contexts\.every\(\(c\) => box\.contains\(c\)\)\) \? scrollerHolding\(box \|\| el, contexts\) : null;/);
});

test('the anchor above the "New" divider: the outermost of its boxes that fits with it, else the one nearest the discussion', () => {
  // Card at 100, its code at 140, the comment the discussion is under at 420; the divider ends at 700; 900 tall.
  assert.equal(revealDelta([420, 100, 140], 700, 900), 92, 'the whole card fits with the divider: its top at the top');
  assert.equal(revealDelta([100, 140, 420], 700, 500), 412, 'only the comment fits: the comment at the top');
  assert.equal(revealDelta([100, 140, 420], 1400, 500), 412, 'nothing fits: the nearest at the top, the discussion right under it');
  assert.equal(revealDelta([], 700, 900), null);
  assert.equal(revealDelta([NaN], 700, 900), null);
});

test('the context block: the snapshot over the pull request now, what happened since, one muted line when it is gone', () => {
  const kept = anchorSnapshot({
    kind: 'finding', path: 'a.vue', line: 13, body: 'as it was',
  });
  const now = anchorSnapshot({
    kind: 'finding', path: 'a.vue', line: 13, body: 'as it is',
  });

  assert.equal(anchorShown(kept, { anchor: now, since: 'posted', present: false }).anchor.body, 'as it was', 'the comment as it was when the discussion started');
  assert.equal(anchorShown(kept, { anchor: now, since: 'posted', present: false }).since, 'posted');
  assert.equal(anchorShown(null, { anchor: now, since: '', present: true }).anchor.body, 'as it is', 'a discussion from before snapshots: read live');
  assert.equal(anchorShown(null, { anchor: null, since: 'deleted' }).missing, 'The comment this discussion was about is gone from the pull request.');
  assert.equal(anchorShown(null, { anchor: null, since: 'deleted' }, anchorOfTitle('Discuss a.vue:3')).missing, 'That code is not in the pull request any more.');
  assert.match(anchorShown(null, null).missing, /could not be read/);
  assert.deepEqual(ANCHOR_SINCE_SAID, { posted: 'posted since', resolved: 'resolved since', deleted: 'deleted since' });
  assert.equal(anchorWhere(kept), 'a.vue:13');
  assert.equal(anchorWhere(anchorSnapshot({
    kind: 'lines', path: 'a.vue', line: 14, startLine: 12,
  })), 'a.vue:12-14');
  assert.equal(anchorWhere(anchorSnapshot({ kind: 'change', title: 'Add it' })), 'Add it');

  // Drawn with the library: a fold open as it lands, at most 40% of the view with its own scroll, the code as the
  // Conversation tab draws it, and nothing styled outside ui/.
  const block = read('components/code/DiscussionContext.vue');

  assert.match(block, /const open = ref\(true\);/);
  assert.match(block, /<UiDisclosure\n\s+v-model:open="open"/);
  assert.match(block, /max-height="40%"\n\s+scroll="y"\n\s+:shrink="false"/);
  assert.match(block, /<CodeView\n\s+v-if="rows\.length && !brief"\n\s+:rows="rows"/, 'brief, the code is folded under the comment (discussion-land)');
  assert.doesNotMatch(block, /<style|<div|<span|style=|class=/);
  // In the window: the block over the conversation in one filling column, the conversation's Box taking the rest.
  const rail = read('components/WorkspaceRail.vue');

  // Not on a phone, where the header names the place and the conversation keeps the screen (the person, 2026-12-05).
  assert.match(rail, /<ConversationModal\n\s+v-if="popped"\n\s+:title="poppedHeading\.title"\n\s+:about="poppedHeading\.about"[\s\S]{0,600}<Stack\n\s+gap="0"\n\s+fill\n\s+>\n\s+<DiscussionContext\n\s+v-if="!narrow && windowAnchor && windowAnchor\.id === currentConversation"[\s\S]{0,500}<Box\n\s+fill\n\s+:data-conversation="currentConversation \|\| null"/);
});

test('the snapshot is taken as the discussion starts, once, and only on a person\'s visit', () => {
  const code = read('components/code/CodeDiscussion.vue');
  const io = read('discussion-anchor.ts');
  const comment = read('components/pr/CommentDiscussion.vue');

  assert.match(code, /current\.value = conversation\.id;\n\s+draft\.value = '';\n(\s+\/\/[^\n]*\n)*\s+keepAnchor\(conversation\.id, props\.anchor\)/);
  assert.match(io, /if \(!conversation \|\| !input \|\| !pageVisit\(\)\.visited\(\)\) \{\n\s+return false;/, 'an automated tab writes nothing');
  assert.match(io, /if \(await keptAnchor\(conversation\)\) \{\n\s+return true;/, 'never replaced');
  assert.match(io, /op: 'set', path: `discussions\.\$\{ anchorPrefKey\(conversation\) \}`/);
  assert.match(comment, /:anchor="anchor"/);
  assert.match(comment, /rows: {6}rowsOfRail\(c\.rows \|\| \[\]\),/, 'a finding\'s card gives the hunk it drew');
});

test('a landing brings a discussion up: its dialog on a phone, drawn whole when folded on a desktop; the phone\'s dialog draws no code', () => {
  // The pull request view lands a discussion a link named (the workspace's findings sheet did, until it went).
  const pr = read('components/WorkspacePr.vue');
  const disc = pr.slice(pr.indexOf('function landTurn('), pr.indexOf('function readTurn('));

  assert.match(disc, /const raise = raised \|\| sheetNarrow\.value;/, 'on a phone, read or unread: nothing is drawn under the item until it is up');
  assert.match(disc, /if \(\(raise && !raised\) \|\| \(!raise && !tries && box\.getAttribute\('data-shown'\) !== 'true'\)\) \{\n\s+box\.dispatchEvent\(new CustomEvent\('dev-discussion-open'\)\);/);
  assert.match(disc, /const scope = raise \? sheet \|\| \(tries >= 20 \? box : null\) : box;/, 'landed in the dialog');
  assert.match(disc, /anchor: raise \? null : discussionAround\(box\),/);
  const code = read('components/code/CodeDiscussion.vue');

  assert.match(code, /addEventListener\?\.\('dev-discussion-open', raise\)/);
  assert.match(code, /function raise\(\) \{\n\s+show\(false\);/, 'the cursor is the landing\'s');
  assert.match(code, /:data-shown="shown \? 'true' : null"/);
  assert.match(code, /<Stack\n\s+gap="0"\n\s+fill\n\s+data-testid="discussion-sheet"\n\s+:data-conversation="current \|\| null"\n\s+>\n\s+<slot name="sheet-top" \/>\n\s+<UiBanner/, 'the conversation in the phone\'s dialog, under only what its caller puts at its top');
  assert.doesNotMatch(code, /DiscussionContext/, 'no context of its own');
  // Put back without a landing (a reload): nothing raises it.
  assert.match(read('components/pr/CommentDiscussion.vue'), /:sheet-on-mount="pressed && !collapsed"/);
});
