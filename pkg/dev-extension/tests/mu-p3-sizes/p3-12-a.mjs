// What builder A's P3.12 (phase 3's registry, the agent-credential migration and GET /system/agent-pods) added to the
// three shipped services, in bytes. Measured (builder A, wave 3, 2026-12-11) as dev-api's shipped source
// (scripts/server-bundle.mjs shippedSource) over one snapshot of the mu-p3 tree, with and without A's lines, C's
// agent-login (its module, import and entry, p3-12-c.mjs) left out of both: 1,668,367 to 1,681,568, +13,201.
// - dev-api/migrate-p3.mjs: MIGRATE_P3_REGISTRY with its phase tags, migrateP3Phased, and M8's two kinds per person
//   through agentPlaces (migrateP3AgentCounts).
// - dev-api/migrate-p3-credential.mjs: `agent-credential`, its plan, apply, restore, verify, drift and count.
// - migrate-p1.mjs: the two kinds in migrateP1Counts; person-pod.mjs: the version annotation at the Deployment's POST.
// - server.mjs: the registry appended, `phase` in GET /system/migrations, the module wired with its drift line,
//   systemCounts' two kinds, GET /system/agent-pods and its OpenAPI entry, and the version handed to personPodActions.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 13201, aggregator: 0, extApi: 0 };
