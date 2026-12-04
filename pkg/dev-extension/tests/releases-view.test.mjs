/**
 * The Releases page's words and positions (releases-view.mjs) and the dates memory's one-time seed
 * (scripts/releases-seed.mjs), on fixtures/releases/answer.json as of 2026-12-04.
 *
 * `node --test pkg/dev-extension/tests/releases-view.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releasesActiveOf, releasesCheckAll, releasesFacts } from '../releases-model.mjs';
import {
  releasesChips, releasesHeaderLine, releasesInMonth, releasesLede, releasesListRows, releasesMilestonePill, releasesMonth,
  releasesBadge, releasesNext30, releasesPanel, releasesProblems, releasesStepsDone, releasesTimeline, releasesWindow,
} from '../releases-view.mjs';
import { releasesSeedFrom } from '../../../scripts/releases-seed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const answer = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'releases', 'answer.json'), 'utf8'));
const TODAY = '2026-12-04';
const checked = releasesCheckAll(answer, TODAY);
const facts = releasesFacts(answer);
// GitHub down: step 3's setting.go comes from the same GraphQL answer, so dev-api sends no step 3 either.
const githubDown = (a, extra = {}) => ({ ...a, github: { data: null, errors: ['x'] }, step3: {}, ...extra });
const shownIn = (timeline) => checked.filter((c) => timeline.shown.includes(c.release.version));

test('the window starts the first of last month, so every range has today near its left', () => {
  const six = releasesWindow(TODAY, 6);

  assert.deepEqual([six.start, six.end, six.label], ['2026-11-01', '2027-05-01', 'Nov 2026 \u2013 Apr 2027']);
  assert.equal(six.columns.length, 6);
  assert.ok(Math.abs(six.columns.reduce((sum, c) => sum + c.width, 0) - 100) < 1e-9, 'the months fill the track');
  for (const months of [3, 6, 12]) {
    const w = releasesWindow(TODAY, months);

    assert.ok(w.start <= TODAY && TODAY < w.end, `${ months } months include today`);
  }
  assert.deepEqual([releasesWindow(TODAY, 3).label, releasesWindow(TODAY, 12).label], ['Nov 2026 \u2013 Jan 2027', 'Nov 2026 \u2013 Oct 2027']);
  assert.equal(releasesWindow('2027-01-15', 6).start, '2026-12-01', 'across a year');
});

test('the header counts the releases the view shows, and the chips add up to it', () => {
  const window = releasesWindow(TODAY, 6);
  const timeline = releasesTimeline(checked, window, TODAY, 'v2.16.0');

  assert.equal(releasesActiveOf(checked, TODAY).release.version, 'v2.16.0');
  assert.deepEqual(timeline.shown, ['v2.16.0', 'v2.16.1'], 'v2.16.0 is drawn cut at the left edge');
  assert.equal(releasesHeaderLine(timeline.shown.length, window), '2 releases \u00b7 Rancher Dashboard \u00b7 Nov 2026 \u2013 Apr 2027');
  const chips = releasesChips(shownIn(timeline));

  assert.deepEqual(chips.map((c) => c.label), ['1 on track', '1 behind']);
  assert.equal(chips.reduce((sum, c) => sum + c.count, 0), timeline.shown.length);
  assert.deepEqual(releasesChips(checked).map((c) => c.label), ['1 on track', '1 behind', '4 done'], 'the list counts every release');
  const unknown = releasesCheckAll(githubDown(answer), TODAY);

  // v2.16.1 has nothing due yet, so nothing unread can make it late.
  assert.deepEqual(releasesChips(unknown).map((c) => `${ c.label } ${ c.tone }`), ['1 on track done', '5 unknown unknown'], 'Unknown gets a chip of its own');
  const inMonth = releasesInMonth(checked, '2026-12');
  const parts = {
    shown: 2, window, all: checked.length, month: 'Dec 2026', inMonth: inMonth.length,
  };

  assert.deepEqual(inMonth, ['v2.16.1']);
  assert.equal(releasesLede('timeline', parts), releasesHeaderLine(2, window));
  assert.equal(releasesLede('list', parts), '6 releases \u00b7 Rancher Dashboard \u00b7 from v2.15.0', 'the list is every release');
  assert.equal(releasesLede('calendar', parts), '1 release \u00b7 Rancher Dashboard \u00b7 Dec 2026');
});

test('a bar starts on its first milestone, its version beside it and a warning icon when it is not on track', () => {
  const timeline = releasesTimeline(checked, releasesWindow(TODAY, 6), TODAY, 'v2.16.0');
  const lanes = Object.fromEntries(timeline.rows.map((r) => [r.id, r.lanes.map((l) => l.map((b) => b.id))]));

  // v2.16.0's label follows its GA and v2.16.1's comes before its bug complete: they do not fit one lane.
  assert.deepEqual(lanes, { 2.16: [['v2.16.0'], ['v2.16.1']] });
  const [[v2160], [v2161]] = timeline.rows[0].lanes;

  assert.deepEqual([v2160.tone, v2160.icon, v2160.selected, v2160.clipStart, v2160.labelAt], ['error', 'icon-warning', true, true, 'end']);
  assert.deepEqual([v2160.end.kind, v2160.extension], ['passed', null], 'tagged after GA: passed, no extension');
  assert.deepEqual(v2160.marks.map((m) => `${ m.label } ${ m.kind }`), ['CF passed', 'RC passed'], 'marks before the window are left out');
  assert.deepEqual([v2161.tone, v2161.icon, v2161.clipStart, v2161.labelAt], ['done', '', false, 'start']);
  assert.ok(Math.abs(v2161.left - (26 / 181) * 100) < 1e-9, 'its box starts on Nov 27, its bug complete');
  assert.equal(timeline.today.label, 'Today \u00b7 Dec 4');
  assert.deepEqual(timeline.rows.map((r) => [r.title, r.sub]), [['v2.16', 'Rancher Dashboard']], 'a row is a release line');
  const finished = releasesTimeline(checked, releasesWindow('2026-10-20', 6), '2026-10-20', '');

  assert.ok(finished.rows.flatMap((r) => r.lanes.flat()).filter((b) => /^v2\.15\./.test(b.id)).every((b) => b.tone === 'finished' && !b.icon), 'finished bars are drawn quieter');
  const untagged = checked.map((c) => (c.release.version === 'v2.16.1' ? {
    ...c, milestones: c.milestones.map((m) => (m.short === 'GA' ? { ...m, state: 'late', lateBy: 6 } : m)),
  } : c));
  const late = releasesTimeline(untagged, releasesWindow(TODAY, 6), '2026-12-21', '').rows[0].lanes[1][0];

  assert.equal(late.extension.label, '+6d');
  assert.ok(late.extension.width > 0);
  assert.ok(late.labelLeft >= late.extension.left + late.extension.width - 1e-9, 'an end label would follow the late run');
});

/** Releases of one line, `gap` days apart, each with a bug complete, a code freeze `freeze` days later and GA. */
function releasesRun(count, gap, freeze = 10) {
  return Array.from({ length: count }, (_, i) => {
    const day = (n) => new Date(Date.UTC(2026, 11, 1 + (i * gap) + n)).toISOString().slice(0, 10);

    return {
      release:    { version: `v2.17.${ i }`, dates: { bugComplete: day(0), codeFreeze: day(freeze), tentativeRelease: day(freeze + 6) } },
      status:     'planned',
      milestones: [
        { key: 'bugComplete', short: 'BC', name: 'Bug complete', date: day(0), state: 'upcoming' },
        { key: 'codeFreeze', short: 'CF', name: 'Code freeze', date: day(freeze), state: 'upcoming' },
        { key: 'tentativeRelease', short: 'GA', name: 'General availability', date: day(freeze + 6), state: 'upcoming' },
      ],
    };
  });
}

