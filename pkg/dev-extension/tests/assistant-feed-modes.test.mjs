// Quiet repeats in the Assistant (quiet-runs spec v2, 2026-12-09): routine messages from one source on one day fold into
// one row, or are not shown, by the source's mode; the default folds a busy source; what needs the person never folds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  feedOf, actionsOf, faceOf, sourceOf, routineOf, dayOf, daySay, feedDefaults, feedModeOf, feedSources, feedModesOf, feedModeOps, lastSay,
  alongsideSay, feedSaveSay, weekStartOf, FEED_FEW, FEED_MODES, FEED_MODE_SAY,
} from '../assistant-feed.mjs';
import { prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';

// Local times, so a day is the person's day whatever zone the test runs in.
const at = (d, h, min = 0) => new Date(2026, 11, d, h, min).toISOString();
const NOW = Date.parse(at(9, 15));

/** A workspace-costs run as dev-api writes it (dev-api/assistant-messages.mjs runMessage). */
const cost = (i, when = at(9, 14, i % 60), extra = {}) => ({
  key:     `run:workspace-costs:r${ i }`,
  fp:      'done',
  kind:    'automation-run',
  level:   'fyi',
  title:   'workspace-costs finished on lte-live',
  text:    '$1.00 → $2.00',
  why:     'Your automation, on workspace.cost-update',
  url:     '/dashboard/dev/c/_/workspaces/lte-live',
  subject: { ref: 'lte-live', type: '' },
  source:  { type: 'automation', name: 'workspace-costs', run: `r${ i }` },
  state:   'done',
  result:  `lte-live: $${ 400 + i }.17 (Claude $${ 400 + i }.17, Agy $0.00), row updated.`,
  at:      when,
  updatedAt: when,
  ...extra,
});
/** A routine note from an agent conversation, and one about a pull request, of a kind dev-api may write next. */
const note = (i, extra = {}) => ({
  key: `note:c1:${ i }`, fp: '1', kind: 'conversation-note', level: 'fyi', title: 'Fix 20056', text: `Step ${ i } done`, conversation: 'agent_lte-x-1', workspace: 'lte-x', updatedAt: at(9, 10, i), ...extra,
});
const prNote = (i, extra = {}) => ({
  key: `pr:20015:${ i }`, fp: '1', kind: 'pr-note', level: 'fyi', title: 'New commits', text: 'Fix the thing', url: 'https://github.com/rancher/dashboard/pull/20015', subject: { ref: 'rancher/dashboard#20015', type: 'pr' }, source: { type: 'event', name: 'pr.pushed' }, updatedAt: at(9, 11, i), ...extra,
});
const review = {
  key: 'rancher/dashboard#16021', fp: 'rr|1', kind: 'review-requested', level: 'needs', title: 'Review requested', text: 'Add the thing', url: 'https://github.com/rancher/dashboard/pull/16021', subject: { ref: 'rancher/dashboard#16021', type: 'pr' }, source: { type: 'event', name: 'pr.review-requested' }, updatedAt: at(9, 14, 30),
};
const asking = {
  key: 'conv:agent-7', fp: 'q1', kind: 'agent-asking', level: 'asking', title: 'Review #16021 is asking you', conversation: 'agent-7', live: true, updatedAt: at(9, 14, 40),
};

const sectionKeys = (feed, id) => (feed.sections.find((s) => s.id === id)?.items || []).map((m) => m.key);
const rowsOf = (feed) => feed.sections.flatMap((s) => s.items);

test('a source is one automation, one conversation, or one pull request or issue; routine is finished or informational', () => {
  assert.deepEqual(sourceOf(cost(1)), { key: 'automation:workspace-costs', kind: 'automation', name: 'workspace-costs' });
  assert.deepEqual(sourceOf(note(1)), { key: 'conversation:agent_lte-x-1', kind: 'conversation', name: 'Fix 20056' });
  assert.deepEqual(sourceOf(prNote(1)), { key: 'ref:rancher/dashboard#20015', kind: 'ref', name: 'dashboard#20015' });
  assert.equal(sourceOf(asking).name, 'Review #16021', 'an agent asking: its conversation, by name');
  assert.equal(sourceOf({ kind: 'x', subject: { ref: 'lte-live' } }), null, 'a workspace is no source of its own');
  assert.equal(routineOf(cost(1)), true);
  for (const [what, m] of [['a failure', cost(1, undefined, { state: 'failed', level: 'needs' })], ['a failed run marked fyi', cost(1, undefined, { state: 'failed' })], ['an agent asking', asking], ['a review request', review], ['one waiting on the person', cost(1, undefined, { state: 'waiting', level: 'needs' })], ['a pick', { kind: 'suggestion', level: 'idea' }]]) {
    assert.equal(routineOf(m), false, what);
  }
});

test('each mode, for each kind of source: every row, one row a day, or none', () => {
  for (const [kind, make] of [['automation', cost], ['conversation', note], ['ref', prNote]]) {
    const messages = [3, 2, 1].map((i) => make(i));
    const key = sourceOf(messages[0]).key;
    const each = feedOf(messages, {}, NOW, { modes: { [key]: 'each' } });
    const day = feedOf(messages, {}, NOW, { modes: { [key]: 'day' } });
    const quiet = feedOf(messages, {}, NOW, { modes: { [key]: 'quiet' } });

    assert.deepEqual(sectionKeys(each, 'today'), messages.map((m) => m.key), `${ kind }: Show each is every message its own row`);
    assert.equal(rowsOf(day).length, 1, `${ kind }: One row a day is one row`);
    assert.deepEqual(rowsOf(day)[0].group.items.map((m) => m.key), messages.map((m) => m.key), `${ kind }: holding all three, newest first`);
    assert.equal(day.shown.length, 3, `${ kind }: every message in it is shown, so it is marked seen`);
    assert.deepEqual(quiet.sections, [], `${ kind }: Only what needs me shows none of them`);
    assert.deepEqual(quiet.shown, [], `${ kind }: and none is counted or marked seen`);
  }
});

test('a folded row says the source, how many, the last result and opens the source; a day of one is left as it is', () => {
  const feed = feedOf([cost(3), cost(2), cost(1)], {}, NOW, { modes: { 'automation:workspace-costs': 'day' } });
  const row = rowsOf(feed)[0];

  assert.deepEqual(faceOf(row), {
    title: 'workspace-costs', lead: 'ran 3 times today · last: lte-live $403.17', automation: '', ref: '', url: '', note: '',
  });
  assert.deepEqual(actionsOf(row), [{ id: 'open-runs', label: 'See its runs', automation: 'workspace-costs' }]);
  assert.equal(row.updatedAt, cost(3).updatedAt, 'it is as new as its newest');
  assert.deepEqual(actionsOf(rowsOf(feedOf([note(2), note(1)], {}, NOW, { modes: { 'conversation:agent_lte-x-1': 'day' } }))[0]).map((a) => a.id), ['open-conversation']);
  const pr = rowsOf(feedOf([prNote(2), prNote(1)], {}, NOW, { modes: { 'ref:rancher/dashboard#20015': 'day' } }))[0];

  assert.equal(faceOf(pr).lead, '2 updates today · last: Fix the thing');
  assert.equal(actionsOf(pr)[0].label, 'Open on GitHub', 'a pull request opens as its newest message would');
  assert.deepEqual(rowsOf(feedOf([cost(1)], {}, NOW, { modes: { 'automation:workspace-costs': 'day' } })).map((m) => m.key), [cost(1).key], 'one message: no fold');
  assert.equal(lastSay({ result: 'Fix #20056 in lte-issue-20056 took its first message.' }), 'Fix #20056 in lte-issue-20056 took its first message');
  assert.equal(lastSay({ kind: 'automation-run', text: 'x'.repeat(80) }).length, 60, 'a long title is cut');
});

test('the default: Show each, and One row a day for a source with more than a few routine messages on one day', () => {
  const few = Array.from({ length: FEED_FEW }, (_, i) => cost(i));
  const more = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i));

  assert.deepEqual(feedDefaults(few, NOW), {});
  assert.deepEqual(feedDefaults(more, NOW), { 'automation:workspace-costs': 'day' });
  assert.equal(rowsOf(feedOf(few, {}, NOW)).length, FEED_FEW, `${ FEED_FEW } a day: each its own row`);
  assert.equal(rowsOf(feedOf(more, {}, NOW)).length, 1, `${ FEED_FEW + 1 } a day: folded without anyone setting it`);
  assert.equal(rowsOf(feedOf(more, {}, NOW, { modes: { 'automation:workspace-costs': 'each' } })).length, FEED_FEW + 1, 'the person\'s Show each wins');
  const busyLastWeek = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i, at(4, 10, i)));
  const longAgo = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i, at(1, 10, i)));

  assert.deepEqual(feedDefaults([cost(99), ...busyLastWeek], NOW), { 'automation:workspace-costs': 'day' }, 'a busy day in the last week counts, so it does not unfold each morning');
  assert.deepEqual(feedDefaults(longAgo, NOW), {}, 'one more than a week ago does not');
  assert.deepEqual(feedDefaults(Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i, undefined, { state: 'failed', level: 'needs' })), NOW), {}, 'failures are not routine, and do not count');
  assert.equal(feedModeOf('automation:x', { 'automation:x': 'bogus' }, {}), 'each', 'a value that is no mode is not one');
});

