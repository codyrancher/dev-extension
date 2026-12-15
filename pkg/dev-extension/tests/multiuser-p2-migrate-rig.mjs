// What the tests of builder C's phase 2 migrations (person-adopt and secret-store) run against: an apiserver held in
// memory, Rancher's users, a SubjectAccessReview answered from a list of administrators, the node's folders, and phase
// 1's runner (migrate-p1.mjs) keeping its reports in memory. Not a test file itself.
import crypto from 'node:crypto';

import { migrateP1For } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { personNamespaceObjects } from '../dev-api/person-namespace.mjs';
import { personIdCanonical } from '../person-id.mjs';

export const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const short = (text) => sha(String(text)).slice(0, 16);
export const READER = { namespace: 'dev-system', name: 'external-services-api' };
/** dev-api's mounts, as its Deployment holds them in phase 2 (api.ts). */
export const MOUNTS = {
  '/var/lib/rancher/extension-studio/agent': '/agent-workspace',
  '/var/lib/rancher/dev-workspaces':         '/dev-workspaces',
  '/var/lib/rancher/extension-studio/users': '/dev-users',
};
export const b64 = (text) => Buffer.from(text).toString('base64');

/** A Rancher user as management.cattle.io keeps one. */
export function user(id, username, displayName = '', more = {}) {
  return {
    metadata: { name: id }, username, displayName, principalIds: [`local://${ id }`], ...more,
  };
}

/**
 * The apiserver: every object by its path, collections listed by prefix with `k=v` label selectors, POST refusing a
 * name that is there (409) or a namespace that is not (404), PUT refusing a stale resourceVersion (409). `writes`
 * logs every write as `<METHOD> <path>`.
 */
export function apiserver() {
  const objects = new Map();
  const writes = [];
  let version = 1;
  let uid = 1;
  const fail = (status) => Object.assign(new Error(String(status)), { status });
  const clone = (o) => structuredClone(o);
  const select = (items, query) => {
    const selector = decodeURIComponent(/labelSelector=([^&]+)/.exec(query || '')?.[1] || '');
    const [k, v] = selector.split('=');

    return k ? items.filter((i) => i.metadata?.labels?.[k] === v) : items;
  };
  const nsOf = (path) => /^\/(?:api\/v1|apis\/[^/]+\/v1)\/namespaces\/([^/]+)\//.exec(path)?.[1];

  function store(path, body) {
    const was = objects.get(path);

    objects.set(path, {
      ...clone(body), metadata: { ...body.metadata, uid: was?.metadata?.uid || `uid-${ uid++ }`, resourceVersion: String(version++) },
    });

    return clone(objects.get(path));
  }

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';
    const [path, query] = at.split('?');

    if (method !== 'GET') {
      writes.push(`${ method } ${ path }`);
    }
    if (method === 'GET') {
      if (objects.has(path)) {
        return clone(objects.get(path));
      }
      const segments = path.split('/').length;
      let items = null;

      if (path === '/api/v1/namespaces') {
        items = [...objects].filter(([p]) => p.startsWith('/api/v1/namespaces/') && p.split('/').length === 5);
      } else if (path === '/api/v1/configmaps' || path === '/api/v1/secrets') {
        const plural = path.split('/').pop();

        items = [...objects].filter(([p]) => p.startsWith('/api/v1/namespaces/') && p.split('/')[5] === plural && p.split('/').length === 7);
      } else if (/\/namespaces\/[^/]+\/[a-z]+$/.test(path)) {
        items = [...objects].filter(([p]) => p.startsWith(`${ path }/`) && p.split('/').length === segments + 1);
      }
      if (!items) {
        throw fail(404);
      }

      return { items: select(items.map(([, o]) => clone(o)), query) };
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      const where = `${ path }/${ body.metadata.name }`;
      const ns = nsOf(where);

      if (ns && !objects.has(`/api/v1/namespaces/${ ns }`)) {
        throw fail(404);
      }
      if (objects.has(where)) {
        throw fail(409);
      }

      return store(where, { ...body, metadata: { ...body.metadata, ...(ns ? { namespace: ns } : {}) } });
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);

      if (!objects.has(path)) {
        throw fail(404);
      }
      if (body.metadata?.resourceVersion && body.metadata.resourceVersion !== objects.get(path).metadata.resourceVersion) {
        throw fail(409);
      }

      return store(path, body);
    }
    if (method === 'DELETE') {
      objects.delete(path);

      return {};
    }
    throw new Error(`${ method } is not faked`);
  }

  /** Put an object in place without logging a write: the cluster as it was before the test. */
  function seed(path, body) {
    return store(path, body);
  }

  return {
    k8s, objects, writes, seed, get: (path) => clone(objects.get(path)),
  };
}

