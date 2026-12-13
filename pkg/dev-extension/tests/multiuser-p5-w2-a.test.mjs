// Multi-user phase 5 wave 2 (builder A): P5.3, P5.4, P5.5, P5.7, P5.11.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACCESS_PEOPLE_CLUSTER_ROLE,
  accessPeopleUserCrbName,
  accessPeopleGroupCrbName,
  accessPeopleIsSystemAccount,
  accessPeopleOwnerDisplayNames,
  accessPeopleResolveOwnerDisplayName,
  accessPeopleList,
  accessPeopleGrantUser,
  accessPeopleRevokeUser,
  accessPeopleGrantGroup,
  accessPeopleRevokeGroup,
  accessPeopleSetGroup,
  accessPeopleClearGroup,
  accessPeopleStopAgent,
  accessPeopleRemoveData,
  accessPeopleRemoveOldCopy,
  accessPeopleRevokeWorkloads,
  accessPeopleRevocationSweep,
  accessPeopleSearchRancherUsers,
  accessPeopleSearchRancherGroups,
  accessPeopleCheck,
  accessPeopleRestoreUser,
  accessPeopleFilterRegistrar,
} from '../dev-api/access-people.mjs';
import {
  ROUTE_GUARD_NO_ACCESS_MESSAGE,
  ROUTE_GUARD_ADMIN_REASON_HEADER,
  ROUTE_GUARD_ADMIN_REASON_MESSAGE,
  routeGuardParse,
  routeGuardRule,
  routeGuardFor,
  routeGuardAdminReason,
  routeGuardAdminAudit,
} from '../dev-api/route-guard.mjs';
import {
  NETWORK_POLICIES_RULES,
  NETWORK_POLICIES_LABEL,
  networkPoliciesWorkspace,
  networkPoliciesWanted,
  networkPoliciesAdmits,
  networkPoliciesVerifyS30,
} from '../dev-api/network-policies.mjs';
import {
  MIGRATE_P5_PROJECT_NAME,
  MIGRATE_P5_REGISTRY,
  MIGRATE_P5_PROJECT,
  migrateP5Phased,
  migrateP5ExcludedNamespace,
} from '../dev-api/migrate-p5-project.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSource = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const sha256 = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function makeFakeK8s(initial = {}) {
  const store = new Map(Object.entries(initial));
  const calls = [];
  const k8s = async(url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const base = url.split('?')[0];

    calls.push({ method, url, body });
    if (method === 'GET') {
      if (store.has(base)) {
        return structuredClone(store.get(base));
      }
      // Collection list support
      const prefix = `${ base }/`;
      const items = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([, v]) => structuredClone(v));

      if (base.endsWith('clusterrolebindings') || base.endsWith('projects') || base.endsWith('projectroletemplatebindings') || base.endsWith('namespaces') || base.endsWith('appinstances')) {
        return { items };
      }
      throw Object.assign(new Error(`Not found: ${ base }`), { status: 404 });
    }
    if (method === 'POST') {
      const name = body?.metadata?.name || `${ body?.metadata?.generateName || 'obj-' }001`;
      const extra = body?.kind === 'Project' && !body?.status?.backingNamespace
        ? { status: { ...(body.status || {}), backingNamespace: `${ body?.metadata?.namespace || 'local' }-${ name }` } }
        : {};
      const saved = structuredClone({
        ...body, ...extra, metadata: { ...body.metadata, name, uid: `uid-${ name }` },
      });

      store.set(`${ base }/${ name }`, saved);

      return structuredClone(saved);
    }
    if (method === 'PUT') {
      store.set(base, structuredClone(body));

      return structuredClone(body);
    }
    if (method === 'PATCH') {
      const prev = store.get(base);

      if (!prev) {
        throw Object.assign(new Error(`Not found: ${ base }`), { status: 404 });
      }
      const merge = (a, b) => {
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
          return b;
        }
        const out = { ...(a && typeof a === 'object' ? a : {}) };

        for (const [k, v] of Object.entries(b)) {
          if (v === null) {
            delete out[k];
          } else if (v && typeof v === 'object' && !Array.isArray(v)) {
            out[k] = merge(out[k], v);
          } else {
            out[k] = v;
          }
        }

        return out;
      };
      const next = merge(prev, body);

      store.set(base, next);

      return structuredClone(next);
    }
    if (method === 'DELETE') {
      if (!store.has(base)) {
        throw Object.assign(new Error(`Not found: ${ base }`), { status: 404 });
      }
      store.delete(base);

      return { status: 'Success' };
    }
    throw new Error(`Unsupported method ${ method }`);
  };

  return { k8s, store, calls };
}

// -- P5.3: People & access API, CRBs, S18 revocation, self-lockout protection --

