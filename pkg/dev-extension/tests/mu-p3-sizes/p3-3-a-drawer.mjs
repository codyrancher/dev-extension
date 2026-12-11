// What builder A's N=44 and decision 17 work (phase3-checks.md: B+, bound to Workbench's user ClusterRoles, was refused
// route by route) added to the three shipped services, in bytes. Measured (builder A, 2026-12-11) as dev-api's generator
// output from 123abe878f's sources and from the tree after: 1,713,087 to 1,713,977.
// - devApi: the drawer's six routes to `p:me`, GET /me/usage's `cli`, the pass-through's own-pod-or-nothing check
//   (agentsApiOf, agentsApiFor's refusal, serveAgentsApi's answer), and person-pod.mjs's readiness probe and Ready read.
// - aggregator, extApi: nothing.
export default { devApi: 890, aggregator: 0, extApi: 0 };
