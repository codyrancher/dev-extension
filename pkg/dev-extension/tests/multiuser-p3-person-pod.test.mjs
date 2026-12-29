// Multi-user phase 3, P3.2 (designs/multi-user/phase3-plan.md, 2.1 and decisions 4 to 6, rev 1): one agent pod per
// person. dev-api/person-pod.mjs's bodies, states, the idle and restart rules and what is sent; server.mjs's wiring of
// them; the per-namespace agents-api policy; and the adopted pod's template, which phase 3 never changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  personPodObjects, personPodActions, personPodState, personPodBusy, personPodIdle, personPodHeld, personPodRestart,
  personPodNamespace, personPodDeployment, personPodWaitingParse, personPodWaitingBody, personPodWaitingAdd,
  personPodWaitingDrop, personPodWaitingDue, personPodWaits, personPodExecRole, personPodExecBinding, personPodTreesOf,
  PERSON_POD_ANNOTATIONS, PERSON_POD_IDLE_MS, PERSON_POD_TIMEOUT_MS,
} from '../dev-api/person-pod.mjs';
import { networkPoliciesWanted, networkPoliciesAgentsApi, networkPoliciesProbe, networkPoliciesAdmits } from '../dev-api/network-policies.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const ROOT = '/var/lib/rancher/dev-extension';
const TREES = '/var/lib/rancher/dev-workspaces';
const B = {
  owner: 'local---u-b', userId: 'u-b', agentPod: '', state: 'active', names: ['local---u-b'],
};
const ADOPTED = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', state: 'active',
};
const SEED = { data: { 'person-boot.sh': 'echo boot', 'shell.sh': 'echo shell' } };
const NOW = Date.parse('2026-12-11T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const quiet = { known: true, items: [] };

function want(trees = ['ws-one'], person = B) {
  return personPodObjects({
    person, nodeRoot: ROOT, treesRoot: TREES, trees, seed: SEED,
  });
}

/** A live Deployment as the apiserver holds one made from `trees`, `replicas` and when it began. */
function live(trees, { replicas = 1, began = 'start', since = ago(60_000) } = {}) {
  const body = personPodDeployment({
    userId: 'u-b', nodeRoot: ROOT, treesRoot: TREES, trees, replicas,
  });

  body.metadata.annotations = { ...body.metadata.annotations, [PERSON_POD_ANNOTATIONS.since]: since, [PERSON_POD_ANNOTATIONS.began]: began };
  body.metadata.generation = 2;
  body.status = { observedGeneration: 2, updatedReplicas: replicas };

  return body;
}

const everything = ['account', 'role', 'binding', 'login', 'machines', 'seed', 'service', 'policy'];
const haveRunning = (trees) => ({ exists: everything, deployment: live(trees), seed: want(trees).objects.find((o) => o.key === 'seed').body });
const patches = (actions) => actions.filter((a) => a.method === 'PATCH');

test('the new pod\'s body: unprivileged, no host network, its own account, no ClusterRoleBinding, and exactly home, tools, seed and its trees', () => {
  const { namespace, objects } = want(['ws-one', 'ws-two']);
  const deployment = objects.find((o) => o.key === 'deployment').body;
  const spec = deployment.spec.template.spec;
  const container = spec.containers[0];

  assert.equal(namespace, 'dev-u-u-b');
  assert.deepEqual([spec.hostNetwork, container.securityContext], [false, { privileged: false, allowPrivilegeEscalation: false }]);
  assert.equal(spec.serviceAccountName, 'agent');
  assert.equal(objects.find((o) => o.key === 'account').body.metadata.namespace, namespace);
  assert.deepEqual(objects.map((o) => o.body.kind), ['ServiceAccount', 'Role', 'RoleBinding', 'Secret', 'Secret', 'ConfigMap', 'Service', 'NetworkPolicy', 'Deployment']);
  assert.ok(objects.every((o) => o.body.metadata.namespace === namespace && o.collection.includes(`/namespaces/${ namespace }/`)), 'everything in its own namespace');
  assert.deepEqual(spec.volumes.map((v) => [v.name, v.hostPath?.path || v.configMap?.name]), [
    ['seed', 'agent-seed'],
    ['home', `${ ROOT }/users/u-b`],
    ['tools', `${ ROOT }/tools`],
    ['t-ws-one', `${ TREES }/ws-one`],
    ['t-ws-two', `${ TREES }/ws-two`],
    ['store-objects', `${ TREES }/.store/git/dashboard.git/objects`],
  ]);
  assert.deepEqual(container.volumeMounts.map((m) => [m.mountPath, !!m.readOnly]), [
    ['/seed', false], ['/workspace', false], ['/opt/dev-tools', true],
    ['/workspaces/ws-one', false], ['/workspaces/ws-two', false], ['/workspaces/.store/git/dashboard.git/objects', true],
  ]);
  // No parent of anything: not the trees' root, not Workbench's folder, not the people's homes.
  for (const v of spec.volumes.filter((x) => x.hostPath)) {
    assert.ok(![TREES, ROOT, `${ ROOT }/users`].includes(v.hostPath.path.replace(/\/+$/, '')), v.hostPath.path);
  }
  assert.deepEqual([container.image, container.command, deployment.spec.strategy.type, deployment.spec.replicas], ['node:24', ['/bin/sh', '/seed/person-boot.sh'], 'Recreate', 0]);
  assert.deepEqual(container.env.find((e) => e.name === 'DISABLE_AUTOUPDATER'), { name: 'DISABLE_AUTOUPDATER', value: '1' });
  assert.equal(container.resources, undefined, 'no requests or limits (D2)');
  assert.deepEqual(deployment.spec.template.metadata.labels, { app: 'agent', 'dev.rancher.io/kind': 'agent-pod' });
  // Mutation: add `{ name: 'trees', hostPath: { path: '/var/lib/rancher/dev-workspaces' } }` - the volume list and the parent check fail.
});

test('tree volumes are Directory: a pod never makes a folder on the node (rev 1)', () => {
  const spec = want(['ws-one']).objects.find((o) => o.key === 'deployment').body.spec.template.spec;

  assert.deepEqual(spec.volumes.filter((v) => /^t-|^store-objects$/.test(v.name)).map((v) => v.hostPath.type), ['Directory', 'Directory']);
  assert.equal(spec.volumes.find((v) => v.name === 'home').hostPath.type, 'Directory', 'the home is made with the record');
  // Mutation: `type: 'DirectoryOrCreate'` for a tree - fails.
});

test('the Role names only the four Secrets, by name, and patch only the login and the machines\' (tests/machines-b2-pod.test.mjs)', () => {
  const role = want().objects.find((o) => o.key === 'role').body;
  const binding = want().objects.find((o) => o.key === 'binding').body;

  assert.ok(role.rules.every((r) => Array.isArray(r.resourceNames) && r.resourceNames.length && r.resources.join() === 'secrets'), 'every rule by name');
  assert.deepEqual([...new Set(role.rules.flatMap((r) => r.resourceNames))].sort(), ['agent-credential', 'claude-login', 'machine-credentials', 'secrets']);
  assert.deepEqual(role.rules.filter((r) => r.verbs.includes('patch')).flatMap((r) => r.resourceNames), ['claude-login', 'machine-credentials']);
  assert.deepEqual([binding.roleRef, binding.subjects], [
    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'agent' }, [{ kind: 'ServiceAccount', name: 'agent', namespace: 'dev-u-u-b' }],
  ]);
  // Mutation: drop `resourceNames` from the get rule - fails.
});

