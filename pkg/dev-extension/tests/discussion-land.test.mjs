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
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileTemplate, compileScript, parse } from '@vue/compiler-sfc';
import {
  discussionItems, foldDiscussions, workspaceLinkOf, discussionLinkOf, nextUpRowActions, faceDoes,
} from '../next-up.mjs';
import { linkOf, discussionKey } from '../workspace-link.mjs';
import { focusTab } from '../components/pr/pr-view.mjs';
import {
  anchorOfTitle, anchorReach, anchorShown, anchorSnapshot, anchorLookup, discussionSpot, awayOf, discussionRef, landsInPlace, discussionKeyOf,
} from '../discussion-anchor.mjs';
import * as anchorModule from '../discussion-anchor.mjs';

const ts = createRequire(import.meta.url)('typescript');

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

/**
 * The tab's top card for `topDiscussion`, mounted: what each part was given (`given.context` the card's context block,
 * `given.discussion` the discussion, `given.sheet` the context block at the top of a phone's dialog, from
 * CodeDiscussion's `sheet-top`), its state, and the mount.
 */
function drawTop(topDiscussion) {
  const { code, errors } = compileTemplate({
    source: TOP, filename: 'top.vue', id: 'top', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const props = new Map();
  const record = (name) => ({
    name,
    inheritAttrs: false,
    render() {
      props.set(this.$.uid, { ...this.$attrs });

      return Vue.h('div', { 'data-stub': name, 'data-uid': this.$.uid }, [
        ...(this.$slots.default?.() || []),
        ...(this.$slots['sheet-top'] ? [Vue.h('div', { 'data-sheet-top': '' }, this.$slots['sheet-top']())] : []),
      ]);
    },
  });
  const state = Vue.reactive({ topDiscussion, workspace: { name: WS } });
  const view = {
    components: {
      Card: stub('Card'), Stack: stub('Stack'), Box: stub('Box'), Divider: stub('Divider'), DiscussionContext: record('DiscussionContext'), CodeDiscussion: record('CodeDiscussion'),
    },
    setup() {
      return { ...Vue.toRefs(state), topWhere: Vue.computed(() => (state.topDiscussion?.anchor ? 'pkg/RcSelectMulti.vue:408' : 'What this discussion is about')) };
    },
    render: new Function('Vue', code)(Vue),
  };
  const shown = mount(() => Vue.h(view));
  const of = (el) => (el ? props.get(Number(el.getAttribute('data-uid'))) : null);
  const given = {
    get context() {
      return of(shown.host.querySelector('[data-stub="DiscussionContext"]'));
    },
    get discussion() {
      return of(shown.host.querySelector('[data-stub="CodeDiscussion"]'));
    },
    get sheet() {
      return of(shown.host.querySelector('[data-sheet-top] > [data-stub="DiscussionContext"]'));
    },
  };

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
  // The face lands on the discussion; no duplicate "Go to the workspace page" row in the menu.
  assert.deepEqual(nextUpRowActions(item).primary.link, { open: 'pr', focus: `discussion:19@${ CONV }` });
  assert.equal(nextUpRowActions(item).menu.find((m) => m.id === 'go-workspace'), undefined);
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
    assert.equal(given.context.anchor.body, 'The button skips the tab order.');
    assert.deepEqual([given.context.since, given.context.kept, given.context.loading], ['deleted', true, false]);
    assert.deepEqual([given.discussion.session, given.discussion.title, given.discussion.workspace], [CONV, 'Discuss comment #19', WS]);
    assert.equal(given.discussion.where, 'pkg/RcSelectMulti.vue:408');
    assert.equal(given.discussion.context, '', 'nothing to tell an agent: it attaches to the conversation there is');
    assert.equal(given.discussion['sheet-on-mount'], false, 'a phone\'s sheet comes up with the landing, not by itself');
    // On a phone the discussion is a dialog over this card: what it was about at the dialog's top, then a rule, then the
    // conversation (CodeDiscussion's sheet-top), as the card shows it on a desktop.
    assert.ok(given.sheet, 'the context block at the top of the phone\'s dialog');
    assert.deepEqual([given.sheet.anchor.body, given.sheet.anchor.line, given.sheet.anchor.rows.length], ['The button skips the tab order.', 408, 2]);
    assert.deepEqual([given.sheet.since, given.sheet.kept, given.sheet.loading, given.sheet.missing], ['deleted', true, false, '']);
    // Brief there, where it has about 290px: the finding's words first, the code folded (the block itself, below).
    assert.equal(given.sheet.brief, '', 'the dialog\'s block is brief');
    assert.ok(!('brief' in given.context), 'the card\'s block on a desktop draws the code first, whole');
    const top = root.querySelector('[data-sheet-top]');

    assert.deepEqual([...top.children].map((el) => el.getAttribute('data-stub')), ['DiscussionContext', 'Divider']);
    const box = root.querySelector('[data-discussion-key="19"]');

    assert.ok(box && box.hasAttribute('data-discussion'), 'the box landTurn looks in');
    assert.ok(box.querySelector('[data-stub="CodeDiscussion"]'));
    assert.ok(!!(root.querySelector('[data-stub="DiscussionContext"]').compareDocumentPosition(box) & 4), 'what it was about, then the discussion');
    // Its × closes the card; the conversation keeps running.
    given.discussion.onClose();
    await Vue.nextTick();
    assert.equal(state.topDiscussion, null);
    assert.equal(drawn.host.querySelector('[data-testid="pr-discussion-away"]'), null);
  } finally {
    drawn.unmount();
  }
});

