// Where the visible part of the screen is inside the window: how far its top and bottom are from the window's.
//
// A phone's keyboard shrinks the visual viewport and leaves the window (the layout viewport) as it was, so a
// dialog fixed to the window has its foot under the keyboard. A dialog that keeps to these insets does not
// (components/DevModal.vue, `fill`: a conversation's composer rides above the keyboard). A pinch zoom shrinks the
// visual viewport too and is not a keyboard, so a zoomed screen has no insets and the dialog stays the window's.

/** How far the scale may be from 1 and still be an unzoomed screen: browsers report 0.999… after a zoom back. */
const UNZOOMED = 0.01;

/**
 * `{ top, bottom }` in whole px: the visible viewport's distance from the window's top and from its bottom, given
 * `window.innerHeight` and `window.visualViewport` (`{ height, offsetTop, scale }`). None without a visual viewport.
 */
export function visibleInsets(innerHeight, vv) {
  if (!vv || Math.abs((Number(vv.scale) || 1) - 1) > UNZOOMED) {
    return { top: 0, bottom: 0 };
  }
  const offsetTop = Number(vv.offsetTop) || 0;
  const bottom = Number(innerHeight) - Number(vv.height) - offsetTop;

  return {
    top:    Math.max(0, Math.round(offsetTop)),
    bottom: Number.isFinite(bottom) ? Math.max(0, Math.round(bottom)) : 0,
  };
}