test('a failure, an agent asking, a review request and Needs you are never folded or hidden', () => {
  // On another workspace: a failure's own card takes the runs on the same subject as its "alongside" lines, as before.
  const failed = cost(7, at(9, 14, 50), {
    state: 'failed', level: 'needs', key: 'run:workspace-costs:failed', subject: { ref: 'lte-other', type: '' },
  });
  const failedOld = cost(8, at(9, 9), { state: 'failed', level: 'fyi', key: 'run:workspace-costs:failed-fyi', resolvedAt: at(9, 9, 5) });
  const messages = [asking, review, failed, cost(3), cost(2), cost(1), failedOld];
  const everything = {
    'automation:workspace-costs': 'quiet', 'conversation:agent-7': 'quiet', 'ref:rancher/dashboard#16021': 'quiet',
  };
  const quiet = feedOf(messages, {}, NOW, { modes: everything });

  assert.deepEqual(sectionKeys(quiet, 'now'), [asking.key, review.key, failed.key], 'Needs you is as it was');
  assert.deepEqual(sectionKeys(quiet, 'earlier'), [failedOld.key], 'a failure done elsewhere still has its row');
  assert.deepEqual(sectionKeys(quiet, 'today'), [], 'only the routine runs went');
  const day = feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': 'day', 'ref:rancher/dashboard#16021': 'day' } });

  assert.deepEqual(sectionKeys(day, 'now'), [asking.key, review.key, failed.key]);
  assert.equal(sectionKeys(day, 'today').length, 1, 'the routine runs fold');
  assert.equal(rowsOf(day).find((m) => m.group).group.items.some((m) => m.state === 'failed'), false, 'and no failure is in the fold');
  const resolvedReview = { ...review, resolvedAt: at(9, 14, 45) };

  assert.deepEqual(sectionKeys(feedOf([resolvedReview], {}, NOW, { modes: { 'ref:rancher/dashboard#16021': 'quiet' } }), 'earlier'), [review.key], 'a review request done elsewhere keeps its row');
});

