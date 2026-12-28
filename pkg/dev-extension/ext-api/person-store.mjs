// external-services-api reads one named person (multi-user phase 2, P2.5; designs/multi-user/phase2-plan.md 2.4, S18,
// I4): whose store a call's token comes from, where that person's GitHub store is kept, and which calls were made
// for whom.
//
// - personKey(owner): whom an owner name is, as one key, since dev-api names one person by more than one name (a page
//   by the store its names find, a loop by its person, a workspace by its label): their Rancher user id. A name that
//   is no user's is nobody.
// - storeOf(owner): the person's record (`dev-u-<id>/person`, read by name), then their store by name,
//   `dev-u-<id>/secrets`, once the record's `moved` names `secrets`. Nothing else: since R2 (P2.15, S18) this service
//   cannot list `dev-system`'s Secrets, so a person with no record, or a call that names nobody, reads no store.
// - dirOf(owner): the folder of their GitHub store, from the record's `githubStore` as this pod mounts it. The adopted
//   person keeps today's `.github-store`; anyone else has `<home>/github-store`, even before their record is made,
//   since that is where the record will point.
// - A record counts only in a namespace labeled for its user and in no project, as dev-api's person-record.mjs
//   (personRecordNamespaceTrusted) holds: a project owner can make a namespace of a free name and grant this account
//   a read in it, and a record planted there could point a person's calls at another person's folder.
// - called(service, owner): each GitHub, Jira and Confluence call, by person (a 16-hex sha256 prefix of their key),
//   and the ones made for nobody (I4).
// - extPersonGithub: one GitHub store per person, and what the routes call, which answers from the store of the
//   person the request names.
//
// R1's fallbacks went in R2: the `dev-system` LIST, the standing person (dev-api's env and header naming them, else the
// only store) and its folder, and a change stream that names nobody. `/system/credentials` still answers `borrowed`,
// every count 0, for a verifier that reads it.
//
// Inlined into server.mjs by scripts/gen-ext-api.mjs, so every top-level name starts with `extPerson` or
// `EXT_PERSON_`. The apiserver (`k8s`), whose user id an owner name is (`personOf`) and a hash are handed in.
import {
  personIdCanonical, personIdNamespace, PERSON_ID_RECORD, PERSON_ID_STORE_SECRET,
} from '../person-id.mjs';
import { failure } from './github-service.mjs';

/** Where this pod mounts the node's `.github-store` and the people's homes (ext-api-install.mjs). */
export const EXT_PERSON_STORE_MOUNT = '/github-store';
export const EXT_PERSON_USERS_MOUNT = '/dev-users';
/** node-folders.mjs's NODE_WORKSPACES, the same on every cluster: the adopted person's `.github-store` is under it. */
const EXT_PERSON_NODE_WORKSPACES = '/var/lib/rancher/dev-workspaces';
/** A record and a moved store are each read again after this; a call that missed its key reads again after the second. */
const EXT_PERSON_HOLD_MS = 60_000;
const EXT_PERSON_MISS_MS = 2_000;
/** What R1 borrowed and R2 deleted, as `borrowed` counted it (pm S7): each 0 since. */
export const EXT_PERSON_BORROWED = ['oldStore', 'legacyPlace', 'ownerlessStream', 'secretOwnerHeader'];
/** The services whose calls are a person's (I4). */
export const EXT_PERSON_SERVICES = ['github', 'jira', 'confluence'];
/** What a call that names nobody is answered: no token is read for it. */
export const EXT_PERSON_NOBODY = 'No person: this call names nobody, so it is made with nobody\'s token. dev-api names the person (x-dev-owner).';

/**
 * A person record, as far as this service reads one: `{ userId, active, adopted, moved, githubStore }`, or null when
 * the ConfigMap is not one, or its namespace is not the user's private one (labeled for them, in no project).
 */
