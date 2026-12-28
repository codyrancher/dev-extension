// Onboarding P5, Updates: the rules the page and dev-api share, node-tested (the requirements' criteria 3, 9, 16, 18
// and 19, and the no-screen items of the design sign-off: U1 to U3, U6, U9, U10, U12, U13, U17, U24 to U26, U33, U34,
// U36 to U39). What only a browser on a fresh Rancher shows is the P5 test report's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  releaseNotesLint, releaseNotesParse, releaseNotesProblems, releaseNotesForbiddenIn, RELEASE_NOTES_PERSON_FORBIDDEN,
} from '../release-notes.mjs';
import {
  releaseUpdatesView, releaseUpdatesFailure, releaseUpdatesAllCopy, releaseUpdatesForbidden, releaseUpdatesPlainReason,
  releaseUpdatesFromIndex, releaseUpdatesInRange, releaseUpdatesBetween, releaseUpdatesNote, RELEASE_UPDATES_FAILURES,
  RELEASE_UPDATES_PREVIEWS, RELEASE_UPDATES_NEEDS,
} from '../release-updates.mjs';
import { releaseUpdatesPreviewFacts } from '../release-updates-previews.mjs';
import {
  releaseTrackOf, releaseTrackRelease, releaseTrackApply, releaseTrackRows, releaseTrackPodReason, releaseTrackActive,
} from '../release-track.mjs';
import { releaseVerifyNext, RELEASE_VERIFY_MS } from '../dev-api/release-verify.mjs';
import { releaseRunnerJob, releaseRunnerRepoUrlOf, RELEASE_RUNNER_REPO_URL } from '../dev-api/release-runner.mjs';
import { releaseInstallData, releaseInstallClaim } from '../release-install.mjs';
import { inboxItems, inboxView } from '../inbox-items.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const NOW = Date.parse('2026-11-28T12:00:00Z');
const iso = (ms) => new Date(NOW - ms).toISOString();

// ── U9, U10, U25: every release says something, checked, and the chart carries it ──────────────────────────

test('every release has a summary: the tree\'s version has one, each is linted, and a version without one fails', () => {
  const version = JSON.parse(read('package.json')).version;
  const { notes, problems } = releaseNotesParse(read('release-notes.txt'));

  assert.deepEqual(problems, []);
  assert.deepEqual(releaseNotesProblems(notes, version), [], 'the tree\'s release notes are clean');
  assert.match(releaseNotesProblems(notes, '9.9.9').join('\n'), /9\.9\.9 has no summary/, 'Ship refuses a version with none: the tests fail');
  for (const [bad, why] of [
    ['', /no summary/], ['It works!', /exclamation/], ['Deployed successfully.', /successfully/], ['Fixed api.ts.', /names a file/],
    ['Reverted 3f2a9bc1.', /names a commit/], ['The UIPlugin moves.', /UIPlugin/], ['The ConfigMap is rewritten.', /ConfigMap/], ['Fixes the pin.', /pin/],
    ['A lte-live change.', /lte-/], [`${ 'a'.repeat(201) }.`, /more than 200/], ['No full stop', /full stop/],
  ]) {
    assert.match(releaseNotesLint(bad).join('; '), why, bad);
  }
  assert.deepEqual(releaseNotesLint('Fixes under the hood; nothing looks different.'), [], 'an honest nothing is allowed (U23)');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-release-notes.mjs'), '--check'], { cwd: ROOT, stdio: 'pipe' });
  const tsv = fs.readFileSync(path.join(ROOT, 'scripts', 'release-notes.generated.tsv'), 'utf8').trim().split('\t');

  assert.equal(tsv[0], version);
  assert.equal(tsv[2], notes.find((n) => n.version === version).summary, 'the chart\'s annotation is the same text as the bundle\'s');
  assert.match(read('release-notes.generated.ts'), new RegExp(`"version": "${ version.replace(/\./g, '\\.') }"`));
});

test('release-site.sh writes the summary and the agent boot hash into the chart, and refuses an https site a version with none', () => {
  const site = fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8');

  assert.match(site, /done < "\$ROOT\/scripts\/release-notes\.generated\.tsv"/);
  assert.match(site, /https:\/\/\*\) \[ -n "\$SUMMARY" \] \|\| \{ echo "refused: \$V has no summary/);
  assert.match(site, /printf " {2}dev\.rancher\.io\/summary: '%s'\\n" "\$\{SUMMARY\/\/\\'\/\\'\\'\}"/);
  assert.match(site, /printf " {2}dev\.rancher\.io\/agent-boot: '%s'\\n" "\$BOOT"/);
  // A tree from before the file is laid out as it always was: the phase 5b rig's byte-for-byte test runs without it.
  assert.match(site, /if \[ -f "\$ROOT\/scripts\/release-notes\.generated\.tsv" \]; then/);
});

// ── U4, criterion 3 and 16: the words ─────────────────────────────────────────────────────────────────────

test('no message about updates uses a word a person on a public install does not read, in any preview state', () => {
  assert.deepEqual(releaseUpdatesForbidden(releaseUpdatesAllCopy()), []);
  for (const id of RELEASE_UPDATES_PREVIEWS) {
    const view = releaseUpdatesView(releaseUpdatesPreviewFacts(id, { origin: 'https://rancher.example', now: NOW }));
    const texts = [
      view.statusText, ...view.second, view.face?.label, ...(view.caret || []).map((r) => r.label), view.problem?.text, view.problem?.fix,
      ...view.blocks.flatMap((b) => [b.text, b.fix, b.sub, b.label, b.title, b.counter, b.foot, ...(b.rows || []).flatMap((r) => [r.label, r.words, r.under, r.failure?.what, r.failure?.fix])]),
      view.inbox?.title, view.inbox?.sub, view.inbox?.action?.label, ...(view.inbox?.menu || []).map((r) => r.label),
    ].filter(Boolean);

    assert.deepEqual(releaseUpdatesForbidden(texts), [], id);
    for (const t of texts) {
      assert.doesNotMatch(t, /install-local|publish-local|kubectl|workstation|scripts\//i, `${ id }: ${ t }`);
    }
  }
  assert.deepEqual(releaseNotesForbiddenIn('Open an admin page to pin it', RELEASE_NOTES_PERSON_FORBIDDEN).sort(), ['admin page', 'an admin page', 'pin']);
});

test('each of the thirteen failures has a preview, a sentence, and a fix that is its last sentence', () => {
  assert.equal(RELEASE_UPDATES_FAILURES.length, 13);
  for (const id of RELEASE_UPDATES_FAILURES) {
    assert.ok(RELEASE_UPDATES_PREVIEWS.includes(id), `${ id } has a ?update= preview`);
    const m = releaseUpdatesFailure(id, { version: '0.3.871', installed: '0.3.870', to: '0.3.870', quote: 'raw', newer: '0.3.872', services: '0.3.871' });

    assert.ok(m.text && m.fix, id);
    assert.match(m.fix, /\.$/, `${ id }: the fix ends the message`);
    assert.notEqual(m.text, m.quote, `${ id }: the raw reason is a quote, never the sentence (U28)`);
  }
  // Cause to words (the design's section 5).
  assert.equal(releaseUpdatesPlainReason('CrashLoopBackOff (exit 1)'), 'it kept stopping');
  assert.equal(releaseUpdatesPlainReason('ImagePullBackOff'), 'its image couldn\'t be downloaded');
  assert.equal(releaseUpdatesPlainReason('Unschedulable'), 'the node had no room for it');
  assert.equal(releaseUpdatesPlainReason('something new'), 'it didn\'t become ready');
  // Cause to state: each preview's facts give its failure.
  const stateOf = (id) => releaseUpdatesView(releaseUpdatesPreviewFacts(id, { now: NOW })).state;

  for (const id of ['install-timeout', 'rollback-install-failed', 'rollback-checks-failed', 'no-earlier-version', 'downgraded-outside', 'claim-held', 'bundle-missing', 'refused', 'waiting-admin']) {
    assert.equal(stateOf(id), id);
  }
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('repo-unreachable', { now: NOW })).problem.id, 'repo-unreachable');
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('repo-gone', { now: NOW })).problem.id, 'repo-gone');
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('too-old-rancher', { now: NOW })).problem.id, 'too-old-rancher');
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('checks-failed', { now: NOW })).blocks[0].rows[0].failure.fix, 'Workbench is going back to 0.3.870 by itself. There is nothing to press.');
});

