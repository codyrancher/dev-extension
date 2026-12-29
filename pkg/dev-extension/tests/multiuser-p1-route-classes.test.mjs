// Multi-user phase 1, step P1.1: every route dev-api serves carries a class the guard can read (S3), and a route
// that names a workspace, a conversation, a tool or a person's preferences says where the name is, so the guard
// asks the right object's owner. A new route without a class fails here rather than being served as `p` unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ROUTE_GUARD_CLASS, routeGuardFind, routeGuardParse, routeGuardOpenApi,
} from '../dev-api/route-guard.mjs';
import { devApiLaidOut } from './dev-api-shipped.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const expandConvRoutes = (text) => text.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);
const server = expandConvRoutes(fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8'));

/**
 * The entries of one table in server.mjs, as written: each starts a line at two spaces with `['METHOD', /re/,` and
 * ends, after any comment lines between it and the next, on a line closing with `, '<class>'],`.
 */
function table(name) {
  const at = server.indexOf(`\nconst ${ name } = [\n`);
  const end = server.indexOf('\n];\n', at);

  assert.ok(at > 0 && end > at, `server.mjs has a table ${ name }`);
  const lines = server.slice(at, end).split('\n').slice(2);
  const entries = [];

  for (const line of lines) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      entries.push({
        method: start[1], source: start[2], re: new RegExp(start[2]), lines: [line],
      });
    } else if (entries.length) {
      entries[entries.length - 1].lines.push(line);
    }
  }
  for (const e of entries) {
    const body = e.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));

    e.cls = /, '([^']*)'\],?$/.exec(body[body.length - 1])?.[1];
  }

  return entries;
}

const routes = table('routes');

/** The handler's own routes, one `{ method, pattern, cls }` a line. */
const handlerRoutes = (() => {
  const at = server.indexOf('\nconst handlerRoutes = [\n');

  assert.ok(at > 0, 'server.mjs has a table handlerRoutes');

  return [...server.slice(at, server.indexOf('\n];\n', at)).matchAll(/^ {2}\{ method: '(GET|POST|PUT|DELETE)', pattern: \/(\^.*?\$)\/, cls: '([^']*)' \},$/gm)]
    .map(([, method, source, cls]) => ({
      method, source, re: new RegExp(source), cls,
    }));
})();
const tables = [handlerRoutes, routes].map((t) => t.map((e) => [e.method, e.re, null, e.cls]));
const classOf = (method, pathname) => routeGuardFind(tables, method, pathname);

test('every route carries a class, and every class is one the guard can read', () => {
  assert.ok(routes.length > 200, `${ routes.length } routes`);
  for (const e of [...routes, ...handlerRoutes]) {
    assert.match(String(e.cls), ROUTE_GUARD_CLASS, `${ e.method } ${ e.source }`);
    const parsed = routeGuardParse(e.cls);

    if (parsed.object) {
      const groups = new RegExp(`${ e.source }|`).exec('').length - 1;
      const needs = ['tool', 'media'].includes(parsed.object) ? parsed.group + 1 : parsed.group;

      assert.ok(groups >= needs, `${ e.method } ${ e.source }: ${ e.cls } reads group ${ needs } of ${ groups }`);
    }
  }
  // As many classes as entries: none was missed by the reading above.
  const marked = server.slice(server.indexOf('\nconst routes = [\n'), server.indexOf('\n];\n', server.indexOf('\nconst routes = [\n')))
    .match(/, '(?:h|a(?::defaults)?|s|[pw](?::[a-z]+\d)?|p:(?:me|gate))'\],$/gm).length;

  assert.equal(marked, routes.length);
});

