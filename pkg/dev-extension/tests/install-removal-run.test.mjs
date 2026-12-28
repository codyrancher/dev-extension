// What a removal deletes, run as it ships (install-remove.ts) against a small cluster that owns things the way Kubernetes
// does: a Rancher's cluster belongs to its installation, and goes with it unless the delete lets go of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  removalEc2, removalFoldersOf, removalForeign, removalGroups, removalKeepTypes, removalKeysScript, removalStays, removalTokenIsDev, removalUnfinished,
} from '../install-removal.mjs';
import { NODE_AGENT, NODE_ROOT, NODE_USERS } from '../node-folders.mjs';
import { installLeftover } from '../install-checks.mjs';
import { INSTALL_APPS } from '../install-objects.mjs';
import { installRowMessage, installRowWords } from '../install-messages.mjs';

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
    'export const knownStatus = (name) => globalThis.removalRig.knownStatus?.(name) || null; export const WORKSPACE_TITLE_ANNOTATION = \'dev.rancher.io/title\';',
    'export const readDrawerState = () => ({}); export const writeDrawerState = () => {};',
  ].join('\n'));
  const source = fs.readFileSync(path.join(PKG, 'install-remove.ts'), 'utf8')
    .replace(/(from |import\()'(\.\/[\w./-]+\.mjs)'/g, (_, how, f) => `${ how }'${ pathToFileURL(path.join(PKG, f)).href }'`)
    .replace(/(from |import\()'(?:vue|\.\/[\w/-]+)'/g, '$1\'./stubs.mjs\'')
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
const volume = (name, storageClassName = 'workbench-tree') => ({ metadata: { name }, spec: { storageClassName } });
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
      '/api/v1/persistentvolumes': [volume('ws-a'), volume('ws-b', 'local-path')],
    }, { instances: [{ ...instance('lte-issue-1', 'lte-workspace'), metadata: { name: 'lte-issue-1', ...mine } }] }),
    listMachines: async() => [{ id: '1', name: 'home-server', publicKey: 'ssh-ed25519 AAAA workbench-1' }],
  });
  const facts = await r.readRemovalFacts();
  const stays = removalStays(facts).join('\n');

  assert.deepEqual(facts.perPerson, [{ name: 'First Person', workspaces: 1, machines: 1 }, { name: 'Someone without a name here', workspaces: 0, machines: 1 }]);
  assert.equal(facts.people, 2);
  assert.deepEqual([facts.projects, facts.volumes], [['Workbench: First Person'], 1], 'only what Workbench made');
  assert.equal(removalGroups(facts).find((g) => g.id === 'machines').text, 'home-server and 1 of other people\'s. The workspace on them leaves Workbench. The keys and passwords saved for them are deleted. No file on a machine is deleted.');
  assert.match(removalGroups({ machines: 1, ownMachines: [{ name: 'home-server' }] }).find((g) => g.id === 'machines').text, /^home-server\. The key or password saved for it is deleted\./);
  assert.match(stays, /^1 Rancher project: Workbench: First Person\./m);
  assert.match(stays, /^1 PersistentVolume with the storage class workbench-tree\./m);
  assert.match(stays, /ends in workbench-1 on home-server\.$/m);
  assert.match(stays, /^On other people's machines, /m);
  assert.match(stays, /^Rancher API tokens Workbench made for other people, /m);
  // One person with nothing of these hears none of it.
  assert.equal(removalStays({ people: 1 }).length, 4);
});

test('a person who never opened Workbench has the name Rancher has, and a machine never signed in to is not said to hold a key', async() => {
  const people = [person('user-a', 'First Person'), person('user-b', ''), person('user-c', '')];
  const cluster = holding({ '/api/v1/configmaps': [...people, record('machine', 'dev-u-user-a', 'machine-1', { id: '1' }), record('machine', 'dev-u-user-a', 'machine-2', { id: '2', adding: 'true' })] });
  const users = [{ id: 'user-a', name: 'Rancher Name' }, { id: 'user-b', name: 'Second Person' }, { id: 'user-c', username: 'third' }];
  const machines = ['1', '2'].map((id) => ({ id, name: `server-${ id }`, publicKey: `ssh-ed25519 AAAA workbench-${ id }` }));
  const r = await removal({
    ...cluster, devFetch: async(url, init) => (url.startsWith('/v3/users') ? { data: users } : cluster.devFetch(url, init)), listMachines: async() => machines,
  });
  const facts = await r.readRemovalFacts();
  const stays = removalStays(facts).join('\n');

  assert.deepEqual(facts.perPerson.map((p) => p.name), ['First Person', 'Second Person', 'third']);
  assert.match(stays, /ends in workbench-1 on server-1\.$/m);
  assert.doesNotMatch(stays, /workbench-2/);
  assert.deepEqual(facts.ownMachines.map((m) => m.id), ['1', '2'], 'its record is still removed');
});

