// A person's record, private namespace and home (multi-user phase 2, plan 2.1; spec 2.2).
//
// Phase 1 gave each person a private namespace, `dev-u-<Rancher user id>`, holding only their workspace token. Phase 2
// says there who the person is and where their data lives: the ConfigMap `dev-u-<id>/person`, one key `person.json`.
// Every per-person read in dev-api asks it for a folder, rather than assuming the one folder everybody shared.
//
// - Paths are written as the node sees them, because they outlive any one pod's mounts. Each service maps them to its
//   own mounts (personRecordPaths): dev-api's `/dev-workspaces`, `/agent-workspace` and `/dev-users`.
// - Whoever set Workbench up (`adopt`) has the places that were there first: their notes in `<workspaces>/.strata`, and
//   so on, and the agent's folder as their home. Anyone after them gets a home of their own, `<node root>/users/<id>/`.
// - A removal can keep the folders, and takes the records. So whose the first places are is also kept beside them
//   (PERSON_RECORD_OWNER_FILE), for the setup that finds them (personRecordEarlier).
// - `state` is `active`, `removed` or `restored`. Only `active` is a record: Undo marked the adopted record `restored`
//   rather than deleting it, so nothing is lost and the next setup brings back the same paths.
// - A record is only ever made with everything it points at already there (the namespace, both Roles, the home), so a
//   record that exists can be used at once, and a failure part way leaves no record and is tried again by the next call.
// - Once written, a record's `home`, `paths`, `parts` and `agentPod` never change here, whatever its state. A record
//   that started fresh where an older one was set aside would hide that person's notes behind an empty notebook.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personRecord`, `PERSON_RECORD_` or
// `person` + a verb. The apiserver (`k8s(path, init)`, throwing with `status`) and `fs` are handed in.
import {
  personIdCanonical, personIdNamespace, personIdValid, PERSON_ID_NAMESPACE_PREFIX, PERSON_ID_RECORD,
} from '../person-id.mjs';
import { personNamespaceEnsure } from './person-namespace.mjs';

/** The record's kind label, which the informer selects by. */
export const PERSON_RECORD_KIND = 'person-record';
/** The informer's label selector for records. */
export const PERSON_RECORD_SELECTOR = `dev.rancher.io/kind=${ PERSON_RECORD_KIND }`;
/** The one data key the record is kept under. */
export const PERSON_RECORD_KEY = 'person.json';
/** Where dev-api (and external-services-api) mount each folder of the node: node-folders.mjs's names for them. */
export const PERSON_RECORD_MOUNTS = { agent: '/agent-workspace', workspaces: '/dev-workspaces', users: '/dev-users' };
/** The agent pod an adopted person's record names, until phase 3 gives each person one of their own. */
export const PERSON_RECORD_AGENT_POD = 'dev-agents/agent';
/** The kinds of data a copy migration moves into the private namespace, as `moved` names them. */
export const PERSON_RECORD_KINDS = ['secrets', 'prefs', 'docs', 'automations'];
/**
 * The person's parts of their artifacts folder, which also holds every workspace's own (pm S11): the Assistant, the
 * Jira change log, Dependabot reviews, each bug's triage and each pull request's review.
 */
export const PERSON_RECORD_PARTS = ['.assistant', '.jira', '.dependabot', 'jira-*', '*-pr-*/review'];
/** The folders of a new home. `scratch` has no key in `paths`: it is the person's, for anything of their own. */
export const PERSON_RECORD_HOME_DIRS = ['strata', 'automations', 'artifacts', 'github-store', 'scratch'];
/** Who owns a home on the node: the agent's and the workspaces' user, so their pods can use it as it is. */
export const PERSON_RECORD_UID = 1000;

/** Beside the trees, which skip a dotted name: `{ userId, version, at }`, whose the first places are (personRecordEarlier). */
export const PERSON_RECORD_OWNER_FILE = '.workbench-owner.json';