export function extPersonRecord(configMap, namespace, userId) {
  const ns = namespace?.metadata || {};
  const project = 'field.cattle.io/projectId';

  if (!userId || ns.name !== personIdNamespace(userId) || ns.labels?.['dev.rancher.io/kind'] !== 'person' || ns.labels?.['dev.rancher.io/user'] !== userId ||
    ns.annotations?.[project] || ns.labels?.[project] || configMap?.metadata?.labels?.['dev.rancher.io/kind'] !== 'person-record' ||
    configMap?.metadata?.labels?.['dev.rancher.io/user'] !== userId) {
    return null;
  }
  let body;

  try {
    body = JSON.parse(String(configMap?.data?.['person.json'] || ''));
  } catch {
    return null;
  }
  if (body?.v !== 1 || body.userId !== userId || body.owner !== personIdCanonical(userId)) {
    return null;
  }

  return {
    userId,
    active:      body.state === 'active',
    adopted:     body.adoptedBy === 'person-adopt',
    moved:       Array.isArray(body.moved) ? body.moved.filter((kind) => typeof kind === 'string') : [],
    githubStore: String(body.paths?.githubStore || ''),
  };
}

/**
 * The items folder of a record's GitHub store as this pod mounts it, or '' when it is not one a record may name: the
 * node's `.github-store` for the adopted person alone (`today`, the folder this pod has kept it in), else
 * `<node root>/users/<their own id>/github-store`.
 */
export function extPersonStoreDir(record, today = `${ EXT_PERSON_STORE_MOUNT }/items`) {
  const at = String(record?.githubStore || '').replace(/\/+$/, '');

  // Only the user id is taken from a home's path, so nothing in it can point at another person's folder.
  if (!at.startsWith('/')) {
    return '';
  }
  if (at === `${ EXT_PERSON_NODE_WORKSPACES }/.github-store`) {
    return record.adopted ? today : '';
  }

  return at.endsWith(`/users/${ record.userId }/github-store`) ? `${ EXT_PERSON_USERS_MOUNT }/${ record.userId }/github-store/items` : '';
}

/**
 * The people, as this service reads them. Handed in: `k8s(path)` (throwing with `status`), `personOf(owner)` (a user
 * id or ''), `hash(text)` (sha256, hex), `dir` (today's items folder) and `now()`.
 */
export function extPersonStoresFor({
  k8s, personOf, hash, dir, now = () => Date.now(),
}) {
  const since = new Date(now()).toISOString();
  const byPerson = Object.fromEntries(EXT_PERSON_SERVICES.map((s) => [s, {}]));
  const personless = Object.fromEntries(EXT_PERSON_SERVICES.map((s) => [s, 0]));
  const records = new Map();
  const moved = new Map();
  // A 403 is a Role that does not grant the read (yet): read as nothing there, never as an error that stops a call.
  const get = (path) => k8s(path).catch((e) => ([403, 404].includes(Number(e?.status)) ? null : Promise.reject(e)));

  async function held(cache, key, fresh, load) {
    const kept = cache.get(key);

    if (kept && now() - kept.at < (fresh ? EXT_PERSON_MISS_MS : EXT_PERSON_HOLD_MS)) {
      return kept.value;
    }
    const value = await load();

    cache.set(key, { at: now(), value });

    return value;
  }

  /** User `userId`'s record, held a minute; null for none. */
  function recordOf(userId, fresh = false) {
    return held(records, userId, fresh, async() => {
      const namespace = personIdNamespace(userId);
      const [ns, configMap] = await Promise.all([get(`/api/v1/namespaces/${ namespace }`), get(`/api/v1/namespaces/${ namespace }/configmaps/${ PERSON_ID_RECORD }`)]);

      return configMap ? extPersonRecord(configMap, ns, userId) : null;
    });
  }

  /** Whom `owner` names: `{ key, userId }`, the key being their user id. Null for nobody. */
  async function personKey(owner) {
    const userId = owner ? await personOf(owner) : '';

    return userId ? { key: userId, userId } : null;
  }

  /** The store of the person `owner` names: `{ data }` of the Secret it is read from, or null. */
  async function storeOf(owner, fresh = false) {
    const who = await personKey(owner);
    const record = who ? await recordOf(who.userId, fresh) : null;

    return record?.active && record.moved.includes('secrets') ? held(moved, who.userId, fresh, () => get(`/api/v1/namespaces/${ personIdNamespace(who.userId) }/secrets/${ PERSON_ID_STORE_SECRET }`)) : null;
  }

  /** The items folder of `owner`'s GitHub store, or '' when the name is nobody's. */
  async function dirOf(owner) {
    const who = await personKey(owner);

    if (!who) {
      return '';
    }
    const record = await recordOf(who.userId);

    return (record?.active && extPersonStoreDir(record, dir)) || `${ EXT_PERSON_USERS_MOUNT }/${ who.userId }/github-store/items`;
  }

  return {
    personKey,
    storeOf,
    dirOf,
    /**
     * One outbound call of `service` (github, jira, confluence) made for `owner`, '' for nobody. Counted by whom the
     * name is, so one person named two ways is one count; answers once it is counted.
     */
    async called(service, owner) {
      if (!(service in personless)) {
        return;
      }
      if (!owner) {
        personless[service] += 1;

        return;
      }
      const who = await personKey(owner).catch(() => null);
      const key = hash(who?.key || owner).slice(0, 16);

      byPerson[service][key] = (byPerson[service][key] || 0) + 1;
    },
    /** /system/credentials' `borrowed`, with `since` (pm S7). */
    report: () => ({ since, ...Object.fromEntries(EXT_PERSON_BORROWED.map((kind) => [kind, 0])) }),
    /** /system/calls' `byPerson` and `personless`, since `since`. */
    calls: () => ({ since, byPerson: structuredClone(byPerson), personless: { ...personless } }),
  };
}

