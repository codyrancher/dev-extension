// A collaborator's page ran its commands in the owner's pod, as the owner's user: the change it reads, a file it saves,
// the branches it lists (V98). They go into the pod dev-api keeps for that collaborator beside it, which has the same
// tree and is its own user, and Rancher can refuse the owner's to everybody else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import { nodeCommand, nodeScript } from '../workspace-provision.mjs';
import { workspaceOwnCollaborator, workspaceOwnDeployment, workspaceOwnPods, workspaceOwnRunning } from '../workspace-own.mjs';
import { workspacePausedBy } from '../workspace-paused.mjs';
import { moduleOf } from './module-of.mjs';
import { pageRigOpener } from './page-rig-wait.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NS = 'dev-lte-a';
const podOf = (name, labels, status = { phase: 'Running' }, metadata = {}) => ({ metadata: { name, namespace: NS, labels, ...metadata }, status });
const own = podOf('own', { app: NS });
const collaborators = (user) => ({ app: `lte-a-u-${ user }`, 'dev.rancher.io/kind': 'collab-exec', 'dev.rancher.io/user': user });
const bos = podOf('bos', collaborators('u-bo'));
const kais = podOf('kais', collaborators('u-kai'));

test('a collaborator\'s pod is the running one that is theirs', () => {
  const going = podOf('going', collaborators('u-bo'), { phase: 'Running' }, { deletionTimestamp: 'now' });
  const coming = podOf('coming', collaborators('u-bo'), { phase: 'Pending' });

  assert.equal(workspaceOwnCollaborator('u-bo', [own, kais, going, coming, bos]), bos);
  assert.equal(workspaceOwnCollaborator('u-bo', [own, kais, going, coming]), null);
  assert.equal(workspaceOwnCollaborator('u-bo', [podOf('build', { 'dev.rancher.io/user': 'u-bo' })]), null, 'something else of theirs');
  assert.equal(workspaceOwnCollaborator('', [podOf('odd', { 'dev.rancher.io/kind': 'collab-exec' })]), null, 'nobody\'s');
  assert.equal(workspaceOwnCollaborator('u-bo', undefined), null);
});

/** The page's api-workspaces.ts for somebody with `shareRole` in lte-a. */
function page({ admin = false, shareRole, pods }) {
  const api = moduleOf('api-workspaces.ts', {
    devFetch:    async() => ({ data: pods }),
    readMe:      async() => ({ userId: 'u-bo' }),
    adminAnswer: async() => admin,
    activeBase:  () => '',
    runningPods: { lookup: async(key, namespace, find) => find() },
    reactive:    (o) => o,
    workspaceOwnCollaborator,
    workspaceOwnDeployment,
    workspaceOwnPods,
    workspaceOwnRunning,
    workspacePausedBy,
    LABEL_WORKSPACE: 'w', DEV_API: '', DEFAULT_CLUSTER: 'local',
  }, ['workspaceCommandPod', 'takeRegistrar']);

  api.takeRegistrar({ rev: 1, checkedAt: 'now', workspaces: [{ name: 'lte-a', ...(shareRole ? { shareRole } : {}) }] });

  return api.workspaceCommandPod('lte-a');
}

test('commands go into the workspace\'s own pod for its owner and an administrator, and into their own for a collaborator', async() => {
  const pods = [own, kais, bos];

  assert.deepEqual(await page({ pods }), { pod: 'own', own: true });
  assert.deepEqual(await page({ pods, admin: true, shareRole: 'collaborator' }), { pod: 'own', own: true });
  assert.deepEqual(await page({ pods, shareRole: 'collaborator' }), { pod: 'bos', own: false });
  assert.deepEqual(await page({ pods: [own, kais], shareRole: 'collaborator' }), { pod: null, own: false }, 'never the owner\'s instead');
});

/** workspace-tools.ts with its commands kept in `ran`, over a pod found as `at` says. */
function tools(at) {
  const ran = [];
  const waited = [];
  const given = {
    workspaceCommandPod: async() => at,
    podExecDetail:       async(namespace, pod, container, command) => {
      ran.push({ pod, script: Buffer.from(/echo (\S+) \| base64 -d/.exec(command[2])[1], 'base64').toString() });

      return { out: 'ok', status: '' };
    },
    setTimeout: (then, ms) => (waited.push([ms, ran.length]), then()),
    nodeScript, nodeCommand, adminHold: { admin: false }, workspaceNamespace: (name) => `dev-${ name }`, WORKSPACE_CONTAINER: 'workspace', workspaceRoot: (name) => `/workspaces/${ name }`, DEV_SERVER_PROCESS: 'x', UNREWRITE_B64: '',
  };
  const source = stripTypeScriptTypes(fs.readFileSync(path.join(here, '../workspace-tools.ts'), 'utf8')).replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  const made = new Function(...Object.keys(given), `${ source }\nreturn { readInWorkspace, restartDevServer };`)(...Object.values(given));

  return { ...made, ran, waited };
}

test('until dev-api has made it, a collaborator is told to try again, and nothing runs anywhere', async() => {
  const it = tools({ pod: null, own: false });

  await assert.rejects(it.readInWorkspace('lte-a', 'git status'), { notYet: true, message: /can't be opened from here yet/ });
  assert.deepEqual(it.ran, []);
  await assert.rejects(tools({ pod: null, own: true }).readInWorkspace('lte-a', 'git status'), /has no running pod yet/);
});

test('what either of them writes into the tree stays writable for the other', async() => {
  for (const isOwn of [true, false]) {
    const it = tools({ pod: 'p', own: isOwn });

    await it.readInWorkspace('lte-a', 'echo > $WS/one');
    assert.match(it.ran[0].script, /\numask 002\necho > \$WS\/one$/);
  }
});

test('a dev server restarted from a collaborator\'s pod is given the time to see that it was stopped', async() => {
  const theirs = tools({ pod: 'bos', own: false });

  await theirs.restartDevServer('lte-a');
  assert.deepEqual(theirs.ran.map(({ script }) => /dev-server (\w+)/.exec(script)[1]), ['stop', 'start']);
  assert.deepEqual(theirs.waited, [[12_000, 1]], 'between the two, longer than the ten seconds its supervisor sleeps');
  const owners = tools({ pod: 'own', own: true });

  await owners.restartDevServer('lte-a');
  assert.deepEqual([owners.ran.length, owners.waited], [2, []]);
});

const run = pageRigOpener(path.join(here, 'own-workspace-rig.mjs'));
const CHANGE = /list\.js/;

for (const [as, theirs] of [['owner', /\/pods\/(?!lte-issue-101-u-)[^/]+\/exec/], ['collaborator', /\/pods\/lte-issue-101-u-1a2b3c4d-x\/exec/]]) {
  test(`the page of ${ as === 'owner' ? 'the owner' : 'a collaborator' } reads the change through their pod alone`, async() => {
    const it = await run({ is: 'ready', as, open: 'review', runMs: 0, until: { says: CHANGE } });
    const commands = it.calls.filter((c) => /\/exec(?:\?|$)/.test(c.where));

    assert.deepEqual(it.errors, []);
    assert.ok(commands.length > 0);
    assert.deepEqual(commands.filter((c) => !theirs.test(c.where) || (c.status && c.status >= 400)).map((c) => c.where.split('?')[0]), []);
  });
}
