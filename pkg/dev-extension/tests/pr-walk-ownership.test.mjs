/**
 * The Conversation walk's ownership and its pass over the person's threads (the person, 2026-12-11: "It's difficult to
 * quickly see which are my comments vs Phil's, and which of my comments received responses or were addressed since my
 * last review"; /workspace/designs/review-walk-ownership.md): whose thread each card is, what happened to it since the
 * person's last review, the three views (Needs you, Yours, All), the boxes and counts of each, where a link lands, and
 * the folded rows' words. review/walk.mjs is pure, so it runs here; the components are held to it by their source.
 *
 * `node --test pkg/dev-extension/tests/pr-walk-ownership.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  threadOwner, sinceOf, quietWhy, walkThreads, walkMode, walkBoxes, yoursBoxes, walkCounts, yoursCounts, yoursHeadline, walkSwitch, landMode,
  foldedSummary, quietLine, headBadges, reviewDay, reviewCardOf, says, WALK_MODES,
} from '../components/review/walk.mjs';
import { prStatusLine } from '../components/pr/pr-view.mjs';
import { STRIP_STATES, boxName, stripBarName } from '../ui/attention-strip.mjs';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const SINCE = '2026-12-01T12:00:00Z';
const BEFORE = '2026-11-30T10:00:00Z';
const AFTER = '2026-12-02T10:00:00Z';
const LATER = '2026-12-03T10:00:00Z';
const msg = (id, who, at, extra = {}) => ({
  id, who, at, body: `${ who } said ${ id }`, isNew: false, pending: false, ...extra,
});
const card = (id, thread, extra = {}) => ({
  id, where: `a.vue:${ id }`, path: 'a.vue', thread, drafts: [], ...extra,
});
const ctx = (extra = {}) => ({
  viewer: 'me', since: SINCE, states: {}, sinceFiles: new Set(['a.vue']), ...extra,
});

// ── Whose thread ───────────────────────────────────────────────────────────────────────────────────────────────────

test('threadOwner: the first posted message says whose thread it is; yours case-insensitively, a bot\'s, the author\'s, a reviewer\'s', () => {
  assert.deepEqual(threadOwner(card(1, [msg(1, 'Me', BEFORE), msg(2, 'phil', AFTER)]), { viewer: 'me' }), { owner: 'me', login: 'Me' });
  assert.deepEqual(threadOwner(card(2, [msg(3, 'phil', BEFORE), msg(4, 'me', AFTER)]), { viewer: 'me' }), { owner: 'reviewer', login: 'phil' });
  assert.deepEqual(threadOwner(card(3, [msg(5, 'dev', BEFORE, { author: true })]), { viewer: 'me' }), { owner: 'author', login: 'dev' });
  assert.deepEqual(threadOwner(card(4, [msg(6, 'ci[bot]', BEFORE)]), { viewer: 'me' }), { owner: 'bot', login: 'ci[bot]' });
  // A pending message of the person's ahead of the first posted one does not make it theirs.
  assert.equal(threadOwner(card(5, [msg(7, 'me', BEFORE, { pending: true }), msg(8, 'phil', AFTER)]), { viewer: 'me' }).owner, 'reviewer');
  // With nothing posted, the first message; with no messages, the card's own `who`.
  assert.equal(threadOwner(card(6, [msg(9, 'me', BEFORE, { pending: true })]), { viewer: 'me' }).owner, 'me');
  assert.equal(threadOwner({ id: 7, who: 'phil', thread: [] }, { viewer: 'me' }).owner, 'reviewer');
  // No login known: nobody's thread is "yours".
  assert.equal(threadOwner(card(8, [msg(10, 'me', BEFORE)]), { viewer: '' }).owner, 'reviewer');
  // A staged finding is the person's; a review's card is its author's, by its words or, with none, by the card.
  assert.deepEqual(threadOwner({ id: 9, local: true, thread: [msg(11, 'agent', BEFORE)] }, { viewer: 'me' }), { owner: 'me', login: '' });
  const byAuthor = reviewCardOf({ review: { id: 5, author: 'dev', byAuthor: true, body: 'Fixed it all' } });

  assert.equal(threadOwner(byAuthor, { viewer: 'me' }).owner, 'author');
  const draftsOnly = reviewCardOf({ review: { id: 6, author: 'dev', byAuthor: true, body: '' } }, { rail: { drafts: [{ id: 1 }] } });

  assert.equal(threadOwner(draftsOnly, { viewer: 'me' }).owner, 'author', 'a review with no words is still its author\'s');
});

// ── What happened since the review (§2.2) ─────────────────────────────────────────────────────────────────────────

test('replied: somebody else, not a bot, after both your review and your own last word; who, once each, in order', () => {
  const c = card(1, [msg(1, 'me', BEFORE), msg(2, 'dev', AFTER), msg(3, 'phil', LATER), msg(4, 'dev', LATER)]);
  const s = sinceOf(c, ctx());

  assert.deepEqual(s.all, ['replied']);
  assert.equal(s.lead, 'replied');
  assert.deepEqual(s.by, ['dev', 'phil']);
  assert.equal(s.mine, true);
  // Your own reply after theirs: you have answered it, so it is not new to you.
  const answered = sinceOf(card(2, [msg(5, 'me', BEFORE), msg(6, 'dev', AFTER), msg(7, 'me', LATER)]), ctx());

  assert.deepEqual(answered.all, []);
  assert.equal(answered.lead, 'untouched');
  // A reply before your review is old news.
  assert.deepEqual(sinceOf(card(3, [msg(8, 'me', BEFORE), msg(9, 'dev', '2026-11-30T11:00:00Z')]), ctx()).all, []);
  // A bot's reply is not a reply.
  assert.deepEqual(sinceOf(card(4, [msg(10, 'me', BEFORE), msg(11, 'ci[bot]', AFTER)]), ctx()).all, []);
  // A pending message is nobody's reply yet.
  assert.deepEqual(sinceOf(card(5, [msg(12, 'me', BEFORE), msg(13, 'dev', AFTER, { pending: true })]), ctx()).all, []);
  // Not your thread: somebody answering somebody else is not a reply to you.
  const theirs = sinceOf(card(6, [msg(14, 'phil', BEFORE), msg(15, 'dev', AFTER)]), ctx());

  assert.deepEqual(theirs.all, []);
  assert.equal(theirs.lead, '', 'not yours: no lead at all');
  assert.equal(theirs.mine, false);
  // Three or more say how many.
  const many = sinceOf(card(7, [msg(16, 'me', BEFORE), msg(17, 'dev', AFTER), msg(18, 'phil', AFTER), msg(19, 'rev', AFTER)]), ctx());

  assert.deepEqual(many.by, ['dev', 'phil', 'rev']);
});

test('mentioned: a comment under the pull request or a review\'s words, not yours, after your review, @you and not @you-something', () => {
  const comment = (id, who, at, body, extra = {}) => card(id, [msg(id, who, at, { body })], { where: 'discussion', path: '', ...extra });

  assert.deepEqual(sinceOf(comment(1, 'dev', AFTER, 'Thanks @me, fixed'), ctx()).all, ['mentioned']);
  assert.equal(sinceOf(comment(2, 'dev', AFTER, '@ME fixed'), ctx()).mentionedBy, 'dev', 'case-insensitive, and who');
  assert.deepEqual(sinceOf(comment(3, 'dev', AFTER, 'cc @me-too, fixed'), ctx()).all, [], '@me-too is somebody else');
  assert.deepEqual(sinceOf(comment(4, 'dev', AFTER, 'mail x@me.example'), ctx()).all, [], 'an address is not a mention');
  assert.deepEqual(sinceOf(comment(5, 'dev', BEFORE, '@me fixed'), ctx()).all, [], 'before your review');
  assert.deepEqual(sinceOf(comment(6, 'ci[bot]', AFTER, '@me build passed'), ctx()).all, [], 'a bot\'s mention');
  assert.deepEqual(sinceOf(comment(7, 'dev', AFTER, '@phil fixed'), ctx()).all, [], 'somebody else mentioned');
  assert.deepEqual(sinceOf(card(8, [msg(8, 'dev', AFTER, { body: '@me fixed' })]), ctx()).all, [], 'a thread on a line has replies in place');
  // A review's own words count the same way: the author answering in a review summary.
  const review = reviewCardOf({ review: { id: 9, author: 'dev', body: '@me addressed everything', submittedAt: AFTER } });

  assert.deepEqual(sinceOf(review, ctx()).all, ['mentioned']);
  // Your own comment that names you is not a mention of you.
  assert.deepEqual(sinceOf(comment(10, 'me', AFTER, '@me note to self'), ctx()).all, []);
});

test('changed: yours, outdated, and its file changed in the commits since; never while those files are unknown', () => {
  const c = card(1, [msg(1, 'me', BEFORE)], { path: './a.vue' });
  const outdated = { 1: { outdated: true, resolved: false } };

  assert.deepEqual(sinceOf(c, ctx({ states: outdated })).all, ['changed']);
  assert.deepEqual(sinceOf(c, ctx({ states: outdated, sinceFiles: new Set(['b.vue']) })).all, [], 'outdated, but its file did not change since');
  assert.deepEqual(sinceOf(c, ctx({ states: outdated, sinceFiles: null })).all, [], 'the files are not read yet');
  assert.deepEqual(sinceOf(c, ctx({ states: outdated, sinceFiles: new Set() })).all, [], 'no commits since');
  assert.deepEqual(sinceOf(c, ctx({ states: { 1: { outdated: false } } })).all, [], 'its file changed, but not its lines');
  assert.deepEqual(sinceOf(card(2, [msg(2, 'phil', BEFORE)]), ctx({ states: { 2: { outdated: true } } })).all, [], 'not yours');
  assert.deepEqual(sinceOf(card(3, [msg(3, 'me', BEFORE)], { path: '' }), ctx({ states: { 3: { outdated: true } } })).all, [], 'on no file');
});

test('resolved: yours, resolved by somebody else, and placed after your review by a message or its file; else not new', () => {
  const resolvedBy = (who) => ({ 1: { resolved: true, outdated: false, resolvedBy: who } });
  const replied = card(1, [msg(1, 'me', BEFORE), msg(2, 'dev', AFTER)]);
  const quiet = card(1, [msg(1, 'me', BEFORE)]);

  // A message after your review places it: replied, and resolved.
  const both = sinceOf(replied, ctx({ states: resolvedBy('dev'), sinceFiles: new Set() }));

  assert.deepEqual(both.all, ['replied', 'resolved']);
  assert.equal(both.lead, 'replied');
  assert.equal(both.resolvedBy, 'dev');
  assert.equal(both.resolvedWhy, 'message');
  // No message since, but its file changed in the commits since.
  const file = sinceOf(quiet, ctx({ states: resolvedBy('dev') }));

  assert.deepEqual(file.all, ['resolved']);
  assert.equal(file.resolvedWhy, 'file');
  // Neither: GitHub keeps no time for a resolution, so it is not called new.
  const unplaced = sinceOf(quiet, ctx({ states: resolvedBy('dev'), sinceFiles: new Set(['b.vue']) }));

  assert.deepEqual(unplaced.all, []);
  assert.equal(unplaced.resolvedBy, '', 'no claim about it at all');
  assert.equal(unplaced.lead, 'untouched');
  assert.deepEqual(sinceOf(quiet, ctx({ states: resolvedBy('dev'), sinceFiles: null })).all, [], 'the files not read yet place nothing');
  // Resolved by you: you know.
  assert.deepEqual(sinceOf(quiet, ctx({ states: resolvedBy('ME') })).all, []);
  // Nobody known resolved it (a dev-api older than `resolvedBy`): not claimed.
  assert.deepEqual(sinceOf(quiet, ctx({ states: { 1: { resolved: true } } })).all, []);
  // Not resolved, or not yours.
  assert.deepEqual(sinceOf(quiet, ctx({ states: { 1: { resolved: false, resolvedBy: 'dev' } } })).all, []);
  assert.deepEqual(sinceOf(card(1, [msg(1, 'phil', BEFORE), msg(2, 'dev', AFTER)]), ctx({ states: resolvedBy('dev') })).all, []);
});

test('nothing is new without a review of yours or your login, and nothing for a staged finding or a gone draft', () => {
  const c = card(1, [msg(1, 'me', BEFORE), msg(2, 'dev', AFTER)]);
  const none = (s) => assert.deepEqual([s.all, s.lead, s.by], [[], '', []]);

  none(sinceOf(c, ctx({ since: '' })));
  none(sinceOf(c, ctx({ viewer: '' })));
  none(sinceOf({ ...c, local: true }, ctx()));
  none(sinceOf({ ...c, gone: true }, ctx()));
  assert.equal(sinceOf(c, ctx({ since: '' })).mine, true, 'still yours before any review');
  assert.equal(sinceOf({ ...c, local: true }, ctx()).mine, false, 'a finding is no thread yet');
});

// ── The walk's parts and the three views ──────────────────────────────────────────────────────────────────────────

/** A pull request's conversation: yours answered, yours outdated, Phil's answered, the author's comment, a bot's. */
function conversation({ since = SINCE, viewer = 'me', sinceFiles = new Set(['a.vue']) } = {}) {
  const t1 = card(1, [msg(1, 'me', BEFORE), msg(2, 'dev', AFTER, { author: true })]);
  const t2 = card(2, [msg(3, 'me', BEFORE)]);
  const t3 = card(3, [msg(4, 'phil', BEFORE), msg(5, 'dev', AFTER, { author: true })]);
  const t4 = card(4, [msg(6, 'me', BEFORE), msg(7, 'dev', '2026-11-30T11:00:00Z'), msg(8, 'me', '2026-11-30T12:00:00Z')], { path: 'c.vue' });
  const t5 = card(5, [msg(9, 'dev', AFTER, { author: true, body: 'Thanks @me' })], { where: 'discussion', path: '' });
  const t6 = card(6, [msg(10, 'ci[bot]', BEFORE)], { where: 'discussion', path: '' });
  const t7 = card(7, [msg(11, 'me', BEFORE)], { drafts: [{ id: 70, status: 'pending' }] });
  const items = [t1, t2, t3, t4, t5, t6, t7].map((t) => ({ kind: 'thread', key: `t:${ t.id }`, thread: t }));

  return walkThreads({
    items, viewer, since, sinceFiles, states: { 2: { outdated: true, resolved: false }, 4: { resolved: true, resolvedBy: 'dev' } },
  });
}

