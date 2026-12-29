// Multi-user phase 1, step P1.1: the guard's decision table (S2-S4), its counters on /system/calls, and the promise
// that report mode never changes an answer. route-guard.mjs and object-owner.mjs over handed-in callers and objects;
// the last test runs the guard as the shipped server wires it, in front of a real HTTP server.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  routeGuardFor, routeGuardRule, routeGuardParse, routeGuardAdminPasses, routeGuardMode, routeGuardWorkspaceMode, routeGuardOpenApi, ROUTE_GUARD_LAST, ROUTE_GUARD_KEYS_MAX,
  ROUTE_GUARD_PROOF_HEADER,
} from '../dev-api/route-guard.mjs';
import { objectOwnerFor, objectOwnerWorkspace } from '../dev-api/object-owner.mjs';
import { systemHealthCallers, systemHealthOf } from '../dev-api/system-health.mjs';
import { devApiLaidOut } from './dev-api-shipped.mjs';

const tables = [[
  ['GET', /^\/$/, null, 'h'],
  ['GET', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/setup$/, null, 'p:ws1'],
  ['POST', /^\/tools\/([a-z0-9-]+)\/([a-z0-9-]+)$/, null, 'p:tool1'],
  ['PATCH', /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/, null, 'p:prefs1'],
  ['GET', /^\/workspace\/(set\/)?([a-z0-9][a-z0-9-]*)\/media$/, null, 'p:media1'],
  ['GET', /^\/conversations\/(agent(?:_[a-z0-9-]+)?-\d+|p-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)\/screen$/, null, 'p:conv1'],
  ['GET', /^\/strata\/notes$/, null, 'p'],
  ['PUT', /^\/actions$/, null, 'a'],
  ['POST', /^\/live\/shipped$/, null, 'w'],
  ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/node-modules$/, null, 'w:ws1'],
  ['POST', /^\/internal$/, null, 's'],
]];
const instances = {
  'lte-a':  { metadata: { labels: { 'dev.rancher.io/owner': 'local---u-alice' } } },
  'lte-b':  { metadata: { labels: { 'dev.rancher.io/owner': 'local---u-bob' } } },
  'lte-old': { metadata: { labels: { 'dev.rancher.io/owner': 'an-old-spelling' } } },
  'lte-none': { metadata: { labels: {} } },
};
const ownerUsers = { 'local---u-alice': 'u-alice', 'local---u-bob': 'u-bob', 'an-old-spelling': '' };

const alice = {
  class: 'person', names: ['local---u-alice'], admin: false, username: 'u-alice', namespace: '',
};
const admin = {
  class: 'person', names: ['local---u-admin'], admin: true, username: 'u-admin', namespace: '',
};
const agent = {
  class: 'agent', names: ['local---u-admin'], admin: true, namespace: 'dev-agents',
};
// A workspace's pod is nobody; `asOwner` is what it acts as where the workspace mode lets it go without a proof.
const wsB = {
  class: 'workspace', names: [], admin: false, namespace: 'dev-lte-b', workspace: 'lte-b', owner: 'local---u-bob', proof: null,
  asOwner: { names: ['local---u-bob'], admin: false },
};
const service = {
  class: 'service', names: [], admin: true, namespace: '',
};
const stranger = {
  class: 'unproven', why: 'no pod has this address', names: [], admin: false, namespace: '', ip: '10.1.2.3',
};

/** A guard over the tables above, classifying each request by its `caller` property. */
function guard({ mode = 'report', workspace = 'compat', clock } = {}) {
  const logged = [];
  const g = routeGuardFor({
    classify:         (req) => req.caller,
    objectOf:         objectOwnerFor({ instance: async(name) => instances[name] || null }),
    ownerUser:        async(owner) => (owner in ownerUsers ? ownerUsers[owner] : ''),
    tables:           () => tables,
    setting:          () => mode,
    workspaceSetting: () => workspace,
    shape:            (p) => p.replace(/\/lte-[a-z]+/g, '/{name}'),
    now:              clock ? () => clock.t : undefined,
    log:              (line) => logged.push(line),
  });

  return { g, logged };
}

