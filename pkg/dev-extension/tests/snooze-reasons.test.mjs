// Snooze with a reason (snooze-reasons.mjs, 2026-12-02): the reasons kept like labels, a card asleep until someone else
// changes it, why it is back, the Edit reasons save, and the menu's rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snoozeReasons, reasonNamed, newReasonId, fingerprintOf, wokeBy, sayWoke, reasonSnoozable, snoozeForOps, clearSnoozeOps,
  editReasonsOps, editReasonsProblem, reasonRows, withReasonRows, snoozedGroups, reasonName, REASON_COLORS, nextReasonColor, wokeParts, wokeExcerpt, doneFromSnoozedOps,
} from '../snooze-reasons.mjs';
import { nextUp, nextUpRowActions } from '../next-up.mjs';
import { prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';
import { myWorkExcerpt, myWorkShow } from '../dev-api/my-work-queue.mjs';

const T0 = '2026-12-02T10:00:00Z';
const later = (min) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const before = (min) => new Date(Date.parse(T0) - min * 60_000).toISOString();

const prCard = (pr = {}) => ({
  key: 'o/r#1', subject: 'o/r#1', task: 'review-asked', repo: 'o/r', number: 1, title: '#1 A fix', url: 'https://github.com/o/r/pull/1',
  data: {
    pr: {
      pushedAt: before(60), heardAt: before(30), heardBy: 'ana', reviews: [{ login: 'me', state: 'COMMENTED', at: before(20) }], draft: false, ...pr,
    },
  },
});
const issueCard = (issue = {}) => ({
  key: 'o/r#2', subject: 'issue:o/r#2', task: 'issue-not-started', repo: 'o/r', number: 2, title: '#2 A bug',
  data: { issue: { heardAt: before(10), heardBy: 'bo', prs: [], closingPrs: [], ...issue } },
});

test('the reasons: kept by id, the most recently used first, a name typed again is the same reason', () => {
  const focus = {
    snoozeReasons: {
      backend: { name: 'Waiting on backend', at: before(600) },
      design:  { name: 'Needs design', at: before(60) },
      blank:   { name: '   ' },
    },
    snoozedFor: {
      'o/r#1': { reason: 'backend', at: before(5) },
      'o/r#3': { reason: 'backend', at: before(50) },
      'o/r#9': { reason: 'gone', at: before(1) },
    },
  };
  const reasons = snoozeReasons(focus);

  assert.deepEqual(reasons.map((r) => [r.id, r.marks]), [['backend', 2], ['design', 0]]);
  assert.equal(reasonNamed(reasons, '  waiting ON backend ')?.id, 'backend');
  assert.equal(reasonNamed(reasons, 'Other'), null);
  assert.equal(newReasonId('Waiting on backend!', reasons), 'waiting-on-backend');
  assert.equal(newReasonId('Backend', reasons), 'backend-2');
  assert.equal(newReasonId('', reasons), 'reason');
  assert.equal(reasonName(`  two\n lines ${ 'x'.repeat(80) }`).length, 60);
  // A long name is cut at a word.
  assert.equal(reasonName('Waiting on the backend team to agree on the new API shape for v2.17.x'), 'Waiting on the backend team to agree on the new API shape');
  // Each its own color: a kept one, else by when it was made; a new one the first no reason has.
  assert.deepEqual(reasons.map((r) => r.color), [REASON_COLORS[0], REASON_COLORS[1]]);
  assert.equal(nextReasonColor(reasons), REASON_COLORS[2]);
  assert.equal(snoozeReasons({ snoozeReasons: { x: { name: 'X', color: REASON_COLORS[4] } } })[0].color, REASON_COLORS[4]);
});

test('a pull request wakes on new commits, a comment or review by someone else, and draft turned ready - and says so', () => {
  const card = prCard({ draft: true });
  const mark = { reason: 'backend', at: T0, was: fingerprintOf(card, 'me') };

  assert.deepEqual(mark.was, {
    commit: before(60), heard: before(30), review: '', draft: true,
  });
  assert.deepEqual(wokeBy(card, mark, 'me'), [], 'nothing moved: still asleep');
  // Their own review and a check run move nothing (the person's review was before; its time is not news).
  assert.deepEqual(wokeBy(prCard({ draft: true, reviews: [{ login: 'ME', state: 'APPROVED', at: later(5) }] }), mark, 'me'), []);

  const woke = wokeBy(prCard({
    draft: false, pushedAt: later(3), heardAt: later(4), heardBy: 'ana', reviews: [{ login: 'cy', state: 'CHANGES_REQUESTED', at: later(5) }],
  }), mark, 'me');

  assert.deepEqual(woke.map((w) => w.kind), ['commit', 'comment', 'review', 'draft']);
  assert.equal(sayWoke(woke), 'new commits, a new comment by @ana, @cy asked for changes and it is ready for review');
  assert.equal(sayWoke(woke.slice(0, 1)), 'new commits');
  // Drawn in parts, a comment's with its link.
  const parts = wokeParts(wokeBy(prCard({ draft: true, pushedAt: later(3), heardAt: later(4), heardBy: 'ana', heardUrl: 'https://github.com/o/r/pull/1#issuecomment-9' }), mark, 'me'));

  assert.deepEqual(parts, [
    { text: 'new commits', url: '', after: ' and ' },
    { text: 'a new comment by @ana', url: 'https://github.com/o/r/pull/1#issuecomment-9', after: '' },
  ]);
});

test('a value not read when snoozed counts from the snooze, so a first read is not news', () => {
  const mark = { reason: 'r', at: T0, was: { commit: '', heard: '', review: '', draft: false } };

  assert.deepEqual(wokeBy(prCard({ pushedAt: before(60), heardAt: before(5) }), mark, 'me'), []);
  assert.deepEqual(wokeBy(prCard({ heardAt: later(1), heardBy: '' }), mark, 'me').map((w) => w.text), ['a new comment']);
});

test('an issue wakes on a comment by someone else, or a linked pull request opened, merged or closed', () => {
  const card = issueCard({ closingPrs: [{ repo: 'o/r', number: 7, state: 'OPEN', merged: false }] });
  const mark = { reason: 'r', at: T0, was: fingerprintOf(card, 'me') };

  assert.deepEqual(mark.was, { heard: before(10), prs: ['o/r#7:OPEN'] });
  assert.deepEqual(wokeBy(card, mark, 'me'), []);
  const woke = wokeBy(issueCard({
    heardAt: later(2), heardBy: 'bo',
    closingPrs: [{ repo: 'o/r', number: 7, state: 'MERGED', merged: true }],
    prs: [{ repo: 'O/R', number: 8, state: 'OPEN' }],
  }), mark, 'me');

  assert.deepEqual(woke.map((w) => w.text), ['a new comment by @bo', 'r#7 was merged', 'r#8 was opened']);
});

test('any other card wakes when it moves; an agent waiting is never snoozed for a reason', () => {
  const card = { key: 'ws:lte-x', task: 'stage-review', changedAt: before(5) };
  const mark = { reason: 'r', at: T0, was: fingerprintOf(card) };

  assert.deepEqual(wokeBy(card, mark), []);
  assert.deepEqual(wokeBy({ ...card, changedAt: later(1) }, mark).map((w) => w.text), ['it moved']);
  assert.equal(reasonSnoozable(card), true);
  assert.equal(reasonSnoozable({ key: 'c', task: 'agent-question' }), false);
  assert.equal(reasonSnoozable({ key: 'c', task: 'discussion-question' }), false);
  assert.deepEqual(wokeBy(card, null), []);
});

test('the writes: valid preference operations, a new reason saved with the card, a timed snooze taken off', () => {
  const card = prCard();
  const ops = snoozeForOps(card, {
    id: 'waiting-on-backend', name: 'Waiting on backend', isNew: true, me: 'me', at: T0,
  });

  assert.equal(prefsPatchCheck(ops), '');
  const prefs = prefsPatchApply({ focus: { snoozed: { 'o/r#1': later(60) } } }, ops);

  assert.deepEqual(prefs.focus.snoozeReasons, { 'waiting-on-backend': { name: 'Waiting on backend', at: T0 } });
  assert.deepEqual(prefs.focus.snoozedFor['o/r#1'], { reason: 'waiting-on-backend', at: T0, was: fingerprintOf(card, 'me') });
  assert.deepEqual(prefs.focus.snoozed, {});
  // The same reason again: only the card's mark.
  assert.equal(snoozeForOps(card, { id: 'waiting-on-backend', at: T0 }).filter((o) => o.path.startsWith('focus.snoozeReasons')).length, 0);
  assert.deepEqual(prefsPatchApply(prefs, clearSnoozeOps('o/r#1')).focus.snoozedFor, {});
});

test('Edit reasons: a rename keeps the id; a deletion takes its cards\' marks; two of one name are refused', () => {
  const focus = {
    snoozeReasons: { a: { name: 'Backend', at: T0 }, b: { name: 'Design', at: T0 } },
    snoozedFor: { 'o/r#1': { reason: 'a', at: T0 }, 'o/r#2': { reason: 'b', at: T0 }, 'o/r#3': { reason: 'b', at: T0 } },
  };
  const reasons = snoozeReasons(focus);
  const ops = editReasonsOps(focus, { names: { a: ' Waiting on backend ', b: 'ignored' }, deleted: ['b'] });

  assert.equal(prefsPatchCheck(ops), '');
  const out = prefsPatchApply({ focus }, ops).focus;

  assert.deepEqual(out.snoozeReasons, { a: { name: 'Waiting on backend', at: T0, color: REASON_COLORS[0] } });
  // A deletion keeps every other reason's color: the one it was drawn in is kept with it on the same save.
  const kept = prefsPatchApply({ focus }, editReasonsOps(focus, { deleted: ['a'] })).focus;

  assert.equal(kept.snoozeReasons.b.color, snoozeReasons(focus).find((r) => r.id === 'b').color);
  assert.equal(snoozeReasons(kept)[0].color, snoozeReasons(focus).find((r) => r.id === 'b').color);
  assert.deepEqual(Object.keys(out.snoozedFor), ['o/r#1']);
  assert.deepEqual(editReasonsOps(focus, { names: { a: 'Backend' } }), [], 'an unchanged name writes nothing');
  assert.equal(editReasonsProblem(reasons, { names: { a: 'design' } }), 'Two reasons are called “Design”.');
  assert.equal(editReasonsProblem(reasons, { names: { a: 'design' }, deleted: ['b'] }), '');
  assert.equal(editReasonsProblem(reasons, { names: { a: '  ' } }), 'A reason needs a name.');
});

test('the menu: the last three reasons one press each and "Snooze with a reason…", before the timed snoozes', () => {
  const reasons = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() }));
  const card = prCard();

  assert.deepEqual(reasonRows(card, reasons).map((r) => r.label), ['Snooze: A', 'Snooze: B', 'Snooze: C', 'Snooze with a reason…']);
  assert.deepEqual(reasonRows({ key: 'c', task: 'agent-plan' }, reasons), []);
  // Before the first reason, nothing to pick: a new one.
  assert.deepEqual(reasonRows(card, []).map((r) => r.label), ['Snooze with a new reason…']);
  const actions = withReasonRows(nextUpRowActions(card), card, reasons.slice(0, 1));
  const ids = actions.menu.map((m) => m.id);

  assert.deepEqual(ids.slice(ids.indexOf('reason:a'), ids.indexOf('reason:a') + 3), ['reason:a', 'reason-pick', 'snooze-1h']);
  // Three groups where there was one: until it changes, for a while, Done.
  const groups = actions.groups.map((g) => g.map((m) => m.id));

  assert.ok(groups.some((g) => g.join() === 'reason:a,reason-pick'));
  assert.ok(groups.some((g) => g.join() === 'snooze-1h,snooze-4h,snooze-tomorrow,snooze-week'));
  assert.ok(groups.some((g) => g.join() === 'done'));
  assert.equal(actions.menu.length, groups.flat().length);
  assert.equal(withReasonRows(nextUpRowActions(card), { key: 'c', task: 'agent-plan' }, reasons).menu.some((m) => m.id === 'reason-pick'), false);
});