test('walkThreads: `all` is every card once, in the order said, the same objects as `attention` and `quiet`, which are as before', () => {
  const { attention, quiet, all } = conversation();

  assert.deepEqual(all.map((c) => c.walk.key), ['t:1', 't:2', 't:3', 't:4', 't:5', 't:6', 't:7']);
  assert.deepEqual(attention.map((c) => [c.walk.key, c.walk.reason]), [['t:1', 'new'], ['t:3', 'new'], ['t:5', 'new'], ['t:7', 'staged']]);
  assert.deepEqual(quiet.map((c) => [c.walk.key, c.walk.why]), [['t:2', 'no-reply'], ['t:4', 'resolved'], ['t:6', 'bot']]);
  for (const c of [...attention, ...quiet]) {
    assert.ok(all.includes(c), `${ c.walk.key } is the same object in all`);
  }
  assert.equal(all.length, attention.length + quiet.length);
  // What each card carries.
  const by = Object.fromEntries(all.map((c) => [c.walk.key, c.walk]));

  assert.deepEqual([by['t:1'].owner, by['t:1'].mine, by['t:1'].sinceLead, by['t:1'].yours, by['t:1'].repliedBy], ['me', true, 'replied', true, ['dev']]);
  assert.deepEqual([by['t:2'].sinceAll, by['t:2'].addressed, by['t:2'].yours], [['changed'], true, true]);
  assert.deepEqual([by['t:3'].owner, by['t:3'].ownerLogin, by['t:3'].mine, by['t:3'].yours], ['reviewer', 'phil', false, false]);
  assert.deepEqual([by['t:4'].sinceAll, by['t:4'].yours, by['t:4'].fold], [[], false, 'resolved'], 'resolved with nothing to place it since');
  assert.deepEqual([by['t:5'].owner, by['t:5'].sinceLead, by['t:5'].yours, by['t:5'].mentionedBy], ['author', 'mentioned', true, 'dev']);
  assert.deepEqual([by['t:6'].owner, by['t:6'].yours], ['bot', false]);
  assert.deepEqual([by['t:7'].mine, by['t:7'].sinceLead, by['t:7'].yours, by['t:7'].why, by['t:7'].fold], [true, 'untouched', false, '', 'no-reply']);
  // The attention set is what it was without the new inputs.
  const plain = walkThreads({ items: all.map((c) => ({ kind: 'thread', thread: { ...c, walk: undefined } })), viewer: 'me', since: SINCE });

  assert.deepEqual(plain.attention.map((c) => c.walk.key), attention.map((c) => c.walk.key));
  assert.deepEqual(plain.quiet.map((c) => c.walk.key), quiet.map((c) => c.walk.key));
});

