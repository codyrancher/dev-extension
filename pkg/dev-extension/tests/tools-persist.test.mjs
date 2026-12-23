// A personal tool's data disk (2026-12-23: "Should Workbench be changed so a personal tool like the bridge can keep its
// sign-in on disk across updates?" "Yes"): the `data` mount, validated and refused in plain words, rendered as one
// ReadWriteOnce claim in the tool's own namespace with a Recreate Deployment, gone with the namespace when the tool
// stops or its hook is deleted, and confirmed before a Stop. And a personal tool's NetworkPolicy, which leaves the
// shared GitHub browser out, written by the loop as every policy is: probed, and put back when it cuts the tool off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOKS_VALIDATE_TOOL_DATA_SIZE, HOOKS_VALIDATE_TOOL_FS_GROUP_DEFAULT, hooksValidateHook, hooksValidateToolYaml,
} from '../dev-api/hooks-validate.mjs';
import {
  USER_TOOL_DATA_CLAIM, USER_TOOL_DATA_PATH, userToolApply, userToolDataClaim, userToolDefaultStorageClass, userToolDeployment, userToolPersonalNamespace,
} from '../dev-api/user-tools.mjs';
import {
  NETWORK_POLICIES_LABEL, networkPoliciesAdmits, networkPoliciesTool, networkPoliciesWanted,
} from '../dev-api/network-policies.mjs';
import { networkPolicyLoopFor, NETWORK_POLICY_LOOP_SETTLE_MS } from '../dev-api/network-policy-loop.mjs';
import { personalToolStopCopy } from '../hooks/ui-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = read('dev-api/server.mjs');
const failure = (status, message) => Object.assign(new Error(message), { status });

const UID = 'u-test1';
const KIND = 'u-notes';
const NS = userToolPersonalNamespace(UID, KIND);
const STORAGE = { defaultClass: 'example-local' };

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
const check = (source, storage = STORAGE) => hooksValidateToolYaml(source, { storage });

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
  // While the cluster's storage classes cannot be read nothing is refused for them (the claim says why it waits).
  assert.equal(check(tool(), null).ok, true);
  assert.equal(hooksValidateToolYaml(tool()).ok, true, 'no storage given: as before');
  assert.equal(check(tool(['scratch'])).spec.data, null, 'no data mount, no disk');
});

test('refused in plain words: a workspace tool\'s disk, no default storage class, too big, not a size, a size or group with no disk, a bad group', () => {
  const refused = (source, field, words, storage = STORAGE) => {
    const out = check(source, storage);

    assert.equal(out.ok, false, `${ field } should be refused`);
    assert.match(out.fields[field] || '', words);
  };

  refused(tool(['data'], [], 'workspace'), 'mounts', /^Only a personal tool \(scope: personal\) can keep a data disk/);
  refused(tool(['data'], ['lease: 90'], ''), 'mounts', /Only a personal tool/);
  refused(tool(), 'mounts', /^This cluster has no default storage class, so a tool cannot keep a data disk here\./, { defaultClass: '' });
  refused(tool(), 'mounts', /no default storage class/, {});
  refused(tool(['data'], ['dataSize: 5121Mi']), 'dataSize', /is more than the 5Gi a data disk can have/);
  refused(tool(['data'], ['dataSize: 6Gi']), 'dataSize', /more than the 5Gi/);
  refused(tool(['data'], ['dataSize: lots']), 'dataSize', /\("lots"\) is not a size, such as 1Gi/);
  refused(tool(['scratch'], ['dataSize: 1Gi']), 'dataSize', /is the size of the data disk: add data to mounts/);
  refused(tool([], ['fsGroup: 1000']), 'fsGroup', /is the data disk's group: add data to mounts/);
  for (const bad of ['0', '-5', '1.5', '2147483648', 'wheel']) {
    refused(tool(['data'], [`fsGroup: ${ bad }`]), 'fsGroup', /must be a group id between 1 and 2147483647/);
  }
  refused(tool(['disk']), 'mounts', /only "scratch", "workspace" and "data" are permitted/);
  // Without data, no storage class is asked about.
  assert.equal(check(tool(['scratch']), { defaultClass: '' }).ok, true);
});

test('a save is checked against the cluster\'s storage, as a start is: the policy carries it, both places ask', () => {
  const save = hooksValidateHook({
    id: 'notes', kind: 'tool', source: tool(), toolPolicy: { storage: { defaultClass: '' } },
  });

  assert.equal(save.ok, false);
  assert.match(save.errors[0], /no default storage class/);
  assert.equal(hooksValidateHook({
    id: 'notes', kind: 'tool', source: tool(), toolPolicy: { storage: STORAGE },
  }).ok, true);
  assert.match(server, /limits: {8}s\.hooksToolsLimits,\n {6}storage: {7}await userToolStorage\(\),\n {4}\};\n {2}\},\n {2}onToolDeleted:/, 'the save\'s policy');
  assert.match(server, /limits: {8}settings\.hooksToolsLimits,\n {4}storage: {7}await userToolStorage\(\),\n {2}\}\);\n\n {2}if \(!checked\.ok\) \{\n {4}throw Object\.assign\(failure\(422, checked\.errors\[0\]\), \{ errors: checked\.errors, fields: checked\.fields \}\);\n {2}\}\n\n {2}return inToolTurn\('user-tools'/, 'the start\'s');
  assert.match(server, /async function userToolStorage\(\) \{\n {2}const list = await k8s\('\/apis\/storage\.k8s\.io\/v1\/storageclasses'\)\.catch\(\(\) => null\);\n\n {2}return list \? \{ defaultClass: userToolDefaultStorageClass\(list\) \} : null;\n\}/);
  // dev-api may read them.
  assert.match(read('api-bootstrap.ts'), /\{ apiGroups: \['storage\.k8s\.io'\], resources: \['storageclasses'\], verbs: \['get', 'list'\] \}/);
});

