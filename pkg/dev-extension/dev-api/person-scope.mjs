// The acting person (multi-user phase 2, P2.4; designs/multi-user/phase2-plan.md, sections 2.2 and 2.3).
//
// Every call dev-api makes for somebody (a GitHub, Jira or Confluence call through external-services-api, a read of
// their store, a write of their data) names that person. A request names its caller. A background loop has no
// request, so it runs inside `run(person, fn)`, an AsyncLocalStorage context, and everything under it reads `now()`.
// A call that finds no person anywhere gets nobody's token, never the "standing owner" phase 1 fell back to.
//
// Who the people are is their records (dev-api/person-record.mjs, one ConfigMap `dev-u-<id>/person` each). Until the
// person-adopt migration has made the existing person's record, the person today's code already acts for (phase 1's
// standing owner: DEV_SECRET_OWNER, else the only store) has a legacy record, held here in memory and never written,
// so their drawer, their loops and their lists work as they did (pm B1). person-adopt is applied while an active record
// it wrote exists (2.8), so an Undo, which sets that record to `restored`, brings the legacy record back. When neither
// answers, that restored record's person is the legacy one: R2 deletes DEV_SECRET_OWNER, so after going back to R1 and
// undoing Finish with two stores there would be nobody (N=22), and person-adopt adopted them in today's places.
//
// What phase 2 still borrows from the one-person world is counted in `borrowed`, reported with `since` (this
// process's start): R2 deletes each fallback, and ships only after every count has read zero for a day (section 1).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personScope` or `PERSON_SCOPE_`.
// The AsyncLocalStorage is handed in: server.mjs imports the class, and a second import of it here would be a second
// declaration of the name in the one scope the bundle has.
import { personIdOf, personIdNamespace } from '../person-id.mjs';
import { personRecordsFrom, PERSON_RECORD_AGENT_POD, PERSON_RECORD_KINDS } from './person-record.mjs';

/** The one agent pod there is until phase 3, as a record's `agentPod` names it. */
export const PERSON_SCOPE_AGENT_POD = PERSON_RECORD_AGENT_POD;
/** The migration whose active record means the existing person is adopted (2.8's rule for `applied`). */
export const PERSON_SCOPE_ADOPTED_BY = 'person-adopt';
/** Each fallback R2 deletes, as `borrowed` counts it (section 1). */
export const PERSON_SCOPE_BORROWED = ['standingOwner', 'onlyStore', 'newestOwner', 'legacyPlace', 'adminLegacyOwner'];
/** The kinds copied into `dev-u-<id>`; each is read from there once `moved` names it, and from the old place before. */
export const PERSON_SCOPE_COPIED = PERSON_RECORD_KINDS;
/** The folders a record names in `paths`, one per kind of data kept on the node. */
export const PERSON_SCOPE_PATH_KINDS = ['notes', 'automations', 'artifacts', 'githubStore'];

/** What an agent loop's context holds in place of a person: read as the agent pod's person when the loop acts. */
const PERSON_SCOPE_AGENT_LOOP = Object.freeze({ agentLoop: true });

/**
 * Every person record there is, as a list: only those person-record.mjs trusts (personRecordsFrom), each in its own
 * private namespace, labeled for its user and in no project. A ConfigMap named `person` in a `dev-u-<id>` that a
 * project owner made in their own project names nobody: trusting it would let them claim adoption, or the agent pod,
 * or another person's folders.
 */
export function personScopeRecords(configMaps, namespaces) {
  return [...personRecordsFrom(configMaps, namespaces).values()];
}

/** Whether a record is in force. A restored or removed record reads as no record, which is how Undo deletes nothing. */
export function personScopeActive(record) {
  return !!record && !record.legacy && String(record.state || 'active') === 'active' && !!record.owner;
}

/** Whether person-adopt is applied: an active record it wrote exists (2.8). Its reports are not consulted. */
export function personScopeAdopted(records) {
  return (records || []).some((r) => personScopeActive(r) && r.adoptedBy === PERSON_SCOPE_ADOPTED_BY);
}

/**
 * Whom an undone Finish had adopted: the owner of the one `restored` record person-adopt wrote, '' with none or with two
 * or more (two Undos that adopted different people), since a record says nothing of when it was restored.
 */
export function personScopeUndone(records) {
  const undone = (records || []).filter((r) => r?.adoptedBy === PERSON_SCOPE_ADOPTED_BY && r.state === 'restored' && r.owner);

  return undone.length === 1 ? String(undone[0].owner) : '';
}

/**
 * The legacy record of 2.2: phase 1's standing owner (a store's name, `dev-secrets-<owner>`, or the owner itself) as a
 * person, with today's paths and nothing moved. null when there is no standing owner: two stores and no
 * DEV_SECRET_OWNER, or no store at all, and then nobody is anybody's until Finish.
 */
