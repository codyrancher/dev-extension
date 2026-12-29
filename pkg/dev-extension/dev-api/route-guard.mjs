// What each route lets each caller do, and the count of whom it would refuse (multi-user phase 1, step P1.1;
// designs/multi-user/phase1-plan.md, section 2).
//
// Every route carries a class (S3): the fourth element of each entry in server.mjs's `routes`, and of each entry
// in its small table for the routes the handler serves itself. The grammar is `h | p | a | w | s`, and a `p` that
// names an object says which and where: `p:<kind><capture group>`; a `w` that names a workspace is `w:ws<group>`.
//   - `h`: the health check (GET /), which the readiness probe calls with no identity at all.
//   - `p:<kind>N`: a route that names an object (object-owner.mjs's kinds), captured at group N; a tool takes groups
//     N and N+1, a media route N (`set/` or nothing) and N+1. It passes for the object's owner, and for an
//     administrator on an object nobody owns or whose owner names no Rancher user. Anyone else is refused with the
//     same status and the same words whether the object is there or not (S4), so a refusal says nothing about what
//     exists; an administrator is let through to the handler, which answers an absent object as it always has.
//   - `p`: a person's data that has no owner yet in phase 1 (notes, automations, the Assistant, My Work, reviews)
//     and the lists phase 2 filters per person (S19): an administrator's, for now.
//   - `p:me`: the caller's own and nobody else's whoever asks (their record, their own agent pod, its credential and
//     usage, their private workspaces, their conversations): as `p`, and also anyone who may use Workbench's API
//     (`user`, caller-class.mjs) though not an administrator. In phase 3 that is only someone bound to Workbench's
//     user ClusterRoles, which only the test Rancher does (phase3-plan.md decision 16); N=42.
//   - `a`: what changes the whole cluster (system, settings, the rollout, a release, the VPN): administrators.
//   - `w`: what only a workspace's or the agent's pod calls (the seed, the conversation doorbell, a Ship);
//     `w:wsN` only the pod of the workspace captured at group N (its node_modules).
//   - `s`: what only another dev-api process calls.
// A path no route serves is taken as `p`, so a caller that is refused everything learns nothing from a 404.
//
// The mode is what the cluster says (DEV_API_CALLER_PROOF, then the dev-settings key devApiCallerProof). Unset, it
// is `enforce` where ui-aggregator-api serves this cluster's pages and `report` elsewhere (P1.4; a downstream
// cluster's dev-api only reports until phase 5), as ROUTE_GUARD_ENFORCE_BY_DEFAULT says since the release that
// ships P1.4. `report` where the aggregator is, is the way back in for a person the guard shut out, and the health
// check says so for as long as it lasts. In report mode nothing is refused and nothing waits: the decision is made beside the request
// and only counted, by class, route and where the caller stands, for /system/calls and the health check, so the
// count can be read for a release before anything is refused. An unproven caller's refusal is a 401 that never
// carries `callerRefused`: the aggregator reads that marker as a refusal of its own token and would answer 503,
// sending the page back to the service proxy.
//
// A workspace's pod is not a person (designs/multi-user/phase1-plan-rev1.md, Edit 5). On a person's route it acts
// as the person a proof in `x-dev-proof` names (P1.6c: caller-class.mjs checks it), and without one, or with one
// that does not hold, as the setting
// DEV_API_WORKSPACE_PROOF (then devApiWorkspaceProof) says: `compat` as the Installation's owner, each such call
// counted in `workspaceCompat`; `report`, the same and counted as a would-be refusal too, so the count before
// enforcing reads like every other; `enforce`, as nobody. Unset, it is `enforce` where the aggregator is and `compat`
// elsewhere, as ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT says since the release that ships P1.6c's enforce, when every
// local tree's dev-shell asks for a proof; a downstream workspace's dev-shell asks for none until phase 5. The proof's
// header is reserved: nothing here counts or keeps it, and dev-api never passes it to agents-api or the aggregator.
//
// The one rule that differs from phase to phase is routeGuardAdminPasses. Phase 2's (P2.7, the plan's 2.7): an
// administrator passes on what nobody owns, and on an object only when it has no owner; nobody else's preferences,
// automations or conversations are theirs to act on. Since R2 that holds for an owner that names no Rancher user too:
// the owners migration rewrote every such label before R2 installs, so R1's branch for one is gone.
//
// Before person-adopt is applied R2 shows nobody's work (P2.15). A person's route answers a person, a workspace acting
// for one, and the agent pod 409 with what is unfinished (`finish` on the caller, caller-class.mjs), so the page and
// the agent can say what to do. It is decided after the class (an unproven caller still gets 401) and before any
// owner, so it says nothing of what exists; an administrator's routes, the migrations among them, still answer.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `routeGuard` or
// `ROUTE_GUARD_`. The caller, the object's owner and the Rancher user an owner names are handed in.
import { OBJECT_OWNER_KINDS } from './object-owner.mjs';

