// The owner's home in a workspace's tree (V108): a collaborator can write nothing in it and read nothing of it, from
// the pod of their commands or from their agent's, a tree whose files were all opened to the group is closed at
// dev-api's next look, and what a collaborator's git and tools read there is in a home of their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collabExecDeployment, collabExecEnsure, collabExecHomeScript } from '../dev-api/collab-exec.mjs';
import {
  personPodActions, personPodDeployment, personPodDrift, personPodObjects, personPodOthers, personPodRestart, personPodTreesOf,
} from '../dev-api/person-pod.mjs';
import { projectMembersResolveBindings, projectMembersSync } from '../dev-api/project-members.mjs';

const HOME = '/workspaces/lte-a/.home';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collaborator-home-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** One look of dev-api's at `lte-a`, shared with one collaborator, whose pod is as `pod` has it: what it said of trouble. */
async function look(treesRoot, { pod = null, collaborators = true } = {}) {
  const shared = projectMembersResolveBindings({ ownerUserId: 'u-a', prtbs: collaborators ? [{ metadata: { name: 'b' }, userName: 'u-b', roleTemplateName: 'workbench-collaborator' }] : [] });
  const said = [];

  await projectMembersSync({
    fs,
    path,
    treesRoot,
    memberships: { byOwner: new Map([[shared.owner, shared]]) },
    instances:   [{ metadata: { name: 'lte-a', labels: { 'dev.rancher.io/workspace': 'lte-a', 'dev.rancher.io/owner': shared.owner, 'dev.rancher.io/cluster': 'local' } }, spec: { app: 'lte-workspace', namespace: 'dev-lte-a' } }],
    log:         (line) => said.push(line),
    k8s:         async(url, init) => {
      if (init) {
        return {};
      }
      if (url.includes('?')) {
        return { items: [] };
      }
      if (pod && url.endsWith(pod.metadata.name)) {
        return pod;
      }
      throw Object.assign(new Error('not found'), { status: 404 });
    },
  });

  return said;
}

/** A shared tree as every one is once its pod has started: all of it the group's to read and write. */
function openTree(t) {
  const root = scratch(t);
  const at = (name) => path.join(root, 'lte-a', name);

  for (const name of ['.home/.config/gh/hosts.yml', '.home/.gitconfig', '.git-credentials', 'dashboard/package.json']) {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), '');
    fs.chmodSync(at(name), 0o664);
  }
  ['.', '.home', '.home/.config', 'dashboard'].forEach((name) => fs.chmodSync(at(name), 0o2775));

  return { root, at, mode: (name) => fs.lstatSync(at(name)).mode & 0o777 };
}

test('nobody but the owner writes in their home', async(t) => {
  const { root, mode } = openTree(t);

  assert.deepEqual(await look(root), []);
  assert.equal(mode('.home') & 0o022, 0);
  assert.deepEqual([mode('.'), mode('dashboard'), mode('dashboard/package.json')], [0o775, 0o775, 0o664], 'what they share stays shared');
});

test('nobody but the owner reads in their home, nor the token an older setup wrote beside it', async(t) => {
  const { root, mode } = openTree(t);

  await look(root);
  assert.deepEqual([mode('.home') & 0o055, mode('.git-credentials')], [0, 0o600]);
});

test('a tree opened long ago is closed at the next look, without walking it, and again after its pod started', async(t) => {
  const { root, at, mode } = openTree(t);

  await look(root, { collaborators: false });
  assert.equal(mode('.home'), 0o775, 'one shared with nobody is left');
  await look(root);
  assert.equal(mode('.home'), 0o700);
  assert.equal(mode('.home/.config/gh/hosts.yml'), 0o664, 'the closed folder keeps what is in it');
  fs.chmodSync(at('.home'), 0o2775);
  await look(root);
  assert.equal(mode('.home'), 0o700);
});

test('a collaborator\'s pod that still has the owner\'s home for its own keeps it until it is replaced', async(t) => {
  const { root, mode } = openTree(t);
  const pod = collabExecDeployment({ workspace: 'lte-a', userId: 'u-b' });

  pod.spec.template.spec.volumes = pod.spec.template.spec.volumes.filter((v) => v.name !== 'home');
  await look(root, { pod });
  assert.equal(mode('.home'), 0o775);
  await look(root, { pod: collabExecDeployment({ workspace: 'lte-a', userId: 'u-b' }) });
  assert.equal(mode('.home'), 0o700);
});

test('a link or a pipe put where the home or the token was is not followed or waited for', async(t) => {
  const { root, at, mode } = openTree(t);
  const other = scratch(t);

  fs.chmodSync(other, 0o755);
  fs.renameSync(at('.home'), at('home-before'));
  fs.symlinkSync(other, at('.home'));
  assert.match((await look(root)).join(), /home in lte-a could not be closed/);
  assert.equal(fs.statSync(other).mode & 0o777, 0o755);
  fs.unlinkSync(at('.home'));
  fs.unlinkSync(at('.git-credentials'));
  execFileSync('mkfifo', ['-m', '664', at('.git-credentials')]);
  assert.deepEqual(await look(root), [], 'no home there is nothing to close');
  assert.equal(mode('.git-credentials'), 0o600);
});

