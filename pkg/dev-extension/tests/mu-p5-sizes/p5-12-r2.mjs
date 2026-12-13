// Multi-user phase 5 R2 (P5.12): remove legacy hostPath workspace fallback in lte.ts and pre-Finish PVC gate in server.mjs.
// Measured against 0.3.921 (6585459868):
// - dev-api unpacked: 1,895,490 -> 1,895,448 (-42 bytes)
// - dev-api asSent:     644,132 ->   644,108 (-24 bytes)
// Includes:
// - lte.ts: treeVolumes & treeStoreVolume default to pvc: true; lteWorkspaceApp removes pvc: false fallback (always PV/PVC, zero hostPath).
// - dev-api/server.mjs: wsFinishNamespace ensures tree PV/PVCs unconditionally for all non-excluded namespaces (no pre-Finish pvc/projectId fallback gate).
// - finish-update.mjs: FINISH_UPDATE_UNDO remains false for Phase 5 R2 (project-adopt Undo closed).
export default { devApi: -42, devApiAsSent: -24, aggregator: 0, extApi: 0 };