/** The pod that deletes the folders: `phases` is what it is in, by how long after its start (ms), and `log` what it wrote. */
async function deleting(t, phases, { log = '', there = null, waiting } = {}) {
  let pod = there;
  const cluster = fakeCluster();
  const seen = { made: 0, deleted: [] };
  const at = '/api/v1/namespaces/default/pods';
  const now = () => globalThis.removalRig.now;
  const phase = () => phases.filter(([from]) => now() - pod.since >= from).pop()[1];
  const r = await removal({
    ...cluster,
    devFetch: async(url, init = {}) => {
      const where = url.replace(LOCAL, '');

      if (where === at && init.method === 'POST') {
        pod = { since: now() };
        seen.made++;

        return {};
      }
      if (where !== `${ at }/dev-remove-folders`) {
        return cluster.devFetch(url, init);
      }
      if (!pod) {
        throw Object.assign(new Error('HTTP 404'), { status: 404 });
      }
      if (init.method === 'DELETE') {
        seen.deleted.push(phase());
        pod = null;

        return {};
      }

      return { status: { phase: phase(), startTime: new Date(pod.since).toISOString(), containerStatuses: waiting ? [{ state: { waiting } }] : [] } };
    },
  });

  t.mock.method(globalThis, 'fetch', async() => ({ ok: true, text: async() => log }));

  const row = { id: 'folders', startedAt: now() };

  return { r, seen, row, start: now() };
}

test('folders that take longer than three minutes to delete are waited for, and one still deleting is taken up, not started over', async(t) => {
  const phases = [[0, 'Pending'], [20_000, 'Running'], [25 * 60_000, 'Succeeded']];
  const long = await deleting(t, phases, { log: 'freed 2048\n' });

  assert.equal(await long.r.STEPS.folders(long.row), '');
  assert.equal(long.r.removalState.facts.folderBytes, 2048);
  assert.deepEqual(long.seen, { made: 1, deleted: ['Succeeded'] });

  const since = 1_000_000 - 10 * 60_000;
  const again = await deleting(t, phases, { there: { since } });

  assert.equal(await again.r.STEPS.folders(again.row), '');
  assert.deepEqual(again.seen, { made: 0, deleted: ['Succeeded'] });
  assert.equal(again.row.startedAt, since, 'timed from when it began, not from the reload');
});