export function personScopeLegacy(standing, { home = '', paths = {}, parts = [] } = {}) {
  const owner = String(standing || '').trim().replace(/^dev-secrets-/, '');

  if (!owner) {
    return null;
  }

  return {
    v: 1, owner, userId: personIdOf(owner), displayName: '', projectId: '', home, paths: { ...paths }, parts: [...parts], agentPod: PERSON_SCOPE_AGENT_POD, moved: [], state: 'active', legacy: true,
  };
}

/**
 * Where a node path is mounted in this process: `/var/lib/rancher/dev-workspaces/...` under `workspaces`,
 * `<node root>/users/<id>/...` under `users`, `<node root>/agent/...` under `agent`. A path none of them holds stays
 * as it is, so a record naming a place this process does not mount reads nothing rather than somewhere else.
 */
export function personScopeMount(nodePath, { workspaces = '/dev-workspaces', users = '/dev-users', agent = '/agent-workspace', nodeWorkspaces = '/var/lib/rancher/dev-workspaces' } = {}) {
  const at = String(nodePath || '');
  const under = (root) => at === root || at.startsWith(`${ root }/`);

  if (under(nodeWorkspaces)) {
    return `${ workspaces }${ at.slice(nodeWorkspaces.length) }`;
  }
  const user = /^\/.+?\/users(\/.*)?$/.exec(at);

  if (user) {
    return `${ users }${ user[1] || '' }`;
  }
  const home = /^\/.+?\/agent(\/.*)?$/.exec(at);

  return home ? `${ agent }${ home[1] || '' }` : at;
}

/**
 * The people. Handed in: `storage` (an AsyncLocalStorage), `detach(fn)` (runs `fn` outside the request being handled,
 * so a loop started by a request does not act as its caller), `records()` (every person record, parsed, active or
 * not; null when they cannot be read), `standingOwner()` (phase 1's standing owner, a store's name or ''), `legacy`
 * (the legacy record's `{ home, paths, parts }`, node paths of today's places), `mounts` (personScopeMount's, or a
 * function answering them, read when a path is asked for: server.mjs builds this before it declares its roots), `log`.
 */
