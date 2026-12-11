// What builder A's P3.2 seed half (the shared CLI, moved from D in wave 4) added to the three shipped services, in
// bytes. Measured (builder A, wave 4, 2026-12-11) as dev-api's shipped source (scripts/server-bundle.mjs shippedSource)
// over one snapshot of the mu-p3 tree, with and without these lines: 1,698,494 to 1,697,773, +721.
// - server.mjs: personPodTools, which runs seed/agent/share-tools.sh in the adopted pod before a person's pod starts or
//   restarts, and its call in personPodApply.
// - person-pod.mjs: TOOLS_SHARED in the person's pod's environment.
// The seed's part (person-boot.sh, share-tools.sh, terminal-tools.sh's TOOLS_SHARED) is not one of the three.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it. Untouched.
// - extApi: external-services-api's shipped server. Untouched.
export default { devApi: 721, aggregator: 0, extApi: 0 };
