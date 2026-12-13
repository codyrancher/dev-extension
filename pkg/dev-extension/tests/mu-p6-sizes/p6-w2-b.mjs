// What builder B's Phase 6 Wave 2+3 (P6.4 aggregator + P6.6 + P6.7 UI) added to the shipped services, in bytes.
// Measured (builder B, wave 2+3, 2026-12-13) against mu/phase6 HEAD 217bafb0b0:
// - ui-aggregator-api asSent: 92,536 -> 94,038 (+1,502 bytes; 1,962 bytes under 96,000 budget)
// Includes:
// - P6.4: ui-aggregator-api/dev-api-writes.mjs allows POST /members/notify and POST /workspaces/:w/seen;
//   ui-aggregator-api/streams.mjs enforces read-only WebSocket stream filtering (F26.3: forwards server output,
//   drops client data frames while allowing Close/Ping/Pong control frames).
export default { devApi: 0, devApiAsSent: 0, aggregator: 1502, extApi: 0 };
