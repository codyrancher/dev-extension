// A personal tool's data disk (2026-12-23: "Should Workbench be changed so a personal tool like the bridge can keep its
// sign-in on disk across updates?" "Yes"; then "the person's cluster has no StorageClass at all"): the `data` mount,
// validated and refused in plain words, rendered as a static PersistentVolume on a folder in the person's home on the
// node and its claim, as the workspace trees are, with a Recreate Deployment. A Start begins with the folder empty, an
// Update keeps it, and Stop, an administrator's stop and deleting the hook take the volume and the folder, confirmed
// before a Stop. And a personal tool's NetworkPolicy, which leaves the shared GitHub browser out, written by the loop as
// every policy is: probed, and put back when it cuts the tool off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOKS_VALIDATE_TOOL_DATA_SIZE, HOOKS_VALIDATE_TOOL_FS_GROUP_DEFAULT, hooksValidateHook, hooksValidateToolYaml,
} from '../dev-api/hooks-validate.mjs';
import {
  USER_TOOL_DATA_CLAIM, USER_TOOL_DATA_MODE, USER_TOOL_DATA_PATH, userToolApply, userToolDataClear, userToolDataDir, userToolDataFolder,
  userToolDataRelease, userToolDataVolumeName, userToolDataVolumes, userToolDeployment, userToolPersonalNamespace,
} from '../dev-api/user-tools.mjs';
import { PERSON_RECORD_MOUNTS } from '../dev-api/person-record.mjs';
import { TREE_VOLUMES_STORAGE_CLASS } from '../dev-api/tree-volumes.mjs';
import {
  NETWORK_POLICIES_LABEL, networkPoliciesAdmits, networkPoliciesTool, networkPoliciesWanted,
} from '../dev-api/network-policies.mjs';
import { networkPolicyLoopFor, NETWORK_POLICY_LOOP_SETTLE_MS } from '../dev-api/network-policy-loop.mjs';
import { hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';
import { personalToolStopCopy } from '../hooks/ui-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = read('dev-api/server.mjs');
const failure = (status, message) => Object.assign(new Error(message), { status });

const UID = 'u-test1';
const KIND = 'u-notes';
const NS = userToolPersonalNamespace(UID, KIND);
const PV = `dev-tool-data-${ UID }-${ KIND }`;
/** The node's users folder, as dev-api finds it off its own mounts (personPodRoots). */
const NODE_USERS = '/var/lib/example/users';

/** A personal tool's YAML, with `extra` lines after its mounts. */
const tool = (mounts = ['data'], extra = [], scope = 'personal') => [
  'kind: tool',
  'apiVersion: 1',
  'name: notes',
  'label: Notes',
  `scope: ${ scope }`,
  'image: ghcr.io/example/notes:latest',
  'port: 8080',
  ...(mounts.length ? ['mounts:', ...mounts.map((m) => `  - ${ m }`)] : []),
  ...extra,
].join('\n');
const check = (source) => hooksValidateToolYaml(source);

// ── Validation ──

test('a personal tool may keep a data disk: 1Gi and group 1000 unless it says, up to 5Gi, beside scratch too', () => {
  const plain = check(tool());

  assert.equal(plain.ok, true, plain.errors.join('; '));
  assert.deepEqual(plain.spec.mounts, ['data']);
  assert.deepEqual(plain.spec.data, { size: '1Gi', fsGroup: 1000 });
  assert.deepEqual([HOOKS_VALIDATE_TOOL_DATA_SIZE.default, HOOKS_VALIDATE_TOOL_DATA_SIZE.max, HOOKS_VALIDATE_TOOL_FS_GROUP_DEFAULT], ['1Gi', '5Gi', 1000]);
  const named = check(tool(['scratch', 'data'], ['dataSize: 5Gi', 'fsGroup: 2147483647']));

  assert.equal(named.ok, true, named.errors.join('; '));
  assert.deepEqual(named.spec.mounts, ['scratch', 'data']);
  assert.deepEqual(named.spec.data, { size: '5Gi', fsGroup: 2147483647 });
  assert.deepEqual(check(tool(['data'], ['dataSize: 512Mi', 'fsGroup: 1'])).spec.data, { size: '512Mi', fsGroup: 1 });
  assert.equal(check(tool(['scratch'])).spec.data, null, 'no data mount, no disk');
});

test('refused in plain words: a workspace tool\'s disk, too big, not a size, a size or group with no disk, a bad group', () => {
  const refused = (source, field, words) => {
    const out = check(source);

    assert.equal(out.ok, false, `${ field } should be refused`);
    assert.match(out.fields[field] || '', words);
  };

  refused(tool(['data'], [], 'workspace'), 'mounts', /^Only a personal tool \(scope: personal\) can keep a data disk/);
  refused(tool(['data'], ['lease: 90'], ''), 'mounts', /Only a personal tool/);
  refused(tool(['data'], ['dataSize: 5121Mi']), 'dataSize', /is more than the 5Gi a data disk can have/);
  refused(tool(['data'], ['dataSize: 6Gi']), 'dataSize', /more than the 5Gi/);
  refused(tool(['data'], ['dataSize: lots']), 'dataSize', /\("lots"\) is not a size, such as 1Gi/);
  refused(tool(['scratch'], ['dataSize: 1Gi']), 'dataSize', /is the size of the data disk: add data to mounts/);
  refused(tool([], ['fsGroup: 1000']), 'fsGroup', /is the data disk's group: add data to mounts/);
  for (const bad of ['0', '-5', '1.5', '2147483648', 'wheel']) {
    refused(tool(['data'], [`fsGroup: ${ bad }`]), 'fsGroup', /must be a group id between 1 and 2147483647/);
  }
  refused(tool(['disk']), 'mounts', /only "scratch", "workspace" and "data" are permitted/);
});

test('no StorageClass is asked about: a cluster with none saves and starts a data tool, and dev-api is not given them to read', () => {
  // The policy a save is checked with is what it always was; whatever else it carries, nothing refuses a data tool.
  for (const toolPolicy of [{}, { storage: { defaultClass: '' } }]) {
    assert.equal(hooksValidateHook({
      id: 'notes', kind: 'tool', source: tool(), toolPolicy,
    }).ok, true);
  }
  assert.match(server, /return \{\n {6}\.\.\.access,\n {6}allowedImages: s\.hooksToolsImages,\n {6}limits: {8}s\.hooksToolsLimits,\n {4}\};\n {2}\},\n {2}onToolHeld:/, 'the save\'s policy');
  assert.match(fn('userToolToStart'), /const checked = hooksValidateToolYaml\(hook\.source, \{\n {4}allowedImages: settings\.hooksToolsImages,\n {4}limits: {8}settings\.hooksToolsLimits,\n {2}\}\);/, 'the start\'s');
  for (const file of ['dev-api/server.mjs', 'dev-api/user-tools.mjs', 'dev-api/hooks-validate.mjs', 'api-bootstrap.ts']) {
    assert.doesNotMatch(read(file), /storageclasses|storage\.k8s\.io|defaultClass|is-default-class|userToolStorage|DefaultStorageClass/, file);
  }
});

test('the guide says where the disk is, who can write it, how long it lasts, and that its size is a request, not a limit', () => {
  const guide = hooksGuideMarkdown();
  const line = guide.split('\n').find((l) => l.startsWith('A personal tool (`scope: personal`) can keep a disk'));

  assert.ok(line, 'the data disk\'s paragraph');
  for (const said of [
    'a folder in your home on the node, mounted at `/data`',
    'It belongs to group `fsGroup` (default 1000), which the container\'s user is given too, so the tool can write there whatever user its image runs as.',
    'It keeps a sign-in or a profile across Update and pod restarts. Stop and deleting the hook clear it, and a Start begins with it empty.',
    '`dataSize` (default 1Gi, at most 5Gi) is a request, not a limit',
  ]) {
    assert.ok(line.includes(said), said);
  }
  assert.doesNotMatch(guide, /storage class/i);
  assert.match(guide, /`mounts` \(`scratch` up to 10Gi, `workspace`, `data`\), `dataSize`, `fsGroup`,/);
});

// ── What is made ──

const specOf = (source) => {
  const out = check(source);

  assert.equal(out.ok, true, out.errors.join('; '));

  return out.spec;
};
const render = (spec, scope = 'personal') => userToolDeployment({
  kind: KIND, spec, owner: 'local---u-test1', ownerUid: UID, scope, workspace: scope === 'personal' ? '' : 'lte-x',
});

test('a data tool\'s Deployment mounts its claim at /data, recreates rather than rolls, and gives the pod the folder\'s group', () => {
  const dep = render(specOf(tool(['scratch', 'data'], ['fsGroup: 4321'])));
  const pod = dep.spec.template.spec;

  assert.deepEqual(pod.volumes, [
    { name: 'scratch', emptyDir: { sizeLimit: '10Gi' } },
    { name: 'data', persistentVolumeClaim: { claimName: 'data' } },
  ]);
  assert.ok(!pod.volumes.some((v) => v.hostPath), 'the node folder only through its claim, so restricted still holds');
  assert.deepEqual(pod.containers[0].volumeMounts, [{ name: 'scratch', mountPath: '/scratch' }, { name: 'data', mountPath: '/data' }]);
  assert.deepEqual([USER_TOOL_DATA_CLAIM, USER_TOOL_DATA_PATH], ['data', '/data']);
  assert.deepEqual(dep.spec.strategy, { type: 'Recreate', rollingUpdate: null }, 'an Update over a RollingUpdate Deployment is accepted');
  assert.deepEqual(pod.securityContext, { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' }, fsGroup: 4321 });
  assert.equal(pod.containers[0].securityContext.runAsNonRoot, true, 'restricted as every tool');
  assert.equal(render(specOf(tool())).spec.template.spec.securityContext.fsGroup, 1000);
});

const volumes = (spec, scope = 'personal', usersRoot = NODE_USERS) => userToolDataVolumes({
  kind: KIND, spec, ownerUid: UID, scope, usersRoot,
});

test('without the data mount, or on a workspace tool, nothing of the disk is rendered', () => {
  const plain = render(specOf(tool(['scratch'])));

  assert.equal(plain.spec.strategy, undefined);
  assert.deepEqual(plain.spec.template.spec.securityContext, { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } });
  assert.deepEqual(plain.spec.template.spec.volumes.map((v) => v.name), ['scratch']);
  // A spec that got past validation some other way still has no disk on a workspace tool.
  const forced = { ...specOf(tool()), scope: 'workspace' };

  assert.equal(render(forced, 'workspace').spec.template.spec.volumes, undefined);
  assert.equal(render(forced, 'workspace').spec.strategy, undefined);
  assert.equal(volumes(forced, 'workspace'), null);
  assert.equal(volumes(specOf(tool(['scratch']))), null);
  assert.equal(volumes({ ...specOf(tool()), data: null }), null, 'a mount with no size');
});

test('the disk: a Retain PersistentVolume on a folder in the person\'s home, held for the tool\'s claim alone, and that claim bound to it by name', () => {
  const { pv, pvc } = volumes(specOf(tool(['data'], ['dataSize: 2Gi'])));
  const labels = {
    'dev.rancher.io/tool': KIND, 'dev.rancher.io/tool-scope': 'personal', 'dev.rancher.io/owner-uid': UID, 'dev.rancher.io/user-tool': 'true', 'app.kubernetes.io/managed-by': 'dev-api',
  };

  assert.deepEqual(pv, {
    apiVersion: 'v1',
    kind:       'PersistentVolume',
    metadata:   { name: PV, labels },
    spec:       {
      capacity:                      { storage: '2Gi' },
      accessModes:                   ['ReadWriteOnce'],
      persistentVolumeReclaimPolicy: 'Retain',
      storageClassName:              'workbench-tree',
      claimRef:                      { namespace: NS, name: 'data' },
      hostPath:                      { path: `${ NODE_USERS }/${ UID }/tool-data/${ KIND }`, type: 'DirectoryOrCreate' },
    },
  });
  assert.deepEqual(pvc, {
    apiVersion: 'v1',
    kind:       'PersistentVolumeClaim',
    metadata:   { name: 'data', namespace: NS, labels: { app: NS, ...labels } },
    spec:       {
      accessModes: ['ReadWriteOnce'], storageClassName: 'workbench-tree', volumeName: PV, resources: { requests: { storage: '2Gi' } },
    },
  });
  assert.equal(TREE_VOLUMES_STORAGE_CLASS, 'workbench-tree', 'the class the trees use, which no StorageClass object is');
  assert.equal(userToolDataVolumeName(UID, KIND), PV);
  assert.equal(volumes(specOf(tool()), 'personal', `${ NODE_USERS }/`).pv.spec.hostPath.path, `${ NODE_USERS }/${ UID }/tool-data/${ KIND }`);
});

test('no path is built from a bad person or kind, and a disk with no users folder is refused rather than made anywhere', () => {
  for (const [uid, kind] of [['', KIND], ['../u-test1', KIND], ['u-test1/..', KIND], [UID, 'notes'], [UID, 'u-../x'], [UID, ''], [UID, 'u-a/b']]) {
    assert.equal(userToolDataVolumeName(uid, kind), '', `${ uid } ${ kind }`);
    assert.equal(userToolDataDir(NODE_USERS, uid, kind), '', `${ uid } ${ kind }`);
  }
  assert.equal(userToolDataDir('relative/users', UID, KIND), '');
  assert.equal(userToolDataDir('', UID, KIND), '');
  assert.equal(userToolDataDir('/dev-users', UID, KIND), `/dev-users/${ UID }/tool-data/${ KIND }`);
  for (const usersRoot of [undefined, '', 'users']) {
    assert.throws(() => userToolDataVolumes({
      kind: KIND, spec: specOf(tool()), ownerUid: UID, scope: 'personal', usersRoot,
    }), (e) => e.status === 400 && /needs its person, its kind and the node's users folder/.test(e.message), String(usersRoot));
  }
  assert.throws(() => userToolDataVolumes({
    kind: KIND, spec: specOf(tool()), ownerUid: 'bad id', scope: 'personal', usersRoot: NODE_USERS,
  }), (e) => e.status === 400);
});

/** A folder under the system's temporary one, as dev-api's users mount, removed after the test. */
function usersMount(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-data-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}
/** The real filesystem, but its chowns recorded: dev-api runs as root and a test does not. */
function ownedFs(log = []) {
  return {
    log,
    promises: {
      ...fs.promises,
      rm:    async(p, o) => {
        log.push(`rm ${ p }`);

        return fs.promises.rm(p, o);
      },
      mkdir: async(p, o) => {
        log.push(`mkdir ${ p }`);

        return fs.promises.mkdir(p, o);
      },
      chown: async(p, uid, gid) => {
        log.push(`chown ${ p } ${ uid }:${ gid }`);
      },
      chmod: async(p, mode) => {
        log.push(`chmod ${ p } ${ mode.toString(8) }`);

        return fs.promises.chmod(p, mode);
      },
    },
  };
}
const modeOf = (p) => fs.statSync(p).mode & 0o7777;

test('the folder: the tool\'s group\'s and setgid, in a tool-data folder owned as the home is; a Start empties it, anything else keeps it', async(t) => {
  const users = usersMount(t);
  const dir = userToolDataDir(users, UID, KIND);
  const disk = ownedFs();

  await userToolDataFolder({ fs: disk, dir, gid: 4321 });
  assert.deepEqual(disk.log, [`mkdir ${ dir }`, `chown ${ path.dirname(dir) } 1000:1000`, `chmod ${ path.dirname(dir) } 700`, `chown ${ dir } 1000:4321`, `chmod ${ dir } 2770`]);
  assert.equal(USER_TOOL_DATA_MODE, 0o2770);
  assert.equal(modeOf(dir), 0o2770, 'group-writable whatever uid the image runs as (the puppeteer image runs as 10042)');
  assert.equal(modeOf(path.dirname(dir)), 0o700);
  fs.mkdirSync(path.join(dir, 'profile'));
  fs.writeFileSync(path.join(dir, 'profile', 'Cookies'), 'signed in');
  // An Update: kept.
  await userToolDataFolder({ fs: ownedFs(), dir, gid: 4321 });
  assert.equal(fs.readFileSync(path.join(dir, 'profile', 'Cookies'), 'utf8'), 'signed in');
  // A Start: emptied first, then made ready again.
  const fresh = ownedFs();

  await userToolDataFolder({
    fs: fresh, dir, gid: 4321, fresh: true,
  });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(modeOf(dir), 0o2770);
  assert.deepEqual(fresh.log.slice(0, 2), [`rm ${ dir }`, `mkdir ${ dir }`]);
  // Clearing a folder that is not there is not a failure; a folder of nothing is never cleared.
  await userToolDataClear({ fs: disk, dir: path.join(users, 'nothing-here') });
  const none = ownedFs();

  await userToolDataClear({ fs: none, dir: '' });
  assert.deepEqual(none.log, []);
});

test('clearing takes the folder itself, retrying, so a stopping pod that adds a file is no reason to leave it', async(t) => {
  const users = usersMount(t);
  const dir = userToolDataDir(users, UID, KIND);
  const seen = [];

  fs.mkdirSync(path.join(dir, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'profile', 'Cookies'), 'signed in');
  await userToolDataClear({
    fs: {
      promises: {
        rm: async(p, o) => {
          seen.push(o);

          return fs.promises.rm(p, o);
        },
      },
    },
    dir,
  });
  assert.equal(fs.existsSync(dir), false);
  assert.ok(fs.existsSync(path.dirname(dir)), 'only the tool\'s own folder');
  assert.deepEqual(seen, [{
    recursive: true, force: true, maxRetries: 5, retryDelay: 200,
  }]);
});

/**
 * An apiserver that records every call: `conflict` paths answer a POST with 409, and `volumes` is what a GET of the
 * tool's PersistentVolume answers, one entry a read (null: not there), its last one from then on.
 */
function recorder({ conflict = [], volumes: held = [null], log = [] } = {}) {
  const calls = [];
  let reads = 0;
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    calls.push({ method, path: p, as: init.headers?.['Impersonate-User'] || '', body: init.body ? JSON.parse(init.body) : null });
    log.push(`${ method } ${ p }${ init.headers?.['Impersonate-User'] ? ` as ${ init.headers['Impersonate-User'] }` : '' }`);
    if (method === 'GET' && p === `/api/v1/persistentvolumes/${ PV }`) {
      const now = held[Math.min(reads++, held.length - 1)];

      if (!now) {
        throw failure(404, 'not found');
      }

      return now;
    }
    if (method === 'POST' && conflict.some((c) => p.startsWith(c))) {
      throw failure(409, 'exists');
    }

    return {};
  };

  return { k8s, calls, log };
}
const apply = (k8s, source, data = null) => userToolApply({
  k8s, caller: { userId: UID }, kind: KIND, spec: specOf(source), owner: 'local---u-test1', ownerUid: UID, scope: 'personal', data,
});

test('a Start empties the folder before anything is made, then dev-api makes the volume and the person its claim; an Update keeps them', async(t) => {
  const users = usersMount(t);
  const dir = userToolDataDir(users, UID, KIND);
  const log = [];
  const first = recorder({ log });

  // What a run before left, when its namespace was deleted by hand and no Stop came.
  fs.mkdirSync(path.join(dir, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'profile', 'Cookies'), 'the last sign-in');
  await apply(first.k8s, tool(), {
    fs: ownedFs(log), fresh: true, usersRoot: NODE_USERS, usersDir: users,
  });
  assert.deepEqual(log, [
    `GET /api/v1/persistentvolumes/${ PV }`,
    `rm ${ dir }`,
    `mkdir ${ dir }`,
    `chown ${ path.dirname(dir) } 1000:1000`,
    `chmod ${ path.dirname(dir) } 700`,
    `chown ${ dir } 1000:1000`,
    `chmod ${ dir } 2770`,
    `POST /api/v1/namespaces as ${ UID }`,
    'POST /api/v1/persistentvolumes',
    `POST /api/v1/namespaces/${ NS }/persistentvolumeclaims as ${ UID }`,
    `POST /apis/apps/v1/namespaces/${ NS }/deployments as ${ UID }`,
    `POST /api/v1/namespaces/${ NS }/services as ${ UID }`,
  ]);
  assert.deepEqual(fs.readdirSync(dir), [], 'the new run does not see the last one\'s data');
  const pv = first.calls.find((c) => c.path === '/api/v1/persistentvolumes').body;

  assert.equal(pv.spec.hostPath.path, `${ NODE_USERS }/${ UID }/tool-data/${ KIND }`, 'the node\'s path, not this pod\'s');
  assert.equal(pv.spec.capacity.storage, '1Gi');
  assert.equal(first.calls.find((c) => c.path.endsWith('/persistentvolumeclaims')).body.spec.volumeName, PV);
  // An Update: everything there already. The volume, the claim and the folder's contents are left as they are.
  fs.writeFileSync(path.join(dir, 'Cookies'), 'signed in');
  const uplog = [];
  const again = recorder({ conflict: ['/api/v1/namespaces', '/apis/apps/v1/namespaces', '/api/v1/persistentvolumes'], log: uplog });

  await apply(again.k8s, tool(['data'], ['dataSize: 3Gi', 'fsGroup: 4321']), {
    fs: ownedFs(uplog), fresh: false, usersRoot: NODE_USERS, usersDir: users,
  });
  assert.equal(fs.readFileSync(path.join(dir, 'Cookies'), 'utf8'), 'signed in');
  assert.ok(uplog.includes(`chown ${ dir } 1000:4321`), 'the folder is the group the hook names');
  assert.ok(!uplog.some((l) => l.startsWith('rm ') || l.startsWith('GET ') || l.startsWith('DELETE ')), uplog.join('\n'));
  assert.deepEqual(again.calls.filter((c) => /persistentvolume/.test(c.path)).map((c) => `${ c.method } ${ c.path }`), [
    'POST /api/v1/persistentvolumes', `POST /api/v1/namespaces/${ NS }/persistentvolumeclaims`,
  ], 'never patched, never deleted');
  assert.deepEqual(again.calls.filter((c) => c.method === 'PATCH').map((c) => c.path), [
    `/api/v1/namespaces/${ NS }`, `/apis/apps/v1/namespaces/${ NS }/deployments/${ NS }`, `/api/v1/namespaces/${ NS }/services/${ NS }`,
  ]);
  // A tool without the disk makes none, and needs no places for one.
  const plain = recorder();

  await apply(plain.k8s, tool(['scratch']));
  assert.ok(!plain.calls.some((c) => /persistentvolume/.test(c.path)));
  // A data tool with no places for its disk is refused before anything is made.
  const placeless = recorder();

  await assert.rejects(apply(placeless.k8s, tool()), (e) => e.status === 400);
  assert.deepEqual(placeless.calls, []);
});

test('a Start waits out the volume a Stop is still removing, deletes one left Released, and says to start again when one stays', async(t) => {
  const users = usersMount(t);
  const going = { metadata: { name: PV, deletionTimestamp: '2026-12-23T00:00:00Z' }, status: { phase: 'Released' } };
  const slept = [];
  const data = (log) => ({
    fs: ownedFs(log), fresh: true, usersRoot: NODE_USERS, usersDir: users, sleep: async(ms) => slept.push(ms),
  });
  const log = [];
  const waits = recorder({ volumes: [going, going, going, null], log });

  await apply(waits.k8s, tool(), data(log));
  assert.deepEqual(log.slice(0, 5), [
    `GET /api/v1/persistentvolumes/${ PV }`,
    `DELETE /api/v1/persistentvolumes/${ PV }`,
    `GET /api/v1/persistentvolumes/${ PV }`,
    `GET /api/v1/persistentvolumes/${ PV }`,
    `GET /api/v1/persistentvolumes/${ PV }`,
  ]);
  assert.deepEqual(slept, [1000, 1000]);
  assert.ok(log.indexOf('POST /api/v1/persistentvolumes') > log.lastIndexOf(`GET /api/v1/persistentvolumes/${ PV }`), 'made again only once the old one is gone');
  // One that never goes: twenty reads a second apart, then a 409, and nothing made.
  slept.length = 0;
  const stuckLog = [];
  const stuck = recorder({ volumes: [going], log: stuckLog });

  await assert.rejects(apply(stuck.k8s, tool(), data(stuckLog)), (e) => e.status === 409 && e.message === 'The disk this tool had is still being removed. Start it again in a minute.');
  assert.equal(stuckLog.filter((l) => l === `GET /api/v1/persistentvolumes/${ PV }`).length, 21);
  assert.equal(slept.length, 20);
  assert.ok(!stuckLog.some((l) => l.startsWith('POST ') || l.startsWith('rm ') || l.startsWith('mkdir ')), stuckLog.join('\n'));
  // A folder that cannot be given to the tool's group stops the Start before its namespace.
  const refusing = ownedFs();

  refusing.promises.chown = async() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  };
  const chownless = recorder();

  await assert.rejects(apply(chownless.k8s, tool(), {
    fs: refusing, fresh: true, usersRoot: NODE_USERS, usersDir: users,
  }), (e) => e.code === 'EPERM');
  assert.ok(!chownless.calls.some((c) => c.method === 'POST'));
  // Any other failure reading the volume, or making the claim, stops the Start before its Deployment.
  const unreadable = async(p, init = {}) => {
    if (p.startsWith('/api/v1/persistentvolumes/')) {
      throw failure(403, 'forbidden');
    }

    return {};
  };

  await assert.rejects(apply(unreadable, tool(), data([])), (e) => e.status === 403);
  const made = [];
  const claimless = async(p, init = {}) => {
    made.push(`${ init.method || 'GET' } ${ p }`);
    if (p === `/api/v1/persistentvolumes/${ PV }`) {
      throw failure(404, 'not found');
    }
    if (p.includes('persistentvolumeclaims')) {
      throw failure(403, 'forbidden');
    }

    return {};
  };

  await assert.rejects(apply(claimless, tool(), data([])), (e) => e.status === 403);
  assert.ok(!made.some((c) => c.includes('/deployments')));
  const volumeless = [];

  await assert.rejects(apply(async(p, init = {}) => {
    volumeless.push(`${ init.method || 'GET' } ${ p }`);
    if (p === `/api/v1/persistentvolumes/${ PV }`) {
      throw failure(404, 'not found');
    }
    if (p === '/api/v1/persistentvolumes') {
      throw failure(403, 'forbidden');
    }

    return {};
  }, tool(), data([])), (e) => e.status === 403);
  assert.ok(!volumeless.some((c) => c.includes('persistentvolumeclaims') || c.includes('/deployments')), volumeless.join('\n'));
});

test('taking a disk away for a bad person or kind asks nothing at all: an empty name would be every volume', async() => {
  const asked = [];
  const disk = { promises: { rm: async(p) => asked.push(`rm ${ p }`) } };

  for (const [uid, kind] of [['', KIND], ['bad id', KIND], [UID, ''], [UID, 'notes']]) {
    await userToolDataRelease({
      k8s: async(p, init = {}) => asked.push(`${ init.method } ${ p }`), fs: disk, ownerUid: uid, kind,
    });
  }
  assert.deepEqual(asked, []);
  await userToolDataRelease({
    k8s: async(p, init = {}) => asked.push(`${ init.method } ${ p }`), fs: disk, ownerUid: UID, kind: KIND,
  });
  assert.deepEqual(asked, [`DELETE /api/v1/persistentvolumes/${ PV }`, `rm ${ PERSON_RECORD_MOUNTS.users }/${ UID }/tool-data/${ KIND }`], 'dev-api\'s own mount by default');
  // A volume already gone is not a failure; any other answer is, and the folder is then left for the next Start.
  asked.length = 0;
  await userToolDataRelease({
    k8s: async() => {
      throw failure(404, 'not found');
    },
    fs:       disk,
    ownerUid: UID,
    kind:     KIND,
  });
  assert.equal(asked.length, 1);
  await assert.rejects(userToolDataRelease({
    k8s: async() => {
      throw failure(403, 'forbidden');
    },
    fs:       disk,
    ownerUid: UID,
    kind:     KIND,
  }), (e) => e.status === 403);
});

// ── Going away ──

/** A top-level function of server.mjs, whole. */
function fn(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}
/** The hooks store's onToolDeleted, as a function of what it uses. */
function onToolDeletedOf(deps) {
  const start = server.indexOf('  onToolDeleted: async(person, toolKind) => {');
  const end = server.indexOf('\n  },\n  runningToolsForUser:', start);

  assert.ok(start > 0 && end > start);
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(deps), `return async(person, toolKind) => {${ server.slice(server.indexOf('{', start) + 1, end) }\n};`)(...Object.values(deps));
}
/** The one-at-a-time turn startPersonalTool uses, recorded. */
function turns(log) {
  return (kind, run) => {
    log.push(`turn ${ kind }`);

    return run();
  };
}
/** Every call, k8s's and the filesystem's, in one list; `gone` makes the volume's DELETE a 404. Nothing on disk is touched. */
function stopRig() {
  const log = [];
  const state = { gone: false };
  const k8s = async(p, init = {}) => {
    log.push(`${ init.method || 'GET' } ${ p }`);
    if (init.method === 'DELETE' && p.startsWith('/api/v1/persistentvolumes/') && state.gone) {
      throw failure(404, 'not found');
    }

    return {};
  };
  const disk = { promises: { rm: async(p) => log.push(`rm ${ p }`) } };
  // eslint-disable-next-line no-new-func
  const releaseFor = new Function('userToolDataRelease', 'k8s', 'fs', 'PERSON_RECORD_MOUNTS', `${ fn('userToolDataReleaseFor') }\nreturn userToolDataReleaseFor;`)(
    userToolDataRelease, k8s, disk, PERSON_RECORD_MOUNTS,
  );

  return {
    log, k8s, releaseFor, state,
  };
}
const DIR = `/dev-users/${ UID }/tool-data/${ KIND }`;

