// What builder A's Phase 4 Wave 1 (P4.1, P4.3, P4.6, P4.7) added to the shipped services, in bytes.
// Measured (builder A, wave 1, 2026-12-12) against baseline e3526417bf (0.3.916):
// - dev-api unpacked: 1,717,148 -> 1,751,194 (+34,046 bytes)
// - dev-api asSent:   600,533 -> 609,245 (+8,712 bytes; under 640,000 soft line)
// Includes:
// - P4.1: dev-api/person-browser.mjs, network-policies.mjs (person-browser rule), server.mjs (/me/browser, /me/browser/start, agent start & idle-stop coupling).
// - P4.3: dev-api/vpn-allow.mjs, server.mjs (GET /vpn admin-only gate, vpnAllowLoop 15 s push).
// - P4.6: caller-class.mjs (lazy defaultsOf SAR with 30 s TTL), route-guard.mjs (a:defaults), server.mjs (GET/PUT/DELETE /defaults/layout, 6 default routes -> a:defaults).
// - P4.7: server.mjs (GET /settings p:me, PATCH /settings a).
export default { devApi: 34046, devApiAsSent: 8712, aggregator: 0, extApi: 0 };
