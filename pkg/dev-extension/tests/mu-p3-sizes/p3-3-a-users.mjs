// What builder A's N=42 fix (phase3-checks.md: B, bound to Workbench's user ClusterRoles, got 403 from GET /me and
// GET /me/agent) added to the three shipped services, in bytes. Measured (builder A, 2026-12-11) as dev-api's
// generator output before and after: 1,711,380 (after B's Review deepen) to 1,713,087.
// - devApi: caller-class.mjs `user` (userOf and the `workbench` attributes), route-guard.mjs's `p:me` class and its
//   pass, server.mjs personHere, the `workbench` dep, conversationCreate's unowned-workspace check, and ten routes'
//   classes.
// - aggregator, extApi: nothing.
export default { devApi: 1_707, aggregator: 0, extApi: 0 };
