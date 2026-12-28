// The page's writes to dev-api, through ui-aggregator-api with the caller (step C4a).
//
//   POST|PUT|PATCH|DELETE /apis/<group>/<version>/namespaces/dev-system/devapis/<area>/proxy/<rest>
//   is dev-api's  <method> /<area>/<rest>  with the query as it came
//
// A `proxy` subresource of `devapis`, shaped like the apiserver's own `services/proxy`, and chosen over
// resource-shaped writes for three reasons. The apiserver authorizes the person for the HTTP verb
// (create, update, patch, delete on `devapis/proxy`, named for the route's first segment) before it
// forwards anything, so a role can grant one area's writes, or creates and not deletes. It treats a
// `proxy` subresource as long-running, so a write that takes minutes (a workspace's prepare, its
// delete, a Strata backup) is not cut off at its 60 s, as the service proxy's are not; a `create` of a
// resource would be. And the body goes to dev-api as the page sent it, so dev-api's own checks stay the
// only checks, with nothing here to drift from them, and the page's change is its base URL alone.
//
// Narrow on purpose:
//   - only in dev-system, where dev-api is, so a RoleBinding there grants exactly what one granting
//     `services/proxy` on dev-api did;
//   - only the routes the page writes (UI_AGG_DEV_API_WRITES); anything else is a 404, which the page
//     takes as "not here" and sends by dev-api's service proxy, so a route this release does not know
//     yet still works during a roll, and no route this list leaves out is reachable through here;
//   - since P1.3, a GET is any of dev-api's reads, passed through as it arrives (streams.mjs,
//     uiAggStreamGet) rather than through `write`, which holds a whole answer: a picture, a video's
//     range, a tarball or an event stream. It has no list, because a read changes nothing and dev-api's
//     own gate decides who may read what, as it does for its service proxy; the apiserver has already
//     checked `get` on `devapis/proxy`. Before P1.3 a GET was a 405, which the page reads as this
//     release not being here yet;
//   - the caller is the front proxy's, sent in dev-api.mjs's header, never anything the request says.
//
// What comes back is dev-api's answer (dev-api.mjs, `write`): its own, or a Status that says it never
// reached dev-api (503), or that it was reached and did not answer (502, 504).

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_DEVAPIS, UI_AGG_PROXY,
} from './names.mjs';
import { uiAggStatus } from './documents.mjs';

/** The parts of a route a pattern may name: dev-api's own patterns for them, or a little wider. */
const UI_AGG_ROUTE_PARTS = {
  ':c':  '(?:agent(?:_[a-z0-9-]+)?-\\d+|[phm]-[a-z0-9-]+(?:_[a-z0-9-]+)?-\\d+)',
  ':w':  '[a-z0-9][a-z0-9-]{0,120}',
  ':n':  '\\d+',
  ':p':  '(?:[\\w.-]+/[\\w.-]+/)?\\d+',
  ':k':  '[A-Za-z]+-\\d+',
  ':a':  '[a-z0-9-]+',
  ':r':  'r[0-9a-z]{10,24}',
  ':o':  '[a-z0-9][a-z0-9.-]{0,200}',
  ':id': '[\\w-]+',
};

