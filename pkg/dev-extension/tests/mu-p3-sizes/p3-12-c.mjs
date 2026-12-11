// What builder C's half of P3.12 (the `agent-login` migration) added to the three shipped services, in bytes.
// Measured (builder C, wave 3, 2026-12-11) as gen-dev-api.mjs packs dev-api, with and without the module's import and
// its line in server.mjs' migrationsP3 (builder A's wiring, counted here): 1,676,908 to 1,684,507.
// - devApi +7,599: dev-api/migrate-p3-login.mjs (plan, apply, restore, verify, drift, count), inlined. Its payload
//   grows 584,212 to 585,576.
// - aggregator 0, extApi 0.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 7_599, aggregator: 0, extApi: 0 };
