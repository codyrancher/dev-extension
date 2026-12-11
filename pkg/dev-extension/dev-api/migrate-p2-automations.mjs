// Multi-user phase 2's migration `automation-defs` (designs/multi-user/phase2-plan.md P2.3 and 2.8): each automation
// definition, a dev-system ConfigMap labeled dev.rancher.io/kind=agent, copied into its owner's private namespace as
// `dev-u-<id>/automation-<name>`, and then `automations` added to that person's record's `moved`, so their
// definitions are read from there. The old ConfigMaps stay, unread (M5).
//
// Finish plans every entry before it applies any (2.8), so this plan is made before person-adopt has written a record
// and before `owners` has labeled a definition. A plan therefore names each definition by uid with what its data hashes
// to, and each owner only as far as its label already says; apply reads the owner label `owners` left and the record
// person-adopt made. One `moved` item per owner follows the copies: a person's reads move only once every definition
// of theirs is in the new place. The adopted person always has one, so their reads move even with nothing to copy.
//
// - apply (one copy): refuses a definition changed or gone since the plan (M2); writes the copy with the owner label,
//   `written-by: migration:automation-defs` and the hash it wrote (MIGRATE_P2_AUTOMATIONS_WROTE); compares hashes. Over
//   an existing copy the newest save wins, by migrateP2Newest against that hash (pm round 3 B1; pm N=24, M13): a copy
//   the person has saved since is kept and reported `kept-newer`; a definition changed in the old place since, after
//   an Undo, is copied, and reported `replaced` when the copy had changed too. Both report both hashes. Its result
//   keeps the old ConfigMap in `kept`.
// - restore: a copy is left where it is, so a save made in the new place survives Undo and a second Finish; a `moved`
//   item takes `automations` out of the records it put it in.
// - verify (M12): the copy is there with its owner label; the record still names `automations`.
//
// Reports name owners only as 16-hex sha256 prefixes and values only by their hashes (2.8). Inlined into server.mjs
// by gen-dev-api.mjs, so every top-level name starts with `migrateP2Automations` or `MIGRATE_P2_AUTOMATIONS_`.
// Everything outside is handed in (`deps`):
//   k8s(path, init)  the apiserver as dev-api, throwing with `status` (404 when absent)
//   hash(text)       sha256, hex
//   users()          Rancher's users (`{ items }`), for an owner label that is not a local principal
//   namespace        where the definitions are, dev-system

import { personIdCanonical, personIdNamespace, personIdOf, PERSON_ID_RECORD } from '../person-id.mjs';
import { migrateP1Canonical } from './migrate-p1.mjs';
import { migrateP2Newest, migrateP2Short } from './migrate-p2.mjs';
import {
  personRecordActive, personRecordBody, personRecordNamespaceTrusted, personRecordParse, personRecordsFrom, PERSON_RECORD_KINDS,
  PERSON_RECORD_SELECTOR,
} from './person-record.mjs';

const MIGRATE_P2_AUTOMATIONS_NAME = 'automation-defs';
const MIGRATE_P2_AUTOMATIONS_KIND = 'automations';
const MIGRATE_P2_AUTOMATIONS_SELECTOR = 'dev.rancher.io/kind=agent';
const MIGRATE_P2_AUTOMATIONS_OWNER = 'dev.rancher.io/owner';
const MIGRATE_P2_AUTOMATIONS_WRITTEN_BY = 'dev.rancher.io/written-by';
/** The hash of the data this migration last wrote into a copy: a copy whose data still hashes to it is untouched. */
export const MIGRATE_P2_AUTOMATIONS_WROTE = 'dev.rancher.io/migrated-hash';
/** `moved:` plus this is the item for whoever person-adopt adopts, whom a plan made before it cannot name. */
const MIGRATE_P2_AUTOMATIONS_ADOPTED = 'adopted';

/** An automation's name: its `dev.rancher.io/agent` label, else its ConfigMap's name without `dev-agent-`. */
function migrateP2AutomationsName(configMap) {
  const meta = configMap?.metadata || {};

  return String(meta.labels?.['dev.rancher.io/agent'] || String(meta.name || '').replace(/^dev-agent-/, ''));
}

