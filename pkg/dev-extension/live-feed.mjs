// What a page does with the live build's record (`GET /live`, pushed on dev-api's hub), as plain rules the tests
// run without a page (agents/docs/live-dev/plan.md §6.2 and "Always on"). live-feed.ts is where the page wires them.
//
// The pill's news (liveNewsOf) and the lease a visible live tab renewed (liveRenewDue) went when the build became
// always on (the owner's word, 2026-11-16): dev-api keeps it running on lte-live, nothing leases it, and a live tab's
// badge says "Live" and nothing more.
//
// Pure and import-free.

/**
 * How often a page reads `/live` when dev-api's socket is not up (events.ts polls only then): slow, since the
 * socket brings every change as it happens and this is only the floor.
 */
export const LIVE_FEED_EVERY_MS = 30_000;
