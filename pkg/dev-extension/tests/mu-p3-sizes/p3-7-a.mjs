// What builder A's P3.7 (each person's plan usage, from their own pod) added to the three shipped services, in bytes.
// Measured (builder A, wave 3, 2026-12-11) as dev-api's shipped source (scripts/server-bundle.mjs shippedSource) over
// 9e48c0c7cf with only P3.7's lines in server.mjs and system-health.mjs: 1,619,915 to 1,623,033, +3,118.
// - server.mjs: GET /me/usage and its OpenAPI entry; the reading by person (planUsageFor), kept in `dev-u-<id>/plan-usage`
//   (planUsageLoad, planUsageSave) and read in the person's own pod, never a stopped one; GET /system/usage the
//   caller's own; GET /system/health's `cli` the caller's, and `/system/health` per person on the hub.
// - system-health.mjs: systemHealthForCaller.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 3118, aggregator: 0, extApi: 0 };