/**
 * Where a definition is copied (N=31): its `name`, its copy's `target` ('' when it cannot be one, and it stays where it
 * is) and its `owner`, canonical, '' for none, which is the person person-adopt adopts. The plan's rule, which
 * /system/counts counts by too, so its snapshot names each automation as the copy will, whatever of Finish is applied.
 */
export function migrateP2AutomationsPlace(configMap, users) {
  const name = migrateP2AutomationsName(configMap);

  return { name, target: migrateP2AutomationsTarget(name), owner: migrateP2AutomationsOwner(configMap, users) };
}

/** The copy's name in the private namespace: a ConfigMap name, so a definition named otherwise is not planned. */
export function migrateP2AutomationsTarget(name) {
  const target = `automation-${ name }`;

  return /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(target) && target.length <= 253 ? target : '';
}

/** A ConfigMap's data as one hash: what the plan saw, what a copy holds, compared key by key. */
function migrateP2AutomationsDataHash(hash, data) {
  return migrateP2Short(hash, migrateP1Canonical(data || {}));
}

/** The canonical owner a definition's label names, or '' when it has none or names nobody. */
function migrateP2AutomationsOwner(configMap, users) {
  const id = personIdOf(configMap?.metadata?.labels?.[MIGRATE_P2_AUTOMATIONS_OWNER], users);

  return id ? personIdCanonical(id) : '';
}

async function migrateP2AutomationsGet(k8s, path) {
  try {
    return await k8s(path);
  } catch (e) {
    if (Number(e?.status) === 404) {
      return null;
    }
    throw e;
  }
}

/** Every trusted person record, by user id (person-record.mjs decides which ConfigMaps are records). */
async function migrateP2AutomationsRecords(k8s) {
  const [configMaps, namespaces] = await Promise.all([
    k8s(`/api/v1/configmaps?labelSelector=${ encodeURIComponent(PERSON_RECORD_SELECTOR) }`),
    k8s(`/api/v1/namespaces?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=person') }`),
  ]);

  return personRecordsFrom(configMaps?.items || [], namespaces?.items || []);
}

/** The user id of the record person-adopt made active, or ''. */
function migrateP2AutomationsAdopted(records) {
  return [...records.values()].find((r) => personRecordActive(r) && r.adoptedBy === 'person-adopt')?.userId || '';
}

/**
 * Add `automations` to user `userId`'s record's `moved`, or take it out: the record read, checked as person-record.mjs
 * checks one (its namespace in no project and labeled for the user), and written back by its resourceVersion, so a
 * copy migration writing the same record at the same moment is read again rather than overwritten.
 */
export async function migrateP2AutomationsMoved(k8s, userId, on) {
  const namespace = personIdNamespace(userId);
  const path = `/api/v1/namespaces/${ namespace }/configmaps/${ PERSON_ID_RECORD }`;

  for (let tries = 0; tries < 3; tries++) {
    const [ns, configMap] = await Promise.all([migrateP2AutomationsGet(k8s, `/api/v1/namespaces/${ namespace }`), migrateP2AutomationsGet(k8s, path)]);
    const record = configMap ? personRecordParse(configMap) : null;

    if (!record || !personRecordNamespaceTrusted(ns, userId) || !personRecordActive(record)) {
      return { changed: false, active: false };
    }
    if (record.moved.includes(MIGRATE_P2_AUTOMATIONS_KIND) === on) {
      return { changed: false, active: true };
    }
    const moved = new Set(record.moved);

    if (on) {
      moved.add(MIGRATE_P2_AUTOMATIONS_KIND);
    } else {
      moved.delete(MIGRATE_P2_AUTOMATIONS_KIND);
    }
    const body = personRecordBody({ ...record, moved: PERSON_RECORD_KINDS.filter((kind) => moved.has(kind)) });

    body.metadata = {
      ...configMap.metadata, ...body.metadata, labels: { ...(configMap.metadata.labels || {}), ...body.metadata.labels }, resourceVersion: configMap.metadata.resourceVersion,
    };
    delete body.metadata.managedFields;
    try {
      await k8s(path, { method: 'PUT', body: JSON.stringify(body) });

      return { changed: true, active: true };
    } catch (e) {
      if (Number(e?.status) !== 409) {
        throw e;
      }
    }
  }
  throw new Error(`${ namespace }'s record kept changing while automations was being ${ on ? 'added to' : 'taken out of' } moved.`);
}

