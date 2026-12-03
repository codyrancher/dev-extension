// What's new in the Workbench menu (whats-new.mjs): the installed version's tour for everyone, the Live build's for an admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseTourId, whatsNewTours } from '../whats-new.mjs';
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
