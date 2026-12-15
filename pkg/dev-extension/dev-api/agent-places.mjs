// Where a person's agent credential and Claude login are (multi-user phase 3, P3.3 / R2 P3.13;
// designs/multi-user/phase3-plan.md, 2.3): the one place rule. Every reader and writer of either asks agentPlaces,
// and nothing else in dev-api names a place (tests/multiuser-p3-placement.test.mjs greps for it). In R2 both Secrets
// live in the person's own namespace for everyone, the adopted person included; the old places remain only as the
// migration sources in AGENT_PLACES_OLD.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `agentPlaces` or `AGENT_PLACES_`.
import { personIdNamespace } from '../person-id.mjs';
import { PERSON_RECORD_AGENT_POD } from './person-record.mjs';

/** Each Secret's name in a person's own namespace; a pod's Role names exactly these (person-pod.mjs). */
export const AGENT_PLACES_NAMES = { credential: 'agent-credential', login: 'claude-login' };
/** The places phase 2 left the adopted person's in, kept only as the migration sources (migrate-p3-*.mjs). */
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
 * is not a Rancher user. Always the person's own namespace (R2, P3.13).
 */
export function agentPlaces(person) {
  const namespace = personIdNamespace(String(person?.userId || ''));

  if (!namespace) {
    return null;
  }

  return {
    credential: { namespace, name: AGENT_PLACES_NAMES.credential },
    login:      { namespace, name: AGENT_PLACES_NAMES.login },
  };
}
