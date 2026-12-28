// Multi-user P2.2, the page's half (designs/multi-user/phase2-plan.md, "P2.2" and 0.3 item 4): each person's home is
// `<NODE_ROOT>/users/<id>/` on the node, a hostPath dev-api mounts at /dev-users. A new install's dev-api Deployment
// has the volume and the mount; an existing one gets whatever it lacks of them once, from reconcileApiMounts, which
// never adds them twice and never changes what is there. dev-api reads them back off its own Deployment to map a
// record's node paths (person-record.mjs). The folder is one of nodeFolders(), so setup's card and Remove's sheet
// both name it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  nodeFolders, nodeRootFor, nodeUsersMissing, nodeUsersOnPod, useNodeRoot,
  NODE_ROOT_FIRST, NODE_ROOT_NEUTRAL, NODE_USERS_MOUNT,
} from '../node-folders.mjs';
import { removalNodeFolders } from '../install-removal.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = fs.readFileSync(path.join(PKG, 'api-bootstrap.ts'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-mounts-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** dev-api's Deployment as a cluster set up before phase 2 has it: one container, the three volumes, and an administrator's env var. */
function before() {
  return {
    metadata: { name: 'dev-api', namespace: 'dev-system', resourceVersion: '41' },
    spec:     {
      template: {
        spec: {
          serviceAccountName: 'dev-api',
          containers:         [{
            name:         'api',
            image:        'node:24',
            env:          [{ name: 'PORT', value: '8080' }, { name: 'DEV_SECRET_OWNER', value: 'local---u-a' }],
            volumeMounts: [{ name: 'seed', mountPath: '/seed', readOnly: true }, { name: 'agent-workspace', mountPath: '/agent-workspace', readOnly: true }, { name: 'workspaces', mountPath: '/dev-workspaces' }],
          }],
          volumes: [
            { name: 'seed', configMap: { name: 'dev-api' } },
            { name: 'agent-workspace', hostPath: { path: '/var/lib/rancher/extension-studio/agent', type: 'DirectoryOrCreate' } },
            { name: 'workspaces', hostPath: { path: '/var/lib/rancher/dev-workspaces', type: 'DirectoryOrCreate' } },
          ],
        },
      },
    },
  };
}

test('the homes are under the directory the cluster uses, mounted at /dev-users, and both setup and Remove name the folder', () => {
  try {
    for (const root of [NODE_ROOT_FIRST, NODE_ROOT_NEUTRAL]) {
      useNodeRoot(root);
      const { volume, mount } = nodeUsersOnPod();

      assert.deepEqual(volume, { name: 'users', hostPath: { path: `${ root }/users`, type: 'DirectoryOrCreate' } });
      assert.deepEqual(mount, { name: 'users', mountPath: '/dev-users' }, 'writable: dev-api makes the homes');
      assert.ok(nodeFolders().includes(`${ root }/users`), 'listed, so setup\'s card and Remove\'s sheet name it');
      assert.ok(removalNodeFolders().some((folder) => `${ root }/users/`.startsWith(folder)), 'and the removal deletes it with the rest');
    }
    // A cluster whose agent already keeps its conversations under the first directory puts its homes beside them.
    useNodeRoot(nodeRootFor({ agentPath: `${ NODE_ROOT_FIRST }/agent` }));
    assert.equal(nodeUsersOnPod().volume.hostPath.path, '/var/lib/rancher/extension-studio/users');
  } finally {
    useNodeRoot(NODE_ROOT_FIRST);
  }
  assert.equal(NODE_USERS_MOUNT, '/dev-users');
});

