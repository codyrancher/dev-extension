/**
 * The pull request view's tabs after the split of 2026-12-04 (the person: "only conversation level details in this
 * tab") and the walk of 2026-12-05 (the Findings and Replies tabs folded into Conversation): which tab each entry of
 * the feed is drawn in, what each tab counts (nothing twice, nothing lost), where a deep link into a moved item lands,
 * and the phone's section switcher (its mode by width, and the primitives that draw it).
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  PR_TABS, tabName, entryTab, linkHome, prTabs, timeline, feedEntries, checksTabCount,
} from '../components/pr/pr-view.mjs';
import {
  walkThreads, walkBoxes, walkCounts, walkTitle,
} from '../components/review/walk.mjs';
import {
  TABS_SWITCHER_MAX, TABS_SWITCHER_QUERY, tabsMode, windowTabsMode,
} from '../ui/tab-mode.mjs';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-04T12:00:00Z');
const card = (id, msgs, extra = {}) => ({
  id, where: extra.where || `a.js:${ id }`, path: extra.where === 'discussion' ? '' : 'a.js', drafts: [], pending: false,
  thread: msgs.map(([who, at], n) => ({
    id: id * 100 + n, who, body: `${ who } said`, at, pending: false,
  })),
  ...extra,
});

/** A reviewer's view of a pull request with a bit of everything: threads, a draft, a review, a bot, pushes and events. */
function reviewerFeed() {
  const items = timeline({
    author:  'dev',
    threads: [
      card(1, [['me', '2026-11-10T10:00:00Z'], ['dev', '2026-11-12T10:00:00Z']]),
      card(2, [['me', '2026-11-10T10:30:00Z']]),
      card(3, [['me', '2026-11-10T10:40:00Z'], ['dev', '2026-11-12T11:00:00Z']], { drafts: [{ id: 50, status: 'pending' }] }),
      card(4, [['github-actions[bot]', '2026-11-09T09:00:00Z']], { where: 'discussion' }),
    ],
    reviews: [{ id: 10, author: 'me', state: 'CHANGES_REQUESTED', body: 'A few things', submittedAt: '2026-11-10T10:00:01Z' }],
    commits: [{ sha: 'a1', date: '2026-11-09T10:00:00Z', login: 'dev' }, { sha: 'b2', date: '2026-11-11T10:00:00Z', login: 'dev' }, { sha: 'c3', date: '2026-11-11T10:05:00Z', login: 'dev' }],
    events:  [
      { id: 1, event: 'labeled', actor: { login: 'dev' }, label: { name: 'area/ui' }, created_at: '2026-11-08T09:00:00Z' },
      { id: 2, event: 'assigned', actor: { login: 'dev' }, assignee: { login: 'dev' }, created_at: '2026-11-08T09:01:00Z' },
      { id: 3, event: 'review_requested', actor: { login: 'dev' }, requested_reviewer: { login: 'me' }, created_at: '2026-11-08T09:02:00Z' },
      { id: 4, event: 'head_ref_force_pushed', actor: { login: 'dev' }, created_at: '2026-11-13T09:00:00Z' },
      { id: 5, event: 'renamed', actor: { login: 'dev' }, rename: { from: 'a', to: 'b' }, created_at: '2026-11-13T09:01:00Z' },
    ],
  });
  const since = { at: '2026-11-10T10:00:01Z', viewer: 'me', shas: ['b2', 'c3'] };

  return {
    since,
    items,
    commits: ['a1', 'b2', 'c3'].map((sha) => ({ sha, message: `commit ${ sha }` })),
    entries: feedEntries({
      items, viewer: 'me', own: false, since, now: NOW,
    }),
  };
}

