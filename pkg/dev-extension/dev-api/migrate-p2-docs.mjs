// Multi-user phase 2's migration `person-docs` (P2.3; designs/multi-user/phase2-plan.md, 2.8): each person's
// preferences, and the adopted person's own defaults, into their private namespace.
//
//   - `dev-system/dev-prefs-<owner>` goes to `dev-u-<id>/prefs`, for every owner, field by field;
//   - for the adopted person only, the cluster documents `dev-comment-style`, `dev-agent-defaults` and `dev-actions`
//     go to `dev-u-<id>/defaults` (keys `comment-style.json`, `agent-defaults.json`, `actions.json`), the `prompt__*`,
//     `skill__*` and `file__*` keys of `dev-skills` to `dev-u-<id>/skills`, and `dev-my-work`, when there is one, to
//     `dev-u-<id>/my-work`. Today's values stay theirs, and the cluster documents stay everyone's defaults (spec 6).
//
// Copy, compare, then add `prefs` or `docs` to the record's `moved`; restore takes it out again, and the old documents
// are kept (M5) and listed in the result's `kept`. The newest save of each unit (a field of the preferences, a key of
// the others) wins (pm round 3 B1, pm N=24, spec M13; migrateP2Newest): a unit whose old place changed since this
// migration last copied it is copied over the target, reported `replaced` with both hashes when the person had changed
// the target too; a unit changed only in the target is the person's own, kept and reported `kept-newer`. A unit is
// judged whole. What it last copied is kept on each target document (MIGRATE_P2_COPIED, `deps.copied`), written with
// the copy and carried forward by every apply (pm N=26: read from the reports, it aged out with them); a restore leaves
// it. A unit with no entry whose target holds another value is `kept-newer`: only a copy made by a release from before
// the record has none.
//
// Finish plans every entry before person-adopt applies, so the defaults' item names no person: who the adopted person
// is is read when it is applied (`deps.adopted()`, '' before person-adopt), and its result keeps that person's hash,
// by which restore finds them again among every record (`deps.owners()`) after person-adopt itself is undone.
//
// Someone with preferences and no record (2.1: an administrator's is made on their first person route after Finish,
// anyone else's in phase 5) is `waiting`: their preferences stay where they are read today, and the step is not held
// for them. When their record is made, server.mjs moves them with migrateP2DocsCarry, which is this plan and apply.
//
// The documents are read and written through `deps` (server.mjs builds them), so this file holds the choosing and the
// report. Reports name objects by uid and owners and values only by 16-hex sha256 prefixes (2.8).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP2Docs` or
// `MIGRATE_P2_DOCS_`.
import { migrateP2Short, migrateP2Newest, migrateP2CopiedNext } from './migrate-p2.mjs';

/** What a write of this migration's says made it. */
export const MIGRATE_P2_DOCS_BY = 'migration:person-docs';
/** The cluster documents' keys, and the key each becomes in `dev-u-<id>/defaults`. */
export const MIGRATE_P2_DOCS_DEFAULTS = [
  { name: 'dev-comment-style', key: 'style.json', as: 'comment-style.json' },
  { name: 'dev-agent-defaults', key: 'defaults.json', as: 'agent-defaults.json' },
  { name: 'dev-actions', key: 'actions.json', as: 'actions.json' },
];
/** The keys of `dev-skills` that are a person's own: prompts, skills and their files. */
export const MIGRATE_P2_DOCS_SKILL_KEYS = /^(?:prompt|skill|file)__/;

/**
 * @typedef {object} MigrateP2DocsTarget
 * @property {string} to 'prefs', 'defaults', 'skills' or 'my-work': the ConfigMap in `dev-u-<id>`
 * @property {Object<string, string>} units each unit's text: a preference field's JSON, or a key's value
 *
 * @typedef {object} MigrateP2DocsDocument
 * @property {string} id stable, and naming no owner: `prefs:<source uid>`, or `docs` for the adopted person's
 * @property {string} kind 'prefs' or 'docs', also the `moved` kind it gives
 * @property {string} owner the person's canonical owner name; '' for `docs`, whose person is read when applied
 * @property {string[]} sources the uids of the documents it copies, kept where they are
 * @property {MigrateP2DocsTarget[]} targets
 */