/** A store in dev-system as the Settings page writes one, `dev-secrets-<owner>`. */
export function seedStore(api, owner, data, labels = {}) {
  return api.seed(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ owner }`, {
    apiVersion: 'v1',
    kind:       'Secret',
    metadata:   {
      namespace: 'dev-system', name: `dev-secrets-${ owner }`, labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': owner, ...labels },
    },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, b64(v)])),
  });
}

/** A person's private namespace as phase 1 left it: labeled for them, in no project. */
export function seedNamespace(api, userId) {
  const { namespace } = personNamespaceObjects({ userId, owner: personIdCanonical(userId), reader: READER });

  return api.seed(`/api/v1/namespaces/${ namespace.metadata.name }`, namespace);
}

/** A person record already there, in its namespace. */
export function seedRecord(api, record) {
  seedNamespace(api, record.userId);
  const body = personRecordBody({
    v:           1,
    owner:       personIdCanonical(record.userId),
    displayName: '',
    projectId:   '',
    home:        `/var/lib/rancher/extension-studio/users/${ record.userId }`,
    paths:       {
      notes:       `/var/lib/rancher/extension-studio/users/${ record.userId }/strata`,
      automations: `/var/lib/rancher/extension-studio/users/${ record.userId }/automations`,
      artifacts:   `/var/lib/rancher/extension-studio/users/${ record.userId }/artifacts`,
      githubStore: `/var/lib/rancher/extension-studio/users/${ record.userId }/github-store`,
    },
    parts:      [],
    agentPod:   '',
    moved:      [],
    state:      'active',
    adoptedBy:  '',
    finishedBy: '',
    ...record,
  });

  return api.seed(`/api/v1/namespaces/${ body.metadata.namespace }/configmaps/person`, body);
}

/** The node as personEnsure uses it: folders made and owned; `/dev-users` mounted. */
export function node() {
  const dirs = new Map();

  return {
    dirs,
    promises: {
      stat:  async(at) => (at === '/dev-users' || dirs.has(at) ? { isDirectory: () => true } : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))),
      mkdir: async(at) => {
        if (dirs.has(at)) {
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        }
        dirs.set(at, 0);
      },
      chown: async(at, uid) => {
        dirs.set(at, uid);
      },
    },
  };
}

/** A SubjectAccessReview answered from `admins`: allowed `*` on `*` for them alone. `asked` logs each user. */
export function reviews(admins) {
  const asked = [];

  return {
    asked,
    review: async(spec) => {
      asked.push(spec.user);

      return { allowed: admins.includes(spec.user) && spec.resourceAttributes?.verb === '*' && spec.resourceAttributes?.resource === '*' };
    },
  };
}

/** Phase 1's runner with `migrations`, its reports kept in memory. `finish(name, more)` plans, applies and waits. */
export function runner(migrations) {
  const kept = {};
  const runs = migrateP1For({
    migrations,
    extra: MIGRATE_P2_REGISTRY,
    read:  async() => ({ ...kept }),
    write: async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  async function finish(name, more = {}) {
    const planned = await runs.plan(name);

    if (planned.status !== 200) {
      throw new Error(JSON.stringify(planned.body));
    }
    const applied = await runs.apply(name, { hash: planned.body.hash, ...more });

    await runs.idle();

    return { planned: planned.body, applied, entry: (await runs.get(name)).body };
  }

  async function undo(name) {
    const entry = (await runs.get(name)).body;
    const ids = Object.entries(entry.report?.results || {}).filter(([, r]) => r.state === 'applied').map(([id]) => id);
    const answered = await runs.restore(name, { ids });

    await runs.idle();

    return { answered, entry: (await runs.get(name)).body };
  }

  return {
    runs, kept, finish, undo,
  };
}
