// What P1.6 added to the three shipped services, in bytes: no credential at rest in a tree.
// Only P1.6's builder edits this file, so steps built at the same time never touch the same line;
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
// P1.6's numbers (builder C, 2026-12-08), each module stripped as the bundler ships it, measured against HEAD:
// - devApi 33,478:
//   - in the bundle now, through server.mjs's existing imports (5,200): workspace-provision.mjs 1,680 (the Rancher
//     helper's name, the token scripts asking it, rancherEnvLine, rancherKubeconfig, environmentScript's
//     rancherHelper), workspace-credential.mjs 3,062 (the helper's rancher-env and rancher-exec, its ten-minute hold,
//     the Rancher helper laid out), dev-api/token-revoke.mjs 458 (a person's kept token never revoked);
//   - new modules, in the bundle once builder A wires them into server.mjs (28,278): dev-api/migrate-p1-tokens.mjs
//     19,805, dev-api/person-namespace.mjs 7,567, person-id.mjs 906. Recorded now so the wiring needs no edit here;
//     server.mjs's own wiring lines are not in it.
// - aggregator 0: nothing P1.6 changes is in ui-aggregator-api.
// - extApi 3,839: ext-api/credential-service.mjs 1,340 (the /credentials/rancher answer and the proof stub that
//   refuses it), ext-api/server.mjs 870 (the owner's id and the one Secret read by name), ext-api/ext-openapi.mjs 508,
//   ext-api/ext-http.mjs 215 (the route), person-id.mjs 906.
//
// Wave 2 (builder C, 2026-12-08): P1.6a's and P1.6b's modules, measured the same way against the wave 1 commit
// (1be4a36203). server.mjs's wiring of them is builder A's, in p1-6a.mjs.
// - devApi +10,856 (44,334 in all):
//   - workspace-proof.mjs 8,209, new: in the bundle through workspace-credential.mjs's import, and A's;
//   - workspace-credential.mjs +834 (the helpers ask the command's broker; the /dev/shm hold and rancher-env gone;
//     credentialProofScript), workspace-provision.mjs +310 (no token line, the token to curl on stdin, `token`);
//   - dev-api/migrate-p1-tokens.mjs +1,503 (the dev-shell and broker precondition, the check under the proof).
// - extApi +13,016 (16,855 in all), ext-api.generated.ts's server against the wave 1 commit's: workspace-proof.mjs
//   about 8,200; credential-service.mjs about 3,000, of which about 2,400 is P1.6b's (the mode, the proofless asks
//   counted by workspace and route, the downstream exemption, whoami's `proof`); ext-openapi.mjs 639, server.mjs 594
//   (the mounted key read every 30 s, the mode), ext-http.mjs 276 (the redeem route).
//
// S20 follow-up (builder C, 2026-12-08): workspace-credential.mjs +100 (devApi 44,434): the helpers' second line, which
// hands a command with a proof to the broker's python client, in place of node's own broker client; the gh wrapper's
// execute-only preference and its hand-off to the broker. seed/dev-proof is in none of the three services.
// Wave 3 (builder C, 2026-12-09), against HEAD 8bb9954e01: a reused ticket's refusal says that dev-api still takes
// the session until the proof key turns. workspace-proof.mjs +160, in both services (devApi 44,594); ext-api's
// credential-service.mjs +204, CRED_REUSE_DEV_API and lastReuse's `devApi` (extApi 17,219). P1.6c's proxy is in
// seed/dev-proof, in none of the three.
// R3's flip (builder C, 2026-12-09), against 4bad056ea3: ext-api's mode from credGithubProofMode, an explicit setting
// over the release's. credential-service.mjs +187, ext-api/server.mjs -82 (extApi 17,324).
export default { devApi: 44_594, aggregator: 0, extApi: 17_324 };