test('nextUp: a card snoozed for a reason sleeps until it changes, then is shown again', () => {
  const card = prCard();
  const snoozedFor = { 'o/r#1': { reason: 'r', at: T0, was: fingerprintOf(card, 'me') } };
  const asleep = nextUp([card], { snoozedFor, me: 'me', now: Date.parse(later(1)) });

  assert.equal(asleep.items.length, 0);
  assert.deepEqual(asleep.groups.flatMap((g) => g.snoozed).map((i) => i.key), ['o/r#1']);
  const back = nextUp([prCard({ heardAt: later(2), heardBy: 'ana' })], { snoozedFor, me: 'me', now: Date.parse(later(3)) });

  assert.deepEqual(back.items.map((i) => i.key), ['o/r#1']);
  // My own comment is not news: dev-api's heardAt is someone else's only, so it stays as it was.
  assert.equal(nextUp([prCard()], { snoozedFor, me: 'me' }).items.length, 0);
});

test('the Snoozed section: each reason with its cards, then those snoozed for a while', () => {
  const focus = {
    snoozeReasons: { a: { name: 'Backend', at: T0 } },
    snoozedFor: { 'o/r#1': { reason: 'a', at: later(1) } },
    snoozed: { 'o/r#2': later(60) },
  };
  const groups = snoozedGroups([prCard(), issueCard()], focus);

  assert.deepEqual(groups.map((g) => [g.id, g.items.map((e) => e.item.key)]), [['a', ['o/r#1']], ['~time', ['o/r#2']]]);
  assert.equal(groups[1].items[0].until, later(60));
  assert.deepEqual(snoozedGroups([], focus), []);
});

