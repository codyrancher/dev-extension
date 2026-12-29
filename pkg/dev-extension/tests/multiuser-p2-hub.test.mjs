// Multi-user phase 2's hub and lists per person (P2.6, S19; designs/multi-user/phase2-plan.md 2.5 and 2.6): each
// person's watch of a topic is their own, the topics shared in meaning keep one, and the conversation list, the guard
// and the credential asks say whose a row is by the same rule. server.mjs's own functions, sliced out as they ship.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeGuardFor } from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { credentialAskList } from '../dev-api/credential-asks.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { agentsListingKey } from '../dev-api/agents-listing.mjs';
import { openCapacity } from './capacity-open.mjs';
import { serverPods } from './server-pods-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';
const AGENT = 'local---u-admin';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function line(prefix) {
  const at = server.indexOf(`\n${ prefix }`) + 1;

  assert.ok(at > 0, `server.mjs has no ${ prefix }`);

  return server.slice(at, server.indexOf('\n', at));
}

function built(given, code, names) {
  const stubs = { capacity: openCapacity, ...given };
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** The hub's join, its watches in a Map, each loop's reads counted by key and never run. */
function hub() {
  const watches = new Map();
  const pumped = [];
  const { join } = built({
    watches,
    watchableEvery: () => 1000,
    pump:           (w) => pumped.push(w.key),
    scheduleWatch:  () => {},
    hubReadIn:      () => 0,
    watchDelay:     () => 1000,
    HUB_LINGER_MS:  1000,
  }, [line('const HUB_SHARED'), slice('hubKey'), slice('join')].join('\n'), ['join']);
  const client = (owner) => ({
    owner, req: { owner }, topics: new Set(), sent: [], send(text) {
      this.sent.push(text);
    },
  });

  return {
    watches, pumped, join, client,
  };
}

test('each person\'s topic is a watch of its own, read with their request; a shared topic is one watch (pm B3)', () => {
  const h = hub();
  const a = h.client(A);
  const c = h.client(C);

  for (const topic of ['/conversations', `/prefs/${ A }`, '/secrets/asks', '/vpn', '/agent-seed/rollout', '/registrar', '/system/health', '/live']) {
    h.join(a, topic);
    h.join(c, topic);
  }
  const of = (topic) => [...h.watches.values()].filter((w) => w.path === topic);

  // `/system/health` is per person since P3.7; `/registrar` is per person since Phase 5 so non-admins get caller-filtered snapshots.
  for (const topic of ['/conversations', '/secrets/asks', '/vpn', '/agent-seed/rollout', '/registrar', '/system/health']) {
    assert.equal(of(topic).length, 2, topic);
    assert.deepEqual(of(topic).map((w) => w.req.owner), [A, C], `${ topic }: each loop reads as its own subscriber`);
  }
  for (const topic of ['/live']) {
    assert.equal(of(topic).length, 1, topic);
    assert.equal(of(topic)[0].subs.size, 2);
  }
  // A query string does not make a shared topic personal.
  h.join(a, '/live?x=1');
  h.join(c, '/live?x=1');
  assert.equal(of('/live?x=1').length, 1);
});

test('HUB_SHARED is the plan\'s list, and each of its topics is answered without reading who asks', () => {
  const shared = built({}, line('const HUB_SHARED'), ['HUB_SHARED']).HUB_SHARED;

  // P4.2 made /browser/contexts and /github/signin per-person; P4.7 added /settings as a cluster-wide shared topic; Phase 5 made /registrar per-person for non-admin workspace isolation.
  assert.deepEqual([...shared].sort(), ['/live', '/settings', '/system/stats']);
  // Byte for byte the same answer to A and C: each route's handler takes no request, and what it calls reads no person.
  for (const topic of shared) {
    const pattern = `['GET', /^${ topic.replace(/\//g, '\\/') }$/, async() => `;
    const at = server.indexOf(pattern);

    assert.ok(at > 0, `${ topic } is served by a handler that takes no request`);
    const called = /^(\w+)\(\)/.exec(server.slice(at + pattern.length))?.[1];

    if (called && called !== 'systemHealth') {
      assert.doesNotMatch(slice(called), /personOf|personActing|callerRequest|ownerOfCaller|secretOwnerOf/, called);
    }
  }
});

/** Rows of every kind: stamped, a workspace's unstamped, a drawer's unstamped, an orphan's. */
const rows = {
  'p-lte-a-1': { id: 'p-lte-a-1', workspace: 'lte-a', owner: A, changedAt: '3' },
  'p-lte-a-2': { id: 'p-lte-a-2', workspace: 'lte-a', changedAt: '2' },
  'p-lte-c-1': { id: 'p-lte-c-1', workspace: 'lte-c', changedAt: '1' },
  'agent-1':   { id: 'agent-1', workspace: '', changedAt: '0' },
  'p-lte-x-1': { id: 'p-lte-x-1', workspace: 'lte-gone', changedAt: '0' },
};
const instances = {
  'lte-a': { metadata: { name: 'lte-a', labels: { 'dev.rancher.io/owner': A } } },
  'lte-c': { metadata: { name: 'lte-c', labels: { 'dev.rancher.io/owner': C } } },
};

function lists() {
  const people = {
    [A]:     { owner: A, names: [A, 'github---1'] },
    [C]:     { owner: C, names: [C] },
    [AGENT]: { owner: AGENT, names: [AGENT] },
  };

  // Since multi-user P3.4 a caller's own pod's rows are keyed by owner (listingPodOf): these people have no user id, so
  // every row here is the adopted pod's, as in phase 2.
  const pods = serverPods();

  return built({
    ...pods.stubs,
    agentsListingKey,
    conversationDoc: async() => ({ items: rows }),
    routeGuard:      { caller: async(req) => ({ admin: req.who === AGENT }) },
    personOf:        async(req) => people[req.who],
    kubeList:        () => ({ items: Object.values(instances) }),
    k8s:             async() => ({ items: [] }),
    INSTANCES:       '',
    people:          { agentOwner: async() => AGENT, people: async() => [] },
    freshness:       () => ({}),
    projectMembersState:                 { current: null },
    PERSON_RECORD_MOUNTS:                { users: '' },
    membersReadEnded:                    () => ({}),
    meUsers:                             { get: async() => [] },
    accessPeopleOwnerDisplayNames:       () => new Map(),
    accessPeopleResolveOwnerDisplayName: (o) => o,
    isDrawerConversationId:              (id) => /^agent/.test(String(id || '')),
    projectMembersCallerRole:            () => 'none',
  }, [pods.code, slice('conversationOwnersOf'), slice('conversationBefore'), slice('conversationsAnswer')].join('\n'), ['conversationsAnswer', 'conversationOwnersOf']);
}

test('the list shows each person their rows: stamped, their workspace\'s, and the drawer\'s for the agent pod\'s person', async() => {
  const { conversationsAnswer } = lists();
  const ids = async(who) => (await conversationsAnswer(new URL('http://x/conversations'), { who })).conversations.map((c) => c.id);

  assert.deepEqual(await ids(A), ['p-lte-a-1', 'p-lte-a-2']);
  assert.deepEqual(await ids(C), ['p-lte-c-1']);
  // The agent pod's person (an administrator here) has the drawer's, and the rows nobody owns.
  assert.deepEqual(await ids(AGENT), ['agent-1', 'p-lte-x-1']);
  // dev-api's own refresh, with no request, has every row.
  assert.equal((await conversationsAnswer(new URL('http://x/conversations'))).conversations.length, 5);
});

test('the guard says whose an unstamped row is by the list\'s rule, and C is kept out of A\'s at enforce', async() => {
  const { conversationOwnersOf } = lists();
  const ownerOf = await conversationOwnersOf();
  const of = objectOwnerFor({ instance: async(name) => instances[name] || null, row: async(id) => rows[id] || null, agent: async() => AGENT });

  for (const id of ['p-lte-a-1', 'p-lte-a-2', 'p-lte-c-1', 'agent-1']) {
    assert.equal((await of('conv', id)).owner, ownerOf(rows[id]), id);
  }
  const g = routeGuardFor({
    classify:  (req) => req.caller,
    objectOf:  of,
    ownerUser: async(owner) => owner.slice('local---'.length),
    tables:    () => [[
      ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/screen$/, null, 'p:conv1'],
      ['GET', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, null, 'p:prefs1'],
    ]],
    setting:          () => 'enforce',
    workspaceSetting: () => '',
    shape:            (p) => p,
    log:              () => {},
  });
  const person = (owner) => ({
    caller: {
      class: 'person', names: [owner], admin: false, username: owner.slice('local---'.length), namespace: '',
    },
  });

  assert.equal(await g.check(person(A), 'GET', '/conversations/p-lte-a-2/screen'), null);
  assert.equal((await g.check(person(C), 'GET', '/conversations/p-lte-a-2/screen'))?.status, 403);
  assert.equal((await g.check(person(C), 'GET', '/conversations/agent-1/screen'))?.status, 403, 'the drawer is the agent pod\'s person\'s');
  assert.equal((await g.check(person(C), 'GET', `/prefs/${ A }`))?.status, 403);
  assert.equal(await g.check(person(C), 'GET', `/prefs/${ C }`), null);
  // A join is checked as the GET it stands for: C's subscription to A's preferences is answered `{ t, e }`.
  const sent = [];
  const { joinGuarded } = built({
    routeGuard: { topic: (req, p) => g.check(req, 'GET', p), enforcing: () => true },
    join:       () => sent.push('joined'),
    hubKey:     (client, p) => p,
  }, slice('joinGuarded'), ['joinGuarded']);
  const subscribe = async(who, topic) => {
    joinGuarded({
      req: person(who), topics: new Set(), alive: true, send: (text) => sent.push(JSON.parse(text)),
    }, topic);
    await new Promise((resolve) => setTimeout(resolve, 10));
  };

  await subscribe(C, `/prefs/${ A }`);
  await subscribe(C, `/prefs/${ C }`);
  assert.deepEqual(sent.map((s) => (typeof s === 'string' ? s : Object.keys(s).sort().join())), ['e,t', 'joined']);
});

