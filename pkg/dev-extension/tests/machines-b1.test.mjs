// Machines, plan step B1 (designs/machines/p1-plan.md; spec M1, M4, M9, M-P3, W1, W2, W5, X1, X2): the records and
// routes in dev-api. dev-api/machines.mjs builds and reads the records in the caller's own namespace and runs each
// route against a cluster and the caller's agents-api, both stubbed here (agents-api's half is step A1's); server.mjs
// sends each route through machinesRight under its class; the aggregator forwards the page's writes; the spec
// documents each route; and MACHINE_PASSWORD is a secret key for lint-ui.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  machinesService, machinesRight, machinesAsked, machinesFolderAsked, machinesList, machinesWorkspaceList, machinesBody, machinesWorkspaceBody,
  machinesListPath, machinesState, machinesId, MACHINES_ROUTES, MACHINES_KIND, MACHINES_WORKSPACE_KIND, MACHINES_PAGE,
} from '../dev-api/machines.mjs';
import { ROUTE_STATUS, routeStatusOf } from '../dev-api/route-status.mjs';
import { machineToolRows } from '../machine-words.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { OPENAPI } from '../dev-api/openapi.mjs';
import { CONNECTION_SECRET_KEYS } from '../connections.mjs';
import { SECRET_INPUT_KEYS, secretInputIssues } from '../eslint/secret-input-rule.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

function slice(name, src = server) {
  const start = src.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = src.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return src.slice(start, end + 2);
}

const A = 'u-a1';
const B = 'u-b2';
const ADMIN = 'u-adm';
const FP = `SHA256:${ 'Q'.repeat(43) }`;
const OTHER_FP = `SHA256:${ 'R'.repeat(43) }`;
const PUBLIC = (id) => `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample workbench-${ id }`;
// A marked password (spec 7): long, random-looking, and found by a search only where it is.
const MARKED = 'Mk7-qZ2!vR9x#Lp4@Wn8$Tb3%Yh6';

/**
 * A cluster of ConfigMaps: lists by namespace and label (or, `leaky`, every record whatever the path's namespace, as a
 * list that went wrong would), gets, creates (409 when taken), merge-patches and deletes.
 */
function cluster({ leaky = false } = {}) {
  const store = new Map();
  const calls = [];
  const gone = (p) => Object.assign(new Error(`configmaps "${ p }" not found`), { status: 404 });
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';
    let m;

    calls.push({ path: p, method });
    if (/^\/api\/v1\/namespaces\/[^/]+\/configmaps$/.test(p) && method === 'GET') {
      assert.match(init.headers?.accept || '', /as=PartialObjectMetadataList/, 'every ConfigMap there: by its metadata alone');

      return { items: [...store.values()].filter((c) => c.metadata.namespace === p.split('/')[4]).map((c) => ({ metadata: structuredClone(c.metadata) })) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\?labelSelector=(.+)$/.exec(p))) {
      const [key, value] = decodeURIComponent(m[2]).split('=');

      return { items: [...store.values()].filter((c) => (leaky || c.metadata.namespace === m[1]) && c.metadata.labels?.[key] === value).map((c) => structuredClone(c)) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(p)) && method === 'POST') {
      const body = JSON.parse(init.body);
      const at = `${ m[1] }/${ body.metadata.name }`;

      assert.equal(body.metadata.namespace, m[1], 'made in the namespace it names');
      if (store.has(at)) {
        throw Object.assign(new Error('already exists'), { status: 409 });
      }
      store.set(at, body);

      return body;
    }
    m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/?]+)$/.exec(p);
    assert.ok(m, `a path this cluster serves: ${ method } ${ p }`);
    // A leaky cluster finds a record by its name in any namespace, as a read that lost its namespace would.
    const at = leaky && method === 'GET' ? [...store.keys()].find((k) => k.endsWith(`/${ m[2] }`)) || `${ m[1] }/${ m[2] }` : `${ m[1] }/${ m[2] }`;

    if (!store.has(at)) {
      throw gone(m[2]);
    }
    if (method === 'GET') {
      return structuredClone(store.get(at));
    }
    if (method === 'PATCH') {
      const record = store.get(at);

      record.data = { ...record.data, ...JSON.parse(init.body).data };

      return record;
    }
    if (method === 'DELETE') {
      store.delete(at);

      return {};
    }
    throw new Error(`${ method } ${ p }`);
  };

  return { store, calls, k8s };
}

/** A person's agents-api, as agents-api.mjs's client is used: `write(path, body)`, recorded. */
function pod({
  offered = FP, os = '', check = { state: 'connected', detail: {}, tools: { tmux: '3.3a', claude: '2.1.0', agy: 'not found' } }, folder = (f) => f.replace(/^~/, '/home/dev'), folders = undefined, refuse = {}, accepted = true,
} = {}) {
  const writes = [];
  const client = {
    async write(p, body) {
      writes.push([p, structuredClone(body)]);
      if (refuse[p]) {
        throw refuse[p];
      }
      switch (p) {
      case '/machines/key': return { publicKey: PUBLIC(body.id) };
      case '/machines/scan': return { type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAIHost', fingerprint: offered, ...(os ? { os } : {}) };
      case '/machines/pin': return { pinned: true };
      case '/machines/password': return null;
      case '/machines/check': return check;
      case '/machines/use-key': return { accepted };
      case '/machines/folder': return { folder: folder(body.folder), ...(body.list ? { folders } : {}) };
      case '/machines/remove': return { removed: true };
      case '/machines/terminal-end': return { ended: true };
      default: throw new Error(`no ${ p }`);
      }
    },
  };

  return { writes, agents: () => client };
}

let ids = 0;
const nextId = () => `m${ String(++ids).padStart(9, '0') }`;

/** The service over one cluster, and a caller for each person with a pod of their own. */
function rig(opts = {}) {
  const c = cluster(opts);
  const service = machinesService({ k8s: c.k8s, randomId: nextId, now: () => '2026-12-20T12:00:00.000Z' });
  const pods = { [A]: pod(opts.pod), [B]: pod(), [ADMIN]: pod() };
  const who = (userId) => ({ userId, agents: pods[userId].agents });

  return {
    ...c, service, pods, who,
  };
}

const ADD = {
  name: 'home-server', host: 'sshd.machine-test.svc.cluster.local', user: 'dev', signIn: 'key',
};

/** A's machine, added, pinned and checked connected, and a workspace on it. */
async function connected(r, asked = ADD) {
  const { machine } = await r.service.add(r.who(A), asked);

  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  await r.service.check(r.who(A), machine.id);

  return machine;
}

async function refused(promise, status, words) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.status, status, e.message);
    if (words) {
      assert.match(e.message, words);
    }

    return true;
  });
}