const decide = async(caller, method, pathname) => {
  const { g } = guard({ mode: 'enforce' });

  return g.check({ caller }, method, pathname);
};

test('the decision table: owner, administrator, pod-only, administrator-only and unproven', async() => {
  // Owners pass on their own objects; a person on theirs, a workspace on its own, the agent as its standing owner.
  assert.equal(await decide(alice, 'GET', '/workspaces/lte-a/setup'), null);
  assert.equal(await decide(wsB, 'POST', '/tools/lte-b/rancher'), null);
  assert.equal(await decide(alice, 'PATCH', '/prefs/local---u-alice'), null);
  assert.equal(await decide(alice, 'GET', '/conversations/p-lte-a-3/screen'), null);
  // An administrator passes on what nobody owns. Since R2 (P2.15) not on an owner label that names no Rancher user:
  // the owners migration rewrote every such label before R2 installs, so R1's branch for one is gone.
  assert.equal(await decide(admin, 'GET', '/workspaces/lte-none/setup'), null);
  assert.equal((await decide(admin, 'GET', '/workspaces/lte-old/setup'))?.status, 403);
  assert.equal(await decide(admin, 'GET', '/workspaces/lte-gone/setup'), null, 'absent: the handler answers it as it always has');
  assert.equal(await decide(agent, 'GET', '/conversations/agent-1/screen'), null, 'a drawer conversation is nobody\'s yet');
  assert.equal(await decide(admin, 'GET', '/workspace/set/lte-a/media'), null, 'a kept set is nobody\'s');
  // But not on another person's: phase 1 already keeps an administrator out of somebody else's workspace.
  assert.equal((await decide(admin, 'GET', '/workspaces/lte-a/setup'))?.status, 403);
  assert.equal((await decide(agent, 'GET', '/workspaces/lte-b/setup'))?.status, 403);
  // A workspace is not another workspace's owner, whatever it is.
  assert.equal((await decide(wsB, 'POST', '/tools/lte-a/rancher'))?.status, 403);
  // `p` and `a` without an object: administrators.
  assert.equal(await decide(admin, 'GET', '/strata/notes'), null);
  assert.equal((await decide(alice, 'GET', '/strata/notes'))?.status, 403);
  assert.equal((await decide(alice, 'PUT', '/actions'))?.status, 403);
  assert.equal(await decide(agent, 'PUT', '/actions'), null);
  // `w`: a pod's only.
  assert.equal(await decide(wsB, 'POST', '/live/shipped'), null);
  assert.equal(await decide(agent, 'POST', '/live/shipped'), null);
  assert.equal((await decide(admin, 'POST', '/live/shipped'))?.status, 403);
  // `s`: nobody but dev-api; `h`: everybody, the unproven included.
  assert.equal((await decide(admin, 'POST', '/internal'))?.status, 403);
  assert.equal(await decide(service, 'POST', '/internal'), null);
  assert.equal(await decide(stranger, 'GET', '/'), null);
  // A path no route serves is `p`.
  assert.equal((await decide(alice, 'GET', '/no/such/route'))?.status, 403);
  assert.equal(await decide(admin, 'GET', '/no/such/route'), null);
});

