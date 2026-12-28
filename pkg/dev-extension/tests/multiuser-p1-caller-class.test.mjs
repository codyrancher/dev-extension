// Multi-user phase 1, step P1.1: who is calling dev-api, as one of five classes (spec 2.5, S1; identity criteria
// I1-I6), and the pod-address cache keyed by address and pod uid. caller-class.mjs over fake apiserver answers.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  callerClassFor, callerClassPlace, callerClassNames, callerClassOwnerUser, CALLER_CLASS_PLACED_MS, CALLER_CLASS_UNPLACED_MS,
} from '../dev-api/caller-class.mjs';

const pod = (namespace, name, {
  uid = `${ namespace }/${ name }`, app = '', phase = 'Running', hostNetwork = false, workspace = '', deleting = false,
} = {}) => ({
  metadata: {
    namespace, name, uid, labels: { ...(app ? { app } : {}), ...(workspace ? { 'dev.rancher.io/workspace': workspace } : {}) }, ...(deleting ? { deletionTimestamp: 'x' } : {}),
  },
  spec:   { hostNetwork },
  status: { phase },
});
const installation = (name, owner, extra = {}) => ({ metadata: { name, labels: owner ? { 'dev.rancher.io/owner': owner } : {} }, spec: { namespace: `dev-${ name }`, ...extra } });
const users = [
  { metadata: { name: 'u-admin' }, principalIds: ['local://u-admin'] },
  { metadata: { name: 'u-bob' }, principalIds: ['local://u-bob', 'github_user://42'] },
];

/** A classifier over a fixed cluster: `at` maps an address to its pods, `instances` names Installations. */
function classifier({
  at = {}, instances = {}, admins = ['u-admin'], review, peers = [], tools = [], gone, clock, userList = users, standing = '', verify,
} = {}) {
  const asked = { pods: 0, reviews: [] };
  const c = callerClassFor({
    pods: async(ip) => {
      asked.pods += 1;

      return at[ip] || [];
    },
    instance: async(name) => instances[name] || null,
    tool:     (namespace) => tools.includes(namespace),
    gone,
    peer:     async(ip) => peers.includes(ip),
    users:    async() => {
      if (userList instanceof Error) {
        throw userList;
      }

      return userList;
    },
    review: review || (async(spec) => {
      asked.reviews.push(spec);

      return { allowed: admins.includes(spec.user) };
    }),
    // Since P2.7 the agent is the person whose record names it; before person-adopt, the standing owner's legacy record.
    agentPerson: async() => (standing ? { owner: standing.replace(/^dev-secrets-/, ''), userId: '', legacy: true } : null),
    verify,
    now:         clock ? () => clock.t : undefined,
  });

  return { c, asked };
}

test('an agent is the one running agent pod in dev-agents, off the host network; it acts as the standing owner', async() => {
  const { c } = classifier({
    at: {
      '10.0.0.5': [pod('dev-agents', 'agent-1', { app: 'agent' })],
      '10.0.0.6': [pod('dev-agents', 'agent-2', { app: 'agent', phase: 'Pending' })],
      '10.0.0.7': [pod('dev-agents', 'other', { app: 'helper' })],
    },
    standing: 'dev-secrets-local---u-admin',
  });
  const agent = await c.of({ ip: '::ffff:10.0.0.5' });

  assert.equal(agent.class, 'agent');
  assert.equal(agent.admin, true);
  assert.deepEqual(agent.names, ['local---u-admin'], 'the store\'s name, without its prefix');
  assert.equal((await c.of({ ip: '10.0.0.6' })).class, 'unproven', 'not running yet');
  assert.equal((await c.of({ ip: '10.0.0.7' })).class, 'unproven', 'another app in the agent\'s namespace');
});

