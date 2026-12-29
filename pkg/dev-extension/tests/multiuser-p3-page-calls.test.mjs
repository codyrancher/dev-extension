// Multi-user phase 3, N=45 (phase3-checks.md): a person who is not an administrator loads Workbench and calls none of the
// administrators' routes. D's N=45 found B's drawer-only page calling my-work/queue, workspaces/setup,
// workspaces/{name}/status and registrar (dev-api's own 403s) and the aggregator's workspaces and workspacestatuses
// within seconds of each load, while it drew "Workbench's pages aren't open to you". The lexical list of where a
// non-administrator never gets (mu-p3-user-routes.mjs, MU_P3_ADMIN_SURFACES) had said those were the pages' alone and
// the pages were never drawn for them. They are drawn, before the shell has answered whether the person is an
// administrator (an administrator's page is never held on a guess), and every page read its own data in that moment.
//
// So this runs the page instead (multiuser-p3-page-rig.mjs): main.ts as the plugin loader calls it, the products' init,
// the route table, DevShell and the page under it, the drawer when it comes back open, in the shell's order, at
// 1440x900 and 390x844. Every request to dev-api (either road), every hub subscription and every read of the
// aggregator's own lists is recorded with its initiator, and any outside the drawer's routes fails. The fix it holds
// is admin-hold.mjs: devFetch and the hub hold every other route until the answer, and send none on a page that is
// not an administrator's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { pageRoutesFind, pageRoutesTables } from './mu-p3-page-routes.mjs';
import { MU_P3_HELD_AT_REQUEST, MU_P3_USER_ROUTES } from './mu-p3-user-routes.mjs';
import { UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL } from '../ui-aggregator-api/names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const RIG = path.join(here, 'multiuser-p3-page-rig.mjs');
const OWN = [...new Set([
  ...MU_P3_USER_ROUTES.filter((r) => r.decision === 'own').map((r) => r.call),
  'GET /tools',
  'GET /defaults/layout',
  'PUT /prefs/{x}/layout',
  'DELETE /prefs/{x}/layout',
])];
const W = '/dashboard/dev/c/_';
// Every Workbench route the product registers (routing/index.ts), visited in one tab.
const ROUTES = ['workspaces', 'workspaces/lte-issue-1', 'tools', 'settings', 'automations', 'automations/edit/x', 'skills', 'strata', 'strata/note/n1', 'strata/label/l1', 'releases', 'home', 'setup', 'my-work'];
// Every route walked in the window, with the shell's answer 0.5 s after the last: well inside admin-hold's wait, which
// starts with the first call held (after loadManagement is asked), so the walk sees the hold and not its lapse.
const DWELL_MS = 500;
const DRAWER_ONLY = /Workbench's pages aren't open to you/;

/** A fresh admin-hold.mjs, its state its own. */
const hold = (tag) => import(`${ pathToFileURL(path.join(PKG, 'admin-hold.mjs')).href }?${ tag }`);

/** One scenario in a child process: what it printed. */
function runPage(scenario) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', RIG, JSON.stringify({ own: OWN, ...scenario })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const line = stdout.split('\n').find((l) => l.startsWith('PAGE-RIG '));

      if (!line) {
        reject(new Error(`the page rig printed nothing (exit ${ code }): ${ stderr.slice(-2000) }`));

        return;
      }
      resolve(JSON.parse(line.slice('PAGE-RIG '.length)));
    });
  });
}

const OWN_SHAPES = OWN.map((call) => {
  const [method, shape] = call.split(' ');

  return { method, re: new RegExp(`^${ shape.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{x\}/g, '[^/]+') }$`) };
});
const own = (method, route) => OWN_SHAPES.some((s) => s.method === method && s.re.test(route));

/**
 * Rancher Steve/k8s/v3 calls any signed-in user may make on a non-administrator's page, each with its reason (N=46).
 * Every other `steve`, `k8s`, or `v3` call fails every non-administrator scenario.
 */
