// Multi-user P1.8, the page's half (spec S9, S10; designs/multi-user/phase1-plan.md, "P1.8"; handoffs/p1-8-a.md):
//
// - api.ts' ensureDevRbac, which runs on every page load, no longer makes the shared terminal's two grants: the
//   `dev-global-terminal` ClusterRoleBinding and the `creds-dev-global-terminal-<namespace>` RoleBinding to the
//   shared Claude login. The grants migration deletes the ones an older release made; a page that made them again
//   would undo it on every load. The account and its ClusterRole stay, bound to nothing.
// - dev-api's ClusterRole lets it run that migration: list, get, delete and (restore) create ClusterRoleBindings,
//   and never `bind` or `escalate`. A restore passes the apiserver's escalation check because dev-api holds every
//   right the bindings it puts back grant (measured with SubjectAccessReviews on the test Rancher, 2026-12-09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MIGRATE_P1_GRANTS } from '../dev-api/migrate-p1-grants.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-page-grants-'));
const RBAC = '/apis/rbac.authorization.k8s.io/v1';

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

// ── ensureDevRbac, run ──────────────────────────────────────────────────────────────────────────

/** ensureDevRbac as api.ts has it, with a recording `ensure`, served by a dev pod or not. */
async function runEnsureDevRbac(served) {
  const file = path.join(dir, `rbac-${ served }.ts`);

  fs.writeFileSync(file, [
    'const DEV_SYSTEM_NAMESPACE = \'dev-system\';',
    'const CREDENTIALS_SECRET = \'claude-credentials\';',
    'const DEV_POD_NAMESPACE = \'live-ns\';',
    'const GLOBAL_SERVICE_ACCOUNT = \'dev-global-terminal\';',
    `const DEV_POD_SERVED = ${ served };`,
    'const ensure = async(type: string, namespace: string | null, name: string, body: any) => { (globalThis as any).p18ensured.push({ type, namespace, name, body }); };',
    sliceOf(read('api-bootstrap.ts'), 'export async function ensureDevRbac('),
  ].join('\n'));
  globalThis.p18ensured = [];
  await (await import(`${ pathToFileURL(file).href }?${ Math.random() }`)).ensureDevRbac();

  return globalThis.p18ensured;
}

