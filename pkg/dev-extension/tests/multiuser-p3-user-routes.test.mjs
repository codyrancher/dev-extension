// Multi-user phase 3, N=44 and decision 17 (phase3-plan.md; spec F25.5): B+, who is no administrator but holds
// Workbench's user ClusterRoles (decision 16), gets the drawer and nothing else. Every dev-api route the page names is in
// B's census (mu-p3-user-routes.mjs), each marked by A: `own` routes are the drawer's, whose whole answer is B+'s own, and
// admit a `user` at the guard (p:me, or an object class whose owner passes); every other route is `admin`, keeps its class,
// and every call of it sits behind the page's admin check. A call added later is found by the same scan
// (mu-p3-page-routes.mjs) and fails here until it is marked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { routeGuardFor, routeGuardParse, routeGuardRule } from '../dev-api/route-guard.mjs';
import {
  pageRoutes, pageRoutesFiles, pageRoutesFind, pageRoutesLiterals, pageRoutesTables, pageRoutesWhere,
} from './mu-p3-page-routes.mjs';
import { MU_P3_ADMIN_SURFACES, MU_P3_NOT_CALLS, MU_P3_USER_ROUTES } from './mu-p3-user-routes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const tables = pageRoutesTables(server);

/** Someone with Workbench's user ClusterRoles and no administrator's rights; and someone with neither. */
const USER = {
  class: 'person', admin: false, user: true, names: ['u-test'], finish: '',
};
const NEITHER = { ...USER, user: false };
/** The adopted person, whose objects B+ never owns. */
const OTHER = 'u-adopted';

/** The paths the handler serves before its tables: the guard finds no entry, so they are `p` (route-guard.mjs). */
const OUTSIDE_TABLES = ['GET /my-work/gh-asset', 'GET /my-work/pr/{x}/artifact', 'GET /jira/rest/{x}'];

/**
 * Decision 17's drawer: B+'s record and agent, their own pod's conversations and every action on one, the Assistant,
 * their own pod's sign-in tools, their plan bar and preferences, the socket that carries their subscriptions, and GET /,
 * which is everyone's. A route is `own` only if it is here.
 */
const DRAWER = [
  'GET /', 'GET /me', 'GET /me/agent', 'POST /me/agent/{x}', 'PUT /me/agent-credential', 'GET /me/usage', 'GET /prefs/{x}', 'PATCH /prefs/{x}',
  'GET /conversations', 'POST /conversations', 'POST /conversations/refresh', 'DELETE /conversations/{x}', 'PATCH /conversations/{x}',
  'GET /conversations/{x}/chat', 'POST /conversations/{x}/context', 'POST /conversations/{x}/fork', 'POST /conversations/{x}/image',
  'POST /conversations/{x}/keys', 'POST /conversations/{x}/queue', 'GET /conversations/{x}/read', 'POST /conversations/{x}/rest',
  'GET /conversations/{x}/screen', 'POST /conversations/{x}/start', 'GET /conversations/{x}/terminal', 'POST /conversations/{x}/thinking',
  'POST /conversations/{x}/type', 'GET /agents-api/chat', 'GET /agents-api/commands', 'GET /agents-api/earlier', 'GET /agents-api/options',
  'GET /agents-api/origins', 'GET /agents-api/project-sessions', 'GET /agents-api/report', 'GET /agents-api/sessions', 'GET /agents-api/stream',
  'GET /agents-api/thinking', 'GET /assistant', 'GET /system/agent-tools', 'GET /events', 'GET /events/stream',
  // Phase 4: per-person browser (P4.1/P4.2), admin-gated /vpn status (P4.3), owner-filtered /tools (P4.4), per-person EC2 ranchers (P4.5), shared settings read (P4.7).
  'GET /me/browser', 'POST /me/browser/start', 'GET /browser/contexts', 'DELETE /browser/tabs/{x}',
  'GET /github/signin', 'POST /github/signin/cancel', 'POST /github/signin/dismiss', 'POST /github/signin/login',
  'POST /github/signin/otp', 'POST /github/signin/signout', 'GET /vpn', 'GET /tools', 'GET /me/ranchers/ec2', 'GET /settings',
  // Phase 5: Access gate (P5.4).
  'GET /access/check',
];