test('Stop deletes the tool\'s namespace, then its volume and the folder on the node, in the turn a Start takes', async() => {
  const {
    log, k8s, releaseFor, state,
  } = stopRig();
  // eslint-disable-next-line no-new-func
  const stopPersonalTool = new Function('userToolIsKind', 'failure', 'hooksCallerOf', 'hooksStoreRequireCaller', 'userToolPersonalNamespace', 'k8s', 'toolsMoved', 'console', 'inToolTurn', 'userToolDataReleaseFor', `${ ['personalToolOf', 'personalToolRelease', 'stopPersonalTool'].map((name) => fn(name)).join('\n') }\nreturn stopPersonalTool;`)(
    (kind) => kind.startsWith('u-'),
    failure,
    async() => ({ userId: UID, owner: 'local---u-test1' }),
    (c) => c,
    userToolPersonalNamespace,
    k8s,
    () => log.push('moved'),
    { log: () => {} },
    turns(log),
    releaseFor,
  );

  assert.deepEqual(await stopPersonalTool(KIND, {}), {
    kind: KIND, workspace: '', scope: 'personal', personal: true, running: false,
  });
  assert.deepEqual(log, ['turn user-tools', `DELETE /api/v1/namespaces/${ NS }`, `DELETE /api/v1/persistentvolumes/${ PV }`, `rm ${ DIR }`, 'moved']);
  assert.equal(DIR, `${ PERSON_RECORD_MOUNTS.users }/${ UID }/tool-data/${ KIND }`, 'dev-api\'s own mount of the homes');
  // Stopped already, and its volume gone: still a Stop, and the folder still cleared.
  log.length = 0;
  state.gone = true;
  await stopPersonalTool(KIND, {});
  assert.deepEqual(log.filter((l) => l.startsWith('rm ')), [`rm ${ DIR }`]);
});

