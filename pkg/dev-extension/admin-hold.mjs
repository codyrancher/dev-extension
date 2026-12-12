// What a page sends to dev-api and ui-aggregator-api before it knows the person is an administrator (multi-user phase 3,
// N=45): the person's own routes, the drawer's (decision 17), and nothing else until the shell has answered.
//
// Workbench's pages draw before that answer is in (an administrator's page is never held on a guess: the person,
// 2026-12-07), and each of them reads its own data as it mounts. So on D's N=45 a person who is not an administrator
// called the administrators' routes (my-work/queue, workspaces/setup, workspaces/status, registrar, the aggregator's
// workspaces and workspacestatuses) within seconds of every load, while the gate said the pages were not theirs. The
// rule is kept here once for every road, so no page has to remember it: api.ts's devFetch holds any other route until
// the answer, sends it on an administrator's page and refuses it on anyone else's without a request, and events.ts
// subscribes to nothing else on the hub meanwhile. An administrator's page never hangs on it: with no answer after
// ADMIN_ANSWER_WAIT_MS, what is held goes and dev-api's guard decides. tests/multiuser-p3-page-calls.test.mjs runs the
// page to hold it.
//
// A plain module, for the node tests and the rigs.

/**
 * dev-api's routes a person calls (decision 17, U4): the drawer's, which dev-api's route guard lets through to their
 * own objects. `{x}` is one segment. tests/mu-p3-user-routes.mjs marks exactly these `own` (held equal by the test).
 */
export const PERSON_ROUTES = [
  'GET /', 'GET /access/check', 'GET /me', 'GET /me/agent', 'POST /me/agent/{x}', 'PUT /me/agent-credential', 'GET /me/usage',
  'GET /me/browser', 'POST /me/browser/start', 'GET /me/ranchers/ec2', 'GET /settings', 'GET /vpn',
  'GET /tools', 'GET /defaults/layout',
  'GET /browser/contexts', 'DELETE /browser/tabs/{x}',
  'GET /github/signin', 'POST /github/signin/cancel', 'POST /github/signin/dismiss',
  'POST /github/signin/login', 'POST /github/signin/otp', 'POST /github/signin/signout',
  'GET /prefs/{x}', 'PATCH /prefs/{x}',
  'GET /conversations', 'POST /conversations', 'POST /conversations/refresh', 'DELETE /conversations/{x}', 'PATCH /conversations/{x}',
  'GET /conversations/{x}/chat', 'POST /conversations/{x}/context', 'POST /conversations/{x}/fork', 'POST /conversations/{x}/image',
  'POST /conversations/{x}/keys', 'POST /conversations/{x}/queue', 'GET /conversations/{x}/read', 'POST /conversations/{x}/rest',
  'GET /conversations/{x}/screen', 'POST /conversations/{x}/start', 'GET /conversations/{x}/terminal', 'POST /conversations/{x}/thinking',
  'POST /conversations/{x}/type', 'GET /agents-api/chat', 'GET /agents-api/commands', 'GET /agents-api/earlier', 'GET /agents-api/options',
  'GET /agents-api/origins', 'GET /agents-api/project-sessions', 'GET /agents-api/report', 'GET /agents-api/sessions', 'GET /agents-api/stream',
  'GET /agents-api/thinking', 'GET /assistant', 'GET /system/agent-tools', 'GET /events', 'GET /events/stream',
];

/** dev-api's words for an administrator's route, which a refusal here repeats. */
export const ADMIN_ONLY_MESSAGE = 'Only an administrator can use this yet.';

const SHAPES = PERSON_ROUTES.map((call) => {
  const [method, shape] = call.split(' ');

  return { method, re: new RegExp(`^${ shape.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{x\}/g, '[^/]+') }$`) };
});

/** Whether `method route` (a path of dev-api's, no query) is one of the person's own. */
export function personRoute(method, route) {
  const m = String(method || 'GET').toUpperCase();
  const r = String(route || '/').split('?')[0].replace(/(.)\/$/, '$1') || '/';

  return SHAPES.some((s) => s.method === m && s.re.test(r));
}

