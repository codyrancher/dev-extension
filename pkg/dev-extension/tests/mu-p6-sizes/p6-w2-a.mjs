// What builder A's Phase 6 Wave 2 (P6.3 + P6.4 dev-api half + N=59 Blockers 3/4) added to the shipped services, in bytes.
// Measured (builder A, wave 2, 2026-12-13) against mu/phase6 HEAD 217bafb0b0:
// - dev-api unpacked: 1,926,637 -> 1,956,220 (+29,583 bytes)
// - dev-api payload:    653,476 ->   663,280 (+9,804 bytes)
// - dev-api asSent:     657,573 ->   667,382 (+9,809 bytes; 32,618 bytes under 700,000 soft line, 900,000 hard cap)
// Includes:
// - P6.4: dev-api/members.mjs (GET /members with stockMembers N2.10, GET /members/search?q= non-admin fallback filtering
//   system accounts Q2a, POST /members/notify immediate sync + structured audit + share bell, POST /workspaces/:w/seen,
//   GET /members/notifications + POST /members/notifications/read for share-bell.json) + server.mjs & OPENAPI wiring.
// - P6.3: role-aware route-guard.mjs matrix (routeGuardShareAccess: Viewer read-only + 403 on writes/proofs/share/tools
//   under D14a/S32, Collaborator workspace/stage/proofs/tools/share access + 403 on DELETE/role, Owner end-conv only on
//   collaborator conversations, never drawer conversations), GET /workspaces?scope=shared, POST /share (F20.2), per-actor
//   review-docs.mjs isolation (F18.3), actor-scoped browser-relay.mjs CDP routing (F21.1), collaborator stage actions
//   (F18.5), and endedByShare metadata on GET /conversations (N2.8).
// - N=59 Blockers 3 & 4: accessPeopleFilterRegistrar + registrarAnswerFor include shared collaborator/viewer workspaces
//   with shareRole/ownerDisplayName/ownerRemoved while excluding unowned/private/unshared; POST /workspaces/:w/proofs
//   resolves caller.userId || caller.username and returns execPod/execDeploy/actorUid/umask/actor/gitName/gitEmail.
export default { devApi: 29583, devApiAsSent: 9809, aggregator: 0, extApi: 0 };
