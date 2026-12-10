// What P2.6 added to the three shipped services, in bytes: the hub and the lists per person. Measured (builder A,
// wave 2, 2026-12-10) with p2-3-a's 48,707, split by source lines changed: 7,949. HUB_SHARED, hubKey and hubOwnerOf;
// the rows' owners (conversationOwnersOf, the merge that keeps a stamp across a fold, conversationOwnersSet through
// the lease holder); the list, the asks and conversationCreate per person; object-owner.mjs's `conv` and `auto`.
// With them, P2.5's dev-api half (handoffs/p2-5-c.md; p2-5 is ext-api's): each person's GitHub wanted list and
// change stream (githubStores, githubWantedSay, followGithubAll), and external-services.mjs's version 8 and speaks().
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
export default { devApi: 7_949, aggregator: 0, extApi: 0 };