test('P5.3: accessPeopleGrantUser creates workbench-user CRB, ensures project, and records projectId', async() => {
  const { k8s, store } = makeFakeK8s({
    '/api/v1/namespaces/dev-u-u-alice/configmaps/person': {
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   { namespace: 'dev-u-u-alice', name: 'person' },
      data:       { 'person.json': JSON.stringify({ v: 1, userId: 'u-alice', owner: 'local---u-alice', state: 'active' }) },
    },
  });
  let ensured = false;
  const res = await accessPeopleGrantUser({
    k8s,
    userId:       'u-alice',
    displayName:  'Alice FAKE',
    ensurePerson: async() => {
      ensured = true;
    },
  });

  assert.equal(res.ok, true);
  assert.equal(ensured, true);
  assert.equal(res.crbName, accessPeopleUserCrbName('u-alice'));
  const crb = store.get(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ res.crbName }`);

  assert.equal(crb.roleRef.name, ACCESS_PEOPLE_CLUSTER_ROLE);
  assert.deepEqual(crb.subjects, [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: 'u-alice' }]);
  assert.ok(res.project.projectId.startsWith('p-'));
  const rec = JSON.parse(store.get('/api/v1/namespaces/dev-u-u-alice/configmaps/person').data['person.json']);

  assert.equal(rec.projectId, res.project.projectId);
});

test('P5.3: accessPeopleRevokeUser protects against self-lockout and removing admins / last admin', async() => {
  const { k8s } = makeFakeK8s();

  await assert.rejects(
    () => accessPeopleRevokeUser({ k8s, userId: 'u-admin', actorUserId: 'u-admin', isAdmin: async() => true }),
    (err) => err.status === 409 && /your own/i.test(err.message),
  );
  await assert.rejects(
    () => accessPeopleRevokeUser({
      k8s, userId: 'u-admin', actorUserId: 'u-other', isAdmin: async() => true, adminCount: async() => 1,
    }),
    (err) => err.status === 409 && /last administrator/i.test(err.message),
  );
  await assert.rejects(
    () => accessPeopleRevokeUser({
      k8s, userId: 'u-admin2', actorUserId: 'u-admin1', isAdmin: async() => true, adminCount: async() => 2,
    }),
    (err) => err.status === 409 && /Administrators always have Workbench access/i.test(err.message),
  );
});

test('P5.3 (S18): accessPeopleRevokeUser scales down agent, browser, and workspaces and removes CRB/PRTBs without deleting PVCs', async() => {
  const crbName = accessPeopleUserCrbName('u-bob');
  const { k8s, store, calls } = makeFakeK8s({
    [`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ crbName }`]: {
      metadata: { name: crbName, labels: { 'app.kubernetes.io/part-of': 'dev-extension', 'dev.rancher.io/kind': 'workbench-access-user' } },
      roleRef:  { name: ACCESS_PEOPLE_CLUSTER_ROLE },
      subjects: [{ kind: 'User', name: 'u-bob' }],
    },
    '/apis/apps/v1/namespaces/dev-u-u-bob/deployments/agent':         { metadata: { name: 'agent' }, spec: { replicas: 1 } },
    '/apis/apps/v1/namespaces/dev-u-u-bob/deployments/browser':       { metadata: { name: 'browser' }, spec: { replicas: 1 } },
    '/apis/apps/v1/namespaces/dev-ws-bob/deployments/dev-ws-bob':     { metadata: { name: 'dev-ws-bob' }, spec: { replicas: 1 } },
    '/api/v1/namespaces/dev-ws-bob/persistentvolumeclaims/ws-tree':   { metadata: { name: 'ws-tree' } },
    '/apis/management.cattle.io/v3/namespaces/local/projects/p-bob':  { metadata: { name: 'p-bob', labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': 'u-bob' } } },
    '/apis/management.cattle.io/v3/namespaces/p-bob/projectroletemplatebindings/wb-owner': {
      metadata: { name: 'wb-owner' }, userName: 'u-bob', roleTemplateName: 'workbench-owner',
    },
    '/api/v1/namespaces/dev-u-u-bob/configmaps/person': {
      metadata: { namespace: 'dev-u-u-bob', name: 'person' },
      data:     { 'person.json': JSON.stringify({ v: 1, userId: 'u-bob', owner: 'local---u-bob', state: 'active' }) },
    },
  });
  const instances = [{ metadata: { name: 'ws-bob', labels: { 'dev.rancher.io/owner': 'local---u-bob', 'dev.rancher.io/workspace': 'ws-bob' } }, spec: { namespace: 'dev-ws-bob' } }];
  const res = await accessPeopleRevokeUser({
    k8s, userId: 'u-bob', actorUserId: 'u-admin', reason: 'left team', isAdmin: async() => false, instances: async() => instances,
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.scaledDown.sort(), ['dev-u-u-bob/agent', 'dev-u-u-bob/browser', 'dev-ws-bob/dev-ws-bob']);
  assert.equal(store.get('/apis/apps/v1/namespaces/dev-u-u-bob/deployments/agent').spec.replicas, 0);
  assert.equal(store.get('/apis/apps/v1/namespaces/dev-u-u-bob/deployments/browser').spec.replicas, 0);
  assert.equal(store.get('/apis/apps/v1/namespaces/dev-ws-bob/deployments/dev-ws-bob').spec.replicas, 0);
  assert.equal(store.has(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ crbName }`), false);
  assert.equal(store.has('/apis/management.cattle.io/v3/namespaces/p-bob/projectroletemplatebindings/wb-owner'), false);
  // Tree data & PVCs must NEVER be deleted.
  assert.equal(store.has('/api/v1/namespaces/dev-ws-bob/persistentvolumeclaims/ws-tree'), true);
  assert.equal(calls.some((c) => c.method === 'DELETE' && c.url.includes('persistentvolume')), false);
});

