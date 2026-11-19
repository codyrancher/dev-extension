/**
 * Marks the element being scrolled with `dev-scrolling` until it has been still for a moment, so
 * design/scrollbars.css draws that one element's thumb and no other. One listener on the document,
 * capturing, because scroll events do not bubble and the scrolling element is whichever one it is.
 */
import './design/scrollbars.css';

const STILL_MS = 900;
const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
let installed = false;

export function installScrollbars(): void {
  if (installed || typeof document === 'undefined') {
    return;
  }
  installed = true;
  document.addEventListener('scroll', (event) => {
    const el = event.target === document ? document.scrollingElement : event.target as Element;

    // Not inside an editor. A class on a node an editor owns is a change to its DOM, and ProseMirror
    // draws that node again: a Strata table scrolled sideways was replaced the moment it started, so a
    // swipe stopped after its first move and the table snapped back. Those show their thumb on hover.
    if (!el?.classList || el.closest('[contenteditable="true"]')) {
      return;
    }
    el.classList.add('dev-scrolling');
    clearTimeout(timers.get(el));
    timers.set(el, setTimeout(() => el.classList.remove('dev-scrolling'), STILL_MS));
  }, { capture: true, passive: true });
}
