// What builder B's half of P2.15 added to the three shipped services, in bytes: R2: the fallbacks go. Measured
// (builder B, wave 4, 2026-12-10) against HEAD 517c29b033 with only B's files changed. B's half is mostly the page's
// (secret-owner.ts, queue-login.mjs, Setup's queue section, My Work's "Showing" line, the conflict fields and bell item,
// the old-place reads, the env deletion's installer, the chart annotation and the gate's GET /me read); the aggregator
// has no route of its own for /system/secret-owner, so its allowlist is unchanged.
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
export default {
  // layout-store.mjs without R1's legacy record (its cluster place and its `legacy` reads): 3,355 bytes shipped
  // before, 3,194 after, measured with scripts/server-bundle.mjs's shippedSource over the module alone.
  devApi:     -161,
  aggregator: 0,
  extApi:     0,
};
