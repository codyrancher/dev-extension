// What P1.7 added to the three shipped services, in bytes: no credential in AppInstance values.
// Only P1.7's builder edits this file, so steps built at the same time never touch the same line;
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
// P1.7's aggregator part (builder B), 2,407 bytes: kube-writes.mjs's installationvalues write, which checks the
// name and the keys, reads the Installation as the caller for this product's mark and the annotation naming its
// Secret, and writes that Secret whole, owned by it (about 2,100 as the bundler writes it out, less about 300 for
// the replace-or-create it now shares with the agent credential); the four names and the discovery entry (290);
// `adminPassword` as a fifth key (17, the coordinator's decision of 2026-12-09).
//
// P1.7's dev-api part (builder C, 2026-12-09), 16,531 bytes, each module stripped as the bundler ships it and measured
// against HEAD 8bb9954e01: render-core.mjs +1,467 (the values Secret's names and its five keys, reading it, the
// hold-back and the given-values rule); dev-api/render-bundles.mjs +259 for the fingerprint and renderWanted reading the Secret, and
// +2,605 for P1.9a's gate hook (renderPodTemplate, renderRollTemplate, renderRollGate), counted here so P1.9a's file
// stays its builder's; dev-api/migrate-p1-values.mjs 12,200, a new module, in the bundle once the runner's registry
// names it.
//
// P1.7's dev-api wiring (builder A, wave 3, 2026-12-09), 1,350 bytes (about 1,310 measured as server.mjs shipped,
// against the same file before the wiring): the values Secret read in wsRenderBundle with its hold-back noted as
// `waiting` (renderWaiting), the fingerprint's Secret by one metadata GET (renderValuesMeta), the check asking a
// waiting one again, and the registry's appinstance-values entry with its hash.
export default { devApi: 17_881, aggregator: 2407, extApi: 0 };
