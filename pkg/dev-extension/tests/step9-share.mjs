// How much of dev-api's shipped bundle step 9 of the data-model refactor (the stage store's one writer,
// and the Jira bug stage) added, by the pieces it added whole:
//
//   - dev-api/stage-writes.mjs as the bundle inlines it: the merge, the writer, the guard for a stale
//     read, and the route's checks and record;
//   - ../jira-steps.mjs, inlined for `jiraStageOf` (dev-api's copy of TRIAGE_ACTIONS went for it, which
//     is in STEP9_SCATTERED as bytes taken away);
//   - `basisOf` and `sameBasis` in ../stage-derive.mjs;
//   - in server.mjs: the bug read's clock, the status document's `stages`, `workspaceWork`, the bug's
//     status and its ticket read, the writer's instance, `stageWritten`, the tick run now with the
//     route's inputs and its handler, the route and its spec entry.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 9
// measures its own out as C3 to C5 did, so those pins keep saying what they were written to say. What
// step 9 changed inside code that was already there - `writeDerivedStages` handing the store to the
// writer, `takeStages`'s guard, the tick reading a bug's ticket, `deriveWorkspaceStatus` taking the
// bug first and its work from `workspaceWork`, `refreshWorkspaceStatus` running the tick through
// `statusTickNow`, the spec's longer words for the status document and the store's merge, and the
// triage table taken away - is STEP9_SCATTERED. Not a test file itself.

/**
 * The bytes step 9 added inside code that was already there, less what it took away there: -1,630
 * when it was built (the old writer's body and the triage table out, the tick's bug read and the
 * longer spec words in), held a little above that as C4a's was.
 */
export const STEP9_SCATTERED = -1_400;

/** dev-api's bundle size at step C5, before step 9: the pin step 9's own test holds the rest to. */
export const C5_DEV_API = 777_439;

/** The bytes of `src` (dev-api's shipped bundle) that step 9's whole pieces are. */
export function step9Share(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const after = (head, tail) => {
    const at = src.indexOf(head);
    const to = at < 0 ? -1 : src.indexOf(tail, at);

    return to < 0 ? -1 : to + tail.length;
  };
  const before = (head, next) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf(next, at);
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step 9's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const route = "[ 'PUT', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,120})\\/stage$/";

  return piece('function stageWriteMerge(', end('function stageWriteRouteFor(')) +
    piece('const TRIAGE_ACTIONS = {', end('function answeredBy(')) +
    piece('function basisOf(', end('function sameBasis(')) +
    piece('const BUG_READ_EVERY_MS = ', after('const BUG_READ_EVERY_MS = ', ';\n')) +
    piece('function storedStagesDoc(', end('function storedStagesDoc(')) +
    piece('function workspaceWork(', end('function workspaceWork(')) +
    piece('function deriveBugStatus(', end('async function readWorkspaceTicket(')) +
    piece('const stageWrite = stageWriterFor({', after('const stageWrite = stageWriterFor({', '});\n')) +
    piece('async function stageWritten(', end('async function stageWritten(')) +
    piece('async function statusTickNow(', after('const stageChoose = stageWriteRouteFor({', '});\n')) +
    piece(route, after(route, "stageChoose(m[1], body, req), 'p:ws1' ], ")) +
    // Up to what follows it: the store's merge route's spec until step 10 took it out, the next path's since.
    piece("'/workspaces/{name}/stage': {", before("'/workspaces/{name}/stage': {", "'/workspaces/{name}': {"));
}