/**
 * Every write the page makes to dev-api, as `METHOD[|METHOD] /path`, and no other. The page's static
 * test (tests/refactor-stepC4.test.mjs) holds each of the page's write sites to an entry here, and each
 * entry to a route dev-api serves. Since C4b also an automation's definition, saved and removed
 * (`PUT|DELETE /automations/<name>`), which dev-api now writes instead of the page through Steve. Since
 * step 9 a workspace's stage held by hand (`PUT /workspaces/<name>/stage`) in place of the page's merge
 * of the whole stage store (`PUT /workspaces/stages`), which a page on an older release still sends:
 * not forwarded, its 404 sends it by dev-api's service proxy, where the route stays one release. Since
 * step 11 a tab's claim on a setup's Rancher token mint and a workspace page's word that it is showing
 * the workspace, which retired the browser's per-tab token mints and idle stops. Since step 13 a person's
 * preferences by key (`PATCH /prefs/<owner>`) in place of C4a's whole-field `PUT`, which a tab on an older
 * release still sends: as with the stage store's, its 404 sends it by the service proxy for one release.
 * Since step 14 a pull request's review is named by its repository (`:p`, `<owner>/<name>/<n>`, or the
 * number alone that a tab on an older release still sends), and its submit is one write.
 *
 * Since multi-user P1's verification, writes a person sends from outside the page as well, which at enforce reach
 * dev-api no other way (its service proxy carries no proof): an administrator's migration plan, apply and restore
 * (dev-api answers anyone else 403), a conversation's queued text taken back, a workspace's or its agent's browser
 * context, and a pull request's address-feedback prompt. Not `POST /workspaces/<name>/proofs`: only the agent pod
 * mints a dev-shell ticket.
 *
 * Since multi-user phase 2 (P2.13), a person's own copies under `/me/` (their store, defaults, row actions, prompts and
 * skills) and an automation named by its owner (`/automations/<owner>/<name>`), each widened in place of a new entry.
 *
 * Since multi-user phase 3, the caller's own agent: its start and restart (P3.2), and its Rancher token (P3.5); and the
 * Review tab's deepening, which dev-api runs under a setup proof (`/workspaces/<name>/review/deepen`).
 *
 * Since machines (designs/machines/p1-plan.md, step B1), the caller's own machines and the workspaces on them: add,
 * scan, pin, password, check, use a key, remove, and a workspace made or removed, each widened in place where it could be;
 * since step B2, a machine workspace's terminal tabs opened, retitled and closed, widened in place too.
 *
 * And the line for a full machine: Start now and Take it out (`/capacity/line`), which dev-api refuses without the proof
 * of who asks that only this way carries.
 */
export const UI_AGG_DEV_API_WRITES = [
  'POST /conversations', 'POST /conversations/refresh', 'PATCH|DELETE /conversations/:c', 'POST /conversations/:c/(start|rest|type|keys|thinking|image|fork|queue|context)', 'DELETE /conversations/:c/queue',
  'POST /workspaces', 'DELETE /workspaces/:w', 'PUT /workspaces/:w/(role|stage)', 'POST /workspaces/:w/(setup/retry|prepare|running|rancher-token(/claim)?|presence|status/refresh|address-feedback|review/deepen|seen)',
  'POST /members/(notify|project)',
  'POST /browser/contexts/:a(/:a)?',
  'POST /my-work/pr/:p/(comments|review-run|upload|review/submit|reply-drafts/send|ci/rerun)', 'PUT|DELETE /my-work/pr/:p/(comments|reply-drafts)/:n', 'POST /my-work/queue/refresh', 'PUT|DELETE /my-work/dependabot/reviews/:n',
  'POST /my-work/jira/:k/(apply|attach|recommendation/dismiss|run/:a)', 'PUT /my-work/jira/:k/recommendation',
  'POST /github/(write|refresh)',
  'POST /automations/events/poll', 'PUT /automations/(mutes|team)', 'PUT /((me/)?comment-style|me/agent-defaults)', 'POST /automations/runs/:r/stop', 'POST /automations/(:o/)?:a/run', 'DELETE /automations/(:o/)?:a/runs', 'PUT|DELETE /automations/(:o/)?:a',
  'POST|DELETE /tools/:w/:a', 'POST /tools/:w/:a/(renew|stop)', 'POST /vpn/(login|logout|dismiss)', 'POST /github/signin/(dismiss|login|otp|cancel|signout)', 'POST /(connections/check|claude/connection)', 'DELETE /browser/(contexts|tabs)/:id(/:id)?', 'PUT|DELETE /(rancher-master|defaults/layout)',
  'PUT /((me/)?skills|tours)/:a', 'POST /(me/)?skills/:a/reset', 'PUT|DELETE /(me/)?(prompts/:id|actions)', 'PATCH /(prefs/:o|me/secrets|settings|me/machine-workspaces/:a/terminals/:a)',
  'POST /me/(agent/(start|restart)|browser/start|hook-events|session-asks|machines)', 'DELETE /me/(session-asks/:id|machines/:a|machine-workspaces/:a(/terminals/:a)?)',
  'POST /me/(machines/:a/(scan|pin|password|check|use-key|workspaces)|machine-workspaces/:a/terminals)', 'PUT /me/(agent-credential|ranchers/ec2)',
  'POST /me/hooks/(workspace|repo/(push|pull))', 'PUT|DELETE /me/hooks/:id', 'POST /me/hooks/:id/(enable|disable|restore|revert|state|status|storage)',
  'POST /access/(users|groups)', 'DELETE /access/(users|groups)/:id',
  'POST /(system/adopt|capacity/line)',
  'POST /people', 'DELETE /people/:id', 'POST /people/:id/(restore|stop-agent)', 'POST /people/:id/hooks(/:a)?/(disable|enable)', 'DELETE /people/:id/(data|old-copies/:a)', 'PUT|DELETE /people/group',
  'POST /strata/(notes|labels|backup)', 'PUT|DELETE /strata/(notes|labels)/:id', 'POST /strata/notes/:id/(restore|labels|line-labels|images)', 'DELETE /strata/notes/:id/labels/:id', 'DELETE /strata/(line-labels|images)/:id',
].map((entry) => {
  const [methods, route] = entry.split(' ');

  return { methods: methods.split('|'), pattern: new RegExp(`^${ route.replace(/:[a-z]+/g, (part) => UI_AGG_ROUTE_PARTS[part]) }$`) };
});