test('deleting the hook takes the disk whether the tool runs or not, and a failure there does not fail the delete', async() => {
  const { log, k8s, releaseFor } = stopRig();
  let running = [{ toolKind: KIND, personal: true, namespace: NS }, { toolKind: 'u-other', personal: true, namespace: 'dev-u-test1-u-other' }];
  const errors = [];
  const onToolDeleted = onToolDeletedOf({
    userToolRunningListForUser: async(uid) => (uid === UID ? running : []),
    k8s,
    toolsMoved:                 () => log.push('moved'),
    stopTool:                   async() => log.push('stopTool'),
    inToolTurn:                 turns(log),
    userToolDataReleaseFor:     releaseFor,
    console:                    { error: (...a) => errors.push(a.join(' ')) },
  });

  await onToolDeleted({ userId: UID }, KIND);
  assert.deepEqual(log, [`DELETE /api/v1/namespaces/${ NS }`, 'moved', 'turn user-tools', `DELETE /api/v1/persistentvolumes/${ PV }`, `rm ${ DIR }`]);
  // Not running: its namespace was deleted by hand, or it was stopped; the disk goes all the same.
  log.length = 0;
  running = [];
  await onToolDeleted({ userId: UID }, KIND);
  assert.deepEqual(log, ['turn user-tools', `DELETE /api/v1/persistentvolumes/${ PV }`, `rm ${ DIR }`]);
  const failing = onToolDeletedOf({
    userToolRunningListForUser: async() => [],
    k8s,
    toolsMoved:                 () => {},
    stopTool:                   async() => {},
    inToolTurn:                 turns([]),
    userToolDataReleaseFor:     async() => {
      throw new Error('the apiserver said no');
    },
    console:                    { error: (...a) => errors.push(a.join(' ')) },
  });

  await failing({ userId: UID }, KIND);
  assert.deepEqual(errors, [`[dev-api] ${ KIND }'s data disk could not be removed: the apiserver said no`]);
});

