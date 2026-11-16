// How much of dev-api's shipped bundle step 21 of the data-model refactor (one artifact keeper, hygiene,
// and a workspace's Rancher token deleted with it) added, by the pieces it added whole:
//
//   - dev-api/token-revoke.mjs as the bundle inlines it: the token a `.env` holds, its name, whether it
//     goes with a workspace, and the revoker;
//   - in server.mjs: what a workspace holds and who else holds it (`wsTokensHeld`, `wsTokenHolders`), the
//     revoker made from them, and the record of the last removals (`wsKeeps`, `wsKept`).
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 21
// measures its own out as C3 to step 17 did, so those pins keep saying what they were written to say.
// What step 21 changed inside code that was already there is STEP21_SCATTERED, net: in, removeTree on
// housekeeping's capture and removal, the DELETE's token and its answer, housekeeping's shared deps and
// the sweep's token hook, `keeps` on GET /housekeeping, the spec's words, the backfill's second version
// and its comment; out, removeTree's shell capture, the agent pod's lookup in Extension Studio's
// namespace, and the leftovers that were no step's whole piece (the number-only topics and their floors,
// the revision route and its spec). The leftovers that were whole pieces of earlier steps - C4a's prefs
// PUT, step 12's lease.json mirror, step 14's revision stat - left the bundle and those steps' shares
// together. Not a test file itself.

/**
 * The bytes step 21 added inside code that was already there, net of what it took out there, measured
 * when it was built: -105 (its size change, +1,962, less its whole pieces, 5,879, less what left the
 * earlier steps' shares, -3,812). Held at 0, a little above, as the steps before held theirs.
 */
export const STEP21_SCATTERED = 0;

/** dev-api's bundle size at step 17, before step 21: the pin step 21's own test holds the rest to. */
export const STEP17_DEV_API = 896_314;

/** The bytes of `src` (dev-api's shipped bundle) that step 21's whole pieces are. */
export function step21Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step 21's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const TOKEN_REVOKE_PREFIX = ', end('function tokenRevokeFor(')) +
    piece('function wsTokensHeld(', end('function wsKept('));
}