async function migrateP2DocsPlan(deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const documents = await deps.documents();
  const items = documents.map((doc) => ({
    id:      doc.id,
    kind:    doc.kind,
    person:  doc.owner ? short(doc.owner) : '',
    sources: [...doc.sources],
    targets: doc.targets.map((t) => ({
      to:    t.to,
      units: Object.fromEntries(Object.entries(t.units).sort(([a], [b]) => a.localeCompare(b)).map(([unit, text]) => [unit, { from: short(text) }])),
    })),
  }));

  return {
    items, counts: { prefs: items.filter((i) => i.kind === 'prefs').length, docs: items.filter((i) => i.kind === 'docs').length }, notes: [],
  };
}

/**
 * The document an item was planned from, as it is now, with its person: a preference document's own, the adopted
 * person for the defaults (`person` names who, by hash, once they were applied to). Null when it is gone or another's.
 */
async function migrateP2DocsNow(item, deps, person = '') {
  const short = (v) => migrateP2Short(deps.hash, v);
  const doc = (await deps.documents()).find((d) => d.id === item.id);

  if (!doc || (item.person && short(doc.owner) !== item.person)) {
    return null;
  }
  if (item.person) {
    return doc;
  }
  const owner = person ? (await deps.owners()).find((o) => short(o) === person) : String(await deps.adopted() || '');

  return owner ? { ...doc, owner } : null;
}

/** Whether `owner` has an active record (`deps.recorded`, else any record), so their documents have a place to go. */
async function migrateP2DocsRecorded(owner, deps) {
  return deps.recorded ? !!await deps.recorded(owner) : (await deps.owners()).includes(owner);
}

async function migrateP2DocsApply(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const doc = await migrateP2DocsNow(item, deps);

  if (!doc) {
    return item.person ? { state: 'skipped', why: 'its documents, or the person, are not the ones planned: plan again' } : { state: 'failed', why: 'nobody is adopted yet: apply person-adopt first' };
  }
  if (item.person && !await migrateP2DocsRecorded(doc.owner, deps)) {
    return { state: 'waiting', person: item.person, why: 'they have no record yet, so their preferences stay where they are and move when it is made' };
  }
  // M2: a source that changed since the plan is a new plan's, never written from this one.
  for (const t of item.targets) {
    const now = doc.targets.find((d) => d.to === t.to)?.units || {};

    if (Object.keys(now).length !== Object.keys(t.units).length || Object.entries(t.units).some(([unit, u]) => !(unit in now) || short(now[unit]) !== u.from)) {
      return { state: 'skipped', why: `${ t.to } changed since the plan: plan again` };
    }
  }
  const wrote = {};
  const keptNewer = {};
  const replaced = {};
  let written = 0;

  for (const t of item.targets) {
    const target = await deps.target(doc.owner, t.to);

    if (!target) {
      return { state: 'failed', why: `their record is there but ${ t.to } could not be read: plan again` };
    }
    // What this migration last copied into each unit, kept on the document itself.
    const copied = await deps.copied(doc.owner, t.to);
    const units = {};
    const acts = {};

    for (const [unit, u] of Object.entries(t.units)) {
      const there = unit in target ? short(target[unit]) : '';
      const act = migrateP2Newest({ source: u.from, copied: copied[unit] || '', target: there });

      acts[unit] = { act, source: u.from };
      if (act === 'kept-newer') {
        keptNewer[`${ t.to }/${ unit }`] = { target: there, source: u.from };
        continue;
      }
      if (act === 'replaced') {
        replaced[`${ t.to }/${ unit }`] = { target: there, source: u.from };
      }
      if (act !== 'already') {
        units[unit] = doc.targets.find((d) => d.to === t.to).units[unit];
      }
      wrote[`${ t.to }/${ unit }`] = u.from;
    }
    const record = migrateP2CopiedNext(copied, acts);

    // The record moves alone when a unit was already there without an entry; it is written with any unit copied.
    if (Object.keys(units).length || JSON.stringify(record) !== JSON.stringify(copied)) {
      await deps.write(doc.owner, t.to, units, record);
      written += Object.keys(units).length;
      const back = await deps.target(doc.owner, t.to);

      for (const [unit, text] of Object.entries(units)) {
        if (!back || short(back[unit] ?? '') !== short(text)) {
          return { state: 'failed', why: `${ t.to } did not read back as written`, wrote };
        }
      }
      if (JSON.stringify(await deps.copied(doc.owner, t.to)) !== JSON.stringify(record)) {
        return { state: 'failed', why: `${ t.to }'s record of what was copied did not read back as written`, wrote };
      }
    }
  }
  const moved = await deps.moved(doc.owner, item.kind, true);

  return {
    state:  written || moved ? 'applied' : 'already',
    person: short(doc.owner),
    wrote,
    ...(Object.keys(keptNewer).length ? { keptNewer } : {}),
    ...(Object.keys(replaced).length ? { replaced } : {}),
    kept:   item.sources.map((uid) => `ConfigMap uid ${ uid }`),
  };
}