test('a day ends at the person\'s midnight: two days, two rows, the older one said by its day', () => {
  const late = [cost(1, at(8, 23, 58)), cost(2, at(8, 23, 59))];
  const early = [cost(3, at(9, 0, 1)), cost(4, at(9, 0, 2))];
  const morning = Date.parse(at(9, 9));
  const feed = feedOf([...early.reverse(), ...late.reverse()], {}, morning, { modes: { 'automation:workspace-costs': 'day' } });
  const rows = rowsOf(feed);

  assert.equal(dayOf(at(8, 23, 59)), '2026-12-08');
  assert.equal(dayOf(at(9, 0, 1)), '2026-12-09');
  assert.deepEqual(rows.map((r) => faceOf(r).lead.split(' · ')[0]), ['ran 2 times today', 'ran 2 times yesterday']);
  assert.deepEqual(sectionKeys(feed, 'today').length, 2, 'both in the last day, so both in Today');
  assert.equal(daySay('2026-12-07', morning), 'on Mon, Dec 7');
  const nextWeek = Date.parse(at(10, 1));

  assert.deepEqual(feedOf([cost(5, at(8, 12)), cost(6, at(8, 13))], {}, nextWeek, { modes: { 'automation:workspace-costs': 'day' } }).sections.map((s) => s.id), ['earlier'], 'past the last day: Earlier');
});

