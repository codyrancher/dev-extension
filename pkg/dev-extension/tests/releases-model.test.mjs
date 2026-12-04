/**
 * The Releases page's rules (releases-model.mjs). The first test holds the page to the release console's own record
 * for v2.15.0 to v2.16.0 (fixtures/releases: today's GET /releases answer cut down to those releases, with a planning
 * page written here instead of Confluence's, and the console's step record), so every difference from the console is
 * one this file names. The rest hold each rule on small facts made here.
 *
 * `node --test pkg/dev-extension/tests/releases-model.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  releasesActiveOf, releasesAddBusinessDays, releasesBusinessDaysBetween, releasesCheck, releasesCheckAll, releasesFacts,
  releasesFromStorage, releasesFromTable, releasesKnown, releasesPrFor, releasesStatusOf, releasesStepsOf, releasesTargetLists,
  releasesTestsOf, releasesText, releasesVersionsOf, releasesVersionsYaml,
} from '../releases-model.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'releases', name), 'utf8'));
const TODAY = '2026-12-04';

// ── the console's record ───────────────────────────────────────────────────────────────────────

/**
 * Where the page and the console disagree on purpose, each with its reason. Anything else that differs fails.
 * - v2.15.0 4m: the console calls version.js's change on master "applied"; the pull request whose merge commit it is
 *   exists and was merged into master, and the page names it.
 */
const DIFFERENCES = {
  'v2.15.0 4m': { page: '#18258', console: 'applied' },
};

test('steps match the release console for v2.15.0 to v2.16.0, but for the named differences', () => {
  const state = fixture('console-state.json');
  const checked = releasesCheckAll(fixture('answer.json'), TODAY);
  const seen = [];

  for (const [version, steps] of Object.entries(state)) {
    const c = checked.find((x) => x.release.version === version);

    assert.ok(c, `${ version } is known to the page`);
    // "disabled" is the console's word for a step a patch does not have, which the page leaves out.
    for (const theirs of steps.filter((x) => x.trigger !== 'disabled')) {
      const mine = c.steps.find((s) => s.id === theirs.id);
      const key = `${ version } ${ theirs.id }`;

      assert.ok(mine, `${ key } is a step the page checks`);
      // The console's "enabled" is its next step to do: not done, which the page says as waiting, late or partial.
      assert.equal(mine.state === 'done', theirs.trigger === 'done', `${ key }: page ${ mine.state }, console ${ theirs.trigger }`);
      const prMine = mine.pr ? (mine.pr.number ? `#${ mine.pr.number }` : mine.pr.state) : '';
      // The console's "none" is a step with no pull request yet, which the page leaves empty.
      const prTheirs = theirs.pr && theirs.pr.state !== 'none' ? (theirs.pr.number ? `#${ theirs.pr.number }` : theirs.pr.state) : '';

      if (prTheirs && prMine !== prTheirs) {
        assert.deepEqual({ page: prMine, console: prTheirs }, DIFFERENCES[key], `${ key }: an unexplained pull request difference`);
        seen.push(key);
      }
      if (theirs.test) {
        assert.deepEqual([mine.tests?.status, mine.tests?.attempt], [theirs.test.status, theirs.test.execution], `${ key }: tests`);
      }
    }
  }
  assert.deepEqual(seen.sort(), Object.keys(DIFFERENCES).sort(), 'every named difference is still one');
});

test('v2.16.0 is behind on step 6 alone, and its version checks say what the console shows in red', () => {
  const c = releasesCheckAll(fixture('answer.json'), TODAY).find((x) => x.release.version === 'v2.16.0');

  assert.equal(c.status, 'behind');
  assert.deepEqual(c.steps.filter((s) => s.state !== 'done').map((s) => [s.id, s.state]), [['6', 'late']]);
  assert.match(c.steps.find((s) => s.id === '6').reason, /2\.16\.0 \(community\), 2\.15\.4 \(prime\), 2\.14\.8 \(prime\), 2\.13\.12 \(prime\)\.$/);
  assert.match(c.attention.sentence, /^Step 6 \(versions\.yaml\) was due Dec 2, 2 business days after the Nov 30 tag: /, 'it says when it was due, and from what');
  assert.equal(c.attention.step, '6', 'the sentence is about step 6');
  const problems = c.versions.flatMap((x) => x.problems.map((p) => p.text));

  assert.deepEqual(problems, [
    'v2.16.0\'s newest staging build, v2.16.0-99327e5-head, has no image in the staging registry.',
    'v2.15.4 has no dashboard tag.',
    'v2.14.8 has no dashboard tag.',
    'v2.13.12 has no dashboard tag.',
  ]);
  const v2160 = c.versions.find((x) => x.version === 'v2.16.0');

  assert.deepEqual([v2160.hub.state, v2160.prime.state], ['fresh', 'skipped'], 'Community only: no Prime image is asked of it');
  assert.equal(c.versions.find((x) => x.version === 'v2.15.4').hub.state, 'skipped', 'Prime only: no Docker Hub image is asked of it');
});

test('the releases come from the planning page, then the console\'s seed, from v2.15.0 on', () => {
  const answer = fixture('answer.json');
  const known = releasesKnown(answer);

  assert.deepEqual(known.map((r) => `${ r.version } ${ r.source }`), [
    'v2.15.0 console', 'v2.15.1 console', 'v2.15.2 console', 'v2.15.3 console', 'v2.16.0 page', 'v2.16.1 page',
  ]);
  const memory = {
    ...answer,
    memory: { tables: { 'v2.15.3': releasesTable('v2.15.3', 'Prime and Community', { 'Code Freeze': '2026-10-16', 'Tentative Release': '2026-10-28' }) }, left: { 'v2.15.3': '2026-11-02T10:00:00Z' } },
  };
  const fromMemory = releasesKnown(memory).find((r) => r.version === 'v2.15.3');

  assert.deepEqual([fromMemory.source, fromMemory.earlier, fromMemory.left], ['memory', true, '2026-11-02'], 'the memory comes before the seed');
  const older = { ...answer, seed: { releases: [{ version: 'v2.14.9', dates: {}, versions: [] }] } };

  assert.ok(!releasesKnown(older).some((r) => r.version === 'v2.14.9'), 'nothing before v2.15.0');
});

