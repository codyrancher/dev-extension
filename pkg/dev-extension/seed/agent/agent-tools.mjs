/*
 * What the agent pod's tool install is doing, as agents-api's `GET /tools` answers it: whether a pane could run Claude
 * Code now, and if not, how far the install has got. The sign-in polls it while it waits for Claude Code to be there
 * (lap 6 of the fresh-install test, T1: on a fresh pod over a slow link the install takes minutes, and the sign-in used
 * to fail at 50 s and start it again).
 *
 * seed/terminal-tools.sh writes the state file (one key=value a line) and holds the lock while it installs; this reads
 * both, and the download's size on disk, which is the progress. Loaded by state-api.mjs from the seed beside it.
 */
import fs from 'node:fs';

export const AGENT_TOOLS_STATE = '/tmp/terminal-tools.state';
export const AGENT_TOOLS_LOCK = '/tmp/terminal-tools.lock';

/** The state file's key=value lines, as an object of strings. */
export function parseToolsState(text) {
  const out = {};

  for (const line of String(text || '').split('\n')) {
    const at = line.indexOf('=');

    if (at > 0) {
      out[line.slice(0, at)] = line.slice(at + 1);
    }
  }

  return out;
}

function size(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
}

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);

    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The lock's holder, if it is an install still running: from /proc, by its command line (`terminal-tools.sh --install`), as terminal-tools.sh decides. */
function liveHolder(lock) {
  let pid = '';

  try {
    pid = fs.readFileSync(`${ lock }/pid`, 'utf8').trim();
  } catch {
    return 0;
  }
  if (!/^\d+$/.test(pid)) {
    return 0;
  }
  try {
    return /terminal-tools\.sh\0--install(\0|$)/.test(fs.readFileSync(`/proc/${ pid }/cmdline`, 'utf8')) ? Number(pid) : 0;
  } catch {
    return 0;
  }
}

/**
 * `{ ready, installing, step, since, stepSince, bytes, total, compressed, claudeVersion, attempt, error }`.
 *
 * `ready`: a claude a pane can run is there, in the pane's home or on the PATH (without asking it for its version: this
 * is polled). `installing`: an install holds the lock. `step` is the install's (apt, claude, npm, agy, kubectl, done,
 * failed), '' when there has been none in this container. `bytes` of `total` is Claude Code's download so far, the
 * compressed one when that is what is being written; -1 when there is none to count. Times are epoch milliseconds.
 */
export function readAgentTools({
  home, path = '', statePath = AGENT_TOOLS_STATE, lockPath = AGENT_TOOLS_LOCK,
} = {}) {
  const ready = executable(`${ home }/.local/bin/claude`) ||
    String(path).split(':').filter(Boolean).some((dir) => executable(`${ dir }/claude`));
  let state = {};

  try {
    state = parseToolsState(fs.readFileSync(statePath, 'utf8'));
  } catch { /* no install has run in this container */ }
  const installing = liveHolder(lockPath) > 0;
  const file = state.file || '';
  const zst = file ? size(`${ file }.zst`) : -1;
  const raw = file ? size(file) : -1;
  const compressed = zst >= 0;
  const seconds = (s) => (Number(s) > 0 ? Number(s) * 1000 : 0);

  return {
    ready,
    installing,
    step:          state.step || '',
    since:         seconds(state.since),
    stepSince:     seconds(state.stepSince),
    bytes:         compressed ? zst : raw,
    total:         Number((compressed ? state.zstTotal : state.total) || 0) || 0,
    compressed,
    claudeVersion: state.version || '',
    attempt:       Number(state.attempt) || 0,
    error:         state.error || '',
  };
}