test('somebody else\'s object and an absent one are refused alike: the same status and the same words', async() => {
  const theirs = await decide(alice, 'GET', '/workspaces/lte-b/setup');
  const absent = await decide(alice, 'GET', '/workspaces/lte-nothere/setup');

  assert.deepEqual(theirs, absent);
  assert.deepEqual(theirs, { status: 403, body: { error: 'no such workspace here, or not yours' } });
  // The same for a tool and a conversation.
  assert.deepEqual(await decide(alice, 'POST', '/tools/lte-b/e2e'), await decide(alice, 'POST', '/tools/lte-zz/e2e'));
  assert.deepEqual(await decide(alice, 'GET', '/conversations/p-lte-b-1/screen'), await decide(alice, 'GET', '/conversations/p-lte-zz-1/screen'));
  // Only the count tells them apart.
  const { g } = guard();

  await g.check({ caller: alice }, 'GET', '/workspaces/lte-b/setup');
  await g.check({ caller: alice }, 'GET', '/workspaces/lte-nothere/setup');
  assert.deepEqual(g.report().last.map((r) => r.why), ['not the owner', 'absent']);
});

test('an unproven caller is a 401 without callerRefused, which the aggregator would read as its own token refused', async() => {
  for (const [method, pathname] of [['GET', '/strata/notes'], ['GET', '/workspaces/lte-a/setup'], ['POST', '/live/shipped'], ['PUT', '/actions']]) {
    const refused = await decide(stranger, method, pathname);

    assert.equal(refused.status, 401, pathname);
    assert.equal(refused.body.unproven, true);
    assert.equal('callerRefused' in refused.body, false);
  }
  // And nothing is looked up for it: no object's owner is asked about for a caller that is nobody.
  let asked = 0;
  const g = routeGuardFor({
    classify: (req) => req.caller, objectOf: async() => { asked += 1; }, ownerUser: async() => '', tables: () => tables, setting: () => 'enforce',
  });

  await g.check({ caller: stranger }, 'GET', '/workspaces/lte-a/setup');
  assert.equal(asked, 0);
});

test('an administrator check that could not be made is refused as unknown, never guessed', async() => {
  const unknown = { ...alice, admin: null };

  assert.equal((await decide(unknown, 'GET', '/strata/notes'))?.status, 403);
  assert.equal(await decide(unknown, 'GET', '/workspaces/lte-a/setup'), null, 'an owner is an owner whatever else is known');
  assert.equal(routeGuardAdminPasses(unknown), false);
  assert.equal(routeGuardAdminPasses(admin, { owner: 'x', ownerUser: null }), false, 'an owner that could not be looked up');
  assert.equal(routeGuardRule(unknown, routeGuardParse('p')).why, 'administrator unknown');
});

test('report mode never changes an answer: every refusal is null, nothing waits on it, and it is only counted', async() => {
  const { g } = guard({ mode: 'report' });
  const calls = [
    [alice, 'GET', '/strata/notes'], [alice, 'GET', '/workspaces/lte-b/setup'], [stranger, 'PUT', '/actions'], [admin, 'POST', '/live/shipped'], [wsB, 'POST', '/tools/lte-a/x'],
  ];

  for (const [caller, method, pathname] of calls) {
    assert.equal(await g.check({ caller }, method, pathname), null, `${ method } ${ pathname }`);
  }
  assert.equal(g.enforcing(), false);
  const report = g.report();

  assert.equal(report.mode, 'report');
  assert.equal(report.enforced, 0);
  assert.equal(Object.values(report.wouldRefuse).reduce((n, r) => n + r.n, 0), calls.length);
  // A guard that throws is a failure counted, never an answer in report mode.
  const broken = routeGuardFor({
    classify: (req) => req.caller, objectOf: async() => { throw new Error('boom'); }, ownerUser: async() => '', tables: () => tables, setting: () => 'report',
  });

  assert.equal(await broken.check({ caller: alice }, 'GET', '/workspaces/lte-a/setup'), null);
  assert.equal(broken.report().failed, 1);
  const enforcing = routeGuardFor({
    classify: (req) => req.caller, objectOf: async() => { throw new Error('boom'); }, ownerUser: async() => '', tables: () => tables, setting: () => 'enforce',
  });

  assert.equal((await enforcing.check({ caller: alice }, 'GET', '/workspaces/lte-a/setup')).status, 503);
  assert.equal(routeGuardMode(''), 'enforce');
  assert.equal(routeGuardMode('', { byDefault: false }), 'report');
  assert.equal(routeGuardMode('ENFORCE', { byDefault: false }), 'report', 'only the exact word');
});

