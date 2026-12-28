// What a page holds back until it knows that the person is an administrator (multi-user phase 3, N=45).
//
// Workbench's pages draw before that answer is in (an administrator's page is never held on a guess: the person,
// 2026-12-07), and each of them reads its own data as it mounts, so a person who is not an administrator called the
// administrators' routes within seconds of every load. The rule is kept here once for every road, so no page has to
// remember it: api.ts's devFetch holds such a call until the answer, sends it on an administrator's page and refuses it on
// anyone else's without a request, and events.ts subscribes to none on the hub meanwhile. An administrator's page never
// hangs on it: with no answer after ADMIN_ANSWER_WAIT_MS, what is held goes and dev-api's guard decides.
// tests/multiuser-p3-page-calls.test.mjs runs the page to hold it.
//
// A plain module, for the node tests and the rigs.

/**
 * dev-api's routes for administrators only (`a` and `a:defaults` in its table), `{x}` for one segment. Every other one
 * goes at once and dev-api decides: a route missing here costs a refusal, where a list of the persons' own refused them
 * whatever it lacked (V73). multiuser-p3-page-calls.test.mjs holds it equal to dev-api's table.
 */
export const ADMIN_ROUTES = [
  'GET /access', 'GET /access/rancher-groups', 'GET /access/rancher-users', 'POST /access/groups', 'POST /access/users',
  'DELETE /access/groups/{x}', 'DELETE /access/users/{x}',
  'GET /people', 'GET /people/groups', 'GET /people/hooks-summary', 'GET /people/search', 'GET /people/{x}/hooks',
  'POST /people', 'POST /people/{x}/hooks/{x}', 'POST /people/{x}/hooks/{x}/{x}', 'POST /people/{x}/restore', 'POST /people/{x}/stop-agent',
  'PUT /people/group', 'DELETE /people/group', 'DELETE /people/{x}', 'DELETE /people/{x}/data', 'DELETE /people/{x}/old-copies/{x}',
  'GET /system/agent-pods', 'GET /system/agents-api', 'GET /system/calls', 'GET /system/external-services-api', 'GET /system/fs',
  'GET /system/fs/file', 'GET /system/health', 'GET /system/releases', 'POST /system/adopt', 'POST /system/proof-key/rotate',
  'PATCH /settings', 'PUT /actions', 'PUT /comment-style', 'PUT /defaults/layout', 'DELETE /defaults/layout',
  'PUT /prompts/{x}', 'DELETE /prompts/{x}', 'PUT /skills/{x}', 'POST /skills/{x}/reset', 'PUT /tours/{x}',
  'GET /claude/connection', 'POST /claude/connection', 'GET /housekeeping', 'GET /live', 'POST /live/hold/{x}',
  'POST /vpn/dismiss', 'POST /vpn/login', 'POST /vpn/logout', 'POST /vpn/request',
  'PUT /rancher-master', 'DELETE /rancher-master', 'POST /tools/{x}/{x}/stop',
];

/** dev-api's words for an administrator's route, which a refusal here repeats. */
export const ADMIN_ONLY_MESSAGE = 'Only an administrator can use this yet.';

const SHAPES = ADMIN_ROUTES.map((call) => {
  const [method, shape] = call.split(' ');

  return { method, re: new RegExp(`^${ shape.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{x\}/g, '[^/]+') }$`) };
});

/** Whether `method route` (a path of dev-api's) is one a person may ask: any but the administrators'. */
export function personRoute(method, route) {
  const m = String(method || 'GET').toUpperCase();
  const r = String(route || '/').split('?')[0].replace(/(.)\/$/, '$1') || '/';

  return !SHAPES.some((s) => s.method === m && s.re.test(r));
}