/** Whether the page writes `method` to dev-api's `path` (no query) through here. */
export function uiAggDevApiAllowed(method, path) {
  return UI_AGG_DEV_API_WRITES.some((w) => w.methods.includes(method) && w.pattern.test(path));
}

const UI_AGG_DEVAPI_PATH = new RegExp(`^/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/${ UI_AGG_VERSION }/namespaces/([^/]+)/${ UI_AGG_DEVAPIS }/([a-z0-9][a-z0-9-]*)/${ UI_AGG_PROXY }(/.*)?$`);

/**
 * The namespace and dev-api path (without its query) a request addresses, when it is one of these; else null.
 * `devapis/openapi/proxy` is dev-api's /openapi.json, whose first segment no resource name can be (a dot).
 */
export function uiAggDevApiTarget(pathname) {
  const match = UI_AGG_DEVAPI_PATH.exec(String(pathname || ''));
  const path = match && `/${ match[2] }${ match[3] || '' }`;

  return match ? { namespace: match[1], path: path === '/openapi' ? '/openapi.json' : path } : null;
}

/**
 * Whether a request for dev-api goes on to it: null when it does, else the `{ status, body }` to answer
 * with before dev-api is asked. None of these is a 404 or a 503 but for what is not here, since the page
 * reads those two as an absent aggregator and sends the request by dev-api's service proxy.
 */
export function uiAggDevApiRefusal({ method, target, devApi }) {
  const { namespace, path } = target;
  const plural = `${ UI_AGG_DEVAPIS }.${ UI_AGG_GROUP }`;

  if (namespace !== UI_AGG_NAMESPACE) {
    return { status: 404, body: uiAggStatus(404, 'NotFound', `${ plural } are in ${ UI_AGG_NAMESPACE }, beside dev-api, not in ${ namespace }`) };
  }
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return { status: 405, body: uiAggStatus(405, 'MethodNotAllowed', `${ method } is not supported on ${ UI_AGG_DEVAPIS }/${ UI_AGG_PROXY }: it passes the page's reads and writes to dev-api`) };
  }
  if (method !== 'GET' && !uiAggDevApiAllowed(method, path)) {
    return { status: 404, body: uiAggStatus(404, 'NotFound', `${ method } ${ path } is not a write ui-aggregator-api forwards to dev-api`) };
  }

  return devApi ? null : { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `${ plural } passes to dev-api, and this process has no client for it`) };
}

/**
 * Answer one write for dev-api: `{ status, body }` or dev-api's `{ status, type, text }`. `search` is
 * the URL's query as it came (with its `?`), `from` the request, `devApi` dev-api.mjs's client.
 */
export function uiAggDevApiWrite({
  method, target, search = '', type, reason = '', from, identity, devApi,
}) {
  return uiAggDevApiRefusal({ method, target, devApi }) || devApi.write(identity, {
    method, path: `${ target.path }${ search }`, type, reason, from,
  });
}
