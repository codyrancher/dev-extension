// What builder A's half of P2.2 added to the three shipped services, in bytes: the person record, the private
// namespace and the home. Measured (builder A, wave 2, 2026-12-10) with p2-3-a's 48,707, split by source lines
// changed: 6,483. GET /me (meAnswer, the names, the held nothing-to-adopt, forgotten on a write), GET /me/owner, and
// the health fields (systemHealthPeople, ext-api's read of each store by SubjectAccessReview, drift) with their
// OpenAPI. The records themselves are C's (p2-1-c, p2-2-c) and were measured in wave 1 (p2-4).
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
export default { devApi: 6_483, aggregator: 0, extApi: 0 };
