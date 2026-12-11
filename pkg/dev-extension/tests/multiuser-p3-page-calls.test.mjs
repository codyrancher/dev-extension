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

import { MU_P3_HELD_AT_REQUEST, MU_P3_USER_ROUTES } from './mu-p3-user-routes.mjs';
import { UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL } from '../ui-aggregator-api/names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const RIG = path.join(here, 'multiuser-p3-page-rig.mjs');
const OWN = MU_P3_USER_ROUTES.filter((r) => r.decision === 'own').map((r) => r.call);
const W = '/dashboard/dev/c/_';
// Every Workbench route the product registers (routing/index.ts), visited in one tab.
const ROUTES = ['workspaces', 'workspaces/lte-issue-1', 'tools', 'settings', 'automations', 'automations/edit/x', 'skills', 'strata', 'strata/note/n1', 'strata/label/l1', 'releases', 'home', 'setup', 'my-work'];
const DWELL_MS = 600;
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

/** The calls outside the drawer's: dev-api routes and hub subscriptions not the person's, and any aggregator list. */
function outside(result) {
  return result.calls.filter((c) => ((c.kind === 'dev-api' || c.kind === 'hub') ? !own(c.method, c.route) : c.kind === 'aggregator'))
    .map((c) => `${ c.at }ms ${ c.kind } ${ c.method } ${ c.route } (${ JSON.stringify(c.install) }) from ${ (c.stack || []).slice(0, 6).join(' <- ') }`);
}

// The scenarios, run at once: each is its own page.
const SCENARIOS = {
  // D's N=45 first load: My Work with the drawer kept open on the Assistant, the shell loading management first.
  desktopDrawer: { size: 'desktop', path: `${ W }/my-work`, drawer: { active: 'assistant' }, runMs: 5000 },
  // D's second: a phone's /dashboard/home (the login landing takes it to Workbench), the drawer kept open.
  phoneHome:     { size: 'phone', path: '/dashboard/home', drawer: { active: '' }, runMs: 5000 },
  // The phone's Conversations kept open in the tab, drawn before the answer is in.
  phoneConversations: {
    size: 'phone', path: '/dashboard/home', conversationsOpen: true, managementAfterRoute: true, managementMs: 2500, runMs: 5000,
  },
  // The window: every Workbench route drawn and visited while the shell has not answered, then its answer (no).
  desktopWindow: {
    size: 'desktop', path: `${ W }/my-work`, managementAfterRoute: true, managementMs: ROUTES.length * DWELL_MS + 1500, dwellMs: DWELL_MS, visit: ROUTES.map((r) => `${ W }/${ r }`), runMs: 5000,
  },
  phoneWindow: {
    size: 'phone', path: `${ W }/my-work`, drawer: { active: '' }, managementAfterRoute: true, managementMs: ROUTES.length * DWELL_MS + 1500, dwellMs: DWELL_MS, visit: ROUTES.map((r) => `${ W }/${ r }`), runMs: 5000,
  },
  // An answer that never comes is never guessed: the page draws, and reads nothing of the administrators'.
  unanswered:    {
    size: 'desktop', path: `${ W }/my-work`, managementAfterRoute: true, managementMs: 600_000, runMs: 6000,
  },
  // The rig sees what it guards against: an administrator's My Work makes those very calls.
  admin:         { size: 'desktop', path: `${ W }/my-work`, admin: true, runMs: 5000 },
  // And an administrator's page drawn before the answer: what was held goes once the shell says yes, the hub included.
  adminWindow:   {
    size: 'desktop', path: `${ W }/my-work`, admin: true, managementAfterRoute: true, managementMs: 2500, runMs: 6000,
  },
};
const results = Promise.all(Object.entries(SCENARIOS).map(async([name, s]) => [name, await runPage(s)])).then(Object.fromEntries);

test('the page holds the drawer\'s routes exactly, as A marked them own', async() => {
  const { PERSON_ROUTES } = await hold('list');

  assert.deepEqual([...PERSON_ROUTES].sort(), [...OWN].sort());
});

