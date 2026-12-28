// Multi-user phase 2, P2.7 (designs/multi-user/phase2-plan.md, P2.7, 2.2 and 2.7): the agent pod is its person's.
// caller-class.mjs gives the agent the names and administrator check of the record that names it, route-guard.mjs
// answers an agent nobody's record names with what is unfinished and keeps an administrator off other people's
// objects, and server.mjs refuses a drawer conversation for anyone else and serves GET /agent-seed/skills to the agent
// alone. server.mjs's own functions are sliced out as they ship.
//
// Proofs: no test here makes an HTTP request. The guard is driven with the callers caller-class.mjs makes, and a
// proven workspace caller is one whose `proof` holds (caller-class.mjs checked the x-dev-proof header already), so no
// header or signing key is involved; multiuser-p1-workspace-proof.test.mjs covers the header itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callerClassFor } from '../dev-api/caller-class.mjs';
import {
  routeGuardFor, routeGuardRule, routeGuardParse, ROUTE_GUARD_UNFINISHED,
} from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { personDefaultsFor } from '../dev-api/person-defaults.mjs';
import { aiSkillsStoreFor } from '../dev-api/ai-skills-store.mjs';
import { PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { serverPods } from './server-pods-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const agentPod = {
  metadata: {
    namespace: 'dev-agents', name: 'agent-1', uid: 'uid-agent', labels: { app: 'agent' },
  },
  spec:   {},
  status: { phase: 'Running' },
};
const users = [
  { metadata: { name: 'u-a' }, displayName: 'Ana', principalIds: ['local://u-a', 'github_user://7'] },
  { metadata: { name: 'u-c' }, username: 'cyd', principalIds: ['local://u-c'] },
  { metadata: { name: 'u-admin' }, principalIds: ['local://u-admin'] },
];

/** A classifier whose one address is the agent pod; `record` is what names it, `admins` who reviews allow. */
function agentClassifier({ record = null, admins = ['u-admin'], finish = 'needed' } = {}) {
  const reviews = [];
  const c = callerClassFor({
    pods:        async(ip) => (ip === '10.0.9.1' ? [agentPod] : []),
    instance:    async() => null,
    users:       async() => users,
    review:      async(spec) => {
      reviews.push(spec);

      return { allowed: admins.includes(spec.user) };
    },
    agentPerson: async() => {
      if (record instanceof Error) {
        throw record;
      }

      return record;
    },
    finish: async() => finish,
  });

  return { c, reviews };
}

test('the agent pod\'s call carries the names and administrator check of the record that names it', async() => {
  const a = agentClassifier({ record: { owner: A, userId: 'u-a', agentPod: PERSON_SCOPE_AGENT_POD } });
  const agent = await a.c.of({ ip: '10.0.9.1' });

  assert.equal(agent.class, 'agent');
  assert.equal(agent.person, A);
  assert.equal(agent.names[0], A, 'the canonical name first');
  assert.deepEqual(agent.names, [A, 'github-user---7'], 'and the names of their other principals');
  assert.equal(agent.admin, false, 'A is no administrator, so neither is A\'s agent: no longer `true`');
  assert.deepEqual(a.reviews.map((r) => r.user), ['u-a'], 'the review is made as A');

  const admin = agentClassifier({ record: { owner: 'local---u-admin', userId: 'u-admin', agentPod: PERSON_SCOPE_AGENT_POD } });

  assert.equal((await admin.c.of({ ip: '10.0.9.1' })).admin, true, 'an administrator\'s agent is one');
});

test('a record whose owner is an older name finds its user by that name; R2 marks nothing legacy', async() => {
  const { c, reviews } = agentClassifier({ record: { owner: 'github-user---7', userId: '' }, admins: ['u-a'], finish: 'needed' });
  const agent = await c.of({ ip: '10.0.9.1' });

  assert.equal(agent.person, 'github-user---7');
  assert.equal('legacy' in agent, false);
  // A record names it, yet a Finish stopped after person-adopt is unfinished for it too (N=21); once nothing is, it
  // carries nothing.
  assert.equal(agent.finish, 'needed');
  assert.equal('finish' in await agentClassifier({ record: { owner: 'github-user---7', userId: '' }, admins: ['u-a'], finish: '' }).c.of({ ip: '10.0.9.1' }), false);
  assert.deepEqual(agent.names.slice(0, 1), [A], 'the user\'s canonical name, found through the principal');
  assert.ok(agent.names.includes('github-user---7'));
  assert.equal(agent.admin, true);
  assert.deepEqual(reviews.map((r) => r.user), ['u-a']);

  // An owner that names no Rancher user keeps its names and is no administrator.
  const stray = await agentClassifier({ record: { owner: 'an-old-spelling', userId: '' } }).c.of({ ip: '10.0.9.1' });

  assert.deepEqual(stray.names, ['an-old-spelling']);
  assert.equal(stray.admin, false);
});

