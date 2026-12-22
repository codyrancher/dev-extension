// Where Read the discussion lands, for a discussion in a pull request (the person, 2026-12-22: "Read the discussion
// should take me to the discussion within the conversation not a separate modal with the discussion and no context
// … when it's in a pr").
//
// What happened: a Next up card for `Discuss comment #19` in a review workspace linked to the conversation itself
// (`open: conversation`). The workspace decided where that lands only after it opened. It read the pull request
// again for that and gave up after four seconds; with no status yet it did not read it at all. Either way a finding
// still on the page opened in a window of its own. That window showed its context block only once that same read was
// back. Now the card links to the discussion's place in the pull request view (`open: pr`, `focus: discussion:<ref>`).
// The view lands on it with the discussion open under it. When the tab has no place for it (the finding posted or
// deleted, its card gone, or a discussion of lines, a file, the change or a bug), the view draws it at the tab's
// top: what it was about, as kept when it started, and its conversation open under it. The separate window is left
// only to a workspace with no pull request. The link names its conversation too (`discussion:19@<conversation>`):
// dev-api hands a deleted finding's number to the next one filed, and a link by the number alone landed on that one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, read, stub, mount,
} from './sfc-mount-rig.mjs';
import { compileTemplate } from '@vue/compiler-sfc';
import {
  discussionItems, foldDiscussions, workspaceLinkOf, discussionLinkOf, nextUpRowActions, faceDoes,
} from '../next-up.mjs';
import { linkOf, discussionKey } from '../workspace-link.mjs';
import { focusTab } from '../components/pr/pr-view.mjs';
import {
  anchorOfTitle, anchorReach, anchorShown, anchorSnapshot, anchorLookup, discussionSpot, awayOf, discussionRef, landsInPlace,
} from '../discussion-anchor.mjs';

const WS = 'lte-pr-41';
const REPO = 'o/r';
const CONV = `p-${ WS }_a-vue-l408-7`;
const now = Date.now();
const t = (min) => new Date(now - min * 60_000).toISOString();

/** Every kind of discussion, as its conversation is titled, and the `<repo>#<pr>:<ref>` entry a comment's has. */
const KINDS = [
  { kind: 'finding', title: 'Discuss comment #19', ref: '19' },
  { kind: 'draft', title: 'Discuss draft #7', ref: 'rd7' },
  { kind: 'reply', title: 'Discuss reply #55', ref: 'gh55' },
  { kind: 'thread', title: 'Discuss thread #601', ref: 'gh601' },
  { kind: 'lines', title: 'Discuss pkg/a.vue:12-14', ref: '' },
  { kind: 'file', title: 'Discuss pkg/a.vue', ref: '' },
  { kind: 'change', title: 'Discuss the change: why the new guard?', ref: '' },
  { kind: 'conclusion', title: 'Discuss SURE-1234', ref: '' },
];

/** The pull request view's read: finding 19 unsent, draft 7 in thread 50's card, reply 55 in it, thread 601 its own card. */
const local = [{ id: 19, path: 'pkg/a.vue', line: 408, body: 'The button skips the tab order.', submitted_at: null }];
const cards = [
  { id: 50, drafts: [{ id: 7 }], thread: [{ id: 50 }, { id: 55 }] },
  { id: 601, drafts: [], thread: [{ id: 601 }] },
  // A card known by an id none of its messages has (a review's card).
  { id: 70, drafts: [], thread: [{ id: 71 }] },
];

/** A Next up discussion card, as discussionItems makes it from the conversation and its entry. */
function card({ ref }, extra = {}) {
  const conversations = [{
    id: CONV, workspace: WS, state: 'idle', event: 'Stop', said: 'Checked it: the finding is right.', changedAt: t(2), ...extra,
  }];
  const discussions = ref ? { [`${ REPO }#41:${ ref }`]: { session: CONV, at: t(20) } } : {};

  return discussionItems(conversations, { discussions, seenSince: now - 3600_000 })[0] || null;
}

