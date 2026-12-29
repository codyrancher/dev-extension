// The acting person (multi-user phase 2, P2.4; designs/multi-user/phase2-plan.md, sections 2.2 and 2.3).
//
// Every call dev-api makes for somebody (a GitHub, Jira or Confluence call through external-services-api, a read of
// their store, a write of their data) names that person. A request names its caller. A background loop has no
// request, so it runs inside `run(person, fn)`, an AsyncLocalStorage context, and everything under it reads `now()`.
// A call that finds no person anywhere gets nobody's token, never the "standing owner" phase 1 fell back to.
//
// Who the people are is their records (dev-api/person-record.mjs, one ConfigMap `dev-u-<id>/person` each). Until
// somebody has set Workbench up (`POST /system/adopt`) there is nobody: no loop runs and every person route answers
// 409 (route-guard.mjs). The record that setup made still says so once its person's access is removed, since everybody
// else would be shut out with them; only one an old Undo set to `restored` does not.
//
// `borrowed` keeps R1's counts, reported with `since` (this process's start), so whoever watched them before R2
// shipped reads the same fields. R2 deleted every fallback they counted; only `legacyPlace` can still move: a kind
// read from where it was, for a person with no record or one whose copy migration has not moved it.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personScope` or `PERSON_SCOPE_`.
// The AsyncLocalStorage is handed in: server.mjs imports the class, and a second import of it here would be a second
// declaration of the name in the one scope the bundle has.
import { personIdOf, personIdNamespace } from '../person-id.mjs';
import { personRecordsFrom, PERSON_RECORD_AGENT_POD } from './person-record.mjs';

/** The one agent pod there is until phase 3, as a record's `agentPod` names it. */
export const PERSON_SCOPE_AGENT_POD = PERSON_RECORD_AGENT_POD;
/** What wrote the record that means Workbench is set up. */
export const PERSON_SCOPE_ADOPTED_BY = 'person-adopt';
/** The holder of what the agent pod's person had when nobody is known to be them: an owner, and nobody's name. */
export const PERSON_SCOPE_NOBODY = '-';
/** Each fallback R1 counted (section 1). R2 deleted them, and the counts stay in the report, reading 0. */
export const PERSON_SCOPE_BORROWED = ['standingOwner', 'onlyStore', 'newestOwner', 'legacyPlace', 'adminLegacyOwner'];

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
  return !!record && String(record.state || 'active') === 'active' && !!record.owner;
}

/** Whether Workbench is set up: the record its setup made is there, its person's access removed or not. */
export function personScopeAdopted(records) {
  return (records || []).some((r) => !!r?.owner && r.state !== 'restored' && r.adoptedBy === PERSON_SCOPE_ADOPTED_BY);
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
 * not; null when they cannot be read), `mounts` (personScopeMount's, or a function answering them, read when a path is
 * asked for: server.mjs builds this before it declares its roots), `log`.
 */
