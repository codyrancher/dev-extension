// Multi-user phase 1's flip (phase1-plan-rev1.md, Edit 3: P1.4's enforce at R2, P1.6c's at R3): with nothing set,
// dev-api enforces where ui-aggregator-api serves this cluster's pages, for callers it cannot place and for a
// workspace's command without a proof alike, so S1, S2, I7, F20.1, F23.2 and F42.1 hold with no hand setting; a
// downstream dev-api still only reports and lets a workspace act as its owner; and a setting, either way, still wins.
// Over dev-api's own route tables as server.mjs has them. A mutation of route-guard.mjs shows the workspace default
// is what the I7 test reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as guard from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'route-guard.mjs');
const expandConvRoutes = (text) => text.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);
const server = expandConvRoutes(fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8'));

/** server.mjs's two tables as the guard reads them (as tests/multiuser-p1-enforce.test.mjs reads them). */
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
  const routes = entries.map((e) => [e.method, e.re, null, /, '([^']*)'\],?$/.exec(e.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l)).at(-1))[1]]);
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
const scratch = {
  class: 'unproven', why: 'mu-c-scratch is not a workspace\'s namespace', names: [], admin: false, namespace: 'mu-c-scratch',
};
const proxy = {
  class: 'unproven', why: 'a pod on the host\'s network', names: [], admin: false, namespace: '', ip: '10.42.0.1',
};
const agent = {
  class: 'agent', names: ['local---u-a'], admin: true, namespace: 'dev-agents',
};
// A's workspace pod: a bare exec carries no proof; a command dev-shell runs for A carries one that holds.
const bare = {
  class: 'workspace', names: [], admin: false, namespace: 'dev-mu-a-ws1', workspace: 'mu-a-ws1', owner: 'local---u-a', proof: null,
  asOwner: { names: ['local---u-a'], admin: true },
};
const proven = {
  ...bare, names: ['local---u-a'], admin: true, proof: { person: 'local---u-a', origin: 'dev-shell' },
};

/** A guard with nothing set but what is given, as dev-api builds it, once it has heard whether the aggregator is here. */
async function guardFor({ local, setting = '', workspaceSetting = '' }, module = guard) {
  const g = module.routeGuardFor({
    classify:         (req) => req.caller,
    objectOf:         objectOwnerFor({ instance: async(name) => instances[name] || null }),
    ownerUser:        async(owner) => (owner === 'local---u-a' ? 'u-a' : ''),
    tables:           () => TABLES,
    setting:          () => setting,
    workspaceSetting: () => workspaceSetting,
    local:            async() => local,
  });

  g.enforcing();
  await new Promise((resolve) => setImmediate(resolve));

  return { g, call: (caller, method, pathname) => g.check({ caller }, method, pathname) };
}

test('this release enforces both by default, where the aggregator is', () => {
  assert.equal(guard.ROUTE_GUARD_ENFORCE_BY_DEFAULT, true);
  assert.equal(guard.ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT, true);
  assert.equal(guard.routeGuardWorkspaceMode('', { local: true }), 'enforce');
  assert.equal(guard.routeGuardWorkspaceMode('', { local: false }), 'enforce', 'P5.6: downstream enforces by default too');
  assert.equal(guard.routeGuardWorkspaceMode(''), 'enforce', 'P5.6: enforces by default on every cluster');
  assert.equal(guard.routeGuardWorkspaceMode('', { local: true, byDefault: false }), 'compat', 'before the release that ships P1.6c\'s enforce');
});

test('nothing set, where the aggregator is: S1, S2, I7, F20.1, F23.2 and F42.1 hold; A, A\'s proven command and the agent pass', async() => {
  const { g, call } = await guardFor({ local: true });

  assert.equal(g.enforcing(), true);
  // S1, S2: nobody dev-api can place.
  for (const caller of [scratch, proxy]) {
    assert.equal((await call(caller, 'GET', '/conversations'))?.status, 401);
    assert.equal((await call(caller, 'POST', '/strata/notes'))?.status, 401);
  }
  assert.equal(await call(scratch, 'GET', '/'), null, 'the health check stays open');
  // I7: a bare exec in A's pod is nobody on A's routes; the same from dev-shell is A.
  for (const pathname of ['/prefs/local---u-a', '/strata/notes']) {
    assert.equal((await call(bare, 'GET', pathname))?.status, 403, pathname);
    assert.equal(await call(proven, 'GET', pathname), null, pathname);
  }
  assert.equal(g.report().workspaceCompat.count, 0, 'nothing passed as its owner');
  // F20.1, F23.2, F42.1: C on A's.
  assert.equal((await call(C, 'GET', '/share/mu-a-ws1/dashboard.tar.gz'))?.status, 403);
  assert.equal((await call(C, 'GET', '/tools/mu-a-ws1/rancher'))?.status, 403);
  assert.equal((await call(C, 'GET', '/prefs/local---u-a'))?.status, 403);
  assert.equal((await call(C, 'PATCH', '/prefs/local---u-a'))?.status, 403);
  for (const [caller, method, pathname] of [[A, 'GET', '/tools/mu-a-ws1/rancher'], [A, 'PATCH', '/prefs/local---u-a'], [agent, 'GET', '/conversations'], [bare, 'POST', '/workspaces/mu-a-ws1/node-modules']]) {
    assert.equal(await call(caller, method, pathname), null, `${ method } ${ pathname }`);
  }
  assert.equal(g.recent().warn, undefined, 'enforcing as it should: nothing to warn of');
});

test('nothing set, downstream: dev-api enforces by default (P5.6)', async() => {
  const { g, call } = await guardFor({ local: false });

  assert.equal(g.enforcing(), true);
  assert.equal((await call(scratch, 'GET', '/conversations'))?.status, 401);
  assert.equal((await call(bare, 'GET', '/prefs/local---u-a'))?.status, 403);
  assert.equal(g.report().workspaceCompat.count, 0);
});

test('a setting still wins, either way', async() => {
  // Report and compat set where enforcing is the default: the way back in, and the health check is told.
  const back = await guardFor({ local: true, setting: 'report', workspaceSetting: 'compat' });

  assert.equal(await back.call(scratch, 'GET', '/conversations'), null);
  assert.equal(await back.call(bare, 'GET', '/prefs/local---u-a'), null);
  assert.equal(back.g.report().workspaceCompat.count, 1);
  assert.equal(back.g.recent().warn, true);
  // Enforce set where the default only reports.
  const strict = await guardFor({ local: false, setting: 'enforce', workspaceSetting: 'enforce' });

  assert.equal((await strict.call(scratch, 'GET', '/conversations'))?.status, 401);
  assert.equal((await strict.call(bare, 'GET', '/prefs/local---u-a'))?.status, 403);
  // The workspace mode alone set back to compat, the caller mode left to its default.
  const compat = await guardFor({ local: true, workspaceSetting: 'compat' });

  assert.equal((await compat.call(scratch, 'GET', '/conversations'))?.status, 401);
  assert.equal(await compat.call(bare, 'GET', '/prefs/local---u-a'), null);
});

test('the settings say what unset now means', async() => {
  const { DEV_SETTINGS_KEYS } = await import('../dev-settings.mjs');

  assert.match(DEV_SETTINGS_KEYS.devApiCallerProof.about, /Unset: enforce where ui-aggregator-api serves this cluster's pages, report elsewhere$/);
  assert.match(DEV_SETTINGS_KEYS.devApiWorkspaceProof.about, /Unset: enforce where ui-aggregator-api serves this cluster's pages, compat elsewhere$/);
});

test('mutation: a workspace mode that stays compat when unset lets a bare exec act as A, which the I7 test refuses', async() => {
  const source = fs.readFileSync(MODULE, 'utf8');
  const from = "byDefault ? 'enforce' : 'compat'";

  assert.equal(source.split(from).length, 2);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-flip-mutant-')), 'route-guard.mjs');

  fs.writeFileSync(file, source.replace(from, "'compat'").replace("'./object-owner.mjs'", `'${ pathToFileURL(path.join(here, '..', 'dev-api', 'object-owner.mjs')).href }'`));
  const { call } = await guardFor({ local: true }, await import(pathToFileURL(file).href));

  assert.equal(await call(bare, 'GET', '/prefs/local---u-a'), null);
});
