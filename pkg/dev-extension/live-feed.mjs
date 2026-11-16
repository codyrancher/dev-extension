// What a page does with the live slot's record (`GET /live`, pushed on dev-api's hub), as plain rules the tests
// run without a page (docs/live-dev/plan.md §6.4, §6.5 and Phase 3). live-feed.ts is where the page wires them.
//
// - A live tab hands the pill the slot's news (liveNewsOf): the build served now, the newest compile and how it
//   went, whether the slot is still held. The pill says "#45 ready · reload" and never reloads by itself
//   (decision 6).
// - A visible live tab keeps the slot's lease (liveRenewDue): the tool is leased like any tool (90 minutes), and a
//   person trying the build in front of them should not have it swept away. A hidden tab, a stable tab, and a tab
//   whose live build did not start never renew: the lease is what ends a slot nobody is looking at.
//
// Pure and import-free.

/** How often a visible live tab looks at the slot's lease, and the least time between two renewals from one tab. */
export const LIVE_RENEW_CHECK_MS = 5 * 60_000;

/** A lease with more than this left is not renewed yet: a third of the default lease gone first. */
export const LIVE_RENEW_BELOW_MS = 60 * 60_000;

/** The lease a renewal asks for, in minutes: the tools' default (config/constants.ts DEFAULT_LEASE_MINUTES). */
export const LIVE_RENEW_MINUTES = 90;

/**
 * How often a page reads `/live` when dev-api's socket is not up (events.ts polls only then): slow, since the
 * socket brings every change as it happens and this is only the floor.
 */
export const LIVE_FEED_EVERY_MS = 30_000;

/** The pill's news, from the slot's record: `{ serving, build, state, held }`. */
export function liveNewsOf(record) {
  const build = record?.build || {};

  return {
    serving: Number(build.serving) || 0,
    build:   Number(build.build) || 0,
    state:   String(build.state || record?.state || ''),
    held:    !!(record?.bound && !record.bound.removing),
  };
}

/**
 * The workspace whose slot lease this tab should renew now, or ''.
 *
 * Only a tab running the live build (`live`: the live bundle claimed the page), only while it is visible, only
 * while the slot is held and not going, only when the lease ends within LIVE_RENEW_BELOW_MS (or says no end at
 * all), and at most once per LIVE_RENEW_CHECK_MS from one tab (`lastAt`, when it last asked).
 */
export function liveRenewDue({
  live = false, visible = false, record = null, now = Date.now(), lastAt = 0,
} = {}) {
  const bound = record?.bound;

  if (!live || !visible || !bound || bound.removing || !bound.workspace) {
    return '';
  }
  const left = Date.parse(bound.expires || '') - now;

  if (Number.isFinite(left) && left > LIVE_RENEW_BELOW_MS) {
    return '';
  }
  if (lastAt && now - lastAt < LIVE_RENEW_CHECK_MS) {
    return '';
  }

  return String(bound.workspace);
}
