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

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const EXT = { namespace: 'dev-system', name: 'external-services-api' };
const USER = 'u-early1';
const NS = `dev-u-${ USER }`;
const RBAC = '/apis/rbac.authorization.k8s.io/v1';

/** dev-api's ClusterRole's rules, evaluated from api.ts as written. */
function devApiRules() {
  const api = read('api.ts');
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
  { apiGroups: [''], resources: ['configmaps', 'secrets', 'serviceaccounts', 'services'], verbs: ['create', 'delete', 'deletecollection', 'patch', 'update'] },
  { apiGroups: [''], resources: ['secrets'], verbs: ['get', 'list', 'watch'] },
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
  ]);
  // The names are person-namespace.mjs's own; api.ts spells them out so the page bundle does not take in that module.
  assert.deepEqual([PERSON_NAMESPACE_PERSON_READER, PERSON_NAMESPACE_READER], ['person-reader', 'workspace-token-reader']);
  assert.ok(rules.every((r) => !r.verbs.some((v) => ['bind', 'escalate', 'impersonate', '*'].includes(v))));
  assert.ok(!rules.some((r) => r.resources.includes('clusterroles')), 'no ClusterRole: those are a page installer\'s to make');
});

test('person-adopt\'s namespace step runs as dev-api: both Roles and bindings made, then put right, nothing refused', async() => {
  const { k8s, objects, refused } = cluster(devApiRules());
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
  const { k8s, refused } = cluster(devApiRules());

  await personNamespaceEnsure({ k8s, userId: USER, reader: EXT });
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles/admin`), { status: 403 });
  await assert.rejects(k8s(`${ RBAC }/namespaces/${ NS }/roles`, {
    method: 'POST',
    body:   JSON.stringify({ metadata: { namespace: NS, name: 'wider' }, rules: [{ apiGroups: [''], resources: ['nodes'], verbs: ['delete'] }] }),
  }), /not currently held/);
  assert.deepEqual(refused, ['get roles/admin', 'escalate roles/wider']);
});
