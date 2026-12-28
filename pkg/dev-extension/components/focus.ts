/**
 * The keyboard's place, for everything that opens over the page: Tab stays inside what is open (keepTab), and when it
 * closes the focus goes back to where it came from (focusPath as it opens, focusBack as it goes), never to the page's
 * body, from where Tab starts again at the top of the page and a screen reader loses its place.
 */
import { nextTick } from 'vue';

const STOPS = [
  'a[href]', 'button:not([disabled])', 'textarea:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'summary',
  'iframe', 'audio[controls]', 'video[controls]', '[contenteditable="true"]', '[tabindex]',
].join(',');

/** What Tab stops at inside `panel`, in document order. */
export function tabStops(panel: HTMLElement): HTMLElement[] {
  const all = [...panel.querySelectorAll<HTMLElement>(STOPS)].filter((el) => el.getAttribute('tabindex') !== '-1' &&
    !el.closest('[inert]') && (el.offsetParent !== null || el === document.activeElement));
  const checked = new Set(all.map((el) => el as HTMLInputElement).filter((el) => el.type === 'radio' && el.checked).map((el) => el.name));

  // A set of radios is one stop, at the one that is chosen.
  return all.filter((el) => (el as HTMLInputElement).type !== 'radio' || (el as HTMLInputElement).checked || !checked.has((el as HTMLInputElement).name));
}

/** Tab at either end of `panel` goes to the other, rather than out to what is under it. */
export function keepTab(event: KeyboardEvent, panel: HTMLElement): void {
  const stops = tabStops(panel);
  const on = document.activeElement;
  // On the panel itself, where a dialog opens: before its first stop.
  const outside = !on || on === panel || !panel.contains(on);
  const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];

  if (outside || on === edge || !stops.length) {
    event.preventDefault();
    ((event.shiftKey ? stops[stops.length - 1] : stops[0]) || panel).focus();
  }
}

/** The way back to `from`: it, then everything it is in, nearest first. Empty when nothing has the focus. */
export function focusPath(from: Element | null = document.activeElement): Element[] {
  const path: Element[] = [];

  for (let el = from; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    path.push(el);
  }

  return path;
}

/**
 * The focus back along `path`. What opened a dialog is often gone or disabled by what the dialog did, or is on a page
 * the person has just left: once the page is redrawn, the nearest thing it was in that is still there takes it then.
 */
export function focusBack(path: Element[]): void {
  const take = (el: Element) => {
    (el as HTMLElement).focus?.({ preventScroll: true });

    return document.activeElement === el;
  };
  // Focusable only while it has the focus: it is not something a press or Tab should stop at.
  const lend = (el: Element) => {
    if (el.hasAttribute('tabindex')) {
      return false;
    }
    el.setAttribute('tabindex', '-1');
    const taken = take(el);

    if (taken) {
      el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
    } else {
      el.removeAttribute('tabindex');
    }

    return taken;
  };

  if (path[0]?.isConnected) {
    take(path[0]);
  }
  nextTick(() => {
    if (!document.activeElement || document.activeElement === document.body) {
      path.filter((el) => el.isConnected).some((el) => take(el) || lend(el));
    }
  });
}