// ── Rights per caller (spec 5.4, W2) ─────────────────────────────────────────────────────────────────────────────

test('the page calls every route; the agent pod lists, makes and reads a machine workspace and nothing else; a workspace\'s pod none', () => {
  const agentRoutes = MACHINES_ROUTES.filter((r) => r.agent).map((r) => `${ r.method } ${ r.path }`);

  assert.deepEqual(agentRoutes, ['GET /me/machines', 'POST /me/machines/{id}/workspaces', 'GET /me/machine-workspaces/{name}']);
  for (const route of MACHINES_ROUTES) {
    assert.equal(machinesRight('person', route.op), route, `the page: ${ route.op }`);
    if (route.agent) {
      assert.equal(machinesRight('agent', route.op), route, `the agent pod: ${ route.op }`);
    } else {
      assert.throws(() => machinesRight('agent', route.op), (e) => e.status === 403 && /footer's list/.test(e.message), `the agent pod is refused ${ route.op }`);
    }
    for (const other of ['workspace', 'service', 'unproven', '', undefined]) {
      assert.throws(() => machinesRight(other, route.op), (e) => e.status === 403, `${ other } is refused ${ route.op }`);
    }
  }
  assert.throws(() => machinesRight('workspace', 'list'), /A workspace's pod cannot reach/);
  assert.throws(() => machinesRight('person', 'shell'), (e) => e.status === 404);
});

test('server.mjs serves each machine route once, under its op and class p:me, and no machine route the list does not name', () => {
  const sample = (p) => p.replace('{id}', 'k3x9q2m7ab').replace('{name}', 'home-server').replace('{tab}', 't1');
  const entries = [...server.matchAll(/^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^[^\n]*?\$)\/, async\(m, url, body, req\) => machinesRun\(req, '(\w+)'([^\n]*)\), '([^']+)'\],$/gm)]
    .map(([, method, pattern, op, args, cls]) => ({
      method, pattern: new RegExp(pattern), op, args, cls,
    }));

  assert.equal(entries.length, MACHINES_ROUTES.length, 'one entry per route');
  for (const route of MACHINES_ROUTES) {
    const serving = entries.filter((e) => e.method === route.method && e.pattern.test(sample(route.path)));

    assert.equal(serving.length, 1, `${ route.method } ${ route.path } is served once`);
    assert.equal(serving[0].op, route.op, `${ route.method } ${ route.path } runs ${ route.op }`);
    assert.equal(serving[0].cls, 'p:me', 'the caller\'s own');
    // The id or name the path names, and the body for the routes that take one.
    assert.equal(serving[0].args, `${ /\{(id|name)\}/.test(route.path) ? ', m[1]' : '' }${ /\{tab\}/.test(route.path) ? ', m[2]' : '' }${ ['add', 'pin', 'password', 'check', 'workspaceAdd', 'terminalAdd', 'terminalRename'].includes(route.op) ? ', body' : '' }${ route.op === 'folders' ? ', url.searchParams.get(\'folder\') || \'\'' : '' }${ route.op === 'list' ? ', url.searchParams.has(\'whole\')' : '' }`, route.op);
  }
  // The service's every route has a row, so nothing it can do is unguarded; chatPlace is POST /conversations' own, under
  // MACHINES_CHAT's rights there (tests/machines-b3.test.mjs).
  assert.deepEqual(Object.keys(machinesService({ k8s: async() => ({}), randomId: nextId })).sort(), [...MACHINES_ROUTES.map((r) => r.op), 'chatPlace'].sort());
});

test('machinesRun refuses by the caller\'s class before it reads the person, then runs the route as them with their own pod', async() => {
  const runs = [];
  const make = (cls) => new Function('machinesRight', 'routeGuard', 'personHere', 'personIdOf', 'agentsApiFor', 'machines', 'agentsHeldFor', 'conversationsRing', 'MACHINES_WRITE_OPS', 'hubPublish', `${ slice('machinesRun') }\n${ slice('machinesWho') }\nreturn machinesRun;`)(
    machinesRight,
    { caller: async() => ({ class: cls }) },
    async() => {
      runs.push('personHere');

      return { owner: 'local---u-a1', userId: '' };
    },
    (owner) => /^local---(.+)$/.exec(owner)[1],
    (person) => ({ pod: person.owner }),
    {
      scan: async(who, id) => {
        runs.push(['scan', who.userId, who.agents().pod, id]);

        return { ok: true };
      },
      list: async(who) => {
        runs.push(['list', who.userId]);

        return { machines: [] };
      },
    },
    () => ({ conversations: new Map() }),
    () => {},
    new Set(['scan']),
    () => {},
  );

  await refused(make('agent')({}, 'scan', 'k3x9q2m7ab'), 403);
  await refused(make('workspace')({}, 'list'), 403);
  assert.deepEqual(runs, [], 'refused before anything is read');
  assert.deepEqual(await make('agent')({}, 'list'), { machines: [] });
  assert.deepEqual(await make('person')({}, 'scan', 'k3x9q2m7ab'), { ok: true });
  assert.deepEqual(runs, ['personHere', ['list', 'u-a1'], 'personHere', ['scan', 'u-a1', 'local---u-a1', 'k3x9q2m7ab']]);
});

// ── Records, and whose they are (X1, X2, D7) ────────────────────────────────────────────────────────────────────

test('a key machine is added in its person\'s namespace with a public key line, and nothing secret in the answer (M1)', async() => {
  const r = rig();
  const answer = await r.service.add(r.who(A), { ...ADD, port: '2222' });
  const { machine } = answer;

  assert.equal(routeStatusOf(answer), 201);
  assert.ok(machinesId(machine.id), 'a random id');
  assert.notEqual(machine.id, 'home-server', 'never the name');
  assert.equal(machine.publicKey, `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample workbench-${ machine.id }`);
  assert.deepEqual({
    state: machine.state, pinned: machine.pinned, port: machine.port, signIn: machine.signIn,
  }, {
    state: 'new', pinned: null, port: 2222, signIn: 'key',
  });
  assert.deepEqual(machine.tools, { tmux: null, claude: null, agy: null }, 'nothing checked yet');
  assert.deepEqual(r.pods[A].writes, [['/machines/key', { id: machine.id, name: 'home-server' }]], 'the key is the pod\'s, made on demand');
  assert.deepEqual([...r.store.keys()], [`dev-u-${ A }/machine-${ machine.id }`]);
  assert.equal(r.store.get(`dev-u-${ A }/machine-${ machine.id }`).metadata.labels[MACHINES_KIND.key], 'machine');
  assert.doesNotMatch(JSON.stringify(answer), /PRIVATE KEY|password/i);

  const pw = await r.service.add(r.who(A), { ...ADD, name: 'box', signIn: 'password' });

  assert.equal(pw.machine.publicKey, undefined, 'a password machine has no key until "Use a key instead"');
  assert.equal(r.pods[A].writes.length, 1, 'and none is made for it');
  assert.equal(pw.machine.port, 22, 'the port is 22 unless given');
});

test('another person gets 404 for A\'s machine and its workspace from every route, and lists none of them (X1, W2)', async() => {
  const r = rig();
  const machine = await connected(r);

  await r.service.workspaceAdd(r.who(A), machine.id, { name: 'home-server', folder: '~/home-server' });
  const mark = r.calls.length;

  assert.deepEqual(await r.service.list(r.who(B)), { machines: [] });
  for (const [op, ...args] of [
    ['scan', machine.id], ['pin', machine.id, { fingerprint: FP }], ['password', machine.id, { password: MARKED }], ['check', machine.id], ['useKey', machine.id],
    ['remove', machine.id], ['workspaceAdd', machine.id, { name: 'mine', folder: '~/' }], ['workspaceGet', 'home-server'], ['workspaceRemove', 'home-server'],
  ]) {
    await refused(r.service[op](r.who(B), ...args), 404, /You have no machine/);
  }
  assert.deepEqual(r.pods[B].writes, [], 'B\'s pod is asked nothing about A\'s machine');
  assert.equal(r.store.size, 2, 'A\'s records are as they were');
  // B reads only in B's own namespace, and nothing of B's is written.
  const asked = r.calls.slice(mark);

  assert.ok(asked.length >= 10);
  assert.ok(asked.every((c) => c.path.startsWith(`/api/v1/namespaces/dev-u-${ B }/`) && c.method === 'GET'), JSON.stringify(asked.filter((c) => !c.path.includes(B))));
});

test('asked, the list says whether it is every machine on record: not while one does not read, or the cluster gave no list (V72)', async() => {
  const r = rig();
  const { id } = await connected(r);
  const at = `dev-u-${ A }/machine-${ id }`;
  const record = r.store.get(at);
  const asked = async(who = A) => {
    const { machines, whole } = await r.service.list(r.who(who), true);

    return [machines.length, whole];
  };

  await r.service.workspaceAdd(r.who(A), id, { name: 'home-server', folder: '~/home-server' });
  r.store.set(`dev-u-${ A }/prefs`, { metadata: { namespace: `dev-u-${ A }`, name: 'prefs' }, data: {} });
  assert.deepEqual(await asked(), [1, true], 'its workspace and the person\'s other ConfigMaps are no machines');
  assert.deepEqual(await asked(B), [0, true], 'none is an answer too, and A\'s are not B\'s');
  assert.equal('whole' in await r.service.list(r.who(A)), false, 'a page, which asks every few seconds, reads no more than before');

  for (const [why, change] of [
    ['a newer version\'s, which holds its id elsewhere', { data: { v: '2', machine: JSON.stringify({ id }) } }],
    ['one edited by hand', { data: { ...record.data, id: 'Home' } }],
    ['one that lost its label', { metadata: { ...record.metadata, labels: {} } }],
    ['one with no data', { data: undefined }],
  ]) {
    r.store.set(at, { ...record, ...change });
    assert.deepEqual(await asked(), [0, false], why);
  }
  r.store.set(at, record);
  r.store.set(`dev-u-${ A }/box`, { ...record, metadata: { ...record.metadata, name: 'box' } });
  assert.deepEqual(await asked(), [1, false], 'one by its label, under another name');
  r.store.delete(`dev-u-${ A }/box`);
  assert.deepEqual(await asked(), [1, true]);

  // An answer that is no list, for either read.
  for (const [accept, machines] of [[true, 1], [false, 0]]) {
    const service = machinesService({
      randomId: nextId, k8s: async(p, init) => (!!init?.headers?.accept === accept && !/kind%3Dmachine-workspace/.test(p) ? {} : r.k8s(p, init)),
    });
    const got = await service.list(r.who(A), true);

    assert.deepEqual([got.machines.length, got.whole], [machines, false]);
  }
});

test('an administrator\'s list holds none of anybody else\'s, even from a list that returns them (D7, X2)', async() => {
  const r = rig({ leaky: true });
  const machine = await connected(r);

  await r.service.workspaceAdd(r.who(A), machine.id, { name: 'home-server', folder: '~/home-server' });
  assert.deepEqual(await r.service.list(r.who(ADMIN)), { machines: [] });
  await refused(r.service.scan(r.who(ADMIN), machine.id), 404, /You have no machine/);
  await refused(r.service.workspaceGet(r.who(ADMIN), 'home-server'), 404, /no machine workspace/);
  assert.deepEqual(r.pods[ADMIN].writes, []);
  const everything = [...r.store.values()];

  assert.deepEqual(machinesWorkspaceList(everything, ADMIN), []);
  assert.equal(machinesList(everything, everything, A).length, 1, 'A\'s own are A\'s');
  assert.equal(machinesListPath(ADMIN), '/api/v1/namespaces/dev-u-u-adm/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dmachine');
  assert.equal(machinesListPath(ADMIN, MACHINES_WORKSPACE_KIND), '/api/v1/namespaces/dev-u-u-adm/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dmachine-workspace');
  assert.equal(machinesListPath(''), '', 'nobody has no namespace to list');
  // A record misnamed for what it holds, or without its label, is nobody's.
  const forged = machinesBody(A, 'k3x9q2m7ab', machinesAsked(ADD));

  assert.equal(machinesList([{ ...forged, metadata: { ...forged.metadata, name: 'machine-zzzzzzzzzz' } }], [], A).length, 0);
  assert.equal(machinesList([{ ...forged, metadata: { ...forged.metadata, labels: {} } }], [], A).length, 0);
  assert.equal(machinesList([forged], [], A).length, 1);
});

test('a key or a host key the pod answers that does not read as one is a 502, and nothing is kept', async() => {
  const r = rig();

  r.pods[A].agents().write = async() => ({ publicKey: 'ssh-ed25519 two lines\nworkbench-x' });
  await refused(r.service.add(r.who(A), ADD), 502, /no key that reads as a public key/);
  assert.equal(r.store.size, 0);
  const s = rig({ pod: { offered: 'MD5:aa:bb' } });
  const { machine } = await s.service.add(s.who(A), ADD);

  await refused(s.service.scan(s.who(A), machine.id), 502, /no host key/);
  await refused(s.service.pin(s.who(A), machine.id, { fingerprint: 'MD5:aa:bb' }), 502, /no host key/);
  assert.equal(s.store.get(`dev-u-${ A }/machine-${ machine.id }`).data.pinned, '');
});

// ── Pin, password, check (M3, M4, M-P3, R5) ─────────────────────────────────────────────────────────────────────

test('a pin with another fingerprint than the machine offers now is a 409, and pins nothing (M4)', async() => {
  const r = rig({ pod: { offered: OTHER_FP } });
  const { machine } = await r.service.add(r.who(A), ADD);

  await refused(r.service.pin(r.who(A), machine.id, { fingerprint: FP }), 409, /now offers SHA256:R+, not the fingerprint you confirmed/);
  assert.equal(r.store.get(`dev-u-${ A }/machine-${ machine.id }`).data.pinned, '', 'nothing pinned');
  assert.ok(!r.pods[A].writes.some(([p]) => p === '/machines/pin'), 'nor in the pod');
  await refused(r.service.pin(r.who(A), machine.id, {}), 409, /not the fingerprint you confirmed/);

  const pinned = await r.service.pin(r.who(A), machine.id, { fingerprint: OTHER_FP });

  assert.deepEqual(pinned.machine.pinned, { type: 'ssh-ed25519', fingerprint: OTHER_FP });
  assert.equal(pinned.machine.state, 'new', 'pinned, with no check run: still to finish, its pin kept (N2)');
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/pin', {
    id: machine.id, host: ADD.host, port: 22, type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAIHost',
  }]);
  assert.equal(JSON.parse(r.store.get(`dev-u-${ A }/machine-${ machine.id }`).data.pinned).fingerprint, OTHER_FP);
  // Trusting a new key after a check: what that check said was about the old key, so the machine checks again.
  await r.service.check(r.who(A), machine.id);
  assert.equal((await r.service.list(r.who(A))).machines[0].state, 'connected');
  await r.service.pin(r.who(A), machine.id, { fingerprint: OTHER_FP });
  assert.equal((await r.service.list(r.who(A))).machines[0].state, 'new', 'the old check is gone with the old pin: still to finish (N2)');
});

