// Multi-user P2.2: the person record, the private namespace and the home (phase2-plan.md, 2.1 and P2.2).
//
// What is pinned here:
//   - the private namespace's two Roles (dev-api/person-namespace.mjs): the person's own reads ConfigMaps and gets
//     their store by name, external-services-api's gets the token, the store and the record by name; neither writes,
//     and each binds only its one subject (S25's shape);
//   - personEnsure (dev-api/person-record.mjs) against a fake apiserver and node: the namespace, the Roles and the home
//     before the record, the second call writing nothing, a namespace in a project refused, a failure leaving no record,
//     and no home made where the users folder is not mounted;
//   - only person-adopt's apply names the agent pod, and a record that is not `active` is never rewritten: a person
//     route leaves a restored record's paths alone and makes no home (pm round 2 B1);
//   - a record is read only in its own private namespace, in no project, so a ConfigMap a project owner writes cannot
//     point anybody's reads at somebody else's folders;
//   - node paths mapped to a pod's mounts, and external-services-api's template mounting the users folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { personIdCanonical, PERSON_ID_TOKEN_SECRET } from '../person-id.mjs';
import { personBrowserPlace } from '../dev-api/person-browser.mjs';
import { personNamespaceObjects, personNamespaceEnsure, PERSON_NAMESPACE_PERSON_READER } from '../dev-api/person-namespace.mjs';
import {
  personEnsure, personHomeMake, personRecordBody, personRecordParse, personRecordsFrom, personRecordFilter, personRecordMounts,
  personRecordPaths, personRecordPathOf, personRecordLegacyPlaces, personRecordActive, PERSON_RECORD_MOUNTS, PERSON_RECORD_KINDS,
  PERSON_RECORD_AGENT_POD, PERSON_RECORD_HOME_DIRS, PERSON_RECORD_SELECTOR,
} from '../dev-api/person-record.mjs';
import { extApiObjects } from '../ext-api-install.mjs';
import { NODE_USERS_MOUNT } from '../node-folders.mjs';