test('the badge counts a folded row once, and nothing a source\'s mode does not show', () => {
  const messages = [cost(3), cost(2), cost(1), prNote(1)];

  assert.equal(feedOf(messages, {}, NOW).badge.count, 4);
  assert.equal(feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': 'day' } }).badge.count, 2);
  assert.deepEqual(feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': 'quiet' } }).badge, { count: 1, tone: 'neutral', pulse: true });
  assert.deepEqual(feedOf([cost(1)], {}, NOW, { modes: { 'automation:workspace-costs': 'quiet' } }).badge, { count: 0, tone: 'neutral', pulse: false });
});

test('a mode is saved in the person\'s preferences and read back, and a reset puts the default back', () => {
  const ops = feedModeOps('automation:workspace-costs', 'quiet');

  assert.deepEqual(ops, [{ op: 'set', path: 'focus.feedModes.automation:workspace-costs', value: 'quiet' }]);
  assert.equal(prefsPatchCheck(ops), '', 'dev-api takes it');
  const saved = prefsFromStored(prefsPatchApply({ focus: { snoozed: { a: 'x' } } }, ops));

  assert.deepEqual(feedModesOf(saved), { 'automation:workspace-costs': 'quiet' }, 'and the page reads it back');
  assert.deepEqual(saved.focus.snoozed, { a: 'x' }, 'beside the snoozes, which it leaves alone');
  const ref = feedModeOps('ref:rancher/dashboard#20015', 'day');

  assert.equal(prefsPatchCheck(ref), '', 'a source key with a slash and a hash is one key');
  const reset = feedModeOps('automation:workspace-costs', '');

  assert.deepEqual(reset, [{ op: 'delete', path: 'focus.feedModes.automation:workspace-costs' }]);
  assert.equal(prefsPatchCheck(reset), '');
  assert.deepEqual(feedModesOf(prefsFromStored(prefsPatchApply(saved, reset))), {});
  assert.deepEqual(feedModesOf({ focus: { feedModes: { a: 'day', b: 'loud', c: 3 } } }), { a: 'day' }, 'what is not a mode is not read');
  assert.deepEqual(FEED_MODES.map((m) => FEED_MODE_SAY[m]), ['Show each', 'One row a day', 'Only what needs me']);
});

test('the Feed list: every source of the last week and every one set, the busiest first, its mode and whose it is', () => {
  const busy = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i));
  const list = feedSources([...busy, note(1), prNote(1), review, cost(50, at(1, 10), { source: { type: 'automation', name: 'old-one' } })], { 'conversation:agent_lte-x-1': 'quiet', 'automation:gone': 'each' }, NOW);

  assert.deepEqual(list.map((s) => [s.key, s.mode, s.saved, s.week]), [
    ['automation:workspace-costs', 'day', false, FEED_FEW + 1],
    ['ref:rancher/dashboard#20015', 'each', false, 1],
    ['conversation:agent_lte-x-1', 'quiet', true, 1],
    ['automation:gone', 'each', true, 0],
  ]);
  assert.equal(list.find((s) => s.key === 'automation:gone').name, 'gone', 'one set and not seen this week is still listed, so it can be reset');
});

test('no Open on GitHub on a row with nothing on GitHub: a cost update opens its automation\'s runs', () => {
  assert.deepEqual(actionsOf(cost(1)), [{ id: 'open-runs', label: 'See its runs', automation: 'workspace-costs' }]);
  const onPr = cost(1, undefined, { url: 'https://github.com/rancher/dashboard/issues/20056', subject: { ref: 'rancher/dashboard#20056' } });

  assert.deepEqual(actionsOf(onPr).map((a) => a.label), ['Open on GitHub'], 'a run on an issue keeps its GitHub button');
  assert.deepEqual(actionsOf({ kind: 'x', url: '/dashboard/somewhere', subject: { ref: 'lte-live' } }), [], 'nothing on GitHub and no source: no button');
  assert.deepEqual(actionsOf({ kind: 'x', url: 'https://github.com/rancher/dashboard/pull/1', subject: { ref: 'rancher/dashboard#1' } }).map((a) => a.id), ['open-url']);
});