test('lanes are packed against the track as drawn: what fits beside each other at 800px does not at 450px', () => {
  const run = releasesRun(4, 40);
  const window = releasesWindow('2026-12-04', 6);
  const lanesAt = (px) => releasesTimeline(run, window, '2026-12-04', '', px).rows[0].lanes.length;

  assert.equal(lanesAt(800), 1, 'forty days apart: each label fits in the gap');
  assert.ok(lanesAt(450) > 1, 'the same gap is too narrow for a label');
  assert.equal(lanesAt(0), lanesAt(800), 'not measured yet: the 800px default');
  // A bar takes its box and its 84px label, before the box or after its end.
  const extent = (b, px) => (b.labelAt === 'end' ? [b.left / 100 * px, b.labelLeft / 100 * px + 84] : [b.left / 100 * px - (b.labelAt === 'start' ? 84 : 0), (b.left + b.width) / 100 * px]);

  for (const px of [450, 600, 700, 1100]) {
    for (const lane of releasesTimeline(run, window, '2026-12-04', '', px).rows[0].lanes) {
      for (let i = 1; i < lane.length; i += 1) {
        assert.ok(extent(lane[i], px)[0] >= extent(lane[i - 1], px)[1], `${ px }px: ${ lane[i].id } and its label clear ${ lane[i - 1].id }'s`);
      }
    }
  }
});

