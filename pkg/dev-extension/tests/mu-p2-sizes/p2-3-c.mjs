// What builder C's half of P2.3 added to the three shipped services, in bytes: phase 2's migrations. Measured
// (builder C, wave 2, 2026-12-10) as the bundler ships each module, comments stripped, against HEAD 55bc1ccd97.
// - devApi 21,364 (about 7,900 as sent): dev-api/migrate-p2-person.mjs (person-adopt) and dev-api/migrate-p2-store.mjs
//   (secret-store), new, their imports already in dev-api. The lines that list them in server.mjs's migrationsP2 are
//   builder A's (handoffs/p2-3-c.md).
// - devApi +2,466 for the fixes after the Finish on N=14 (builder C, 2026-12-10, handoffs/p2-fix-n14-c.md), against
//   HEAD 15e3526c3f: migrate-p1.mjs 1,541 (person-docs' `waiting` counted as done, and B's Undo needs: `restorable`,
//   a failed restore kept restorable, applying reports kept cut) and migrate-p2-docs.mjs 925 (`waiting`, the carry).
//   server.mjs's wiring of them is builder A's.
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
export default { devApi: 23_830, aggregator: 0, extApi: 0 };
