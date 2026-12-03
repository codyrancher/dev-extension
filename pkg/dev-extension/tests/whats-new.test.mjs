// What's new in the Workbench menu (whats-new.mjs): the installed version's tour for everyone, the Live build's for an admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseTourId, whatsNewTours } from '../whats-new.mjs';
import { readTour } from '../tour-format.mjs';

const SHA = '3f2a1c9e0b7d4a6f8e1c2b3a4d5e6f708192a3b4';
const tours = [
  { id: 'how-it-works' }, { id: 'release-0-3-87606' }, { id: 'release-0-3-87607' }, { id: 'live-689d17c6' }, { id: 'live-3f2a1c9e' },
];

test('a released version\'s tour is named after its version, a valid tour id', () => {
  assert.equal(releaseTourId('0.3.87607'), 'release-0-3-87607');
  assert.equal(releaseTourId(''), '');
  assert.equal(releaseTourId('0.3.87607-rc1'), '');
  assert.deepEqual(readTour({ format: 1, id: releaseTourId('0.3.87607'), title: 'What\'s new in 0.3.87607', channel: 'stable', steps: [{ id: 'a', title: 'A', body: 'x' }] }).problems, []);
});

test('everyone sees the installed version\'s tour, and nothing older or not about a change', () => {
  assert.deepEqual(whatsNewTours(tours, { installed: '0.3.87607', liveSha: SHA }).map((t) => t.id), ['release-0-3-87607']);
});

test('an admin also sees the Live build\'s tour, and only that build\'s', () => {
  assert.deepEqual(whatsNewTours(tours, { installed: '0.3.87607', liveSha: SHA, admin: true }).map((t) => t.id), ['release-0-3-87607', 'live-3f2a1c9e']);
  assert.deepEqual(whatsNewTours(tours, { installed: '0.3.87608', liveSha: '', admin: true }).map((t) => t.id), []);
});