test('before the pin, the password and the check are 409 and nothing reaches the machine (M3)', async() => {
  const r = rig();
  const { machine } = await r.service.add(r.who(A), { ...ADD, signIn: 'password' });

  await refused(r.service.password(r.who(A), machine.id, { password: MARKED }), 409, /fingerprint first/);
  await refused(r.service.check(r.who(A), machine.id), 409, /fingerprint first/);
  await refused(r.service.useKey(r.who(A), machine.id), 409, /fingerprint first/);
  assert.deepEqual(r.pods[A].writes, [], 'not a key, not a password, not a connection');
  const scanned = await r.service.scan(r.who(A), machine.id);

  assert.deepEqual(scanned, { type: 'ssh-ed25519', fingerprint: FP, os: '' }, 'the scan is allowed: it is how the fingerprint is shown');
});

test('the password goes to the pod and nowhere else: no answer, log line or error says it (M-P3)', async(t) => {
  const r = rig({ pod: { refuse: {} } });
  const { machine } = await r.service.add(r.who(A), { ...ADD, signIn: 'password' });
  const said = [];

  for (const level of ['log', 'error', 'warn', 'info', 'debug']) {
    t.mock.method(console, level, (...args) => said.push(args.map(String).join(' ')));
  }
  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  const answer = await r.service.password(r.who(A), machine.id, { password: MARKED });

  assert.equal(routeStatusOf(answer), 204);
  assert.equal(JSON.stringify(answer), '{}');
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/password', { id: machine.id, password: MARKED }], 'to the pod, once');
  assert.ok(![...r.store.values()].some((c) => JSON.stringify(c).includes(MARKED)), 'in no record');
  // agents-api refusing it with its words, even words that would carry it: the answer's error does not.
  const write = r.pods[A].agents().write;

  r.pods[A].agents().write = async() => {
    throw Object.assign(new Error(`could not write ${ MARKED } to disk`), { status: 500, answer: { error: MARKED } });
  };
  await assert.rejects(r.service.password(r.who(A), machine.id, { password: MARKED }), (e) => {
    assert.equal(e.status, 500);
    assert.equal(e.message, 'could not write [password] to disk');
    assert.ok(!JSON.stringify({ ...e, message: e.message }).includes(MARKED), 'nor anything else on the error');

    return true;
  });
  // One line, of a size a password is.
  for (const bad of ['', `${ MARKED }\n`, `a\rb`, 'x'.repeat(4097), 42, null]) {
    await refused(r.service.password(r.who(A), machine.id, { password: bad }), 400, /one line/);
  }
  assert.ok(!said.some((line) => line.includes(MARKED)), 'never logged');
  r.pods[A].agents().write = write;
  // A key machine has no password to give.
  const keyed = await connected(r, { ...ADD, name: 'keyed' });

  await refused(r.service.password(r.who(A), keyed.id, { password: MARKED }), 409, /signs in with a key/);
});