test('the default storage class is the one marked so, by either annotation; none marked is none', () => {
  const sc = (name, annotations = {}) => ({ metadata: { name, annotations } });

  assert.equal(userToolDefaultStorageClass({ items: [sc('slow'), sc('example-local', { 'storageclass.kubernetes.io/is-default-class': 'true' })] }), 'example-local');
  assert.equal(userToolDefaultStorageClass({ items: [sc('old', { 'storageclass.beta.kubernetes.io/is-default-class': 'true' })] }), 'old');
  assert.equal(userToolDefaultStorageClass({ items: [sc('slow', { 'storageclass.kubernetes.io/is-default-class': 'false' }), sc('fast')] }), '');
  assert.equal(userToolDefaultStorageClass({ items: [] }), '');
  assert.equal(userToolDefaultStorageClass(null), '');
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

test('a data tool\'s Deployment mounts its claim at /data, recreates rather than rolls, and gives the pod the disk\'s group', () => {
  const dep = render(specOf(tool(['scratch', 'data'], ['fsGroup: 4321'])));
  const pod = dep.spec.template.spec;

  assert.deepEqual(pod.volumes, [
    { name: 'scratch', emptyDir: { sizeLimit: '10Gi' } },
    { name: 'data', persistentVolumeClaim: { claimName: 'data' } },
  ]);
  assert.deepEqual(pod.containers[0].volumeMounts, [{ name: 'scratch', mountPath: '/scratch' }, { name: 'data', mountPath: '/data' }]);
  assert.deepEqual([USER_TOOL_DATA_CLAIM, USER_TOOL_DATA_PATH], ['data', '/data']);
  assert.deepEqual(dep.spec.strategy, { type: 'Recreate', rollingUpdate: null }, 'an Update over a RollingUpdate Deployment is accepted');
  assert.deepEqual(pod.securityContext, {
    runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' }, fsGroup: 4321, fsGroupChangePolicy: 'OnRootMismatch',
  });
  assert.equal(pod.containers[0].securityContext.runAsNonRoot, true, 'restricted as every tool');
  assert.equal(render(specOf(tool())).spec.template.spec.securityContext.fsGroup, 1000);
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
  assert.equal(userToolDataClaim({ kind: KIND, spec: forced, ownerUid: UID, scope: 'workspace' }), null);
  assert.equal(userToolDataClaim({ kind: KIND, spec: specOf(tool(['scratch'])), ownerUid: UID, scope: 'personal' }), null);
  assert.equal(userToolDataClaim({ kind: KIND, spec: { ...specOf(tool()), data: null }, ownerUid: UID, scope: 'personal' }), null, 'a mount with no size');
});

test('the claim: ReadWriteOnce, the size the hook names, the default class (none named), in the tool\'s own namespace', () => {
  const claim = userToolDataClaim({ kind: KIND, spec: specOf(tool(['data'], ['dataSize: 2Gi'])), ownerUid: UID, scope: 'personal' });

  assert.deepEqual(claim, {
    apiVersion: 'v1',
    kind:       'PersistentVolumeClaim',
    metadata:   {
      name:   'data',
      namespace: NS,
      labels: {
        app: NS, 'dev.rancher.io/tool': KIND, 'dev.rancher.io/tool-scope': 'personal', 'dev.rancher.io/user-tool': 'true', 'app.kubernetes.io/managed-by': 'dev-api',
      },
    },
    spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '2Gi' } } },
  });
  assert.equal(claim.spec.storageClassName, undefined);
});

