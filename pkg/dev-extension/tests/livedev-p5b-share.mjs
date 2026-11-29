// How much of dev-api's shipped bundle live dev's Phase 5b (agents/docs/live-dev/plan.md §8, "Phase 5b, as built": the
// release runner and Job) added, by the pieces it added whole:
//
//   - release-runner.mjs as the bundle inlines it: the rules, the ship template, the Job and its four steps' scripts,
//     reading the Job, and GET /live's `release` (`releaseRunnerRepo` to `releaseRunnerNote`);
//   - in server.mjs: the runner on the Lease holder, its lock and record, following the Job, and POST /live/shipped
//     (`RELEASE_RUNNER_LOCK_FILE` to `releaseRunnerShipped`).
//
// The refactor's tests and the earlier phases' pin the size dev-api shipped at (tests/b4b-share.mjs says why); Phase 5b
// measures its own out as they did, so those pins keep saying what they were written to say. What it changed inside
// code that was already there is LIVEDEV_P5B_SCATTERED: the import, `release` on GET /live, the route, the two timers,
// the `ship` branch of templatePrompt and `ship` in MESSAGE_TEMPLATES, and the OpenAPI document's lines. Not a test
// file itself.

/** The bytes Phase 5b added inside code that was already there, measured when it was built: 2,244. Held a little above. */
export const LIVEDEV_P5B_SCATTERED = 2_400;

/** dev-api's bundle size at 0.3.811 (`33c6c0e1`), before Phase 5b: the pin its own test holds the rest to. */
export const LIVEDEV_P5A_DEV_API = 937_045;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 5b's whole pieces are. */
export function livedevP5bShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 5b's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('function releaseRunnerRepo(', end('function releaseRunnerNote(')) +
    piece('const RELEASE_RUNNER_LOCK_FILE = ', end('async function releaseRunnerShipped('));
}
