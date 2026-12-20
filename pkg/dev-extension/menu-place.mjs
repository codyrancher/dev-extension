/**
 * Where a popover teleported to the body goes, given what it is attached to.
 *
 * A menu drawn next to its button is clipped by the first ancestor with an overflow - the
 * drawer's tab row scrolls horizontally, and an overflow on one axis clips the other - so these
 * menus are teleported to the body and positioned by hand. That trade is the reason this file
 * exists: nothing lays them out any more, so nothing keeps them on screen either. The first
 * version put the menu at `bottom + 4` and right-aligned it with the button, and both halves
 * fall off an edge - under a button near the foot of the window it runs past the bottom, and
 * right-aligned to a button near the left it runs past the left.
 *
 * So: below if it fits, above if below does not, the roomier side when neither does, and never
 * closer than `EDGE` to any edge. The answer carries a `maxHeight` because the last case is a
 * menu that does not fit either way - it is then as tall as the room it has and scrolls inside,
 * which is the one outcome that is always reachable.
 *
 * Pure arithmetic over four rectangles, so `node --test` checks every case - see
 * tests/menu-place.test.mjs. The DOM parts (measuring, re-placing on scroll) are DevPopover's.
 */

/** How far a menu stays from the window's edges, and from the control it belongs to. */
export const EDGE = 8;
export const GAP = 4;

/**
 * `{ top, left, maxHeight, above }` in viewport coordinates, for `position: fixed`.
 *
 * `anchor` and `menu` are DOMRect-shaped (`{ top, bottom, left, right, width, height }`);
 * `view` is `{ width, height }`. `above` is part of the answer so a caller can draw the menu
 * differently when it has flipped - a shadow that lifts the other way, say - rather than
 * working it out again from the numbers.
 *
 * `align` is which edges line up: `end` (the default) puts the menu's right edge on the
 * control's, `start` its left edge on the control's left - a popover under a badge at the start
 * of a line of facts reads from where the badge is. `side` is the side tried first: `below`,
 * `above` - a card's footer menu, which opening down would put over the next card - or `right`,
 * beside the control rather than under it, which is where a row's hover card goes, or `left`, beside it on the other
 * side: a cascade off a row of a list at the window's right edge.
 */
export function placeMenu(anchor, menu, view, {
  edge = EDGE, gap = GAP, align = 'end', side = 'below',
} = {}) {
  const width = Math.max(0, Number(menu?.width) || 0);
  const height = Math.max(0, Number(menu?.height) || 0);
  const viewW = Math.max(0, Number(view?.width) || 0);
  const viewH = Math.max(0, Number(view?.height) || 0);
  const a = {
    top:    Number(anchor?.top) || 0,
    bottom: Number(anchor?.bottom) || 0,
    left:   Number(anchor?.left) || 0,
    right:  Number(anchor?.right) || 0,
  };

  if (side === 'right' || side === 'left') {
    return beside(a, width, height, viewW, viewH, edge, gap, side);
  }

  // Lined up with the control - right edges for a caret's menu, so the button is at the menu's
  // corner and the eye does not travel. Clamped into the window afterwards, and the clamp wins:
  // a menu aligned perfectly and half off the screen is not aligned.
  const wanted = align === 'start' ? a.left : a.right - width;
  const rightmost = viewW - width - edge;
  // A menu wider than the window has no placement that satisfies both edges; the left edge is
  // the one to keep, because that is where its text starts.
  const left = rightmost < edge ? edge : Math.min(Math.max(wanted, edge), rightmost);

  const below = a.bottom + gap;
  const above = a.top - gap - height;
  const roomBelow = viewH - edge - below;
  const roomAbove = a.top - gap - edge;
  const down = {
    top: below, left, maxHeight: 0, above: false,
  };
  const up = {
    top: Math.max(above, edge), left, maxHeight: 0, above: true,
  };

  if (side === 'above') {
    if (height <= roomAbove) {
      return up;
    }
    if (height <= roomBelow) {
      return down;
    }
  } else {
    if (height <= roomBelow) {
      return down;
    }
    if (height <= roomAbove) {
      return up;
    }
  }

  // Neither side fits. Take the roomier one and cap the menu to it: `maxHeight` is non-zero
  // only here, so a caller can leave the menu its natural height in the common case and let it
  // scroll only when it has to.
  if (roomBelow >= roomAbove) {
    return {
      top: below, left, maxHeight: Math.max(0, roomBelow), above: false,
    };
  }

  return {
    top: edge, left, maxHeight: Math.max(0, roomAbove), above: true,
  };
}

/**
 * Beside the control: on the side asked for if that fits, on the other if that does, else against
 * the right edge. Top-aligned with the control, and pushed up as far as it has to be to end above
 * the window's bottom - capped, like the rest, when it is taller than the window.
 */
function beside(a, width, height, viewW, viewH, edge, gap, side = 'right') {
  const right = a.right + gap;
  const left = a.left - gap - width;
  const fitsRight = right + width <= viewW - edge;
  const fitsLeft = left >= edge;
  let x;

  if (side === 'left' && fitsLeft) {
    x = left;
  } else if (fitsRight) {
    x = right;
  } else if (fitsLeft) {
    x = left;
  } else {
    x = Math.max(edge, viewW - width - edge);
  }
  const room = viewH - 2 * edge;
  const top = Math.max(edge, Math.min(a.top, viewH - edge - height));

  return {
    top, left: x, maxHeight: height > room ? Math.max(0, room) : 0, above: false,
  };
}