/** An apiserver that records every write and answers `conflict` paths with 409. */
function recorder(conflict = []) {
  const calls = [];
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    calls.push({ method, path: p, as: init.headers?.['Impersonate-User'] || '', body: init.body ? JSON.parse(init.body) : null });
    if (method === 'POST' && conflict.some((c) => p.startsWith(c))) {
      throw failure(409, 'exists');
    }

    return {};
  };

  return { k8s, calls };
}
const apply = (k8s, source) => userToolApply({
  k8s, caller: { userId: UID }, kind: KIND, spec: specOf(source), owner: 'local---u-test1', ownerUid: UID, scope: 'personal',
});

test('Start makes the claim as the person, after the namespace and before the Deployment; an Update keeps the one there', async() => {
  const first = recorder();

  await apply(first.k8s, tool());
  assert.deepEqual(first.calls.map((c) => `${ c.method } ${ c.path } as ${ c.as }`), [
    `POST /api/v1/namespaces as ${ UID }`,
    `POST /api/v1/namespaces/${ NS }/persistentvolumeclaims as ${ UID }`,
    `POST /apis/apps/v1/namespaces/${ NS }/deployments as ${ UID }`,
    `POST /api/v1/namespaces/${ NS }/services as ${ UID }`,
  ]);
  assert.equal(first.calls[1].body.spec.resources.requests.storage, '1Gi');
  // An Update: everything there already. The claim is left as it is; the Deployment and the rest are patched.
  const again = recorder(['/api/v1/namespaces', '/apis/apps/v1/namespaces']);

  await apply(again.k8s, tool(['data'], ['dataSize: 3Gi']));
  assert.deepEqual(again.calls.filter((c) => c.path.includes('persistentvolumeclaims')).map((c) => c.method), ['POST'], 'never patched, never deleted');
  assert.deepEqual(again.calls.filter((c) => c.method === 'PATCH').map((c) => c.path), [
    `/api/v1/namespaces/${ NS }`, `/apis/apps/v1/namespaces/${ NS }/deployments/${ NS }`, `/api/v1/namespaces/${ NS }/services/${ NS }`,
  ]);
  assert.ok(!again.calls.some((c) => c.method === 'DELETE'), 'an Update deletes nothing');
  // A tool without the disk makes no claim.
  const plain = recorder();

  await apply(plain.k8s, tool(['scratch']));
  assert.ok(!plain.calls.some((c) => c.path.includes('persistentvolumeclaims')));
  // Any other failure making the claim stops the start before its Deployment.
  const refusing = async(p, init = {}) => {
    if (p.includes('persistentvolumeclaims')) {
      throw failure(403, 'forbidden');
    }

    return {};
  };

  await assert.rejects(userToolApply({
    k8s: refusing, caller: { userId: UID }, kind: KIND, spec: specOf(tool()), owner: 'o', ownerUid: UID, scope: 'personal',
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

test('Stop deletes the tool\'s namespace, the claim\'s own, and so the disk; deleting the hook deletes the same namespace', async() => {
  const deleted = [];
  // eslint-disable-next-line no-new-func
  const stopPersonalTool = new Function('userToolIsKind', 'failure', 'hooksCallerOf', 'hooksStoreRequireCaller', 'userToolPersonalNamespace', 'k8s', 'toolsMoved', 'console', `${ fn('stopPersonalTool') }\nreturn stopPersonalTool;`)(
    (kind) => kind.startsWith('u-'),
    failure,
    async() => ({ userId: UID, owner: 'local---u-test1' }),
    (c) => c,
    userToolPersonalNamespace,
    async(p, init = {}) => {
      deleted.push(`${ init.method } ${ p }`);

      return {};
    },
    () => {},
    { log: () => {} },
  );
  const claim = userToolDataClaim({ kind: KIND, spec: specOf(tool()), ownerUid: UID, scope: 'personal' });

  await stopPersonalTool(KIND, {});
  assert.deepEqual(deleted, [`DELETE /api/v1/namespaces/${ claim.metadata.namespace }`]);
  // The hook's delete: each of the person's tool namespaces of that kind, the personal one by its name.
  assert.match(server, /if \(item\.personal && item\.namespace\) \{\n {10}await k8s\(`\/api\/v1\/namespaces\/\$\{ item\.namespace \}`, \{ method: 'DELETE' \}\)/);
  assert.match(fn('userToolRunningListForUser'), /toolKind: kind, workspace: isPersonal \? 'me' : ws, personal: isPersonal, namespace: ns\.metadata\.name,/);
});

/** The top-level function (or the hooks store's onToolDeleted) that `at` in server.mjs is inside. */
function enclosing(at) {
  const before = server.slice(0, at);
  const named = [...before.matchAll(/\n(?:async )?function (\w+)\(/g)].pop();
  const hook = before.lastIndexOf('onToolDeleted: async');

  return hook > (named?.index ?? -1) ? 'onToolDeleted' : named?.[1];
}

test('nothing stops a personal tool by itself: the reaper skips it, and only the person\'s Stop, an admin\'s stop and the hook\'s delete remove it', () => {
  assert.match(server, /if \(ns\.metadata\?\.deletionTimestamp \|\| userToolIsPersonalNamespace\(ns\)\) \{\n {6}continue;/, 'reapTools');
  // Every namespace dev-api deletes, by the function it is deleted in.
  const deletes = [...server.matchAll(/k8s\(`\/api\/v1\/namespaces\/\$\{ ([^}]+) \}`, \{ method: 'DELETE' \}\)/g)].map((m) => `${ enclosing(m.index) }: ${ m[1].trim() }`);

  assert.deepEqual(deletes.sort(), [
    'adminStopUserTool: nsName', // an admin, with a reason
    'onToolDeleted: item.namespace', // the person deleting the hook
    'reapTools: ns.metadata.name', // skips every personal namespace (above)
    'reconcileTeardown: nsName', // a namespace labeled for a workspace that is gone (LABEL_WORKSPACE)
    'stopPersonalTool: nsName', // the person's Stop
    'stopTool: toolNs(workspace, kind)', // a workspace tool's `dev-<ws>-<kind>`
    'workspaceDelete: namespace', // a workspace's own `dev-<name>`, when it is deleted
    'wsTeardown: namespace', // the same, waited for
  ].sort());
  assert.match(server, /\['DELETE', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => stopPersonalTool\(m\[1\], req\), 'p:me'\]/);
  assert.match(server, /\['POST', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\\\/stop\$\/, async\(m, url, body, req\) => adminStopUserTool\(m\[1\], m\[2\], req, body \|\| \{\}\), 'a'\]/);
  assert.equal([...server.matchAll(/stopPersonalTool\(|adminStopUserTool\(/g)].length, 4, 'each defined once and routed once');
});

test('an install touches no tool\'s Deployment: only a Start or an Update applies a tool', () => {
  const callers = [...server.matchAll(/await userToolApply\(\{/g)].map((m) => {
    const before = server.slice(0, m.index);

    return /\nasync function (\w+)\([^\n]*$/m.exec(before.slice(before.lastIndexOf('\nasync function ')))?.[1];
  });

  assert.deepEqual(callers, ['startUserTool', 'startPersonalTool']);
  assert.match(server, /\['POST', \/\^\\\/tools\\\/me\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => startPersonalTool\(m\[1\], req\), 'p:me'\]/);
  assert.equal([...server.matchAll(/startPersonalTool\(/g)].length, 2, 'its definition and its route, nothing at boot');
  // A personal tool's namespace is only ever read, deleted, or applied by userToolApply.
  for (const m of server.matchAll(/userToolPersonalNamespace\([^)]*\)/g)) {
    const line = server.slice(server.lastIndexOf('\n', m.index), server.indexOf('\n', m.index));

    assert.ok(!/deployments|PATCH|PUT/.test(line), line.trim());
  }
});

// ── The confirm ──

test('Stop on a personal tool asks first, saying it signs the tool out and clears its disk; the confirm stops it', async() => {
  assert.deepEqual(personalToolStopCopy({ id: 'notes', title: 'Notes', kind: 'tool' }), {
    title:        'Stop Notes?',
    message:      'Stopping signs Notes out and clears its disk. When you start it again, it starts empty and you sign in again.',
    confirmLabel: 'Stop',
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
