/**
 * When a hover card appears, and when it goes.
 *
 * The two delays are the whole feel of the thing. Long enough on the way in that running the
 * pointer down a list does not flash a card per row; long enough on the way out that the pointer
 * can cross the gap between the row and the card without the card closing under it.
 *
 * One pair for every hover card: two copies of the same two timers had drifted to 350ms and
 * 250ms in one place and 280ms and 240ms in another.
 */
const SHOW_MS = 300;
const HIDE_MS = 250;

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

/** How long the pointer may rest on its way to a card before it counts as having come to where it is. */
const AIM_MS = 250;
/** Room above and below the card's near edge, and how far behind the pointer the way starts: a hand moves in a curve. */
const AIM_PAD = 12;
const AIM_BACK = 24;

export interface AimPoint { x: number; y: number }
export interface AimBox { left: number; right: number; top: number; bottom: number }

/** Whether `at` is on the way from `from` to `box`, beside it: in the triangle between the point and the box's near edge. */
export function onTheWay(from: AimPoint, at: AimPoint, box: AimBox): boolean {
  const near = from.x > box.right ? box.right : from.x < box.left ? box.left : null;

  if (near === null) {
    return false;
  }
  const start = from.x + Math.sign(from.x - near) * AIM_BACK;
  const along = (start - at.x) / (start - near);

  return along > 0 && along <= 1
    && at.y >= from.y + (box.top - AIM_PAD - from.y) * along
    && at.y <= from.y + (box.bottom + AIM_PAD - from.y) * along;
}

/**
 * The pointer left a row at `from` with the row's card up beside it: follow it while it heads for the card, and say
 * `done` once, when it turns off the way, turns back, or rests. The way crosses the rows between, whose cards would
 * otherwise take this one's place under the pointer: its Remove was then another machine's. Answers how to end it.
 */
export function aimAt(from: AimPoint, box: () => AimBox | undefined, done: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closest = Infinity;
  let ended = false;
  const end = () => {
    if (ended) {
      return;
    }
    ended = true;
    clearTimeout(timer);
    window.removeEventListener('pointermove', moved, true);
    done();
  };
  const rest = () => {
    clearTimeout(timer);
    timer = setTimeout(end, AIM_MS);
  };

  function moved(event: PointerEvent) {
    const at = { x: event.clientX, y: event.clientY };
    const to = box();
    const away = to ? Math.max(to.left - at.x, at.x - to.right, 0) : 0;

    if (!to || away > closest + AIM_PAD || !onTheWay(from, at, to)) {
      end();

      return;
    }
    closest = Math.min(closest, away);
    rest();
  }

  window.addEventListener('pointermove', moved, true);
  rest();

  return end;
}
