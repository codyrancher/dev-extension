// Multi-user phase 2, the Finish on N=14 (designs/multi-user/phase2-checks.md, "Finish on N=14"; handoffs/p2-fix-n14-c.md):
// person-adopt stopped at step 1 with a 403 on `roles/workspace-token-reader`, because dev-api's ClusterRole in api.ts
// had no rule for Roles. person-namespace.mjs makes a person's two reader Roles and their bindings, and puts them
// right when they differ.
//
// The rules are evaluated from api.ts as written, and person-namespace.mjs runs against an apiserver that answers only
// what they allow and applies RBAC's escalation check: a Role is made only by an account holding every right it
// grants (or `escalate`), and a binding only to such a Role (or with `bind`). dev-api holds neither verb.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  personNamespaceEnsure, personNamespaceObjects, personNamespaceTokenWrite, PERSON_NAMESPACE_READER, PERSON_NAMESPACE_PERSON_READER,
} from '../dev-api/person-namespace.mjs';
import { workbenchAccessObjects } from '../ui-aggregator-install.mjs';
import { personPodObjects, personPodExecRole, PERSON_POD_NAME, PERSON_POD_EXEC } from '../dev-api/person-pod.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const EXT = { namespace: 'dev-system', name: 'external-services-api' };
const USER = 'u-early1';
const NS = `dev-u-${ USER }`;
const RBAC = '/apis/rbac.authorization.k8s.io/v1';

/** dev-api's ClusterRole's rules, evaluated from api.ts as written. */
function devApiRules() {
  const api = read('api-bootstrap.ts');
  const ensure = api.slice(api.indexOf('export async function ensureWorkspaceApi('));
  const role = ensure.slice(
    ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"),
    ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {")
  );
  const rules = role.slice(role.indexOf('rules:') + 'rules:'.length, role.lastIndexOf('],') + 1);

  // eslint-disable-next-line no-new-func
  return new Function('API_NAME', `return ${ rules };`)('dev-api');
}

/** The part of Kubernetes' `edit` ClusterRole that matters here: dev-api holds it cluster-wide through `dev-api-edit`. */
const EDIT = [
  { apiGroups: [''], resources: ['configmaps', 'secrets', 'serviceaccounts', 'services', 'services/proxy'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update'] },
  { apiGroups: [''], resources: ['secrets', 'services/proxy'], verbs: ['get', 'list', 'watch'] },
  { apiGroups: [''], resources: ['configmaps', 'serviceaccounts', 'services', 'namespaces'], verbs: ['get', 'list', 'watch'] },
];

const allows = (rules, {
  group, resource, verb, name
}) => rules.some((r) => (r.apiGroups.includes(group) || r.apiGroups.includes('*')) &&
  (r.resources.includes(resource) || r.resources.includes('*')) && (r.verbs.includes(verb) || r.verbs.includes('*')) &&
  (!r.resourceNames?.length || (name !== undefined && r.resourceNames.includes(name))));

/** Whether `holder` holds every right `role` grants: the apiserver's check on a Role or binding without escalate/bind. */
const covers = (holder, role) => role.every((r) => r.apiGroups.every((group) => r.resources.every((resource) => r.verbs.every((verb) => (r.resourceNames?.length ? r.resourceNames : [undefined]).every((name) => allows(holder, {
  group, resource, verb, name
}))))));

/** The request a path and method are, as RBAC sees them: a create names nothing, so `resourceNames` cannot match it. */
function attributes(at, method) {
  const m = /^\/apis?\/(?:([^/]+)\/)?v1\/(?:namespaces\/([^/]+)\/)?([^/]+)(?:\/([^/]+))?$/.exec(at);
  const group = at.startsWith('/api/') ? '' : m[1];
  const [resource, name] = !m[3] && m[2] ? ['namespaces', m[2]] : [m[3], m[4]];
  const verb = {
    GET: name ? 'get' : 'list', POST: 'create', PUT: 'update', DELETE: 'delete'
  }[method];

  return {
    group, resource, verb, name: method === 'POST' ? undefined : name
  };
}

/** An apiserver in memory that answers only what `rules` allow, with the escalation check on Roles and bindings. */
function cluster(rules) {
  const objects = new Map();
  const refused = [];
  const deny = (why) => Object.assign(new Error(why), { status: 403 });
  const k8s = async(at, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const request = attributes(at, method);

    if (!allows(rules, request)) {
      refused.push(`${ request.verb } ${ request.resource }${ request.name ? `/${ request.name }` : '' }`);
      throw deny(`${ request.resource } is forbidden: cannot ${ request.verb }`);
    }
    const where = method === 'POST' ? `${ at }/${ body.metadata.name }` : at;

    if (body && request.resource === 'roles' && !allows(rules, { ...request, verb: 'escalate', name: body.metadata.name }) && !covers(rules, body.rules)) {
      refused.push(`escalate roles/${ body.metadata.name }`);
      throw deny('attempting to grant RBAC permissions not currently held');
    }
    if (body && request.resource === 'rolebindings') {
      const role = objects.get(`${ RBAC }/namespaces/${ body.metadata.namespace }/roles/${ body.roleRef.name }`);

      if (!allows(rules, {
        group: 'rbac.authorization.k8s.io', resource: 'roles', verb: 'bind', name: body.roleRef.name
      }) && !covers(rules, role?.rules || [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }])) {
        refused.push(`bind roles/${ body.roleRef.name }`);
        throw deny('attempting to grant RBAC permissions not currently held');
      }
    }
    if (method === 'GET') {
      if (!objects.has(where)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return structuredClone(objects.get(where));
    }
    if (method === 'DELETE') {
      objects.delete(where);

      return {};
    }
    if (method === 'POST' && objects.has(where)) {
      throw Object.assign(new Error('exists'), { status: 409 });
    }
    objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(objects.size + 1) } });

    return structuredClone(objects.get(where));
  };

  return { k8s, objects, refused };
}

