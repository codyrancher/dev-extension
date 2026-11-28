// Links into a workspace page's dialogs (workspace-link.mjs), and where My Work's buttons point with them:
// each kind of Next up item lands in the dialog its work is in (the findings, the threads to answer, the
// failing check, the conversation that asked), read by the rail on arrival and taken off the address.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  linkOf, linkQuery, linkedConversation, sectionFallback, LINK_MODALS, SECTION_FALLBACK_SAID,
} from '../workspace-link.mjs';
import {
  NEXT_UP, nextUpActions, rowActions, viewOf,
} from '../row-actions.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const rail = read('components/WorkspaceRail.vue');
const prView = read('components/WorkspacePr.vue');

test('an address names a view, a section or a conversation; anything else opens nothing, as before', () => {
  assert.deepEqual(linkOf({ open: 'pr', focus: 't:123' }), { modal: 'pr', prFocus: 't:123' });
  assert.deepEqual(linkOf({ open: 'pr' }), { modal: 'pr', prFocus: '' });
  assert.deepEqual(linkOf({ open: 'review', focus: 'ignored' }), { modal: 'review', prFocus: '' });
  assert.deepEqual(linkOf({ open: 'section:findings' }), { section: 'findings', focus: '' });
  assert.deepEqual(linkOf({ open: 'section:findings', focus: 'first-to-go' }), { section: 'findings', focus: 'first-to-go' });
  assert.deepEqual(linkOf({ open: 'section:findings', focus: 'discussion:gh12' }), { section: 'findings', focus: 'discussion:gh12' });
  assert.deepEqual(linkOf({ open: 'section:findings', focus: 'nonsense' }), { section: 'findings', focus: '' }, 'a place it does not know is the section itself');
  assert.deepEqual(linkOf({ open: 'reviewers' }), { modal: 'pr', prFocus: 'reviewers' }, 'the pull request view on its reviewers strip (pr-modal design §4.4)');
  assert.deepEqual(linkOf({ open: 'reviewers', focus: 'ignored' }), { modal: 'pr', prFocus: 'reviewers' });
  assert.deepEqual(linkOf({ open: 'conversation', focus: 'asking' }), { conversation: 'asking' });
  assert.deepEqual(linkOf({ open: 'conversation' }), { conversation: 'newest' });
  for (const query of [{}, null, { open: 'section:../x' }, { open: 'nothing' }, { tab: 'pr' }]) {
    assert.equal(linkOf(query), null, JSON.stringify(query));
  }
  assert.deepEqual(LINK_MODALS, ['pr', 'review', 'browser', 'share']);
  assert.deepEqual(linkQuery({ open: 'pr', focus: 'tab:checks' }), { open: 'pr', focus: 'tab:checks' });
  assert.deepEqual(linkQuery({ open: 'section:findings' }), { open: 'section:findings' });
  assert.deepEqual(linkQuery(null), {});
});

test('the conversation a link means: the one asking, the last that stopped, one by id, the newest when late', () => {
  const list = [{ id: 'a', agent: 'idle' }, { id: 'b', agent: 'input' }, { id: 'c', agent: 'working' }];

  assert.equal(linkedConversation(list, 'asking'), 'b');
  assert.equal(linkedConversation([{ id: 'a', agent: 'working' }], 'asking'), '', 'waits for the states');
  assert.equal(linkedConversation([{ id: 'a', agent: 'working' }], 'asking', true), 'a', 'then the newest');
  assert.equal(linkedConversation(list, 'stopped'), 'b');
  assert.equal(linkedConversation(list, 'a'), 'a');
  assert.equal(linkedConversation(list, 'zzz'), '');
  assert.equal(linkedConversation(list, 'zzz', true), 'c');
  assert.equal(linkedConversation(list, 'newest'), 'c');
  assert.equal(linkedConversation([], 'asking', true), '');
});

