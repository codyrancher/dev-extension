// How much of dev-api's shipped bundle live dev's Phase 5a (agents/docs/live-dev/plan.md §9, "Phase 5a, as built": rollback
// prepared) added, by the pieces it added whole:
//
//   - release-copies.mjs as the bundle inlines it: where the copies are, how many are kept, the mount read as one
//     generation, the release this process runs, a ConfigMap's keys, the copy, the sweep and the listing
//     (`RELEASE_COPY_DIR` to `releaseCopyList`);
//   - in server.mjs: the release read at start, the tick that copies and sweeps, the other services' copies and the
//     answer of GET /system/releases (`RELEASE_ROOT` to `releaseCopyAnswer`).
//
// The refactor's tests and the earlier phases' pin the size dev-api shipped at (tests/b4b-share.mjs says why); Phase 5a
// measures its own out as they did, so those pins keep saying what they were written to say. What it changed inside
// code that was already there is LIVEDEV_P5A_SCATTERED: `release` on GET /, the route, the three timers, and the
// OpenAPI document's lines for both routes. Not a test file itself.

/** The bytes Phase 5a added inside code that was already there, measured when it was built: 2,111. Held a little above. */
export const LIVEDEV_P5A_SCATTERED = 2_200;

/** dev-api's bundle size at 0.3.809 (`d88ec35f`), before Phase 5a: the pin its own test holds the rest to. */
export const LIVEDEV_P4_DEV_API = 921_645;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 5a's whole pieces are. */
export function livedevP5aShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 5a's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const RELEASE_COPY_DIR = ', end('function releaseCopyList(')) +
    piece('const RELEASE_ROOT = ', end('function releaseCopyAnswer('));
}