test('a check keeps what it said, and the list says it; a refusal stays until the person checks again (R5)', async() => {
  const r = rig({ pod: { check: { state: 'key-refused', detail: { line: 'ignored', nested: { a: 1 } }, tools: null } } });
  const { machine } = await r.service.add(r.who(A), ADD);

  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  const check = await r.service.check(r.who(A), machine.id);

  assert.deepEqual(check, {
    state: 'key-refused', detail: { line: 'ignored' }, tools: { tmux: null, claude: null, agy: null }, os: '', at: '2026-12-20T12:00:00.000Z',
  });
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/check', {
    id: machine.id, host: ADD.host, port: 22, user: 'dev', signIn: 'key',
  }], 'where it is and how it signs in, with the call');
  let [listed] = (await r.service.list(r.who(A))).machines;

  assert.deepEqual([listed.state, listed.detail], ['new', { line: 'ignored' }], 'still being added: a step of that, not a problem');
  // Once it has connected, a refusal is one.
  r.store.get([...r.store.keys()][0]).data.adding = '';
  [listed] = (await r.service.list(r.who(A))).machines;
  assert.equal(listed.state, 'key-refused');
  const writes = r.pods[A].writes.length;

  await r.service.list(r.who(A));
  assert.equal(r.pods[A].writes.length, writes, 'a list never connects');
  r.pods[A].agents().write = async() => ({ state: 'online' });
  await refused(r.service.check(r.who(A), machine.id), 502, /no state Workbench knows/);
  assert.equal((await r.service.list(r.who(A))).machines[0].state, 'key-refused', 'kept as it was');
});

