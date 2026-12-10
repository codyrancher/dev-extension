// What P2.4 added to the three shipped services, in bytes: the acting person. Measured (builder A, wave 1, 2026-12-10)
// as dev-api.generated.ts unpacks, against HEAD ce0d0741f9: the bundle grew 27,306, of which C's records are 13,627
// (p2-1-c, p2-2-c) and A's P2.1 133 (p2-1-a), so 13,546 here: person-scope.mjs (about 7,250: the people, the legacy
// record, the counts, the loops' context) and the wiring (about 6,200): the records' and namespaces' informers and
// reader, githubOwner's precedence, the per-person store read, `service` calls, the workspace and live-build owners,
// `/live`'s `waiting` and its two lines, `borrowed` on /system/calls and its OpenAPI words, the client's refusal.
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
export default { devApi: 13_546, aggregator: 0, extApi: 0 };