// Any port: this only reads a URL, and api.ts's DEV_API is the one the page builds (refactor-step21).
const SERVICE_PROXY = /\/services\/http:dev-api:\d+\/proxy(\/[^?#]*)?/;
const DEVAPIS = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/namespaces\/dev-system\/devapis\/([^/?#]+)\/proxy(\/[^?#]*)?/;
const STREAMS = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/namespaces\/dev-system\/streams\/[^/?#]+\/proxy(\/[^?#]*)?/;
const AGGREGATED = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\//;
// Aggregator resources granted to `workbench-user` in Phase 5 (P5.1): workspaces, workspacestatuses, and user writes.
const AGGREGATED_USER = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/(?:namespaces\/[^/?#]+\/)?(?:workspaces|workspacestatuses|cloudcredentials|ranchercredentials|installations|installationvalues)(?:\/|$|\?)/;
const SCOPE_ALL = /[?&]scope=all(?:&|$)/;
// Steve and Kubernetes reads of Workbench's own namespaces (dev-system, dev-agents, workspace namespaces; never a
// person's own `dev-u-*`), Rancher's `cattle-global-data`, Apps Plus CRDs, and catalog apps/repos: only administrators
// may read them (N=46).
const WORKBENCH_K8S = /\/(?:namespaces\/(?:dev-(?!u-)[^/?#]+|cattle-global-data)|v1\/[^/?#]+\/(?:dev-(?!u-)[^/?#]+|cattle-global-data)|v1\/(?:appsplus|catalog\.cattle)\.io\.[^/?#]+)(?:\/|$|\?)/;
// The pods and services of a workspace: its owner and a collaborator read them, by the owner's Rancher project (V74).
// What Workbench itself runs in stays the administrators'.
const WORKSPACE_K8S = /\/v1\/(?:pods|services)\/dev-(?!u-|(?:system|agents)(?:[/?]|$))[^/?#]+(?:\/|$|\?)/;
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
 * Whether a request waits for the answer: one of dev-api's routes for administrators, a resource of
 * ui-aggregator-api's own a person has no grant for (whoami), a Steve/Kubernetes read of Workbench's own namespaces
 * (`dev-system`, `dev-agents`, `dev-lte-*`, but for a workspace's pods and services) or Apps Plus CRDs, or
 * `/v3/cloudcredentials`. A group's discovery, Rancher's own user/token/plugin/cluster APIs, and anything else go at once.
 */
export function heldForAdmin(url, method = 'GET') {
  const route = devApiRouteOf(url);

  if (route !== null) {
    if (route === '/workspaces' && SCOPE_ALL.test(String(url || ''))) {
      return true;
    }

    return !personRoute(method, route);
  }
  const at = String(url || '').replace(/^[a-z]+:\/\/[^/]+/i, '');

  return (AGGREGATED.test(at) && !AGGREGATED_USER.test(at)) || (WORKBENCH_K8S.test(at) && !WORKSPACE_K8S.test(at)) || ADMIN_NORMAN.test(at);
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
 * The shell's answer, waited for as a held request waits: whether the person is an administrator, or null when the wait
 * ran out without one. For a read that asks somebody else for the same thing, rather than being refused.
 */
export async function adminAnswer() {
  if (adminHold.admin === null && !adminHold.lapsed) {
    startClock();
    await new Promise((resolve) => waiting.push(resolve));
  }

  return adminHold.admin;
}

/**
 * Hold an administrator's request until the answer is in: it goes on an administrator's page, and on anyone
 * else's it is refused here as dev-api would refuse it (403, its words), with no request made. With no answer by
 * ADMIN_ANSWER_WAIT_MS it goes, and dev-api decides.
 */
export async function holdForAdmin(url, method = 'GET') {
  if (adminHold.admin === true || !heldForAdmin(url, method)) {
    return;
  }
  if (await adminAnswer() === false) {
    throw Object.assign(new Error(ADMIN_ONLY_MESSAGE), { status: 403, heldOnPage: true });
  }
}

/**
 * Whether events.ts may subscribe to `path` on the hub now: what a person may ask, anything on an administrator's page, and
 * anything once the wait lapsed with no answer. A path held starts the wait.
 */
export function hubMayWatch(path) {
  if (adminHold.admin === true || (personRoute('GET', path) && !SCOPE_ALL.test(String(path || '')))) {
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