test('ensureDevRbac makes no binding: the shared terminal\'s account and ClusterRole only, and only where a dev pod serves the page', async() => {
  const served = await runEnsureDevRbac(true);

  assert.deepEqual(served.map((e) => `${ e.type } ${ e.namespace ?? '-' }/${ e.name }`), [
    'namespaces -/dev-system',
    'secrets dev-system/claude-credentials',
    'rbac.authorization.k8s.io.roles dev-system/claude-credentials',
    'serviceaccounts live-ns/dev-global-terminal',
    'rbac.authorization.k8s.io.clusterroles -/dev-global-terminal',
  ]);
  assert.ok(served.every((e) => !/binding/i.test(e.type) && !/Binding/.test(e.body.kind)), 'no RoleBinding, no ClusterRoleBinding');
  assert.deepEqual((await runEnsureDevRbac(false)).map((e) => e.name), ['dev-system', 'claude-credentials', 'claude-credentials']);

  // Nothing else in the page binds the shared login or the terminal's role either.
  const api = read('api-bootstrap.ts');

  assert.doesNotMatch(api, /credentialsRoleBinding|creds-\$\{/);
  assert.doesNotMatch(api, /clusterrolebindings', null, GLOBAL_SERVICE_ACCOUNT/);
});

// ── dev-api's ClusterRole runs the migration ────────────────────────────────────────────────────

/** dev-api's ClusterRole's rules, evaluated from api.ts as written. */
function devApiRules() {
  const ensure = sliceOf(read('api-bootstrap.ts'), 'export async function ensureWorkspaceApi(');
  const role = ensure.slice(
    ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"),
    ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {")
  );
  const rules = role.slice(role.indexOf('rules:') + 'rules:'.length, role.lastIndexOf('],') + 1);

  return new Function('API_NAME', `return ${ rules };`)('dev-api');
}

/*
 * What Kubernetes' bootstrap `edit` ClusterRole grants that matters here: dev-api holds it cluster-wide through
 * `dev-api-edit`. An excerpt; the whole role grants more, never anything in rbac.authorization.k8s.io.
 */
const EDIT = [
  { apiGroups: [''], resources: ['pods', 'pods/attach', 'pods/exec', 'pods/portforward', 'pods/proxy'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update'] },
  {
    apiGroups: [''], resources: ['configmaps', 'events', 'persistentvolumeclaims', 'secrets', 'serviceaccounts', 'services', 'services/proxy'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update']
  },
  { apiGroups: [''], resources: ['pods/attach', 'pods/exec', 'pods/portforward', 'pods/proxy', 'secrets', 'services/proxy'], verbs: ['get', 'list', 'watch'] },
  { apiGroups: ['apps'], resources: ['daemonsets', 'deployments', 'deployments/scale', 'replicasets', 'replicasets/scale', 'statefulsets'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update'] },
  { apiGroups: [''], resources: ['configmaps', 'endpoints', 'events', 'pods', 'pods/log', 'serviceaccounts', 'services', 'namespaces'], verbs: ['get', 'list', 'watch'] },
  { apiGroups: ['apps'], resources: ['daemonsets', 'deployments', 'deployments/scale', 'replicasets', 'replicasets/scale', 'statefulsets'], verbs: ['get', 'list', 'watch'] },
];

const allows = (rules, { group, resource, verb, name }) => rules.some((r) => (r.apiGroups.includes(group) || r.apiGroups.includes('*')) &&
  (r.resources.includes(resource) || r.resources.includes('*')) && (r.verbs.includes(verb) || r.verbs.includes('*')) &&
  (!r.resourceNames?.length || r.resourceNames.includes(name)));

/** Whether every right `role` grants is one `holder` holds: the apiserver's check on making a binding without `bind`. */
const covers = (holder, role) => role.every((r) => r.apiGroups.every((group) => r.resources.every((resource) => r.verbs.every((verb) => (r.resourceNames?.length ? r.resourceNames : [undefined]).every((name) => allows(holder, {
  group, resource, verb, name
}))))));

/** The request an apiserver path and method are, as RBAC sees them. */
function attributes(p, method) {
  const m = /^\/apis?\/(?:([^/]+)\/)?v1\/(?:namespaces\/([^/]+)\/)?([^/]+)(?:\/([^/]+))?$/.exec(p);
  const group = p.startsWith('/api/') ? '' : m[1];
  // `/api/v1/namespaces/<name>` is the namespace itself, not a namespaced collection.
  const [resource, name] = !m[3] && m[2] ? ['namespaces', m[2]] : [m[3], m[4] && decodeURIComponent(m[4])];

  return { group, resource, name, verb: { GET: name ? 'get' : 'list', POST: 'create', DELETE: 'delete' }[method] };
}

/** An apiserver over `state` that answers only what `rules` allow (a 403 otherwise), and makes a binding only to rights the caller holds. */
function authorizedK8s(rules, state) {
  const refused = [];
  const roles = { 'ClusterRole dev-global-terminal': state.terminalRole, 'Role claude-credentials': state.loginRole };
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';
    const request = attributes(p.split('?')[0], method);

    if (!allows(rules, request)) {
      refused.push(`${ request.verb } ${ request.resource }`);
      throw Object.assign(new Error(`${ request.resource } is forbidden: cannot ${ request.verb }`), { status: 403 });
    }
    if (request.resource === 'namespaces') {
      if (!request.name) {
        return { items: state.namespaces.map((name) => ({ metadata: { name } })) };
      }
      if (!state.namespaces.includes(request.name)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return { metadata: { name: request.name } };
    }
    const list = state[request.resource];

    if (method === 'GET' && !request.name) {
      return { items: structuredClone(list) };
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);

      if (!allows(rules, { group: 'rbac.authorization.k8s.io', resource: body.roleRef.kind === 'Role' ? 'roles' : 'clusterroles', verb: 'bind', name: body.roleRef.name }) &&
        !covers(rules, roles[`${ body.roleRef.kind } ${ body.roleRef.name }`] || [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }])) {
        throw Object.assign(new Error('attempting to grant RBAC permissions not currently held'), { status: 403 });
      }
      list.push({ ...body, metadata: { ...body.metadata, uid: `new-${ list.length }` } });

      return body;
    }
    const at = list.findIndex((b) => b.metadata.name === request.name);

    if (at < 0) {
      throw Object.assign(new Error('not found'), { status: 404 });
    }
    if (method === 'DELETE') {
      list.splice(at, 1);

      return {};
    }

    return structuredClone(list[at]);
  };

  return { k8s, refused };
}

const sa = (namespace) => [{ kind: 'ServiceAccount', name: 'dev-global-terminal', namespace }];

async function seeds() {
  const terminal = await runEnsureDevRbac(true);

  return {
    namespaces:   ['dev-system', 'live-ns'],
    terminalRole: terminal.find((e) => e.type === 'rbac.authorization.k8s.io.clusterroles').body.rules,
    loginRole:    terminal.find((e) => e.type === 'rbac.authorization.k8s.io.roles').body.rules,
    rolebindings: [{
      kind: 'RoleBinding', metadata: { namespace: 'dev-system', name: 'creds-dev-global-terminal-barn', uid: 'u-rb' }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'claude-credentials' }, subjects: sa('barn'),
    }],
    clusterrolebindings: [{
      kind: 'ClusterRoleBinding', metadata: { name: 'dev-global-terminal', uid: 'u-crb' }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'dev-global-terminal' }, subjects: sa('barn'),
    }],
  };
}

test('dev-api\'s ClusterRole: get, list, create and delete on ClusterRoleBindings, and no bind, escalate or wildcard anywhere', () => {
  const rules = devApiRules();

  assert.deepEqual(rules.filter((r) => r.resources.includes('clusterrolebindings')), [
    { apiGroups: ['rbac.authorization.k8s.io'], resources: ['clusterrolebindings'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete'] },
  ]);
  assert.ok(rules.every((r) => !r.verbs.some((v) => ['escalate', '*'].includes(v))));
  assert.deepEqual(rules.filter((r) => r.verbs.includes('impersonate')), [
    { apiGroups: [''], resources: ['groups', 'users'], verbs: ['impersonate'] },
  ]);
  assert.deepEqual(rules.filter((r) => r.verbs.includes('bind')), [
    { apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['workbench-user'], resources: ['clusterroles'], verbs: ['bind'] },
  ]);
  assert.ok(rules.every((r) => !r.apiGroups.includes('*') && !r.resources.includes('*')));
  assert.ok(rules.filter((r) => r.resources.includes('clusterroles')).every((r) => r.verbs.every((v) => ['get', 'list', 'bind'].includes(v))), 'it makes no ClusterRole: that is a page installer\'s to make');
  // Since phase 2's Finish on N=14 it makes a person's two reader Roles (tests/multiuser-p2-dev-api-rbac.test.mjs).
  // And since phase 3's P3.8, the person pod's Role and the exec Role, by name.
  assert.deepEqual(rules.filter((r) => r.resources.includes('roles')).map((r) => r.resourceNames || []), [[], ['person-reader', 'workspace-token-reader'], ['agent', 'dev-agent-exec']]);
});

test('the grants migration plans, applies and restores as dev-api: no call refused, and each restore passes the escalation check', async() => {
  const rules = [...devApiRules(), ...EDIT];
  const state = await seeds();
  const { k8s, refused } = authorizedK8s(rules, state);
  const plan = await MIGRATE_P1_GRANTS.plan({ k8s });

  assert.deepEqual(plan.items.map((i) => i.name).sort(), ['creds-dev-global-terminal-barn', 'dev-global-terminal']);
  for (const item of plan.items) {
    assert.equal((await MIGRATE_P1_GRANTS.apply(item, { k8s })).state, 'applied', item.name);
  }
  assert.deepEqual([state.rolebindings.length, state.clusterrolebindings.length], [0, 0]);
  for (const item of plan.items) {
    assert.deepEqual(await MIGRATE_P1_GRANTS.restore(item, { k8s }), { id: item.id, state: 'restored' }, item.name);
  }
  assert.deepEqual(refused, []);
  assert.deepEqual(state.clusterrolebindings.map((b) => [b.metadata.name, b.subjects[0].namespace]), [['dev-global-terminal', 'barn']]);
});

test('without the ClusterRoleBinding rule the plan cannot even read; with rights it does not hold, a restore names why', async() => {
  const without = devApiRules().filter((r) => !r.resources.includes('clusterrolebindings'));

  await assert.rejects(MIGRATE_P1_GRANTS.plan({ k8s: authorizedK8s([...without, ...EDIT], await seeds()).k8s }), { status: 403 });

  // A terminal role grown past what dev-api holds: the restore is refused, not quietly done with `bind`.
  const state = await seeds();
  const { k8s } = authorizedK8s([...devApiRules(), ...EDIT], state);
  const item = (await MIGRATE_P1_GRANTS.plan({ k8s })).items.find((i) => i.name === 'dev-global-terminal');

  assert.equal((await MIGRATE_P1_GRANTS.apply(item, { k8s })).state, 'applied');
  state.terminalRole.push({ apiGroups: [''], resources: ['nodes'], verbs: ['delete'] });
  const back = await MIGRATE_P1_GRANTS.restore(item, { k8s });

  assert.equal(back.state, 'failed');
  assert.match(back.why, /^putting it back failed: attempting to grant RBAC permissions not currently held/);
});
