// Multi-user P1.8's migration, `grants` (dev-api/migrate-p1-grants.mjs), against a fake apiserver seeded the way the
// test Rancher's S9 and S10 seeds are (phase1-plan-rev1.md, Edit 12 step 4). What is pinned here (M1 to M7):
//   - `plan` reads and writes nothing, and lists exactly the stale bindings (S10, "subject namespace absent") and the
//     live workspaces' Claude-login bindings (S9), each by uid, with a copy to put back and no other binding;
//   - `apply` deletes one by uid, after checking again (S10: the namespace is still absent; S9: it is the binding the
//     plan saw); a second answers `already`; `restore` creates it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATE_P1_GRANTS, migrateP1GrantsClassify } from '../dev-api/migrate-p1-grants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RBAC = '/apis/rbac.authorization.k8s.io/v1';

const sa = (namespace, name) => ({ kind: 'ServiceAccount', name, namespace });
const rb = (name, subjects, roleRef, uid) => ({
  apiVersion: 'rbac.authorization.k8s.io/v1',
  kind:       'RoleBinding',
  metadata:   {
    namespace: 'dev-system', name, uid, resourceVersion: '1', labels: { 'wb.test/seed': 'S10' },
  },
  roleRef: { apiGroup: 'rbac.authorization.k8s.io', ...roleRef },
  subjects,
});
const EMPTY = { kind: 'ClusterRole', name: 'mu-s10-empty' };
const LOGIN = { kind: 'Role', name: 'claude-credentials' };

function seeds() {
  return {
    namespaces:   ['default', 'dev-system', 'dev-agents', 'dev-mu-a-ws1', 'kube-system', 'live-ns'],
    roleBindings: [
      rb('creds-dev-global-terminal-barn', [sa('barn', 'dev-global-terminal')], EMPTY, 'u-barn'),
      rb('creds-dev-global-terminal-extension-studio', [sa('extension-studio', 'dev-global-terminal')], EMPTY, 'u-es'),
      rb('creds-dev-workspace-dev-mu-gone', [sa('dev-mu-gone', 'dev-workspace')], EMPTY, 'u-gone'),
      rb('creds-dev-workspace-dev-mu-a-ws1', [sa('dev-mu-a-ws1', 'dev-workspace')], LOGIN, 'u-ws1'),
      // Left: a terminal binding whose namespace exists, a user subject, a workspace binding of another shape.
      rb('creds-dev-global-terminal-live', [sa('live-ns', 'dev-global-terminal')], LOGIN, 'u-live'),
      rb('creds-dev-global-terminal-user', [{ kind: 'User', name: 'u-x' }], LOGIN, 'u-user'),
      rb('creds-dev-workspace-dev-agents', [sa('dev-agents', 'agent')], LOGIN, 'u-odd'),
      // Ignored: not a name this migration looks at, or not in dev-system.
      rb('dev-api', [sa('gone-ns', 'dev-api')], LOGIN, 'u-other'),
      { ...rb('creds-dev-global-terminal-barn', [sa('barn', 'x')], EMPTY, 'u-elsewhere'), metadata: { namespace: 'default', name: 'creds-dev-global-terminal-barn', uid: 'u-elsewhere' } },
    ],
    clusterRoleBindings: [
      { ...rb('dev-global-terminal', [sa('barn', 'dev-global-terminal')], EMPTY, 'u-crb'), kind: 'ClusterRoleBinding', metadata: { name: 'dev-global-terminal', uid: 'u-crb' } },
      { ...rb('cluster-admin', [{ kind: 'Group', name: 'system:masters' }], EMPTY, 'u-admin'), kind: 'ClusterRoleBinding', metadata: { name: 'cluster-admin', uid: 'u-admin' } },
    ],
  };
}