// ── The context block itself, mounted: brief at the top of a phone's dialog ──

/**
 * DiscussionContext as the build compiles it, each ui/ primitive and CodeView a div naming itself (`data-ui`) that
 * records what it was given (`givenTo(el)`); its fold opens and shuts as the real one does, drawing its body only open.
 */
function contextBlock(props) {
  const given = new Map();
  const part = (name) => ({
    name,
    inheritAttrs: false,
    render() {
      given.set(this.$.uid, { ...this.$attrs });

      return Vue.h('div', { 'data-ui': name, 'data-uid': this.$.uid }, this.$slots.default?.());
    },
  });
  const fold = {
    name:         'UiDisclosure',
    props:        ['open'],
    emits:        ['update:open'],
    inheritAttrs: false,
    render() {
      given.set(this.$.uid, { ...this.$attrs, open: this.open });

      return Vue.h('div', { 'data-ui': 'UiDisclosure', 'data-uid': this.$.uid }, [
        Vue.h('button', { 'data-fold': '', onClick: () => this.$emit('update:open', !this.open) }, this.$slots.summary?.()),
        ...(this.open ? this.$slots.default?.() || [] : []),
      ]);
    },
  };
  const file = 'components/code/DiscussionContext.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'discussion-context', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => (what.startsWith('{') ? `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });` : `const ${ what } = __dep(${ JSON.stringify(from) }).default;`))
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                          Vue,
    '../../ui':                   new Proxy({}, { get: (_, name) => (name === 'UiDisclosure' ? fold : part(String(name))) }),
    './CodeView.vue':             { default: part('CodeView') },
    '../pr/diff':                 { highlightLines: (_, lines) => lines, escapeHtml: (text) => text },
    '../../workspace-rail':       { renderBody: (text) => text },
    '../../discussion-anchor.mjs': anchorModule,
  };
  // eslint-disable-next-line no-new-func
  const component = new Function('__dep', code)((from) => {
    assert.ok(from in deps, `DiscussionContext imports ${ from }`);

    return deps[from];
  });
  const shown = mount(() => Vue.h(component, props));
  const givenTo = (el) => given.get(Number(el.getAttribute('data-uid')));
  // What the open block draws, in order: the Stack inside its fold.
  const drawn = () => [...shown.host.querySelector('[data-ui="UiDisclosure"] > [data-ui="Stack"]').children];

  return {
    shown, givenTo, drawn,
  };
}