/** What the routes call of a person's GitHub store, each answered by the store of the person the request names. */
const EXT_PERSON_GITHUB_CALLS = [
  'list', 'detail', 'peek', 'status', 'write', 'refresh', 'mark', 'viewer', 'rest', 'graphql', 'raw', 'ci', 'ciDetail', 'ciLog', 'dependabot',
  'dependabotContext',
];

/**
 * One GitHub store per person, made by `make(owner, dir)` (a githubService whose every call runs as `owner`), and the
 * service the routes call. Keyed by personKey, since dev-api names one person more than one way and two stores on one
 * folder would each overwrite the other's files. A store is made on the first call for its person and made again if
 * their folder moves (Finish adopts them); its loops start on the first call that is not only for the token. `asking()`
 * is the request being served.
 */
export function extPersonGithub({ people, make, asking }) {
  const stores = new Map();

  async function storeFor(owner, loops = true) {
    const who = owner ? await people.personKey(owner) : null;
    const dir = who ? await people.dirOf(owner) : '';

    if (!dir) {
      throw failure(400, owner ? `No person: ${ owner } is not a Rancher user here.` : EXT_PERSON_NOBODY);
    }
    // Nothing awaits from here on, so two first calls for one person cannot both make a store.
    let held = stores.get(who.key);

    if (held?.dir !== dir) {
      held?.service.stop();
      held = { dir, service: make(owner, dir), started: false };
      stores.set(who.key, held);
    }
    if (loops && !held.started) {
      held.started = true;
      held.service.start();
    }

    return held.service;
  }

  /** The person the request being served names, or the refusal of a call that names nobody (S18). */
  function named() {
    const owner = String(asking().owner || '');

    if (!owner) {
      throw failure(400, EXT_PERSON_NOBODY);
    }

    return owner;
  }

  const service = Object.fromEntries(EXT_PERSON_GITHUB_CALLS.map((call) => [call, async(...args) => (await storeFor(named()))[call](...args)]));

  return {
    ...service,
    wanted: async(body) => (await storeFor(named())).wanted(body),
    /** The change stream of the person the request names (ext-http.mjs refuses one that names nobody). */
    stream(send, ended = () => {}) {
      let close = null;
      let closed = false;

      Promise.resolve().then(() => storeFor(named())).then((one) => {
        if (!closed) {
          close = one.stream(send, ended);
        }
      }, () => ended());

      return () => {
        closed = true;
        close?.();
      };
    },
    // The token itself, for a workspace's credential helper (credential-service.mjs): held in the person's store's
    // cache, so `tokens` below has it and no other answer can carry it. A name that is nobody's has none.
    async token(owner) {
      const one = owner ? await storeFor(owner, false).catch((e) => (e.status === 400 ? null : Promise.reject(e))) : null;

      return one ? one.token(owner) : '';
    },
    tokens: () => [...stores.values()].flatMap((held) => held.service.tokens()),
    // Each person's loops start with their first call, so there is nothing to start for nobody.
    start:  () => {},
    stop:   () => stores.forEach((held) => held.service.stop()),
  };
}
