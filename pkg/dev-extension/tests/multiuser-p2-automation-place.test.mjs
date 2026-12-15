// Multi-user phase 2, P2.9's automation modules (designs/multi-user/phase2-plan.md): a definition is written in its
// person's place (automationWritePlace), and the skills repository is mirrored into one person's definitions
// (automationRepoMirror). Once automation-defs has moved a person's definitions into `dev-u-<id>`, nothing they save
// or the mirror removes touches dev-system, whose copies the migration keeps (M5, pm S10). server.mjs's half, the
// definitions, events and runs per person and the owner-named routes, is multiuser-p2-automations.test.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { automationWritesFor, automationWritePlace, AUTOMATION_WRITE_BY } from '../dev-api/automation-writes.mjs';
import { automationRepoMirror, automationRepoSerialize } from '../dev-api/automation-repo.mjs';

const NS = 'dev-system';
const failure = (status, message) => Object.assign(new Error(message), { status });

/** A person's scope as person-scope.mjs builds it: their namespace, and whether a kind is read from there yet. */
const scopeOf = (userId, moved = []) => ({
  owner: `local---${ userId }`, userId, namespace: `dev-u-${ userId }`, legacy: false, moved: (kind) => moved.includes(kind),
});
const A = scopeOf('u-early', ['automations']);
const C = scopeOf('u-later', ['automations']);
const LEGACY = { ...scopeOf('u-early'), legacy: true };

const at = (namespace, name = '') => `/api/v1/namespaces/${ namespace }/configmaps${ name ? `/${ name }` : '' }`;