test('the counters /system/calls shows: by class, route and where from; the last few; bounded', async() => {
  const clock = { t: Date.UTC(2026, 11, 8, 12) };
  const { g } = guard({ clock });

  await g.check({ caller: alice }, 'GET', '/strata/notes');
  await g.check({ caller: alice }, 'GET', '/strata/notes');
  await g.check({ caller: stranger }, 'PUT', '/actions');
  await g.check({ caller: admin }, 'GET', '/strata/notes');
  await g.topic({ caller: wsB }, '/workspaces/lte-a/setup?x=1');
  await g.check({ caller: stranger }, 'GET', '/');
  const report = g.report();

  assert.deepEqual(Object.keys(report).sort(), ['enforced', 'failed', 'last', 'mode', 'seen', 'workspaceCompat', 'wouldRefuse']);
  assert.deepEqual(report.seen, { person: 3, unproven: 1, workspace: 1 }, 'the health check is not classified');
  assert.deepEqual(report.wouldRefuse['person GET /strata/notes person'], {
    n: 2, status: 403, why: 'not an administrator', first: '2026-12-08T12:00:00.000Z', last: '2026-12-08T12:00:00.000Z',
  });
  assert.equal(report.wouldRefuse['unproven PUT /actions address 10.1.2.3'].status, 401);
  assert.equal(report.wouldRefuse['workspace GET /workspaces/{name}/setup (hub) dev-lte-b'].why, 'not the owner');
  assert.deepEqual(report.last[0], {
    at: '2026-12-08T12:00:00.000Z', class: 'person', route: 'GET /strata/notes', from: 'person', status: 403, why: 'not an administrator', user: 'u-alice',
  });
  assert.equal(report.last[3].workspace, 'lte-b');
  // A day's worth for the health check, to the hour.
  assert.deepEqual(g.recent(), { mode: 'report', count: 4, lastAt: '2026-12-08T12:00:00.000Z' });
  clock.t += 26 * 3600_000;
  assert.equal(g.recent().count, 0);
  // Bounded: the last ROUTE_GUARD_LAST one by one, and ROUTE_GUARD_KEYS_MAX kinds before the rest are `other`.
  for (let i = 0; i < ROUTE_GUARD_KEYS_MAX + 5; i++) {
    await g.check({ caller: { ...stranger, ip: `10.9.${ i >> 8 }.${ i & 255 }` } }, 'GET', '/strata/notes');
  }
  const full = g.report();

  assert.equal(full.last.length, ROUTE_GUARD_LAST);
  assert.equal(Object.keys(full.wouldRefuse).length, ROUTE_GUARD_KEYS_MAX + 1);
  assert.ok(full.wouldRefuse.other.n >= 5);
});