/** Decided `admin`, and the page still calls them for anyone: each must still be ungated, so its line goes with B's gate. */
const AWAITING_GATE = new Set([]);

const routeOf = (call) => pageRoutesFind(tables, ...call.split(' '));
const classOf = (call) => routeOf(call)?.cls || 'p';
/** The guard's decision for `caller` on a route of `cls`, on an object `owner` holds when the class names one. */
const ruled = (caller, cls, owner = caller.names[0]) => routeGuardRule(caller, routeGuardParse(cls), { owner, exists: true });
const admits = (caller, cls, owner) => ruled(caller, cls, owner).pass;

/**
 * The text of function `fn` in `text`: from its definition to the brace that closes its body, or ''. The body is the
 * first `{` that ends a line, so a return type written as an object (`): { a: string } {`) is passed over.
 */
function functionText(text, fn) {
  const name = fn.split('.').pop().replace(/[$]/g, '\\$');
  const at = [
    new RegExp(`(?:^|\\n)\\s*(?:export )?(?:default )?(?:async )?function\\*? ?${ name }\\s*\\(`),
    new RegExp(`(?:^|\\n)\\s*(?:export )?const ${ name }\\s*(?::[^=\\n]*)?=`),
    new RegExp(`\\n {2,8}(?:async )?${ name }\\s*\\([^)]*\\)\\s*(?::[^{\\n]*)?\\{`),
    new RegExp(`\\n {2,8}${ name }\\s*:\\s*(?:async )?(?:function|\\(|[a-z]+\\s*=>)`),
  ].map((re) => re.exec(text)?.index ?? -1).filter((i) => i >= 0).sort((a, b) => a - b)[0];

  if (at === undefined) {
    return '';
  }
  const open = text.indexOf('{\n', at);
  let depth = 0;

  for (let i = open; i < text.length; i++) {
    depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
    if (!depth) {
      return text.slice(at, i + 1);
    }
  }

  return text.slice(at);
}

