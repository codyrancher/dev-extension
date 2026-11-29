// How much of dev-api's shipped bundle live dev's Phase 5c (agents/docs/live-dev/plan.md §8 and §9, "Phase 5c, as built": the
// install hand-off, the checks after it and the pin rollback) added, by the pieces it added whole:
//
//   - release-verify.mjs as the bundle inlines it: the checks, the rollback's target and next step, the restore's
//     rule, the Ship check's (`RELEASE_VERIFY_MS` to `releaseVerifyShipRefusal`);
//   - release-install.mjs, the page's hand-off rules, which dev-api reads the install record with
//     (`RELEASE_INSTALL_KEY` to `releaseInstallNews`);
//   - release-pin.mjs, the pin's rules, new to dev-api's bundle (`RELEASE_PIN_NAMESPACE` to `releasePinShort`);
//   - in server.mjs: the look after the install, the pin's writer, the facts the checks read, the restore look and
//     Ship's check (`RELEASE_VERIFY_RECORD` to `releaseVerifyShipCheck`).
//
// The refactor's tests and the earlier phases' pin the size dev-api shipped at (tests/b4b-share.mjs says why); Phase 5c
// measures its own out as they did, so those pins keep saying what they were written to say. What it changed inside
// code that was already there is LIVEDEV_P5C_SCATTERED: the imports, the runner's new states, its wait while a release
// settles, the charts author's pairing, the view's new fields, the ready line, the pass's second look, the Ship check's
// call and the restore's timer. Not a test file itself.

/** The bytes Phase 5c added inside code that was already there, measured when it was built: 1,087. Held a little above. */
export const LIVEDEV_P5C_SCATTERED = 1_200;

/** dev-api's bundle size at 0.3.814 (`cbe338eb`), before Phase 5c: the pin its own test holds the rest to. */
export const LIVEDEV_P5B_DEV_API = 977_867;

/** The bytes of `src` (dev-api's shipped bundle) that Phase 5c's whole pieces are. */
export function livedevP5cShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`Phase 5c's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const RELEASE_VERIFY_MS = ', end('function releaseVerifyShipRefusal(')) +
    piece('const RELEASE_INSTALL_KEY = ', end('function releaseInstallNews(')) +
    piece('const RELEASE_PIN_NAMESPACE = ', end('function releasePinShort(')) +
    piece('const RELEASE_VERIFY_RECORD = ', end('async function releaseVerifyShipCheck('));
}