test('an administrator\'s stop of a personal tool takes its disk too; a workspace tool\'s stop has none to take', async() => {
  const { log, k8s, releaseFor } = stopRig();
  const recorded = [];
  const deps = {
    userToolIsKind:             (kind) => kind.startsWith('u-'),
    failure,
    hooksAdminCallerOf:         async() => ({ userId: 'u-admin1' }),
    routeGuardAdminReason:      () => 'too much memory',
    userToolPersonalNamespace,
    toolNs:                     (ws, kind) => `dev-${ ws }-${ kind }`,
    k8s:                        async(p, init = {}) => (init.method ? k8s(p, init) : { metadata: { labels: { 'dev.rancher.io/owner-uid': UID } } }),
    USER_TOOL_OWNER_UID_LABEL:  'dev.rancher.io/owner-uid',
    USER_TOOL_LABEL_ANNOTATION: 'dev.rancher.io/tool-label',
    capacity:                   { titleOf: (ws) => `The title of ${ ws }` },
    inToolTurn:                 turns(log),
    userToolDataReleaseFor:     releaseFor,
    toolsMoved:                 () => log.push('moved'),
    stopTool:                   async(ws, kind) => log.push(`stopTool ${ ws } ${ kind }`),
    hooksStore:                 { recordToolStopped: async(...a) => recorded.push(a) && { notice: null } },
    routeGuardAdminAudit:       (e) => e,
    hooksPublishChange:         () => {},
    console:                    { log: () => {} },
  };
  // eslint-disable-next-line no-new-func
  const adminStopUserTool = new Function(...Object.keys(deps), `${ fn('personalToolRelease') }\n${ fn('adminStopUserTool') }\nreturn adminStopUserTool;`)(...Object.values(deps));

  await adminStopUserTool(UID, KIND, {}, { reason: 'too much memory' });
  assert.deepEqual(log, ['turn user-tools', `DELETE /api/v1/namespaces/${ NS }`, `DELETE /api/v1/persistentvolumes/${ PV }`, `rm ${ DIR }`, 'moved']);
  log.length = 0;
  await adminStopUserTool('lte-x', KIND, {}, { reason: 'too much memory' });
  assert.deepEqual(log, [`stopTool lte-x ${ KIND }`]);
  // Its owner is told of it by the workspace's title; a personal tool is in no workspace.
  assert.deepEqual(recorded.map(([, uid, what]) => [uid, what.workspace, what.workspaceTitle]), [[UID, '', undefined], [UID, 'lte-x', 'The title of lte-x']]);
});

