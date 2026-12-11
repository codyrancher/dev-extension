// Multi-user phase 3, P3.3 (designs/multi-user/phase3-plan.md, 2.2, 2.3 and decisions 10, 12 and 13, rev 1): who a pod
// is for, and the one place rule. caller-class.mjs places a person's own pod; person-scope.mjs gives it their record;
// agent-places.mjs is the only place a credential's or login's place is named; a workspace `u-…` and a downstream
// conversation for anyone but the adopted person are refused; GET /me says who is adopted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callerClassFor, callerClassPlace } from '../dev-api/caller-class.mjs';
import { personScopeFor } from '../dev-api/person-scope.mjs';
import { agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { personPodNamespace, PERSON_POD_NAME } from '../dev-api/person-pod.mjs';
import { setupRequest } from '../dev-api/workspace-setup.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, name) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn ${ name };`)(...keys.map((k) => stubs[k]));
}

const failure = (status, message) => Object.assign(new Error(message), { status });
const ADOPTED = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', state: 'active', adoptedBy: 'person-adopt',
};
const B = {
  owner: 'local---u-b', userId: 'u-b', agentPod: '', state: 'active',
};

/** A person's pod as the Deployment `agent` makes it in `dev-u-<id>`; `change` edits it. */
function personPod(id = 'u-b', change = (p) => p) {
  return change({
    metadata: {
      namespace:       `dev-u-${ id }`,
      name:            'agent-5f7c9-x2x',
      uid:             `uid-${ id }`,
      labels:          { app: 'agent', 'dev.rancher.io/kind': 'agent-pod', 'pod-template-hash': '5f7c9' },
      ownerReferences: [{ kind: 'ReplicaSet', name: 'agent-5f7c9', controller: true }],
    },
    spec:   {},
    status: { phase: 'Running' },
  });
}

test('a dev-u-<id> pod made by the Deployment agent with the kind label is the agent for <id>; anything else there is unproven', () => {
  assert.deepEqual(callerClassPlace([personPod()]), {
    namespace: 'dev-u-u-b', pod: 'agent-5f7c9-x2x', uid: 'uid-u-b', instance: null, class: 'agent', why: '', userId: 'u-b',
  });
  const unproven = (pod) => callerClassPlace([pod]);
  const cases = {
    'no kind label':     personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, labels: { app: 'agent', 'pod-template-hash': '5f7c9' } } })),
    'another app':       personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, labels: { ...p.metadata.labels, app: 'shell' } } })),
    'a bare pod':        personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, ownerReferences: [] } })),
    'another ReplicaSet': personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, ownerReferences: [{ kind: 'ReplicaSet', name: 'other-5f7c9', controller: true }] } })),
    'a Job':             personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, ownerReferences: [{ kind: 'Job', name: 'agent-5f7c9', controller: true }] } })),
    'not running':       personPod('u-b', (p) => ({ ...p, status: { phase: 'Pending' } })),
    'not a user id':     personPod('Not_Valid'),
  };

  for (const [why, pod] of Object.entries(cases)) {
    assert.equal(unproven(pod).class, 'unproven', why);
  }
  // Never read as a workspace `u-b`, whatever an Installation says.
  assert.equal(callerClassPlace([personPod('u-b', (p) => ({ ...p, metadata: { ...p.metadata, labels: {} } }))], { instance: { metadata: { name: 'u-b' }, spec: { namespace: 'dev-u-b' } } }).class, 'unproven');
  // Mutation: drop the kind label check - 'no kind label' fails.
});

/** The classifier over one address, the person scope over `records`, as server.mjs wires them. */
function classifier(records) {
  const people = personScopeFor({ storage: { run: (s, fn) => fn(), getStore: () => undefined }, records: async() => records });
  const looked = [];
  const c = callerClassFor({
    pods:        async(ip) => (ip === '10.0.7.7' ? [personPod()] : []),
    instance:    async(name) => {
      looked.push(name);

      return null;
    },
    users:       async() => [{ metadata: { name: 'u-a' }, principalIds: ['local://u-a'] }, { metadata: { name: 'u-b' }, principalIds: ['local://u-b'] }],
    review:      async() => ({ allowed: false }),
    agentPerson: (placement) => people.agent(String(placement?.userId || '')),
    finish:      async() => '',
  });

  return { c, people, looked };
}