export function personScopeFor({
  storage, detach = (fn) => fn(), records, standingOwner = async() => '', legacy: legacyPlaces = {}, mounts = {}, now = () => Date.now(), log = () => {},
}) {
  const since = now();
  const borrowed = Object.fromEntries(PERSON_SCOPE_BORROWED.map((k) => [k, 0]));
  const scopes = new Map();

  function count(kind, n = 1) {
    if (kind in borrowed) {
      borrowed[kind] += n;
    }
  }

  /** The records and the legacy record as they are now: `{ all, adopted, legacy }`, or null when they cannot be read. */
  async function read() {
    const all = await Promise.resolve().then(records).catch(() => null);

    if (!Array.isArray(all)) {
      return null;
    }
    const adopted = personScopeAdopted(all);
    // The standing owner first, so an Undo is the answer from before Finish whenever there was one (N=22).
    const standing = adopted ? '' : await Promise.resolve().then(standingOwner).catch(() => '') || personScopeUndone(all);

    return { all, adopted, legacy: adopted ? null : personScopeLegacy(standing, legacyPlaces) };
  }

  /** Whether person-adopt is applied (2.8): an active record it wrote exists. False when the records cannot be read. */
  async function adopted() {
    return !!(await read())?.adopted;
  }

  /** The legacy record, or null: while person-adopt is applied, or with no standing owner, or with no records read. */
  async function legacy() {
    return (await read())?.legacy || null;
  }

  /**
   * Everyone a loop runs for: every active record once person-adopt is applied, else the legacy record alone. Records
   * made after a Finish that was undone are not read until Finish is done again (2.2).
   */
  async function people() {
    const seen = await read();

    if (!seen) {
      return null;
    }

    return seen.adopted ? seen.all.filter(personScopeActive) : seen.legacy ? [seen.legacy] : [];
  }

  /** The person the agent pod acts for: the record naming it, else the legacy record, else null (nobody until Finish). */
  async function agent() {
    const seen = await read();

    if (!seen) {
      return null;
    }

    return seen.adopted ? seen.all.find((r) => personScopeActive(r) && r.agentPod === PERSON_SCOPE_AGENT_POD) || null : seen.legacy;
  }

  /**
   * The person an owner name is: their record, the legacy record when it is theirs, else a person with no record
   * (`record: false`), whose reads are phase 1's and who is refused per-person writes until they have one. `names` are
   * the other names the same person goes by (callerClassNames), which the legacy record's owner may be one of.
   */
  async function byOwner(owner, names = []) {
    const name = String(owner || '');

    if (!name) {
      return null;
    }
    const seen = await read();
    const known = new Set([name, ...names].map(String).filter(Boolean));

    if (seen?.adopted) {
      const id = personIdOf(name);
      const found = seen.all.find((r) => personScopeActive(r) && (known.has(r.owner) || (id && r.userId === id)));

      if (found) {
        return found;
      }
    } else if (seen?.legacy && known.has(seen.legacy.owner)) {
      return seen.legacy;
    }

    return { owner: name, userId: personIdOf(name), names: [...known], record: false };
  }

  /**
   * The person a classified caller acts for (2.2; caller-class.mjs's answer): a person by their user id and names, the
   * agent pod's person, a workspace's person (the one its proof names, else its Installation's owner), and nobody for
   * a service or an unproven caller. A person is answered under the canonical name, whatever record matched.
   */
  async function forCaller(caller) {
    switch (caller?.class) {
    case 'person': {
      const names = Array.isArray(caller.names) ? caller.names : [];
      const found = await byOwner(names[0], names.slice(1));

      if (!found) {
        return null;
      }

      // Their other names go with them, so a store kept under one of those is still found until it is moved.
      return found.record === false ? { ...found, userId: String(caller.username || found.userId || '') } : { ...found, names };
    }
    case 'agent':
      return agent();
    case 'workspace':
      return byOwner(caller.proof?.person || caller.owner || '');
    default:
      return null;
    }
  }

  /**
   * Where a person's data is (2.3), built once per record and held until it changes: `path(kind)`, the folder this
   * process reads a kind of data from (a record's paths mounted here; today's places for the legacy record, counted);
   * `moved(kind)`, whether a copied kind is read from `dev-u-<id>` (`false` counts the old place); `namespace`.
   */
  function scope(person) {
    if (!person?.owner) {
      return null;
    }
    const key = JSON.stringify([person.owner, person.userId || '', person.legacy ? 1 : 0, person.paths || {}, person.moved || [], person.state || '']);
    const held = scopes.get(person.owner);

    if (held?.key === key) {
      return held.scope;
    }
    const moved = new Set(Array.isArray(person.moved) ? person.moved : []);
    const made = {
      person,
      owner:     person.owner,
      userId:    String(person.userId || ''),
      legacy:    !!person.legacy,
      namespace: personIdNamespace(String(person.userId || '')),
      path(kind) {
        const at = person.paths?.[kind] || '';

        if (!at) {
          return '';
        }
        if (person.legacy || person.record === false) {
          count('legacyPlace');
        }

        return personScopeMount(at, typeof mounts === 'function' ? mounts() : mounts);
      },
      moved(kind) {
        const yes = moved.has(kind) && !person.legacy && person.record !== false;

        if (!yes) {
          count('legacyPlace');
        }

        return yes;
      },
    };

    scopes.set(person.owner, { key, scope: made });

    return made;
  }

  /** Run `fn` as `person`, and as nobody's request: everything under it that asks `now()` gets them. */
  function run(person, fn) {
    return detach(() => storage.run(person || null, fn));
  }

  /** The person the current loop runs for, or null outside any (and in an agent loop, whose person is read: acting). */
  function current() {
    const held = storage.getStore();

    return held && held !== PERSON_SCOPE_AGENT_LOOP ? held : null;
  }

  /**
   * Mark everything started from here on, in this context, as a loop that is not yet each person's own: its person is
   * read when it acts (`acting`), as the person the agent pod acts for. For the timers dev-api starts once it listens,
   * until P2.8 to P2.12 move each loop onto `each`; a request is handled in a context of its own and never carries it.
   */
  function agentLoops() {
    storage.enterWith(PERSON_SCOPE_AGENT_LOOP);
  }

  /** Whom the code running now acts for: the loop's person, the agent pod's in an agent loop, else null. */
  async function acting() {
    const held = storage.getStore();

    return held === PERSON_SCOPE_AGENT_LOOP ? agent() : held || null;
  }

  /**
   * Run a loop's body once per person, each in their own context; one person's failure is logged and kept from the
   * others. Resolves with `{ owner, ok, error? }` per person, or null when the records could not be read, in which
   * case nothing ran: a loop is never run as a guess.
   */
  async function each(fn) {
    const list = await people();

    if (!list) {
      return null;
    }
    const out = [];

    for (const person of list) {
      try {
        await run(person, () => fn(person));
        out.push({ owner: person.owner, ok: true });
      } catch (e) {
        log(`a loop for ${ person.owner } failed: ${ String(e?.message || e).slice(0, 200) }`);
        out.push({ owner: person.owner, ok: false, error: String(e?.message || e).slice(0, 200) });
      }
    }

    return out;
  }

  /** What `/system/calls` says: each fallback's count since this process started. */
  function report() {
    return { since: new Date(since).toISOString(), ...borrowed };
  }

  return {
    run, now: current, acting, agentLoops, each, people, agent, legacy, adopted, byOwner, forCaller, scope, count, report,
  };
}
