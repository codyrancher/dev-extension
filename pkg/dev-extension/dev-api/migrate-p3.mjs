// Multi-user phase 3's migrations (designs/multi-user/phase3-plan.md, 2.10 and P3.12).
//
// The registry is handed to phase 1's runner (migrate-p1.mjs) as `extra`, after phase 2's, so Finish plans and applies
// every entry in this order and Undo, which restores the last first, reaches `agent-credential` before `agent-login`.
// Each entry carries the sheet's label and its phase, so the list is whole while a module is not in a build yet (its
// slot: `ready: false`, not applied):
//
//   - agent-login: migrate-p3-login.mjs (builder C), the adopted person's Claude Code sign-in into their own place;
//   - agent-credential: migrate-p3-credential.mjs (builder A), the adopted person's Rancher token into their own place.
//
// Both move only the adopted person's things: anyone else's pod started in phase 3 with its own places (2.3). Each place
// follows its own migration (agent-places.mjs), so either may be applied or undone alone. Undo in phase 3 reaches these
// two and nothing of phase 2's (decision 14), and the gate and `update.finish` read phase 2's alone (decision 15).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP3` or `MIGRATE_P3_`.
import { agentPlaces, AGENT_PLACES_MIGRATIONS } from './agent-places.mjs';
import { migrateP3CredentialText, migrateP3CredentialUser } from './migrate-p3-credential.mjs';

/** Phase 3's migrations, in the order Finish applies them, each with the step that brings it, its phase and its words. */
export const MIGRATE_P3_REGISTRY = [
  // The names are agent-places.mjs's, since the credential's is its Secret's name too (the placement test).
  {
    name: AGENT_PLACES_MIGRATIONS.login, step: 'P3.12', phase: 3, label: 'Move the agent\'s Claude Code sign-in to its person\'s own place',
  },
  {
    name: AGENT_PLACES_MIGRATIONS.credential, step: 'P3.12', phase: 3, label: 'Move the agent\'s Rancher token to its person\'s own place',
  },
];

/**
 * Each entry of the runner's list with its phase (rev 1, P3.12): 3 for this registry's, 2 for `phase2`'s (phase 2's
 * registry, by name), 1 for the rest. GET /system/migrations answers it, so the sheet draws phase 3's form when every
 * entry left is phase 3's and Undo walks phase 3's alone (finish-update.mjs).
 */
export function migrateP3Phased(list, phase2 = []) {
  const two = new Set((phase2 || []).map((r) => r.name));
  const three = new Set(MIGRATE_P3_REGISTRY.map((r) => r.name));

  return (Array.isArray(list) ? list : []).map((m) => ({ ...m, phase: three.has(m?.name) ? 3 : two.has(m?.name) ? 2 : 1 }));
}

/** A Secret, or null when it is not there. */
function migrateP3Secret(k8s, place) {
  return k8s(`/api/v1/namespaces/${ place.namespace }/secrets/${ place.name }`).catch((e) => (Number(e?.status) === 404 ? null : Promise.reject(e)));
}

/**
 * A sign-in's text as agent-login carries it: `credentials.json`'s `claudeAiOauth` block, which is all it copies, or
 * the whole file when it holds none; '' for no sign-in.
 */
function migrateP3SignIn(secret) {
  const raw = secret?.data?.['credentials.json'] ? Buffer.from(String(secret.data['credentials.json']), 'base64').toString('utf8') : '';

  try {
    const block = JSON.parse(raw)?.claudeAiOauth;

    return block ? JSON.stringify(block) : raw;
  } catch {
    return raw;
  }
}

/**
 * M8's phase 3 kinds (P3.12, 2.10): each of `persons`' agent sign-in and Rancher token where their pod reads it now
 * (agentPlaces by `applied`, the registry's), `{ agentLogin, agentCredential }`, each `[{ owner, value }]`, a value
 * what a copy carries. A token minted for somebody else is not its place's person's, as agent-credential skips it, so
 * it is counted nowhere: before Finish and after it read the same.
 */
export async function migrateP3AgentCounts({ k8s, persons, applied }) {
  const agentLogin = [];
  const agentCredential = [];

  for (const person of persons || []) {
    const places = agentPlaces(person, applied);

    if (!places) {
      continue;
    }
    const [login, credential] = await Promise.all([migrateP3Secret(k8s, places.login), migrateP3Secret(k8s, places.credential)]);
    const signIn = migrateP3SignIn(login);
    const token = migrateP3CredentialText(credential);

    if (signIn) {
      agentLogin.push({ owner: person.owner, value: signIn });
    }
    if (token && migrateP3CredentialUser(credential) === String(person.userId || '')) {
      agentCredential.push({ owner: person.owner, value: token });
    }
  }

  return { agentLogin, agentCredential };
}