/** The snapshot kept when the person's discussion started: the finding, its file and line, and the code around it. */
const KEPT = anchorSnapshot({
  kind: 'finding', repo: REPO, pr: 41, path: 'pkg/RcSelectMulti.vue', line: 408, commentId: 19, body: 'The button skips the tab order.', rows: [{ n: 407, x: '<div>', k: 'ctx' }, { n: 408, x: '<button tabindex="-1">', k: 'add' }],
});

// ── The top of the Conversation tab, as WorkspacePr's template draws it: rendered with the view's own markup ──
const prView = read('components/WorkspacePr.vue');
const TOP_START = prView.indexOf('              <Card\n                v-if="topDiscussion"');
const TOP = prView.slice(TOP_START, prView.indexOf('              </Card>', TOP_START) + '              </Card>'.length);

/** The tab's top card for `topDiscussion`: what each part was given, and the root (null when nothing is drawn). */
function drawTop(topDiscussion) {
  const { code, errors } = compileTemplate({
    source: TOP, filename: 'top.vue', id: 'top', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const given = {};
  const record = (name) => ({
    name,
    inheritAttrs: false,
    render() {
      given[name] = { ...this.$attrs };

      return Vue.h('div', { 'data-stub': name }, this.$slots.default?.());
    },
  });
  const state = Vue.reactive({ topDiscussion, workspace: { name: WS } });
  const view = {
    components: {
      Card: stub('Card'), Stack: stub('Stack'), Box: stub('Box'), DiscussionContext: record('DiscussionContext'), CodeDiscussion: record('CodeDiscussion'),
    },
    setup() {
      return { ...Vue.toRefs(state), topWhere: Vue.computed(() => (state.topDiscussion?.anchor ? 'pkg/RcSelectMulti.vue:408' : 'What this discussion is about')) };
    },
    render: new Function('Vue', code)(Vue),
  };
  const shown = mount(() => Vue.h(view));

  return { given, state, shown };
}

test('the person\'s card: Read the discussion on a finding opens the pull request view at it, not the conversation alone', () => {
  const item = card(KINDS[0]);

  assert.equal(item.task, 'discussion-done');
  assert.equal(nextUpRowActions(item).primary.label, 'Read the discussion');
  assert.deepEqual(workspaceLinkOf(item), { open: 'pr', focus: `discussion:19@${ CONV }` });
  // The workspace takes that as the pull request view, drawn at once in the modal (WorkspaceDetail prFirst), on the
  // Conversation tab.
  assert.deepEqual(linkOf(workspaceLinkOf(item)), { modal: 'pr', prFocus: `discussion:19@${ CONV }` });
  assert.equal(focusTab('discussion:19'), 'conversation');
  assert.equal(faceDoes(item), 'opens its workspace at the discussion, in the pull request');
  // "Go to the workspace page" carries the same place.
  assert.deepEqual(nextUpRowActions(item).menu.find((m) => m.id === 'go-workspace').link, { open: 'pr', focus: `discussion:19@${ CONV }` });
  // The view finds its place: the finding, not yet posted.
  assert.equal(discussionSpot('19', { local, cards }), 'l:19');
  // An agent asking in it lands there too.
  const asking = card(KINDS[0], { state: 'input', question: { questions: [{ question: 'Post it as is?' }] } });

  assert.deepEqual([asking.task, workspaceLinkOf(asking)], ['discussion-question', { open: 'pr', focus: `discussion:19@${ CONV }` }]);
});

test('the person\'s case, the finding deleted: the Conversation tab, the snapshot at its top, the discussion open under it', async() => {
  // Finding 19 deleted from the review, its discussion still unread.
  const detail = { localComments: [{ id: 20, submitted_at: null }], reviewComments: [], files: [] };
  const conversations = [{ id: 'p-lte-pr-41_review-1', title: 'Review #41' }, { id: CONV, title: 'Discuss comment #19' }];

  assert.equal(discussionSpot('19', { local: detail.localComments, cards: [] }), '', 'no place on the tab');
  assert.equal(landsInPlace({ spot: '', conversation: CONV }), false);
  const found = awayOf('19', { sessions: {}, conversations, conversation: CONV });

  assert.deepEqual([found.key, found.session, found.title, found.want.kind, found.want.id], ['19', CONV, 'Discuss comment #19', 'finding', 19]);
  const lookup = anchorLookup(found.want, { repo: REPO, pr: 41, detail });
  const shown = anchorShown(KEPT, lookup, found.want);

  assert.deepEqual([shown.since, shown.anchor.path, shown.anchor.line, shown.anchor.rows.length], ['deleted', 'pkg/RcSelectMulti.vue', 408, 2]);
  // Drawn at the tab's top: the context block given the snapshot, then the discussion attached to its conversation,
  // in the box a landing finds it by.
  const { given, state, shown: drawn } = drawTop({
    ...found, ...shown, loading: false, kept: true,
  });

  try {
    const root = drawn.host.querySelector('[data-testid="pr-discussion-away"]');

    assert.ok(root, 'a card at the top of the tab');
    assert.equal(given.DiscussionContext.anchor.body, 'The button skips the tab order.');
    assert.deepEqual([given.DiscussionContext.since, given.DiscussionContext.kept, given.DiscussionContext.loading], ['deleted', true, false]);
    assert.deepEqual([given.CodeDiscussion.session, given.CodeDiscussion.title, given.CodeDiscussion.workspace], [CONV, 'Discuss comment #19', WS]);
    assert.equal(given.CodeDiscussion.where, 'pkg/RcSelectMulti.vue:408');
    assert.equal(given.CodeDiscussion.context, '', 'nothing to tell an agent: it attaches to the conversation there is');
    assert.equal(given.CodeDiscussion['sheet-on-mount'], false, 'a phone\'s sheet comes up with the landing, not by itself');
    const box = root.querySelector('[data-discussion-key="19"]');

    assert.ok(box && box.hasAttribute('data-discussion'), 'the box landTurn looks in');
    assert.ok(box.querySelector('[data-stub="CodeDiscussion"]'));
    assert.ok(!!(root.querySelector('[data-stub="DiscussionContext"]').compareDocumentPosition(box) & 4), 'what it was about, then the discussion');
    // Its × closes the card; the conversation keeps running.
    given.CodeDiscussion.onClose();
    await Vue.nextTick();
    assert.equal(state.topDiscussion, null);
    assert.equal(drawn.host.querySelector('[data-testid="pr-discussion-away"]'), null);
  } finally {
    drawn.unmount();
  }
});

test('every kind, with a pull request: its view, at the place or at the tab\'s top; with none, the window with its block', () => {
  for (const k of KINDS) {
    const want = anchorOfTitle(k.title);

    assert.ok(want, `${ k.kind }: its title says what it is about`);
    assert.equal(want.kind, k.kind);
    assert.equal(anchorReach({ want, pr: true }), 'pr', `${ k.kind }: in a pull request, its view`);
    assert.equal(anchorReach({ want, pr: false }), 'window', `${ k.kind }: no pull request, the window`);
    // The key the workspace page sends the view: a comment's own, else the conversation's id.
    const key = discussionKey(k.title) || CONV;
    const conversations = [{ id: CONV, title: k.title }];

    assert.equal(focusTab(`discussion:${ key }`), 'conversation', k.kind);
    const item = card(k);

    if (k.ref) {
      assert.equal(key, k.ref, k.kind);
      assert.deepEqual(workspaceLinkOf(item), { open: 'pr', focus: `discussion:${ k.ref }@${ CONV }` }, `${ k.kind }: its card`);
      assert.ok(discussionSpot(k.ref, { local, cards }), `${ k.kind }: at its place while the tab draws it`);
      assert.equal(discussionSpot(k.ref, { local: [], cards: [] }), '', `${ k.kind }: gone`);
    } else {
      // No entry, so no Next up card; the tab never draws them in place.
      assert.equal(item, null, `${ k.kind }: no Next up card`);
      assert.equal(discussionSpot(key, { local, cards }), '', `${ k.kind }: no place on the tab`);
    }
    // Gone or never placed, the tab's top: its conversation, and a block with something to say.
    const found = awayOf(key, { conversations });

    assert.deepEqual([found.session, found.want.kind], [CONV, k.kind], k.kind);
    const kept = anchorSnapshot({
      kind: k.kind, path: 'pkg/a.vue', line: 12, body: 'as it was', title: 'Guard', bug: 'SURE-1234',
    });

    assert.ok(anchorShown(kept, null, found.want).anchor, `${ k.kind }: the snapshot, with nothing read`);
    const none = anchorShown(null, { anchor: null, since: 'deleted', present: false }, found.want);

    assert.ok(!none.anchor && none.missing, `${ k.kind }: nothing kept and gone: said`);
  }
});

test('the conversation at the tab\'s top: the view\'s for the key, else the last so titled; none, nothing drawn', () => {
  const conversations = [
    { id: 'c-old', title: 'Discuss comment #19' },
    { id: 'c-new', title: 'Discuss comment #19' },
    { id: 'c-draft', title: 'Discuss draft #7' },
    { id: 'c-lines', title: 'Discuss pkg/a.vue:12' },
    { id: '', title: 'Discuss comment #19' },
  ];

  assert.equal(awayOf('19', { conversations }).session, 'c-new', 'the last so titled');
  assert.equal(awayOf('19', { sessions: { 19: 'c-old' }, conversations }).session, 'c-old', 'the view\'s own first');
  assert.equal(awayOf('rd7', { conversations }).session, 'c-draft');
  assert.equal(awayOf('c-lines', { conversations }).want.kind, 'lines', 'a conversation by its id');
  assert.equal(awayOf('c-gone', { conversations }), null, 'a conversation not here');
  assert.equal(awayOf('gh9', { conversations }), null, 'a key nothing is titled with');
  assert.equal(awayOf('', { conversations }), null);
  assert.equal(awayOf('19'), null, 'nothing read');
  // Known to the view but not yet in the list read: its title from the key, a reply and a thread both `gh`.
  assert.deepEqual(awayOf('19', { sessions: { 19: 'c9' } }), {
    key: '19', session: 'c9', title: 'Discuss comment #19', want: { kind: 'finding', key: '19', id: 19 },
  });
  assert.deepEqual(awayOf('rd7', { sessions: { rd7: 'c7' } }).want, { kind: 'draft', key: 'rd7', id: 7 });
  assert.deepEqual(awayOf('gh55', { sessions: { gh55: 'c5' } }).want, { kind: 'thread', key: 'gh55', id: 55 });
  assert.equal(awayOf('c-x', { sessions: { 'c-x': 'c-x' } }), null, 'a conversation\'s id is looked for in the list only');
});

test('a deleted finding\'s number on a new finding: the top card for the old conversation, not the new finding', () => {
  // The person's finding #19 was deleted; dev-api gave 19 to the next finding filed, which has a discussion of its own.
  const born = Date.parse('2026-12-22T09:30:00Z');
  const fresh = {
    id: 19, path: 'pkg/b.vue', line: 3, body: 'A different finding.', submitted_at: null, created_at: '2026-12-22T10:10:00Z',
  };
  const detail = { localComments: [fresh], reviewComments: [], files: [] };
  const conversations = [{ id: CONV, title: 'Discuss comment #19' }, { id: 'c-fresh', title: 'Discuss comment #19' }];
  const { key, conversation } = discussionRef(`discussion:19@${ CONV }`.slice('discussion:'.length));
  const spot = discussionSpot(key, { local: detail.localComments, cards: [] });

  assert.deepEqual([key, conversation, spot], ['19', CONV, 'l:19'], 'the number has a place on the tab');
  // Not the old conversation's place: its own discussion is another, and it was filed after the old one began.
  assert.equal(landsInPlace({
    spot, conversation, session: 'c-fresh', born, made: Date.parse(fresh.created_at),
  }), false);
  assert.equal(landsInPlace({ spot, conversation, session: 'c-fresh' }), false, 'another session, times unknown');
  assert.equal(landsInPlace({
    spot, conversation, session: CONV, born, made: Date.parse(fresh.created_at),
  }), false, 'filed after the conversation began, whatever session it was handed');
  const found = awayOf(key, { sessions: { 19: 'c-fresh' }, conversations, conversation });

  assert.equal(found.session, CONV, 'the linked conversation, not the new finding\'s');
  const lookup = anchorLookup(found.want, {
    repo: REPO, pr: 41, detail, born,
  });

  assert.deepEqual([lookup.since, lookup.present, lookup.anchor], ['deleted', false, null], 'the new finding is not what it was about');
  const shown = anchorShown(KEPT, lookup, found.want);
  const { given, shown: drawn } = drawTop({
    ...found, ...shown, loading: false, kept: true,
  });

  try {
    assert.equal(given.DiscussionContext.anchor.body, 'The button skips the tab order.', 'the kept snapshot');
    assert.equal(given.DiscussionContext.since, 'deleted');
    assert.equal(given.CodeDiscussion.session, CONV);
  } finally {
    drawn.unmount();
  }
  // The same number in a link made before conversations were named lands on the key, as it did.
  assert.equal(landsInPlace({ spot, conversation: discussionRef('19').conversation, session: 'c-fresh' }), true);
});

test('a link\'s conversation, and when it lands in place', () => {
  assert.deepEqual(discussionRef('19@p-ws_a-1'), { key: '19', conversation: 'p-ws_a-1' });
  assert.deepEqual(discussionRef('rd7@c2'), { key: 'rd7', conversation: 'c2' });
  assert.deepEqual(discussionRef('19'), { key: '19', conversation: '' }, 'a link from before');
  assert.deepEqual(discussionRef('p-ws_a-1'), { key: 'p-ws_a-1', conversation: '' }, 'lines: the conversation is the key');
  assert.deepEqual(discussionRef(''), { key: '', conversation: '' });
  assert.deepEqual(discussionRef('19@a@b'), { key: '19', conversation: 'a@b' }, 'a key never holds an @: the first one ends it');
  assert.deepEqual(discussionRef(null), { key: '', conversation: '' });
  assert.deepEqual(discussionRef(undefined), { key: '', conversation: '' });
  const born = 2000;

  assert.equal(landsInPlace({ spot: '' }), false);
  assert.equal(landsInPlace({ spot: 'l:19', conversation: '', session: 'x' }), true, 'no conversation named: the key');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: 'c1' }), true, 'its own');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: '' }), true, 'no discussion there yet');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: 'c2' }), false, 'another\'s');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: 'c1', born, made: 1000 }), true, 'filed before it began');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: 'c1', born, made: 2000 }), true, 'the same moment');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: '', born, made: 2001 }), false, 'filed after it began');
  assert.equal(landsInPlace({ spot: 'l:19', conversation: 'c1', session: 'c1', made: 9000 }), true, 'when it began unknown: by session');
  assert.equal(landsInPlace({ spot: 't:50', conversation: 'c1', session: 'c1', born, made: 0 }), true, 'a thread: GitHub never reuses its ids');
  // A named conversation is the one drawn, while it is there; never another for the same key.
  const conversations = [{ id: 'c1', title: 'Discuss comment #19' }, { id: 'c2', title: 'Discuss comment #19' }];

  assert.equal(awayOf('19', { sessions: { 19: 'c2' }, conversations, conversation: 'c1' }).session, 'c1');
  assert.equal(awayOf('19', { sessions: { 19: 'c2' }, conversations, conversation: 'c-gone' }), null, 'named and gone: none');
  assert.equal(awayOf('c1', { conversations, conversation: 'c2' }).session, 'c2');
  // anchorLookup: the finding with the number is the one only when it was filed by the time the conversation began.
  const want = anchorOfTitle('Discuss comment #19');
  const detail = { localComments: [{ id: 19, body: 'x', created_at: '1970-01-01T00:00:02.000Z' }] };

  assert.equal(anchorLookup(want, { detail, born: 2000 }).present, true, 'filed as it began');
  assert.equal(anchorLookup(want, { detail, born: 1999 }).since, 'deleted', 'filed after');
  assert.equal(anchorLookup(want, { detail }).present, true, 'when it began unknown');
  assert.equal(anchorLookup(want, { detail: { localComments: [{ id: 19, body: 'x' }] }, born: 1999 }).present, true, 'when it was filed unknown');
});