test('dev-api\'s ClusterRole: create on Roles, get and update on the two reader Roles and bindings by name, and no escalate, bind or delete on Roles', () => {
  const rules = devApiRules();

  assert.deepEqual(rules.filter((r) => r.resources.includes('roles')), [
    { apiGroups: ['rbac.authorization.k8s.io'], resources: ['roles'], verbs: ['create'] },
    {
      apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['person-reader', 'workspace-token-reader'], resources: ['rolebindings', 'roles'], verbs: ['get', 'update']
    },
    // P3.8: the person pod's Role and the exec Role, read and put right by name (tests/multiuser-p2-dev-api-rbac.test.mjs).
    {
      apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['agent', 'dev-agent-exec'], resources: ['roles'], verbs: ['get', 'update']
    },
  ]);
  // The names are person-namespace.mjs's own; api.ts spells them out so the page bundle does not take in that module.
  assert.deepEqual([PERSON_NAMESPACE_PERSON_READER, PERSON_NAMESPACE_READER], ['person-reader', 'workspace-token-reader']);
  assert.ok(rules.every((r) => !r.verbs.some((v) => ['escalate', '*'].includes(v))));
  // Live Hooks Phase 5 (T-2): `impersonate` is strictly scoped to core `groups` and `users` alone.
  assert.deepEqual(rules.filter((r) => r.verbs.includes('impersonate')), [
    { apiGroups: [''], resources: ['groups', 'users'], verbs: ['impersonate'] },
  ]);
  // Phase 5 (P5.1, P5.3): `bind` is strictly scoped to `clusterroles` with resourceNames: ['workbench-user'] alone.
  assert.deepEqual(rules.filter((r) => r.verbs.includes('bind')), [
    { apiGroups: ['rbac.authorization.k8s.io'], resourceNames: ['workbench-user'], resources: ['clusterroles'], verbs: ['bind'] },
  ]);
  // Rancher refuses dev-api a binding that gives what dev-api does not hold, and the owner's lets them share (V76).
  assert.ok(covers(rules, workbenchAccessObjects().workbenchOwnerRoleTemplate.rules.filter((r) => r.apiGroups[0] === 'management.cattle.io')));
  assert.ok(rules.filter((r) => r.resources.includes('clusterroles')).every((r) => r.verbs.every((v) => ['get', 'list', 'bind'].includes(v))), 'never writes ClusterRoles: those are a page installer\'s to make');
});

