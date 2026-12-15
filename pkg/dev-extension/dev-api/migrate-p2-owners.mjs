// Multi-user phase 2's migration `owners` (P2.3, M9; designs/multi-user/phase2-plan.md, 2.6 and 2.8): an owner on
// every record of 2.6's table that has none, and the canonical name (I2) on one whose owner is a legacy name.
//
// Whose each record becomes:
//   - a workspace's record, conversation row or share: the workspace's owner;
//   - a drawer conversation (`agent-<n>`): the adopted person, whose the agent pod is;
//   - a legacy owner name: its canonical form;
//   - anything else: the adopted person, as the spec's section 6 says ("everything unowned is theirs").
// `rancher-master` and `lte-live` stay cluster-wide (spec 2.3): neither gets nor loses an owner here.
//
// The records are read and written through kinds handed in (server.mjs builds them), so this file holds only the rule
// and the report. A kind is either one item per record (an AppInstance or an automation definition, a label patch),
// or `batch`: one item for every record it holds, written at once (conversation rows through the lease holder,
// which writes dev-conversations whole; a document's entries, written then renamed). The report names records by uid
// or path and owners only by 16-hex sha256 prefixes, so apply works the owner out again and refuses when it is not
// the planned one (M2): the record changed, or the person adopted is another one since the plan. A name apply replaces
// (a legacy name) is kept beside the stamp on the record itself, never in the report, and restore puts it back when its
// hash is the line's `from`, so Undo leaves exactly what was there (M7).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP2Owners` or
// `MIGRATE_P2_OWNERS_`.
import { migrateP2Short } from './migrate-p2.mjs';

/** What a write of this migration's says made it: the `written-by` annotation, a document's `writtenBy`. */
export const MIGRATE_P2_OWNERS_BY = 'migration:owners';
/** The AppInstances spec 2.3 keeps cluster-wide: never listed. */
export const MIGRATE_P2_OWNERS_CLUSTER_WIDE = ['rancher-master', 'lte-live'];

/**
 * @typedef {object} MigrateP2OwnersRecord
 * @property {string} ref the record's uid (an object), path or `path#entry` (a document), or id (a conversation row)
 * @property {string} owner its owner name now, '' for none
 * @property {string} [was] the name this migration's stamp replaced, as the record keeps it beside the stamp
 * @property {string} [name] an AppInstance's name
 * @property {string} [workspace] the workspace it belongs to, '' for none
 * @property {boolean} [drawer] a drawer conversation
 *
 * @typedef {object} MigrateP2OwnersKind
 * @property {string} kind
 * @property {boolean} [batch] one item for all its records
 * @property {() => Promise<MigrateP2OwnersRecord[]>} list
 * @property {(ref: string) => Promise<MigrateP2OwnersRecord|null>} [read] one record (not for a batch)
 * @property {(changes: {ref: string, owner: string, was: string}[]) => Promise<void>} write gives each its owner
 * @property {(refs: string[], was: Record<string, string>) => Promise<void>} unwrite puts back what `write` changed:
 *   `was[ref]`, the owner it had, or no owner for ''
 */

/**
 * The owner a record gets, and by which rule; null when it keeps the one it has. The adopted person's rules (`agent`,
 * `adopted`) answer no owner here: Finish plans every entry before person-adopt applies, so who that is is read when
 * the item is applied.
 */
export function migrateP2OwnersWant(record, { workspaceOwner = () => '', canonical = (o) => o } = {}) {
  const owner = String(record?.owner || '');

  if (owner) {
    const named = String(canonical(owner) || '');

    return named && named !== owner ? { owner: named, rule: 'canonical' } : null;
  }
  const workspace = record?.workspace ? String(workspaceOwner(record.workspace) || '') : '';

  if (workspace) {
    return { owner: String(canonical(workspace) || workspace), rule: 'workspace' };
  }

  return { owner: '', rule: record?.drawer ? 'agent' : 'adopted' };
}

function migrateP2OwnersKept(kind, record) {
  return kind === 'appinstances' && MIGRATE_P2_OWNERS_CLUSTER_WIDE.includes(String(record?.name || ''));
}

/** The records of a kind this migration would change, each with what it gets. */
async function migrateP2OwnersWanted(k, deps) {
  return (await k.list()).filter((r) => !migrateP2OwnersKept(k.kind, r)).map((r) => ({ r, w: migrateP2OwnersWant(r, deps) })).filter((x) => x.w);
}

async function migrateP2OwnersPlan(deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const line = ({ r, w }) => ({
    ref: r.ref, from: r.owner ? short(r.owner) : '', to: w.owner ? short(w.owner) : '', rule: w.rule,
  });
  const items = [];
  const counts = {};

  for (const k of deps.kinds) {
    const wanted = await migrateP2OwnersWanted(k, deps);

    counts[k.kind] = wanted.length;
    if (k.batch) {
      if (wanted.length) {
        items.push({
          id: k.kind, kind: k.kind, rows: wanted.map(line),
        });
      }
    } else {
      items.push(...wanted.map((x) => ({ id: `${ k.kind }:${ x.r.ref }`, kind: k.kind, ...line(x) })));
    }
  }

  return {
    items, counts, notes: ['A record that is no workspace\'s gets the person person-adopt adopts, read when it is applied.'],
  };
}

function migrateP2OwnersKind(deps, name) {
  const k = deps.kinds.find((one) => one.kind === name);

  if (!k) {
    throw new Error(`there is no kind ${ name } to write`);
  }

  return k;
}