test('a mark\'s label is dropped when the next one is closer than 16px, GA\'s kept first, and its name stays', () => {
  const [close] = releasesRun(1, 0, 4);
  const at = (months, px) => {
    const bar = releasesTimeline([close], releasesWindow('2026-12-04', months), '2026-12-04', '', px).rows[0].lanes[0][0];

    return [...bar.marks.map((m) => m.label), bar.end.label];
  };

  // Four days at 12 months on 800px is under 9px; at three months it is about 35px.
  assert.deepEqual(at(12, 800), ['BC', '', 'GA'], 'code freeze sits on BC\'s label, and GA\'s six days on is kept');
  assert.deepEqual(at(3, 800), ['BC', 'CF', 'GA']);
  const bar = releasesTimeline([close], releasesWindow('2026-12-04', 12), '2026-12-04', '', 800).rows[0].lanes[0][0];

  assert.ok(bar.marks.every((m) => m.title), 'a mark without a label still names itself');
  const [crowded] = releasesRun(1, 0, 1);

  assert.deepEqual(releasesTimeline([crowded], releasesWindow('2026-12-04', 12), '2026-12-04', '', 800).rows[0].lanes[0][0].end.label, 'GA', 'GA keeps its label over a code freeze beside it');
});

test('a milestone says what is known of it: tagged, passed with proof, or only that its date passed', () => {
  const pill = (m) => releasesMilestonePill(m).word;

  assert.equal(pill({ key: 'tentativeRelease', state: 'passed', checked: true }), 'Tagged');
  assert.equal(pill({ key: 'codeFreeze', state: 'passed', checked: true }), 'Frozen');
  assert.equal(pill({ key: 'featureComplete', state: 'passed', checked: false }), 'Date passed');
  assert.equal(pill({ key: 'codeFreeze', state: 'unknown', checked: true }), 'Unknown');
});

test('Unknown has one look everywhere, and it is not the dashed look of what is still to come', () => {
  const down = releasesCheckAll(githubDown(answer), TODAY);
  const panel = releasesPanel(down.find((c) => c.release.version === 'v2.16.0'), releasesFacts(githubDown(answer)), TODAY);
  const unknownTones = [
    panel.tone, releasesChips(down).find((c) => c.status === 'unknown').tone, panel.groups.flatMap((g) => g.steps).find((s) => s.word === 'Unknown').tone,
    releasesMilestonePill({ key: 'codeFreeze', state: 'unknown' }).tone, panel.versions[0].badges.find((b) => / \?$/.test(b.text)).tone,
  ];

  assert.deepEqual([...new Set(unknownTones)], ['unknown']);
  const v2161 = releasesPanel(checked.find((c) => c.release.version === 'v2.16.1'), facts, TODAY);
  const toCome = [releasesChips([{ status: 'planned' }])[0].tone, v2161.milestones.find((m) => m.word === 'Upcoming').tone, v2161.groups.flatMap((g) => g.steps).find((s) => s.word === 'Waiting').tone];

  assert.deepEqual([...new Set(toCome)], ['outline'], 'Planned, Upcoming and Waiting are all still to come');
  assert.deepEqual(releasesBadge('unknown'), { tone: 'muted', outline: false, unknown: true });
  assert.deepEqual(releasesBadge('outline'), { tone: 'muted', outline: true, unknown: false });
  assert.deepEqual(releasesBadge('error'), { tone: 'error', outline: false, unknown: false });
});