test('which tab each entry is in: a push in Commits, the activity in Overview, everything said in Conversation', () => {
  assert.equal(entryTab({ kind: 'thread' }), 'conversation');
  assert.equal(entryTab({ kind: 'comment' }), 'conversation');
  assert.equal(entryTab({ kind: 'review' }), 'conversation');
  assert.equal(entryTab({ kind: 'bot' }), 'conversation');
  assert.equal(entryTab({ kind: 'thread', draft: true }), 'conversation', 'a drafted reply\'s thread is still said');
  assert.equal(entryTab({ kind: 'push' }), 'commits');
  assert.equal(entryTab({ kind: 'who' }), 'overview');
  assert.equal(entryTab({ kind: 'updates' }), 'overview');
  assert.equal(entryTab(), 'conversation');
  assert.deepEqual(PR_TABS, ['overview', 'conversation', 'commits', 'checks', 'files']);
});

test('the Findings and Replies tabs are the Conversation tab\'s now: a kept view or a link naming either lands there', () => {
  assert.equal(tabName('findings'), 'conversation');
  assert.equal(tabName('replies'), 'conversation');
  for (const t of PR_TABS) {
    assert.equal(tabName(t), t);
  }
  for (const t of ['', 'nope', undefined, null]) {
    assert.equal(tabName(t), '', String(t));
  }
});

test('every entry of a real feed is in exactly one tab, and Conversation\'s walk holds only what was said', () => {
  const { entries, items, since } = reviewerFeed();
  const by = (tab) => entries.filter((e) => entryTab(e) === tab);

  assert.ok(by('commits').length, 'the pushes');
  assert.ok(by('commits').every((e) => e.kind === 'push'));
  assert.ok(by('overview').length, 'the labels, assignments, force-push and rename');
  assert.ok(by('overview').every((e) => e.kind === 'who' || e.kind === 'updates'));
  assert.equal(by('conversation').length + by('commits').length + by('overview').length, entries.length, 'nothing lost');
  const { attention, quiet } = walkThreads({
    items, viewer: 'me', since: since.at,
  });
  const drawn = [...attention, ...quiet].map((c) => c.walk.key);

  assert.ok([...attention, ...quiet].every((c) => Array.isArray(c.thread)), 'no push or activity in the Conversation tab');
  assert.equal(new Set(drawn).size, drawn.length, 'none twice');
  assert.deepEqual(by('conversation').map((e) => e.key).filter((k) => k.startsWith('t:')).filter((k) => !drawn.includes(k)), [], 'every thread said is in the walk');
});

test('the counts: Conversation the walk\'s (to go and new, nothing twice); Commits the new ones; nothing else counts', () => {
  const { entries, items, since } = reviewerFeed();
  const { attention, quiet } = walkThreads({
    items, viewer: 'me', since: since.at,
  });
  const boxes = walkBoxes(attention);
  const counts = walkCounts(boxes, attention);

  // Thread 1 has a new comment; thread 3 a drafted reply to go and a new comment, counted once, as the reply.
  assert.deepEqual(boxes.map((b) => [b.key, b.state, b.fresh]), [['t:1', 'new', false], ['rd:50', 'todo', true]]);
  assert.equal(counts.count, 2);
  // Both new threads are the person's (they started 1 and 3), and the line says so.
  assert.equal(counts.summary, '0 of 1 marked good · 2 new (2 yours)');
  assert.equal(counts.yours, 2);

  const ci = { total: 5, failing: 1, pending: 0 };
  const walk = { count: counts.count, title: walkTitle(counts, attention.length + quiet.length) };
  const tabs = prTabs({
    walk, entries, own: false, since, commits: 3, files: 8, additions: 86, deletions: 22, ci,
  });
  const of = Object.fromEntries(tabs.map((t) => [t.id, t]));

  assert.deepEqual(tabs.map((t) => t.id), ['overview', 'conversation', 'commits', 'checks', 'files']);
  assert.equal(of.conversation.count, 2);
  assert.equal(of.conversation.countTone, 'attention');
  assert.equal(of.conversation.title, '1 to go, 2 threads with new comments · 4 threads in all');
  assert.equal(of.commits.count, '2 new');
  assert.equal(of.commits.countTone, 'accent');
  assert.equal(of.commits.title, '3 commits, 2 since your review');
  assert.equal(of.overview.count, '', 'Overview needs nothing of the person');
  assert.match(of.overview.title, /and \d+ updates? of them$/);
  assert.equal(of.checks.count, checksTabCount(ci).count);
  assert.equal(of.files.count, '');
  assert.equal(of.files.title, '8 files · +86 −22', 'the diff stat is the Files tab\'s');

  const own = Object.fromEntries(prTabs({ entries, own: true, since, commits: 3 }).map((t) => [t.id, t]));

  assert.equal(own.commits.count, '', 'nothing is new since a review on your own pull request');
  assert.equal(own.conversation.count, '', 'nothing walked yet: no count');
  assert.ok(!('findings' in own) && !('replies' in own));
});

