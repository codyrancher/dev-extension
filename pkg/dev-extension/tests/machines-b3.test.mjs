// Machines, plan step B3 (designs/machines/p1-plan.md wave 4; spec C11, X1, X3): chats in dev-api and the aggregator.
// Every spelling of the conversation id's bases outside the seed takes `m-`; POST /conversations takes a machine
// workspace of the caller's own, read in their namespace, and tells agents-api `machine: { id, workspace, folder }`; a
// removal stops the chats it takes away; and machine chats are rows of the conversations document with their machine
// workspace, so the Assistant's asking row, Next up and the Workspaces page's groups see them. Another person's machine
// chat is refused by dev-api's guard, behind an aggregator that passes the stream on to it.
//
// The id's `m-` base is conversation-id.mjs's, A3's half of this commit (plan section 8: A3 and B3 land together).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  machinesService, machinesBody, machinesWorkspaceBody, machinesRight, machinesChatAsked, machinesOwnsId, MACHINES_CHAT,
} from '../dev-api/machines.mjs';
import { CONV_ID_PATTERN, convRoute } from '../dev-api/conv-route.mjs';
import { conversationRequest } from '../dev-api/workspace-setup.mjs';
import { privateWorkspaceOwnsId } from '../dev-api/private-workspaces.mjs';
import {
  agentsListingRow, agentsListingEmpty, agentsListingKey, agentsListingState, agentsListingApply, agentsListingMerge, agentsListingReborn,
  agentsListingUnseen,
} from '../dev-api/agents-listing.mjs';
import { assistantAnswer } from '../dev-api/assistant-messages.mjs';
import { adapterAsk } from '../agent-conversations.mjs';
import { routeGuardFor } from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { personPodNamespace } from '../dev-api/person-pod.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { UI_AGG_STREAM_ROUTES, uiAggStreamRefusal, uiAggStreamTarget } from '../ui-aggregator-api/streams.mjs';
import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_STREAMS, UI_AGG_PROXY,
} from '../ui-aggregator-api/names.mjs';
import { execCallKey } from '../call-counter.mjs';
import {
  agentItems, faceRuleOf, faceDoes, nextUpRowActions,
} from '../next-up.mjs';
import { actionsOf } from '../assistant-feed.mjs';
import { machineWorkspaceRows } from '../workspace-inventory.mjs';
import { conversationProject, locationSlug } from '../conversation-id.mjs';
import { personIdOf } from '../person-id.mjs';
import { machineConversationRoute } from './machines-b-rig.mjs';
import { openCapacity } from './capacity-open.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

function slice(name, src = server) {
  const start = src.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = src.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return src.slice(start, end + 2);
}

/** server.mjs's functions `names`, over `stubs` for everything they reach outside themselves. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const A = { owner: 'local---u-a1', userId: 'u-a1', agentPod: '', state: 'active', names: ['local---u-a1'] };
const B = { owner: 'local---u-b2', userId: 'u-b2', agentPod: '', state: 'active', names: ['local---u-b2'] };
const LAB = 'k3x9q2m7ab';
const ASKED = { name: 'lab', host: 'lab.invalid', port: 22, user: 'dev', signIn: 'key' };
const AT = '2026-12-20T12:00:00.000Z';

/** ConfigMaps by namespace and name, read and deleted as the apiserver would: what was asked, in `calls`. */
function cluster(records = []) {
  const store = new Map(records.filter(Boolean).map((r) => [`${ r.metadata.namespace }/${ r.metadata.name }`, structuredClone(r)]));
  const calls = [];
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';
    let m;

    calls.push({ path: p, method });
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\?labelSelector=(.+)$/.exec(p))) {
      const [key, value] = decodeURIComponent(m[2]).split('=');

      return { items: [...store.values()].filter((c) => c.metadata.namespace === m[1] && c.metadata.labels?.[key] === value).map((c) => structuredClone(c)) };
    }
    m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/?]+)$/.exec(p);
    assert.ok(m, `a path this cluster serves: ${ method } ${ p }`);
    const at = `${ m[1] }/${ m[2] }`;

    if (!store.has(at)) {
      throw Object.assign(new Error(`configmaps "${ m[2] }" not found`), { status: 404 });
    }
    if (method === 'DELETE') {
      store.delete(at);

      return {};
    }

    return structuredClone(store.get(at));
  };

  return { store, calls, k8s };
}

/** A's machine `lab` and its workspaces `lab` and `lab-2`, with one terminal on `lab`; B's machine workspace `notes`. */
function records() {
  const lab = machinesWorkspaceBody(A.userId, 'lab', LAB, '/home/dev/lab', AT);

  lab.data.terminals = JSON.stringify([{ tab: 't1', title: 'Terminal 1', made: AT }]);

  return [
    machinesBody(A.userId, LAB, ASKED, { at: AT }),
    lab,
    machinesWorkspaceBody(A.userId, 'lab-2', LAB, '/home/dev/lab-2', AT),
    machinesBody(B.userId, 'b0b0b0b0b0', { ...ASKED, name: 'den' }, { at: AT }),
    machinesWorkspaceBody(B.userId, 'notes', 'b0b0b0b0b0', '/home/dev/notes', AT),
  ];
}

// ── X3: the id's bases, everywhere outside the seed ──────────────────────────────────────────────────────────────