// ── the planning page ──────────────────────────────────────────────────────────────────────────

/** One planning table in Confluence's storage shape, `notes` its last cell. */
function releasesTable(version, category, dates, month = 'October', notes = 'x') {
  return `<table><tbody><tr><th><p>${ month }</p></th></tr><tr><th>Product</th><th>Release Activity</th></tr>
<tr><td><p>Rancher ${ version } - ${ category }</p><p>Rancher v2.14.99 - Prime</p></td><td>${ notes }</td></tr>
${ Object.entries(dates).map(([words, day]) => `<tr><td>${ words }</td><td><time datetime="${ day }" /></td></tr>`).join('') }</tbody></table>`;
}

test('a planning table reads as the console reads it', () => {
  const storage = fixture('answer.json').confluence.storage;
  const [v160, v161] = releasesFromStorage(storage);

  assert.deepEqual(v160.dates, {
    featureComplete: '2026-10-09', bugComplete: '2026-10-16', codeFreeze: '2026-11-06', officialRcCut: '2026-11-13', tentativeRelease: '2026-11-24',
  });
  assert.equal(v160.month, 'November 2026', 'the year comes from the heading above the table');
  assert.deepEqual(v160.versions.map((x) => `${ x.version } ${ x.category }`), ['v2.16.0 Community Only', 'v2.15.4 Prime Only (no more Community)', 'v2.14.8 Prime (EoM)', 'v2.13.12 Prime (EoM)']);
  assert.equal(v161.month, 'Light December 2026');
  assert.deepEqual(v160.notes, ['A note on the release.', 'Team holiday: Nov 26', 'Planning week: Nov 30 to Dec 4'], 'a heading over a list and a label are not notes');
  assert.deepEqual(v161.notes, []);
  assert.deepEqual(releasesKnown(fixture('answer.json')).find((r) => r.version === 'v2.15.0').notes, ['First note of the release.', 'Second note, about a holiday.'], 'the seed keeps its notes');
  assert.equal(releasesFromTable('<table><tr><td>Product</td><td>Release Activity</td></tr></table>'), null, 'a table without a code freeze is not a release');
  assert.equal(releasesFromTable(releasesTable('v2.17.x', 'Prime', { 'Code Freeze': '2027-01-01' })), null, 'a line, not a release');
  assert.equal(releasesText('a&nbsp;<b>b</b>&amp;c &#8211; d'), 'a b &c – d');
});

test('a note\'s dates are written in, and a seeded note that lost its dates is left out', () => {
  const notes = '<ul><li>Charts QA Sign Off: <time datetime="2026-12-10" />&nbsp;</li>'
    + '<li>American Thanksgiving: <time datetime="2026-11-26" /> &amp; <time datetime="2026-11-27"></time></li><li>Dates of note:</li></ul>';
  const table = releasesFromTable(releasesTable('v2.16.1', 'Prime', { 'Code Freeze': '2026-12-09' }, 'December', notes));

  assert.deepEqual(table.notes, ['Charts QA Sign Off: Dec 10', 'American Thanksgiving: Nov 26 & Nov 27'], 'a date is a <time> with no text of its own');
  const answer = fixture('answer.json');
  const seeded = {
    ...answer,
    seed: { releases: [{ version: 'v2.15.3', dates: {}, versions: [], notes: ['American Thanksgiving: &', 'Kept: Nov 26', 'A label:'] }] },
  };

  assert.deepEqual(releasesKnown(seeded).find((r) => r.version === 'v2.15.3').notes, ['Kept: Nov 26'], 'the console lost these dates');
});

// ── the small rules ────────────────────────────────────────────────────────────────────────────

test('business days skip weekends', () => {
  assert.equal(releasesAddBusinessDays('2026-11-27', 2), '2026-12-01', 'Friday plus two is Tuesday');
  assert.equal(releasesAddBusinessDays('2026-11-30', 2), '2026-12-02');
  assert.equal(releasesBusinessDaysBetween('2026-12-02', '2026-12-04'), 2);
  assert.equal(releasesBusinessDaysBetween('2026-12-04', '2026-12-07'), 1, 'Saturday and Sunday do not count');
});

test('a label names its versions.yaml lists; a parenthesis is a note', () => {
  assert.deepEqual(releasesTargetLists('Prime Only (no more Community)'), ['prime']);
  assert.deepEqual(releasesTargetLists('Prime and Community'), ['community', 'prime']);
  assert.deepEqual(releasesTargetLists('Community Only'), ['community']);
  assert.deepEqual(releasesTargetLists('Prime (EoM)'), ['prime']);
  assert.deepEqual(releasesVersionsYaml('# Notes: Only Rancher versions 2.13 and newer use this data\ncommunity:\n- 2.16.0\nprime:\n- 2.15.4\n'), {
    lists: { community: ['2.16.0'], prime: ['2.15.4'] }, min: [2, 13],
  });
});

test('a step\'s pull request is the merged one into its branch, its merge commit first, never an open one', () => {
  const pr = (number, state, base, merge) => ({
    number, url: `u${ number }`, state, baseRefName: base, mergeCommit: merge ? { oid: merge } : null,
  });

  assert.equal(releasesPrFor({ oid: 'c', associatedPullRequests: { nodes: [pr(1, 'MERGED', 'master', 'x'), pr(2, 'MERGED', 'master', 'c')] } }, 'master', 'r').number, 2);
  assert.equal(releasesPrFor({ oid: 'c', associatedPullRequests: { nodes: [pr(1, 'MERGED', 'main', 'x')] } }, 'master', 'r').state, 'applied', 'another branch');
  assert.equal(releasesPrFor({ oid: 'c', associatedPullRequests: { nodes: [pr(3, 'OPEN', 'master', null)] } }, 'master', 'r').state, 'applied', 'never an open one');
  assert.equal(releasesPrFor({ oid: 'c', associatedPullRequests: { nodes: [pr(4, 'MERGED', 'master', 'other')] } }, 'master', 'r').number, 4, 'merged without squashing');
});