test('P5.3: group grant/revoke, revocation sweep, search, list, and self-check', async() => {
  const { k8s, store } = makeFakeK8s({
    '/apis/apps/v1/namespaces/dev-u-u-carol/deployments/agent': { metadata: { name: 'agent' }, spec: { replicas: 1 } },
  });
  const granted = await accessPeopleGrantGroup({ k8s, groupId: 'github_org://42', displayName: 'Team FAKE', hash: sha256 });

  assert.equal(granted.crbName, accessPeopleGroupCrbName('github_org://42', sha256));
  const listed = await accessPeopleList({
    k8s,
    users:   [{ metadata: { name: 'u-admin' }, username: 'admin', displayName: 'Admin FAKE' }],
    records: [{ userId: 'u-carol', owner: 'local---u-carol', state: 'active', displayName: 'Carol FAKE' }],
    isAdmin: async(id) => id === 'u-admin',
  });

  assert.equal(listed.groups.length, 1);
  assert.equal(listed.groups[0].id, 'github_org://42');
  assert.ok(listed.users.some((u) => u.userId === 'u-admin' && u.access === 'admin'));

  let swept = false;
  await accessPeopleRevokeGroup({
    k8s,
    groupId:          'github_org://42',
    hash:             sha256,
    sweepRevocations: async() => {
      swept = true;

      return accessPeopleRevocationSweep({
        k8s,
        records:   [{ userId: 'u-carol', state: 'active' }],
        hasAccess: async() => false,
        instances: async() => [],
      });
    },
  });
  assert.equal(swept, true);
  assert.equal(store.get('/apis/apps/v1/namespaces/dev-u-u-carol/deployments/agent').spec.replicas, 0);

  const uSearch = accessPeopleSearchRancherUsers({
    users: [
      { metadata: { name: 'u-1' }, username: 'alice', displayName: 'Alice FAKE' },
      { metadata: { name: 'u-2' }, username: 'bob', displayName: 'Bob FAKE' },
    ],
    query: 'ali',
  });

  assert.deepEqual(uSearch.users.map((u) => u.id), ['u-1']);
  const gSearch = accessPeopleSearchRancherGroups({
    groups: [
      { id: 'github_org://42', name: 'Engineering' },
      { id: 'github_org://99', name: 'Design' },
    ],
    query: 'eng',
  });

  assert.deepEqual(gSearch.groups.map((g) => g.id), ['github_org://42']);

  assert.equal(accessPeopleCheck({ caller: { class: 'person', admin: false, user: true, username: 'u-1', names: ['local---u-1'] }, groupName: 'Team FAKE' }).allowed, true);
  assert.equal(accessPeopleCheck({ caller: { class: 'person', admin: false, user: true, username: 'u-1', names: ['local---u-1'] }, groupName: 'Team FAKE' }).groupName, 'Team FAKE');
  assert.equal(accessPeopleCheck({ caller: { class: 'person', admin: false, user: true, username: 'u-1', names: ['local---u-1'] } }).access, true);
  assert.equal(accessPeopleCheck({ caller: { class: 'person', admin: false, user: false, username: 'u-2', names: ['local---u-2'] }, record: { state: 'removed' } }).removed, true);
  assert.equal(accessPeopleCheck({ caller: { class: 'unproven' } }).authenticated, false);
});

test('P5.3: /people* alignment (set/clear group, stop-agent, remove data, old-copies)', async() => {
  const { k8s, store } = makeFakeK8s({
    '/apis/apps/v1/namespaces/dev-u-u-bob/deployments/agent': { metadata: { name: 'agent' }, spec: { replicas: 1 } },
    '/api/v1/namespaces/dev-u-u-bob':                         { metadata: { name: 'dev-u-u-bob' } },
    '/api/v1/namespaces/dev-u-u-bob/configmaps/person':       {
      metadata: { namespace: 'dev-u-u-bob', name: 'person' },
      data:     { 'person.json': JSON.stringify({ v: 1, userId: 'u-bob', owner: 'local---u-bob', state: 'removed', oldCopies: [{ kind: 'secrets', label: 'Tokens' }] }) },
    },
  });
  const audits = [];
  const audit = (e) => audits.push(e);

  // Set group replaces previous group CRB; clear group removes all group CRBs.
  await accessPeopleSetGroup({ k8s, groupId: 'github_org://1', displayName: 'One', hash: sha256 });
  await accessPeopleSetGroup({ k8s, groupId: 'github_org://2', displayName: 'Two', hash: sha256 });
  const cleared = await accessPeopleClearGroup({ k8s });

  assert.deepEqual(cleared.removed, ['github_org://2']);

  // Stop agent requires non-empty reason and scales deployment to 0.
  await assert.rejects(() => accessPeopleStopAgent({ k8s, userId: 'u-bob', reason: '   ' }), (e) => e.status === 400);
  const stopped = await accessPeopleStopAgent({ k8s, userId: 'u-bob', actorUserId: 'u-admin', reason: 'runaway loop', audit });

  assert.equal(stopped.stopped, true);
  assert.equal(store.get('/apis/apps/v1/namespaces/dev-u-u-bob/deployments/agent').spec.replicas, 0);

  // Remove old copy marks kind removed.
  const oldRes = await accessPeopleRemoveOldCopy({ k8s, userId: 'u-bob', kind: 'secrets' });

  assert.equal(oldRes.ok, true);
  assert.deepEqual(JSON.parse(store.get('/api/v1/namespaces/dev-u-u-bob/configmaps/person').data['person.json']).oldCopiesRemoved, ['secrets']);

  // Remove data refuses active user, requires reason, deletes namespace for removed user.
  await assert.rejects(() => accessPeopleRemoveData({ k8s, userId: 'u-bob', reason: 'cleanup', record: { state: 'active' } }), (e) => e.status === 409);
  const removed = await accessPeopleRemoveData({ k8s, userId: 'u-bob', actorUserId: 'u-admin', reason: 'offboarded', record: { state: 'removed' }, audit });

  assert.equal(removed.ok, true);
  assert.equal(store.has('/api/v1/namespaces/dev-u-u-bob'), false);
  assert.equal(audits.length, 2);
});

// -- P5.4: Non-admin p routes, access gate, and per-person scoping --