test('the health check and the network source are the only routes that skip the guard, and the loops still take three elements', () => {
  // The source (P1.10) is asked by dev-api itself through the apiserver's pod proxy, which forwards no credential:
  // it answers only `{ ok: true }` and records the asking address against a nonce dev-api is waiting on.
  assert.deepEqual(routes.filter((e) => e.cls === 'h').map((e) => `${ e.method } ${ e.source }`), ['GET ^\\/$', 'GET ^\\/system\\/network-source$']);
  assert.equal(handlerRoutes.filter((e) => e.cls === 'h').length, 0);
  assert.equal(handlerRoutes.length, (server.slice(server.indexOf('\nconst handlerRoutes = [\n'), server.indexOf('\n];\n', server.indexOf('\nconst handlerRoutes = [\n'))).match(/^ {2}\{/gm) || []).length, 'every entry read');
  // The class is read by the guard alone; the dispatch loops destructure what they always did.
  assert.match(server, /for \(const \[method, pattern, handler\] of routes\)/);
  assert.doesNotMatch(server, /for \(const \[method, pattern, handler, /);
});

test('a route that names an object says which, and the guard finds the name where the route captures it', () => {
  const cases = [
    ['GET', '/workspaces/lte-x/setup', 'p:ws1', ['lte-x']],
    // Main's workspace start (designs/workspace-start): its read, the start and stop, and the presence left doing nothing.
    ['GET', '/workspaces/lte-x/start', 'p:ws1', ['lte-x']],
    ['POST', '/workspaces/lte-x/running', 'p:ws1', ['lte-x']],
    ['POST', '/workspaces/lte-x/presence', 'p:ws1', ['lte-x']],
    ['POST', '/workspaces/lte-x/rancher-token', 'p:ws1', ['lte-x']],
    ['PUT', '/workspaces/lte-x/stage', 'p:ws1', ['lte-x']],
    ['DELETE', '/workspaces/lte-x', 'p:ws1', ['lte-x']],
    ['POST', '/workspaces/lte-x/address-feedback', 'p:ws1', ['lte-x']],
    ['GET', '/tools/lte-x', 'p:ws1', ['lte-x']],
    ['POST', '/tools/lte-x/e2e', 'p:tool1', ['lte-x', 'e2e']],
    ['DELETE', '/tools/lte-x/rancher', 'p:tool1', ['lte-x', 'rancher']],
    ['POST', '/browser/contexts/lte-x/agent', 'p:ws1', ['lte-x']],
    ['GET', '/conversations/p-lte-x-2/screen', 'p:conv1', ['p-lte-x-2']],
    ['POST', '/conversations/agent-3/type', 'p:conv1', ['agent-3']],
    ['DELETE', '/conversations/p-lte-x_down-1', 'p:conv1', ['p-lte-x_down-1']],
    ['POST', '/conversations/p-lte-x-2/image', 'p:conv1', ['p-lte-x-2']],
    ['GET', '/conversations/p-lte-x-2/terminal/abc', 'p:conv1', ['p-lte-x-2']],
    ['GET', '/conversations/p-lte-x-2/chat', 'p:conv1', ['p-lte-x-2']],
    ['PATCH', '/prefs/local---u-abc', 'p:prefs1', ['local---u-abc']],
    ['GET', '/share/lte-x/dashboard.tar.gz', 'p:share1', ['lte-x']],
    ['GET', '/workspace/lte-x/media', 'p:media1', [undefined, 'lte-x']],
    ['GET', '/workspace/set/lte-x/media/file', 'p:media1', ['set/', 'lte-x']],
  ];

  for (const [method, pathname, cls, names] of cases) {
    const found = classOf(method, pathname);
    const parsed = routeGuardParse(found?.cls);

    assert.equal(found?.cls, cls, `${ method } ${ pathname }`);
    assert.deepEqual(names.map((_, i) => found.match[parsed.group + i]), names, `${ method } ${ pathname }`);
  }
  // Every route whose path starts with a workspace's, a conversation's, a tool's or a person's name names an object;
  // a workspace's may instead be its own pod's alone (`w:ws1`).
  const naming = [
    [/^\^\\\/workspaces\\\/\(\[a-z0-9\]/, /^[pw]:ws1$/],
    [/^\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(/, /^(?:p:tool1|a)$/],
    [/^\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\$$/, 'p:ws1'],
    [/^\^\\\/browser\\\/contexts\\\/\(/, 'p:ws1'],
    [/^\^\\\/conversations\\\/\(agent/, 'p:conv1'],
    [/^\^\\\/prefs\\\/\(/, 'p:prefs1'],
  ];

  for (const e of [...routes, ...handlerRoutes]) {
    for (const [source, cls] of naming) {
      if (source.test(e.source)) {
        assert.ok(cls instanceof RegExp ? cls.test(e.cls) : e.cls === cls, `${ e.method } ${ e.source }: ${ e.cls }`);
      }
    }
  }
});

test('the pod-only, administrator-only and person routes are the ones the plan names', () => {
  const expect = {
    w: ['GET /agent-seed', 'GET /agent-seed/version', 'POST /conversations/ring', 'POST /live/shipped'],
    // GET /system/health and GET /live since multi-user R2 (P2.15): the page reads them before Finish, when a person
    // route answers the gate's 409.
    a: ['GET /system/calls', 'GET /system/releases', 'GET /housekeeping', 'POST /vpn/login',
      'PUT /rancher-master', 'POST /live/hold/30', 'GET /system/health', 'GET /live', 'PATCH /settings',
      'GET /system/fs', 'GET /system/fs/file'],
    'a:defaults': ['PUT /actions', 'PUT /skills/x', 'POST /skills/x/reset', 'PUT /comment-style', 'PUT /tours/intro', 'PUT /defaults/layout', 'DELETE /defaults/layout'],
    // Since phase 3's N=42 the caller's own routes are `p:me`: a person bound to Workbench's user roles reaches them.
    // N=44 adds the drawer's: the pass-through to their own pod, the event socket, the Assistant, the list's refresh.
    'p:me': ['GET /me', 'GET /me/owner', 'GET /me/agent', 'GET /me/browser', 'POST /me/browser/start', 'GET /me/ranchers/ec2', 'PUT /me/ranchers/ec2',
      'GET /github/signin', 'POST /github/signin/request', 'POST /github/signin/signout', 'GET /browser/contexts', 'DELETE /browser/tabs/ABCDEF0123456789', 'GET /browser/cdp/json/version',
      'GET /defaults/layout', 'GET /settings', 'GET /vpn', 'GET /tools', 'PUT /me/agent-credential', 'GET /conversations', 'POST /conversations',
      'GET /agents-api/sessions', 'GET /events/stream', 'GET /events', 'GET /assistant', 'POST /conversations/refresh'],
    p: ['GET /workspaces', 'POST /workspaces', 'GET /strata/notes', 'GET /my-work/queue', 'GET /whoami',
      'GET /agent-seed/rollout', 'GET /jira-attachment/1/x.png', 'GET /my-work/pr/1/artifact', 'GET /nothing-serves-this'],
  };

  for (const [cls, list] of Object.entries(expect)) {
    for (const call of list) {
      const [method, pathname] = call.split(' ');

      assert.equal(classOf(method, pathname)?.cls ?? 'p', cls, call);
    }
  }
  assert.equal(classOf('GET', '/')?.cls, 'h');
  // Nothing is `s` in phase 1: the passed-on write is placed by where it came from, not refused as dev-api's own.
  assert.equal([...routes, ...handlerRoutes].filter((e) => e.cls === 's').length, 0);
});

test('the handler\'s own routes are its own patterns, letter for letter, so the guard and the handler agree', () => {
  const handler = server.slice(server.indexOf('const server = http.createServer('), server.indexOf("server.on('upgrade', async"));
  const upgrade = server.slice(server.indexOf("server.on('upgrade', async"));

  for (const e of handlerRoutes) {
    const literal = `/${ e.source }/.exec(url.pathname)`;

    assert.ok(handler.includes(literal) || upgrade.includes(literal), `${ e.method } ${ e.source } is the handler's`);
  }
  // And every pattern the handler tests a path with is in the table, or names no object (the four `p` tests).
  const tested = [...`${ handler }${ upgrade }`.matchAll(/= \/(\^[^\n]*?\$)\/\.exec\(url\.pathname\)/g)].map((m) => m[1]);

  assert.deepEqual(tested.filter((source) => !handlerRoutes.some((e) => e.source === source)), []);
});

test('the shipped server carries the classes and the guard on every road in', () => {
  const src = devApiLaidOut();
  // Asked of the text by includes, so a failure names the piece rather than printing the whole bundle.
  const has = (piece) => assert.ok(src.includes(piece), piece);

  has("[ 'GET', /^\\/$/, async () => ({\n  api: 'ok',");
  // Since multi-user P3.7 the health route answers with the caller's own plan usage.
  has("}), 'h' ], [ 'GET', /^\\/system\\/health$/, async (m, url, body, req) => ({\n  ...systemHealthForCaller(await systemHealth.get(), (await planUsageFor(await personOf(req).catch(() => null), {\n    read: false\n  })).value),\n  capacity: capacity.health()\n}), 'a' ]");
  has('  const guarded = routeGuard.check(req, req.method, url.pathname);\n  const refused = routeGuard.enforcing() ? await guarded : null;\n');
  has('  if (!await upgradeGuarded(req, socket, url)) {');
  has('const asked = routeGuard.topic(client.req, path);');
  // Multi-user P2.4 put `borrowed` after it; phase 4 R2 (P4.11) removes `browserDirect` back to `people.report()`.
  has('    guard: routeGuard.report(),\n    borrowed: people.report()\n  };');
  has('callers: routeGuard.recent()');
});

test('the served spec carries every operation\'s class, and each documented operation is a route the guard finds', () => {
  const openApiSrc = fs.readFileSync(path.join(here, '..', 'dev-api', 'openapi.mjs'), 'utf8');
  const at = openApiSrc.indexOf('export const OPENAPI = {');
  const block = openApiSrc.slice(at, openApiSrc.indexOf('\n};\n', at));
  // The spec's skeleton as written: a path at four spaces, its operations at six.
  const paths = {};
  let current = null;

  for (const line of block.split('\n')) {
    const p = /^ {4}'(\/[^']*)': \{/.exec(line);
    const op = /^ {6}(get|post|put|patch|delete): \{/.exec(line);

    if (p) {
      current = paths[p[1]] = {};
    } else if (op && current) {
      current[op[1]] = {};
    }
  }
  const classed = routeGuardOpenApi({ paths }, tables);
  const ops = Object.entries(classed.paths).flatMap(([template, item]) => Object.entries(item).map(([method, op]) => ({ template, method, cls: op['x-dev-class'] })));

  assert.ok(ops.length > 50, `${ ops.length } documented operations`);
  // What the live check asks of the served spec (S3): no operation without its class.
  assert.deepEqual(ops.filter((o) => !ROUTE_GUARD_CLASS.test(String(o.cls))), []);
  // And the class is the route's, not the default for a path no route serves.
  const unserved = ops.filter((o) => !classOf(o.method.toUpperCase(), o.template.replace(/\{([A-Za-z]+)\}/g, (_, n) => ({
    num: '42', eventId: 'gh-0123456789ab', runId: 'rabcdefghij12', id: 'agent-1', checkId: '7', commentId: '7', kind: 'dev-server', key: 'SURE-1', attachmentId: '7', pageId: '7', minutes: '10',
  }[n] || 'thing'))));

  assert.deepEqual(unserved.map((o) => `${ o.method } ${ o.template }`), []);
  assert.match(server, /\['GET', \/\^\\\/openapi\.json\$\/, async\(\) => \(openApiClassed \|\|= routeGuardOpenApi\(OPENAPI, \[handlerRoutes, routes\]\)\), 'p'\],/);
});