test('a workspace is not a person: compat acts as its owner and counts it, report counts it as a refusal too, enforce refuses it', async() => {
  const clock = { t: Date.UTC(2026, 11, 8, 12) };
  // compat, the phase 1 default (an unset setting): as its owner, so nothing it did before changes, and counted.
  const compat = guard({ mode: 'enforce', clock }).g;

  assert.equal(await compat.check({ caller: wsB }, 'POST', '/tools/lte-b/rancher'), null);
  assert.equal(await compat.check({ caller: wsB }, 'POST', '/tools/lte-b/rancher'), null);
  assert.equal(await compat.check({ caller: { ...wsB, workspace: 'lte-c' } }, 'POST', '/tools/lte-b/rancher'), null, 'the same owner\'s other workspace');
  assert.equal((await compat.check({ caller: wsB }, 'POST', '/tools/lte-a/rancher'))?.status, 403, 'its owner\'s rights, no more');
  assert.deepEqual(compat.report().workspaceCompat, {
    mode:  'compat',
    count: 3,
    calls: {
      'POST /tools/{name}/rancher lte-b': { n: 2, first: '2026-12-08T12:00:00.000Z', last: '2026-12-08T12:00:00.000Z' },
      'POST /tools/{name}/rancher lte-c': { n: 1, first: '2026-12-08T12:00:00.000Z', last: '2026-12-08T12:00:00.000Z' },
    },
    // P1.6c: none of these carried a proof (tests/multiuser-p1-workspace-proof.test.mjs counts ones that did).
    proven:  0,
    refused: 0,
  });
  assert.equal(Object.keys(compat.report().wouldRefuse).length, 1, 'only the call its owner could not make either');
  // A pod's own routes are not person routes: never counted as compat.
  assert.equal(await compat.check({ caller: wsB }, 'POST', '/live/shipped'), null);
  assert.equal(compat.report().workspaceCompat.count, 3);

  // report: served as before, and listed with every other would-be refusal so the count reads the same.
  const report = guard({ mode: 'enforce', workspace: 'report' }).g;

  assert.equal(await report.check({ caller: wsB }, 'POST', '/tools/lte-b/rancher'), null);
  assert.equal(report.report().workspaceCompat.count, 1);
  assert.equal(report.report().wouldRefuse['workspace POST /tools/{name}/rancher dev-lte-b'].why, 'no proof');

  // enforce: nobody, on its own workspace too, with the same words whatever the route names.
  const asked = [];
  const strict = routeGuardFor({
    classify:         (req) => req.caller,
    objectOf:         async(kind, name) => { asked.push(name);

      return { exists: true, owner: 'local---u-bob' }; },
    ownerUser:        async() => 'u-bob',
    tables:           () => tables,
    setting:          () => 'enforce',
    workspaceSetting: () => 'enforce',
  });
  const refusal = { status: 403, body: { error: 'A workspace\'s command acts for nobody without a proof: run it through dev-shell.' } };

  assert.deepEqual(await strict.check({ caller: wsB }, 'POST', '/tools/lte-b/rancher'), refusal);
  assert.deepEqual(await strict.check({ caller: wsB }, 'GET', '/workspaces/lte-zz/setup'), refusal);
  assert.deepEqual(await strict.check({ caller: wsB }, 'GET', '/strata/notes'), refusal);
  assert.deepEqual(asked, [], 'no owner is looked up for a caller that is nobody');
  assert.equal(strict.report().workspaceCompat.count, 0);
  // Its pod's own routes still pass, and a person is untouched by the workspace mode.
  assert.equal(await strict.check({ caller: wsB }, 'POST', '/live/shipped'), null);
  assert.equal(await strict.check({ caller: wsB }, 'POST', '/workspaces/lte-b/node-modules'), null);
  assert.equal(await strict.check({ caller: { ...alice, names: ['local---u-bob'], username: 'u-bob' } }, 'GET', '/workspaces/lte-b/setup'), null);
  // In report mode the workspace mode decides what is counted, never what is answered.
  const counting = guard({ mode: 'report', workspace: 'enforce' }).g;

  assert.equal(await counting.check({ caller: wsB }, 'POST', '/tools/lte-b/rancher'), null);
  assert.equal(counting.report().wouldRefuse['workspace POST /tools/{name}/rancher dev-lte-b'].why, 'no proof');
  assert.equal(routeGuardWorkspaceMode(''), 'enforce');
  assert.equal(routeGuardWorkspaceMode('', { byDefault: false }), 'compat');
  assert.equal(routeGuardWorkspaceMode('ENFORCE', { byDefault: false }), 'compat', 'only the exact word');
  assert.equal(routeGuardWorkspaceMode(' report '), 'report');
});

