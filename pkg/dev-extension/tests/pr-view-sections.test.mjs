/**
 * The pull request view's feed rows: each row's kind, its icon and hue, what it says on its one line (Overview's
 * activity draws them), and what the Checks tab says, the checks having no row. The Conversation tab's sections and
 * their filters went on 2026-12-05 (its walk is review/walk.mjs, tested in pr-conversation-walk.test.mjs). Which tab
 * each entry is in, the tabs' counts and where links land are pr-view-tabs.test.mjs's.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as prView from '../components/pr/pr-view.mjs';

const {
  FEED_KINDS, entryKind, feedRow, checksTabCount,
} = prView;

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
  assert.ok(!FEED_KINDS.some((k) => k.id === 'checks'), 'the checks are the Checks tab\'s, not a row kind');
  assert.ok(!FEED_KINDS.some((k) => k.id === 'summary'), 'the summary is over the tabs and on Overview, not a row');
  for (const k of FEED_KINDS) {
    assert.ok(k.icon && k.label, k.id);
    assert.ok(['violet', 'blue', 'green', 'orange', 'red', 'teal', 'gray', 'mauve'].includes(k.hue), k.id);
  }
});

test('the Conversation tab\'s sections and their filters are gone with the walk', () => {
  for (const name of ['feedSections', 'sectionShown', 'setSectionKinds', 'kindOn', 'THREAD_PARTS', 'SECTION_NAMES', 'conversationCount']) {
    assert.equal(prView[name], undefined, name);
  }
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
  assert.deepEqual(feedRow(entries[9]), { title: '@author requested a review from you', place: '', words: '', badges: [], age: '25d' }, 'an activity line on Overview');
});

test('the Checks tab says failing, else running, else passing; nothing before any check reports', () => {
  assert.deepEqual(checksTabCount({}), { count: '', tone: '' });
  assert.deepEqual(checksTabCount({ total: 40, failing: 2, pending: 1 }), { count: '2 failing', tone: 'error' });
  assert.deepEqual(checksTabCount({ total: 40, failing: 2 }, true), { count: 2, tone: 'error' });
  assert.deepEqual(checksTabCount({ total: 5, pending: 1 }), { count: '1 running', tone: 'attention' });
  assert.deepEqual(checksTabCount({ total: 5 }), { count: 'passing', tone: 'done' });
  assert.deepEqual(checksTabCount({ total: 5 }, true), { count: '✓', tone: 'done' });
});
