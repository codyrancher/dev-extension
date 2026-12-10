// Multi-user phase 2 (design review R4-S2, `r2-gate-goback-sheet-d-desktop.png`): Go back from Finish's card, and from
// its Failed sheet, offers only versions that run without Finish. An earlier R2 also needs it, so going back to one would
// restart the services into the same card. The version section's own Go back is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { releaseUpdatesBackWithoutFinish } from '../release-updates.mjs';
import { finishUpdateCard } from '../finish-update.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const FIVE = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'];
/** The chart site as N=21 had it (release-updates.mjs releaseUpdatesFromIndex): two R2s, an R1 and the phase 1 floor. */
const INDEX = [
  { version: '0.3.10021', needs: FIVE },
  { version: '0.3.10020', needs: [] },
  { version: '0.3.10019', needs: FIVE },
  { version: '0.3.10006', needs: [] },
];

test('from the card: only versions whose chart names no migration it needs, newest first; Go back is the first', () => {
  const view = { installed: '0.3.10021', ranHere: ['0.3.10020', '0.3.10019'], backTo: '0.3.10020', state: 'current' };
  const back = releaseUpdatesBackWithoutFinish(view, INDEX);

  assert.deepEqual(back.ranHere, ['0.3.10020'], 'the earlier R2 is not offered');
  assert.equal(back.backTo, '0.3.10020');
  assert.equal(back.installed, '0.3.10021', 'the rest of the view as it was');
  assert.equal(back.state, 'current');
  assert.deepEqual(view.ranHere, ['0.3.10020', '0.3.10019'], 'the version section\'s view is not changed');
  // Newest first, as ranHere is: an R2 ahead of the R1 does not take Go back's place.
  assert.equal(releaseUpdatesBackWithoutFinish({ ranHere: ['0.3.10019', '0.3.10006'] }, INDEX).backTo, '0.3.10006');
  // Only R2s ran here before: nothing to go back to, so the card has no Go back.
  const none = releaseUpdatesBackWithoutFinish({ ranHere: ['0.3.10019'] }, INDEX);

  assert.deepEqual([none.ranHere, none.backTo], [[], '']);
  assert.deepEqual(finishUpdateCard({ form: 'needed', admin: true, backTo: none.backTo, link: '' }).menu, []);
  // A version the chart site does not list cannot say what it needs, and the index unread says nothing: neither offered.
  assert.deepEqual(releaseUpdatesBackWithoutFinish({ ranHere: ['0.3.10005'] }, INDEX).ranHere, []);
  assert.deepEqual(releaseUpdatesBackWithoutFinish({ ranHere: ['0.3.10020'] }, null).ranHere, []);
  // The previews' chart (release-updates-previews.mjs) names no needs: their Go back is unchanged.
  assert.deepEqual(releaseUpdatesBackWithoutFinish({ ranHere: ['0.3.869', '0.3.868'] }, [{ version: '0.3.869' }, { version: '0.3.868' }]).ranHere, ['0.3.869', '0.3.868']);
});

test('the card\'s Go back, its press, and the Failed sheet\'s Go back all take that view; the version section keeps its own', () => {
  const updates = read('release-updates.ts');
  const setup = read('components/setup/ClusterSetup.vue');
  const sheets = read('components/version/VersionSheets.vue');

  assert.match(updates, /export function updatesViewBeforeFinish\(preview = ''\): Json \{\n\s+const base = facts\(\);\n\n\s+return releaseUpdatesBackWithoutFinish\(updatesView\(preview\), preview \? releaseUpdatesPreviewFacts\(preview, \{ \.\.\.base, now: updates\.now \}\)\?\.index : base\.index\);/);
  assert.match(updates, /export function updatesView\(preview = ''\): Json \{\n\s+const base = facts\(\);\n\s+const shown = [^\n]*\n\n\s+return releaseUpdatesView\(shown \|\| base\);\n\}/, 'the version section\'s view is as it was');
  assert.match(setup, /return this\.preview \? \(this\.finishForm === 'setup' \? '' : updatesViewBeforeFinish\('finish'\)\.backTo\) : updatesViewBeforeFinish\(\)\.backTo \|\| '';/);
  assert.match(setup, /runVersionAction\('go-back', updatesViewBeforeFinish\(\), this\.finishCard\.menu\.find/);
  assert.match(sheets, /finishBack\(row\) \{\n\s+runVersionAction\('go-back', updatesViewBeforeFinish\(\), row \|\| \{\}\);/);
  assert.doesNotMatch(setup + sheets, /updatesView\(/, 'nothing tied to Finish reads the unfiltered view');
});