/** A finding as the person's was kept (2026-12-22): seven added lines, the commented one marked, and about as long. */
const FINDING = {
  kind:  'finding',
  repo:  REPO,
  pr:    41,
  path:  'pkg/RcSelectMulti.vue',
  line:  408,
  rows:  [405, 406, 407, 408, 409, 410, 411].map((n) => ({
    k: 'add', o: null, n, x: `                  attr${ n }="${ 'value '.repeat(n % 4 + 1) }"`, ...(n === 408 ? { m: true } : {}),
  })),
  body: `The more button is out of the tab order, so a keyboard cannot reach the values it hides when the field is disabled or past five selections, and a screen reader never hears of them. That fails WCAG 2.1.1 (Keyboard).\n\n[[attach:more-button.png]]\n\nThe tags look to have the same gap when they close; worth a pass over the keyboard paths through the whole field.`,
};

test('on a phone, the dialog\'s block shows the finding\'s words first, five whole lines and the rest a tap away; the code is folded under them', async() => {
  // The person's case, captured at 390px: seven rows wrapping to about 210px left the finding behind half a line at
  // the block's cap. Brief, the comment comes first, cut at five lines with Show the rest, and the code is a fold.
  const brief = contextBlock({
    anchor: FINDING, since: 'deleted', kept: true, brief: true,
  });

  try {
    assert.deepEqual(brief.drawn().map((el) => el.getAttribute('data-ui')), ['Box', 'UiDisclosure'], 'the comment, then the code\'s fold; no code before it');
    const [comment, codeFold] = brief.drawn();
    const words = brief.givenTo(comment.querySelector('[data-ui="UiRichText"]'));

    assert.match(words.html, /^The more button is out of the tab order/);
    assert.equal(words.clamp, 'calc(var(--dev-font-sm-lh) * 5)', 'five lines of the comment');
    assert.equal(words['clamp-label'], 'Show the rest');
    assert.match(comment.textContent, /The finding, as it was when the discussion started/);
    // Folded: one row, "The code, 7 lines", nothing drawn under it until it is opened.
    assert.equal(brief.givenTo(codeFold)['data-testid'], 'discussion-context-code');
    assert.equal(brief.givenTo(codeFold).open, false);
    assert.equal(codeFold.querySelector('[data-fold]').textContent.replace(/\s+/g, ' ').trim(), 'The code 7 lines');
    assert.equal(brief.shown.host.querySelector('[data-ui="CodeView"]'), null, 'no code until asked for');
    codeFold.querySelector('[data-fold]').dispatchEvent(new window.Event('click'));
    await Vue.nextTick();
    const code = brief.givenTo(brief.drawn()[1].querySelector('[data-ui="CodeView"]'));

    assert.deepEqual([code.rows.length, code.rows.findIndex((r) => r.marked), code.rows[3].new, code.name], [7, 3, 408, 'The code at pkg/RcSelectMulti.vue:408'], 'opened, all of it, the commented line marked');
  } finally {
    brief.shown.unmount();
  }

  // Not brief (the card on a desktop, the window): the code first, whole, and the comment whole under it.
  const whole = contextBlock({ anchor: FINDING, since: 'deleted', kept: true });

  try {
    assert.deepEqual(whole.drawn().map((el) => el.getAttribute('data-ui')), ['CodeView', 'Box']);
    assert.equal(whole.givenTo(whole.drawn()[0]).rows.length, 7);
    assert.equal(whole.givenTo(whole.drawn()[1].querySelector('[data-ui="UiRichText"]')).clamp, '', 'the comment whole');
    assert.equal(whole.shown.host.querySelectorAll('[data-fold]').length, 1, 'only the block\'s own fold');
  } finally {
    whole.shown.unmount();
  }
});

