// What builder C's half of P3.6 (the Claude login per person, the seed part) added to the three shipped services, in
// bytes: nothing. Its growth is in the seed, which the page bundle carries (seed.generated.ts, builder D regenerates):
// +5,408 bytes as packed (builder C, wave 2, 2026-12-11): seed/claude-credentials.mjs +4.5 KB (the place from
// GET /me/agent and its cache, the versioned lock and phase 2's daemon replaced, the import guard),
// seed/agent/state-api.mjs +0.7 KB (/healthz's `loginSync`), seed/agent/plan-usage.mjs +0.1 KB (words).
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 0, aggregator: 0, extApi: 0 };