test('the idle stop: two hours with nothing running stops; a live run, a turn, an asking conversation or a stream opened an hour ago keeps it', () => {
  const twoHours = { busy: quiet, since: NOW - PERSON_POD_IDLE_MS, now: NOW };

  assert.equal(personPodIdle(twoHours), true);
  assert.equal(personPodIdle({ ...twoHours, since: NOW - PERSON_POD_IDLE_MS + 1 }), false, 'not yet two hours');
  assert.equal(personPodIdle({ ...twoHours, busy: personPodBusy({ conversations: [], runs: [{ id: 'r1', automation: 'nightly', startedAt: ago(5) }] }) }), false, 'a live run');
  assert.equal(personPodIdle({ ...twoHours, busy: personPodBusy({ conversations: [{ id: 'agent-1', state: 'working' }], runs: [] }) }), false, 'a turn');
  assert.equal(personPodIdle({ ...twoHours, busy: personPodBusy({ conversations: [{ id: 'agent-1', state: 'input' }], runs: [] }) }), false, 'asking');
  assert.equal(personPodIdle({ ...twoHours, since: NOW - 60 * 60_000 }), false, 'a stream opened an hour ago moved `since`');
  assert.equal(personPodIdle({ ...twoHours, streams: 1 }), false, 'a stream open now');
  assert.equal(personPodIdle({ ...twoHours, busy: personPodBusy({ conversations: null, runs: [] }) }), false, 'conversations unread');
  assert.equal(personPodIdle({ ...twoHours, busy: personPodBusy({ conversations: [], runs: null }) }), false, 'runs unread');
  assert.equal(personPodIdle({ ...twoHours, since: 0 }), false, 'no `since`');
  // Mutation: personPodBusy ignores `runs` - the live-run line fails. Mutation: the idle stop uses decision 6's rule
  // alone (`!personPodHeld(busy)`) - the stream lines fail.
});