/** Back to the old places: the kind out of `moved`. What was copied stays, with its record of what it copied. */
async function migrateP2DocsRestore(item, deps, applied) {
  const doc = await migrateP2DocsNow(item, deps, applied?.person || '');

  if (!doc) {
    return { state: 'nothing', why: 'the person is not the one planned' };
  }
  await deps.moved(doc.owner, item.kind, false);

  return { state: 'restored' };
}

/** Each unit it planned is still in the person's document (M12). */
async function migrateP2DocsVerify(item, deps) {
  const doc = await migrateP2DocsNow(item, deps);

  if (!doc) {
    return { ok: false, why: 'the person is not the one planned' };
  }
  if (item.person && !await migrateP2DocsRecorded(doc.owner, deps)) {
    return { ok: true, why: 'waiting: kept where it was until their record is made' };
  }
  for (const t of item.targets) {
    const target = await deps.target(doc.owner, t.to);
    const missing = Object.keys(t.units).filter((unit) => !target || !(unit in target));

    if (missing.length) {
      return { ok: false, why: `${ missing.length } of ${ t.to } not there` };
    }
  }

  return { ok: true };
}

/**
 * The health line (pm S8): a document of an applied item changed in its old place after it was copied, by a tab from
 * before the update. Planning again lists the change as a new item.
 */
async function migrateP2DocsDrift(newest, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const now = new Map((await deps.documents()).map((d) => [d.id, d]));
  const moved = (newest?.report?.items || []).filter((item) => newest.results?.[item.id]?.state === 'applied').some((item) => item.targets.some((t) => {
    const units = now.get(item.id)?.targets.find((d) => d.to === t.to)?.units || {};

    return Object.entries(t.units).some(([unit, u]) => unit in units && short(units[unit]) !== u.from);
  }));

  return moved ? ['person-docs: a preference or default document changed after it was copied'] : [];
}

/**
 * A waiting person's preferences moved when their record is made (personMade in server.mjs): their items of a plan
 * made now, applied as Finish applies them. Answers each result with its id; nothing for someone with no preferences.
 */
export async function migrateP2DocsCarry(owner, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const items = (await migrateP2DocsPlan(deps)).items.filter((i) => i.person === short(owner));
  const out = [];

  for (const item of items) {
    out.push({ id: item.id, ...await migrateP2DocsApply(item, deps) });
  }

  return out;
}

/** `person-docs`: preferences and personal defaults read from the person's own namespace. */
export const MIGRATE_P2_DOCS = {
  name:    'person-docs',
  title:   'Preferences and personal defaults into each person\'s namespace',
  label:   'Move each person\'s preferences and defaults to a place of their own',
  count:   (report) => ({ ...report?.counts }),
  plan:    migrateP2DocsPlan,
  apply:   migrateP2DocsApply,
  restore: migrateP2DocsRestore,
  verify:  migrateP2DocsVerify,
  drift:   migrateP2DocsDrift,
};
