// What P1.6a added to the three shipped services, in bytes: the command proof.
// Only P1.6a's builder edits this file, so steps built at the same time never touch the same line;
// tests/multiuser-p1-share.mjs sums every step's.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// Measured (builder A, wave 2, 2026-12-08) as the shipped source with builder A's files against the same tree with
// them as HEAD (1be4a36203) had them, so the other builders' edits to modules dev-api shares are not counted here.
// Whole modules are stripped as the bundler ships them; server.mjs's growth (23,575 in all) is split between the steps
// by the size of each one's pieces without comments.
//
// - devApi 8,700 (8,595 measured): builder A's wiring of P1.6 and P1.6a alone. In server.mjs 7,706: the proof key made,
//   read each minute and rotated (POST /system/proof-key/rotate), POST /workspaces/{name}/proofs and their spec,
//   setup steps run under a ticket, the person's kept token tried first and a working one kept, the kept token on
//   /rancher-token, the owner on the claim, `kept` for tokenRevoke, dev-proof among the terminal files, the Rancher
//   helper in every tree, and ext-api's proof counts read for the health check and its spec's words; in
//   system-health.mjs 889, `proofs` and its warning. The modules (workspace-proof.mjs, workspace-credential.mjs,
//   workspace-provision.mjs, token-revoke.mjs, migrate-p1-tokens.mjs, person-namespace.mjs, person-id.mjs) are
//   builder C's, in p1-6.mjs.
// - aggregator 0. extApi 0 here: ext-api's half is builder C's.
//
// Wave 4 (builder A, 2026-12-09, from D's verification): devApi 350 (about 335 measured against 1fff686202): a
// dev-terminal map lacking a file of WS_TERMINAL_FILES (dev-proof, for a workspace made before it) is repaired like a
// missing one, so a running pod gets /seed/dev-proof without a restart: workspace-setup.mjs 85, server.mjs about 250
// for the files passed and the log naming what was lacking.
export default { devApi: 9_050, aggregator: 0, extApi: 0 };