test('nodeUsersMissing adds what a live pod lacks once, keeps everything else as it is, and then has nothing to add', () => {
  const spec = before().spec.template.spec;
  const added = nodeUsersMissing(spec);

  assert.deepEqual(added.volumes.slice(0, 3), spec.volumes, 'the live volumes, in order');
  assert.deepEqual(added.volumes[3], nodeUsersOnPod().volume);
  assert.deepEqual(added.containers[0].volumeMounts.slice(0, 3), spec.containers[0].volumeMounts);
  assert.deepEqual(added.containers[0].volumeMounts[3], nodeUsersOnPod().mount);
  assert.deepEqual(added.containers[0].env, spec.containers[0].env, 'the administrator\'s env var stays');
  assert.equal(added.containers[0].image, 'node:24');
  assert.equal(nodeUsersMissing({ ...spec, ...added }), null, 'once added, nothing more: the pod rolls once for it');

  // What is there already is kept even where it differs, and only the missing part is added.
  const elsewhere = { ...spec, volumes: [...spec.volumes, { name: 'users', hostPath: { path: '/elsewhere/users', type: 'DirectoryOrCreate' } }] };
  const onlyMount = nodeUsersMissing(elsewhere);

  assert.deepEqual(onlyMount.volumes, elsewhere.volumes);
  assert.equal(onlyMount.containers[0].volumeMounts.filter((m) => m.name === 'users').length, 1);
  assert.equal(nodeUsersMissing({ containers: [] }), null);
  assert.equal(nodeUsersMissing(null), null);
});

test('a new install\'s dev-api Deployment has the homes\' volume and mount', () => {
  const at = API.indexOf('await ensureApi(\'apps.deployments\', namespace, API_NAME, {');
  const body = API.slice(at, API.indexOf('\n  });\n', at));

  assert.ok(at > 0);
  assert.match(API.slice(at - 100, at), /const usersOnPod = nodeUsersOnPod\(\);\n\n  $/);
  assert.match(body, /volumeMounts: \[[^]*?usersOnPod\.mount,\n {12}\],/);
  assert.match(body, /volumes: \[[^]*?usersOnPod\.volume,\n {10}\],/);
  // And the reconcile after it acts on the cluster being installed, not on whatever BASE points at by then.
  assert.match(API, /await reconcileApiMounts\(namespace, base\);/);
});

let loads = 0;

/** reconcileApiMounts out of api.ts, run against a fake apiserver holding `live`, in a live build when `channel` is 'live'. */
async function reconciler(live, { channel = 'stable', fail = 0 } = {}) {
  const head = 'async function reconcileApiMounts(';
  const from = API.indexOf(head);
  const source = API.slice(from, API.indexOf('\n}\n', from) + 3);
  const rig = {
    live, patches: [], noted: [], writing: [],
  };
  const file = path.join(dir, `reconcile-${ ++loads }.ts`);

  assert.ok(from > 0, 'reconcileApiMounts is in api.ts');
  globalThis[`muMounts${ loads }`] = rig;
  fs.writeFileSync(file, `
import { nodeUsersMissing } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'node-folders.mjs')).href) };
type Json = any;
const rig = globalThis.muMounts${ loads };
const CHANNEL = ${ JSON.stringify(channel) };
const API_NAME = 'dev-api';
const DEFAULT_CLUSTER = 'local';
const clusterBase = (cluster: string) => \`/k8s/clusters/\${ cluster }\`;
const BASE = clusterBase('local');
const activeBase = () => BASE;
const noteInstall = (what: string, why: string | null) => rig.noted.push({ what, why });
${ API.slice(API.indexOf('function noteFailed('), API.indexOf('\n}\n', API.indexOf('function noteFailed(')) + 3) }
const markInstallWriting = (name: string) => rig.writing.push(name);
const verifyInstallNow = () => undefined;
async function devFetch(url: string, init: Json = {}) {
  if (!init.method) {
    return JSON.parse(JSON.stringify(rig.live));
  }
  const patch = JSON.parse(init.body);

  rig.patches.push({ url, type: init.headers['Content-Type'], patch });
  if (${ fail }) {
    throw Object.assign(new Error('HTTP ${ fail }'), { status: ${ fail } });
  }
  if (patch.metadata?.resourceVersion !== rig.live.metadata.resourceVersion) {
    throw Object.assign(new Error('HTTP 409'), { status: 409 });
  }
  // A merge patch replaces each list it names whole.
  Object.assign(rig.live.spec.template.spec, patch.spec.template.spec);
  rig.live.metadata.resourceVersion = String(Number(rig.live.metadata.resourceVersion) + 1);

  return rig.live;
}
${ source }
export { reconcileApiMounts };
`);

  return { rig, reconcileApiMounts: (await import(pathToFileURL(file).href)).reconcileApiMounts };
}

