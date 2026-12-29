// Machines B2, from A1's run on the test Rancher: a person's pod keeps its machines' keys and passwords in its own
// Secret `machine-credentials` (seed/agent/machine-ssh.mjs), beside the disk copy. Its Role grants `get` and `patch` on
// that one name, and dev-api makes it empty up front, as it does the login; a pod an older dev-api made gets both from
// the minute's loop, with no restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  personPodObjects, personPodActions, personPodDeployment, personPodNamespace, PERSON_POD_MACHINES_SECRET, PERSON_POD_ANNOTATIONS,
} from '../dev-api/person-pod.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const ROOT = '/var/lib/rancher/dev-extension';
const TREES = '/var/lib/rancher/dev-workspaces';
const C = {
  owner: 'local---u-c', userId: 'u-c', agentPod: '', state: 'active', names: ['local---u-c'],
};
const SEED = { data: { 'person-boot.sh': 'echo boot' } };
const NS = 'dev-u-u-c';
const ROLE_PATH = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ NS }/roles/agent`;
const SECRETS = `/api/v1/namespaces/${ NS }/secrets`;

const want = () => personPodObjects({
  person: C, nodeRoot: ROOT, treesRoot: TREES, trees: ['ws-one'], seed: SEED,
});
const body = (w, key) => w.objects.find((o) => o.key === key).body;

/** The Role an older dev-api made: the same, without the machines' Secret. */
function oldRole(w, resourceVersion = '41') {
  const role = structuredClone(body(w, 'role'));

  role.metadata.resourceVersion = resourceVersion;
  role.rules = role.rules.map((r) => ({ ...r, resourceNames: r.resourceNames.filter((n) => n !== PERSON_POD_MACHINES_SECRET) }));

  return role;
}

/** The running Deployment, as the apiserver holds the one `w` makes. */
function running() {
  const deployment = personPodDeployment({
    userId: 'u-c', nodeRoot: ROOT, treesRoot: TREES, trees: ['ws-one'], replicas: 1,
  });

  deployment.metadata.annotations = { ...deployment.metadata.annotations, [PERSON_POD_ANNOTATIONS.since]: '2026-12-20T11:00:00Z', [PERSON_POD_ANNOTATIONS.began]: 'start' };

  return deployment;
}

test('the pod\'s Role grants get and patch on machine-credentials by name and nothing more; the Secret is made empty before the pod', () => {
  const w = want();
  const role = body(w, 'role');

  assert.deepEqual(role.rules.filter((r) => r.resourceNames.includes(PERSON_POD_MACHINES_SECRET)).map((r) => [r.resources, r.verbs]), [[['secrets'], ['get', 'patch']]]);
  assert.ok(role.rules.every((r) => !r.verbs.includes('create') && r.resourceNames.length), 'by name, and no create, which a name cannot narrow');
  const secret = body(w, 'machines');

  assert.deepEqual([secret.kind, secret.type, secret.metadata.namespace, secret.metadata.name, secret.data], ['Secret', 'Opaque', NS, 'machine-credentials', {}]);
  assert.ok(w.objects.findIndex((o) => o.key === 'machines') < w.objects.findIndex((o) => o.key === 'deployment'), 'there before the pod starts');
  const made = personPodActions({
    person: C, want: w, have: { exists: [], deployment: null, seed: null }, start: true,
  });

  assert.deepEqual(made.filter((a) => a.path === SECRETS).map((a) => [a.method, a.body.metadata.name]), [['POST', 'claude-login'], ['POST', 'machine-credentials']]);

  // The name agents-api reads, patches and makes: one, and this one.
  const ssh = read('seed/agent/machine-ssh.mjs');
  const named = [...ssh.matchAll(/'secret', '([a-z0-9-]+)'/g), ...ssh.matchAll(/kind: 'Secret', metadata: \{ name: '([a-z0-9-]+)' \}/g)].map((m) => m[1]);

  assert.ok(named.length >= 3, 'its get, patch and create');
  assert.deepEqual([...new Set(named)], [PERSON_POD_MACHINES_SECRET]);
});

test('a pod an older dev-api made gets the Secret and its Role put right, with no restart; a Role already right, or not read, is left', () => {
  const w = want();
  const before = ['account', 'role', 'binding', 'login', 'seed', 'service', 'policy'];
  const have = {
    exists: before, deployment: running(), seed: body(w, 'seed'), role: oldRole(w),
  };
  const actions = personPodActions({ person: C, want: w, have });

  assert.deepEqual(actions.map((a) => [a.method, a.path, a.why]), [
    ['POST', SECRETS, 'make Secret machine-credentials'],
    ['PUT', ROLE_PATH, 'put its Role right'],
  ]);
  assert.deepEqual(actions[1].body.rules, body(w, 'role').rules, 'the rules it should have');
  assert.equal(actions[1].body.metadata.resourceVersion, '41', 'over the Role it read, and no other');

  // As the apiserver serves a right one: each rule's fields in its own order. Nothing to send.
  const served = { ...oldRole(w), rules: body(w, 'role').rules.map((r) => ({ verbs: r.verbs, apiGroups: r.apiGroups, resources: r.resources, resourceNames: r.resourceNames })) };
  const all = [...before, 'machines'];

  assert.deepEqual(personPodActions({ person: C, want: w, have: { ...have, exists: all, role: served } }), []);
  assert.deepEqual(personPodActions({ person: C, want: w, have: { ...have, exists: all, role: null } }), [], 'not read: nothing guessed');
  const grown = { ...served, rules: [...served.rules, { apiGroups: [''], resources: ['secrets'], verbs: ['list'] }] };

  assert.equal(personPodActions({ person: C, want: w, have: { ...have, exists: all, role: grown } }).length, 1, 'a rule too many is put right too');
  const verbs = { ...served, rules: served.rules.map((r) => ({ ...r, verbs: [...r.verbs, 'delete'] })) };

  assert.equal(personPodActions({ person: C, want: w, have: { ...have, exists: all, role: verbs } }).length, 1, 'and a verb too many');
});

/** server.mjs's personPodApply over a namespace holding `objects` (path to body); what it read and sent. */
function apply(objects, refused = {}) {
  const reads = [];
  const sent = [];
  const stubs = {
    personPodNamespace,
    personPodObjects,
    personPodActions,
    personPodTools:      { get: async() => '' },
    privateHooksEnsure:  async() => null,
    personPodRoots:      { get: async() => ({ nodeRoot: ROOT, treesRoot: TREES }) },
    personPodTreesFor:   async() => ['ws-one'],
    personPodTreesLost:  async() => [],
    k8s:                 async(p, init) => {
      if (!init?.method) {
        return SEED;
      }
      sent.push([init.method, p]);
      if (refused[init.method]) {
        throw Object.assign(new Error('refused'), { status: refused[init.method] });
      }

      return {};
    },
    personPodRead: async(p) => {
      reads.push(p);

      return objects[p] || null;
    },
    personPodBusyOf:    async() => null,
    releaseCopyState:   { release: '' },
    personPodReadWhole: new Set(),
    AGENT_NAMESPACE:    'dev-agents',
    AGENT_SEED_MAP:     'agent-seed',
    console:            { log() {}, error() {} },
  };
  const slice = (name) => server.slice(server.indexOf(`\nasync function ${ name }(`), server.indexOf('\n}\n', server.indexOf(`\nasync function ${ name }(`)) + 2);
  const fn = new Function(...Object.keys(stubs), `${ slice('personPodSend') }${ slice('personPodApply') }\nreturn personPodApply;`)(...Object.values(stubs));

  return { fn, reads, sent };
}

test('the minute\'s loop reads every object once in a dev-api\'s life, puts an old pod right, then reads only the seed and the Deployment', async() => {
  const w = want();
  const at = (key) => `${ w.objects.find((o) => o.key === key).collection }/${ w.objects.find((o) => o.key === key).name }`;
  const objects = Object.fromEntries(['account', 'role', 'binding', 'login', 'seed', 'service', 'policy', 'deployment'].map((key) => [at(key), body(w, key)]));

  objects[at('role')] = oldRole(w);
  objects[at('deployment')] = running();
  const r = apply(objects);

  await r.fn(C, { tend: true });
  assert.equal(r.reads.length, w.objects.length, 'the first: every object');
  assert.deepEqual(r.sent, [['POST', SECRETS], ['PUT', ROLE_PATH]]);
  r.reads.length = 0;
  r.sent.length = 0;
  await r.fn(C, { tend: true });
  assert.deepEqual(r.reads, [at('seed'), at('deployment')], 'after it: the two that change');
  assert.deepEqual(r.sent, [], 'and nothing guessed from a Role it did not read');
  r.reads.length = 0;
  await r.fn(C, { start: true });
  assert.equal(r.reads.length, w.objects.length, 'a start reads everything, as it did');

  // What another call made meanwhile is what was wanted; any other refusal is one.
  objects[at('role')] = oldRole(w);
  await apply(objects, { POST: 409 }).fn(C, { tend: true });
  await assert.rejects(apply(objects, { PUT: 409 }).fn(C, { tend: true }), { status: 409 });
  await assert.rejects(apply(objects, { POST: 403 }).fn(C, { tend: true }), { status: 403 });

  // A person with no pod yet: nothing is made by the loop, and the next loop reads everything again.
  const none = apply({});

  await none.fn(C, { tend: true });
  await none.fn(C, { tend: true });
  assert.equal(none.reads.length, 2 * w.objects.length);
  assert.deepEqual(none.sent, []);
});