test('a member is told, never handed an action that would fail: no Update, no Go back, a note that names the page to open (U33)', () => {
  for (const id of ['member-available', 'member-first', 'member-paused', 'waiting-admin']) {
    const view = releaseUpdatesView(releaseUpdatesPreviewFacts(id, { now: NOW }));

    assert.equal(view.role, 'member');
    assert.ok(!view.face || /^copy-/.test(view.face.id) || view.face.id === 'reload', `${ id }: ${ view.face?.id }`);
    assert.deepEqual(view.caret, [], id);
  }
  const note = releaseUpdatesNote('available', { origin: 'https://r.example', version: '0.3.871' });

  assert.match(note, /https:\/\/r\.example\/dashboard\/dev\/c\/_\/settings#dev-version/);
  assert.match(note, /press Update to 0\.3\.871/);
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('member-available', { now: NOW })).inbox, null, 'members get no item (D4)');
});

// ── U1 to U3, U17, U19: what is newer, read from Rancher's index ───────────────────────────────────────────

test('newer means a higher version this Rancher satisfies, from the chart annotations Rancher\'s index carries', () => {
  const index = releaseUpdatesFromIndex({
    entries: {
      'dev-extension': [
        { version: '0.3.873', annotations: { 'dev.rancher.io/summary': 'Three.', 'dev.rancher.io/agent-boot': 'b', 'catalog.cattle.io/rancher-version': '>= 2.14.0' } },
        { version: '0.3.871', annotations: { 'dev.rancher.io/summary': 'One.', 'dev.rancher.io/agent-boot': 'a' } },
        { version: '0.3.872', annotations: { 'dev.rancher.io/summary': 'Two.', 'dev.rancher.io/agent-boot': 'a' } },
        { version: '0.3.870', annotations: { 'dev.rancher.io/agent-boot': 'a' } },
      ],
    },
  });

  assert.deepEqual(index.map((e) => e.version), ['0.3.873', '0.3.872', '0.3.871', '0.3.870']);
  assert.ok(releaseUpdatesInRange('v2.15.3', '>= 2.10.0'));
  assert.ok(!releaseUpdatesInRange('v2.12.4', '>= 2.14.0'));
  assert.ok(releaseUpdatesInRange('v2.12.4', '>= 3.0.0 < 5.0.0') === false);
  const base = {
    role: 'admin', ours: '0.3.870', installed: '0.3.870', rancher: 'v2.12.4', index, notes: [], boot: 'a', conversations: 2, repo: { read: true, checkedAt: iso(60_000) }, now: NOW,
  };
  const view = releaseUpdatesView(base);

  assert.equal(view.target, '0.3.872', 'a version this Rancher is too old for is never offered (U3)');
  assert.deepEqual(view.blocks[0].releases.map((r) => r.version), ['0.3.872', '0.3.871'], 'skipping releases lists each one (U19)');
  assert.equal(view.inbox.action.id, 'update');
  assert.ok(!view.blocks.some((b) => b.kind === 'agent'), 'the boot did not change: no agent line');
  const restart = releaseUpdatesView({ ...base, rancher: 'v2.15.3' });

  assert.equal(restart.target, '0.3.873');
  assert.match(restart.blocks.find((b) => b.kind === 'agent').text, /restarts the agent\. 2 conversations are running now and will stop/, 'U17');
  assert.equal(releaseUpdatesView({ ...base, index: index.slice(1) }).problem, null);
  assert.match(releaseUpdatesView({ ...base, index: [index[0], index[3]] }).problem.text, /needs Rancher 2\.14 or newer\. This is 2\.12/, 'F11');
});

test('What changed after N to N+2 lists both, newest first, with N+1\'s announcement under it', () => {
  const releases = releaseUpdatesBetween('0.3.870', '0.3.872', {
    notes:         [{ version: '0.3.872', date: '2026-11-28', summary: 'Two.' }, { version: '0.3.871', date: '2026-11-27', summary: 'One.' }, { version: '0.3.870', date: '2026-11-26', summary: 'Zero.' }],
    announcements: [{ since: '0.3.871', title: 'A title.', body: 'The body.' }],
  });

  assert.deepEqual(releases.map((r) => r.version), ['0.3.872', '0.3.871']);
  assert.equal(releases[1].body, 'The body.');
  assert.equal(releases[0].label, 'Nov 28');
});

// ── U36 to U38, criterion 18: one item, and what counts ──────────────────────────────────────────────────