const ALLOWED_RANCHER_CALLS = [
  { kind: 'v3', method: 'GET', re: /^\/v3\/users$/, why: 'GET /v3/users?me=true: Rancher answers the signed-in user\'s own record' },
  { kind: 'v3', method: 'GET', re: /^\/v3\/clusters$/, why: 'GET /v3/clusters: Rancher lists clusters the signed-in user may see' },
  { kind: 'v3', method: 'POST', re: /^\/v3\/token$/, why: 'POST /v3/token: any signed-in user mints their own agent credential token' },
  { kind: 'v3', method: 'GET', re: /^\/v3\/tokens$/, why: 'GET /v3/tokens: any signed-in user lists their own tokens to revoke stale ones' },
  { kind: 'v3', method: 'DELETE', re: /^\/v3\/tokens\/[^/]+$/, why: 'DELETE /v3/tokens/{id}: any signed-in user revokes their own stale agent token' },
  { kind: 'steve', method: 'GET', re: /^\/v1\/subscribe$/, why: 'GET /v1/subscribe: Rancher opens its own socket for every signed-in user; whether this browser opens one at all' },
  { kind: 'steve', method: 'GET', re: /^\/v1\/uiplugins$/, why: 'GET /v1/uiplugins: Rancher lets every signed-in user read installed UI plugins' },
];
const allowedRancher = (c) => ALLOWED_RANCHER_CALLS.some((a) => a.kind === c.kind && a.method === c.method && a.re.test(c.route || ''));

const ALLOWED_AGGREGATOR = /^\/(?:workspaces|workspacestatuses|cloudcredentials|ranchercredentials|installations|installationvalues)(?:\/|$)/;
const SCOPE_ALL = /[?&]scope=all(?:&|$)/;

/** The calls outside workbench-user's: admin-only dev-api routes and hub subscriptions, admin aggregator lists, and disallowed Steve/k8s/v3 calls. */
function outside(result) {
  return result.calls.filter((c) => {
    if (c.kind === 'dev-api' || c.kind === 'hub') {
      if (c.route === '/workspaces' && SCOPE_ALL.test(c.where || '')) {
        return true;
      }

      return !own(c.method, c.route);
    }
    if (c.kind === 'aggregator') {
      return !ALLOWED_AGGREGATOR.test(c.route || '');
    }
    if (c.kind === 'steve' || c.kind === 'k8s' || c.kind === 'v3') {
      return !allowedRancher(c);
    }

    return false;
  }).map((c) => `${ c.at }ms ${ c.kind } ${ c.method } ${ c.route || c.where } (${ JSON.stringify(c.install) }) from ${ (c.stack || []).slice(0, 6).join(' <- ') }`);
}

const SAMPLE_SESSION = { id: 'agent-1', title: 'Test', state: 'idle', cli: 'claude', by: 'panel' };

// The scenarios, run at once: each is its own page.
const SCENARIOS = {
  // D's N=45 first load: My Work with the drawer kept open on the Assistant, the shell loading management first.
  desktopDrawer: { size: 'desktop', path: `${ W }/my-work`, drawer: { active: 'assistant' }, runMs: 5000 },
  // D's N=46: a non-administrator with a conversation open on its Terminal: attaches via /me/agent, never lists dev-agents.
  desktopTerminal: {
    size: 'desktop', path: `${ W }/my-work`, drawer: { active: 'agent-1', view: 'terminal' }, sessions: [SAMPLE_SESSION], runMs: 5000,
  },
  // D's second: a phone's /dashboard/home (the login landing takes it to Workbench), the drawer kept open.
  phoneHome:     { size: 'phone', path: '/dashboard/home', drawer: { active: '' }, runMs: 5000 },
  // The phone's Conversations kept open in the tab, drawn before the answer is in.
  phoneConversations: {
    size: 'phone', path: '/dashboard/home', conversationsOpen: true, managementAfterRoute: true, managementMs: 2500, runMs: 5000,
  },
  // The window: every Workbench route drawn and visited while the shell has not answered, then its answer (no).
  desktopWindow: {
    size: 'desktop', path: `${ W }/my-work`, managementAfterRoute: true, managementMs: ROUTES.length * DWELL_MS + 500, dwellMs: DWELL_MS, visit: ROUTES.map((r) => `${ W }/${ r }`), runMs: 5000,
  },
  phoneWindow: {
    size: 'phone', path: `${ W }/my-work`, drawer: { active: '' }, managementAfterRoute: true, managementMs: ROUTES.length * DWELL_MS + 500, dwellMs: DWELL_MS, visit: ROUTES.map((r) => `${ W }/${ r }`), runMs: 5000,
  },
  // An answer that never comes is never guessed, and never hangs the page: nothing of the administrators' for admin-hold's
  // wait, then what was held goes, and dev-api decides.
  unanswered:    {
    size: 'desktop', path: `${ W }/my-work`, managementAfterRoute: true, managementMs: 600_000, runMs: 14_000,
  },
  // The rig sees what it guards against: an administrator's My Work makes those very calls.
  admin:         { size: 'desktop', path: `${ W }/my-work`, admin: true, runMs: 5000 },
  // An administrator's Terminal also attaches via /me/agent and never lists dev-agents (N=46).
  adminTerminal: {
    size: 'desktop', path: `${ W }/my-work`, admin: true, drawer: { active: 'agent-1', view: 'terminal' }, sessions: [SAMPLE_SESSION], runMs: 5000,
  },
  // And an administrator's page drawn before the answer: what was held goes once the shell says yes, the hub included.
  adminWindow:   {
    size: 'desktop', path: `${ W }/my-work`, admin: true, managementAfterRoute: true, managementMs: 2500, runMs: 6000,
  },
};
// Run scenarios with bounded concurrency so parallel JSDOM processes do not starve each other's timers.
const results = (async() => {
  const entries = Object.entries(SCENARIOS);
  const out = {};
  let next = 0;

  await Promise.all(Array.from({ length: 4 }, async() => {
    while (next < entries.length) {
      const [name, s] = entries[next++];

      out[name] = await runPage(s);
    }
  }));

  return out;
})();

