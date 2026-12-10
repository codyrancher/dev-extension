// What builder C's half of P2.1 added to the three shipped services, in bytes: the canonical owner name in
// person-id.mjs and secret-stores.mjs. Measured (builder C, wave 1, 2026-12-10) as the bundler ships each module,
// comments stripped, against HEAD ce0d0741f9.
// - devApi 225: person-id.mjs 209 (personIdCanonical and the two names), secret-stores.mjs 16.
// - extApi 212: ext-api.generated.ts as the PUT carries it, 187,611 to 187,823, from the same two files.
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
export default { devApi: 225, aggregator: 0, extApi: 212 };
