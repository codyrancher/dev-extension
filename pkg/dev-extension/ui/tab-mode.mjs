// How a set of tabs is drawn at a width: a strip of tabs, or on a phone one section switcher (UiTabSwitcher) whose
// sheet lists every section. The person's PR page (2026-12-04) ran out of room for its tabs at 390px, and a strip
// that scrolls sideways hides the tabs it cannot fit; a switcher shows the current section and reaches every other
// in one tap, wherever the page is scrolled. The breakpoint is the one design/mobile.css and every primitive use.
//
// Pure, for node tests; UiTabBar and UiTabs decide their mode with it.

/** The widest viewport, in CSS pixels, that draws the switcher. */
export const TABS_SWITCHER_MAX = 760;

/** The media query that is true exactly when `tabsMode` says `switcher`. */
export const TABS_SWITCHER_QUERY = `(max-width: ${ TABS_SWITCHER_MAX }px)`;

/** `switcher` at a phone's width (760 and under), else `strip`; `strip` when the width is unknown. */
export function tabsMode(width) {
  const w = Number(width);

  return Number.isFinite(w) && w > 0 && w <= TABS_SWITCHER_MAX ? 'switcher' : 'strip';
}

/** The window's mode now, `strip` where there is no window (a node test, a server render). */
export function windowTabsMode() {
  return typeof window === 'undefined' ? 'strip' : tabsMode(window.innerWidth);
}

/**
 * Told whenever the window's mode changes. One media query per caller, read on its change; returns how to stop.
 */
export function onTabsModeChange(listen) {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return () => {};
  }
  const media = window.matchMedia(TABS_SWITCHER_QUERY);
  const changed = () => listen(windowTabsMode());

  media.addEventListener('change', changed);

  return () => media.removeEventListener('change', changed);
}