/** The apiserver's ConfigMaps, by path, with every call it was asked. */
function apiserver(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
  const calls = [];

  async function k8s(path, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ path }`);
    if (method === 'GET') {
      if (!store.has(path)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return structuredClone(store.get(path));
    }
    if (method === 'DELETE') {
      if (!store.delete(path)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return {};
    }
    const body = JSON.parse(init.body);

    store.set(method === 'POST' ? `${ path }/${ body.metadata.name }` : path, body);

    return body;
  }

  /** Everything in one namespace, as text: byte-for-byte what it holds. */
  const namespace = (ns) => JSON.stringify([...store].filter(([k]) => k.startsWith(at(ns, ''))).sort(([x], [y]) => x.localeCompare(y)));

  return {
    store, calls, k8s, namespace,
  };
}

function writesOn(api) {
  const seen = { forgot: [], dropped: [], commits: [] };
  const writes = automationWritesFor({
    k8s:          api.k8s,
    namespace:    NS,
    failure,
    callerName:   (req) => String(req?.devCaller?.username || ''),
    forget:       (scope) => seen.forgot.push(scope?.owner || ''),
    dropRuns:     (name, scope) => seen.dropped.push(`${ scope?.owner || '' } ${ name }`),
    commitSave:   async(name, def, who, scope) => seen.commits.push(`save ${ scope?.owner || '' } ${ name } ${ who }`) && null,
    commitRemove: async(name, scope) => seen.commits.push(`remove ${ scope?.owner || '' } ${ name }`) && null,
  });

  return { writes, seen };
}

const def = (name, prompt = '/my-pr-review') => ({
  name, description: '', action: 'agent', prompt, triggers: [{ type: 'manual' }], enabled: true,
});

/** A definition as it is stored: in dev-system as `dev-agent-<name>`, or copied by automation-defs into `dev-u-<id>`. */
function stored(namespace, name, d, owner = '') {
  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:        namespace === NS ? `dev-agent-${ name }` : `automation-${ name }`,
      labels:      { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': name, ...(owner ? { 'dev.rancher.io/owner': owner } : {}) },
      annotations: namespace === NS ? {} : { [AUTOMATION_WRITE_BY]: 'migration:automation-defs' },
    },
    data: { 'agent.json': JSON.stringify({ ...d, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }) },
  };
}

/** The world after automation-defs: the old definitions in dev-system, A's copies in dev-u-<A>, C's own one. */
function afterAutomationDefs() {
  return {
    [at(NS, 'dev-agent-nightly')]:      stored(NS, 'nightly', def('nightly'), A.owner),
    [at(NS, 'dev-agent-triage')]:       stored(NS, 'triage', def('triage', '/my-jira-bug-review'), A.owner),
    [at(NS, 'dev-agent-runs-triage')]:  { metadata: { namespace: NS, name: 'dev-agent-runs-triage' }, data: { 'runs.json': '[]' } },
    [at(A.namespace, 'automation-nightly')]: stored(A.namespace, 'nightly', def('nightly'), A.owner),
    [at(A.namespace, 'automation-triage')]:  stored(A.namespace, 'triage', def('triage', '/my-jira-bug-review'), A.owner),
    [at(C.namespace, 'automation-triage')]:  stored(C.namespace, 'triage', def('triage', '/my-own-triage'), C.owner),
  };
}

test('the place: a moved person\'s private namespace under their owner label; anyone else, and no scope, dev-system as today', () => {
  assert.deepEqual(automationWritePlace(A, NS), {
    namespace: 'dev-u-u-early', prefix: 'automation-', owner: 'local---u-early', kept: [],
  });
  const today = {
    namespace: NS, prefix: 'dev-agent-', owner: '', kept: ['dev-agent-runs-', 'dev-agent-watch-'],
  };

  assert.deepEqual(automationWritePlace(scopeOf('u-early'), NS), today, 'a record whose automations are not moved yet');
  assert.deepEqual(automationWritePlace(LEGACY, NS), today, 'the legacy record, before Finish');
  assert.deepEqual(automationWritePlace(null, NS), today, 'no scope: the mirror and every caller before P2.9');
  assert.deepEqual(automationWritePlace({ moved: () => true }, NS), today, 'a scope with no namespace names no place of its own');
});

test('a moved person\'s save lands in their namespace as automation-defs laid it out, and dev-system is left as it was', async() => {
  const api = apiserver(afterAutomationDefs());
  const { writes, seen } = writesOn(api);
  const before = api.namespace(NS);
  const saved = await writes.save('triage', def('triage', '/my-jira-bug-review --fast'), { devCaller: { username: 'u-early' } }, { scope: A });
  const cm = api.store.get(at(A.namespace, 'automation-triage'));

  assert.equal(saved.automation.prompt, '/my-jira-bug-review --fast');
  assert.equal(JSON.parse(cm.data['agent.json']).createdAt, '2026-11-01T00:00:00Z', 'the copy\'s createdAt is kept');
  assert.deepEqual(cm.metadata.labels, { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'triage', 'dev.rancher.io/owner': 'local---u-early' });
  assert.equal(cm.metadata.annotations[AUTOMATION_WRITE_BY], 'u-early');
  assert.equal(api.namespace(NS), before, 'dev-system byte-for-byte');
  assert.equal(JSON.parse(api.store.get(at(C.namespace, 'automation-triage')).data['agent.json']).prompt, '/my-own-triage', 'C\'s of the same name is C\'s');
  assert.deepEqual(seen.forgot, ['local---u-early'], 'the definitions forgotten are the person\'s');
  assert.deepEqual(seen.commits, ['save local---u-early triage u-early'], 'the commit is asked for with the person\'s scope');
});

test('a moved person\'s first save of a name is a new ConfigMap of theirs, labeled theirs', async() => {
  const api = apiserver();
  const { writes } = writesOn(api);

  await writes.save('fresh', def('fresh'), null, { scope: C, who: 'u-later' });
  assert.deepEqual(api.calls, [`GET ${ at(C.namespace, 'automation-fresh') }`, `POST ${ at(C.namespace) }`]);
  assert.deepEqual(api.store.get(at(C.namespace, 'automation-fresh')).metadata, {
    namespace: 'dev-u-u-later', name: 'automation-fresh', labels: { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'fresh', 'dev.rancher.io/owner': 'local---u-later' }, annotations: { [AUTOMATION_WRITE_BY]: 'u-later' },
  });
});

test('a moved person\'s removal takes only their copy; dev-system\'s definition and runs stay', async() => {
  const api = apiserver(afterAutomationDefs());
  const { writes, seen } = writesOn(api);
  const before = api.namespace(NS);

  assert.deepEqual(await writes.remove('triage', { scope: A }), { ok: true });
  assert.deepEqual(api.calls, [`DELETE ${ at(A.namespace, 'automation-triage') }`]);
  assert.equal(api.namespace(NS), before);
  assert.ok(api.store.has(at(C.namespace, 'automation-triage')));
  assert.deepEqual(seen.dropped, ['local---u-early triage'], 'the runs dropped are the person\'s');
  assert.deepEqual(seen.forgot, ['local---u-early']);
  assert.deepEqual(seen.commits, ['remove local---u-early triage']);
});

test('before automation-defs, and with no scope, a save and a removal are what they were (R1)', async() => {
  for (const scope of [undefined, LEGACY]) {
    const api = apiserver(afterAutomationDefs());
    const { writes } = writesOn(api);

    await writes.save('nightly', def('nightly', '/changed'), null, { scope, who: 'u-early' });
    assert.equal(JSON.parse(api.store.get(at(NS, 'dev-agent-nightly')).data['agent.json']).prompt, '/changed');
    assert.equal(api.store.get(at(NS, 'dev-agent-nightly')).metadata.labels['dev.rancher.io/owner'], 'local---u-early', 'the label it had is kept, none added');
    await writes.save('fresh', def('fresh'), null, { scope, who: 'u-early' });
    assert.deepEqual(api.store.get(at(NS, 'dev-agent-fresh')).metadata.labels, { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'fresh' });
    api.calls.length = 0;
    await writes.remove('triage', { scope });
    assert.deepEqual(api.calls, ['dev-agent-triage', 'dev-agent-runs-triage', 'dev-agent-watch-triage'].map((n) => `DELETE ${ at(NS, n) }`));
    assert.ok(api.store.has(at(A.namespace, 'automation-triage')), 'nothing in dev-u-<id> before it is read from there');
  }
});

test('after automation-defs, the mirror removes a definition the repository lacks from dev-u-<A> only (pm S10)', async() => {
  const api = apiserver(afterAutomationDefs());
  const { writes, seen } = writesOn(api);
  const system = api.namespace(NS);
  const theirs = api.namespace(C.namespace);
  const held = [def('nightly'), def('triage', '/my-jira-bug-review')];
  const plan = await automationRepoMirror({
    repoDefs: { nightly: def('nightly') }, held, writes, scope: A,
  });

  assert.deepEqual(plan, { upsert: [], remove: ['triage'] });
  assert.ok(!api.store.has(at(A.namespace, 'automation-triage')), 'gone from A\'s');
  assert.ok(api.store.has(at(A.namespace, 'automation-nightly')));
  assert.equal(api.namespace(NS), system, 'every dev-system/dev-agent-* byte-for-byte');
  assert.equal(api.namespace(C.namespace), theirs, 'and C\'s are not A\'s to mirror');
  assert.deepEqual(seen.commits, [], 'nothing committed back: the repository is where the removal came from');
});

test('the mirror writes what the repository changed into the person\'s, as the skills repository, and creates nothing in dev-system', async() => {
  const api = apiserver(afterAutomationDefs());
  const { writes, seen } = writesOn(api);
  const system = api.namespace(NS);
  const changed = { ...def('nightly'), prompt: '/my-pr-review --all' };
  const plan = await automationRepoMirror({
    repoDefs: { nightly: changed, triage: def('triage', '/my-jira-bug-review'), weekly: def('weekly') }, held: [def('nightly'), def('triage', '/my-jira-bug-review')], writes, scope: A,
  });

  assert.deepEqual(plan.upsert.map((u) => u.name), ['nightly', 'weekly']);
  assert.equal(JSON.parse(api.store.get(at(A.namespace, 'automation-nightly')).data['agent.json']).prompt, '/my-pr-review --all');
  assert.equal(api.store.get(at(A.namespace, 'automation-weekly')).metadata.annotations[AUTOMATION_WRITE_BY], 'ai-skills');
  assert.equal(api.namespace(NS), system);
  assert.deepEqual(seen.commits, [], 'a mirror\'s writes are local: the repository already has them');
  assert.deepEqual(automationRepoSerialize(JSON.parse(api.store.get(at(A.namespace, 'automation-nightly')).data['agent.json'])), automationRepoSerialize(changed));
});

test('a person with no definitions yet is a fresh install to the mirror: theirs arrive disabled', async() => {
  const api = apiserver();
  const { writes } = writesOn(api);

  await automationRepoMirror({
    repoDefs: { nightly: def('nightly') }, held: [], writes, scope: C,
  });
  assert.equal(JSON.parse(api.store.get(at(C.namespace, 'automation-nightly')).data['agent.json']).enabled, false);
});
