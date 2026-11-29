/*
 * The page keys: End, Home, PageDown, PageUp, Space and Shift+Space, and which scroller they move (AppShell).
 *
 * A Dev page never scrolls the document. AppShell locks the window to the viewport and a page scrolls in a frame of
 * its own (UiPage's root, a Box with scroll="y", a conversation's transcript). The browser scrolls from what has
 * focus, or with nothing focused from the last thing pressed, and goes no further than the document; so on a page
 * just opened, or with focus left on the sidebar link that opened it, the keys moved nothing at all.
 */

export const PAGE_KEYS = ['End', 'Home', 'PageDown', 'PageUp', ' '];

/** What uses these keys itself: typing, editors, terminals, media, and the widgets whose keys they are. */
const PAGE_KEYS_KEPT = [
  'input', 'textarea', 'select', 'iframe', 'video', 'audio', '[contenteditable]:not([contenteditable="false"])',
  '.cm-editor', '.CodeMirror', '.xterm',
  ...['textbox', 'searchbox', 'combobox', 'listbox', 'menu', 'menubar', 'grid', 'tree', 'treegrid', 'tablist', 'radiogroup', 'slider', 'spinbutton'].map((role) => `[role="${ role }"]`),
].join(', ');

/** A dialog or a popover that is one: inside it, its own scroller is the page. */
const PAGE_KEYS_LAYER = '[role="dialog"], [role="alertdialog"], dialog[open]';

/** Whether the keys can move this element: it scrolls up and down and has somewhere to go. */
export function pageKeysScrolls(el, view) {
  if (!el || el.nodeType !== 1 || el.scrollHeight <= el.clientHeight + 1) {
    return false;
  }
  const y = view.getComputedStyle(el).overflowY;

  return y === 'auto' || y === 'scroll' || y === 'overlay';
}

function pageKeysScrollerAbove(node, view) {
  for (let el = node; el && el.nodeType === 1; el = el.parentElement) {
    if (pageKeysScrolls(el, view)) {
      return el;
    }
  }

  return null;
}

/** The largest scroller in a layer, the layer included: the page's own, whichever primitive draws it. */
export function pageKeysLargest(layer, view) {
  let best = null;
  let area = 0;

  for (const el of [layer, ...layer.querySelectorAll('*')]) {
    const a = el.clientWidth * el.clientHeight;

    if (a > area && pageKeysScrolls(el, view)) {
      best = el;
      area = a;
    }
  }

  return best;
}

/**
 * The scroller a page key moves, or null to leave the key alone: to whatever has it, or to the browser, which already
 * moves a scroller that the focus or the last press is in.
 *
 * `main` is the page's frame, `chrome` the shell's own bars (header, sidebar) and `pressed` the last element pressed.
 * Focus left on a bar is a link that opened the page, so the keys are the page's, not the sidebar list's.
 */
export function pageKeysScroller(event, {
  doc, view, main, chrome = [], pressed = null
}) {
  const { key, target } = event;

  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || !PAGE_KEYS.includes(key) || (event.shiftKey && key !== ' ')) {
    return null;
  }
  const focused = target && target.nodeType === 1 && target !== doc.body && target !== doc.documentElement ? target : null;

  // Space presses what has focus; a link is the one control it scrolls past.
  if (key === ' ' && focused && !focused.matches('a[href]')) {
    return null;
  }
  const start = focused || (pressed && pressed.isConnected ? pressed : null);

  if (start && (start.isContentEditable || start.closest(PAGE_KEYS_KEPT))) {
    return null;
  }
  const modal = [...doc.querySelectorAll('[aria-modal="true"]')].filter((el) => el.getClientRects().length).pop() || null;

  // Under a modal the page behind it is not what the person is reading.
  if (modal && start && !modal.contains(start)) {
    return null;
  }
  const layer = (start && start.closest(PAGE_KEYS_LAYER)) || modal || main;

  if (!layer) {
    return null;
  }
  const onChrome = layer === main && !!start && !main.contains(start) && chrome.some((bar) => bar && bar.contains(start));

  // Anything else outside the page (the agent panel, a terminal, Rancher's own) keeps its keys.
  if (start && !layer.contains(start) && !onChrome) {
    return null;
  }
  if (start && !(focused && onChrome) && pageKeysScrollerAbove(start, view)) {
    return null;
  }

  return pageKeysLargest(layer, view);
}

/** Where a key takes a scroller. A page is seven eighths of what shows, the browser's own step. */
export function pageKeysTop(key, shift, { scrollTop, scrollHeight, clientHeight }) {
  const max = Math.max(0, scrollHeight - clientHeight);
  const step = Math.max(1, Math.floor(clientHeight * 0.875));
  const up = key === 'PageUp' || (key === ' ' && shift);
  const top = key === 'End' ? max : key === 'Home' ? 0 : scrollTop + (up ? -step : step);

  return Math.min(max, Math.max(0, top));
}