test('the found tools: a version, false where not found', async() => {
  const r = rig();
  const machine = await connected(r);
  const [listed] = (await r.service.list(r.who(A))).machines;

  assert.equal(listed.id, machine.id);
  assert.deepEqual(listed.tools, { tmux: '3.3a', claude: '2.1.0', agy: false });
  assert.deepEqual(machinesState({ pinned: { fingerprint: FP }, check: { state: 'new' } }), { state: 'new', detail: {} }, 'a check that said new said nothing: still to finish');
  assert.deepEqual(machinesState({ pinned: null, check: { state: 'connected' } }), { state: 'new', detail: {} }, 'not pinned is new, whatever was said');
});

test('a check that never read the tools keeps each one unknown, so the card says none is missing', async() => {
  // agents-api's answer for a check that did not sign in, or signed in and could not read them.
  const NO_TOOLS = { tmux: null, claude: null, agy: null };
  const r = rig({ pod: { check: { state: 'unreachable', detail: {}, tools: NO_TOOLS } } });
  const machine = await connected(r);
  const [listed] = (await r.service.list(r.who(A))).machines;

  assert.deepEqual([listed.state, listed.tools], ['unreachable', NO_TOOLS]);
  assert.deepEqual(machineToolRows(listed.tools), [], 'no "Not found" row');
  const write = r.pods[A].agents().write;
  const said = async(tools) => {
    r.pods[A].agents().write = async(p, body) => (p === '/machines/check' ? { state: 'connected', detail: {}, tools } : write(p, body));

    return (await r.service.check(r.who(A), machine.id)).tools;
  };

  assert.deepEqual(await said({ tmux: false, claude: '2.1.0', agy: null }), { tmux: false, claude: '2.1.0', agy: null }, 'each as it was said');
  assert.deepEqual(await said({ tmux: 'Not Found', claude: '', agy: true }), { tmux: false, claude: false, agy: null }, 'only false or no version is missing');
  assert.deepEqual(await said({ tmux: 'x'.repeat(121) }), { tmux: 'x'.repeat(120), claude: null, agy: null }, 'a version is kept short');
  assert.deepEqual(await said('3.3a'), NO_TOOLS, 'not an object: nothing read');
  assert.deepEqual((await r.service.list(r.who(A))).machines[0].tools, NO_TOOLS, 'and the list says what the check kept');
});

// ── Adding one as ssh does: the key first, then what the machine takes ──────────────────────────────────────────

test('a machine being added is tried with its key, then takes a password, or goes back to the key; once connected the choice is made', async() => {
  const r = rig({ pod: { check: { state: 'key-refused', detail: { methods: 'publickey,password' }, tools: null } } });
  const { machine } = await r.service.add(r.who(A), ADD);
  const { id } = machine;
  const listed = async() => (await r.service.list(r.who(A))).machines[0];
  const answer = (state, detail = {}) => {
    const write = pod().agents().write;

    r.pods[A].agents().write = async(p, body) => {
      r.pods[A].writes.push([p, structuredClone(body)]);

      return p === '/machines/check' ? { state, detail, tools: null } : write(p, body);
    };
  };

  await refused(r.service.check(r.who(A), id, { signIn: 'key' }), 409, /fingerprint first/);
  await r.service.pin(r.who(A), id, { fingerprint: FP });
  assert.equal((await r.service.check(r.who(A), id, {})).state, 'key-refused', 'the check itself says what happened');
  assert.deepEqual([(await listed()).state, (await listed()).detail], ['new', { methods: 'publickey,password' }], 'the list: not set up, and what it takes');

  // A password handed over: it signs in with that, and no key line is left to be called refused.
  await r.service.password(r.who(A), id, { password: MARKED });
  assert.deepEqual([(await listed()).signIn, (await listed()).publicKey, (await listed()).state], ['password', undefined, 'new']);
  answer('password-refused', { methods: 'publickey,password' });
  await r.service.check(r.who(A), id, {});
  assert.equal(r.pods[A].writes.at(-1)[1].signIn, 'password');
  assert.equal((await listed()).state, 'new', 'a wrong password while adding is a step too');

  // Back to the key: the same line, tried as a key.
  answer('connected');
  assert.equal((await r.service.check(r.who(A), id, { signIn: 'key' })).state, 'connected');
  assert.equal(r.pods[A].writes.at(-1)[1].signIn, 'key');
  assert.deepEqual([(await listed()).signIn, (await listed()).publicKey, (await listed()).state], ['key', machine.publicKey, 'connected']);

  // Connected once: a refusal is a problem, and neither way changes the sign-in any more.
  answer('key-refused');
  await r.service.check(r.who(A), id, {});
  assert.equal((await listed()).state, 'key-refused');
  await refused(r.service.password(r.who(A), id, { password: MARKED }), 409, /signs in with a key/);
  const second = await connected(rigFor(r), { ...ADD, name: 'other', signIn: 'password' });

  await refused(r.service.check(r.who(A), second.id, { signIn: 'key' }), 409, /Use a key instead/);
});

