// How much of dev-api's shipped bundle step 11 of the data-model refactor (the browser's reconcilers
// retired) added, by the pieces it added whole:
//
//   - in ../render-core.mjs: the stamps' names, who renders (`rendersInBrowser`) and the values an
//     Installation that provisions no cluster still owes (`renderMissingValues`);
//   - dev-api/render-bundles.mjs as the bundle inlines it: the fingerprint, the Bundles wanted, the
//     candidates, the comparison, the owner test, the body and the settle;
//   - dev-api/idle-stop.mjs: which workspaces to stop;
//   - in dev-api/workspace-setup.mjs: the token claim (`setupClaimLet`, `setupTokenClaim`);
//   - in server.mjs: the renderer (`wsRenderBundle` and the render check, from RENDER_SETTLE_MS to
//     `renderReport`), the idle clock (`wsIdle`, `idleStopTick`), the claim and presence routes and their
//     spec entries.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 11
// measures its own out as C3 to step 10 did, so those pins keep saying what they were written to say.
// What step 11 changed inside code that was already there is STEP11_SCATTERED: the old
// `wsRenderBundle` taken out (its pieces now in the renderer), the setup's bundle step calling the
// renderer, the claim let go where a wait ends, the informer's App kind and the render check's wiring,
// the lease's hand-over, `/system/calls`' renders and the longer spec words. Not a test file itself.

/**
 * The bytes step 11 added inside code that was already there, less what it took away there: -830
 * when it was built (the old `wsRenderBundle`, about 1,550, out; the wiring, the claim's let-gos and
 * the spec words in), held a little above that as the steps before it held theirs.
 */
export const STEP11_SCATTERED = -700;

/** dev-api's bundle size at step 10, before step 11: the pin step 11's own test holds the rest to. */
export const STEP10_DEV_API = 805_710;

/** The bytes of `src` (dev-api's shipped bundle) that step 11's whole pieces are. */
export function step11Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const before = (head, next) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf(next, at);
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step 11's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const claimRoute = "[ 'POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/rancher-token\\/claim$/";
  const prepareRoute = "[ 'POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/prepare$/";

  return piece('const RENDER_DEFINITION_STAMP = ', end('function renderMissingValues(')) +
    piece('const RENDER_VERSION = ', end('function renderDue(')) +
    piece('const IDLE_STOP_MS = ', end('function idleStops(')) +
    piece('const SETUP_TOKEN_CLAIM_MS = ', end('function setupTokenClaim(')) +
    piece('const RENDER_SETTLE_MS = ', end('function renderReport(')) +
    piece('const wsIdle = ', end('async function idleStopTick(')) +
    piece(claimRoute, before(claimRoute, prepareRoute)) +
    piece("'/workspaces/{name}/rancher-token/claim': {", before("'/workspaces/{name}/rancher-token/claim': {", "'/workspaces/{name}/prepare': {"));
}
