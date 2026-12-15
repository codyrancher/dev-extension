// An automation run's state as the page says it: its word and its tone, wherever a run is drawn (the Automations page's
// Last run cell and run list, and RunLog). dev-api records `skipped` for a run that did not run (design review W4):
// someone without an agent of their own, or no Rancher credential of theirs in the agent. It is said as "didn't run", in
// the idle tone, never as a failure; its note says why.

/** The states of a run still under way. */
export const RUN_LIVE_STATES = ['requested', 'starting', 'running', 'waiting'];

const WORDS = { requested: 'queued', skipped: 'didn\'t run' };

const TONES = {
  done: 'done', failed: 'error', running: 'accent', starting: 'accent', waiting: 'attention', requested: 'attention', skipped: 'idle',
};

/** The word for `state`: its own name, but for the two the person would not say. */
export function runStateWord(state) {
  return WORDS[state] || String(state || '');
}

/** The ui/ tone for `state`: muted for any this page does not know. */
export function runStateTone(state) {
  return TONES[state] || 'muted';
}
