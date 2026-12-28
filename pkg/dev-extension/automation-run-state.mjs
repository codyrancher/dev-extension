// An automation run's state as the page says it: its word and its tone, wherever a run is drawn (the Automations page's
// Last run cell and run list, and RunLog). dev-api records `skipped` for a run that did not run (design review W4):
// someone without an agent of their own, or no Rancher credential of theirs in the agent. It is said as "Skipped", in
// the idle tone, never as a failure; its note says why.

/** The states of a run still under way. */
export const RUN_LIVE_STATES = ['requested', 'starting', 'running', 'waiting'];


const TONES = {
  done: 'done', failed: 'error', running: 'accent', starting: 'accent', waiting: 'attention', requested: 'attention', skipped: 'idle',
};

/** The word for `state`: its own name, but for a request, which is a run in the queue. */
export function runStateWord(state) {
  const word = state === 'requested' ? 'queued' : String(state || '');

  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The ui/ tone for `state`: muted for any this page does not know. */
export function runStateTone(state) {
  return TONES[state] || 'muted';
}