test('the comment that brought a card back, in one short line, and Done from Snoozed', () => {
  const body = '> Earlier: can you check?\n\nThe **backend** fix is in [#123](https://github.com/o/r/pull/123).\n```\nlog\n```\n<!-- hidden -->![shot](x.png) Please retest.';

  assert.equal(myWorkExcerpt(body), 'The backend fix is in #123. [code] [image] Please retest.');
  assert.equal(myWorkExcerpt('word '.repeat(60)).length <= 161, true);
  assert.match(myWorkExcerpt('word '.repeat(60)), /word…$/);
  assert.equal(myWorkExcerpt(''), '');
  // A template's headings and bold labels are left out; paragraphs are joined with " · ".
  assert.equal(myWorkExcerpt('### Title\nModal closes outside\n\n**Steps**\nPress inside, release outside.'), 'Modal closes outside · Press inside, release outside.');
  const mark = { reason: 'r', at: T0, was: fingerprintOf(prCard(), 'me') };
  const woke = wokeBy(prCard({ heardAt: later(2), heardBy: 'ana', heardText: 'Merged, please retest.' }), mark, 'me');

  assert.equal(wokeExcerpt(woke), 'Merged, please retest.');
  assert.equal(wokeExcerpt(wokeBy(prCard({ pushedAt: later(2) }), mark, 'me')), '');
  // Done: the mark, and both snoozes off, in one save.
  const ops = doneFromSnoozedOps(prCard(), 'o/r#1', T0);

  assert.equal(prefsPatchCheck(ops), '');
  const out = prefsPatchApply({ focus: { snoozed: { 'o/r#1': later(60) }, snoozedFor: { 'o/r#1': mark } } }, ops).focus;

  assert.deepEqual([out.done, out.snoozed, out.snoozedFor], [{ 'o/r#1': T0 }, {}, {}]);
});