test('with no record naming the agent pod it is nobody\'s, and says what is unfinished; unreadable records are unknown', async() => {
  const none = await agentClassifier({ record: null, finish: 'setup' }).c.of({ ip: '10.0.9.1' });

  assert.deepEqual([none.class, none.person, none.names, none.admin, none.finish], ['agent', '', [], false, 'setup']);

  const unread = await agentClassifier({ record: new Error('informer not synced') }).c.of({ ip: '10.0.9.1' });

  assert.deepEqual([unread.person, unread.names, unread.admin], ['', [], null]);
  assert.match(unread.why, /could not be read/);
});

const tables = [[
  ['GET', /^\/$/, null, 'h'],
  ['GET', /^\/strata\/notes$/, null, 'p'],
  ['PUT', /^\/comment-style$/, null, 'a'],
  ['PATCH', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, null, 'p:prefs1'],
  ['PUT', /^\/automations\/([a-z0-9][a-z0-9.-]{0,200})\/([a-z0-9-]+)$/, null, 'p:auto1'],
  ['GET', /^\/agent-seed\/skills$/, null, 'w'],
]];

// What R1's guard looked each owner up as: handed in still, so R1's branch put back has what it read and is caught.
const ownerUsers = { [A]: 'u-a', [C]: 'u-c', 'an-old-spelling': '' };

function guard() {
  const g = routeGuardFor({
    classify:  (req) => req.caller,
    objectOf:  objectOwnerFor({ instance: async() => null }),
    ownerUser: async(owner) => (owner in ownerUsers ? ownerUsers[owner] : ''),
    tables:    () => tables,
    setting:   () => 'enforce',
  });

  return { g };
}

const nobody = (finish) => ({
  class: 'agent', names: [], admin: false, person: '', finish, namespace: 'dev-agents',
});
const adminC = {
  class: 'person', names: [C], admin: true, username: 'u-c', namespace: '',
};

