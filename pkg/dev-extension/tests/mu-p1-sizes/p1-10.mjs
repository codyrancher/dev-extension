// What P1.10 added to the three shipped services, in bytes: ClusterIP tools and NetworkPolicies.
// Only P1.10's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 20,100 (20,047 measured): dev-api/network-policy-loop.mjs 9,032 (the loop on the holder, the probes before
//   and after each write, the rollback and its block, off, the apiserver's address learned); dev-api/network-
//   policies.mjs 7,140, builder D's module, in the bundle since the loop builds from it; server.mjs 2,875 (the loop's
//   inputs and timers, GET /system/network-source and its spec, tool Services forced to ClusterIP, toolState without
//   its node ports, `network` on the health check); system-health.mjs about 1,000 (`network` and its warning).
// - aggregator 0, extApi 0.
// - devApi +550 (529 measured, 2026-12-09): system-health.mjs warns when the NetworkPolicy self-check refuses a
//   tick (network.failed), naming the tools.
export default { devApi: 20_650, aggregator: 0, extApi: 0 };