test('a pull request\'s e2e checks are pass, fail, pending or none, with their run', () => {
  const check = (status, conclusion, attempt = 2) => ({
    status, conclusion, attempt, url: 'run',
  });

  assert.deepEqual(releasesTestsOf([]), { status: 'none', attempt: 0, url: '' });
  assert.equal(releasesTestsOf(undefined).status, 'unknown', 'never asked about');
  assert.equal(releasesTestsOf(null).status, 'unknown', 'the read failed');
  assert.deepEqual(releasesTestsOf([check('COMPLETED', 'SUCCESS'), check('COMPLETED', 'SKIPPED')]), { status: 'pass', attempt: 2, url: 'run' });
  assert.equal(releasesTestsOf([check('COMPLETED', 'SUCCESS'), check('IN_PROGRESS', null)]).status, 'pending');
  assert.equal(releasesTestsOf([check('COMPLETED', 'SUCCESS'), check('COMPLETED', 'CANCELLED')]).status, 'fail');
});

// ── the steps on made facts ────────────────────────────────────────────────────────────────────

/**
 * Facts for a patch release v2.16.1, every source answering. `bm` is branches-metadata.json's history, oldest first;
 * `complete` says which histories reach their file's first commit (all of them unless said otherwise), and `vyFrom`
 * dates versions.yaml's commits.
 */
function releasesMade({
  bm = [], tags = {}, vy = [], images = {}, complete = {}, bmFrom = '2026-12-01', vyFrom = '2026-11-01', versionJs = () => [], step3 = () => undefined,
} = {}) {
  const commit = (oid, branches, pr) => ({
    oid, committedDate: `${ bmFrom }T00:00:00Z`, branches, associatedPullRequests: { nodes: pr ? [{ number: pr, url: `pr${ pr }`, state: 'MERGED', baseRefName: 'master', mergeCommit: { oid } }] : [] },
  });

  return {
    repos:     { dashboard: 'o/dashboard', rancher: 'o/rancher', dynamicContent: 'o/content' },
    bm:        bm.map((b, i) => commit(`c${ i }`, b.branches, b.pr)),
    complete:  {
      bm: complete.bm ?? true, vy: complete.vy ?? true, vj: () => complete.vj ?? true,
    },
    versionJs,
    vy:        vy.map((text, i) => ({
      oid: `y${ i }`, text, committedDate: `${ vyFrom }T00:00:00Z`, associatedPullRequests: { nodes: [{ number: 100 + i, url: `y${ i }`, state: 'MERGED', baseRefName: 'main', mergeCommit: { oid: `y${ i }` } }] },
    })),
    branches:        new Set(['release-2.16']),
    rancherBranches: new Set(),
    tag:             (repo, version) => (Object.prototype.hasOwnProperty.call(tags, `${ repo } ${ version }`) ? tags[`${ repo } ${ version }`] : null),
    step3,
    step3Prs:        () => [],
    tests:           {},
    images,
  };
}

const PATCH = {
  version: 'v2.16.1',
  dates:   { bugComplete: '2026-11-27', codeFreeze: '2026-12-09', tentativeRelease: '2026-12-15' },
  versions: [{ version: 'v2.16.1', category: 'Prime and Community' }, { version: 'v2.15.5', category: 'Prime Only' }],
};
const FROZEN = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.1', codeFreeze: true } }, pr: 7 };
const LIFTED = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.2', codeFreeze: false } }, pr: 8 };
const TAGGED = { 'rancher v2.16.1': { publishedAt: '2026-12-15T10:00:00Z' }, 'rancher v2.15.5': { publishedAt: '2026-12-15T10:00:00Z' } };
const stepOf = (facts, id, today, release = PATCH) => releasesStepsOf(release, facts, today).find((s) => s.id === id);

test('step 1 is the commit that froze the line at the release, and late only after the code freeze date', () => {
  const before = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.1', codeFreeze: false } } };

  assert.deepEqual([stepOf(releasesMade({ bm: [before, FROZEN] }), '1', '2026-12-10').state, stepOf(releasesMade({ bm: [before, FROZEN] }), '1', '2026-12-10').pr.number], ['done', 7]);
  assert.equal(stepOf(releasesMade({ bm: [before] }), '1', '2026-12-09').state, 'waiting', 'due on its day');
  assert.equal(stepOf(releasesMade({ bm: [before] }), '1', '2026-12-10').state, 'late');
  assert.equal(stepOf(releasesMade({ bm: [before, LIFTED] }), '1', '2026-12-20').state, 'done', 'step 5 done shows the freeze happened');
});

