// Multi-user phase 2's migration `secret-store` (P2.3, M4; designs/multi-user/phase2-plan.md 2.4 and 2.8): each
// person's secret store, `dev-system/dev-secrets-<owner>`, copied key by key into `dev-u-<id>/secrets`, and then
// `secrets` added to their record's `moved`, so their store is read from there (dev-api's storeOf, ext-api's).
//
// - One item per person, not per store: a store kept under a name derived before I2 (a GitHub principal's) is theirs
//   too, and is read after the one under their canonical name, key by key, as dev-api reads them today. So the copy
//   holds what a read before it answered.
// - The copy is made for everyone with a store, adopted or not. A person who has no record yet gets one on their first
//   visit with every kind moved (person-record.mjs), and then reads only the new place, so it must be filled already.
//   Their private namespace is made for it when there is none. `moved` changes only on an active record.
// - The newest save of each key wins (pm round 3 B1; pm N=24, M13), by migrateP2Newest against what this migration
//   last copied: the record kept on the new store itself (MIGRATE_P2_COPIED, pm N=26), carried forward on every apply
//   and left alone by restore, so it never ages out with the reports. A key saved only in the new store since is kept
//   and reported `kept-newer`; one changed in the old store since, after an Undo, is copied, and reported `replaced`
//   when the new store had changed it too. Both report both hashes.
// - apply refuses a store changed since the plan (M2); planning again makes it a new item. The old stores are never
//   written (M5) and are listed in the result's `kept`. restore takes `secrets` out of `moved` where apply put it in,
//   and leaves the copy, so a save made in the new place survives Undo and the next Finish.
// - drift(newest, deps): one /system/health line while an applied copy's old store no longer holds what was copied
//   (pm S8), `newest` being the newest kept report, `{ report, results }`, as server.mjs's health reads it.
//
// Values are copied as the Secret holds them (base64) and hashed so, as /system/counts hashes them, so M8 compares a
// faithful copy as equal. Reports name stores by uid, owners and values only by 16-hex sha256 prefixes (2.8).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP2Store` or
// `MIGRATE_P2_STORE_`. Everything outside is handed in (`deps`):
//   k8s(path, init)  the apiserver as dev-api, throwing with `status`
//   hash(text)       sha256, hex
//   users()          Rancher's users (`{ items }`), for a store under a name that is not a local principal
//   namespace        where the old stores are, dev-system
//   secretOwner      DEV_SECRET_OWNER, '' when unset: whose keys the sheet counts as becoming the adopted person's
//   reader           external-services-api's ServiceAccount, for a private namespace made here
import { personIdCanonical, personIdNamespace, personIdOf, PERSON_ID_STORE_SECRET } from '../person-id.mjs';
import {
  migrateP2Copied, migrateP2CopiedNext, migrateP2Newest, migrateP2Short, MIGRATE_P2_COPIED,
} from './migrate-p2.mjs';
import { migrateP2PersonRecords, migrateP2PersonRecordSet } from './migrate-p2-person.mjs';
import { personNamespaceEnsure } from './person-namespace.mjs';
import { personRecordActive, PERSON_RECORD_KINDS } from './person-record.mjs';

const MIGRATE_P2_STORE_NAME = 'secret-store';
const MIGRATE_P2_STORE_KIND = 'secrets';
/** What a write of this migration's says made it (2.6). */
export const MIGRATE_P2_STORE_BY = `migration:${ MIGRATE_P2_STORE_NAME }`;
/** The /system/health line while a copied store has changed in its old place since (2.8). */
export const MIGRATE_P2_STORE_DRIFT = 'secret-store: the old store changed after it was copied';
const MIGRATE_P2_STORE_DONE = ['applied', 'already'];

/**
 * Every person with a store in the old place: `{ userId, owner, sources: [uid], data: { key: base64 } }`, the store
 * under their canonical name first, so its keys win. Stores whose owner names nobody are counted in `unplaced`.
 */
async function migrateP2StoreOld(deps) {
  const namespace = deps.namespace || 'dev-system';
  const [list, users] = await Promise.all([
    deps.k8s(`/api/v1/namespaces/${ namespace }/secrets?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=secrets') }`),
    Promise.resolve().then(() => deps.users?.()).catch(() => null),
  ]);
  const { stores, unplaced } = migrateP2StoreGroup(list?.items || [], users);

  return { stores, unplaced: unplaced.length, users };
}

/**
 * The old stores (`secrets`, dev-system's) by the person each is copied to: `stores` as migrateP2StoreOld answers them,
 * and `unplaced`, those whose owner names nobody, which stay where they are. /system/counts counts by this too, so its
 * snapshot holds each key under the person a Finish copies it to, whatever of Finish is applied (N=31, N=34).
 */
