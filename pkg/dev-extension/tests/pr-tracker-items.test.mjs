// The pull request view's tracker items (pr-modal design §5.4, §5.6): a drafted reply's item carries only the draft's
// actions, and a discussion put back with the view is its one row until the person opens it, unless it asks them
// something or has an answer they have not read. The feed's thread cards keep their own Reply and Discuss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const card = read('components/pr/ThreadCard.vue');
const section = read('components/review/FindingsSection.vue');
const comment = read('components/pr/CommentDiscussion.vue');
const view = read('components/WorkspacePr.vue');

test('ThreadCard: threadActions off leaves a draft\'s actions and takes the thread\'s Reply, Quote and Discuss away', () => {
  assert.match(card, /threadActions\?: boolean;/);
  assert.match(card, /collapsed: \(\) => \(\{\}\), threadActions: true,/, 'on by default: the feed and the rail keep them');
  // A review's summary drawn as a thread of the walk has no replies on GitHub (2026-12-05): its drafts quote it.
  assert.match(card, /const replyable = computed\(\(\) => !c\.value\.local && !c\.value\.review && !!props\.pr && !props\.bare && !gone\.value && props\.threadActions\);/);
  // Reply and the thread's Discuss sit under `replyable`; Quote opens that reply box, so it goes with it.
  assert.match(card, /<template v-if="replyable">\n\s+<Row\n\s+v-if="!replyOpen"/);
  assert.match(card, /<CommentDiscussion\n\s+v-if="replyable && discussing\[threadKey\]"/);
  assert.match(card, /v-if="!c\.local && !t\.pending && !t\.rd && pr && threadActions"/);
  // The draft's own set is not behind the switch.
  assert.match(card, /<Stack\n\s+v-if="t\.rd && editingMsg !== t\.id && !gone"\n\s+gap="3"\n\s+data-testid="dev-draft-actions"/);
});

test('FindingsSection passes threadActions and collapsed to its cards; the view\'s walk keeps every thread\'s own actions', () => {
  assert.match(section, /threadActions: \{\n\s+type: {4}Boolean,\n\s+default: true,/);
  assert.match(section, /collapsed: \{\n\s+type: {4}Object,\n\s+default: \(\) => \(\{\}\),/);
  assert.match(section, /:collapsed="collapsed"\n\s+:thread-actions="threadActions"/);
  assert.match(section, /:session="talks\[c\.id\] \|\| ''"\n\s+:collapsed="!!collapsed\[c\.id\]"/, 'a finding\'s own discussion');
  // The Conversation tab's walk draws each thread whole (2026-12-05): its Reply and Discuss stay beside the drafts in it.
  assert.match(view, /:collapsed="trackerCollapsed"\n\s+:own="ownPr"/);
  assert.doesNotMatch(view, /:thread-actions="false"/);
});

test('the view collapses what was only remembered open: a press, a link, a question or an unread answer draws it whole', () => {
  assert.match(view, /const trackerCollapsed = computed\(\(\) => collapsedDiscussions\(sectionDiscussing\.value, \{\n\s+marks: {2}Object\.fromEntries\(unreadDiscussions\.value\.map\(\(d\) => \[d\.key, d\.mark\]\)\),\n\s+opened: \{ \.\.\.raised, \.\.\.linkedDiscussions \},/);
  assert.match(view, /function landDiscussion\(ref: string\) \{\n\s+const \{ key, conversation \} = discussionRef\(ref\);\n\n\s+linkedDiscussions\[key\] = true;/, 'a link naming the discussion opens it, by its key without the conversation');
  assert.match(view, /return kind \? \{ \.\.\.d, mark: kind === 'question' \? 'asks' : 'new' \} : null;/, 'the same marks the tracker\'s dots and the feed use');
});

test('CommentDiscussion: collapsed reaches the panel, and a collapsed one never puts its phone sheet up on its own', () => {
  assert.match(comment, /collapsed: \{\n\s+type: {4}Boolean,\n\s+default: false,/);
  assert.match(comment, /:sheet-on-mount="pressed && !collapsed"\n\s+:collapsed="collapsed"/);
  assert.match(card, /:collapsed="!!collapsed\[msgKey\(t\)\]"/);
  assert.match(card, /:collapsed="!!collapsed\[threadKey\]"/);
});
