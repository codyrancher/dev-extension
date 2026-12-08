// How much of dev-api's shipped bundle step 13 of the data-model refactor (preferences written by key)
// added, by the pieces it added whole:
//
//   - prefs-patch.mjs and dev-api/prefs-writes.mjs as the bundle inlines them, one after the other: the
//     paths and the operations, their check and their application, the read, the merge and the write
//     under the version read with its retries, the turns, and the publish;
//   - in server.mjs: the writer's instance, the PATCH and GET routes, the hub's floor for /prefs/<owner>,
//     and the spec's `patch` and `get` beside C4a's `put`.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 13
// measures its own out as C3 to step 12 did, so those pins keep saying what they were written to say.
// What step 13 changed inside code that was already there is STEP13_SCATTERED: nothing in the shipped
// code (caller-writes.mjs's comments, which the bundle strips). The close of the `/prefs/{owner}` spec
// entry, C4a's, is counted here, because tests/c4-share.mjs now stops at the `patch` step 13 put after
// C4a's `put`: moved from one share to the other, so every pin that takes both out is unchanged. Not a
// test file itself.

/** The bytes step 13 added inside code that was already there: none when it was built, held a little above. */
export const STEP13_SCATTERED = 100;

/** dev-api's bundle size at step 12, before step 13: the pin step 13's own test holds the rest to. */
export const STEP12_DEV_API = 842_305;

/** The bytes of `src` (dev-api's shipped bundle) that step 13's whole pieces are. */
export function step13Share(src) {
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
  const piece = (from, to, start = 0) => {
    const at = src.indexOf(from, start);

    if (at < 0 || to < at) {
      throw new Error(`step 13's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const route = "[ 'PATCH', /^\\/prefs\\/(";
  const floor = '[ /^\\/prefs\\/[a-z0-9][a-z0-9.-]{0,200}$/, ';
  const spec = src.indexOf("'/prefs/{owner}': {");

  return piece('const PREFS_PATCH_FIELDS = ', end('function prefsWritesFor(')) +
    piece('const prefsWrites = prefsWritesFor({', after('const prefsWrites = prefsWritesFor({', '});\n')) +
    piece(route, after(route, "prefsWrites.read(m[1]), 'p:prefs1' ], ")) +
    piece(floor, after(floor, ' ], ')) +
    // To the end of the prefs entry: the `},` that closes it and the next entry's indent.
    piece('patch: {', after("'/prefs/{owner}': {", '\n    },\n    '), spec);
}