test('a pod that never starts, and one that ends before it is done, each say so in their own words', async(t) => {
  const stuck = await deleting(t, [[0, 'Pending']], { waiting: { reason: 'ErrImagePull', message: 'registry.example.com: no such host' } });

  await assert.rejects(stuck.r.STEPS.folders(stuck.row), ({ failure }) => /couldn't start the pod/.test(failure.what) && /no such host/.test(failure.quote));
  assert.ok(globalThis.removalRig.now - stuck.start < 4 * 60_000, 'after three minutes');

  const failed = await deleting(t, [[0, 'Running'], [5_000, 'Failed']], { log: 'rm: cannot remove one: Device or resource busy' });

  await assert.rejects(failed.r.STEPS.folders(failed.row), ({ failure }) => /are not all deleted/.test(failure.what) && /resource busy/.test(failure.quote));
});

test('a slow removal row says how long it has been, and asks for nothing', () => {
  const row = { id: 'folders', label: 'Folders on the node', status: 'running', startedAt: 1, typicalMs: 40_000 };

  assert.equal(installRowMessage(row, 300_001, { removal: true }), null);
  assert.equal(installRowWords({ state: 'slow', elapsedMs: 300_000, removal: true }), 'Removing · 5 min so far');
  assert.match(installRowMessage({ ...row, resourceLabel: 'the pod' }, 300_001).fix, /Retry setup/, 'setup\'s own still does');
});

test('the volumes left are counted when the removal ends, not when its sheet was opened', async() => {
  const volumes = [volume('ws-a')];
  const r = await removal(holding({ '/api/v1/persistentvolumes': volumes }));
  const facts = await r.readRemovalFacts();

  for (const id of Object.keys(r.STEPS)) {
    r.STEPS[id] = async() => '';
  }
  r.STEPS.namespaces = async() => {
    volumes.push(volume('ws-b'), volume('ws-c'));

    return '';
  };
  assert.equal(facts.volumes, 1);
  await r.startRemoval({ keepFolders: true, cloudsChoice: '', reinstall: false }, facts);
  assert.equal(r.removalState.done, true);
  assert.match(r.removalState.stays.join('\n'), /^3 PersistentVolumes with the storage class workbench-tree\./m);
});

test('folders that are kept are noted on the node for the next setup, and the note goes when a removal deletes them', async() => {
  const node = { metadata: { name: 'node-1', annotations: {} } };
  let busy = 2;

  /** One removal on that node; `phase` is how the pod that deletes the folders ends. */
  const remove = async(keepFolders, phase = 'Succeeded') => {
    let pod = null;
    const r = await removal({
      devFetch: async(url, init = {}) => {
        const at = url.replace(LOCAL, '');

        if (at === '/api/v1/nodes') {
          return { items: [node] };
        }
        if (at === '/api/v1/nodes/node-1' && busy-- > 0) {
          throw Object.assign(new Error('etcdserver: request timed out'), { status: 500 });
        }
        if (at === '/api/v1/nodes/node-1') {
          for (const [key, value] of Object.entries(JSON.parse(init.body).metadata.annotations)) {
            value === null ? delete node.metadata.annotations[key] : node.metadata.annotations[key] = value;
          }
        }
        if (at.startsWith('/api/v1/namespaces/default/pods')) {
          pod = { POST: { status: { phase } }, DELETE: null }[init.method] ?? (init.method ? null : pod);

          return pod;
        }

        return {};
      },
    });

    for (const id of Object.keys(r.STEPS).filter((one) => one !== 'folders')) {
      r.STEPS[id] = async() => '';
    }
    await r.startRemoval({ keepFolders, cloudsChoice: '', reinstall: false }, {});

    return r.removalState;
  };

  assert.equal((await remove(true)).done, true);
  assert.match(removalFoldersOf(node).at, /^\d{4}-/, 'written though Rancher was busy at first');
  assert.equal(installLeftover({ keptFolders: removalFoldersOf(node) }).kind, 'folders', 'and the next consent card says so');
  assert.equal((await remove(false, 'Failed')).done, false);
  assert.ok(removalFoldersOf(node), 'still there while some of them are');
  assert.equal((await remove(false)).done, true);
  assert.equal(removalFoldersOf(node), null);

  // One that is refused for good does not hold the removal up.
  busy = Infinity;
  assert.equal((await remove(true)).done, true);
});

/** A made-up node in a folder of its own, and the pod's command run on it. `rm` refuses what is under a home named `stuck`. */
function keysNode() {
  const node = fs.mkdtempSync(path.join(dir, 'node-'));
  const at = (file) => path.join(node, 'host', file);
  const bin = path.join(node, 'bin');

  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'rm'), '#!/bin/sh\ncase "$*" in *stuck*) exit 1;; esac\nexec /bin/rm "$@"\n', { mode: 0o755 });

  return {
    at,
    there: (file) => fs.existsSync(at(file)),
    put:   (file) => {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), 'kept');
    },
    link: (from, to) => {
      fs.mkdirSync(path.dirname(at(from)), { recursive: true });
      fs.symlinkSync(at(to), at(from));
    },
    run: () => {
      const script = removalKeysScript().replaceAll('/host', path.join(node, 'host'));
      const { status, stdout } = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { PATH: `${ bin }:${ process.env.PATH }` } });

      return { status, left: stdout.split('\n').filter(Boolean) };
    },
  };
}

