// What P1.12b added to the three shipped services, in bytes: the workspace image published by the release runner.
// Only P1.12b's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 13,400 (13,346 measured): release-runner.mjs 7,086 (the image Job in dev-system and its script: the hash,
//   the packages token from its Secret alone, a push only for a new hash, the image named by digest; the release
//   Job's line in workspace-image.mjs); server.mjs about 6,260 (the image Job made from the sha's own two files for a
//   sha on main when the token's Secret is there, followed before the release Job, which is then made with the image).
//   The pages' reading of the released image (lte.ts, apps.ts) is builder D's and in no shipped service.
// - aggregator 0, extApi 0.
//
// N5.1's health line (builder A, 2026-12-09, from the pm's verification): devApi 1,750 (1,716 measured against
// 4bad056ea3): system-health.mjs 1,292 (the workspaces whose Installation names an image other than the workspace
// App's, and their attention); server.mjs 424 (the App and the Installations read for it, and its words in the spec).
// The phase 1 design review's rollback floor (builders A and B, 2026-12-09): devApi +950 (902 measured):
// release-floor.mjs 823, inlined into dev-api through release-verify.mjs, and release-verify.mjs 79.
export default { devApi: 16_100, aggregator: 0, extApi: 0 };
