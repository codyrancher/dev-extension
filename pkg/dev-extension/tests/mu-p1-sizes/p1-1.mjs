// What P1.1 added to the three shipped services, in bytes: caller classes, route classes and the guard in report mode.
// Only P1.1's builder edits this file, so steps built at the same time never touch the same line;
// tests/multiuser-p1-share.mjs sums every step's.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// Measured as the shipped source with P1.1's files against the same tree with them as HEAD had them, so the other
// builders' edits to modules dev-api and ext-api share are not counted here.
//
// - devApi 25,000 (24,935 measured, held a little above): caller-class.mjs about 7.5 KB, route-guard.mjs about 7.5 KB,
//   object-owner.mjs about 1.5 KB; in server.mjs the class on each of 222 routes (about 1.1 KB), handlerRoutes
//   (about 1.4 KB), the classifier and guard built before `routes`, the guard's step in the handler, on a socket
//   and in `joinGuarded`, callerOf on the shared placement, `guard` on /system/calls and its spec words, `callers`
//   on the health check; system-health.mjs's `callers`; dev-settings.mjs's `devApiCallerProof`.
// - aggregator 0: P1.1 does not touch it.
// - extApi 372: dev-settings.mjs's `devApiCallerProof` (its key, its words and its reader), which ext-api bundles.
export default { devApi: 25_000, aggregator: 0, extApi: 372 };
