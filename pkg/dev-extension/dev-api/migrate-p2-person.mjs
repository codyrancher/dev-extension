// Multi-user phase 2's migration `person-adopt` (P2.3; designs/multi-user/phase2-plan.md 0.3 item 2, 2.1 and 2.8):
// the person today's code already acts for gets a record, `dev-u-<id>/person`, whose places are where their data
// already is (person-record.mjs, personRecordLegacyPlaces) and which names the one agent pod. Nothing is copied:
// their notes, conversations, automations and artifacts are adopted in place.
//
// Who that is (0.3 item 2): the only store's person. R1 took the store DEV_SECRET_OWNER named first; R2 has no
// DEV_SECRET_OWNER (P2.15), so with two or more stores the plan names nobody, lists the candidates with nobody
// preselected, and apply refuses until the Finish sheet's pick (`deps.person`) names one. With no store, the
// administrator planning it (`deps.by`) is preselected (decision 15).
//   - A candidate is always an administrator, by a SubjectAccessReview as them (the check caller-class.mjs makes). A
//     store owner who is not one is never offered and keeps what is theirs, as a `new` item (design review R3-B2).
//     When no store owner can be offered, every administrator is, nobody is preselected and the hint says why (R4-S1).
//   - Someone with a record is offered only when it is a `restored` record this migration wrote, because a record is
//     never rewritten (person-record.mjs). So after an Undo the same person comes back with the same paths, and an
//     administrator who has made a home of their own since is not offered (design review R3-S1).
//   - One candidate is simply the one adopted: the sheet asks only when there are two or more, or when there is a
//     store and its owner cannot be offered, so the work's owner is never swapped for whoever is left unasked.
// apply makes the record through personEnsure's `adopt`, with `finishedBy` when someone else applied it (design S9);
// restore sets it `restored`, which reads as no record, so the legacy record of R1 is in force again and nothing is
// deleted. It is applied while an active record it wrote exists (2.8): `applied(deps)` reads the records.
//
// Every other owner found on stores, preference documents and AppInstance labels is a `new` item: they keep what is
// theirs, and apply does nothing for them (their record is made on their first visit, P2.2). The plan says `setup`
// when there is nothing to adopt, so the sheet takes its setup form and offers no Undo (design review R3-B1).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP2Person` or
// `MIGRATE_P2_PERSON_`. Everything outside is handed in (`deps`):
//   k8s(path, init)  the apiserver as dev-api, throwing with `status`
//   hash(text)       sha256, hex
//   users()          Rancher's users (`{ items }`)
//   review(spec)     a SubjectAccessReview's status
//   instances()      the AppInstances (`{ items }`), for their owner labels
//   apps()           Apps Plus's Apps (`{ items }`), for which AppInstances are workspaces (the Workspaces tile)
//   namespace        where the stores and preference documents are, dev-system
//   nothing()        whether there is nothing to adopt (server.mjs's rule for GET /me's `finish`)
//   owners()         the owners migration's deps, for whose each workspace, conversation and automation becomes (optional)
//   legacyNotes()    how many live notes the old place holds (optional); with owners(), what the sheet shows becoming
//                    theirs
//   mounts()         dev-api's own mounts, personRecordMounts of its Deployment
//   fs, reader       for personEnsure: the node, and external-services-api's ServiceAccount
//   by, person       the runner's: who planned or applied it (an owner name), and the sheet's pick (a user id)
import { personIdCanonical, personIdNamespace, personIdOf, personIdValid, PERSON_ID_RECORD } from '../person-id.mjs';
import { migrateP2Short } from './migrate-p2.mjs';
import { migrateP2OwnersWant, MIGRATE_P2_OWNERS_CLUSTER_WIDE } from './migrate-p2-owners.mjs';
import {
  personEnsure, personRecordActive, personRecordBody, personRecordLegacyPlaces, personRecordNamespaceTrusted, personRecordParse, personRecordsFrom,
  PERSON_RECORD_AGENT_POD, PERSON_RECORD_SELECTOR,
} from './person-record.mjs';

const MIGRATE_P2_PERSON_NAME = 'person-adopt';
/** The chooser's hint when no store owner can be offered (design review R4-S1); the sheet has its own otherwise. */
export const MIGRATE_P2_PERSON_HINT_ADMINS = 'Only administrators can be chosen for now.';
/** The administrator check: allowed `*` on `*`, as caller-class.mjs asks it. */
const MIGRATE_P2_PERSON_ADMIN = { verb: '*', group: '*', resource: '*' };
/** The groups every signed-in Rancher user has, which a review as them must carry to see what Rancher grants them. */
const MIGRATE_P2_PERSON_GROUPS = ['system:authenticated', 'system:cattle:authenticated'];