/** A route's class: `h`, `a`, `a:defaults`, `s`, `w`, `w:ws<group>`, `p`, `p:me`, `p:gate`, or `p:<kind><group>`. */
export const ROUTE_GUARD_CLASS = /^(?:h|a(?::defaults)?|s|w(?::ws[1-9])?|p(?::(?:(?:ws|conv|tool|prefs|auto|share|media)[1-9]|me|gate))?)$/;
/** Refusal message for a signed-in Rancher user without Workbench access (P5.4). */
export const ROUTE_GUARD_NO_ACCESS_MESSAGE = 'You do not have access to Workbench.';
/** Header carrying an administrator's reason when acting on another person's workspace (P5.5, F18.6). */
export const ROUTE_GUARD_ADMIN_REASON_HEADER = 'x-dev-admin-reason';
/** What a reason starts with that a header cannot carry as typed (a curly quote, a line break): the rest is percent-encoded. */
const ROUTE_GUARD_REASON_CODED = 'utf-8\'\'';
/** Refusal message when an administrator acts on another person's workspace without a reason (P5.5, F18.6). */
export const ROUTE_GUARD_ADMIN_REASON_MESSAGE = 'A non-empty reason is required to act on another person\'s workspace as an administrator.';
/** The modes. */
export const ROUTE_GUARD_MODES = ['report', 'enforce'];
/** Whether an unset mode enforces where the aggregator is (P1.4). On since R2 ships it (phase1-plan-rev1.md, Edit 3). */
export const ROUTE_GUARD_ENFORCE_BY_DEFAULT = true;
/** Whether an unset workspace mode enforces where the aggregator is (P1.6c). On since R3 ships it (Edit 3). */
export const ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT = true;
/** How long whether the aggregator is here is believed. */
export const ROUTE_GUARD_LOCAL_MS = 60_000;
/** What a workspace's pod is on a person's route without a proof; anything else is compat. */
export const ROUTE_GUARD_WORKSPACE_MODES = ['compat', 'report', 'enforce'];
/** The header a workspace command's proof travels in (P1.6c). Reserved: never logged, counted or passed on but to another dev-api. */
export const ROUTE_GUARD_PROOF_HEADER = 'x-dev-proof';
/** How many refusals /system/calls lists one by one, newest last. */
export const ROUTE_GUARD_LAST = 20;
/** How many kinds of refusal are counted apart; the rest are counted together, so a scanner cannot grow this. */
export const ROUTE_GUARD_KEYS_MAX = 200;
/** The health check's window, counted by the hour. */
export const ROUTE_GUARD_HOUR_MS = 60 * 60_000;
export const ROUTE_GUARD_DAY_MS = 24 * ROUTE_GUARD_HOUR_MS;

/** A class as `{ kind, object, group }`, or null when it is not one. */
export function routeGuardParse(cls) {
  const text = String(cls ?? '');
  const m = /^.:([a-z]+)(\d)$/.exec(text);

  return ROUTE_GUARD_CLASS.test(text) ? {
    kind: text[0], object: m?.[1] || '', group: Number(m?.[2]) || 0, ...(text === 'p:me' ? { own: true } : {}), ...(text === 'p:gate' ? { gate: true } : {}), ...(text === 'a:defaults' ? { defaults: true } : {}),
  } : null;
}

