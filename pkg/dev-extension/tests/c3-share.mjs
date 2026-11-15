// How much of dev-api's shipped bundle step C3 of the data-model refactor added, by the pieces it added
// whole: the caller gate's module (dev-api/caller-identity.mjs) as the bundle inlines it, the gate and
// the inbound counter in server.mjs, and the handler's lines that ask the gate and count the request.
//
// The earlier steps' tests pin the size dev-api shipped at when they moved code out of it or, since
// C1, when they promised to add nothing to it; a later step that adds code measures its own out
// (tests/b4b-share.mjs says why), so those pins keep saying what they were written to say. What C3
// changed inside code that was already there (GET /system/calls's route and its spec entry, the import)
// is C3_SCATTERED. Not a test file itself (no `.test.`), so only the tests that import it run it.

/** The bytes C3 added inside code that was already there, measured when it was built: 478. */
export const C3_SCATTERED = 800;

/** dev-api's bundle size at step C2, before C3: the pin C3's own test holds the rest to. */
export const C2_DEV_API = 760_471;

/** The bytes of `src` (dev-api's shipped bundle) that C3's whole pieces are. */
export function c3Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const after = (head, tail) => {
    const at = src.indexOf(head);
    const to = at < 0 ? -1 : src.indexOf(tail, at);

    return to < 0 ? -1 : to + tail.length;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step C3's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const CALLER_ID_HEADER = ', end('function callerIdentityGate(')) +
    piece('const callerIdentity = callerIdentityGate(', after('const callerIdentity = callerIdentityGate(', 'const inboundCalls = callCounter();\n')) +
    piece('const vouched = await callerIdentity.check(', after('const vouched = await callerIdentity.check(', "inboundCalls.count(`${vouched.caller?.via || 'direct'}:${shape}`);\n"));
}
