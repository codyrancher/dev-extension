// What P1.2 added to the three shipped services, in bytes: the migration runner and the counts.
// Only P1.2's builder edits this file, so steps built at the same time never touch the same line;
// tests/multiuser-p1-share.mjs sums every step's.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// Measured (builder A, wave 2, 2026-12-08) as the shipped source with builder A's files against the same tree with
// them as HEAD (1be4a36203) had them, so the other builders' edits to modules dev-api shares are not counted here.
// Whole modules are stripped as the bundler ships them; server.mjs's growth (23,575 in all) is split between the steps
// by the size of each one's pieces without comments.
//
// - devApi 22,700 (22,624 measured, held a little above): dev-api/migrate-p1.mjs 9,718 (the registry, the plan's hash,
//   the reports kept three to a migration, apply and restore in the background, the M8 counts); in server.mjs
//   8,680: the seven /system/migrations and /system/counts routes and their spec, the runner over the
//   dev-migrations ConfigMap, the token migrations' dependencies and the count of every M8 source; and
//   dev-api/migrate-p1-previews.mjs 4,226, builder B's module (P1.3), in the bundle since the registry names it.
//   C's two token migrations are in p1-6.mjs.
// - aggregator 0, extApi 0: nothing P1.2 changes is in either.
export default { devApi: 22_700, aggregator: 0, extApi: 0 };
