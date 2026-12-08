// What each route lets each caller do, and the count of whom it would refuse (multi-user phase 1, step P1.1;
// designs/multi-user/phase1-plan.md, section 2).
//
// Every route carries a class (S3): the fourth element of each entry in server.mjs's `routes`, and of each entry
// in its small table for the routes the handler serves itself. The grammar is `h | p | a | w | s`, and a `p` that
// names an object says which and where: `p:<kind><capture group>`.
//   - `h`: the health check (GET /), which the readiness probe calls with no identity at all.
//   - `p:<kind>N`: a route that names an object (object-owner.mjs's kinds), captured at group N; a tool takes groups
//     N and N+1, a media route N (`set/` or nothing) and N+1. It passes for the object's owner, and for an
//     administrator on an object nobody owns or whose owner names no Rancher user. Anyone else is refused with the
//     same status and the same words whether the object is there or not (S4), so a refusal says nothing about what
//     exists; an administrator is let through to the handler, which answers an absent object as it always has.
//   - `p`: a person's data that has no owner yet in phase 1 (notes, automations, the Assistant, My Work, reviews)
//     and the lists phase 2 filters per person (S19): an administrator's, for now.
//   - `a`: what changes the whole cluster (system, settings, the rollout, a release, the VPN): administrators.
//   - `w`: what only a workspace's or the agent's pod calls (the seed, the conversation doorbell, a Ship).
//   - `s`: what only another dev-api process calls.
// A path no route serves is taken as `p`, so a caller that is refused everything learns nothing from a 404.
//
// The mode is `report` until the cluster says `enforce` (DEV_API_CALLER_PROOF, then the dev-settings key
// devApiCallerProof). In report mode nothing is refused and nothing waits: the decision is made beside the request
// and only counted, by class, route and where the caller stands, for /system/calls and the health check, so the
// count can be read for a release before anything is refused. An unproven caller's refusal is a 401 that never
// carries `callerRefused`: the aggregator reads that marker as a refusal of its own token and would answer 503,
// sending the page back to the service proxy.
//
// The one rule that differs from phase to phase is routeGuardAdminPasses; phase 2 replaces it there.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `routeGuard` or
// `ROUTE_GUARD_`. The caller, the object's owner and the Rancher user an owner names are handed in.
import { OBJECT_OWNER_KINDS } from './object-owner.mjs';

/** A route's class: `h`, `a`, `w`, `s`, `p`, or `p:<kind><group>`. */
export const ROUTE_GUARD_CLASS = /^(?:h|a|w|s|p(?::(ws|conv|tool|prefs|share|media)([1-9]))?)$/;
/** The modes; anything else is report. */
export const ROUTE_GUARD_MODES = ['report', 'enforce'];
/** How many refusals /system/calls lists one by one, newest last. */
export const ROUTE_GUARD_LAST = 20;
/** How many kinds of refusal are counted apart; the rest are counted together, so a scanner cannot grow this. */
export const ROUTE_GUARD_KEYS_MAX = 200;
/** The health check's window, counted by the hour. */
export const ROUTE_GUARD_HOUR_MS = 60 * 60_000;
export const ROUTE_GUARD_DAY_MS = 24 * ROUTE_GUARD_HOUR_MS;

/** A class as `{ kind, object, group }`, or null when it is not one. */
export function routeGuardParse(cls) {
  const m = ROUTE_GUARD_CLASS.exec(String(cls ?? ''));

  return m ? { kind: String(cls)[0], object: m[1] || '', group: Number(m[2]) || 0 } : null;
}

