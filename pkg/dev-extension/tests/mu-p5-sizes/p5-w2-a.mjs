// What builder A's Phase 5 Wave 2 (P5.3, P5.4, P5.5, P5.7, P5.11) added to the shipped services, in bytes.
// Measured (builder A, wave 2 + /people* reconciliation + N=54/N=55/N=56 live fixes, 2026-12-13) against wave 0+1 HEAD def782c958:
// - dev-api unpacked: 1,826,555 -> 1,895,450 (+68,895 bytes)
// - dev-api asSent:     630,529 ->   648,229 (+17,700 bytes; 51,771 bytes under 700,000 soft line, 900,000 hard cap)
// Includes:
// - P5.3: dev-api/access-people.mjs (People & access API `/people*` + `/access*`, workbench-user CRBs, S18 60s + immediate revocation loop, self-lockout/last-admin protection, CRB 404 create/idempotent delete, system account filter, Rancher displayName lookup, backingNamespace PRTB revocation) + server.mjs & OPENAPI wiring.
// - P5.4: dev-api/route-guard.mjs & caller-class.mjs (open non-admin `p` routes to workbench-user, 403 no-access message, p:gate for /access/check & /me identity check) + server.mjs per-person scoping & ownerDisplayName.
// - P5.5: dev-api/route-guard.mjs & server.mjs (F18.6 admin-with-reason required + structured audit log; S32 scope=mine default for admins).
// - P5.7: dev-api/network-policies.mjs & server.mjs (S30 per-owner workspace Ingress NetworkPolicies + S30 verification helper).
// - P5.11: dev-api/migrate-p5-project.mjs & dev-api/person-project.mjs & server.mjs (`project-adopt` migration plan/apply/restore/verify, S16 exclusions, M10 non-destructive, Rancher v2.9+ status.backingNamespace polling & PRTB placement).
export default { devApi: 68895, devApiAsSent: 17700, aggregator: 0, extApi: 0 };