test('walkMode: Needs you as it was, Yours the pass with the rest of yours folded, All every thread whole', () => {
  const parts = conversation();
  const gone = [{ id: 'gone-1', gone: true, walk: { key: 't:gone-1' } }];
  const findings = [{ id: 21, local: true }];
  const keys = (list) => list.map((c) => c.walk?.key || `l:${ c.id }`);
  const needs = walkMode('needs', { ...parts, gone, findings });

  assert.deepEqual(keys(needs.items), ['t:1', 't:3', 't:5', 't:7', 't:gone-1', 'l:21']);
  assert.deepEqual(keys(needs.folded), ['t:2', 't:4', 't:6']);
  const yours = walkMode('yours', { ...parts, gone, findings });

  assert.deepEqual(keys(yours.items), ['t:1', 't:2', 't:5'], 'yours with something new, in the order said; a mention of you is yours');
  assert.deepEqual(keys(yours.folded), ['t:4', 't:7'], 'the rest of yours: nothing new in them');
  const all = walkMode('all', { ...parts, gone, findings });

  assert.deepEqual(keys(all.items), ['t:1', 't:2', 't:3', 't:4', 't:5', 't:6', 't:7', 't:gone-1', 'l:21']);
  assert.deepEqual(all.folded, []);
  // Before any review of yours: every thread you are in, whole, nothing folded.
  const first = walkMode('yours', { ...conversation({ since: '' }), since: false });

  assert.deepEqual(keys(first.items), ['t:1', 't:2', 't:4', 't:7']);
  assert.deepEqual(first.folded, []);
  // An unknown view is Needs you.
  assert.deepEqual(keys(walkMode('nope', parts).items), ['t:1', 't:3', 't:5', 't:7']);
  assert.deepEqual(WALK_MODES, ['needs', 'yours', 'all']);
});

