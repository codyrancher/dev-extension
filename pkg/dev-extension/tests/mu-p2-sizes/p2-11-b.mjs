// What builder B's half of P2.11 added to the three shipped services, in bytes: personal defaults over cluster
// defaults. dev-api/layout-store.mjs, 3,252: the module as server-bundle ships it (its `export`s and import taken out,
// through terser with shippedSource's options), measured alone by builder B, wave 3, 2026-12-10. It is in the bundle
// once A's server.mjs imports it; its routes and hub topic are A's, in p2-11-a.mjs. The page's side is P2.13's.
// Each builder's half of a shared step has a record of its own, so writing one never touches another's line;
// tests/multiuser-p2-share.mjs sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
export default { devApi: 3252, aggregator: 0, extApi: 0 };
