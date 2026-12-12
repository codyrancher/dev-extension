// What builder A's Phase 4 Wave 2 + P4.10 (P4.2, P4.4, P4.5 EC2 route, P4.8, P4.10) added to the shipped services, in bytes.
// Measured (builder A, wave 2+3, 2026-12-12) against Wave 1 head 2ae2dfb620:
// - dev-api unpacked: 1,751,194 -> 1,795,973 (+44,779 bytes)
// - dev-api asSent:   609,245 -> 622,529 (+13,284 bytes; under 640,000 soft line)
// Includes:
// - P4.2: dev-api/browser-relay.mjs, server.mjs (/browser/cdp HTTP+WS relay, per-person /github/signin*, /browser/contexts*, DELETE /browser/tabs/:id, HUB_SHARED drop, borrowedBrowserDirect, githubCdp relay URL).
// - P4.4: tool-limits.mjs (per-person limits, toolLimitsFrom, toolSlotCheck, toolStripPassword), server.mjs (GET /tools owner filter + password strip + clusterFull, startTool per-person vs cluster 409 reason).
// - P4.5: server.mjs (GET/PUT /me/ranchers/ec2).
// - P4.8: server.mjs (GET /system/fs, GET /system/fs/file admin-only read-only; releaseRunnerShipped author from lte-live owner).
// - P4.10: dev-api/migrate-p4-browser.mjs (browser-adopt migration, migrateP4Phased, migrateP4BrowserCounts), server.mjs registration.
export default { devApi: 44779, devApiAsSent: 13284, aggregator: 0, extApi: 0 };