const PERSON_RECORD_STATES = ['active', 'removed', 'restored'];
const PERSON_RECORD_PATH_KEYS = ['notes', 'automations', 'artifacts', 'githubStore'];
/** What a removal wrote on a record (access-people.mjs), let go when it is active again: a later one may know neither who nor why. */
export const PERSON_RECORD_NOT_REMOVED = {
  removedBy: '', removedByName: '', removedReason: '', removedAt: '',
};
/** Who gave and who removed the person's access; only what is there is read. */
const PERSON_RECORD_ACCESS = ['givenBy', 'givenAt', ...Object.keys(PERSON_RECORD_NOT_REMOVED)];
/** Rancher's project annotation and label: a namespace carrying either is in a project, where its members can write. */
const PERSON_RECORD_PROJECT = 'field.cattle.io/projectId';
const PERSON_RECORD_LABEL_VALUE = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;

function personRecordFail(status, message) {
  return Object.assign(new Error(message), { status });
}

/** An absolute path with no `..`: a record never points outside where it says. */
function personRecordAbsolute(value) {
  const text = String(value || '');

  return text.startsWith('/') && !text.split('/').includes('..') ? text.replace(/\/+$/, '') || '/' : '';
}

/**
 * The places of a person adopted from before (plan 0.3 item 3): their data where it already is, the agent's folder as
 * their home. `mounts` is personRecordMounts' map; a place whose folder is not mounted here is ''.
 */
export function personRecordLegacyPlaces(mounts) {
  const node = (mount) => Object.keys(mounts || {}).find((path) => mounts[path] === mount) || '';
  const workspaces = node(PERSON_RECORD_MOUNTS.workspaces);
  const under = (name) => (workspaces ? `${ workspaces }/${ name }` : '');

  return {
    home:  node(PERSON_RECORD_MOUNTS.agent),
    paths: {
      notes: under('.strata'), automations: under('.automations'), artifacts: under('.artifacts'), githubStore: under('.github-store'),
    },
    parts: [...PERSON_RECORD_PARTS],
  };
}

/** The places of anyone else: everything under their own home, `<usersRoot>/<id>`. */
export function personRecordNewPlaces({ userId, usersRoot }) {
  const home = `${ usersRoot }/${ userId }`;

  return {
    home,
    paths: {
      notes: `${ home }/strata`, automations: `${ home }/automations`, artifacts: `${ home }/artifacts`, githubStore: `${ home }/github-store`,
    },
    parts: [...PERSON_RECORD_PARTS],
  };
}

/** The ConfigMap a record is kept as. */
export function personRecordBody(record) {
  const owner = personIdCanonical(record.userId);

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace: personIdNamespace(record.userId),
      name:      PERSON_ID_RECORD,
      labels:    {
        'dev.rancher.io/kind': PERSON_RECORD_KIND,
        'dev.rancher.io/user': record.userId,
        ...(PERSON_RECORD_LABEL_VALUE.test(owner) ? { 'dev.rancher.io/owner': owner } : {}),
      },
    },
    data: { [PERSON_RECORD_KEY]: `${ JSON.stringify(record, null, 2) }\n` },
  };
}

/**
 * The record a ConfigMap holds, every field present, or null when it is not one: the wrong place or name, a user id
 * that does not match its namespace, an owner name that is not the user's canonical one, an unknown state, or a path
 * that is not absolute. A `restored` or `removed` record is returned as it is; personRecordActive says whether to use it.
 */
export function personRecordParse(configMap) {
  const meta = configMap?.metadata || {};
  let body;

  try {
    body = JSON.parse(String(configMap?.data?.[PERSON_RECORD_KEY] || ''));
  } catch {
    return null;
  }
  const userId = String(body?.userId || '');
  const home = personRecordAbsolute(body?.home);
  const paths = Object.fromEntries(PERSON_RECORD_PATH_KEYS.map((key) => [key, personRecordAbsolute(body?.paths?.[key])]));

  if (body?.v !== 1 || !personIdValid(userId) || meta.namespace !== personIdNamespace(userId) || meta.name !== PERSON_ID_RECORD ||
    meta.labels?.['dev.rancher.io/kind'] !== PERSON_RECORD_KIND || meta.labels?.['dev.rancher.io/user'] !== userId ||
    body.owner !== personIdCanonical(userId) || !PERSON_RECORD_STATES.includes(body.state) || !home || PERSON_RECORD_PATH_KEYS.some((key) => !paths[key])) {
    return null;
  }
  const strings = (list) => (Array.isArray(list) ? list.filter((item) => typeof item === 'string' && item) : []);

  return {
    v:           1,
    userId,
    owner:       body.owner,
    displayName: String(body.displayName || ''),
    projectId:   String(body.projectId || ''),
    home,
    paths,
    parts:       strings(body.parts),
    agentPod:    String(body.agentPod || ''),
    moved:       strings(body.moved).filter((kind) => PERSON_RECORD_KINDS.includes(kind)),
    state:       body.state,
    adoptedBy:   String(body.adoptedBy || ''),
    finishedBy:  String(body.finishedBy || ''),
    ...Object.fromEntries(PERSON_RECORD_ACCESS.filter((key) => body[key]).map((key) => [key, String(body[key])])),
  };
}

