// What builder A's P3.3 (who a pod is for, and the one place rule) added to the three shipped services, in bytes.
// Measured (builder A, wave 1, 2026-12-11) as each service's shipped source over 9e48c0c7cf with only A's files changed,
// against the same with P3.2's alone (p3-2-a.mjs): dev-api 1,652,260 to 1,654,777, +2,517.
// - caller-class.mjs: a person's own pod placed by its namespace, kind label and ReplicaSet, and a record for anyone
//   else refused; person-scope.mjs: `agent(userId)`; workspace-setup.mjs: a workspace `u-…` refused.
// - server.mjs: GET /me's `adopted` and everyone's own `agentPod`, the agent's seed and caller class by the pod's
//   person, the downstream 409 with `reason`, and a 409's `reason` in its body.
// - workspace-proof.mjs: `may` on proofVerify, proofSessionCheck and proofRedeem, asked for by C for P3.4 and P3.8.
//   dev-api's share is in the +2,517; ext-api's shipped server grew 188,092 to 188,304, +212.
//   That +212 is counted in C's P3.8 record (p3-8-c.mjs), which regenerated ext-api with it, so it is 0 here.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 2517, aggregator: 0, extApi: 0 };