test('deep links into moved items land in the tab that now holds them', () => {
  const { entries, commits } = reviewerFeed();
  const push = entries.find((e) => e.kind === 'push');
  const activity = entries.find((e) => entryTab(e) === 'overview');
  const thread = entries.find((e) => e.kind === 'thread');
  const ctx = { entries, commits };

  assert.deepEqual(linkHome(push.key, ctx), { tab: 'commits', sha: push.commits[0].sha }, 'a push: its first commit');
  assert.deepEqual(linkHome('c:b2', ctx), { tab: 'commits', sha: 'b2' }, 'any commit of the pull request');
  assert.equal(linkHome('c:zz', ctx), null, 'a commit it does not have');
  assert.deepEqual(linkHome(activity.key, ctx), { tab: 'overview', key: activity.key });
  assert.deepEqual(linkHome(thread.key, ctx), { tab: 'conversation', key: thread.key });
  for (const k of ['summary', 'description', 'checklist']) {
    assert.deepEqual(linkHome(k, ctx), { tab: 'overview', key: 'description' }, k);
  }
  assert.deepEqual(linkHome('reviewers', ctx), { tab: 'overview', key: 'reviewers' });
  assert.equal(linkHome('t:999', ctx), null, 'nothing read yet: the view waits, then falls back');
  assert.equal(linkHome(), null);
});

