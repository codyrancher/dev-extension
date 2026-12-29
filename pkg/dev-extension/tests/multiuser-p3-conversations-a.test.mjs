// Multi-user phase 3, P3.4 (designs/multi-user/phase3-plan.md, 2.5, and 2.1's waiting conversation, rev 1), A's half
// (C's modules are in multiuser-p3-conversations.test.mjs): server.mjs's wiring of agents-api.mjs's one supervisor per pod and agents-listing.mjs's merge. A conversation id is
// resolved in the caller's own pod alone; a stopped pod is never exec'd and its conversations rest; an automation runs
// in its owner's pod, started first; GET /me/agent's busy reads each pod's listing; a waiting conversation is listed in
// its owner's list alone; and, end to end in the rig, the idle stop and the automatic restart fire from the listing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { conversationProject } from '../conversation-id.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { projectMembersLost } from '../dev-api/project-members.mjs';
import {
  personPodNamespace, personPodBusy, personPodIdle, personPodObjects, personPodActions, personPodDeployment, personPodTreesOf, personPodWaits,
  personPodWaitingAdd, PERSON_POD_ANNOTATIONS, PERSON_POD_IDLE_MS,
} from '../dev-api/person-pod.mjs';
import {
  agentsListingApply, agentsListingEmpty, agentsListingKey, agentsListingMerge, agentsListingOne, agentsListingReborn, agentsListingRow,
  agentsListingState, agentsListingTurns, agentsListingUnseen,
} from '../dev-api/agents-listing.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { personIdNamespace, personIdOf } from '../person-id.mjs';
import { openCapacity } from './capacity-open.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** A `const name = singleFlight(async() => { ... });` of server.mjs's, as a plain async function. */
function sliceFlight(name) {
  const start = server.indexOf(`const ${ name } = singleFlight(`);
  const end = server.indexOf('\n});\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 5);
}

function built(given, code, names) {
  const stubs = { capacity: openCapacity, ...given };
  const keys = Object.keys(stubs);
  const list = [names].flat();

  // eslint-disable-next-line no-new-func
  const made = new Function(...keys, `${ code }\nreturn { ${ list.join(', ') } };`)(...keys.map((k) => stubs[k]));

  return Array.isArray(names) ? made : made[names];
}

const ADOPTED = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', state: 'active', names: ['local---u-a'],
};
const C = {
  owner: 'local---u-c', userId: 'u-c', agentPod: '', state: 'active', names: ['local---u-c'],
};
const E = {
  owner: 'local---u-e', userId: 'u-e', agentPod: '', state: 'active', names: ['local---u-e'],
};
// Before Finish nobody has a record: phase 2 ran everyone in the adopted pod, and so does phase 3.
const NO_RECORD = { owner: 'local---u-d', userId: 'u-d', record: false };
const NS_C = personPodNamespace(C);
const NS_E = personPodNamespace(E);
const ROOT = '/var/lib/rancher/dev-extension';
const TREES = '/var/lib/rancher/dev-workspaces';
const SEED = { data: { 'person-boot.sh': 'echo boot', 'shell.sh': 'echo shell' } };

/** A pod's held list as agents-api would have it answer `/conversations`. */
function heldOf(records, rev = 5) {
  return agentsListingApply(agentsListingEmpty(), {
    ok: true, rev, at: '2026-12-11T12:00:00Z', conversations: records, full: true,
  }).held;
}
const record = (id, state, extra = {}) => ({
  id, rev: 1, state, alive: state !== 'none', at: '2026-12-11T11:59:00Z', transcript: '', born: '2026-12-11T10:00:00Z', title: `FAKE ${ id }`, ...extra,
});

/** A fake agents-api client: what it was asked, and from which pod. */
function client(pod, asked) {
  return {
    call:      async(route) => (asked.push([pod, 'call', route]), { ok: true, pod, route }),
    write:     async(route, payload) => (asked.push([pod, 'write', route]), { ok: true, pod, route, payload }),
    patiently: async(route, fn) => fn(),
  };
}

