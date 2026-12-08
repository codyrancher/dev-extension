// Which secret stores hold a GitHub token, and which one answers the calls nobody can place (multi-user P1.13,
// spec S22). Setup and Settings showed this by listing every Secret in dev-system through Steve, values and all,
// which handed the page every person's tokens to find out whose store had one. dev-api already reads the stores for
// its health check, so it answers the question itself: names only, never a value.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `secretOwnerState`.

/** `{ holders, owner }`: the stores (Secrets labeled as secret stores) holding GH_TOKEN, by name, and DEV_SECRET_OWNER. */
export function secretOwnerStateOf(stores, owner) {
  return {
    holders: (stores || []).filter((s) => s?.data?.GH_TOKEN).map((s) => String(s.metadata?.name || '')).filter(Boolean).sort(),
    owner:   String(owner || '').trim(),
  };
}
