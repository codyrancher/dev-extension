// What builder A's Live Hooks Phase 3 (LH3.0) added to the shipped services, in bytes.
// Measured (builder A, 2026-12-13) against baseline lh/phase3 HEAD 8e1b2f6741:
// - dev-api unpacked: 2,008,232 -> 2,019,379 (+11,147 bytes)
// - dev-api payload:    679,516 ->   682,892 (+3,376 bytes)
// - dev-api asSent:     683,613 ->   686,989 (+3,376 bytes; 73,011 bytes under 760,000 soft line, 900,000 hard cap)
// Includes:
// - LH3.0: `nav` YAML list-form parser & validator in `dev-api/hooks-validate.mjs` (bar/menu entries, KEPT_MENU_IDS
//   hidden guard) and `savedBy` (`editor | agent | cli | restore`) metadata on versions in `dev-api/hooks-store.mjs`.
export default { devApi: 11147, devApiAsSent: 3376, aggregator: 0, extApi: 0 };