function migrateP2PersonFail(message) {
  return { state: 'failed', why: message };
}

async function migrateP2PersonGet(k8s, path) {
  return k8s(path).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

/** Every trusted record by user id, every state, and the private namespaces by name (person-record.mjs decides). */
export async function migrateP2PersonRecords(k8s) {
  const [configMaps, namespaces] = await Promise.all([
    k8s(`/api/v1/configmaps?labelSelector=${ encodeURIComponent(PERSON_RECORD_SELECTOR) }`),
    k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=person') }`),
  ]);

  return { records: personRecordsFrom(configMaps?.items || [], namespaces?.items || []), namespaces: new Set((namespaces?.items || []).map((ns) => ns?.metadata?.name)) };
}

/**
 * What makes an App a workspace's, as the page reads it (apps.ts appFrom): the label `dev.rancher.io/kind: workspace`
 * (config/constants.ts APP_KIND_LABEL, APP_KIND_WORKSPACE), or a name the workspace App went by
 * (LEGACY_WORKSPACE_APPS). This file cannot import the page's TypeScript, so a test holds these to it.
 */
export const MIGRATE_P2_PERSON_WORKSPACE_APPS = { label: 'dev.rancher.io/kind', value: 'workspace', legacy: ['rancher-workspace'] };

/**
 * Whether an AppInstance is a row of the Workspaces page (workspace-inventory.mjs isWorkspaceRow over the page's
 * Apps): its App is a workspace App, a name one went by, or gone. A dashboard preview or a share is not. `apps` is Apps
 * Plus's list of Apps.
 */
export function migrateP2PersonWorkspaceRow(instance, apps) {
  const { label, value, legacy } = MIGRATE_P2_PERSON_WORKSPACE_APPS;
  const name = String(instance?.spec?.app || '');
  const app = (apps?.items || []).find((a) => a?.metadata?.name === name);

  return legacy.includes(name) || !app || app.metadata?.labels?.[label] === value || legacy.includes(String(app.metadata?.name || ''));
}

/** The user person-adopt made active, or ''. */
function migrateP2PersonAdopted(records) {
  return [...records.values()].find((r) => personRecordActive(r) && r.adoptedBy === MIGRATE_P2_PERSON_NAME)?.userId || '';
}

/**
 * A record this migration wrote and an Undo restored: the only record its plan offers again, and its apply makes it
 * active again.
 */
export function migrateP2PersonReadopted(record) {
  return record?.adoptedBy === MIGRATE_P2_PERSON_NAME && record?.state === 'restored';
}

/**
 * The records whose own places a Finish's copies (person-docs, secret-store, automation-defs) merge into, of `records`
 * (a list or a Map): each active one, and while nobody is adopted, the one this migration restored, which its apply
 * makes active before any copy runs. A removed record is never one. /system/counts takes its snapshot's people from
 * here (N=30), so the count and the merge read the same places.
 */
export function migrateP2PersonMerged(records) {
  const list = [...(records instanceof Map ? records.values() : records || [])];
  const adopted = list.some((r) => personRecordActive(r) && r.adoptedBy === MIGRATE_P2_PERSON_NAME);

  return list.filter((r) => personRecordActive(r) || (!adopted && migrateP2PersonReadopted(r)));
}

/**
 * Change user `userId`'s record: `change(record)` answers the next record, or null for no change. Read, checked as
 * person-record.mjs checks one, and written back by its resourceVersion, so another migration writing the same record
 * at the same moment is read again rather than overwritten. Answers `{ changed, record }`; `record` null for none.
 */
export async function migrateP2PersonRecordSet(k8s, userId, change) {
  const namespace = personIdNamespace(userId);
  const path = `/api/v1/namespaces/${ namespace }/configmaps/${ PERSON_ID_RECORD }`;

  for (let tries = 0; tries < 3; tries++) {
    const [ns, configMap] = await Promise.all([migrateP2PersonGet(k8s, `/api/v1/namespaces/${ namespace }`), migrateP2PersonGet(k8s, path)]);
    const record = configMap && personRecordNamespaceTrusted(ns, userId) ? personRecordParse(configMap) : null;
    const next = record ? change(record) : null;

    if (!next) {
      return { changed: false, record };
    }
    const body = personRecordBody(next);

    body.metadata = {
      ...configMap.metadata, ...body.metadata, labels: { ...(configMap.metadata.labels || {}), ...body.metadata.labels }, resourceVersion: configMap.metadata.resourceVersion,
    };
    delete body.metadata.managedFields;
    try {
      await k8s(path, { method: 'PUT', body: JSON.stringify(body) });

      return { changed: true, record: next };
    } catch (e) {
      if (Number(e?.status) !== 409) {
        throw e;
      }
    }
  }
  throw new Error(`${ namespace }'s record kept changing while it was being written.`);
}

/** Whether user `userId` is an administrator: true, false, or null when the apiserver would not say. */
async function migrateP2PersonAdmin(review, userId) {
  try {
    return (await review({ user: userId, groups: MIGRATE_P2_PERSON_GROUPS, resourceAttributes: MIGRATE_P2_PERSON_ADMIN }))?.allowed === true;
  } catch {
    return null;
  }
}

/** A Rancher user who can sign in: not a system account (a `system://` principal) and not disabled. */
function migrateP2PersonSignsIn(user) {
  return personIdValid(user?.metadata?.name) && user?.enabled !== false && !(user?.principalIds || []).some((p) => String(p).startsWith('system://'));
}

/** The canonical owner a store, document or AppInstance names, by its owner label, else its name after `prefix`. */
function migrateP2PersonOwnerOf(object, prefix, users) {
  const named = String(object?.metadata?.labels?.['dev.rancher.io/owner'] || '') ||
    (prefix && String(object?.metadata?.name || '').startsWith(prefix) ? String(object.metadata.name).slice(prefix.length) : '');
  const id = personIdOf(named, users);

  return id ? personIdCanonical(id) : named ? '?' : '';
}

/**
 * How many notes a Strata database holds that its person lists: not the deleted ones, which /system/counts and M8's
 * compare still count (N=25).
 */
export function migrateP2PersonLiveNotes(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted = 0').get().n);
}

/** The owners migration's kinds that are tiles of the sheet's, by the same name. */
const MIGRATE_P2_PERSON_TILES = ['conversations', 'automations'];

/**
 * What the sheet shows becoming the person's (design 2.1's tiles), for `userId`, '' before the chooser's pick: only what
 * they take over (N=24). The notes in the old place; and each workspace, conversation and automation that is theirs
 * once the owners migration has run: one with no owner that its rule gives the adopted person, or one already theirs
 * by any name. Another person's owned records, and the notes in their own home, are never counted.
 */
async function migrateP2PersonAdopts(deps, { userId, users, instances }) {
  const maybe = (load) => Promise.resolve().then(load).catch(() => null);
  // `true` for what goes to whoever is adopted; else whether the owner it keeps or gets is this person.
  const theirs = (named) => (named ? !!userId && personIdOf(named, users) === userId : true);
  const [owners, apps] = await Promise.all([maybe(() => deps.owners?.()), maybe(() => deps.apps?.())]);
  const counts = { notes: await maybe(() => deps.legacyNotes?.()) };
  // The rows the Workspaces page lists (design review R2-F1): a preview or a share beside a workspace carries its
  // workspace label too, and is not one. Without the Apps nothing is said, rather than a number the page won't show.
  const workspaces = apps && (instances?.items || []).filter((i) => {
    const name = String(i?.metadata?.name || '');

    return name && i.metadata.labels?.['dev.rancher.io/workspace'] === name && !MIGRATE_P2_OWNERS_CLUSTER_WIDE.includes(name) && migrateP2PersonWorkspaceRow(i, apps);
  });

  // A's own, by any name of theirs. One with no owner is every person's to see, so it is nobody's to take over (R2-F1).
  counts.workspaces = workspaces && workspaces.filter((i) => {
    const owner = String(i.metadata.labels?.['dev.rancher.io/owner'] || '');

    return !!owner && theirs(owner);
  }).length;
  for (const kind of (owners?.kinds || []).filter((k) => MIGRATE_P2_PERSON_TILES.includes(k.kind))) {
    const records = await maybe(() => kind.list());

    counts[kind.kind] = records && records.filter((r) => theirs(String(r.owner || '') || String(migrateP2OwnersWant(r, owners)?.owner || ''))).length;
  }

  return Object.fromEntries(Object.entries(counts).filter(([, n]) => Number.isInteger(n) && n > 0));
}

/** The plan: reads and writes nothing. */
async function migrateP2PersonPlan(deps) {
  const { k8s, hash } = deps;
  const namespace = deps.namespace || 'dev-system';
  const maybe = (load) => Promise.resolve().then(load).catch(() => null);
  const [{ records, namespaces }, users, stores, prefs, instances] = await Promise.all([
    migrateP2PersonRecords(k8s),
    deps.users(),
    k8s(`/api/v1/namespaces/${ namespace }/secrets?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=secrets') }`),
    k8s(`/api/v1/namespaces/${ namespace }/configmaps?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=prefs') }`),
    maybe(() => deps.instances?.()),
  ]);
  const byId = new Map((users?.items || []).map((u) => [String(u?.metadata?.name || ''), u]));
  const notes = [];
  let unplaced = false;
  const ownerIds = (list, prefix) => (list?.items || []).map((o) => migrateP2PersonOwnerOf(o, prefix, users)).filter((owner) => {
    unplaced ||= owner === '?';

    return owner && owner !== '?';
  }).map((owner) => personIdOf(owner));
  const storeIds = [...new Set(ownerIds(stores, 'dev-secrets-'))].sort();
  const people = (ids) => [...new Set(ids)].filter((id) => byId.has(id) || records.has(id));
  const checked = new Map();
  const admin = async(id) => {
    if (!checked.has(id)) {
      checked.set(id, await migrateP2PersonAdmin(deps.review, id));
    }

    return checked.get(id);
  };
  // Offered: an administrator with no record, or with the restored record this migration wrote.
  const offerable = async(id) => {
    const record = records.get(id);

    return (await admin(id)) === true && (!record || migrateP2PersonReadopted(record));
  };
  const describe = (id) => {
    const user = byId.get(id);

    return {
      userId: id, name: String(user?.displayName || user?.username || records.get(id)?.displayName || id), username: String(user?.username || ''),
    };
  };
  const adopted = migrateP2PersonAdopted(records);
  let pool = [];
  let preselect = '';
  let hint = '';

  if (adopted) {
    // Applied already: the plan names who it is, and apply finds nothing to do.
    pool = [adopted];
    preselect = adopted;
    notes.push('Someone is adopted already: apply leaves their record as it is.');
  } else {
    const storeOffered = [];

    for (const id of people(storeIds)) {
      if (await offerable(id)) {
        storeOffered.push(id);
      }
    }
    if (storeOffered.length) {
      // 0.3 item 2, the only store: its person is then the one candidate, adopted without asking. With two or more,
      // nothing says whose the work is since DEV_SECRET_OWNER went (P2.15), so nobody is preselected.
      pool = storeOffered;
    } else {
      for (const user of (users?.items || []).filter(migrateP2PersonSignsIn)) {
        if (await offerable(user.metadata.name)) {
          pool.push(user.metadata.name);
        }
      }
      // A store is someone's data whether or not its owner can be named here: the presser is never preselected over it.
      if (storeIds.length || (stores?.items || []).length) {
        hint = MIGRATE_P2_PERSON_HINT_ADMINS;
        notes.push('No store owner is an administrator who can be chosen, so every administrator is offered and nobody is preselected.');
      } else {
        const presser = personIdOf(String(deps.by || ''), users);

        preselect = pool.includes(presser) ? presser : '';
      }
    }
  }
  pool = [...new Set(pool)].sort((a, b) => describe(a).name.localeCompare(describe(b).name) || a.localeCompare(b));
  const unknown = [...checked.values()].filter((v) => v === null).length;

  if (unknown) {
    notes.push(`${ unknown } administrator check${ unknown === 1 ? '' : 's' } could not be made, so ${ unknown === 1 ? 'that person is' : 'those people are' } not offered.`);
  }
  if (!pool.length) {
    notes.push('Nobody can be chosen: no administrator without a home of their own was found.');
  }
  // With the hint, whose the stores are is not anyone offered: even a lone administrator is a pick, never taken unasked.
  const asks = pool.length >= 2 || (!!hint && pool.length > 0);
  const chosen = pool.length === 1 && !hint ? pool[0] : preselect;
  const where = (id) => ({
    namespace: personIdNamespace(id), record: records.has(id), namespaceExists: namespaces.has(personIdNamespace(id)),
  });
  const adopt = {
    id:      'adopt',
    kind:    'adopt',
    ...(chosen ? describe(chosen) : { userId: '', name: '', username: '' }),
    ...(chosen ? where(chosen) : { namespace: '', record: false, namespaceExists: false }),
    choices: pool,
  };
  const others = people([...storeIds, ...ownerIds(prefs, 'dev-prefs-'), ...ownerIds(instances, '')]).filter((id) => id !== chosen).sort();

  if (unplaced) {
    notes.push('Some owner labels name nobody on this Rancher, so they are nobody\'s new item; the owners migration reads them.');
  }
  const adopts = await migrateP2PersonAdopts(deps, { userId: chosen, users, instances });

  return {
    items:      [adopt, ...others.map((id) => ({
      id: `new:${ migrateP2Short(hash, personIdCanonical(id)) }`, kind: 'new', ...describe(id), ...where(id),
    }))],
    candidates: asks ? pool.map((id) => ({ ...describe(id), preselected: id === preselect })) : [],
    hint:       asks ? hint : '',
    setup:      !adopted && !!(await maybe(() => deps.nothing?.())),
    adopts,
    counts:     { adopt: chosen ? 1 : 0, new: others.length },
    notes,
  };
}

/** Apply the `adopt` item for the person the sheet picked, else the one the plan named. */
async function migrateP2PersonAdopt(item, deps) {
  const userId = String(deps.person || item.userId || '');

  if (!userId) {
    return migrateP2PersonFail('Two or more people could be chosen, so apply needs the one chosen: `person`, their user id.');
  }
  if (!(item.choices || []).includes(userId)) {
    return migrateP2PersonFail(`${ userId } is not someone this plan offers: plan again.`);
  }
  const { records } = await migrateP2PersonRecords(deps.k8s);
  const adopted = migrateP2PersonAdopted(records);

  if (adopted) {
    return adopted === userId ? { state: 'already', userId } : migrateP2PersonFail('Someone else is adopted already: plan again.');
  }
  // Checked again here, not only when planned: a person who stopped being an administrator is not adopted.
  if ((await migrateP2PersonAdmin(deps.review, userId)) !== true) {
    return migrateP2PersonFail(`${ userId } is not an administrator now, so they are not adopted: plan again.`);
  }
  const mounts = (await deps.mounts()) || {};
  const users = await deps.users();
  const user = (users?.items || []).find((u) => u?.metadata?.name === userId);
  const by = String(deps.by || '');
  const finishedBy = by && personIdOf(by, users) !== userId ? by : '';
  const { record, wrote } = await personEnsure({
    k8s:         deps.k8s,
    fs:          deps.fs,
    userId,
    displayName: String(user?.displayName || user?.username || ''),
    adopt:       { ...personRecordLegacyPlaces(mounts), agentPod: PERSON_RECORD_AGENT_POD, finishedBy },
    reader:      deps.reader,
    mounts,
  });

  if (!personRecordActive(record)) {
    return migrateP2PersonFail(`${ personIdNamespace(userId) }/${ PERSON_ID_RECORD } is not active after it was written.`);
  }

  return { state: wrote.length ? 'applied' : 'already', userId, wrote };
}

/** Undo: the record this applied is set `restored`, which reads as no record. Nothing is deleted. */
async function migrateP2PersonRestore(item, deps, applied) {
  const userId = String(applied?.userId || item.userId || '');

  if (item.kind !== 'adopt' || !userId) {
    return { state: 'restored' };
  }
  await migrateP2PersonRecordSet(deps.k8s, userId, (record) => (record.adoptedBy === MIGRATE_P2_PERSON_NAME && record.state === 'active' ? { ...record, state: 'restored' } : null));

  return { state: 'restored', userId };
}

/** The `adopt` item's record is there and active (M12); a `new` item checks nothing. */
async function migrateP2PersonVerify(item, deps) {
  if (item.kind !== 'adopt') {
    return { ok: true };
  }
  const adopted = migrateP2PersonAdopted((await migrateP2PersonRecords(deps.k8s)).records);

  if (!adopted) {
    return { ok: false, why: 'no active record that this wrote' };
  }

  return !item.userId || adopted === item.userId || (item.choices || []).includes(adopted) ? { ok: true } : { ok: false, why: 'the active record is someone this plan did not offer' };
}

/** `person-adopt`, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P2_PERSON = {
  name:    MIGRATE_P2_PERSON_NAME,
  title:   'The existing person\'s record, with their data where it is',
  label:   'Say whose work and agent this is',
  plan:    migrateP2PersonPlan,
  apply:   (item, deps) => (item.kind === 'adopt' ? migrateP2PersonAdopt(item, deps) : { state: 'already', why: 'they keep what is theirs' }),
  restore: migrateP2PersonRestore,
  verify:  migrateP2PersonVerify,

  /** 2.8: applied while an active record this wrote exists, whatever the reports say. */
  async applied(deps) {
    return !!migrateP2PersonAdopted((await migrateP2PersonRecords(deps.k8s)).records);
  },

  count: (report) => ({ ...report?.adopts }),
};