/** The plan: reads and writes nothing. */
async function migrateP2AutomationsPlan(deps) {
  const { k8s, hash } = deps;
  const namespace = deps.namespace || 'dev-system';
  const [list, users] = await Promise.all([
    k8s(`/api/v1/namespaces/${ namespace }/configmaps?labelSelector=${ encodeURIComponent(MIGRATE_P2_AUTOMATIONS_SELECTOR) }`),
    Promise.resolve().then(() => deps.users?.()).catch(() => null),
  ]);
  const copies = [];
  const skipped = [];
  const owners = new Map();

  for (const configMap of [...(list?.items || [])].sort((a, b) => String(a.metadata?.name).localeCompare(String(b.metadata?.name)))) {
    const { name, target, owner } = migrateP2AutomationsPlace(configMap, users);

    if (!target) {
      skipped.push(`${ namespace }/${ configMap.metadata?.name }: "${ name }" cannot be a ConfigMap's name, so it is left where it is.`);
      continue;
    }
    const ownerKey = owner ? migrateP2Short(hash, owner) : '';

    copies.push({
      id:        `automation:${ configMap.metadata.uid }`,
      kind:      MIGRATE_P2_AUTOMATIONS_KIND,
      uid:       String(configMap.metadata.uid || ''),
      source:    `${ namespace }/${ configMap.metadata.name }`,
      name,
      target,
      owner:     ownerKey,
      hash:      migrateP2AutomationsDataHash(hash, configMap.data),
      agentJson: migrateP2Short(hash, configMap.data?.['agent.json'] ?? ''),
    });
    if (ownerKey) {
      owners.set(ownerKey, [...(owners.get(ownerKey) || []), copies.at(-1).id]);
    }
  }
  const moved = [
    {
      id: `moved:${ MIGRATE_P2_AUTOMATIONS_ADOPTED }`, kind: 'moved', owner: '', copies: copies.filter((c) => !c.owner).map((c) => c.id),
    },
    ...[...owners].sort(([a], [b]) => a.localeCompare(b)).map(([owner, ids]) => ({
      id: `moved:${ owner }`, kind: 'moved', owner, copies: ids,
    })),
  ];

  return {
    items:  [...copies, ...moved],
    counts: { automations: copies.length, people: moved.length },
    notes:  [
      `${ namespace }/dev-agent-defaults holds the CLI defaults, not an automation, and has no ${ MIGRATE_P2_AUTOMATIONS_SELECTOR } label: person-docs moves it.`,
      'A definition with no owner label is planned for the person person-adopt adopts, whom the owners migration gives it to before this one applies.',
      'The old ConfigMaps stay where they are, unread once a record names automations.',
      ...skipped,
    ],
  };
}

/** Whose a definition is now: its owner label as `owners` left it, as a user id, or ''. */
function migrateP2AutomationsUserOf(configMap, users) {
  return personIdOf(migrateP2AutomationsOwner(configMap, users));
}

