// Multi-user phase 1, step P1.4: the guard enforcing over dev-api's own route tables, as read from server.mjs, for
// the callers the plan's criteria name (S1, S2, S4, F20.1, F23.2, F42.1, I6); when an unset mode enforces (where the
// aggregator is, once the release that ships P1.4 says so); and the health check's warning while report mode is the
// way back in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  routeGuardFor, routeGuardMode, routeGuardRule, routeGuardParse, ROUTE_GUARD_ENFORCE_BY_DEFAULT, ROUTE_GUARD_LOCAL_MS,
} from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const expandConvRoutes = (text) => text.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);
const server = expandConvRoutes(fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8'));

/** server.mjs's two tables as the guard reads them: `routes` entries and `handlerRoutes` objects, with their classes. */
function tables() {
  const at = server.indexOf('\nconst routes = [\n');
  const entries = [];

  for (const line of server.slice(at, server.indexOf('\n];\n', at)).split('\n')) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      entries.push({ method: start[1], re: new RegExp(start[2]), lines: [line] });
    } else if (entries.length) {
      entries.at(-1).lines.push(line);
    }
  }
  const routes = entries.map((e) => {
    const body = e.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));

    return [e.method, e.re, null, /, '([^']*)'\],?$/.exec(body.at(-1))[1]];
  });
  const from = server.indexOf('\nconst handlerRoutes = [\n');
  const handler = [...server.slice(from, server.indexOf('\n];\n', from)).matchAll(/^ {2}\{ method: '(GET|POST)', pattern: \/(\^.*?\$)\/, cls: '([^']*)' \},$/gm)]
    .map(([, method, source, cls]) => [method, new RegExp(source), null, cls]);

  return [handler, routes];
}

const TABLES = tables();
const instances = { 'mu-a-ws1': { metadata: { labels: { 'dev.rancher.io/owner': 'local---u-a' } } } };
const A = {
  class: 'person', names: ['local---u-a'], admin: true, username: 'u-a', namespace: '',
};
const C = {
  class: 'person', names: ['local---u-c'], admin: false, username: 'u-c', namespace: '',
};
// C's scratch pod, and the apiserver's service proxy as D reaches it: an address dev-api cannot place.
const scratch = {
  class: 'unproven', why: 'mu-c-scratch is not a workspace\'s namespace', names: [], admin: false, namespace: 'mu-c-scratch',
};
const proxy = {
  class: 'unproven', why: 'a pod on the host\'s network', names: [], admin: false, namespace: '', ip: '10.42.0.1',
};
const agent = {
  class: 'agent', names: ['local---u-a'], admin: true, namespace: 'dev-agents',
};

function enforcing() {
  return routeGuardFor({
    classify:  (req) => req.caller,
    objectOf:  objectOwnerFor({ instance: async(name) => instances[name] || null }),
    ownerUser: async(owner) => (owner === 'local---u-a' ? 'u-a' : ''),
    tables:    () => TABLES,
    setting:   () => 'enforce',
  });
}

const call = (caller, method, pathname) => enforcing().check({ caller }, method, pathname);

test('S1, S2: a caller dev-api cannot place gets 401 from every route but the health check', async() => {
  const classes = TABLES.flat().map((e) => e[3]);

  assert.ok(classes.length > 220);
  for (const cls of classes) {
    const decision = routeGuardRule(scratch, routeGuardParse(cls));

    assert.equal(decision.pass ? 200 : decision.status, cls === 'h' ? 200 : 401, cls);
  }
  for (const caller of [scratch, proxy]) {
    for (const [method, pathname] of [['GET', '/conversations'], ['GET', '/workspaces'], ['GET', '/strata/notes'], ['GET', '/prefs/local---u-a'], ['GET', '/system/counts'], ['POST', '/system/migrations/rancher-tokens/plan'], ['GET', '/no-such-route']]) {
      const refused = await call(caller, method, pathname);

      assert.equal(refused?.status, 401, `${ method } ${ pathname }`);
      assert.equal(refused.body.unproven, true);
      assert.equal('callerRefused' in refused.body, false);
    }
    assert.equal(await call(caller, 'GET', '/'), null);
  }
});