test('P5.4: routeGuardRule opens p routes to workbench-user, keeps a routes admin-only, and returns 403 for no-access users except /access/check & /me', () => {
  const wbUser = { class: 'person', admin: false, user: true, username: 'u-a', names: ['local---u-a'] };
  const noAccess = { class: 'person', admin: false, user: false, username: 'u-c', names: ['local---u-c'] };

  // Workbench user passes `p` and `p:me`, passes own `p:ws1`, refused on B's `p:ws1` and `a`.
  assert.equal(routeGuardRule(wbUser, routeGuardParse('p')).pass, true);
  assert.equal(routeGuardRule(wbUser, routeGuardParse('p:me')).pass, true);
  assert.equal(routeGuardRule(wbUser, routeGuardParse('p:ws1'), { exists: true, owner: 'local---u-a' }).pass, true);
  assert.equal(routeGuardRule(wbUser, routeGuardParse('p:ws1'), { exists: true, owner: 'local---u-b' }).status, 403);
  const adminRoute = routeGuardRule(wbUser, routeGuardParse('a'));

  assert.equal(adminRoute.pass, false);
  assert.equal(adminRoute.status, 403);

  // Signed-in user without Workbench access gets 403 with exact message on `p` routes...
  const denied = routeGuardRule(noAccess, routeGuardParse('p'));

  assert.equal(denied.pass, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, ROUTE_GUARD_NO_ACCESS_MESSAGE);

  // ...except `p:gate` (`GET /access/check`) and `GET /me` identity check.
  assert.equal(routeGuardRule(noAccess, routeGuardParse('p:gate')).pass, true);
  assert.equal(routeGuardRule(noAccess, routeGuardParse('p:me'), null, { pathname: '/me' }).pass, true);
});

test('P5.4 & S32: server.mjs wires per-person scoping on workspaces, setups, and 409 name collision without owner leak', () => {
  assert.match(serverSource, /const scopeAll = url\.searchParams\.get\('scope'\) === 'all' && caller\?\.admin === true;/);
  assert.match(serverSource, /throw failure\(409, 'That workspace name is taken\.'\);/);
  assert.match(serverSource, /wsRequireAdminReasonIfOther/);
});

// -- P5.5: Admin-with-reason (F18.6) and structured audit log --

test('P5.5 (F18.6): admin acting on another person\'s workspace requires non-empty reason and emits structured audit log', async() => {
  const admin = { class: 'person', admin: true, user: true, username: 'u-admin', names: ['local---u-admin'] };
  const audited = [];
  const guard = routeGuardFor({
    classify: async() => admin,
    objectOf: async() => ({ exists: true, owner: 'local---u-alice' }),
    tables:   () => [[['GET', /^\/workspaces\/([^/]+)\/start$/, null, 'p:ws1']]],
    setting:  () => 'enforce',
    audit:    (entry) => audited.push(entry),
  });

  // Without as-admin or reason header: refused 403.
  const noFlag = await guard.check({ url: '/workspaces/ws-a/start', headers: {} }, 'GET', '/workspaces/ws-a/start');

  assert.equal(noFlag.status, 403);

  // With as-admin=1 and missing/blank reason: refused 400.
  const blank = await guard.check({ url: '/workspaces/ws-a/start?as-admin=1', headers: { [ROUTE_GUARD_ADMIN_REASON_HEADER]: '   ' } }, 'GET', '/workspaces/ws-a/start');

  assert.equal(blank.status, 400);
  assert.equal(blank.body.error, ROUTE_GUARD_ADMIN_REASON_MESSAGE);

  // With non-empty reason: passes and logs structured audit entry without secrets.
  const ok = await guard.check({ url: '/workspaces/ws-a/start?as-admin=1', headers: { [ROUTE_GUARD_ADMIN_REASON_HEADER]: 'Investigating stuck build' } }, 'GET', '/workspaces/ws-a/start');

  assert.equal(ok, null);
  assert.equal(audited.length, 1);
  assert.equal(audited[0].actor, 'u-admin');
  assert.equal(audited[0].targetOwner, 'local---u-alice');
  assert.equal(audited[0].resource, 'ws-a');
  assert.equal(audited[0].reason, 'Investigating stuck build');
  assert.ok(audited[0].at);
  assert.equal(routeGuardAdminReason({ headers: {} }, { reason: '  body reason  ' }), 'body reason');
  assert.equal(routeGuardAdminAudit({ actor: 'u-d', targetOwner: 'local---u-a', action: 'DELETE', resource: 'ws-1', reason: 'cleanup' }).reason, 'cleanup');
});

// -- P5.7: S30 NetworkPolicy cross-owner isolation --

