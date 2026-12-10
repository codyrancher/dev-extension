// What builder A's half of P2.15 added to the three shipped services, in bytes: R2: the fallbacks go. Measured
// (builder A, wave 4, 2026-12-10) as dev-api's shipped source built over HEAD 517c29b033 with only A's files changed,
// each added in turn:
// - devApi -4,243: server.mjs -2,984 (GET /system/secret-owner and its openapi entry, agentStandingOwner, the
//   DEV_SECRET_OWNER reads, the legacy scope's branches in personHere, defaultsWhere, the /me writes, githubStores, the
//   live keeper and the automations; personFinish and personFinished added; GET /me's openapi text for R2, with its
//   409 and 503, +183; /system/health and /live class `a`, 0); dev-api/secret-owner-state.mjs deleted
//   (inside server.mjs's figure); person-scope.mjs -1,182 (the legacy record and the counts that cannot happen);
//   route-guard.mjs -543 (the legacy-owner branch and its counting); caller-class.mjs +120 (`finish` on every caller);
//   system-health.mjs +438 (update.finish over the five migrations and the env line, less conflict and ownerMissing);
//   external-services.mjs -92 (x-dev-secret-owner).
// - aggregator 0, extApi 0.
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
// A's N=21 fix (handoffs/p2-fix-n21-a.md), measured (2026-12-10) as dev-api's shipped source over c28635d59b with only
// server.mjs, system-health.mjs and caller-class.mjs changed: +700. personFinishRegistry and personMigrationsOpen (the
// gate on every migration R2 needs, by systemHealthUnfinished), personFinished and personHere asking it, the registry
// forgotten on a migration call, `finish` on the handler's 409 and the agent with a record. R1's copy of this record
// (+662, its N=21 line) counts the same pieces, so merged into R2 it adds nothing. R1's N=22 line (+431, R1's legacy
// person after an Undo) is code R2 does not have: nothing of it is R2's.
export default { devApi: -3_543, aggregator: 0, extApi: 0 };