test('an agent no record names gets the gate\'s 409 on a person\'s route, its pod routes still pass, and an unproven caller gets 401', async() => {
  const { g } = guard();
  const before = await g.check({ caller: nobody('needed') }, 'GET', '/strata/notes');

  assert.equal(before.status, 409);
  assert.equal(before.body.error, 'Workbench\'s data here is from before multi-user, and this version can\'t take it over yet. Nothing on this Rancher has been changed or deleted.');
  assert.equal((await g.check({ caller: nobody('setup') }, 'PUT', '/comment-style')).body.error, ROUTE_GUARD_UNFINISHED.setup);
  assert.equal((await g.check({ caller: nobody('needed') }, 'PATCH', `/prefs/${ A }`)).status, 409, 'before the object, so nothing is said of it');
  assert.equal(await g.check({ caller: nobody('needed') }, 'GET', '/agent-seed/skills'), null, 'class w is the pod\'s, whoever it is');
  // Finished, and still no record names it (a record deactivated): nobody's, which is no unfinished update.
  const after = await g.check({ caller: nobody('') }, 'GET', '/strata/notes');

  assert.equal(after.status, 403);
  assert.doesNotMatch(after.body.error, /isn't finished/);
  // Unproven stays 401, and an agent whose records could not be read is unknown, never told to finish.
  assert.equal((await g.check({ caller: { class: 'unproven', why: 'x', names: [], admin: false } }, 'GET', '/strata/notes')).status, 401);
  assert.equal(routeGuardRule({ ...nobody(''), admin: null }, routeGuardParse('p')).why, 'administrator unknown');
});

test('an administrator does not pass on another person\'s preferences or automation, nor on an owner that names no user', async() => {
  const { g } = guard();

  assert.equal((await g.check({ caller: adminC }, 'PATCH', `/prefs/${ A }`))?.status, 403);
  assert.equal((await g.check({ caller: adminC }, 'PUT', `/automations/${ A }/nightly`))?.status, 403);
  assert.equal(await g.check({ caller: adminC }, 'PATCH', `/prefs/${ C }`), null, 'their own');
  // The agent acts as its person, A: A's own pass, C's do not, however the agent was placed.
  const agentA = {
    class: 'agent', names: [A], admin: false, person: A, namespace: 'dev-agents',
  };

  assert.equal(await g.check({ caller: agentA }, 'PUT', `/automations/${ A }/nightly`), null);
  assert.equal((await g.check({ caller: agentA }, 'PATCH', `/prefs/${ C }`))?.status, 403);
  // R1's branch for an owner that names no Rancher user is gone in R2 (P2.15): such an object is somebody's, not the
  // administrator's. Mutation: R1's branch back (the guard looks the owner up, and an administrator passes when it names
  // no user), and this passes.
  assert.equal((await g.check({ caller: adminC }, 'PATCH', '/prefs/an-old-spelling'))?.status, 403);
});

/** server.mjs's conversationCreate, its refusal and the words, over a record per caller and the Rancher users. */
function creating({ agent, userList = users }) {
  const reached = [];
  // Since multi-user P3.4 whether a caller has a pod of their own (agentPodNamespaceOf) is the shipped routing's.
  const pods = serverPods();
  const fns = built({
    ...pods.stubs,
    conversationRequest: (body) => ({
      workspace: String(body.workspace || ''), from: String(body.from || ''), title: '', cli: '', launch: {}, context: '', prompt: '',
    }),
    wsDeletingNames:     () => new Set(),
    personOf:            async(req) => req.person,
    installationNamed:   async() => ({ metadata: { labels: { 'dev.rancher.io/owner': C } } }),
    locationSlug:        (from) => from,
    assistantCapToday:   async() => ({ ok: true }),
    launchOfAsk:         async() => {
      reached.push('launch');
      throw Object.assign(new Error('reached the launch'), { reached: true });
    },
    failure:              (status, message) => Object.assign(new Error(message), { status }),
    people:               { agent: async() => agent },
    meUsers:             { get: async() => ({ items: userList }) },
    PERSON_SCOPE_AGENT_POD,
    agentPlacesAdopted,
    LABEL_CLUSTER:       'dev.rancher.io/cluster',
  }, [pods.code, slice('conversationCreate')].join('\n'), ['conversationCreate']);

  return { ...fns, reached };
}

const recordA = {
  owner: A, userId: 'u-a', agentPod: PERSON_SCOPE_AGENT_POD, moved: [],
};
const recordC = {
  owner: C, userId: 'u-c', agentPod: '', moved: [],
};

test('phase 3 R2: decision 8\'s refusal is gone; every person with a record starts drawer, Ask and workspace conversations', async() => {
  const { conversationCreate, reached } = creating({ agent: recordA });

  assert.doesNotMatch(server, /function agentNotYours\(|function agentIsTheirs\(/, 'R2: decision 8 refusal removed');
  // A, the agent pod itself (whose person is A), and a proven workspace command of A's all get theirs made.
  await assert.rejects(conversationCreate({}, { person: recordA }), (e) => e.reached === true);
  // C's own workspace conversation runs in C's workspace pod, so it is not the agent's to refuse.
  await assert.rejects(conversationCreate({ workspace: 'lte-c' }, { person: recordC }), (e) => e.reached === true);
  // Something dev-api starts itself (no request) and a service caller (no person) are no person's to refuse.
  await assert.rejects(conversationCreate({}, null), (e) => e.reached === true);
  // C with a record: their drawer conversation and Ask are made, in their own pod (multi-user P3.4).
  for (const from of ['', 'assistant']) {
    await assert.rejects(conversationCreate({ from }, { person: recordC }), (e) => e.reached === true, from);
  }
  assert.equal(reached.length, 5);
});

/** server.mjs's GET /agent-seed/skills over a cluster `dev-skills` and each person's `dev-u-<id>/skills`. */
function seedSkills({ agent }) {
  const maps = {
    'dev-u-u-a/skills': { data: { 'skill__review-pr': 'A\'s review', 'file__review-pr__notes.md': 'A\'s notes' }, metadata: { resourceVersion: '7' } },
    'dev-u-u-c/skills': { data: { 'skill__review-pr': 'C\'s review', 'skill__c-only': 'C\'s own' }, metadata: { resourceVersion: '9' } },
  };
  const personDefaults = personDefaultsFor({
    cluster:       async() => null,
    clusterSkills: async() => ({ skills: { 'review-pr': 'the cluster\'s review', triage: 'the cluster\'s triage' }, files: {}, version: '3' }),
    own:           async(namespace, name) => maps[`${ namespace }/${ name }`] || null,
  });

  const store = aiSkillsStoreFor({
    k8s:               async() => {
      throw Object.assign(new Error('404'), { status: 404 });
    },
    namespace:         'dev-system',
    failure:           (status, message) => Object.assign(new Error(message), { status }),
    githubRaw:         async() => ({ text: async() => '0123456789ab' }),
    githubOwner:       async() => 'alice',
    ghRest:            async() => ({}),
    bakedSeed:         () => ({ 'CLAUDE.dev.md': 'shipped' }),
    skillOverridesFor: (person) => personDefaults.skillOverridesFor(person),
    defaultsPerson:    () => null,
    routeGuardCaller:  async(req) => req.caller,
    peopleAgent:       async() => agent,
    devSettingsFn:     () => ({ skillsRepo: 'org/skills' }),
  });

  // Override shippedSeed/aiSkillsFiles inputs via a real snapshot in k8s:
  const snapshot = {
    sha:         '0123456789abcdef',
    files:       {
      'layout.mjs':             'not a skill',
      'skills/review-pr/SKILL.md': 'shipped review',
      'skills/shipped/SKILL.md':   'shipped',
      'skills/repo/SKILL.md':      'the repository\'s',
    },
    automations: { defs: {} },
  };
  const snapStore = aiSkillsStoreFor({
    k8s:               async(p) => {
      if (p.endsWith('/dev-ai-skills')) {
        const zlib = await import('node:zlib');

        return { data: { 'snapshot.json.gz.b64': zlib.gzipSync(Buffer.from(JSON.stringify(snapshot))).toString('base64') } };
      }
      throw Object.assign(new Error('404'), { status: 404 });
    },
    namespace:         'dev-system',
    failure:           (status, message) => Object.assign(new Error(message), { status }),
    githubRaw:         async() => ({ text: async() => snapshot.sha }),
    githubOwner:       async() => 'alice',
    ghRest:            async() => ({}),
    bakedSeed:         () => ({ 'CLAUDE.dev.md': 'not a skill' }),
    skillOverridesFor: (person) => personDefaults.skillOverridesFor(person),
    defaultsPerson:    () => null,
    routeGuardCaller:  async(req) => req.caller,
    peopleAgent:       async() => agent,
    devSettingsFn:     () => ({ skillsRepo: 'org/skills' }),
  });

  void store;

  return snapStore.agentSeedSkills;
}

test('GET /agent-seed/skills holds the agent person\'s overrides and not C\'s; a workspace caller gets 403, proven or not', async() => {
  const agentSeedSkills = seedSkills({ agent: { ...recordA, moved: ['docs'] } });
  const answer = await agentSeedSkills({ caller: { class: 'agent' } });

  assert.deepEqual(answer, {
    'skills/review-pr/SKILL.md': 'A\'s review',
    'skills/review-pr/notes.md': 'A\'s notes',
    'skills/shipped/SKILL.md':   'shipped',
    'skills/repo/SKILL.md':      'the repository\'s',
    'skills/triage/SKILL.md':    'the cluster\'s triage',
  });
  assert.doesNotMatch(JSON.stringify(answer), /C's/);
  for (const caller of [
    { class: 'workspace', proof: null }, { class: 'workspace', proof: { person: A, origin: 'dev-shell' } }, { class: 'person' },
  ]) {
    await assert.rejects(agentSeedSkills({ caller }), (e) => e.status === 403 && /Only the agent pod/.test(e.message));
  }
  // Before Finish moved A's documents, and with no record naming the pod, it is the cluster's overrides alone.
  assert.equal((await seedSkills({ agent: recordA })({ caller: { class: 'agent' } }))['skills/review-pr/SKILL.md'], 'the cluster\'s review');
  assert.equal((await seedSkills({ agent: null })({ caller: { class: 'agent' } }))['skills/review-pr/SKILL.md'], 'the cluster\'s review');
});

test('the route is class w, so the agent pod calls it with no credential, and server.mjs no longer hands caller-class a standing owner', () => {
  assert.match(server, /\['GET', \/\^\\\/agent-seed\\\/skills\$\/, async\(m, url, body, req\) => agentSeedSkills\(req\), 'w'\],/);
  const wired = server.slice(server.indexOf('const callerClass = callerClassFor({'), server.indexOf('\n});\n', server.indexOf('const callerClass = callerClassFor({')));

  assert.doesNotMatch(wired, /standingOwner/);
  assert.match(wired, /agentPerson:/);
  // Phase 4 R2 (P4.11) closes S11 so networkPolicyInputs no longer computes browserOwner.
  assert.doesNotMatch(server, /browserOwner:/);
  assert.match(slice('treeLinksStanding'), /people\.agent\(\)/);
});