test('at most one version item, under one id, and only the six failures that need a press count on the bell', () => {
  for (const id of RELEASE_UPDATES_PREVIEWS) {
    const view = releaseUpdatesView(releaseUpdatesPreviewFacts(id, { now: NOW }));
    const items = inboxItems({ install: { phase: 'ready', checked: true, devApiReachable: true, steps: [] }, version: view.inbox, now: NOW });
    const ours = items.filter((i) => /^(dev-version|release|release-next|release-failed|release-rollback|pin|upgrading)$/.test(i.id));

    assert.ok(ours.length <= 1, id);
    if (view.inbox) {
      assert.equal(view.inbox.id, 'dev-version');
      assert.equal(inboxView(items, {}, NOW).badge, RELEASE_UPDATES_NEEDS.includes(view.state) ? 1 : 0, `${ id }: the bell's number`);
      assert.equal(view.inbox.group === 'needs', RELEASE_UPDATES_NEEDS.includes(view.state), id);
    }
  }
  // Not now holds until a newer version: the fingerprint names the version offered (U37).
  const one = releaseUpdatesView(releaseUpdatesPreviewFacts('available', { now: NOW })).inbox;
  const three = releaseUpdatesView(releaseUpdatesPreviewFacts('available-skip', { now: NOW })).inbox;

  assert.equal(one.fp, 'available:0.3.871');
  assert.equal(three.fp, 'available:0.3.873');
  assert.ok(one.menu.some((r) => r.id === 'dismiss' && r.label === 'Not now'));
});

test('a version the checks rolled back is not offered again by the inbox; Settings keeps Try again and Resume (U26, U14)', () => {
  const facts = releaseUpdatesPreviewFacts('went-back', { now: NOW });
  const view = releaseUpdatesView({ ...facts, ours: '0.3.870' });

  assert.equal(view.state, 'went-back');
  assert.ok(view.caret.some((r) => r.id === 'try-again' && r.label === 'Try 0.3.871 again'));
  assert.ok(view.caret.some((r) => r.id === 'resume'));
  assert.notEqual(view.inbox?.action?.id, 'update', 'the inbox never offers 0.3.871 again');
  // The pause after a rollback: a later version is offered as usual, and installing it ends the pause.
  const later = releaseUpdatesView({
    ...facts, ours: '0.3.870', index: [{ version: '0.3.872', summary: 'Two.', rancherRange: '' }, ...facts.index],
  });

  assert.equal(later.state, 'went-back', 'still paused, with why');
  assert.equal(later.face.id, 'update');
  assert.equal(later.face.version, '0.3.872');
  assert.equal(later.inbox.version, '0.3.872', 'the inbox offers the newer version, never the failed one');
  assert.match(later.blocks.find((b) => b.kind === 'note' && /did not fail/.test(b.text)).text, /^0\.3\.872 did not fail here\. Installing it ends the pause/);
  assert.ok(later.caret.some((r) => r.id === 'try-again') && later.caret.some((r) => r.id === 'resume'));
  // And one between the version gone back to and the failed one is offered too, the failed one not.
  const between = releaseUpdatesView({
    ...facts, ours: '0.3.870', index: [{ version: '0.3.871', summary: 'Failed.', rancherRange: '' }, { version: '0.3.8705', summary: '', rancherRange: '' }, ...facts.index.filter((e) => e.version !== '0.3.871')],
  });

  assert.notEqual(between.inbox?.version, '0.3.871');
});

// ── U12, U13, U24: the checks and the rollback with no runner (release-track.mjs) ───────────────────────────

/** dev-api's look, as release-track.mjs and release-verify.mjs make it: one step over dev-release's data. */
function look(data, facts, now, mine = '0.3.870') {
  const cm = { data };
  const record = data.install ? JSON.parse(data.install) : null;
  const track = releaseTrackOf(cm);
  const release = releaseTrackRelease({ record, verify: track.verify });

  if (!release || !releaseTrackActive(cm)) {
    return data;
  }
  const next = releaseVerifyNext({
    release, record, facts: record?.state === 'installed' ? facts : null, pin: data.pin || '', now, good: track.good, versions: track.listed, mine,
  });
  const rows = record?.state === 'installed' ? releaseTrackRows(record.version, facts, track.verify?.rows, now) : null;

  return releaseTrackApply({
    data, release, next, rows, record, now,
  }) || data;
}

const factsFor = (v, devApi = v) => ({
  labels: { 'dev-api': v, 'external-services-api': v, 'ui-aggregator-api': v }, devApi: [{ pod: 'dev-api-1', ready: true, release: devApi }], aggregator: { ready: true, release: v }, seed: { ok: true, seed: 'abc', sum: { loaded: 'a1', held: 'a1' }, label: v }, reasons: {},
});

test('an update pressed with no runner is checked, verified, and its history kept', () => {
  const claim = releaseInstallClaim({ wanted: { version: '0.3.871', purpose: 'release' }, tab: 't', from: '0.3.870', now: NOW });
  let data = { ...releaseInstallData({}, claim), listed: JSON.stringify(['0.3.871', '0.3.870']) };

  data = look(data, null, NOW + 1000);
  assert.equal(releaseTrackOf({ data }).verify.state, 'installing');
  data = { ...data, install: JSON.stringify({ ...claim, state: 'installed', at: iso(-40_000) }) };
  data = look(data, factsFor('0.3.870'), NOW + 41_000);
  assert.equal(releaseTrackOf({ data }).verify.state, 'verifying', 'installed, no page of it loaded yet: waiting, not broken');
  data = { ...data, install: JSON.stringify({ ...claim, state: 'installed', at: iso(-40_000), loadedAt: iso(-60_000) }) };
  data = look(data, factsFor('0.3.871'), NOW + 120_000);
  const track = releaseTrackOf({ data });

  assert.equal(track.verify.state, 'verified');
  assert.equal(track.good, '0.3.871');
  assert.deepEqual(track.history.map((h) => [h.version, h.outcome, h.from]), [['0.3.871', 'verified', '0.3.870']]);
  assert.ok(Object.values(track.verify.rows).every((r) => r.ok && r.doneAt), 'every row passed, each with when');
  assert.equal(releaseTrackActive({ data }), false, 'nothing more to look at until the next press');
});