test('decision 6: a running pod restarts for a new tree only when no conversation works or asks and no run is live; an open terminal does not hold it', () => {
  const asking = personPodBusy({ conversations: [{ id: 'agent-1', state: 'input', at: ago(10) }], runs: [] });
  const added = (busy, extra = {}) => patches(personPodActions({
    person: B, want: want(['ws-one', 'ws-two']), have: haveRunning(['ws-one']), busy, at: ago(0), ...extra,
  }));

  // Nothing running, a terminal open (the idle stop's business only): restarted at once.
  const [now] = added(quiet, { idle: false });

  assert.deepEqual(now.body.spec.template.spec.volumes.filter((v) => v.name.startsWith('t-')).map((v) => v.name), ['t-ws-one', 't-ws-two']);
  assert.equal(now.body.metadata.annotations[PERSON_POD_ANNOTATIONS.began], 'restart');
  assert.equal(now.body.spec.replicas, undefined, 'a restart is the template, not a scale');
  // Asking holds it, and so does a listing that could not be read.
  assert.deepEqual(added(asking), []);
  assert.deepEqual(added({ known: false, items: [] }), []);
  // Unless the person says now (POST /me/agent/restart).
  assert.equal(added(asking, { restart: true }).length, 1);
  // What holds it is what GET /me/agent says, and what the restart adds.
  assert.deepEqual(personPodRestart({ live: live(['ws-one']), want: want(['ws-one', 'ws-two']), busy: asking }), {
    pending: true, workspaces: ['ws-two'], busy: [{ kind: 'conversation', id: 'agent-1', title: '', state: 'asking', workspace: '' }],
  });
  assert.equal(personPodHeld(quiet), false);
  // Mutation: apply at once (`apply = drift.any`) - the asking line fails. Mutation: hold on `idle` too (counting
  // streams) - the first restart fails.
});

