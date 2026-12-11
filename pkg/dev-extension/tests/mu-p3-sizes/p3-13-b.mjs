// What builder B's part of P3.13 (R2) changed in the three shipped services, in bytes, as the PUT carries ui-aggregator-api.
// - Deleted the aggregator's `agentcredentials` writer: kube-writes.mjs uiAggAgentCredential and uiAggAgentCredentialPlace,
//   its table entry, and the `devApi` parameter only it used; its discovery entry (documents.mjs); UI_AGG_AGENT_CREDENTIALS
//   (names.mjs); and `/status`'s `borrowed.aggCredentialWrite` counter (aggregator.mjs). -2,729 bytes.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 0, aggregator: -2729, extApi: 0 };
