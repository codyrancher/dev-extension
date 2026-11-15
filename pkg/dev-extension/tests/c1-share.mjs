// How much of dev-api's shipped bundle step C1 of the data-model refactor added, by the pieces it
// added whole: ui-aggregator-api's modules as the bundle inlines them (names.mjs first, aggregator.mjs's
// factory last), the module's construction in server.mjs, its status route and its spec entry.
//
// The earlier steps' tests pin the size dev-api shipped at when they moved code out of it; a later
// step that adds code measures its own out (tests/b4b-share.mjs says why), so those pins keep saying
// what they were written to say. What C1 added inside code that was already there (the two lines in
// the listen callback that tick the module) is C1_SCATTERED.
// Not a test file itself (no `.test.`), so only the tests that import it run it.

/** The bytes C1 added inside code that was already there, measured when it was built: 89. */
export const C1_SCATTERED = 200;

/** dev-api's bundle size at step B4c, before C1: the pin C1's own test holds the rest to. */
export const B4C_DEV_API = 760_471;

/** The bytes of `src` (dev-api's shipped bundle) that C1's whole pieces are. */
export function c1Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step C1's piece from ${ from } is not where it was`);
    }

    return to - at;
  };

  return piece('const UI_AGG_GROUP = ', end('function uiAggregator(')) +
    piece('const uiAggregatorApi = uiAggregator(', src.indexOf('\n});\n', src.indexOf('const uiAggregatorApi = uiAggregator(')) + 5) +
    piece("[ 'GET', /^\\/system\\/ui-aggregator-api$/", src.indexOf("[ 'GET', /^\\/system\\/stats$/")) +
    piece("'/system/ui-aggregator-api': {", src.indexOf("'/system/stats': {"));
}