/**
 * The user id of whoever set Workbench up on this node before, '' when nothing says: the record that names the first
 * agent, else the file kept beside the folders, else, for a Workbench removed by a version that kept none, the login's
 * place as the agent pod was last told it (seed/claude-credentials.mjs). Only one of this Rancher's `users`: a record
 * for anybody else would be nobody's to open, and its notes with it. `owner` and `places` are the two files' texts.
 */
export function personRecordEarlier({ records = [], owner = '', places = '', users = [] }) {
  const parsed = (text) => {
    try {
      return JSON.parse(text) || {};
    } catch {
      return {};
    }
  };
  const login = String(parsed(places).places?.login?.namespace || '');
  const known = new Set(users);

  return [
    records.find((r) => r.agentPod === PERSON_RECORD_AGENT_POD)?.userId,
    parsed(owner).userId,
    login.startsWith(PERSON_ID_NAMESPACE_PREFIX) ? login.slice(PERSON_ID_NAMESPACE_PREFIX.length) : '',
  ].map((id) => String(id || '')).find((id) => personIdValid(id) && known.has(id)) || '';
}

/** Whether a record is one: `restored` and `removed` records are read as none. */
export function personRecordActive(record) {
  return record?.state === 'active';
}

/** The informer's cheap filter: a ConfigMap named and labeled as a record, in the namespace its label names. */
export function personRecordFilter(configMap) {
  const meta = configMap?.metadata || {};
  const userId = String(meta.labels?.['dev.rancher.io/user'] || '');

  return meta.name === PERSON_ID_RECORD && meta.labels?.['dev.rancher.io/kind'] === PERSON_RECORD_KIND && !!userId && meta.namespace === personIdNamespace(userId);
}

/**
 * Whether `namespace` (the Namespace object) is a private namespace dev-api made for the record's user: labeled for
 * them and in no project. A project owner can make a namespace of any free name in their project and write a ConfigMap
 * there, so a record in a namespace that is in a project could point anybody's reads at somebody else's folders. A
 * namespace in no project is made only by an administrator or by dev-api.
 */
export function personRecordNamespaceTrusted(namespace, userId) {
  const meta = namespace?.metadata || {};

  return !!userId && meta.name === personIdNamespace(userId) && meta.labels?.['dev.rancher.io/kind'] === 'person' &&
    meta.labels?.['dev.rancher.io/user'] === userId && !meta.annotations?.[PERSON_RECORD_PROJECT] && !meta.labels?.[PERSON_RECORD_PROJECT];
}

/**
 * Every trusted record, by user id, out of the informer's ConfigMaps and private namespaces (listed by
 * `dev.rancher.io/kind=person`). Records of every state are kept, so a caller can tell a restored record from none.
 */
export function personRecordsFrom(configMaps, namespaces) {
  const trusted = new Map((namespaces || []).map((ns) => [ns?.metadata?.name, ns]));
  const records = new Map();

  for (const configMap of configMaps || []) {
    const record = personRecordFilter(configMap) ? personRecordParse(configMap) : null;

    if (record && personRecordNamespaceTrusted(trusted.get(configMap.metadata.namespace), record.userId)) {
      records.set(record.userId, record);
    }
  }

  return records;
}

/**
 * Where each node folder is mounted in a Deployment's container: `{ <node path>: <mount path> }`, hostPath volumes
 * only. Read from the service's own Deployment, so a record is mapped by what is mounted, not by what should be.
 */