test('the boxes: Needs you\'s and All\'s are the same, `own` on a thread or reply box you are in; Yours one per thread, its lead, `own` only on yours', () => {
  const parts = conversation();
  const needs = walkBoxes(walkMode('needs', parts).items);
  const all = walkBoxes(walkMode('all', parts).items);

  assert.deepEqual(all, needs, 'a folded thread has no reason, so no box: the strip is the same in All');
  assert.deepEqual(needs.map((b) => [b.key, b.state, b.own]), [['t:1', 'new', true], ['t:3', 'new', false], ['t:5', 'new', false], ['rd:70', 'todo', true]]);
  // A finding is never underlined: it is no thread yet.
  const withFinding = walkBoxes([...walkMode('needs', parts).items, { id: 21, local: true, status: 'pending', walk: { mine: true } }]);

  assert.equal(withFinding.at(-1).own, false);
  // Nor one landing in a thread of yours: the underline is for threads, and the finding is no thread yet.
  const inYours = walkBoxes([...walkMode('needs', parts).items, { id: 22, local: true, status: 'pending', walk: { key: 't:1' } }]);

  assert.deepEqual([inYours[0].own, inYours.at(-1).thread, inYours.at(-1).own], [true, 't:1', false]);
  const yours = yoursBoxes(walkMode('yours', parts).items);

  assert.deepEqual(yours.map((b) => [b.key, b.thread, b.kind, b.state, b.own, b.label]), [
    ['t:1', 't:1', 'thread', 'replied', true, 1],
    ['t:2', 't:2', 'thread', 'changed', true, 2],
    ['t:5', 't:5', 'thread', 'mentioned', false, 3],
  ]);
  assert.equal(yours[1].name, 'a.vue:2');
  assert.equal(yours[2].name, 'the conversation');
  // A mention is somebody else's comment: no underline, and its name does not call it your thread (the design review, round 2).
  assert.equal(boxName(yours[2], 2, 3), 'Thread 3 of 3, mentions you, on the conversation');
  assert.match(boxName(yours[0], 0, 3), /, your thread,/);
});

test('the counts: Needs you\'s line names the new threads you are in, its parts the same line; Yours\'s add up', () => {
  const parts = conversation();
  const items = walkMode('needs', parts).items;
  const counts = walkCounts(walkBoxes(items), items);

  assert.equal(counts.yours, 1, 't:1 is the one new thread of yours');
  assert.equal(counts.summary, '0 of 1 marked good · 3 new (1 yours)');
  assert.deepEqual(counts.summaryParts, [{ text: '0 of 1 marked good · 3 new (' }, { text: '1 yours', own: true }, { text: ')' }]);
  assert.equal(counts.summaryParts.map((p) => p.text).join(''), counts.summary);
  // None of yours: no part about it, and the line is as it was.
  const theirs = walkCounts([], [{ id: 3, newCount: 2, walk: { key: 't:3', reason: 'new', mine: false } }]);

  assert.equal(theirs.summary, '1 new');
  assert.deepEqual(theirs.summaryParts, [{ text: '1 new' }]);
  const skipped = walkCounts([{ kind: 'finding', state: 'skipped', thread: 'l:1' }], [
    { id: 1, newCount: 1, walk: { key: 't:1', reason: 'new', mine: true } },
    { id: 2, newCount: 1, walk: { key: 't:2', reason: 'new', mine: false } },
  ]);

  assert.equal(skipped.summary, '2 new (1 yours) · 1 skipped');
  assert.equal(skipped.summaryParts.map((p) => p.text).join(''), skipped.summary);
  assert.deepEqual(walkCounts([], []).summaryParts, [{ text: 'Nothing here needs you' }]);
  // Yours: each thread once, by its lead, so they add up to the boxes.
  const y = yoursCounts(walkMode('yours', parts).items);

  assert.deepEqual([y.replied, y.mentioned, y.changed, y.resolved, y.count], [1, 1, 1, 0, 3]);
  assert.equal(y.replied + y.mentioned + y.changed + y.resolved, y.count);
  assert.equal(y.summary, '1 replied · 1 mentions you · 1 code changed');
  assert.equal(y.summaryParts.map((p) => p.text).join(''), y.summary);
  const lead = (key, sinceLead) => ({ walk: { key, yours: true, sinceLead } });
  const two = yoursCounts([lead('t:1', 'replied'), lead('t:2', 'replied'), lead('t:3', 'mentioned'), lead('t:4', 'mentioned'), lead('t:5', 'resolved'), { walk: { yours: false, sinceLead: 'untouched' } }]);

  assert.equal(two.summary, '2 replied · 2 mention you · 1 resolved');
  assert.equal(two.count, 5);
  assert.deepEqual(yoursCounts([]).summaryParts, []);
});

test('the header\'s account of Yours: your threads by what happened in them, and who mentioned you apart from them', () => {
  const h = yoursHeadline(conversation().all);

  // t:1, t:2, t:4 and t:7 are yours; t:1 replied and t:2's code changed; t:5 is dev's comment mentioning you.
  assert.deepEqual(h, {
    mine: 4, count: 2, summary: '1 replied, 1 code changed', mentionedBy: ['dev'],
  });
  const lead = (sinceLead, extra = {}) => ({
    walk: {
      mine: true, yours: true, sinceLead, ...extra,
    },
  });
  const by = (who) => lead('mentioned', { mine: false, mentionedBy: who });

  assert.deepEqual(yoursHeadline([lead('replied'), lead('replied'), lead('resolved'), lead('changed'), lead('untouched', { yours: false })]), {
    mine: 5, count: 4, summary: '2 replied, 1 code changed, 1 resolved', mentionedBy: [],
  });
  assert.deepEqual(yoursHeadline([by('Alpha'), by('alpha'), by('beta'), lead('replied'), by('gamma')]).mentionedBy, ['Alpha', 'beta', 'gamma'], 'each once, as first written');
  assert.deepEqual(yoursHeadline([by('alpha')]), {
    mine: 0, count: 0, summary: '', mentionedBy: ['alpha'],
  }, 'no threads of yours');
  // A mention not in the pass (nothing since the review) names nobody.
  assert.deepEqual(yoursHeadline([{ walk: { yours: false, sinceLead: '', mentionedBy: 'alpha' } }]).mentionedBy, []);
  assert.deepEqual(yoursHeadline([]), {
    mine: 0, count: 0, summary: '', mentionedBy: [],
  });
});