test('a workspace is one pod in dev-<ws> whose Installation exists for that namespace; a tool, a preview and a stranger are not', async() => {
  const { c } = classifier({
    at: {
      '10.0.1.1': [pod('dev-lte-a', 'lte-a-0', { workspace: 'lte-a' })],
      '10.0.1.2': [pod('dev-lte-gone', 'x')],
      '10.0.1.3': [pod('dev-lte-a-rancher', 'rancher-0')],
      '10.0.1.4': [pod('dev-preview-lte-a', 'p')],
      '10.0.1.5': [pod('dev-sneaky', 's')],
      '10.0.1.6': [pod('dev-other', 'o')],
      '10.0.1.7': [pod('cattle-system', 'rancher')],
    },
    instances: {
      'lte-a':     installation('lte-a', 'local---u-bob', { values: { repo: 'rancher/dashboard' } }),
      sneaky:      installation('sneaky', 'local---u-bob', { app: 'dashboard-preview' }),
      other:       { ...installation('other', 'local---u-bob'), spec: { namespace: 'dev-elsewhere' } },
      'lte-a-rancher': installation('lte-a-rancher', 'local---u-bob'),
    },
    tools: ['dev-lte-a-rancher'],
  });
  const ws = await c.of({ ip: '10.0.1.1' });

  assert.equal(ws.class, 'workspace');
  assert.equal(ws.workspace, 'lte-a');
  assert.equal(ws.owner, 'local---u-bob');
  // Not a person (rev1, Edit 5): a pod acts as nobody, and as its owner only where the guard's workspace mode allows.
  assert.equal(ws.proof, null);
  assert.deepEqual(ws.names, []);
  assert.equal(ws.admin, false);
  assert.deepEqual(ws.asOwner, { names: ['local---u-bob'], admin: false, user: null }, 'u-bob is not an administrator, and what using Workbench is was not known');
  for (const [ip, why] of [['10.0.1.2', /no Installation/], ['10.0.1.3', /not a workspace/], ['10.0.1.4', /not a workspace/], ['10.0.1.5', /not a workspace/], ['10.0.1.6', /is for dev-elsewhere/], ['10.0.1.7', /not a workspace/]]) {
    const caller = await c.of({ ip });

    assert.equal(caller.class, 'unproven', ip);
    assert.match(caller.why, why, ip);
    assert.equal(caller.admin, false);
  }
});

test('a workspace with no owner, or an owner naming no Rancher user, is an administrator\'s; one whose users cannot be read is unknown', async() => {
  const at = { '10.0.2.1': [pod('dev-mine', 'a')], '10.0.2.2': [pod('dev-legacy', 'b')], '10.0.2.3': [pod('dev-adm', 'c')] };
  const instances = { mine: installation('mine', ''), legacy: installation('legacy', 'an-old-spelling'), adm: installation('adm', 'local---u-admin') };
  const { c } = classifier({ at, instances });

  assert.equal((await c.of({ ip: '10.0.2.1' })).asOwner.admin, true, 'nobody\'s');
  assert.equal((await c.of({ ip: '10.0.2.2' })).asOwner.admin, true, 'an owner label no user derives to');
  assert.equal((await c.of({ ip: '10.0.2.3' })).asOwner.admin, true, 'an administrator\'s');
  assert.equal((await c.of({ ip: '10.0.2.3' })).admin, false, 'the pod itself is nobody');
  const blind = classifier({ at, instances, userList: new Error('forbidden') }).c;

  assert.equal((await blind.of({ ip: '10.0.2.2' })).asOwner.admin, null);
  assert.equal(await blind.ownerUser('local---u-bob'), null);
  assert.equal(await blind.ownerUser(''), '');
});