test('a page already open hears nothing more of what its person may not see anymore, and only by a certain no', async() => {
  const rights = { admin: false, user: true };
  let role = 'viewer';
  let row = async() => rows['p-lte-a-1'];
  const g = routeGuardFor({
    classify: async() => (rights.fails ? Promise.reject(new Error('timed out')) : {
      class: 'person', names: [C], username: 'u-c', namespace: '', ...rights,
    }),
    objectOf:    objectOwnerFor({ instance: async(name) => instances[name] || null, row: (...a) => row(...a) }),
    shareRoleOf: () => role,
    tables:      () => [[['GET', /^\/conversations\/(p-[a-z0-9-]+-\d+)$/, null, 'p:conv1'], ['GET', /^\/conversations$/, null, 'p']]],
    setting:     () => 'enforce',
  });
  const h = hub();
  const { hubAskAgain } = built({ watches: h.watches, routeGuard: g, HUB_LINGER_MS: 0 }, [slice('leave'), slice('hubAskAgain')].join('\n'), ['hubAskAgain']);
  const c = h.client(C);
  const watched = async() => {
    await hubAskAgain();

    return [...c.topics].map((key) => key.split('\0')[1]);
  };
  const [list, one] = ['/conversations', '/conversations/p-lte-a-1'];

  h.join(c, list);
  h.join(c, one);
  assert.deepEqual(await watched(), [list, one]);
  // Not told: nothing is taken, and what their request is read as stays.
  role = '';
  for (const unknown of [{ admin: null }, { user: null }, { fails: true }]) {
    Object.assign(rights, unknown);
    assert.deepEqual(await watched(), [list, one], JSON.stringify(unknown));
    Object.assign(rights, { admin: false, user: true, fails: false });
  }
  assert.equal((await g.caller(c.req)).user, true);
  // Gone, not taken.
  row = async() => null;
  instances['lte-a-kept'] = instances['lte-a'];
  delete instances['lte-a'];
  assert.deepEqual(await watched(), [list, one]);
  instances['lte-a'] = instances['lte-a-kept'];
  delete instances['lte-a-kept'];
  assert.deepEqual(await watched(), [list]);
  assert.deepEqual(c.sent.map((text) => JSON.parse(text)), [{ t: one, e: 'no such conversation here, or not yours' }]);
  rights.user = false;
  assert.deepEqual(await watched(), []);
  assert.equal(g.recent().count, 0, 'asked by Workbench, so it is no refusal to count');
  assert.match(server, /setInterval\(\(\) => hubAskAgain\(\)\.catch\([^\n]*\), ACCESS_PEOPLE_REVOKE_EVERY_MS\);/);
});

