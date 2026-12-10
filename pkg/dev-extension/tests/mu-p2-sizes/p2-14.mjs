// What P2.14 added to the three shipped services, in bytes: the agent pod's seed reads its own person. Measured
// (builder D, wave 2, 2026-12-10): none of the three. The change is the agent pod's seed (seed.generated.ts, 826,036
// to 829,435 bytes: seed/agent/person-store.mjs is 3,289 of them) and agent-mcp.ts in the page's bundle (197 bytes
// smaller), neither of which is a service's source.
// Each step has a record of its own, so writing one never touches another's line; tests/multiuser-p2-share.mjs
// sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
export default { devApi: 0, aggregator: 0, extApi: 0 };
