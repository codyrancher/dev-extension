// What R1 still lets the adopted person's agent and the panes do the phase 2 way (multi-user phase 3; designs/multi-user/
// phase3-plan.md, section 1, "Counted in borrowed"), counted since this process started beside phase 2's `borrowed`
// in /system/calls. R2 (P3.13) waits for 24 h of each at 0, and deletes this with the roads it counts.
//
// - loginOldPlace, credentialOldPlace: an answer naming the adopted person's login or credential where phase 2 left it
//   (agent-places.mjs), which the pod's sync and rancher-credential.sh then read and write. One count per answer: 0
//   once that kind's migration is applied, and rising again after an Undo.
// - oldSyncDaemon: phase 2's login sync, whose lock has no version, still running in a pod (plan 2.6), as its
//   agents-api's /healthz says. Counted once per pod and pid.
// - paneAddress: a workspace pane started with the apiserver's address kept, because its tree's bin/dev-shell does not
//   name the pod's account yet (plan 2.4), as /healthz lists them. Counted once per pod, pane and workspace, and the
//   workspaces named in `where()`.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `agentBorrowed` or `AGENT_BORROWED_`.
import { AGENT_PLACES_OLD } from './agent-places.mjs';

export const AGENT_BORROWED_KINDS = ['loginOldPlace', 'credentialOldPlace', 'oldSyncDaemon', 'paneAddress'];
const AGENT_BORROWED_PLACES = [['login', 'loginOldPlace'], ['credential', 'credentialOldPlace']];
const AGENT_BORROWED_NAME = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/;

/** The counters: `places(answer)` and `health(pod, answer)` count, `report()` and `where()` say. */
export function agentBorrowedFor() {
  const counts = Object.fromEntries(AGENT_BORROWED_KINDS.map((kind) => [kind, 0]));
  const seen = new Set();
  const workspaces = new Set();
  const once = (key, kind) => {
    if (!seen.has(key)) {
      seen.add(key);
      counts[kind]++;
    }
  };

  /** `{ credential, login }` as agentPlaces answers it, answered back: each kind named at its old place is one count. */
  function places(answer) {
    for (const [kind, counter] of AGENT_BORROWED_PLACES) {
      const at = answer?.[kind];

      if (at && at.namespace === AGENT_PLACES_OLD[kind].namespace && at.name === AGENT_PLACES_OLD[kind].name) {
        counts[counter]++;
      }
    }

    return answer;
  }

  /** A pod's agents-api /healthz (`pod` its namespace): an old sync alive, and its panes that kept the address. */
  function health(pod, answer) {
    const sync = answer?.loginSync;

    // A lock with no version is phase 2's daemon's; R1's always writes one (seed/claude-credentials.mjs).
    if (sync?.alive === true && !(Number(sync.version) > 0)) {
      once(`sync ${ pod } ${ Number(sync.pid) || 0 }`, 'oldSyncDaemon');
    }
    for (const kept of Array.isArray(answer?.panesAddress) ? answer.panesAddress : []) {
      const pane = String(kept?.pane || '');
      const workspace = String(kept?.workspace || '');

      // A pane whose prefix is not under /workspaces is counted all the same, with no name to give.
      if (AGENT_BORROWED_NAME.test(pane)) {
        once(`pane ${ pod } ${ pane } ${ workspace }`, 'paneAddress');
        if (AGENT_BORROWED_NAME.test(workspace)) {
          workspaces.add(workspace);
        }
      }
    }
  }

  return {
    places, health, report: () => ({ ...counts }), where: () => ({ paneAddress: [...workspaces].sort() }),
  };
}