test('C\'s POST /conversations into A\'s workspace is 403; into C\'s own it goes on', async() => {
  const went = Object.assign(new Error('went on'), { status: 0 });
  const { conversationCreate } = built({
    conversationRequest: (body) => body,
    wsDeletingNames:     () => new Set(),
    personOf:            async(req) => ({ owner: req.who, names: [req.who] }),
    installationRead:    async(name) => (name === 'lte-unread' ? Promise.reject(new Error('the apiserver did not answer')) : instances[name] || null),
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    locationSlug:        () => 'chat',
    launchOfAsk:         async() => {
      throw went;
    },
    agentPlacesAdopted,
    LABEL_CLUSTER:       'dev.rancher.io/cluster',
    // A and C are administrators here; since phase 3's N=42 a workspace nobody owns is an administrator's alone.
    routeGuard:               { caller: async(req) => ({ class: 'person', admin: req.admin !== false }) },
    projectMembersCallerRole: () => 'none',
    projectMembersState:      { current: null },
  }, [slice('workspaceRoleOf'), slice('conversationCreate')].join('\n'), ['conversationCreate']);
  const refused = await conversationCreate({ workspace: 'lte-a', cli: 'claude' }, { who: C }).catch((e) => e);

  assert.equal(refused.status, 403);
  assert.equal(refused.message, 'This workspace isn\'t yours.');
  assert.equal(await conversationCreate({ workspace: 'lte-c', cli: 'claude' }, { who: C }).catch((e) => e), went);
  assert.equal(await conversationCreate({ workspace: 'lte-a', cli: 'claude' }, { who: A }).catch((e) => e), went);
  // An administrator either: a workspace that could not be read was taken for nobody's, which is theirs to start in.
  const unread = await conversationCreate({ workspace: 'lte-unread', cli: 'claude' }, { who: C }).catch((e) => e);

  assert.deepEqual([unread.status, unread.message], [503, 'Workbench could not check whose workspace this is. Try again in a moment.']);
  // dev-api's own (no request) and a workspace nobody owns go on as before.
  assert.equal(await conversationCreate({ workspace: 'lte-a', cli: 'claude' }).catch((e) => e), went);
  assert.equal(await conversationCreate({ workspace: 'lte-live', cli: 'claude' }, { who: C }).catch((e) => e), went);
  assert.equal((await conversationCreate({ workspace: 'lte-live', cli: 'claude' }, { who: C, admin: false }).catch((e) => e)).status, 403);
});

test('the credential asks: each person sees theirs, by any of their names; the route hands the person\'s names', () => {
  const at = new Date().toISOString();
  const asks = [{ service: 'jira', owner: A, at }, { service: 'github', owner: 'github---1', at }, { service: 'jira', owner: C, at }];

  assert.deepEqual(credentialAskList(asks, Date.now(), [A, 'github---1']).asks.map((a) => a.service), ['jira', 'github']);
  assert.deepEqual(credentialAskList(asks, Date.now(), [C]).asks.map((a) => a.owner), [C]);
  assert.equal(credentialAskList(asks, Date.now()).asks.length, 3, 'dev-api\'s own check sees every ask');
  assert.match(server, /return credentialAskList\(credentialAsks, Date\.now\(\), \[person\?\.owner, \.\.\.\(person\?\.names \|\| \[\]\)\]\.filter\(Boolean\)\);/);
});
