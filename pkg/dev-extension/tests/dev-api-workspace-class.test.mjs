// What a workspace is, decided once in dev-api/workspace-class.mjs. The NetworkPolicy loop took every AppInstance whose namespace was `dev-<its name>` for
// a workspace, so the shared rancher-master tool, whose namespace is on another cluster, failed a write every pass and
// /system/health warned for good. The AppInstances here have the shapes a real cluster has (neutral names).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceClassHere, WORKSPACE_CLASS_LABEL, WORKSPACE_CLASS_PREVIEW_APP } from '../dev-api/workspace-class.mjs';
import { networkPolicyLoopFor } from '../dev-api/network-policy-loop.mjs';
import { personPodOthers } from '../dev-api/person-pod.mjs';
import { projectMembersSharedTreesFor, projectMembersResolveBindings } from '../dev-api/project-members.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const OWNER = 'local---u-fakea';
const FAR = 'c-m-fakefar';

/** An AppInstance: `labels` are its own, else a workspace's on this cluster. */
function inst(name, { app = 'lte-workspace', namespace = `dev-${ name }`, labels } = {}) {
  return {
    metadata: { name, labels: labels || { [WORKSPACE_CLASS_LABEL]: name, 'dev.rancher.io/owner': OWNER, 'dev.rancher.io/cluster': 'local' } },
    spec:     { app, namespace },
  };
}

const CLUSTER = [
  inst('lte-one'),
  inst('issue-1', { app: 'rancher-dev' }),
  // A preview of issue-1: labeled as its workspace, served on another cluster.
  inst('preview-issue-1', { app: WORKSPACE_CLASS_PREVIEW_APP, labels: { [WORKSPACE_CLASS_LABEL]: 'issue-1', 'dev.rancher.io/owner': OWNER, 'dev.rancher.io/cluster': FAR } }),
  // The shared tool: no owner, no workspace label, its namespace dev-rancher-master on another cluster.
  inst('rancher-master', { app: 'rancher-master', labels: { 'dev.rancher.io/app': 'rancher-master', 'dev.rancher.io/cluster': FAR } }),
  // A sidebar Rancher and a share: not in dev-<name>, unlabeled.
  inst('fake-rancher', { app: 'rancher-single', namespace: 'fake-rancher', labels: { 'dev.rancher.io/owner': OWNER } }),
  inst('share-one', { app: 'rancher-share', namespace: 'share-one', labels: { 'dev.rancher.io/owner': OWNER, 'dev.rancher.io/cluster': FAR } }),
];

test('a workspace is a labeled AppInstance in dev-<name> on this cluster, and nothing else is', () => {
  assert.deepEqual(CLUSTER.filter(workspaceClassHere).map((i) => i.metadata.name), ['lte-one', 'issue-1']);
  const one = (change) => workspaceClassHere(change(inst('lte-x')));

  assert.equal(one((i) => i), true);
  assert.equal(one((i) => ({ ...i, metadata: { ...i.metadata, labels: { [WORKSPACE_CLASS_LABEL]: 'lte-x' } } })), true, 'no cluster label is this cluster');
  assert.equal(one((i) => ({ ...i, metadata: { ...i.metadata, labels: { ...i.metadata.labels, [WORKSPACE_CLASS_LABEL]: '' } } })), false, 'by the label: rancher-master local would not be one');
  assert.equal(one((i) => ({ ...i, spec: { ...i.spec, app: WORKSPACE_CLASS_PREVIEW_APP } })), false, 'a preview here is not one either');
  assert.equal(one((i) => ({ ...i, spec: { ...i.spec, namespace: 'dev-other' } })), false);
  assert.equal(one((i) => ({ ...i, metadata: { ...i.metadata, labels: { ...i.metadata.labels, 'dev.rancher.io/cluster': FAR } } })), false, 'a downstream workspace\'s namespace is not here');
  assert.equal(workspaceClassHere(null), false);
});

