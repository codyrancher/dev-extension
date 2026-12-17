// Close structured agents (acp, stream-json) that are doing nothing, as rest-idle.mjs closes idle panes, and with
// its bias: anything that cannot be read keeps the agent. agents-api runs a pass every PASS_MS (chats P1, A3).
import { CRON_LIFETIME_MS, IDLE_MS as PANE_IDLE_MS, QUIET_CHILD, cronsIn, inProgress, processes, tailOf, underneath } from './rest-idle.mjs';
import { claudeTranscriptPath } from './adapter-history.mjs';

// Shorter only in tests.
export const IDLE_MS = Number(process.env.STATE_API_STRUCTURED_IDLE_MS) || PANE_IDLE_MS;
export const PASS_MS = Math.min(5 * 60_000, IDLE_MS / 6);

/**
 * Why one structured agent must stay, or '' when it may close. Pure: `c` is what readStructured read.
 * `activity` is every time something touched it: the adapter's state, its last event, the last command on a socket.
 */
export function decideStructured(c, now) {
  if (c.running) {
    return 'a turn is running';
  }
  if (c.requests) {
    return 'a request is open';
  }
  if (c.followUps) {
    return 'a follow-up is queued';
  }
  if (c.queued) {
    return 'a message is queued';
  }
  if (!c.activity?.length || c.activity.some((at) => !Number.isFinite(at))) {
    return 'its last activity could not be read';
  }
  const latest = Math.max(...c.activity);

  if (now - latest < IDLE_MS) {
    return 'active in the last 30 minutes';
  }
  if (!Array.isArray(c.children)) {
    return 'its processes could not be read';
  }
  if (c.children.some((args) => !QUIET_CHILD.test(args))) {
    return 'something is running under the CLI';
  }
  // A claude that has no session has had no message: no transcript, and nothing in one to wait for.
  if (c.cli !== 'claude' || !c.sessionId) {
    return '';
  }
  if (typeof c.tail !== 'string') {
    return 'its transcript could not be read';
  }
  if (c.crons > 0 && now - latest < CRON_LIFETIME_MS) {
    return 'a cron has not been deleted';
  }

  return inProgress(c.tail, now, latest);
}

/** Every process, or null when ps cannot be read. */
export function processesNow() {
  try {
    return processes();
  } catch {
    return null;
  }
}

/** What decideStructured needs about one adapter. `all` is processesNow()'s; `commandAt` the socket's last, if any. */
export function readStructured(adapter, { queued, commandAt, all }) {
  const st = adapter.state || {};
  const opts = adapter.opts || {};
  const cli = adapter.adapter === 'acp' ? 'agy' : 'claude';
  const pid = adapter._exited ? 0 : adapter.proc?.pid;
  const file = cli === 'claude' && st.sessionId ? claudeTranscriptPath(st.sessionId, { home: opts.home, cwd: opts.cwd }) : '';

  return {
    cli,
    running:   Boolean(adapter._activeTurn || adapter._activePrompt) || st.phase === 'working',
    requests:  st.activeRequests?.length || 0,
    followUps: st.queuedFollowUps?.length || 0,
    queued,
    children:  all ? (pid ? underneath(all, pid).map((p) => p.args) : []) : null,
    activity:  [adapter.updatedAt, st.events?.at(-1)?.ts, commandAt].filter((at) => at !== undefined),
    sessionId: st.sessionId || '',
    tail:      file ? tailOf(file) : null,
    crons:     file ? cronsIn(file) : 0,
  };
}
