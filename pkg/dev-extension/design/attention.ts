/**
 * One attention highlight, wherever a link lands (nextup-workspace-modal.md §5): a finding's card, a chat turn, a
 * check row, a footer button. `attend(el, { label })` brings the element into view in its own scroller (never the
 * page behind it), marks it `data-attention="on"` (the look is design/tokens.css's), puts the keyboard on it and
 * says `label` in the top layer's polite live region.
 *
 * It holds until the person's first press inside the top layer, or 8 seconds, then fades for 400ms and is gone. On
 * a conversation it holds longer (conversation-unread.md §4): `hold: 'read'` until the person clicks on it or types
 * in it (which is reading it: `onRead`), `hold: 'answer'` until whoever placed it takes it off (the question is
 * answered).
 * One at a time: a new landing takes the mark off the last. Keyed on a data attribute rather than a class, so any
 * component's element gets the same treatment without a style of its own. It replaces the rail's 2.4s `flash`.
 */

import { revealDelta } from '../discussion-anchor.mjs';

const HOLD_MS = 8000;
const FADE_MS = 400;

let current: { el: HTMLElement; clear: () => void } | null = null;

/** How long a landing holds its scroller where it put it, against the transcript's own pin to the bottom. */
const HOLD_SCROLL_MS = 5000;

/** The scroller a landing holds, until the person scrolls or presses there, or HOLD_SCROLL_MS pass. */
let held: { box: HTMLElement; until: number; release: () => void } | null = null;

/** Whether a landing is holding this scroller: a transcript does not pin itself to the bottom meanwhile. */
export function scrollHeld(box: Element | null): boolean {
  return !!box && !!held && held.box === box && Date.now() < held.until;
}

function releaseScroll(): void {
  held?.release();
  held = null;
}