test('admin-hold: dev-api\'s routes by either road, the person\'s own let through, the aggregator\'s lists held', async() => {
  const { heldForAdmin, devApiRouteOf } = await hold('roads');
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  const agg = (group) => `/k8s/clusters/local/apis/${ group }/v1alpha1`;
  const devapis = (seg, rest = '') => `${ agg(UI_AGG_GROUP_NEUTRAL) }/namespaces/dev-system/devapis/${ seg }/proxy${ rest }`;
  const cases = [
    [`${ proxy }/me`, 'GET', false, '/me'],
    [`${ proxy }/registrar`, 'GET', true, '/registrar'],
    [devapis('me'), 'GET', false, '/me'],
    [devapis('me', '/agent/start'), 'POST', false, '/me/agent/start'],
    [devapis('prefs', '/local---u-b'), 'PATCH', false, '/prefs/local---u-b'],
    // The layout under the person's preferences is My Work's, an administrator's.
    [devapis('prefs', '/local---u-b/layout'), 'GET', true, '/prefs/local---u-b/layout'],
    [devapis('conversations', '/c1/chat?since=4'), 'GET', false, '/conversations/c1/chat'],
    [devapis('my-work', '/queue'), 'GET', true, '/my-work/queue'],
    [devapis('workspaces', '/setup'), 'GET', true, '/workspaces/setup'],
    [`wss://rancher.test${ agg(UI_AGG_GROUP_FIRST) }/namespaces/dev-system/streams/hub/proxy/events`, 'GET', false, '/events'],
    [`${ agg(UI_AGG_GROUP_FIRST) }/namespaces/dev-system/streams/agents/proxy/agents-api/stream?id=1`, 'GET', false, '/agents-api/stream'],
    // The aggregator's own lists, any group.
    [`${ agg(UI_AGG_GROUP_NEUTRAL) }/workspaces`, 'GET', true, null],
    [`${ agg(UI_AGG_GROUP_FIRST) }/workspacestatuses`, 'GET', true, null],
    [`${ agg(UI_AGG_GROUP_NEUTRAL) }/whoamis`, 'GET', true, null],
    // A group's discovery, Steve, Norman and the apiserver go at once.
    [`/k8s/clusters/local/apis/${ UI_AGG_GROUP_NEUTRAL }`, 'GET', false, null],
    ['/k8s/clusters/local/v1/configmaps/dev-system/dev-settings', 'GET', false, null],
    ['/v3/users?me=true', 'GET', false, null],
  ];

  for (const [url, method, held, route] of cases) {
    assert.equal(heldForAdmin(url, method), held, `${ method } ${ url }`);
    assert.equal(devApiRouteOf(url), route, url);
  }
  // A method is part of the route: GET /me is the person's, PUT /me is not.
  assert.equal(heldForAdmin(devapis('me'), 'PUT'), true);
});

test('admin-hold: an unknown answer is waited for, an administrator\'s goes, anyone else\'s is refused unsent', async() => {
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  for (const admin of [true, false]) {
    const h = await hold(`answer-${ admin }`);
    let settled = '';

    h.holdForAdmin(`${ proxy }/registrar`).then(() => {
      settled = 'sent';
    }, (e) => {
      settled = `${ e.status } ${ e.message } ${ e.heldOnPage }`;
    });
    // The person's own route never waits, and nothing else goes before the answer.
    await h.holdForAdmin(`${ proxy }/me`);
    assert.equal(h.hubMayWatch('/me/usage'), true);
    assert.equal(h.hubMayWatch('/registrar'), false);
    await tick();
    assert.equal(settled, '', 'held until the shell answers');
    h.takeAdminAnswer(admin);
    await tick();
    assert.equal(settled, admin ? 'sent' : '403 Only an administrator can use this yet. true');
    assert.equal(h.hubMayWatch('/registrar'), admin);
    // Once answered, a call is decided at once.
    await (admin ? h.holdForAdmin(`${ proxy }/registrar`) : assert.rejects(h.holdForAdmin(`${ proxy }/registrar`), { status: 403 }));
  }
});