/** The mode a setting asks for; unset, enforces by default on every cluster (P5.6 removes the downstream exemption). */
export function routeGuardMode(value, { byDefault = ROUTE_GUARD_ENFORCE_BY_DEFAULT } = {}) {
  const mode = String(value || '').trim();

  return ROUTE_GUARD_MODES.includes(mode) ? mode : byDefault ? 'enforce' : 'report';
}

/** The workspace mode a setting asks for; unset, enforces by default on every cluster (P5.6 removes the downstream exemption). */
export function routeGuardWorkspaceMode(value, { byDefault = ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT } = {}) {
  const mode = String(value || '').trim();

  return ROUTE_GUARD_WORKSPACE_MODES.includes(mode) ? mode : byDefault ? 'enforce' : 'compat';
}

/**
 * The entry that serves `method pathname`, first match first as the handler takes them: `{ cls, match }`, or null.
 * A table holds `[method, pattern, handler, cls]`, as `routes` does, or `{ method, pattern, cls }`.
 */
export function routeGuardFind(tables, method, pathname) {
  for (const table of tables) {
    for (const entry of table) {
      const [verb, pattern, , cls] = Array.isArray(entry) ? entry : [entry.method, entry.pattern, null, entry.cls];
      const m = verb === method ? pattern.exec(pathname) : null;

      if (m) {
        return { cls, match: m };
      }
    }
  }

  return null;
}

/** A documented path's placeholders as the routes' patterns take them; any other is `thing` (tests/openapi.test.mjs). */
const ROUTE_GUARD_SAMPLES = {
  num: '42', eventId: 'gh-0123456789ab', runId: 'rabcdefghij12', id: 'agent-1', checkId: '7', commentId: '7', kind: 'dev-server', key: 'SURE-1', attachmentId: '7', pageId: '7', minutes: '10',
};

/**
 * The spec with each operation's route class on it as `x-dev-class` (S3), found the way the guard finds it, so the
 * spec cannot say one class while the guard decides by another. An operation no route serves is `p`, as the guard
 * takes it.
 */
export function routeGuardOpenApi(spec, tables) {
  const paths = Object.fromEntries(Object.entries(spec?.paths || {}).map(([template, item]) => {
    const pathname = template.replace(/\{([A-Za-z]+)\}/g, (_, name) => ROUTE_GUARD_SAMPLES[name] || 'thing');

    return [template, Object.fromEntries(Object.entries(item || {}).map(([method, op]) => [method, op && typeof op === 'object' && !Array.isArray(op) ? { ...op, 'x-dev-class': routeGuardFind(tables, method.toUpperCase(), pathname)?.cls || 'p' } : op]))];
  }));

  return { ...spec, paths };
}

/**
 * Whether an administrator passes where they are not the owner. Phase 2: on what nobody owns (no object, or an
 * object with no owner: absent, or unowned, which the owners migration writes as empty).
 */
export function routeGuardAdminPasses(caller, object = null) {
  return caller?.admin === true && (!object || !object.owner);
}

/** The words a person's route answers before Workbench is set up, by the caller's `finish` (server.mjs personFinish). */
export const ROUTE_GUARD_UNFINISHED = Object.fromEntries(['setup', 'whose'].map((finish) => [
  finish, 'Workbench\'s setup isn\'t finished. An administrator finishes it by opening Workbench. Nothing is lost.',
]));

/** Extract and trim the admin-with-reason string from request header or body (P5.5, F18.6). */
export function routeGuardAdminReason(req, body = null) {
  const fromHeader = req?.headers?.[ROUTE_GUARD_ADMIN_REASON_HEADER];
  const raw = fromHeader !== undefined ? fromHeader : body?.reason;
  const text = typeof raw === 'string' ? raw.trim() : '';

  if (!text.startsWith(ROUTE_GUARD_REASON_CODED)) {
    return text;
  }
  try {
    return decodeURIComponent(text.slice(ROUTE_GUARD_REASON_CODED.length)).trim();
  } catch {
    return text;
  }
}