/** server.mjs's networkPolicyInputs over `instances`, with nothing else of the cluster's. */
function inputsOver(instances) {
  const start = server.indexOf('async function networkPolicyInputs()');
  const code = server.slice(start, server.indexOf('\n}\n', start) + 2);
  const stubs = {
    installations:                 async() => ({ items: instances }),
    toolNamespacesNow:             async() => [],
    k8s:                           async() => ({ items: [] }),
    networkPolicySources:          { learn: async() => ['10.42.0.1'] },
    networkPolicyPersonNamespaces: async() => [],
    workspaceClassHere,
    LABEL_TOOL:                    'dev.rancher.io/tool',
    LABEL_TOOL_OF:                 'dev.rancher.io/tool-of',
    TOOL_PORTS:                    {},
    TOOL_SCHEMES:                  {},
    USER_TOOL_PORT_ANNOTATION:     'p',
    USER_TOOL_SCHEME_ANNOTATION:   's',
  };
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn networkPolicyInputs;`)(...keys.map((k) => stubs[k]));
}

test('the NetworkPolicy loop writes only into workspaces this cluster has, so a pass over rancher-master fails nothing', async() => {
  const here = new Set(['dev-agents', 'dev-system', 'dev-lte-one', 'dev-issue-1']);
  const posted = [];
  // The apiserver: a policy into a namespace it does not have is its 404, as on the person's cluster.
  const k8s = async(p, init = {}) => {
    if (!init.method) {
      return { items: [] };
    }
    const ns = /\/namespaces\/([^/]+)\/networkpolicies/.exec(p)?.[1];

    if (!here.has(ns)) {
      throw Object.assign(new Error(`404 from ${ p }: namespaces "${ ns }" not found`), { status: 404 });
    }
    posted.push(ns);

    return JSON.parse(init.body);
  };
  const loop = networkPolicyLoopFor({
    k8s, reach: async() => ({ reached: true }), inputs: inputsOver(CLUSTER), sleep: async() => {},
  });

  await loop.tick();
  const report = loop.report();

  assert.equal(report.failed, '', report.failed);
  assert.ok(posted.includes('dev-lte-one') && posted.includes('dev-issue-1'), posted.join(' '));
  assert.ok(!posted.some((ns) => /rancher-master|fake-rancher|share-one|preview/.test(ns)));
  assert.deepEqual((await inputsOver(CLUSTER)()).workspaces, [
    { name: 'lte-one', namespace: 'dev-lte-one', owner: OWNER },
    { name: 'issue-1', namespace: 'dev-issue-1', owner: OWNER },
  ]);
});

test('a workspace whose namespace is gone, or not made yet, is nothing to guard: the pass fails nothing', async() => {
  const loop = networkPolicyLoopFor({
    k8s: async(p, init = {}) => {
      if (init.method) {
        throw Object.assign(new Error('refused'), { status: p.includes('/dev-lte-one/') ? 404 : 403 });
      }

      return { items: [] };
    },
    reach: async() => ({ reached: true }), inputs: inputsOver([inst('lte-one')]), sleep: async() => {},
  });

  await loop.tick();
  assert.doesNotMatch(loop.report().failed, /dev-lte-one/);
  assert.match(loop.report().failed, /dev-agents|dev-system/, 'a write refused for another reason is still said');
});

test('a person\'s pod mounts, and a project\'s members share, only workspaces of the same class', async() => {
  const start = server.indexOf('async function personPodTreesFor(person)');
  const code = server.slice(start, server.indexOf('\n}\n', start) + 2);
  const entry = projectMembersResolveBindings({ ownerUserId: 'u-fakea', prtbs: [{ metadata: { name: 'b' }, userName: 'u-fakeb', roleTemplateName: 'workbench-collaborator' }] });
  const memberships = { byOwner: new Map([[entry.owner, entry]]) };
  const stubs = {
    installations:       async() => ({ items: CLUSTER }),
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    workspaceClassHere,
    projectMembersSharedTreesFor,
    projectMembersNow:   async() => memberships,
    personPodOthers,
  };
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const personPodTreesFor = new Function(...keys, `${ code }\nreturn personPodTreesFor;`)(...keys.map((k) => stubs[k]));

  assert.deepEqual(await personPodTreesFor({ owner: OWNER, names: [OWNER], userId: 'u-fakea' }), ['issue-1', 'lte-one'], 'the owner\'s');
  assert.deepEqual(await personPodTreesFor({ owner: 'local---u-fakeb', names: ['local---u-fakeb'], userId: 'u-fakeb' }), ['issue-1', 'lte-one'].map(personPodOthers), 'a collaborator\'s, shared, without the owner\'s home (V108)');
});