export function personRecordMounts(deployment, container = 'api') {
  const spec = deployment?.spec?.template?.spec || {};
  const volumes = new Map((spec.volumes || []).filter((v) => v?.hostPath?.path).map((v) => [v.name, v.hostPath.path.replace(/\/+$/, '')]));
  const mounts = {};

  for (const mount of (spec.containers || []).find((c) => c?.name === container)?.volumeMounts || []) {
    const node = volumes.get(mount?.name);

    if (node && mount.mountPath) {
      mounts[mount.subPath ? `${ node }/${ mount.subPath }` : node] = mount.mountPath.replace(/\/+$/, '');
    }
  }

  return mounts;
}

/** A node path as this pod sees it, through the deepest mount that holds it; '' when none does. */
export function personRecordPathOf(nodePath, mounts) {
  const path = personRecordAbsolute(nodePath);
  let best = '';

  for (const node of Object.keys(mounts || {})) {
    if ((path === node || path.startsWith(`${ node }/`)) && node.length > best.length) {
      best = node;
    }
  }

  return best ? `${ mounts[best] }${ path.slice(best.length) }` : '';
}

/** A record's home and paths as this pod sees them: `{ home, notes, automations, artifacts, githubStore }`. */
export function personRecordPaths(record, mounts) {
  return {
    home: personRecordPathOf(record?.home, mounts),
    ...Object.fromEntries(PERSON_RECORD_PATH_KEYS.map((key) => [key, personRecordPathOf(record?.paths?.[key], mounts)])),
  };
}

/**
 * Make a new home, `<root>/<id>`, and its folders, owned by PERSON_RECORD_UID. Refuses when `root` is not there: without
 * its mount the home would be made inside this container and gone at its next start, with a record pointing at it.
 */
export async function personHomeMake(home, {
  fs, root = PERSON_RECORD_MOUNTS.users, uid = PERSON_RECORD_UID, gid = PERSON_RECORD_UID,
}) {
  const name = home.startsWith(`${ root }/`) ? home.slice(root.length + 1) : '';

  if (!personIdValid(name)) {
    throw personRecordFail(400, `${ home } is not a home under ${ root }.`);
  }
  if (!(await fs.promises.stat(root).catch(() => null))?.isDirectory()) {
    throw personRecordFail(503, `${ root } is not mounted in this pod yet, so no home is made.`);
  }
  const made = [];

  for (const dir of [home, ...PERSON_RECORD_HOME_DIRS.map((d) => `${ home }/${ d }`)]) {
    await fs.promises.mkdir(dir, { mode: 0o700 }).then(() => made.push(dir), (e) => (e?.code === 'EEXIST' ? null : Promise.reject(e)));
    await fs.promises.chown(dir, uid, gid);
  }

  return { home, made };
}