/** The owner a line gave, or gives: its own, or the adopted person's for the rules that name them. */
function migrateP2OwnersTo(line, adopted) {
  return line.to || (line.rule === 'agent' || line.rule === 'adopted' ? adopted : '');
}

/** One planned line against its record now: 'gone', 'already', 'changed', or the change to make. */
function migrateP2OwnersCheck(line, record, deps, adopted, short) {
  if (!record) {
    return 'gone';
  }
  const to = migrateP2OwnersTo(line, adopted);

  if (record.owner && short(record.owner) === to) {
    return 'already';
  }
  const w = migrateP2OwnersWant(record, deps);

  if (!w || w.rule !== line.rule || (record.owner ? short(record.owner) : '') !== line.from || (w.owner && short(w.owner) !== line.to)) {
    return 'changed';
  }

  return { ref: record.ref, owner: w.owner || deps.adoptedOwner, was: record.owner || '' };
}

/** The records of an item now, by ref: the kind's list for a batch, else the one record. */
async function migrateP2OwnersNow(k, lines) {
  if (k.batch) {
    const all = new Map((await k.list()).map((r) => [r.ref, r]));

    return lines.map((line) => all.get(line.ref) || null);
  }

  return [await k.read(lines[0].ref)];
}

async function migrateP2OwnersApply(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const k = migrateP2OwnersKind(deps, item.kind);
  const lines = item.rows || [item];
  const adoptedOwner = String(await deps.adopted() || '');
  const adopted = adoptedOwner ? short(adoptedOwner) : '';

  if (!adopted && lines.some((line) => !line.to)) {
    return { state: 'failed', why: 'nobody is adopted yet: apply person-adopt first' };
  }
  const now = await migrateP2OwnersNow(k, lines);
  const checked = lines.map((line, i) => migrateP2OwnersCheck(line, now[i], { ...deps, adoptedOwner }, adopted, short));

  if (checked.includes('changed')) {
    return { state: 'skipped', why: 'it changed since the plan: plan again', adopted };
  }
  const changes = checked.filter((c) => typeof c === 'object');

  if (!changes.length) {
    return { state: 'already', adopted };
  }
  await k.write(changes);

  return { state: 'applied', written: changes.length, adopted };
}

/**
 * Restore: only a record that still has the owner this migration gave it gets back what it had: no owner, or the name
 * it keeps beside the stamp. A record that had a name and keeps none (an older build wrote the stamp) stays as apply
 * wrote it: taking the stamp off would leave a record that had an owner with none.
 */
async function migrateP2OwnersRestore(item, deps, applied) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const k = migrateP2OwnersKind(deps, item.kind);
  const lines = item.rows || [item];
  const now = await migrateP2OwnersNow(k, lines);
  const adopted = applied?.adopted || '';
  const mine = lines.map((line, i) => ({ line, r: now[i] })).filter(({ line, r }) => r?.owner && short(r.owner) === migrateP2OwnersTo(line, adopted));
  const back = mine.filter(({ line, r }) => !line.from || (r.was && short(r.was) === line.from));
  const was = Object.fromEntries(back.map(({ line, r }) => [line.ref, line.from ? r.was : '']));
  const refs = Object.keys(was);

  if (!refs.length) {
    return { state: 'nothing', why: mine.length ? 'they keep no name it replaced (an older build gave them their owners), so those owners stay' : 'no record still has the owner this gave it', adopted };
  }
  await k.unwrite(refs, was);

  return {
    state: 'restored', restored: refs.length, adopted, ...(mine.length > refs.length ? { stayed: mine.length - refs.length } : {}),
  };
}

/** Each record it planned has an owner of the planned kind still (M12); one gone since is not this one's to check. */
async function migrateP2OwnersVerify(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const k = migrateP2OwnersKind(deps, item.kind);
  const lines = item.rows || [item];
  const adoptedOwner = String(await deps.adopted() || '');
  const now = await migrateP2OwnersNow(k, lines);
  const wrong = lines.filter((line, i) => now[i] && short(now[i].owner || '') !== migrateP2OwnersTo(line, adoptedOwner ? short(adoptedOwner) : '')).length;

  return wrong ? { ok: false, why: `${ wrong } no longer ${ wrong === 1 ? 'has' : 'have' } the owner it was given` } : { ok: true };
}

/** M9's count: per kind, the records with no owner, rancher-master and lte-live left out as a plan leaves them. */
export async function migrateP2OwnersUnowned(kinds) {
  const out = {};

  for (const k of kinds) {
    out[k.kind] = await Promise.resolve().then(() => k.list()).then((list) => list.filter((r) => !r.owner && !migrateP2OwnersKept(k.kind, r)).length, () => null);
  }

  return out;
}

/** `owners`: everything of 2.6's table has an owner, and every owner name is canonical. */
export const MIGRATE_P2_OWNERS = {
  name:    'owners',
  title:   'Every record gets an owner, and every owner name its canonical form',
  label:   'Give every workspace, conversation and record its owner',
  count:   (report) => (report?.items || []).reduce((sum, item) => ({ ...sum, [item.kind]: (sum[item.kind] || 0) + (item.rows ? item.rows.length : 1) }), {}),
  plan:    migrateP2OwnersPlan,
  apply:   migrateP2OwnersApply,
  restore: migrateP2OwnersRestore,
  verify:  migrateP2OwnersVerify,
};