/** Whether a request explicitly asks to act as administrator on another person's resource (P5.5, F18.6). */
export function routeGuardAsAdmin(req, body = null) {
  if (req?.headers && Object.prototype.hasOwnProperty.call(req.headers, ROUTE_GUARD_ADMIN_REASON_HEADER)) {
    return true;
  }
  const rawUrl = String(req?.url || '');
  const qIndex = rawUrl.indexOf('?');

  if (qIndex >= 0) {
    const params = new URLSearchParams(rawUrl.slice(qIndex + 1));

    if (params.get('as-admin') === '1' || params.get('as-admin') === 'true' || params.get('scope') === 'all') {
      return true;
    }
  }

  return body?.asAdmin === true || typeof body?.reason === 'string';
}

/** Build a structured admin-with-reason audit entry with no secrets (P5.5, F18.6). */
export function routeGuardAdminAudit({
  actor = '', targetOwner = '', action = '', resource = '', reason = '', at = new Date().toISOString(),
}) {
  return {
    at:          String(at),
    actor:       String(actor || ''),
    targetOwner: String(targetOwner || ''),
    action:      String(action || ''),
    resource:    String(resource || ''),
    reason:      String(reason || '').trim().slice(0, 500),
  };
}

/**
 * Phase 6 (P6.3, spec.md §3.1, D14a): whether a non-owner workspace member (`shareRole`: `'owner' | 'collaborator' | 'viewer'`)
 * may perform `method pathname` on `object`. Returns `{ pass: true, why }` when allowed, or `null` to fall through to refusal.
 */
export function routeGuardShareAccess(parsed, method, pathname, object, shareRole) {
  const role = String(shareRole || '');

  if (role !== 'owner' && role !== 'collaborator' && role !== 'viewer') {
    return null;
  }
  const verb = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');

  if (parsed?.object === 'ws') {
    if (verb === 'GET') {
      return { pass: true, why: `shared ${ role }` };
    }
    if (verb === 'POST' && /^\/workspaces\/[^/]+\/(?:seen|presence)$/.test(path)) {
      return { pass: true, why: `shared ${ role }` };
    }
    if (role === 'collaborator') {
      if ((verb === 'POST' && /^\/workspaces\/[^/]+\/(?:running|proofs|prepare|review\/deepen|status\/refresh|address-feedback|setup\/retry)$/.test(path)) ||
          (verb === 'PUT' && /^\/workspaces\/[^/]+\/stage$/.test(path))) {
        return { pass: true, why: 'shared collaborator' };
      }
    }

    return null;
  }
  if (parsed?.object === 'conv') {
    // Drawer conversations are never shared (F26.4).
    if (!object?.workspace) {
      return null;
    }
    if (verb === 'GET') {
      return { pass: true, why: `shared ${ role } conv read` };
    }
    // Workspace owner may end a collaborator's conversation in their workspace (design.md §5.3), never type into it (F26.3).
    if (role === 'owner' && verb === 'DELETE' && /^\/conversations\/[^/]+$/.test(path)) {
      return { pass: true, why: 'workspace owner end conv' };
    }

    return null;
  }
  if (parsed?.object === 'tool') {
    // D14 (a) / S32 as B: Viewers get 403 on tool detail/password/logs/actions/proxy; collaborators keep stock tool access.
    if (role === 'collaborator') {
      return { pass: true, why: 'shared collaborator tool' };
    }

    return null;
  }
  if (parsed?.object === 'share') {
    // D14 (a) / S32 as B: Viewers get 403 on share/preview proxy; collaborators keep share access (F20.2).
    if (role === 'collaborator') {
      return { pass: true, why: 'shared collaborator share' };
    }

    return null;
  }
  if (parsed?.object === 'media') {
    if (verb === 'GET') {
      return { pass: true, why: `shared ${ role } media` };
    }

    return null;
  }

  return null;
}

/**
 * The decision table: `{ pass: true, why }`, or `{ pass: false, status, body, why }`. `object` is the named object's
 * `{ exists, owner }` for a `p:<kind>` route.
 */
