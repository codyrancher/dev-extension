// What P2.5 added to the three shipped services, in bytes: external-services-api reads one named person. Measured
// (builder C, wave 2, 2026-12-10) as ext-api.generated.ts ships it, against HEAD 55bc1ccd97.
// - extApi 10,375: ext-api/person-store.mjs, new (whose store, which folder, the call log by person, one GitHub store
//   per person and the routes' service over them), and server.mjs wiring it in place of the one store; less the
//   standing-owner rule taken out of github-service.mjs, atlassian.mjs and credential-service.mjs, and ext-http.mjs's
//   refusal of a call that names nobody.
// - devApi 0: version 8 in dev-api/external-services.mjs is builder A's two lines (handoffs/p2-5-c.md).
// - aggregator 0.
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
export default { devApi: 0, aggregator: 0, extApi: 10_375 };
