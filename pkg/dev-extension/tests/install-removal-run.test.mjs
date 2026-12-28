// What a removal deletes, run as it ships (install-remove.ts) against a small cluster that owns things the way Kubernetes
// does: a Rancher's cluster belongs to its installation, and goes with it unless the delete lets go of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  removalEc2, removalForeign, removalGroups, removalKeepTypes, removalStays, removalTokenIsDev,
} from '../install-removal.mjs';
import { INSTALL_APPS } from '../install-objects.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL = '/k8s/clusters/local';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const CLUSTERS = '/apis/provisioning.cattle.io/v1/clusters';
const CLEANUP = 'appsplus.io/cleanup';
const UNINSTALL = '/v1/catalog.cattle.io.apps/cattle-ui-plugin-system/dev-extension?action=uninstall';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-removal-'));

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** install-remove.ts with its page imports replaced by stubs, its plain modules real, and its clock running at once. */
async function removal(cluster) {
  globalThis.removalRig = { listMachines: async() => [], ...cluster };
  fs.writeFileSync(path.join(dir, 'stubs.mjs'), [
    'export const reactive = (x) => x;',
    'export const devFetch = (...args) => globalThis.removalRig.devFetch(...args);',
    `export const clusterBase = (c) => '/k8s/clusters/' + c;`,
    'export const DEV_SYSTEM_NAMESPACE = \'dev-system\'; export const AGENT_NS = \'dev-agents\'; export const AGENT_CREDENTIAL_POLICY = \'policy\';',
    'export const K8S_METADATA_ONLY = \'metadata\'; export const PLUGIN_PATH = \'/plugin\';',
    'export const registerRemovalResume = () => {}; export const findChartRepo = async() => \'\';',
    'export const listMachines = () => globalThis.removalRig.listMachines(); export const removeMachine = (id) => globalThis.removalRig.removeMachine(id);',
    'export const workspaceHolds = (name, about) => globalThis.removalRig.workspaceHolds(name, about);',
    'export const readDrawerState = () => ({}); export const writeDrawerState = () => {};',
  ].join('\n'));
  const source = fs.readFileSync(path.join(PKG, 'install-remove.ts'), 'utf8')
    .replace(/(from |import\()'(\.\/[\w./-]+\.mjs)'/g, (_, how, f) => `${ how }'${ pathToFileURL(path.join(PKG, f)).href }'`)
    .replace(/(from |import\()'(?:vue|\.\/[\w-]+)'/g, '$1\'./stubs.mjs\'')
    .replace('const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));', 'const sleep = async(ms: number) => { (globalThis as any).removalRig.now += ms; };')
    .replaceAll('Date.now()', '(globalThis as any).removalRig.now');

  assert.match(source, /removalRig\.now \+= ms/, 'the clock is the test\'s');
  globalThis.removalRig.now = 1_000_000;
  const file = path.join(dir, `remove-${ Math.random().toString(36).slice(2) }.ts`);

  fs.writeFileSync(file, `${ source }\nexport { STEPS };\n`);

  return import(pathToFileURL(file).href);
}

/** The cluster: installations, the clusters they own, tokens; Kubernetes' garbage collection; and whether dev-api finishes deletes. */
function fakeCluster({ instances = [], clusters = [], devApi = true, tokens = [], refuse = () => null } = {}) {
  const c = {
    instances: new Map(instances.map((i) => [i.metadata.name, structuredClone(i)])),
    clusters:  new Map(clusters.map((x) => [x.metadata.name, structuredClone(x)])),
    tokens:    new Set(tokens.map((t) => t.id)),
    deleted:   [],
    awsDone:   true,
  };
  const status = (code) => Object.assign(new Error(`HTTP ${ code }`), { status: code });
  const gone = (name, orphan) => {
    c.instances.delete(name);
    for (const [k, x] of c.clusters) {
      if (x.metadata.labels['appsplus.io/instance'] === name && !orphan) {
        x.metadata.deletionTimestamp = 'now';
        if (c.awsDone) {
          c.clusters.delete(k);
        }
      }
    }
  };

  c.devFetch = async(url, init = {}) => {
    const method = init.method || 'GET';
    const [at, query = ''] = url.replace(LOCAL, '').split('?');
    const no = refuse(method, at);

    if (no) {
      throw status(no);
    }
    if (method === 'GET' && at === INSTANCES) {
      return { items: [...c.instances.values()] };
    }
    if (method === 'GET' && at === CLUSTERS) {
      return { items: [...c.clusters.values()] };
    }
    if (method === 'GET' && at === '/v3/tokens') {
      return { data: tokens.filter((t) => c.tokens.has(t.id)) };
    }
    if (at.startsWith(`${ INSTANCES }/`)) {
      const name = at.slice(INSTANCES.length + 1);
      const i = c.instances.get(name);

      if (!i) {
        throw status(404);
      }
      if (method === 'PATCH') {
        i.metadata.finalizers = JSON.parse(init.body).metadata.finalizers;
        if (i.metadata.deletionTimestamp && !i.metadata.finalizers.length) {
          gone(name, false);
        }

        return i;
      }
      c.deleted.push(name);
      if ((i.metadata.finalizers || []).length && !(devApi && !i.spec.provisionCluster?.enabled)) {
        i.metadata.deletionTimestamp = 'now';
      } else {
        gone(name, new URLSearchParams(query).get('propagationPolicy') === 'Orphan');
      }

      return {};
    }
    if (method === 'DELETE' && at.startsWith('/v3/tokens/')) {
      c.tokens.delete(at.split('/').pop());

      return {};
    }
    if (method === 'GET') {
      return { items: [] };
    }

    return {};
  };

  return c;
}

const instance = (name, app, { finalizer = false, workspace = false, provisions = false } = {}) => ({
  metadata: { name, finalizers: finalizer ? [CLEANUP] : [], labels: workspace ? { 'dev.rancher.io/workspace': name } : {} },
  spec:     { app, provisionCluster: { enabled: provisions } },
});
const owned = (name) => ({ metadata: { name: `c-${ name }`, labels: { 'appsplus.io/instance': name } } });

test('a Rancher left running keeps its cluster, whether or not its installation holds the cleanup finalizer', async() => {
  for (const finalizer of [false, true]) {
    const cluster = fakeCluster({
      instances: [instance('demo', 'rancher-single', { finalizer, provisions: true }), instance('lte-issue-1', 'lte-workspace', { finalizer: true, workspace: true })],
      clusters:  [owned('demo')],
    });
    const r = await removal(cluster);

    Object.assign(r.removalState, { choices: { cloudsChoice: 'leave' }, facts: { clouds: [{ name: 'demo' }] } });
    await r.STEPS.clouds();
    await r.STEPS.workspaces();
    assert.deepEqual([...cluster.instances.keys()], [], 'Workbench keeps no record of it');
    assert.deepEqual([...cluster.clusters.values()], [owned('demo')], `and its cluster is untouched (finalizer: ${ finalizer })`);
  }
});

test('a Rancher deleted with the removal is done when its cluster has gone, not when its installation has', async() => {
  const cluster = fakeCluster({ instances: [instance('demo', 'rancher-single', { finalizer: true, provisions: true })], clusters: [owned('demo'), owned('other')] });
  const r = await removal(cluster);

  Object.assign(r.removalState, { choices: { cloudsChoice: 'delete' }, facts: { clouds: [{ name: 'demo' }] } });
  cluster.awsDone = false;
  await assert.rejects(r.STEPS.clouds(), (e) => e.failure.what === 'AWS did not delete demo.');
  // Retry removal, with the installation gone and the machine still going.
  await assert.rejects(r.STEPS.clouds(), (e) => e.failure.what === 'AWS did not delete demo.');
  cluster.clusters.delete('c-demo');
  assert.equal(await r.STEPS.clouds(), '');
  assert.deepEqual([...cluster.clusters.keys()], ['c-other']);
});

test('an installation made from somebody\'s own App is neither counted nor deleted, and keeps the types', async() => {
  const theirs = instance('site', 'my-own-app');
  const cluster = fakeCluster({ instances: [theirs, instance('lte-issue-1', 'lte-workspace', { workspace: true })] });
  const r = await removal(cluster);

  assert.equal((await r.readRemovalFacts()).workspaces, 1);
  await r.STEPS.workspaces();
  assert.deepEqual(cluster.deleted, ['lte-issue-1']);
  assert.equal(removalForeign(theirs, INSTALL_APPS), true);
  assert.deepEqual(removalKeepTypes({ instances: [...cluster.instances.values()], devApps: INSTALL_APPS }), { keep: true, foreign: ['site'] });
});

test('with dev-api away, a workspace\'s delete is still finished, so nothing holds the types for good', async() => {
  const cluster = fakeCluster({ instances: [instance('lte-issue-1', 'lte-workspace', { finalizer: true, workspace: true })], devApi: false });
  const r = await removal(cluster);

  await r.STEPS.workspaces();
  assert.equal(cluster.instances.size, 0);
});

test('a list that cannot be read is never taken for an empty one: the row fails, and the types stay', async() => {
  const cluster = fakeCluster({ instances: [instance('site', 'my-own-app')], refuse: (method, at) => (method === 'GET' && at === INSTANCES ? 503 : null) });
  const deletes = [];
  const r = await removal({ devFetch: (url, init) => (init?.method === 'DELETE' ? deletes.push(url) : cluster.devFetch(url, init)) });

  await assert.rejects(r.STEPS.types(), /503/);
  await assert.rejects(r.STEPS.workspaces(), /503/);
  assert.deepEqual(deletes, []);
  // The review only counts: it opens on what could be read.
  assert.equal((await r.readRemovalFacts()).workspaces, 0);
});

test('tokens: one already gone is done, and one Rancher would not delete is said rather than counted', async() => {
  const tokens = [{ id: 'a', description: 'dev workspace lte-issue-1' }, { id: 'b', description: 'UI session' }];
  const done = await removal(fakeCluster({ tokens, refuse: (method, at) => (method === 'DELETE' && at === '/v3/tokens/a' ? 404 : null) }));

  await done.STEPS.tokens();
  assert.equal(done.removalState.facts.tokens, 1);
  const refused = await removal(fakeCluster({ tokens, refuse: (method, at) => (method === 'DELETE' && at === '/v3/tokens/a' ? 500 : null) }));

  await assert.rejects(refused.STEPS.tokens(), /500/);
});

test('Retry removal finishes when Rancher has uninstalled the extension meanwhile', async() => {
  const r = await removal(fakeCluster({ refuse: (method, at) => ([UNINSTALL.split('?')[0], '/plugin'].includes(at) ? 404 : null) }));

  assert.equal(await r.STEPS.extension(), '');
});

/** A cluster whose lists answer `items` by path, whatever they are selected by, as a server that ignores a selector would. */
const holding = (items, more = {}) => {
  const cluster = fakeCluster(more);

  return {
    ...cluster,
    devFetch: (url, init = {}) => {
      const at = url.replace(LOCAL, '').split('?')[0];

      return !init.method && items[at] ? { items: structuredClone(items[at]) } : cluster.devFetch(url, init);
    },
  };
};
const record = (kind, namespace, name, data = {}, labels = {}) => ({ metadata: { namespace, name, labels: { 'dev.rancher.io/kind': kind, ...labels } }, data });
const ec2Record = (namespace, names) => record('rancher-ec2', namespace, 'rancher-ec2', { 'instances.json': JSON.stringify({ instances: names.map((name) => ({ name, instanceId: `i-${ name }` })) }) });
const person = (id, displayName) => record('person-record', `dev-u-${ id }`, 'person', { 'person.json': JSON.stringify({ displayName }) }, { 'dev.rancher.io/owner': `local---${ id }` });

test('the review names the Ranchers on EC2, which nothing here deletes, and says their passwords go', async() => {
  const r = await removal(holding({
    '/api/v1/configmaps':                       [ec2Record('dev-u-a', ['one', 'two']), record('rancher-ec2', 'dev-u-b', 'rancher-ec2', { 'instances.json': '{' })],
    '/api/v1/namespaces/dev-system/configmaps': [{ ...ec2Record('dev-system', ['two', 'three']), metadata: { name: 'dev-rancher-ec2' } }, { metadata: { name: 'dev-settings' } }],
  }));
  const { ec2 } = await r.readRemovalFacts();

  assert.deepEqual(ec2.map((i) => i.name), ['one', 'two', 'three']);
  assert.match(removalStays({ ec2 }).at(-1), /^The 3 Ranchers agents made on EC2: one \(i-one\), two \(i-two\) and three \(i-three\)\. .* passwords Workbench kept for them are deleted/);
  assert.equal(removalStays({ ec2: [] }).some((s) => s.includes('EC2')), false);
  assert.deepEqual(removalEc2(null), []);
});

test('a read that failed is named in the review, never shown as nothing there', async() => {
  const r = await removal(fakeCluster({ refuse: (method, at) => (['/api/v1/configmaps', '/api/v1/persistentvolumes'].includes(at) ? 403 : null) }));
  const facts = await r.readRemovalFacts();

  assert.deepEqual(facts.unread, ['the machines and the Ranchers made on EC2', 'the volumes']);
  assert.equal(removalGroups(facts)[0].title, 'Workbench couldn\'t read the machines and the Ranchers made on EC2 and the volumes.');
  assert.equal(removalGroups({ unread: [] }).some((g) => g.warn), false);
});

test('the review names each person, the projects and volumes left behind, and this administrator\'s machines', async() => {
  const mine = { labels: { 'dev.rancher.io/workspace': 'lte-issue-1', 'dev.rancher.io/owner': 'local---user-a' } };
  const r = await removal({
    ...holding({
      '/api/v1/configmaps': [
        person('user-a', 'First Person'), person('user-b', ''),
        record('machine', 'dev-u-user-a', 'machine-1'), record('machine', 'dev-u-user-b', 'machine-2'), record('machine-workspace', 'dev-u-user-a', 'machine-workspace-home'),
      ],
      '/apis/management.cattle.io/v3/namespaces/local/projects': [
        { metadata: { name: 'p-1', labels: { 'dev.rancher.io/kind': 'person-project' } }, spec: { displayName: 'Workbench: First Person' } }, { metadata: { name: 'p-2' }, spec: { displayName: 'Default' } },
      ],
      '/api/v1/persistentvolumes': [{ metadata: { name: 'ws-a' }, spec: { storageClassName: 'workbench-tree' } }, { metadata: { name: 'ws-b' }, spec: { storageClassName: 'local-path' } }],
    }, { instances: [{ ...instance('lte-issue-1', 'lte-workspace'), metadata: { name: 'lte-issue-1', ...mine } }] }),
    listMachines: async() => [{ id: '1', name: 'home-server', publicKey: 'ssh-ed25519 AAAA workbench-1' }],
  });
  const facts = await r.readRemovalFacts();
  const stays = removalStays(facts).join('\n');

  assert.deepEqual(facts.perPerson, [{ name: 'First Person', workspaces: 1, machines: 1 }, { name: 'dev-u-user-b', workspaces: 0, machines: 1 }]);
  assert.equal(facts.people, 2);
  assert.deepEqual([facts.projects, facts.volumes], [['Workbench: First Person'], 1], 'only what Workbench made');
  assert.equal(removalGroups(facts).find((g) => g.id === 'machines').text, 'home-server and 1 of other people\'s. The 1 workspace on them leaves Workbench. No file on a machine is deleted.');
  assert.match(stays, /^1 Rancher project: Workbench: First Person\./m);
  assert.match(stays, /^1 PersistentVolume with the storage class workbench-tree\./m);
  assert.match(stays, /ends in workbench-1 on home-server\.$/m);
  assert.match(stays, /^On other people's machines, /m);
  assert.match(stays, /^Rancher API tokens Workbench made for other people, /m);
  // One person with nothing of these hears none of it.
  assert.equal(removalStays({ people: 1 }).length, 4);
});

test('work that is not on GitHub is asked of each workspace, and one that cannot answer is named, not passed over', async() => {
  const answers = { 'lte-issue-1': { known: true, changed: 2, stashed: 0, ahead: [] }, 'a-second-look': { known: true, changed: 0, stashed: 0, ahead: [] }, 'lte-issue-3': { known: false } };
  const asked = {};
  const instances = Object.keys(answers).map((name) => instance(name, 'lte-workspace', { workspace: true }));

  // What a workspace is for is on its labels, whatever it is called (workspace-identity.mjs).
  Object.assign(instances[1].metadata.labels, { 'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '7', 'dev.rancher.io/leased': 'true' });
  const r = await removal({
    ...fakeCluster({ instances }),
    workspaceHolds: async(name, about) => {
      asked[name] = about;

      return answers[name];
    },
  });
  const holds = await r.readRemovalHolds((await r.readRemovalFacts()).checkouts);

  assert.deepEqual(holds, { unpushed: [{ name: 'lte-issue-1', what: '2 uncommitted files' }], unchecked: ['lte-issue-3'] });
  assert.deepEqual(asked['a-second-look'], { repo: 'rancher/dashboard', pr: 7 }, 'a pull request\'s own commits are not lost work');
  assert.deepEqual(removalGroups(holds).filter((g) => g.warn).map((g) => g.title), [
    '1 workspace has work that isn\'t on GitHub: lte-issue-1 (2 uncommitted files).', '1 workspace couldn\'t be checked for work that isn\'t on GitHub: lte-issue-3.',
  ]);
});

test('what runs on the machines is ended before anything is deleted, and one that is off is named rather than waited for', async() => {
  const order = [];
  const cluster = fakeCluster({ instances: [instance('lte-issue-1', 'lte-workspace', { workspace: true })] });
  const answers = { 1: async() => ({ removed: true }), 2: async() => ({ removed: true, notEnded: ['chat'] }), 3: () => Promise.reject(Object.assign(new Error('timed out'), { name: 'AbortError' })) };
  const r = await removal({
    devFetch: (url, init) => {
      order.push(...(init?.method === 'DELETE' ? ['delete'] : []));

      return cluster.devFetch(url, init);
    },
    removeMachine: (id) => {
      order.push(id);

      return answers[id]();
    },
  });

  r.removalState.facts = { ownMachines: [{ id: '1', name: 'on' }, { id: '2', name: 'busy' }, { id: '3', name: 'off' }] };
  await r.STEPS.workspaces();
  assert.deepEqual(order, ['1', '2', '3', 'delete']);
  assert.deepEqual(r.removalState.facts.machinesLeft, ['busy', 'off']);
  assert.match(removalStays(r.removalState.facts).at(-1), /^Chats and terminals on busy and off, which Workbench could not end\./);
  // Pressed again: a machine that is back is ended, and one whose record had gone keeps what was found out.
  answers[3] = answers[1];
  answers[2] = () => Promise.reject(Object.assign(new Error('gone'), { status: 404 }));
  await r.STEPS.workspaces();
  assert.deepEqual(r.removalState.facts.machinesLeft, ['busy']);
});

test('people\'s bindings to Workbench\'s roles go before the roles, so the projects left behind can still be deleted', async() => {
  const PRTBS = '/apis/management.cattle.io/v3/projectroletemplatebindings';
  let bindings = [
    { metadata: { name: 'b-1', namespace: 'p-1' }, roleTemplateName: 'workbench-owner' }, { metadata: { name: 'b-2', namespace: 'p-9' }, roleTemplateName: 'project-member' },
  ];
  const cluster = fakeCluster();
  const deleted = [];
  const r = await removal({
    devFetch: (url, init) => {
      const at = url.replace(LOCAL, '').split('?')[0];

      if (at === PRTBS) {
        return { items: bindings };
      }
      if (init?.method === 'DELETE') {
        deleted.push(at);
        if (at.includes('/projectroletemplatebindings/')) {
          bindings = bindings.filter((b) => !at.endsWith(`/${ b.metadata.name }`));
        }
      }

      return cluster.devFetch(url, init);
    },
  });

  await r.STEPS.roles();
  assert.deepEqual(bindings.map((b) => b.metadata.name), ['b-2'], 'a binding of Rancher\'s own role is not touched');
  assert.equal(deleted[0], '/apis/management.cattle.io/v3/namespaces/p-1/projectroletemplatebindings/b-1');
  assert.ok(deleted.some((at) => at.endsWith('/roletemplates/workbench-owner')));
});

test('the token each person\'s workspaces share is Workbench\'s, as the one each workspace had before it is', () => {
  for (const description of ['dev workspace lte-issue-1', 'dev workspaces local---user-abcde', 'dev workspaces github-user---1234']) {
    assert.equal(removalTokenIsDev({ description }), true, description);
  }
  for (const description of ['dev workspaces', 'dev workspaces for my scripts', 'my dev workspace a']) {
    assert.equal(removalTokenIsDev({ description }), false, description);
  }
});

test('what stays says where a Rancher left running is deleted: its cluster is still this Rancher\'s', () => {
  const line = removalStays({ clouds: [{ name: 'demo' }], cloudsChoice: 'leave' }).find((s) => s.includes('demo'));

  assert.match(line, /They keep costing money until you delete them on Rancher's Cluster Management page\.$/);
});
