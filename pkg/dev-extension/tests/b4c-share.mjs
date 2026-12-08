// How much of dev-api's shipped bundle step B4c of the data-model refactor added, by the pieces it
// added whole: the events shadow's module (dev-api/automation-shadow.mjs) as the bundle inlines it,
// the shadow's section of server.mjs, its route and its spec entry.
//
// The earlier steps' tests pin the size dev-api shipped at when they moved code out of it; a later
// step that adds code measures its own out (tests/b4b-share.mjs says why), so those pins keep saying
// what they were written to say. What B4c changed inside code that was already there (the stream's
// follower, who-wants-what's kind, the client's version table, the tick's timer) is B4C_SCATTERED.
// Not a test file itself (no `.test.`), so only the tests that import it run it.

/** The bytes B4c added inside code that was already there, measured when it was built: 330. */
export const B4C_SCATTERED = 500;

/** dev-api's bundle size at step B4b, before B4c: the pin B4c's own test holds the rest to. */
export const B4B_DEV_API = 729_818;

/** The bytes of `src` (dev-api's shipped bundle) that B4c's whole pieces are. */
export function b4cShare(src) {
  const end = (head) => {
    const at = src.indexOf(head);

    return at < 0 ? -1 : src.indexOf('\n}\n', at) + 2;
  };
  const piece = (from, to) => {
    const at = src.indexOf(from);

    if (at < 0 || to < at) {
      throw new Error(`step B4c's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const route = "[ 'GET', /^\\/automations\\/events\\/shadow$/, async (m, url) => shadowAnswer(url), 'p' ], ";

  if (!src.includes(route)) {
    throw new Error('step B4c\'s route is not where it was');
  }

  return piece('const SHADOW_EDIT = ', end('function shadowCompare(')) +
    piece('const SHADOW_TICK_MS = ', end('function shadowAnswer(')) +
    piece("'/automations/events/shadow': {", src.indexOf("'/automations/events/{eventId}': {")) +
    route.length;
}