test('P5.7 (S30): workspace NetworkPolicy blocks cross-owner dev-* traffic, preserves dev-system & egress, and survives A deleting A\'s policies', () => {
  assert.ok(NETWORK_POLICIES_RULES.includes('workspace'));
  const world = {
    workspaces: [
      { name: 'ws-a', namespace: 'dev-ws-a', owner: 'local---u-a' },
      { name: 'ws-c', namespace: 'dev-ws-c', owner: 'local---u-c' },
    ],
    tools: [
      { namespace: 'dev-ws-a-rancher', workspace: 'ws-a' },
      { namespace: 'dev-ws-c-rancher', workspace: 'ws-c' },
    ],
    personNamespaces:  ['dev-u-u-a', 'dev-u-u-c'],
    apiserverSources:  ['10.0.0.1'],
    includeWorkspaces: true,
  };
  const wanted = networkPoliciesWanted(world);
  const wsC = wanted.find((p) => p.metadata.namespace === 'dev-ws-c' && p.metadata.labels[NETWORK_POLICIES_LABEL] === 'workspace');

  assert.ok(wsC, 'dev-ws-c workspace NetworkPolicy emitted');
  assert.deepEqual(wsC.spec.policyTypes, ['Ingress']);
  // Owner C's own tool, agent, and dev-api are admitted; Owner A's workspace, tool, and agent are blocked.
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-ws-c-rancher', labels: {} }), true);
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-u-u-c', labels: { app: 'agent' } }), true);
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-system', labels: { app: 'dev-api' } }), true);
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-ws-a', labels: {} }), false);
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-ws-a-rancher', labels: {} }), false);
  assert.equal(networkPoliciesAdmits(wsC, { namespace: 'dev-u-u-a', labels: { app: 'agent' } }), false);

  // S30: even if owner A deletes every NetworkPolicy in A's namespaces, C's policies still isolate C from A.
  const afterADeletes = wanted.filter((p) => p.metadata.namespace !== 'dev-ws-a' && p.metadata.namespace !== 'dev-ws-a-rancher');

  assert.deepEqual(networkPoliciesVerifyS30(afterADeletes, world), []);
  // Standalone builder check.
  const direct = networkPoliciesWorkspace({ namespace: 'dev-ws-x', ownerNamespaces: ['dev-ws-x', 'dev-ws-y'], agentNamespace: 'dev-u-u-x' });

  assert.equal(networkPoliciesAdmits(direct, { namespace: 'dev-ws-y', labels: {} }), true);
  assert.equal(networkPoliciesAdmits(direct, { namespace: 'dev-ws-other', labels: {} }), false);
});

// -- P5.11: project-adopt migration (plan, apply, verify, restore, S16, M10) --

test('P5.11: project-adopt excludes S16 namespaces, runs plan/apply/verify/restore non-destructively (M10)', async() => {
  assert.equal(MIGRATE_P5_REGISTRY[0].name, MIGRATE_P5_PROJECT_NAME);
  assert.equal(MIGRATE_P5_REGISTRY[0].phase, 5);
  assert.deepEqual(
    migrateP5Phased([{ name: 'project-adopt' }, { name: 'browser-adopt' }], [], [], [{ name: 'browser-adopt' }]).map((m) => m.phase),
    [5, 4],
  );
  for (const excluded of ['rancher', 'extension-live', 'dev-system', 'dev-agents', 'dev-u-u-a', 'dev-lte-live', 'dev-ws-a-rancher', 'cattle-system', 'kube-system']) {
    assert.equal(migrateP5ExcludedNamespace(excluded), true, `${ excluded } must be excluded (S16)`);
  }
  assert.equal(migrateP5ExcludedNamespace('dev-ws-a'), false);

  const { k8s, store, calls } = makeFakeK8s({
    '/api/v1/namespaces/dev-u-u-a/configmaps/person': {
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   { namespace: 'dev-u-u-a', name: 'person' },
      data:       { 'person.json': JSON.stringify({ v: 1, userId: 'u-a', owner: 'local---u-a', displayName: 'Alex FAKE', state: 'active' }) },
    },
    '/api/v1/namespaces/dev-ws-a': {
      apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'dev-ws-a', uid: 'ns-uid-1', labels: {}, annotations: {} },
    },
    '/api/v1/namespaces/dev-lte-live': {
      apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'dev-lte-live', uid: 'ns-uid-2', labels: {}, annotations: {} },
    },
    '/apis/appsplus.io/v1alpha1/appinstances/ws-a': {
      apiVersion: 'appsplus.io/v1alpha1',
      kind:       'AppInstance',
      metadata:   { name: 'ws-a', uid: 'inst-uid-1', labels: { 'dev.rancher.io/owner': 'local---u-a', 'dev.rancher.io/workspace': 'ws-a' } },
      spec:       { namespace: 'dev-ws-a', values: {} },
    },
    '/apis/appsplus.io/v1alpha1/appinstances/lte-live': {
      apiVersion: 'appsplus.io/v1alpha1',
      kind:       'AppInstance',
      metadata:   { name: 'lte-live', uid: 'inst-uid-2', labels: { 'dev.rancher.io/owner': 'local---u-a', 'dev.rancher.io/workspace': 'lte-live' } },
      spec:       { namespace: 'dev-lte-live', values: {} },
    },
  });
  const deps = {
    k8s,
    hash:       sha256,
    adopted:    async() => ({ userId: 'u-a', owner: 'local---u-a', displayName: 'Alex FAKE' }),
    instances:  async() => [store.get('/apis/appsplus.io/v1alpha1/appinstances/ws-a'), store.get('/apis/appsplus.io/v1alpha1/appinstances/lte-live')],
    namespaces: async() => [store.get('/api/v1/namespaces/dev-ws-a'), store.get('/api/v1/namespaces/dev-lte-live')],
  };

  // Plan: writes nothing, skips dev-lte-live, includes dev-ws-a.
  const plan = await MIGRATE_P5_PROJECT.plan(deps);

  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  assert.equal(plan.counts.workspaces, 1);
  assert.deepEqual(plan.items[0].workspaces.map((w) => w.namespace), ['dev-ws-a']);
  assert.deepEqual(plan.items[0].skipped, ['dev-lte-live']);

  // Apply: creates project, patches dev-ws-a namespace + AppInstance, never deletes/restarts pods (M10).
  const applied = await MIGRATE_P5_PROJECT.apply(plan.items[0], deps);

  assert.equal(applied.state, 'applied');
  assert.deepEqual(applied.moved, ['dev-ws-a']);
  assert.equal(store.get('/api/v1/namespaces/dev-ws-a').metadata.annotations['field.cattle.io/projectId'], applied.fullProjectId);
  assert.equal(store.get('/api/v1/namespaces/dev-ws-a').metadata.labels['pod-security.kubernetes.io/enforce'], 'baseline');
  assert.equal(store.get('/api/v1/namespaces/dev-lte-live').metadata.annotations['field.cattle.io/projectId'], undefined);
  assert.equal(store.has(`/apis/management.cattle.io/v3/namespaces/local-${ applied.projectId }/projectroletemplatebindings/wb-workbench-owner-u-a`), true);
  assert.equal(store.has(`/apis/management.cattle.io/v3/namespaces/local-${ applied.projectId }/projectroletemplatebindings/wb-project-owner-u-a`), false);
  assert.equal(JSON.parse(store.get('/api/v1/namespaces/dev-system/configmaps/workbench-admission').data.projects)[applied.projectId], 'u-a');
  assert.equal(calls.some((c) => c.url.includes('/deployments/') || c.url.includes('/pods/')), false);

  // Verify (M12): passes after apply.
  assert.deepEqual(await MIGRATE_P5_PROJECT.verify(plan.items[0], deps), { ok: true });

  // Restore (Undo, M7): removes projectId from dev-ws-a without deleting project or pods.
  const restored = await MIGRATE_P5_PROJECT.restore(plan.items[0], deps);

  assert.equal(restored.state, 'restored');
  assert.deepEqual(restored.restored, ['dev-ws-a']);
  assert.equal(store.get('/api/v1/namespaces/dev-ws-a').metadata.annotations['field.cattle.io/projectId'], undefined);
  assert.equal(store.has(`/apis/management.cattle.io/v3/namespaces/local/projects/${ applied.projectId }`), true);
});