/** The same service with a pod that answers as usual again. */
function rigFor(r) {
  r.pods[A].agents().write = pod().agents().write;

  return r;
}

test('Open a folder: a connected machine\'s folders by name, the home unless one is asked for', async() => {
  const r = rig({ pod: { folders: ['app', 'Home Server', 'a/b', 'bad\nname', '', '.config'] } });
  const machine = await connected(r);

  assert.deepEqual(await r.service.folders(r.who(A), machine.id, ''), { folder: '/home/dev', folders: ['app', 'Home Server', '.config'] }, 'a name that is no one folder\'s is left out');
  assert.deepEqual([r.pods[A].writes.at(-1)[1].folder, r.pods[A].writes.at(-1)[1].list], ['~', true]);
  assert.equal((await r.service.folders(r.who(A), machine.id, '~/app/')).folder, '/home/dev/app/');
  await refused(r.service.folders(r.who(A), machine.id, 'app'), 400, /A folder is a path/);
  await refused(r.service.folders(r.who(B), machine.id, ''), 404);
  const old = rig();
  const before = await connected(old);

  assert.deepEqual((await old.service.folders(old.who(A), before.id, '')).folders, [], 'an agents-api from before it lists none');
  const { machine: fresh } = await r.service.add(r.who(A), { ...ADD, name: 'fresh' });

  await refused(r.service.folders(r.who(A), fresh.id, ''), 409, /fresh is new, not connected/);
  const missing = rig({ pod: { refuse: { '/machines/folder': Object.assign(new Error('No folder'), { status: 422 }) } } });
  const there = await connected(missing);

  await refused(missing.service.folders(missing.who(A), there.id, '~/nope'), 400, /^No folder ~\/nope on home-server\.$/);
});

// ── "Use a key instead" (R4, M-P5) ───────────────────────────────────────────────────────────────────────────────

test('"Use a key instead" makes the key, keeps its line, and moves the machine to it only when the key alone is accepted', async() => {
  const r = rig({ pod: { accepted: false } });
  const { machine } = await r.service.add(r.who(A), { ...ADD, signIn: 'password' });

  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  assert.deepEqual(await r.service.useKey(r.who(A), machine.id), { signIn: 'password', accepted: false, publicKey: PUBLIC(machine.id) }, 'with the line it appended');
  let [listed] = (await r.service.list(r.who(A))).machines;

  assert.deepEqual([listed.signIn, listed.publicKey], ['password', PUBLIC(machine.id)], 'stays on the password, and the card names the line');
  assert.deepEqual(r.pods[A].writes.slice(-2).map(([p]) => p), ['/machines/key', '/machines/use-key']);
  // Only a plain yes moves it: an answer that says nothing leaves it on the password.
  const write = r.pods[A].agents().write;

  r.pods[A].agents().write = async(p, body) => (p === '/machines/use-key' ? {} : write(p, body));
  assert.deepEqual(await r.service.useKey(r.who(A), machine.id), { signIn: 'password', accepted: false, publicKey: PUBLIC(machine.id) });
  await r.service.check(r.who(A), machine.id);
  r.pods[A].agents().write = async(p, body) => (p === '/machines/use-key' ? { accepted: true } : { publicKey: PUBLIC(body.id) });
  assert.deepEqual(await r.service.useKey(r.who(A), machine.id), { signIn: 'key', accepted: true, publicKey: PUBLIC(machine.id) });
  [listed] = (await r.service.list(r.who(A))).machines;
  assert.equal(listed.signIn, 'key');
  // Its key alone just signed in: connected, with the tools its last check saw, not waiting on a check nothing starts.
  assert.deepEqual([listed.state, listed.tools], ['connected', { tmux: '3.3a', claude: '2.1.0', agy: false }]);
  await refused(r.service.useKey(r.who(A), machine.id), 409, /already signs in with a key/);
});

// ── Machine workspaces (W1, W2) ──────────────────────────────────────────────────────────────────────────────────

test('the agent makes a workspace on a connected machine\'s folder: 201 with its page, the folder as the machine resolved it (W1)', async() => {
  const r = rig();
  const machine = await connected(r);

  machinesRight('agent', 'workspaceAdd');
  const answer = await r.service.workspaceAdd(r.who(A), machine.id, { name: 'home-server', folder: '~/home-server' });

  assert.equal(routeStatusOf(answer), 201);
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), {
    workspace: {
      name: 'home-server', machine: machine.id, folder: '/home/dev/home-server', made: '2026-12-20T12:00:00.000Z', url: `${ MACHINES_PAGE }home-server`,
    },
  });
  assert.equal(MACHINES_PAGE, '/dashboard/dev/c/_/machine-workspaces/');
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/folder', {
    id: machine.id, host: ADD.host, port: 22, user: 'dev', signIn: 'key', folder: '~/home-server',
  }]);
  const [listed] = (await r.service.list(r.who(A))).machines;

  assert.deepEqual(listed.workspaces, [{
    name: 'home-server', folder: '/home/dev/home-server', made: '2026-12-20T12:00:00.000Z', url: '/dashboard/dev/c/_/machine-workspaces/home-server',
  }]);
  const got = await r.service.workspaceGet(r.who(A), 'home-server');

  assert.deepEqual(got.machine, {
    id: machine.id, name: 'home-server', state: 'connected', detail: {}, tools: { tmux: '3.3a', claude: '2.1.0', agy: false }, os: '', signedOut: [], signIn: 'key',
  });
  assert.deepEqual(got.terminals, []);
  // Taken, from either machine: names are unique among the person's machine workspaces (W2).
  const second = await connected(r, { ...ADD, name: 'other' });

  const asked = r.pods[A].writes.length;

  await refused(r.service.workspaceAdd(r.who(A), second.id, { name: 'home-server', folder: '~/home-server' }), 409, /already have a machine workspace called home-server/);
  assert.equal(r.pods[A].writes.length, asked, 'a taken name asks the machine nothing');
  // Two machines, each a workspace for a folder of the same basename.
  assert.equal((await r.service.workspaceAdd(r.who(A), second.id, { name: 'home-server-other', folder: '~/home-server' })).workspace.folder, '/home/dev/home-server');
  // Each machine lists its own.
  assert.deepEqual((await r.service.list(r.who(A))).machines.map((m) => [m.name, m.workspaces.map((w) => w.name)]), [['home-server', ['home-server']], ['other', ['home-server-other']]]);
});

