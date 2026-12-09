// What P1.6b added to the three shipped services, in bytes: the GitHub path's proof switch.
// Only P1.6b's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 150 (125 measured): system-health.mjs's `github` on `proofs`, the mode ext-api's switch is in and how many
//   calls came without a proof. The switch itself (DEV_CRED_GITHUB_PROOF, report by default) is ext-api's, builder C's.
// - aggregator 0, extApi 0 here.
export default { devApi: 150, aggregator: 0, extApi: 0 };
