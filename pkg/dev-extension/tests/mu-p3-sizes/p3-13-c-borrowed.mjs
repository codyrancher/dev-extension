// What R1's last four counters (builder C, wave 4, 2026-12-11; the ones P3.13's R2 waits on) added to the three shipped
// services, in bytes. Measured as gen-dev-api.mjs packs dev-api, with and without the module's import and its lines in
// server.mjs: 1,702,490 to 1,705,194.
// - devApi +2,704: dev-api/agent-borrowed.mjs (loginOldPlace, credentialOldPlace, oldSyncDaemon, paneAddress) inlined,
//   GET /me/agent's count, agentBorrowedTick and its minute, /system/calls' `borrowed` and `borrowedWhere` and their doc.
//   Its payload grows 591,752 to 592,756.
// - aggregator 0, extApi 0.
// The seed, which these records do not count, grows +2,571 as gen-seed.mjs writes each file: state-api.mjs's /healthz
// `panesAddress` +751, rancher-credential.sh reading the place GET /me/agent names (plan 2.7) +959, and
// claude-credentials.mjs' `place` mode +861.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 2_704, aggregator: 0, extApi: 0 };
