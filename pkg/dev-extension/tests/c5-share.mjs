// How much of dev-api's shipped bundle step C5 of the data-model refactor added, by the pieces it added
// whole: the gate on an upgrade (`upgradeCaller`), its call at the top of the upgrade dispatcher, and the
// line that makes a request the aggregator vouched for a page's caller rather than a workspace pod's
// (`callerOf`).
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); C5 measures
// its own out as C3, C4a and C4b did (tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs), so
// those pins keep saying what they were written to say. What C5 changed inside code that was already
// there is the dispatcher becoming `async` (six bytes: `async `). Not a test file itself.

/** The bytes C5 added inside code that was already there: the dispatcher's `async `. */
export const C5_SCATTERED = 6;

/** dev-api's bundle size at step C4b, before C5: the pin C5's own test holds the rest to. */
export const C4B_DEV_API = 776_615;

/** The bytes of `src` (dev-api's shipped bundle) that C5's whole pieces are. */
export function c5Share(src) {
  const piece = (from, to) => {
    const at = src.indexOf(from);
    const end = at < 0 ? -1 : src.indexOf(to, at);

    if (at < 0 || end < 0) {
      throw new Error(`step C5's piece from ${ from } is not where it was`);
    }

    return end + to.length - at;
  };

  return piece('async function upgradeCaller(', '\n  return true;\n}\n\n') +
    piece("  socket.on('error', () => {});\n  if (!await upgradeCaller(", '    return;\n  }\n') +
    piece('  if (req?.devCaller) {\n    return nobody;\n', '  }\n');
}