test('reconcileApiMounts adds the homes to a dev-api from before phase 2 once, and never twice', async() => {
  const { rig, reconcileApiMounts } = await reconciler(before());

  await reconcileApiMounts('dev-system');
  assert.equal(rig.patches.length, 1);
  const [{ url, type, patch }] = rig.patches;

  assert.equal(url, '/k8s/clusters/local/v1/apps.deployments/dev-system/dev-api');
  assert.equal(type, 'application/merge-patch+json');
  assert.equal(patch.metadata.resourceVersion, '41', 'conditional on what was read');
  assert.deepEqual(patch.spec.template.spec.volumes.map((v) => v.name), ['seed', 'agent-workspace', 'workspaces', 'users']);
  assert.deepEqual(patch.spec.template.spec.containers[0].volumeMounts.at(-1), { name: 'users', mountPath: '/dev-users' });
  assert.deepEqual(patch.spec.template.spec.containers[0].env, before().spec.template.spec.containers[0].env, 'sent back as it was');
  assert.deepEqual(rig.writing, ['dev-api'], 'dev-api rolls, and the page says so');
  assert.deepEqual(rig.noted, [{ what: 'apps.deployments/dev-api mounts', why: null }]);

  // The next page load finds it all there, and writes nothing.
  await reconcileApiMounts('dev-system');
  await reconcileApiMounts('dev-system');
  assert.equal(rig.patches.length, 1);
});

test('reconcileApiMounts still makes a read-only workspaces mount writable, and leaves the homes alone once they are there', async() => {
  const live = before();
  const spec = live.spec.template.spec;

  Object.assign(spec, nodeUsersMissing(spec));
  spec.containers[0].volumeMounts.find((m) => m.name === 'workspaces').readOnly = true;
  const { rig, reconcileApiMounts } = await reconciler(live);

  await reconcileApiMounts('dev-system');
  assert.equal(rig.patches.length, 1);
  const sent = rig.patches[0].patch.spec.template.spec;

  assert.equal(sent.volumes, undefined, 'no volume to add, so the volumes are not sent');
  assert.equal(sent.containers[0].volumeMounts.find((m) => m.name === 'workspaces').readOnly, false);
  assert.equal(sent.containers[0].volumeMounts.filter((m) => m.name === 'users').length, 1);
  await reconcileApiMounts('dev-system');
  assert.equal(rig.patches.length, 1);
});

test('a changed Deployment is a 409 that is not a problem; any other failure is noted; a live build writes nothing', async() => {
  const conflict = await reconciler(before(), { fail: 409 });

  await conflict.reconcileApiMounts('dev-system');
  assert.deepEqual(conflict.rig.noted, [{ what: 'apps.deployments/dev-api mounts', why: null }], 'the next load tries again');
  assert.deepEqual(conflict.rig.writing, []);

  const refused = await reconciler(before(), { fail: 403 });

  await refused.reconcileApiMounts('dev-system');
  assert.deepEqual(refused.rig.noted, [{ what: 'apps.deployments/dev-api mounts', why: 'HTTP 403' }]);

  const live = await reconciler(before(), { channel: 'live' });

  await live.reconcileApiMounts('dev-system');
  assert.equal(live.rig.patches.length, 0);

  // A downstream cluster's dev-api is reconciled there, and does not mark the local install as updating.
  const downstream = await reconciler(before());

  await downstream.reconcileApiMounts('dev-system', '/k8s/clusters/c-m-abc');
  assert.equal(downstream.rig.patches[0].url, '/k8s/clusters/c-m-abc/v1/apps.deployments/dev-system/dev-api');
  assert.deepEqual(downstream.rig.writing, []);
});
