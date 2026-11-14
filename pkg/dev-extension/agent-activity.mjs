// What a conversation is doing, from the cheap signals: the one copy of the rules.
//
// The coarse bucket - working, input, idle, finished - that colours a dot beside every
// conversation. Distinct from `deriveState` in chat-state.mjs and deliberately so: that one reads
// the whole transcript and answers richly, which is right for the one conversation on screen and
// far too expensive for a list of forty. This answers from three cheap signals the pod reports
// per conversation: whether the pane is there, how long since anything was written, and the last
// hook event.
//
// A module of its own, with no imports, because it is carried two ways and neither may bring more
// than it needs: into the agent pod's agents-api, the one place that runs it (copied flat into
// /seed by gen-seed.mjs), and into dev-api for the settle window (inlined into one file by
// gen-dev-api.mjs, where every top-level name of a module lands in the server's scope). There were
// four copies of these rules and they drifted; see docs/data-model/critique-dedupe.md, finding 2.
// The browser ran one until step A3, and takes each state from dev-api's document now.

/**
 * @typedef {{ alive: boolean, resting?: boolean, event: string, notification: string, at: string,
 *   wroteAgo: number, subAgo?: number }} ActivitySignals
 */

const WORKING_WINDOW_SECONDS = 90;

/** The hooks that speak last, so a recent one outranks a transcript that is still settling. */
const SPEAKS_LAST_EVENTS = new Set(['Stop', 'SessionEnd', 'Notification']);

/**
 * Two minutes: how long after the agent pod changes its panes are legitimately absent.
 *
 * Measured: tmux is empty for the first minute after the pod restarts while every conversation is
 * still on the hostPath. dev-api is rolled by the same publish, so without this the first listing
 * after every release would declare every conversation in the cluster finished at once.
 */
export const POD_SETTLE_MS = 120_000;

/**
 * `''` means nothing believable - the caller folds it in as no change at all.
 *
 * A state file caught between the hook's write and its rename, and an `alive: no` from a pod
 * that has only just started, are both doubt rather than news.
 *
 * @param {ActivitySignals} a
 * @param {number} podStartedMs When the agent container started; 0 when it cannot be told.
 * @param {number} now
 * @returns {'none'|'working'|'input'|'idle'|'finished'|''}
 */
export function activityBucket(a, podStartedMs = 0, now = Date.now()) {
  // Neither a hook file nor a transcript: a conversation nobody has ever opened. Which is what
  // leaves a fresh tab with no dot rather than a misleading one.
  if (!a.event && Number(a.wroteAgo) < 0) {
    return 'none';
  }

  // Closed for being idle, with everything in place to resume: see seed/agent/rest-idle.mjs.
  if (a.resting) {
    return 'idle';
  }

  const hookMs = Date.parse(a.at) || 0;

  if (!a.alive) {
    /*
     * A pane that is not there, which is only believable twice over.
     *
     * For the first two minutes after the agent pod changes there is no tmux server at all while
     * every conversation is still on the hostPath waiting to be reattached. And a hook event
     * written before this container started was written by a claude that no longer exists, so
     * its pane being absent says nothing that was not already true - and that holds however long
     * ago the pod came up, which is what stops a conversation last touched a week ago becoming
     * `finished` news the moment the settle window passes.
     */
    if (!podStartedMs || now - podStartedMs < POD_SETTLE_MS || (hookMs && hookMs < podStartedMs)) {
      return '';
    }

    return 'finished';
  }

  const hookAgo = (now - hookMs) / 1000;
  const mainAgo = Number(a.wroteAgo);
  /*
   * The subagents, when the caller can tell them apart from the main transcript; -1 when it
   * cannot, and then `wroteAgo` already covers both as it always did.
   */
  const subAgo = a.subAgo === undefined || a.subAgo === null ? -1 : Number(a.subAgo);

  /*
   * A hook is the MAIN agent talking, so it is weighed against the main transcript alone.
   *
   * It used to be weighed against the newest write of the conversation and its subagents
   * together, and that is how a conversation with eleven subagents in it flickered. Each time
   * the main agent finished a turn - which, with background subagents reporting in, is every
   * time one of them finishes - the Stop landed while a subagent had written a second ago, so
   * `hookAgo <= wroteAgo + 5` held, the hook overruled the lot, and the switch below has no
   * case for Stop: the conversation read `idle` for the five seconds until the margin expired,
   * then `working` again. A dot that changes colour twice a minute says nothing.
   */
  const overruled = SPEAKS_LAST_EVENTS.has(a.event) && hookAgo <= mainAgo + 5;

  /*
   * The main agent asked something and stopped. First, because it is the one state that is
   * about the person rather than about the machine, and it has to survive its own subagents:
   * a question raised while six of them are still running is still a question, and it was
   * being drawn as "working" the moment the hook stopped overruling.
   */
  if (overruled && a.event === 'Notification' && a.notification && a.notification !== 'idle_prompt') {
    return 'input';
  }

  /*
   * A subagent wrote recently: the conversation is working, whatever the main agent's last
   * hook said. Nothing the main agent reports speaks for a subagent, so there is no margin to
   * apply here and nothing that can overrule it.
   */
  if (subAgo >= 0 && subAgo <= WORKING_WINDOW_SECONDS) {
    return 'working';
  }

  if (mainAgo >= 0 && mainAgo <= WORKING_WINDOW_SECONDS && !overruled) {
    return 'working';
  }
  // claude said it exited. The pane may well still be there - the loop that owns it restarts
  // claude in a moment - but nothing is running in it now. Below the transcript window on
  // purpose: a `/clear` fires SessionEnd too, and the SessionStart a second later takes it back.
  if (a.event === 'SessionEnd') {
    return 'finished';
  }
  if (a.event === 'Notification' && a.notification && a.notification !== 'idle_prompt') {
    return 'input';
  }
  switch (a.event) {
  case 'UserPromptSubmit':
  case 'PreToolUse':
  case 'PostToolUse':
  case 'SubagentStop':
    return 'working';
  case 'Notification':
    return a.notification === 'idle_prompt' ? 'idle' : 'input';
  default:
    return 'idle';
  }
}