test('from folders that are kept, only the keys and passwords for machines are deleted', () => {
  const node = keysNode();
  const kept = [`${ NODE_AGENT }/.claude/one.jsonl`, `${ NODE_AGENT }/project/.machines/file`, `${ NODE_USERS }/u-one/notes.md`, `${ NODE_ROOT }/browser-config/.machines/file`, `${ NODE_USERS }/a-file`];
  const keys = [`${ NODE_AGENT }/.machines/m-1/id`, `${ NODE_USERS }/u-one/.machines/m-2/password`, `${ NODE_USERS }/u two/.machines/askpass`];

  [...kept, ...keys].forEach(node.put);
  assert.deepEqual(node.run(), { status: 0, left: [] });
  assert.deepEqual(kept.filter((file) => !node.there(file)), []);
  assert.deepEqual(keys.map((file) => path.dirname(file)).filter(node.there), []);
  assert.deepEqual(node.run(), { status: 0, left: [] }, 'and with none there, nothing is wrong');
  assert.deepEqual(keysNode().run(), { status: 0, left: [] }, 'nor on a node without the folders');
});

test('nothing is deleted through a link, and what could not be deleted is named while the rest goes', () => {
  const node = keysNode();

  // A link anybody could make in their home, to the keys of somebody else's product.
  node.put('/elsewhere/keys/file');
  node.put(`${ NODE_USERS }/u-link/notes.md`);
  node.link(`${ NODE_USERS }/u-link/.machines`, '/elsewhere/keys');
  // A home that is one, and a key that can't be deleted.
  node.put('/elsewhere/home/.machines/file');
  node.link(`${ NODE_USERS }/u-away`, '/elsewhere/home');
  node.put(`${ NODE_USERS }/u-stuck/.machines/m-1/id`);
  node.put(`${ NODE_USERS }/u-z/.machines/m-1/id`);
  assert.deepEqual(node.run(), { status: 1, left: [`left ${ NODE_USERS }/u-away/.machines`, `left ${ NODE_USERS }/u-stuck/.machines`] });
  assert.deepEqual(['/elsewhere/keys/file', '/elsewhere/home/.machines/file', `${ NODE_USERS }/u-link/notes.md`].map(node.there), [true, true, true]);
  assert.deepEqual([`${ NODE_USERS }/u-link/.machines`, `${ NODE_USERS }/u-z/.machines`].map(node.there), [false, false]);

  // The folders themselves led somewhere else by whoever runs the node.
  for (const folder of [NODE_ROOT, NODE_USERS]) {
    const moved = keysNode();

    moved.put('/elsewhere/agent/.machines/file');
    moved.put('/elsewhere/u-one/.machines/file');
    moved.link(folder, '/elsewhere');
    assert.equal(moved.run().status, 1);
    assert.deepEqual(['agent', 'u-one'].map((home) => moved.there(`/elsewhere/${ home }/.machines/file`)), [true, true], folder);
  }
});

test('a removal that keeps the folders deletes the machines\' keys after the machines are left, and never waits on it for long', async(t) => {
  /** One such removal: how the pod ends (`phase`, or a status it is refused with) and what it prints. */
  const remove = async({ phase = 'Succeeded', refused = 0, log = '' }) => {
    const order = [];
    let pod = null;
    const r = await removal({
      devFetch: async(url, init = {}) => {
        const at = url.replace(LOCAL, '');

        if (init.method === 'POST' && at === '/api/v1/namespaces/default/pods') {
          if (refused) {
            throw Object.assign(new Error('no'), { status: refused });
          }
          pod = { made: JSON.parse(init.body), status: { phase } };
          order.push(pod.made.metadata.name);
          assert.deepEqual(pod.made.spec.containers[0].command, ['/bin/sh', '-c', removalKeysScript()]);
          assert.equal(r.removalState.rows.find((row) => row.id === 'folders').status, 'running');
        }
        if (at.startsWith('/api/v1/namespaces/default/pods/')) {
          assert.equal(at.split('/').pop(), 'dev-remove-machine-keys', 'never the pod that deletes the folders');
          pod = init.method === 'DELETE' ? null : pod;

          return pod;
        }

        return at === '/api/v1/nodes' ? { items: [{ metadata: { name: 'node-1' } }] } : {};
      },
    });

    t.mock.method(globalThis, 'fetch', async() => ({ ok: true, text: async() => log }));
    for (const id of Object.keys(r.STEPS)) {
      r.STEPS[id] = async() => {
        order.push(id);

        return '';
      };
    }
    const from = globalThis.removalRig.now;

    await r.startRemoval({ keepFolders: true, cloudsChoice: '', reinstall: false }, {});
    assert.equal(pod, null, 'its pod is gone');

    return { order, state: r.removalState, took: globalThis.removalRig.now - from, unfinished: removalUnfinished(r.removalState.facts) };
  };
  const done = await remove({});

  assert.deepEqual(done.order.filter((id) => ['workspaces', 'namespaces', 'dev-remove-machine-keys', 'folders', 'extension'].includes(id)), ['workspaces', 'namespaces', 'dev-remove-machine-keys', 'extension']);
  assert.equal(done.state.rows.find((row) => row.id === 'folders').words, 'Kept, as you chose');
  assert.deepEqual(done.unfinished, []);

  const some = await remove({ phase: 'Failed', log: `rm: busy\nleft ${ NODE_USERS }/u-one/.machines\n` });

  assert.equal(some.state.done, true);
  assert.deepEqual(some.unfinished, [{ what: 'Keys and passwords saved for machines may still be on the node.', fix: `Workbench could not delete them. Delete ${ NODE_USERS }/u-one/.machines there.` }]);

  // One that is refused, never starts, does not end, or fails without a word: every place they can be in.
  for (const how of [{ refused: 403 }, { phase: 'Pending' }, { phase: 'Running', log: `left ${ NODE_USERS }/u-one/.machines\n` }, { phase: 'Failed' }]) {
    const { state, unfinished, took } = await remove(how);

    assert.equal(state.done, true, JSON.stringify(how));
    assert.deepEqual(unfinished.map((u) => u.fix), [`Workbench could not delete them. Delete ${ NODE_AGENT }/.machines and ${ NODE_USERS }/*/.machines there.`]);
    assert.ok(took < 7 * 60_000, `${ JSON.stringify(how) }: ${ took }`);
  }
});

