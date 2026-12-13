// What builder B's Live Hooks Phase 2 (LH2.3 aggregator allowlist) added to the shipped services, in bytes.
// Measured (builder B, 2026-12-13) against lh/phase2 HEAD d905217908:
// - ui-aggregator-api asSent: 94,047 -> 94,178 (+131 bytes; 1,822 bytes under 96,000 budget)
// Includes:
// - LH2.3: ui-aggregator-api/dev-api-writes.mjs allows POST /me/hooks/workspace, PUT|DELETE /me/hooks/:id,
//   and POST /me/hooks/:id/(enable|disable|restore|revert|state|status|storage).
export default { devApi: 0, devApiAsSent: 0, aggregator: 131, extApi: 0 };