/** The mode a setting asks for. */
export function routeGuardMode(value) {
  return String(value || '').trim() === 'enforce' ? 'enforce' : 'report';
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

/**
 * Whether an administrator passes where they are not the owner. Phase 1: on what nobody owns (no object, or an
 * object with no owner) and on an object whose owner names no Rancher user, a label written under an older name
 * derivation, so the person is never refused their own workspaces for a spelling. An owner that could not be looked
 * up (`ownerUser` null) does not pass: that is counted, not guessed.
 */
export function routeGuardAdminPasses(caller, object = null) {
  if (caller?.admin !== true) {
    return false;
  }

  return !object || !object.owner || object.ownerUser === '';
}

/**
 * The decision table: `{ pass: true, why }`, or `{ pass: false, status, body, why }`. `object` is the named object's
 * `{ exists, owner, ownerUser }` for a `p:<kind>` route.
 */
export function routeGuardRule(caller, parsed, object = null) {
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
  if (kind === 'w') {
    return caller.class === 'agent' || caller.class === 'workspace' ? pass('pod') : refuse(403, { error: 'Only a workspace\'s pod or the agent pod calls this.' }, 'not a pod');
  }
  if (parsed?.object) {
    if (object?.owner && (caller.names || []).includes(object.owner)) {
      return pass('owner');
    }
    if (routeGuardAdminPasses(caller, object)) {
      return pass('administrator');
    }

    return refuse(403, { error: `no such ${ OBJECT_OWNER_KINDS[parsed.object] } here, or not yours` },
      caller.admin === null ? 'administrator unknown' : object?.ownerUser === null ? 'owner unknown' : object?.exists ? 'not the owner' : 'absent');
  }
  if (routeGuardAdminPasses(caller)) {
    return pass('administrator');
  }

  return refuse(403, { error: kind === 'a' ? 'Only an administrator can change this.' : 'Only an administrator can use this yet.' }, caller.admin === null ? 'administrator unknown' : 'not an administrator');
}

/**
 * The guard. Handed in: `classify(req)` (caller-class.mjs's caller of a request), `objectOf(kind, a, b)`
 * (object-owner.mjs), `ownerUser(owner)`, `tables()` (the route tables), `setting()` (the mode's setting) and
 * `shape(pathname)` (a path with its ids taken out, as /system/calls counts it).
 *
 *   - `check(req, method, pathname)`: decides and counts; answers the refusal to send only in enforce mode, else null.
 *     It never throws, and in report mode the request need not wait for it.
 *   - `topic(req, path)`: the same for a hub subscription, as a GET by the subscriber.
 */
export function routeGuardFor({
  classify, objectOf, ownerUser, tables, setting = () => '', shape = (p) => p, now = () => Date.now(), log = () => {},
}) {
  const seen = {};
  const counted = new Map();
  const last = [];
  let enforced = 0;
  let failed = 0;

  const mode = () => routeGuardMode(setting());

  /** The caller of a request, classified once however many checks ask. */
  function callerFor(req) {
    if (!req.routeGuardCaller) {
      req.routeGuardCaller = Promise.resolve().then(() => classify(req)).catch((e) => ({
        class: 'unproven', why: `the caller could not be classified: ${ String(e?.message || e).slice(0, 120) }`, names: [], admin: false, namespace: '',
      }));
    }

    return req.routeGuardCaller;
  }

  async function decide(caller, found) {
    const parsed = routeGuardParse(found?.cls) || routeGuardParse('p');
    let object = null;

    if (parsed.object && caller.class !== 'service' && caller.class !== 'unproven') {
      object = await objectOf(parsed.object, found.match[parsed.group], found.match[parsed.group + 1]);
      if (object.owner && !(caller.names || []).includes(object.owner) && caller.admin === true) {
        object = { ...object, ownerUser: await ownerUser(object.owner) };
      }
    }

    return routeGuardRule(caller, parsed, object);
  }

  function note(caller, decision, route) {
    seen[caller.class] = (seen[caller.class] || 0) + 1;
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
      const decision = await decide(caller, found);

      note(caller, decision, route);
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

    return { mode: mode(), count, lastAt };
  }

  /** What /system/calls says: the mode, every caller seen by class, each kind of refusal counted, and the last few. */
  function report() {
    return {
      mode:        mode(),
      seen:        { ...seen },
      wouldRefuse: Object.fromEntries([...counted].map(([key, { hours, ...row }]) => [key, row])),
      last:        [...last],
      enforced,
      failed,
    };
  }

  return {
    check, topic, caller: callerFor, enforcing: () => mode() === 'enforce', recent, report,
  };
}