test('Next 30 days, the month and the list say the same dates, the list only dates still to come', () => {
  assert.deepEqual(releasesNext30(checked, TODAY).map((r) => `${ r.day } ${ r.name } ${ r.version } ${ r.word }`), [
    'Dec 9 Code freeze v2.16.1 Upcoming', 'Dec 15 General availability v2.16.1 Upcoming',
  ]);
  const month = releasesMonth('2026-12', checked, TODAY);

  assert.equal(month.weeks[0][0].date, '2026-11-29', 'weeks start on Sunday');
  assert.ok(month.weeks.every((w) => w.length === 7));
  const items = month.weeks.flat().filter((d) => d.items.length).map((d) => `${ d.day } ${ d.items.map((i) => `${ i.label } ${ i.mark } ${ i.shape } ${ i.value }`).join(', ') }`);

  assert.deepEqual(items, ['9 CF v2.16.1 upcoming diamond v2.16.1', '15 GA v2.16.1 upcoming dot v2.16.1'], 'each item draws its mark and selects its release');
  assert.equal(month.weeks.flat().find((d) => d.today).date, TODAY);
  const late = checked.map((c) => (c.release.version === 'v2.16.1' ? { ...c, milestones: c.milestones.map((m) => (m.short === 'CF' ? { ...m, state: 'late' } : m)) } : c));
  const lateItem = releasesMonth('2026-12', late, TODAY).weeks.flat().find((d) => d.day === 9 && d.inMonth).items[0];

  assert.deepEqual([lateItem.mark, lateItem.icon, lateItem.tone], ['late', 'icon-warning', 'error'], 'late is a mark and an icon, not a color alone');
  // The active release first, then the ones to come in order, then the finished ones, newest first.
  assert.deepEqual(releasesListRows(checked, TODAY, 'v2.16.0').map((r) => `${ r.version } ${ r.word } ${ r.stepsDone } ${ r.next || '-' } ${ r.finished ? 'finished' : 'open' }`), [
    'v2.16.0 Behind 6 of 7 steps - open', 'v2.16.1 On track 0 of 3 steps CF Dec 9 open', 'v2.15.3 Done 3 of 3 steps - finished',
    'v2.15.2 Done 3 of 3 steps - finished', 'v2.15.1 Done 3 of 3 steps - finished', 'v2.15.0 Done 7 of 7 steps - finished',
  ]);
  const ahead = (version, ga, status = 'planned') => ({
    release: { version, dates: { tentativeRelease: ga } }, status, steps: [], milestones: [{ key: 'tentativeRelease', short: 'GA', date: ga, state: 'upcoming' }],
  });
  const order = releasesListRows([
    ahead('v2.17.0', '2027-02-02'), ahead('v2.16.2', '2027-01-12'), ahead('v2.16.1', '2026-12-15', 'on-track'), ahead('v2.15.9', '2026-11-30', 'behind'),
    ahead('v2.15.6', '2026-10-05', 'unknown'), ahead('v2.15.7', '2026-11-02', 'unknown'), ahead('v2.17.1', '2027-03-02', 'unknown'),
    ahead('v2.16.4', TODAY, 'unknown'), ahead('v2.15.8', '2026-10-30', 'done'),
  ], TODAY, 'v2.16.1');

  assert.deepEqual(order.map((r) => r.version), ['v2.16.1', 'v2.15.9', 'v2.16.4', 'v2.16.2', 'v2.17.0', 'v2.17.1', 'v2.15.7', 'v2.15.6', 'v2.15.8'],
    'Behind by its GA before the ones to come; an Unknown whose GA is today or later with them; only those past their GA that could not be read after them, newest first');
  const dec20 = releasesCheckAll(answer, '2026-12-20');
  const active = releasesActiveOf(dec20, '2026-12-20').release.version;

  assert.deepEqual(releasesListRows(dec20, '2026-12-20', active).filter((r) => !r.finished).map((r) => `${ r.version } ${ r.word }`), ['v2.16.0 Behind', 'v2.16.1 Behind'],
    'on Dec 20 v2.16.1 is Behind and comes right after the active release');
});