// The review of 2026-12-09 (quiet-runs review, 1, 4, 5).

test('the runs said under a Needs you item follow their source\'s mode; the failure itself always shows', () => {
  const failed = cost(999, at(9, 14, 59), { state: 'failed', level: 'needs', key: 'run:workspace-costs:failed' });
  const finished = Array.from({ length: 216 }, (_, i) => cost(i, at(9, 10 + Math.floor(i / 60), i % 60)));
  const running = cost(500, at(9, 14, 58), {
    key: 'run:workspace-costs:running', state: 'running', fp: 'running', result: '',
  });
  const elsewhere = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(600 + i, at(9, 12, i), { subject: { ref: 'lte-other', type: '' } }));
  const messages = [failed, running, ...finished, ...elsewhere];
  const card = (feed) => feed.sections.find((s) => s.id === 'now').items.find((m) => m.key === failed.key);
  const lines = (feed) => card(feed).alongside;

  for (const mode of ['each', 'day', 'quiet']) {
    const feed = feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': mode } });

    assert.deepEqual(sectionKeys(feed, 'now'), [failed.key], `${ mode }: the failure is in Needs you`);
    assert.equal(rowsOf(feed).some((m) => m.subject?.ref === 'lte-live' && m.key !== failed.key), false, `${ mode }: its runs are not rows of their own`);
    assert.equal(lines(feed)[0].key, running.key, `${ mode }: a run still under way is said as it is`);
  }
  const each = feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': 'each' } });

  assert.equal(lines(each).length, 217, 'Show each: a line a run, as before');
  assert.deepEqual(alongsideSay(lines(each)[1]), { words: 'Your workspace-costs automation finished', action: 'Read the run' });
  const day = feedOf(messages, {}, NOW);

  assert.equal(lines(day).length, 2, 'One row a day (the default here): the running run and one line for the finished');
  assert.deepEqual({ ...lines(day)[1] }, {
    key: `${ failed.key }/group:automation:workspace-costs|2026-12-09|`, automation: 'workspace-costs', state: 'done', count: 216, day: 'today', same: true,
  });
  assert.deepEqual(alongsideSay(lines(day)[1]), { words: 'and 216 finished runs today', action: 'See its runs' });
  assert.deepEqual(alongsideSay({ ...lines(day)[1], automation: 'review-new-commits', same: false, count: 3 }), {
    words: 'Your review-new-commits automation finished 3 times today', action: 'See its runs',
  }, 'under an item of something else, the line names its automation');
  assert.notEqual(lines(day)[1].key, rowsOf(day).find((m) => m.group)?.key, 'its key is not the Today row\'s of the same source and day');
  assert.equal(sectionKeys(day, 'today').length, 1, 'the same source\'s runs elsewhere still fold in Today');
  const quiet = feedOf(messages, {}, NOW, { modes: { 'automation:workspace-costs': 'quiet' } });

  assert.deepEqual(lines(quiet).map((a) => a.key), [running.key], 'Only what needs me: no finished run is said');
  assert.equal(quiet.shown.some((m) => m.key === finished[0].key), false, 'and none is shown, so none is marked seen or counted');
});

test('a held item\'s folded line is one piece of news in the badge, and its quiet runs none', () => {
  // A review request the board holds out of the person's turn (`theirs`) keeps its runs as lines, and counts as news.
  const runs = Array.from({ length: FEED_FEW + 2 }, (_, i) => cost(i, at(9, 14, 30 - i), {
    key: `run:review-new-commits:r${ i }`, title: 'review-new-commits finished', subject: review.subject, source: { type: 'automation', name: 'review-new-commits', run: `r${ i }` },
  }));
  const badge = (modes) => feedOf([review, ...runs], {}, NOW, { sectionOf: () => 'theirs', modes }).badge.count;

  assert.equal(badge({ 'automation:review-new-commits': 'each' }), 1 + runs.length, 'Show each: the item and each run');
  assert.equal(badge({}), 2, 'One row a day (its default): the item and one line');
  assert.equal(badge({ 'automation:review-new-commits': 'quiet' }), 1, 'Only what needs me: the item alone');
});