test('the view lands links through linkHome: a push or a commit on Commits, an update row not taken for a tracker item', () => {
  const pr = read('../components/WorkspacePr.vue');

  // What was said lands in the walk; the rest through linkHome.
  assert.match(pr, /function landEntry\(key: string, said = '', tries = 0\) \{\n(\s+\/\/[^\n]*\n)*\s+if \(\/\^\(l\|rd\|t\|r\):\|\^review-\/\.test\(key\) \|\| \(\/\^u:\/\.test\(key\) && !\/\^u:e:\/\.test\(key\)\)\) \{\n\s+landWalk\(key, said\);/);
  assert.match(pr, /const home = linkHome\(key, \{ entries: feed\.value, commits: detail\.value\?\.commits \|\| \[\] \}\);/);
  assert.match(pr, /if \(home\.tab === 'commits'\) \{\n\s+landCommit\(home\.sha, said\);/);
  assert.match(pr, /function landCommit\(sha: string, said = '', tries = 0\) \{\n\s+tab\.value = 'commits';[\s\S]{0,200}\[data-commit="\$\{ sha \}"\]/);
  assert.match(pr, /function openSummary\(\) \{\n\s+tab\.value = 'overview';/);
  assert.match(pr, /return prTabs\(\{/);
  assert.match(pr, /if \(tabName\(name\)\) \{/);
  assert.match(pr, /if \(tabName\(s\.tab\) && !focusTab\(props\.focus\)\) \{\n\s+tab\.value = tabName\(s\.tab\)/, 'a kept Findings or Replies tab opens Conversation, unless a link names a place on another');
});

test('the switcher\'s mode by width: a phone (760 and under) draws it, anything wider the strip', () => {
  assert.equal(TABS_SWITCHER_MAX, 760);
  assert.equal(TABS_SWITCHER_QUERY, '(max-width: 760px)', 'the breakpoint of design/narrow.ts and every primitive');
  assert.equal(tabsMode(390), 'switcher');
  assert.equal(tabsMode(760), 'switcher');
  assert.equal(tabsMode(761), 'strip');
  assert.equal(tabsMode(1440), 'strip');
  assert.equal(tabsMode('390'), 'switcher');
  for (const w of [0, -1, NaN, undefined, null, 'wide']) {
    assert.equal(tabsMode(w), 'strip', String(w));
  }
  assert.equal(windowTabsMode(), 'strip', 'no window (a node test, a server render): the strip');
});

test('the primitives: UiTabBar and UiTabs give way to UiTabSwitcher on a phone; tab semantics stay on the desktop', () => {
  const bar = read('../ui/base/UiTabBar.vue');
  const tabs = read('../ui/base/UiTabs.vue');
  const sw = read('../ui/base/UiTabSwitcher.vue');
  const sheet = read('../ui/base/UiActionSheet.vue');

  assert.match(bar, /<UiTabSwitcher\n\s+v-if="mode === 'switcher'"[\s\S]{0,200}<div\n\s+v-else\n\s+class="ui-tab-bar"[\s\S]{0,120}role="tablist"/);
  assert.match(bar, /role="tab"[\s\S]{0,200}:aria-selected=/);
  assert.doesNotMatch(bar, /ui-tab-bar__label--short|@media\s*\([^)]*width/, 'no squeezed phone strip any more');
  assert.match(tabs, /<UiTabSwitcher\n\s+v-if="mode === 'switcher' && sections\.length > 1"/);
  assert.match(tabs, /\.ui-tabs--switcher > :deep\(ul\.tabs\) \{ display: none; \}/);
  assert.match(tabs, /count: t\.badge \|\| ''/, 'a 0 badge is not drawn, as Tabbed does not draw it');
  assert.match(tabs, /position:\s+sticky;/);
  // The switcher: a button saying what it opens, full width, its label left and its caret at the right end.
  assert.match(sw, /aria-haspopup="dialog"\n\s+:aria-expanded="open \? 'true' : 'false'"\n\s+:aria-describedby=/);
  assert.match(sw, /Opens the list of all \$\{ this\.tabs\.length \} to switch\./);
  assert.match(sw, /\.ui-tab-switcher \{\n\s+flex:\s+1 1 100%;/);
  assert.match(sw, /\.ui-tab-switcher__button \{[\s\S]{0,200}width:\s+100%;/);
  assert.match(sw, /\.ui-tab-switcher__chevron \{[\s\S]{0,60}margin-left: auto;/);
  assert.match(sw, /<UiActionSheet\n\s+v-if="open"[\s\S]{0,120}:current="modelValue"[\s\S]{0,60}list\n/);
  // The sheet as a list of places: each row an item, the current one marked and focused first.
  assert.match(sheet, /:role="list && !opened \? 'list' : 'group'"/);
  assert.match(sheet, /:role="list && !opened \? 'listitem' : undefined"/);
  assert.match(sheet, /:aria-current="current && row\.id === current \? 'true' : undefined"/);
  assert.match(sheet, /stops\.find\(\(b\) => b\.getAttribute\('aria-current'\) === 'true'\) \|\| stops\[0\]/);
  assert.match(sheet, /\.ui-action-sheet__panel \{[\s\S]{0,120}width:\s+100%;/);
});

test('the PR page: its tab row is the sticky bar\'s width on a phone, so the switcher is too', () => {
  const pr = read('../components/WorkspacePr.vue');

  assert.match(pr, /<Row\n\s+gap="2"\n\s+align="center"\n\s+:fill="sheetNarrow"\n\s+>\n\s+<UiTabBar/);
  assert.match(pr, /<Spacer v-if="!sheetNarrow" \/>/);
});

test('UiTabSwitcher is a catalogued, exported primitive', () => {
  const catalog = JSON.parse(read('../ui/catalog.json'));
  const entries = Array.isArray(catalog) ? catalog : (catalog.components || Object.values(catalog).flat());
  const names = JSON.stringify(entries);

  assert.ok(names.includes('UiTabSwitcher'));
  assert.match(read('../ui/base/index.ts'), /export \{ default as UiTabSwitcher \} from '\.\/UiTabSwitcher\.vue';/);
});
