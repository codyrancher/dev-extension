// What builder A's half of P2.11 added to the three shipped services, in bytes: personal defaults over cluster
// defaults. Measured (builder A, wave 3, 2026-12-10) as A's growth over 15e3526c3f, each file through terser with
// server-bundle's options (server.mjs 30,267, caller-class 1,318, route-guard 1,059, review-docs 174, prefs-writes 575,
// seed-rollout 576: 33,969), less P2.7's, P2.8's, P2.10's and P2.9's 16,437: 17,532.
// - P2.11 itself, 16,923: every reader of a default the acting person's (defaultsOf, defaultsPerson, the workspace's
//   owner for templatePrompt and the seed); the seed, its version and GET /skills per person, the version kept a ready
//   stamp's; seedRollouts, a rollout per owner; the /me writes (comment style, agent defaults, actions, a prompt, a
//   skill's file, its reset) to dev-u-<id>/defaults and /skills (defaultsOwnWrite, defaultsWhere, promptMine,
//   skillMine); PATCH /me/secrets; the layout routes over B's layout-store and their hub topic; a text route's body
//   (routeText, readBody's `{ text }`); prefs-writes.mjs's place, the person's own once prefs is moved.
// - C's N=14 Finish fixes wired (handoffs/p2-fix-n14-c.md items 2 and 3), 609, measured as server.mjs with and
//   without them: person-docs' `recorded`, migrateP2DocsCarry in personMade, personMovedSet's wording, and ended
//   conversation rows kept in the owners kind and conversationOwnersMerge.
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
export default { devApi: 17_532, aggregator: 0, extApi: 0 };