test('a run still under way is not routine: it keeps a row of its own until it has finished', () => {
  for (const state of ['requested', 'starting', 'running', 'waiting']) {
    assert.equal(routineOf(cost(1, undefined, { state, fp: state, result: '' })), false, state);
  }
  // Newest first, as dev-api sends them.
  const done = Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i, at(9, 13, i))).reverse();
  const running = cost(99, at(9, 14, 50), {
    key: 'run:workspace-costs:running', state: 'running', fp: 'running', result: '',
  });
  const feed = feedOf([running, ...done], {}, NOW);

  assert.deepEqual(sectionKeys(feed, 'today'), [running.key, 'group:automation:workspace-costs|2026-12-09|'], 'the running run, then the fold');
  assert.equal(rowsOf(feed)[0].feed, null, 'a running run has no mode menu');
  assert.equal(faceOf(rowsOf(feed)[1]).lead, `ran ${ FEED_FEW + 1 } times today · last: lte-live $405.17`, 'the fold says the newest finished run');
  assert.deepEqual(feedDefaults([running, ...done.slice(0, FEED_FEW)], NOW), {}, 'nor does it count toward the default');
});

test('the last week is the last seven local days, so the default holds all day', () => {
  const busy = (d, h) => Array.from({ length: FEED_FEW + 1 }, (_, i) => cost(i, at(d, h, i)));
  const on = (d, h, min = 0) => Date.parse(at(d, h, min));

  assert.equal(weekStartOf(on(9, 15)), '2026-12-03');
  assert.equal(weekStartOf(on(9, 0, 1)), '2026-12-03', 'from the first minute of the day');
  assert.equal(weekStartOf(on(1, 12)), '2026-11-25', 'across a month');
  // A busy afternoon eight days back: a rolling 168 hours would count it until 14:00 and not after.
  for (const when of [on(9, 0, 30), on(9, 13, 59), on(9, 14, 1), on(9, 23, 30)]) {
    assert.deepEqual(feedDefaults(busy(2, 14), when), {}, `the 2nd is not in the week of the 9th (${ new Date(when).getHours() }h)`);
  }
  for (const when of [on(8, 0, 30), on(8, 23, 30)]) {
    assert.deepEqual(feedDefaults(busy(2, 14), when), { 'automation:workspace-costs': 'day' }, 'and is in the week of the 8th, all day');
  }
  assert.deepEqual(feedDefaults(busy(3, 0), on(9, 23, 59)), { 'automation:workspace-costs': 'day' }, 'the first minute of the 3rd is in it');
  assert.equal(feedSources(busy(2, 14), {}, on(9, 0, 30)).length, 0, 'the Feed list counts the same days');
  assert.equal(feedSources(busy(3, 9), {}, on(9, 23, 30))[0].week, FEED_FEW + 1);
});

test('a refused save of a mode is said in a line: a service that does not know the field, or the refusal\'s first words', () => {
  const unknown = new Error('ops[0]: "focus.feedModes.automation:workspace-costs" is not a preference: one of defaultRancher, cli, or a map\'s <field>.<key>');

  assert.equal(feedSaveSay(unknown), 'Couldn\'t save this: the Workbench service does not know this setting yet');
  assert.equal(feedSaveSay(new Error('Failed to fetch')), 'Couldn\'t save this: Failed to fetch');
  assert.equal(feedSaveSay(new Error('HTTP 503')), 'Couldn\'t save this: HTTP 503');
  assert.equal(feedSaveSay(undefined), 'Couldn\'t save this: no answer');
  assert.ok(feedSaveSay(new Error('x'.repeat(200))).length <= 'Couldn\'t save this: '.length + 80, 'a long refusal is cut');
});
