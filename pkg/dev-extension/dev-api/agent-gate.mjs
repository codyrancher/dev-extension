// Who may reach Workbench's original agent, the pod `dev-agents/agent`: only somebody who is an administrator now.
//
// Its account is a cluster administrator's, and it is the agent of whoever set Workbench up first, for as long as their
// record names it. They can stop being an administrator and be given ordinary access again, so a record is no reason to
// open it. Every road to that pod asks here: its agents-api, commands in it, the files of its home and its browser. What
// Workbench does there of its own accord names no person, and is not asked about.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `agentGate` or `AGENT_GATE_`.
import { agentPlacesAdopted } from './agent-places.mjs';

/** How long a yes stands while Rancher does not answer: long enough for an apiserver's restart, and then nobody passes. */
export const AGENT_GATE_KEEP_MS = 5 * 60_000;
/** What somebody refused is told, wherever they asked: `no` for no administrator, `unknown` when that was not answered. */
export const AGENT_GATE_SAID = {
  no:      'Your agent can change anything on this Rancher, so only an administrator can use it, and you aren\'t one anymore. You can still open your notes, settings and workspaces, but conversations and automations don\'t work without the agent, in your workspaces too. Nothing is deleted. Ask an administrator if you need the agent.',
  unknown: 'Workbench could not check that you\'re an administrator, which your agent needs. Try again in a minute.',
};

/** The gate. Handed in: `isAdmin(userId)`, true or false, or null when Rancher did not say, and `now()`. */
export function agentGateFor({ isAdmin, now = () => Date.now() }) {
  /** What Rancher last said of each user, `{ admin, at }`. */
  const said = new Map();

  /** Whether `person` may reach their agent as last asked: true, false, or null for not known. Anybody else's agent is their own. */
  function open(person) {
    if (!agentPlacesAdopted(person)) {
      return true;
    }
    const held = said.get(String(person.userId || ''));

    return !held || (held.admin && now() - held.at > AGENT_GATE_KEEP_MS) ? null : held.admin;
  }

  /** Rancher asked again, for the roads that cannot wait for it (`check`, `original`): true, false, or null for not known. */
  async function ask(person) {
    if (agentPlacesAdopted(person)) {
      const userId = String(person.userId || '');
      const admin = await Promise.resolve(userId).then(isAdmin).catch(() => null);

      if (typeof admin === 'boolean') {
        said.set(userId, { admin, at: now() });
      }
    }

    return open(person);
  }

  /** Nothing for somebody who may pass, by what was last asked; throws why not for anybody else. */
  function check(person) {
    const may = open(person);

    if (may !== true) {
      const why = may === false ? AGENT_GATE_SAID.no : AGENT_GATE_SAID.unknown;

      // For a workspace's setup, which has room for a sentence (`said`), and tries again unless that changes nothing.
      throw Object.assign(new Error(why), { said: why.split(/(?<=\.) /)[0] }, may === false ? { status: 403, final: true } : { status: 503 });
    }
  }

  /** The same, asked now. */
  async function enter(person) {
    await ask(person);
    check(person);
  }

  /** Whether `person` is the original agent's, and may reach it: for what is left out rather than refused. */
  const original = (person) => agentPlacesAdopted(person) && open(person) === true;

  return {
    ask, check, enter, original,
  };
}