export function migrateP2StoreGroup(secrets, users) {
  const people = new Map();
  const unplaced = [];

  for (const secret of secrets || []) {
    const name = String(secret?.metadata?.name || '');
    const named = String(secret?.metadata?.labels?.['dev.rancher.io/owner'] || '') || (name.startsWith('dev-secrets-') ? name.slice('dev-secrets-'.length) : '');
    const userId = personIdOf(named, users);

    if (!userId) {
      unplaced.push(secret);
      continue;
    }
    const owner = personIdCanonical(userId);

    people.set(userId, [...(people.get(userId) || []), { name, canonical: name === `dev-secrets-${ owner }`, secret }]);
  }
  const stores = [...people].sort(([a], [b]) => a.localeCompare(b)).map(([userId, held]) => {
    const ordered = held.sort((a, b) => Number(b.canonical) - Number(a.canonical) || a.name.localeCompare(b.name));
    const data = {};

    for (const { secret } of ordered) {
      for (const [key, value] of Object.entries(secret.data || {})) {
        if (!(key in data)) {
          data[key] = String(value);
        }
      }
    }

    return {
      userId, owner: personIdCanonical(userId), sources: ordered.map(({ secret }) => String(secret.metadata?.uid || '')), data,
    };
  });

  return { stores, unplaced };
}