test('the folded cards: a findings, post or replies card carrying a discussion lands on the discussion', () => {
  const finding = card(KINDS[0]);
  const draft = card(KINDS[1]);
  const host = (task) => ({ key: `${ task }:x`, task, subject: finding.subject, repo: REPO, number: 41, workspace: WS, data: {} });

  for (const [task, d, ref] of [['review-findings', finding, '19'], ['review-post', finding, '19'], ['reply-drafts', draft, 'rd7']]) {
    const folded = foldDiscussions([host(task), d]);

    assert.equal(folded.length, 1, `${ task }: folded`);
    assert.equal(nextUpRowActions(folded[0]).primary.label, 'Read the discussion', task);
    assert.deepEqual(workspaceLinkOf(folded[0]), { open: 'pr', focus: `discussion:${ ref }@${ CONV }` }, task);
  }
});

test('a discussion card with no place keeps its conversation\'s link', () => {
  const conversation = { open: 'conversation', focus: 'c2' };

  assert.deepEqual(discussionLinkOf({ number: 41, data: { discussion: { kind: 'conversation', ref: '', conversation: 'c1', link: conversation } } }), conversation, 'no entry');
  assert.deepEqual(discussionLinkOf({ number: 0, data: { discussion: { kind: 'comment', ref: '19', conversation: 'c1', link: conversation } } }), conversation, 'no pull request');
  assert.deepEqual(discussionLinkOf({ number: 41, data: { discussion: { kind: 'comment', ref: 'x9', conversation: 'c1' } } }), { open: 'conversation', focus: 'c1' }, 'a ref the view has no key for');
  assert.deepEqual(discussionLinkOf({ number: 41, data: { discussion: { kind: 'comment', ref: '19', conversation: '' } } }), { open: 'pr', focus: 'discussion:19' }, 'no conversation known: the key alone');
});