test('a folder the machine does not have is a 400 that names it, and nothing is made (W1)', async() => {
  const missing = Object.assign(new Error('No such directory'), { status: 422, answer: { error: 'No such directory', missing: true } });
  const r = rig({ pod: { refuse: { '/machines/folder': missing } } });
  const machine = await connected(r);
  const before = r.store.size;

  await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'nope', folder: '~/nope' }), 400, /^No folder ~\/nope on home-server\.$/);
  assert.equal(r.store.size, before, 'no record');
  for (const folder of ['nope', '', 'relative/path', '~other', `~/a\nb`, '/'.repeat(1025)]) {
    await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'nope', folder }), 400, /A folder is a path/);
  }
  for (const name of ['Home', '-a', 'a'.repeat(41), '', 'a_b']) {
    await refused(r.service.workspaceAdd(r.who(A), machine.id, { name, folder: '~/' }), 400, /is not a workspace name/);
  }
  // Any other refusal is passed on as it came.
  r.pods[A].agents().write = async() => {
    throw Object.assign(new Error('agents-api: it did not answer'), { status: 503 });
  };
  await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'nope', folder: '~/nope' }), 503);
  // A folder answer that is not absolute is no folder.
  r.pods[A].agents().write = async() => ({ folder: 'home/dev' });
  await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'nope', folder: '~/nope' }), 400, /No folder/);
});

test('a machine that is not connected makes no workspace: 409 with its state, said on the answer', async() => {
  const r = rig({ pod: { check: { state: 'unreachable', detail: { why: 'timeout' }, tools: {} } } });
  const { machine } = await r.service.add(r.who(A), ADD);

  await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'x', folder: '~/' }), 409, /home-server is new, not connected/);
  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  await refused(r.service.workspaceAdd(r.who(A), machine.id, { name: 'x', folder: '~/' }), 409, /home-server is new, not connected/);
  await r.service.check(r.who(A), machine.id);
  await assert.rejects(r.service.workspaceAdd(r.who(A), machine.id, { name: 'x', folder: '~/' }), (e) => e.status === 409 && e.state === 'unreachable');
  assert.ok(!r.pods[A].writes.some(([p]) => p === '/machines/folder'), 'the machine is not asked');
  // dev-api's failure answer carries the state beside the words.
  const sendFailure = new Function('send', `${ slice('sendFailure') }\nreturn sendFailure;`)((res, status, body) => ({ status, body }));

  assert.deepEqual(sendFailure({ setHeader() {} }, Object.assign(new Error('home-server is unreachable'), { status: 409, state: 'unreachable' })), {
    status: 409, body: { error: 'home-server is unreachable', state: 'unreachable' },
  });
  assert.deepEqual(sendFailure({ setHeader() {} }, Object.assign(new Error('x'), { status: 400, state: 'unreachable' })).body, { error: 'x' }, 'only on a 409');
});

// ── Remove (M9, W6) ─────────────────────────────────────────────────────────────────────────────────────────────

test('removing a machine stops what runs there by exact names, deletes its records and names the authorized_keys line (M9)', async() => {
  const r = rig();
  const machine = await connected(r);
  const keep = await connected(r, { ...ADD, name: 'keep' });

  await r.service.workspaceAdd(r.who(A), machine.id, { name: 'one', folder: '~/one' });
  await r.service.workspaceAdd(r.who(A), keep.id, { name: 'two', folder: '~/two' });
  const record = r.store.get(`dev-u-${ A }/machine-workspace-one`);

  record.data.terminals = JSON.stringify([{ tab: 't1', title: 'shell', made: 'x' }, { tab: '../x', title: 'forged' }]);
  assert.deepEqual(await r.service.remove(r.who(A), machine.id), { removed: true, authorizedKeysComment: `workbench-${ machine.id }` });
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/remove', { id: machine.id, terminals: [`wb-${ machine.id }-t1`], conversations: [] }]);
  assert.deepEqual([...r.store.keys()].sort(), [`dev-u-${ A }/machine-${ keep.id }`, `dev-u-${ A }/machine-workspace-two`], 'the other machine and its workspace stay (M2)');
  await refused(r.service.remove(r.who(A), machine.id), 404);
});