export function personScopeFor({
  storage, detach = (fn) => fn(), records, mounts = {}, now = () => Date.now(), log = () => {},
}) {
  const since = now();
  const borrowed = Object.fromEntries(PERSON_SCOPE_BORROWED.map((k) => [k, 0]));
  const scopes = new Map();

  function count(kind, n = 1) {
    if (kind in borrowed) {
      borrowed[kind] += n;
    }
  }

  /** The records as they are now: `{ all, adopted }`, or null when they cannot be read. */
  async function read() {
    const all = await Promise.resolve().then(records).catch(() => null);

    return Array.isArray(all) ? { all, adopted: personScopeAdopted(all) } : null;
  }

  /**
   * Whether Workbench is set up (personScopeAdopted). null when the records cannot be read, which is falsy for a caller
   * that only asks whether, and no reason to tell anyone the setup is unfinished.
   */
  async function adopted() {
    const seen = await read();

    return seen ? seen.adopted : null;
  }

  /**
   * Everyone a loop runs for: every active record once person-adopt is applied, else nobody. Records made after a
   * Finish that was undone are not read until Finish is done again (2.2). With `removed`, those whose access was taken
   * away too, for what has to know that they had some.
   */
  async function people({ removed = false } = {}) {
    const seen = await read();

    if (!seen) {
      return null;
    }

    return seen.adopted ? seen.all.filter((r) => personScopeActive(r) || (removed && r.owner && r.state === 'removed')) : [];
  }

  /**
   * The person the agent pod acts for: the record naming it, once person-adopt is applied; else null. With `userId`,
   * the person a pod of their own acts for (phase 3, P3.2): their active record, unless it names the adopted pod,
   * whose person has no other.
   */
  async function agent(userId = '') {
    const seen = await read();

    if (!seen?.adopted) {
      return null;
    }

    return seen.all.find((r) => personScopeActive(r) && (userId ? r.userId === userId && r.agentPod !== PERSON_SCOPE_AGENT_POD : r.agentPod === PERSON_SCOPE_AGENT_POD)) || null;
  }

  /**
   * Whose the agent pod's own conversations are, as an owner name: its person's, though their access is removed, else
   * PERSON_SCOPE_NOBODY. Never '': an administrator passes on what nobody owns, and would read an earlier person's.
   */
  async function agentOwner() {
    const named = (await read())?.all.find((r) => r.owner && r.state !== 'restored' && r.agentPod === PERSON_SCOPE_AGENT_POD);

    return named?.owner || PERSON_SCOPE_NOBODY;
  }

  /**
   * The person an owner name is: their record once person-adopt is applied, else a person with no record (`record:
   * false`), who is refused per-person writes until they have one. `names` are the other names the same person goes
   * by (callerClassNames), any of which a record's owner may be.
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
    }

    return { owner: name, userId: personIdOf(name), names: [...known], record: false };
  }

  /** Whether whoever an owner name is had their access removed, so that what is theirs rests until they have it again. */
  async function removed(owner) {
    const seen = await read();
    const id = personIdOf(owner);

    return !!seen?.adopted && seen.all.some((r) => r.state === 'removed' && (r.owner === owner || (id && r.userId === id)));
  }

  /**
   * The person a classified caller acts for (2.2; caller-class.mjs's answer): a person by their user id and names, the
   * agent pod's person (a person's own pod's, by the user id its namespace names), a workspace's person (the one its proof names, else its Installation's owner), and nobody for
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
      return agent(String(caller.userId || ''));
    case 'workspace':
      return byOwner(caller.proof?.person || caller.owner || '');
    default:
      return null;
    }
  }

  /**
   * Where a person's data is (2.3), built once per record and held until it changes: `path(kind)`, the folder this
   * process reads a kind of data from (a record's paths mounted here); `moved(kind)`, whether a copied kind is read from
   * `dev-u-<id>` (`false` counts the old place); `namespace`.
   */
  function scope(person) {
    if (!person?.owner) {
      return null;
    }
    const key = JSON.stringify([person.owner, person.userId || '', person.record === false ? 0 : 1, person.paths || {}, person.moved || [], person.state || '']);
    const held = scopes.get(person.owner);

    if (held?.key === key) {
      return held.scope;
    }
    const moved = new Set(Array.isArray(person.moved) ? person.moved : []);
    const made = {
      person,
      owner:     person.owner,
      userId:    String(person.userId || ''),
      namespace: personIdNamespace(String(person.userId || '')),
      path(kind) {
        const at = person.paths?.[kind] || '';

        return at ? personScopeMount(at, typeof mounts === 'function' ? mounts() : mounts) : '';
      },
      moved(kind) {
        const yes = moved.has(kind) && person.record !== false;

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
    run, now: current, acting, agentLoops, each, people, agent, agentOwner, adopted, byOwner, removed, forCaller, scope, count, report,
  };
}
