// What builder D's half of P2.15 added to the three shipped services, in bytes: R2: the fallbacks go. Measured
// (builder D, wave 4, 2026-12-10): none of the three. The change is the agent pod's seed (seed.generated.ts, 832,121 to
// 831,974 bytes: seed/agent/person-store.mjs reads no old store), which is no service's source, and a comment in
// agent-mcp.ts, which the page's bundle does not carry.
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
export default { devApi: 0, aggregator: 0, extApi: 0 };
