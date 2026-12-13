// What builder A's Phase 6 Wave 1 (P6.1 + P6.2 dev-api half) added to the shipped services, in bytes.
// Measured (builder A, wave 1, 2026-12-13) against baseline mu/phase6 HEAD 5d5ecb3270:
// - dev-api unpacked: 1,895,448 -> 1,926,637 (+31,189 bytes)
// - dev-api payload:    644,108 ->   653,476 (+9,368 bytes)
// - dev-api asSent:     648,205 ->   657,573 (+9,368 bytes; 42,427 bytes under 700,000 soft line, 900,000 hard cap)
// Includes:
// - P6.1: dev-api/project-members.mjs (project PRTB membership resolver for workbench-owner/collaborator/viewer and
//   legacy stock roles N2.10, S13 zero access for stock roles, N3.2/N3.3 private/hooks exclusion, 60 s sync loop for
//   dev-agent-exec RoleBindings + collab-exec Deployments, revocation/downgrade/owner-removed loop ending running
//   conversations, marking endedByShare in B's home without deleting transcripts N2.8, audit + bell item) + server.mjs wiring.
// - P6.2: dev-api/collab-exec.mjs (S31 stop creating dev-workspace ClusterRole/edit RoleBinding + stale edit RoleBinding
//   reconciler; S20 per-collaborator <ws>-u-<hash> Deployment with deterministic non-1000 UID 10000..59999, runAsGroup 1000,
//   fsGroup 1000, automountServiceAccountToken: false, ws-tree-<ws> PVC) + POST /workspaces/:w/proofs collaborator execPod/execDeploy.
export default { devApi: 31189, devApiAsSent: 9368, aggregator: 0, extApi: 0 };
