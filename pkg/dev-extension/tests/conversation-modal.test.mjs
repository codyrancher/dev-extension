// One dialog for every agent conversation on a phone (components/ConversationModal.vue), its Terminal/Chat switch in
// the header of whatever shows the conversation (conversation-head.ts), and a Discuss button that toggles its item's
// discussion and says what it is doing (components/DiscussButton.vue).
//
// The person, 2026-12-05: "on mobile all conversations and discussions (any agent conversations) open in the same modal
// component and the terminal/chat toggle needs to go into the header or the modal to give more space for chat", "We
// don't need a separate row for reopening discussions. We should just use the discuss button to toggle the
// conversation open. The button itself should indicate the status of the conversation and if one exists", and "The
// discuss modal doesn't need to show the relevant code in the modal on mobile."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONVERSATION_VIEWS, CONVERSATION_MODAL_HISTORY_KEY, conversationModalRegistry, conversationModalDiscussionHeading, conversationHeadShown,
} from '../conversation-modal.mjs';
import {
  DISCUSS_FACES, discussButton, discussPress, discussionSessionsKnown,
} from '../discussion-button.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// ── The dialog ──────────────────────────────────────────────────────────────────────────────────────────────────────

test('one conversation dialog at a time: a second takes the first one\'s place and its history entry, never stacks', () => {
  const r = conversationModalRegistry();

  assert.deepEqual(r.open('a'), { replaced: null, push: true }, 'the first pushes an entry');
  r.pushed();
  assert.equal(r.entry, true);
  assert.deepEqual(r.open('b'), { replaced: 'a', push: false }, 'the second closes the first and keeps its entry');
  assert.equal(r.shown, 'b');
  assert.deepEqual(r.closed('a'), { pop: false }, 'the replaced one going takes no entry with it');
  assert.equal(r.shown, 'b', 'and leaves the second up');
  assert.equal(r.popped('a'), false, 'back is not the replaced one\'s');
  assert.equal(r.popped('b'), true, 'back closes the one on screen');
  assert.deepEqual(r.closed('b'), { pop: false }, 'its entry already went with back');
  assert.equal(r.shown, null);
  // Closed by its owner (a route change, a phone turned wide) with its entry still there: the entry goes too.
  r.open('c');
  r.pushed();
  assert.deepEqual(r.closed('c'), { pop: true });
  // A browser that refused the entry: nothing to pop.
  r.open('d');
  assert.deepEqual(r.closed('d'), { pop: false });
});

