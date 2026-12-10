// What P2.9 added to the three shipped services, in bytes: automations, the GitHub queue and the Assistant per
// person. 0 until it is measured.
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
//
// C built the module half (handoffs/p2-9-c.md), measured as dev-api's shipped source with and without it over the
// same server.mjs: 1,808. my-work-queue.mjs's myWorkReadsBy, MY_WORK_NO_TOKEN and myWorkQueueTokenless, after
// myWorkReadPath and so outside B4b's piece (462); automation-writes.mjs's place per scope (824, 467 of it inside
// C4b's piece, which it leaves at 6,075 of its 6,500); automation-repo.mjs's automationRepoMirror (513);
// assistant-messages.mjs's `owner` field (9).
//
// A wired server.mjs (handoffs/p2-9-a.md), measured (builder A, wave 3, 2026-12-10) as A's growth over 15e3526c3f laid
// out as P2.10's record says, 16,437, less P2.7's, P2.8's and P2.10's 10,345: 6,092. `auto` as a Proxy over each
// person's automations folder (autoOf, autoPeople, the lease and the stage store's read shared); autoRound and
// autoRecordEach, the tick and the workspace events per person; autoStagesMoved, the stage baseline nobody's; the
// definitions from the acting person's namespace; decision 8's run not run (AUTO_NOT_THEIRS); autoAs and the four
// owner-named routes with their spec; the mirror and the commits the adopted person's; myWorkSides per person; the
// tokenless queue; the tracked issues' `unreadable`; the Assistant's feed and asks in each person's parts, `owner` on
// each message, and the feed's conversations the caller's.
export default { devApi: 7_900, aggregator: 0, extApi: 0 };