test('a bad version is rolled back at ten minutes: the pin to the version before, the failed row kept, then paused', () => {
  const claim = releaseInstallClaim({ wanted: { version: '0.3.923', purpose: 'release' }, tab: 't', from: '0.3.922', now: NOW });
  const loaded = { ...claim, state: 'installed', at: iso(-30_000), loadedAt: iso(-60_000) };
  const crash = { ...factsFor('0.3.923', '0.3.922'), reasons: { devApi: releaseTrackPodReason([{ status: { containerStatuses: [{ state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 40s' } }, lastState: { terminated: { exitCode: 3, reason: 'Error' } } }] } }]) } };
  let data = { ...releaseInstallData({}, claim), install: JSON.stringify(loaded), listed: JSON.stringify(['0.3.923', '0.3.922']) };

  data = look(data, crash, NOW + 5 * 60_000);
  assert.equal(releaseTrackOf({ data }).verify.state, 'verifying');
  assert.equal(data.pin || '', '', 'no rollback before ten minutes');
  data = look(data, crash, NOW + 60_000 + RELEASE_VERIFY_MS + 1000);
  let track = releaseTrackOf({ data });

  assert.equal(track.verify.state, 'rolling-back');
  assert.equal(track.verify.rollback.to, '0.3.922');
  assert.equal(data.pin, '0.3.922');
  assert.equal(track.verify.failedRows.devApi.ok, false);
  assert.match(track.verify.failedRows.devApi.message, /CrashLoopBackOff \(exit 3, Error\)/);
  // An administrator's page installs 0.3.922 back (release-install.ts); its first page loads; the checks pass.
  const back = releaseInstallClaim({ wanted: { version: '0.3.922', purpose: 'rollback' }, tab: 't2', from: '0.3.923', now: NOW + 12 * 60_000 });

  data = { ...releaseInstallData(data, back) };
  data = look(data, crash, NOW + 12 * 60_000 + 1000);
  assert.equal(releaseTrackOf({ data }).verify.state, 'rolling-back', 'the same rollback, its install under way');
  data = { ...data, install: JSON.stringify({ ...back, state: 'installed', at: iso(-13 * 60_000), loadedAt: iso(-14 * 60_000) }) };
  data = look(data, factsFor('0.3.922'), NOW + 15 * 60_000);
  track = releaseTrackOf({ data });
  assert.equal(track.verify.state, 'rolled-back');
  assert.equal(data.pin, '0.3.922', 'paused: the pin stays until a later version is installed');
  assert.deepEqual(track.history.map((h) => [h.version, h.outcome]), [['0.3.923', 'rolled-back'], ['0.3.922', 'returned']]);
  // Which service failed is kept in the history, though the rows check 0.3.922 by now (P5's re-grade found the
  // history saying "One of Dev's services").
  assert.equal(track.history[0].why, 'devApi');
  const view = releaseUpdatesView({
    role: 'admin', ours: '0.3.922', installed: '0.3.922', record: JSON.parse(data.install), track, pin: { pin: data.pin, at: data.at }, index: [{ version: '0.3.923', summary: 'x' }, { version: '0.3.922', summary: 'y' }], notes: [], now: NOW + 16 * 60_000,
  });

  assert.equal(view.state, 'went-back');
  assert.match(view.history.find((r) => r.version === '0.3.923').box, /^Workbench's API didn't start properly, so Workbench went back by itself\.$/);
  assert.match(view.blocks[0].text, /^Workbench went back to 0\.3\.922 because 0\.3\.923 didn't start properly: Workbench's API kept stopping\.$/);
  assert.equal(view.blocks[0].fix, 'Updates are paused. A newer version will be offered when it is published.');
});

test('going back by choice holds updates, says who, and Resume brings the offer back (U29 to U31)', () => {
  const claim = releaseInstallClaim({ wanted: { version: '0.3.870', purpose: 'rollback' }, tab: 't', from: '0.3.871', now: NOW });
  let data = {
    ...releaseInstallData({ good: '0.3.871' }, claim), pin: '0.3.870', hold: 'choice', holdBy: 'Leila', listed: JSON.stringify(['0.3.871', '0.3.870']),
  };

  data = { ...data, install: JSON.stringify({ ...claim, state: 'installed', at: iso(-30_000), loadedAt: iso(-40_000) }) };
  data = look(data, factsFor('0.3.870'), NOW + 60_000, '0.3.871');
  const track = releaseTrackOf({ data });

  assert.equal(track.verify.state, 'rolled-back');
  assert.equal(track.hold, 'choice');
  assert.deepEqual(track.history.map((h) => [h.version, h.outcome, h.by]), [['0.3.871', 'left', 'Leila'], ['0.3.870', 'returned', '']]);
  const view = releaseUpdatesView({
    role: 'admin', ours: '0.3.870', installed: '0.3.870', track, pin: { pin: '0.3.870', at: iso(0) }, index: [{ version: '0.3.871', summary: 'One.' }, { version: '0.3.870', summary: 'Zero.' }], notes: [], now: NOW + 70_000,
  });

  assert.equal(view.state, 'paused');
  assert.equal(view.face.id, 'resume');
  assert.match(view.second[0], /Leila went back from 0\.3\.871/);
  assert.match(view.inbox.title, /Leila paused them by going back\./);
  assert.ok(!view.inbox.action || view.inbox.action.id !== 'update', 'paused by choice: the newer version is not pushed in the inbox');
  const resumed = releaseUpdatesView({
    role: 'admin', ours: '0.3.870', installed: '0.3.870', track: { ...track, hold: '' }, pin: null, index: [{ version: '0.3.871', summary: 'One.' }, { version: '0.3.870', summary: 'Zero.' }], notes: [], now: NOW + 80_000,
  });

  assert.equal(resumed.state, 'available');
  assert.equal(resumed.inbox.version, '0.3.871');
  assert.equal(resumed.backTo, '', 'going back is to an earlier version: the one left is an update again');
  const ran = releaseUpdatesView({
    role: 'admin', ours: '0.3.871', installed: '0.3.871', track: { history: [{ version: '0.3.871', outcome: 'verified', from: '0.3.870', at: iso(0) }], hold: '' }, index: [{ version: '0.3.871' }, { version: '0.3.869' }], notes: [], now: NOW,
  });

  assert.equal(ran.backTo, '', '0.3.870 ran here, but the site no longer lists it');
  assert.equal(ran.dropped, 'Versions older than 0.3.869 are no longer on the chart site.', 'and one line says so (U32)');
  assert.equal(releaseUpdatesView({ ...ran, role: 'admin', ours: '0.3.871', installed: '0.3.871', track: { history: [{ version: '0.3.871', outcome: 'verified', from: '0.3.870', at: iso(0) }], hold: '' }, index: [{ version: '0.3.871' }, { version: '0.3.870' }], notes: [], now: NOW }).backTo, '0.3.870', 'Go back offers a version this Rancher ran that the site lists');
});

test('two tabs pressing together: one claim, one catalog call; the other is told the claim is held (U6, criterion 5)', () => {
  const install = read('release-install.ts');
  const press = install.slice(install.indexOf('export async function installByPress('), install.indexOf('export function releaseCarryOn('));

  assert.match(press, /if \(!await writeReleaseRecord\(read\.configMap, \{ \.\.\.releaseInstallData\(read\.configMap\?\.data, claim\), \.\.\.extra \}\)\) \{\n\s+return \{ outcome: 'held', why: 'another page took the claim first' \};/, 'the claim is a write with the resourceVersion read: of two, one wins');
  assert.ok(press.indexOf('writeReleaseRecord(read.configMap') < press.indexOf('installAs('), 'the catalog call comes only after the claim was won');
  assert.match(install, /if \(knownRepo\) \{\n\s+await devFetch\(repoPath\(UPGRADE, knownRepo\)/, 'with the repository known, one upgrade call, by its name');
  assert.match(install, /if \(wanted\.press && \(asked\.status === 401 \|\| asked\.status === 403\)\) \{/, 'a refusal is said at once (F3)');
  // Another page's fresh claim, of any version, holds a press (found on p5-fresh: a tab a few seconds behind pressed an
  // older version over the first tab's claim, and both asked Rancher to upgrade).
  assert.match(press, /if \(other\?\.state === 'installing' && other\.by !== RELEASE_INSTALL_TAB && Date\.now\(\) - \(Date\.parse\(other\.at\) \|\| 0\) < RELEASE_INSTALL_STALE_MS\) \{\n\s+return \{ outcome: 'held'/);
  assert.ok(press.indexOf("other?.state === 'installing'") < press.indexOf('writeReleaseRecord(read.configMap'), 'checked before the claim is written');
});

// ── Criterion 19 and section 9: the owner's cluster unchanged ────────────────────────────────────────────

test('the owner\'s cluster: the runner\'s Job, its chart address and the hand-off as they were; dev-api makes no catalog call', () => {
  devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension' }));
  const job = releaseRunnerJob({
    version: '0.3.900', sha: 'a'.repeat(40), workspace: 'lte-x', helper: 'h',
  });

  assert.equal(job.spec.template.spec.initContainers[2].env.find((e) => e.name === 'REPO_URL').value, RELEASE_RUNNER_REPO_URL);
  assert.equal(releaseRunnerRepoUrlOf({ spec: { clusterIP: '10.43.200.80' } }), 'http://10.43.200.80', 'the owner\'s Service says the same address');
  assert.equal(releaseRunnerRepoUrlOf({ spec: { clusterIP: '10.96.7.9' } }), 'http://10.96.7.9', 'another service range: its own address');
  assert.equal(releaseRunnerRepoUrlOf(null, 'https://charts.example/x/'), 'https://charts.example/x');
  assert.equal(releaseRunnerRepoUrlOf(null), RELEASE_RUNNER_REPO_URL);
  devSettingsUse(devSettingsFrom({}));
  const server = read('dev-api/server.mjs');
  const trackLook = server.slice(server.indexOf('async function releaseTrackLook('), server.indexOf('\n}\n', server.indexOf('async function releaseTrackLook(')));

  assert.match(trackLook, /if \(!auto\.holder \|\| releaseRunnerRepo\(\) \|\| releaseTrackHeld\.running\) \{\n\s+return;/, 'the public look is off while the runner is on');
  assert.doesNotMatch(server, /action=upgrade|catalog\.cattle\.io\.clusterrepos/, 'dev-api gains no catalog call');
  // The owner's tab gets no "is available" offer: the hand-off installs by itself (U7 does not apply).
  const owner = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('available', { now: NOW }), owner: true });

  assert.equal(owner.inbox, null);
  // And the runner's states are drawn in the same plain words (A4): a release the hand-off is installing.
  const installing = releaseUpdatesView({
    role: 'admin', owner: true, ours: '0.3.900', installed: '0.3.900', record: { version: '0.3.901', purpose: 'release', state: 'installing', by: 'other', at: iso(10_000), startedAt: iso(20_000) }, track: { verify: { state: 'installing', version: '0.3.901' }, history: [] }, index: [], notes: [], now: NOW,
  });

  assert.equal(installing.state, 'claim-held');
  assert.equal(installing.inbox.title, 'Another administrator\'s page is installing 0.3.901 (started 20 s ago).');
});

test('a page reads dev-release only through release-install.ts and writes only through its writer; members write nothing', () => {
  const updates = read('release-updates.ts');

  assert.doesNotMatch(updates, /method:\s*'(PUT|POST|PATCH|DELETE)'/, 'no write of its own: every press goes through release-install.ts');
  assert.match(updates, /updates\.configMap = \(await readReleaseRecord\(\)\)\.configMap;/);
  assert.match(updates, /if \(status === 403 \|\| status === 401\) \{\n\s+updates\.recordUnreadable = true;/, 'a member Rancher refuses stops asking');
  // Nothing while the tab is hidden, and the index at most every 15 minutes (U39).
  assert.match(updates, /if \(hidden\(\)\) \{\n\s+return;\n\s+\}/);
  assert.match(updates, /Date\.now\(\) - updates\.indexAt > RELEASE_UPDATES_INDEX_MS/);
  assert.doesNotMatch(updates, /fetch\(['`]https?:/, 'the browser never calls the chart site (U1)');
});

// ── U15, U16, U34: promotion to the public site, after verified and apart from the release ──────────────────

test('promotion names the skills repository new installations follow, or says it publishes without one', async() => {
  const { releasePromoteSkillsRefusal } = await import('../release-promote.mjs');

  assert.match(releasePromoteSkillsRefusal({}), /--skills-repo owner\/name/, 'never silently a chart with no skills');
  assert.equal(releasePromoteSkillsRefusal({ skills: 'someone/skills' }), '');
  assert.equal(releasePromoteSkillsRefusal({ without: true }), '');
  assert.match(releasePromoteSkillsRefusal({ skills: 'someone/skills', without: true }), /not both/);
  assert.match(releasePromoteSkillsRefusal({ skills: 'https://example.com/x' }), /not an owner\/name/);
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'promote-release.mjs'), 'utf8');

  assert.match(script, /releasePromoteSkillsRefusal\(\{ skills, without: !!args\['no-skills-repo'\] \}\)/);
  assert.match(script, /DEFAULT_SKILLS_REPO: skills,/, 'what it names is what release-site.sh writes into the chart');
});

test('promotion copies only a release verified here, keeps 20, and touches nothing of the owner\'s release', async() => {
  const { releasePromoteRefusal, RELEASE_PROMOTE_KEEP } = await import('../release-promote.mjs');

  assert.equal(RELEASE_PROMOTE_KEEP, 20);
  assert.equal(releasePromoteRefusal({ release: { version: '0.3.900', state: 'verified' }, version: '0.3.900' }), '');
  for (const state of ['ready', 'installing', 'verifying', 'rolling-back', 'rolled-back', 'install-failed', 'unverified']) {
    assert.match(releasePromoteRefusal({ release: { version: '0.3.900', state }, version: '0.3.900' }), /not verified/, state);
  }
  assert.equal(releasePromoteRefusal({ release: { version: '0.3.901', state: 'building', history: [{ version: '0.3.900', state: 'verified' }] }, version: '0.3.900' }), '', 'an earlier verified release, from the history');
  assert.match(releasePromoteRefusal({ release: null, version: '0.3.900' }), /has not been verified/);
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'promote-release.mjs'), 'utf8');

  assert.ok(script.indexOf('releasePromoteRefusal(') < script.indexOf('release-site.sh\')'), 'the check comes before anything is laid out');
  assert.match(script, /REPO_URL: url, KEEP: String\(RELEASE_PROMOTE_KEEP\), GUARD_TREE: ROOT/, 'the publish guard runs (release-site.sh refuses an https site where it cannot)');
  assert.doesNotMatch(script.replace(/^\/\/.*$/gm, ''), /\bpush\b|charts:charts|dev-release|kubectl|method: '(PUT|POST|PATCH|DELETE)'/, 'it never pushes, writes the record or touches the cluster');
  // And the runner never waits for it: promotion is no state of the runner's (RELEASE_VERIFY_SETTLING unchanged).
  const { RELEASE_VERIFY_SETTLING } = await import('../dev-api/release-verify.mjs');

  assert.deepEqual(RELEASE_VERIFY_SETTLING, ['ready', 'installing', 'verifying', 'rolling-back']);
});

test('an update made on Rancher\'s Extensions page is checked too: the first administrator page of it writes the record (U5)', () => {
  const updates = read('release-updates.ts');
  const adopt = updates.slice(updates.indexOf('async function adoptOutsideUpdate('), updates.indexOf('\n}\n', updates.indexOf('async function adoptOutsideUpdate(')));

  assert.match(adopt, /if \(adopted \|\| runnerOn\(\) \|\| updates\.role !== 'admin'/, 'once a load, an administrator\'s, never on the owner\'s cluster');
  assert.match(adopt, /!before \|\| before === OUR_VERSION \|\| !releaseUpdatesLater\(OUR_VERSION, before\)/, 'a fresh install, or a version gone back to, is left alone');
  assert.match(adopt, /state: 'installed', by: RELEASE_INSTALL_TAB, from: track\.good \|\| before/, 'from the version last verified here: what a rollback goes back to');
  assert.match(adopt, /await rewrite\(/, 'through release-install.ts\'s one writer');
});

test('installed back while this tab runs the version left: Reload page, in the section and the inbox (criterion 12)', () => {
  const view = releaseUpdatesView({
    role:   'admin', ours: '0.3.943', installed: '0.3.942', index: [], notes: [], now: NOW,
    record: {
      version: '0.3.942', purpose: 'rollback', state: 'installed', from: '0.3.943', startedAt: iso(30_000), at: iso(10_000),
    },
    track: { verify: { state: 'rolling-back', version: '0.3.943', cycle: iso(900_000), rollbackCycle: iso(30_000), rollback: { to: '0.3.942' } }, history: [] },
    pin:   { pin: '0.3.942', at: iso(60_000) },
  });

  assert.equal(view.state, 'going-back');
  assert.equal(view.face.id, 'reload');
  assert.equal(view.inbox.action.id, 'reload');
  assert.match(view.inbox.title, /^Workbench 0\.3\.942 is installed again\. Reload this page to use it\.$/);
});

test('a newer version listed right after an update is offered at once, not held back by "Running"', () => {
  const facts = releaseUpdatesPreviewFacts('running', { now: NOW });
  const view = releaseUpdatesView({ ...facts, index: [{ version: '0.3.872', summary: 'Two.', rancherRange: '' }, ...facts.index] });

  assert.equal(view.state, 'available');
  assert.equal(view.inbox.version, '0.3.872');
  assert.equal(releaseUpdatesView(facts).state, 'running');
});

test('Go back never offers a version the checks rolled back here', async() => {
  const { releaseUpdatesRanHere } = await import('../release-updates.mjs');
  const history = [
    { version: '0.3.951', outcome: 'verified', from: '0.3.950' }, { version: '0.3.953', outcome: 'rolled-back', from: '' }, { version: '0.3.951', outcome: 'returned', from: '0.3.953' },
    { version: '0.3.954', outcome: 'verified', from: '0.3.953' },
  ];

  assert.deepEqual(releaseUpdatesRanHere(history, '0.3.954'), ['0.3.951', '0.3.950']);
  // Not after Resume updates either, and not a version left before its checks passed (the re-grade's history: 0.3.973
  // rolled back then resumed, 0.3.976 gone back from during its checks).
  const regrade = [
    { version: '0.3.972', outcome: 'verified', from: '0.3.970' }, { version: '0.3.973', outcome: 'rolled-back', from: '' }, { version: '0.3.972', outcome: 'returned', from: '0.3.973' },
    { version: '0.3.974', outcome: 'verified', from: '0.3.972' }, { version: '0.3.973', outcome: 'resumed', from: '' }, { version: '0.3.975', outcome: 'verified', from: '0.3.974' },
    { version: '0.3.976', outcome: 'left', from: '' }, { version: '0.3.975', outcome: 'returned', from: '0.3.976' },
  ];

  assert.deepEqual(releaseUpdatesRanHere(regrade, '0.3.977'), ['0.3.975', '0.3.974', '0.3.972', '0.3.970']);
});

test('installed back while this page still runs the version left: the services wait for the reload, said so', () => {
  const view = releaseUpdatesView({
    role:   'admin', ours: '0.3.976', installed: '0.3.975', index: [], notes: [], now: NOW,
    record: {
      version: '0.3.975', purpose: 'rollback', state: 'installed', from: '0.3.976', startedAt: iso(60_000), at: iso(30_000),
    },
    track: { verify: { state: 'rolling-back', version: '0.3.976', cycle: iso(60_000), rollbackCycle: iso(60_000), rollback: { to: '0.3.975', chosen: true } }, history: [] },
    pin:   { pin: '0.3.975', at: iso(60_000) },
  });
  const rows = view.blocks.find((b) => b.kind === 'rows').rows.filter((r) => r.object);

  assert.ok(rows.every((r) => r.words === 'Goes back when this page reloads' && r.status === 'pending'));
  // After the reload, while the services roll back, the head says going back, never "Updating to".
  const after = releaseUpdatesView({
    role: 'admin', ours: '0.3.975', installed: '0.3.975', index: [], notes: [], now: NOW, phase: 'upgrading',
    record: {
      version: '0.3.975', purpose: 'rollback', state: 'installed', from: '0.3.976', startedAt: iso(60_000), at: iso(30_000),
    },
    track: { verify: null, history: [], hold: 'choice' },
    pin:   { pin: '0.3.975', at: iso(60_000) },
  });

  assert.notEqual(after.state, 'rolling');
  assert.doesNotMatch(after.statusText, /^Updating/);
});

test('"reload this page to finish going back" is said until the page has been reloaded, and not after (V51)', () => {
  const said = (ours) => releaseUpdatesView({
    role:   'admin', ours, installed: '0.3.975', index: [], notes: [], now: NOW,
    record: {
      version: '0.3.975', purpose: 'rollback', state: 'installed', from: '0.3.976', startedAt: iso(60_000), at: iso(30_000),
    },
    track: { verify: { state: 'rolling-back', version: '0.3.976', cycle: iso(60_000), rollbackCycle: iso(60_000), rollback: { to: '0.3.975' } }, history: [] },
    pin:   { pin: '0.3.975', at: iso(60_000) },
  }).blocks.find((b) => b.kind === 'rows').rows[0].failure.fix;

  assert.equal(said('0.3.976'), 'Workbench 0.3.975 is installed again: reload this page to finish going back.');
  assert.equal(said('0.3.975'), 'Workbench is going back to 0.3.975 by itself. There is nothing to press.');
});

test('F9 only when nothing Dev did explains older pages: a go-back that finished is not a downgrade from Rancher\'s page', () => {
  const base = {
    role: 'admin', ours: '0.3.960', installed: '0.3.960', services: '0.3.961', index: [{ version: '0.3.961' }, { version: '0.3.960' }], notes: [], now: NOW, track: { history: [] },
  };

  assert.equal(releaseUpdatesView({ ...base, record: { version: '0.3.961', purpose: 'release', state: 'installed', at: iso(600_000) } }).state, 'downgraded-outside');
  assert.notEqual(releaseUpdatesView({ ...base, record: { version: '0.3.960', purpose: 'rollback', state: 'installed', at: iso(60_000) } }).state, 'downgraded-outside');
});

test('"Running" belongs to the visit that went through the update; a page opened after it says Up to date, with Check for updates as its face', () => {
  const facts = releaseUpdatesPreviewFacts('running', { now: NOW });
  const finished = Date.parse(facts.track.verify.finishedAt);

  assert.equal(releaseUpdatesView({ ...facts, visitStart: finished - 60_000 }).state, 'running');
  const later = releaseUpdatesView({ ...facts, visitStart: finished + 5 * 60_000 });

  assert.equal(later.state, 'current');
  assert.equal(later.face.id, 'check');
});

// ── The cold reader's three gaps (P5 pass 11, task 2) ───────────────────────────────────────────────────────

test('Go back is one press away, in the danger variant, once a service is late while a new version is checked; a member is handed none', () => {
  // A roll going as usual has no button (the cold reader read a red Go back there as a failed update).
  assert.equal(releaseUpdatesView(releaseUpdatesPreviewFacts('rolling', { now: NOW })).face, null);
  const facts = releaseUpdatesPreviewFacts('rolling-slow', { now: NOW });
  const view = releaseUpdatesView(facts);

  assert.equal(view.state, 'rolling');
  assert.deepEqual([view.face.id, view.face.variant, view.face.version], ['go-back', 'danger', '0.3.870']);
  assert.match(view.face.label, /^Go back to 0\.3\.870…$/);
  assert.ok(view.ranHere.includes('0.3.870'), 'the sheet offers it');
  // An update from a first install Rancher made itself has no history: the version it left is still where Go back goes.
  const first = releaseUpdatesView({ ...facts, track: { ...facts.track, history: [] } });

  assert.equal(first.face.version, '0.3.870');
  assert.equal(releaseUpdatesView({ ...facts, role: 'member' }).face, null);
  // The owner's cluster keeps what it had: no new Go back from the record there.
  assert.equal(releaseUpdatesView({ ...facts, owner: true, track: { ...facts.track, history: [] } }).ranHere.includes('0.3.870'), false);
});

test('Version history says "Being checked" for the version being checked, never "Running now" under Updating', () => {
  const rolling = releaseUpdatesView(releaseUpdatesPreviewFacts('rolling', { now: NOW }));
  const row = rolling.history.find((r) => r.version === '0.3.871');

  assert.match(row.mark, /Being checked$/);
  assert.equal(row.markTone, 'working');
  assert.ok(!rolling.history.some((r) => /Running now/.test(r.mark)));
  const back = releaseUpdatesView(releaseUpdatesPreviewFacts('going-back', { now: NOW }));

  assert.match(back.history.find((r) => r.version === '0.3.871').mark, /Didn't start properly$/);
  const running = releaseUpdatesView(releaseUpdatesPreviewFacts('running', { now: NOW }));

  assert.match(running.history.find((r) => r.version === '0.3.871').mark, /Running now$/);
});

test('the bell counts a finished update, which this tab reloads for, and no other news of a version', () => {
  const quiet = (id) => releaseUpdatesView(releaseUpdatesPreviewFacts(id, { now: NOW })).inbox.quiet;

  assert.equal(quiet('installed'), false);
  for (const id of ['available', 'installing', 'rolling', 'rolling-slow']) {
    assert.equal(quiet(id), true, id);
  }
});

test('a late service is said in the inbox and the section, with why and the fix last; a roll that is merely slow is not', () => {
  const late = releaseUpdatesView(releaseUpdatesPreviewFacts('rolling-slow', { now: NOW }));

  assert.equal(late.blocks[0].id, 'late');
  assert.equal(late.blocks[0].text, 'Workbench\'s API is taking longer than usual: it kept stopping.');
  assert.match(late.blocks[0].quote, /^CrashLoopBackOff/);
  assert.match(late.blocks[0].fix, /^Press Go back to 0\.3\.870 now, or wait: Workbench goes back by itself in \d+ min\.$/);
  assert.equal(late.inbox.title, `${ late.blocks[0].text } ${ late.blocks[0].fix }`, 'one sentence and the fix last, wrapped whole');
  // One instruction: the slow row adds no "It may still finish" of its own.
  assert.ok(late.blocks.find((b) => b.kind === 'rows').rows.every((r) => !r.under));
  assert.deepEqual([late.inbox.group, late.inbox.quiet, late.inbox.action.id, late.inbox.action.variant], ['fyi', true, 'go-back', 'danger']);
  assert.notEqual(late.inbox.fp, releaseUpdatesView(releaseUpdatesPreviewFacts('rolling', { now: NOW })).inbox.fp, 'its own fingerprint pulses the bell again');
  // Under a minute nothing is late, whatever the usual time.
  const healthy = releaseUpdatesView(releaseUpdatesPreviewFacts('rolling', { now: NOW }));

  assert.equal(healthy.late, undefined);
  assert.equal(healthy.inbox.action.id, 'show-progress');
  assert.equal(healthy.inbox.title, 'Updating Workbench\'s services…');
  const member = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('rolling-slow', { now: NOW }), role: 'member' });

  assert.match(member.inbox.title, /taking longer than usual.*goes back to 0\.3\.870 by itself\.$/);
  assert.equal(member.inbox.action, null);
  assert.deepEqual(releaseUpdatesForbidden(releaseUpdatesAllCopy()), []);
});

test('a member\'s page Dev answers reads the chart repository too, so Settings says a newer version exists (criterion 3)', () => {
  const source = read('release-updates.ts');
  const member = source.slice(source.indexOf('} else if (updates.role === \'member\''), source.indexOf('function schedule'));

  assert.match(member, /await readRepo\(\);/);
  assert.match(source, /installState\.devApiReachable\) \{\n\s+await Promise\.all\(\[readRecord\(\), readRepo\(\{ withIndex: true \}\)\]\)/);
  assert.match(releaseUpdatesView(releaseUpdatesPreviewFacts('member-available', { now: NOW })).blocks.at(-1).text, /^A Rancher administrator can install it\.$/);
});

test('an update made on Rancher\'s page while updates are paused ends the pause, and this load\'s installers run again', () => {
  const source = read('release-updates.ts');
  const adopt = source.slice(source.indexOf('async function adoptOutsideUpdate'), source.indexOf('/** Above zero when'));

  assert.match(adopt, /cleared = !!pin && releaseUpdatesLater\(OUR_VERSION, pin\);/);
  assert.match(adopt, /pin: '', reason: `cleared: \$\{ OUR_VERSION \} was installed from Rancher's Extensions page/);
  assert.match(adopt, /if \(cleared && pinnedInstalls\(\)\.length\) \{\n\s+forgetReleasePin\(\);\n\s+await retryClusterInstall\(\)/);
  assert.match(read('api-bootstrap.ts'), /export function forgetReleasePin\(\): void \{\n\s+releasePinRead = null;\n\s+releasePinKnown = null;\n\s+releasePinSkips\.clear\(\);/);
});

test('Version history marks a version by the newest thing that happened to it: gone back from, then installed again, ran here', async() => {
  const { releaseUpdatesMark } = await import('../release-updates.mjs');
  const history = [
    { version: '0.3.974', outcome: 'verified', at: iso(600_000), from: '0.3.972' }, { version: '0.3.974', outcome: 'left', at: iso(500_000), by: 'Default Admin' },
    { version: '0.3.972', outcome: 'returned', at: iso(480_000), from: '0.3.974' }, { version: '0.3.974', outcome: 'verified', at: iso(400_000), from: '0.3.972' },
    { version: '0.3.975', outcome: 'verified', at: iso(100_000), from: '0.3.974' },
  ];

  assert.match(releaseUpdatesMark('0.3.974', { history, installed: '0.3.975', me: 'p5-reader' }).mark, /^Ran here/);
  assert.match(releaseUpdatesMark('0.3.974', { history: history.slice(0, 3), installed: '0.3.972', me: 'p5-reader' }).mark, /^Default Admin went back from it on /);
});

test('a service the update did not change says "No change needed", muted, never "Updated · took 0 s"; paused says what Resume does', async() => {
  const facts = releaseUpdatesPreviewFacts('rolling', { now: NOW });
  const rows = (view) => view.blocks.find((b) => b.kind === 'rows').rows;
  // The preview's agent boot does not change between 0.3.870 and 0.3.871; external-services-api got the same code.
  const view = releaseUpdatesView({ ...facts, stampedOnly: ['external-services-api'] });

  assert.deepEqual(rows(view).filter((r) => r.status === 'same').map((r) => [r.id, r.words]), [['extApi', 'No change needed'], ['agent', 'No change needed']]);
  assert.match(view.blocks.find((b) => b.kind === 'rows').counter, /^2 of 4 updated$/);
  const changed = releaseUpdatesView({ ...facts, index: facts.index.map((e) => (e.version === '0.3.871' ? { ...e, boot: 'boot-z' } : e)) });

  assert.equal(rows(changed).find((r) => r.id === 'agent').status, 'ready');
  const { RELEASE_UPDATES_RESUME_NOTE } = await import('../release-updates.mjs');

  for (const id of ['paused', 'went-back']) {
    assert.ok(releaseUpdatesView(releaseUpdatesPreviewFacts(id, { now: NOW })).blocks.some((b) => b.text === RELEASE_UPDATES_RESUME_NOTE), id);
  }
  assert.equal(RELEASE_UPDATES_RESUME_NOTE, 'Resume updates installs nothing. It only lets new versions be offered again.');
  assert.match(read('api-bootstrap.ts'), /await noteStampedOnly\(base, namespace, EXT_API_NAME, \{ 'server\.mjs': EXT_API_SERVER \}\)\.catch\(\(\) => undefined\);\n\s+const sourced = await ensureSourceConfigMap\(base, namespace, EXT_API_NAME/);
});
