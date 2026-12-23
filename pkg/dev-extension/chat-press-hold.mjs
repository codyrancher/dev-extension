/**
 * What a press lands on stays where it is until the press is over.
 *
 * A host marks a conversation read on the press's pointerdown (WorkspaceRail's readShown), and the read takes the
 * transcript's "New" divider away at once. Everything under it moves up a line, so the pointerup lands somewhere else
 * and no click follows: a first press on Continue in an unread conversation did nothing (C14, 10046). Held from a
 * capturing listener on the window, which hears the pointerdown before any element's, and let go a task after the
 * pointerup, once the click that goes with it has been dispatched.
 *
 * @param {Window} win
 * @param {() => void} hold called as a press starts
 * @param {() => void} release called once it is over
 * @returns {() => void} stop listening, with nothing left to fire
 */
export function pressHold(win, hold, release) {
  let timer = null;
  const down = () => {
    win.clearTimeout(timer);
    timer = null;
    hold();
  };
  const up = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      timer = null;
      release();
    }, 0);
  };

  win.addEventListener('pointerdown', down, true);
  win.addEventListener('pointerup', up, true);
  win.addEventListener('pointercancel', up, true);

  return () => {
    win.clearTimeout(timer);
    win.removeEventListener('pointerdown', down, true);
    win.removeEventListener('pointerup', up, true);
    win.removeEventListener('pointercancel', up, true);
  };
}