test('month headers take the one form the narrowest month holds, and keep the whole name to be read', () => {
  const w12 = releasesWindow(TODAY, 12);
  const labels = (px, w = w12) => releasesTimeline(checked, w, TODAY, '', px).columns.map((c) => c.label).slice(0, 5).join(' ');

  assert.equal(labels(1168), 'Nov 2026 Dec 2026 Jan 2027 Feb 2027 Mar 2027', 'February is 90px');
  assert.equal(labels(698), 'Nov Dec Jan ’27 Feb Mar', '12 months at 1280 with the Assistant open: February is 54px');
  assert.equal(labels(640), 'Nov Dec Jan ’27 Feb Mar', 'February is 49px, January 54px: January keeps its year');
  assert.equal(labels(600), 'Nov Dec ’27 Feb Mar', 'January is 51px: the year alone');
  assert.equal(labels(442), 'N D ’27 F M', '12 months at 1024 with the Assistant open: February is 34px, January 38px');
  assert.equal(labels(300), 'N D J F M', 'January is 25px: no room for the year');
  assert.equal(labels(698, releasesWindow(TODAY, 6)), 'Nov 2026 Dec 2026 Jan 2027 Feb 2027 Mar 2027');
  assert.deepEqual(releasesTimeline(checked, w12, TODAY, '', 442).columns[2].name, 'January 2027');
  const jan = releasesMonth('2027-01', checked, TODAY);

  assert.deepEqual([jan.prevName, jan.nextName], ['December 2026', 'February 2027'], 'the month buttons say "Show February 2027"');
});

test('steps done says what could not be read, never "0 of 7" for a release nobody could check', () => {
  const step = (state) => ({ state });

  assert.deepEqual(releasesStepsDone([step('done'), step('done'), step('waiting')]), { value: '2 of 3', note: '' });
  assert.deepEqual(releasesStepsDone([step('done'), step('unknown'), step('unknown')]), { value: '1 of 3', note: '2 unknown' });
  assert.deepEqual(releasesStepsDone([step('unknown'), step('unknown')]), { value: 'Unknown', note: 'The steps could not be read' });
  const none = releasesCheckAll(githubDown(answer), TODAY);

  assert.equal(releasesListRows(none, TODAY, 'v2.16.1').find((r) => r.version === 'v2.15.0').stepsDone, 'Steps unknown');
  assert.deepEqual(releasesPanel(none.find((c) => c.release.version === 'v2.15.0'), releasesFacts(githubDown(answer)), TODAY).tiles[0], { label: 'Steps done', value: 'Unknown', note: 'The steps could not be read' });
  // ui-dynamic-content alone did not answer: only step 6 is unread.
  const noYaml = JSON.parse(JSON.stringify(answer));

  noYaml.github.data.u = null;
  noYaml.github.errors = [{ message: 'x', path: 'u' }];
  const partly = releasesCheckAll(noYaml, TODAY);

  assert.equal(releasesListRows(partly, TODAY, 'v2.16.1').find((r) => r.version === 'v2.15.0').stepsDone, '6 of 7 steps, 1 unknown');
  assert.deepEqual(releasesPanel(partly.find((c) => c.release.version === 'v2.15.0'), releasesFacts(noYaml), TODAY).tiles[0], { label: 'Steps done', value: '6 of 7', note: '1 unknown' });
});