test('the switch: Needs you, Yours and All with their counts; no Yours without your login or on your own pull request', () => {
  const options = walkSwitch({
    counts: { count: 6 }, yoursCount: 4, threads: 14, viewer: 'me',
  });

  assert.deepEqual(options.map((o) => [o.id, o.label, o.count]), [['needs', 'Needs you', 6], ['yours', 'Yours', 4], ['all', 'All', 14]]);
  assert.equal(options[1].title, 'Your threads with something new since your review');
  assert.equal(walkSwitch({ counts: { count: 6 }, yoursCount: null, viewer: 'me' })[1].count, null, 'still reading: no count');
  // The section counts Yours only once it is read and after a first review: before one it lists every thread of the
  // person's with nothing new, and a 0 over a list of them would say the opposite.
  assert.match(read('../components/review/FindingsSection.vue'), /yoursCount: this\.since && this\.yoursReady \? this\.yoursSaid\.count : null,/);
  assert.deepEqual(walkSwitch({ viewer: '' }).map((o) => o.id), ['needs', 'all'], 'no login: absent, not disabled');
  assert.deepEqual(walkSwitch({ viewer: 'me', own: true }).map((o) => o.id), ['needs', 'all'], 'your own pull request');
});

test('landMode: the view on show when it holds the key, else Needs you, else All; never nowhere', () => {
  const lists = {
    needs: { boxes: [{ key: 'l:21', thread: 'l:21', state: 'todo' }, { key: 't:3', thread: 't:3', state: 'new' }], threads: ['l:21', 't:1', 't:3', 't:2'] },
    yours: { boxes: [{ key: 't:1', thread: 't:1', state: 'replied' }], threads: ['t:1', 't:2'] },
    all:   { boxes: [{ key: 'l:21', thread: 'l:21', state: 'todo' }], threads: ['l:21', 't:1', 't:2', 't:3', 't:9'] },
  };

  assert.equal(landMode('t:1', 'yours', lists), 'yours');
  assert.equal(landMode('t:2', 'yours', lists), 'yours', 'a folded thread of yours opens where you are');
  assert.equal(landMode('l:21', 'yours', lists), 'needs', 'the face\'s Review in Yours goes to the finding');
  assert.equal(landMode('t:3', 'all', lists), 'all');
  assert.equal(landMode('t:9', 'needs', lists), 'all', 'only All holds it');
  assert.equal(landMode('t:404', 'yours', lists), 'all', 'nobody holds it: All, which never fails for the view');
  assert.equal(landMode('t:3', 'yours', { needs: lists.needs }), 'needs', 'a view that is not offered holds nothing');
});

test('the folded rows say what is in them: no reply yet, you spoke last, answered, resolved; Yours says how many of yours', () => {
  const quiet = (id, thread, states = {}) => ({ ...card(id, thread), walk: { why: quietWhy(card(id, thread), { viewer: 'me', states }) } });
  const noReply = quiet(1, [msg(1, 'me', BEFORE)]);
  const spokeLast = quiet(2, [msg(2, 'dev', BEFORE), msg(3, 'me', BEFORE)]);
  const resolved = quiet(3, [msg(4, 'me', BEFORE), msg(5, 'dev', BEFORE)], { 3: { resolved: true } });
  const answered = quiet(4, [msg(6, 'me', BEFORE), msg(7, 'dev', BEFORE)]);
  const botOnly = quiet(5, [msg(8, 'me', BEFORE), msg(9, 'ci[bot]', BEFORE)]);
  const botLast = quiet(9, [msg(13, 'me', BEFORE), msg(14, 'dev', BEFORE), msg(15, 'ci[bot]', BEFORE)]);

  assert.deepEqual([noReply, spokeLast, resolved, answered, botOnly, botLast].map((c) => c.walk.why), ['no-reply', 'spoke-last', 'resolved', 'answered', 'no-reply', 'settled']);
  assert.equal(quietWhy(card(6, [msg(10, 'dev', BEFORE)]), { viewer: 'me' }), 'settled', 'somebody else\'s');
  assert.equal(quietWhy(card(7, [msg(11, 'me', BEFORE)]), { viewer: '' }), 'settled', 'no login: nothing is yours');
  assert.deepEqual([noReply, spokeLast, resolved, answered, botLast].map((c) => [quietLine(c).badge, quietLine(c).tone]), [
    ['no reply yet', 'muted'], ['you spoke last', 'muted'], ['resolved', 'done'], ['answered', 'muted'], ['', ''],
  ]);
  assert.equal(quietLine({ ...card(8, [msg(12, 'ci[bot]', BEFORE)]), walk: { why: 'bot' } }).badge, 'bot');
  // A thread Needs you draws whole may fold in Yours: its `fold` says why there.
  assert.equal(quietLine({ ...noReply, walk: { why: '', fold: 'no-reply' } }).badge, 'no reply yet');
  // "Answered" is said only where somebody did answer: never of a thread nobody else spoke in.
  assert.doesNotMatch(JSON.stringify([noReply, spokeLast, resolved].map((c) => quietLine(c))), /answered/);
  assert.equal(foldedSummary('needs', [noReply, spokeLast, resolved]), '3 threads that need nothing (no reply yet, you spoke last, resolved)');
  assert.equal(foldedSummary('needs', [answered, spokeLast]), '2 threads that need nothing (answered, you spoke last)');
  assert.equal(foldedSummary('needs', [botLast]), '1 thread that needs nothing (settled)');
  assert.equal(foldedSummary('yours', [noReply, spokeLast, resolved]), '3 of your threads have nothing new');
  assert.equal(foldedSummary('yours', [noReply]), '1 of your threads has nothing new');
  assert.equal(foldedSummary('yours', [noReply, spokeLast], { empty: true }), 'Your 2 threads');
  assert.equal(foldedSummary('yours', [noReply], { empty: true }), 'Your 1 thread');
  // The person is "You" on the folded lines as on the cards; everyone else by their login.
  assert.equal(quietLine(spokeLast, { viewer: 'Me' }).words, 'You: me said 3');
  assert.equal(quietLine(answered, { viewer: 'me' }).words, 'dev: dev said 7');
  assert.equal(quietLine(noReply, { viewer: 'me' }).words, 'You');
  assert.equal(quietLine(quiet(10, [msg(16, 'dev', BEFORE)]), { viewer: 'me' }).words, '@dev');
  assert.equal(quietLine(noReply).words, '@me', 'no login: nobody is "You"');
});