test('person-adopt\'s namespace step runs as dev-api: both Roles and bindings made, then put right, nothing refused', async() => {
  const { k8s, objects, refused } = cluster([...devApiRules(), ...EDIT]);
  const owner = 'local---u-early1';

  assert.deepEqual((await personNamespaceEnsure({
    k8s, userId: USER, owner, reader: EXT
  })).wrote, ['namespace', 'role', 'roleBinding', 'personRole', 'personRoleBinding']);
  assert.deepEqual(refused, []);

  // Phase 1's reader Role (the token alone) and a binding somebody edited: both put back by name, with `update`.
  const role = `${ RBAC }/namespaces/${ NS }/roles/${ PERSON_NAMESPACE_READER }`;
  const binding = `${ RBAC }/namespaces/${ NS }/rolebindings/${ PERSON_NAMESPACE_PERSON_READER }`;

  objects.set(role, { ...objects.get(role), rules: [{ apiGroups: [''], resourceNames: ['workspace-token'], resources: ['secrets'], verbs: ['get'] }] });
  objects.set(binding, { ...objects.get(binding), subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: 'u-later1' }] });
  assert.deepEqual((await personNamespaceEnsure({
    k8s, userId: USER, owner, reader: EXT
  })).wrote, ['role', 'personRoleBinding']);
  assert.deepEqual(refused, []);
  const want = personNamespaceObjects({ userId: USER, owner, reader: EXT });

  assert.deepEqual(objects.get(role).rules, want.role.rules);
  assert.deepEqual(objects.get(binding).subjects, want.personRoleBinding.subjects);
});

test('the token kept beside them: the Secret written and rewritten, with `edit`\'s update', async() => {
  const { k8s, refused } = cluster([...devApiRules(), ...EDIT]);
  const write = (token) => personNamespaceTokenWrite({
    k8s, userId: USER, token, reader: EXT, now: () => '2026-12-10T00:00:00.000Z'
  });

  assert.deepEqual(await write('token-fake1:aaaa1111'), { namespace: NS, changed: true });
  assert.deepEqual(await write('token-fake1:bbbb2222'), { namespace: NS, changed: true });
  assert.deepEqual(refused, []);
});

test('without the rules, the same 403 as N=14; a Role granting what dev-api does not hold is refused, not escalated', async() => {
  const without = devApiRules().filter((r) => !r.resources.includes('roles'));
  const old = cluster(without);

  await assert.rejects(personNamespaceEnsure({
    k8s: old.k8s, userId: USER, reader: EXT
  }), { status: 403 });
  assert.deepEqual(old.refused, [`get roles/${ PERSON_NAMESPACE_READER }`]);

  // Held by name only: another Role is neither read nor rewritten.
  const { k8s, refused } = cluster([...devApiRules(), ...EDIT]);

  await personNamespaceEnsure({ k8s, userId: USER, reader: EXT });
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles/admin`), { status: 403 });
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles`, {
    method: 'POST',
    body:   JSON.stringify({ metadata: { namespace: NS, name: 'wider' }, rules: [{ apiGroups: [''], resources: ['nodes'], verbs: ['delete'] }] }),
  }), /not currently held/);
  assert.deepEqual(refused, ['get roles/admin', 'escalate roles/wider']);
});

test('P3.8 (A\'s request): dev-api reads the person pod\'s Role and the exec Role and puts them right, by name, refused nothing; another Role stays out of reach', async() => {
  const { k8s, objects, refused } = cluster([...devApiRules(), ...EDIT]);
  const want = personPodObjects({
    person: { userId: USER, owner: `local---${ USER }` }, nodeRoot: '/var/lib/rancher', treesRoot: '/var/lib/rancher/trees',
  });
  const role = want.objects.find((o) => o.key === 'role').body;
  const exec = personPodExecRole('dev-lte-ws1');
  const at = (body) => `${ RBAC }/namespaces/${ body.metadata.namespace }/roles/${ body.metadata.name }`;

  assert.deepEqual([role.metadata.name, exec.metadata.name], [PERSON_POD_NAME, PERSON_POD_EXEC]);
  assert.deepEqual([PERSON_POD_NAME, PERSON_POD_EXEC], ['agent', 'dev-agent-exec'], 'api.ts spells them out');
  for (const body of [role, exec]) {
    // Made once, as before; then read, and a Role someone narrowed is put back with its resourceVersion.
    await k8s(`${ RBAC }/namespaces/${ body.metadata.namespace }/roles`, { method: 'POST', body: JSON.stringify({ ...body, rules: [] }) });
    const live = await k8s(at(body));

    await k8s(at(body), { method: 'PUT', body: JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: live.metadata.resourceVersion } }) });
    assert.deepEqual(objects.get(at(body)).rules, body.rules, body.metadata.name);
  }
  assert.deepEqual(refused, [], 'no 403 on read, and no escalation: both grant only what dev-api holds');
  // Only those names: a Role called anything else is neither read nor rewritten.
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles/admin`), { status: 403 });
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles/admin`, { method: 'PUT', body: JSON.stringify({ metadata: { namespace: NS, name: 'admin' }, rules: [] }) }), { status: 403 });
  assert.deepEqual(refused, ['get roles/admin', 'update roles/admin']);
});
