// What builder A's part of P3.5 (phase3-checks.md N=41: an agent credential is only ever its own person's) added to
// the three shipped services, in bytes. Measured (builder A, 2026-12-11) as each generator's output before and after.
// - devApi: server.mjs personAgentCredentialPut, its PUT /me/agent-credential route and its OpenAPI entry
//   (1,704,872 to 1,708,231).
// - aggregator: kube-writes.mjs uiAggAgentCredentialPlace and the refusal in uiAggAgentCredential (dev-agents/
//   agent-credential is written only for the adopted person while dev-api places their credential there), and
//   `devApi` handed to the writers (aggregator.mjs, uiAggKubeWrite). Exact: the aggregator's pins hold it with
//   assert.equal.
// - extApi: nothing.
export default { devApi: 3_359, aggregator: 1_082, extApi: 0 };
