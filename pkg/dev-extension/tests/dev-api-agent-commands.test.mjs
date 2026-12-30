// The agent of anybody with their own agent pod runs a command in a workspace by `kubectl exec`, as that pod's account, and
// was refused every one: only collaborators were let into a workspace's namespace, never its owner (V78).
//
// project-members.mjs's projectMembersExecPlace as server.mjs calls it (members-rig.mjs), as dev-api with dev-api's own
// rights, over an apiserver that then lets the agents do what the Roles made there say (rbac-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collabExecDeploymentName } from '../dev-api/collab-exec.mjs';
import { WORKBENCH_COMMANDS_REFUSAL } from '../ui-aggregator-install.mjs';
import { askCommands } from './admission-cel.mjs';
import {
  INSTANCES, membersParts, owned, person, toolOf
} from './members-rig.mjs';
import {
  cluster, devApiRules, EDIT, RBAC
} from './rbac-rig.mjs';

const RANCHER = '/apis/management.cattle.io/v3';
const PROJECTS = `${ RANCHER }/namespaces/local/projects`;
const BINDINGS = `${ RANCHER }/projectroletemplatebindings`;
const A = 'local---u-a';
const B = 'local---u-b';
const ORIGINAL = person('u-first', { agentPod: 'dev-agents/agent' });
const spaceOf = (name, more = {}) => ({ metadata: { name: `dev-${ name }`, labels: { 'dev.rancher.io/workspace': name }, ...more } });

/** What kubectl asks the apiserver for each command a wrapper runs on a Deployment, which it finds a pod of. */
const DEPLOYMENT = { group: 'apps', resource: 'deployments', verb: 'get' };
const ASKS = {
  get:  [DEPLOYMENT],
  exec: [DEPLOYMENT, { group: '', resource: 'pods', verb: 'list' }, { group: '', resource: 'pods', verb: 'get' }, { group: '', resource: 'pods/exec', verb: 'create' }],
};

