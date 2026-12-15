// Multi-user phase 1's migrations, run one way (designs/multi-user/phase1-plan.md, P1.2; spec.md M1 to M8).
//
// Each migration is a module of its own (migrate-p1-previews.mjs, migrate-p1-tokens.mjs, and the steps after them)
// with the same three calls: `plan(deps)` reads and writes nothing and answers `{ items, counts, notes }`, naming
// each object by uid and each file by path and what it will become; `apply(item, deps)` and `restore(item, deps,
// applied)` act on one item of a plan and answer `{ id, state, why? }`, `applied` being the result apply kept, for a
// restore that needs what only apply could know (where tree-relink kept a copy). This runner is what every one of them
// shares:
//
//   - plan: the report is kept in the ConfigMap dev-system/dev-migrations, under the migration's name, with the
//     sha256 of its canonical JSON (M1). Planning again with nothing changed is the same hash and writes nothing.
//   - apply: only the items of the newest kept report, and only when the request names that report's hash, so
//     what is applied is exactly the list someone read (M2). In the report's order, one item at a time, each
//     result kept as it lands. An item already applied, or found already done, is skipped, so a second apply
//     calls nothing and writes nothing (M6).
//   - restore: an item this runner applied is put back by the migration's own restore (M7); one it did not change
//     is left alone. An item is restorable from the report holding its newest apply or restore (migrateP1Restorable),
//     a later plan's `already` notwithstanding. A restore that fails leaves its `applied` result, with its `why` and
//     `restoreFailed` (when) beside it, so Undo can try again; and a report past the newest few is kept as long as an item it applied is
//     still in place, cut to those items.
//   - counts: the M8 kinds, so the same snapshot before and after a migration is the check that nothing was lost.
//
// A run (apply, restore) can take minutes, since some items are checked in a workspace's pod, so it is started and
// answered at once; GET /system/migrations shows each item's state as it lands.
//
// The registry names every phase 1 migration from the start, with the step that brings it, so a later step adds its
// module without editing anyone's line here: until then it is listed as waiting.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP1` or `MIGRATE_P1_`.
// The ConfigMap and the migrations' own dependencies are handed in.

/** Every phase 1 migration, in the order they are applied, and the step it comes with. */
export const MIGRATE_P1_REGISTRY = [
  { name: 'preview-sources', step: 'P1.3' },
  { name: 'rancher-tokens', step: 'P1.6a' },
  { name: 'github-tokens', step: 'P1.6b' },
  { name: 'appinstance-values', step: 'P1.7' },
  { name: 'grants', step: 'P1.8' },
  { name: 'tree-relink', step: 'P1.9a' },
];
/** The ConfigMap the reports and results are kept in, in dev-system. */
export const MIGRATE_P1_CONFIGMAP = 'dev-migrations';
/** Reports kept per migration, newest first: a restore finds the report its item was applied from. */
export const MIGRATE_P1_KEEP = 3;
/** A migration's kept text past this is cut to its newest report: a ConfigMap holds 1 MiB in all. */
export const MIGRATE_P1_MAX_TEXT = 300_000;
/**
 * The states an item can be left in by apply that mean it needs nothing more. `waiting` is person-docs' for someone
 * with no record yet: theirs move when it is made, not by this step (phase2-checks, "Finish on N=14").
 */
const MIGRATE_P1_DONE = ['applied', 'already', 'waiting'];

/**
 * Whether a migration is applied (multi-user phase 2, 2.8): every item of its newest report `applied`, `already` or
 * `waiting`. No report is not applied; a report with no items is. A restored item is none of them, so a restore takes
 * it back.
 */
export function migrateP1Applied(newest) {
  if (!newest) {
    return false;
  }

  return (newest.report?.items || []).every((item) => MIGRATE_P1_DONE.includes(newest.results?.[item.id]?.state));
}

/**
 * The items a restore would still put back, across `reports` (newest first): `id => { hash, why }`, `hash` the report
 * holding the item's newest apply or restore when that is an apply, and `why` its last restore's failure. A restore's
 * result lands in the report it put back from, and only the newest report is applied, so the first found is newest.
 */