test('steps 5 and 6 are late two business days after the later of the planned GA and the rancher tag', () => {
  const frozen = releasesMade({ bm: [FROZEN], tags: TAGGED });

  assert.equal(stepOf(releasesMade({ bm: [FROZEN] }), '5', '2026-12-30').state, 'waiting', 'no tag: waits for the release');
  assert.equal(stepOf(frozen, '5', '2026-12-17').state, 'waiting', 'GA Tuesday Dec 15 plus two business days is Dec 17');
  assert.equal(stepOf(frozen, '5', '2026-12-18').state, 'late');
  const slipped = releasesMade({ bm: [FROZEN], tags: { ...TAGGED, 'rancher v2.16.1': { publishedAt: '2026-12-18T10:00:00Z' } } });

  assert.equal(stepOf(slipped, '5', '2026-12-22').state, 'waiting', 'tagged Friday Dec 18: due Tuesday Dec 22');
  assert.equal(stepOf(slipped, '5', '2026-12-23').state, 'late');
  assert.deepEqual([stepOf(releasesMade({ bm: [FROZEN, LIFTED] }), '5', TODAY).state, stepOf(releasesMade({ bm: [FROZEN, LIFTED] }), '5', TODAY).pr.number], ['done', 8]);
  const bumpedOnly = { branches: { ...FROZEN.branches, 'release-2.16': { version: 'v2.16.2', codeFreeze: true } } };

  assert.equal(stepOf(releasesMade({ bm: [FROZEN, bumpedOnly] }), '5', TODAY).state, 'partial');
  const early = { ...TAGGED, 'rancher v2.16.1': { publishedAt: '2026-12-14T10:00:00Z' }, 'dashboard v2.16.1': {} };
  const late = releasesCheck(PATCH, releasesMade({ bm: [FROZEN], tags: early }), '2026-12-21');

  assert.match(late.attention.sentence, /^Step 5 \(.*\) was due Dec 17, 2 business days after its GA, Dec 15: /, 'tagged before its GA: counted from the GA');
  const lateSlipped = releasesCheck(PATCH, releasesMade({ bm: [FROZEN], tags: { ...TAGGED, 'rancher v2.16.1': { publishedAt: '2026-12-18T10:00:00Z' }, 'dashboard v2.16.1': {} } }), '2026-12-28');

  assert.match(lateSlipped.attention.sentence, /was due Dec 22, 2 business days after the Dec 18 tag: /, 'tagged after its GA: counted from the tag');

  // Step 6 keeps the same day: two business days after the release day, not GA itself.
  const unlisted = releasesMade({ bm: [FROZEN], tags: TAGGED, vy: ['community:\n- 2.16.0\nprime:\n- 2.15.4\n'] });

  assert.deepEqual(['2026-12-16', '2026-12-17', '2026-12-18'].map((day) => stepOf(unlisted, '6', day).state), ['waiting', 'waiting', 'late']);
  assert.equal(stepOf(unlisted, '6', '2026-12-18').due, '2026-12-17');
  // A release none of whose versions has a rancher tag (its own version is not among them) is late on the same day.
  const others = { ...PATCH, versions: [{ version: 'v2.15.5', category: 'Prime Only' }] };
  const none = stepOf(releasesMade({ bm: [FROZEN], tags: { 'rancher v2.16.1': TAGGED['rancher v2.16.1'] }, vy: ['community:\nprime:\n'] }), '6', '2026-12-18', others);

  assert.deepEqual([none.state, none.reason], ['late', 'No version of it has a rancher tag.']);
  assert.equal(stepOf(releasesMade({ bm: [FROZEN], tags: { 'rancher v2.16.1': TAGGED['rancher v2.16.1'] }, vy: ['community:\nprime:\n'] }), '6', '2026-12-17', others).state, 'waiting');
  // A version whose rancher tag could not be read may be one that has to be listed: Unknown, even with the rest listed.
  const listed = 'community:\n- 2.16.1\nprime:\n- 2.16.1\n';
  const unread = stepOf(releasesMade({ bm: [FROZEN], tags: { ...TAGGED, 'rancher v2.15.5': undefined }, vy: [listed] }), '6', '2026-12-18');

  assert.deepEqual([unread.state, unread.reason], ['unknown', 'The rancher tags could not be read.']);
});

test('steps 2, 3 and 4 of a minor are late the day after its GA, and wait before it', () => {
  const minor = {
    version:  'v2.17.0',
    dates:    {
      featureComplete: '2027-01-08', bugComplete: '2027-01-15', codeFreeze: '2027-01-22', tentativeRelease: '2027-02-02',
    },
    versions: [{ version: 'v2.17.0', category: 'Prime and Community' }],
  };
  const frozen = { branches: { master: { version: 'v2.17.0', codeFreeze: true }, 'release-2.17': { version: 'v2.17.0', codeFreeze: true } }, pr: 9 };
  const facts = releasesMade({
    bm: [frozen], versionJs: () => [{ oid: 'v', text: 'export const CURRENT_RANCHER_VERSION = \'2.16\';', associatedPullRequests: { nodes: [] } }], step3: () => null,
  });
  const on = (today) => Object.fromEntries(releasesStepsOf(minor, facts, today).filter((s) => ['2', '3', '4m', '4r'].includes(s.id)).map((s) => [s.id, s.state]));

  assert.deepEqual(on('2027-02-02'), {
    2: 'waiting', 3: 'waiting', '4m': 'waiting', '4r': 'waiting',
  }, 'due on the GA day itself');
  assert.deepEqual(on('2027-02-03'), {
    2: 'late', 3: 'late', '4m': 'late', '4r': 'late',
  });
  assert.match(releasesCheck(minor, facts, '2027-02-03').attention.sentence, /^Step 2 \(.*\) was due Feb 2, its GA: /);
});

test('step 2 is done once master is reopened past the release (or the next minor is cut), and only with its branch', () => {
  const minor = {
    version: 'v2.17.0', dates: { codeFreeze: '2027-01-22', tentativeRelease: '2027-02-02' }, versions: [{ version: 'v2.17.0', category: 'Prime and Community' }],
  };
  const frozen = { branches: { master: { version: 'v2.17.0', codeFreeze: true }, 'release-2.17': { version: 'v2.17.0', codeFreeze: true } }, pr: 9 };
  const reopened = { branches: { ...frozen.branches, master: { version: 'v2.18.0', codeFreeze: false } }, pr: 10 };
  const step2 = (bm, branches = ['release-2.17'], today = '2027-02-10') => {
    const facts = releasesMade({ bm });

    facts.branches = new Set(branches);

    return stepOf(facts, '2', today, minor);
  };

  assert.deepEqual([step2([frozen, reopened]).state, step2([frozen, reopened]).pr.number], ['done', 10]);
  assert.deepEqual([step2([frozen, reopened], []).state, step2([frozen, reopened], []).reason], ['partial', 'Master is reopened for v2.18.0, but the release-2.17 branch does not exist.']);
  // Master still frozen, for the next minor: the next minor's branch already cut says it moved on.
  const nextCut = { branches: { ...frozen.branches, master: { version: 'v2.18.0', codeFreeze: true }, 'release-2.18': { version: 'v2.18.0', codeFreeze: true } } };

  assert.equal(step2([frozen, nextCut]).state, 'done');
  assert.equal(step2([frozen, { branches: { ...frozen.branches, master: { version: 'v2.18.0', codeFreeze: true } } }]).state, 'late', 'neither unfrozen nor cut');
  // The newest commit read did not parse: what master is now is not known.
  assert.equal(step2([frozen, { branches: null }]).state, 'unknown');
});

