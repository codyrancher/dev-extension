// What P1.11 added to the three shipped services, in bytes: no shared service mounting a person's store.
// Only P1.11's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 1,750 (about 1,700 measured): system-health.mjs about 1,350 (`storeMounts`: every dev-system Deployment
//   reading a dev-secrets-* Secret by volume, projected volume, env or envFrom, by name, and its warning); server.mjs
//   about 355 (every dev-system Deployment read once for the services and for this, and the spec's words).
// - aggregator 0, extApi 0.
export default { devApi: 1_750, aggregator: 0, extApi: 0 };