test('the page holds exactly the routes dev-api keeps for administrators, so one it opens to a person needs no line here (V73)', async() => {
  const { ADMIN_ROUTES, personRoute } = await hold('list');
  const table = pageRoutesTables(fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8'));
  // A route's path with `{x}` for each segment its pattern takes.
  const shapeOf = (r) => `${ r.method } ${ r.source.replace(/^\^|\$$/g, '').replace(/\((?:\?:)?[^()]*\)/g, '{x}').replace(/\\/g, '') }`;
  const kept = (r) => /^a(?::|$)/.test(r.cls);

  assert.ok(table.length > 300, 'the whole table is read');
  assert.deepEqual([...ADMIN_ROUTES].sort(), [...new Set(table.filter(kept).map(shapeOf))].sort());
  // And none of them is so wide that it takes a person's route with it. A page's path, as the guard finds its route.
  const asked = MU_P3_USER_ROUTES.map(({ call }) => call.split(' '));

  for (const [method, shape] of asked) {
    const route = pageRoutesFind(table, method, shape);

    assert.equal(personRoute(method, shape.replace(/\{x\}/g, 'x1')), !(route && kept(route)), `${ method } ${ shape }`);
  }
  // The one that was forgotten: a workspace's setup waits until its owner's page claims the token.
  assert.equal(personRoute('POST', '/workspaces/lte-issue-1/rancher-token/claim'), true);
});

test('admin-hold: dev-api\'s routes by either road, workbench-user routes let through, admin-only routes held', async() => {
  const { heldForAdmin, devApiRouteOf } = await hold('roads');
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  const agg = (group) => `/k8s/clusters/local/apis/${ group }/v1alpha1`;
  const devapis = (seg, rest = '') => `${ agg(UI_AGG_GROUP_NEUTRAL) }/namespaces/dev-system/devapis/${ seg }/proxy${ rest }`;
  const cases = [
    [`${ proxy }/me`, 'GET', false, '/me'],
    [`${ proxy }/registrar`, 'GET', false, '/registrar'],
    [`${ proxy }/people`, 'GET', true, '/people'],
    [`${ proxy }/live`, 'GET', true, '/live'],
    [`${ proxy }/system/health`, 'GET', true, '/system/health'],
    [devapis('me'), 'GET', false, '/me'],
    [devapis('me', '/agent/start'), 'POST', false, '/me/agent/start'],
    [devapis('prefs', '/local---u-b'), 'PATCH', false, '/prefs/local---u-b'],
    // Phase 5 (P5.4): a person's own My Work layout, queue, workspaces, and strata are let through.
    [devapis('prefs', '/local---u-b/layout'), 'GET', false, '/prefs/local---u-b/layout'],
    [devapis('prefs', '/local---u-b/layout'), 'PUT', false, '/prefs/local---u-b/layout'],
    [devapis('prefs', '/local---u-b/layout'), 'DELETE', false, '/prefs/local---u-b/layout'],
    [devapis('conversations', '/c1/chat?since=4'), 'GET', false, '/conversations/c1/chat'],
    [devapis('my-work', '/queue'), 'GET', false, '/my-work/queue'],
    [devapis('workspaces', '/setup'), 'GET', false, '/workspaces/setup'],
    [devapis('workspaces'), 'GET', false, '/workspaces'],
    [devapis('workspaces', '?scope=all'), 'GET', true, '/workspaces'],
    [devapis('people'), 'GET', true, '/people'],
    [devapis('actions'), 'PUT', true, '/actions'],
    [`wss://rancher.test${ agg(UI_AGG_GROUP_FIRST) }/namespaces/dev-system/streams/hub/proxy/events`, 'GET', false, '/events'],
    [`${ agg(UI_AGG_GROUP_FIRST) }/namespaces/dev-system/streams/agents/proxy/agents-api/stream?id=1`, 'GET', false, '/agents-api/stream'],
    // Aggregator resources granted to workbench-user pass; admin-only aggregator resources stay held.
    [`${ agg(UI_AGG_GROUP_NEUTRAL) }/workspaces`, 'GET', false, null],
    [`${ agg(UI_AGG_GROUP_FIRST) }/workspacestatuses`, 'GET', false, null],
    [`${ agg(UI_AGG_GROUP_NEUTRAL) }/whoamis`, 'GET', true, null],
    // Workbench namespaces, Apps Plus CRDs, catalog apps/repos, global-data secrets, and admin Norman resources are held (N=46).
    ['/k8s/clusters/local/v1/configmaps/dev-system/dev-settings', 'GET', true, null],
    ['/k8s/clusters/local/v1/configmaps/dev-system/dev-my-work', 'GET', true, null],
    ['/k8s/clusters/local/apis/apps/v1/namespaces/dev-agents/deployments/agent', 'GET', true, null],
    ['/k8s/clusters/local/v1/secret/dev-agents/agent-credential', 'GET', true, null],
    ['/k8s/clusters/local/v1/pods/dev-agents', 'GET', true, null],
    ['/k8s/clusters/local/v1/namespaces/dev-lte-issue-1', 'GET', true, null],
    ['/k8s/clusters/local/v1/apps.deployments/dev-lte-issue-1', 'GET', true, null],
    ['/v1/appsplus.io.appinstances/lte-issue-1', 'GET', true, null],
    ['/k8s/clusters/local/v1/appsplus.io.appinstances/lte-issue-1', 'GET', true, null],
    ['/k8s/clusters/local/v1/catalog.cattle.io.apps/cattle-ui-plugin-system/dev-extension', 'GET', true, null],
    ['/k8s/clusters/local/v1/catalog.cattle.io.clusterrepos', 'GET', true, null],
    ['/v1/secrets/cattle-global-data/githubconfig-clientsecret', 'GET', true, null],
    ['/v3/cloudcredentials', 'GET', true, null],
    ['/v3/authconfigs/github', 'GET', true, null],
    // A group's discovery, a person's own namespace, and Rancher's user, token, plugin and cluster APIs go at once.
    [`/k8s/clusters/local/apis/${ UI_AGG_GROUP_NEUTRAL }`, 'GET', false, null],
    ['/k8s/clusters/local/v1/pods/dev-u-u-rigb', 'GET', false, null],
    ['/v3/users?me=true', 'GET', false, null],
    ['/v3/tokens', 'GET', false, null],
    ['/v3/clusters', 'GET', false, null],
    ['/v1/uiplugins', 'GET', false, null],
  ];

  for (const [url, method, held, route] of cases) {
    assert.equal(heldForAdmin(url, method), held, `${ method } ${ url }`);
    assert.equal(devApiRouteOf(url), route, url);
  }
  // A method is part of the route: GET /settings is the person's, PATCH /settings is not.
  assert.equal(heldForAdmin(devapis('settings')), false);
  assert.equal(heldForAdmin(devapis('settings'), 'PATCH'), true);
});

test('admin-hold: an unknown answer is waited for, an administrator\'s goes, anyone else\'s is refused unsent', async() => {
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  for (const admin of [true, false]) {
    const h = await hold(`answer-${ admin }`);
    let settled = '';

    h.holdForAdmin(`${ proxy }/people`).then(() => {
      settled = 'sent';
    }, (e) => {
      settled = `${ e.status } ${ e.message } ${ e.heldOnPage }`;
    });
    // The person's own route never waits, and nothing admin-only goes before the answer.
    await h.holdForAdmin(`${ proxy }/me`);
    await h.holdForAdmin(`${ proxy }/prefs/local---u-b/layout`);
    assert.equal(h.hubMayWatch('/me/usage'), true);
    assert.equal(h.hubMayWatch('/prefs/local---u-b/layout'), true);
    assert.equal(h.hubMayWatch('/live'), false);
    assert.equal(h.hubMayWatch('/workspaces?scope=all'), false);
    await tick();
    assert.equal(settled, '', 'held until the shell answers');
    h.takeAdminAnswer(admin);
    await tick();
    assert.equal(settled, admin ? 'sent' : '403 Only an administrator can use this yet. true');
    assert.equal(h.hubMayWatch('/live'), admin);
    // Once answered, a call is decided at once.
    await (admin ? h.holdForAdmin(`${ proxy }/people`) : assert.rejects(h.holdForAdmin(`${ proxy }/people`), { status: 403 }));
  }
});

test('admin-hold: with no answer by the wait, what is held goes, the hub with it, and a no after it holds again', async() => {
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const h = await hold('lapse');
  let told = 0;
  let settled = '';

  assert.equal(h.ADMIN_ANSWER_WAIT_MS, 10_000);
  h.adminHold.waitMs = 80;
  h.onAdminHold(() => {
    told += 1;
  });
  // Nothing held yet, so nothing waits: the wait starts with the first call held.
  await sleep(120);
  assert.equal(h.adminHold.lapsed, false);
  h.holdForAdmin(`${ proxy }/people`).then(() => {
    settled = 'sent';
  }, (e) => {
    settled = String(e.status);
  });
  await sleep(30);
  assert.equal(settled, '', 'held within the wait');
  assert.equal(h.hubMayWatch('/live'), false);
  await sleep(100);
  assert.equal(settled, 'sent', 'sent once the wait ran out');
  assert.equal(h.adminHold.lapsed, true);
  assert.equal(h.hubMayWatch('/live'), true, 'the hub too');
  assert.equal(told, 1, 'the hub is told to subscribe again');
  // Unanswered still, a new call goes at once.
  await h.holdForAdmin(`${ proxy }/system/health`);
  // A no that comes later holds from then on, and the hub follows it.
  h.takeAdminAnswer(false);
  assert.equal(told, 2);
  assert.equal(h.hubMayWatch('/live'), false);
  await assert.rejects(h.holdForAdmin(`${ proxy }/people`), { status: 403 });
});

test('the answer reaches the hold from the shell, and devFetch and the hub ask it before anything goes', async() => {
  const fs = await import('node:fs');
  const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

  assert.match(read('install-gate.ts'), /markAdmin\(admin\);\n\s+\/\/[^\n]+\n\s+takeAdminAnswer\(admin\);\n\s+resolve\(admin\);/);
  assert.match(read('api.ts'), /const write = !!rest\.method && rest\.method !== 'GET';\n\n(?:\s+\/\/[^\n]+\n)+\s+await holdForAdmin\(path, rest\.method\);/);
  const events = read('events.ts');

  assert.equal((events.match(/watches\.keys\(\)/g) || []).length, 1, 'every subscription is taken from hubPaths');
  assert.match(events, /function hubPaths\(\): string\[\] \{\n\s+return \[\.\.\.watches\.keys\(\)\]\.filter\(hubMayWatch\);/);
  assert.match(events, /\nonAdminHold\(\(\) => sendSubscription\(\)\);/);
});

/** A function's text, by its name: a declaration, a method, a const or an object's key, to its closing brace. */
function functionText(text, name) {
  const head = new RegExp(`(?:function\\s+${ name }\\s*\\(|^\\s*(?:async\\s+)?${ name }\\s*\\(|(?:const|let)\\s+${ name }\\s*=|^\\s*${ name }\\s*:)`, 'm').exec(text);

  if (!head) {
    return '';
  }
  const open = text.indexOf('{', head.index);
  let depth = 0;

  for (let i = open; i < text.length; i++) {
    depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
    if (!depth) {
      return text.slice(head.index, i + 1);
    }
  }

  return text.slice(head.index);
}

test('what is held at the request reaches dev-api by nothing but devFetch and the hub', () => {
  const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
  // Any other request: the browser's fetch, a socket, an event stream, an XMLHttpRequest. A component's fetch() hook is
  // not one.
  const raw = /(?<![\w.$])fetch\((?!\)\s*\{)|new WebSocket\(|new EventSource\(|XMLHttpRequest/;
  // connect.ts' VPC list asks Rancher's own proxy to AWS, not dev-api.
  const elsewhere = /fetch\(`\/meta\/proxy\//;

  for (const site of MU_P3_HELD_AT_REQUEST) {
    const [file, fn] = site.split(':');
    const text = fn ? functionText(read(file), fn) : read(file);

    assert.ok(text, `${ site }: found`);
    assert.deepEqual(text.split('\n').filter((line) => raw.test(line) && !elsewhere.test(line) && !/^\s*(\/\/|\*)/.test(line)), [], site);
  }
});

for (const [name, why] of [
  ['desktopDrawer', 'D\'s desktop load: My Work, the drawer kept open on the Assistant'],
  ['desktopTerminal', 'D\'s N=46 load: My Work, the drawer kept open on a conversation\'s Terminal'],
  ['phoneHome', 'D\'s phone load of /dashboard/home, the drawer kept open'],
  ['phoneConversations', 'the phone\'s Conversations kept open, drawn before the answer'],
  ['desktopWindow', 'every Workbench route at 1440x900 while the shell has not answered, then its no'],
  ['phoneWindow', 'every Workbench route at 390x844 while the shell has not answered, then its no'],
]) {
  test(`N=45/N=46 U1: ${ why }: nothing outside the drawer's routes or allowed Rancher calls, and no page error`, { timeout: 120_000 }, async() => {
    const result = (await results)[name];

    assert.deepEqual(outside(result), [], `${ name }: calls a person's page must not make`);
    assert.deepEqual(result.errors, [], `${ name }: the page ran clean`);
    assert.deepEqual(result.missingImports, [], 'no import webpack would warn of');
    // The person's own reads went, so the rig was looking: GET /me (and on My Work, their layout) through the aggregator.
    assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.route === '/me' && c.status === 200), `${ name }: GET /me`);
    if (name === 'desktopDrawer') {
      assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.route === '/prefs/local---u-rigb/layout' && c.status === 200), 'desktopDrawer: non-admin My Work fetches /prefs/{owner}/layout');
    }
    assert.equal(result.install.admin, false);
    // Phase 5 opens Workbench pages to non-admins with access (no drawer-only stand-in).
    assert.doesNotMatch(result.text, DRAWER_ONLY);
    if (name === 'desktopTerminal') {
      assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.via === 'socket' && c.route === '/conversations/agent-1/terminal'), 'Terminal attached via /me/agent');
      assert.ok(!result.calls.some((c) => String(c.where || '').includes('/v1/pods/dev-agents')), 'never listed dev-agents');
    }
  });
}