test('a removed tree never restarts a running pod, and is gone from its volumes at the next start (rev 1)', () => {
  const removed = personPodActions({
    person: B, want: want(['ws-one']), have: haveRunning(['ws-one', 'gone']), busy: quiet,
  });

  assert.deepEqual(patches(removed), []);
  assert.deepEqual(personPodRestart({ live: live(['ws-one', 'gone']), want: want(['ws-one']), busy: quiet }), { pending: false, workspaces: [], busy: [] });
  // Stopped, then started: the volumes are the person's trees as they are now.
  const [start] = patches(personPodActions({
    person: B, want: want(['ws-one']), have: { ...haveRunning(['ws-one', 'gone']), deployment: live(['ws-one', 'gone'], { replicas: 0 }) }, start: true, at: ago(0),
  }));

  assert.equal(start.body.spec.replicas, 1);
  assert.deepEqual(personPodTreesOf({ metadata: start.body.metadata }), ['ws-one']);
  assert.ok(!JSON.stringify(start.body.spec.template).includes('/gone'));
  // A pod that failed for a missing volume (a ReplicaSet's stale template) gets its trees at once.
  const [fixed] = patches(personPodActions({
    person: B, want: want(['ws-one']), have: haveRunning(['ws-one', 'gone']), busy: { known: false, items: [] }, state: { state: 'failed', reason: 'missing' },
  }));

  assert.ok(fixed && !JSON.stringify(fixed.body).includes('/gone'));
  // Mutation: restart on removal (`restarts: body || add.length || removed.length`) - the first line fails.
});

