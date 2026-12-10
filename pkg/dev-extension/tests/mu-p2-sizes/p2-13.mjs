// What P2.13 added to the three shipped services, in bytes: the page per person. Part 1's allowlist, 55: four entries
// widened for a person's own copies under /me/ ('PATCH /(prefs/:o|me/secrets)' 13, and '(me/)?' 6 each on
// comment-style and agent-defaults, skills, a skill's reset, and prompts and actions) and the three automation entries
// given an owner ('(:o/)?' 6 each), measured as the PUT carries ui-aggregator-api (builder B, wave 2, 2026-12-10). Part 3
// adds nothing to the services: Finish is the page's, and its routes are A's (P2.3). Part 2 adds nothing either: the
// agent-own states, own-only lists, layout lines and bell items are the page's (builder B, wave 3, 2026-12-10).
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
export default { devApi: 0, aggregator: 55, extApi: 0 };