test('removing a machine workspace ends its terminals by exact name and deletes its record; the machine stays (W6)', async() => {
  const r = rig();
  const machine = await connected(r);

  await r.service.workspaceAdd(r.who(A), machine.id, { name: 'one', folder: '~/one' });
  r.store.get(`dev-u-${ A }/machine-workspace-one`).data.terminals = JSON.stringify([{ tab: 'a1' }, { tab: 'b2' }]);
  assert.deepEqual(await r.service.workspaceRemove(r.who(A), 'one'), { removed: true });
  assert.deepEqual(r.pods[A].writes.slice(-2), [
    ['/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-a1` }], ['/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-b2` }],
  ]);
  assert.deepEqual([...r.store.keys()], [`dev-u-${ A }/machine-${ machine.id }`]);
  await refused(r.service.workspaceGet(r.who(A), 'one'), 404);
});

// ── What a machine is asked as ───────────────────────────────────────────────────────────────────────────────────

test('an address, user and port that ssh could read as an option, or that are no address, are refused', () => {
  assert.deepEqual(machinesAsked({ ...ADD, port: 2222 }), {
    name: 'home-server', host: ADD.host, port: 2222, user: 'dev', signIn: 'key',
  });
  assert.equal(machinesAsked({ ...ADD, host: '10.0.0.5' }).host, '10.0.0.5');
  assert.equal(machinesAsked({ ...ADD, host: 'fd00::5' }).host, 'fd00::5');
  for (const [field, value] of [
    ['host', '-oProxyCommand=x'], ['host', '-p2222'], ['host', '-x'], ['host', ''], ['host', 'a b'], ['host', 'a;b'], ['user', '-l'], ['user', 'a\nb'], ['user', 'corp\\'], ['user', '"dev'], ['user', ''], ['port', 0], ['port', 65536], ['port', '22x'],
    ['signIn', 'agent'], ['name', ''], ['name', '-x'], ['name', 'a'.repeat(64)],
  ]) {
    assert.throws(() => machinesAsked({ ...ADD, [field]: value }), (e) => e.status === 400, `${ field } ${ value }`);
  }
  assert.equal(machinesFolderAsked('~'), '~');
  assert.equal(machinesFolderAsked('/srv/app'), '/srv/app');
  assert.equal(machinesWorkspaceBody(A, 'x', 'notanid0', '/x'), null, 'a machine id is ten of [a-z0-9]');
  assert.equal(machinesBody('', 'k3x9q2m7ab', machinesAsked(ADD)), null, 'nobody has no record');
});

// ── The aggregator, the spec, the status, the secret key ────────────────────────────────────────────────────────

test('the aggregator forwards each of the page\'s machine writes and nothing more', () => {
  const sample = (p) => p.replace('{id}', 'k3x9q2m7ab').replace('{name}', 'home-server').replace('{tab}', 't1');

  for (const route of MACHINES_ROUTES.filter((r) => r.method !== 'GET')) {
    assert.ok(uiAggDevApiAllowed(route.method, sample(route.path)), `${ route.method } ${ route.path }`);
  }
  for (const [method, p] of [['POST', '/me/machines/k3x9q2m7ab/shell'], ['PUT', '/me/machines/k3x9q2m7ab'], ['DELETE', '/me/machines'], ['POST', '/me/machine-workspaces/x'], ['POST', '/me/machines/a/b/scan']]) {
    assert.ok(!uiAggDevApiAllowed(method, p), `${ method } ${ p }`);
  }
});

test('the spec documents each machine route, the agent\'s operation by the name its guide uses', () => {
  for (const route of MACHINES_ROUTES) {
    assert.ok(OPENAPI.paths[route.path]?.[route.method.toLowerCase()], `${ route.method } ${ route.path }`);
  }
  assert.equal(OPENAPI.paths['/me/machines/{id}/workspaces'].post.operationId, 'createMachineWorkspace');
  assert.ok(OPENAPI.paths['/me/machines/{id}/password'].post.responses[204]);
  assert.ok(OPENAPI.paths['/me/machines'].post.responses[201]);
});

test('a route\'s status rides on its answer and leaves the body alone; 204 is sent with no body', () => {
  assert.equal(routeStatusOf({ [ROUTE_STATUS]: 201, a: 1 }), 201);
  assert.equal(routeStatusOf({ a: 1 }), 200);
  assert.equal(routeStatusOf({ [ROUTE_STATUS]: 404 }), 200, 'only a success says its own');
  assert.equal(routeStatusOf(null), 200);
  assert.equal(JSON.stringify({ [ROUTE_STATUS]: 201, a: 1 }), '{"a":1}');
  assert.match(server, /return send\(res, routeStatusOf\(answer\), writeForwardWanted\(method, url\.pathname\)/);
  const sent = [];
  const res = {
    writeHead: (status, headers) => sent.push(['head', status, headers]),
    end: (text) => sent.push(['end', text]),
  };
  const send = new Function(`${ slice('send') }\nreturn send;`)();

  send(res, 204, { servedBy: {} });
  assert.deepEqual(sent, [['head', 204, { 'access-control-allow-origin': '*' }], ['end', undefined]]);
  sent.length = 0;
  send(res, 201, { a: 1 });
  assert.deepEqual(sent[0].slice(0, 2), ['head', 201]);
  assert.equal(sent[1][1], '{"a":1}');
});

test('MACHINE_PASSWORD is a secret key, and lint-ui refuses a plain input bound to it (M-P1); the two lists are one', () => {
  assert.ok(CONNECTION_SECRET_KEYS.includes('MACHINE_PASSWORD'));
  assert.deepEqual(SECRET_INPUT_KEYS, CONNECTION_SECRET_KEYS, 'lint-ui\'s list is the connections\' list');
  assert.equal(secretInputIssues('<UiInput v-model="values.MACHINE_PASSWORD" />').length, 1);
  assert.equal(secretInputIssues('<UiSecretInput v-model="values.MACHINE_PASSWORD" />').length, 0);
});

// ── A Windows machine ────────────────────────────────────────────────────────────────────────────────────────────

test('a machine is Windows by its SSH server\'s word from its key on, then by its check\'s; a word nobody knows is none', async() => {
  const r = rig({ pod: { os: 'windows', check: { state: 'key-refused', detail: {}, tools: null } } });
  const { machine } = await r.service.add(r.who(A), ADD);

  assert.equal((await r.service.scan(r.who(A), machine.id)).os, 'windows');
  assert.equal((await r.service.pin(r.who(A), machine.id, { fingerprint: FP })).machine.os, 'windows');
  await r.service.check(r.who(A), machine.id);
  assert.equal((await r.service.list(r.who(A))).machines[0].os, 'windows', 'a check that did not get in says nothing of it');
  const linux = rig({ pod: { check: { state: 'connected', detail: {}, tools: null, os: 'linux' } } });

  assert.equal((await linux.service.check(linux.who(A), (await connected(linux)).id)).os, 'linux');
  assert.equal((await linux.service.list(linux.who(A))).machines[0].os, 'linux');
  const odd = rig({ pod: { check: { state: 'connected', detail: {}, tools: null, os: '<b>' } } });

  await connected(odd);
  assert.equal((await odd.service.list(odd.who(A))).machines[0].os, '');
});

test('a folder typed as Windows has it is asked for and kept as /c/...; a Windows user name is taken', () => {
  assert.equal(machinesFolderAsked('C:\\Users\\dev\\site'), '/c/Users/dev/site');
  assert.equal(machinesFolderAsked('~\\site'), '~/site');
  assert.throws(() => machinesFolderAsked('C:site'), (e) => e.status === 400 && /on Windows from a drive/.test(e.message));
  for (const user of ['Jo Doe', 'corp\\dev', 'dev@corp.example']) {
    assert.equal(machinesAsked({ ...ADD, user }).user, user);
  }
});