test('a route for one workspace\'s pod passes that pod alone', async() => {
  const { g } = guard({ mode: 'enforce' });
  const call = (caller, name = 'lte-b') => g.check({ caller }, 'POST', `/workspaces/${ name }/node-modules`);

  assert.equal(await call(wsB), null);
  assert.equal((await call(wsB, 'lte-a'))?.status, 403);
  assert.deepEqual((await call(agent))?.body, { error: 'Only this workspace\'s own pod calls this.' });
  assert.equal((await call(admin))?.status, 403);
  assert.equal((await call(stranger))?.status, 401);
  assert.deepEqual(routeGuardParse('w:ws1'), { kind: 'w', object: 'ws', group: 1 });
  assert.equal(routeGuardParse('w:conv1'), null, 'a pod route names a workspace or nothing');
  assert.deepEqual(routeGuardParse('p:tool2'), { kind: 'p', object: 'tool', group: 2 });
});

test('the spec carries each operation\'s class as the guard finds it, and the proof header is reserved', () => {
  const spec = {
    openapi: '3.1.0',
    paths:   {
      '/workspaces/{name}/setup': { parameters: [{ name: 'name' }], get: { summary: 'x' }, post: { summary: 'y' } },
      '/live/shipped':            { post: { summary: 'z' } },
      '/':                        { get: {} },
    },
  };
  const classed = routeGuardOpenApi(spec, tables);

  assert.equal(classed.paths['/workspaces/{name}/setup'].get['x-dev-class'], 'p:ws1');
  assert.equal(classed.paths['/workspaces/{name}/setup'].post['x-dev-class'], 'p', 'no route serves it: `p`, as the guard takes it');
  assert.deepEqual(classed.paths['/workspaces/{name}/setup'].parameters, [{ name: 'name' }], 'not an operation');
  assert.equal(classed.paths['/live/shipped'].post['x-dev-class'], 'w');
  assert.equal(classed.paths['/'].get['x-dev-class'], 'h');
  assert.equal(spec.paths['/live/shipped'].post['x-dev-class'], undefined, 'the spec itself is left as it was');
  assert.equal(ROUTE_GUARD_PROOF_HEADER, 'x-dev-proof');
});

test('a caller is classified once per request however many checks ask', async() => {
  let classified = 0;
  const g = routeGuardFor({
    classify: () => { classified += 1;

      return alice; },
    objectOf: objectOwnerFor({ instance: async(name) => instances[name] || null }), ownerUser: async() => '', tables: () => tables,
  });
  const req = {};

  await g.check(req, 'GET', '/strata/notes');
  await g.topic(req, '/strata/notes');
  await g.topic(req, '/workspaces/lte-a/setup');
  assert.equal(classified, 1);
  assert.equal((await g.caller(req)).class, 'person');
});

test('whose an object is: through its workspace, by its name for preferences, and nobody\'s for the drawer and a kept set', async() => {
  assert.equal(objectOwnerWorkspace('conv', 'p-lte-a_down-2'), 'lte-a');
  assert.equal(objectOwnerWorkspace('conv', 'agent-4'), '');
  assert.equal(objectOwnerWorkspace('media', undefined, 'lte-a'), 'lte-a');
  assert.equal(objectOwnerWorkspace('media', 'set/', 'lte-a'), '');
  const of = objectOwnerFor({ instance: async(name) => instances[name] || null });

  assert.deepEqual(await of('ws', 'lte-b'), {
    kind: 'ws', workspace: 'lte-b', exists: true, owner: 'local---u-bob',
  });
  assert.deepEqual(await of('tool', 'lte-gone', 'e2e'), {
    kind: 'tool', workspace: 'lte-gone', exists: false, owner: '',
  });
  assert.deepEqual(await of('prefs', 'local---u-bob'), {
    kind: 'prefs', workspace: '', exists: true, owner: 'local---u-bob',
  });
  assert.equal((await of('conv', 'agent-2')).exists, true);
  const failing = objectOwnerFor({ instance: async() => { throw new Error('down'); } });

  assert.equal((await failing('ws', 'lte-a')).exists, false, 'a read that fails is none, refused alike');
});