export function routeGuardRule(caller, parsed, object = null, opts = null) {
  const pass = (why) => ({ pass: true, why });
  const refuse = (status, body, why) => ({
    pass: false, status, body, why,
  });
  const kind = parsed?.kind || 'p';

  if (kind === 'h' || caller?.class === 'service') {
    return pass(kind === 'h' ? 'health' : 'service');
  }
  if (!caller || caller.class === 'unproven') {
    return refuse(401, { error: 'dev-api cannot tell who is calling: come through the dashboard, or from a workspace or agent pod.', unproven: true }, caller?.why || 'unproven');
  }
  if (kind === 's') {
    return refuse(403, { error: 'Only dev-api itself calls this.' }, 'not dev-api');
  }
  if (kind === 'w' && parsed.object) {
    return caller.class === 'workspace' && !!caller.workspace && caller.workspace === object?.workspace ? pass('its pod') : refuse(403, { error: 'Only this workspace\'s own pod calls this.' }, 'not its pod');
  }
  if (kind === 'w') {
    return caller.class === 'agent' || caller.class === 'workspace' ? pass('pod') : refuse(403, { error: 'Only a workspace\'s pod or the agent pod calls this.' }, 'not a pod');
  }
  // Access gate (`GET /access/check`) stays open to any authenticated Rancher user so the UI can render the Access gate (P5.4).
  if (parsed?.gate) {
    return pass('access gate');
  }
  const unfinished = (why) => refuse(409, { error: ROUTE_GUARD_UNFINISHED[caller.finish], finish: caller.finish }, why);

  if (caller.class === 'agent' && caller.person === '' && caller.admin !== null) {
    return ROUTE_GUARD_UNFINISHED[caller.finish] ? unfinished('agent before Finish') : refuse(403, { error: 'No person\'s record names this agent pod, so it acts for nobody.' }, 'agent of nobody');
  }
  if (caller.class === 'workspace' && !caller.proof && caller.acting !== 'owner') {
    return caller.proofRefused ? refuse(403, { error: 'This command\'s proof does not hold for this workspace and its owner now: run it through dev-shell again.' }, 'proof refused') : refuse(403, { error: 'A workspace\'s command acts for nobody without a proof: run it through dev-shell.' }, 'no proof');
  }
  if (kind === 'p' && ROUTE_GUARD_UNFINISHED[caller.finish]) {
    return unfinished('before Finish');
  }
  // `/me` answers a person whose rights could not be told as well: only a no is one, and a 403 is what puts the Access
  // gate up. Answered as somebody without access, it was read as a record, and half of Workbench drew (V66).
  if (parsed?.own && opts?.pathname === '/me' && caller.class === 'person' && (caller.admin !== false || caller.user !== false)) {
    return pass('identity check');
  }
  if (parsed?.object) {
    if (object?.owner && (caller.names || []).includes(object.owner)) {
      return pass('owner');
    }
    // P6.3 (spec.md §3.1): role-aware shared access for workspace members (collaborator, viewer, or ws-owner on member conv).
    if (object?.exists && opts?.shareRole) {
      const shared = routeGuardShareAccess(parsed, opts?.method || 'GET', opts?.pathname || '', object, opts.shareRole);

      if (shared) {
        return shared;
      }
    }
    if (routeGuardAdminPasses(caller, object)) {
      return pass('administrator');
    }
    // P5.5 (F18.6): administrator acting on another person's workspace with explicit as-admin / reason.
    if (caller.admin === true && object?.exists && object?.owner && (opts?.asAdmin || opts?.adminReason)) {
      const reason = String(opts?.adminReason || '').trim();

      if (!reason) {
        return refuse(400, { error: ROUTE_GUARD_ADMIN_REASON_MESSAGE }, 'admin reason required');
      }

      return pass('admin-with-reason');
    }
    if (caller.admin === true && opts?.adminBodyReason && object?.exists && object?.owner) {
      return pass('admin-body-reason');
    }

    return refuse(403, { error: `no such ${ OBJECT_OWNER_KINDS[parsed.object] } here, or not yours` },
      caller.admin === null ? 'administrator unknown' : object?.exists ? 'not the owner' : 'absent');
  }
  if (routeGuardAdminPasses(caller)) {
    return pass('administrator');
  }
  if (parsed?.defaults && caller.defaultsEditor === true) {
    return pass('defaults editor');
  }
  // P5.4: open non-admin `p` and `p:me` routes to any Rancher user holding Workbench access (`caller.user === true`).
  if (kind === 'p' && caller.user === true && (caller.class !== 'workspace' || !!caller.proof)) {
    return pass(parsed?.own ? 'their own' : 'workbench user');
  }
  if (parsed?.defaults) {
    return refuse(403, { error: 'You cannot change this on this Rancher: it is shared, and only someone who can edit Workbench\'s settings can change it.' }, caller.defaultsEditor === null ? 'defaults editor unknown' : 'not a defaults editor');
  }
  if (kind === 'p' && caller.class === 'person' && caller.admin === false && caller.user === false) {
    return refuse(403, { error: ROUTE_GUARD_NO_ACCESS_MESSAGE }, 'no workbench access');
  }

  return refuse(403, { error: kind === 'a' ? 'Only an administrator can change this.' : ROUTE_GUARD_NO_ACCESS_MESSAGE }, caller.admin === null ? 'administrator unknown' : 'not an administrator');
}