// -- N=54 live blockers & polish: CRB 404 create, system account filtering, ownerDisplayName --

test('P5.3 (N=54): granting user/group creates missing workbench-user CRB on 404 and revoking missing CRB is idempotent', async() => {
  const crbName = accessPeopleUserCrbName('u-new');
  const { k8s, store, calls } = makeFakeK8s();
  // Wrap k8s to also test statusCode-only 404 errors on GET/DELETE.
  const wrappedK8s = async(url, init = {}) => {
    try {
      return await k8s(url, init);
    } catch (e) {
      if (e?.status === 404) {
        throw Object.assign(new Error(e.message), { statusCode: 404 });
      }
      throw e;
    }
  };

  const granted = await accessPeopleGrantUser({
    k8s: wrappedK8s, userId: 'u-new', displayName: 'Test New', syncAdmission: false,
  });

  assert.equal(granted.ok, true);
  assert.equal(store.has(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ crbName }`), true);
  assert.equal(calls.some((c) => c.method === 'GET' && c.url.endsWith(`/clusterrolebindings/${ crbName }`)), true);
  assert.equal(calls.some((c) => c.method === 'POST' && c.url.endsWith('/clusterrolebindings')), true);

  // Race: GET sees an existing CRB, but PUT returns 404 because it was deleted concurrently -> falls back to POST.
  let putHit = false;
  const raceK8s = async(url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();

    if (method === 'PUT' && url.includes('/clusterrolebindings/') && !putHit) {
      putHit = true;
      store.delete(url);
      throw Object.assign(new Error('Not found on PUT'), { status: 404 });
    }

    return k8s(url, init);
  };
  const regranted = await accessPeopleGrantUser({
    k8s: raceK8s, userId: 'u-new', displayName: 'Test New Updated', syncAdmission: false,
  });

  assert.equal(regranted.ok, true);
  assert.equal(putHit, true);
  assert.equal(store.has(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ crbName }`), true);

  // Revoking when CRB is already deleted is idempotent (404 ignored).
  store.delete(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ crbName }`);
  const revoked = await accessPeopleRevokeUser({
    k8s: wrappedK8s, userId: 'u-new', actorUserId: 'u-admin', isAdmin: async() => false,
  });

  assert.equal(revoked.ok, true);
  assert.equal(revoked.removedBindings.some((b) => b.startsWith('ClusterRoleBinding/')), false);

  // Group grant creates CRB on 404 and clear/revoke ignores missing CRB.
  const grp = await accessPeopleGrantGroup({
    k8s: wrappedK8s, groupId: 'github_org://rancher', displayName: 'Rancher', hash: sha256,
  });

  assert.equal(grp.ok, true);
  assert.equal(store.has(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ grp.crbName }`), true);
  store.delete(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ grp.crbName }`);
  const cleared = await accessPeopleClearGroup({ k8s: wrappedK8s });

  assert.equal(cleared.ok, true);
  const revokedGrp = await accessPeopleRevokeGroup({
    k8s: wrappedK8s, groupId: 'github_org://rancher', hash: sha256,
  });

  assert.equal(revokedGrp.ok, true);
});

test('P5.3 (N=54): GET /people and GET /people/search filter out Rancher internal system accounts', async() => {
  const { k8s } = makeFakeK8s();
  const users = [
    { metadata: { name: 'u-admin' }, username: 'admin', displayName: 'Default Admin', principalIds: ['local://u-admin'] },
    { metadata: { name: 'u-testa' }, username: 'testa', displayName: 'Test A', principalIds: ['local://u-testa'] },
    { metadata: { name: 'u-b4qkhsnliz' }, username: '', displayName: 'System account for Cluster local', principalIds: ['system://local', 'local://u-b4qkhsnliz'] },
    { metadata: { name: 'u-sysonly' }, username: 'sys-bot', displayName: 'Internal Bot', principalIds: ['system://c-m-123'] },
    { metadata: { name: 'u-sysname' }, username: '', displayName: 'System account for Cluster c-123', principalIds: ['local://u-sysname'] },
  ];

  assert.equal(accessPeopleIsSystemAccount(users[0]), false);
  assert.equal(accessPeopleIsSystemAccount(users[2]), true);
  assert.equal(accessPeopleIsSystemAccount(users[3]), true);
  assert.equal(accessPeopleIsSystemAccount(users[4]), true);

  const listed = await accessPeopleList({
    k8s,
    users,
    records: [{ userId: 'u-testa', owner: 'local---u-testa', displayName: 'Test A', state: 'active' }],
    isAdmin: async(uid) => uid === 'u-admin' || uid === 'u-b4qkhsnliz' || uid === 'u-sysonly' || uid === 'u-sysname',
  });

  assert.deepEqual(listed.people.map((p) => p.userId), ['u-admin', 'u-testa']);

  const searched = accessPeopleSearchRancherUsers({ users, query: '' });

  assert.deepEqual(searched.users.map((u) => u.id), ['u-admin', 'u-testa']);
  assert.deepEqual(accessPeopleSearchRancherUsers({ users, query: 'System account' }).users, []);
});

test('P5.4 (N=54): ownerDisplayName resolves Rancher users and person records for GET /workspaces?scope=all', () => {
  const users = [
    { metadata: { name: 'u-4xw7c' }, username: 'testa', displayName: 'Test A', principalIds: ['local://u-4xw7c'] },
    { metadata: { name: 'u-admin' }, username: 'admin', displayName: 'Default Admin', principalIds: ['local://u-admin'] },
    { metadata: { name: 'u-gh1' }, username: 'gh1', displayName: 'Test C', principalIds: ['github_user://999', 'local://u-gh1'] },
  ];
  const records = [
    { userId: 'u-rec1', owner: 'local---u-rec1', displayName: 'Record Person' },
  ];
  const map = accessPeopleOwnerDisplayNames({ users, records });

  assert.equal(accessPeopleResolveOwnerDisplayName('local---u-4xw7c', { users, map }), 'Test A');
  assert.equal(accessPeopleResolveOwnerDisplayName('local---u-admin', { users, map }), 'Default Admin');
  assert.equal(accessPeopleResolveOwnerDisplayName('github-user---999', { users, map }), 'Test C');
  assert.equal(accessPeopleResolveOwnerDisplayName('local---u-rec1', { users, map }), 'Record Person');
  assert.equal(accessPeopleResolveOwnerDisplayName('local---u-unknown', { users, map }), 'local---u-unknown');
  assert.equal(accessPeopleResolveOwnerDisplayName('', { users, map }), '');

  // Confirm server.mjs wires ownerDisplayName into GET /workspaces.
  assert.match(serverSource, /ownerDisplayName:\s*accessPeopleResolveOwnerDisplayName\(/);
});

// -- N=55 Blocker 2 (backingNamespace) & displayName polish --

test('P5.3 (N=55): accessPeopleGrantUser resolves Rancher displayName for Workbench project and uses backingNamespace on grant & revoke', async() => {
  const { k8s, store, calls } = makeFakeK8s({
    '/apis/management.cattle.io/v3/users/u-g2f2f': {
      metadata: { name: 'u-g2f2f' }, username: 'testb', displayName: 'Test B',
    },
    '/api/v1/namespaces/dev-u-u-g2f2f/configmaps/person': {
      metadata: { namespace: 'dev-u-u-g2f2f', name: 'person' },
      data:     { 'person.json': JSON.stringify({ v: 1, userId: 'u-g2f2f', owner: 'local---u-g2f2f', state: 'active' }) },
    },
  });

  // Grant via k8s lookup (no displayName passed, no users array passed): resolves 'Test B' -> 'Workbench: Test B'.
  const granted = await accessPeopleGrantUser({ k8s, userId: 'u-g2f2f' });

  assert.equal(granted.ok, true);
  assert.equal(granted.project.displayName, 'Workbench: Test B');
  assert.equal(granted.project.backingNamespace, `local-${ granted.project.projectId }`);
  const prtbPrefix = `/apis/management.cattle.io/v3/namespaces/${ granted.project.backingNamespace }/projectroletemplatebindings`;

  assert.equal(store.has(`${ prtbPrefix }/wb-project-owner-u-g2f2f`), false);
  assert.equal(store.has(`${ prtbPrefix }/wb-workbench-owner-u-g2f2f`), true);
  assert.equal(store.get(`${ prtbPrefix }/wb-workbench-owner-u-g2f2f`).metadata.namespace, granted.project.backingNamespace);
  assert.equal(store.get(`${ prtbPrefix }/wb-workbench-owner-u-g2f2f`).projectName, `local:${ granted.project.projectId }`);
  // Admission ConfigMap updated with project owner mapping (both JSON and flat project.<id> key).
  const admCm = store.get('/api/v1/namespaces/dev-system/configmaps/workbench-admission');
  const adm = JSON.parse(admCm.data.projects);

  assert.equal(adm[granted.project.projectId], 'u-g2f2f');
  assert.equal(admCm.data[`project.${ granted.project.projectId }`], 'u-g2f2f');

  // Revoke removes PRTBs from status.backingNamespace (local-p-001), not p-001.
  const revoked = await accessPeopleRevokeUser({
    k8s, userId: 'u-g2f2f', actorUserId: 'u-admin', isAdmin: async() => false,
  });

  assert.equal(revoked.ok, true);
  assert.equal(store.has(`${ prtbPrefix }/wb-workbench-owner-u-g2f2f`), false);
  assert.ok(revoked.removedBindings.includes(`ProjectRoleTemplateBinding/${ granted.project.backingNamespace }/wb-workbench-owner-u-g2f2f`));
  assert.equal(calls.some((c) => c.url.includes(`/namespaces/${ granted.project.projectId }/projectroletemplatebindings`)), false);

  // Grant via users list passed from server.mjs meUsers cache (no extra user GET needed).
  const { k8s: k8s2, calls: calls2 } = makeFakeK8s();
  const grantedFromList = await accessPeopleGrantUser({
    k8s:   k8s2,
    userId: 'u-testc',
    users:  [{ metadata: { name: 'u-testc' }, username: 'testc', displayName: 'Test C' }],
    syncAdmission: false,
  });

  assert.equal(grantedFromList.project.displayName, 'Workbench: Test C');
  assert.equal(calls2.some((c) => c.url === '/apis/management.cattle.io/v3/users/u-testc'), false);
});

// -- N=56 Blockers 3a (GET /registrar isolation) & 4 (restore never creates project-owner) --

test('P5.4 (N=56 Blocker 3a): GET /registrar filters out other users and unowned workspaces for non-admins', () => {
  const doc = {
    rev:        7,
    changedAt:  '2026-12-13T00:00:00Z',
    checkedAt:  '2026-12-13T00:01:00Z',
    workspaces: [
      { name: 'ws-b1', owner: 'local---u-g2f2f' },
      { name: 'ws-a1', owner: 'local---u-4xw7c' },
      { name: 'lte-live', owner: '' },
      { name: 'legacy-ws' },
    ],
  };

  // Non-admin mu-b sees ONLY their own workspaces (never unowned or another user's).
  const forMuB = accessPeopleFilterRegistrar(doc, {
    caller: { class: 'person', admin: false, user: true, username: 'u-g2f2f', names: ['local---u-g2f2f'] },
    person: { owner: 'local---u-g2f2f' },
  });

  assert.equal(forMuB.rev, 7);
  assert.deepEqual(forMuB.workspaces.map((w) => w.name), ['ws-b1']);

  // Non-admin with no workspaces sees empty array (never unowned).
  const forEmpty = accessPeopleFilterRegistrar(doc, {
    caller: { class: 'person', admin: false, user: true, username: 'u-none', names: ['local---u-none'] },
    person: { owner: 'local---u-none' },
  });

  assert.deepEqual(forEmpty.workspaces, []);

  // Admin keeps full registrar view (including unowned workspaces).
  const forAdmin = accessPeopleFilterRegistrar(doc, {
    caller: { class: 'person', admin: true, user: true, username: 'u-admin', names: ['local---u-admin'] },
    person: { owner: 'local---u-admin' },
  });

  assert.deepEqual(forAdmin.workspaces.map((w) => w.name), ['ws-b1', 'ws-a1', 'lte-live', 'legacy-ws']);

  // Server wiring: GET /registrar calls registrarAnswerFor(req) and /registrar is removed from HUB_SHARED.
  assert.match(serverSource, /\['GET', \/\^\\\/registrar\$\/, async\(m, url, body, req\) => registrarAnswerFor\(req\), 'p'\],/);
  const hubLine = serverSource.match(/const HUB_SHARED = new Set\(\[[^\]]+\]\);/)?.[0] || '';

  assert.ok(hubLine && !hubLine.includes("'/registrar'"), 'HUB_SHARED must not share /registrar across users');
});

test('P5.3 (N=56 Blocker 4): accessPeopleRestoreUser creates ONLY workbench-owner PRTB and never project-owner', async() => {
  const { k8s, store, calls } = makeFakeK8s({
    '/apis/management.cattle.io/v3/users/u-g2f2f': {
      metadata: { name: 'u-g2f2f' }, username: 'mu-b', displayName: 'Test B',
    },
    '/apis/management.cattle.io/v3/namespaces/local/projects/p-6gklz': {
      metadata: { name: 'p-6gklz', labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': 'u-g2f2f' } },
      spec:     { displayName: 'Workbench: Test B' },
      status:   { backingNamespace: 'local-p-6gklz' },
    },
    '/api/v1/namespaces/dev-u-u-g2f2f/configmaps/person': {
      metadata: { namespace: 'dev-u-u-g2f2f', name: 'person' },
      data:     { 'person.json': JSON.stringify({ v: 1, userId: 'u-g2f2f', owner: 'local---u-g2f2f', state: 'removed' }) },
    },
  });
  // Simulate Rancher's PRTB escalation webhook rejecting any attempt to create `project-owner` with 422.
  const guardedK8s = async(url, init = {}) => {
    if ((init.method || 'GET').toUpperCase() === 'POST' && url.includes('/projectroletemplatebindings')) {
      const body = JSON.parse(init.body);

      if (body.roleTemplateName === 'project-owner') {
        throw Object.assign(new Error('422 Unprocessable Entity: privilege escalation on project-owner'), { status: 422 });
      }
    }

    return k8s(url, init);
  };

  const restored = await accessPeopleRestoreUser({ k8s: guardedK8s, userId: 'u-g2f2f' });

  assert.equal(restored.ok, true);
  assert.equal(store.has(`/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${ accessPeopleUserCrbName('u-g2f2f') }`), true);
  assert.equal(store.has('/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/wb-workbench-owner-u-g2f2f'), true);
  assert.equal(store.has('/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/wb-project-owner-u-g2f2f'), false);
  const prtbPosts = calls.filter((c) => c.method === 'POST' && c.url.includes('/projectroletemplatebindings'));

  assert.deepEqual(prtbPosts.map((c) => c.body.roleTemplateName), ['workbench-owner']);
});
