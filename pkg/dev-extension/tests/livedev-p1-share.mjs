// How much of dev-api's shipped bundle live dev's Phase 1 (agents/docs/live-dev/plan.md: the `extension-live` build slot)
// added, by the pieces it added whole:
//
//   - live-slot.mjs as the bundle inlines it: the record, the feed's parser and follower, and the rules for a
//     start and a hold (`LIVE_SLOT_KIND` to `liveSlotFollow`);
//   - in server.mjs: the follower's state, the follower, GET /live and POST /live/hold (`liveSlotHeld` to
//     `liveSlotHold`);
//   - in the OpenAPI document: `/live` and `/live/hold/{minutes}`.
//
// The refactor's tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); Phase 1 measures its own
// out as Phase 0b did, so those pins keep saying what they were written to say. What it changed inside code that
// was already there is LIVEDEV_P1_SCATTERED: the kind in the three tool tables, the start's refusal, the log's
// container, toolsMoved telling the follower, the two routes, the watch, the follower's start at listen, and the
// slot in TOOL_LIMITS with its one-slot refusal. Not a test file itself.

/** The bytes Phase 1 added inside code that was already there, measured when it was built: 1,287. Held a little above. */
export const LIVEDEV_P1_SCATTERED = 1_400;

/** dev-api's bundle size after Phase 0b (0.3.803, `57db62be`), before Phase 1: the pin its own test holds the rest to. */
export const LIVEDEV_P0B_DEV_API = 901_770;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 1's whole pieces are. */
export function livedevP1Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 1's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const openapi = src.indexOf("    '/live': {\n");

  return piece('const LIVE_SLOT_KIND = ', end('async function liveSlotFollow(')) +
    piece('const liveSlotHeld = ', end('async function liveSlotHold(')) +
    piece("    '/live': {\n", src.indexOf("    '/skills': {\n", openapi));
}