const EXT = { namespace: 'dev-system', name: 'external-services-api' };
const A = 'u-4xw7c';
const C = 'u-hfxl7';
const NS_A = `dev-u-${ A }`;
const RECORD_A = `/api/v1/namespaces/${ NS_A }/configmaps/person`;
const ROLES_A = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ NS_A }`;
const WRITES = ['create', 'update', 'patch', 'delete', 'deletecollection', 'escalate', 'bind', 'impersonate', '*'];

/** dev-api's mounts, as its Deployment holds them once phase 2's users folder is added (api.ts). */
const MOUNTS = {
  '/var/lib/rancher/extension-studio/agent': '/agent-workspace',
  '/var/lib/rancher/dev-workspaces':         '/dev-workspaces',
  '/var/lib/rancher/extension-studio/users': '/dev-users',
};
const ADOPT = { ...personRecordLegacyPlaces(MOUNTS), agentPod: PERSON_RECORD_AGENT_POD, finishedBy: 'local---u-mg272' };

/** The apiserver and the node, as far as person-record.mjs uses them: one log of every call, in order. */
function fakeCluster({ seed = {}, fail = () => false, mounted = ['/dev-users'] } = {}) {
  const objects = new Map(Object.entries(seed));
  const calls = [];
  const dirs = new Map();
  let version = 1;
  const status = (code) => Object.assign(new Error(String(code)), { status: code });

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    if (fail(method, at)) {
      throw status(500);
    }
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw status(404);
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      const where = `${ at }/${ body.metadata.name }`;

      if (objects.has(where)) {
        throw status(409);
      }
      objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } });

      return objects.get(where);
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);

      objects.set(at, { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } });

      return objects.get(at);
    }
    if (method === 'DELETE') {
      objects.delete(at);

      return {};
    }
    throw new Error(`${ method } not faked`);
  }
  const node = {
    promises: {
      stat: async(at) => (mounted.includes(at) || dirs.has(at) ? { isDirectory: () => true } : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))),
      mkdir: async(at, { mode }) => {
        calls.push(`mkdir ${ at }`);
        if (fail('mkdir', at)) {
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        }
        if (dirs.has(at)) {
          throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        }
        dirs.set(at, { mode, uid: 0 });
      },
      chown: async(at, uid) => {
        dirs.get(at).uid = uid;
      },
    },
  };

  return {
    k8s, fs: node, objects, calls, dirs,
  };
}

const ensure = (cluster, more = {}) => personEnsure({
  k8s: cluster.k8s, fs: cluster.fs, userId: A, displayName: 'Test A', reader: EXT, mounts: MOUNTS, ...more,
});
const writes = (calls) => calls.filter((c) => !c.startsWith('GET '));
const recordIn = (cluster, at = RECORD_A) => personRecordParse(cluster.objects.get(at));

// ── The namespace's Roles ───────────────────────────────────────────────────────────────────────

test('the person\'s Role reads their ConfigMaps, gets their store by name, opens their browser\'s desktop, binds only them, and writes nothing', () => {
  const objects = personNamespaceObjects({ userId: A, owner: personIdCanonical(A), reader: EXT });

  assert.equal(objects.personRole.metadata.name, PERSON_NAMESPACE_PERSON_READER);
  assert.equal(objects.personRole.metadata.namespace, NS_A);
  assert.deepEqual(objects.personRole.rules, [{
    apiGroups: [''], resources: ['configmaps'], verbs: ['get', 'list', 'watch'],
  }, {
    apiGroups: [''], resourceNames: ['secrets'], resources: ['secrets'], verbs: ['get'],
  }, {
    apiGroups: [''], resourceNames: ['http:browser:3000'], resources: ['services/proxy'], verbs: ['get', 'create'],
  }], 'ConfigMaps to read and watch, one Secret by name, one page by name, nothing else');
  // The apiserver holds `resourceNames` against the text in the path, so the two are one or the page is a 403.
  const { desktopPath } = personBrowserPlace({ userId: A, owner: personIdCanonical(A) });

  assert.equal(desktopPath, `/api/v1/namespaces/${ NS_A }/services/${ objects.personRole.rules[2].resourceNames[0] }/proxy/`);
  assert.deepEqual(objects.personRoleBinding.subjects, [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: A }], 'the user Rancher impersonates them as, and nobody else');
  assert.deepEqual(objects.personRoleBinding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_NAMESPACE_PERSON_READER });

  assert.deepEqual(objects.role.rules, [{
    apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET, 'secrets'], resources: ['secrets'], verbs: ['get'],
  }, {
    apiGroups: [''], resourceNames: ['person'], resources: ['configmaps'], verbs: ['get'],
  }], 'external-services-api: the token, the store and the record, each by name');
  assert.deepEqual(objects.roleBinding.subjects, [{ kind: 'ServiceAccount', name: EXT.name, namespace: EXT.namespace }]);

  for (const role of [objects.role, objects.personRole]) {
    for (const rule of role.rules.filter((r) => r.resources[0] !== 'services/proxy')) {
      assert.deepEqual(rule.verbs.filter((verb) => WRITES.includes(verb)), [], `${ role.metadata.name } grants no write`);
      assert.ok(rule.resources.every((r) => ['configmaps', 'secrets'].includes(r)), `${ role.metadata.name }: ConfigMaps and Secrets only`);
      assert.ok(rule.resources[0] === 'configmaps' || rule.resourceNames?.length, 'every Secret rule names its Secrets');
    }
  }
});

test('a namespace made in phase 1 is put right: the person\'s Role and binding added, a widened Role narrowed again', async() => {
  const cluster = fakeCluster();
  const owner = personIdCanonical(A);
  const phase1 = personNamespaceObjects({ userId: A, owner, reader: EXT });

  cluster.objects.set(`/api/v1/namespaces/${ NS_A }`, phase1.namespace);
  cluster.objects.set(`${ ROLES_A }/roles/workspace-token-reader`, { ...phase1.role, rules: [{ apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET], resources: ['secrets'], verbs: ['get'] }] });
  cluster.objects.set(`${ ROLES_A }/rolebindings/workspace-token-reader`, phase1.roleBinding);

  assert.deepEqual((await personNamespaceEnsure({
    k8s: cluster.k8s, userId: A, owner, reader: EXT,
  })).wrote, ['role', 'personRole', 'personRoleBinding']);
  cluster.objects.get(`${ ROLES_A }/roles/person-reader`).rules[1].verbs = ['get', 'list'];
  cluster.objects.get(`${ ROLES_A }/rolebindings/person-reader`).subjects.push({ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: C });
  assert.deepEqual((await personNamespaceEnsure({
    k8s: cluster.k8s, userId: A, owner, reader: EXT,
  })).wrote, ['personRole', 'personRoleBinding']);
  assert.deepEqual(cluster.objects.get(`${ ROLES_A }/roles/person-reader`).rules[1].verbs, ['get']);
  assert.deepEqual(cluster.objects.get(`${ ROLES_A }/rolebindings/person-reader`).subjects.map((s) => s.name), [A], 'C is unbound again');
});

// ── personEnsure ────────────────────────────────────────────────────────────────────────────────

test('a new person: namespace, Roles and home first, the record last; the second call writes nothing', async() => {
  const cluster = fakeCluster();
  const { record, wrote } = await ensure(cluster);
  const order = writes(cluster.calls);

  assert.deepEqual(wrote, ['namespace', 'role', 'roleBinding', 'personRole', 'personRoleBinding', 'home', 'record']);
  assert.equal(order.at(-1), `POST /api/v1/namespaces/${ NS_A }/configmaps`, 'the record is the last thing written');
  assert.ok(order.indexOf(`mkdir /dev-users/${ A }`) > order.indexOf(`POST ${ ROLES_A }/rolebindings`), 'the home after the Roles');
  assert.ok(order.indexOf(`POST ${ ROLES_A }/roles`) > order.indexOf('POST /api/v1/namespaces'), 'the Roles after the namespace');

  assert.deepEqual(record, {
    v:           1,
    userId:      A,
    owner:       'local---u-4xw7c',
    displayName: 'Test A',
    projectId:   '',
    home:        `/var/lib/rancher/extension-studio/users/${ A }`,
    paths:       {
      notes:       `/var/lib/rancher/extension-studio/users/${ A }/strata`,
      automations: `/var/lib/rancher/extension-studio/users/${ A }/automations`,
      artifacts:   `/var/lib/rancher/extension-studio/users/${ A }/artifacts`,
      githubStore: `/var/lib/rancher/extension-studio/users/${ A }/github-store`,
    },
    parts:      ['.assistant', '.jira', '.dependabot', 'jira-*', '*-pr-*/review'],
    agentPod:   '',
    moved:      PERSON_RECORD_KINDS,
    state:      'active',
    adoptedBy:  '',
    finishedBy: '',
  });
  assert.deepEqual(recordIn(cluster), record, 'what is kept reads back the same');
  const kept = cluster.objects.get(RECORD_A).metadata.labels;

  assert.deepEqual(kept, { 'dev.rancher.io/kind': 'person-record', 'dev.rancher.io/user': A, 'dev.rancher.io/owner': 'local---u-4xw7c' });
  assert.equal(PERSON_RECORD_SELECTOR, 'dev.rancher.io/kind=person-record');
  assert.deepEqual([...cluster.dirs.keys()], [`/dev-users/${ A }`, ...PERSON_RECORD_HOME_DIRS.map((d) => `/dev-users/${ A }/${ d }`)]);
  assert.ok([...cluster.dirs.values()].every((d) => d.mode === 0o700 && d.uid === 1000), 'private to the agent\'s user');

  cluster.calls.length = 0;
  assert.deepEqual(await ensure(cluster), { record, wrote: [] });
  assert.deepEqual(writes(cluster.calls), [], 'nothing written the second time');
});

test('a failure part way leaves no record, and the next call finishes it', async() => {
  for (const [what, fail] of [
    ['a Role', (method, at) => method === 'POST' && at.endsWith('/roles')],
    ['a binding', (method, at) => method === 'POST' && at.endsWith('/rolebindings')],
    ['the home', (method, at) => method === 'mkdir' && at.endsWith('/artifacts')],
  ]) {
    let failing = true;
    const cluster = fakeCluster({ fail: (method, at) => failing && fail(method, at) });

    await assert.rejects(ensure(cluster), what);
    assert.equal(cluster.objects.has(RECORD_A), false, `${ what } failed: no record`);
    failing = false;
    await ensure(cluster);
    assert.equal(recordIn(cluster).state, 'active', `${ what }: the next call makes it`);
  }
});

test('no home where the users folder is not mounted, and nothing at all is written', async() => {
  const old = fakeCluster();
  const { '/var/lib/rancher/extension-studio/users': _users, ...before } = MOUNTS;

  await assert.rejects(ensure(old, { mounts: before }), (e) => e.status === 503 && /no \/dev-users mount/.test(e.message));
  assert.deepEqual(writes(old.calls), [], 'a dev-api on the template before phase 2 writes nothing');

  // The mount is in the Deployment but not in this pod yet: the home would be made in the container's own disk.
  const unmounted = fakeCluster({ mounted: [] });

  await assert.rejects(ensure(unmounted), (e) => e.status === 503 && /not mounted in this pod/.test(e.message));
  assert.equal(unmounted.objects.has(RECORD_A), false);
  assert.equal(unmounted.dirs.size, 0);
});

test('a namespace of that name in a project, or not marked as theirs, gets no home and no record', async() => {
  for (const ns of [
    { metadata: { name: NS_A, labels: { 'dev.rancher.io/user': A }, annotations: { 'field.cattle.io/projectId': 'local:p-jdtgq' } } },
    { metadata: { name: NS_A, labels: {} } },
  ]) {
    const cluster = fakeCluster({ seed: { [`/api/v1/namespaces/${ NS_A }`]: ns } });

    await assert.rejects(ensure(cluster), (e) => e.status === 409);
    assert.equal(cluster.objects.has(RECORD_A), false);
    assert.equal(cluster.dirs.size, 0);
  }
});

test('only person-adopt names the agent pod: two administrators\' first calls make records that name none', async() => {
  const cluster = fakeCluster();

  for (const userId of [A, C]) {
    await ensure(cluster, { userId });
  }
  for (const userId of [A, C]) {
    assert.equal(recordIn(cluster, `/api/v1/namespaces/dev-u-${ userId }/configmaps/person`).agentPod, '');
  }

  const adopted = fakeCluster();
  const { record, wrote } = await ensure(adopted, { adopt: ADOPT });

  assert.equal(record.agentPod, 'dev-agents/agent');
  assert.equal(record.adoptedBy, 'person-adopt');
  assert.equal(record.finishedBy, 'local---u-mg272');
  assert.deepEqual(record.moved, [], 'nothing is moved until each copy says so');
  assert.equal(record.home, '/var/lib/rancher/extension-studio/agent', 'the agent\'s folder is their home');
  assert.deepEqual(record.paths, {
    notes:       '/var/lib/rancher/dev-workspaces/.strata',
    automations: '/var/lib/rancher/dev-workspaces/.automations',
    artifacts:   '/var/lib/rancher/dev-workspaces/.artifacts',
    githubStore: '/var/lib/rancher/dev-workspaces/.github-store',
  }, 'where their data already is');
  assert.ok(!wrote.includes('home') && adopted.dirs.size === 0, 'nothing is made in the adopted places');
});

test('a restored record is never rewritten by a person route, and person-adopt makes it active with its own paths', async() => {
  const cluster = fakeCluster();
  const { record } = await ensure(cluster, { adopt: ADOPT });

  // Undo: person-adopt's restore marks it, and nothing else.
  cluster.objects.set(RECORD_A, { ...personRecordBody({ ...record, state: 'restored' }), metadata: { ...personRecordBody(record).metadata, resourceVersion: '50' } });
  cluster.calls.length = 0;
  const after = await ensure(cluster, { displayName: 'Renamed' });

  assert.deepEqual(after, { record: null, state: 'restored', wrote: [] });
  assert.deepEqual(writes(cluster.calls), [], 'no namespace, Role, home or record write');
  assert.equal(recordIn(cluster).paths.notes, '/var/lib/rancher/dev-workspaces/.strata', 'the notes stay where they are');
  assert.equal(personRecordActive(recordIn(cluster)), false, 'read as no record');
  assert.equal(cluster.dirs.size, 0, 'no fresh home to hide them behind');

  // Finish again, as another administrator, with places that would differ: the record keeps its own.
  const again = await ensure(cluster, { adopt: { ...ADOPT, paths: { ...ADOPT.paths, notes: '/elsewhere/.strata' }, finishedBy: 'local---u-hfxl7' } });

  assert.equal(again.record.state, 'active');
  assert.deepEqual(again.record.paths, record.paths);
  assert.equal(again.record.finishedBy, 'local---u-hfxl7');
  assert.deepEqual(again.wrote, ['record']);
  cluster.calls.length = 0;
  assert.deepEqual((await ensure(cluster, { adopt: { ...ADOPT, finishedBy: 'local---u-hfxl7' } })).wrote, [], 'applied twice, the second writes nothing');
});

test('a home of their own is never adopted into, and a record that cannot be read is left alone', async() => {
  const own = fakeCluster();

  await ensure(own);
  const before = own.objects.get(RECORD_A);

  await assert.rejects(ensure(own, { adopt: ADOPT }), (e) => e.status === 409);
  assert.deepEqual(own.objects.get(RECORD_A), before);

  const garbled = fakeCluster({ seed: { [RECORD_A]: { metadata: { namespace: NS_A, name: 'person', labels: { 'dev.rancher.io/kind': 'person-record', 'dev.rancher.io/user': A } }, data: { 'person.json': '{"v":1,' } } } });

  await assert.rejects(ensure(garbled), (e) => e.status === 409);
  assert.deepEqual(writes(garbled.calls), [], 'not taken for none and written over');
});

test('two calls at once make one record, and the second answers it', async() => {
  const cluster = fakeCluster();
  const [one, two] = await Promise.all([ensure(cluster), ensure(cluster)]);

  assert.deepEqual(one.record, two.record);
  assert.deepEqual(recordIn(cluster), one.record);
});

// ── Reading records ─────────────────────────────────────────────────────────────────────────────

test('a record is read only in its own private namespace, in no project, and only as its user\'s canonical owner', async() => {
  const cluster = fakeCluster();
  const { record } = await ensure(cluster);
  const good = cluster.objects.get(RECORD_A);
  const ns = cluster.objects.get(`/api/v1/namespaces/${ NS_A }`);
  const json = (change) => ({ ...good, data: { 'person.json': JSON.stringify({ ...record, ...change }) } });

  assert.deepEqual(personRecordParse(good), record);
  for (const [why, configMap] of [
    ['another user\'s namespace', { ...good, metadata: { ...good.metadata, namespace: `dev-u-${ C }` } }],
    ['another name', { ...good, metadata: { ...good.metadata, name: 'person-2' } }],
    ['a user label that is not the record\'s', { ...good, metadata: { ...good.metadata, labels: { ...good.metadata.labels, 'dev.rancher.io/user': C } } }],
    ['a legacy owner name', json({ owner: 'github-user---583231' })],
    ['an unknown state', json({ state: 'paused' })],
    ['a relative path', json({ paths: { ...record.paths, notes: 'strata' } })],
    ['a path out of its folder', json({ paths: { ...record.paths, notes: '/var/lib/rancher/extension-studio/users/u-4xw7c/../u-hfxl7/strata' } })],
    ['no version', json({ v: 2 })],
  ]) {
    assert.equal(personRecordParse(configMap), null, why);
  }

  assert.equal(personRecordFilter(good), true);
  assert.equal(personRecordFilter({ ...good, metadata: { ...good.metadata, namespace: 'dev-lte-mu-a-ws1' } }), false, 'a workspace namespace holds no record');
  assert.deepEqual([...personRecordsFrom([good], [ns]).keys()], [A]);
  // A project owner made `dev-u-<C>` in their project and wrote a record there pointing at A's notes.
  const forged = personRecordBody({ ...record, userId: C, owner: personIdCanonical(C) });
  const squat = { metadata: { name: `dev-u-${ C }`, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': C }, annotations: { 'field.cattle.io/projectId': 'local:p-cst4c' } } };

  assert.ok(personRecordParse(forged), 'the record itself is well formed');
  assert.deepEqual([...personRecordsFrom([good, forged], [ns, squat]).keys()], [A], 'its namespace is in a project, so it is not read');
  assert.deepEqual([...personRecordsFrom([good, forged], [ns]).keys()], [A], 'nor with no namespace known for it');
  const labeled = { metadata: { ...squat.metadata, annotations: {}, labels: { ...squat.metadata.labels, 'field.cattle.io/projectId': 'p-cst4c' } } };

  assert.deepEqual([...personRecordsFrom([good, forged], [ns, labeled]).keys()], [A], 'nor with only the project label left on it');
});

// ── Paths and mounts ────────────────────────────────────────────────────────────────────────────

test('node paths map to the pod\'s own mounts, read from its Deployment; a folder not mounted here is empty', () => {
  const deployment = {
    spec: {
      template: {
        spec: {
          containers: [{
            name:         'api',
            volumeMounts: [
              { name: 'seed', mountPath: '/seed' },
              { name: 'agent-workspace', mountPath: '/agent-workspace', readOnly: true },
              { name: 'workspaces', mountPath: '/dev-workspaces' },
              { name: 'users', mountPath: '/dev-users' },
            ],
          }],
          volumes: [
            { name: 'seed', configMap: { name: 'dev-api' } },
            { name: 'agent-workspace', hostPath: { path: '/var/lib/rancher/extension-studio/agent', type: 'DirectoryOrCreate' } },
            { name: 'workspaces', hostPath: { path: '/var/lib/rancher/dev-workspaces', type: 'DirectoryOrCreate' } },
            { name: 'users', hostPath: { path: '/var/lib/rancher/extension-studio/users/', type: 'DirectoryOrCreate' } },
          ],
        },
      },
    },
  };

  assert.deepEqual(personRecordMounts(deployment), MOUNTS);
  assert.deepEqual(personRecordPaths({ home: `/var/lib/rancher/extension-studio/users/${ A }`, paths: personRecordLegacyPlaces(MOUNTS).paths }, MOUNTS), {
    home: `/dev-users/${ A }`, notes: '/dev-workspaces/.strata', automations: '/dev-workspaces/.automations', artifacts: '/dev-workspaces/.artifacts', githubStore: '/dev-workspaces/.github-store',
  });
  assert.equal(personRecordPathOf('/var/lib/rancher/extension-studio/agent', MOUNTS), '/agent-workspace');
  assert.equal(personRecordPathOf('/var/lib/rancher/extension-studio/agentx', MOUNTS), '', 'a prefix of a name is not its folder');
  assert.equal(personRecordPathOf('/var/lib/rancher/dev-workspaces/../etc', MOUNTS), '');
  assert.deepEqual(personRecordLegacyPlaces({}).paths, {
    notes: '', automations: '', artifacts: '', githubStore: '',
  }, 'no places where nothing is mounted');
});

test('a home on a real disk: its folders, private, owned by the given user; never outside the users folder', async() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'person-home-'));
  const uid = process.getuid();
  const gid = process.getgid();

  try {
    const made = await personHomeMake(`${ root }/${ A }`, {
      fs, root, uid, gid,
    });

    assert.deepEqual(made.made.length, 1 + PERSON_RECORD_HOME_DIRS.length);
    for (const dir of [A, ...PERSON_RECORD_HOME_DIRS.map((d) => `${ A }/${ d }`)]) {
      const stat = fs.statSync(path.join(root, dir));

      assert.equal(stat.mode & 0o777, 0o700, dir);
      assert.equal(stat.uid, uid, dir);
    }
    assert.deepEqual((await personHomeMake(`${ root }/${ A }`, {
      fs, root, uid, gid,
    })).made, [], 'made once');
    for (const bad of [`${ root }/${ A }/x`, `${ root }/../${ A }`, `${ root }x/${ A }`, root]) {
      await assert.rejects(personHomeMake(bad, {
        fs, root, uid, gid,
      }), (e) => e.status === 400, bad);
    }
    await assert.rejects(personHomeMake(`${ root }/nowhere/${ A }`, {
      fs, root: `${ root }/nowhere`, uid, gid,
    }), (e) => e.status === 503);
    assert.equal(fs.existsSync(`${ root }/nowhere`), false, 'the missing folder is not made');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('external-services-api mounts the users folder where dev-api does, writable, as the page chose it', () => {
  const spec = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces', usersHostPath: '/var/lib/rancher/dev-extension/users' }).deployment.spec.template.spec;

  assert.equal(PERSON_RECORD_MOUNTS.users, NODE_USERS_MOUNT, 'dev-api\'s record and the page agree on the mount');
  assert.deepEqual(spec.volumes.find((v) => v.name === 'users'), { name: 'users', hostPath: { path: '/var/lib/rancher/dev-extension/users', type: 'DirectoryOrCreate' } });
  assert.deepEqual(spec.containers[0].volumeMounts.find((m) => m.name === 'users'), { name: 'users', mountPath: '/dev-users' });
  assert.equal(spec.containers[0].ports.length, 1, 'no new containerPort');
  assert.match(extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' }).deployment.spec.template.spec.volumes.find((v) => v.name === 'users').hostPath.path, /^\/var\/lib\/rancher\/.+\/users$/, 'the node folder in use, when none is given');
});
