// What P1.12a added to the three shipped services, in bytes: the workspace image's description and build script.
// Neither is bundled into a shipped service (workspace-image.mjs is read by the page and the release runner's wiring,
// which is P1.12b's), so all three are 0.
// Only P1.12a's builder edits this file, so steps built at the same time never touch the same line;
// tests/multiuser-p1-share.mjs sums every step's.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
export default { devApi: 0, aggregator: 0, extApi: 0 };
