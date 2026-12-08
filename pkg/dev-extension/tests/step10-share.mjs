// How much of dev-api's shipped bundle step 10 of the data-model refactor (one Kubernetes informer)
// added, by the pieces it added whole:
//
//   - dev-api/informer.mjs as the bundle inlines it: the list+watch, its diff, its backoff and
//     `informerSoon`;
//   - in server.mjs: the informer's instance and `kubeList`, `registrarDownstream` and
//     `downstreamState`, the event wiring (`registrarSoon` to `watchKubernetes`), the two routes
//     (`GET /automations/defs`, `GET /registrar/downstream`), their spec entries and the topic's line
//     in WATCHABLE.
//
// The earlier steps' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); step 10
// measures its own out as C3 to step 9 did, so those pins keep saying what they were written to say.
// What step 10 changed inside code that was already there is STEP10_SCATTERED: the readers taking the
// informer's copy before their LIST, the Bundle LIST made only for a delete in flight, `podTool`'s
// `fresh`, the listing's lease gate and its document held, the lease's hand-over, the informer's line
// on /system/calls - less what it took out there, the stage store's watch. What it took out of C4a's
// pieces (the stage store's route, its spec and its half of caller-writes.mjs) is C4a's to measure
// (tests/c4-share.mjs) and is not counted here. Not a test file itself.

/**
 * The bytes step 10 added inside code that was already there, less what it took away there, leaving
 * out what it took from C4a's pieces: -320 when it was built (the readers' copies, the listing's gate
 * and the rest in; the stage store's watch, about 2,500, out), held a little above that as the steps
 * before it held theirs.
 */
export const STEP10_SCATTERED = -100;

/** dev-api's bundle size at step 9, before step 10: the pin step 10's own test holds the rest to. */
export const STEP9_DEV_API = 791_996;

/** The bytes of `src` (dev-api's shipped bundle) that step 10's whole pieces are. */
export function step10Share(src) {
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
      throw new Error(`step 10's piece from ${ from } is not where it was`);
    }

    return to - at;
  };
  const defsRoute = "[ 'GET', /^\\/automations\\/defs$/";
  const downstreamRoute = "[ 'GET', /^\\/registrar\\/downstream$/";
  const topic = '[ /^\\/automations\\/defs$/, ';

  return piece('const INFORMER_STALE_MS = ', end('function informerSoon(')) +
    piece('const kube = informerFor({', end('function kubeList(')) +
    piece('function registrarDownstream(', end('async function downstreamState(')) +
    piece('const registrarSoon = informerSoon(', end('function watchKubernetes(')) +
    piece(defsRoute, after(defsRoute, "}), 'p' ], ")) +
    piece(downstreamRoute, after(downstreamRoute, "registrarDownstream(), 'p' ], ")) +
    piece("'/registrar/downstream': {", before("'/registrar/downstream': {", "'/workspaces': {")) +
    piece("'/automations/defs': {", before("'/automations/defs': {", "'/automations/status': {")) +
    piece(topic, after(topic, ' ], '));
}
