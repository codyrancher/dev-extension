// What builder A's Phase 5 Wave 0+1 (P5.0, P5.1, P5.2, P5.6) added to the shipped services, in bytes.
// Measured (builder A, wave 0+1, 2026-12-12) against baseline 4412b24741:
// - dev-api unpacked: 1,795,252 -> 1,826,555 (+31,303 bytes)
// - dev-api asSent:     622,133 ->   630,529 (+8,396 bytes; under 700,000 soft line, 900,000 hard cap)
// Includes:
// - P5.0: bumped the 7 dev-api soft-line pins (and multiuser-p2-share.test.mjs) from 640,000 to 700,000 (Q1).
// - P5.1: dev-api/admission-config.mjs (S28 workbench-roles.dev.rancher.io & S29 workbench-namespaces.dev.rancher.io), caller-class.mjs (S29 provenance & target cluster), server.mjs (refuse unmanaged dev-* start).
// - P5.2: dev-api/person-project.mjs (per-person Rancher project without creator RBAC, S16 private-ns exclusion), dev-api/tree-volumes.mjs (baseline PSS + static PV/PVC tree volumes), server.mjs (wire PV/PVC ensure & delete).
// - P5.6: route-guard.mjs (enforce by default on downstream clusters), caller-class.mjs & server.mjs (d1 downstream HMAC proof via dev-downstream-proof).
export default { devApi: 31303, devApiAsSent: 8396, aggregator: 0, extApi: 0 };