test('start and stop act on the Deployment by name, by its replicas, never on a pod list (N=16)', () => {
  const stop = personPodActions({
    person: B, want: want(['ws-one']), have: haveRunning(['ws-one']), busy: quiet, idle: true,
  });

  assert.deepEqual(stop.map((a) => [a.method, a.path, a.body.spec.replicas]), [['PATCH', '/apis/apps/v1/namespaces/dev-u-u-b/deployments/agent', 0]]);
  const start = personPodActions({
    person: B, want: want(['ws-one']), have: { ...haveRunning(['ws-one']), deployment: live(['ws-one'], { replicas: 0 }) }, start: true,
  });

  assert.deepEqual(start.map((a) => [a.method, a.path, a.body.spec.replicas]), [['PATCH', '/apis/apps/v1/namespaces/dev-u-u-b/deployments/agent', 1]]);
  // Busy: never stopped, however long.
  assert.deepEqual(personPodActions({
    person: B, want: want(['ws-one']), have: haveRunning(['ws-one']), busy: personPodBusy({ conversations: [], runs: [{ id: 'r' }] }), idle: true,
  }), []);
  // The wiring sends what it is given, and the person-pod block of server.mjs deletes nothing and acts on no pod.
  const block = server.slice(server.indexOf('// -- A person\'s own agent pod (multi-user phase 3'), server.indexOf('/**\n * Whom the code running now acts for'));

  assert.ok(block.length > 2000);
  assert.doesNotMatch(block, /method: 'DELETE'|\/pods\/\$\{|pods\?labelSelector[^\n]*method/);
  assert.match(block, /await k8s\(action\.path, \{ method: action\.method, body: JSON\.stringify\(action\.body\) \}\)/);
  // Mutation: stop by listing the pods and deleting each - the block's check fails.
});

test('the adopted person is never given a Deployment and never stopped: nothing here reaches dev-agents', () => {
  assert.equal(personPodNamespace(ADOPTED), '');
  assert.equal(personPodObjects({
    person: ADOPTED, nodeRoot: ROOT, treesRoot: TREES, trees: ['ws-one'], seed: SEED,
  }), null);
  for (const extra of [{ start: true }, { restart: true }, { idle: true, busy: quiet }]) {
    assert.deepEqual(personPodActions({
      person: ADOPTED, want: want(['ws-one']), have: haveRunning(['ws-one']), ...extra,
    }), [], JSON.stringify(extra));
  }
  // The loop skips them before reading anything, and the start answers their pod as it is.
  const tick = server.slice(server.indexOf('const personPodTick = singleFlight('), server.indexOf('\n});\n', server.indexOf('const personPodTick = singleFlight(')));

  assert.match(tick, /const namespace = personPodNamespace\(person\);\n\n {4}if \(!namespace\) \{\n {6}continue;\n {4}\}/);
  assert.match(server, /if \(agentPlacesAdopted\(person\)\) \{\n {4}if \(restart\) \{\n {6}throw failure\(409,/);
  // Mutation: personPodNamespace answers `dev-agents` for the adopted person - the first line and the actions fail.
});

test('a new person\'s first start makes what is missing, then the Deployment at 1; nothing is made for someone who never started', () => {
  const first = personPodActions({
    person: B, want: want(['ws-one']), have: { exists: [], deployment: null, seed: null }, start: true, at: '2026-12-11T12:00:00.000Z',
  });

  assert.deepEqual(first.map((a) => `${ a.method } ${ a.body.kind }`), ['POST ServiceAccount', 'POST Role', 'POST RoleBinding', 'POST Secret', 'POST Secret', 'POST ConfigMap', 'POST Service', 'POST NetworkPolicy', 'POST Deployment']);
  assert.deepEqual([first.at(-1).body.spec.replicas, first.at(-1).body.metadata.annotations[PERSON_POD_ANNOTATIONS.since]], [1, '2026-12-11T12:00:00.000Z']);
  assert.deepEqual(first.find((a) => a.body.kind === 'Secret').body.data, {}, 'the login, empty, so the sync patches it');
  assert.deepEqual(personPodActions({ person: B, want: want(['ws-one']), have: { exists: [], deployment: null, seed: null } }), []);
  // The seed's copy follows its source without a restart.
  const moved = personPodActions({
    person: B, want: personPodObjects({
      person: B, nodeRoot: ROOT, treesRoot: TREES, trees: ['ws-one'], seed: { data: { 'person-boot.sh': 'echo new' } },
    }), have: haveRunning(['ws-one']), busy: quiet,
  });

  assert.deepEqual(moved.map((a) => `${ a.method } ${ a.path }`), ['PUT /api/v1/namespaces/dev-u-u-b/configmaps/agent-seed']);
});

test('the state and its reason, from fake pod statuses (rev 1)', () => {
  const dep = live(['ws-one'], { since: ago(30_000) });
  const pod = (status, name = 'agent-7d-x') => ({ metadata: { name }, status });
  const state = (pods, extra = {}) => personPodState({
    deployment: dep, pods, now: NOW, ...extra,
  });
  const waiting = (reason) => pod({ phase: 'Pending', containerStatuses: [{ state: { waiting: { reason, message: 'm' } } }] });
  const unscheduled = (message) => pod({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message }] });

  const ready = { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] };

  assert.deepEqual(state([pod(ready)]), {
    state: 'running', reason: '', message: '', since: ago(30_000),
  });
  // N=44: running before agents-api answers its readiness probe is still starting, so the drawer says so.
  assert.equal(state([pod({ phase: 'Running' })]).state, 'starting');
  assert.equal(state([pod({ phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] })]).state, 'starting');
  // The probe: agents-api's one route without its token, on its port. The adopted pod's template is agent.ts's alone.
  const probe = personPodObjects({ person: B, nodeRoot: ROOT, treesRoot: TREES, trees: [] }).objects.find((o) => o.key === 'deployment').body.spec.template.spec.containers[0].readinessProbe;

  assert.deepEqual(probe, {
    httpGet: { path: '/served', port: 8111 }, periodSeconds: 2, timeoutSeconds: 2, failureThreshold: 3,
  });
  assert.doesNotMatch(read('agent.ts'), /readinessProbe/);
  // Mutation: running on phase Running alone - the `starting` lines fail.
  assert.deepEqual([state([waiting('ImagePullBackOff')]).state, state([waiting('ImagePullBackOff')]).reason], ['failed', 'image']);
  assert.equal(state([waiting('CrashLoopBackOff')]).reason, 'crashed');
  assert.equal(state([waiting('CreateContainerConfigError')]).reason, 'missing');
  assert.deepEqual([state([unscheduled('0/1 nodes are available: 1 Insufficient memory.')]).state, state([unscheduled('0/1 nodes are available: 1 Insufficient memory.')]).reason], ['no-room', '']);
  assert.deepEqual([state([unscheduled('0/1 nodes are available: 1 node(s) had untolerated taint.')]).state, state([unscheduled('0/1 nodes are available: 1 node(s) had untolerated taint.')]).reason], ['failed', 'unschedulable']);
  assert.equal(state([pod({ phase: 'Pending' })], { events: [{ reason: 'FailedMount', involvedObject: { name: 'agent-7d-x' }, message: 'hostPath type check failed: /x is not a directory' }] }).reason, 'missing');
  assert.equal(state([pod({ phase: 'Pending' })], { events: [{ reason: 'FailedMount', involvedObject: { name: 'another' } }] }).state, 'starting', 'another pod\'s event');
  assert.equal(personPodState({ deployment: { ...dep, status: { ...dep.status, conditions: [{ type: 'ReplicaFailure', status: 'True', reason: 'FailedCreate', message: 'violates PodSecurity' }] } }, pods: [], now: NOW }).reason, 'refused');
  assert.equal(personPodState({ deployment: live(['ws-one'], { since: ago(PERSON_POD_TIMEOUT_MS) }), pods: [pod({ phase: 'Pending' })], now: NOW }).reason, 'timeout');
  assert.equal(personPodState({ deployment: live(['ws-one'], { since: ago(PERSON_POD_TIMEOUT_MS) }), pods: [unscheduled('1 Insufficient cpu.')], now: NOW }).state, 'no-room', 'room is a wait, never a timeout');
  assert.equal(personPodState({ deployment: live(['ws-one'], { replicas: 0 }), pods: [], now: NOW }).state, 'stopped');
  // A restart: the old pod still runs while the Deployment has not seen its change, and it says restarting.
  const restarting = live(['ws-one'], { began: 'restart' });

  restarting.status = { observedGeneration: 1, updatedReplicas: 0 };
  assert.equal(personPodState({ deployment: restarting, pods: [pod({ phase: 'Running' })], now: NOW }).state, 'restarting');
  // Mutation: every failure `failed` with no reason - each reason line fails.
});

