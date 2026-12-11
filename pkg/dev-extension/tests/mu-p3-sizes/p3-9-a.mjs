// What builder A's P3.9 (the automations act for their own person) added to the three shipped services, in bytes.
// Measured (builder A, wave 3, 2026-12-11) as dev-api's shipped source (scripts/server-bundle.mjs shippedSource) over
// 9e48c0c7cf with only P3.9's lines in server.mjs: 1,619,915 to 1,620,511, +596.
// - server.mjs: each person's resource watches (resourceWatchOf, stopEveryResourceWatch) in place of the adopted
//   person's only, and launchOfAsk taking whose defaults a conversation starts with.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 596, aggregator: 0, extApi: 0 };
