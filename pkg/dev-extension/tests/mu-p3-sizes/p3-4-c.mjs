// What builder C's half of P3.4 (conversations per pod) added to the three shipped services, in bytes. Measured
// (builder C, wave 2, 2026-12-11) as gen-dev-api.mjs packs dev-api, with and without C's two modules, in a tree
// holding wave 1 and builder A's uncommitted server.mjs.
// - devApi +3,202 (+1,088 in the payload as sent): agents-api.mjs' agentsApiUrlOf, agentsApiPods and the supervisor's
//   `running` (a stopped pod is never exec'd or asked); agents-listing.mjs' agentsListingKey, agentsListingMerge,
//   agentsListingTurns and the row's `owner`. Both modules are inlined whole, so this counts before server.mjs uses them.
// - aggregator 0, extApi 0.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 3_202, aggregator: 0, extApi: 0 };
