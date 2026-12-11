// What a page sends to dev-api and ui-aggregator-api before it knows the person is an administrator (multi-user phase 3,
// N=45): the person's own routes, the drawer's (decision 17), and nothing else until the shell has answered.
//
// Workbench's pages draw before that answer is in (an administrator's page is never held on a guess: the person,
// 2026-12-07), and each of them reads its own data as it mounts. So on D's N=45 a person who is not an administrator
// called the administrators' routes (my-work/queue, workspaces/setup, workspaces/status, registrar, the aggregator's
// workspaces and workspacestatuses) within seconds of every load, while the gate said the pages were not theirs. The
// rule is kept here once for every road, so no page has to remember it: api.ts's devFetch holds any other route until
// the answer, sends it on an administrator's page and refuses it on anyone else's without a request, and events.ts
// subscribes to nothing else on the hub meanwhile. tests/multiuser-p3-page-calls.test.mjs runs the page to hold it.
//
// A plain module, for the node tests and the rigs.

/**
 * dev-api's routes a person calls (decision 17, U4): the drawer's, which dev-api's route guard lets through to their
 * own objects. `{x}` is one segment. tests/mu-p3-user-routes.mjs marks exactly these `own` (held equal by the test).
 */
export const PERSON_ROUTES = [
  'GET /', 'GET /me', 'GET /me/agent', 'POST /me/agent/{x}', 'PUT /me/agent-credential', 'GET /me/usage', 'GET /prefs/{x}', 'PATCH /prefs/{x}',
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
 * Whether a request waits for the answer: one of dev-api's routes that is not the person's, or a resource of
 * ui-aggregator-api's own (its workspaces, their statuses, whoami). A group's discovery, Rancher's and Kubernetes' own
 * APIs, and anything else go at once.
 */
export function heldForAdmin(url, method = 'GET') {
  const route = devApiRouteOf(url);

  if (route !== null) {
    return !personRoute(method, route);
  }

  return AGGREGATED.test(String(url || ''));
}

/** The shell's answer to "is this an administrator's page", once install-gate.ts has it; null until then. */
export const adminHold = { admin: null };

let waiting = [];

/** install-gate.ts hands the answer over as it marks it. */
export function takeAdminAnswer(admin) {
  adminHold.admin = !!admin;
  const ready = waiting;

  waiting = [];
  ready.forEach((resolve) => resolve(adminHold.admin));
}

/** The answer, once it is in: an unknown answer is waited for, never guessed. */
export function adminAnswered() {
  return adminHold.admin === null ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(adminHold.admin);
}

/**
 * Hold a request that is not the person's until the answer is in: it goes on an administrator's page, and on anyone
 * else's it is refused here as dev-api would refuse it (403, its words), with no request made.
 */
export async function holdForAdmin(url, method = 'GET') {
  if (adminHold.admin === true || !heldForAdmin(url, method)) {
    return;
  }
  if (!(await adminAnswered())) {
    throw Object.assign(new Error(ADMIN_ONLY_MESSAGE), { status: 403, heldOnPage: true });
  }
}

/** Whether events.ts may subscribe to `path` on the hub now: the person's own, or anything on an administrator's page. */
export function hubMayWatch(path) {
  return adminHold.admin === true || personRoute('GET', path);
}