test('a Start is a Start only with no namespace: one there is an Update, one going is refused, and only a data tool reads where homes are', async() => {
  const applied = [];
  let namespace = null;
  let roots = async() => ({ nodeRoot: '/var/lib/example', treesRoot: '/var/lib/example-trees' });
  const rootReads = [];
  const placesDeps = {
    personPodRoots: { get: () => rootReads.push('roots') && roots() },
    failure,
    fs,
    PERSON_RECORD_MOUNTS,
  };
  // eslint-disable-next-line no-new-func
  const userToolDataPlaces = new Function(...Object.keys(placesDeps), `${ fn('userToolDataPlaces') }\nreturn userToolDataPlaces;`)(...Object.values(placesDeps));
  let source = tool();
  const deps = {
    userToolIsKind:            (kind) => kind.startsWith('u-'),
    failure,
    hooksCallerOf:             async() => ({ userId: UID, owner: 'local---u-test1' }),
    hooksStoreRequireCaller:   (c) => c,
    devSettingsRefresh:        async() => ({}),
    userToolAllowedForCaller:  () => ({ allowed: true }),
    hooksStore:                { listToolHooks: async() => [{ id: 'notes', source, meta: { toolKind: KIND, scope: 'personal', title: 'Notes' } }] },
    hooksValidateToolYaml,
    userToolPersonalNamespace,
    inToolTurn:                (kind, run) => run(),
    k8s:                       async(p) => {
      if (p === `/api/v1/namespaces/${ NS }`) {
        if (!namespace) {
          throw failure(404, 'not found');
        }

        return namespace;
      }

      return { items: [] };
    },
    kubeList:                  () => ({ items: [] }),
    LABEL_TOOL:                'dev.rancher.io/tool',
    userToolLimitCheck:        () => ({ refused: false }),
    people:                    { byOwner: async() => null },
    userToolApply:             async(args) => applied.push(args.data),
    userToolDataPlaces,
    toolsMoved:                () => {},
    console:                   { log: () => {} },
    podTool:                   async() => ({ running: true }),
  };
  // eslint-disable-next-line no-new-func
  const startPersonalTool = new Function(...Object.keys(deps), `${ ['toolNamespaceHere', 'toolNamespacesNow', 'userToolWithinLimit', 'userToolToStart', 'personalToolOf', 'startPersonalTool'].map((name) => fn(name)).join('\n') }\nreturn startPersonalTool;`)(...Object.values(deps));

  await startPersonalTool(KIND, {});
  assert.deepEqual(applied.pop(), {
    fs, fresh: true, usersRoot: '/var/lib/example/users', usersDir: '/dev-users',
  });
  namespace = { metadata: { name: NS } };
  await startPersonalTool(KIND, {});
  assert.equal(applied.pop().fresh, false, 'an Update keeps the folder');
  namespace = { metadata: { name: NS, deletionTimestamp: '2026-12-23T00:00:00Z' } };
  await assert.rejects(startPersonalTool(KIND, {}), (e) => e.status === 409 && e.message === 'Notes is still stopping. Start it again in a moment.');
  assert.deepEqual(applied, [], 'nothing applied over a namespace on its way out');
  // A tool with no disk never asks where homes are, so a cluster without that mount still starts it.
  namespace = null;
  source = tool(['scratch']);
  rootReads.length = 0;
  roots = async() => {
    throw failure(503, 'no mount');
  };
  await startPersonalTool(KIND, {});
  assert.deepEqual([applied.pop(), rootReads], [null, []]);
  source = tool();
  await assert.rejects(startPersonalTool(KIND, {}), (e) => e.status === 503 && e.message === 'dev-api cannot tell where the node keeps people\'s homes, so a tool cannot keep a data disk yet.');
  // A namespace that cannot be read is not taken for none: that would empty a running tool's folder.
  roots = async() => ({ nodeRoot: '/var/lib/example', treesRoot: '/var/lib/example-trees' });
  // eslint-disable-next-line no-new-func
  const unreadable = new Function(...Object.keys(deps), `${ ['toolNamespaceHere', 'toolNamespacesNow', 'userToolWithinLimit', 'userToolToStart', 'personalToolOf', 'startPersonalTool'].map((name) => fn(name)).join('\n') }\nreturn startPersonalTool;`)(...Object.values({
    ...deps,
    k8s: async(p) => {
      if (p === `/api/v1/namespaces/${ NS }`) {
        throw failure(500, 'the apiserver is restarting');
      }

      return { items: [] };
    },
  }));

  await assert.rejects(unreadable(KIND, {}), (e) => e.status === 500);
  assert.deepEqual(applied, []);
});

