// Where a guided tour's card goes (tour-place.mjs): beside, under, over, then the corner that covers the least.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  placeCard, around, onScreen, covers, TOUR_GAP, TOUR_MARGIN
} from '../tour-place.mjs';

const view = { width: 1440, height: 900 };
const size = { width: 400, height: 200 };

test('with nothing to point at, the card is in the middle', () => {
  assert.deepEqual(placeCard({ view, size }), { top: 350, left: 520 });
});

test('beside the spotlight when there is room on its right', () => {
  const at = placeCard({ view, size, boxes: [{ x: 100, y: 100, width: 300, height: 40 }] });

  assert.deepEqual(at, { top: 100, left: 400 + TOUR_GAP });
});

test('under a spotlight as wide as the screen, over it when the bottom is full, and "below" asks for under first', () => {
  const wide = { x: 20, y: 100, width: 1400, height: 300 };

  assert.equal(placeCard({ view, size, boxes: [wide] }).top, 400 + TOUR_GAP);
  assert.equal(placeCard({ view, size, boxes: [{ ...wide, y: 600, height: 280 }] }).top, 600 - TOUR_GAP - 200);
  assert.equal(placeCard({ view, size, boxes: [{ x: 100, y: 100, width: 300, height: 40 }], place: 'below' }).top, 140 + TOUR_GAP);
});

test('a card never lands on a spotlight when a corner is free of all of them', () => {
  const boxes = [{ x: 20, y: 20, width: 1400, height: 330 }, { x: 20, y: 380, width: 600, height: 330 }];
  const at = placeCard({ view, size, boxes });

  assert.equal(covers(at, size, boxes), 0);
  assert.deepEqual(at, { top: view.height - 200 - TOUR_MARGIN, left: view.width - 400 - TOUR_MARGIN });
});

test('a spotlight around several boxes is their union, padded; a box is clipped to the screen', () => {
  assert.deepEqual(around([{ x: 10, y: 10, width: 10, height: 10 }, { x: 40, y: 30, width: 10, height: 10 }], 2), { x: 8, y: 8, width: 44, height: 34 });
  assert.equal(around([]), null);
  assert.deepEqual(onScreen({ x: -50, y: 10, width: 100, height: 20 }, view), { x: 0, y: 10, width: 50, height: 20 });
  assert.equal(onScreen({ x: 0, y: 950, width: 10, height: 10 }, view), null);
});
