// What builder A's P3.2 (one agent pod per person) added to the three shipped services, in bytes. Measured (builder A,
// wave 1, 2026-12-11) as dev-api's shipped source (scripts/server-bundle.mjs shippedSource) over 9e48c0c7cf with only
// A's files changed and P3.3's lines in server.mjs taken back out: 1,619,915 to 1,652,260, +32,345.
// - dev-api/person-pod.mjs: the pod's objects (account, Role, binding, login, seed, Service, policy, Deployment), its
//   state and reason, the busy list, the idle and restart rules, the actions sent, the waiting conversations (P3.4
//   records them) and the exec Role and binding P3.8 wires.
// - network-policies.mjs: agents-api's policy per person's namespace, and the probe reading its namespace.
// - server.mjs: GET /me/agent, POST /me/agent/start and /restart and their OpenAPI entries, the trees, the waiting
//   record in `agent-waiting`, the loop that tends every person's pod each minute, and the policies' namespaces. With
//   agent-places.mjs, which person-pod.mjs imports (P3.3's module, counted here).
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 32345, aggregator: 0, extApi: 0 };