test('step 3 is done only when ui-dashboard-index points at this line\'s own build', () => {
  const minor = {
    version: 'v2.17.0', dates: { codeFreeze: '2027-01-22', tentativeRelease: '2027-02-02' }, versions: [{ version: 'v2.17.0', category: 'Prime and Community' }],
  };
  const index = (line) => () => ({ line: `UIDashboardIndex = NewSetting("ui-dashboard-index", "https://releases.rancher.com/dashboard/release-${ line }/index.html")`, oid: 's' });

  assert.equal(stepOf(releasesMade({ step3: index('2.17') }), '3', '2027-02-10', minor).state, 'done');
  assert.equal(stepOf(releasesMade({ step3: index('2.16') }), '3', '2027-02-10', minor).state, 'late', 'still the line before');
});

test('step 4\'s pull request is the commit that wrote the line, only when the history reaches the one before it', () => {
  const minor = {
    version: 'v2.17.0', dates: { codeFreeze: '2027-01-22', tentativeRelease: '2027-02-02' }, versions: [{ version: 'v2.17.0', category: 'Prime and Community' }],
  };
  const wrote = (oid, line, pr) => ({
    oid, text: `export const CURRENT_RANCHER_VERSION = '${ line }';`, associatedPullRequests: { nodes: [{ number: pr, url: `pr${ pr }`, state: 'MERGED', baseRefName: 'master', mergeCommit: { oid } }] },
  });
  // Newest first, as GitHub gives a history.
  const both = [wrote('b', '2.17', 31), wrote('a', '2.16', 30)];

  assert.equal(stepOf(releasesMade({ versionJs: () => both, complete: { vj: false } }), '4m', '2027-02-10', minor).pr.number, 31);
  const onlyIt = stepOf(releasesMade({ versionJs: () => [wrote('b', '2.17', 31)], complete: { vj: false } }), '4m', '2027-02-10', minor);

  assert.deepEqual([onlyIt.state, onlyIt.pr.state], ['done', 'unknown'], 'the oldest commit read may not be the one that wrote it');
  assert.equal(stepOf(releasesMade({ versionJs: () => [wrote('b', '2.17', 31)] }), '4m', '2027-02-10', minor).pr.number, 31, 'the whole history: it is');
});

test('a history that does not reach back far enough is Unknown, and so is the pull request of its first commit read', () => {
  const before = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.1', codeFreeze: false } } };
  // The 80 commits read start after the code freeze: the freeze may be among those not read.
  const short = releasesMade({ bm: [before], complete: { bm: false }, bmFrom: '2026-12-10' });

  assert.equal(stepOf(short, '1', '2026-12-11').state, 'unknown');
  assert.equal(stepOf(releasesMade({ bm: [before], complete: { bm: false }, bmFrom: '2026-12-01' }), '1', '2026-12-11').state, 'late', 'a history from before the freeze would show it');
  assert.equal(stepOf(releasesMade({ bm: [FROZEN, LIFTED], complete: { bm: false } }), '1', TODAY).pr.state, 'unknown', 'the first commit read may not be the one that froze it');
  assert.equal(stepOf(releasesMade({ bm: [FROZEN, LIFTED], complete: { bm: false } }), '5', TODAY).pr.number, 8, 'a later commit is known to have made its change');
  const yaml = (prime) => `community:\n- 2.16.1\nprime:\n${ prime.map((v) => `- ${ v }`).join('\n') }\n`;
  // versions.yaml drops older patches: a history starting after the release cannot say a pair was never listed.
  const fromAfter = releasesMade({
    bm: [FROZEN], tags: TAGGED, vy: [yaml(['2.16.1'])], complete: { vy: false }, vyFrom: '2026-12-20',
  });

  assert.equal(stepOf(fromAfter, '6', '2026-12-21').state, 'unknown');
  const fromBefore = releasesMade({
    bm: [FROZEN], tags: TAGGED, vy: [yaml(['2.16.1'])], complete: { vy: false }, vyFrom: '2026-12-01',
  });

  assert.equal(stepOf(fromBefore, '6', '2026-12-21').state, 'partial', 'a history from before the release shows what is missing');
  const doneShort = stepOf(releasesMade({
    bm: [FROZEN], tags: TAGGED, vy: [yaml(['2.16.1', '2.15.5'])], complete: { vy: false },
  }), '6', '2026-12-21');

  assert.deepEqual([doneShort.state, doneShort.pr.state], ['done', 'unknown'], 'listed in the first commit read: by which commit is not known');
  // Step 5 with no freeze in a history that starts after the code freeze: it may have been frozen and lifted unread.
  const notFrozen = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.1', codeFreeze: false } } };

  assert.equal(stepOf(releasesMade({ bm: [notFrozen], tags: TAGGED, complete: { bm: false }, bmFrom: '2026-12-10' }), '5', '2026-12-21').state, 'unknown');
  assert.equal(stepOf(releasesMade({ bm: [notFrozen], tags: TAGGED, complete: { bm: false }, bmFrom: '2026-12-01' }), '5', '2026-12-21').state, 'late', 'from before the freeze it would show');
});

