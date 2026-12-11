// Where a person's agent credential and Claude login are (multi-user phase 3, P3.3; designs/multi-user/phase3-plan.md,
// 2.3): the one place rule. Every reader and writer of either asks agentPlaces, and nothing else in dev-api names a
// place (tests/multiuser-p3-placement.test.mjs greps for it), so the page's write, the pod's scripts (through
// GET /me/agent), the counts, the health line and the two migrations cannot disagree about where one is (N=25, N=27).
//
// - Someone whose agent pod phase 3 starts has no old place: both are Secrets in their own namespace from the start.
// - The adopted person, whose pod is `dev-agents/agent`, keeps each where phase 2 left it until that kind's migration
//   is applied by 2.8's rule (`agent-credential`, `agent-login`), and each follows its own: one can be applied while
//   the other is not, as after a Finish that stopped between them. After an Undo neither is, so every reader is back
//   on the old places together.
//
// R2 (P3.13) deletes the old places and the adopted branch with them.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `agentPlaces` or `AGENT_PLACES_`.
import { personIdNamespace } from '../person-id.mjs';
import { PERSON_RECORD_AGENT_POD } from './person-record.mjs';

/** Each Secret's name in a person's own namespace; a pod's Role names exactly these (person-pod.mjs). */
export const AGENT_PLACES_NAMES = { credential: 'agent-credential', login: 'claude-login' };
/** The places phase 2 left the adopted person's in: the one agent pod's credential and the shared login. */
export const AGENT_PLACES_OLD = {
  credential: { namespace: 'dev-agents', name: 'agent-credential' },
  login:      { namespace: 'dev-system', name: 'claude-credentials' },
};
/** The migration that moves each, by kind (2.10). */
export const AGENT_PLACES_MIGRATIONS = { credential: 'agent-credential', login: 'agent-login' };

/** Whether a record is the adopted person's: the one whose pod is `dev-agents/agent`, as person-adopt wrote it. */
export function agentPlacesAdopted(record) {
  return String(record?.agentPod || '') === PERSON_RECORD_AGENT_POD;
}

/**
 * Where `person`'s credential and login are, `{ credential, login }`, each `{ namespace, name }`; null for someone who
 * is not a Rancher user. `applied(name)` says whether a migration is applied by 2.8's rule (or a map of name to
 * boolean); an entry the registry does not hold is not applied, so before P3.12 registers them the adopted person's
 * are the old places.
 */
export function agentPlaces(person, applied = () => false) {
  const namespace = personIdNamespace(String(person?.userId || ''));

  if (!namespace) {
    return null;
  }
  const isApplied = typeof applied === 'function' ? applied : (name) => applied?.[name] === true;
  const place = (kind) => (agentPlacesAdopted(person) && !isApplied(AGENT_PLACES_MIGRATIONS[kind]) ? { ...AGENT_PLACES_OLD[kind] } : { namespace, name: AGENT_PLACES_NAMES[kind] });

  return { credential: place('credential'), login: place('login') };
}
