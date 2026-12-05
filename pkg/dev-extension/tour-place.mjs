/**
 * Where a guided tour's card goes (tour-format.mjs; the player is components/tour/). The spotlights are boxes on the
 * screen; the card goes beside them where there is room, else under, else over, else in the corner that covers the
 * least of them, and never over the words or the controls the step points at when another place is free. The same rule
 * the presentations of the Hack Week tours used, so a tour that read well there reads the same here.
 *
 * Pure, for tests/tour-place.test.mjs.
 */

/** Room around the spotlight and from the screen's edge, in pixels. */
export const TOUR_GAP = 18;
export const TOUR_MARGIN = 16;
/** A spotlight's padding around what it points at. */
export const TOUR_PADDING = 6;
/** The narrowest a card gets to fit beside something. */
export const TOUR_NARROW = 260;
/** A card's width: the story's two columns, a wide card, any other. */
export const TOUR_CARD_WIDTH = { story: 680, wide: 520, card: 400 };

/** The part of a box that is on the screen, or null when none of it is. */
export function onScreen(box, view) {
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, view.width);
  const bottom = Math.min(box.y + box.height, view.height);

  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/** One spotlight around boxes: their union, padded. */
export function around(boxes, pad = TOUR_PADDING) {
  const list = boxes.filter(Boolean);

  if (!list.length) {
    return null;
  }
  const x1 = Math.min(...list.map((b) => b.x));
  const y1 = Math.min(...list.map((b) => b.y));
  const x2 = Math.max(...list.map((b) => b.x + b.width));
  const y2 = Math.max(...list.map((b) => b.y + b.height));

  return { x: x1 - pad, y: y1 - pad, width: x2 - x1 + pad * 2, height: y2 - y1 + pad * 2 };
}

/** How much of the boxes a card at `at` (its top-left) of `size` would cover, in square pixels. */
export function covers(at, size, boxes) {
  return boxes.reduce((sum, b) => sum + Math.max(0, Math.min(at.left + size.width, b.x + b.width) - Math.max(at.left, b.x))
    * Math.max(0, Math.min(at.top + size.height, b.y + b.height) - Math.max(at.top, b.y)), 0);
}

/**
 * `{ top, left, width? }` for a card of `size` (`{ width, height }`, measured at its preferred width) in a `view`
 * (`{ width, height }`) with these spotlights. `width` is set only when the card must narrow to fit beside them.
 * `place: 'below'` puts it under them when it fits there. With no spotlight it is in the middle.
 *
 * @param {{ view: { width: number, height: number }, size: { width: number, height: number }, boxes?: { x: number, y: number, width: number, height: number }[], place?: string }} at
 */
export function placeCard({ view, size, boxes = [], place = '' }) {
  const clamp = (v, max) => Math.max(TOUR_MARGIN, Math.min(v, max - TOUR_MARGIN));
  const w = Math.min(size.width, view.width - TOUR_MARGIN * 2);
  const h = size.height;

  if (!boxes.length) {
    return { top: Math.round((view.height - h) / 2), left: Math.round((view.width - w) / 2) };
  }
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.width));
  const y2 = Math.max(...boxes.map((b) => b.y + b.height));
  const room = {
    right: view.width - TOUR_MARGIN - x2 - TOUR_GAP, left: x1 - TOUR_GAP - TOUR_MARGIN, below: view.height - TOUR_MARGIN - y2 - TOUR_GAP, above: y1 - TOUR_GAP - TOUR_MARGIN,
  };
  // Bottom left before bottom right: what a dialog ends with is on its right
  const corners = [[view.height - h - TOUR_MARGIN, TOUR_MARGIN], [view.height - h - TOUR_MARGIN, view.width - w - TOUR_MARGIN], [TOUR_MARGIN, TOUR_MARGIN], [TOUR_MARGIN, view.width - w - TOUR_MARGIN]]
    .map(([top, left]) => ({ top, left }));
  const cover = (at) => covers(at, { width: w, height: h }, boxes);
  const best = corners.reduce((a, c) => (cover(c) < cover(a) - 1 ? c : a));
  const atY = clamp(y1, view.height - h);
  const atX = clamp(x1, view.width - w);
  const at = (top, left, width) => ({ top: Math.round(top), left: Math.round(left), ...(width ? { width: Math.round(width) } : {}) });

  if (place === 'below' && h <= room.below) {
    return at(y2 + TOUR_GAP, atX);
  }
  if (w <= room.right) {
    return at(atY, x2 + TOUR_GAP);
  }
  if (h <= room.below) {
    return at(y2 + TOUR_GAP, atX);
  }
  if (h <= room.above) {
    return at(y1 - TOUR_GAP - h, atX);
  }
  if (w <= room.left) {
    return at(atY, x1 - TOUR_GAP - w);
  }
  if (boxes.length > 1 && cover(best) === 0) {
    return at(best.top, best.left);
  }
  if (Math.max(room.right, room.left) >= TOUR_NARROW) {
    const right = room.right >= room.left;
    const width = right ? room.right : room.left;

    // A narrower card is taller; the player measures it again at this width and asks once more
    return at(clamp(y1, view.height - h), right ? x2 + TOUR_GAP : x1 - TOUR_GAP - width, width);
  }

  return at(best.top, best.left);
}