test('a commit after one that did not parse may not be the change, and a step the unparsed one may hold is Unknown', () => {
  const unparsed = { branches: null };

  assert.equal(stepOf(releasesMade({ bm: [FROZEN, unparsed, LIFTED] }), '5', TODAY).pr.state, 'unknown', 'the lift may be in the commit that did not parse');
  assert.equal(stepOf(releasesMade({ bm: [FROZEN, LIFTED] }), '5', TODAY).pr.number, 8);
  const before = { branches: { master: { version: 'v2.17.0', codeFreeze: false }, 'release-2.16': { version: 'v2.16.1', codeFreeze: false } } };

  assert.equal(stepOf(releasesMade({ bm: [before, unparsed] }), '1', '2026-12-10').state, 'unknown', 'not Late: the freeze may be in it');
  assert.equal(stepOf(releasesMade({ bm: [before] }), '1', '2026-12-10').state, 'late');
});

test('step 5 is partly done when the freeze is lifted without the bump, or the bump made without lifting it', () => {
  const liftedOnly = { branches: { ...FROZEN.branches, 'release-2.16': { version: 'v2.16.1', codeFreeze: false } } };
  const lifted = stepOf(releasesMade({ bm: [FROZEN, liftedOnly] }), '5', TODAY);

  assert.deepEqual([lifted.state, lifted.reason], ['partial', 'The freeze on release-2.16 is lifted, but its milestone is not bumped past v2.16.1.']);
});

test('step 6 is done when every tagged version is in its lists, anchored on the commit that finished it', () => {
  const yaml = (community, prime) => `# Only Rancher versions 2.13 and newer use this data\ncommunity:\n${ community.map((v) => `- ${ v }`).join('\n') }\nprime:\n${ prime.map((v) => `- ${ v }`).join('\n') }\n`;
  // vy is oldest first: y0 lists the patch in community, y1 adds both prime entries, y2 is a later unrelated change.
  const facts = releasesMade({ bm: [FROZEN], tags: TAGGED, vy: [yaml(['2.16.1'], []), yaml(['2.16.1'], ['2.16.1', '2.15.5']), yaml(['2.16.2'], ['2.16.2', '2.15.6'])] });
  const done = stepOf(facts, '6', '2026-12-20');

  assert.deepEqual([done.state, done.pr.number], ['done', 101]);
  const partial = stepOf(releasesMade({ bm: [FROZEN], tags: TAGGED, vy: [yaml(['2.16.1'], [])] }), '6', '2026-12-20');

  assert.deepEqual([partial.state, partial.reason], ['partial', 'versions.yaml does not list 2.16.1 (prime), 2.15.5 (prime).']);
  const untagged = releasesMade({ bm: [FROZEN], tags: { 'rancher v2.16.1': TAGGED['rancher v2.16.1'] }, vy: [yaml(['2.16.1'], ['2.16.1'])] });

  assert.equal(stepOf(untagged, '6', '2026-12-20').state, 'done', 'a version without a rancher tag is not asked for');
  const old = { ...PATCH, versions: [...PATCH.versions, { version: 'v2.12.20', category: 'Prime' }] };

  assert.equal(stepOf(releasesMade({ bm: [FROZEN], tags: { ...TAGGED, 'rancher v2.12.20': {} }, vy: [yaml(['2.16.1'], ['2.16.1', '2.15.5'])] }), '6', '2026-12-20', old).state, 'done', 'below the file\'s "2.13 and newer"');
});

test('a source that did not answer makes its steps Unknown, never Done or Late', () => {
  const facts = releasesFacts({ planning: { dashboard: 'o/d', rancher: 'o/r', dynamicContent: 'o/c' }, github: { data: null } });
  const minor = { version: 'v2.17.0', dates: { codeFreeze: '2026-01-01', tentativeRelease: '2026-01-10' }, versions: [] };

  for (const s of releasesStepsOf(minor, facts, TODAY)) {
    assert.equal(s.state, 'unknown', `step ${ s.id }`);
  }
});

test('a step that could not be read waits for its own day: a minor whose code freeze is still to come stays on track', () => {
  const facts = releasesFacts({ planning: { dashboard: 'o/d', rancher: 'o/r', dynamicContent: 'o/c' }, github: { data: null }, step3: {} });
  const minor = { version: 'v2.17.0', dates: { bugComplete: '2027-01-25', codeFreeze: '2027-02-01', tentativeRelease: '2027-02-15' }, versions: [] };
  const early = releasesCheck(minor, facts, '2027-01-28');

  assert.deepEqual(early.steps.map((s) => `${ s.id } ${ s.state } ${ s.due }`), [
    '1 unknown 2027-02-01', '2 unknown 2027-02-15', '3 unknown 2027-02-15', '4m unknown 2027-02-15', '4r unknown 2027-02-15', '5 unknown 2027-02-17', '6 unknown 2027-02-17',
  ]);
  assert.equal(early.status, 'on-track', 'nothing unread is due yet');
  assert.equal(releasesCheck(minor, facts, '2027-02-02').status, 'unknown', 'step 1 unread past its code freeze');
});

test('a release branch whose history could not be read is Unknown; only one GitHub answers null for has no branch', () => {
  const answer = fixture('answer.json');
  const step4r = (change, errors = []) => {
    const a = JSON.parse(JSON.stringify(answer));

    change(a.github.data.d);
    a.github.errors = errors;

    return releasesCheckAll(a, '2026-12-20').find((c) => c.release.version === 'v2.16.0').steps.find((x) => x.id === '4r');
  };

  assert.equal(step4r(() => {}).state, 'done');
  const inside = step4r((d) => {
    d.r2_16.vj = null;
  }, [{ message: 'x', path: 'd.r2_16.vj' }]);

  assert.deepEqual([inside.state, inside.reason], ['unknown', 'version.js on release-2.16 could not be read.'], 'an error inside the branch, not "no branch"');
  assert.equal(step4r((d) => {
    d.r2_16.vj.nodes[0].text = null;
  }, [{ message: 'x', path: 'd.r2_16.vj.nodes.0.file' }]).state, 'unknown', 'an error deeper in its history');
  assert.equal(step4r((d) => {
    d.r2_16.vj = null;
  }).state, 'unknown', 'a branch with no history in the answer');
  const gone = step4r((d) => {
    d.r2_16 = null;
  });

  assert.deepEqual([gone.state, gone.reason], ['late', 'There is no release-2.16 branch yet.']);
  assert.equal(step4r((d) => {
    d.m.vj = null;
  }, [{ message: 'x', path: 'd.m.vj' }]).state, 'done', 'master\'s history lost leaves the release branch\'s');
});