test('X3, dev-api\'s half: every spelling of the bases outside the seed takes `m-`, and still no other base', () => {
  // The list: every source file that spells the bases as a character class. The seed's are A3's (its own list test).
  const spelled = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'seed', 'dist', 'dist-pkg', '.shell'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(mjs|ts|vue)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
        const text = fs.readFileSync(path.join(PKG, rel), 'utf8');

        if (/\[ph\]-|\[phm\]-|\[hp\]-|\[mph\]-/.test(text)) {
          spelled.push([rel, /\[phm\]-/.test(text) && !/\[ph\]-/.test(text)]);
        }
      }
    }
  };

  walk('.');
  assert.deepEqual(spelled.sort(), [
    ['call-counter.mjs', true],
    ['conversation-id.mjs', true],
    ['dev-api/conv-route.mjs', true],
    ['ui-aggregator-api/dev-api-writes.mjs', true],
    ['ui-aggregator-api/streams.mjs', true],
  ], 'the five, each with `m-`');

  const ids = ['m-lab-1', 'm-lab_here-12', 'm-lab-2-3'];
  const not = ['x-lab-1', 'M-lab-1', 'm-lab', 'm--1', 'm-_here-1', 'mm-lab-1'];

  // dev-api's routes (conv-route.mjs), and the one CONVERSATION_ID that checks agents-api's answer.
  for (const id of ids) {
    for (const suffix of ['', '/chat', '/terminal', '/start', '/type', '/read']) {
      assert.match(`/conversations/${ id }${ suffix }`, convRoute(suffix), `${ id }${ suffix }`);
    }
    assert.match(id, new RegExp(`^${ CONV_ID_PATTERN }$`));
  }
  for (const id of not) {
    assert.doesNotMatch(`/conversations/${ id }/chat`, convRoute('/chat'), id);
  }
  assert.match(server, /const CONVERSATION_ID = new RegExp\(`\^\$\{ CONV_ID_PATTERN \}\$`\);/);

  // The aggregator: the page's writes (dev-api-writes.mjs) and its sockets (streams.mjs).
  for (const id of ids) {
    assert.ok(uiAggDevApiAllowed('PATCH', `/conversations/${ id }`), id);
    assert.ok(uiAggDevApiAllowed('DELETE', `/conversations/${ id }`), id);
    for (const verb of ['start', 'rest', 'type', 'keys', 'thinking', 'image', 'queue', 'context']) {
      assert.ok(uiAggDevApiAllowed('POST', `/conversations/${ id }/${ verb }`), `${ id } ${ verb }`);
    }
    for (const kind of ['chat', 'terminal']) {
      assert.match(`/conversations/${ id }/${ kind }/AbC_1-2`, UI_AGG_STREAM_ROUTES[kind].route, `${ id } ${ kind }`);
    }
  }
  for (const id of not) {
    assert.equal(uiAggDevApiAllowed('POST', `/conversations/${ id }/rest`), false, id);
    assert.doesNotMatch(`/conversations/${ id }/chat`, UI_AGG_STREAM_ROUTES.chat.route, id);
  }

  // The call counter: one kind of call, not a row per chat.
  assert.equal(execCallKey('dev-u-u-a1', ['/bin/sh', '/seed/shell.sh', 'm-lab-1']), execCallKey('dev-u-u-a1', ['/bin/sh', '/seed/shell.sh', 'm-lab_here-7']));
  assert.match(execCallKey('dev-u-u-a1', ['/bin/sh', '/seed/shell.sh', 'm-lab-1']), / shell\.sh <conversation>$/);
  assert.match(execCallKey('dev-u-u-a1', ['/bin/sh', '/seed/shell.sh', 'x-lab-1']), / shell\.sh x-lab-1$/);

  // Next up (next-up.mjs faceRuleOf): a machine chat's face is its workspace's page, never the drawer.
  assert.equal(faceRuleOf({ conversation: 'm-lab-1', task: 'agent-question' }), 'machine-workspace');
  assert.equal(faceRuleOf({ conversation: 'h-hooks-1', task: 'agent-question' }), 'drawer');
  assert.equal(faceRuleOf({ conversation: 'agent-1', task: 'agent-question' }), 'drawer');
  assert.equal(faceRuleOf({ conversation: 'p-m-lab-1', workspace: 'm-lab', task: 'agent-question' }), 'workspace', 'a pod workspace named m-lab is a pod workspace');
  // Mutations: `[ph]` back in any one of the four - its row of the list, and its own asserts; next-up's line gone - the face.
});

test('`m-<name>` is a machine workspace\'s by name, never by prefix', () => {
  for (const id of ['m-lab-1', 'm-lab_here-12', 'm-lab_a-b-3']) {
    assert.ok(machinesOwnsId('lab', id), id);
  }
  for (const [name, id] of [['lab', 'm-lab-2-1'], ['lab', 'm-labx-1'], ['lab', 'p-lab-1'], ['lab', 'h-lab-1'], ['lab', 'm-lab_-1'], ['lab', 'm-lab_x-'],
    ['lab', 'm-lab'], ['lab', 'agent-1'], ['lab', 'm-lab_X-1'], ['Lab', 'm-Lab-1'], ['', 'm--1']]) {
    assert.equal(machinesOwnsId(name, id), false, `${ name } ${ id }`);
  }
  assert.ok(machinesOwnsId('lab-2', 'm-lab-2-1'), 'lab-2\'s, which is not lab\'s');
});

// ── POST /conversations with `machineWorkspace` ──────────────────────────────────────────────────────────────