/** A person's new store, `dev-u-<id>/secrets`, or null when there is none. */
async function migrateP2StoreTarget(k8s, userId) {
  return k8s(`/api/v1/namespaces/${ personIdNamespace(userId) }/secrets/${ PERSON_ID_STORE_SECRET }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

/** The plan: reads and writes nothing. */
async function migrateP2StorePlan(deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const { stores, unplaced, users } = await migrateP2StoreOld(deps);
  const named = String(deps.secretOwner || '').trim().replace(/^dev-secrets-/, '');
  const standing = named ? personIdOf(named, users) : stores.length === 1 ? stores[0].userId : '';
  const items = stores.map((store) => {
    const id = `${ MIGRATE_P2_STORE_KIND }:${ short(store.owner) }`;

    return {
      id,
      kind:     MIGRATE_P2_STORE_KIND,
      person:   short(store.owner),
      standing: store.userId === standing,
      sources:  store.sources,
      keys:     Object.fromEntries(Object.keys(store.data).sort().map((key) => [key, { from: short(store.data[key]) }])),
    };
  });

  return {
    items,
    counts: { stores: items.length, keys: items.reduce((n, item) => n + Object.keys(item.keys).length, 0) },
    notes:  [
      'The old stores stay where they are, unread once a record names secrets.',
      ...(unplaced ? [`${ unplaced } store${ unplaced === 1 ? '' : 's' } name${ unplaced === 1 ? 's' : '' } nobody on this Rancher, so ${ unplaced === 1 ? 'it is' : 'they are' } left where ${ unplaced === 1 ? 'it is' : 'they are' }.`] : []),
    ],
  };
}

/** The person's old stores as they are now, merged, or null when the item's person has none. */
async function migrateP2StoreNow(item, deps) {
  return (await migrateP2StoreOld(deps)).stores.find((s) => migrateP2Short(deps.hash, s.owner) === item.person) || null;
}

/** Add `secrets` to the record's `moved`, or take it out: true when the record changed. */
async function migrateP2StoreMoved(k8s, userId, on) {
  const { changed } = await migrateP2PersonRecordSet(k8s, userId, (record) => {
    if (!personRecordActive(record) || record.moved.includes(MIGRATE_P2_STORE_KIND) === on) {
      return null;
    }
    const moved = new Set(record.moved);

    moved[on ? 'add' : 'delete'](MIGRATE_P2_STORE_KIND);

    return { ...record, moved: PERSON_RECORD_KINDS.filter((kind) => moved.has(kind)) };
  });

  return changed;
}

async function migrateP2StoreApply(item, deps) {
  const short = (v) => migrateP2Short(deps.hash, v);
  const store = await migrateP2StoreNow(item, deps);

  // M2: a store changed since the plan is a new plan's, never written from this one.
  if (!store || Object.keys(store.data).length !== Object.keys(item.keys).length || Object.entries(item.keys).some(([key, k]) => !(key in store.data) || short(store.data[key]) !== k.from)) {
    return { state: 'failed', why: 'The store changed since the plan: plan again.' };
  }
  const { userId, owner } = store;

  await personNamespaceEnsure({
    k8s: deps.k8s, userId, owner, reader: deps.reader,
  });
  const target = await migrateP2StoreTarget(deps.k8s, userId);
  const copied = migrateP2Copied(target?.metadata);
  const units = {};
  const wrote = {};
  const keptNewer = {};
  const replaced = {};
  const acts = {};

  for (const [key, k] of Object.entries(item.keys)) {
    const there = target?.data?.[key] ? short(target.data[key]) : '';
    // What the last copy read is also what it wrote: the store's values are copied as they are.
    const rule = migrateP2Newest({ source: k.from, copied: copied[key] || '', target: there });

    acts[key] = { act: rule, source: k.from };
    if (rule === 'kept-newer') {
      keptNewer[key] = { target: there, source: k.from };
      continue;
    }
    if (rule === 'replaced') {
      replaced[key] = { target: there, source: k.from };
    }
    if (rule !== 'already') {
      units[key] = store.data[key];
    }
    wrote[key] = k.from;
  }
  const record = JSON.stringify(migrateP2CopiedNext(copied, acts));

  // The record is written with the values, or alone when only it moved: then the store is not the migration's write.
  if (Object.keys(units).length || record !== JSON.stringify(copied)) {
    const path = `/api/v1/namespaces/${ personIdNamespace(userId) }/secrets`;
    const meta = target?.metadata || {};
    const by = Object.keys(units).length ? { 'dev.rancher.io/written-by': MIGRATE_P2_STORE_BY } : {};
    const body = {
      apiVersion: 'v1',
      kind:       'Secret',
      type:       'Opaque',
      metadata:   {
        ...(target ? { resourceVersion: meta.resourceVersion } : {}),
        namespace:   personIdNamespace(userId),
        name:        PERSON_ID_STORE_SECRET,
        labels:      { ...(meta.labels || {}), 'dev.rancher.io/kind': MIGRATE_P2_STORE_KIND, 'dev.rancher.io/owner': owner },
        annotations: { ...(meta.annotations || {}), ...by, [MIGRATE_P2_COPIED]: record },
      },
      data: { ...(target?.data || {}), ...units },
    };

    await deps.k8s(target ? `${ path }/${ PERSON_ID_STORE_SECRET }` : path, { method: target ? 'PUT' : 'POST', body: JSON.stringify(body) });
    const back = await migrateP2StoreTarget(deps.k8s, userId);

    if (JSON.stringify(migrateP2Copied(back?.metadata)) !== record || Object.entries(units).some(([key, value]) => short(back?.data?.[key] ?? '') !== short(value))) {
      return { state: 'failed', why: 'The new store did not read back as written.', wrote };
    }
  }
  const moved = await migrateP2StoreMoved(deps.k8s, userId, true);

  return {
    state: Object.keys(units).length || moved ? 'applied' : 'already',
    wrote,
    moved,
    ...(Object.keys(keptNewer).length ? { keptNewer } : {}),
    ...(Object.keys(replaced).length ? { replaced } : {}),
    kept:  store.sources.map((uid) => `Secret uid ${ uid }`),
  };
}

/** The user id of the active record whose owner hashes to `person`, or ''. */
async function migrateP2StoreUserOf(deps, person) {
  const { records } = await migrateP2PersonRecords(deps.k8s);

  return [...records.values()].find((r) => personRecordActive(r) && migrateP2Short(deps.hash, r.owner) === person)?.userId || '';
}

/** Back to the old place: `secrets` out of `moved` where apply put it in. The copy and the record on it stay. */
async function migrateP2StoreRestore(item, deps, applied) {
  const userId = applied?.moved ? await migrateP2StoreUserOf(deps, item.person) : '';

  if (userId) {
    await migrateP2StoreMoved(deps.k8s, userId, false);
  }

  return { state: 'restored' };
}

/** Each key it planned is in the new store (M12). */
async function migrateP2StoreVerify(item, deps) {
  const userId = personIdOf((await migrateP2StoreNow(item, deps))?.owner) || await migrateP2StoreUserOf(deps, item.person);
  const target = userId ? await migrateP2StoreTarget(deps.k8s, userId) : null;
  const missing = Object.keys(item.keys).filter((key) => !target?.data?.[key]);

  if (!target) {
    return { ok: false, why: 'the new store is not there' };
  }

  return missing.length ? { ok: false, why: `${ missing.length } key${ missing.length === 1 ? '' : 's' } not there` } : { ok: true };
}

/** /system/health's line while an applied copy's old store holds something other than what was copied. */
async function migrateP2StoreDrift(newest, deps) {
  const done = (newest?.report?.items || []).filter((item) => MIGRATE_P2_STORE_DONE.includes(newest.results?.[item.id]?.state));

  if (!done.length) {
    return [];
  }
  const short = (v) => migrateP2Short(deps.hash, v);
  const { stores } = await migrateP2StoreOld(deps);
  const changed = done.filter((item) => {
    const store = stores.find((s) => short(s.owner) === item.person);
    const keys = Object.keys(store?.data || {});

    return !store || keys.length !== Object.keys(item.keys).length || keys.some((key) => short(store.data[key]) !== item.keys[key]?.from);
  });

  return changed.length ? [MIGRATE_P2_STORE_DRIFT] : [];
}

/** `secret-store`, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P2_STORE = {
  name:    MIGRATE_P2_STORE_NAME,
  title:   'Each secret store into its person\'s private namespace',
  label:   'Move each person\'s connections to a place of their own',
  plan:    migrateP2StorePlan,
  apply:   migrateP2StoreApply,
  restore: migrateP2StoreRestore,
  verify:  migrateP2StoreVerify,
  drift:   migrateP2StoreDrift,
  // The adopted person's connections, the tile "What becomes yours" counts: the standing store's keys.
  count:   (report) => ({ connections: Object.keys((report?.items || []).find((item) => item.standing)?.keys || {}).length }),
};