test('with GitHub down a release with something due is Unknown, one with nothing due yet is not, and the page opens on the one to come', () => {
  const answer = fixture('answer.json');
  const down = releasesCheckAll({ ...answer, github: { data: null, errors: ['GitHub answered 502'] }, step3: {} }, TODAY);

  // v2.16.1's code freeze (Dec 9) and GA (Dec 15) are still to come: nothing it could be late on is unread.
  assert.deepEqual(down.map((c) => `${ c.release.version } ${ c.status }`), [
    'v2.15.0 unknown', 'v2.15.1 unknown', 'v2.15.2 unknown', 'v2.15.3 unknown', 'v2.16.0 unknown', 'v2.16.1 on-track',
  ]);
  assert.equal(down.find((c) => c.release.version === 'v2.16.1').attention.sentence, 'Nothing is due yet.');
  assert.equal(releasesCheckAll({ ...answer, github: { data: null, errors: ['GitHub answered 502'] }, step3: {} }, '2026-12-10').find((c) => c.release.version === 'v2.16.1').status, 'unknown', 'once its code freeze has passed');
  const v2160 = down.find((c) => c.release.version === 'v2.16.0');

  assert.equal(v2160.milestones.find((m) => m.short === 'GA').state, 'unknown', 'not tagged is not known: GA is not Late');
  assert.match(v2160.attention.sentence, /could not be checked/);
  assert.equal(releasesActiveOf(down, TODAY).release.version, 'v2.16.1', 'not v2.15.0, the oldest Unknown');
  assert.equal(releasesActiveOf(releasesCheckAll(answer, TODAY), TODAY).release.version, 'v2.16.0');
});

test('a tag that could not be read, or a version dev-api never asked about, is Unknown: GA is not Late', () => {
  const answer = fixture('answer.json');
  const noDashboard = JSON.parse(JSON.stringify(answer));

  delete noDashboard.github.data.d;
  const v2160 = releasesCheckAll(noDashboard, TODAY).find((c) => c.release.version === 'v2.16.0');

  assert.equal(v2160.milestones.find((m) => m.short === 'GA').state, 'unknown', 'the rancher tag is there, the dashboard tag unread');
  const facts = releasesFacts({ ...answer, versions: answer.versions.filter((v) => v !== 'v2.16.1') });

  assert.equal(facts.tag('rancher', 'v2.16.1'), undefined, 'not asked');
  assert.equal(facts.tag('rancher', 'v2.16.0').isPrerelease, false);
  const notAsked = { ...answer, versions: answer.versions.filter((v) => v !== 'v2.16.1') };
  const before = releasesCheckAll(notAsked, TODAY).find((c) => c.release.version === 'v2.16.1');

  assert.deepEqual(before.steps.filter((x) => x.id === '5').map((x) => `${ x.state } ${ x.due }`), ['unknown 2026-12-17'], 'its tag unread, step 5 waits for its day');
  assert.equal(before.status, 'on-track', 'and does not make v2.16.1 Unknown before then');
  const later = releasesCheckAll(notAsked, '2026-12-20').find((c) => c.release.version === 'v2.16.1');

  assert.equal(later.milestones.find((m) => m.short === 'GA').state, 'unknown');
  assert.ok(later.steps.filter((s) => s.id === '6').every((s) => s.state === 'unknown'));
});

test('a field GitHub answered with an error is Unknown, not "no tag" or "no branch"', () => {
  const answer = fixture('answer.json');
  const failed = (...paths) => releasesFacts({ ...answer, github: { ...answer.github, errors: paths.map((path) => ({ message: 'Something went wrong', path })) } });
  const tags = failed('r.tv2_16_1');

  assert.equal(failed().tag('rancher', 'v2.16.1'), null, 'no error: no tag');
  assert.equal(tags.tag('rancher', 'v2.16.1'), undefined);
  assert.equal(tags.tag('dashboard', 'v2.16.1'), null, 'the other repository\'s tag is still known');
  assert.equal(failed('r.tv2_16_0.publishedAt').tag('rancher', 'v2.16.0'), undefined, 'an error inside it too');
  assert.equal(failed('r').tag('rancher', 'v2.16.0'), undefined, 'an error at the repository holds every tag in it');
  assert.equal(failed('d.refs').branches, null);
  const lines = releasesFacts({
    ...answer,
    step3:  { 2.17: null },
    github: { data: { ...answer.github.data, d: { ...answer.github.data.d, r2_17: null } }, errors: [{ message: 'x', path: 'd.r2_17' }, { message: 'x', path: 'r.f2_17' }] },
  });

  assert.equal(lines.versionJs('release-2.17'), undefined, 'not "there is no release-2.17 branch"');
  assert.equal(lines.step3('2.17'), undefined, 'not "rancher has no release/v2.17 branch"');
  assert.equal(releasesFacts({ ...answer, github: { ...answer.github, errors: ['GitHub answered 502'] } }).tag('rancher', 'v2.16.0').isPrerelease, false, 'a message alone names no field');
});