test('busy: the caller\'s working and asking conversations and live runs, newest first (rev 1)', () => {
  const busy = personPodBusy({
    conversations: [
      { id: 'p-ws-one-1', state: 'working', workspace: 'ws-one', at: ago(3_000), title: 'Plan the release' },
      { id: 'agent-2', state: 'idle', at: ago(1_000) },
      { id: 'agent-3', state: 'input', at: ago(1_000) },
      { id: 'agent-4', state: 'finished', at: ago(500) },
    ],
    runs: [{ id: 'r1', automation: 'nightly-triage', startedAt: ago(2_000), state: 'running' }],
  });

  assert.deepEqual(busy, {
    known: true,
    items: [
      { kind: 'conversation', id: 'agent-3', title: '', state: 'asking', workspace: '' },
      { kind: 'run', id: 'r1', title: 'nightly-triage', state: 'live', workspace: '' },
      { kind: 'conversation', id: 'p-ws-one-1', title: 'Plan the release', state: 'working', workspace: 'ws-one' },
    ],
  });
  // Whose: the person's own pod's listing and their own runs, under their own scope.
  const busyOf = server.slice(server.indexOf('async function personPodBusyOf(person) {'), server.indexOf('\n}\n', server.indexOf('async function personPodBusyOf(person) {')));

  assert.match(busyOf, /personPodConversations\(person\)/);
  assert.match(busyOf, /people\.run\(person, async\(\) => autoRunNames\(\)\.flatMap\(\(name\) => autoRuns\(name\)\.filter\(\(r\) => LIVE_RUN_STATES\.has\(r\.state\)\)\)\)/);
  // Mutation: read the runs outside `people.run(person, ...)` (everyone's) - the second match fails.
});

