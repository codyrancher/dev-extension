// What P1.9a added to the three shipped services, in bytes: the groundwork for per-tree mounts.
// Only P1.9a's builder edits this file, so steps built at the same time never touch the same line;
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
// - devApi 13,500 (13,471 measured): dev-api/tree-links.mjs 7,576 (the shared directories, the links from an owner's
//   template and back, the roll gate); in server.mjs 5,865: the two node-modules routes and their spec, the links run
//   as the trees' user, whether an image is on a node (pre-pulled by a Job when not, or when the node cannot be read), the gate's idle and dev-shell
//   checks, `.shared` made at start, and `rolls` on the health check; system-health.mjs 30 (`rolls`).
// - aggregator 0, extApi 0.
//
// Wave 3 (2026-12-09), the gate in the renderer: devApi 700 (about 665 measured): wsRenderBundle reads every
// namespace's Bundle and asks renderRollGate for each one that would change before it writes any. The gate's hook in
// render-bundles.mjs is builder C's, in p1-7.mjs.
//
// Wave 4 (builder A, 2026-12-09): S7's relink, the `tree-relink` migration: devApi 8,450 (about 8,400 measured against
// 1fff686202): tree-links.mjs 7,907 (the scan for files linked from outside a tree, plan, apply with its copy, check and
// swap, restore); migrate-p1.mjs 44 for its registry line; server.mjs about 450 for its entry and the owner, standing
// and idle checks it shares with the links and the roll gate.
//
// Wave 4, second pass (builder A, 2026-12-09, from D's p1-verify-d2): the relink plans by whose each node_modules is
// rather than by the standing person, counts only inodes another person's node_modules holds, covers the per-owner
// templates, and names each kept copy by the time of its apply: devApi 5,050 (5,031 measured against aaffedb884):
// tree-links.mjs 4,964 (the survey of trees and templates, whose each is, the asynchronous scan, the kept copy's name
// and restore's way back to a template, template() copying a tree linked from outside); migrate-p1.mjs 102 (restore is
// handed the result apply kept); server.mjs -35 (the standing person no longer handed to the relink).
export default { devApi: 27_700, aggregator: 0, extApi: 0 };
