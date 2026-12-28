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
 * dev-api's routes a person with Workbench access (`workbench-user`) may call (Phase 5 P5.4): the drawer's, My Work's,
 * Workspaces', Strata's, Tools', and their own preferences/layout — every route dev-api's guard opens to a person
 * (`h`, `p`, `p:me`, `p:gate`, `p:<kind>N`), excluding admin-only (`a`, `a:defaults`) routes and `GET /workspaces?scope=all`.
 * `{x}` is one segment. tests/mu-p3-user-routes.mjs marks these `own` (held equal by the test).
 */
export const PERSON_ROUTES = [
  'DELETE /browser/contexts/{x}', 'DELETE /browser/tabs/{x}', 'DELETE /conversations/{x}', 'DELETE /me/hooks/{x}', 'DELETE /me/session-asks/{x}',
  'DELETE /my-work/dependabot/reviews/{x}', 'DELETE /my-work/pr/{x}/{x}/{x}/comments/{x}',
  'DELETE /my-work/pr/{x}/{x}/{x}/reply-drafts/{x}', 'DELETE /prefs/{x}/layout', 'DELETE /strata/images/{x}',
  'DELETE /strata/labels/{x}', 'DELETE /strata/line-labels/{x}', 'DELETE /strata/notes/{x}',
  'DELETE /strata/notes/{x}/labels/{x}', 'DELETE /tools/{x}/{x}', 'DELETE /workspaces/{x}', 'GET /',
  'GET /access/check', 'GET /actions', 'GET /agent-defaults/choices',
  'GET /agent-seed/rollout', 'GET /agents-api/chat', 'GET /agents-api/commands', 'GET /agents-api/earlier',
  'GET /agents-api/options', 'GET /agents-api/origins', 'GET /agents-api/project-sessions',
  'GET /agents-api/report', 'GET /agents-api/sessions', 'GET /agents-api/stream', 'GET /agents-api/thinking',
  // The Workbench's: whether anyone is using the shared browser before its pod is replaced (api-bootstrap.ts).
  'GET /agents/conversations',
  'GET /assistant', 'GET /automations/defs', 'GET /automations/events', 'GET /automations/events/{x}',
  'GET /automations/status', 'GET /automations/team', 'GET /automations/{x}/runs', 'GET /browser/contexts',
  'GET /comment-style', 'GET /conversations', 'GET /conversations/{x}/chat', 'GET /conversations/{x}/read',
  'GET /conversations/{x}/screen', 'GET /conversations/{x}/terminal', 'GET /defaults/layout', 'GET /events',
  'GET /events/stream', 'GET /github/collaborators', 'GET /github/issues', 'GET /github/items',
  'GET /github/project-view', 'GET /github/read', 'GET /github/releases', 'GET /github/session',
  'GET /github/signin', 'GET /github/users', 'GET /github/viewer', 'GET /hooks/guide', 'GET /hooks/stock/{x}', 'GET /jira/rest/{x}', 'GET /me',
  'GET /me/agent', 'GET /me/agent-defaults', 'GET /me/browser', 'GET /me/hooks', 'GET /me/hooks/context', 'GET /me/hooks/repo', 'GET /me/hooks/status', 'GET /me/hooks/{x}', 'GET /me/hooks/{x}/versions', 'GET /me/ranchers/ec2', 'GET /me/session-asks', 'GET /me/token-ends', 'GET /me/usage', 'GET /members', 'GET /members/search', 'GET /my-work/dependabot',
  'GET /my-work/dependabot/reviews', 'GET /my-work/gh-asset', 'GET /my-work/jira/changes',
  'GET /my-work/jira/queue', 'GET /my-work/jira/{x}/detail', 'GET /my-work/jira/{x}/options',
  'GET /my-work/jira/{x}/recommendation', 'GET /my-work/jira/{x}/run/{x}', 'GET /my-work/pr/{x}/artifact',
  'GET /my-work/pr/{x}/{x}/{x}', 'GET /my-work/pr/{x}/{x}/{x}/ci', 'GET /my-work/pr/{x}/{x}/{x}/ci/verdict',
  'GET /my-work/pr/{x}/{x}/{x}/ci/{x}', 'GET /my-work/pr/{x}/{x}/{x}/comments',
  'GET /my-work/pr/{x}/{x}/{x}/commits-diff', 'GET /my-work/pr/{x}/{x}/{x}/file',
  'GET /my-work/pr/{x}/{x}/{x}/review-run', 'GET /my-work/pr/{x}/{x}/{x}/review-scope',
  'GET /my-work/pr/{x}/{x}/{x}/threads', 'GET /my-work/queue', 'GET /prefs/{x}', 'GET /prefs/{x}/layout',
  'GET /prompts', 'GET /rancher-master', 'GET /rancher/image', 'GET /rancher/versions', 'GET /registrar',
  'GET /releases', 'GET /secrets/asks', 'GET /settings', 'GET /skills', 'GET /skills/{x}', 'GET /strata/backup',
  'GET /strata/images/{x}', 'GET /strata/labels', 'GET /strata/labels/{x}/line-labels', 'GET /strata/notes',
  'GET /strata/notes/{x}', 'GET /strata/notes/{x}/line-labels', 'GET /system/agent-tools', 'GET /system/stats',
  'GET /tools', 'GET /tools/{x}', 'GET /tours', 'GET /tours/{x}', 'GET /vpn', 'GET /workspace/{x}/media',
  'GET /workspaces', 'GET /workspaces/setup', 'GET /workspaces/status', 'GET /workspaces/{x}/setup',
  'GET /workspaces/{x}/start', 'PATCH /conversations/{x}', 'PATCH /me/secrets', 'PATCH /prefs/{x}',
  'POST /automations/events/poll', 'POST /connections/check', 'POST /conversations',
  'POST /conversations/refresh', 'POST /conversations/{x}/context', 'POST /conversations/{x}/fork',
  'POST /conversations/{x}/image', 'POST /conversations/{x}/keys', 'POST /conversations/{x}/queue',
  'POST /conversations/{x}/rest', 'POST /conversations/{x}/start', 'POST /conversations/{x}/thinking',
  'POST /conversations/{x}/type', 'POST /github/refresh', 'POST /github/signin/cancel',
  'POST /github/signin/dismiss', 'POST /github/signin/login', 'POST /github/signin/otp',
  'POST /github/signin/signout', 'POST /github/write', 'POST /me/agent/{x}', 'POST /me/browser/start', 'POST /me/hook-events', 'POST /me/hooks/repo/pull', 'POST /me/hooks/repo/push', 'POST /me/hooks/workspace', 'POST /me/hooks/{x}/disable', 'POST /me/hooks/{x}/enable', 'POST /me/hooks/{x}/restore', 'POST /me/hooks/{x}/revert', 'POST /me/hooks/{x}/state', 'POST /me/hooks/{x}/status', 'POST /me/hooks/{x}/storage', 'POST /me/session-asks', 'POST /members/notify',
  'POST /my-work/jira/{x}/apply', 'POST /my-work/jira/{x}/attach',
  'POST /my-work/jira/{x}/recommendation/dismiss', 'POST /my-work/pr/{x}/{x}/{x}/ci/rerun',
  'POST /my-work/pr/{x}/{x}/{x}/comments', 'POST /my-work/pr/{x}/{x}/{x}/reply-drafts/send',
  'POST /my-work/pr/{x}/{x}/{x}/review-run', 'POST /my-work/pr/{x}/{x}/{x}/review/submit',
  'POST /my-work/queue/refresh', 'POST /strata/backup', 'POST /strata/labels', 'POST /strata/notes',
  'POST /strata/notes/{x}/images', 'POST /strata/notes/{x}/labels', 'POST /strata/notes/{x}/line-labels',
  'POST /strata/notes/{x}/restore', 'POST /tools/{x}/{x}', 'POST /tools/{x}/{x}/renew', 'POST /workspaces',
  'POST /workspaces/{x}/prepare', 'POST /workspaces/{x}/rancher-token', 'POST /workspaces/{x}/review/deepen',
  'POST /workspaces/{x}/running', 'POST /workspaces/{x}/seen', 'POST /workspaces/{x}/setup/retry', 'POST /workspaces/{x}/status/refresh',
  'PUT /automations/mutes', 'PUT /automations/team', 'PUT /automations/{x}', 'PUT /automations/{x}/{x}',
  'PUT /me/agent-credential', 'PUT /me/agent-defaults', 'PUT /me/hooks/repo', 'PUT /me/hooks/{x}', 'PUT /my-work/dependabot/reviews/{x}', 'PUT /my-work/jira/{x}/recommendation',
  'PUT /my-work/pr/{x}/{x}/{x}/comments/{x}', 'PUT /my-work/pr/{x}/{x}/{x}/reply-drafts/{x}',
  'PUT /prefs/{x}/layout', 'PUT /strata/labels/{x}', 'PUT /strata/notes/{x}', 'PUT /workspaces/{x}/role',
  'PUT /workspaces/{x}/stage',
  // The person's machines (designs/machines/p1-plan.md, steps B1 and B2), every one of them p:me.
  'GET /me/machines', 'POST /me/machines', 'POST /me/machines/{x}/scan', 'POST /me/machines/{x}/pin', 'POST /me/machines/{x}/password',
  'POST /me/machines/{x}/check', 'POST /me/machines/{x}/use-key', 'DELETE /me/machines/{x}', 'POST /me/machines/{x}/workspaces',
  'GET /me/machines/{x}/folders',
  'GET /me/machine-workspaces/{x}', 'DELETE /me/machine-workspaces/{x}', 'POST /me/machine-workspaces/{x}/terminals',
  'PATCH /me/machine-workspaces/{x}/terminals/{x}', 'DELETE /me/machine-workspaces/{x}/terminals/{x}', 'GET /me/machine-workspaces/{x}/terminals/{x}/terminal',
  // Whether there is room on this Rancher (designs/capacity): the person's own line, and what pausing would lose.
  'GET /capacity', 'POST /capacity/line', 'GET /workspaces/{x}/pause', 'GET /workspaces/me/pause',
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
// Aggregator resources granted to `workbench-user` in Phase 5 (P5.1): workspaces, workspacestatuses, and user writes.
const AGGREGATED_USER = /\/apis\/ui\.dev-extension[^/]*\/v1alpha1\/(?:namespaces\/[^/?#]+\/)?(?:workspaces|workspacestatuses|cloudcredentials|ranchercredentials|installations|installationvalues)(?:\/|$|\?)/;
const SCOPE_ALL = /[?&]scope=all(?:&|$)/;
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
    if (route === '/workspaces' && SCOPE_ALL.test(String(url || ''))) {
      return true;
    }

    return !personRoute(method, route);
  }
  const at = String(url || '').replace(/^[a-z]+:\/\/[^/]+/i, '');

  return (AGGREGATED.test(at) && !AGGREGATED_USER.test(at)) || WORKBENCH_K8S.test(at) || ADMIN_NORMAN.test(at);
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