test('a conversation asked for in an unmounted workspace waits with its first message, is kept, and starts once after the pod is up (rev 1)', () => {
  const mounted = live(['ws-one']);

  assert.equal(personPodWaits(mounted, 'ws-two'), true);
  assert.equal(personPodWaits(mounted, 'ws-one'), false);
  let list = personPodWaitingAdd([], {
    id: 'p-ws-two-1', workspace: 'ws-two', message: 'first', at: ago(0),
  });

  list = personPodWaitingAdd(list, { id: 'p-ws-two-1', workspace: 'ws-two', message: 'second' });
  assert.deepEqual(list.map((w) => w.message), ['first'], 'it keeps its first message');
  // Kept in the person's namespace, so a dev-api restart reads it back.
  const kept = personPodWaitingBody('dev-u-u-b', list, '41');

  assert.deepEqual([kept.metadata.namespace, kept.metadata.name, kept.metadata.resourceVersion], ['dev-u-u-b', 'agent-waiting', '41']);
  assert.deepEqual(personPodWaitingParse(JSON.parse(JSON.stringify(kept))), list);
  assert.deepEqual(personPodWaitingParse({ data: { 'waiting.json': 'not json' } }), []);
  // Not before the pod mounts it and runs; then once.
  const after = live(['ws-one', 'ws-two']);

  assert.deepEqual(personPodWaitingDue(list, { live: mounted, state: { state: 'running' } }), []);
  assert.deepEqual(personPodWaitingDue(list, { live: after, state: { state: 'restarting' } }), []);
  assert.deepEqual(personPodWaitingDue(list, { live: after, state: { state: 'running' } }).map((w) => w.id), ['p-ws-two-1']);
  // Its start, or its tab closing, drops it.
  assert.deepEqual(personPodWaitingDrop(list, 'p-ws-two-1'), []);
  assert.match(server, /if \(await personPodConversationStart\(person, entry\)\.catch\(\(\) => false\)\) \{\n {6}await personPodWaitingClosed\(person, entry\.id\);/);
  // Mutation: due whatever the state - the restarting line fails.
});

test('POST /me/agent/restart acts on the caller\'s own pod only, and is a 409 for the adopted person', async() => {
  assert.match(server, /\['POST', \/\^\\\/me\\\/agent\\\/restart\$\/, async\(m, url, body, req\) => personAgentStart\(req, \{ restart: true \}\), 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/me\\\/agent\\\/start\$\/, async\(m, url, body, req\) => personAgentStart\(req\), 'p:me'\],/);
  const code = server.slice(server.indexOf('async function personAgentStart('), server.indexOf('\n}\n', server.indexOf('async function personAgentStart(')) + 2);
  const applied = [];
  const make = (person) => new Function('personHere', 'agentPlacesAdopted', 'failure', 'personPodApply', 'personAgentAnswer', // eslint-disable-line no-new-func
    `${ code }\nreturn personAgentStart;`)(
    async() => person, (p) => p.agentPod === 'dev-agents/agent', (status, message) => Object.assign(new Error(message), { status }),
    async(p, how) => applied.push([p.owner, how]), async() => ({ pod: 'answer' }),
  );

  assert.deepEqual(await make(B)({ body: { person: ADOPTED } }, { restart: true }), { pod: 'answer' });
  assert.deepEqual(applied, [['local---u-b', { start: false, restart: true }]], 'the caller\'s own, whatever the request says');
  await assert.rejects(make(ADOPTED)({}, { restart: true }), (e) => e.status === 409 && /never restarted/.test(e.message));
  assert.deepEqual(await make(ADOPTED)({}), { pod: 'answer' }, 'their start answers their pod as it is');
  assert.equal(applied.length, 1);
  // Mutation: take the person from the request's body - the applied line fails.
});

test('agents-api\'s policy per person\'s namespace: dev-api alone on 8111, and the adopted pod\'s unchanged', () => {
  const adopted = networkPoliciesAgentsApi();
  const wanted = networkPoliciesWanted({ personNamespaces: ['dev-u-u-b', 'dev-agents', 'dev-u-u-b', ''] });
  const own = wanted.find((p) => p.metadata.namespace === 'dev-u-u-b');

  assert.equal(wanted.filter((p) => p.metadata.labels['dev.rancher.io/network-policy'] === 'agents-api').length, 2);
  assert.deepEqual(own.spec.ingress, [{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'dev-system' } }, podSelector: { matchLabels: { app: 'dev-api' } } }], ports: [{ protocol: 'TCP', port: 8111 }] }]);
  assert.equal(networkPoliciesAdmits(own, { namespace: 'dev-system', labels: { app: 'github-browser' } }), false, 'not the browser');
  assert.equal(adopted.metadata.namespace, 'dev-agents');
  assert.equal(adopted.spec.ingress.length, 2, 'the browser keeps the adopted pod\'s other ports');
  assert.deepEqual(networkPoliciesProbe(own), {
    via: 'direct', namespace: 'dev-u-u-b', service: 'agents-api', port: 8111, path: '/',
  });
  assert.equal(networkPoliciesProbe(adopted).namespace, 'dev-agents');
  assert.deepEqual(want().objects.find((o) => o.key === 'policy').body, networkPoliciesAgentsApi('dev-u-u-b'));
  // The wiring writes one for every active record's namespace, Finish applied or not, and stops on an unread list.
  assert.match(server, /personNamespaces:\s+await networkPolicyPersonNamespaces\(\),/);
});

