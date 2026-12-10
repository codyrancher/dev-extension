// What builder D's half of P2.3 added to the three shipped services, in bytes: phase 2's migrations. Measured (builder
// D, wave 2, 2026-12-10) as server-bundle.mjs's shippedSource lays the module out once inlined: migrate-p2-automations.mjs
// is 14,009 bytes with its imports (person-id.mjs, person-record.mjs, migrate-p1.mjs, migrate-p2.mjs) already in
// dev-api. The line that hands it its deps in server.mjs is A's (handoffs/p2-3-d.md) and is counted in p2-3-a.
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
export default { devApi: 14_009, aggregator: 0, extApi: 0 };