test('the view\'s place for a key: a finding not posted, the card with the draft, the reply or the thread, else none', () => {
  assert.equal(discussionSpot('19', { local, cards }), 'l:19');
  assert.equal(discussionSpot('19', { local: [{ id: 19, submitted_at: '2026-12-22T09:00:00Z' }] }), '', 'posted: not a finding on the tab');
  assert.equal(discussionSpot('rd7', { local, cards }), 't:50');
  assert.equal(discussionSpot('gh55', { local, cards }), 't:50', 'a reply: its thread\'s card');
  assert.equal(discussionSpot('gh50', { local, cards }), 't:50', 'the thread itself');
  assert.equal(discussionSpot('gh601', { local, cards }), 't:601');
  assert.equal(discussionSpot('gh70', { local, cards }), 't:70', 'by the card\'s own id');
  assert.equal(discussionSpot('gh71', { local, cards }), 't:70', 'by a message in it');
  assert.equal(discussionSpot('rd55', { local, cards }), '', 'a draft key names drafts only');
  assert.equal(discussionSpot('gh7', { local, cards }), '', 'a thread key names messages only');
  assert.equal(discussionSpot('rd9', { local, cards }), '');
  assert.equal(discussionSpot('20', { local, cards }), '');
  // A key the view has no kind for names no card, not even one numbered 0.
  for (const odd of ['', 'x', 'u:3', 'rd', 'gh', null, undefined]) {
    assert.equal(discussionSpot(odd, { local, cards: [...cards, { id: 0, drafts: [{ id: 0 }], thread: [{ id: 0 }] }] }), '', String(odd));
  }
  assert.equal(discussionSpot('19'), '', 'nothing read');
});

