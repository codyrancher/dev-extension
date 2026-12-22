/**
 * The pull request view's Conversation tab as one walk (the person, 2026-12-05: "Findings should really just be what
 * we see instead of conversations"): which threads need the person and which fold away, what is new since their last
 * review, one box per thing that needs them and the state each box says, what the boxes and the tab count, the
 * scroll-spy's current box, J and K, and where an old link lands. review/walk.mjs is pure, so it runs here; the strip
 * (ui/attention-strip.mjs, UiAttentionStrip) and the components are held to it by their source.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  markNew, threadKey, threadNeed, quietWhy, walkThreads, reviewCardOf, walkBoxes, walkCounts, walkTitle, stepBox, nextToGoBox,
  spyIndex, walkTarget, quietLine,
} from '../components/review/walk.mjs';
import {
  STRIP_STATES, stripState, boxName, stripPosition, stripBarName,
} from '../ui/attention-strip.mjs';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const SINCE = '2026-12-01T12:00:00Z';
const msg = (id, who, at, extra = {}) => ({
  id, who, at, body: `${ who } said ${ id }`, isNew: false, pending: false, ...extra,
});
const card = (id, thread, extra = {}) => ({
  id, where: `a.vue:${ id }`, path: 'a.vue', thread, drafts: [], ...extra,
});
const draft = (id, status = 'pending') => ({ id, status, body: 'Thanks, fixed.' });
const finding = (id, status = 'pending') => ({
  id, local: true, status, where: `b.vue:${ id }`, path: 'b.vue', thread: [msg(id, 'agent', '2026-12-04T10:00:00Z')], drafts: [],
});

test('new since your review: others\' words after your last submitted review; never yours, never pending, never before a review', () => {
  const c = card(1, [
    msg(10, 'me', '2026-11-30T10:00:00Z'),
    msg(11, 'dev', '2026-11-30T11:00:00Z'),
    msg(12, 'dev', '2026-12-02T09:00:00Z'),
    msg(13, 'Me', '2026-12-02T10:00:00Z'),
    msg(14, 'dev', '2026-12-03T10:00:00Z', { pending: true }),
  ], { drafts: [draft(70)] });
  const [marked] = markNew([c], { since: SINCE, viewer: 'me' });

  assert.deepEqual(marked.thread.map((m) => m.isNew), [false, false, true, false, false]);
  assert.equal(marked.newCount, 1);
  assert.equal(marked.drafts[0], c.drafts[0], 'the drafts stay the same objects, so a mark shows on every card');
  assert.equal(marked.thread[0], c.thread[0], 'an unchanged message is not copied');
  // Never reviewed: nothing is new, however recent.
  const [never] = markNew([c], { since: '', viewer: 'me' });

  assert.equal(never.newCount, 0);
  assert.ok(never.thread.every((m) => !m.isNew));
  // A stale mark from elsewhere is taken off.
  const [stale] = markNew([card(2, [msg(20, 'dev', '2026-11-01T00:00:00Z', { isNew: true })])], { since: SINCE, viewer: 'me' });

  assert.equal(stale.thread[0].isNew, false);
});

test('the attention set: staged, new, the agent asking, pending on GitHub, waiting on your answer; a bot\'s never', () => {
  const ctx = {
    viewer: 'me', own: false, states: {}, marks: {}, viewerLast: 0,
  };
  const need = (c, extra = {}) => threadNeed({ newCount: 0, ...c }, { ...ctx, ...extra });

  assert.equal(need(card(1, [msg(1, 'dev', '2026-11-01T00:00:00Z')], { drafts: [draft(5)] })), 'staged');
  assert.equal(need(card(2, [msg(2, 'ci[bot]', '2026-12-03T00:00:00Z')]), { newCount: 1 }), '', 'a bot never needs you');
  assert.equal(need({ ...card(3, [msg(3, 'dev', '2026-12-03T00:00:00Z')]), newCount: 1 }), 'new');
  assert.equal(need(card(4, [msg(4, 'dev', '2026-11-01T00:00:00Z')]), { marks: { 't:4': 'asks' } }), 'asks');
  assert.equal(need(card(5, [msg(5, 'dev', '2026-11-01T00:00:00Z'), msg(6, 'me', '2026-12-04T00:00:00Z', { pending: true })])), 'pending');
  // A reviewer's thread with nothing new needs nothing: the author's answer is new, or it is not.
  assert.equal(need(card(6, [msg(7, 'me', '2026-11-01T00:00:00Z'), msg(8, 'dev', '2026-11-02T00:00:00Z')])), '');
  // Your own pull request: a thread waits on your answer until you speak last or it is resolved.
  const own = { own: true, viewer: 'me' };
  const asked = card(7, [msg(9, 'rev', '2026-11-01T00:00:00Z')]);

  assert.equal(need(asked, own), 'reply');
  assert.equal(need(asked, { ...own, states: { 7: { resolved: true } } }), '', 'resolved');
  assert.equal(need(card(8, [msg(10, 'rev', '2026-11-01T00:00:00Z'), msg(11, 'me', '2026-11-02T00:00:00Z')]), own), '', 'answered');
  // A comment under the pull request is answered by speaking after it anywhere.
  const comment = card(9, [msg(12, 'rev', '2026-11-05T00:00:00Z')], { where: 'discussion', path: '' });

  assert.equal(need(comment, { ...own, viewerLast: Date.parse('2026-11-04T00:00:00Z') }), 'reply');
  assert.equal(need(comment, { ...own, viewerLast: Date.parse('2026-11-06T00:00:00Z') }), '');
  // Why a quiet one is folded.
  assert.equal(quietWhy(card(10, [msg(13, 'bot[bot]', '')])), 'bot');
  assert.equal(quietWhy(card(11, [msg(14, 'dev', '')]), { states: { 11: { resolved: true } } }), 'resolved');
  // The person's own: they spoke last, or nobody but them (and bots) has; anyone else's is settled.
  assert.equal(quietWhy(card(12, [msg(15, 'dev', ''), msg(16, 'me', '')]), { viewer: 'me' }), 'spoke-last');
  assert.equal(quietWhy(card(13, [msg(17, 'dev', '')]), { viewer: 'me' }), 'settled');
});

test('the walk: threads in the order they were said, reviews with words as threads, the quiet ones apart, nothing twice', () => {
  const t1 = card(1, [msg(1, 'me', '2026-11-30T10:00:00Z'), msg(2, 'dev', '2026-12-02T10:00:00Z')]);
  const t2 = card(2, [msg(3, 'me', '2026-11-30T11:00:00Z')]);
  const t3 = card(3, [msg(4, 'dev', '2026-11-29T10:00:00Z')], { drafts: [draft(30)] });
  const review = {
    kind: 'review', key: 'r:9', at: '2026-11-30T09:00:00Z', review: { id: 9, author: 'me', body: 'A few things', label: 'requested changes', tone: 'error' }, threads: [t1, t2],
  };
  const items = [
    { kind: 'thread', key: 't:3', thread: t3 },
    review,
    { kind: 'commits', key: 'c:a', commits: [] },
    { kind: 'events', key: 'e:1', events: [] },
  ];
  const reviewCards = new Map([[9, reviewCardOf(review, { html: '<p>A few things</p>' })]]);
  const extra = [{ ...card('review-77', [], { reviewReply: true, drafts: [draft(77)] }) }, reviewCards.get(9)];
  const { attention, quiet } = walkThreads({
    items, viewer: 'me', since: SINCE, reviewCards, extra,
  });

  assert.deepEqual(attention.map((c) => [c.walk.key, c.walk.reason]), [['t:3', 'staged'], ['t:1', 'new'], ['t:review-77', 'staged']]);
  assert.deepEqual(quiet.map((c) => [c.walk.key, c.walk.why]), [['t:review-9', 'no-reply'], ['t:2', 'no-reply']]);
  assert.equal(attention[1].thread[1].isNew, true);
  // A review card: its words one message, its verdict, no replies of its own.
  const rc = reviewCards.get(9);

  assert.equal(rc.id, 'review-9');
  assert.deepEqual(rc.review, { id: 9, label: 'requested changes', tone: 'error' });
  assert.equal(rc.thread[0].html, '<p>A few things</p>');
  assert.equal(threadKey(rc), 't:review-9');
  assert.equal(reviewCardOf({ review: { id: 3, body: '  ' } }), null, 'no words and no drafts: its threads stand alone');
  assert.deepEqual(reviewCardOf({ review: { id: 4, body: '' } }, { rail: { drafts: [draft(8)] } }).drafts.map((d) => d.id), [8]);
});

test('the boxes: one per staged finding and drafted reply, one per thread that needs you, each with its state', () => {
  const marked = card(1, [msg(1, 'dev', '2026-12-02T00:00:00Z', { isNew: true })], {
    newCount: 1, drafts: [draft(11, 'approved'), draft(12)], walk: { key: 't:1', reason: 'staged' }, asking: true,
  });
  const gone = {
    id: 'gone-13', gone: true, reviewReply: true, thread: [], drafts: [draft(13, 'approved')], walk: { key: 't:gone-13', reason: 'staged' },
  };
  const fresh = card(2, [msg(2, 'dev', '')], { newCount: 2, walk: { key: 't:2', reason: 'new' } });
  const waiting = card(3, [msg(3, 'rev', '')], { walk: { key: 't:3', reason: 'reply' } });
  const pending = card(4, [msg(4, 'me', '', { pending: true })], { walk: { key: 't:4', reason: 'pending' } });
  const boxes = walkBoxes([marked, gone, fresh, waiting, pending, finding(21), finding(22, 'approved'), { ...finding(23), answered: true }], [finding(24, 'skipped')]);

  assert.deepEqual(boxes.map((b) => [b.key, b.kind, b.state]), [
    ['rd:11', 'reply', 'good'],
    ['rd:12', 'reply', 'todo'],
    ['rd:13', 'reply', 'todo'],
    ['t:2', 'thread', 'new'],
    ['t:3', 'thread', 'reply'],
    ['l:21', 'finding', 'todo'],
    ['l:22', 'finding', 'good'],
    ['l:24', 'finding', 'skipped'],
  ], 'a gone draft is to go whatever its mark; a pending-on-GitHub thread has no box; an answered finding none');
  assert.deepEqual(boxes.map((b) => b.label), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(boxes[0].fresh && boxes[1].fresh, 'a staged box in a thread with new comments');
  assert.ok(boxes[0].asking, 'the agent asks something in its discussion');
  assert.equal(boxes[0].thread, 't:1');
  assert.equal(boxes[2].name, 'a comment that\'s gone');
  assert.equal(boxes[5].name, 'b.vue:21');
});

test('the counts: to go and new, nothing twice; the tab\'s count is the strip\'s', () => {
  const a = card(1, [msg(1, 'dev', '')], { newCount: 1, drafts: [draft(11)], walk: { key: 't:1', reason: 'staged' } });
  const b = card(2, [msg(2, 'dev', '')], { newCount: 1, drafts: [draft(12, 'approved')], walk: { key: 't:2', reason: 'staged' } });
  const c = card(3, [msg(3, 'dev', '')], { newCount: 3, walk: { key: 't:3', reason: 'new' } });
  const items = [a, b, c, finding(21), finding(22, 'approved'), finding(23, 'approved')];
  const boxes = walkBoxes(items, [finding(24, 'skipped')]);
  const counts = walkCounts(boxes, items);

  assert.equal(counts.staged, 5);
  assert.equal(counts.good, 3);
  assert.equal(counts.toGo, 2);
  assert.equal(counts.fresh, 3, 'three threads with new comments');
  assert.equal(counts.skipped, 1);
  // Two to go (rd:11, l:21), plus the new threads without one to go (t:2, whose reply is marked good, and t:3).
  assert.equal(counts.count, 4);
  assert.equal(counts.summary, '3 of 5 marked good · 3 new · 1 skipped');
  assert.equal(walkTitle(counts, 3), '2 to go, 3 threads with new comments · 3 threads in all');
  // Your own pull request's threads waiting on you count too.
  const own = walkBoxes([card(4, [msg(4, 'rev', '')], { walk: { key: 't:4', reason: 'reply' } })]);
  const ownCounts = walkCounts(own, []);

  assert.equal(ownCounts.count, 1);
  assert.equal(ownCounts.summary, '1 to answer');
  assert.equal(walkCounts([], []).summary, 'Nothing here needs you');
  assert.equal(walkTitle(walkCounts([], []), 1), 'Nothing needs you · 1 thread in all');
});

test('J and K step through the boxes going round; N and "Go through" find the next one still to go', () => {
  assert.equal(stepBox(0, -1, 1), -1);
  assert.equal(stepBox(4, -1, 1), 0);
  assert.equal(stepBox(4, -1, -1), 3);
  assert.equal(stepBox(4, 3, 1), 0);
  assert.equal(stepBox(4, 0, -1), 3);
  assert.equal(stepBox(4, 1, 1), 2);
  const boxes = ['good', 'todo', 'new', 'todo', 'skipped'].map((state) => ({ state }));

  assert.equal(nextToGoBox(boxes, -1), 1);
  assert.equal(nextToGoBox(boxes, 1), 3);
  assert.equal(nextToGoBox(boxes, 3), 1, 'going round');
  assert.equal(nextToGoBox(boxes.map(() => ({ state: 'good' })), 0), -1);
});

test('the scroll-spy: the current box is the lowest item at or above the reading line; at the end, the lowest in view', () => {
  assert.equal(spyIndex([], 300), -1);
  assert.equal(spyIndex([100, 250, 600, 900], 300), 1);
  assert.equal(spyIndex([-400, -100, 320, 900], 300), 1, 'scrolled past: the one still above the line');
  assert.equal(spyIndex([400, 600], 300), 0, 'nothing above the line yet: the first');
  assert.equal(spyIndex([null, 400, null], 300), 1, 'a box whose item is not drawn is skipped');
  assert.equal(spyIndex([100, 250, 600, 700], 300, { atEnd: true, bottom: 760 }), 3, 'scrolled to the end: the last ones become current');
  assert.equal(spyIndex([null, null], 300), -1);
});

test('old links land on the right thing: a finding, a drafted reply, a gone one, a review, a thread\'s reply to go', () => {
  const boxes = [
    { key: 'rd:11', thread: 't:1', state: 'good' },
    { key: 'rd:12', thread: 't:1', state: 'todo' },
    { key: 't:2', thread: 't:2', state: 'new' },
    { key: 'rd:13', thread: 't:gone-13', state: 'todo' },
    { key: 'rd:14', thread: 't:review-9', state: 'todo' },
    { key: 'l:21', thread: 'l:21', state: 'todo' },
  ];
  const threads = ['t:1', 't:2', 't:gone-13', 't:review-9', 'l:21', 't:5', 'l:30'];
  const at = (key) => walkTarget(key, { boxes, threads });

  assert.deepEqual(at('l:21'), { box: 5, thread: 'l:21' }, 'a finding (?tab=findings, `l:`)');
  assert.deepEqual(at('rd:11'), { box: 0, thread: 't:1' });
  assert.deepEqual(at('u:13'), { box: 3, thread: 't:gone-13' }, 'a gone draft\'s old `u:` key');
  assert.deepEqual(at('t:1'), { box: 1, thread: 't:1' }, 'a thread lands on its reply still to go');
  assert.deepEqual(at('t:2'), { box: 2, thread: 't:2' });
  assert.deepEqual(at('t:5'), { box: -1, thread: 't:5' }, 'a quiet thread: no box, its card');
  assert.deepEqual(at('l:30'), { box: -1, thread: 'l:30' }, 'a skipped finding with no box of its own');
  for (const key of ['r:9', 'review-9', 't:review-9']) {
    assert.deepEqual(at(key), { box: 4, thread: 't:review-9' }, key);
  }
  assert.equal(at('t:404'), null, 'not in the walk: the view falls back, and says so');
  assert.equal(at('u:e:1'), null, 'an update row is Overview\'s');
  assert.equal(at(''), null);
  // The view: ?tab=findings and ?tab=replies, `tab:` keys and a kept tab all reach the Conversation tab.
  const pr = read('../components/WorkspacePr.vue');

  assert.match(pr, /if \(name === 'findings' \|\| name === 'replies'\) \{/);
  assert.match(pr, /function landWalk\(key: string, said = '', tries = 0, missed: \(\(\) => void\) \| null = null\) \{/);
  assert.match(read('../components/WorkspaceRail.vue'), /delete query\.focus;\n\s+delete query\.tab;/, 'taken off the address once read');
});

test('a `tab` in a link: the pull request view on that tab, an old Findings or Replies tab on the walk\'s first to go', async() => {
  const { linkOf } = await import('../workspace-link.mjs');

  assert.deepEqual(linkOf({ tab: 'findings' }), { modal: 'pr', prFocus: 'tab:findings' });
  assert.deepEqual(linkOf({ tab: 'replies' }), { modal: 'pr', prFocus: 'tab:replies' });
  assert.deepEqual(linkOf({ open: 'pr', tab: 'conversation' }), { modal: 'pr', prFocus: 'tab:conversation' });
  assert.deepEqual(linkOf({ open: 'pr', tab: 'findings', focus: 'l:12' }), { modal: 'pr', prFocus: 'l:12' }, 'a focus says more than a tab');
  assert.equal(linkOf({ tab: 'nope' }), null);
  assert.deepEqual(linkOf({ open: 'review', tab: 'files' }), { modal: 'review', prFocus: '' });
});

test('a folded thread\'s one line: what it was about, where, who spoke last, why it is folded', () => {
  const line = quietLine({
    ...card(1, [msg(1, 'dev', '2026-11-01T00:00:00Z', { body: '**Use** the `token` ![x](y.png)' }), msg(2, 'me', '2026-11-02T00:00:00Z', { body: 'Done' })]),
    walk: { key: 't:1', why: 'spoke-last' },
  });

  assert.deepEqual(line, {
    title: 'Use the token', place: 'a.vue:1', words: 'me: Done', badge: 'you spoke last', tone: 'muted', at: '2026-11-02T00:00:00Z',
  });
  assert.equal(quietLine({ where: 'discussion', thread: [msg(3, 'rev', '', { body: '' })] }).title, 'A comment');
  assert.equal(quietLine({ review: { id: 1 }, thread: [msg(4, 'rev', '')], walk: { why: 'settled' } }).place, 'Review');
  assert.equal(quietLine({ review: { id: 1 }, thread: [msg(4, 'rev', '')], walk: { why: 'settled' } }).badge, '');
});

test('the strip\'s states: a glyph and a word as well as a color, on the canonical status palette', () => {
  assert.deepEqual(STRIP_STATES.todo, { glyph: '○', word: 'to go', tone: 'attention' });
  assert.deepEqual(STRIP_STATES.good, { glyph: '✓', word: 'marked good', tone: 'done' });
  assert.deepEqual(STRIP_STATES.new, { glyph: '●', word: 'new comments', tone: 'info' });
  assert.deepEqual(STRIP_STATES.skipped, { glyph: '–', word: 'skipped', tone: 'idle' });
  assert.equal(stripState('whatever'), STRIP_STATES.todo, 'an unknown state never hides something that needs you');
  assert.equal(boxName({
    kind: 'finding', state: 'todo', name: 'a.vue:12', asking: true,
  }, 1, 9, 1), 'Finding 2 of 9, to go, on a.vue:12, the agent asks you something, current');
  assert.equal(boxName({ kind: 'reply', state: 'good', fresh: true }, 0, 3), 'Reply 1 of 3, marked good, new comments in its thread');
  assert.equal(stripPosition([{ kind: 'finding', state: 'todo' }], 0), '1 of 1 · finding · to go');
  assert.equal(stripPosition([{ kind: 'thread', state: 'new' }, {}], 0), '1 of 2 · thread · new comments');
  assert.equal(stripPosition([{}, {}], -1), '2 items');
  // The condensed bar draws no words (the person, 2026-12-05): where the current one is is its name for a screen reader.
  const twenty = Array.from({ length: 20 }, () => ({ kind: 'thread', state: 'new' }));

  assert.equal(stripBarName(twenty, 9, '4 of 6 marked good · 2 new'), 'Item 10 of 20, thread, new comments. 4 of 6 marked good · 2 new. Show all 20');
  assert.equal(stripBarName(twenty, -1), '20 items. Show all 20');
});

test('UiAttentionStrip: every box in sight, wrapping, 44 on a phone; condensed for the sticky bar; catalogued and exported', () => {
  const strip = read('../ui/base/UiAttentionStrip.vue');

  assert.match(strip, /grid-template-columns: repeat\(auto-fill, minmax\(44px, 1fr\)\);/, 'wraps, never scrolls sideways');
  assert.match(strip, /@media \(max-width: 760px\) \{[\s\S]{0,200}--ui-strip-box: 44px;/, '44 targets on a phone');
  assert.match(strip, /&--current \{\n\s+outline: {8}2px solid var\(--body-text\);/, 'the current box ringed');
  assert.match(strip, /min-width: {13}0;\n\s+padding: {15}3px;\n\s+\}/, 'room for the ring, so a clipping parent never cuts it');
  for (const tone of ['attention', 'done', 'info', 'idle', 'waiting']) {
    assert.match(strip, new RegExp(`--ui-strip-tone: var\\(--status-${ tone }\\);`), tone);
  }
  assert.match(strip, /:aria-current="i === current \? 'true' : null"/);
  assert.match(strip, /:tabindex="i === focusAt \? 0 : -1"/, 'one tab stop, arrows inside');
  assert.match(strip, /class="ui-strip__bar"\n\s+:aria-expanded="open \? 'true' : 'false'"/, 'the condensed bar opens the whole grid');
  assert.match(strip, /'ui-strip__seg--current': i === current/);
  assert.match(strip, /:aria-label="barName"/);
  assert.doesNotMatch(strip, /ui-strip__where|stripPosition/, 'no "10 of 20" beside the bar: the bar fills the row');
  assert.match(strip, /&__bar \{\n\s+flex: {10}1 1 0;/);
  assert.doesNotMatch(strip, /overflow-x:\s*(auto|scroll)/);
  const catalog = JSON.parse(read('../ui/catalog.json'));

  assert.deepEqual(catalog.base.UiAttentionStrip.props, ['items', 'current', 'summary', 'summaryParts', 'condensed', 'label', 'view']);
  assert.match(read('../ui/base/index.ts'), /export \{ default as UiAttentionStrip \} from '\.\/UiAttentionStrip\.vue';/);
});

test('the walk drawn: staged items dashed in their state\'s color inside their thread, threaded replies, a "New since your review" rule', () => {
  const card = read('../components/pr/ThreadCard.vue');
  const section = read('../components/review/FindingsSection.vue');

  assert.match(card, /return \{ label: `\$\{ what \} · staged · \$\{ state === 'good' \? 'marked good' : state === 'skipped' \? 'skipped' : 'to go' \}`/);
  assert.match(card, /:border-style="stagedEdge\(t\) \? 'dashed' : 'solid'"\n\s+:edge-tone="stagedEdge\(t\)"/);
  assert.match(card, /<Divider\n\s+v-if="k === firstNew"\n\s+label="New since your review"/);
  assert.match(card, /:rule="threaded && k > 0 \? 'left' : ''"/);
  assert.match(card, /:tone="threaded \? 'accent' : 'attention'"\n\s+data-testid="dev-new-pill"/);
  // The section: the strip over the threads, the staged review under its heading, the quiet threads folded after.
  assert.match(section, /<UiAttentionStrip\n\s+v-if="stripShown"/);
  assert.match(section, /return this\.walk && this\.boxes\.length > 0 && !this\.yoursLoading;/);
  assert.match(section, /data-testid="walk-staged-review"[\s\S]{0,200}Your review[\s\S]{0,200}staged, not on GitHub yet/);
  assert.ok(section.indexOf('data-testid="walk-quiet"') > section.indexOf('data-testid="findings-skipped"'), 'the quiet threads after the ones that need you');
  assert.match(section, /\{\{ quietSummary \}\} · \{\{ quietOpen \? 'Hide' : 'Show' \}\}/);
  assert.match(read('../ui/layout/Divider.vue'), /role="separator"\n\s+:aria-label="label"/);
});
