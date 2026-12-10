// How much of dev-api's shipped bundle step C4b of the data-model refactor added, by the pieces it added
// whole: the automation-writes module (dev-api/automation-writes.mjs) as the bundle inlines it, the
// route's spec entry, the runs' shared drop and the routes' handlers made from the module, and the two
// routes.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); C4b measures
// its own out as C3 and C4a did (tests/c3-share.mjs, tests/c4-share.mjs), so those pins keep saying what
// they were written to say. What C4b changed inside code that was already there is the runs' route, now
// calling the shared drop, which made it shorter: so C4B_SCATTERED is nothing, and the rest of dev-api
// shipped 232 bytes under C4a's size when it was built. Not a test file itself.

/** The bytes C4b added inside code that was already there: none (the one change there was a removal). */
export const C4B_SCATTERED = 0;

/** dev-api's bundle size at step C4a, before C4b: the pin C4b's own test holds the rest to. */
export const C4A_DEV_API = 771_885;

/** The bytes of `src` (dev-api's shipped bundle) that C4b's whole pieces are. */
export function c4bShare(src) {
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
      throw new Error(`step C4b's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const saveRoute = "[ 'PUT', /^\\/automations\\/([a-z0-9-]+)$/";

  return piece('const AUTOMATION_WRITE_BY = ', end('function automationWritesFor(')) +
    piece("'/automations/{name}': {", before("'/automations/{name}': {", "'/automations/{name}/runs': {")) +
    piece('function dropAutoRuns(name) {', after('const automationWrites = automationWritesFor({', '});\n')) +
    // To the end of the removal's route, which since multi-user P2.9 passes the caller's scope.
    piece(saveRoute, after("[ 'DELETE', /^\\/automations\\/([a-z0-9-]+)$/", "'p' ], "));
}
