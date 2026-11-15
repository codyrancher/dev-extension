// How much of dev-api's shipped bundle step 14 of the data-model refactor (the review document keyed by
// repository, an atomic submit, composed frames) added, by the pieces it added whole:
//
//   - dev-api/review-docs.mjs as the bundle inlines it: the keyed and the old place, whose an old
//     document is, the keyed path's rewrite, the document whole, the repositories with a number, the
//     turns, and the alias rule;
//   - review-anchors.mjs, which the page alone used to bundle and dev-api now inlines for the submit;
//   - dev-api/review-submit.mjs: the key, the pending record, the look on GitHub, the evidence, the post
//     and the one stamp;
//   - in server.mjs: `workspaceRepoOf` and the documents' instance; the publish, the keyed URL, the
//     alias's resolution and its log, the report, the directory watch and its sweep; the document's
//     answer and the submit's instance; the two routes; their spec entries; the document's floor.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 14
// measures its own out as C3 to step 13 did, so those pins keep saying what they were written to say.
// What step 14 changed inside code that was already there is STEP14_SCATTERED: every review route asking
// prRepoOf and taking its document's turn, the handler's and the hub's keyed rewrite, the status tick's
// repository, the run's `repo`, the `/system/calls` line, less what went (the number-only paths, the
// revision's own stat, the composite's publish). Not a test file itself.

/** The bytes step 14 added inside code that was already there: -50 when it was built (what went outweighs what was added), held a little above. */
export const STEP14_SCATTERED = 100;

/** dev-api's bundle size at step 13, before step 14: the pin step 14's own test holds the rest to. */
export const STEP13_DEV_API = 850_495;

/** What step 14 added to ui-aggregator-api as the PUT carries it: the `:p` part and `review/submit`. */
export const STEP14_AGGREGATOR = 62;

/** The bytes of `src` (dev-api's shipped bundle) that step 14's whole pieces are. */
export function step14Share(src) {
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
      throw new Error(`step 14's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const routes = "[ 'GET', /^\\/my-work\\/pr\\/(?:(?!\\d+\\/)[\\w.-]+\\/[\\w.-]+\\/)?(\\d+)\\/review$/, ";
  const floor = '[ /^\\/my-work\\/pr\\/[\\w.-]+\\/[\\w.-]+\\/\\d+\\/review$/, 15e3 ], ';

  return piece('const REVIEW_DOC_FILES = ', end('function reviewDocAlias(')) +
    piece('function patchLines(', end('function movedNote(')) +
    piece('const REVIEW_SUBMIT_EVENTS = ', end('function reviewSubmitFor(')) +
    piece('function workspaceRepoOf(', after('const reviewDocs = reviewDocsFor({', '});\n')) +
    piece('function reviewPublish(', after('setInterval(reviewDocUnwatch, ', ').unref();\n')) +
    piece('function reviewDocAnswer(', after('const reviewSubmit = reviewSubmitFor({', '});\n')) +
    piece(routes, src.indexOf("[ 'POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,120})\\/address-feedback$/", src.indexOf(routes))) +
    piece("'/my-work/pr/{owner}/{name}/{num}/review': {", src.indexOf("'/my-work/jira/{key}/detail': {")) +
    piece(floor, src.indexOf(floor) + floor.length);
}
