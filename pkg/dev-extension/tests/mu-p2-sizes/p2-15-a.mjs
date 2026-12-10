// What builder A's half of P2.15 added to the three shipped services, in bytes: R2: the fallbacks go. 0 until it is
// measured.
// Each builder's half of a shared step has a record of its own, so writing one never touches another's line;
// tests/multiuser-p2-share.mjs sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// A's N=21 fix in R1 (handoffs/p2-fix-n21-a.md, R1 section), measured (2026-12-10) as dev-api's shipped source over
// 2e623ac72d with only server.mjs and system-health.mjs changed: +662. SYSTEM_HEALTH_FINISH and systemHealthUnfinished
// (health's `update.finish` over Finish's five), personFinishRegistry and personMigrationsOpen, GET /me's `finish` kept
// until each is applied (R4-M3), healthPersons reading the same held list, and migrationAnswered forgetting it. R2's
// own record holds the same pieces in its N=21 line: on a merge into R2, R2's number stands.
export default { devApi: 662, aggregator: 0, extApi: 0 };
