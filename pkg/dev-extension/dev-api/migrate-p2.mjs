// Multi-user phase 2's migrations (designs/multi-user/phase2-plan.md, 2.8 and P2.3).
//
// The registry is handed to phase 1's runner (migrate-p1.mjs) as `extra`, after phase 1's six, so Finish plans and
// applies every entry in this order. Each entry carries the sheet's plain label, so the list is whole while a module
// is not in a build yet (its slot: `ready: false`, not applied). The modules bring their own `label`, `count`,
// `verify` and, for person-adopt, `applied(deps)`:
//
//   - person-adopt: migrate-p2-person.mjs (builder C), the existing person's record;
//   - owners: migrate-p2-owners.mjs (builder A), an owner on every record that has none, canonical names;
//   - secret-store: migrate-p2-store.mjs (builder C), each store into dev-u-<id>/secrets;
//   - person-docs: migrate-p2-docs.mjs (builder A), preferences and personal defaults;
//   - automation-defs: migrate-p2-automations.mjs (builder D), automation definitions.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP2` or `MIGRATE_P2_`.

/** Phase 2's migrations, in the order Finish applies them, each with the step that brings it and the sheet's words. */
export const MIGRATE_P2_REGISTRY = [
  { name: 'person-adopt', step: 'P2.3', label: 'Say whose work and agent this is' },
  { name: 'owners', step: 'P2.3', label: 'Give every workspace, conversation and record its owner' },
  { name: 'secret-store', step: 'P2.3', label: 'Move each person\'s connections to a place of their own' },
  { name: 'person-docs', step: 'P2.3', label: 'Move each person\'s preferences and defaults to a place of their own' },
  { name: 'automation-defs', step: 'P2.3', label: 'Move automations to their owner\'s own place' },
];

/** A value or an owner name as a report may show it: the first 16 hex of its sha256 (2.8). */
export function migrateP2Short(hash, value) {
  return hash(String(value ?? '')).slice(0, 16);
}
