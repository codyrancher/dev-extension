// What builder A's Live Hooks Phase 2 (LH2.0, LH2.1, LH2.2) added to the shipped services, in bytes.
// Measured (builder A, 2026-12-13) against baseline lh/phase2 HEAD d905217908:
// - dev-api unpacked: 1,963,283 -> 2,008,128 (+44,845 bytes)
// - dev-api payload:    665,704 ->   679,496 (+13,792 bytes)
// - dev-api asSent:     669,801 ->   683,593 (+13,792 bytes; 76,407 bytes under 760,000 soft line, 900,000 hard cap)
// Includes:
// - LH2.0: dev-api/hooks-validate.mjs (shared validator for id, kind, path, protected paths, apiVersion, SFC blocks,
//   allowed imports, per-file/per-user size caps), dev-api/hooks-guide.mjs (HOOKS.md + stock route guide), and
//   dev-api soft-line pin bump 700,000 -> 760,000.
// - LH2.1: dev-api/hooks-store.mjs (admin-only `/me/hooks*` CRUD, labeled ConfigMaps in `dev-u-<uid>`, 10-version
//   history + `last-working.json` beyond 10, runtime status isolated from ConfigMaps, 60/min rate limit, KV storage,
//   `hooksEnabled` setting) + server.mjs / OPENAPI wiring.
// - LH2.2: `POST /me/hooks/workspace` private `hooks` workspace (`h-hooks-*`, `HOOKS.md` + mirror sync) + `hooks` CLI
//   in `seed/hooks-cli.mjs` exposed on pane PATH in `seed/shell.sh` (boot hash `19c4e946b44b0aed` unchanged).
export default { devApi: 44845, devApiAsSent: 13792, aggregator: 0, extApi: 0 };
