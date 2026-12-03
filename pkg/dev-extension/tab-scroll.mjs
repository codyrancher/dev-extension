/**
 * A conversation strip that scrolls sideways, and keeps its open tab on screen (2026-12-03).
 *
 * A strip with more conversations than fit cut off whichever ones ran past its edge, the open one included, so the
 * conversation on show could have no visible tab at all. ConversationTabbed now scrolls its tabs in a row of their
 * own and asks these where to: the open tab is brought fully into view (clear of the faded edge), and a mouse wheel
 * over the strip moves it sideways, since a wheel with no sideways axis could otherwise not reach the others.
 */

/**
 * Where the strip should scroll to so the tab is wholly inside it, `inset` clear of either edge: the same place when
 * it already is, its start at the strip's start when it is wider than the strip. Positions are on screen (a
 * bounding rectangle's left and right); the answer is a scrollLeft, which the browser clamps to its range.
 */
export function scrollToShow({
  scrollLeft, stripLeft, stripRight, tabLeft, tabRight, inset = 0,
}) {
  const from = stripLeft + inset;
  const to = stripRight - inset;

  if (tabLeft < from || tabRight - tabLeft > to - from) {
    return scrollLeft + (tabLeft - from);
  }
  if (tabRight > to) {
    return scrollLeft + (tabRight - to);
  }

  return scrollLeft;
}

/**
 * How far sideways a wheel event should move the strip, in pixels: 0 for one the browser already moves sideways
 * (a trackpad's sideways swipe, or Shift with the wheel), so only an up-and-down wheel is turned. `page` is the
 * strip's width, for a wheel that counts in pages.
 */
export function wheelSideways({
  deltaX = 0, deltaY = 0, deltaMode = 0, shiftKey = false,
}, page = 0) {
  if (shiftKey || Math.abs(deltaX) >= Math.abs(deltaY)) {
    return 0;
  }

  return deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? page : 1);
}

/** Which edges of the strip have tabs past them, so each can fade: one pixel of slack for fractional widths. */
export function hiddenEdges({ scrollLeft, scrollWidth, clientWidth }) {
  return {
    start: scrollLeft > 1,
    end:   scrollLeft + clientWidth < scrollWidth - 1,
  };
}