test('a collaborator\'s commands have a home of their own where the tree has the owner\'s, and a pod from before gets one, under no command', async() => {
  const deployment = collabExecDeployment({ workspace: 'lte-a', userId: 'u-b' });
  const { containers: [container], volumes } = deployment.spec.template.spec;
  const mount = container.volumeMounts.find((m) => m.mountPath === HOME);

  assert.deepEqual(volumes.find((v) => v.name === mount?.name), { name: 'home', emptyDir: {} });
  assert.equal(container.env.find((e) => e.name === 'HOME').value, HOME);

  const before = structuredClone(deployment);
  const asked = [];
  const given = async(existing, roll) => {
    const sent = [];

    await collabExecEnsure({
      workspace: 'lte-a', userId: 'u-b', like: { image: container.image, replicas: 1 }, k8s: async(url, init) => (init ? sent.push(JSON.parse(init.body)) : existing),
      gate: roll === undefined ? null : { check: async(at) => asked.push(at) && { roll } },
    });

    return sent.map((body) => body.spec.template);
  };

  before.spec.template.spec.volumes = volumes.filter((v) => v.name !== 'home');
  assert.deepEqual(await given(deployment, true), [], 'one that has it is left');
  assert.deepEqual(asked, []);
  assert.deepEqual(await given(before, false), [], 'a command runs in it');
  assert.deepEqual(await given(before), [], 'a command is about to start in it');
  assert.deepEqual(await given(before, true), [deployment.spec.template]);
  assert.deepEqual(asked, [`lte-a/${ deployment.metadata.name }`, `lte-a/${ deployment.metadata.name }`]);
  before.spec.replicas = 0;
  assert.deepEqual(await given(before), [deployment.spec.template], 'nothing runs in a paused one');
});

test('that home has what git and the tools need from the owner\'s, and keeps what its person sets', (t) => {
  const at = scratch(t);
  const env = { PATH: process.env.PATH, HOME: `${ at }/.home` };
  const git = (...args) => execFileSync('git', ['config', '--global', ...args], { encoding: 'utf8', env }).split('\n').slice(0, -1);
  const boot = () => execFileSync('/bin/sh', ['-ec', collabExecHomeScript(at)], { env });

  fs.mkdirSync(`${ at }/.home`);
  boot();
  assert.deepEqual(git('safe.directory'), ['*']);
  assert.deepEqual(git('core.hooksPath'), [`${ at }/.githooks`]);
  assert.deepEqual(git('--get-all', 'credential.https://github.com.helper'), ['', `${ at }/bin/git-credential-dev`]);
  assert.equal(fs.readlinkSync(`${ at }/.home/.local/bin`), `${ at }/bin`);
  git('alias.st', 'status');
  boot();
  assert.deepEqual(git('alias.st'), ['status'], 'the container started again');
});

test('a person\'s agent has their own trees whole, and none of the home in one shared with them', () => {
  const roots = { userId: 'u-b', nodeRoot: '/node', treesRoot: '/trees' };
  const wanted = ['mine', personPodOthers('theirs')];
  const deployment = personPodDeployment({ ...roots, trees: wanted });
  const { containers: [{ volumeMounts }], volumes } = deployment.spec.template.spec;
  const mounts = Object.fromEntries(volumeMounts.map(({ mountPath, name, subPath }) => [mountPath, [volumes.find((v) => v.name === name), subPath]]));

  assert.equal(mounts['/workspaces/theirs'][0].hostPath.path, '/trees/theirs');
  assert.deepEqual(mounts['/workspaces/theirs/.home'], [{ name: 'others-homes', emptyDir: {} }, 'theirs']);
  assert.equal(mounts['/workspaces/mine/.home'], undefined);
  assert.deepEqual(personPodTreesOf(deployment), ['mine', 'theirs']);

  // A pod that has the home from before is made again once nothing runs in it, as for a new tree.
  const live = { ...personPodDeployment({ ...roots, trees: ['mine', 'theirs'] }), status: {} };
  const person = { owner: 'local---u-b', userId: 'u-b', names: ['local---u-b'], state: 'active' };
  const want = personPodObjects({ ...roots, person, trees: wanted, seed: { data: {} } });
  const have = { exists: want.objects.map((o) => o.key), deployment: { ...live, spec: { ...live.spec, replicas: 1 } }, seed: want.objects.find((o) => o.key === 'seed').body };
  const restarts = (busy) => personPodActions({ person, want, have, busy }).filter((a) => a.path.endsWith('/deployments/agent') && a.method === 'PATCH');
  const working = { known: true, items: [{ kind: 'conversation', id: 'agent-1' }] };

  assert.deepEqual([personPodDrift(live, want).add, personPodDrift(live, want).removed], [['theirs'], ['theirs']]);
  assert.deepEqual(personPodRestart({ live: have.deployment, want, busy: working }).workspaces, ['theirs']);
  assert.deepEqual(restarts(working), []);
  assert.match(JSON.stringify(restarts({ known: true, items: [] })), /others-homes/);
});