test('an address that is the node\'s, several pods\', a host-network pod\'s or nobody\'s is unproven', async() => {
  const { c } = classifier({
    at: {
      '10.0.3.1': [pod('kube-system', 'proxy', { hostNetwork: true }), pod('dev-agents', 'agent-1', { app: 'agent', hostNetwork: true })],
      '10.0.3.2': [pod('dev-agents', 'agent-1', { app: 'agent', hostNetwork: true })],
      '10.0.3.3': [pod('dev-a', 'x'), pod('dev-b', 'y')],
      '10.0.3.4': [pod('dev-agents', 'old', { app: 'agent', phase: 'Succeeded' }), pod('dev-agents', 'agent-1', { app: 'agent', deleting: true })],
    },
  });

  assert.match((await c.of({ ip: '10.0.3.1' })).why, /2 pods share/);
  assert.match((await c.of({ ip: '10.0.3.2' })).why, /host's network/);
  assert.match((await c.of({ ip: '10.0.3.3' })).why, /2 pods share/);
  assert.match((await c.of({ ip: '10.0.3.4' })).why, /no pod has this address/, 'finished and leaving pods hold no address');
  assert.match((await c.of({ ip: '10.0.3.9' })).why, /no pod has this address/);
  assert.equal((await c.of({})).class, 'service', 'no address at all is this process');
});

test('a service is this pod or a dev-api pod; a write one passed on is placed by where it came from', async() => {
  const { c } = classifier({ at: { '10.0.4.9': [pod('dev-agents', 'agent-1', { app: 'agent' })] }, peers: ['10.0.4.1'] });

  assert.equal((await c.of({ ip: '127.0.0.1' })).class, 'service');
  assert.equal((await c.of({ ip: '::1' })).class, 'service');
  assert.equal((await c.of({ ip: '10.0.4.1' })).class, 'service');
  const passed = await c.of({ ip: '10.0.4.1', hop: 'dev-api-0', from: '10.0.4.9' });

  assert.equal(passed.class, 'agent');
  assert.equal(passed.forwarded, true);
  // The headers from anywhere but a peer are ignored: a pod cannot claim to be passing on somebody else's write.
  const forged = await c.of({ ip: '10.0.4.7', hop: 'dev-api-0', from: '10.0.4.9' });

  assert.equal(forged.class, 'unproven');
  assert.equal(forged.forwarded, false);
});

test('a person is the aggregator\'s, acts as every name their principals derive to, and is an administrator by review', async() => {
  const bob = { username: 'u-bob', groups: ['system:authenticated'], extra: { principalid: ['github_user://42'] } };

  // Canonical first since multi-user phase 2 (I2), the GitHub principal's name kept after it.
  assert.deepEqual(callerClassNames(bob), ['local---u-bob', 'github-user---42']);
  const { c, asked } = classifier();
  const person = await c.of({ person: bob, ip: '10.9.9.9' });

  assert.equal(person.class, 'person');
  assert.equal(person.admin, false);
  assert.equal(asked.pods, 0, 'a person is never placed by the aggregator\'s address');
  assert.deepEqual(asked.reviews[0].resourceAttributes, { verb: '*', group: '*', resource: '*' });
  assert.equal(asked.reviews[0].user, 'u-bob');
  await c.of({ person: bob });
  assert.equal(asked.reviews.length, 1, 'held for the minute');
  assert.equal((await c.of({ person: { username: 'u-admin' } })).admin, true);
  // A review the apiserver will not do (dev-api's role lacks it until P1.3's api.ts lands) is unknown, not a guess.
  const refused = classifier({ review: async() => { throw new Error('403'); } }).c;

  assert.equal((await refused.of({ person: bob })).admin, null);
});

test('the owner a name stands for: local---<id> is the user, any other the user whose principal derives to it', () => {
  assert.equal(callerClassOwnerUser('local---u-bob', users), 'u-bob');
  assert.equal(callerClassOwnerUser('github-user---42', users), 'u-bob');
  assert.equal(callerClassOwnerUser('local---u-nobody', users), '');
  assert.equal(callerClassOwnerUser('x', null), null);
});

test('a placement is held by address and pod uid: briefly, dropped when its pod goes, and an address reused is placed anew', async() => {
  const clock = { t: 1_000_000 };
  const at = { '10.0.5.1': [pod('dev-agents', 'agent-1', { app: 'agent', uid: 'uid-1' })] };
  const goneUids = new Set();
  const { c, asked } = classifier({
    at, clock, gone: (p) => (goneUids.has(p.uid) ? true : undefined),
  });

  assert.equal((await c.of({ ip: '10.0.5.1' })).class, 'agent');
  assert.equal((await c.of({ ip: '10.0.5.1' })).class, 'agent');
  assert.equal(asked.pods, 1, 'held');
  // The agent pod goes and somebody else's pod gets the address: the informer says so, and the next call looks again.
  goneUids.add('uid-1');
  at['10.0.5.1'] = [pod('dev-stranger', 's', { uid: 'uid-2' })];
  assert.equal((await c.of({ ip: '10.0.5.1' })).class, 'unproven');
  assert.equal(asked.pods, 2);
  // An unplaced address is held for less.
  clock.t += CALLER_CLASS_UNPLACED_MS - 1;
  await c.of({ ip: '10.0.5.1' });
  assert.equal(asked.pods, 2);
  clock.t += 2;
  at['10.0.5.1'] = [pod('dev-agents', 'agent-2', { app: 'agent', uid: 'uid-3' })];
  assert.equal((await c.of({ ip: '10.0.5.1' })).class, 'agent');
  assert.equal(asked.pods, 3);
  // A placed one for CALLER_CLASS_PLACED_MS, even with no informer to say: never the minute it used to be.
  clock.t += CALLER_CLASS_PLACED_MS + 1;
  await c.of({ ip: '10.0.5.1' });
  assert.equal(asked.pods, 4);
  // forget(uid) drops it at once.
  c.forget('uid-3');
  await c.of({ ip: '10.0.5.1' });
  assert.equal(asked.pods, 5);
  assert.equal(c.report().dropped, 2);
});

test('callerClassPlace keeps the uid only when one pod holds the address', () => {
  const one = callerClassPlace([pod('dev-agents', 'a', { app: 'agent', uid: 'u1' })]);
  const two = callerClassPlace([pod('dev-x', 'a', { uid: 'u1' }), pod('dev-y', 'b', { uid: 'u2' })]);

  assert.equal(one.uid, 'u1');
  assert.equal(two.uid, '');
});

test('a collaborator proof in an admin workspace resolves names, admin, and user for claims.p, never the owner', async() => {
  const at = { '10.0.6.1': [pod('dev-lte-admin', 'ws')] };
  const instances = { 'lte-admin': installation('lte-admin', 'local---u-admin') };
  const { c } = classifier({
    at,
    instances,
    admins: ['u-admin'],
    verify: ({ proof }) => ({
      p: proof === 'unknown-proof' ? 'local---u-ghost' : 'local---u-bob',
      o: 'dev-shell',
    }),
  });

  // Non-admin collaborator in admin's workspace must NOT escalate to admin: true or act as owner.
  const collab = await c.of({ ip: '10.0.6.1', proof: 'collab-proof' });

  assert.equal(collab.class, 'workspace');
  assert.equal(collab.proof?.person, 'local---u-bob');
  assert.equal(collab.admin, false, 'non-admin collaborator must not inherit owner admin: true');
  assert.ok(collab.names.includes('local---u-bob'));
  assert.ok(collab.names.includes('github-user---42'));
  assert.ok(!collab.names.includes('local---u-admin'), 'collaborator names must not include owner');
  assert.equal(collab.asOwner.admin, true, 'asOwner still reflects workspace owner');

  // Collaborator whose user id is not in Rancher users must also get admin: false (not true).
  const ghost = await c.of({ ip: '10.0.6.1', proof: 'unknown-proof' });

  assert.equal(ghost.admin, false);
  assert.equal(ghost.user, false);
  assert.deepEqual(ghost.names, ['local---u-ghost']);
});
