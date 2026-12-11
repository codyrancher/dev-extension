// What builder A's N=45 work (phase3-checks.md: a person's pod started from 0 never turned Ready) added to the three
// shipped services, in bytes. Measured (builder A, 2026-12-11) as dev-api's generator output from 68715ffc3c's sources
// and from the tree after: 1,713,977 to 1,715,006.
// - devApi: person-pod.mjs's personPodUp, personPodLook keeping `up` apart from the state's Ready, an unread pod not up
//   (personPodRunningNow's `guess`), personPodKnown's one look before a request reads it, personPodDown, and GET
//   /me/agent asking agents-api of a pod that is up and not answering.
// - aggregator, extApi: nothing.
export default { devApi: 1029, aggregator: 0, extApi: 0 };
