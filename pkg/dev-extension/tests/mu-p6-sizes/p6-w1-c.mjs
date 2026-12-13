// What Builder C's Phase 6 Wave 0+1 (P6.0 A0 handoff + P6.2 ext-api F19.1) added to the shipped services, in bytes.
// Measured (Builder C, wave 0+1, 2026-12-13) against baseline 5d5ecb3270:
// - ext-api raw:    190,865 -> 195,593 (+4,728 bytes)
// - ext-api asSent: 197,279 -> 202,158 (+4,879 bytes; 147,842 bytes under 350,000 budget)
// Includes:
// - P6.0: handoffs/ai-skills-priv-p6.md (A0 layout.mjs patch: DEV_EXEC_POD, umask 002, actor git identity).
// - P6.2: ext-api/credential-service.mjs (credRoleAllowed, async assertMayRun, memberRole F19.1 enforcement,
//         never falling back to owner on non-owner proof refusal) + ext-api/server.mjs (K8s PRTB memberRoleOf).
export default {
  devApi: 0, aggregator: 0, extApi: 4728, extApiAsSent: 4879, seed: 0,
};