test('N=45: an answer that never comes holds the administrators\' calls for the wait, then sends them for dev-api to decide', { timeout: 120_000 }, async() => {
  const { ADMIN_ANSWER_WAIT_MS } = await hold('wait');
  const result = (await results).unanswered;
  const early = outside(result).filter((line) => Number.parseInt(line, 10) < ADMIN_ANSWER_WAIT_MS);
  const late = new Set(result.calls.filter((c) => c.at >= ADMIN_ANSWER_WAIT_MS).map((c) => `${ c.kind } ${ c.method } ${ c.route }`));

  assert.equal(result.install.admin, null);
  assert.doesNotMatch(result.text, DRAWER_ONLY, 'the pages draw while the answer is not in');
  // The wait starts with the first call held, after the page opened, so nothing held goes before it from the page's start.
  assert.deepEqual(early, [], 'nothing of the administrators\' before the wait ran out');
  for (const call of [
    'k8s GET /k8s/clusters/local/v1/configmaps/dev-system/dev-release',
    'k8s GET /k8s/clusters/local/v1/configmaps/dev-system/dev-workspaces',
    'k8s GET /k8s/clusters/local/apis/apps/v1/namespaces/dev-agents/deployments/agent',
  ]) {
    assert.ok(late.has(call), `${ call } after the wait, in ${ [...late].join(', ') }`);
  }
  assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.route === '/me' && c.status === 200 && c.at < ADMIN_ANSWER_WAIT_MS), 'GET /me at once');
  assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.route === '/prefs/local---u-rigb/layout' && c.status === 200 && c.at < ADMIN_ANSWER_WAIT_MS), 'GET /prefs/{owner}/layout at once');
  assert.deepEqual(result.missingImports, []);
  assert.deepEqual(result.errors, [], 'dev-api\'s 403s after it are taken as any refusal is');
});

