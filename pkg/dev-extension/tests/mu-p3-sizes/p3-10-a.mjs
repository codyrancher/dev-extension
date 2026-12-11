// What builder A's P3.10 (the private workspace kind) added to the three shipped services, in bytes. Measured
// (builder A, wave 4, 2026-12-11) as dev-api's shipped source (scripts/server-bundle.mjs shippedSource) over one
// snapshot of the mu-p3 tree, with and without these lines: 1,705,234 to 1,697,339 with P3.2's tools lines also out
// (+721, p3-2-a-tools.mjs), so +7,174. Over the plan's +3 KB: every conversation route takes the third base, and a
// create checks the id it is answered with.
// - dev-api/private-workspaces.mjs (new): the record, the list from the caller's own namespace, the asked name.
// - server.mjs: the hooks workspace made at the person's pod start and before a list or a use (privateHooksEnsure),
//   GET /me/private-workspaces and its doc, POST /conversations with `private` (privateOwn, newConversation's check),
//   and `[ph]-` in the 24 conversation id patterns.
// - workspace-setup.mjs (conversationRequest's `private`), agents-listing.mjs (the `private` kind) and
//   conversation-id.mjs (the `h-` base), which dev-api inlines.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it. Untouched.
// - extApi: external-services-api's shipped server. Untouched.
// N=41 (D's check of 56f1a2e703) took 325 of it back out: dev-api writes the hooks record only, and the pod makes the
// tree (1,705,197 to 1,704,872).
export default { devApi: 6_849, aggregator: 0, extApi: 0 };
