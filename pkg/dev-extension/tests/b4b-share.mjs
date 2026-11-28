// How much of dev-api's shipped bundle step B4b of the data-model refactor added, by the pieces it
// added whole: My Work's queue module (dev-api/my-work-queue.mjs) and the Jira queue's (jira-queue.mjs)
// as the bundle inlines them, the queues' section of server.mjs, its routes and its spec entries.
//
// The earlier steps' tests pin the size dev-api shipped at when they moved code out of it (B1 took the
// GitHub store, B2 Jira and Confluence); a later step that adds code measures its own out, as B2's
// test measures B3's credential helper out, so those pins keep saying what they were written to say.
// What B4b changed inside code that was already there (the events poll, the GitHub write, the
// client's version table) is not in a piece of its own: B4B_SCATTERED says how much that is.
// Not a test file itself (no `.test.`), so only the tests that import it run it.

/** The bytes B4b added inside code that was already there, measured when it was built: 1,292. */
export const B4B_SCATTERED = 1_400;

/** dev-api's bundle size at step B4a, before B4b: the pin B4b's own test holds the rest to. */
export const B4A_DEV_API = 698_055;

/** The bytes of `src` (dev-api's shipped bundle) that B4b's whole pieces are. */
export function b4bShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step B4b's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const routes = src.indexOf("=== '1') ]", src.indexOf('/^\\/my-work\\/jira\\/queue$/')) + "=== '1') ]".length;

  return piece('const MY_WORK_QUEUE_SHAPE = 1;', end('function myWorkReadPath(')) +
    piece('function jiraQueueDashboard(', end('async function jiraQueueRead(')) +
    piece('const myWorkSide = myWorkReads(', end('async function githubIssuesFor(')) +
    piece("'/github/viewer': {", src.indexOf("'/my-work/pr/{num}': {")) +
    piece("'/my-work/jira/queue': {", src.indexOf("'/my-work/jira/changes': {")) +
    piece("[ 'GET', /^\\/github\\/viewer$/", routes);
}