/** Apply one copy. */
async function migrateP2AutomationsCopy(item, deps) {
  const { k8s, hash } = deps;
  const [namespace, sourceName] = item.source.split('/');
  const source = await migrateP2AutomationsGet(k8s, `/api/v1/namespaces/${ namespace }/configmaps/${ sourceName }`);

  if (!source || String(source.metadata?.uid) !== item.uid || migrateP2AutomationsDataHash(hash, source.data) !== item.hash) {
    return { id: item.id, state: 'failed', why: `${ item.source } changed or went since the plan: plan again.` };
  }
  const users = await Promise.resolve().then(() => deps.users?.()).catch(() => null);
  const userId = migrateP2AutomationsUserOf(source, users);

  if (!userId) {
    return { id: item.id, state: 'failed', why: `${ item.source } has no owner yet: the owners migration gives it one, then apply this again.` };
  }
  const records = await migrateP2AutomationsRecords(k8s);

  if (!personRecordActive(records.get(userId))) {
    return { id: item.id, state: 'failed', why: `${ item.source }'s owner has no record yet: person-adopt makes it, then apply this again.` };
  }
  const owner = personIdCanonical(userId);
  const into = personIdNamespace(userId);
  const path = `/api/v1/namespaces/${ into }/configmaps`;
  const copy = await migrateP2AutomationsGet(k8s, `${ path }/${ item.target }`);
  const kept = [{ what: item.source }];
  const body = (existing) => ({
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      ...(existing ? { resourceVersion: existing.metadata.resourceVersion } : {}),
      namespace:   into,
      name:        item.target,
      labels:      {
        ...(existing?.metadata?.labels || {}), 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': item.name, [MIGRATE_P2_AUTOMATIONS_OWNER]: owner,
      },
      annotations: {
        ...(existing?.metadata?.annotations || {}), [MIGRATE_P2_AUTOMATIONS_WRITTEN_BY]: `migration:${ MIGRATE_P2_AUTOMATIONS_NAME }`, [MIGRATE_P2_AUTOMATIONS_WROTE]: item.hash,
      },
    },
    data: { ...(source.data || {}) },
  });

  let replaced = null;

  if (copy) {
    const held = migrateP2AutomationsDataHash(hash, copy.data);
    // What the last copy wrote is what it read: a definition's data is copied whole. A person's save keeps the hash.
    const copied = String(copy.metadata?.annotations?.[MIGRATE_P2_AUTOMATIONS_WROTE] || '');
    const rule = migrateP2Newest({ source: item.hash, copied, target: held });

    // The same data under the wrong owner label is still written over: a copy is only ever read as its label says.
    if (rule === 'already' && copy.metadata?.labels?.[MIGRATE_P2_AUTOMATIONS_OWNER] === owner) {
      // Both places came to hold this definition since the last copy: it is the one copied now, or a later save in the
      // new place alone would be judged against the older hash and lose to this one at the next Finish.
      if (copied !== item.hash) {
        await k8s(`${ path }/${ item.target }`, {
          method: 'PUT', body: JSON.stringify({ ...copy, metadata: { ...copy.metadata, annotations: { ...copy.metadata.annotations, [MIGRATE_P2_AUTOMATIONS_WROTE]: item.hash } } }),
        });
      }

      return {
        id: item.id, state: 'already', target: `${ into }/${ item.target }`, kept,
      };
    }
    if (rule === 'kept-newer') {
      return {
        id: item.id, state: 'already', why: 'kept-newer', hashes: { source: item.hash, target: held }, target: `${ into }/${ item.target }`, kept,
      };
    }
    replaced = rule === 'replaced' ? { why: 'replaced', hashes: { source: item.hash, target: held } } : null;
    await k8s(`${ path }/${ item.target }`, { method: 'PUT', body: JSON.stringify(body(copy)) });
  } else {
    await k8s(path, { method: 'POST', body: JSON.stringify(body(null)) });
  }
  const written = await migrateP2AutomationsGet(k8s, `${ path }/${ item.target }`);

  if (migrateP2AutomationsDataHash(hash, written?.data) !== item.hash || written?.metadata?.labels?.[MIGRATE_P2_AUTOMATIONS_OWNER] !== owner) {
    return { id: item.id, state: 'failed', why: `${ into }/${ item.target } does not hold what was copied into it.` };
  }

  return {
    id: item.id, state: 'applied', ...replaced, target: `${ into }/${ item.target }`, kept,
  };
}

/** The user ids a `moved` item is for, now: the adopted person, or the owners its copies' definitions name. */
async function migrateP2AutomationsMovedUsers(item, deps, records) {
  if (!item.owner) {
    const adopted = migrateP2AutomationsAdopted(records);

    return adopted ? [adopted] : [];
  }
  const users = await Promise.resolve().then(() => deps.users?.()).catch(() => null);
  const ids = new Set();

  for (const configMap of (await deps.k8s(`/api/v1/namespaces/${ deps.namespace || 'dev-system' }/configmaps?labelSelector=${ encodeURIComponent(MIGRATE_P2_AUTOMATIONS_SELECTOR) }`))?.items || []) {
    const owner = migrateP2AutomationsOwner(configMap, users);

    if (owner && migrateP2Short(deps.hash, owner) === item.owner) {
      ids.add(personIdOf(owner));
    }
  }

  return [...ids];
}

