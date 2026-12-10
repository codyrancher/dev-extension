// What builder A's half of P2.1 added to the three shipped services, in bytes: one owner name everywhere.
// callerClassNames puts the canonical `local---<id>` first (I2), and its comment says why: 133, measured as
// dev-api.generated.ts unpacks against HEAD ce0d0741f9 (builder A, wave 1, 2026-12-10).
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
export default { devApi: 133, aggregator: 0, extApi: 0 };