test('every Next up rule whose work is in a dialog lands in it, and each link is one the rail reads', () => {
  const sections = new Set([...read('workspace-rail.ts').matchAll(/id: *'([a-z-]+)'/g)].map((m) => m[1]));
  const withView = Object.entries(NEXT_UP).filter(([, rule]) => rule.view);

  assert.deepEqual(Object.fromEntries(withView.map(([name, rule]) => [name, linkQuery(rule.view)])), {
    'agent-question':  { open: 'conversation', focus: 'asking' },
    'agent-stopped':   { open: 'conversation', focus: 'stopped' },
    'review-findings': { open: 'section:findings' },
    'fix-feedback':    { open: 'pr', focus: 'filter:unresolved' },
    'review-response': { open: 'section:since-review' },
    'fix-draft':       { open: 'pr' },
    stalled:           { open: 'conversation', focus: 'stopped' },
    'bot-stopped':     { open: 'conversation', focus: 'stopped' },
    'mine-draft-green': { open: 'pr' },
  });
  for (const [name, rule] of withView) {
    const link = linkOf(linkQuery(rule.view));

    assert.ok(link, `${ name } is a link the rail reads`);
    if (link.section) {
      assert.ok(sections.has(link.section), `${ name }: the column has a "${ link.section }" section`);
    }
  }
});