test('the dialog: UiModal at its largest and filling, one header (×, the title, what it is about, the switch), back closes it', () => {
  const modal = read('components/ConversationModal.vue');

  assert.match(modal, /<UiModal\n\s+size="large"\n\s+fill\n\s+:padded="false"\n\s+head-controls\n/);
  assert.match(modal, /belowHeader:\s*\{\s*type:\s*Boolean,\s*default:\s*true,?\s*\}/, 'every conversation modal (global and workspace) opens below the mobile app header by default');
  assert.match(modal, /export function closeConversationModal\(\)/, 'mobile nav drawer can close any active conversation modal');
  assert.match(read('pages/DevShell.vue'), /closeConversationModal\(\)/, 'DevShell closes any active conversation modal when opening the mobile nav drawer');
  assert.match(modal, /<template #head>\n\s+<slot name="actions" \/>\n\s+<ConversationViewSwitch :head="head" \/>\n\s+<\/template>/, 'the switch at the header\'s right');
  assert.match(modal, /provide\(\) \{\n\s+return \{ \[CONVERSATION_HEAD\]: this\.head \};/, 'its pane claims this header');
  // Marked with an id of the entry, not `true`: see tests/history-entry-marks.test.mjs.
  assert.match(modal, /history\.pushState\(historyEntryState\(history\.state, CONVERSATION_MODAL_HISTORY_KEY, mark\), ''\);/);
  assert.match(modal, /window\.addEventListener\('popstate', this\.onPop\);/);
  assert.match(modal, /mounted\.get\(replaced\)\?\.\$emit\('close', 'replaced'\);/, 'the one it replaces is told to close');
  // The page under it holds still while one is up: the shell's scroller and the body.
  assert.match(modal, /const main = document\.querySelector\('\.dev-root \.dashboard-content > main'\);/);
  assert.match(modal, /if \(registry\.shown === null\) \{\n\s+holdPage\(false\);/);
  // The dialog is the only one that holds or lets go of the page: a rail unmounting under a dialog opened elsewhere
  // (the conversations list's) must not let the page scroll behind it.
  assert.doesNotMatch(read('components/WorkspaceRail.vue'), /style\.overflow/);
  assert.equal(CONVERSATION_MODAL_HISTORY_KEY, 'devConversationModal');
  // UiModal's `headControls`: the controls keep their width and the title truncates beside them.
  const dev = read('components/DevModal.vue');

  assert.match(dev, /'dev-modal__head--controls': headControls/);
  assert.match(dev, /&__head--controls &__extra \{ flex: 0 0 auto; overflow: visible; \}/);
});

test('a discussion names what it is about: "Discussing: <file>:<line>", the whole place under it', () => {
  assert.deepEqual(conversationModalDiscussionHeading('shell/components/WorkloadVulnerabilities.vue:138'), {
    title: 'Discussing: WorkloadVulnerabilities.vue:138', about: 'shell/components/WorkloadVulnerabilities.vue:138',
  });
  assert.deepEqual(conversationModalDiscussionHeading('shell/x.vue L12–18'), { title: 'Discussing: x.vue L12–18', about: 'shell/x.vue L12–18' });
  assert.deepEqual(conversationModalDiscussionHeading('PR-level'), { title: 'Discussing: PR-level', about: '' });
  assert.deepEqual(conversationModalDiscussionHeading('SURE-1234 · the agent\'s conclusion'), { title: 'Discussing: SURE-1234 · the agent\'s conclusion', about: '' });
  assert.deepEqual(conversationModalDiscussionHeading(''), { title: 'Discussion', about: '' });
});

// ── Which component each entry point opens at a phone's width ───────────────────────────────────────────────────────

test('every entry point opens its conversation in ConversationModal at a phone\'s width', () => {
  const entries = {
    // The drawer's (and the phone drawer's) Conversations list: the chat over the list.
    'components/GlobalConversations.vue': /<ConversationModal\n\s+v-if="chatSession"\n\s+:title="chatSession\.title \|\| 'Conversation'"[\s\S]{0,160}@close="closeChat"\n\s+>\n\s+(?:<AgentStateBody\n[^>]*\/>\n\s+)?<PodTerminal/,
    // The agent panel (Ctrl+Shift+`, Ask, Next up, the inbox, First steps, Settings): over the drawer.
    'components/AgentPanel.vue':          /<ConversationModal\n\s+v-if="narrow && phoneChatSession"[\s\S]{0,1000}<PodTerminal\n\s+(?:v-else\n\s+)?:key="phoneChatSession\.id"/,
    // A workspace's conversations and its larger view.
    'components/WorkspaceRail.vue':       /<ConversationModal\n\s+v-if="narrow && phoneChat"\n\s+:title="phoneChatName"/,
    // A discussion of a finding, a thread, a reply, lines, a Jira conclusion.
    'components/code/CodeDiscussion.vue': /<ConversationModal\n\s+v-if="narrow && sheet"/,
    // The pull request's review agent ("Show the agent").
    'components/WorkspacePr.vue':         /<ConversationModal\n\s+v-if="sheetNarrow && reviewSheet && reviewSession"\n\s+title="Review agent"[\s\S]{0,200}<StudioTerminal/,
  };

  for (const [file, opening] of Object.entries(entries)) {
    assert.match(read(file), opening, file);
  }
  assert.match(read('components/WorkspaceRail.vue'), /<ConversationModal\n\s+v-if="popped"/, 'the workspace\'s larger view');
  // None keeps a history entry, a scroll lock or a sheet of its own any more: the dialog's.
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /devSheet|onSheetPop|sheetInHistory/);
  assert.doesNotMatch(read('components/code/CodeDiscussion.vue'), /pushState|popstate/);
  assert.doesNotMatch(read('components/GlobalConversations.vue'), /<UiModal\n\s+v-if="chatSession"/);
  // On a phone the drawer's tabs hold no pane: the dialog does, and the drawer comes up on the Assistant.
  const panel = read('components/AgentPanel.vue');

  // After the agent's state body, which takes the pane's place while the agent is not up (multi-user phase 3).
  assert.match(panel, /<PodTerminal\n\s+v-else-if="seen\.includes\(session\.id\) && !narrow"/);
  assert.match(panel, /if \(open && !wasOpen && this\.narrow\) \{\n\s+this\.active = ASSISTANT_TAB;/);
  assert.match(panel, /if \(this\.narrow\) \{\n\s+this\.phoneChat = id;\n\s+\}/);
  assert.match(read('overlay.ts'), /instance\.openAsked\?\.\(session, \{ wasOpen \}\);/, 'a drawer opened for one conversation goes again with it');
  // The review agent's inline panel is a desktop's.
  assert.match(read('components/WorkspacePr.vue'), /v-if="showReviewPanel && reviewSession && !sheetNarrow"/);
});

test('a phone\'s discussion dialog draws no code or comment: the header names the place', () => {
  const code = read('components/code/CodeDiscussion.vue');
  const modal = code.slice(code.indexOf('<ConversationModal'), code.indexOf('</ConversationModal>'));

  assert.match(modal, /:title="heading\.title"\n\s+:about="heading\.about"/);
  assert.doesNotMatch(code, /DiscussionContext|CodeView|sheetAnchor/);
  // The workspace's larger view draws what a discussion is about on a desktop only.
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /<DiscussionContext\n\s+v-if="!narrow && windowAnchor && windowAnchor\.id === currentConversation"/);
  assert.match(rail, /const \{ title \} = conversationModalDiscussionHeading\(/, 'its header names the place instead');
});

// ── The Terminal/Chat switch ────────────────────────────────────────────────────────────────────────────────────────

test('the switch is in the header of the view the conversation is in, never a row of its own or over the transcript', () => {
  assert.deepEqual(CONVERSATION_VIEWS.map((v) => v.id), ['terminal', 'chat']);
  const pane = read('components/PodTerminal.vue');

  // The pane claims the view's header; with none, it draws the switch above the transcript, not over it.
  assert.match(pane, /inject: \{ conversationHead: \{ from: CONVERSATION_HEAD, default: null \} \},/);
  assert.match(pane, /this\.conversationHead\?\.release\(this\.\$\.uid\);/);
  assert.match(pane, /<Box\n\s+v-if="!conversationHead(?: && showViewSwitch)?"/);
  assert.doesNotMatch(pane, /top-inset|hover-reveal|coarse \?/);
  // Every header that shows a conversation draws its pane's switch.
  assert.match(read('components/AgentPanel.vue'), /<ConversationViewSwitch\n\s+:head="tabHead"\n\s+:session="active"\n\s+\/>/, 'the drawer\'s tab strip');
  assert.match(read('components/WorkspaceRail.vue'), /<ConversationViewSwitch\n\s+:head="tabHead"\n\s+:session="shownConversation\.id"\n\s+\/>/, 'a workspace\'s tab strip');
  assert.match(read('components/code/CodeDiscussion.vue'), /<ConversationViewSwitch\n\s+:head="head"\n\s+:session="current"\n\s+\/>/, 'a desktop discussion\'s header');
  assert.match(read('components/WorkspacePr.vue'), /<ConversationViewSwitch\n\s+:head="reviewHead"\n\s+:session="reviewSession"\n\s+\/>/, 'the review agent\'s panel');
  // A 44px target on a phone, inside the primitive.
  const seg = read('ui/base/UiSegmented.vue');

  assert.match(seg, /@media \(max-width: 760px\) \{\n\s+&__seg \{\n\s+min-width: {2}44px;\n\s+min-height: 44px;/);
  assert.match(seg, /:aria-pressed="o\.id === modelValue \? 'true' : 'false'"/);
});

test('a header shows the switch of the pane it is for: by conversation in a tab strip, else the newest', () => {
  const pane = (id, view = 'chat') => ({ uid: id.length, session: () => id, view: () => view, setView() {} });
  const a = pane('a');
  const bb = pane('bb', 'terminal');

  assert.equal(conversationHeadShown([a, bb], 'a'), a);
  assert.equal(conversationHeadShown([a, bb]), bb);
  assert.equal(conversationHeadShown([a, bb], 'zz'), null, 'a conversation with no pane in this view: no switch');
  assert.equal(conversationHeadShown(null), null);
});

// ── The Discuss button ──────────────────────────────────────────────────────────────────────────────────────────────

test('the Discuss button says whether there is a discussion and what its agent is doing', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const row = (extra) => ({
    id: 'c1', state: 'idle', event: 'Stop', changedAt: '2026-12-05T11:00:00Z', ...extra,
  });
  const face = (session, r, open = false, discussions = {}) => discussButton({
    session, open, row: r, discussions, since: Date.parse('2026-12-01T00:00:00Z'), now,
  });

  assert.equal(face('', null).state, 'none');
  assert.equal(face('', null).label, 'Discuss');
  assert.equal(face('c1', null).label, 'Discussion', 'one exists; its state not heard yet');
  assert.equal(face('c1', row({ state: 'working', event: 'PreToolUse' })).label, 'Working');
  assert.equal(face('c1', row({ state: 'working', event: 'PreToolUse' })).status, 'working');
  assert.equal(face('c1', row({ state: 'input', event: 'PermissionRequest' })).label, 'Needs you');
  assert.equal(face('c1', row({ question: { tool: 'AskUserQuestion', header: 'Which?', options: [] } })).status, 'attention');
  assert.equal(face('c1', row({ event: 'StopFailure' })).label, 'Failed');
  assert.equal(face('c1', row({ event: 'StopFailure' })).status, 'error');
  // An answer not read pulses until the discussion is opened.
  assert.equal(face('c1', row()).label, 'New reply');
  assert.equal(face('c1', row()).pulse, true);
  assert.equal(face('c1', row(), true).pulse, false, 'open: seen');
  assert.equal(face('c1', row(), false, { 'conv:c1': { seenAt: '2026-12-05T11:00:00Z' } }).label, 'Discussion', 'read');
  // "Needs you" only for a real ask, never an idle prompt: an idle conversation that was read is just a discussion.
  assert.equal(face('c1', row({ state: 'idle', event: 'Notification' }), false, { 'conv:c1': { seenAt: '2026-12-05T11:00:00Z' } }).label, 'Discussion');
  // A row of another conversation is not this one's.
  assert.equal(face('c1', { ...row({ state: 'working' }), id: 'other' }).label, 'Discussion');
  // Nothing but an unread reply pulses.
  for (const r of [null, row({ state: 'working' }), row({ state: 'input' }), row({ event: 'StopFailure' })]) {
    assert.equal(face('c1', r).pulse, false);
  }
  // Its name says what it is, and carries the words on its face (WCAG 2.5.3).
  for (const f of Object.values(DISCUSS_FACES)) {
    assert.ok(f.say.toLowerCase().includes(f.label.toLowerCase()), f.label);
  }
  assert.equal(face('c1', row(), true).expanded, true);
  assert.match(face('c1', row(), true).title, /Press to hide it: the conversation keeps running\./);
});

test('a press: hides an open discussion, shows one folded or with its phone dialog down, else opens it', () => {
  assert.equal(discussPress({ discussing: true, shown: true }), 'close');
  assert.equal(discussPress({ discussing: true, shown: false }), 'show', 'there but not on screen: shown, not closed');
  assert.equal(discussPress({ discussing: false, shown: false }), 'open');
  // Every Discuss is a DiscussButton that goes through the same press.
  const card = read('components/pr/ThreadCard.vue');
  const section = read('components/review/FindingsSection.vue');

  assert.equal((card.match(/<DiscussButton\b/g) || []).length, 3, 'a thread, a drafted reply and a pending reply');
  assert.equal((card.match(/@click="pressDiscuss\(/g) || []).length, 3);
  assert.match(card, /const act = discussPress\(\{ discussing: !!props\.discussing\[key\], shown: !!discussShown\[key\] \}\);\n\n\s+if \(act === 'show'\) \{\n\s+discussionHeld\[key\]\?\.show\(\);\n\s+\} else \{\n\s+setDiscussing\(key, act === 'open'\);/);
  assert.match(section, /<DiscussButton\n\s+:size="narrow \? 'large' : 'small'"\n\s+:session="talks\[c\.id\] \|\| ''"\n\s+:open="!!open\[c\.id\] && !!discussShown\[c\.id\]"\n\s+data-testid="finding-discuss"\n\s+@click="pressDiscuss\(c\)"/);
  assert.match(section, /@shown="\(on\) => discussionOnScreen\(c\.id, on\)"/);
  // The button reads the page's one watch, not a read of its own.
  const button = read('components/DiscussButton.vue');

  assert.match(button, /const states = useDiscussionStates\(\);/);
  assert.doesNotMatch(button, /setInterval|devFetch|listConversations/);
  const states = read('discussion-states.ts');

  assert.match(states, /if \(!users\+\+\) \{\n\s+const stopRows = onConversations\(/, 'one subscription for the page');
  // No row under the item: the discussion draws nothing until its Discuss shows it.
  assert.doesNotMatch(read('components/code/CodeDiscussion.vue'), /discussion-sheet-open/);
});

test('a second press on an item with a discussion opens that one again, never a second', () => {
  const found = [
    { key: '12', kind: 'comment', conversation: 'old' },
    { key: '14', kind: 'comment', conversation: 'mine' },
    { key: 'gh90', kind: 'thread', conversation: 't90' },
    { key: 'gh90', kind: 'thread', conversation: 't90-later' },
  ];
  const rows = {
    old:  { id: 'old', bornAt: '2026-11-01T00:00:00Z' },
    mine: { id: 'mine', bornAt: '2026-12-04T00:00:00Z' },
  };
  const local = [{ id: 12, created_at: '2026-12-02T00:00:00Z' }, { id: 14, at: '2026-12-03T00:00:00Z' }];

  // A finding's id is dev-api's and reused: a conversation from before the finding was filed is a deleted one's.
  assert.deepEqual(discussionSessionsKnown(found, rows, local), { 14: 'mine', gh90: 't90' });
  assert.deepEqual(discussionSessionsKnown(found, new Map(Object.entries(rows)), local), { 14: 'mine', gh90: 't90' });
  // The view opens the one found (the one host since the findings sheet went, 2026-12-06), and a thread's discussion
  // looks for its conversation before starting one.
  const pr = read('components/WorkspacePr.vue');
  const rail = read('components/WorkspaceRail.vue');

  assert.match(pr, /if \(!openDiscussions\.has\(c\.id\) && !discussionSessions\.get\(c\.id\) && known\) \{\n\s+rememberDiscussion\(c\.id, known\);/);
  assert.match(pr, /const sectionSessions = computed\(\(\) => \(\{ \.\.\.knownSessions\.value, \.\.\.threadSessions, \.\.\.Object\.fromEntries\(discussionSessions\) \}\)\);/);
  assert.doesNotMatch(rail, /discussSession|discussionSessionsKnown/, 'the rail keeps no discussions of its own');
  assert.match(read('components/pr/CommentDiscussion.vue'), /return !!this\.conclusion \|\| \(!this\.lines && \['thread', 'github'\]\.includes\(this\.lives\)\);/);
});

test('UiButton carries a status and a pulse, in the soft status colors, stopping when seen', () => {
  const button = read('ui/base/UiButton.vue');

  assert.match(button, /validator: \(v\) => \['', 'working', 'attention', 'error'\]\.includes\(v\),/);
  assert.match(button, /\.ui-button\.ui-button--status-working\.variant-secondary \{ --ui-button-status: var\(--status-working\); \}/);
  assert.match(button, /\.ui-button\.ui-button--status-attention\.variant-secondary \{ --ui-button-status: var\(--status-attention\); \}/);
  assert.match(button, /\.ui-button\.ui-button--status-error\.variant-secondary \{ --ui-button-status: var\(--status-error\); \}/);
  assert.match(button, /animation: dev-unseen-bar 2\.4s ease-in-out var\(--dev-unseen-cycles\);/);
  assert.match(button, /\.ui-button\.ui-button--pulse\[aria-expanded="true"\] \{\n\s+animation: none;/);
  assert.match(button, /@media \(prefers-reduced-motion: reduce\)/);
});
