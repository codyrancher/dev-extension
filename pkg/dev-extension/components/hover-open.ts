/**
 * When a hover card appears, and when it goes.
 *
 * The two delays are the whole feel of the thing. Long enough on the way in that running the
 * pointer down a list does not flash a card per row; long enough on the way out that the pointer
 * can cross the gap between the row and the card without the card closing under it.
 *
 * One pair for every hover card. The rows' cards waited 350ms and 250ms and the Focus view's
 * corner card 280ms and 240ms, from two copies of the same two timers that had drifted.
 */
export const SHOW_MS = 300;
export const HIDE_MS = 250;

export interface HoverOpen {
  /** The pointer arrived: show after the delay, unless it leaves first. */
  enter: () => void;
  /** The pointer left: hide after the delay, unless it comes back - to the card, say - first. */
  leave: () => void;
  /** Whatever was about to happen, doesn't. For an unmount, or a card shut by hand. */
  cancel: () => void;
}

/**
 * One timer, because showing and hiding are the same question asked twice: whichever the pointer
 * did last wins. Moving from one row to the next restarts the wait for the next row's card.
 */
export function hoverOpen(show: () => void, hide: () => void): HoverOpen {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const after = (then: () => void, ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(then, ms);
  };

  return {
    enter:  () => after(show, SHOW_MS),
    leave:  () => after(hide, HIDE_MS),
    cancel: () => clearTimeout(timer),
  };
}
