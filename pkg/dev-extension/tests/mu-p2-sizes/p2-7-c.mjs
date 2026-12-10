// What builder C's half of P2.7 added to the three shipped services, in bytes: the agent pod is its person's, and the
// guard's phase 2 rule. Measured (builder C, wave 3, 2026-12-10) against HEAD 15e3526c3f.
// - devApi 0, aggregator 0, extApi 0: C's half is seed/shell.sh alone, which travels in the agent pod's seed
//   (seed.generated.ts, page code), 23,719 to 26,321 bytes (+2,602). It changes no hashed file (agent.ts,
//   agentBootVersion), so the agent pod does not roll for it. dev-api's GET /agent-seed/skills is builder A's.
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
export default { devApi: 0, aggregator: 0, extApi: 0 };