// Any port: this only reads a URL, and api.ts's DEV_API is the one the page builds (refactor-step21).
const SERVICE_PROXY = /\/services\/http:dev-api:\d+\/proxy(\/[^?#]*)?/;
const DEVAPIS = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/namespaces\/dev-system\/devapis\/([^/?#]+)\/proxy(\/[^?#]*)?/;
const STREAMS = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/namespaces\/dev-system\/streams\/[^/?#]+\/proxy(\/[^?#]*)?/;
const AGGREGATED = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\//;
// Steve and Kubernetes reads of Workbench's own namespaces (dev-system, dev-agents, workspace namespaces; never a
// person's own `dev-u-*`), Rancher's `cattle-global-data`, Apps Plus CRDs, and catalog apps/repos: only administrators
// may read them (N=46).
const WORKBENCH_K8S = /\/(?:namespaces\/(?:dev-(?!u-)[^/?#]+|cattle-global-data)|v1\/[^/?#]+\/(?:dev-(?!u-)[^/?#]+|cattle-global-data)|v1\/(?:appsplus|catalog\.cattle)\.io\.[^/?#]+)(?:\/|$|\?)/;
const ADMIN_NORMAN = /^\/v3\/(?:cloudcredentials|authconfigs)(?:\/|$|\?)/;

/** dev-api's route a URL names, by its service proxy or the aggregator's devapis and streams proxies; null for any other URL. */
export function devApiRouteOf(url) {
  const at = String(url || '').replace(/^[a-z]+:\/\/[^/]+/i, '');
  const devapis = DEVAPIS.exec(at);

  if (devapis) {
    return `/${ devapis[1] }${ devapis[2] || '' }`.replace(/(.)\/$/, '$1');
  }
  const proxied = SERVICE_PROXY.exec(at) || STREAMS.exec(at);

  return proxied ? (proxied[1] || '/').replace(/(.)\/$/, '$1') : null;
}

/**
 * Whether a request waits for the answer: one of dev-api's routes that is not the person's, a resource of
 * ui-aggregator-api's own (its workspaces, their statuses, whoami), a Steve/Kubernetes read of Workbench's own
 * namespaces (`dev-system`, `dev-agents`, `dev-lte-*`) or Apps Plus CRDs, or `/v3/cloudcredentials`. A group's
 * discovery, Rancher's own user/token/plugin/cluster APIs, and anything else go at once.
 */
export function heldForAdmin(url, method = 'GET') {
  const route = devApiRouteOf(url);

  if (route !== null) {
    return !personRoute(method, route);
  }
  const at = String(url || '').replace(/^[a-z]+:\/\/[^/]+/i, '');

  return AGGREGATED.test(at) || WORKBENCH_K8S.test(at) || ADMIN_NORMAN.test(at);
}

/**
 * How long a held request waits for the shell's answer before it goes anyway, from the first one held. An
 * administrator's page never hangs on the hold: if the answer has not come by then, dev-api's guard, which is the
 * authority, decides, and a page that is not an administrator's gets its 403s in that case only. D's N=45 loads drew and
 * made their first held call within 2 s of opening, and the answer was in by then; the shell's own wait for its store
 * (dashboard-app.ts) gives up at 30 s. 10 s is five times the first and a third of the second.
 */
export const ADMIN_ANSWER_WAIT_MS = 10_000;

/**
 * The shell's answer to "is this an administrator's page", once install-gate.ts has it (null until then); `lapsed` once
 * the wait above ran out with no answer; `waitMs`, the wait, which a test may shorten.
 */
export const adminHold = { admin: null, lapsed: false, waitMs: ADMIN_ANSWER_WAIT_MS };

let waiting = [];
let clock = null;
const changed = new Set();

/** Release what waits, with the answer or null for a lapse, and tell events.ts to subscribe again. */
function settle(value) {
  const ready = waiting;

  waiting = [];
  ready.forEach((resolve) => resolve(value));
  changed.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

/** The wait starts with the first thing held, not with the page: a sign-in page holds nothing and spends none of it. */
function startClock() {
  if (clock || adminHold.admin !== null || adminHold.lapsed) {
    return;
  }
  clock = setTimeout(() => {
    clock = null;
    if (adminHold.admin === null) {
      adminHold.lapsed = true;
      settle(null);
    }
  }, adminHold.waitMs);
  clock?.unref?.();
}

/** install-gate.ts hands the answer over as it marks it. A no after a lapse holds again from then on. */
export function takeAdminAnswer(admin) {
  adminHold.admin = !!admin;
  if (clock) {
    clearTimeout(clock);
    clock = null;
  }
  settle(adminHold.admin);
}

/** Call `fn` when the answer comes in or the wait lapses, so the hub's subscription follows. Answers the stop. */
export function onAdminHold(fn) {
  changed.add(fn);

  return () => changed.delete(fn);
}

/**
 * Hold a request that is not the person's until the answer is in: it goes on an administrator's page, and on anyone
 * else's it is refused here as dev-api would refuse it (403, its words), with no request made. With no answer by
 * ADMIN_ANSWER_WAIT_MS it goes, and dev-api decides.
 */
export async function holdForAdmin(url, method = 'GET') {
  if (adminHold.admin === true || !heldForAdmin(url, method)) {
    return;
  }
  if (adminHold.admin === null && !adminHold.lapsed) {
    startClock();
    await new Promise((resolve) => waiting.push(resolve));
  }
  if (adminHold.admin === false) {
    throw Object.assign(new Error(ADMIN_ONLY_MESSAGE), { status: 403, heldOnPage: true });
  }
}

/**
 * Whether events.ts may subscribe to `path` on the hub now: the person's own, anything on an administrator's page, and
 * anything once the wait lapsed with no answer. A path held starts the wait.
 */
export function hubMayWatch(path) {
  if (adminHold.admin === true || personRoute('GET', path)) {
    return true;
  }
  if (adminHold.admin === null) {
    if (adminHold.lapsed) {
      return true;
    }
    startClock();
  }

  return false;
}