test('the exec Role and binding a person\'s pod gets in a workspace\'s namespace it runs commands in (dev-api-agent-commands.test.mjs)', () => {
  assert.deepEqual(personPodExecRole('dev-ws-one').rules, [
    { apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] },
    { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list'] },
    { apiGroups: [''], resources: ['pods/exec'], verbs: ['create'] },
  ]);
  const binding = personPodExecBinding('dev-ws-one', 'u-b');

  assert.deepEqual([binding.metadata.name, binding.subjects], ['dev-agent-exec-u-b', [{ kind: 'ServiceAccount', name: 'agent', namespace: 'dev-u-u-b' }]]);
  assert.equal(personPodExecBinding('dev-ws-one', 'Not An Id'), null);
});

/**
 * Everything the adopted Deployment's pod template is made of: agent.ts's deploymentSpec, the constants it names, and
 * the two seed files agentBootVersion hashes. Its hash at phase 2's R2 (9e48c0c7cf), recorded when phase 3 began.
 */
const ADOPTED_TEMPLATE_AT_R2 = 'b9527d006c61c77f9f94d805c80aaf799947a0e364e12e840af8d5c5573668bf';

test('the person\'s existing pod never restarts in phase 3: its template\'s sources are byte-identical to phase 2 R2\'s', () => {
  const agent = read('agent.ts');
  const from = agent.indexOf('function deploymentSpec(');
  const lines = (src, re) => src.split('\n').filter((l) => re.test(l)).join('\n');
  const text = [
    agent.slice(from, agent.indexOf('\n}\n', from) + 3),
    lines(agent, /^const (AGENT_WORKSPACE|AGENT_EXT_MOUNT|WORKSPACES_HOST_ROOT|WORKSPACES_MOUNT) =/),
    lines(read('pod.ts'), /^export const AGENT_(NS|ACCOUNT|IMAGE|OBJECT|CONTAINER) =/),
    lines(read('node-folders.mjs'), /^export (const|let) NODE_(ROOT_FIRST|ROOT_NEUTRAL|WORKSPACES|ROOT|AGENT) =/),
    read('seed/agent/boot.sh'), read('seed/tmux.conf'),
  ].join('\n--\n');

  assert.ok(from > 0);
  assert.equal(crypto.createHash('sha256').update(text).digest('hex'), ADOPTED_TEMPLATE_AT_R2);
  // Mutation: touch tmux.conf - fails.
});