test('an empty review is no thread of yours: says nothing, so no Yours count, no folded row, and "Your review" where drawn', () => {
  // Words or media once the markup is gone; Workbench's review marker alone, an empty paragraph or nothing is silence.
  assert.equal(says({ body: '<!-- dev-review: r1 -->' }), false);
  assert.equal(says({ body: '' }), false);
  assert.equal(says({ body: '<p> </p>' }), false);
  assert.equal(says({ body: '<!-- review: a -> b -->' }), false, 'a comment is silence, whatever it holds');
  assert.equal(says({ body: '<video src="a.mp4"></video>' }), true);
  assert.equal(says({ body: '<!-- dev-review: r1 -->\nLooks right' }), true);
  assert.equal(says({ body: '![shot](https://example.test/a.png)' }), true);
  assert.equal(says({ body: '<img src="a.png">' }), true);
  assert.equal(says({ body: 'https://github.com/user-attachments/assets/0000' }), true);
  assert.equal(says({ body: '👍' }), true);
  assert.equal(says({ html: '<p>ok</p>' }), true, 'the rendered body when there is no source');
  const review = (who, body) => reviewCardOf({ review: { id: 40, author: who, body } });
  const empty = review('me', '<!-- dev-review: r1 -->');
  const theirs = review('phil', '<!-- dev-review: r2 -->');

  assert.equal(sinceOf(empty, ctx()).mine, false);
  assert.equal(quietWhy(empty, { viewer: 'me' }), 'settled', 'no "no reply yet" on what has nothing to reply to');
  assert.equal(threadOwner(empty, { viewer: 'me' }).owner, 'me', 'where it is drawn, still yours');
  const { all } = walkThreads({ items: [{ kind: 'review', review: { id: 40 }, threads: [] }], viewer: 'me', since: SINCE, reviewCards: new Map([[40, empty]]) });

  assert.equal(all.length, 1);
  assert.deepEqual(walkMode('yours', { all, since: true }), { items: [], folded: [] }, 'neither in the pass nor folded under it');
  assert.equal(yoursCounts(all).count, 0);
  assert.equal(quietLine(empty, { viewer: 'me' }).title, 'Your review');
  assert.equal(quietLine(empty, { viewer: 'me' }).words, 'You');
  assert.equal(quietLine(theirs, { viewer: 'me' }).title, 'phil\'s review');
  assert.equal(quietLine(review('', '<!-- dev-review: r3 -->')).title, 'A review');
  assert.equal(quietLine(card(41, [msg(17, 'me', BEFORE, { body: '' })])).title, 'A thread');
  // A review with words is a thread of yours as before.
  assert.equal(sinceOf(review('me', 'One question'), ctx()).mine, true);
});