/** A fake apiserver over the seeds: GET, DELETE with a uid precondition, POST to a collection. Records every call. */
function fakeK8s(state = seeds()) {
  const calls = [];
  const nsOf = (p) => /\/namespaces\/([^/]+)\/rolebindings/.exec(p)?.[1];
  const notFound = () => Object.assign(new Error('not found'), { status: 404 });
  let uids = 0;
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ p }`);
    let m;

    if (method === 'GET' && p === `${ RBAC }/namespaces/dev-system/rolebindings`) {
      return { items: structuredClone(state.roleBindings.filter((b) => b.metadata.namespace === 'dev-system')) };
    }
    if (method === 'GET' && p === `${ RBAC }/clusterrolebindings`) {
      return { items: structuredClone(state.clusterRoleBindings) };
    }
    if (method === 'GET' && p === '/api/v1/namespaces') {
      return { items: state.namespaces.map((name) => ({ metadata: { name } })) };
    }
    if (method === 'GET' && (m = /^\/api\/v1\/namespaces\/([^/]+)$/.exec(p))) {
      if (!state.namespaces.includes(m[1])) {
        throw notFound();
      }

      return { metadata: { name: m[1] } };
    }
    const list = p.includes('/clusterrolebindings') ? state.clusterRoleBindings : state.roleBindings;
    const find = (name) => list.findIndex((b) => b.metadata.name === name && (p.includes('/clusterrolebindings') || b.metadata.namespace === nsOf(p)));

    if (method === 'POST') {
      const body = JSON.parse(init.body);

      if (find(body.metadata.name) >= 0) {
        throw Object.assign(new Error('exists'), { status: 409 });
      }
      list.push({ ...body, metadata: { ...body.metadata, uid: `new-${ ++uids }` } });

      return body;
    }
    const name = decodeURIComponent(p.split('/').pop());
    const at = find(name);

    if (at < 0) {
      throw notFound();
    }
    if (method === 'GET') {
      return structuredClone(list[at]);
    }
    if (method === 'DELETE') {
      const pre = JSON.parse(init.body || '{}').preconditions?.uid;

      if (pre && pre !== list[at].metadata.uid) {
        throw Object.assign(new Error('precondition failed: uid'), { status: 409 });
      }
      list.splice(at, 1);

      return {};
    }
    throw new Error(`unexpected ${ method } ${ p }`);
  };

  return { k8s, calls, state };
}

test('plan lists exactly the S10 seeds as "subject namespace absent" and S9\'s live workspace binding, and writes nothing', async() => {
  const { k8s, calls } = fakeK8s();
  const plan = await MIGRATE_P1_GRANTS.plan({ k8s });

  assert.deepEqual(calls.filter((c) => !c.startsWith('GET ')), [], 'plan only reads');
  assert.deepEqual(plan.items.map((i) => [i.criterion, i.id, i.uid]), [
    ['S10', 'clusterrolebinding:dev-global-terminal', 'u-crb'],
    ['S10', 'rolebinding:dev-system/creds-dev-global-terminal-barn', 'u-barn'],
    ['S10', 'rolebinding:dev-system/creds-dev-global-terminal-extension-studio', 'u-es'],
    ['S10', 'rolebinding:dev-system/creds-dev-workspace-dev-mu-gone', 'u-gone'],
    ['S9', 'rolebinding:dev-system/creds-dev-workspace-dev-mu-a-ws1', 'u-ws1'],
  ]);
  for (const item of plan.items.filter((i) => i.criterion === 'S10')) {
    assert.match(item.why, /^subject namespace absent \(/);
  }
  assert.equal(plan.items.find((i) => i.id.endsWith('barn')).why, 'subject namespace absent (barn)');
  assert.match(plan.items.find((i) => i.criterion === 'S9').why, /dev-mu-a-ws1\/dev-workspace the shared Claude login/);
  assert.deepEqual(plan.counts, { s9: 1, s10: 4, left: 3 });
  assert.deepEqual(plan.notes.left.map((l) => l.name), ['creds-dev-global-terminal-live', 'creds-dev-global-terminal-user', 'creds-dev-workspace-dev-agents']);
  assert.match(plan.notes.left[0].why, /live-ns exists/);
  for (const item of plan.items) {
    assert.ok(item.will && item.path.startsWith(RBAC));
    assert.equal(item.copy.metadata.uid, undefined, 'the copy carries nothing the apiserver assigns');
    assert.equal(item.copy.metadata.resourceVersion, undefined);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan, 'the report is plain JSON, ready to be stored and hashed');
});

test('classify is pure and its order does not depend on the lists\' order', () => {
  const s = seeds();
  const one = migrateP1GrantsClassify(s);
  const two = migrateP1GrantsClassify({
    namespaces: [...s.namespaces].reverse(), roleBindings: [...s.roleBindings].reverse(), clusterRoleBindings: [...s.clusterRoleBindings].reverse(),
  });

  assert.deepEqual(two, one);
  assert.deepEqual(seeds(), s, 'the lists are not changed');
  assert.deepEqual(migrateP1GrantsClassify({}), { items: [], counts: { s9: 0, s10: 0, left: 0 }, notes: { left: [] } });
});

test('a binding with one subject namespace present and one absent is left', () => {
  const s = seeds();

  s.roleBindings = [rb('creds-dev-global-terminal-mixed', [sa('barn', 'x'), sa('live-ns', 'x')], EMPTY, 'u-mixed')];
  const plan = migrateP1GrantsClassify(s);

  assert.equal(plan.items.filter((i) => i.kind === 'RoleBinding').length, 0);
  assert.match(plan.notes.left[0].why, /live-ns exists/);
});

test('apply deletes each planned binding by uid and reads it back; a second apply answers already', async() => {
  const fake = fakeK8s();
  const plan = await MIGRATE_P1_GRANTS.plan({ k8s: fake.k8s });

  for (const item of plan.items) {
    assert.deepEqual(await MIGRATE_P1_GRANTS.apply(item, { k8s: fake.k8s }), { id: item.id, state: 'applied' });
  }
  const deletes = fake.calls.filter((c) => c.startsWith('DELETE '));

  assert.equal(deletes.length, 5);
  assert.ok(deletes.every((c) => plan.items.some((i) => c === `DELETE ${ i.path }`)), 'only planned bindings');
  assert.deepEqual(fake.state.roleBindings.map((b) => b.metadata.name).sort(), [
    'creds-dev-global-terminal-barn', 'creds-dev-global-terminal-live', 'creds-dev-global-terminal-user', 'creds-dev-workspace-dev-agents', 'dev-api',
  ], 'the left ones, the unrelated one, and the namesake outside dev-system stay');
  assert.deepEqual(fake.state.clusterRoleBindings.map((b) => b.metadata.name), ['cluster-admin']);
  const before = fake.calls.length;

  for (const item of plan.items) {
    assert.equal((await MIGRATE_P1_GRANTS.apply(item, { k8s: fake.k8s })).state, 'already');
  }
  assert.equal(fake.calls.slice(before).filter((c) => !c.startsWith('GET ')).length, 0, 'already writes nothing');
});

test('S10: a subject namespace that exists again stops the delete', async() => {
  const fake = fakeK8s();
  const item = (await MIGRATE_P1_GRANTS.plan({ k8s: fake.k8s })).items.find((i) => i.name === 'creds-dev-global-terminal-barn');

  fake.state.namespaces.push('barn');
  assert.deepEqual(await MIGRATE_P1_GRANTS.apply(item, { k8s: fake.k8s }), { id: item.id, state: 'skipped', why: 'subject namespace barn exists again' });
  assert.ok(fake.state.roleBindings.some((b) => b.metadata.uid === 'u-barn'));
});

test('a binding replaced since the plan (another uid, other subjects or another role) is skipped', async() => {
  for (const change of [
    (b) => {
      b.metadata.uid = 'u-replaced';
    },
    (b) => {
      b.subjects.push(sa('dev-mu-a-ws1', 'other'));
    },
    (b) => {
      b.roleRef.name = 'something-else';
    },
  ]) {
    const fake = fakeK8s();
    const item = (await MIGRATE_P1_GRANTS.plan({ k8s: fake.k8s })).items.find((i) => i.criterion === 'S9');

    change(fake.state.roleBindings.find((b) => b.metadata.name === item.name));
    const r = await MIGRATE_P1_GRANTS.apply(item, { k8s: fake.k8s });

    assert.equal(r.state, 'skipped');
    assert.match(r.why, /changed since the plan/);
    assert.equal(fake.calls.filter((c) => c.startsWith('DELETE ')).length, 0);
  }
});

test('restore creates each binding again from its copy; one never deleted, or made again, is left alone', async() => {
  const fake = fakeK8s();
  const plan = await MIGRATE_P1_GRANTS.plan({ k8s: fake.k8s });
  const [crb, barn] = plan.items;

  assert.deepEqual(await MIGRATE_P1_GRANTS.restore(barn, { k8s: fake.k8s }), { id: barn.id, state: 'nothing', why: 'it was never deleted' });
  for (const item of plan.items) {
    await MIGRATE_P1_GRANTS.apply(item, { k8s: fake.k8s });
  }
  for (const item of plan.items) {
    assert.deepEqual(await MIGRATE_P1_GRANTS.restore(item, { k8s: fake.k8s }), { id: item.id, state: 'restored' });
  }
  const back = fake.state.clusterRoleBindings.find((b) => b.metadata.name === 'dev-global-terminal');

  assert.deepEqual(back.subjects, crb.copy.subjects);
  assert.deepEqual(back.roleRef, crb.copy.roleRef);
  assert.equal(fake.calls.filter((c) => c === `POST ${ RBAC }/clusterrolebindings`).length, 1);
  assert.equal(fake.calls.filter((c) => c === `POST ${ RBAC }/namespaces/dev-system/rolebindings`).length, 4);
  assert.equal((await MIGRATE_P1_GRANTS.restore(barn, { k8s: fake.k8s })).why, 'a binding of that name exists again');
});

test('a failing apiserver is a failed item, never a throw', async() => {
  const fake = fakeK8s();
  const item = (await MIGRATE_P1_GRANTS.plan({ k8s: fake.k8s })).items[0];
  const broken = async() => {
    throw Object.assign(new Error('forbidden'), { status: 403 });
  };

  assert.deepEqual(await MIGRATE_P1_GRANTS.apply(item, { k8s: broken }), { id: item.id, state: 'failed', why: 'forbidden' });
  assert.equal((await MIGRATE_P1_GRANTS.restore(item, { k8s: broken })).state, 'failed');
});

test('the module follows the inlining rules: one prefix, no imports, no import.meta', () => {
  const src = fs.readFileSync(path.join(here, '..', 'dev-api', 'migrate-p1-grants.mjs'), 'utf8');

  assert.doesNotMatch(src, /^import /m);
  assert.doesNotMatch(src, /import\.meta|__dirname|__filename/);
  for (const m of src.matchAll(/^(?:export )?(?:const|function|async function) (\w+)/gm)) {
    assert.match(m[1], /^(migrateP1Grants|MIGRATE_P1_GRANTS)/, m[1]);
  }
  assert.deepEqual(Object.keys(MIGRATE_P1_GRANTS), ['name', 'label', 'count', 'title', 'plan', 'apply', 'restore']);
});