test('the panel leads with the one sentence and the notes, says where an older release comes from, and links each step', () => {
  const v2160 = releasesPanel(checked.find((c) => c.release.version === 'v2.16.0'), facts, TODAY);

  assert.deepEqual([v2160.version, v2160.word, v2160.earlier], ['v2.16.0', 'Behind', '']);
  assert.match(v2160.sentence, /^Step 6 \(versions\.yaml\) was due Dec 2, 2 business days after the Nov 30 tag: /);
  assert.equal(v2160.sentenceHref, 'https://github.com/rancher/ui-dynamic-content/blob/main/rancher/versions.yaml', 'the sentence links its evidence');
  assert.ok(!v2160.attention.some((l) => l.text === v2160.sentence), 'said once: not again under it');
  assert.equal(v2160.attention.length, 4, 'the version problems still are');
  assert.deepEqual(v2160.notes, ['A note on the release.', 'Team holiday: Nov 26', 'Planning week: Nov 30 to Dec 4']);
  assert.deepEqual(v2160.tiles.map((t) => `${ t.label }: ${ t.value } (${ t.note })`), ['Steps done: 6 of 7 ()', 'Released: Nov 30, tagged (GA was planned for Nov 24)', 'Release type: Minor (Steps 1 to 6)']);
  assert.deepEqual(v2160.milestones.map((m) => `${ m.name }: ${ m.word }${ m.proof.text ? `, ${ m.proof.text }` : '' }`), [
    'Feature complete: Date passed', 'Bug complete: Date passed', 'Code freeze: Frozen, Freeze #19805', 'Release candidate cut: Date passed',
    'General availability: Tagged, rancher tag Nov 30, planned Nov 24',
  ]);
  const steps = v2160.groups.flatMap((g) => g.steps);
  const step6 = steps.find((s) => s.id === '6');

  assert.deepEqual([step6.word, step6.file, step6.fileHref, step6.reason, step6.reasonTone], ['Late', 'versions.yaml', 'https://github.com/rancher/ui-dynamic-content/blob/main/rancher/versions.yaml', 'Was due Dec 2', 'error'], 'the row names the day, the sentence says why');
  const step1 = steps.find((s) => s.id === '1');

  assert.deepEqual([step1.pr, step1.prHref, step1.tests], ['#19805', 'https://github.com/rancher/dashboard/pull/19805', 'tests pass, run 2']);
  const step4r = steps.find((s) => s.id === '4r');

  assert.deepEqual([step4r.pr, step4r.file, step4r.fileHref, step4r.prNote], ['', 'version.js', 'https://github.com/rancher/dashboard/blob/release-2.16/shell/config/version.js', 'applied without a pull request'], 'the link is named for the file it opens');
  assert.deepEqual(v2160.versions[0].badges.map((b) => b.text), ['rancher Nov 30', 'dashboard Nov 30', 'Hub Dec 4', 'no staging image', 'Prime not expected']);
  assert.match(v2160.versions[0].badges[3].title, /v2\.16\.0-99327e5-head/, 'the staging badge names the build with no image');
  const v2161 = releasesPanel(checked.find((c) => c.release.version === 'v2.16.1'), facts, TODAY);

  assert.deepEqual(v2161.tiles[1], { label: 'Next date', value: 'CF Dec 9', note: 'in 5 days' }, 'not out yet: its next date');
  const v2153 = releasesPanel(checked.find((c) => c.release.version === 'v2.15.3'), facts, TODAY);

  assert.equal(v2153.earlier, 'From the release console\'s record: the planning page no longer lists it.');
  assert.equal(v2153.sentence, 'Every step is done.');
  const unread = releasesCheckAll(githubDown(answer, { tests: {} }), TODAY);
  const v2160Unread = releasesPanel(unread.find((c) => c.release.version === 'v2.16.0'), releasesFacts(githubDown(answer)), TODAY);

  assert.deepEqual(v2160Unread.tiles[1], { label: 'Released', value: 'Unknown', note: 'The rancher tags could not be read' }, 'not "Not tagged"');
  assert.equal(v2160Unread.word, 'Unknown');
  const stepWithPr = releasesPanel({ ...checked.find((c) => c.release.version === 'v2.16.0'), steps: checked.find((c) => c.release.version === 'v2.16.0').steps.map((s) => ({ ...s, tests: s.id === '1' ? { status: 'unknown', attempt: 0, url: '' } : s.tests })) }, facts, TODAY);

  assert.equal(stepWithPr.groups.flatMap((g) => g.steps).find((s) => s.id === '1').tests, 'tests not read', 'never "no e2e tests" for a read that failed');
});

