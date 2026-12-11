// What builder B's part of P3.5 changed in the three shipped services, in bytes, as the PUT carries ui-aggregator-api.
// - Wave 1 deleted the aggregator's `secretstores` writer: kube-writes.mjs uiAggSecretStore, its table entry, the
//   data-key check and the owner-name import only it used; its discovery entry (documents.mjs); the
//   UI_AGG_SECRET_STORES name (names.mjs); and the `/status` redaction of a `dev-secrets-<owner>` path only it wrote
//   (aggregator.mjs). 95,844 to 92,823, -3,021 (builder B, wave 1, 2026-12-11).
// - Wave 2 added S23's check on uiAggAgentCredential (`user` must be the user the apiserver authenticated) and its
//   doc, `/status`'s `borrowed.aggCredentialWrite`, and two forward entries: `POST /me/agent/(start|restart)` (P3.2's
//   routes) and `PUT /me/agent-credential`. 92,823 to 93,284, +461 (builder B, wave 2, 2026-12-11).
// The kube-writers role's rule (ui-aggregator-install.mjs) is the page's, not the process's.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 0, aggregator: -3021 + 461, extApi: 0 };
