// How much of dev-api's shipped bundle step 17 of the data-model refactor (identity labels on the workspace
// Installations, and their one backfill) added, by the pieces it added whole:
//
//   - workspace-identity.mjs as the bundle inlines it: the labels, the repository's label value, the
//     leased name, the name rule (TRANSITIONAL), what a request asks for, the labels a workspace is made
//     with, reading them back, the row's form, the match, and what the backfill adds;
//   - in dev-api/workspace-setup.mjs: `setupDistinctName` and `setupPlace`, where a request for another
//     repository's number goes;
//   - in server.mjs: the workspaces with what each is for (`workspacePlaces` to `workspacesForAnswer`),
//     the backfill with its clock and report, the `GET /workspaces/for` route and its spec entry.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 17
// measures its own out as C3 to step 14 did, so those pins keep saying what they were written to say.
// What step 17 changed inside code that was already there is STEP17_SCATTERED: the labels in
// wsMakeInstallation; workspaceRequest's placement, its template numbers and setup context; the status
// tick's readers (`identityOf` for the name's numbers, the inputs' identity); the registrar row's
// identity; the prepare's context and browser; the idle stop's leased; the review documents' and Jira's
// workspaces; housekeeping's and removeTree's numbers; the `/system/calls` line; less the name rules that
// went (workspaceNumbers, nameContext, numbersIn, the `pr-<n>$` and `sure-<n>$` lookups). Not a test file
// itself.

/** The bytes step 17 added inside code that was already there: 1,258 when it was built, held a little above. */
export const STEP17_SCATTERED = 1_400;

/** dev-api's bundle size at step 14, before step 17: the pin step 17's own test holds the rest to. */
export const STEP14_DEV_API = 879_423;

/** The bytes of `src` (dev-api's shipped bundle) that step 17's whole pieces are. */
export function step17Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step 17's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const route = "[ 'GET', /^\\/workspaces\\/for$/, ";
  const spec = "'/workspaces/for': {";

  return piece('const IDENTITY_LABELS = ', end('function identityBackfillLabels(')) +
    piece('function setupDistinctName(', end('function setupPlace(')) +
    piece('function workspacePlaces(', end('function workspacesForAnswer(')) +
    piece('const IDENTITY_BACKFILL_VERSION = ', end('function identityBackfillReport(')) +
    piece(route, src.indexOf("[ 'POST', /^\\/workspaces$/, ", src.indexOf(route))) +
    piece(spec, src.indexOf("'/workspaces/setup': {", src.indexOf(spec)));
}