test('each source that could not be read is one banner, in one sentence', () => {
  assert.deepEqual(releasesProblems(answer), []);
  const said = releasesProblems({
    confluence: { error: 'No Confluence token is set: connect Confluence in Settings.' },
    memory:     { error: 'Rancher answered 503.', writeError: 'ConfigMap too large' },
    seed:       { error: 'timeout' },
    github:     { errors: ['GitHub answered 502.'] },
    images:     { errors: ['staging: timed out'] },
  });

  assert.deepEqual(said.map((p) => p.key), ['confluence', 'memory', 'memory-write', 'seed', 'github', 'images']);
  assert.equal(said[0].text, 'No Confluence token is set, so the planning page could not be read. The dates shown are from earlier reads.');
  assert.equal(said[0].connect, true);
  assert.ok(said.every((p) => !/:.*:/.test(p.text)), 'no chain of colons');
  assert.equal(releasesProblems({ confluence: { error: 'Confluence answered 500.' } })[0].text, 'The planning page could not be read (Confluence answered 500). The dates shown are from earlier reads.');
  // Docker Hub the same as staging and Prime: a lookup that failed raises the images banner, a tag that is not there
  // does not, and neither does a failed line no Community version checks Docker Hub on (2.12's are Prime only).
  const hubAs = (line, read) => {
    const a = { ...answer, images: { ...answer.images, hub: { ...answer.images.hub, [line]: read } } };

    return releasesProblems(a, releasesCheckAll(a, TODAY)).map((p) => p.text);
  };

  assert.deepEqual(hubAs('2.16', { tag: 'v2.16-head', exists: false, date: '' }), []);
  assert.deepEqual(hubAs('2.15', null), ['Some images could not be checked (Docker Hub did not answer for v2.15-head). They say Unknown.']);
  assert.deepEqual(hubAs('2.12', null), [], 'nothing on the page shows 2.12\'s Docker Hub image');
  // The checks banner says what a pull request shows when its read failed: the last finished run kept, else Unknown.
  assert.deepEqual(releasesProblems({ testErrors: ['GitHub answered 502.'] }).map((p) => `${ p.key }: ${ p.text }`),
    ['tests: Some pull requests\' checks could not be read (GitHub answered 502). Each shows its last finished run read before, or Unknown when there is none.']);
});

test('the seed keeps only what the page shows from the console\'s releases.json, its notes included', () => {
  const seed = releasesSeedFrom({
    generatedAt: '2026-11-30T16:29:54Z',
    releases:    [
      {
        version: 'v2.15.3', label: 'Prime and Community', month: 'October 2026', notes: [' A note. ', '', 7, 'Another.'], rancherBranch: true,
        dates:    { codeFreeze: '2026-10-16', tentativeRelease: '2026-10-28', 'bad key': '2026-10-01', bugComplete: 'TBD' },
        versions: [{ version: 'v2.15.3', category: 'Prime and Community', rancherTag: { exists: true } }, { version: 'not a version', category: 'x' }],
      },
      { version: 'v2.16.x', label: 'a line', dates: {}, versions: [], notes: 'not a list' },
      { version: 'next', dates: {} },
    ],
  });

  assert.deepEqual(seed, {
    at:       '2026-11-30T16:29:54Z',
    source:   'release console',
    releases: [
      {
        version: 'v2.15.3', label: 'Prime and Community', month: 'October 2026', dates: { codeFreeze: '2026-10-16', tentativeRelease: '2026-10-28' }, versions: [{ version: 'v2.15.3', category: 'Prime and Community' }], notes: ['A note.', 'Another.'],
      },
      {
        version: 'v2.16.x', label: 'a line', month: '', dates: {}, versions: [], notes: [],
      },
    ],
  });
});
