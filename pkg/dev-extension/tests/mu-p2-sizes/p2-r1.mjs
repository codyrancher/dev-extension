// What the R1 fix added to the three shipped services, in bytes: the release Job's proof under `enforce`
// (designs/multi-user/handoffs/r1-release-proof.md). Builder C's alone.
// Each builder's half of a shared step has a record of its own, so writing one never touches another's line;
// tests/multiuser-p2-share.mjs sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Measured (builder C, 2026-12-11) as the shipped sources against HEAD 7fb071c197:
// - devApi 3,330: workspace-proof.mjs's release proof (proofReleaseMint and its check), the helper's text binding its
//   token and sending the proof, the Job's env, releaseRunnerProof, the checkout's retry under the proof, and the
//   checkout's first-clone line.
// - aggregator 0: it carries none of these modules.
// - extApi 2,154: workspace-proof.mjs's release proof, the pod a token is bound to (caller-auth.mjs), and git and
//   whoami taking a release proof from that pod (credential-service.mjs, ext-http.mjs).
export default { devApi: 3_330, aggregator: 0, extApi: 2_154 };