test('work that is not on GitHub is asked of each workspace, and one that cannot answer is named, not passed over', async() => {
  const answers = { 'lte-issue-1': { known: true, changed: 2, stashed: 0, ahead: [] }, 'a-second-look': { known: true, changed: 0, stashed: 0, ahead: [] }, 'lte-issue-3': { known: false } };
  const asked = {};
  const instances = Object.keys(answers).map((name) => instance(name, 'lte-workspace', { workspace: true }));

  // What a workspace is for is on its labels, whatever it is called (workspace-identity.mjs).
  Object.assign(instances[1].metadata.labels, { 'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '7', 'dev.rancher.io/leased': 'true' });
  // One named by its person, and one by the issue it is for, as Workspaces has them.
  instances[2].metadata.annotations = { 'dev.rancher.io/title': 'My own name' };
  const r = await removal({
    ...fakeCluster({ instances }),
    knownStatus:    (name) => (name === 'lte-issue-1' ? { title: 'Menu stays open' } : null),
    workspaceHolds: async(name, about) => {
      asked[name] = about;

      return answers[name];
    },
  });
  const holds = await r.readRemovalHolds((await r.readRemovalFacts()).checkouts);

  assert.deepEqual(holds, { unpushed: [{ name: 'Menu stays open', what: '2 uncommitted files' }], unchecked: ['My own name'] });
  assert.deepEqual(asked['a-second-look'], { repo: 'rancher/dashboard', pr: 7 }, 'a pull request\'s own commits are not lost work');
  assert.deepEqual(removalGroups(holds).filter((g) => g.warn).map((g) => g.title), [
    '1 workspace has work that isn\'t on GitHub: “Menu stays open” (2 uncommitted files).', '1 workspace couldn\'t be checked for work that isn\'t on GitHub: “My own name”.',
  ]);
});

test('one machine, one workspace on it and one project are each an "it"', () => {
  const machines = (f) => removalGroups(f).find((g) => g.id === 'machines').text;

  assert.match(machines({ machines: 1, machineWorkspaces: 1 }), /^The workspace on it leaves Workbench\./);
  assert.match(machines({ machines: 2, machineWorkspaces: 3 }), /^The 3 workspaces on them leave Workbench\./);
  const project = (...projects) => removalStays({ projects }).find((s) => /Rancher project/.test(s));

  assert.equal(project('work'), '1 Rancher project: work. The access Workbench gave to it goes. Delete it on Rancher\'s Projects/Namespaces page.');
  assert.match(project('work', 'home'), /gave to them goes\. Delete them on/);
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
  assert.deepEqual(removalUnfinished(r.removalState.facts), [{ what: 'Chats and terminals on busy and off, which Workbench could not end.', fix: 'End them there.' }]);
  assert.doesNotMatch(removalStays(r.removalState.facts).join('\n'), /Chats and terminals/, 'not left on purpose');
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