test('the pod acts as its namespace\'s person while their record is active, and as nobody otherwise', async() => {
  const active = classifier([ADOPTED, B]);
  const caller = await active.c.of({ ip: '10.0.7.7' });

  assert.deepEqual([caller.class, caller.person, caller.names[0], caller.userId], ['agent', 'local---u-b', 'local---u-b', 'u-b']);
  assert.deepEqual(active.looked, [], 'no Installation is looked for a person\'s namespace');
  assert.equal((await active.people.forCaller(caller)).owner, 'local---u-b');
  assert.equal((await active.people.forCaller({ class: 'agent' })).owner, 'local---u-a', 'the adopted pod is still its person\'s');

  for (const records of [[ADOPTED, { ...B, state: 'restored' }], [ADOPTED], [{ ...ADOPTED, userId: 'u-b' }]]) {
    const nobody = await classifier(records).c.of({ ip: '10.0.7.7' });

    assert.deepEqual([nobody.class, nobody.person], ['agent', ''], JSON.stringify(records.map((r) => [r.userId, r.state])));
  }
  // And the classifier itself: a record for anyone but the namespace's person is no record, whatever hands it in.
  const wrong = callerClassFor({
    pods: async() => [personPod()], instance: async() => null, users: async() => [], review: async() => ({ allowed: true }), agentPerson: async() => ADOPTED, finish: async() => '',
  });
  const refused = await wrong.of({ ip: '10.0.7.7' });

  assert.deepEqual([refused.person, refused.admin, refused.why], ['', false, 'no active person record for u-b']);
  // Mutation: drop agentCaller's userId check - the last line fails.
});

test('a workspace named u-<anything> is refused at create (decision 10)', () => {
  assert.throws(() => setupRequest({ name: 'u-x' }), (e) => e.status === 400 && /kept for people's own namespaces/.test(e.message));
  assert.throws(() => setupRequest({ name: 'u-b-review' }), /kept for people's own namespaces/);
  assert.equal(setupRequest({ name: 'lte-u-x' }).name, 'lte-u-x');
  assert.equal(setupRequest({ name: 'ux' }).name, 'ux');
  // Mutation: drop the check - the first two fail.
});

test('agentPlaces: a new person\'s are their own; the adopted person\'s follow each migration on its own', () => {
  assert.deepEqual(agentPlaces(B, () => true), { credential: { namespace: 'dev-u-u-b', name: 'agent-credential' }, login: { namespace: 'dev-u-u-b', name: 'claude-login' } });
  assert.deepEqual(agentPlaces(B), agentPlaces(B, () => true), 'a new person has no old place');
  const old = { credential: { namespace: 'dev-agents', name: 'agent-credential' }, login: { namespace: 'dev-system', name: 'claude-credentials' } };
  const mine = { credential: { namespace: 'dev-u-u-a', name: 'agent-credential' }, login: { namespace: 'dev-u-u-a', name: 'claude-login' } };

  assert.deepEqual(agentPlaces(ADOPTED, () => false), old);
  assert.deepEqual(agentPlaces(ADOPTED, { 'agent-credential': true }), { credential: mine.credential, login: old.login });
  assert.deepEqual(agentPlaces(ADOPTED, { 'agent-login': true }), { credential: old.credential, login: mine.login });
  assert.deepEqual(agentPlaces(ADOPTED, (name) => ['agent-login', 'agent-credential'].includes(name)), mine);
  assert.equal(agentPlaces({ owner: 'github-user---7', userId: '' }), null);
  assert.equal(agentPlacesAdopted(ADOPTED), true);
  assert.equal(agentPlacesAdopted(B), false);
});

test('the one place rule: nothing in dev-api but agent-places.mjs names a credential\'s or a login\'s place', () => {
  const dir = path.join(PKG, 'dev-api');
  const place = /(['"`])(?:[a-z0-9-]+\/)?(?:agent-credential|claude-credentials|claude-login)\1/;
  // The one other name, which is a Role's, not a Secret's place: the grants migration's (migrate-p1-grants.mjs).
  const allowed = ['const MIGRATE_P1_GRANTS_SECRET_ROLE = \'claude-credentials\';'];
  const found = [];

  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== 'agent-places.mjs')) {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');

    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');

      if (place.test(code) && !allowed.includes(line.trim()) && !/^\s*\*/.test(line)) {
        found.push(`${ file }:${ i + 1 }: ${ line.trim() }`);
      }
    });
  }
  assert.deepEqual(found, []);
  // GET /me/agent answers it from agentPlaces, with each migration's `applied` from the registry.
  assert.match(server, /import \{ agentPlaces, agentPlacesAdopted \} from '\.\/agent-places\.mjs';/);
  assert.match(slice('personAgentPlaces'), /return agentPlaces\(person, \(name\) => applied\.has\(name\)\);/);
  // Mutation: `const where = 'dev-system/claude-credentials';` in systemCounts - fails.
});

