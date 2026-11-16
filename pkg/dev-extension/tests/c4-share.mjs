// How much of dev-api's shipped bundle step C4a of the data-model refactor added, by the pieces it added
// whole: the caller-writes module (dev-api/caller-writes.mjs) as the bundle inlines it, the two routes
// and their spec entries, the routes' handlers made from it, and the handler's line that logs a write
// the gate believed.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); C4a measures
// its own out as C3 did (tests/c3-share.mjs), so those pins keep saying what they were written to say.
// What C4a changed inside code that was already there - the gate's refusal marked, `by` on the setup
// record and its summary, the review run and a submitted comment, the stage writer answering what it
// wrote, and the handlers that now take the request - is C4_SCATTERED. Not a test file itself.
//
// Step 10 took out the stage store's route (PUT /workspaces/stages), its spec entry and its half of
// the module, a release after step 9 replaced it; this measures what C4a left, so the pins that take
// C4a's share out still hold dev-api to what they held it to.
//
// Step 13 put its `patch` and `get` in the preferences' spec entry after C4a's `put`; this measures
// C4a's `put` alone, to the `patch`, and tests/step13-share.mjs the rest of the entry.
//
// Step 21 took out C4a's prefs route a release after step 13's PATCH replaced it: the route, the
// instance it was made from (callerWritesFor) and the spec's `put`. What is left of C4a is the module's
// writer stamp and callerWritePrefs (which the PATCH builds its ConfigMap with), the spec entry's head,
// and the handler's line, which this measures; what went left the bundle and this share together.

/** The bytes C4a added inside code that was already there, measured when it was built: 421. */
export const C4_SCATTERED = 600;

/** dev-api's bundle size at step C3, before C4a: the pin C4a's own test holds the rest to. */
export const C3_DEV_API = 766_016;

/** The bytes of `src` (dev-api's shipped bundle) that C4a's whole pieces are. */
export function c4Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const before = (head, next) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf(next, at);
  };
  const after = (head, tail) => {
    const at = src.indexOf(head);
    const to = at < 0 ? -1 : src.indexOf(tail, at);

    return to < 0 ? -1 : to + tail.length;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step C4a's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  return piece('const CALLER_WRITE_PREFS_BY = ', end('function callerWritePrefs(')) +
    piece("'/prefs/{owner}': {", before("'/prefs/{owner}': {", 'patch: {')) +
    piece("if (vouched.caller && req.method !== 'GET') {", after("if (vouched.caller && req.method !== 'GET') {", '}\n'));
}
