// The floating Live pill, never shown where the Dev switcher says "Dev Live" instead (the person, 2026-11-27: "rename
// dev as dev live ... instead of having the live pill on its own", and "I still see the live pill initially on a page
// refresh"). The pill is the stable gate's (channel.ts, drawPill), and since this change the gate itself does not draw
// it on a Dev page (pillWanted) and follows the router in and out of Dev. A gate from an earlier release still draws
// it, so a live tab's own bundle also takes it out: as soon as that bundle starts on a Dev page (hideLivePillEarly,
// from main.ts), and for as long as DevShell is mounted, putting it back as it last was when DevShell goes. Taken out
// rather than hidden, so it is not in the accessibility tree either; watched, because the gate redraws it.
import { tipOn } from './ui/tips';
import { PILL_ID } from './channel';

/** A Dev page, by the address: the same rule as the gate's (channel.ts, pillWanted). */
const DEV_PAGE = /(^|\/)dev\/c\/[^/]+(\/|$)/;

let kept: HTMLElement | null = null;
let observer: MutationObserver | null = null;
let holders = 0;

function sweep(): void {
  const el = document.getElementById(PILL_ID);

  if (el) {
    kept = el;
    el.remove();
  }
}

function watchBody(): void {
  if (!observer && document.body) {
    observer = new MutationObserver(sweep);
    observer.observe(document.body, { childList: true });
  }
}

/**
 * The pill's hover text as Workbench's own tooltip rather than the browser's: the gate keeps the text in `data-tip`
 * (channel.ts, pillTip), and this binds the tooltip directive's hook to whichever pill the gate draws, now or later.
 */
export function tipLivePill(): void {
  const bind = () => {
    const el = document.getElementById(PILL_ID);

    if (el && !(el as any).__tooltipOptions__) {
      tipOn(el, el.dataset.tip || '');
    }
  };

  try {
    bind();
    if (document.body) {
      new MutationObserver(bind).observe(document.body, { childList: true });
    }
  } catch {
    // No page to draw on: nothing to bind.
  }
}

/** At the live bundle's start, on a Dev page only: the pill is gone before the Dev bar is drawn. */
export function hideLivePillEarly(): void {
  try {
    if (DEV_PAGE.test(window.location.pathname)) {
      sweep();
      watchBody();
    }
  } catch {
    // No page to look at: nothing to hide.
  }
}

/** While DevShell is mounted, the pill stays out; the stop puts back the one the gate last drew. */
export function hideLivePillWhileMounted(): () => void {
  holders++;
  sweep();
  watchBody();

  return () => {
    if (--holders > 0) {
      return;
    }
    observer?.disconnect();
    observer = null;
    if (kept && !document.getElementById(PILL_ID)) {
      document.body.appendChild(kept);
    }
  };
}