function reduced(): boolean {
  try {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** The nearest ancestor that scrolls vertically, or null for none (then the element is only made visible). */
export function scrollerOf(el: Element | null): HTMLElement | null {
  let box = el?.parentElement || null;

  while (box && box !== document.body) {
    const style = getComputedStyle(box);

    if (/(auto|scroll)/.test(style.overflowY) && box.scrollHeight > box.clientHeight + 1) {
      return box;
    }
    box = box.parentElement;
  }

  return null;
}

/**
 * The polite live region of the top layer: the topmost open dialog's (UiModal draws one), else the page's own,
 * made once here.
 */
function liveRegion(from: Element | null): HTMLElement {
  const dialog = from?.closest?.('[role="dialog"]') || [...document.querySelectorAll('[role="dialog"]')].pop() || null;
  const inDialog = dialog?.querySelector?.('[data-dev-live]') as HTMLElement | null;

  if (inDialog) {
    return inDialog;
  }
  let page = document.getElementById('dev-attention-live');

  if (!page) {
    page = document.createElement('div');
    page.id = 'dev-attention-live';
    page.setAttribute('aria-live', 'polite');
    page.setAttribute('role', 'status');
    page.setAttribute('data-dev-live', '');
    page.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;';
    document.body.appendChild(page);
  }

  return page;
}

/** What was said last, where and when: a second announcement right after it says both. */
let lastSaid: { text: string; at: number; region: HTMLElement } | null = null;
/** How close two announcements come to be said as one: a link's fallback, then the landing it falls back to. */
const SAID_TOGETHER_MS = 2500;

/** Say something politely in the top layer, as a landing does. */
export function announce(text: string, from: Element | null = null): void {
  if (!text) {
    return;
  }
  const region = liveRegion(from);
  /*
   * A second announcement within moments replaces the first before a screen reader has said it, so it carries
   * the first's words ahead of its own ("That section isn't at this stage; showing it in the pull request.
   * Drafted reply 1 of 4: …"), and the first region is emptied so nothing is said twice.
   */
  const recent = lastSaid && Date.now() - lastSaid.at < SAID_TOGETHER_MS && !lastSaid.text.endsWith(text) && !text.startsWith(lastSaid.text) ? lastSaid : null;
  const said = recent ? `${ recent.text } ${ text }` : text;

  if (recent && recent.region !== region) {
    recent.region.textContent = '';
  }
  lastSaid = { text: said, at: Date.now(), region };
  // Emptied first, so the same words said twice are said twice.
  region.textContent = '';
  setTimeout(() => {
    region.textContent = said;
  }, 60);
}

/** The element holding the highlight now, or null. */
export function attended(): HTMLElement | null {
  return current?.el || null;
}

/** Take the mark off whatever has it now. */
export function clearAttention(): void {
  current?.clear();
  current = null;
}

/**
 * How much of a scroller's top its sticky bars (ui/layout StickyBar) cover once they stick above `el`: a landing on
 * what a discussion is about stops clear of them rather than under a pager.
 */
function coveredTop(scroller: HTMLElement, el: HTMLElement): number {
  let cover = 0;
  // A bar sticks inside the scroller's padding, so that is covered too.
  const inset = parseFloat(getComputedStyle(scroller).paddingTop) || 0;

  scroller.querySelectorAll('.sticky-bar--sticky').forEach((bar) => {
    const at = bar.compareDocumentPosition(el);

    if ((at & Node.DOCUMENT_POSITION_FOLLOWING) && !(at & Node.DOCUMENT_POSITION_CONTAINED_BY)) {
      cover = Math.max(cover, inset + (parseFloat(getComputedStyle(bar).top) || 0) + (bar as HTMLElement).offsetHeight);
    }
  });

  return cover < scroller.clientHeight / 3 ? cover : 0;
}

/** The nearest scroller around `from` that holds every one of `els`, or null. */
function scrollerHolding(from: Element | null, els: HTMLElement[]): HTMLElement | null {
  let box = scrollerOf(from);

  while (box && !els.every((e) => box?.contains(e))) {
    box = scrollerOf(box);
  }

  return box;
}

/**
 * Land on `el`: scrolled into its own scroller (`block` center, or start for a discussion's "New" divider), marked,
 * focused and announced. `focus` is where the keyboard goes when it is not the element itself (a card's Mark good).
 * `anchor` is what a discussion is about (its card, its code, the comment it is under, outermost first): kept in view
 * above the discussion, in the scroller around it, with the divider under it when they fit (discussion-anchor.mjs
 * `revealDelta`).
 */
export function attend(el: HTMLElement | null, opts: { label?: string; block?: ScrollLogicalPosition; focus?: HTMLElement | null; reveal?: HTMLElement | null; anchor?: (HTMLElement | null)[] | null; hold?: 'time' | 'read' | 'answer'; onRead?: () => void } = {}): boolean {
  if (!el) {
    return false;
  }
  clearAttention();
  releaseScroll();
  const still = reduced();
  const box = scrollerOf(el);
  const contexts = (opts.anchor || []).filter((c): c is HTMLElement => !!c);
  // The scroller the anchor is in, when it is not the discussion's own: the sheet or the view around the discussion.
  const outer = contexts.length && !(box && contexts.every((c) => box.contains(c))) ? scrollerHolding(box || el, contexts) : null;
  const scrollers = [box, outer].filter((b): b is HTMLElement => !!b);

  if (scrollers.length) {
    // What has to be in view under the anchor: the divider and the first lines under it, else the top of the target.
    const until = () => (opts.reveal ? opts.reveal.getBoundingClientRect().bottom + Math.min(40, el.getBoundingClientRect().height) : Math.min(el.getBoundingClientRect().bottom, el.getBoundingClientRect().top + 64));
    /*
     * Where it lands in its scroller. `reveal` is what has to be in view above it (a "New" divider), brought to
     * the top in its place. The rule for a target taller than the scroller: its TOP at the top (under its divider
     * when it has one), never its end, so the person starts reading where it starts. With an `anchor` in the same
     * scroller, the anchor goes to the top instead, the divider under it when both fit; in a scroller around it, that
     * scroller moves the same way once the discussion's own has.
     */
    const place = (behavior: ScrollBehavior) => {
      let shift = 0;
      // Measured before the discussion's own scroller moves: an instant move would otherwise be counted twice below.
      const below = until();

      if (box) {
        const b = box.getBoundingClientRect();
        const r = (opts.reveal || el).getBoundingClientRect();
        const span = el.getBoundingClientRect().bottom - r.top;
        const cover = contexts.length && !outer ? coveredTop(box, contexts[0]) : 0;
        const both = contexts.length && !outer ? revealDelta(contexts.map((c) => c.getBoundingClientRect().top - b.top - cover), below - b.top - cover, b.height - cover) : null;
        const start = opts.block === 'start' || span > b.height;
        const top = both ?? (start ? r.top - b.top - 8 : r.top - b.top - (b.height - span) / 2);
        const next = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + top));

        shift = next - box.scrollTop;
        box.scrollTo({ top: next, behavior });
      }
      if (outer) {
        const o = outer.getBoundingClientRect();
        const cover = coveredTop(outer, contexts[0]);
        const delta = revealDelta(contexts.map((c) => c.getBoundingClientRect().top - o.top - cover), below - shift - o.top - cover, o.height - cover);

        if (delta !== null) {
          outer.scrollTo({ top: outer.scrollTop + delta, behavior });
        }
      }
    };

    place(still ? 'auto' : 'smooth');
    /*
     * The landing wins over the transcript drawing itself: while it holds, a transcript does not pin itself to
     * the bottom (scrollHeld), and each change in the scroller's height puts the landing back, until the person
     * scrolls or presses there, or HOLD_SCROLL_MS pass.
     */
    const lead = scrollers[0];
    const grew = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (held?.box === lead && Date.now() < held.until) {
        place('auto');
      }
    }) : null;
    const mine = () => releaseScroll();

    scrollers.forEach((s) => [...s.children].forEach((child) => grew?.observe(child)));
    scrollers.forEach((s) => ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((type) => s.addEventListener(type, mine, { capture: true, passive: true })));
    const stop = setTimeout(() => releaseScroll(), HOLD_SCROLL_MS);

    held = {
      box:     lead,
      until:   Date.now() + HOLD_SCROLL_MS,
      release: () => {
        grew?.disconnect();
        clearTimeout(stop);
        scrollers.forEach((s) => ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((type) => s.removeEventListener(type, mine, { capture: true })));
      },
    };
  }
  el.setAttribute('data-attention', 'on');
  if (still) {
    el.setAttribute('data-attention-still', '');
  }
  const target = opts.focus || el;

  if (!target.matches('a[href], button, input, select, textarea, [tabindex]')) {
    target.setAttribute('tabindex', '-1');
  }
  target.focus({ preventScroll: true });
  announce(opts.label || '', el);
  // A dialog that has just opened puts focus on its own first control as it settles: the landing keeps it,
  // until the person presses something themselves.
  const keep = () => {
    if (current?.el === el && !target.contains(document.activeElement)) {
      target.focus({ preventScroll: true });
    }
  };

  setTimeout(keep, 350);
  setTimeout(keep, 900);

  const layer = (el.closest('[role="dialog"]') as HTMLElement | null) || document.body;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fading: ReturnType<typeof setTimeout> | null = null;
  const hold = opts.hold || 'time';
  // On a conversation, only a press on it (or Enter or Space in it, or typing in it) is reading it.
  const press = (event?: Event) => {
    if (hold === 'answer') {
      return;
    }
    if (hold === 'read') {
      const inside = event?.type === 'input' || (event?.target instanceof Node && el.contains(event.target));
      const key = event instanceof KeyboardEvent ? event.key : '';

      if (!inside || (event?.type === 'keydown' && key !== 'Enter' && key !== ' ')) {
        return;
      }
      opts.onRead?.();
    }
    end();
  };
  const typed = () => press(new Event('input'));
  const done = () => {
    el.removeAttribute('data-attention');
    el.removeAttribute('data-attention-still');
  };
  const end = () => {
    layer.removeEventListener('pointerdown', press, true);
    layer.removeEventListener('keydown', press, true);
    el.removeEventListener('input', typed, true);
    if (timer) {
      clearTimeout(timer);
    }
    if (still) {
      done();

      return;
    }
    el.setAttribute('data-attention', 'fading');
    fading = setTimeout(done, FADE_MS);
  };

  // The first press after the landing, not the one that made it.
  setTimeout(() => {
    layer.addEventListener('pointerdown', press, true);
    layer.addEventListener('keydown', press, true);
    el.addEventListener('input', typed, true);
  }, 0);
  if (hold === 'time') {
    timer = setTimeout(end, HOLD_MS);
  }
  current = {
    el,
    clear: () => {
      layer.removeEventListener('pointerdown', press, true);
      layer.removeEventListener('keydown', press, true);
      el.removeEventListener('input', typed, true);
      if (timer) {
        clearTimeout(timer);
      }
      if (fading) {
        clearTimeout(fading);
      }
      done();
    },
  };

  return true;
}