/** Whether a call site (`file:fn`, a hub subscription's ` (hub)` dropped) sits behind the page's admin check. */
function gated(site) {
  const [file, fn = ''] = site.replace(/ \(hub\)$/, '').split(':');

  if (MU_P3_ADMIN_SURFACES.includes(file) || MU_P3_ADMIN_SURFACES.includes(`${ file }:${ fn }`)) {
    return true;
  }
  const body = fn ? functionText(read(file), fn) : '';
  const predicate = file.endsWith('.vue') ? /whenAdminKnown\(|installState\.admin\b|isAdminUser\(/ : /whenAdminKnown\(|installState\.admin\b/;

  return predicate.test(body);
}

test('every call in the list is a route the guard finds, or one the handler serves before its tables', () => {
  for (const { call } of MU_P3_USER_ROUTES) {
    assert.equal(!!routeOf(call), !OUTSIDE_TABLES.includes(call), call);
  }
});

test('every route is marked, own only for the drawer\'s, and each mark is the guard\'s (decision 17, U4)', () => {
  const marked = Object.fromEntries(MU_P3_USER_ROUTES.map((r) => [r.call, r.decision]));

  for (const { call, decision } of MU_P3_USER_ROUTES) {
    const cls = classOf(call);

    assert.equal(decision, DRAWER.includes(call) ? 'own' : 'admin', call);
    if (decision === 'own') {
      // B+'s own: let through, on their own object where the class names one; p:me never to someone with neither.
      assert.equal(admits(USER, cls), true, `${ call } is ${ cls }`);
      assert.equal(cls === 'p:me' && admits(NEITHER, cls), false, `${ call }: someone with neither stays out`);
    } else if (cls !== 'p') {
      // Phase 5 (P5.4) opened `p` routes to workbench-user; `a` routes and other people's objects stay refused to B+.
      assert.equal(admits(USER, cls, OTHER), false, `${ call } is ${ cls }, and lets B+ through`);
    }
  }
  assert.deepEqual(DRAWER.filter((call) => !marked[call]), [], 'every drawer route is in the list');
  // Mutation: GET /agents-api/([a-z-]+) back to `p` in handlerRoutes - the drawer's sessions line fails.
});

test('U4: what stays closed answers dev-api\'s own 403 to B+, and the cluster\'s health and live build stay administrators\'', () => {
  // Phase 5 (P5.4) opened `p` routes to workbench-user; `a` routes and another person's objects stay closed to B+.
  const closed = {
    'GET /system/health': 'GET /system/health', 'GET /live': 'GET /live',
    'GET /system/migrations': 'GET /system/migrations', 'GET /people': 'GET /people', 'GET /prefs/{x}': `GET /prefs/${ OTHER }`,
  };

  for (const [call, asked] of Object.entries(closed)) {
    const decision = ruled(USER, classOf(asked), OTHER);

    assert.equal(decision.status, 403, asked);
    assert.match(decision.body.error, /^(Only an administrator can (use|change) this( yet)?\.|no such preferences here, or not yours)$/, asked);
    assert.ok(MU_P3_USER_ROUTES.some((r) => r.call === call), `${ call } is in the list`);
  }
  // p:me is refused before Finish like any person's route, and an administrator's page reads the Finish gate here; the
  // drawer's sign-in reads B+'s own `cli` from GET /me/usage instead.
  assert.equal(classOf('GET /system/health'), 'a');
  assert.equal(classOf('GET /live'), 'a');
  assert.equal(classOf('GET /workspaces'), 'p');
  assert.match(server, /\['GET', \/\^\\\/me\\\/usage\$\/, [\s\S]{0,700}?cli: systemHealthCli\(value\),\n {4}\};\n {2}\}, 'p:me'\],/);
});

test('every admin call sits behind the page\'s admin check (decision 17: the page does not call it for B+)', () => {
  // The check reads a function's own text: one that asks installState.admin is behind it, its neighbor is not.
  assert.equal(gated('connect.ts:connectContext'), true);
  assert.equal(gated('agent-signin.ts:requireAgentSignin'), /installState\.admin\b|whenAdminKnown\(/.test(functionText(read('agent-signin.ts'), 'requireAgentSignin')));
  assert.equal(gated('live-feed.ts:anything'), true, 'an admin surface');
  for (const { call, from } of MU_P3_USER_ROUTES.filter((r) => r.decision === 'admin')) {
    const open = from.filter((site) => !gated(site));

    if (AWAITING_GATE.has(call)) {
      assert.ok(open.length, `${ call } is gated now: take it out of AWAITING_GATE`);
    } else {
      assert.deepEqual(open, [], `${ call } is called for anyone from these`);
    }
  }
});

test('every route the page names is in the list, by method too, so a new call is marked before it ships (N=44)', () => {
  const listed = MU_P3_USER_ROUTES.map((r) => `${ r.call.split(' ')[0] } ${ routeOf(r.call)?.source }`);
  const missing = [];

  for (const route of pageRoutes(PKG)) {
    const sites = route.sites.filter((s) => !MU_P3_NOT_CALLS.includes(s.replace(/:\d+:/, ':')));

    if (sites.length && !listed.includes(`${ route.method } ${ route.source }`) && route.cls !== 'h') {
      missing.push(`${ route.method } ${ route.shape } (${ route.cls }) from ${ sites.join(', ') }`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the paths built at run time are built by the builders the list names, and no other', () => {
  // A function that puts DEV_API before a path it was handed: the scan sees its callers' tails only, so a new one is
  // read by hand into the list before it is added here.
  const builders = new Set();

  for (const file of pageRoutesFiles(PKG)) {
    const text = read(file);

    for (const lit of pageRoutesLiterals(text)) {
      const tail = /^\$\{\s*(?:DEV_API|PASS|DEV_API_PREFS)\s*\}\$\{\s*([^}]*?)\s*\}/.exec(lit.raw)?.[1];

      if (tail !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(tail)) {
        builders.add(`${ file }:${ pageRoutesWhere(text, lit.at).fn }`);
      }
    }
  }
  assert.deepEqual([...builders].sort(), BUILDERS);
});

/** One of server.mjs's functions, as written. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** `names` from `code`, run with `stubs` in scope. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

test('U2: B+\'s pass-through reaches B+\'s own pod, or nothing, never the adopted pod; an administrator\'s is as before', async() => {
  const refused = Object.assign(new Error('Only an administrator can use this yet.'), { status: 403 });
  const { agentsApiOf } = built({
    // partsPersonOf as server.mjs runs it: the request's person, a record made first where it may be.
    partsPersonOf:       async(req) => {
      req.devPerson = req.person;
    },
    agentPlacesAdopted:  (person) => person?.agentPod === 'adopted',
    personPodNamespace:  (person) => (!person || person.agentPod === 'adopted' ? '' : `dev-u-${ person.userId }`),
    agentsApiOwn:        { of: (owner, namespace) => `own ${ namespace }` },
    agentsApiClient:     'dev-agents/agent',
    routeGuard:          { caller: async(req) => ({ admin: req.admin }) },
    failure:             (status, message) => Object.assign(new Error(message), { status }),
  }, ['agentPodNamespaceOf', 'agentsApiFor', 'agentsApiOf'].map(slice).join('\n'), ['agentsApiOf']);
  const of = (person, admin = false) => agentsApiOf({ person, admin }).catch((e) => `${ e.status } ${ e.message }`);
  const record = { owner: 'u-b', userId: 'u-b', record: true };

  assert.equal(await of(record), 'own dev-u-u-b', 'B+\'s own pod');
  assert.equal(await of({ owner: 'u-b', userId: 'u-b', record: false }), '409 Your agent has no pod of its own yet.', 'no record: nothing');
  assert.equal(await of({ owner: 'u-b', record: false, refused }), '403 Only an administrator can use this yet.');
  assert.equal(await of(null), '409 Your agent has no pod of its own yet.', 'nobody: nothing');
  assert.equal(await of({ ...record, agentPod: 'adopted' }), 'dev-agents/agent', 'the adopted person\'s pod is their own');
  assert.equal(await of({ owner: 'u-a', record: false }, true), '409 Your agent has no pod of its own yet.', 'R2: an administrator without a record does not fall back to dev-agents/agent');
  assert.equal(await of(record, true), 'own dev-u-u-b');
  // Mutation: agentsApiOf back to agentsApiFor(await personOf(req)) with no check - the no-record line answers the adopted pod.
});

test('U3: each subscription on the socket is judged by its own path\'s class, as the subscriber (decision 17)', async() => {
  const guard = routeGuardFor({
    classify: async(req) => req.caller,
    objectOf: async(kind, a) => ({ owner: a, exists: true }),
    tables:   () => [tables.map((r) => ({ method: r.method, pattern: r.re, cls: r.cls }))],
    setting:  () => 'enforce',
  });
  const joined = [];
  const { joinGuarded } = built({
    routeGuard: guard,
    join:       (client, path) => joined.push(path),
    hubKey:     (client, path) => `${ client.owner }\u0000${ path }`,
  }, slice('joinGuarded'), ['joinGuarded']);
  const frames = [];
  const client = {
    req: { caller: USER }, owner: 'u-test', alive: true, send: (text) => frames.push(JSON.parse(text)),
  };

  for (const path of ['/system/health', '/workspaces', '/live', `/prefs/${ OTHER }`, '/assistant', '/conversations', '/prefs/u-test']) {
    joinGuarded(client, path);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Phase 5 (P5.4): B+ may watch `p` and own routes (`/workspaces`, `/assistant`, `/conversations`, own `/prefs`); admin and other people's routes are refused.
  assert.deepEqual(joined, ['/workspaces', '/assistant', '/conversations', '/prefs/u-test']);
  assert.deepEqual(frames.map((f) => f.t), ['/system/health', '/live', `/prefs/${ OTHER }`]);
  assert.ok(frames.every((f) => Object.keys(f).sort().join() === 'e,t'), 'an error, never a value');
  // Mutation: joinGuarded joins every path once the socket is let in (`return join(client, path)` first) - the first deepEqual fails.
});

/** Set from the scan at N=44 and read by hand: each builder's callers are in the list. */
const BUILDERS = [
  'conversations.ts:conversationApi', 'events.ts:readPath', 'finish-update.ts:api', 'github-store.ts:readGithubItem', 'github.ts:devApi',
  'home/layout-source.ts:watchLayout', 'pod-state.ts:ask', 'pod-state.ts:open', 'prefs.ts:patchPrefs', 'reviews.ts:api', 'reviews.ts:devApiUrl',
  'workspace-service.ts:call',
];
