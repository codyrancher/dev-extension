// P1, the designer's round 7c review (reviews/p1-7c-designer.md): the chat's empty line under the person's own queued
// message (finding 1), a queued bubble's one state in two tones (4), and the phone's conversation dialog naming the
// workspace by its internal name (5). Finding 3, the failed stage's "reach", is chat-p1-w5-workspace-ask's; finding 1's
// held message in the drawn turns, with the real composable, is chat-setup-order's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { heldBadge } from '../chat-state.mjs';
import { read } from './chat-p1-page-rig.mjs';

const pane = read('components/ChatPane.vue');

test('finding 1: the empty line is drawn only while the transcript draws nothing, a held or queued message included', () => {
  // The line's own element: its condition, then the words it chooses between, ending in "Nothing has been said yet."
  const at = pane.indexOf('Nothing has been said yet.');
  const head = pane.lastIndexOf('<UiText', at);

  assert.match(pane.slice(head, at), /^<UiText\n\s+v-if="!rendered\.length && !error"\n/);
  // `rendered` is the list the transcript walks, and it is every drawn turn: the conversation's, and what the person sent.
  assert.match(pane, /rendered:\s+conversation\.turns,/);
  assert.match(pane.slice(at), /<OneTurn\n\s+v-for="m in rendered"\n/);
  assert.doesNotMatch(pane, /v-if="!messages\.length/, 'no other empty line on the conversation\'s turns alone');
  // The automations log's inline chat and its turns: the drawn list too (ChatTurns' empty line).
  const inline = read('components/chat/InlineChat.vue');

  assert.match(inline, /:turns="turns"/);
  assert.match(inline, /:empty="nothing"/);
  assert.match(read('components/chat/ChatTurns.vue'), /v-if="!turns\.length && empty"/);
});

test('finding 4: a queued message\'s time is muted where its badge says its state; error only when it failed', () => {
  const at = pane.indexOf('v-if="look.times || m.failed || m.queued || m.inQueue"');
  const tone = /:tone="([^"]+)"/.exec(pane.slice(at, at + 300))[1];
  // eslint-disable-next-line no-new-func
  const toneOf = (m) => new Function('m', 'heldBadgeOf', `return ${ tone };`)(m, (x) => heldBadge(x, 'Claude'));

  assert.equal(toneOf({ structured: true, queued: true, held: true }), 'muted', 'queued, held: the badge is waiting');
  assert.equal(toneOf({ structured: true, queued: true }), 'muted', 'sending: the badge is working');
  assert.equal(toneOf({ structured: true, inQueue: true }), 'muted', 'in its queue: the badge says so');
  assert.equal(toneOf({ structured: true, queued: true, failed: true }), 'error', 'not sent');
  assert.equal(toneOf({ queued: true, failed: true }), 'error');
  // A terminal's message has no badge: its time is what says it is queued, as before.
  assert.equal(toneOf({ queued: true }), 'attention');
  assert.equal(toneOf({}), 'muted');
  assert.equal(heldBadge({ structured: true, queued: true, held: true }).tone, 'waiting', 'the one tone it is in');
});

test('finding 5: the phone\'s conversation dialog names the workspace as the page heading does', () => {
  const rail = read('components/WorkspaceRail.vue');
  const dialog = rail.slice(rail.indexOf('<ConversationModal\n    v-if="narrow && phoneChat"'));

  assert.match(dialog, /^<ConversationModal\n\s+v-if="narrow && phoneChat"\n\s+:title="phoneChatName"\n\s+:about="title"\n/);
  // The heading's name, and the sidebar row's: the work's title, or the name without `lte-` (workspace-status.ts).
  assert.match(rail, /<TitleWords :text="title" \/>/);
  assert.match(rail, / {4}title\(\) \{\n\s+return workspaceTitle\(this\.workspace, this\.status\?\.title \|\| ''\);/);
  assert.doesNotMatch(rail, /:about="workspace\.name"/);
});