/**
 * The guard. Handed in: `classify(req)` (caller-class.mjs's caller of a request), `objectOf(kind, a, b)`
 * (object-owner.mjs), `tables()` (the route tables), `setting()` (the mode's setting), `workspaceSetting()` (the
 * workspace mode's), `local()` (whether ui-aggregator-api is served on this cluster, asked only when an unset mode may
 * enforce) and `shape(pathname)` (a path with its ids taken out, as /system/calls counts it).
 *
 *   - `check(req, method, pathname)`: decides and counts; answers the refusal to send only in enforce mode, else null.
 *     It never throws, and in report mode the request need not wait for it.
 *   - `topic(req, path)`: the same for a hub subscription, as a GET by the subscriber.
 *   - `again(req, path)`: the same for one that was let through a while ago, by who they are now.
 */
export function routeGuardFor({
  classify, objectOf, shareRoleOf = null, defaultsEditor = null, tables, setting = () => '', workspaceSetting = () => '', local = async() => false, byDefault = ROUTE_GUARD_ENFORCE_BY_DEFAULT,
  workspaceByDefault = ROUTE_GUARD_WORKSPACE_ENFORCE_BY_DEFAULT, shape = (p) => p, now = () => Date.now(), log = () => {}, audit = null,
}) {
  const seen = {};
  const counted = new Map();
  const compat = new Map();
  const last = [];
  let enforced = 0;
  let failed = 0;
  let compatCount = 0;
  // Workspace calls on a person's route that carried a proof which held, and one which did not: the second is what
  // to read before moving the workspace mode on, beside the compat count.
  const proofs = { proven: 0, refused: 0 };

  let here = { at: -Infinity, value: false, asking: false };

  /** Whether the aggregator is here, as last heard: asked again in the background once it is old, never waited on. */
  function hereNow() {
    if (!here.asking && now() - here.at >= ROUTE_GUARD_LOCAL_MS) {
      here = { ...here, asking: true };
      Promise.resolve().then(local).then((value) => {
        here = { at: now(), value: value === true, asking: false };
      }, () => {
        here = { ...here, at: now(), asking: false };
      });
    }

    return here.value;
  }
  const mode = () => routeGuardMode(setting(), { local: byDefault && hereNow(), byDefault });
  const workspaceMode = () => routeGuardWorkspaceMode(workspaceSetting(), { local: workspaceByDefault && hereNow(), byDefault: workspaceByDefault });

  /** The caller of a request, classified once however many checks ask. */
  function callerFor(req) {
    if (!req.routeGuardCaller) {
      req.routeGuardCaller = Promise.resolve().then(() => classify(req)).catch((e) => ({
        class: 'unproven', why: `the caller could not be classified: ${ String(e?.message || e).slice(0, 120) }`, names: [], admin: null, namespace: '',
      }));
    }

    return req.routeGuardCaller;
  }

  /** The decision, and the workspace mode it was made under when a workspace with no proof acted as its owner. */
  async function decide(caller, found, req = null, method = '', pathname = '') {
    const parsed = routeGuardParse(found?.cls) || routeGuardParse('p');
    const personal = !['h', 'w', 's'].includes(parsed.kind);
    const asOwner = caller.class === 'workspace' && !caller.proof && personal && workspaceMode() !== 'enforce' ? workspaceMode() : '';
    let acting = asOwner ? { ...caller, ...caller.asOwner, acting: 'owner' } : caller;
    let object = null;

    if (parsed.kind === 'w' && parsed.object) {
      object = { workspace: found.match[parsed.group] };
    } else if (parsed.object && acting.class !== 'service' && acting.class !== 'unproven' && (acting.class !== 'workspace' || acting.proof || asOwner)) {
      // The caller too: since phase 3 a conversation id is resolved in the caller's own pod (P3.4).
      object = await objectOf(parsed.object, found.match[parsed.group], found.match[parsed.group + 1], acting);
    } else if (parsed.defaults && defaultsEditor && acting.admin === false && acting.class !== 'service' && acting.class !== 'unproven' && (acting.class !== 'workspace' || acting.proof || asOwner) && acting.defaultsEditor === undefined) {
      acting = { ...acting, defaultsEditor: await defaultsEditor(acting) };
    }
    const adminReason = routeGuardAdminReason(req);
    const asAdmin = routeGuardAsAdmin(req);
    const adminBodyReason = parsed.object === 'ws' && ((method === 'POST' && /^\/workspaces\/[^/]+\/running$/.test(pathname)) || (method === 'DELETE' && /^\/workspaces\/[^/]+$/.test(pathname)));
    const shareRole = parsed.object && object?.exists && shareRoleOf && !(object.owner && (acting.names || []).includes(object.owner))
      ? await Promise.resolve(shareRoleOf(acting, object)).catch(() => '')
      : '';
    const decision = routeGuardRule(acting, parsed, object, {
      method: method || 'GET', pathname, adminReason, asAdmin, adminBodyReason, shareRole,
    });

    if (decision.pass && decision.why === 'admin-with-reason' && typeof audit === 'function') {
      audit(routeGuardAdminAudit({
        at:          new Date(now()).toISOString(),
        actor:       acting.username || (acting.names || [])[0] || acting.class,
        targetOwner: object?.owner || '',
        action:      `${ method || 'GET' } ${ shape(pathname) }`,
        resource:    found?.match?.[parsed.group] || pathname,
        reason:      adminReason,
      }));
    }

    return { decision, asOwner };
  }

  /** A workspace's call that passed as its owner for want of a proof, by route and workspace. */
  function noteCompat(caller, route) {
    let key = `${ route } ${ caller.workspace || '' }`;

    if (!compat.has(key) && compat.size >= ROUTE_GUARD_KEYS_MAX) {
      key = 'other';
    }
    const at = new Date(now()).toISOString();
    const row = compat.get(key) || { n: 0, first: at };

    compatCount += 1;
    compat.set(key, { ...row, n: row.n + 1, last: at });
  }

  function note(caller, decision, route) {
    if (decision.pass) {
      return;
    }
    const from = caller.namespace || (caller.class === 'person' ? 'person' : caller.ip ? `address ${ caller.ip }` : 'nowhere');
    let key = `${ caller.class } ${ route } ${ from }`;

    if (!counted.has(key) && counted.size >= ROUTE_GUARD_KEYS_MAX) {
      key = 'other';
    }
    const at = new Date(now()).toISOString();
    const hour = Math.floor(now() / ROUTE_GUARD_HOUR_MS);
    const row = counted.get(key) || {
      n: 0, status: decision.status, why: decision.why, first: at, hours: {},
    };
    // By the hour as well, the last day's worth, so the health check counts a day and not the process's life.
    const hours = Object.fromEntries(Object.entries(row.hours).filter(([h]) => Number(h) > hour - 25));

    hours[hour] = (hours[hour] || 0) + 1;
    counted.set(key, {
      ...row, n: row.n + 1, status: decision.status, why: decision.why, last: at, hours,
    });
    last.push({
      at, class: caller.class, route, from, status: decision.status, why: decision.why,
      ...(caller.username ? { user: caller.username } : {}), ...(caller.workspace ? { workspace: caller.workspace } : {}),
    });
    if (last.length > ROUTE_GUARD_LAST) {
      last.shift();
    }
  }

  async function judge(req, method, pathname, route) {
    try {
      const found = routeGuardFind(tables(), method, pathname);

      // The readiness probe is the one caller with no identity at all, every few seconds: not worth a pod lookup.
      if (routeGuardParse(found?.cls)?.kind === 'h') {
        return null;
      }
      const caller = await callerFor(req);
      const { decision, asOwner } = await decide(caller, found, req, method, pathname);

      seen[caller.class] = (seen[caller.class] || 0) + 1;
      note(caller, decision, route);
      if (caller.class === 'workspace' && !['h', 'w', 's'].includes(routeGuardParse(found?.cls)?.kind || 'p')) {
        if (caller.proof) {
          proofs.proven += 1;
        } else if (caller.proofRefused) {
          proofs.refused += 1;
        }
      }
      if (asOwner && decision.pass) {
        noteCompat(caller, route);
        if (asOwner === 'report') {
          note(caller, { pass: false, status: 403, why: caller.proofRefused ? 'proof refused' : 'no proof' }, route);
        }
      }
      if (decision.pass || mode() !== 'enforce') {
        return null;
      }
      enforced += 1;

      return { status: decision.status, body: decision.body };
    } catch (e) {
      failed += 1;
      log(`the guard could not decide ${ route }: ${ e?.message || e }`);

      return mode() === 'enforce' ? { status: 503, body: { error: 'dev-api could not tell whether this caller may do this; ask again.' } } : null;
    }
  }

  function check(req, method, pathname) {
    return judge(req, method, pathname, `${ method } ${ shape(pathname) }`);
  }

  function topic(req, path) {
    const pathname = String(path || '').split('?')[0];

    return judge(req, 'GET', pathname, `GET ${ shape(pathname) } (hub)`);
  }

  /**
   * The refusal of a person who may not watch `path` anymore, else null. By a certain no alone: rights that could not
   * be told, and a thing that is gone, are no reason to stop. Not counted, and `req` keeps who they are as told now.
   */
  async function again(req, path) {
    if (mode() !== 'enforce') {
      return null;
    }
    const caller = await Promise.resolve().then(() => classify(req)).catch(() => null);

    if (caller?.class !== 'person' || typeof caller.admin !== 'boolean' || typeof caller.user !== 'boolean') {
      return null;
    }
    req.routeGuardCaller = Promise.resolve(caller);
    if (caller.admin) {
      return null;
    }
    const pathname = String(path || '').split('?')[0];
    const { decision } = await decide(caller, routeGuardFind(tables(), 'GET', pathname), req, 'GET', pathname).catch(() => ({ decision: { pass: true } }));

    return decision.status === 403 && decision.why !== 'absent' ? decision : null;
  }

  /** Refusals in the last `ms`, to the hour: how many, and when the last was. */
  function recent(ms = ROUTE_GUARD_DAY_MS) {
    const from = Math.floor((now() - ms) / ROUTE_GUARD_HOUR_MS);
    let count = 0;
    let lastAt = '';

    for (const row of counted.values()) {
      const n = Object.entries(row.hours).reduce((sum, [h, k]) => sum + (Number(h) >= from ? k : 0), 0);

      if (n) {
        count += n;
        lastAt = row.last > lastAt ? row.last : lastAt;
      }
    }

    const current = mode();

    // Report where the aggregator is, once that is not the default: somebody turned the guard off. Say so.
    return {
      mode: current, count, lastAt, ...(byDefault && current === 'report' && hereNow() ? { warn: true } : {}),
    };
  }

  /**
   * What /system/calls says: the mode, every caller seen by class, each kind of refusal counted, the last few, and
   * the workspace calls that passed as their owner without a proof, and how many carried one that held or did not.
   */
  function report() {
    return {
      mode:            mode(),
      seen:            { ...seen },
      wouldRefuse:     Object.fromEntries([...counted].map(([key, { hours, ...row }]) => [key, row])),
      last:            [...last],
      enforced,
      failed,
      workspaceCompat: {
        mode: workspaceMode(), count: compatCount, calls: Object.fromEntries(compat), ...proofs,
      },
    };
  }

  return {
    check, topic, again, caller: callerFor, enforcing: () => mode() === 'enforce', recent, report,
  };
}
