// What builder C's half of P2.2 added to the three shipped services, in bytes: the person record and the private
// namespace. Measured (builder C, wave 1, 2026-12-10) as the bundler ships each module, comments stripped, against
// HEAD ce0d0741f9.
// - devApi 13,402 (about 4,800 as sent, by the plan's 0.36): dev-api/person-namespace.mjs 1,600, in the bundle through
//   server.mjs's existing import (the person's Role and binding, the wider reader Role, creates that tolerate a race);
//   dev-api/person-record.mjs 11,802, new, counted from the build in which builder A's server.mjs imports it.
// - extApi 0: ext-api-install.mjs, which mounts the users folder into ext-api, is page code.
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
export default { devApi: 13_402, aggregator: 0, extApi: 0 };