async function personRecordRead(k8s, userId) {
  const configMap = await k8s(`/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/${ PERSON_ID_RECORD }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (configMap && !personRecordParse(configMap)) {
    throw personRecordFail(409, `${ personIdNamespace(userId) }/${ PERSON_ID_RECORD } is there and is not a record this can read; nothing is changed.`);
  }

  return configMap;
}

async function personRecordPut(k8s, configMap, record) {
  const body = personRecordBody(record);

  await k8s(`/api/v1/namespaces/${ body.metadata.namespace }/configmaps/${ PERSON_ID_RECORD }`, {
    method: 'PUT',
    body:   JSON.stringify({
      ...body, metadata: { ...body.metadata, resourceVersion: configMap.metadata?.resourceVersion },
    }),
  });
}

/**
 * The person record of Rancher user `userId`, made when there is none, with its namespace, both Roles and its home.
 * Answers `{ record, wrote }`: `wrote` names what had to be written, and `record` is null for a record that is not
 * `active`, which is left exactly as it is.
 *
 * - `adopt` is the setup's, and only its: `{ home, paths, parts, agentPod, finishedBy }`, the places of
 *   personRecordLegacyPlaces and the agent pod. The record is made with those, or, when this user has a record that
 *   a setup wrote, that record is made `active` again with its own places. Any other record refuses (409): it
 *   is a home of their own, and rewriting its paths would hide what is in it.
 * - Without `adopt`, a new person's home is `<usersRoot>/<id>`, where `usersRoot` is the node folder `mounts` shows at
 *   `/dev-users`. They name no agent pod until phase 3, and every kind is `moved`: their data starts in the new places.
 * - `back` makes a `removed` record `active` again, for somebody who may use Workbench again.
 * - `setUp` is a setup by somebody the first places are not for: a home of their own, and the record says Workbench is
 *   set up, as an adopted one does.
 * - `reader` is external-services-api's ServiceAccount, `{ namespace, name }`, for the namespace's reader Role.
 */
export async function personEnsure({
  k8s, fs, userId, displayName = '', adopt = null, back = false, setUp = false, reader, mounts = {}, again = true,
}) {
  if (!personIdNamespace(userId)) {
    throw personRecordFail(400, `"${ userId }" is not a Rancher user id, so it has no record.`);
  }
  const owner = personIdCanonical(userId);
  const held = await personRecordRead(k8s, userId);

  if (held) {
    const record = personRecordParse(held);

    if (adopt && record.adoptedBy !== 'person-adopt') {
      throw personRecordFail(409, `${ userId } already has a home of their own, so nothing is adopted into it.`);
    }
    if (!adopt && !setUp && !personRecordActive(record) && !(back && record.state === 'removed')) {
      return { record: null, state: record.state, wrote: [] };
    }
    const { wrote } = await personNamespaceEnsure({
      k8s, userId, owner, reader,
    });
    const next = {
      ...record,
      displayName: displayName || record.displayName,
      state:       'active',
      ...(personRecordActive(record) ? {} : PERSON_RECORD_NOT_REMOVED),
      ...(adopt ? { finishedBy: String(adopt.finishedBy || '') } : {}),
      ...(setUp ? { adoptedBy: 'person-adopt' } : {}),
    };

    if (JSON.stringify(next) !== JSON.stringify(record)) {
      await personRecordPut(k8s, held, next);
      wrote.push('record');
    }

    return { record: next, wrote };
  }

  let places;

  if (adopt) {
    places = { home: personRecordAbsolute(adopt.home), paths: Object.fromEntries(PERSON_RECORD_PATH_KEYS.map((key) => [key, personRecordAbsolute(adopt.paths?.[key])])), parts: [...(adopt.parts || PERSON_RECORD_PARTS)] };
    if (!places.home || PERSON_RECORD_PATH_KEYS.some((key) => !places.paths[key])) {
      throw personRecordFail(400, `The places to adopt for ${ userId } are not all known, so nothing is made.`);
    }
  } else {
    const usersRoot = Object.keys(mounts || {}).find((node) => mounts[node] === PERSON_RECORD_MOUNTS.users);

    // Checked before anything is written, so a dev-api still on the template before phase 2 makes nothing at all.
    if (!usersRoot) {
      throw personRecordFail(503, `dev-api has no ${ PERSON_RECORD_MOUNTS.users } mount yet, so there is nowhere to make ${ userId }'s home.`);
    }
    places = personRecordNewPlaces({ userId, usersRoot });
  }
  const { wrote } = await personNamespaceEnsure({
    k8s, userId, owner, reader,
  });

  // The adopted person's places are where their data already is, and each reader makes its own folder there.
  if (!adopt) {
    await personHomeMake(personRecordPathOf(places.home, mounts), { fs });
    wrote.push('home');
  }
  const record = {
    v:           1,
    userId,
    owner,
    displayName: String(displayName || ''),
    projectId:   '',
    ...places,
    agentPod:    adopt ? String(adopt.agentPod || PERSON_RECORD_AGENT_POD) : '',
    moved:       adopt ? (Array.isArray(adopt.moved) ? [...adopt.moved] : []) : [...PERSON_RECORD_KINDS],
    state:       'active',
    adoptedBy:   adopt || setUp ? 'person-adopt' : '',
    finishedBy:  adopt ? String(adopt.finishedBy || '') : '',
  };
  const body = personRecordBody(record);

  try {
    await k8s(`/api/v1/namespaces/${ body.metadata.namespace }/configmaps`, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    // Another call made it first: theirs stands, as if this one had come second.
    if (e?.status === 409 && again) {
      return personEnsure({
        k8s, fs, userId, displayName, adopt, back, setUp, reader, mounts, again: false,
      });
    }
    throw e;
  }
  wrote.push('record');

  return { record, wrote };
}