export function migrateP1Restorable(reports) {
  const first = new Map();

  for (const r of reports || []) {
    for (const [id, res] of Object.entries(r?.results || {})) {
      const put = ['restored', 'nothing'].includes(res?.state);

      if (!first.has(id) && (put || res?.state === 'applied') && (r.report?.items || []).some((i) => i.id === id)) {
        first.set(id, put ? null : { hash: r.hash, why: res.restoreFailed ? String(res.why || '') : '' });
      }
    }
  }

  return new Map([...first].filter(([, v]) => v));
}

/** JSON with every object's keys sorted, so the same value always hashes the same. */
export function migrateP1Canonical(value) {
  if (Array.isArray(value)) {
    return `[${ value.map(migrateP1Canonical).join(',') }]`;
  }
  if (value && typeof value === 'object') {
    return `{${ Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${ JSON.stringify(k) }:${ migrateP1Canonical(value[k]) }`).join(',') }}`;
  }

  return JSON.stringify(value ?? null);
}

/**
 * The M8 snapshot: how many of each kind there are (each source a list or a count), and for a secret store its key names and each value's hash, for
 * a preference document its field names. Sorted, and hashed whole, so two snapshots compare by one string. Each
 * source is what server.mjs read; a source that could not be read is null and says so rather than counting zero.
 */
export function migrateP1Counts(sources, hash) {
  const n = (list) => (Array.isArray(list) ? list.length : Number.isInteger(list) ? list : null);
  const sorted = (list) => [...list].sort();
  // Keyed by owner when a source names one (multi-user phase 2, 2.8): a store's name changes when it moves, its owner
  // does not. Phase 1's sources name none and are keyed by name, as they were.
  const stores = Array.isArray(sources.stores) ? Object.fromEntries(sources.stores.map((s) => [s.owner || s.name, Object.fromEntries(sorted(Object.keys(s.data || {})).map((k) => [k, hash(String(s.data[k])).slice(0, 16)]))]).sort(([a], [b]) => a.localeCompare(b))) : null;
  const prefs = Array.isArray(sources.prefs) ? Object.fromEntries(sources.prefs.map((p) => [p.owner || p.name, sorted(Object.keys(p.fields || {}))]).sort(([a], [b]) => a.localeCompare(b))) : null;
  const owned = (list) => (Array.isArray(list) ? Object.fromEntries(list.map((o) => [o.owner, hash(String(o.value)).slice(0, 16)]).sort(([a], [b]) => a.localeCompare(b))) : null);
  const counts = {
    workspaces:          n(sources.workspaces),
    conversationFolders: n(sources.conversationFolders),
    conversationRows:    n(sources.conversationRows),
    notes:               n(sources.notes),
    labels:              n(sources.labels),
    lineLabels:          n(sources.lineLabels),
    automations:         n(sources.automations),
    automationRuns:      n(sources.automationRuns),
    assistantMessages:   n(sources.assistantMessages),
    reviewDocuments:     n(sources.reviewDocuments),
    secretStores:        stores,
    preferences:         prefs,
    // Multi-user phase 3's (P3.12, 2.10): each person's agent sign-in and Rancher token where they are read now, by
    // owner, as the 16-hex hash of what a copy carries. Only when a caller counts them, so earlier snapshots keep their
    // shape and their hash.
    ...['agentLogin', 'agentCredential'].filter((k) => k in sources).reduce((sum, k) => ({ ...sum, [k]: owned(sources[k]) }), {}),
  };
  const unread = Object.keys(counts).filter((k) => counts[k] === null);
  // M9: the records of each of 2.6's kinds with no owner. Beside the counts, not in them: the owners migration takes it
  // to zero, and the counts before and after it compare equal.
  const unowned = sources.unowned && typeof sources.unowned === 'object' ? { unowned: Object.fromEntries(Object.keys(sources.unowned).sort().map((k) => [k, n(sources.unowned[k])])) } : {};

  return {
    counts, ...unowned, unread, hash: hash(migrateP1Canonical(counts)),
  };
}

/**
 * The per-person mode's effective things (multi-user phase 2, 2.8), by owner: what is still in the old place (`old`,
 * each `{ owner, data }`, owners canonical where they can be), with each person who reads a kind from their own
 * namespace (`moved`, `{ owner, data }`) counted there instead. A moved person's old copy is kept (M5) and is not
 * counted beside the new one; a faithful copy so counts the same before and after. Two old things of one owner (a
 * store under a legacy name beside one under the canonical name) count as one, their keys together, as a move leaves
 * them; numbers add.
 */
export function migrateP1Effective(old, moved) {
  const byOwner = new Map();

  for (const s of old || []) {
    const had = byOwner.get(s.owner);

    byOwner.set(s.owner, had === undefined ? s.data : typeof had === 'number' ? had + s.data : { ...s.data, ...had });
  }
  for (const s of moved || []) {
    byOwner.set(s.owner, s.data);
  }

  return [...byOwner].map(([owner, data]) => ({ owner, data }));
}

/**
 * The runner. Handed in: `migrations` (each `{ name, title, plan, apply, restore, deps }`, `deps()` building that
 * migration's dependencies when it runs), `read()` (the ConfigMap's data, each key's JSON text, {} when there is
 * none; it throws when the ConfigMap cannot be read, so a failed read is never taken for an empty history),
 * `write(name, value)` (one key, as JSON, the ConfigMap made when missing), `hash(text)` (sha256, hex) and `now()`.
 * Each call answers `{ status, body }`; a refusal's body is `{ error }`.
 */
export function migrateP1For({
  migrations = [], extra: registered = [], read, write, hash, now = () => Date.now(), log = () => {},
}) {
  // Phase 1's registry, then what a later phase hands in (multi-user phase 2's MIGRATE_P2_REGISTRY), in that order.
  const registry = [...MIGRATE_P1_REGISTRY, ...registered];
  const byName = new Map(migrations.map((m) => [m.name, m]));
  const running = new Map();
  const runs = new Set();

  async function kept(name) {
    const text = (await read())?.[name];

    try {
      const entry = text ? JSON.parse(text) : null;

      return Array.isArray(entry?.reports) ? entry : { reports: [] };
    } catch {
      return { reports: [] };
    }
  }

  /**
   * The newest MIGRATE_P1_KEEP reports whole, and past MIGRATE_P1_MAX_TEXT the newest alone. An older report an item
   * is still restorable from is kept cut to those items and their results, over the cap if it must be: without it
   * that item could not be put back.
   */
  async function keep(name, entry) {
    const live = migrateP1Restorable(entry.reports);
    const cut = (r) => {
      const ids = new Set([...live].filter(([, v]) => v.hash === r.hash).map(([id]) => id));

      return ids.size ? {
        hash: r.hash, at: r.at, report: { items: (r.report?.items || []).filter((i) => ids.has(i.id)) }, results: Object.fromEntries(Object.entries(r.results || {}).filter(([id]) => ids.has(id))),
      } : null;
    };
    let reports = entry.reports.map((r, k) => (k < MIGRATE_P1_KEEP ? r : cut(r))).filter(Boolean);

    if (JSON.stringify({ reports }).length > MIGRATE_P1_MAX_TEXT) {
      reports = reports.map((r, k) => (k ? cut(r) : r)).filter(Boolean);
    }
    await write(name, { reports });
  }

  function answer(status, body) {
    return { status, body };
  }

  /**
   * What there is to say of one migration: its step, its newest plan, its items' states, and whether it runs; since
   * multi-user phase 2 (2.8) also its plain `label`, what its plan moves (`count`), the old things its applies `kept`,
   * whether it is `applied` and its `state`. A module may say `applied(deps)` itself (person-adopt reads the records).
   */
  async function state(name, step) {
    const m = byName.get(name);
    const { reports } = await kept(name);
    const newest = reports[0] || null;
    const live = migrateP1Restorable(reports);
    const latest = Object.values(newest?.results || {});
    const results = latest.reduce((sum, r) => ({ ...sum, [r.state]: (sum[r.state] || 0) + 1 }), {});
    const applied = m?.applied ? !!(await Promise.resolve().then(async() => m.applied(await m.deps())).catch(() => false)) : migrateP1Applied(newest);
    let said = 'planned';

    if (running.has(name)) {
      said = 'running';
    } else if (!newest) {
      said = 'none';
    } else if (applied) {
      said = 'applied';
    } else if (results.restored) {
      said = 'restored';
    } else if (results.failed) {
      said = 'failed';
    } else if (results.applied || results.already) {
      said = 'partial';
    }

    return {
      name,
      step,
      title:   m?.title || '',
      label:   String(m?.label || registry.find((r) => r.name === name)?.label || ''),
      ready:   !!m,
      running: running.get(name) || null,
      planned: newest ? {
        hash: newest.hash, at: newest.at, counts: newest.report?.counts || {}, items: (newest.report?.items || []).length, results,
      } : null,
      applied,
      state:   said,
      count:   newest && m?.count ? m.count(newest.report) : null,
      kept:    latest.flatMap((r) => (Array.isArray(r.kept) ? r.kept.map((what) => ({ id: r.id, what: String(what?.what || what) })) : [])),
      setup:   newest?.report?.setup === true,
      // What Undo still has to put back, older plans included, and why the last try at each failed (B's Undo fix).
      restorable:    [...live.keys()],
      restoreFailed: Object.fromEntries([...live].filter(([, v]) => v.why).map(([id, v]) => [id, v.why])),
    };
  }

  async function list() {
    const named = new Set(registry.map((r) => r.name));
    const unlisted = migrations.filter((m) => !named.has(m.name)).map((m) => ({ name: m.name, step: '' }));

    return Promise.all([...registry, ...unlisted].map((r) => state(r.name, r.step)));
  }

  /**
   * The newest plan with its items' states, for one migration; `verify` adds each item's check that its object or path
   * is still where apply left it (M12), from the module's `verify(item, deps)`.
   */
  async function get(name, { verify = false } = {}) {
    if (!byName.has(name) && !registry.some((r) => r.name === name)) {
      return answer(404, { error: `No migration is called ${ name }.` });
    }
    const newest = (await kept(name)).reports[0] || null;
    const body = { ...(await state(name, registry.find((r) => r.name === name)?.step || '')), report: newest };
    const m = byName.get(name);

    if (verify && m?.verify) {
      const deps = await m.deps();
      const items = [];

      for (const item of newest?.report?.items || []) {
        const checked = await Promise.resolve().then(() => m.verify(item, deps)).catch((e) => ({ ok: false, why: String(e?.message || e).slice(0, 200) }));

        items.push({ id: item.id, ok: !!checked?.ok, ...(checked?.why ? { why: String(checked.why) } : {}) });
      }
      body.verify = { ok: items.every((i) => i.ok), items };
    }

    return answer(200, body);
  }

  function usable(name) {
    const m = byName.get(name);

    if (!m) {
      const step = registry.find((r) => r.name === name)?.step;

      return answer(step ? 409 : 404, { error: step ? `${ name } comes with ${ step }, which this release does not have.` : `No migration is called ${ name }.` });
    }
    if (running.has(name)) {
      return answer(409, { error: `${ name } is running; wait for it, then ask again.`, running: running.get(name) });
    }

    return null;
  }

  async function plan(name) {
    const refused = usable(name);

    if (refused) {
      return refused;
    }
    const m = byName.get(name);
    const entry = await kept(name);
    // The reports kept so far, for a copy that reads what it last wrote (multi-user phase 2, 2.8: `kept-newer`).
    const report = await m.plan({ ...await m.deps(), reports: entry.reports });
    const digest = hash(migrateP1Canonical(report));

    if (entry.reports[0]?.hash === digest) {
      return answer(200, { name, hash: digest, at: entry.reports[0].at, report, unchanged: true });
    }
    const at = new Date(now()).toISOString();

    entry.reports.unshift({
      hash: digest, at, report, results: {},
    });
    await keep(name, entry);

    return answer(200, {
      name, hash: digest, at, report,
    });
  }

  /** Runs `step(item)` over items one at a time, keeping each result in the newest report as it lands. */
  function run(name, kind, items, step) {
    const progress = {
      kind, started: new Date(now()).toISOString(), total: items.length, done: 0,
    };

    running.set(name, progress);
    const done = (async() => {
      try {
        for (const one of items) {
          const { item, report } = one;
          let result;

          try {
            result = await step(item, one);
          } catch (e) {
            result = { id: item.id, state: 'failed', why: String(e?.message || e).slice(0, 200) };
          }
          const entry = await kept(name);
          const into = entry.reports.find((r) => r.hash === report) || entry.reports[0];
          const at = new Date(now()).toISOString();

          if (into) {
            // A restore that failed has put nothing back: the item keeps its apply's result, so Try again finds it.
            into.results = {
              ...(into.results || {}),
              [item.id]: kind === 'restore' && result.state === 'failed' ? { ...one.applied, why: String(result.why || ''), restoreFailed: at } : { ...result, id: item.id, at },
            };
            await keep(name, entry);
          }
          progress.done += 1;
        }
      } catch (e) {
        log(`${ name }: ${ kind } stopped: ${ e?.message || e }`);
      } finally {
        running.delete(name);
      }
    })();

    runs.add(done);
    done.finally(() => runs.delete(done));

    return done;
  }

  /**
   * Apply the newest plan by its hash, or only the items `ids` names. `person` (the Finish sheet's pick, a user id)
   * and `by` (the applying administrator's owner name) are handed to the module in its deps, for person-adopt's choice
   * and `finishedBy`.
   */
  async function apply(name, { hash: asked, ids, person = '', by = '' } = {}) {
    const refused = usable(name);

    if (refused) {
      return refused;
    }
    const newest = (await kept(name)).reports[0];

    if (!newest) {
      return answer(409, { error: `${ name } has no plan yet: plan it, read the report, then apply it by its hash.` });
    }
    if (!asked || String(asked) !== newest.hash) {
      return answer(409, { error: `Apply names the plan it applies: the newest plan of ${ name } is ${ newest.hash }.`, hash: newest.hash });
    }
    const m = byName.get(name);
    const planned = newest.report?.items || [];

    // `ids` narrows the run to some of the plan's items, so one can be applied and checked before the rest.
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !planned.some((item) => item.id === id)))) {
      return answer(400, { error: `Apply's ids must name items of the newest plan of ${ name }.` });
    }
    const chosen = ids === undefined ? planned : planned.filter((item) => ids.includes(item.id));
    const items = chosen.filter((item) => !MIGRATE_P1_DONE.includes(newest.results?.[item.id]?.state));

    if (!items.length) {
      return answer(200, {
        name, hash: newest.hash, started: 0, skipped: chosen.length,
      });
    }
    const deps = { ...await m.deps(), person: String(person || ''), by: String(by || '') };

    run(name, 'apply', items.map((item) => ({ item, report: newest.hash })), (item) => m.apply(item, deps));

    return answer(202, {
      name, hash: newest.hash, started: items.length, skipped: chosen.length - items.length,
    });
  }

  async function restore(name, { ids } = {}) {
    const refused = usable(name);

    if (refused) {
      return refused;
    }
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string')) {
      return answer(400, { error: 'Restore names the items to put back: {"ids": ["<id>", ...]}.' });
    }
    const { reports } = await kept(name);
    const live = migrateP1Restorable(reports);
    const items = [];
    const left = [];

    for (const id of new Set(ids)) {
      // The report holding the item's newest apply: that report's item says what to put back.
      const report = reports.find((r) => r.hash === live.get(id)?.hash);

      if (report) {
        items.push({ item: report.report.items.find((i) => i.id === id), report: report.hash, applied: report.results[id] });
      } else {
        left.push({ id, why: 'nothing here applied it' });
      }
    }
    if (!items.length) {
      return answer(409, { error: `Nothing here applied ${ left.map((l) => l.id).join(', ') } in ${ name }, so there is nothing to put back.`, left });
    }
    const m = byName.get(name);
    const deps = await m.deps();

    run(name, 'restore', items, (item, { applied }) => m.restore(item, deps, applied));

    return answer(202, { name, started: items.length, left });
  }

  /** Settles once nothing is running: for tests, and for a release that waits for a run before it stops. */
  async function idle() {
    while (runs.size) {
      await Promise.all([...runs]);
    }
  }

  return {
    list, get, plan, apply, restore, idle,
  };
}
