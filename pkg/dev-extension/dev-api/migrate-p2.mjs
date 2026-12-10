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

/**
 * What a copy migration does with one key (a store key, a preference field, a document key, an automation definition)
 * when it copies again: the newest save wins (2.8, pm N=24, spec M13). The hashes, '' for none:
 *   - `source`: the old place's value now;
 *   - `copied`: the old place's value at this migration's last copy of the key, from the newest earlier report that
 *     applied it (a restore does not change it);
 *   - `target`: the new place's value now;
 *   - `wrote`: what that copy wrote. `copied` when not given: a copy written as read writes the hash it read.
 *
 * Answers one of:
 *   - 'copy': write the source. The target holds nothing, or what the last copy wrote while the old place changed;
 *   - 'replaced': write the source over a target the person changed too. The old place is written only while it is
 *     the person's place (before Finish, after an Undo, by a tab from before R1), so a change there after the last copy
 *     is later than any save in the new place before the Undo. Report it with both hashes;
 *   - 'already': nothing to write. The target holds the source, or neither place changed since the last copy;
 *   - 'kept-newer': keep the target, the person's own save. Only the new place changed since the last copy, or there
 *     is no earlier copy and the target holds a value (pm round 4 S2). Report it with both hashes.
 * A key is judged whole: two changed fields inside one value are not merged.
 */
export function migrateP2Newest({
  source, copied = '', target = '', wrote = copied,
}) {
  if (!target) {
    return 'copy';
  }
  if (target === source) {
    return 'already';
  }
  if (!copied) {
    return 'kept-newer';
  }
  if (source !== copied) {
    return target === wrote ? 'copy' : 'replaced';
  }

  return target === wrote ? 'already' : 'kept-newer';
}