/** server.mjs's resolution of a conversation id, built with `acting` as the person the code runs for. */
function resolver({ acting, doc = { items: {} }, held = agentsListingEmpty(), pods = new Map() }) {
  const asked = [];
  const clients = new Map();
  const made = built({
    personPodNamespace,
    agentPlacesAdopted,
    agentGate:      { check: () => {} },
    failure:        (status, message) => Object.assign(new Error(message), { status }),
    agentsApiOwn:   { of: (owner, namespace) => clients.get(namespace) || clients.set(namespace, client(namespace, asked)).get(namespace) },
    agentsApiClient: client('adopted', asked),
    partsPerson:     () => acting.person,
    personOf:        async() => acting.person,
    conversationDoc: async() => doc,
    agentsHeld:      held,
    agentsHeldPods:  pods,
    agentsListingEmpty,
    agentsListingKey,
    conversationProject,
  }, ['agentPodNamespaceOf', 'agentsApiFor', 'agentsApiHere', 'agentsApi', 'agentsApiWrite', 'listingPodOf', 'agentsHeldFor', 'conversationRowFor',
    'conversationGuardRow', 'conversationGuardMayHold'].map(slice).join('\n'), ['agentsApi', 'agentsApiWrite', 'agentsApiFor', 'agentsHeldFor', 'conversationRowFor', 'conversationGuardRow', 'listingPodOf']);

  return { ...made, asked };
}