test('images: Prime only for Prime labels, Docker Hub only for Community ones, fresh within a day of the release', () => {
  const images = {
    // 23 hours before the 10:00 tag is fresh; staging's two weeks before is stale.
    hub:     { 2.16: { date: '2026-12-14T11:00:00Z' } },
    // A line whose lookup failed is null: Unknown, and asked again on the next read.
    staging: { 2.16: { tag: 'v2.16.1-abc1234-head', exists: true, date: '2026-12-01T00:00:00Z' }, 2.15: null },
    prime:   { 'v2.16.1': { exists: false }, 'v2.15.5': { exists: true, created: '2026-12-15T09:00:00Z' } },
  };
  const [patch, prior] = releasesVersionsOf(PATCH, releasesMade({ tags: TAGGED, images }), '2026-12-20');

  assert.deepEqual([patch.hub.state, patch.staging.state, patch.prime.state], ['fresh', 'stale', 'missing']);
  assert.deepEqual([prior.hub.state, prior.staging.state, prior.prime.state], ['skipped', 'unknown', 'fresh']);
  assert.deepEqual(patch.problems.map((p) => p.text), [
    'v2.16.1 has no dashboard tag.', 'v2.16.1\'s staging image was last pushed more than a day before the release.', 'v2.16.1 has no Prime image.',
  ]);
  assert.deepEqual(releasesVersionsOf(PATCH, releasesMade({ tags: TAGGED, images }), '2026-12-15')[0].problems, [], 'nothing is a problem before the day is over');
  assert.deepEqual([patch.unknown, prior.unknown], [false, true], 'what could not be read is said, not taken for a problem');
  const noImage = releasesVersionsOf(PATCH, releasesMade({ tags: TAGGED, images: { ...images, staging: { 2.16: { tag: 'v2.16.1-def5678-head', exists: false, date: '' } } } }), '2026-12-20')[0];

  assert.equal(noImage.problems.find((p) => p.image === 'Staging').text, 'v2.16.1\'s newest staging build, v2.16.1-def5678-head, has no image in the staging registry.');
  // An image that is there but whose build date could not be read is Unknown, never "has no Prime image".
  const undated = releasesVersionsOf(PATCH, releasesMade({ tags: TAGGED, images: { ...images, prime: { ...images.prime, 'v2.15.5': { exists: true, created: '' } } } }), '2026-12-20')[1];

  assert.deepEqual([undated.prime.state, undated.problems.some((p) => p.image === 'Prime')], ['unknown', false]);
  // Before the release is due, what could not be read cannot be wrong yet.
  assert.equal(releasesVersionsOf(PATCH, releasesMade({ tags: { ...TAGGED, 'dashboard v2.16.1': undefined } }), '2026-12-10')[0].unknown, false);
  assert.equal(releasesVersionsOf(PATCH, releasesMade({ tags: { ...TAGGED, 'dashboard v2.16.1': undefined } }), '2026-12-20')[0].unknown, true);
});

test('status: done, then planned, behind, at risk, unknown, on track', () => {
  const s = (state) => ({ state });
  const r = { dates: { bugComplete: '2026-12-01', tentativeRelease: '2026-12-15' } };
  const ok = [{ problems: [] }];

  assert.equal(releasesStatusOf(r, [s('done')], [], ok, '2026-11-01'), 'done');
  assert.equal(releasesStatusOf(r, [s('waiting')], [], ok, '2026-11-01'), 'planned');
  assert.equal(releasesStatusOf(r, [s('late'), s('partial')], [], ok, TODAY), 'behind');
  assert.equal(releasesStatusOf(r, [s('waiting')], [{ state: 'late' }], ok, TODAY), 'behind');
  assert.equal(releasesStatusOf(r, [s('partial')], [], ok, TODAY), 'at-risk');
  assert.equal(releasesStatusOf(r, [s('waiting')], [], [{ problems: [{}] }], TODAY), 'at-risk');
  assert.equal(releasesStatusOf(r, [s('waiting'), s('unknown')], [], ok, TODAY), 'unknown', 'not known to be on track');
  assert.equal(releasesStatusOf(r, [s('waiting'), { state: 'unknown', due: '2026-12-09' }], [], ok, TODAY), 'on-track', 'not due yet: it cannot be late');
  assert.equal(releasesStatusOf(r, [s('waiting'), { state: 'unknown', due: '2026-12-09' }], [], ok, '2026-12-09'), 'on-track', 'on its day, as a step is late only the day after');
  assert.equal(releasesStatusOf(r, [s('waiting'), { state: 'unknown', due: '2026-12-09' }], [], ok, '2026-12-10'), 'unknown');
  assert.equal(releasesStatusOf(r, [s('waiting')], [{ state: 'unknown' }], ok, TODAY), 'unknown');
  assert.equal(releasesStatusOf(r, [s('waiting')], [], [{ problems: [], unknown: true }], TODAY), 'unknown');
  assert.equal(releasesStatusOf(r, [s('partial'), s('unknown')], [], ok, TODAY), 'at-risk', 'what is known to be wrong comes first');
  assert.equal(releasesStatusOf(r, [s('waiting')], [], ok, TODAY), 'on-track');
});

test('milestones: code freeze passes with step 1 and GA with the tags; the rest by their date', () => {
  const c = releasesCheck(PATCH, releasesMade({ bm: [FROZEN] }), '2026-12-16');
  const states = Object.fromEntries(c.milestones.map((m) => [m.short, m.state]));

  assert.deepEqual(states, { BC: 'passed', CF: 'passed', GA: 'late' });
  assert.equal(c.attention.lines.find((l) => /past its GA/.test(l.text)).text, 'v2.16.1 is 1 day past its GA, Dec 15, without a rancher release tag.');
  const tagged = releasesCheck(PATCH, releasesMade({ bm: [FROZEN], tags: { ...TAGGED, 'dashboard v2.16.1': {} } }), '2026-12-16');

  assert.equal(tagged.milestones.find((m) => m.short === 'GA').state, 'passed');
  const unfrozen = releasesCheck(PATCH, releasesMade({ bm: [] }), '2026-12-10');

  assert.equal(unfrozen.milestones.find((m) => m.short === 'CF').state, 'late');
  assert.match(unfrozen.attention.sentence, /^Step 1 \(.*\) was due Dec 9, its code freeze: /, 'a step due on its own day names it');
  assert.deepEqual(c.milestones.map((m) => `${ m.short } ${ m.checked }`), ['BC false', 'CF true', 'GA true'], 'only code freeze and GA are checked against facts');
});
