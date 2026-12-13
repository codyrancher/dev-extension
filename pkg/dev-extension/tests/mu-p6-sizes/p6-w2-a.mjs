// What builder A's Phase 6 Wave 2 (P6.3 + P6.4 dev-api half) added to the shipped services, in bytes.
// Measured (builder A, wave 2, 2026-12-13) against mu/phase6 HEAD 217bafb0b0:
// - dev-api unpacked: 1,926,637 -> 1,954,085 (+27,448 bytes)
// - dev-api payload:    653,476 ->   660,764 (+7,288 bytes)
// - dev-api asSent:     657,573 ->   664,866 (+7,293 bytes; 35,134 bytes under 700,000 soft line, 900,000 hard cap)
// Includes:
// - P6.4: dev-api/members.mjs (GET /members with stockMembers N2.10, GET /members/search?q= non-admin fallback filtering
//   system accounts Q2a, POST /members/notify immediate sync + structured audit + share bell, POST /workspaces/:w/seen,
//   GET /members/notifications + POST /members/notifications/read for share-bell.json) + server.mjs & OPENAPI wiring.
// - P6.3: role-aware route-guard.mjs matrix (routeGuardShareAccess: Viewer read-only + 403 on writes/proofs/share/tools
//   under D14a/S32, Collaborator workspace/stage/proofs/tools/share access + 403 on DELETE/role, Owner end-conv only on
//   collaborator conversations, never drawer conversations), GET /workspaces?scope=shared, POST /share (F20.2), per-actor
//   review-docs.mjs isolation (F18.3), actor-scoped browser-relay.mjs CDP routing (F21.1), collaborator stage actions
//   (F18.5), and endedByShare metadata on GET /conversations (N2.8).
export default { devApi: 27448, devApiAsSent: 7293, aggregator: 0, extApi: 0 };