test('a brief block for a reply, one line, a hunk header, or no code: each comment cut the same, the fold counting lines', () => {
  const reply = {
    ...FINDING, kind: 'reply', replyTo: { author: 'octo', body: 'Why the new guard?' }, body: 'It keeps the old path.', rows: [{ k: 'hunk', x: '@@ -1,2 +1,2 @@' }, FINDING.rows[3]],
  };
  const brief = contextBlock({ anchor: reply, brief: true });

  try {
    assert.deepEqual(brief.drawn().map((el) => el.getAttribute('data-ui')), ['Box', 'Box', 'UiDisclosure'], 'the comment it answers, the reply, the code\'s fold');
    const [asked, said] = brief.drawn().slice(0, 2).map((el) => brief.givenTo(el.querySelector('[data-ui="UiRichText"]')));

    assert.deepEqual([asked.html, asked.clamp, asked['clamp-label']], ['Why the new guard?', 'calc(var(--dev-font-sm-lh) * 5)', 'Show the rest']);
    assert.deepEqual([said.html, said.clamp, said['clamp-label']], ['It keeps the old path.', 'calc(var(--dev-font-sm-lh) * 5)', 'Show the rest']);
    assert.equal(brief.drawn()[2].querySelector('[data-fold]').textContent.replace(/\s+/g, ' ').trim(), 'The code 1 line', 'its hunk header is not a line');
  } finally {
    brief.shown.unmount();
  }
  const whole = contextBlock({ anchor: reply });

  try {
    assert.deepEqual(whole.drawn().map((el) => el.getAttribute('data-ui')), ['CodeView', 'Box', 'Box']);
    assert.equal(whole.givenTo(whole.drawn()[1].querySelector('[data-ui="UiRichText"]')).clamp, '', 'the comment it answers, whole');
  } finally {
    whole.shown.unmount();
  }
  // Two lines under a header: two. No code at all (a question about the change): no fold.
  const two = contextBlock({ anchor: { ...reply, rows: [...reply.rows, FINDING.rows[4]] }, brief: true });

  try {
    assert.equal(two.drawn()[2].querySelector('[data-fold]').textContent.replace(/\s+/g, ' ').trim(), 'The code 2 lines');
  } finally {
    two.shown.unmount();
  }
  const change = contextBlock({ anchor: { kind: 'change', title: 'Add it', body: 'Why the new guard?', rows: [] }, brief: true });

  try {
    assert.deepEqual(change.drawn().map((el) => el.getAttribute('data-ui')), ['Box'], 'the question alone');
  } finally {
    change.shown.unmount();
  }
  // Five lines of the comment are five whole lines: the clamp counts in the line height its text is set in.
  assert.match(read('ui/base/UiRichText.vue'), /&--size-sm \{ font-size: var\(--dev-font-sm\); line-height: var\(--dev-font-sm-lh\); \}/);
  assert.equal((read('components/code/DiscussionContext.vue').match(/<UiRichText\n\s+size="sm"\n/g) || []).length, 2);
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
    assert.equal(given.context.anchor.body, 'The button skips the tab order.', 'the kept snapshot');
    assert.equal(given.context.since, 'deleted');
    assert.equal(given.discussion.session, CONV);
    assert.deepEqual([given.sheet.anchor.body, given.sheet.since], ['The button skips the tab order.', 'deleted'], 'the phone\'s dialog too');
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

test('a link naming only a discussion\'s conversation lands as discussion:<key>@<id>: the key from its title, the person\'s entry, or its snapshot', () => {
  // The person's entries as their preferences hold them: the comment's (`<repo>#<pr>:<key>`) and the snapshot's (`anchor:<id>`).
  const discussions = {
    [`${ REPO }#41:19`]: { session: CONV, at: t(20) },
    [`${ REPO }#41:rd7`]: { session: 'c-draft', at: t(30) },
    [`${ REPO }#41:gh55`]: { session: 'c-reply', at: t(30) },
    'o/other#41:22': { session: 'c-elsewhere', at: t(30) },
    [`${ REPO }#42:23`]: { session: 'c-other-pr', at: t(30) },
    [`anchor:${ CONV }`]: { session: CONV, at: t(20), anchor: KEPT },
    'anchor:c-kept': { session: 'c-kept', at: t(20), anchor: { ...KEPT, commentId: '31' } },
    'anchor:c-kept-draft': { session: 'c-kept-draft', anchor: anchorSnapshot({ kind: 'draft', commentId: 8, body: 'x' }) },
    'anchor:c-kept-reply': { session: 'c-kept-reply', anchor: anchorSnapshot({ kind: 'reply', commentId: 56, body: 'x' }) },
    'anchor:c-kept-thread': { session: 'c-kept-thread', anchor: anchorSnapshot({ kind: 'thread', commentId: 602, body: 'x' }) },
    'anchor:c-kept-lines': { session: 'c-kept-lines', anchor: anchorSnapshot({ kind: 'lines', path: 'pkg/a.vue', line: 3 }) },
    'anchor:c-kept-bare': { session: 'c-kept-bare', anchor: anchorSnapshot({ kind: 'draft', body: 'x' }) },
    [`${ REPO }#41:24`]: { at: t(40) },
  };
  const on = { discussions, repo: REPO, pr: 41 };

  assert.equal(discussionKeyOf(CONV, { ...on, title: 'Discuss comment #19' }), '19', 'its title');
  assert.equal(discussionKeyOf(CONV, { ...on, title: 'Discuss draft #7' }), 'rd7', 'its title before its entry');
  assert.equal(discussionKeyOf(CONV, { ...on, title: 'Review #41' }), '19', 'a title that does not say: its entry');
  assert.equal(discussionKeyOf('c-draft', on), 'rd7');
  assert.equal(discussionKeyOf('c-reply', on), 'gh55');
  assert.equal(discussionKeyOf('c-elsewhere', on), '', 'another repository\'s entry');
  assert.equal(discussionKeyOf('c-other-pr', on), '', 'another pull request\'s entry');
  assert.equal(discussionKeyOf('c-other-pr', { discussions }), '23', 'any pull request\'s, when none is given');
  assert.equal(discussionKeyOf('c-kept', on), '31', 'no entry: the snapshot kept when it started');
  assert.equal(discussionKeyOf('c-kept-draft', on), 'rd8');
  assert.equal(discussionKeyOf('c-kept-reply', on), 'gh56');
  assert.equal(discussionKeyOf('c-kept-thread', on), 'gh602');
  assert.equal(discussionKeyOf('c-kept-lines', on), '', 'lines are no comment\'s');
  assert.equal(discussionKeyOf('c-kept-bare', on), '', 'a snapshot that names no comment');
  assert.equal(discussionKeyOf('c-plain', { ...on, title: 'Fix the guard' }), '', 'not a discussion: a conversation, as before');
  assert.equal(discussionKeyOf('', on), '', 'no conversation, not the entry with none');
  assert.equal(discussionKeyOf(CONV), '', 'nothing read');
  assert.equal(discussionKeyOf(CONV, { discussions: null }), '');
  // Whatever said the key, the workspace page lands it in the pull request view as a Next up card does.
  assert.equal(anchorReach({ want: anchorOfTitle('Review #41') || { key: '19' }, pr: true }), 'pr');
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /const key = discussionKeyOf\(named, \{\n\s+title: found\.title, discussions: this\.discussionPrefs, repo: this\.repo, pr: this\.status\?\.pr \|\| 0,\n\s+\}\);\n\n\s+if \(key && this\.placeOfFinding\(key\)\) \{\n\s+this\.goToAsk\(\{ id: named, comment: key \}\);\n\s+\} else \{\n\s+this\.landAway\(named, found\.title, key\);/);
  assert.match(rail, /this\.prFocus = `discussion:\$\{ key \? `\$\{ key \}@\$\{ id \}` : id \}`;/);
  assert.match(rail, /this\.landAway\(ask\.id, \(this\.conversations\.find\(\(c\) => c\.id === ask\.id\) \|\| \{\}\)\.title \|\| ask\.title \|\| '', ask\.comment\);/);
  // The person's entries, read with the rest of their preferences and followed after; a link waits for them.
  assert.match(rail, /this\.discussionPrefs = prefs\.discussions \|\| \{\};\n\s+\}\)\.catch\(\(\) => undefined\)\.finally\(\(\) => \{\n\s+this\.prefsRead = true;/);
  assert.match(rail, /this\.closedMarks = prefs\?\.closedConversations \|\| \{\};\n\s+this\.discussionPrefs = prefs\?\.discussions \|\| \{\};/);
});

test('a link that arrives while the pull request view is opening keeps its landing: the view\'s own does not undo it', () => {
  // The workspace page sends `?open=conversation` on once it has read where the conversation lands; by then the view,
  // put back open from before, may be opening already. Its own landing (a Re-request on Overview) ran after the link's
  // and took the tab from it.
  assert.match(prView, /watch\(\(\) => props\.focus, \(key\) => \{\n\s+if \(key && begun\) \{\n\s+linked = true;\n\s+jumpToKey\(key\);/);
  assert.match(prView, /if \(props\.focus\) \{\n\s+linked = true;\n\s+jumpToKey\(props\.focus\);/);
  assert.match(prView, /function landDefault\(\) \{\n\s+whenRead\(\(\) => \{\n(\s+\/\/[^\n]*\n)*\s+if \(linked \|\| interacted \|\| unmounted/);
  assert.match(prView, /if \(walkUnsent\.value && !props\.focus && !linked\) \{/);
  assert.match(prView, /\} else if \(\(firstReview\.value \|\| nothingSaid\.value\) && !tabRestored && !props\.focus && !linked\) \{/);
  assert.match(prView, /^let linked = false;$/m);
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
  assert.match(rail, /if \(found && !this\.railConversations\.some\(\(c\) => c\.id === named\)\) \{\n(\s+\/\/[^\n]*\n)*\s+if \(\(!this\.status \|\| !this\.prefsRead\) && !late\) \{\n\s+return;\n\s+\}\n\s+this\.linkWant = null;/);
  assert.match(rail, /\|\$\{ this\.status \? this\.status\.pr \|\| 0 : '-' \}\|\$\{ this\.prefsRead \}\|\$\{ this\.listWaits \}`;/, 'the status and the person\'s entries arriving run the link again, and the list that waited for their agent');
  const away = rail.slice(rail.indexOf('    landAway('), rail.indexOf('    async loadWindowAnchor('));

  assert.match(away, /if \(anchorReach\(\{ want: anchorOfTitle\(title\) \|\| \(key \? \{ key \} : null\), pr: !!this\.status\?\.pr \}\) === 'pr'\) \{\n\s+this\.modal = 'pr';\n\s+this\.prFocus = `discussion:\$\{ key \? `\$\{ key \}@\$\{ id \}` : id \}`;\n\n\s+return;/);
  assert.match(rail, /this\.showPullRequest\(`discussion:\$\{ ask\.comment \}@\$\{ ask\.id \}`\);/, 'a question in a discussion names its conversation too');
  assert.doesNotMatch(away, /lookAnchor/, 'nothing read before landing');
  assert.doesNotMatch(rail, /discussion-away|discussionAway|anchorHanded/);
  // The window, for a workspace with no pull request: the snapshot as soon as it is read, before any other read.
  const window = rail.slice(rail.indexOf('    async loadWindowAnchor('), rail.indexOf('    taskFinished('));

  assert.match(window, /if \(kept && still\(\)\) \{\n\s+this\.windowAnchor = \{\n\s+id, \.\.\.anchorShown\(kept, null, want\), loading: false, kept: true,\n\s+\};\n\s+\}\n\s+const lookup = await reading;/);
  assert.match(window, /const reading = this\.status\?\.pr \? lookAnchor\(this\.repo, this\.status\.pr, want\)\.catch\(\(\) => null\) : null;\n\s+const kept = await keptAnchor\(id\)/, 'read side by side');
});
