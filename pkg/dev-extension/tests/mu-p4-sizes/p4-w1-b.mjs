// What builder B's Phase 4 Wave 1 (P4.5 aggregator creatorId check + P4.7 PATCH /settings allowlist) added to
// the three shipped services, in bytes. Measured (builder B, wave 1, 2026-12-12) as ui-aggregator-api as the
// PUT carries it (JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length): 91,657 -> 92,055 (+398).
// - devApi: untouched by builder B.
// - aggregator: kube-writes.mjs (uiAggPropagate GET + field.cattle.io/creatorId ownership check) + dev-api-writes.mjs
//   (PATCH /settings in UI_AGG_DEV_API_WRITES). Exact.
// - extApi: untouched.
export default { devApi: 0, aggregator: 398, extApi: 0 };
