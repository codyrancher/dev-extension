// What P1.3 added to the three shipped services, in bytes: the page's reads, byte URLs and streams
// through the aggregator.
// Only P1.3's builder edits this file, so steps built at the same time never touch the same line;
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
// P1.3's aggregator half, 1,206 bytes: the GET dispatch in aggregator.mjs's handle, which passes a read through
// and counts it by status (578, most of it the bundler writing each named argument out); streams.mjs's event
// stream reused for any read (327: 381 for the two header lists, the helper and the refusal it may be handed,
// 115 for the dev-api mark on a failure, less 169 for the defaults, the version header no longer written by hand
// and a shorter message); dev-api-writes.mjs's checks split out of the write so a read shares them, a GET no
// longer a 405 (205); UI_AGG_ANSWERED_HEADER (58); the client's 304 (31); and `get` in discovery (7).
//
// Wave 4, from builder D's verification (handoffs/p1-verify-d.md), 208 bytes more: at enforce dev-api's service proxy
// answers 401, so the aggregator is the only road. dev-api-writes.mjs's allowlist gains a migration's plan, apply
// and restore, a conversation's queue taken back, a browser context made, and address-feedback (137); and
// `devapis/openapi/proxy` read as dev-api's /openapi.json (71).
export default { devApi: 0, aggregator: 1414, extApi: 0 };
