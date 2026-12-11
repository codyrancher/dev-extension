// What P3.1 (the pod's account by name; panes without the address, I8; builder C, wave 4, from D) added to the three
// shipped services, in bytes: none. It is seed only, and the seed travels in the page bundle (seed.generated.ts), which
// these records do not count: +3,940 there, measured as gen-seed.mjs writes each file (JSON.stringify), against the
// plan's +1.6 KB. shell.sh +2,276, session-claude.md's account paragraph +848, the new pod-kubeconfig +724,
// registrar-state.sh +74, rancher-credential.sh +18. agent-mcp.ts's Figma wrapper text +29 in the page's source.
//
// - devApi: dev-api's shipped source (part of AFTER_P5B_SCATTERED).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
export default { devApi: 0, aggregator: 0, extApi: 0 };