test('the request: `machineWorkspace` alone, one name; with a workspace or a private workspace beside it, a 400', () => {
  assert.equal(conversationRequest({ machineWorkspace: 'lab' }).machineWorkspace, 'lab');
  assert.equal('machineWorkspace' in conversationRequest({}), false, 'a request that names none has the shape it had');
  assert.equal('machineWorkspace' in conversationRequest({ machineWorkspace: '' }), false);
  assert.equal('machineWorkspace' in conversationRequest({ machineWorkspace: null }), false);
  for (const bad of ['../x', 'Lab', 'a'.repeat(41), '-lab', 7]) {
    assert.throws(() => conversationRequest({ machineWorkspace: bad }), (e) => e.status === 400 && /is not a machine workspace's name/.test(e.message), String(bad));
  }
  assert.throws(() => conversationRequest({ machineWorkspace: 'lab', workspace: 'lte-a' }), (e) => e.status === 400 && /only one of them/.test(e.message));
  assert.throws(() => conversationRequest({ machineWorkspace: 'lab', private: 'hooks' }), (e) => e.status === 400 && /only one of them/.test(e.message));
  assert.equal(machinesChatAsked(undefined), '');
});

test('who may start one: the person, from their page or their own agent pod; never a workspace\'s pod, nor nobody', () => {
  assert.equal(machinesRight('person', MACHINES_CHAT.op), MACHINES_CHAT);
  assert.equal(machinesRight('agent', MACHINES_CHAT.op), MACHINES_CHAT);
  assert.throws(() => machinesRight('workspace', MACHINES_CHAT.op), (e) => e.status === 403 && /A workspace's pod cannot reach/.test(e.message));
  for (const cls of ['', 'unproven', 'service', undefined]) {
    assert.throws(() => machinesRight(cls, MACHINES_CHAT.op), (e) => e.status === 403, String(cls));
  }
});

/**
 * server.mjs's conversationCreate and newConversation, run for `person` calling as `caller`, against the cluster
 * above and an agents-api that answers `made(body)` for `/conversations/new`: every write it was asked, in `writes`.
 */
function creator({ caller = 'person', person = A, made = (body) => ({ id: 'm-lab-1', title: 'FAKE a chat', adapter: 'stream-json', ...(body.machine?.agent ? { machineAgent: body.machine.agent } : {}) }) } = {}) {
  const c = cluster(records());
  const writes = [];
  const said = [];
  const client = { write: async() => ({ ok: true }) };
  const fns = built({
    conversationRequest,
    wsDeletingNames:          () => new Set(),
    personOf:                 async() => person,
    privateOwn:               async() => {},
    machinesRight,
    MACHINES_CHAT,
    routeGuard:               { caller: async() => ({ class: caller }) },
    machines:                 machinesService({ k8s: c.k8s, randomId: () => 'x', now: () => AT }),
    personIdOf,
    agentsApiFor:             () => client,
    agentsHeldFor:            () => agentsListingEmpty(),
    conversationsRing:        () => {},
    projectMembersCallerRole: () => '',
    projectMembersState:      {},
    agentPlacesAdopted:       () => true,
    LABEL_CLUSTER:            'dev.rancher.io/cluster',
    assistantCapToday:        async() => ({ ok: true }),
    assistantAskMade:         (id) => said.push(['assistant', id]),
    launchOfAsk:              async(cli) => ({ cli: cli || 'claude' }),
    conversationWaits:        async() => null,
    agentsApiWrite:           async(p, body) => {
      writes.push([p, structuredClone(body)]);

      return p === '/conversations/new' ? made(body) : { ok: true };
    },
    CONVERSATION_ID:            new RegExp(`^${ CONV_ID_PATTERN }$`),
    privateWorkspaceOwnsId,
    machinesOwnsId,
    endHeldConversation:        async(id) => (writes.push(['end', id]), true),
    conversationAdapterFor:     async() => 'stream-json',
    stageContext:               async() => {},
    queueFirstMessage:          async(id, prompt) => (writes.push(['queue', id, prompt]), prompt),
    markOrigin:                 async() => {},
    personPodWaiting:           async() => {},
    personPodWaitingAdd:        () => [],
    personPodApply:             async() => {},
    conversationPrepare:        async() => (said.push(['prepare']), true),
    conversationPaneStart:      async(id) => (writes.push(['start', id]), {}),
    paneStartStatus:            () => 502,
    conversationsListFresh:     async() => {},
    agentPodNamespaceOf:        (p) => personPodNamespace(p),
    conversationOwnersSet:      async() => {},
    conversationStartedAdapter: () => ({}),
    locationSlug,
    console:                    { error: () => {}, log: () => {} },
  }, [slice('failure'), slice('machinesWho'), slice('newConversation'), slice('conversationCreate')].join('\n'), ['conversationCreate']);

  return {
    ...fns, writes, said, calls: c.calls,
  };
}

test('a chat in one of the caller\'s machine workspaces: read in their namespace, and agents-api told where it runs', async() => {
  const r = creator();
  const answer = await r.conversationCreate({ machineWorkspace: 'lab', prompt: 'hostname; pwd', start: true, prepare: true, from: 'assistant' }, {});

  assert.deepEqual(r.writes[0], ['/conversations/new', {
    adapter: 'stream-json', workspace: '', location: 'assistant', title: '', machine: { id: LAB, workspace: 'lab', folder: '/home/dev/lab', name: 'lab', agent: 'workbench' },
  }]);
  assert.deepEqual(r.writes.slice(1), [['queue', 'm-lab-1', 'hostname; pwd'], ['start', 'm-lab-1']], 'its first message, then its start');
  assert.deepEqual([answer.id, answer.workspace, answer.machineWorkspace, answer.started], ['m-lab-1', '', 'lab', true]);
  assert.equal('private' in answer, false);
  assert.deepEqual(r.said, [], 'not one of the Assistant\'s asks, and no pod workspace to prepare');
  assert.deepEqual(r.calls.map((c) => c.path), [
    '/api/v1/namespaces/dev-u-u-a1/configmaps/machine-workspace-lab',
    `/api/v1/namespaces/dev-u-u-a1/configmaps/machine-${ LAB }`,
  ], 'its record and its machine\'s, in the caller\'s own namespace and nowhere else');

  // A pod workspace's and the drawer's ask agents-api as before, with no `machine`.
  const plain = creator({ made: () => ({ id: 'agent-4', title: '' }) });

  await plain.conversationCreate({ prompt: 'hi' }, {});
  assert.equal('machine' in plain.writes[0][1], false);
  assert.deepEqual(plain.calls, [], 'nothing of the machines is read for it');
  // Mutations: `machine` left out of /conversations/new's body - the deepEqual; chatPlace in B's namespace - the paths.
});

test('whose agent works there: Workbench\'s Claude unless the machine\'s is asked for, which agy always is', async() => {
  const asked = async(ask, options) => {
    const r = creator(options);
    const answer = await r.conversationCreate({ machineWorkspace: 'lab', ...ask }, {});
    const { machine } = r.writes[0][1];

    return [machine.agent || '', machine.name || '', answer.machineAgent || ''];
  };

  assert.deepEqual(await asked({}), ['workbench', 'lab', 'workbench']);
  assert.deepEqual(await asked({ cli: 'claude', machineAgent: 'workbench' }), ['workbench', 'lab', 'workbench']);
  assert.deepEqual(await asked({ cli: 'claude', machineAgent: 'machine' }), ['', '', '']);
  assert.deepEqual(await asked({ cli: 'agy' }), ['', '', '']);
  await assert.rejects(asked({ cli: 'agy', machineAgent: 'workbench' }), (e) => e.status === 400 && /is Claude/.test(e.message));
  for (const bad of [{ machineWorkspace: 'lab', machineAgent: 'mine' }, { machineAgent: 'workbench' }]) {
    assert.throws(() => conversationRequest(bad), (e) => e.status === 400 && /"machineAgent" is/.test(e.message));
  }
});

test('an agents-api that knows nothing of Workbench\'s agent there is not left running the machine\'s in its place', async() => {
  const r = creator({ made: () => ({ id: 'm-lab-1', title: '', adapter: 'stream-json' }) });

  await assert.rejects(r.conversationCreate({ machineWorkspace: 'lab', prompt: 'hi', start: true }, {}), (e) => e.status === 503 && /ask again once it has been replaced/.test(e.message));
  assert.deepEqual(r.writes.slice(1), [['end', 'm-lab-1']], 'ended, with nothing sent to it');
});

test('on a Windows machine only Workbench\'s own agent is started', async() => {
  const place = (check, pinned = {}) => {
    const kept = records();
    const lab = kept.find((x) => x.metadata.name === `machine-${ LAB }`);

    lab.data.check = JSON.stringify({ state: 'connected', detail: {}, ...check });
    lab.data.pinned = JSON.stringify({ type: 'ssh-ed25519', key: 'x', fingerprint: `SHA256:${ 'x'.repeat(43) }`, ...pinned });

    return (options) => machinesService({ k8s: cluster(kept).k8s, randomId: () => 'x' }).chatPlace({ userId: A.userId }, 'lab', options);
  };

  for (const at of [place({ os: 'windows' }), place({}, { os: 'windows' })]) {
    assert.equal((await at()).agent, 'workbench');
    for (const options of [{ agent: 'machine' }, { cli: 'agy' }]) {
      await assert.rejects(at(options), (e) => e.status === 400 && /lab is a Windows machine/.test(e.message));
    }
  }
  assert.equal('agent' in await place({ os: 'linux' })({ agent: 'machine' }), false);
});

test('a row says it is Workbench\'s agent there, only on a machine', () => {
  const row = (id, record) => agentsListingRow({ id, ...record });

  assert.equal(row('m-lab-1', { machineAgent: 'workbench' })?.machineAgent, 'workbench');
  assert.equal('machineAgent' in (row('m-lab-1', {}) || {}), false);
  assert.equal('machineAgent' in (row('agent-1', { machineAgent: 'workbench' }) || {}), false);
});

test('another person\'s machine workspace is a 404, a workspace\'s pod a 403, and nothing is made for either', async() => {
  const r = creator();

  await assert.rejects(r.conversationCreate({ machineWorkspace: 'notes' }, {}), (e) => e.status === 404 && e.message === 'You have no machine workspace called notes.');
  assert.deepEqual(r.writes, [], 'B\'s `notes` is not A\'s to start in');
  assert.ok(r.calls.every((c) => c.path.startsWith('/api/v1/namespaces/dev-u-u-a1/')));

  for (const caller of ['workspace', 'unproven']) {
    const w = creator({ caller });

    await assert.rejects(w.conversationCreate({ machineWorkspace: 'lab' }, {}), (e) => e.status === 403, caller);
    assert.deepEqual([w.writes, w.calls], [[], []], `${ caller }: refused before anything is read`);
  }
  const agentPod = creator({ caller: 'agent' });

  assert.equal((await agentPod.conversationCreate({ machineWorkspace: 'lab' }, {})).id, 'm-lab-1', 'the person\'s own agent pod may');

  // A caller nobody owns, and a workspace whose machine was removed.
  const nobody = creator({ person: { owner: '', names: [] } });

  await assert.rejects(nobody.conversationCreate({ machineWorkspace: 'lab' }, {}), (e) => e.status === 403 && /nobody's/.test(e.message));
  // The machine's record taken away after the workspace was made.
  const service = machinesService({ k8s: cluster(records().filter((x) => x.metadata.name !== `machine-${ LAB }`)).k8s, randomId: () => 'x' });

  await assert.rejects(service.chatPlace({ userId: A.userId }, 'lab'), (e) => e.status === 409 && /has been removed/.test(e.message));
  // Mutations: the class check dropped - the workspace pod's deepEqual; the owner check dropped - nobody's 403.
});

test('an answer that is not `m-<workspace>` (an agents-api from before machines) is ended and refused, never kept', async() => {
  for (const id of ['agent-3', 'm-lab-2-1', 'p-lab-1']) {
    const r = creator({ made: () => ({ id, title: '' }) });

    await assert.rejects(r.conversationCreate({ machineWorkspace: 'lab', prompt: 'hi', start: true }, {}), (e) => e.status === 503 && /older than this Workbench/.test(e.message), id);
    assert.deepEqual(r.writes.map((w) => w.slice(0, 2)), [['/conversations/new', r.writes[0][1]], ['end', id]], `${ id }: ended, nothing queued or started`);
  }
});

// ── Removing what holds chats (spec M9, W6) ──────────────────────────────────────────────────────────────────

/**
 * The service over the cluster above, and A's pod: its list of conversations, its writes, and the ids it said ended.
 * `end` is agents-api's answer to ending one, or its refusal when it throws.
 */
function remover({ list = [], end = () => ({ ok: true }) } = {}) {
  const c = cluster(records());
  const writes = [];
  const ended = [];
  const client = {
    write: async(p, body) => {
      writes.push([p, structuredClone(body)]);

      return p === '/conversations/end' ? { ...end(body.id), id: body.id } : { removed: true, ended: true };
    },
  };
  const service = machinesService({ k8s: c.k8s, randomId: () => 'x', now: () => AT });
  const who = {
    userId: A.userId, agents: () => client, conversations: () => list, ended: (ids) => ended.push(...ids),
  };

  return {
    ...c, service, who, writes, ended,
  };
}

// Resting chats are in the list as any other is: agents-api lists a conversation until it is ended.
const LIST = ['m-lab-1', 'm-lab_here-3', 'm-lab-2-1', 'p-lab-1', 'h-lab-1', 'agent-1', 'm-labx-1'];

test('removing a machine ends its workspaces\' chats by their ids before the machine goes, each workspace\'s and no other', async() => {
  const r = remover({ list: LIST });

  assert.deepEqual(await r.service.remove(r.who, LAB), { removed: true, authorizedKeysComment: '' });
  assert.deepEqual(r.writes.map((w) => w[0]), ['/conversations/end', '/conversations/end', '/conversations/end', '/machines/remove'], 'its chats first, over the machine\'s connection');
  assert.deepEqual(r.writes.filter((w) => w[0] === '/conversations/end').map((w) => w[1].id), ['m-lab-1', 'm-lab_here-3', 'm-lab-2-1'], 'lab\'s and lab-2\'s, by exact id');
  const [, body] = r.writes.find((w) => w[0] === '/machines/remove');

  assert.deepEqual(body.conversations, ['m-lab-1', 'm-lab_here-3', 'm-lab-2-1']);
  assert.deepEqual(body.terminals, [`wb-${ LAB }-t1`]);
  assert.deepEqual(r.ended, ['m-lab-1', 'm-lab_here-3', 'm-lab-2-1'], 'and the pages are told they went');
  assert.equal(r.store.has('dev-u-u-a1/machine-workspace-lab-2'), false);

  const none = remover({ list: [] });

  await none.service.remove(none.who, LAB);
  assert.deepEqual(none.writes.map((w) => w[0]), ['/machines/remove'], 'nothing to end');
});

test('a chat that will not end does not keep the machine: it goes, and the answer says which chat stays', async() => {
  const r = remover({
    list: LIST,
    end:  (id) => {
      if (id === 'm-lab_here-3') {
        throw Object.assign(new Error('sessions.sh end did not finish in 30s.'), { status: 500 });
      }

      return { ok: id !== 'm-lab-2-1' };
    },
  });

  assert.deepEqual(await r.service.remove(r.who, LAB), {
    removed: true, authorizedKeysComment: '', notEnded: ['m-lab_here-3', 'm-lab-2-1'], said: '2 chats could not be ended.',
  });
  assert.deepEqual(r.ended, ['m-lab-1'], 'only the one that went');
  assert.ok(r.writes.some((w) => w[0] === '/machines/remove'));
  assert.equal(r.store.has('dev-u-u-a1/machine-workspace-lab'), false);
  assert.equal(r.store.has(`dev-u-u-a1/machine-${ LAB }`), false, 'the machine went too');
});

test('removing a machine workspace ends its chats, then its terminals, then its record; another workspace\'s stay', async() => {
  const r = remover({ list: LIST });

  assert.deepEqual(await r.service.workspaceRemove(r.who, 'lab'), { removed: true });
  assert.deepEqual(r.writes, [
    ['/conversations/end', { id: 'm-lab-1' }],
    ['/conversations/end', { id: 'm-lab_here-3' }],
    ['/machines/terminal-end', { id: LAB, session: `wb-${ LAB }-t1` }],
  ], 'lab-2\'s chat is not lab\'s');
  assert.deepEqual(r.ended, ['m-lab-1', 'm-lab_here-3']);
  assert.equal(r.store.has('dev-u-u-a1/machine-workspace-lab'), false);
  assert.equal(r.store.has('dev-u-u-a1/machine-workspace-lab-2'), true);

  // One its pod could not end: the workspace still goes, with its terminals, and the answer says the chat stays.
  const stuck = remover({ list: LIST, end: (id) => ({ ok: id !== 'm-lab-1' }) });

  assert.deepEqual(await stuck.service.workspaceRemove(stuck.who, 'lab'), {
    removed: true, notEnded: ['m-lab-1'], said: 'A chat could not be ended.',
  });
  assert.deepEqual(stuck.writes.map((w) => w[0]), ['/conversations/end', '/conversations/end', '/machines/terminal-end']);
  assert.deepEqual(stuck.ended, ['m-lab_here-3']);
  assert.equal(stuck.store.has('dev-u-u-a1/machine-workspace-lab'), false);

  // server.mjs hands the routes the caller's own pod's list, and rings each chat it ended.
  const who = built({
    personIdOf, agentsApiFor: () => 'own pod', agentsHeldFor: (p) => ({ conversations: new Map([[`m-${ p.userId }-1`, {}]]) }), conversationsRing: (id, o) => rung.push([id, o]),
  }, slice('machinesWho'), ['machinesWho']).machinesWho(A);
  const rung = [];

  assert.deepEqual([who.userId, who.agents(), who.conversations()], ['u-a1', 'own pod', ['m-u-a1-1']]);
  who.ended(['m-lab-1']);
  assert.deepEqual(rung, [['m-lab-1', { ended: true }]]);
  assert.match(slice('machinesRun'), /const answer = await machines\[op\]\(machinesWho\(person\), \.\.\.args\);/);
});

// ── The conversations document, the Assistant, Next up and the Workspaces page (spec C11) ─────────────────────

test('a machine chat\'s row is its machine workspace\'s: not the drawer\'s, not a pod workspace\'s', () => {
  const row = agentsListingRow({ id: 'm-lab_here-2', state: 'input' });

  assert.deepEqual([row.kind, row.workspace, row.machineWorkspace], ['machine', '', 'lab']);
  for (const [id, kind] of [['p-lte-a-1', 'workspace'], ['h-hooks-1', 'private'], ['agent-1', 'drawer']]) {
    const other = agentsListingRow({ id });

    assert.equal(other.kind, kind, id);
    assert.equal('machineWorkspace' in other, false, `${ id }: the shape it had`);
  }
  assert.equal(agentsListingRow({ id: 'x-lab-1' }), null);
});

/**
 * A machine chat's agents-api record, through the listing and the fold, as the document holds it. It has nothing in the
 * pod to read: no transcript, and no hook's state file in `dir`. What it asks is its adapter's open request, the
 * listing's `ask` (agent-conversations.mjs adapterAsk), which dev-api's askedOf reads.
 */
function documented(dir, id = 'm-lab-1') {
  const ask = adapterAsk([{
    kind:      'question',
    questions: [{ question: 'Which disk?', header: 'Disk', options: [{ label: 'sda' }, { label: 'sdb' }] }],
    toolCall:  { title: 'AskUserQuestion', rawInput: {} },
  }]);
  const record = {
    id, rev: 2, state: 'input', alive: true, at: AT, transcript: '', born: AT, title: 'FAKE Check the backups', cli: 'claude', adapter: 'stream-json', ask,
  };
  const row = agentsListingRow(record);
  const { foldOne, detailOf } = built({
    SETTLED: new Set(['input', 'idle', 'finished']), QUESTION_TOOLS: new Set(['AskUserQuestion', 'ExitPlanMode']), AGENT_PREFIX: '/workspace/', AGENT_ROOT: '/nowhere', AGENT_SESSIONS: dir, fs,
  }, [slice('foldOne'), slice('detailOf'), slice('hookAsk'), slice('askedOf')].join('\n'), ['foldOne', 'detailOf']);
  const item = foldOne(null, row, agentsListingState(record), AT);

  return { ...Object.assign(item, detailOf(row, '/nowhere', dir)), owner: A.owner };
}

test('GET /assistant: a machine chat stopped on a question is an Asking row, with its machine workspace to open', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-b3-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const item = documented(dir);
  const route = /\['GET', \/\^\\\/assistant\$\/, (async\(\) => [\s\S]+?), 'p:me'\],/.exec(server);

  assert.ok(route, 'GET /assistant in server.mjs\'s table');
  // eslint-disable-next-line no-new-func
  const get = new Function('assistantAnswer', 'readStoreDoc', 'assistantFile', 'conversationDoc', 'autoTakes', `return ${ route[1] };`)(
    assistantAnswer, () => null, () => '', async() => ({ items: { [agentsListingKey('m-lab-1', A.owner)]: item } }), (owner) => owner === A.owner,
  );
  const { messages } = await get();
  const asking = messages.find((m) => m.conversation === 'm-lab-1');

  assert.ok(asking, 'the machine chat is in the answer');
  assert.deepEqual([asking.kind, asking.level, asking.title, asking.text, asking.why, asking.workspace, asking.machineWorkspace], [
    'agent-asking', 'asking', 'FAKE Check the backups is asking you', 'Which disk?', 'Options: sda · sdb', '', 'lab',
  ]);
  assert.deepEqual(actionsOf(asking).map((a) => [a.id, a.label]), [['open-conversation', 'Answer']], 'Answer opens it');
  // A pod workspace's asking row has the shape it had.
  const pod = assistantAnswer(null, [{ ...item, id: 'p-lte-a-1', workspace: 'lte-a', kind: 'workspace', machineWorkspace: undefined }]).messages[0];

  assert.equal('machineWorkspace' in pod, false);
  // Mutation: askingMessages without its machineWorkspace - the deepEqual's last field.
});

// ── The asking row's name (machines review 10042, item 3) ─────────────────────────────────────────────────────────

test('the document keeps the title a chat\'s tab shows only when it is a name: not what its id says', () => {
  const titled = (id, title) => agentsListingRow({ id, title })?.tabTitle;

  assert.equal(titled('m-proj-a-8', 'FAKE Back up the disks'), 'FAKE Back up the disks');
  assert.equal(titled('m-proj-a-8', '  FAKE Back up the disks  '), 'FAKE Back up the disks', 'trimmed');
  assert.equal(titled('m-proj-a-8', 'x'.repeat(300)).length, 200, 'a long one cut');
  assert.equal(titled('m-proj-a-8', '8'), undefined, 'agents-api\'s ordinal for an unnamed chat is no name');
  assert.equal(titled('p-lte-a_review-2', 'review'), undefined, 'nor a location');
  assert.equal(titled('p-lte-a_review-2', '2'), '2', 'the ordinal of an id with a location is a name someone gave it');
  assert.equal(titled('m-proj-a-8', ''), undefined);
  assert.equal(titled('m-proj-a-8', '   '), undefined);
  assert.equal(titled('m-proj-a-8', undefined), undefined);
  assert.equal('tabTitle' in agentsListingRow({ id: 'm-proj-a-8', title: '8' }), false, 'no key at all');
  assert.equal('title' in agentsListingRow({ id: 'm-proj-a-8', title: 'FAKE Back up the disks' }), false, 'not `title`, which Next up reads as its subject');
});

test('an asking row is called by its tab\'s title, else its workspace\'s name, and never by its id', () => {
  const asking = (row) => assistantAnswer(null, [{
    state: 'input', question: { header: 'Which disk?', options: ['sda'] }, changedAt: AT, ...row,
  }]).messages[0]?.title;

  assert.equal(asking({ id: 'm-proj-a-8', tabTitle: 'FAKE Back up the disks', machineWorkspace: 'proj-a' }), 'FAKE Back up the disks is asking you');
  assert.equal(asking({ id: 'm-proj-a-8', machineWorkspace: 'proj-a', workspace: '' }), 'proj-a is asking you', 'unnamed: its machine workspace');
  assert.equal(asking({ id: 'p-lte-a-3', workspace: 'lte-a' }), 'lte-a is asking you', 'a pod workspace\'s likewise');
  assert.equal(asking({ id: 'm-proj-a-8', title: '8', machineWorkspace: 'proj-a' }), 'proj-a is asking you', 'an ordinal title is no name');
  assert.equal(asking({ id: 'p-lte-a_review-2', title: 'review', workspace: 'lte-a' }), 'lte-a is asking you', 'nor a location');
  assert.equal(asking({ id: 'agent-7', title: 'Review #16021' }), 'Review #16021 is asking you', 'a title a caller holds is still used');
  assert.equal(asking({ id: 'm-proj-a-8', tabTitle: '  ', title: 'FAKE typed', machineWorkspace: 'proj-a' }), 'FAKE typed is asking you');
  assert.equal(asking({ id: 'agent-7' }), 'Conversation is asking you', 'with nothing else, not its id');
  assert.equal(asking({ id: 'odd one', title: 'odd one' }), 'Conversation is asking you', 'an id that does not parse is no name either');
});

/** server.mjs's fold over an in-memory document: what `absorb` writes, and each write's `changed`. */
function fold() {
  const written = [];
  let held = { v: 1, items: {} };
  const absorb = built({
    capacity:           openCapacity,
    conversationDoc:    async() => held,
    listingDocHeld:     false,
    agentsListingRow,
    agentsListingReborn,
    agentsListingState,
    agentsListingUnseen,
    watch:              { first: false },
    hookGap:            () => null,
    SETTLED:            new Set(['input', 'idle', 'finished']),
    detailOf:           () => ({ said: '', question: null }),
    agentRootOf:        () => '/nowhere',
    ITEM_CAP:           400,
    GONE_TTL_MS:        6 * 3600_000,
    writeConversations: async(doc, changed) => {
      held = structuredClone(doc);
      written.push(changed);
    },
    console:            { log: () => {} },
  }, [slice('absorb'), slice('foldOne')].join('\n'), ['absorb']).absorb;

  return { absorb, doc: () => held, written };
}

test('a tab renamed, named or unnamed is written to the document, which the Assistant reads it from', async() => {
  const f = fold();
  const listed = (title, rev) => agentsListingMerge([{
    owner: A.owner,
    held:  agentsListingApply(agentsListingEmpty(), {
      ok: true, rev, at: AT, full: true, conversations: [{ id: 'm-proj-a-8', rev: 1, state: 'idle', alive: true, at: AT, transcript: '', born: AT, title }],
    }).held,
    running: true,
  }]);
  const key = agentsListingKey('m-proj-a-8', A.owner);
  const stored = () => f.doc().items[key]?.tabTitle;

  const changed = () => f.written.at(-1);

  await f.absorb(listed('8', 1), 'agent-x', 0, Date.now());
  assert.equal(stored(), undefined, 'unnamed');
  await f.absorb(listed('8', 2), 'agent-x', 0, Date.now());
  assert.equal(changed(), false, 'nothing moved');
  await f.absorb(listed('FAKE Back up the disks', 3), 'agent-x', 0, Date.now());
  assert.deepEqual([stored(), changed()], ['FAKE Back up the disks', true], 'named: a change, though nothing else moved');
  await f.absorb(listed('FAKE Back up the disks', 4), 'agent-x', 0, Date.now());
  assert.equal(changed(), false, 'the same name again is none');
  await f.absorb(listed('FAKE Restore them', 5), 'agent-x', 0, Date.now());
  assert.deepEqual([stored(), changed()], ['FAKE Restore them', true], 'renamed');
  await f.absorb(listed('', 6), 'agent-x', 0, Date.now());
  assert.deepEqual([stored(), 'tabTitle' in f.doc().items[key], changed()], [undefined, false, true], 'a name taken back is not kept');
});

test('Next up: a machine chat asking is its machine workspace\'s card, whose face opens its page, with no drawer row', () => {
  const [item] = agentItems([{
    id: 'm-lab-1', kind: 'machine', workspace: '', machineWorkspace: 'lab', state: 'input', alive: true, title: 'FAKE Check the backups',
    question: { tool: 'AskUserQuestion', header: 'Which disk?', options: ['sda'] }, changedAt: AT,
  }], { now: Date.parse(AT) + 60_000 });

  assert.ok(item, 'a card');
  assert.deepEqual([item.origin, item.workspace, item.machineWorkspace, item.where, item.place], ['machine', '', 'lab', 'in lab', 'lab']);
  const actions = nextUpRowActions(item, new Date(AT));

  assert.deepEqual([actions.primary.id, actions.primary.rule], ['open-machine-workspace', 'machine-workspace']);
  // What a screen reader says the face does is what its press does (runPrimary, below).
  assert.equal(faceDoes(item, actions.primary), 'opens its machine workspace at the conversation');
  assert.equal(actions.menu.some((m) => m.id === 'open-drawer'), false, 'a machine chat is not the drawer\'s');
  // The drawer's still has its row.
  const [drawer] = agentItems([{
    id: 'agent-1', kind: 'drawer', workspace: '', state: 'input', alive: true, title: 'FAKE x', question: { tool: 'AskUserQuestion', header: 'Q', options: [] }, changedAt: AT,
  }], { now: Date.parse(AT) + 60_000 });

  assert.equal(drawer.origin, 'drawer');
  assert.equal('machineWorkspace' in drawer, false);
  assert.ok(nextUpRowActions(drawer, new Date(AT)).menu.some((m) => m.id === 'open-drawer'));
  // Mutations: origin 'drawer' for a machine chat - the first deepEqual; the drawer row kept - the menu's assert.
});

const machineOf = (workspaces) => ({
  id: LAB, name: 'lab', host: 'lab.invalid', port: 22, user: 'dev', signIn: 'key', state: 'connected', detail: {}, tools: { tmux: '3.3a', claude: '2.1.4', agy: false },
  workspaces: workspaces.map((name) => ({ name, folder: `/home/dev/${ name }`, made: AT, url: '' })),
});
const chat = (id, workspace, state, extra = {}) => ({
  id, kind: 'machine', workspace: '', machineWorkspace: workspace, state, alive: state !== 'none', changedAt: '2026-12-20T12:30:00.000Z', ...extra,
});

test('Workspaces page: a machine workspace with a chat asking is in Needs you, one working in Agent working', () => {
  const rows = machineWorkspaceRows([machineOf(['lab', 'lab-2', 'quiet'])], {
    conversations: [
      chat('m-lab-1', 'lab', 'input'), chat('m-lab-2', 'lab', 'working'), chat('m-lab-2-1', 'lab-2', 'working'),
      // Rested and ended chats hold no memory, so they are not in its live list.
      chat('m-lab-3', 'lab', 'idle', { resting: true }), chat('m-lab-4', 'lab', 'none'),
      // A pod workspace's chat of that name, and one of no machine workspace, count for none of them.
      { id: 'p-quiet-1', kind: 'workspace', workspace: 'quiet', state: 'input', alive: true },
      { id: 'agent-1', kind: 'drawer', workspace: '', state: 'input', alive: true, machineWorkspace: 'quiet' },
    ],
  });
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));

  assert.deepEqual([by.lab.group, by.lab.agent, by.lab.tone], ['needs', 'input', 'asking'], 'the busiest of its chats');
  assert.deepEqual([by['lab-2'].group, by['lab-2'].agent, by['lab-2'].tone], ['working', 'working', 'working']);
  assert.deepEqual([by.quiet.group, by.quiet.agent, by.quiet.tone], ['rest', 'none', 'muted']);
  assert.ok(by.lab.rank < by['lab-2'].rank, 'asking sorts first');
  assert.deepEqual(by.lab.run.live, ['m-lab-1', 'm-lab-2']);
  assert.deepEqual([by.lab.asking, by['lab-2'].asking, by.quiet.asking], ['m-lab-1', '', ''], 'the chat that asks, for Open to land on');
  assert.equal(by.lab.movedAt, Date.parse('2026-12-20T12:30:00.000Z'), 'it moved when its chat did');
  assert.equal(by.quiet.movedAt, Date.parse(AT));

  // Going: nothing of its chats is said, and a problem's red stays.
  const going = machineWorkspaceRows([machineOf(['lab'])], { removing: { lab: true }, conversations: [chat('m-lab-1', 'lab', 'input')] })[0];

  assert.deepEqual([going.group, going.tone, going.run.live, going.asking], ['rest', 'error', [], '']);
  const refused = machineWorkspaceRows([{ ...machineOf(['lab']), state: 'key-refused' }], { conversations: [chat('m-lab-1', 'lab', 'input')] })[0];

  assert.deepEqual([refused.group, refused.tone], ['needs', 'error']);
  // As before with no conversations heard.
  assert.equal(machineWorkspaceRows([machineOf(['lab'])])[0].group, 'rest');
  // Mutations: the `kind === 'machine'` filter dropped - quiet joins Needs you; workspaceAgents keyed by `workspace` - none.
});

