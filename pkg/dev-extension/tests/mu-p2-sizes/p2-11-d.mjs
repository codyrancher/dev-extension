// What builder D's half of P2.11 added to the three shipped services, in bytes: personal defaults over cluster
// defaults. Measured (builder D, wave 2, 2026-12-10) as server-bundle.mjs's shippedSource lays the module out once
// inlined: person-defaults.mjs is 3,308 bytes, its imports (comment-style.mjs, launch-options.mjs, person-id.mjs)
// already in dev-api. The readers that go through it and the /me routes are A's (handoffs/p2-11-d.md), in p2-11-a.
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
export default { devApi: 3_308, aggregator: 0, extApi: 0 };