test('S4, F20.1, F23.2, F42.1: C is refused A\'s workspace, share, Rancher tool and preferences, as if they were not there', async() => {
  const notYours = { status: 403, body: { error: 'no such workspace here, or not yours' } };

  assert.deepEqual(await call(C, 'GET', '/workspaces/mu-a-ws1/setup'), notYours);
  assert.deepEqual(await call(C, 'GET', '/workspaces/mu-zz-none/setup'), notYours, 'the same for one that does not exist (S4)');
  assert.deepEqual(await call(C, 'GET', '/share/mu-a-ws1/dashboard.tar.gz'), { status: 403, body: { error: 'no such share here, or not yours' } });
  assert.deepEqual(await call(C, 'GET', '/tools/mu-a-ws1/rancher'), { status: 403, body: { error: 'no such tool here, or not yours' } });
  assert.equal((await call(C, 'GET', '/prefs/local---u-a'))?.status, 403);
  assert.equal((await call(C, 'PATCH', '/prefs/local---u-a'))?.status, 403);
  // A has each of them, and C their own preferences.
  for (const [method, pathname] of [['GET', '/workspaces/mu-a-ws1/setup'], ['GET', '/share/mu-a-ws1/dashboard.tar.gz'], ['GET', '/tools/mu-a-ws1/rancher'], ['PATCH', '/prefs/local---u-a']]) {
    assert.equal(await call(A, method, pathname), null, `${ method } ${ pathname }`);
  }
  assert.equal(await call(C, 'PATCH', '/prefs/local---u-c'), null);
  // And the administrator-only routes stay A's: the migrations, the counts, the store owner.
  for (const pathname of ['/system/counts', '/system/secret-owner', '/system/migrations']) {
    assert.equal((await call(C, 'GET', pathname))?.status, 403, pathname);
    assert.equal(await call(A, 'GET', pathname), null, pathname);
  }
});

test('I6: the drawer agent keeps working: its seed, its conversations, the lists, and A\'s workspaces', async() => {
  for (const [method, pathname] of [['GET', '/agent-seed'], ['GET', '/conversations'], ['POST', '/conversations/agent-1/type'], ['GET', '/conversations/agent-1/screen'], ['GET', '/workspaces'], ['GET', '/workspaces/mu-a-ws1/setup'], ['POST', '/system/migrations/rancher-tokens/plan']]) {
    assert.equal(await call(agent, method, pathname), null, `${ method } ${ pathname }`);
  }
});

test('unset, the mode enforces only by default and only where the aggregator is; a set mode is the set mode', async() => {
  assert.equal(ROUTE_GUARD_ENFORCE_BY_DEFAULT, true, 'enforcing by default since the release that ships P1.4 (rev1, Edit 3)');
  // Phase 5 (P5.6) enforces by default on every cluster, including downstream.
  assert.equal(routeGuardMode(''), 'enforce', 'enforces by default on every cluster (P5.6)');
  assert.equal(routeGuardMode('', { local: true }), 'enforce');
  assert.equal(routeGuardMode('', { local: true, byDefault: false }), 'report', 'before that release');
  assert.equal(routeGuardMode('', { local: true, byDefault: true }), 'enforce');
  assert.equal(routeGuardMode('', { local: false, byDefault: true }), 'enforce', 'downstream also enforces by default (P5.6)');
  assert.equal(routeGuardMode('report', { local: true, byDefault: true }), 'report', 'the way back in');
  assert.equal(routeGuardMode('enforce'), 'enforce');

  // The guard asks whether the aggregator is here in the background, never on a request's time, and holds it.
  const clock = { t: 0 };
  let asked = 0;
  let setting = '';
  const g = routeGuardFor({
    classify:  (req) => req.caller,
    objectOf:  async() => ({}),
    ownerUser: async() => '',
    tables:    () => TABLES,
    setting:   () => setting,
    local:     async() => { asked += 1;

      return true; },
    byDefault: true,
    now:       () => clock.t,
  });

  assert.equal(g.enforcing(), true, 'enforces by default (P5.6)');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(g.enforcing(), true);
  assert.equal((await g.check({ caller: scratch }, 'GET', '/conversations'))?.status, 401);
  g.enforcing();
  assert.equal(asked, 1, 'held');
  clock.t += ROUTE_GUARD_LOCAL_MS;
  g.enforcing();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked, 2);
  // Report set where the aggregator is: served, and the health check is told.
  setting = 'report';
  assert.equal(await g.check({ caller: scratch }, 'GET', '/conversations'), null);
  assert.equal(g.recent().warn, true);
  // A guard that does not enforce by default never asks, and never warns.
  let never = 0;
  const quiet = routeGuardFor({
    classify: (req) => req.caller, objectOf: async() => ({}), ownerUser: async() => '', tables: () => TABLES, local: async() => { never += 1; return true; }, byDefault: false, workspaceByDefault: false,
  });

  quiet.enforcing();
  await quiet.check({ caller: scratch }, 'GET', '/conversations');
  assert.equal(never, 0);
  assert.equal(quiet.recent().warn, undefined);
});

test('the health check asks for attention while report mode is the way back in, and says how it is undone', () => {
  const warned = systemHealthOf({ callers: { mode: 'report', count: 0, lastAt: '', warn: true } });

  assert.equal(warned.attention, 1);
  assert.match(warned.callers.warn, /DEV_API_CALLER_PROOF or devApiCallerProof says report/);
  assert.equal(systemHealthOf({ callers: { mode: 'report', count: 3, lastAt: '' } }).attention, 0, 'counting is not a warning');
});

test('server.mjs asks whether the aggregator is here by its group, and a 503 is an aggregator that is there', () => {
  // The group itself, from discovery when dev-api's Deployment predates the variable: tests/multiuser-p1-agg-group.test.mjs.
  assert.ok(server.includes('local:     async() => [200, 503].includes((await aggHere()).status),'));
});