test('two pods each hold agent-1: a person\'s read and write of it reach their own pod, and the guard judges it there', async() => {
  const acting = { person: ADOPTED };
  const doc = {
    items: {
      'agent-1':                                     { id: 'agent-1', owner: ADOPTED.owner, title: 'FAKE the adopted pod\'s' },
      [agentsListingKey('agent-1', C.owner)]:        { id: 'agent-1', owner: C.owner, title: 'FAKE C\'s own' },
    },
  };
  const pods = new Map([[C.owner, { namespace: NS_C, held: heldOf([record('agent-1', 'working')]), readAt: Date.now() }]]);
  const adoptedHeld = heldOf([record('agent-1', 'idle', { title: 'FAKE the adopted pod\'s' })]);
  const r = resolver({
    acting, doc, held: adoptedHeld, pods,
  });

  await r.agentsApi('/conversations/read?id=agent-1');
  await r.agentsApiWrite('/conversations/end', { id: 'agent-1' });
  acting.person = C;
  await r.agentsApi('/conversations/read?id=agent-1');
  await r.agentsApiWrite('/conversations/end', { id: 'agent-1' });
  acting.person = NO_RECORD;
  await assert.rejects(async() => r.agentsApi('/conversations/read?id=agent-1'), (e) => e.status === 409 && /no pod of its own/.test(e.message), 'R2: a caller with no record never falls back to the adopted pod');
  assert.deepEqual(r.asked, [
    ['adopted', 'call', '/conversations/read?id=agent-1'], ['adopted', 'write', '/conversations/end'],
    [NS_C, 'call', '/conversations/read?id=agent-1'], [NS_C, 'write', '/conversations/end'],
  ], 'the adopted person\'s in the adopted pod; C\'s in dev-u-u-c alone; no-record refused');

  // Its row and its held record, by the same rule.
  assert.equal((await r.conversationRowFor(C, 'agent-1')).title, 'FAKE C\'s own');
  assert.equal((await r.conversationRowFor(ADOPTED, 'agent-1')).title, 'FAKE the adopted pod\'s');
  assert.equal(r.agentsHeldFor(C).conversations.get('agent-1').state, 'working');
  assert.equal(r.agentsHeldFor(ADOPTED).conversations.get('agent-1').state, 'idle');

  // The guard (object-owner.mjs, given the caller since P3.4): C's agent-1 is C's, even before it is listed; the
  // adopted pod's is its stamped owner's, and C never reaches it.
  const of = objectOwnerFor({ instance: async() => null, row: (id, caller) => r.conversationGuardRow(caller, id), agent: async() => ADOPTED.owner });

  assert.equal((await of('conv', 'agent-1', undefined, C)).owner, C.owner);
  assert.equal((await of('conv', 'agent-9', undefined, C)).owner, C.owner, 'its own pod answers for an id it does not hold');
  assert.equal((await of('conv', 'agent-1', undefined, ADOPTED)).owner, ADOPTED.owner);
  assert.equal((await of('conv', 'agent-1', undefined, NO_RECORD)).owner, ADOPTED.owner, 'phase 2\'s rule before a record');
  assert.match(fs.readFileSync(path.join(PKG, 'dev-api', 'route-guard.mjs'), 'utf8'), /objectOf\(parsed\.object, found\.match\[parsed\.group\], found\.match\[parsed\.group \+ 1\], acting\)/);

  // Every way in names the caller's pod: no route reaches the adopted pod's client by name.
  assert.doesNotMatch(server, /agentsApiClient\.(relay|upgrade)\(/);
  assert.match(slice('serveTerminal'), /await agentsApiUpgrade\(req, /);
  assert.match(slice('serveChat'), /await agentsApiUpgrade\(req, /);
  assert.match(slice('agentsApiUpgrade'), /const own = await agentsApiOf\(req\)\.catch\(\(e\) => e\);[\s\S]*?own\.upgrade\(/);
  assert.match(slice('serveAgentsApi'), /const own = await agentsApiOf\(req\)\.catch\(\(e\) => e\);[\s\S]*?own\.relay\(/);
  assert.match(slice('agentsApiWrite'), /return agentsApiHere\(\)\.write\(/);
  // Mutation: resolve by id alone (agentsApiFor answers agentsApiClient) - the first deepEqual fails.
});

test('a stopped pod is never exec\'d or asked, and its conversations list as resting', async() => {
  const execs = [];
  const running = new Map([[NS_C, { at: Date.now(), running: false }], [NS_E, { at: Date.now(), running: true }]]);
  const podIn = (namespace) => ({ metadata: { namespace, name: 'agent-x' } });
  const loops = built({
    agentPod:           async() => podIn('dev-agents'),
    agentPodIn:         async(namespace) => podIn(namespace),
    people:             { people: async() => [ADOPTED, C, E] },
    personPodRunning:   running,
    personPodNamespace,
    podExec:            async(namespace, name, container, cmd) => (execs.push([namespace, cmd.at(-1)]), `REAPED 1 ${ namespace === NS_E ? 2 : 3 }\nSWEPT 0 1`),
    AGENT_CONTAINER:    'agent',
  }, ['agentPodsRunning', 'agentPodNamespaceOf', 'askAgentSessions', 'reapTerminalClients', 'agentPodsSum'].map(slice).join('\n'), ['agentPodsRunning', 'reapTerminalClients']);

  assert.deepEqual((await loops.agentPodsRunning()).map((p) => p.metadata.namespace), ['dev-agents', NS_E]);
  assert.deepEqual(await loops.reapTerminalClients(), { stuck: 2, idle: 5 }, 'each running pod\'s, added up');
  assert.deepEqual(execs, [['dev-agents', 'reap-clients'], [NS_E, 'reap-clients']], 'nothing in C\'s stopped pod');
  assert.match(sliceFlight('restIdle'), /for \(const pod of await agentPodsRunning\(\)\)/);

  // The listing reads E's pod on the floor, and never C's.
  const asked = [];
  const pods = new Map([[C.owner, { namespace: NS_C, held: heldOf([record('agent-1', 'working')]), readAt: 0 }]]);
  const listing = built({
    people:          { people: async() => [ADOPTED, C, E], byOwner: async(owner) => [ADOPTED, C, E].find((p) => p.owner === owner) },
    personPodRunning: running,
    personPodNamespace,
    agentsApiOwn:    {
      of: (owner, namespace) => ({
        call: async(route) => (asked.push([namespace, route]), { ok: true, rev: 9, conversations: [record('agent-2', 'idle')] }),
      }),
    },
    agentsHeldPods:  pods,
    agentsHeld:      heldOf([record('agent-1', 'idle')]),
    agentsListingEmpty,
    agentsListingApply,
    agentsListingOne,
    personIdNamespace,
    personIdOf,
  }, ['agentPodNamespaceOf', 'personPodListings', 'listingPods', 'listingUnheard', 'personPodDown'].map(slice).join('\n'), ['personPodListings', 'listingPods', 'listingUnheard']);

  await listing.personPodListings(true, new Map());
  assert.deepEqual(asked, [[NS_E, '/conversations']]);
  const merged = agentsListingMerge(listing.listingPods());
  const cs = merged.find((m) => m.key === agentsListingKey('agent-1', C.owner));

  assert.deepEqual([cs.resting, cs.alive, cs.state, cs.owner], [true, false, 'idle', C.owner], 'C\'s last heard, resting');
  assert.equal(merged.find((m) => m.key === 'agent-1').state, 'idle', 'the adopted pod\'s own agent-1 beside it');
  assert.equal(merged.find((m) => m.key === agentsListingKey('agent-2', E.owner)).owner, E.owner);
  // A pod this process never heard: its rows are not gone, and rest when it is known to be stopped.
  pods.delete(C.owner);
  assert.equal(listing.listingUnheard(C.owner), 'stopped');
  assert.equal(listing.listingUnheard(E.owner), '');
  // One not looked at yet (personPodRunningNow's `guess`, N=45) is not known to be stopped.
  running.set(NS_C, { at: Date.now(), running: false, guess: true });
  assert.equal(listing.listingUnheard(C.owner), 'unknown');
  // Mutation: exec anyway (agentPodsRunning without the running test) - the first deepEqual fails.
});

/** server.mjs's fold, with its document in memory: what `absorb` writes. */
function fold() {
  const written = [];
  let held = { v: 1, items: {} };
  const absorb = built({
    conversationDoc:     async() => held,
    listingDocHeld:      false,
    agentsListingRow,
    agentsListingReborn,
    agentsListingState,
    agentsListingUnseen,
    watch:               { first: false },
    hookGap:             () => null,
    SETTLED:             new Set(['input', 'idle', 'finished']),
    detailOf:            (row, root, sessions) => ({ said: `FAKE read in ${ sessions }`, question: null }),
    agentRootOf:         (pod) => (pod ? `/dev-users/${ personIdOf(pod) }` : '/agent-workspace'),
    ITEM_CAP:            400,
    GONE_TTL_MS:         6 * 3600_000,
    writeConversations:  async(doc) => {
      held = doc;
      written.push(doc);
    },
    console:             { log: () => {} },
  }, [slice('absorb'), slice('foldOne')].join('\n'), 'absorb');

  return { absorb, doc: () => held };
}

test('the fold keeps each pod\'s agent-1 apart, reads each from its own home, and ends a person\'s only once their pod is heard', async() => {
  const f = fold();
  const pods = (cHeld, running = true) => agentsListingMerge([
    { owner: '', held: heldOf([record('agent-1', 'idle')]), adopted: true },
    ...(cHeld ? [{ owner: C.owner, held: cHeld, running }] : []),
  ]);

  await f.absorb(pods(heldOf([record('agent-1', 'working')])), 'agent-x', 0, Date.now());
  const key = agentsListingKey('agent-1', C.owner);

  assert.deepEqual(Object.keys(f.doc().items).sort(), ['agent-1', key]);
  assert.equal(f.doc().items['agent-1'].state, 'idle');
  assert.deepEqual([f.doc().items[key].state, f.doc().items[key].owner], ['working', C.owner]);
  assert.equal(f.doc().items['agent-1'].said, 'FAKE read in /agent-workspace/sessions');

  // C's pod unheard (a dev-api restart): its row stays; known stopped: it rests; heard without it: it ended.
  await f.absorb(pods(null), 'agent-x', 0, Date.now(), () => 'unknown');
  assert.equal(f.doc().items[key].state, 'working');
  await f.absorb(pods(null), 'agent-x', 0, Date.now(), () => 'stopped');
  assert.deepEqual([f.doc().items[key].state, f.doc().items[key].resting, f.doc().items[key].alive], ['idle', true, false]);
  await f.absorb(pods(heldOf([], 7)), 'agent-x', 0, Date.now(), () => '');
  assert.equal(f.doc().items[key].state, 'gone');
  assert.equal(f.doc().items['agent-1'].state, 'idle', 'the adopted pod\'s agent-1 is not C\'s');
  // Mutation: key the fold by row.id - the first keys line fails.
});

test('an automation run goes to its owner\'s pod, started first; its stop goes there too', async() => {
  const applied = [];
  let up = false;
  const podOf = (namespace) => ({ metadata: { namespace, name: 'agent-x' } });
  const runs = built({
    personPodNamespace,
    agentPodOf:       async(person) => (agentPlacesAdopted(person) ? podOf('dev-agents') : up ? podOf(NS_C) : null),
    personPodApply:   async(person, how) => {
      applied.push([person.owner, how]);
      up = true;
    },
    AUTO_POD_WAIT_MS: 60_000,
    setTimeout:       (fn) => fn(),
    autoPath:         () => (current === C ? '/dev-users/u-c/automations' : '/var/lib/workspaces/.automations'),
    agentRootOf:      (pod) => (pod ? `/dev-users/${ personIdOf(pod) }` : '/agent-workspace'),
    listingPodOf:     (person) => (person === C ? C.owner : ''),
    AGENT_PREFIX:     '/workspace/',
    AUTO_DIR_IN_AGENT: '/workspaces/.automations',
  }, ['agentPodNamespaceOf', 'autoPodFor', 'autoDirInPod'].map(slice).join('\n'), ['autoPodFor', 'autoDirInPod']);
  let current = C;

  assert.equal((await runs.autoPodFor(C)).metadata.namespace, NS_C);
  assert.deepEqual(applied, [[C.owner, { start: true }]], 'started, being stopped');
  assert.equal(runs.autoDirInPod(C), '/workspace/automations', 'its folder as their pod sees their home');
  current = ADOPTED;
  assert.equal((await runs.autoPodFor(ADOPTED)).metadata.namespace, 'dev-agents');
  assert.equal(runs.autoDirInPod(ADOPTED), '/workspaces/.automations');
  assert.equal(applied.length, 1, 'the adopted pod is never started here');

  const start = slice('startAutoRun');

  assert.match(start, /const pod = await autoPodFor\(partsPerson\(\)\);/);
  assert.match(start, /const there = `\$\{ autoDirInPod\(partsPerson\(\)\) \}\/runs\/\$\{ run\.id \}`;/);
  assert.doesNotMatch(start, /agentIsTheirs|AUTO_NOT_THEIRS/, 'R2: decision 2 refusal is gone');
  const stop = slice('stopAutoRun');

  assert.match(stop, /const pod = await agentPodOf\(partsPerson\(\)\);/);
  assert.match(stop, /'P="\$1\/runs\/\$2\/"; pkill -TERM -f "\$P"; sleep 2; pkill -KILL -f "\$P"; echo ok', 'stop', autoDirInPod\(partsPerson\(\)\), id,/);
  // Mutation: the adopted pod (agentPodOf(null)) - the first line fails.
});

test('GET /me/agent\'s busy reads the person\'s own pod\'s listing: working and asking, with titles; unread or stale is unknown', async() => {
  const pods = new Map();
  const { personPodConversations } = built({ agentsHeldPods: pods, agentsListingTurns, AGENTS_LISTING_FLOOR_MS: 60_000 }, `${ slice('agentsListHeard') }\n${ slice('personPodConversations') }`, ['personPodConversations']);

  assert.equal(await personPodConversations(C), null, 'never heard');
  pods.set(C.owner, {
    namespace: NS_C,
    held:      heldOf([record('p-ws-one-1', 'working', { title: 'FAKE build' }), record('agent-2', 'input', { title: 'FAKE a question' }), record('agent-3', 'idle')]),
    readAt:    Date.now(),
  });
  const busy = personPodBusy({ conversations: await personPodConversations(C), runs: [] });

  assert.equal(busy.known, true);
  assert.deepEqual(busy.items.map((i) => [i.id, i.state, i.title]).sort(), [['agent-2', 'asking', 'FAKE a question'], ['p-ws-one-1', 'working', 'FAKE build']]);
  assert.equal(await personPodConversations(E), null, 'another person\'s pod is not theirs');
  pods.get(C.owner).readAt = Date.now() - 4 * 60_000;
  assert.equal(await personPodConversations(C), null, 'three floors without a read: not known');
  // Mutation: drop `asking` (agentsListingTurns or personPodBusy without `input`) - the items line fails.
});

test('a waiting conversation is made in its person\'s pod, listed `waiting` in their list alone, and its tab\'s close drops it', async() => {
  // C's pod runs with ws-one only; C asks for a conversation in ws-two.
  const live = personPodDeployment({
    userId: 'u-c', nodeRoot: ROOT, treesRoot: TREES, trees: ['ws-one'], replicas: 1,
  });
  const waiting = [];
  const started = [];
  const applied = [];
  const stamped = [];
  const failure = (status, message) => Object.assign(new Error(message), { status });
  const create = (person) => built({
    conversationRequest:    (body) => ({
      workspace: body.workspace, from: '', title: '', cli: '', launch: null, context: '', prompt: body.prompt || '', start: true, prepare: false, by: '',
    }),
    wsDeletingNames:        () => new Set(),
    personOf:               async() => person,
    agentIsTheirs:          (p) => p.agentPod === 'dev-agents/agent',
    personPodNamespace,
    agentNotYours:          async() => 'not yours',
    workspaceRoleOf:        async(req, name) => ({ role: 'owner', inst: { metadata: { name, labels: { 'dev.rancher.io/owner': person.owner } } } }),
    agentPlacesAdopted:     (p) => p.agentPod === 'dev-agents/agent',
    LABEL_CLUSTER:          'dev.rancher.io/cluster',
    locationSlug:           () => '',
    assistantCapToday:      async() => ({ ok: true }),
    launchOfAsk:            async() => ({ cli: 'claude' }),
    personPodLook:          async() => ({ deployment: live, state: { state: 'running' } }),
    personPodWaits,
    newConversation:        async({ workspace }) => ({ id: workspace ? `p-${ workspace }-1` : 'agent-1', title: '' }),
    assistantAskMade:       () => {},
    stageContext:           async() => {},
    queueFirstMessage:      async(id, text) => text,
    endHeldConversation:    async() => true,
    conversationsRing:      () => {},
    markOrigin:             async() => {},
    personPodWaiting:       async(p, change) => waiting.splice(0, waiting.length, ...change(waiting)),
    personPodWaitingAdd,
    personPodApply:         async(p, how) => applied.push([p.owner, how]),
    conversationPrepare:    async() => true,
    conversationPaneStart:  async(id) => started.push(id),
    paneStartStatus:        () => 502,
    conversationsListFresh: async() => {},
    conversationOwnersSet:  async(owners) => stamped.push(owners),
    failure,
  }, [slice('agentPodNamespaceOf'), slice('conversationWaits'), slice('conversationStartedAdapter'), slice('conversationCreate')].join('\n'), 'conversationCreate');

  const answer = await create(C)({ workspace: 'ws-two', prompt: 'FAKE set it up' }, {});

  assert.deepEqual([answer.id, answer.waiting, answer.started], ['p-ws-two-1', true, false]);
  assert.deepEqual(waiting.map((w) => [w.id, w.workspace, w.message]), [['p-ws-two-1', 'ws-two', 'FAKE set it up']]);
  assert.deepEqual(started, [], 'never started now');
  assert.deepEqual(applied, [[C.owner, undefined]], 'the pod is asked to restart now, if nothing of theirs runs');
  assert.deepEqual(stamped, [], 'no stamp on the adopted pod\'s row of the same id');
  // A mounted workspace starts at once, and a drawer conversation is theirs to make in their own pod.
  assert.equal((await create(C)({ workspace: 'ws-one' }, {})).started, true);
  assert.equal((await create(C)({}, {})).started, true);
  assert.deepEqual(started, ['p-ws-one-1', 'agent-1']);
  // The adopted person's pod mounts every workspace: nothing waits, and their row is stamped as in phase 2.
  assert.equal((await create(ADOPTED)({ workspace: 'ws-two' }, {})).started, true);
  assert.deepEqual(stamped, [{ 'p-ws-two-1': ADOPTED.owner }]);

  // Listed: in C's own list as `waiting`, and in nobody else's.
  const doc = {
    items: {
      [agentsListingKey('p-ws-two-1', C.owner)]: { id: 'p-ws-two-1', owner: C.owner, workspace: 'ws-two', state: 'none', changedAt: '2026-12-11T12:00:00Z' },
      'p-ws-two-1':                              { id: 'p-ws-two-1', owner: ADOPTED.owner, workspace: 'ws-two', state: 'idle', changedAt: '2026-12-11T11:00:00Z' },
    },
  };
  const answerFor = (person) => built({
    conversationDoc:      async() => doc,
    routeGuard:           { caller: async() => ({ admin: false }) },
    personOf:             async() => person,
    conversationOwnersOf: async() => (row) => row.owner,
    personPodWaitingOf:   async(p) => new Set(p === C ? waiting.map((w) => w.id) : []),
    agentsListingKey,
    personPodNamespace,
    freshness:                           () => ({}),
    fs,
    path,
    projectMembersState:                 { current: null },
    PERSON_RECORD_MOUNTS:                { users: '' },
    membersReadEnded:                    () => ({}),
    meUsers:                             { get: async() => [] },
    people:                              { people: async() => [] },
    accessPeopleOwnerDisplayNames:       () => new Map(),
    accessPeopleResolveOwnerDisplayName: (o) => o,
    isDrawerConversationId:              (id) => /^agent/.test(String(id || '')),
    projectMembersCallerRole:            () => 'none',
  }, [slice('agentPodNamespaceOf'), slice('listingPodOf'), slice('conversationsAnswer')].join('\n'), 'conversationsAnswer')(new URL('http://dev-api/conversations'), {});

  assert.deepEqual((await answerFor(C)).conversations.map((c) => [c.owner, c.state]), [[C.owner, 'waiting']]);
  assert.deepEqual((await answerFor(ADOPTED)).conversations.map((c) => [c.owner, c.state]), [[ADOPTED.owner, 'idle']], 'not in anyone else\'s');

  // Closing its tab drops it (conversationRest and conversationEnd), so it is never started.
  assert.match(slice('conversationRest'), /await conversationUnwait\(id\);/);
  assert.match(slice('conversationEnd'), /await conversationUnwait\(id\);/);
  assert.match(slice('conversationUnwait'), /await personPodWaitingClosed\(person, id\);/);
  // And once the pod runs with its tree, it is started there, as its person.
  assert.match(slice('personPodConversationStart'), /people\.run\(person, async\(\) => \{\n {4}await conversationPaneStart\(entry\.id, '', \{ patient: true \}\);/);
  // Mutation: list it nowhere until it starts (no `waiting` overlay) - the first listing line fails. Mutation: start it
  // at once (no `!waiting` on the start) - the `started` line fails.
});

/** C's pod, end to end in the rig: the listing feeds the minute's tick, which sends what person-pod.mjs decides. `there` is whose each workspace is. */
function cluster({
  trees = ['ws-one'], liveTrees = ['ws-one'], since = Date.now() - 3 * 3600_000, there = {},
} = {}) {
  const sent = [];
  const pods = new Map();
  const live = personPodDeployment({
    userId: 'u-c', nodeRoot: ROOT, treesRoot: TREES, trees: liveTrees, replicas: 1,
  });

  live.metadata.annotations = { ...live.metadata.annotations, [PERSON_POD_ANNOTATIONS.since]: new Date(since).toISOString(), [PERSON_POD_ANNOTATIONS.began]: 'start' };
  live.metadata.generation = 2;
  live.status = { observedGeneration: 2, updatedReplicas: 1 };
  const seedCopy = personPodObjects({
    person: C, nodeRoot: ROOT, treesRoot: TREES, trees, seed: SEED,
  }).objects.find((o) => o.key === 'seed').body;
  const personPodSince = new Map([['u-c', since]]);
  const stubs = {
    auto:               { holder: true },
    people:             { people: async() => [ADOPTED, C], run: async(person, fn) => fn() },
    personPodNamespace,
    personPodLook:      async() => ({ deployment: live, state: { state: 'running' } }),
    personPodSince,
    personPodStreams:   new Map(),
    PERSON_POD_ANNOTATIONS,
    personPodIdle,
    personPodBusy,
    personPodObjects,
    personPodActions,
    agentsHeldPods:     pods,
    agentsListingTurns,
    AGENTS_LISTING_FLOOR_MS: 60_000,
    autoRunNames:       () => [],
    autoRuns:           () => [],
    LIVE_RUN_STATES:    new Set(['running']),
    personPodRoots:     { get: async() => ({ nodeRoot: ROOT, treesRoot: TREES }) },
    personPodTreesFor:  async() => trees,
    personPodTreesOf,
    projectMembersLost,
    projectMembersNow:  async() => ({ byOwner: new Map(), failed: [] }),
    installations:      async() => ({ items: Object.entries(there).map(([name, owner]) => ({ metadata: { name, labels: { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': owner } } })) }),
    AGENT_NAMESPACE:    'dev-agents',
    AGENT_SEED_MAP:     'agent-seed',
    personPodRead:      async(at) => (at.endsWith('/deployments/agent') ? live : at.endsWith('/configmaps/agent-seed') ? seedCopy : null),
    // C's pod was read whole already (its first minute), so the tick reads the seed and the Deployment, as here.
    personPodReadWhole: new Set([NS_C]),
    releaseCopyState:   { release: '0.0.0-fake' },
    k8s:                async(at, init) => {
      if (init?.method) {
        sent.push([init.method, at, JSON.parse(init.body)]);
      }

      return at.endsWith('/configmaps/agent-seed') ? SEED : {};
    },
    personPodWaitingStart: async() => {},
    console:            { log: () => {} },
  };
  const tick = built({ ...stubs, singleFlight: (fn) => fn }, [slice('agentsListHeard'), slice('personPodConversations'), slice('personPodTreesLost'), slice('personPodBusyOf'), slice('personPodSend'), slice('personPodApply'), sliceFlight('personPodTick')].join('\n'), 'personPodTick');

  return {
    tick, sent, pods, heard: (records) => pods.set(C.owner, { namespace: NS_C, held: heldOf(records), readAt: Date.now() }),
  };
}

test('end to end: after two idle hours the listing lets the minute\'s tick stop C\'s pod; a turn or an unread list keeps it', async() => {
  const quiet = cluster();

  quiet.heard([record('agent-1', 'idle')]);
  await quiet.tick();
  assert.deepEqual(quiet.sent.map(([method, at, body]) => [method, at, body.spec?.replicas]), [['PATCH', `/apis/apps/v1/namespaces/${ NS_C }/deployments/agent`, 0]]);

  const working = cluster();

  working.heard([record('agent-1', 'working')]);
  await working.tick();
  assert.deepEqual(working.sent, [], 'a turn in C\'s pod');

  const unread = cluster();

  await unread.tick();
  assert.deepEqual(unread.sent, [], 'a listing never heard is busy');
  assert.ok(PERSON_POD_IDLE_MS <= 3 * 3600_000);
  // Mutation: personPodConversations answers null always (the stub before P3.4) - the first deepEqual fails.
});

test('end to end: a new workspace restarts C\'s running pod by itself once nothing of theirs works or asks', async() => {
  const now = Date.now();
  const c = cluster({ trees: ['ws-one', 'ws-two'], liveTrees: ['ws-one'], since: now });

  c.heard([record('agent-1', 'input')]);
  await c.tick();
  assert.deepEqual(c.sent, [], 'an asking conversation holds it');
  c.heard([record('agent-1', 'idle')]);
  await c.tick();
  assert.equal(c.sent.length, 1);
  const [method, at, body] = c.sent[0];

  assert.deepEqual([method, at], ['PATCH', `/apis/apps/v1/namespaces/${ NS_C }/deployments/agent`]);
  assert.deepEqual(body.spec.template.spec.volumes.filter((v) => v.name.startsWith('t-')).map((v) => v.name), ['t-ws-one', 't-ws-two']);
  assert.equal(body.metadata.annotations[PERSON_POD_ANNOTATIONS.began], 'restart');
  assert.equal(body.spec.replicas, undefined, 'restarted, not stopped');
  // Mutation: personPodConversations answers null always - the restart never comes.
});

test('end to end: a tree of a workspace no longer shared with C leaves their pod at once, whatever runs in it; one of a workspace that is gone waits', async() => {
  const trees = { trees: ['ws-one'], liveTrees: ['ws-one', 'ws-two'], since: Date.now() };
  const taken = cluster({ ...trees, there: { 'ws-one': C.owner, 'ws-two': E.owner } });

  taken.heard([record('agent-1', 'working')]);
  await taken.tick();
  assert.equal(taken.sent.length, 1);
  assert.equal(taken.sent[0][2].metadata.annotations[PERSON_POD_ANNOTATIONS.began], 'restart');
  assert.deepEqual(taken.sent[0][2].spec.template.spec.volumes.filter((v) => v.name.startsWith('t-')).map((v) => v.name), ['t-ws-one']);
  assert.equal(taken.sent[0][2].spec.replicas, undefined, 'and runs on without it');

  for (const there of [{ 'ws-one': C.owner }, { 'ws-one': C.owner, 'ws-two': C.owner }]) {
    const gone = cluster({ ...trees, there });

    gone.heard([record('agent-1', 'working')]);
    await gone.tick();
    assert.deepEqual(gone.sent, []);
  }
});
