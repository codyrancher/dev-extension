// What P2.10 added to the three shipped services, in bytes: Jira, reviews, Dependabot and credential asks per person.
// Measured (builder A, wave 3, 2026-12-10) as A's growth over 15e3526c3f: server.mjs laid out alone, 7,794, and A's
// modules (caller-class 1,318, route-guard 1,059, review-docs 174), 10,345, less P2.7's 4,778 and P2.8's 3,305: 2,262.
// partsPersonOf, partsPerson, partsRoot and partsRootOfWorkspace (the person's parts of the artifact store, a record
// made or the parts refused after Finish, and a review document in its workspace owner's); review-docs.mjs's rootFor;
// the Jira queue held per person; the asks naming the acting person; `owner` on a change, a run and a look; and the
// registrar row's `owner`, for P2.13's lists.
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
export default { devApi: 2_262, aggregator: 0, extApi: 0 };
