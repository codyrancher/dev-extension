/**
 * When a chat's reads failing is worth saying (2026-12-03).
 *
 * The chat said "Not read just now - dev-api could not be reached: Failed to fetch. This is the conversation
 * as it was last read." in red the moment one read failed, and a phone opening a long conversation saw it
 * on every load: a tab coming back from the background makes its first requests before its network is up,
 * a dev-api rollout drops a request or two, and an aborted read is the same "could not be reached". The read
 * after it worked, and the red line had been true for a second and alarming for ten.
 *
 * So a failed read is retried quietly, sooner at first and then less often, and nothing is said until the
 * reads have failed for CHAT_QUIET_AFTER_MS without one getting through. Then one quiet line says what is
 * true: what the view shows is what was last read. The next good read takes it away.
 *
 * Pure and importless, so `node --test` runs it as it is.
 */

/** How long reads must keep failing, with no good one between, before the chat says so. */
export const CHAT_QUIET_AFTER_MS = 20_000;
/** The first retry after a failure, which doubles with each failure after it. */
export const CHAT_RETRY_FIRST_MS = 500;
/** The longest wait between retries, so a dev-api that comes back is read within this of coming back. */
export const CHAT_RETRY_LONGEST_MS = 4_000;

/** No trouble: the last read worked, or none has failed yet. */
export function chatTroubleNone() {
  return {
    since: 0, count: 0, nextAt: 0, why: '',
  };
}

/** How long to wait after the `count`th failure in a row before reading again. */
export function chatRetryWait(count) {
  return Math.min(CHAT_RETRY_LONGEST_MS, CHAT_RETRY_FIRST_MS * 2 ** Math.max(0, (Number(count) || 1) - 1));
}

/** One more failed read: when the run of failures began, how many there have been, and when to try again. */
export function chatTroubleFailed(trouble, now, why = '') {
  const count = (Number(trouble?.count) || 0) + 1;

  return {
    since: trouble?.count ? Number(trouble.since) : now, count, nextAt: now + chatRetryWait(count), why: String(why || ''),
  };
}

/** Whether a read may be made now: always while nothing is failing, else once the wait is over. */
export function chatTroubleDue(trouble, now) {
  return !trouble?.count || now >= (Number(trouble.nextAt) || 0);
}

/** How long the failing has lasted, in steps that do not change on every tick: tens of seconds, then minutes. */
export function chatTroubleFor(ms) {
  const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));

  return seconds < 60 ? `${ Math.floor(seconds / 10) * 10 } s` : `${ Math.floor(seconds / 60) } min`;
}

/**
 * What the chat says about reads that are failing, or '' while there is nothing worth saying: no failure, a
 * single one, or a run shorter than CHAT_QUIET_AFTER_MS. `held` is whether the view shows a transcript (read
 * before, or kept by this browser); without one there is nothing "last read" to point at.
 */
export function chatTroubleLine(trouble, now, { held = true } = {}) {
  if ((Number(trouble?.count) || 0) < 2) {
    return '';
  }
  const lasted = now - trouble.since;

  if (lasted < CHAT_QUIET_AFTER_MS) {
    return '';
  }

  return held
    ? `Couldn't refresh for ${ chatTroubleFor(lasted) }; showing what was last read.`
    : `Couldn't read this conversation for ${ chatTroubleFor(lasted) }; still trying.`;
}