for (const [name, why] of [['admin', 'with the answer in before the page draws'], ['adminWindow', 'drawn before the answer: held, then sent']]) {
  test(`the rig sees what it guards against: an administrator's My Work makes those calls, ${ why }`, { timeout: 120_000 }, async() => {
    const result = (await results)[name];
    const made = new Set(result.calls.map((c) => `${ c.kind } ${ c.method } ${ c.route }`));

    for (const call of ['dev-api GET /my-work/queue', 'dev-api GET /workspaces/setup', 'aggregator GET /workspaces', 'hub GET /registrar', 'hub GET /my-work/queue']) {
      assert.ok(made.has(call), `${ name }: ${ call } in ${ [...made].join(', ') }`);
    }
    // Every admin-only call (dev-api, hub, or admin aggregator) goes after the answer and never before it.
    for (const c of result.calls.filter((call) => (call.kind === 'aggregator' && !ALLOWED_AGGREGATOR.test(call.route || '')) || ((call.kind === 'dev-api' || call.kind === 'hub') && !own(call.method, call.route)))) {
      assert.equal(c.install?.admin, true, `${ name }: ${ c.kind } ${ c.route } went before the answer`);
    }
    assert.deepEqual(result.errors, []);
    assert.equal(result.install.admin, true);
  });
}

