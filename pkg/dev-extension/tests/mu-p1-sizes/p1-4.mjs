// What P1.4 added to the three shipped services, in bytes: the guard enforcing.
// Only P1.4's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 1,400 (1,358 measured): route-guard.mjs 950 (the mode unset enforcing by default where the aggregator is,
//   asked in the background and held a minute, ROUTE_GUARD_ENFORCE_BY_DEFAULT, and `warn` on its recent counts);
//   system-health.mjs 261 (the warning and its attention); server.mjs 147 (`local`, the aggregator's group asked).
// - aggregator 0, extApi 0.
//
// The flip (builder A, 2026-12-09; the default R3 ships, phase1-plan-rev1.md Edit 3): both unset modes enforce where
// the aggregator is. devApi 550 (510 measured against 4bad056ea3): route-guard.mjs 366
// (ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT, the workspace mode's default asked where the aggregator is, both
// constants on); dev-settings.mjs 144 (the two settings say what unset means now). extApi 200 (144 measured):
// external-services-api ships dev-settings.mjs too.
export default { devApi: 1_950, aggregator: 0, extApi: 200 };
