// What builder C's half of P3.8 (commands carry the actor, ext-api) added to the three shipped services, in bytes.
// Measured (builder C, wave 2, 2026-12-11) as gen-ext-api.mjs packs external-services-api: 188,092 to 188,901.
// - extApi +809: credential-service.mjs' `mayRun` and actorOf, each route reading the proof's person's store, the actor
//   in whoami and the last answer where it is not the owner (+597); and builder A's `may` in workspace-proof.mjs,
//   which ext-api inlines (+212), counted here since C regenerated ext-api. A's record counts its dev-api side only.
// - devApi 0, aggregator 0.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 0, aggregator: 0, extApi: 809 };