test('the answer reaches the hold from the shell, and devFetch and the hub ask it before anything goes', async() => {
  const fs = await import('node:fs');
  const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

  assert.match(read('install-gate.ts'), /markAdmin\(admin\);\n\s+\/\/[^\n]+\n\s+takeAdminAnswer\(admin\);\n\s+resolve\(admin\);/);
  assert.match(read('api.ts'), /const write = !!rest\.method && rest\.method !== 'GET';\n\n(?:\s+\/\/[^\n]+\n)+\s+await holdForAdmin\(path, rest\.method\);/);
  const events = read('events.ts');

  assert.equal((events.match(/watches\.keys\(\)/g) || []).length, 1, 'every subscription is taken from hubPaths');
  assert.match(events, /function hubPaths\(\): string\[\] \{\n\s+return \[\.\.\.watches\.keys\(\)\]\.filter\(hubMayWatch\);/);
  assert.match(events, /adminAnswered\(\)\.then\(\(\) => sendSubscription\(\)\);/);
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
  ['phoneHome', 'D\'s phone load of /dashboard/home, the drawer kept open'],
  ['phoneConversations', 'the phone\'s Conversations kept open, drawn before the answer'],
  ['desktopWindow', 'every Workbench route at 1440x900 while the shell has not answered, then its no'],
  ['phoneWindow', 'every Workbench route at 390x844 while the shell has not answered, then its no'],
  ['unanswered', 'an answer that never comes'],
]) {
  test(`N=45 U1: ${ why }: nothing outside the drawer's routes, and no page error`, { timeout: 120_000 }, async() => {
    const result = (await results)[name];

    assert.deepEqual(outside(result), [], `${ name }: calls a person's page must not make`);
    assert.deepEqual(result.errors, [], `${ name }: the page ran clean`);
    assert.deepEqual(result.missingImports, ['issue-table.js: CREATE_ROUTE from ./config/constants'], 'only the import webpack warns of today');
    // The drawer's own reads went, so the rig was looking: GET /me, through the aggregator.
    assert.ok(result.calls.some((c) => c.kind === 'dev-api' && c.route === '/me' && c.status === 200), `${ name }: GET /me`);
    if (name === 'unanswered') {
      assert.equal(result.install.admin, null);
      assert.doesNotMatch(result.text, DRAWER_ONLY, 'the pages draw while the answer is not in');
    } else {
      assert.equal(result.install.admin, false);
      assert.equal(result.install.drawerOnly, true);
      assert.match(result.text, DRAWER_ONLY);
    }
  });
}

for (const [name, why] of [['admin', 'with the answer in before the page draws'], ['adminWindow', 'drawn before the answer: held, then sent']]) {
  test(`the rig sees what it guards against: an administrator's My Work makes those calls, ${ why }`, { timeout: 120_000 }, async() => {
    const result = (await results)[name];
    const made = new Set(result.calls.map((c) => `${ c.kind } ${ c.method } ${ c.route }`));

    for (const call of ['dev-api GET /my-work/queue', 'dev-api GET /workspaces/setup', 'aggregator GET /workspaces', 'hub GET /registrar', 'hub GET /my-work/queue']) {
      assert.ok(made.has(call), `${ name }: ${ call } in ${ [...made].join(', ') }`);
    }
    // Every call of the administrators', the hub's subscriptions too, after the answer and never before it.
    for (const c of result.calls.filter((call) => call.kind === 'aggregator' || ((call.kind === 'dev-api' || call.kind === 'hub') && !own(call.method, call.route)))) {
      assert.equal(c.install?.admin, true, `${ name }: ${ c.kind } ${ c.route } went before the answer`);
    }
    assert.deepEqual(result.errors, []);
    assert.equal(result.install.admin, true);
  });
}