test('Next up buttons carry their view when the item has a workspace, and fall back to its link when not', () => {
  const findings = nextUpActions({ rule: 'review-findings', what: 'PR #5', workspace: 'pr-5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(findings.primary.label, 'Go through findings');
  assert.deepEqual(viewOf(findings.primary), { open: 'section:findings' });
  const asked = nextUpActions({ rule: 'agent-question', what: 'Issue #7', workspace: 'issue-7' });

  assert.deepEqual(viewOf(asked.primary), { open: 'conversation', focus: 'asking' });
  const nowhere = nextUpActions({ rule: 'fix-feedback', what: 'PR #5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(nowhere.primary.id, 'url', 'no workspace: GitHub');
  assert.deepEqual(viewOf(nowhere.primary), {});
  // Red CI: Fix CI starts work; seeing the failing check is a link beside it.
  const red = nextUpActions({ rule: 'mine-red', what: 'PR #5', workspace: 'issue-4', url: 'https://github.com/o/r/pull/5' });

  assert.equal(red.primary.id, 'fix-ci');
  assert.deepEqual(viewOf(red.menu[0]), { open: 'pr', focus: 'tab:checks' });
  const redNoWorkspace = nextUpActions({ rule: 'mine-red', what: 'PR #5', url: 'https://github.com/o/r/pull/5' });

  assert.equal(redNoWorkspace.menu[0].href, 'https://github.com/o/r/pull/5/checks');
  assert.equal(redNoWorkspace.menu.filter((m) => m.id === 'url').length, 1, 'one link, not two of the same id');
});

test('My Work\'s list rows land in their dialog too: findings, the review, the failing checks', () => {
  assert.deepEqual(viewOf(rowActions('review', { number: 1 }, { workspace: 'pr-1', findings: true }).primary), { open: 'section:findings' });
  assert.deepEqual(viewOf(rowActions('review', { number: 1 }, { workspace: 'pr-1' }).primary), { open: 'pr' });
  const red = rowActions('mine', { number: 2, checks: { failing: 1, pending: 0, total: 3 }, runs: [] }, { workspace: 'issue-9' });

  assert.deepEqual(viewOf(red.menu.find((m) => m.id === 'open-checks')), { open: 'pr', focus: 'tab:checks' });
  assert.ok(!rowActions('mine', { number: 2, checks: { failing: 1 }, runs: [] }).menu.some((m) => m.id === 'open-checks'), 'no workspace, no page to land on');
  // The row passes the picked action's view to the route.
  assert.match(read('components/home/WorkRow.vue'), /router: this\.\$router, \.\.\.this\.context, view: picked\.view, href: picked\.href,/);
  assert.match(read('home/run-action.ts'), /ctx\.router\.push\(workspaceRoute\(ctx\.workspace, ctx\.view\)\);/);
  assert.match(read('home/run-action.ts'), /name: WORKSPACE_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name \}, \.\.\.\(query\.open \? \{ query \} : \{\}\),/);
});

test('the rail reads the link once on arrival, over the kept view, and takes it off the address', () => {
  const mounted = rail.slice(rail.indexOf('  mounted() {'), rail.indexOf('  mounted() {') + 900);

  assert.ok(mounted.indexOf('this.takeLink();') > mounted.indexOf("this.prFocus = this.modal === 'pr'"), 'after the kept view is restored');
  // A host's link (the workspace modal) or the page's address: one path, and only the address is taken off.
  assert.match(rail, /takeLink\(\) \{\n\s+const given = this\.link \|\| null;\n\s+const link = linkOf\(given \|\| this\.\$route\?\.query\);/);
  assert.match(rail, /if \(given \|\| this\.embedded\) \{\n\s+return;\n\s+\}/);
  assert.match(rail, /if \(link\.modal\) \{\n\s+this\.modal = link\.modal;\n\s+this\.prFocus = link\.prFocus \|\| '';/);
  assert.match(rail, /delete query\.open;\n\s+delete query\.focus;\n\s+this\.\$router\.replace\(\{ query, hash: this\.\$route\.hash \}\)/);
  // A section or a conversation opens once it has arrived, or settles when its wait is over.
  assert.match(rail, /if \(section\) \{\n\s+this\.openCameBack\(section\);\n\s+this\.landInSection\(section, want\.focus\);/, 'the sheet first, then the place in it');
  // The strip's own conversation: its tab switched to in place, never popped over the page (conversation-unread.md §3).
  assert.match(rail, /this\.showConversation\(id\);\n\s+if \(this\.narrow\) \{\n\s+this\.phoneChat = id;\n\s+\}\n\s+this\.\$nextTick\(\(\) => setTimeout\(\(\) => this\.landOnConversation\(id\), 300\)\);/);
  // The wait counts from the column's first read, so a workspace still starting does not drop the link.
  assert.match(rail, /startLinkClock\(\) \{[\s\S]{0,400}this\.linkUntil = Date\.now\(\) \+ LINK_WAIT_MS;/);
  assert.match(rail, /linkProgress\(\) \{\n\s+this\.followLink\(\);/);
});

test('the pull request view takes a tab, a chip\'s filter or the first failing check as its focus', () => {
  const jump = prView.slice(prView.indexOf('function jumpToKey('), prView.indexOf('// ── end of the deep links ──'));

  assert.match(jump, /if \(key\.startsWith\('tab:'\)\) \{/);
  assert.match(jump, /if \(name === 'checks'\) \{\n\s+openFirstFailingCheck\(\);/);
  // `filter:pending` and `filter:unresolved`, the old index's, are Needs you (pr-view.mjs filterName).
  assert.match(jump, /const name = filterName\(key\.slice\('filter:'\.length\)\);/);
  assert.match(jump, /filter\.value = name;\n\s+const first = filterEntries\(feed\.value, name, sinceReview\.value\)/);
  // `your-review` lands on the tracker's head, the first of what is not sent yet.
  assert.match(jump, /if \(key === 'your-review'\) \{[\s\S]{0,200}\[data-testid="findings-position"\]/);
  assert.match(prView, /function openFirstFailingCheck\(tries = 0\) \{/);
});

test('nextup-workspace-modal.md §3: a section\'s focus, a discussion\'s conversation, the PR view\'s places, one landing', async() => {
  const { sectionFocus, discussionKey } = await import('../workspace-link.mjs');

  assert.deepEqual(sectionFocus('first-to-go'), { kind: 'first-to-go', id: '' });
  assert.deepEqual(sectionFocus('finding:12'), { kind: 'finding', id: '12' });
  assert.deepEqual(sectionFocus('discussion:rd7'), { kind: 'discussion', id: 'rd7' });
  for (const known of ['post', 'first-unsent', 'first-unresolved']) {
    assert.equal(sectionFocus(known).kind, known);
  }
  assert.equal(sectionFocus('finding:../x'), null);
  assert.equal(discussionKey('Discuss comment #12'), '12');
  assert.equal(discussionKey('Discuss reply #55'), 'gh55');
  assert.equal(discussionKey('Discuss draft #3'), 'rd3');
  assert.equal(discussionKey('Review #19799'), '');
  // A discussion's conversation goes to its finding, with the discussion open, rather than to the strip.
  assert.match(rail, /if \(found && !this\.railConversations\.some\(\(c\) => c\.id === named\)\) \{/);
  assert.match(rail, /const key = discussionKey\(found\.title\);/);
  assert.match(rail, /if \(this\.opened !== place\.section\.id\) \{\n\s+this\.openCameBack\(place\.section\);/, 'its sheet opened first');
  // `open=reviewers` is the pull request view's reviewers strip, opened like any view by name; the dialog is gone.
  assert.doesNotMatch(rail, /want\.reviewers|dev-add-reviewer-modal|reviewerModal/);
  // The PR view's places (pr-modal design §10.2), each a real element: the face for a merge or a draft, else the
  // status sentence; the reviewers strip; the description, whole.
  const jump = prView.slice(prView.indexOf('function jumpToKey('), prView.indexOf('// ── end of the deep links ──'));

  assert.match(jump, /if \(key === 'merge' \|\| key === 'mergeability'\) \{\n\s+landFaceOr\(\['merge', 'update-branch'\], ''\);/);
  assert.match(jump, /if \(key === 'ready'\) \{\n\s+landFaceOr\(\['ready'\], 'Draft\. Mark ready for review\.'\);/);
  assert.match(jump, /if \(key === 'reviewers' \|\| key === 'approvals'\) \{\n\s+landReviewers\(\);/);
  assert.match(jump, /if \(key === 'description' \|\| key === 'summary' \|\| key === 'checklist'\) \{\n\s+landDescription\(\);/);
  assert.equal((prView.match(/testid="pr-face"\n/g) || []).length, 2, 'the face, in the header and in the phone\'s footer');
  assert.match(prView, /data-testid="pr-status"\n\s+data-pr-focus="status"/);
  assert.match(prView, /<Reviewers\n\s+ref="reviewersRef"\n\s+layout="strip"/);
  assert.match(prView, /aria-label="Description"/);
  assert.match(prView, /if \(key\.startsWith\('check:'\)\) \{\n\s+tab\.value = 'checks';\n\s+openNamedCheck\(key\.slice\('check:'\.length\)\);/);
  // One highlight (design/attention.ts), in place of the rail's 2.4s flash.
  const attention = read('design/attention.ts');

  assert.doesNotMatch(rail, /this\.flash\b|flashTimer/);
  assert.match(attention, /el\.setAttribute\('data-attention', 'on'\);/);
  assert.match(attention, /const HOLD_MS = 8000;/);
  assert.match(read('design/tokens.css'), /\[data-attention='on'\] \{\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 12%, transparent\) !important;\n\s+box-shadow: {7}inset 3px 0 0 var\(--dev-accent\), 0 0 0 1px var\(--dev-accent\) !important;/);
  assert.match(read('components/DevModal.vue'), /role="status"\n\s+aria-live="polite"\n\s+data-dev-live/, 'every layer has its polite voice');
  // WorkspaceDetail takes a host's name, link and embedding, and hands them on.
  const detail = read('pages/WorkspaceDetail.vue');

  assert.match(detail, /wsName\(\) \{\n\s+return this\.name \|\| this\.\$route\.params\.workspace;/);
  assert.match(detail, /:link="link"\n\s+:embedded="embedded"/);
});

test('conversation-unread.md: unread until clicked, a question until answered, marks by conversation, on a visit only', async() => {
  const { conversationUnread, unreadByWorkspace, conversationReadAt } = await import('../conversation-unread.mjs');
  const row = {
    id: 'c1', workspace: 'ws', title: 'Discuss comment #9', state: 'idle', event: 'Stop', changedAt: '2026-11-27T15:00:00Z',
  };

  assert.equal(conversationUnread(row, {}), 'results', 'the agent spoke last and it was never read');
  assert.equal(conversationUnread(row, { 'conv:c1': { seenAt: '2026-11-27T15:00:00Z' } }), '', 'read as of that turn');
  assert.equal(conversationUnread({ ...row, changedAt: '2026-11-27T16:00:00Z' }, { 'conv:c1': { seenAt: '2026-11-27T15:00:00Z' } }), 'results', 'a new turn: unread again');
  assert.equal(conversationUnread({ ...row, state: 'input' }, { 'conv:c1': { seenAt: '2099-01-01T00:00:00Z' } }), 'question', 'a question stays until answered');
  assert.equal(conversationUnread({ ...row, state: 'working' }, {}), '');
  assert.equal(conversationUnread({ ...row, event: 'SessionStart' }, {}), '', 'a session that only started has said nothing');
  // The baseline is for plain tabs only; a discussion the person started is unread until clicked, 14 days back.
  const since = Date.parse('2026-11-27T15:17:00Z');
  const now = Date.parse('2026-11-27T16:00:00Z');
  const tab = {
    id: 'p-lte-pr-1_pr-1-review-1', state: 'idle', event: 'Notification', changedAt: '2026-11-27T02:00:00Z',
  };
  const anchored = {
    id: 'p-issue-18062_rc-button-split-rc-button-split-vue-l23-2', state: 'idle', event: 'Stop', changedAt: '2026-11-27T02:11:20Z',
  };

  assert.equal(conversationUnread(tab, {}, since, now), '', 'a plain tab from before seenSince: not unread');
  assert.equal(conversationUnread(anchored, {}, since, now), 'results', 'an anchored discussion from before seenSince, never read: unread');
  assert.equal(conversationUnread({ ...tab, title: 'Discuss draft #7', id: 'x' }, {}, since, now), 'results', 'known by its title too');
  assert.equal(conversationUnread({ ...anchored, changedAt: '2026-11-01T00:00:00Z' }, {}, since, now), '', 'past the 14-day lookback');
  assert.equal(conversationUnread({ ...tab, state: 'input', changedAt: '2026-10-01T00:00:00Z' }, {}, since, now), 'question', 'a question from before seenSince: counted');
  assert.equal(conversationUnread(anchored, { 'conv:p-issue-18062_rc-button-split-rc-button-split-vue-l23-2': { seenAt: '2026-11-27T02:11:20Z' } }, since, now), '', 'clicked: read');
  assert.equal(conversationReadAt({ 'conv:c1': { seenAt: 'x' } }, 'c1'), 'x');
  const { discussionKey } = await import('../workspace-link.mjs');
  const by = unreadByWorkspace([row, { ...row, id: 'c2', state: 'input', title: 'Fix #1' }, { ...row, id: 'c3', workspace: '' }], {}, 0, discussionKey);

  assert.deepEqual(Object.keys(by), ['ws']);
  assert.deepEqual(by.ws.first, {
    id: 'c2', title: 'Fix #1', kind: 'question', discussion: '', link: { open: 'conversation', focus: 'c2' },
  }, 'a question before a reply');
  assert.equal(by.ws.results[0].discussion, '9');
  // Read only by a click or a keystroke, on a person's visit, one write.
  const reads = read('conversation-reads.ts');

  assert.match(reads, /if \(!id \|\| !at \|\| !pageVisit\(\)\.visited\(\)\) \{/);
  assert.match(reads, /if \(!writing\.has\(key\)\) \{/);
  const discussion = read('components/code/CodeDiscussion.vue');

  assert.match(discussion, /@pointerdown\.capture="readIt"\n\s+@input\.capture="readIt"/);
  assert.doesNotMatch(discussion, /IntersectionObserver|setTimeout\(markSeen, 2000\)/, 'being on screen is not reading');
  assert.match(rail, /@pointerdown\.capture="readShown\(shownConversation && shownConversation\.id\)"/);
  assert.match(rail, /if \(!id \|\| this\.unread\[id\] !== 'results'\) \{\n\s+return;/, 'a question is not read by a click');
  // The highlight holds until read or answered; the tab is tinted, never a dot.
  assert.match(read('design/attention.ts'), /if \(hold === 'time'\) \{\n\s+timer = setTimeout\(end, HOLD_MS\);/);
  assert.match(rail, /hold: {3}kind === 'question' \? 'answer' : kind === 'results' \? 'read' : 'time',\n(\s+\/\/[^\n]*\n)*\s+onRead: \(\) => this\.readShown\(id\),/, 'Enter or Space on it reads it, like a click');
  assert.match(read('components/ChatPane.vue'), /if \(!since\) \{\n\s+return '';\n\s+\}/, 'no divider without a time to put it after');
  assert.match(rail, /:unread="unread\[tab\.name\] \|\| ''"/);
  assert.match(read('components/tabbed/ConversationTabbed.vue'), /li\.tab:not\(\.active\) a:has\(\[data-unread\]\) \{\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 12%, transparent\);/);
  // Whatever the stage: a discussion is landed beside its anchor when it is on the page, else where its anchor still is
  // (the pull request view) or on its own with what it is about at its top (landAway, discussion-anchor.mjs).
  assert.match(rail, /if \(key && this\.placeOfFinding\(key\)\) \{\n\s+this\.goToAsk\(\{ id: named, comment: key \}\);\n\s+\} else \{\n\s+this\.landAway\(named, found\.title\);/);
  // The "New" divider over what is unread, in a discussion and in the strip.
  assert.match(discussion, /provide\('devTurnsNewSince', newSince\);/);
  assert.match(rail, /provide\(\) \{\n\s+return \{ devTurnsNewSince: computed\(\(\) => this\.newSinceShown\) \};/);
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /v-if="m\.key === firstNewKey"[\s\S]{0,200}data-testid="chat-new-divider"/);
  assert.match(pane, /:data-turn-new="m\.key === firstNewKey \? 'first' : null"/);
});

test('a landing wins over the transcript pinning itself to the bottom, and a tall target lands by its top', () => {
  const attention = read('design/attention.ts');

  assert.match(attention, /const HOLD_SCROLL_MS = 5000;/);
  assert.match(attention, /const start = opts\.block === 'start' \|\| span > b\.height;/, 'taller than the scroller: its top at the top');
  assert.match(attention, /new ResizeObserver\(\(\) => \{\n\s+if \(held\?\.box === lead && Date\.now\(\) < held\.until\) \{\n\s+place\('auto'\);/);
  assert.match(attention, /scrollers\.forEach\(\(s\) => \['wheel', 'touchmove', 'pointerdown', 'keydown'\]\.forEach\(\(type\) => s\.addEventListener\(type, mine/, 'until the person scrolls or presses, in either scroller');
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /if \(!user && scrollHeld\(el\)\) \{\n\s+return;/);
  assert.match(pane, /@click="scrollToEnd\(true, true\)"/, 'the person\'s own ⇩ bottom still goes');
});

test('findings stage: a link to a finding\'s discussion opens the Findings sheet on that finding, its discussion open, its first unread turn landed', () => {
  // The link: `?open=section:findings&focus=discussion:<id>` (next-up.mjs workspaceLinkOf for a finding's discussion).
  assert.match(rail, /if \(section\) \{\n\s+this\.openCameBack\(section\);\n\s+this\.landInSection\(section, want\.focus\);/, 'the sheet first');
  const land = rail.slice(rail.indexOf('    async landInSection('), rail.indexOf('    landInDialog('));

  assert.match(land, /index = this\.placeOfFinding\(want\.id\)\?\.section\?\.id === section\.id \? this\.placeOfFinding\(want\.id\)\.index : -1;/, 'the pager on that finding');
  assert.match(land, /this\.goTo\(section, index\);/);
  assert.match(land, /if \(key && !this\.discussing\[key\]\) \{\n\s+this\.discussing = \{ \.\.\.this\.discussing, \[key\]: true \};/, 'its discussion open');
  assert.match(land, /if \(key\) \{\n\s+this\.landOnDiscussion\(key, index\);/);
  const disc = rail.slice(rail.indexOf('    landOnDiscussion('), rail.indexOf('    landOnConversation('));

  assert.match(disc, /\[data-ask="finding-\$\{ key \}"\] \[data-testid="code-discussion"\]/, 'the discussion under that finding');
  assert.match(disc, /const fresh = scope\?\.querySelector\?\.\('\[data-turn-new="first"\]'\);/, 'switched to its first unread turn');
  assert.match(disc, /kind === 'results' \? `Unread reply from the agent in \$\{ title \}`/, 'announced');
  assert.match(disc, /reveal: fresh \? scope\.querySelector\('\[data-testid="chat-new-divider"\]'\) : null,/, 'the divider in view');
  assert.match(disc, /hold: {3}kind === 'question' \? 'answer' : kind === 'results' \? 'read' : 'time',/, 'held until read');
  // The finding's card is where the discussion is drawn, and carries the key the landing looks for.
  const section = read('components/review/FindingsSection.vue');

  assert.match(section, /:data-ask="`finding-\$\{ c\.id \}`"/);
  assert.match(section, /<CommentDiscussion\n\s+v-if="c\.local && open\[c\.id\]"/);
});

test('"See the new commits" with no workspace: the Commits tab, the first commit since the review landed under its divider', async() => {
  const { workspaceLinkOf } = await import('../next-up.mjs');

  assert.deepEqual(workspaceLinkOf({ task: 'review-response', number: 19601, repo: 'rancher/dashboard' }), { open: 'pr', focus: 'commits:since-review' });
  assert.match(prView, /if \(key === 'commits:since-review'\) \{[\s\S]{0,300}tab\.value = 'commits';\n\s+landOnNewCommits\(\);/);
  assert.match(prView, /label: {2}`\$\{ count \} commit\$\{ count === 1 \? '' : 's' \} since your review`,/);
  assert.match(prView, /v-if="c\.sha === firstNewCommit"[\s\S]{0,200}data-testid="pr-commits-new-divider"[\s\S]{0,300}New since your review/);
  assert.match(prView, /:data-commit="c\.sha"/);
});

test('pr-modal design §10.1: a section this stage does not have lands in the pull request view, mapped', () => {
  // Replies and threads: the view's first draft, the first thread waiting on the person, the discussion.
  for (const section of ['since-push', 'earlier-rounds', 'your-threads', 'reviewers']) {
    assert.equal(sectionFallback(section, 'first-unsent'), 'first:draft', section);
    assert.equal(sectionFallback(section, 'first-unresolved'), 'first:needs-you', section);
    assert.equal(sectionFallback(section, 'discussion:rd7'), 'discussion:rd7', section);
    assert.equal(sectionFallback(section, ''), '', `${ section }: the view's own landing`);
  }
  // What came since the review: the Commits tab's first new commit, whatever the focus.
  assert.equal(sectionFallback('since-review', ''), 'commits:since-review');
  assert.equal(sectionFallback('since-review', 'first-unsent'), 'commits:since-review');
  // Findings: the first to go, the face's Post, one finding by its id.
  for (const section of ['findings', 'findings-so-far']) {
    assert.equal(sectionFallback(section, 'first-to-go'), 'first:finding', section);
    assert.equal(sectionFallback(section, 'post'), 'post', section);
    assert.equal(sectionFallback(section, 'finding:12'), 'l:12', section);
    assert.equal(sectionFallback(section, 'discussion:12'), 'discussion:12', section);
    assert.equal(sectionFallback(section, 'first-unsent'), '', `${ section }: a thread's place is not a finding's`);
  }
  assert.equal(sectionFallback('since-push', 'finding:12'), '', 'a finding\'s place in a thread section');
  assert.equal(sectionFallback('artifacts', 'first-to-go'), '', 'any other section: the view\'s own landing');
  assert.equal(sectionFallback('findings', 'nonsense'), '', 'a place it does not know');
  assert.equal(SECTION_FALLBACK_SAID, 'That section isn\'t at this stage; showing it in the pull request.');

  // The rail falls back as soon as the column has read its stage on a fresh status and the section is not in it;
  // the clock is only for a section that is there while its items have not arrived.
  const follow = rail.slice(rail.indexOf('    followLink() {'), rail.indexOf('    async landInSection('));

  assert.match(follow, /const absent = !section && \(\(this\.columnRead && !this\.reading && !this\.evidence\.some\(\(e\) => e\.id === 'pr-unread'\)\) \|\| late\);/);
  assert.match(follow, /if \(absent && this\.status\?\.pr\) \{\n(\s+\/\/[^\n]*\n)*\s+this\.linkWant = null;\n\s+this\.modal = 'pr';\n\s+this\.prFocus = sectionFallback\(want\.section, want\.focus\);/);
  assert.match(follow, /announce\(SECTION_FALLBACK_SAID\)/, 'said politely');
  assert.ok(follow.indexOf('if (absent && this.status?.pr)') < follow.indexOf('if (ready || late)'), 'before the wait for a section that is there');
  // The column's read on the fresh status, not the one on the cached status before it, is what says "absent".
  const load = rail.slice(rail.indexOf('    async load() {'), rail.indexOf('    async load() {') + 2000);

  assert.ok(load.indexOf('this.columnRead = false;') < load.indexOf('await this.refreshStatus();'));
  assert.match(load, /await this\.refreshStatus\(\);[\s\S]*await this\.refreshEvidence\(\);\n\s+this\.columnRead = true;/);
  assert.match(rail, /\|\$\{ this\.reading \}\|\$\{ this\.columnRead \}\|/, 'the pending link hears it');
});

test('pr-modal design §4.4: the reviewers tool is retired from the workspace', () => {
  const links = read('components/WorkspaceLinks.vue');

  assert.doesNotMatch(links, /dev-for-review-reviewers|'reviewers'|reviewers:/, 'no Reviewers link, prop or emit');
  assert.doesNotMatch(rail, /dev-add-reviewer-modal|reviewerModal|reviewersChip|recommendedReviewers|modalReviewersChanged|reviewersAsked|import Reviewers/);
  assert.doesNotMatch(read('workspace-rail.ts'), /id: 'reviewers'/, 'no Reviewers section at the review stage');
  // Add reviewer (the Draft PR stage's tool) opens the pull request view on its reviewers strip.
  assert.match(rail, /openAddReviewer\(\) \{\n\s+if \(!this\.status\?\.pr\) \{\n\s+throw new Error\('There is no PR to add a reviewer to yet\.'\);\n\s+\}\n\s+this\.modal = 'pr';\n\s+this\.prFocus = 'reviewers';\n\s+\},/);
  // The view's own split button holds Open on GitHub now, and its agent actions are the rail's.
  const host = rail.slice(rail.indexOf('<WorkspacePr\n'), rail.indexOf('/>', rail.indexOf('<WorkspacePr\n')));

  assert.match(host, /:verdict="findingVerdict"/);
  assert.match(host, /@action="onPrAction"/);
  assert.doesNotMatch(rail, /label: 'Open on GitHub', href: prMeta\.url/);
  assert.match(rail, /const run = \{ 'review-new-commits': 'reviewAgain', 'address-feedback': 'answerFeedback' \}\[id\];/);
});

test('a fallback and the landing right after it are said together, each once', () => {
  const attention = fs.readFileSync(new URL('../design/attention.ts', import.meta.url), 'utf8');
  const fn = attention.slice(attention.indexOf('export function announce'), attention.indexOf('/** The element holding the highlight now'));

  assert.match(fn, /Date\.now\(\) - lastSaid\.at < SAID_TOGETHER_MS && !lastSaid\.text\.endsWith\(text\) && !text\.startsWith\(lastSaid\.text\)/);
  assert.match(fn, /const said = recent \? `\$\{ recent\.text \} \$\{ text \}` : text;/);
  assert.match(fn, /recent\.region\.textContent = '';/, 'the first region is emptied so nothing is said twice');
});
