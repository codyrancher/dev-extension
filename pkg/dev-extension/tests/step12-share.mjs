// How much of dev-api's shipped bundle step 12 of the data-model refactor (a real Lease; writes passed
// to the holder) added, by the pieces it added whole:
//
//   - dev-api/holder-lease.mjs as the bundle inlines it: the Lease's name and timings, the identity, the
//     pod's address, the keeper;
//   - dev-api/write-forward.mjs: the headers, the writes left where they land, the 503, the stamp on an
//     answer, the body, the send and the counters;
//   - in server.mjs: the keeper's instance, `holderTook`, `holderLost`, the clock, the peer check, the
//     counters' instance and `holderWrite`.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 12
// measures its own out as C3 to step 11 did, so those pins keep saying what they were written to say.
// What step 12 changed inside code that was already there is STEP12_SCATTERED: `autoLease` down to a
// question and `releaseAutoLease` gone, `callerOf`'s passed-on address, the handler's hook and its
// `x-dev-api-pod`, the dispatcher's `servedBy`, `readBody`'s held body, the clock and the stop at
// listen, `/system/calls`' two counters and their spec words, the spec's note on a 503, and
// `writeDerivedStages` waiting for the stage store's read a new holder makes. Not a test file itself.

/**
 * The bytes step 12 added inside code that was already there, less what it took away there: +741 when
 * it was built (the old file lease's two functions out, about 1,400; the spec's words, the hook, the
 * stamp, the held body and the stage writer's wait for the take's read in), held a little above that as
 * the steps before it held theirs.
 */
export const STEP12_SCATTERED = 850;

/** dev-api's bundle size at step 11, before step 12: the pin step 12's own test holds the rest to. */
export const STEP11_DEV_API = 821_071;

/** The bytes of `src` (dev-api's shipped bundle) that step 12's whole pieces are. */
export function step12Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step 12's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const HOLDER_LEASE_NAME = ', end('function holderLeaseKeeper(')) +
    piece('const WRITE_FORWARD_HOP = ', end('function writeForwardCounter(')) +
    piece('const holderLease = holderLeaseKeeper({', end('async function holderWrite('));
}
