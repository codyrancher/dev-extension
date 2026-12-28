// Close structured agents (acp, stream-json) that are doing nothing, as rest-idle.mjs closes idle panes, and with
// its bias: anything that cannot be read keeps the agent. agents-api runs a pass every PASS_MS (chats P1, A3).
import fs from 'node:fs';

import {
  CRON_LIFETIME_MS, IDLE_MS as PANE_IDLE_MS, QUIET_CHILD, cronsIn, inProgress, processes, startedOf, subagentWorking, subagentsOf, tailOf, underneath,
} from './rest-idle.mjs';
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
  // A claude that has no session, or one it has written nothing of, has had no message: claude names its session as
  // it starts and writes its transcript at the first message. Nothing in one to wait for.
  if (c.cli !== 'claude' || !c.sessionId || c.spoken === false) {
    return '';
  }
  if (typeof c.tail !== 'string') {
    return 'its transcript could not be read';
  }
  if (c.crons > 0 && now - latest < CRON_LIFETIME_MS) {
    return 'a cron has not been deleted';
  }

  // A subagent runs inside this claude, as a pane's does, and resting the chat kills it (rest-idle.mjs).
  return subagentWorking(c.subagents, c.started, now) || inProgress(c.tail, now, latest);
}

/** Every process, or null when ps cannot be read. */
export function processesNow() {
  try {
    return processes();
  } catch {
    return null;
  }
}

/** Whether claude has written the transcript: false only when it is not there; a file that cannot be read may be. */
function written(file) {
  try {
    fs.statSync(file);

    return true;
  } catch (e) {
    return e?.code !== 'ENOENT';
  }
}

/** What decideStructured needs about one adapter. `all` is processesNow()'s; `commandAt` the socket's last, if any. */
export function readStructured(adapter, { queued, commandAt, all, now = Date.now() }) {
  const st = adapter.state || {};
  const opts = adapter.opts || {};
  const cli = adapter.adapter === 'acp' ? 'agy' : 'claude';
  const pid = adapter._exited ? 0 : adapter.proc?.pid;
  const file = cli === 'claude' && st.sessionId ? claudeTranscriptPath(st.sessionId, { home: opts.home, cwd: opts.cwd }) : '';
  const started = startedOf(all?.find((p) => p.pid === pid), now);

  return {
    cli,
    running:   Boolean(adapter._activeTurn || adapter._activePrompt) || st.phase === 'working',
    requests:  st.activeRequests?.length || 0,
    followUps: st.queuedFollowUps?.length || 0,
    queued,
    children:  all ? (pid ? underneath(all, pid).map((p) => p.args) : []) : null,
    activity:  [adapter.updatedAt, adapter.eventAt, commandAt].filter((at) => at !== undefined),
    sessionId: st.sessionId || '',
    // Never spoken to: no turn in its state, and no transcript. A claude whose transcript is gone but has turns stays.
    spoken:    Boolean(st.turns?.length) || !file || written(file),
    tail:      file ? tailOf(file) : null,
    // The whole transcript, so read only when decideStructured gets that far.
    get crons() {
      return file ? cronsIn(file) : 0;
    },
    started,
    // None of a CLI that has gone, nor with ps unread, which keeps it anyway: an exited claude's subagents went with it.
    subagents: file && pid && all ? subagentsOf(file, started, now) : [],
  };
}