/** Apply one `moved` item: every copy of theirs must be in place first. */
async function migrateP2AutomationsMove(item, deps) {
  const records = await migrateP2AutomationsRecords(deps.k8s);
  const userIds = await migrateP2AutomationsMovedUsers(item, deps, records);

  if (!userIds.length) {
    return { id: item.id, state: 'already', why: item.owner ? 'nobody has these definitions now' : 'nobody was adopted' };
  }
  const users = await Promise.resolve().then(() => deps.users?.()).catch(() => null);
  const list = (await deps.k8s(`/api/v1/namespaces/${ deps.namespace || 'dev-system' }/configmaps?labelSelector=${ encodeURIComponent(MIGRATE_P2_AUTOMATIONS_SELECTOR) }`))?.items || [];
  const changed = [];

  for (const userId of userIds) {
    if (!personRecordActive(records.get(userId))) {
      return { id: item.id, state: 'failed', why: 'their record is not active: person-adopt makes it, then apply this again.' };
    }
    for (const configMap of list.filter((c) => migrateP2AutomationsUserOf(c, users) === userId)) {
      const target = migrateP2AutomationsTarget(migrateP2AutomationsName(configMap));

      if (target && !(await migrateP2AutomationsGet(deps.k8s, `/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/${ target }`))) {
        return { id: item.id, state: 'failed', why: `${ configMap.metadata.name } is not copied yet, so their automations are still read where they are.` };
      }
    }
    if ((await migrateP2AutomationsMoved(deps.k8s, userId, true)).changed) {
      changed.push(userId);
    }
  }

  return changed.length ? { id: item.id, state: 'applied', users: changed } : { id: item.id, state: 'already' };
}

/** The migration, as migrate-p1.mjs's runner takes one; server.mjs adds `deps`. */
export const MIGRATE_P2_AUTOMATIONS = {
  name:  MIGRATE_P2_AUTOMATIONS_NAME,
  title: 'Automation definitions into each owner\'s private namespace',
  label: 'Move automations to their owner\'s own place',
  plan:  migrateP2AutomationsPlan,

  async apply(item, deps) {
    return item.kind === 'moved' ? migrateP2AutomationsMove(item, deps) : migrateP2AutomationsCopy(item, deps);
  },

  async restore(item, deps, applied) {
    if (item.kind !== 'moved') {
      return { id: item.id, state: 'restored', why: 'the copy stays, so a save made there is kept for the next Finish' };
    }
    for (const userId of applied?.users || []) {
      await migrateP2AutomationsMoved(deps.k8s, userId, false);
    }

    return { id: item.id, state: 'restored' };
  },

  async verify(item, deps) {
    const records = await migrateP2AutomationsRecords(deps.k8s);

    if (item.kind === 'moved') {
      const userIds = await migrateP2AutomationsMovedUsers(item, deps, records);

      return userIds.every((id) => records.get(id)?.moved?.includes(MIGRATE_P2_AUTOMATIONS_KIND))
        ? { ok: true } : { ok: false, why: 'a record no longer names automations' };
    }
    const [namespace, name] = item.source.split('/');
    const source = await migrateP2AutomationsGet(deps.k8s, `/api/v1/namespaces/${ namespace }/configmaps/${ name }`);
    const users = await Promise.resolve().then(() => deps.users?.()).catch(() => null);
    const userId = source ? migrateP2AutomationsUserOf(source, users) : '';
    const copy = userId ? await migrateP2AutomationsGet(deps.k8s, `/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/${ item.target }`) : null;

    return copy?.metadata?.labels?.[MIGRATE_P2_AUTOMATIONS_OWNER] === personIdCanonical(userId) ? { ok: true } : { ok: false, why: 'the copy is not where apply left it' };
  },

  count(report) {
    return { automations: (report?.items || []).filter((item) => item.kind === MIGRATE_P2_AUTOMATIONS_KIND).length };
  },
};
