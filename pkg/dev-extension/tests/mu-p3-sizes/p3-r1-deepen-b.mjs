// What builder B's Review-tab deepening under a setup proof (r1-release-proof.md section 3) added to the three shipped
// services, in bytes. The page's deepening moved into review-deepen.mjs, which dev-api inlines.
// - devApi: server.mjs workspaceReviewDeepen, its POST /workspaces/<name>/review/deepen route and OpenAPI entry, and
//   review-deepen.mjs (the base search and the deepening script).
// - aggregator: `review/deepen` in the forward entry for a workspace's writes (dev-api-writes.mjs).
// - extApi: nothing.
// Measured (builder B, 2026-12-11): dev-api's shipped source 1,708,231 to 1,711,380, and ui-aggregator-api as the PUT
// carries it 91,420 to 91,434 (exact: the aggregator's pins hold it with assert.equal).
export default { devApi: 3_149, aggregator: 14, extApi: 0 };