test('the wiring: the view draws at its top what it has no place for, the workspace page sends every discussion in a pull request to it', () => {
  const rail = read('components/WorkspaceRail.vue');
  const land = prView.slice(prView.indexOf('function landDiscussion('), prView.indexOf('function landTurn('));

  assert.match(land, /function landDiscussion\(ref: string\) \{\n\s+const \{ key, conversation \} = discussionRef\(ref\);/);
  assert.match(land, /if \(conversation && \/\^\\d\+\$\/\.test\(key\) && !heardDoc\.value\) \{\n\s+await readConversations\(\);\n\s+\}/, 'when the conversation began, read before deciding');
  assert.match(land, /const session = String\(sectionSessions\.value\[key\] \|\| ''\);\n\s+const row = \(\(heardDoc\.value\?\.conversations \|\| \[\]\) as Json\[\]\)\.find\(\(r\) => String\(r\?\.id\) === conversation\);\n\s+const made = Date\.parse\(localComments\.value\.find\(\(c\) => String\(c\.id\) === key\)\?\.created_at \|\| ''\) \|\| 0;/);
  assert.match(land, /if \(!landsInPlace\(\{\n\s+spot, conversation, session, born: Date\.parse\(row\?\.bornAt \|\| ''\) \|\| 0, made,\n\s+\}\)\) \{\n\s+showAway\(key, conversation\);\n\n\s+return;/);
  assert.match(land, /if \(c && conversation && !session\) \{\n\s+rememberDiscussion\(c\.id, conversation\);\n\s+\}\n\s+if \(c && !openDiscussions\.has\(c\.id\)\) \{\n\s+discuss\(c\);/, 'a finding with no discussion yet takes the linked one');
  assert.match(land, /if \(conversation && !session\) \{\n\s+threadSessions\[key\] = conversation;\n\s+\}\n\s+if \(!threadDiscussing\[key\]\) \{\n\s+setThreadDiscussing\(key, true\);/, 'so does a thread');
  assert.match(land, /landWalk\(spot, said, 0, \(\) => \{\n\s+if \(!elOf\(rootEl\.value\)\?\.querySelector\?\.\(`\[data-discussion-key="\$\{ CSS\.escape\(key\) \}"\]`\)\) \{\n\s+showAway\(key, conversation\);/, 'a place the walk cannot bring up, unless its discussion is drawn');
  assert.doesNotMatch(prView, /emit\('discussion-away'/, 'nothing handed back to a window');
  assert.match(land, /if \(topDiscussion\.value\?\.key !== key\) \{\n\s+topDiscussion\.value = null;\n\s+\}\n(\s+\/\/[^\n]*\n)?\s+if \(spot\.startsWith\('l:'\)\)/, 'a link that lands in place takes down another discussion at the top');
  // showAway: the conversation (read once more when not known), the Conversation tab, the block, then the landing.
  const show = prView.slice(prView.indexOf('async function showAway('), prView.indexOf('const topDiscussion = '));

  assert.match(show, /async function showAway\(key: string, conversation = ''\) \{\n\s+const find = \(\) => awayOf\(key, \{ sessions: sectionSessions\.value, conversations: conversations\.value, conversation \}\);/);
  assert.match(show, /if \(!found\) \{\n\s+await readConversations\(\);\n\s+found = find\(\);\n\s+\}/);
  assert.match(show, /tab\.value = 'conversation';/);
  assert.match(show, /const row = \(\(heardDoc\.value\?\.conversations \|\| \[\]\) as Json\[\]\)\.find\(\(r\) => String\(r\?\.id\) === found\.session\);\n\s+const lookup = found\.want \? anchorLookup\(found\.want, \{\n\s+repo: repo\.value, pr: number\.value, detail: detail\.value, threads: threadList\.value, born: Date\.parse\(row\?\.bornAt \|\| ''\) \|\| 0,\n\s+\}\)/);
  assert.match(show, /const kept = await keptAnchor\(found\.session\)\.catch\(\(\) => null\);\n\n\s+if \(topDiscussion\.value\?\.key !== key\) \{\n\s+return;\n\s+\}/);
  assert.match(show, /\.\.\.topDiscussion\.value, \.\.\.anchorShown\(kept, lookup, found\.want\), loading: false, kept: !!kept,\n\s+\};\n\s+landTurn\(key\);/);
  assert.match(show, /landNeedsYou\('That discussion isn\\'t in this workspace any more; showing the first that needs you\.'\);/);
  assert.ok(prView.indexOf('v-if="topDiscussion"') > prView.indexOf('data-testid="pr-github-pending"') && prView.indexOf('v-if="topDiscussion"') < prView.indexOf('<FindingsSection\n'), 'at the top of the tab, before the walk');
  assert.ok(prView.indexOf('v-if="topDiscussion"') > prView.indexOf('id="pr-view-conversation"'), 'inside the Conversation tab');
  // The workspace page's own landing: the status first, then the view whenever there is a pull request.
  assert.match(rail, /if \(found && !this\.railConversations\.some\(\(c\) => c\.id === named\)\) \{\n(\s+\/\/[^\n]*\n)?\s+if \(!this\.status && !late\) \{\n\s+return;\n\s+\}\n\s+this\.linkWant = null;/);
  assert.match(rail, /\|\$\{ this\.status \? this\.status\.pr \|\| 0 : '-' \}`;/, 'the status arriving runs the link again');
  const away = rail.slice(rail.indexOf('    landAway('), rail.indexOf('    async loadWindowAnchor('));

  assert.match(away, /if \(anchorReach\(\{ want: anchorOfTitle\(title\), pr: !!this\.status\?\.pr \}\) === 'pr'\) \{\n\s+const key = discussionKey\(title\);\n\n\s+this\.modal = 'pr';\n\s+this\.prFocus = `discussion:\$\{ key \? `\$\{ key \}@\$\{ id \}` : id \}`;\n\n\s+return;/);
  assert.match(rail, /this\.showPullRequest\(`discussion:\$\{ ask\.comment \}@\$\{ ask\.id \}`\);/, 'a question in a discussion names its conversation too');
  assert.doesNotMatch(away, /lookAnchor/, 'nothing read before landing');
  assert.doesNotMatch(rail, /discussion-away|discussionAway|anchorHanded/);
  // The window, for a workspace with no pull request: the snapshot as soon as it is read, before any other read.
  const window = rail.slice(rail.indexOf('    async loadWindowAnchor('), rail.indexOf('    taskFinished('));

  assert.match(window, /if \(kept && still\(\)\) \{\n\s+this\.windowAnchor = \{\n\s+id, \.\.\.anchorShown\(kept, null, want\), loading: false, kept: true,\n\s+\};\n\s+\}\n\s+const lookup = await reading;/);
  assert.match(window, /const reading = this\.status\?\.pr \? lookAnchor\(this\.repo, this\.status\.pr, want\)\.catch\(\(\) => null\) : null;\n\s+const kept = await keptAnchor\(id\)/, 'read side by side');
});