// ── Opening a machine chat on its tab, from the Assistant, Next up and the Workspaces page (spec C11) ──────────

test('C11: a machine chat opens at its machine workspace\'s page, at its tab; an id of any other kind is not one', () => {
  const at = (name, id) => ({ path: `/dev/c/_/machine-workspaces/${ name }`, query: { open: 'conversation', focus: id } });

  assert.deepEqual(machineConversationRoute('m-lab-1'), at('lab', 'm-lab-1'));
  assert.deepEqual(machineConversationRoute('m-lab_here-12'), at('lab', 'm-lab_here-12'), 'one started from elsewhere is the same workspace\'s');
  assert.deepEqual(machineConversationRoute('m-lab-2-3'), at('lab-2', 'm-lab-2-3'), 'the name is the id\'s, not a prefix of it');
  for (const id of ['p-lab-1', 'h-lab-1', 'agent-1', 'agent_here-2', 'm-lab', 'x-lab-1', '', undefined]) {
    assert.equal(machineConversationRoute(id), null, String(id));
  }
});

/** A component's method, as a function over a `this` of the test's own; `globals` are the module names it reads. */
function componentMethod(file, signature, globals = {}) {
  const source = read(file);
  const start = source.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `${ file } has ${ signature }`);
  const body = source.slice(start + signature.length + 7, source.indexOf('\n    },\n', start));
  const params = /^(?:async )?\w+\((.*)\)$/.exec(signature)[1];
  // eslint-disable-next-line no-new-func
  const Fn = signature.startsWith('async ') ? Object.getPrototypeOf(async() => {}).constructor : Function;
  const fn = new Fn(...Object.keys(globals), params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

test('C11: the Assistant\'s Answer on a machine chat opens its machine workspace at the chat, and so does any Open that has only its id', async() => {
  const pushed = [];
  const router = { push: (to) => pushed.push(to) && Promise.resolve() };
  const actOn = componentMethod('components/AgentPanel.vue', 'actOn({ message, action })', {
    dashboardApp:   () => ({ config: { globalProperties: { $router: router } } }),
    workspaceRoute: (name, view) => ({ workspace: name, view }),
    machineConversationRoute,
    window:         { open: () => assert.fail('nothing opens a tab') },
    AGENTS_ROUTE:   'agents',
    DEV_PRODUCT:    'dev',
    BLANK_CLUSTER:  '_',
  });
  const shown = [];
  const panel = { show: (id) => shown.push(id) };
  const open = { id: 'open-conversation' };

  // The Asking message (assistant-messages.mjs) carries its machine workspace; the feed's run lines pass only the id.
  actOn.call(panel, { message: { conversation: 'm-lab-1', machineWorkspace: 'lab' }, action: open });
  actOn.call(panel, { message: { conversation: 'm-lab_here-2', workspace: undefined }, action: open });
  assert.deepEqual(pushed, [machineConversationRoute('m-lab-1'), machineConversationRoute('m-lab_here-2')]);
  assert.deepEqual(shown, [], 'not the drawer');

  // A pod workspace's and the drawer's go where they went.
  pushed.length = 0;
  actOn.call(panel, { message: { conversation: 'p-lab-1', workspace: 'lab' }, action: open });
  actOn.call(panel, { message: { conversation: 'agent-1' }, action: open });
  assert.deepEqual(pushed, [{ workspace: 'lab', view: { open: 'conversation', focus: 'p-lab-1' } }]);
  assert.deepEqual(shown, ['agent-1']);
});

test('C11: Next up\'s Open on a machine chat opens its machine workspace at the chat, not the modal or the drawer', async() => {
  const [item] = agentItems([{
    id: 'm-lab-1', kind: 'machine', workspace: '', machineWorkspace: 'lab', state: 'input', alive: true, title: 'FAKE Check the backups',
    question: { tool: 'AskUserQuestion', header: 'Which disk?', options: ['sda'] }, changedAt: AT,
  }], { now: Date.parse(AT) + 60_000 });
  const { primary } = nextUpRowActions(item, new Date(AT));
  const runPrimary = componentMethod('components/home/widgets/NextUpWidget.vue', 'async runPrimary(item, primary)', { machineConversationRoute });
  const calls = [];
  const widget = {
    $router:       { push: (to) => calls.push(['push', to]) },
    viewed:        (one) => calls.push(['viewed', one.conversation]),
    openStarted:   () => calls.push(['started']),
    openWorkspace: () => calls.push(['workspace']),
    openPr:        () => calls.push(['pr']),
    openDrawer:    () => calls.push(['drawer']),
    begin:         () => calls.push(['start']),
  };

  await runPrimary.call(widget, item, primary);
  assert.deepEqual(calls.filter(([what]) => what !== 'viewed'), [['push', machineConversationRoute('m-lab-1')]]);

  // The menu's copy of the face runs the same press; a face of this rule on an id that is no machine chat opens nothing.
  calls.length = 0;
  await runPrimary.call(widget, { ...item, conversation: 'agent-1' }, primary);
  assert.deepEqual(calls.filter(([what]) => what !== 'viewed'), []);
});

// ── X1: another person's machine chat, from dev-api and from the aggregator ───────────────────────────────────

test('X1: B\'s machine chat stream is refused for A by dev-api\'s guard, behind an aggregator that passes it on', async() => {
  // The conversation resolution server.mjs runs (P3.4): each person's own pod, and the document's stamped owner.
  const doc = {
    items: {
      [agentsListingKey('m-notes-1', B.owner)]: { id: 'm-notes-1', owner: B.owner, kind: 'machine', machineWorkspace: 'notes' },
    },
  };
  const people = { [A.owner]: A, [B.owner]: B };
  const { conversationGuardRow } = built({
    personPodNamespace, conversationDoc: async() => doc, agentsHeld: agentsListingEmpty(), agentsHeldPods: new Map(), agentsListingEmpty, agentsListingKey, conversationProject,
  }, ['agentPodNamespaceOf', 'listingPodOf', 'conversationRowFor', 'conversationGuardRow', 'conversationGuardMayHold'].map((n) => slice(n)).join('\n'), ['conversationGuardRow']);
  // The chat socket's row of server.mjs's handlerRoutes, as the guard reads it.
  const chatRoute = { method: 'GET', pattern: convRoute('/chat(?:/([A-Za-z0-9_-]+))?'), cls: 'p:conv1' };

  assert.ok(server.includes("  { method: 'GET', pattern: convRoute('/chat(?:/([A-Za-z0-9_-]+))?'), cls: 'p:conv1' },\n"), 'server.mjs guards the chat socket so');
  const guard = routeGuardFor({
    classify: (req) => req.caller,
    objectOf: objectOwnerFor({ instance: async() => null, row: (id, caller) => conversationGuardRow(people[caller?.names?.[0]] || null, id) }),
    tables:   () => [[chatRoute]],
    setting:  () => 'enforce',
  });
  const as = (p) => ({ caller: { class: 'person', names: p.names, admin: false, namespace: '' } });
  const asked = '/conversations/m-notes-1/chat/AbC_1-2';

  assert.equal(await guard.check(as(B), 'GET', asked), null, 'B opens their own');
  const refusal = await guard.check(as(A), 'GET', asked);

  assert.ok(refusal && [403, 404].includes(refusal.status), `A is refused: ${ JSON.stringify(refusal) }`);
  // A's own chat of a machine workspace of the same name is A's own, in A's own pod.
  assert.equal(await guard.check(as(A), 'GET', '/conversations/m-lab-1/chat'), null);

  // The aggregator passes the stream on rather than answering it: its owner is for dev-api to say, with the caller's name.
  const target = uiAggStreamTarget(`/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_STREAMS }/chat/${ UI_AGG_PROXY }${ asked }`);

  assert.ok(target, 'a stream path');
  assert.equal(uiAggStreamRefusal({ target, method: 'GET', upgrade: 'websocket' }), null);
  assert.equal(uiAggStreamRefusal({ target: { ...target, path: '/conversations/x-notes-1/chat' }, method: 'GET', upgrade: 'websocket' }).status, 404);
  // Mutations: `[ph]` in conv-route.mjs - no route, so the guard has nothing to refuse; in streams.mjs - the null.
});
