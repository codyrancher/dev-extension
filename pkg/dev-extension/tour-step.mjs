/**
 * One step of a guided tour brought to the page (tour-play.ts plays the tour and does each action on the page; this is
 * the rule for a step): go to its page, do its actions, wait for what it points at, and say on the card what came of it.
 *
 * A step never keeps Next off without a word (the person, 2026-12-08, on What's new in 0.3.87614 from My Work's Review
 * tab: "Why this is stopping on step 2?"). Every wait gives up after TOUR_FIND_MS (TOUR_RESUME_FIND_MS for the step a
 * tour resumes on after a reload, while the page loads). Once the step has been setting up for TOUR_LOOKING_MS the
 * card says it is looking, and when it gives up the card says in words what is not there, and only that: the tour's
 * own words for the one thing that gave up (`missing`: a string for what the step points at, or words for each thing
 * its actions need), else the player's for that kind of thing (TOUR_MISSING_WORDS). What gave up goes to `detail` in
 * the tour's own terms (a selector, or the words pressed), for the tour's check, never to the card.
 *
 * Pure, for tests/tour-step.test.mjs: the page, the clock and the run's cancellation come in as `io`.
 */

/** How long one wait looks for what it needs before the step gives up on it. */
export const TOUR_FIND_MS = 8000;

/**
 * How long each wait of the step a tour resumes on after a reload looks: the whole page is loading at once then (a
 * Live tab loads two bundles), and My Work's board has taken twenty seconds to draw. The card says it is looking all
 * the while.
 */
export const TOUR_RESUME_FIND_MS = 3 * TOUR_FIND_MS;

/** How long a step sets up before its card says it is looking: a step that is quick says nothing, so nothing flickers. */
export const TOUR_LOOKING_MS = 1000;

/** How often a wait looks again. */
const TOUR_LOOK_EVERY_MS = 100;

/**
 * What the card says when a step gave up and the tour has no words of its own for what gave up: by what it was, the
 * step's target, its page, or what one of its actions waits for, presses, points to, scrolls to or types into.
 */
export const TOUR_MISSING_WORDS = {
  target: 'What this step points at is not on the page now.',
  go:     'The dashboard was not ready to open this step\'s page.',
  wait:   'What this step waits for did not show on the page.',
  click:  'What this step presses is not on the page.',
  hover:  'What this step points to is not on the page.',
  scroll: 'What this step scrolls to is not on the page.',
  type:   'The field this step types into is not on the page.',
};

/** What a press by words could not do, after `"<words>" is not on the page, so this step cannot`. */
const TOUR_CANNOT = {
  click: 'press it', hover: 'point to it', scroll: 'scroll to it', type: 'type into it',
};

/** What the card says when something gave up that is none of those: a fault of the page or the player, not of the tour. */
export const TOUR_SETUP_MISSING = 'This step could not set up the page.';

/**
 * A wait that gave up. `detail` is what it waited for in the tour's own terms, for the check; `verb` is what gave up
 * (a key of TOUR_MISSING_WORDS) and `need` the thing it needed, as the tour names it (a selector, or `{ text }`).
 */
export class TourMissing extends Error {
  constructor(detail, { verb = '', need = /** @type {string | { text?: string } | null} */ (null) } = {}) {
    super(detail);
    this.detail = detail;
    this.verb = verb;
    this.need = need;
  }
}

/** The key a tour's `missing` words go by for a thing an action needs: its selector, or the words it presses. */
export function tourNeedKey(need) {
  if (typeof need === 'string') {
    return need;
  }

  return typeof need?.text === 'string' ? need.text : '';
}

/** How a step's target reads in `detail`: its first spotlight, as the tour names it. */
export function tourTargetDetail(target) {
  const first = Array.isArray(target) ? target[0] : target;
  const name = (t) => (typeof t === 'string' ? t : t?.text ? `"${ t.text }"` : '');

  return first?.all ? first.all.map(name).join(' + ') : name(first);
}

/**
 * Look for something until it is there or TOUR_FIND_MS has gone by: what `find` returned, or null. `io.alive()` throws
 * when the run has moved on (another step, the end), so a wait never outlives its step.
 */
export async function tourWaitFor(find, io, ms = TOUR_FIND_MS) {
  const until = io.now() + ms;

  for (;;) {
    const got = find();

    if (got) {
      return got;
    }
    io.alive();
    if (io.now() > until) {
      return null;
    }
    await io.pause(TOUR_LOOK_EVERY_MS);
  }
}

/**
 * The card's line for a step that gave up, `gaveUp` being a TourMissing (or `{ verb: 'target' }`): the tour's words for
 * that one thing, else the player's for its kind. A string `missing` is the target's words alone, so a step whose setup
 * gave up never says its target is missing.
 */
export function tourMissingLine(step, gaveUp = null) {
  const verb = gaveUp?.verb || '';
  const key = verb === 'target' ? 'target' : tourNeedKey(gaveUp?.need);
  const missing = step?.missing;
  const own = typeof missing === 'string' ? (key === 'target' ? missing : '') : (key && typeof missing?.[key] === 'string' ? missing[key] : '');

  if (own.trim()) {
    return own.trim();
  }
  if (typeof gaveUp?.need?.text === 'string' && TOUR_CANNOT[verb]) {
    return `"${ gaveUp.need.text }" is not on the page, so this step cannot ${ TOUR_CANNOT[verb] }.`;
  }

  return TOUR_MISSING_WORDS[verb] || TOUR_SETUP_MISSING;
}

/**
 * Bring one step to the page: `{ error, detail }`, both '' when it is there to be shown. `io`:
 *   go(path), act(action)        the step's moves on the page; each throws a TourMissing when what it needs does not
 *                                show (go's verb is 'go'; act's is the action's verb, its need the thing it names)
 *   target()                     the first element the step points at, or null
 *   reveal(element)              brings it into sight
 *   now(), pause(ms), after(ms, fn) -> cancel, alive()   the clock, and the run's cancellation
 *   cancelled(error)             whether an error is the run moving on (thrown on, never said)
 *   looking()                    the step has been setting up for TOUR_LOOKING_MS: the card says it is looking
 *   findMs                       how long a wait looks (TOUR_FIND_MS unless given), which the actions' waits share
 */
export async function runTourStep(step, io) {
  const stopLooking = io.after(TOUR_LOOKING_MS, () => io.looking());

  try {
    if (step.go) {
      await io.go(step.go);
    }
    for (const a of step.do || []) {
      await io.act(a);
    }
    if (step.target?.length) {
      const found = await tourWaitFor(() => io.target(), io, io.findMs || TOUR_FIND_MS);

      if (!found) {
        return { error: tourMissingLine(step, { verb: 'target' }), detail: `target ${ tourTargetDetail(step.target) } did not show` };
      }
      io.reveal(found);
    }

    return { error: '', detail: '' };
  } catch (e) {
    if (io.cancelled(e)) {
      throw e;
    }

    return { error: tourMissingLine(step, e), detail: String(e?.detail || e?.message || e) };
  } finally {
    stopLooking();
  }
}