/** The top-level function (or the hooks store's onToolDeleted) that `at` in server.mjs is inside. */
function enclosing(at) {
  const before = server.slice(0, at);
  const named = [...before.matchAll(/\n(?:async )?function (\w+)\(/g)].pop();
  const hook = before.lastIndexOf('onToolDeleted: async');

  return hook > (named?.index ?? -1) ? 'onToolDeleted' : named?.[1];
}

test('nothing stops a personal tool by itself: the reaper skips it, and only the person\'s Stop, an admin\'s stop and the hook\'s delete remove it or its disk', () => {
  assert.match(server, /if \(ns\.metadata\?\.deletionTimestamp \|\| userToolIsPersonalNamespace\(ns\)\) \{\n {6}continue;/, 'reapTools');
  // Every namespace dev-api deletes, by the function it is deleted in.
  const deletes = [...server.matchAll(/k8s\(`\/api\/v1\/namespaces\/\$\{ ([^}]+) \}`, \{ method: 'DELETE' \}\)/g)].map((m) => `${ enclosing(m.index) }: ${ m[1].trim() }`);

  assert.deepEqual(deletes.sort(), [
    'onToolDeleted: item.namespace', // the person deleting the hook
    'reapTools: ns.metadata.name', // skips every personal namespace (above)
    'reconcileTeardown: nsName', // a namespace labeled for a workspace that is gone (LABEL_WORKSPACE)
    'personalToolRelease: namespace', // the person's Stop, and an admin's with a reason
    'stopTool: toolNs(workspace, kind)', // a workspace tool's `dev-<ws>-<kind>`
    'workspaceDelete: namespace', // a workspace's own `dev-<name>`, when it is deleted
    'wsTeardown: namespace', // the same, waited for
  ].sort());
  // The disk goes with those alone, and server.mjs deletes no volume and removes no folder of its own for it.
  const releases = [...server.matchAll(/(?<!function )userToolDataReleaseFor\(/g)].map((m) => enclosing(m.index));

  assert.deepEqual(releases.sort(), ['onToolDeleted', 'personalToolRelease']);
  assert.deepEqual([...server.matchAll(/(?<!function )personalToolRelease\(/g)].map((m) => enclosing(m.index)).sort(), ['adminStopUserTool', 'stopPersonalTool']);
  assert.equal([...server.matchAll(/function userToolDataReleaseFor\(/g)].length, 1);
  assert.equal([...server.matchAll(/userToolDataRelease\(\{/g)].length, 1, 'through userToolDataReleaseFor alone');
  assert.doesNotMatch(server, /persistentvolumes\/|tool-data|USER_TOOL_DATA_DIR|userToolDataClear|userToolDataFolder/);
  // A Start empties the folder only when there is no namespace.
  assert.match(fn('startPersonalTool'), /data: {6}await userToolDataPlaces\(checked\.spec, !current\),/);
  assert.equal([...server.matchAll(/userToolDataPlaces\(/g)].length, 2, 'defined once, called by the Start alone');
  // Its route first takes a start of it that waits out of the line.
  assert.match(server, /\['DELETE', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => \{[^}]*\}[^}]*capacity\.leave\([^}]*return stopPersonalTool\(m\[1\], req\);\n {2}\}, 'p:me'\]/);
  assert.match(server, /\['POST', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\\\/stop\$\/, async\(m, url, body, req\) => adminStopUserTool\(m\[1\], m\[2\], req, body \|\| \{\}\), 'a'\]/);
  assert.match(server, /await stopPersonalTool\(String\(body\.tool\), req\);/, 'Pause, pressed by the person whose tool it is');
  assert.equal([...server.matchAll(/stopPersonalTool\(|adminStopUserTool\(/g)].length, 5, 'each defined once and routed once, and the person\'s Stop by their Pause too');
});

test('an install touches no tool\'s Deployment: only a Start or an Update applies a tool', () => {
  const callers = [...server.matchAll(/await userToolApply\(\{/g)].map((m) => {
    const before = server.slice(0, m.index);

    return /\nasync function (\w+)\([^\n]*$/m.exec(before.slice(before.lastIndexOf('\nasync function ')))?.[1];
  });

  assert.deepEqual(callers, ['startUserTool', 'startPersonalTool']);
  // A start of it asks for room first, and waits in line while there is none.
  assert.match(server, /\['POST', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => \{\n[\s\S]{0,400}?return await capacity\.tool\('', m\[1\], body, nsName, checked\.spec\.label\) \|\| startPersonalTool\(m\[1\], req\);\n {2}\}, 'p:me'\]/);
  assert.equal([...server.matchAll(/startPersonalTool\(/g)].length, 2, 'its definition and its route, nothing at boot');
  // A personal tool's namespace is only ever read, deleted, or applied by userToolApply.
  for (const m of server.matchAll(/userToolPersonalNamespace\([^)]*\)/g)) {
    const line = server.slice(server.lastIndexOf('\n', m.index), server.indexOf('\n', m.index));

    assert.ok(!/deployments|PATCH|PUT/.test(line), line.trim());
  }
});

// ── The confirm ──

test('Stop on a personal tool asks first, saying what is in it is deleted and its sign-in too; the confirm stops it', async() => {
  assert.deepEqual(personalToolStopCopy({ id: 'notes', title: 'Notes', kind: 'tool' }), {
    title:        'Stop Notes?',
    message:      'Everything in it is deleted, its sign-in too. It starts empty next time.',
    confirmLabel: 'Stop it',
  });
  const page = read('pages/Tools.vue');
  const method = (signature) => {
    const start = page.indexOf(`    ${ signature } {\n`);

    assert.ok(start > 0, signature);

    return page.slice(start, page.indexOf('\n    },\n', start));
  };

  // The section's Stop only opens the confirm; the confirm's own handler stops it.
  assert.match(method('async onUserToolSectionPick(hook, actionId)'), /if \(actionId === 'stop'\) \{\n {8}this\.stopHook = hook;\n\n {8}return;\n {6}\}/);
  assert.doesNotMatch(method('async onUserToolSectionPick(hook, actionId)'), /stopTool\(/);
  const body = method('async stopPersonal()');
  // eslint-disable-next-line no-new-func
  const stopPersonal = new Function(`return async function() {${ body.slice(body.indexOf('{') + 1) }\n};`)();
  const stopped = [];
  const self = {
    stopHook: { id: 'notes', toolKind: KIND }, busy: '', error: '', userToolKind: (h) => h.toolKind, sources: { stopTool: async(ws, kind) => stopped.push([ws, kind]) }, refresh: async() => {},
  };

  await stopPersonal.call(self);
  assert.deepEqual(stopped, [['me', KIND]]);
  assert.deepEqual([self.stopHook, self.busy, self.error], [null, '', '']);
  self.stopHook = { id: 'notes', toolKind: KIND };
  self.sources.stopTool = async() => {
    throw new Error('the apiserver said no');
  };
  await stopPersonal.call(self);
  assert.deepEqual([self.stopHook, self.busy, self.error], [null, '', 'the apiserver said no']);
  assert.match(page, /<UiDialog\n {6}v-if="stopHook"\n {6}:title="stopCopy\.title"\n {6}:message="stopCopy\.message"\n {6}:confirm-label="stopCopy\.confirmLabel"\n {6}danger\n {6}:busy="busy === `me\/\$\{ userToolKind\(stopHook\) \}`"\n {6}@confirm="stopPersonal"\n {6}@cancel="stopHook = null"\n {4}\/>/);
});

// ── The network ──

const APISERVER = '10.42.0.1';
const pod = (namespace, labels = {}) => ({ namespace, labels });
const BROWSER = pod('dev-system', { app: 'github-browser' });
const AGENT = pod('dev-agents', { app: 'agent' });
const DEV_API = pod('dev-system', { app: 'dev-api' });
const OTHER = pod('dev-lte-other', { app: 'x' });
const sources = (policy) => policy.spec.ingress.flatMap((r) => r.from).filter((p) => p.ipBlock).map((p) => p.ipBlock.cidr);

test('a personal tool\'s policy: the page through the apiserver, the agent, dev-api and its own pods, never the shared browser', () => {
  const personal = networkPoliciesTool({ namespace: NS, apiserverSources: [APISERVER], scope: 'personal' });
  const workspace = networkPoliciesTool({ namespace: 'dev-lte-x-u-notes', apiserverSources: [APISERVER] });

  assert.equal(networkPoliciesAdmits(personal, BROWSER), false, 'the shared browser refused');
  assert.equal(networkPoliciesAdmits(workspace, BROWSER), true, 'a workspace tool keeps it');
  for (const policy of [personal, workspace]) {
    assert.deepEqual(sources(policy), [`${ APISERVER }/32`], 'its page, through the apiserver\'s proxy');
    assert.equal(networkPoliciesAdmits(policy, AGENT), true, 'an agent, through its Service');
    assert.equal(networkPoliciesAdmits(policy, DEV_API), true);
    assert.equal(networkPoliciesAdmits(policy, pod(policy.metadata.namespace)), true, 'its own pods');
    assert.equal(networkPoliciesAdmits(policy, OTHER), false);
  }
  assert.equal(networkPoliciesAdmits(networkPoliciesTool({ namespace: NS, scope: 'workspace' }), BROWSER), true);
  // From the namespaces the loop lists: the scope rides along from the namespace's label.
  const wanted = networkPoliciesWanted({
    tools: [{ namespace: NS, workspace: '', scope: 'personal' }, { namespace: 'dev-lte-x-u-notes', workspace: 'lte-x' }], workspaces: [{ name: 'lte-x', namespace: 'dev-lte-x', owner: 'local---u-test1' }], apiserverSources: [APISERVER],
  });
  const policyOf = (ns) => wanted.find((p) => p.metadata.namespace === ns && p.metadata.labels[NETWORK_POLICIES_LABEL] === 'tool');

  assert.equal(networkPoliciesAdmits(policyOf(NS), BROWSER), false);
  assert.equal(networkPoliciesAdmits(policyOf('dev-lte-x-u-notes'), BROWSER), true);
  assert.match(fn('networkPolicyInputs'), /scope: {5}ns\.metadata\?\.labels\?\.\[USER_TOOL_SCOPE_LABEL\] === 'personal' \? 'personal' : 'workspace',/);
});

/** An apiserver holding NetworkPolicies and one running tool's Deployment and claim, every write recorded. */
function cluster(initial = []) {
  const held = new Map(initial.map((p) => [`${ p.metadata.namespace }/${ p.metadata.name }`, p]));
  const deployment = { metadata: { namespace: NS, name: NS, resourceVersion: '41' }, spec: { replicas: 1, strategy: { type: 'Recreate' } } };
  const before = JSON.stringify(deployment);
  const writes = [];
  let rv = 1;
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (method !== 'GET') {
      writes.push(`${ method } ${ p }`);
    }
    if (method === 'GET' && p.startsWith('/apis/networking.k8s.io/v1/networkpolicies?labelSelector=')) {
      return { items: [...held.values()] };
    }
    const m = /^\/apis\/networking\.k8s\.io\/v1\/namespaces\/([^/]+)\/networkpolicies(?:\/([^/?]+))?$/.exec(p);

    if (!m) {
      throw failure(404, p);
    }
    const key = `${ m[1] }/${ m[2] || body?.metadata?.name }`;

    if (method === 'POST' || method === 'PUT') {
      held.set(key, { ...body, metadata: { ...body.metadata, resourceVersion: String(rv++) } });

      return held.get(key);
    }
    if (method === 'DELETE') {
      held.delete(key);

      return {};
    }
    throw failure(405, p);
  };

  return {
    k8s, held, writes, untouched: () => JSON.stringify(deployment) === before,
  };
}
/** The policy the running tool has today: the shared browser among its sources. */
const today = () => {
  const policy = networkPoliciesTool({ namespace: NS, apiserverSources: [APISERVER], scope: 'workspace' });

  return { ...policy, metadata: { ...policy.metadata, resourceVersion: '7' } };
};
const loopOver = (api, { cut = false } = {}) => {
  const probes = [];
  let written = false;

  return {
    probes,
    loop: networkPolicyLoopFor({
      k8s: async(p, init) => {
        const out = await api.k8s(p, init);

        written ||= p.includes(`/namespaces/${ NS }/networkpolicies`) && ['POST', 'PUT'].includes(init?.method);

        return out;
      },
      // With `cut`, the tool stops answering once its new policy is written.
      reach: async(probe) => {
        probes.push(`${ probe.via } ${ probe.namespace }/${ probe.service }:${ probe.port }`);

        return { reached: !(cut && probe.namespace === NS && written), error: 'error trying to reach service: i/o timeout' };
      },
      inputs: async() => ({
        workspaces: [], tools: [{ namespace: NS, workspace: '', scope: 'personal', kind: KIND, port: 8080, scheme: 'http' }], apiserverSources: [APISERVER], personNamespaces: [],
      }),
      mode:   () => 'on',
      holder: () => true,
      sleep:  async(ms) => assert.equal(ms, NETWORK_POLICY_LOOP_SETTLE_MS),
      now:    () => Date.UTC(2026, 11, 23, 12),
      log:    () => {},
    }),
  };
};

test('on install the loop rewrites the running tool\'s policy without the shared browser, probing it through the apiserver, and touches nothing else', async() => {
  const api = cluster([today()]);
  const { loop, probes } = loopOver(api);

  await loop.tick();
  const policy = api.held.get(`${ NS }/dev-tool`);

  assert.equal(networkPoliciesAdmits(policy, BROWSER), false);
  assert.equal(networkPoliciesAdmits(policy, AGENT), true);
  assert.deepEqual(sources(policy), [`${ APISERVER }/32`]);
  assert.deepEqual(probes.filter((p) => p.includes(NS)), [`proxy ${ NS }/${ NS }:8080`, `proxy ${ NS }/${ NS }:8080`], 'before the write and after it');
  assert.ok(api.writes.every((w) => w.includes('/networkpolicies')), api.writes.join('; '));
  assert.ok(api.untouched(), 'the tool\'s Deployment is as it was');
});

test('a personal tool\'s new policy that cuts it off is put back as it was, shared browser and all', async() => {
  const api = cluster([today()]);
  const { loop } = loopOver(api, { cut: true });
  const report = await loop.tick();

  assert.deepEqual(api.held.get(`${ NS }/dev-tool`).spec, today().spec);
  assert.equal(report.rolledBack[0].policy, `${ NS }/dev-tool`);
  assert.ok(api.untouched());
});
