// What P2.8 added to the three shipped services, in bytes: notes per person. Measured (builder A, wave 3, 2026-12-10)
// as the bundle's growth over 15e3526c3f, 13,712, less P2.7's 8,086 (with person-defaults.mjs) and C's wave 3 module
// edits laid out (2,321): 3,305. The notes folder per person (strataDbAt, strataPlaceOf); the backup per person, run
// as them, its backup.json written whole; personHere and personMade, the record made on an administrator's first
// person route after Finish, and personUnsaved's 409 before it.
// Each step has a record of its own, so writing one never touches another's line; tests/multiuser-p2-share.mjs
// sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
export default { devApi: 3_305, aggregator: 0, extApi: 0 };
