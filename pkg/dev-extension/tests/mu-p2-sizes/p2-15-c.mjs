// What builder C's half of P2.15 added to the three shipped services, in bytes: R2: the fallbacks go. Measured
// (builder C, wave 4, 2026-12-10) against HEAD 517c29b033 with only C's files changed.
// - extApi -4,181: ext-api's R1 fallbacks gone (person-store.mjs' LIST of dev-system's stores, the standing person
//   from DEV_SECRET_OWNER and `x-dev-secret-owner` with today's folder for them, the change stream naming nobody, the
//   `name:` keys and the counting; server.mjs' held LIST; ext-http.mjs' header read), and secret-stores.mjs' only-store
//   and standing-owner branches.
// - devApi -1,112: secret-stores.mjs' same two branches and the 409 text, inlined into dev-api (-724); and the dead
//   `secretOwner` deps of migrate-p2-person.mjs and migrate-p2-store.mjs, which R2's dev-api no longer passes (-388).
// - aggregator 0.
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
export default { devApi: -1_112, aggregator: 0, extApi: -4_181 };