test('a bot is never news: its comment is not heard, its review wakes nothing', () => {
  const node = {
    __typename: 'Issue',
    comments: {
      nodes: [
        { createdAt: '2026-12-01T00:00:00Z', url: 'u1', body: 'Please retest.', author: { login: 'ana' } },
        { createdAt: '2026-12-02T00:00:00Z', url: 'u2', body: 'Auto-Retry Failed Run', author: { login: 'github-actions' } },
        { createdAt: '2026-12-02T01:00:00Z', url: 'u3', body: 'Coverage', author: { login: 'codecov[bot]' } },
        // Any bot GitHub names as one, whatever its login (Mergify's merge-queue note).
        { createdAt: '2026-12-02T02:00:00Z', url: 'u4', body: 'Tick the box to add this pull request to the merge queue', author: { __typename: 'Bot', login: 'mergify' } },
        { createdAt: '2026-12-02T03:00:00Z', url: 'u5', body: 'Queued', author: { __typename: 'Bot', login: 'some-new-helper' } },
      ],
    },
  };

  assert.deepEqual([myWorkShow(node, 'me').heardBy, myWorkShow(node, 'me').heardText], ['ana', 'Please retest.']);
  const mark = { reason: 'r', at: T0, was: fingerprintOf(prCard(), 'me') };

  assert.deepEqual(wokeBy(prCard({ reviews: [{ login: 'copilot-pull-request-reviewer', state: 'COMMENTED', at: later(5) }] }), mark, 'me'), []);
});