/**
 * The guard as the shipped server wires it into its handler, cut out of the bundle: the two statements before the
 * first route, run in front of a real handler in each mode. The handler answers what it always answered.
 */
function shippedGuardStep() {
  const src = devApiLaidOut();
  const at = src.indexOf('  const guarded = routeGuard.check(req, req.method, url.pathname);');
  const end = src.indexOf('  }\n', src.indexOf('  if (refused) {', at)) + 4;

  assert.ok(at > 0 && end > at, 'the guard is in the shipped handler');

  return src.slice(at, end);
}

test('in front of a real handler, report mode answers every caller exactly as before; enforce refuses', async(t) => {
  const step = shippedGuardStep();

  assert.match(step, /routeGuard\.enforcing\(\) \? await guarded : null/);
  const counted = [];
  const run = async(mode, caller, method, pathname) => {
    const { g } = guard({ mode });
    // eslint-disable-next-line no-new-func
    const gate = new Function('routeGuard', 'inboundCalls', 'send', `return async (req, res, url, shape) => {\n${ step }\n  return false;\n};`)(
      g, { count: (key) => counted.push(key) }, (res, status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));

        return true;
      });
    const server = http.createServer(async(req, res) => {
      const url = new URL(req.url, 'http://dev-api');

      req.caller = caller;
      if (await gate(req, res, url, `${ req.method } ${ url.pathname }`) === false) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ served: `${ req.method } ${ url.pathname }` }));
      }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const answer = await fetch(`http://127.0.0.1:${ server.address().port }${ pathname }`, { method });

    return { status: answer.status, body: await answer.json() };
  };
  const calls = [
    [stranger, 'GET', '/strata/notes'], [alice, 'GET', '/workspaces/lte-b/setup'], [admin, 'PUT', '/actions'], [alice, 'PUT', '/actions'], [wsB, 'POST', '/live/shipped'],
  ];

  for (const [caller, method, pathname] of calls) {
    assert.deepEqual(await run('report', caller, method, pathname), { status: 200, body: { served: `${ method } ${ pathname }` } }, `report: ${ caller.class } ${ method } ${ pathname }`);
  }
  assert.deepEqual(counted, [], 'nothing counted as refused in report mode');
  assert.deepEqual(await run('enforce', stranger, 'GET', '/strata/notes'), {
    status: 401, body: { error: 'dev-api cannot tell who is calling: come through the dashboard, or from a workspace or agent pod.', unproven: true },
  });
  assert.equal((await run('enforce', alice, 'GET', '/workspaces/lte-b/setup')).status, 403);
  assert.equal((await run('enforce', admin, 'PUT', '/actions')).status, 200);
  assert.deepEqual(counted, ['guarded:GET /strata/notes', 'guarded:GET /workspaces/lte-b/setup']);
});

test('the health check says whom the guard refused, or would have, over the last day, and does not ask for attention', () => {
  assert.equal(systemHealthCallers(null), null);
  assert.deepEqual(systemHealthCallers({ mode: 'report', count: 0, lastAt: '' }), {
    mode: 'report', count: 0, lastAt: '', state: 'clear',
  });
  assert.equal(systemHealthCallers({ mode: 'report', count: 3, lastAt: 'x' }).state, 'would-refuse');
  assert.equal(systemHealthCallers({ mode: 'enforce', count: 3, lastAt: 'x' }).state, 'refused');
  const quiet = systemHealthOf({});
  const counting = systemHealthOf({ callers: { mode: 'report', count: 40, lastAt: '2026-12-08T12:00:00.000Z' } });

  assert.equal(counting.callers.count, 40);
  assert.deepEqual(counting.attention, quiet.attention, 'report mode is for reading, not an alarm');
});