test('GET /me answers `adopted`, true only for the person whose record names dev-agents/agent, and everyone\'s own pod', async() => {
  const meAnswer = (person, admin = true) => built({
    personOf:           async() => person,
    failure,
    personFinished:     async() => {},
    personIdOf:         () => '',
    meNameOf:           async() => 'Someone',
    personPodNamespace,
    PERSON_POD_NAME,
    agentPlacesAdopted,
    migrations:         { get: async() => null },
    people:             { agent: async() => ADOPTED },
    admin,
  }, slice('meAnswer'), 'meAnswer');

  const a = await meAnswer(ADOPTED)({});
  const b = await meAnswer({ ...B, displayName: 'Bea' })({});

  assert.deepEqual([a.adopted, a.agentPod], [true, 'dev-agents/agent']);
  assert.deepEqual([b.adopted, b.agentPod, b.agentFor], [false, 'dev-u-u-b/agent', undefined], 'an administrator with a record of their own is not adopted');
  // Mutation: `adopted: true` for every administrator - the second line fails.
});

test('decision 13: a conversation in a downstream workspace is refused, reason downstream, for anyone but the adopted person', async() => {
  const past = Object.assign(new Error('past the check'), { past: true });
  const create = (person, cluster) => built({
    conversationRequest: (b) => b,
    wsDeletingNames:     () => new Set(),
    personOf:            async() => person,
    agentIsTheirs:       (p) => p.agentPod === 'dev-agents/agent',
    agentNotYours:       async() => 'not yours',
    installationNamed:   async() => ({ metadata: { labels: { 'dev.rancher.io/owner': person.owner, ...(cluster ? { 'dev.rancher.io/cluster': cluster } : {}) } } }),
    failure,
    agentPlacesAdopted,
    LABEL_CLUSTER:       'dev.rancher.io/cluster',
    // The first thing after the checks: reached means not refused.
    launchOfAsk:         async() => {
      throw past;
    },
    locationSlug:        () => '',
  }, slice('conversationCreate'), 'conversationCreate');

  await assert.rejects(create(B, 'c-m-downstream')({ workspace: 'ws-far' }, {}), (e) => e.status === 409 && e.reason === 'downstream');
  await assert.rejects(create(ADOPTED, 'c-m-downstream')({ workspace: 'ws-far' }, {}), (e) => e.past, 'the adopted pod mounts it');
  await assert.rejects(create(B, 'local')({ workspace: 'ws-near' }, {}), (e) => e.past);
  await assert.rejects(create(B, '')({ workspace: 'ws-near' }, {}), (e) => e.past);
  // The code reaches the page: a 409's `reason` is in its body.
  assert.match(server, /\.\.\.\(e\.status === 409 && e\.reason \? \{ reason: e\.reason \} : \{\}\)/);
  // Making one on another cluster is refused to everyone here (setupRequest), the adopted person included: the page
  // makes those, and decision 13 has it offer that to the adopted person alone.
  assert.throws(() => setupRequest({ name: 'ws-far', cluster: 'c-m-downstream' }), /local cluster/);
  // Mutation: drop the downstream check - the first line fails.
});