/** dev-api with `instances` in `spaces`, for `records`; `share(owner, who)` gives somebody a role in an owner's project. */
function workbench({ instances = [], spaces = [], records = [] }) {
  const rbac = cluster([...devApiRules(), ...EDIT]);
  const shares = new Map();
  const c = {
    instances, records, rbac, spaces: new Map(spaces.map((ns) => [ns.metadata.name, ns])), isAdmin: async() => true, refuse: () => false, unread: () => false, log: [],
    said:  (line) => c.log.push(line),
    share: (owner, who, role = 'workbench-collaborator') => shares.set(owner, [...shares.get(owner) || [], ...(who ? [{ metadata: { name: who }, userName: who, roleTemplateName: role }] : [])]),
    unshare: (owner) => shares.set(owner, []),
  };

  c.k8s = async(at, init = {}) => {
    const method = init.method || 'GET';

    if (c.unread(at)) {
      throw Object.assign(new Error('timed out'), { status: 504 });
    }
    if (at.startsWith(INSTANCES)) {
      return { items: c.instances };
    }
    if (at.startsWith(PROJECTS)) {
      return { items: [...shares.keys()].map((user) => ({ metadata: { name: `p-${ user }`, labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': user } }, status: { backingNamespace: `local-p-${ user }` } })) };
    }
    if (at.startsWith(BINDINGS)) {
      return { items: [...shares].flatMap(([user, all]) => all.map((b) => ({ ...b, metadata: { ...b.metadata, namespace: `local-p-${ user }` }, projectName: `local:p-${ user }` }))) };
    }
    if (at.startsWith('/api/v1/namespaces/')) {
      const { metadata } = c.spaces.get(at.split('/').pop());

      metadata.annotations = { ...metadata.annotations, ...JSON.parse(init.body || '{}').metadata?.annotations };

      return { metadata };
    }
    if (method !== 'GET') {
      const [, ns, name = JSON.parse(init.body || '{}').metadata?.name] = /\/namespaces\/([^/]+)\/[^/]+(?:\/(.+))?$/.exec(at);

      if (c.refuse(ns, name)) {
        throw Object.assign(new Error('admission webhook denied the request'), { status: 403 });
      }
      c.log.push([method, ns, name]);
    }

    return rbac.k8s(at, init);
  };
  /** Which of the namespaces the agent of `user` can run a command in. */
  c.runs = (user) => [...c.spaces.keys()].filter((ns) => ASKS.exec.every((ask) => rbac.can({ from: `dev-u-${ user }` }, ns, ask)));
  /** What was written since this was last asked, and what was said. */
  c.took = () => {
    const log = c.log.splice(0);

    return { log, writes: log.filter(Array.isArray), said: log.filter((l) => !Array.isArray(l)) };
  };

  return Object.assign(c, membersParts(c, { projectMembersPlace: async() => {} }));
}

/** A and B with their own agent, and the first person with the original one; a workspace each, A's with two tools. */
const three = () => workbench({
  records:   [ORIGINAL, person('u-a'), person('u-b')],
  instances: [owned('lte-first', ORIGINAL.owner), owned('lte-a', A), owned('lte-b', B)],
  spaces:    [spaceOf('lte-first'), toolOf('lte-first', 'e2e'), spaceOf('lte-a'), toolOf('lte-a', 'e2e'), toolOf('lte-a', 'dev-server'), spaceOf('lte-b')],
});

test('the update alone lets each owner\'s agent run commands in their workspaces and end-to-end runners, says how many first, and writes nothing twice', async() => {
  const c = three();

  assert.deepEqual([c.runs('u-a'), c.runs('u-b')], [[], []]);
  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-a'), c.runs('u-b')], [['dev-lte-a', 'dev-lte-a-e2e'], ['dev-lte-b']], 'no more than those: a dev server is run in by nobody');
  const { log, writes } = c.took();

  assert.equal(log[0], '6 change(s) to whose agents may run commands, in 3 namespace(s): 0 to take away');
  assert.equal(writes.length, 6, 'a Role and a binding in each, and none for the first person, whose pod needs none');
  assert.ok(!writes.some(([, ns]) => ns.includes('first')));
  assert.deepEqual(c.rbac.refused, [], 'with the rights dev-api has');
  // The apiserver answers a Role's fields in its own order, which is no difference.
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
});

test('a new workspace and an end-to-end runner are let into as they are made, without waiting for the minute', async() => {
  const c = three();

  await c.projectMembersPlaceNew('lte-b', 'dev-lte-b');
  assert.deepEqual([c.runs('u-a'), c.runs('u-b')], [[], ['dev-lte-b']]);
  await c.projectMembersPlaceNew('lte-a', 'dev-lte-a-e2e');
  assert.deepEqual(c.runs('u-a'), ['dev-lte-a-e2e']);
  c.took();
  await c.projectMembersPlaceNew('lte-first', 'dev-lte-first');
  await c.projectMembersPlaceNew('lte-a', 'dev-lte-a-dev-server');
  assert.deepEqual(c.took().log, []);
});

test('it goes with the workspace to whom it is handed, and with the owner\'s access; a collaborator\'s stays', async() => {
  const c = three();

  c.share('u-a', 'u-c');
  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-a'), c.runs('u-c')], [['dev-lte-a', 'dev-lte-a-e2e'], ['dev-lte-a']]);
  c.took();
  // A's goes to B, who shares with nobody.
  c.instances = [owned('lte-first', ORIGINAL.owner), owned('lte-a', B), owned('lte-b', B)];
  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-a'), c.runs('u-c'), c.runs('u-b')], [[], [], ['dev-lte-a', 'dev-lte-a-e2e', 'dev-lte-b']]);
  const { log, writes } = c.took();

  assert.match(log[0], /^6 change\(s\) .*: 3 to take away$/);
  assert.deepEqual(writes.map(([method]) => method), ['DELETE', 'DELETE', 'DELETE', 'POST', 'POST'], 'whoever is to go goes first');
  // B's to the first person, whose agent needs nothing.
  c.instances = [owned('lte-a', B), owned('lte-b', ORIGINAL.owner)];
  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-b'), c.took().writes], [['dev-lte-a', 'dev-lte-a-e2e'], [['DELETE', 'dev-lte-b', 'dev-agent-exec-u-b']]]);
  // B's access is removed: the record says so, and is not among those of today's people.
  c.share('u-b', 'u-c');
  for (const left of [[person('u-b', { state: 'removed' })], []]) {
    c.records = [ORIGINAL, person('u-b')];
    await c.projectMembersSyncRun();
    assert.deepEqual([c.runs('u-b'), c.runs('u-c')], [['dev-lte-a', 'dev-lte-a-e2e'], ['dev-lte-a']]);
    c.records = [ORIGINAL, ...left];
    await c.projectMembersSyncRun();
    assert.deepEqual(c.runs('u-b'), []);
    assert.ok(!left.length || !c.runs('u-c').length, 'nor does anybody they shared with, as with what else a collaborator may do');
  }
});

test('a viewer\'s agent runs nothing, a collaborator\'s nothing once they are one no more, and the owner\'s goes on', async() => {
  const c = three();

  c.share('u-a', 'u-c', 'workbench-viewer');
  c.share('u-a', 'u-d');
  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-c'), c.runs('u-d')], [[], ['dev-lte-a']]);
  c.took();
  c.unshare('u-a');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().writes, [['DELETE', 'dev-lte-a', 'dev-agent-exec-u-d']]);
  assert.deepEqual(c.runs('u-a'), ['dev-lte-a', 'dev-lte-a-e2e']);
});

/** Whether the apiserver lets `username` run a command in the pod of Deployment `name` in workspace `ws`, whatever their role: '' or why not. It cuts a pod's name before its last five letters at 58. */
const refused = (c, ws, username, name, may = false) => askCommands({
  object: {}, namespace: c.spaces.get(`dev-${ ws }`), may, request: { name: `${ `${ name }-7d9f4c5b8d-`.slice(0, 58) }x2xzq`, namespace: `dev-${ ws }`, userInfo: { username, groups: ['system:authenticated'] } },
}).message;
const agentOf = (user) => `system:serviceaccount:dev-u-${ user }:agent`;

test('a collaborator runs commands in their own pod alone, which goes with their role: one still running in another would outlive it (V98)', async() => {
  const c = three();
  const pods = (ws = 'lte-a') => [`dev-${ ws }`, collabExecDeploymentName(ws, 'u-c'), collabExecDeploymentName(ws, 'u-d')];
  const may = (ws, username, admin) => pods(ws).map((name) => !refused(c, ws, username, name, admin));

  c.share('u-a', 'u-c');
  c.share('u-a', 'u-d');
  assert.deepEqual(may('lte-a', 'u-c'), [true, true, true], 'until it is said whose is whose, their role decides alone, as before this rule');
  await c.projectMembersSyncRun();
  for (const [user, where] of [['u-a', [true, true, true]], ['u-c', [false, true, false]], ['u-d', [false, false, true]], ['u-e', [false, false, false]]]) {
    assert.deepEqual([may('lte-a', user), may('lte-a', agentOf(user))], [where, where], `${ user }, and their agent`);
  }
  assert.equal(refused(c, 'lte-a', 'u-c', 'dev-lte-a'), WORKBENCH_COMMANDS_REFUSAL);
  assert.deepEqual([may('lte-a', 'u-admin', true), may('lte-a', 'system:serviceaccount:dev-system:dev-api')], [[true, true, true], [true, true, true]]);
  assert.deepEqual(may('lte-a', 'system:serviceaccount:dev-u-u-c:default'), [false, false, false], 'no other account of theirs');
  assert.deepEqual(c.spaces.get('dev-lte-b').metadata.annotations, undefined, 'one that is not shared says nothing');

  // One of them goes, then the owner gives it to somebody who shares with nobody.
  c.unshare('u-a');
  c.share('u-a', 'u-d');
  await c.projectMembersSyncRun();
  assert.deepEqual([may('lte-a', 'u-c'), may('lte-a', 'u-d')], [[false, false, false], [false, false, true]]);
  c.instances = [owned('lte-a', B)];
  await c.projectMembersSyncRun();
  assert.deepEqual([may('lte-a', 'u-b'), may('lte-a', 'u-a'), may('lte-a', 'u-d')], [[true, true, true], [false, false, false], [false, false, false]]);
});

test('a workspace\'s name confuses nobody\'s pod with another\'s, and a list that could not be read takes nobody out (V98)', async() => {
  const long = `lte-${ 'x'.repeat(36) }`; // 40, the longest that dev-api takes.
  const like = collabExecDeploymentName('lte-a', 'u-c');
  const c = workbench({ records: [person('u-a')], instances: [long, like].map((n) => owned(n, A)), spaces: [long, like].map((n) => spaceOf(n)) });

  c.share('u-a', 'u-c');
  await c.projectMembersSyncRun();
  for (const ws of [long, like]) {
    assert.deepEqual([refused(c, ws, 'u-c', `dev-${ ws }`), refused(c, ws, 'u-c', collabExecDeploymentName(ws, 'u-c'))], [WORKBENCH_COMMANDS_REFUSAL, ''], ws);
  }
  c.projectMembersState.current = null;
  c.unread = (at) => at.startsWith(PROJECTS);
  await c.projectMembersSyncRun();
  assert.equal(refused(c, long, 'u-c', collabExecDeploymentName(long, 'u-c')), '');
});

test('nobody is taken out while who has access can\'t be read', async() => {
  const c = three();

  c.share('u-a', 'u-c');
  await c.projectMembersSyncRun();
  const { objects } = c.rbac;
  const before = [...objects.keys()];

  c.took();
  // dev-api has just started, so nothing was read before what fails now.
  for (const unread of [PROJECTS, BINDINGS]) {
    c.projectMembersState.current = null;
    c.unread = (at) => at.startsWith(unread);
    await c.projectMembersSyncRun();
    assert.deepEqual([[...objects.keys()], c.took().writes], [before, []], unread);
  }
  c.unread = () => false;
  for (const records of [null, []]) {
    c.records = records;
    await c.projectMembersSyncRun();
    assert.deepEqual([[...objects.keys()], c.took().writes], [before, []], JSON.stringify(records));
  }
  // Who was let in can't be read: said, and nothing is written over it.
  c.records = [person('u-a')];
  c.unread = (at) => at.startsWith(`${ RBAC }/rolebindings`);
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, ['whose agents may run commands could not be read: timed out']);
});

test('the first refusal ends a look, the next comes to that namespace last, and one Role that can\'t be read holds up no other', async() => {
  const c = workbench({
    records: [person('u-a')], instances: ['lte-1', 'lte-2', 'lte-3'].map((n) => owned(n, A)), spaces: ['lte-1', 'lte-2', 'lte-3'].map((n) => spaceOf(n)),
  });

  c.refuse = (ns) => ns === 'dev-lte-2';
  await c.projectMembersSyncRun();
  assert.deepEqual(c.runs('u-a'), ['dev-lte-1'], 'lte-3 is not tried after it');
  assert.equal(c.took().said.at(-1), 'dev-lte-2: dev-agent-exec could not be made, and the rest waits for the next look: admission webhook denied the request');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.runs('u-a'), ['dev-lte-1', 'dev-lte-3']);
  c.refuse = () => false;
  c.unread = (at) => at.includes('/dev-lte-1/roles');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.runs('u-a'), ['dev-lte-1', 'dev-lte-2', 'dev-lte-3']);
  assert.ok(c.took().said.includes('dev-lte-1\'s Role dev-agent-exec could not be read: timed out'));
});

test('one made by hand becomes Workbench\'s, so it goes as any other; a wrong one, and a Role somebody changed, are put right', async() => {
  const c = three();
  const binding = `${ RBAC }/namespaces/dev-lte-a/rolebindings/dev-agent-exec-u-a`;
  const role = `${ RBAC }/namespaces/dev-lte-a/roles/dev-agent-exec`;
  const { objects } = c.rbac;

  await c.projectMembersSyncRun();
  const right = objects.get(binding);

  // By hand: the right one, without the label Workbench finds its own by.
  objects.set(binding, { ...right, metadata: { ...right.metadata, labels: {} } });
  await c.projectMembersSyncRun();
  assert.deepEqual(objects.get(binding).metadata.labels, right.metadata.labels);
  for (const wrong of [
    { subjects: [{ ...right.subjects[0], namespace: 'dev-u-u-b' }] }, { subjects: [...right.subjects, { ...right.subjects[0], namespace: 'dev-u-u-b' }] }, { roleRef: { ...right.roleRef, name: 'edit' } },
    { roleRef: { ...right.roleRef, kind: 'ClusterRole' } },
  ]) {
    objects.set(binding, { ...right, ...wrong });
    await c.projectMembersSyncRun();
    assert.deepEqual([objects.get(binding).subjects, objects.get(binding).roleRef], [right.subjects, right.roleRef], JSON.stringify(wrong));
  }
  for (const rules of [[], [...objects.get(role).rules, { apiGroups: [''], resources: ['secrets'], verbs: ['get'] }]]) {
    objects.set(role, { ...objects.get(role), rules });
    c.took();
    await c.projectMembersSyncRun();
    assert.deepEqual(c.took().writes, [['PUT', 'dev-lte-a', 'dev-agent-exec']]);
    assert.deepEqual(c.runs('u-a'), ['dev-lte-a', 'dev-lte-a-e2e']);
  }
  // Gone already when it is to go, and made by another look in the same moment.
  c.instances = c.instances.map((i) => (i.metadata.name === 'lte-a' ? owned('lte-a', ORIGINAL.owner) : i));
  const { k8s } = c;

  c.k8s = async(at, init) => {
    if (init?.method === 'DELETE') {
      objects.delete(at);
    }

    return k8s(at, init);
  };
  await c.projectMembersSyncRun();
  assert.ok(c.took().said.every((line) => !/could not/.test(line)));
  assert.deepEqual(c.runs('u-a'), []);
  c.k8s = k8s;
  c.instances = [owned('lte-a', A)];
  await Promise.all([c.projectMembersPlaceNew('lte-a', 'dev-lte-a'), c.projectMembersPlaceNew('lte-a', 'dev-lte-a')]);
  assert.deepEqual([c.runs('u-a'), c.took().writes.filter(([method]) => method === 'DELETE')], [['dev-lte-a'], []]);
});

test('a namespace that is not the owner\'s workspace or its runner is left alone, whatever it is called', async() => {
  const c = workbench({
    records:   [person('u-a'), person('u-b')],
    instances: [
      owned('lte-a', A), owned('lte-a-e2e', B), owned('lte-going', A, { deletionTimestamp: 'now' }), owned('lte-ending', A), { ...owned('lte-shown', A), spec: { app: 'dashboard-preview', namespace: 'dev-lte-shown' } },
      { ...owned('lte-away', A), spec: { app: 'lte-workspace', namespace: 'dev-lte-away' }, metadata: { name: 'lte-away', labels: { ...owned('lte-away', A).metadata.labels, 'dev.rancher.io/cluster': 'c-other' } } },
    ],
    spaces: [
      spaceOf('lte-a-e2e'), spaceOf('lte-going'), spaceOf('lte-ending', { deletionTimestamp: 'now' }), spaceOf('lte-shown'), spaceOf('lte-away'), spaceOf('lte-unknown'), toolOf('lte-a', 'constructor'),
      { metadata: { name: 'kube-system', labels: { 'dev.rancher.io/workspace': 'lte-a' } } }, { metadata: { name: 'dev-u-u-b', labels: { 'dev.rancher.io/tool': 'e2e', 'dev.rancher.io/tool-of': 'lte-a' } } },
    ],
  });

  await c.projectMembersSyncRun();
  assert.deepEqual([c.runs('u-a'), c.runs('u-b')], [[], ['dev-lte-a-e2e']], 'B\'s workspace, though it is named as A\'s runner would be');
});

/* eslint-disable no-template-curly-in-string */
/** The wrappers' own kubectl lines, as the skills repository's seed/layout.mjs writes them (2026-12-28). */
const SEED = {
  'dev-shell': ['NS=dev-lte-a', 'KUBECONFIG=/seed/pod-kubeconfig', 'exec kubectl $KARGS exec -i -n "$NS" "deploy/${DEV_EXEC_POD:-$NS}" -c workspace -- \\', '  /bin/sh -c "$1"'],
  'e2e-shell': ['NS=dev-lte-a-e2e', 'KUBECONFIG=/seed/pod-kubeconfig', 'command -v kubectl >/dev/null 2>&1 || { echo "from the agent pod" >&2; exit 2; }', 'kubectl $KARGS get -n "$NS" "deploy/$NS" >/dev/null 2>&1 || { echo "not attached" >&2; exit 1; }', 'exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c e2e -- \\', '  /bin/sh -c "$1"'],
};
/* eslint-enable no-template-curly-in-string */

/** Each kubectl call of a wrapper that runs it as the agent pod's own account, `{ ns, command, target }`. */
function wrapperCalls(text) {
  const code = text.replace(/^\s*#.*$/gm, '');
  const ns = /^NS="?([^"\n]+)"?$/m.exec(code)?.[1];

  return code.includes('/seed/pod-kubeconfig') ? [...code.matchAll(/(?:^|[;&|({]|\bexec|\bthen|\bdo)\s*kubectl\s+(.*)$/gm)].map(([, args]) => ({
    ns, command: args.split(/\s+/).find((word) => /^\w/.test(word)), target: /"(\w+)\/\$(?:NS|\{\w+:-\$NS\})"/.exec(args)?.[1], in: /-n "\$NS"/.test(args),
  })) : [];
}

test('whatever the wrappers in a workspace\'s bin/ ask of kubectl, its owner\'s agent may do', async() => {
  // The seed is another repository's. As laid out in the workspace this runs in, when it runs in one, it is today's.
  const bin = path.join('/', ...fileURLToPath(import.meta.url).split('/').slice(1, 3), 'bin');
  const laid = !fs.existsSync(path.join(bin, 'dev-shell')) ? [] : fs.readdirSync(bin).map((name) => path.join(bin, name))
    .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()).map((file) => [file, fs.readFileSync(file, 'latin1')]);
  const wrappers = [...Object.entries(SEED).map(([name, lines]) => [name, lines.join('\n')]), ...laid].map(([name, text]) => [name, wrapperCalls(text)]).filter(([, calls]) => calls.length);

  assert.deepEqual(wrappers.slice(0, 2).map(([name, calls]) => [name, calls.map((call) => call.command)]), [['dev-shell', ['exec']], ['e2e-shell', ['get', 'exec']]]);
  assert.ok(!laid.length || ['dev-shell', 'e2e-shell'].every((name) => wrappers.some(([at]) => at === `${ bin }/${ name }`)), 'both are found as they are laid out');
  for (const [name, calls] of wrappers) {
    for (const {
      ns, command, target, in: there
    } of calls) {
      assert.ok(ASKS[command] && target === 'deploy' && there, `${ name } runs kubectl ${ command } on ${ target }: say here what that asks the apiserver, and whether personPodExecRole allows it`);
      const workspace = ns.replace(/^dev-|-e2e$/g, '');
      const c = workbench({ records: [person('u-a')], instances: [owned(workspace, A)], spaces: [ns.endsWith('-e2e') ? toolOf(workspace, 'e2e') : spaceOf(workspace)] });

      assert.equal(c.spaces.has(ns), true, `${ name } goes into ${ ns }`);
      for (const ask of ASKS[command]) {
        assert.equal(c.rbac.can({ from: 'dev-u-u-a' }, ns, ask), false);
      }
      await c.projectMembersSyncRun();
      for (const ask of ASKS[command]) {
        assert.equal(c.rbac.can({ from: 'dev-u-u-a' }, ns, ask), true, `${ name }: ${ ask.verb } ${ ask.resource } in ${ ns }`);
      }
    }
  }
});
