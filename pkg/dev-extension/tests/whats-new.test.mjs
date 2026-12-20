// What's new in the Workbench menu (whats-new.mjs): the installed version's tour for everyone, the Live build's for an admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  releaseTourId, whatsNewTours, unplayedWhatsNew, readPlayed, withPlayed, PLAYED_KEY, PLAYED_MAX, workbenchMenuLabel, WHATS_NEW_WHY
} from '../whats-new.mjs';
import { readFileSync } from 'node:fs';
import { readTour } from '../tour-format.mjs';

const tours = [
  { id: 'how-it-works' }, { id: 'release-0-3-87606' }, { id: 'release-0-3-87607' }, { id: 'live-689d17c6' }, { id: 'live-3f2a1c9e' },
];

test('a released version\'s tour is named after its version, a valid tour id', () => {
  assert.equal(releaseTourId('0.3.87607'), 'release-0-3-87607');
  assert.equal(releaseTourId(''), '');
  assert.equal(releaseTourId('0.3.87607-rc1'), '');
  assert.deepEqual(readTour({ format: 1, id: releaseTourId('0.3.87607'), title: 'What\'s new in 0.3.87607', channel: 'stable', steps: [{ id: 'a', title: 'A', body: 'x' }] }).problems, []);
});

test('What\'s new lists the installed version\'s tour, in any tab, and nothing older, nothing of Live, nothing not about a change', () => {
  assert.deepEqual(whatsNewTours(tours, { installed: '0.3.87607' }).map((t) => t.id), ['release-0-3-87607']);
  assert.deepEqual(whatsNewTours(tours, { installed: '0.3.87608' }).map((t) => t.id), []);
  assert.deepEqual(whatsNewTours(null, { installed: '0.3.87607' }), []);
});

test('the installed version\'s tour is new until this browser has played it', () => {
  assert.equal(unplayedWhatsNew(tours, { installed: '0.3.87607', played: [] }), 'release-0-3-87607');
  assert.equal(unplayedWhatsNew(tours, { installed: '0.3.87607', played: ['release-0-3-87606'] }), 'release-0-3-87607');
  assert.equal(unplayedWhatsNew(tours, { installed: '0.3.87607', played: ['release-0-3-87607'] }), '');
  assert.equal(unplayedWhatsNew(tours, { installed: '0.3.87608', played: [] }), '', 'no tour of the installed version, nothing new');
  assert.equal(unplayedWhatsNew(tours, { installed: '0.3.87607' }), 'release-0-3-87607');
  assert.equal(unplayedWhatsNew(null, { installed: '0.3.87607', played: null }), '');
});

test('what is kept of the tours played reads anything without throwing, and stays small', () => {
  assert.equal(PLAYED_KEY, 'dev.whatsNew.played');
  assert.deepEqual(readPlayed(JSON.stringify(['release-0-3-87607'])), ['release-0-3-87607']);
  assert.deepEqual(readPlayed(null), []);
  assert.deepEqual(readPlayed(''), []);
  assert.deepEqual(readPlayed('{not json'), []);
  assert.deepEqual(readPlayed('{"release-0-3-87607":true}'), []);
  assert.deepEqual(readPlayed(JSON.stringify(['a', 2, '', null, 'b'])), ['a', 'b']);

  assert.deepEqual(withPlayed([], 'release-0-3-87607'), ['release-0-3-87607']);
  assert.deepEqual(withPlayed(['a', 'b'], 'a'), ['b', 'a'], 'played again: once, as the newest');
  assert.deepEqual(withPlayed(null, 'a'), ['a']);
  assert.deepEqual(withPlayed(['a'], ''), ['a']);

  const many = Array.from({ length: PLAYED_MAX }, (_, i) => `t-${ i }`);
  const kept = withPlayed(many, 'newest');

  assert.equal(kept.length, PLAYED_MAX);
  assert.equal(kept[0], 't-1', 'the oldest goes');
  assert.equal(kept[PLAYED_MAX - 1], 'newest');
});

test('the Workbench menu button pulses while What\'s new has a tour not played here, in any tab, beside Live\'s own rule, and its name says why', () => {
  const liveWhy = 'Live has changes not in stable: its checkout has uncommitted changes.';

  assert.equal(workbenchMenuLabel(), undefined, 'a stable tab with nothing new is named by its words');
  assert.equal(workbenchMenuLabel({ liveWhy }), `Workbench menu. New: ${ liveWhy }`, 'Live alone, as before');
  assert.equal(workbenchMenuLabel({ whatsNew: true }), `Workbench menu. New: ${ WHATS_NEW_WHY }`);
  assert.equal(workbenchMenuLabel({ liveWhy, whatsNew: true }), `Workbench menu. New: ${ liveWhy } ${ WHATS_NEW_WHY }`, 'both, Live first');
  assert.equal(workbenchMenuLabel({ liveTab: true }), 'Workbench menu, Live build');
  assert.equal(workbenchMenuLabel({ liveTab: true, whatsNew: true }), `Workbench menu, Live build. New: ${ WHATS_NEW_WHY }`);
  assert.match(WHATS_NEW_WHY, /^What's new /);

  const read = (file) => readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /brandPulse\(\) \{\n\s+return this\.pulse \|\| this\.whatsNewPulse \|\| Boolean\(this\.hooksRow\?\.pulse\);/, 'What\'s new is beside Live\'s rule, not in it, and hooks beside both');
  assert.match(shell, /const label = workbenchMenuLabel\(\{ liveTab: this\.liveTab, liveWhy: this\.pulse \? this\.liveDiff\.why : '', whatsNew: this\.whatsNewPulse \}\);/);
  assert.match(shell, /:pulse="!narrow && brandPulse"\n\s+:aria-label="switcherLabel"\n\s+data-testid="dev-menu-toggle"/);
  assert.match(read('ui/base/UiBrandButton.vue'), /'ui-brand-button--pulse': pulse,/, 'a live tab\'s button breathes when asked to');
});