test('the header\'s clause about your threads is Yours\'s: its numbers and words, a mention said apart, linked to it; none until Yours has them', () => {
  const base = {
    own: false, viewer: 'me', meta: { state: 'open', author: 'dev', reviewers: [] }, reviewers: [], myReview: { state: 'COMMENTED', at: SINCE },
  };
  const clause = (yours) => prStatusLine({ ...base, yours }).clauses.find((c) => c.to === 'yours') || null;

  assert.deepEqual(clause({ mine: 3, count: 3, summary: '1 replied, 2 code changed' }), { text: 'Your 3 threads: 1 replied, 2 code changed', tone: 'attention', to: 'yours' });
  assert.deepEqual(clause({ mine: 1, count: 1, summary: '1 replied' }), { text: 'Your thread: replied', tone: 'attention', to: 'yours' }, 'one thread: no count');
  assert.equal(clause({ mine: 1, count: 1, summary: '1 code changed' }).text, 'Your thread: code changed');
  // A mention, after your threads, by who made it (the design review, round 2, for each of these).
  const said = (yours) => clause(yours)?.text;

  assert.deepEqual(clause({
    mine: 6, count: 6, summary: '6 replied', mentionedBy: ['dev'],
  }), { text: 'Your 6 threads: 6 replied, and dev mentioned you', tone: 'attention', to: 'yours' });
  assert.equal(said({
    mine: 6, count: 6, summary: '6 replied', mentionedBy: ['dev', 'phil'],
  }), 'Your 6 threads: 6 replied, and dev and phil mentioned you');
  assert.equal(said({
    mine: 6, count: 6, summary: '6 replied', mentionedBy: ['dev', 'phil', 'other'],
  }), 'Your 6 threads: 6 replied, and 3 people mentioned you');
  assert.deepEqual(clause({
    mine: 2, count: 0, summary: '', mentionedBy: ['dev'],
  }), { text: 'Your 2 threads: nothing new, and dev mentioned you', tone: 'attention', to: 'yours' }, 'Yours has the mention in it');
  assert.equal(said({
    mine: 3, count: 0, summary: '', mentionedBy: ['dev'], unread: true,
  }), 'Your 3 threads: no replies, and dev mentioned you');
  assert.equal(said({
    mine: 1, count: 1, summary: '1 replied', mentionedBy: ['dev'],
  }), 'Your thread: replied, and dev mentioned you');
  assert.deepEqual(clause({
    mine: 0, count: 0, summary: '', mentionedBy: ['dev'],
  }), { text: 'dev mentioned you', tone: 'attention', to: 'yours' }, 'no threads of yours');
  assert.equal(said({
    mine: 0, count: 0, summary: '', mentionedBy: ['dev', 'phil'],
  }), 'dev and phil mentioned you');
  assert.deepEqual(clause({ mine: 3, count: 0, summary: '' }), { text: 'Your 3 threads: nothing new', tone: 'muted', to: 'yours' });
  assert.deepEqual(clause({ mine: 1, count: 0, summary: '' }), { text: 'Your thread: nothing new', tone: 'muted', to: 'yours' });
  // Something Yours counts from could not be read: only replies are known, so that is all it claims.
  assert.deepEqual(clause({ mine: 3, count: 0, summary: '', unread: true }), { text: 'Your 3 threads: no replies', tone: 'muted', to: 'yours' });
  assert.equal(clause({ mine: 3, count: null, summary: '' }), null, 'while Yours is read');
  assert.equal(clause({ mine: 0, count: 0, summary: '' }), null, 'no threads of yours, and nobody mentioned you');
  assert.equal(clause({
    mine: 0, count: null, summary: '', mentionedBy: ['dev'],
  }), null, 'nor a mention while Yours is read');
  assert.equal(clause(null), null, 'Yours not offered, or before your first review');
  // The old count, where "answered" meant somebody else spoke last at any time, says nothing now.
  assert.equal(prStatusLine({ ...base, threads: { mine: 5, mineAnswered: 3 } }).clauses.length, 0);
  const pr = read('../components/WorkspacePr.vue');

  assert.match(pr, /\n {2}yours: +yoursHead\.value,/);
  assert.match(pr, /if \(!yoursOffered\.value \|\| !sinceReview\.value \|\| !yoursReady\.value \|\| !walkItem\.value\) \{\n\s+return null;/);
  assert.match(pr, /return \{ \.\.\.yoursHeadline\(walkItem\.value\.all \|\| \[\]\), unread: yoursNotes\.value\.length > 0 \};/);
  assert.match(pr, /\} else if \(to === 'yours'\) \{\n[^\n]*\n\s+tab\.value = 'conversation';\n\s+setWalkView\('yours'\);/);
});

test('the head row: whose thread, then what happened since your review, each said once with a title that claims only what is known', () => {
  const { all } = conversation({ sinceFiles: new Set(['a.vue']) });
  const by = Object.fromEntries(all.map((c) => [c.walk.key, c]));
  const words = (c) => headBadges(c, { day: 'Dec 1' }).map((b) => [b.text, b.tone]);

  assert.deepEqual(words(by['t:1']), [['Yours', 'default'], ['dev replied', 'info']]);
  assert.deepEqual(words(by['t:2']), [['Yours', 'default'], ['Code changed', 'waiting']]);
  // Whose is a ring on a neutral badge, what happened a color: only the person's own has the ring.
  assert.deepEqual(all.map((c) => headBadges(c).filter((b) => b.edge).map((b) => b.text)).flat(), ['Yours', 'Yours', 'Yours', 'Yours']);
  assert.ok(headBadges(by['t:1']).every((b) => b.id === 'owner' || !b.edge), 'no ring on what happened');
  assert.deepEqual(words(by['t:3']), [['phil\'s', 'muted']]);
  assert.deepEqual(words(by['t:5']), [['Author\'s', 'muted'], ['Mentions you', 'info']]);
  assert.deepEqual(words(by['t:6']), [['bot', 'muted']]);
  assert.equal(headBadges(by['t:3'])[0].title, 'phil started this thread');
  assert.equal(headBadges(by['t:5'])[0].title, 'dev, the author, started this thread');
  assert.equal(headBadges(by['t:1'], { day: 'Dec 1' })[1].title, 'Replied after your review on Dec 1');
  assert.equal(headBadges(by['t:5'], { day: 'Dec 1' })[1].title, 'dev mentioned you after your review on Dec 1');
  const w = (extra) => ({ ...by['t:1'], walk: { ...by['t:1'].walk, ...extra } });

  assert.equal(headBadges(w({ sinceAll: ['replied'], repliedBy: ['dev', 'phil'] }))[1].text, 'dev and phil replied');
  assert.equal(headBadges(w({ sinceAll: ['replied'], repliedBy: ['dev', 'phil', 'rev'] }))[1].text, '3 people replied');
  const resolved = headBadges(w({ sinceAll: ['resolved'], resolvedBy: 'dev', resolvedWhy: 'file' }), { day: 'Dec 1' })[1];

  assert.deepEqual([resolved.text, resolved.tone], ['Resolved by dev', 'done']);
  assert.equal(resolved.title, 'Resolved by dev. Its file changed in the commits since your review on Dec 1.');
  assert.equal(headBadges(w({ sinceAll: ['resolved'], resolvedBy: 'dev', resolvedWhy: 'message' }))[1].title, 'Resolved by dev. It has messages since your review.');
  // A staged finding and a gone draft have no head row.
  assert.deepEqual(headBadges({ local: true, walk: { owner: 'me' } }), []);
  assert.deepEqual(headBadges({ gone: true, walk: { owner: 'me' } }), []);
  assert.deepEqual(headBadges({ id: 1, thread: [] }), [], 'a card the walk never saw');
  assert.equal(reviewDay('2026-12-09T23:59:00Z'), 'Dec 9');
  assert.equal(reviewDay(''), '');
});

// ── The strip and the components, held to the design by their source ───────────────────────────────────────────────

test('the strip: the four since states with a glyph, a word and a tone; "your thread" in a box\'s name; the view in the bar\'s', () => {
  assert.deepEqual(STRIP_STATES.replied, { glyph: '●', word: 'replied to', tone: 'info' });
  assert.deepEqual(STRIP_STATES.mentioned, { glyph: '@', word: 'mentions you', tone: 'info' });
  assert.deepEqual(STRIP_STATES.changed, { glyph: '±', word: 'code changed', tone: 'waiting' });
  assert.deepEqual(STRIP_STATES.resolved, { glyph: '✓', word: 'resolved', tone: 'done' });
  assert.equal(boxName({
    kind: 'thread', state: 'changed', own: true, name: 'shell/init:122',
  }, 1, 4, 1), 'Thread 2 of 4, code changed, your thread, on shell/init:122, current');
  assert.equal(boxName({ kind: 'thread', state: 'new' }, 0, 2), 'Thread 1 of 2, new comments');
  assert.equal(stripBarName([{ kind: 'thread', state: 'replied' }, {}], 0, '1 replied', 'Your threads'), 'Your threads. Item 1 of 2, thread, replied to. 1 replied. Show all 2');
  const strip = read('../ui/base/UiAttentionStrip.vue');

  assert.match(strip, /--ui-strip-tone: var\(--status-waiting\);/, 'the waiting tone');
  assert.match(strip, /'ui-strip__box--own': !!b\.own/);
  assert.match(strip, /v-for="\(p, k\) in parts"/, 'the summary drawn in its parts');
  assert.doesNotMatch(strip, /::after/, 'no corner dots (the person: no dots, a pulse)');
  assert.match(strip, /'ui-strip__box--pulse': pulses\(b\)/);
  assert.match(strip, /@media \(prefers-reduced-motion: reduce\)/);
  assert.deepEqual(JSON.parse(read('../ui/catalog.json')).base.UiAttentionStrip.props, ['items', 'current', 'summary', 'summaryParts', 'condensed', 'label', 'view']);
});

test('the switch\'s primitive: `fill` and a count after the words, named "Yours, 4"; 44 tall on a phone', () => {
  const seg = read('../ui/base/UiSegmented.vue');

  assert.match(seg, /'ui-segmented--fill': fill/);
  assert.match(seg, /class="ui-segmented__count"/);
  assert.match(seg, /return this\.hasCount\(o\) \? `\$\{ o\.label \}, \$\{ o\.count \}` : o\.label;/);
  assert.deepEqual(JSON.parse(read('../ui/catalog.json')).base.UiSegmented.props, ['modelValue', 'options', 'label', 'testid', 'fill']);
});

test('the components: the switch over the strip, the head row on each card, "You" on yours, the view in the address', () => {
  const section = read('../components/review/FindingsSection.vue');
  const cardSrc = read('../components/pr/ThreadCard.vue');
  const pr = read('../components/WorkspacePr.vue');

  // The section draws the view it is given, with walk.mjs's parts.
  assert.match(section, /return this\.walk \? walkMode\(this\.view, this\.parts\) : \{ items: this\.items, folded: \[\] \};/);
  assert.match(section, /<Row\n\s+v-if="walk && switchOptions\.length"[\s\S]{0,160}<UiSegmented\n\s+:model-value="view"/);
  assert.ok(section.indexOf('<UiSegmented') < section.indexOf('<UiAttentionStrip'), 'the switch above the strip');
  assert.match(section, /:summary-parts="stripParts"/);
  assert.match(section, /label="Show the conversation's threads"/);
  assert.match(section, /<UiEmptyState\n\s+v-if="yoursEmpty"/);
  assert.match(section, /None of your threads has anything new/);
  assert.match(section, /You haven\\'t commented on this pull request/);
  assert.match(section, /Nothing is marked new until you've submitted a review here\./);
  // While Yours is read: a line that says so over two placeholder cards, and no strip (no count drawn, then corrected).
  assert.match(section, /data-testid="walk-yours-loading"\n\s+>\n\s+<UiText\n\s+size="sm"\n\s+tone="muted"\n\s+role="status"\n\s+>\n\s+Reading what changed since your review…/);
  assert.match(section, /:head="headOf\(c\)"\n\s+:viewer="walk \? viewer : ''"/);
  assert.match(section, /v-if="skippedShown\.length"/, 'no Skipped row in Yours');
  assert.match(section, /v-if="shippedSaid && view !== 'yours'"/, 'nor the findings\' line');
  // Yours opens each card on what is new: its code shut, its messages from the first new one.
  assert.match(section, /:latest="walk && view === 'yours' \? 'new' : false"\n\s+:code-shut="walk && view === 'yours'"/);
  // What could not be read is not claimed by Yours's empty state.
  assert.match(section, /const unread = new Set\(this\.notes\.map\(\(n\) => n\.id\)\);/);
  assert.match(section, /if \(unread\.has\('states'\)\) \{\n\s+return \{ title: 'No replies on your threads', description: `Nobody has replied since your review\$\{ on \}\.` \};/);
  assert.match(section, /if \(unread\.has\('files'\)\) \{\n\s+return \{ title: 'No replies on your threads', description: `Nobody has replied or resolved them since your review\$\{ on \}\.` \};/);
  assert.match(section, /:key="note\.id"[\s\S]{0,120}\{\{ note\.text \}\}/);
  assert.match(pr, /\{ id: 'files', text: 'Couldn\\'t read the commits since your review, so changed code isn\\'t marked\.' \}/);
  assert.match(pr, /\{ id: 'states', text: 'Couldn\\'t read which threads are resolved or outdated, so only replies are marked\.' \}/);
  assert.match(section, /quietLine\(c, \{ viewer: this\.viewer \}\)/, 'the folded lines say "You"');
  assert.match(cardSrc, /return fresh >= 0 \? fresh : mine >= 0 \? mine : last;/);
  assert.match(cardSrc, /props\.latest && !earlierShown\.value \? messages\.value\.slice\(latestFrom\.value\)/);
  assert.match(cardSrc, /if \(props\.latest !== 'new'\) \{\n\s+return last;/);
  assert.match(cardSrc, /codeOpened\.value \?\? !\(props\.codeShut \|\| c\.value\.answered \|\| props\.state\?\.resolved\)/);
  assert.match(cardSrc, /:edge="!!b\.edge"/);
  const badge = read('../ui/base/UiBadge.vue');

  assert.match(badge, /'ui-badge--edge': edge/);
  assert.match(badge, /&--edge \{\n\s+box-shadow: inset 0 0 0 1px currentColor;/);
  assert.ok(JSON.parse(read('../ui/catalog.json')).base.UiBadge.props.includes('edge'));
  // The card: its head row first, the place line's own badge gone when the head row says it.
  assert.match(cardSrc, /data-testid="dev-thread-head"/);
  assert.match(cardSrc, /v-if="state\?\.resolved && !headSays\('resolved'\)"/);
  assert.match(cardSrc, /v-if="state\?\.outdated && !headSays\('changed'\)"/);
  // On a phone the place row leaves out "N messages", so its path has room for its name and line (the design review, round 2).
  assert.match(cardSrc, /v-if="!narrow && \(c\.thread \|\| \[\]\)\.length > 1"\n\s+size="xs"\n\s+tone="muted"\n\s+>\n\s+\{\{ c\.thread\.length \}\} messages/);
  // A folded row's words wrap, so its "· Show" stays on a phone's screen.
  assert.match(read('../ui/base/UiDisclosure.vue'), /&--row &__head \{[^}]*white-space: normal;\n\s+text-align: +left;/);
  assert.match(cardSrc, /\{\{ isViewer\(t\) \? 'You' : t\.who \}\}/);
  assert.match(cardSrc, /:tone="isViewer\(t\) \|\| !viewer \? 'accent' : 'muted'"/);
  // The host: the view in `?walk=`, replaced rather than pushed; the files since the review read once per head.
  assert.match(pr, /const walkView = ref<WalkModeId>\(walkModeFromUrl\(\)\);/);
  assert.match(pr, /window\.history\.replaceState\(window\.history\.state, '', walkUrl\(mode\)\);/);
  assert.match(pr, /commitsDiff\(number\.value, shas, repo\.value\)/);
  // Its immediate watch reads sinceReview, which reads reviewList: one above that line found reviewList not yet
  // defined, and left sinceReview empty for good (so nothing was ever new).
  assert.ok(pr.indexOf('commitsDiff(number.value, shas, repo.value).then') > pr.indexOf('const reviewList = computed'), 'the files since the review are read after reviewList is defined');
  // The sticky bar's condensed strip is the view's boxes, named for it in Yours.
  assert.match(pr, /<UiAttentionStrip\n\s+condensed\n\s+:items="viewBoxes"/);
  assert.match(pr, /:view="walkView === 'yours' \? 'Your threads' : ''"/);
});
