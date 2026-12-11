// What builder A's half of P3.4 (conversations per pod: `S:`, the per-pod listing and the start hooks) added to the
// three shipped services, in bytes. Measured (builder A, wave 3, 2026-12-11) as dev-api's shipped source
// (scripts/server-bundle.mjs shippedSource) over one snapshot of the mu-p3 tree, with and without A's P3.4 lines:
// 1,683,295 to 1,694,595, +11,300. C's half (agents-api.mjs and agents-listing.mjs) is p3-4-c.mjs.
// - server.mjs: each route to the caller's own pod (agentsApiHere, agentsApiOf, agentsApiFor, the terminal and chat
//   sockets, and the streams counted for the idle stop); each person's pod's list read and held (personPodListings,
//   agentsHeldPods, listingPods, listingUnheard) and folded with the adopted pod's under agentsListingKey, with an
//   unheard pod's rows kept and a stopped one's resting; the hook files and transcripts read under that pod's root
//   (agentRootOf); a conversation's row, events, refresh, ring and fork per pod; the guard's row by caller; the busy
//   list from the held turns (personPodConversations); the waiting conversations made, listed, started after the
//   restart and dropped when the tab closes; automations run in their owner's pod, started first (autoPodFor); and
//   housekeeping's verbs in every running pod (agentPodsRunning).
// - route-guard.mjs and object-owner.mjs: the caller handed to a row's lookup.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 11_300, aggregator: 0, extApi: 0 };