test('N=46: an administrator\'s Terminal also attaches via /me/agent and never lists dev-agents', { timeout: 120_000 }, async() => {
  const result = (await results).adminTerminal;

  assert.deepEqual(result.errors, []);
  assert.equal(result.install.admin, true);
  assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.via === 'socket' && c.route === '/conversations/agent-1/terminal'), 'admin Terminal attaches via /me/agent');
  assert.ok(!result.calls.some((c) => String(c.where || '').includes('/v1/pods/dev-agents')), 'admin Terminal never lists dev-agents either');
});

test('N=46: agentPod uses /me/agent and AgentPanel forkSession does not force a credential remint', () => {
  const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
  const agent = read('agent.ts');
  const agentNowSrc = read('agent-now.ts');
  const panel = read('components/AgentPanel.vue');
  const installNamesSrc = read('install-names.ts');

  assert.doesNotMatch(agent, /\/v1\/pods\/\$\{ AGENT_NS \}/);
  assert.match(agent, /return readAgentPod\(\);/);
  assert.match(agentNowSrc, /export function agentPodName\(/);
  assert.match(agentNowSrc, /if \(agent\?\.state !== 'running'\) \{\n\s+return null;/);
  assert.match(agentNowSrc, /readAgent\(agentNow\.agent\?\.state !== 'running'\)/);
  assert.match(functionText(panel, 'forkSession'), /await this\.refresh\(\{ remint: false \}\);/);
  assert.ok(installNamesSrc.indexOf('uiAggChooseGroup(group);') < installNamesSrc.indexOf('await agentPath()'), 'group chosen before held agentPath()');

  // Exercise agentPodName directly on running, non-running, and malformed pod shapes.
  const m = /export function agentPodName\([^)]*\)[^{]*(\{[\s\S]*?\n\})/.exec(agentNowSrc);

  assert.ok(m, 'agentPodName body found');
  const agentPodName = new Function(`return function agentPodName(agent) ${ m[1] };`)();

  assert.equal(agentPodName({ state: 'running', pod: 'dev-u-u-rigb/agent' }), 'agent');
  assert.equal(agentPodName({ state: 'running', pod: 'dev-agents/agent' }), 'agent');
  assert.equal(agentPodName({ state: 'running', pod: 'agent' }), 'agent');
  assert.equal(agentPodName({ state: 'running', pod: '' }), null);
  assert.equal(agentPodName({ state: 'running', pod: 'dev-u-u-rigb/' }), null);
  assert.equal(agentPodName({ state: 'starting', pod: 'dev-u-u-rigb/agent' }), null);
  assert.equal(agentPodName({ state: 'stopped', pod: 'dev-u-u-rigb/agent' }), null);
  assert.equal(agentPodName(null), null);
});
