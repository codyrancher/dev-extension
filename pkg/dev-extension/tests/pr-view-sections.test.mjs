/**
 * The pull request view's conversation by section (its second design, 2026-11-30): which section each entry is in
 * under each view, each section's own filters and their defaults, All and Clear, what a row says on its one line, and
 * the checks as a Context row. The view draws these (workspace-pr-layout.test.mjs holds it to drawing them).
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEED_KINDS, THREAD_PARTS, entryKind, kindOn, feedSections, sectionShown, setSectionKinds, feedRow, checksRow,
} from '../components/pr/pr-view.mjs';

const summary = {
  key: 'summary', kind: 'summary', title: 'Summary', place: '+10 −2 · 3 files', words: 'Changes requested by you.', badges: [],
};
const entries = [
  {
    key: 't:1', kind: 'thread', thread: { id: 1 }, needsYou: true, mine: true, more: 1, who: 'you', lastWho: 'author', preview: 'The bar is blank when empty', lastPreview: 'Fixed', place: 'Bar.vue:84', age: '7d',
  },
  {
    key: 't:2', kind: 'thread', thread: { id: 2 }, waiting: true, badge: { label: 'waiting on them', tone: 'muted' }, preview: 'Contrast under 3:1', place: 'Bar.vue:80', age: '24d',
  },
  {
    key: 't:3', kind: 'thread', thread: { id: 3 }, needsYou: true, outdated: true, mine: true, preview: 'Sweep invisible at 0', place: 'Bar.vue', age: '7d',
  },
  {
    key: 't:4', kind: 'thread', thread: { id: 4 }, resolved: true, badge: { label: 'resolved', tone: 'muted' }, preview: 'Typo', place: 'Bar.vue:3', age: '20d',
  },
  {
    key: 't:5', kind: 'thread', thread: { id: 5 }, draft: true, needsYou: true, trackerId: 5, badge: { label: 'draft · to go', tone: 'attention' }, preview: 'Forced colors hide the track', place: 'Bar.vue:96',
  },
  {
    key: 'r:9', kind: 'review', review: { label: 'requested changes', tone: 'error' }, who: 'you', preview: 'A couple of items', age: '18d',
  },
  {
    key: 'c:1', kind: 'push', since: true, commits: [{ sha: 'aaaaaaa1', message: 'One' }, { sha: 'bbbbbbb2', message: 'Use palette colors\n\nbody' }], text: '@author pushed 2 commits', age: '6d',
  },
  {
    key: 'c:0', kind: 'push', since: false, commits: [{ sha: 'ccccccc3', message: 'Start' }], text: '@author pushed 1 commit', age: '25d',
  },
  {
    key: 'b:1', kind: 'bot', who: 'github-actions', preview: 'Retried', age: '25d',
  },
  { key: 'w:1', kind: 'who', text: '@author requested a review from you', age: '25d' },
];

test('every row has one kind, and every kind an icon and a hue of the palette', () => {
  assert.deepEqual(entries.map(entryKind), ['threads', 'threads', 'outdated', 'resolved', 'drafts', 'reviews', 'commits', 'commits', 'bots', 'activity']);
  assert.equal(entryKind(summary), 'summary');
  assert.equal(entryKind({ kind: 'checks' }), 'checks');
  for (const k of [...FEED_KINDS, ...THREAD_PARTS]) {
    assert.ok(k.icon && k.label, k.id);
    assert.ok(['violet', 'blue', 'green', 'orange', 'red', 'teal', 'gray', 'mauve'].includes(k.hue), k.id);
  }
});

test('Needs you: Context (the summary, the pushes since the review, the reviews, the bots), then what needs the person', () => {
  const sections = feedSections({ entries, view: 'needs-you', context: [summary] });

  assert.deepEqual(sections.map((s) => s.id), ['context', 'needs']);
  assert.deepEqual(sections[0].entries.map((e) => e.key), ['summary', 'r:9', 'c:1', 'b:1']);
  assert.deepEqual(sections[1].entries.map((e) => e.key), ['t:1', 't:3', 't:5']);
  assert.equal(sections[1].label, 'Needs you');
});

test('Waiting: Context, then what waits on others', () => {
  const sections = feedSections({ entries, view: 'waiting', context: [summary] });

  assert.deepEqual(sections.map((s) => s.id), ['context', 'waiting']);
  assert.deepEqual(sections[1].entries.map((e) => e.key), ['t:2']);
});

test('Everything: Context, Needs you, Waiting on others, Done and History, each entry in the first that takes it', () => {
  const sections = feedSections({ entries, view: 'all', context: [summary] });

  assert.deepEqual(sections.map((s) => s.id), ['context', 'needs', 'waiting', 'done', 'history']);
  assert.deepEqual(sections[0].entries.map((e) => e.key), ['summary']);
  assert.deepEqual(sections[3].entries.map((e) => e.key), ['t:4']);
  assert.deepEqual(sections[4].entries.map((e) => e.key), ['r:9', 'c:1', 'c:0', 'b:1', 'w:1']);
  const all = sections.flatMap((s) => s.entries.map((e) => e.key));

  assert.equal(new Set(all).size, all.length, 'no entry twice');
  assert.equal(all.length, entries.length + 1);
});

test('a section with nothing in it is not drawn', () => {
  assert.deepEqual(feedSections({ entries: [], view: 'needs-you', context: [] }), []);
  assert.deepEqual(feedSections({ entries: [], view: 'needs-you', context: [summary] }).map((s) => s.id), ['context']);
});

test('the filters: bots and activity off until asked for, and reviews in Context; the person\'s choice wins', () => {
  assert.equal(kindOn({}, 'context', 'reviews'), false);
  assert.equal(kindOn({}, 'history', 'reviews'), true);
  assert.equal(kindOn({}, 'history', 'bots'), false);
  assert.equal(kindOn({}, 'history', 'activity'), false);
  assert.equal(kindOn({}, 'needs', 'threads'), true);
  assert.equal(kindOn({}, 'needs', 'code'), true);
  assert.equal(kindOn({ context: { reviews: true } }, 'context', 'reviews'), true);
  assert.equal(kindOn({ needs: { threads: false } }, 'needs', 'threads'), false);
  assert.equal(kindOn({ needs: { threads: false } }, 'waiting', 'threads'), true, 'each section its own');
});

test('a section as drawn: its chips with counts, its thread parts, the rows its filters keep, All and Clear', () => {
  const [context, needs] = feedSections({ entries, view: 'needs-you', context: [summary] });
  const ctx = sectionShown(context, {});

  assert.deepEqual(ctx.kinds.map((k) => [k.id, k.count, k.on]), [['summary', null, true], ['commits', 2, true], ['reviews', 1, false], ['bots', 1, false]]);
  assert.deepEqual(ctx.rows.map((e) => e.key), ['summary', 'c:1']);
  assert.deepEqual(ctx.parts, [], 'no thread to open in Context');
  assert.equal(ctx.allOn, false);
  assert.equal(ctx.allOff, false);

  const need = sectionShown(needs, { needs: { outdated: false } });

  assert.deepEqual(need.kinds.map((k) => [k.id, k.on]), [['drafts', true], ['threads', true], ['outdated', false]]);
  assert.deepEqual(need.parts.map((p) => [p.id, p.on]), [['code', true], ['earlier', true]]);
  assert.deepEqual(need.rows.map((e) => e.key), ['t:1', 't:5']);
  assert.deepEqual(need.keys, ['drafts', 'threads', 'outdated', 'code', 'earlier']);

  const cleared = setSectionKinds({ needs: { outdated: false }, context: { bots: true } }, 'needs', need.keys, false);

  assert.equal(sectionShown(needs, cleared).allOff, true);
  assert.deepEqual(sectionShown(needs, cleared).rows, []);
  assert.deepEqual(cleared.context, { bots: true }, 'another section\'s choices are kept');
  assert.equal(sectionShown(needs, setSectionKinds(cleared, 'needs', need.keys, true)).allOn, true);
});

test('a row\'s line: a thread\'s first words, its place, its state, the last reply and who wrote it, its age', () => {
  assert.deepEqual(feedRow(entries[0]), {
    title: 'The bar is blank when empty', place: 'Bar.vue:84', words: 'author: Fixed', badges: [{ label: 'answered', tone: 'done' }], age: '7d',
  });
  assert.deepEqual(feedRow(entries[1]).badges, [{ label: 'waiting on them', tone: 'muted' }]);
  assert.deepEqual(feedRow(entries[2]).badges, [{ label: 'answered', tone: 'done' }, { label: 'outdated', tone: 'muted' }]);
  assert.deepEqual(feedRow({ ...entries[0], mine: false }).badges, [{ label: 'new', tone: 'accent' }]);
  assert.deepEqual(feedRow({ ...entries[0], mark: 'asks' }).badges.map((b) => b.label), ['answered', 'agent asks']);
  assert.equal(feedRow({ kind: 'comment', preview: 'Thanks', who: 'x' }).place, 'Conversation');
  assert.deepEqual(feedRow(entries[5]), {
    title: '@you', place: '', words: 'A couple of items', badges: [{ label: 'requested changes', tone: 'error' }], age: '18d',
  });
  assert.deepEqual(feedRow(entries[6]), {
    title: '@author pushed 2 commits', place: '', words: 'bbbbbbb Use palette colors', badges: [{ label: 'new', tone: 'accent' }], age: '6d',
  });
  assert.equal(feedRow(summary).words, 'Changes requested by you.', 'a page-made row says its own');
});

test('the checks as a Context row: failing first, else running, else passing; none with no checks', () => {
  assert.equal(checksRow({}), null);
  assert.deepEqual(checksRow({ total: 40, failing: 2, pending: 0 }, [{ name: 'color-lint' }, { name: 'e2e' }]), {
    key: 'checks', kind: 'checks', count: 2, title: '2 checks failing', place: '38 of 40 passed', words: 'color-lint, e2e', badges: [{ label: 'failing', tone: 'error' }],
  });
  assert.equal(checksRow({ total: 5, pending: 1 }).title, '1 check running');
  assert.deepEqual(checksRow({ total: 5 }).badges, [{ label: 'passing', tone: 'done' }]);
  assert.equal(checksRow({ total: 5 }).title, 'Every check passed');
});
