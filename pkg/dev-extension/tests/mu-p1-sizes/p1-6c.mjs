// What P1.6c added to the three shipped services, in bytes: the workspace proof on dev-api's person routes.
// Only P1.6c's builder edits this file, so steps built at the same time never touch the same line;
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
// Measured (builder A, wave 3, 2026-12-08) as the shipped source with builder A's files against the same tree with
// them as HEAD (8bb9954e01) had them, so the other builders' edits to modules dev-api shares are not counted here.
// Whole modules are stripped as the bundler ships them; server.mjs's growth (9,436 in all) is split between the steps
// by the size of each one's pieces without comments.
//
// - devApi 1,900 (1,865 measured): caller-class.mjs 1,115 (a workspace caller proven by its dev-proof session acts
//   as its owner; a refused proof is counted and said); route-guard.mjs 560 ('proof refused' beside 'no proof', the
//   proven and refused counts on workspaceCompat); server.mjs about 190 (proofVerify with the proof keys, the header
//   read on every request).
// - aggregator 0, extApi 0.
export default { devApi: 1_900, aggregator: 0, extApi: 0 };
