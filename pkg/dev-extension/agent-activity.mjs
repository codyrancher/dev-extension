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
// four copies of these rules and they drifted (DD-2 in agents/docs/data-model/proposed-model.md).
// The browser ran one until step A3, and takes each state from dev-api's document now.

/**
 * @typedef {{ alive: boolean, resting?: boolean, event: string, notification: string, agyWaiting?: string, at: string,
 *   wroteAgo: number, mainAgo?: number, subAgo?: number, subOpenAgo?: number, fullyIdle?: boolean, reason?: string }} ActivitySignals
 */

const WORKING_WINDOW_SECONDS = 90;

/**
 * Ten minutes: how long a turn that is still open may be quiet and still be read as working.
 *
 * The longest one tool call of claude's runs (its Bash tool's limit), and twice the longest agy
 * has taken to come back to background work it stopped for (283 s, the longest of 108). Measured
 * on two weeks of subagent transcripts: 1,015 quiet spells over ninety seconds inside an open
 * turn, each a flicker to idle and back, and 7 of 56,370 longer than this. A turn left open by a
 * subagent that was killed reads working for this long at most.
 */
const OPEN_TURN_SECONDS = 600;

/** The hooks that speak last, so a recent one outranks a transcript that is still settling. */
const SPEAKS_LAST_EVENTS = new Set(['Stop', 'StopFailure', 'SessionEnd', 'Notification', 'PermissionRequest', 'Elicitation', 'AgyWaiting']);

/**
 * The Notification types that mean claude is waiting for the person.
 *
 * Every type but `idle_prompt` used to count, and the CLI has grown types that are news rather
 * than asks: "Usage limit reset — Claude is continuing your task" (`quota_auto_resume_fired`),
 * "Claude Code login successful" (`auth_success`), `agent_completed`, `push_notification`. Each
 * read as "Claude is waiting for you" exactly while it was working. `idle_prompt` is the caller's
 * to weigh: it is an ask only inside an open turn.
 */
const HOOK_ASK_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'worker_permission_prompt', 'agent_needs_input']);

/**
 * Whether a hook firing is claude asking the person for something: a Notification of one of the
 * types above, a PermissionRequest (chat-hook.mjs records the tool it is about), or an MCP server's
 * Elicitation, or agy waiting on its person (`AgyWaiting`, which its `title` hook writes as an event
 * of its own so that a page from before agy's dialogs does not draw it as one of claude's).
 *
 * @param {{ event?: string, notification?: string }|null} hook
 * @returns {boolean}
 */
export function hookAsks(hook) {
  return !!hook && (hook.event === 'PermissionRequest' || hook.event === 'Elicitation' || hook.event === 'AgyWaiting' || (hook.event === 'Notification' && HOOK_ASK_TYPES.has(String(hook.notification || ''))));
}

/**
 * Two minutes: how long after the agent pod changes its panes are legitimately absent.
 *
 * Measured: tmux is empty for the first minute after the pod restarts while every conversation is
 * still on the hostPath. dev-api is rolled by the same publish, so without this the first listing
 * after every release would declare every conversation in the cluster finished at once.
 */
export const POD_SETTLE_MS = 120_000;

/**
 * Five seconds: how long an agy `authenticating` wait must last before it counts as `input`.
 *
 * Every agy pane emits `agent_state: "authenticating"` for ~300 ms on startup while loading its saved
 * OAuth token, then returns to `idle`. Holding `auth` waits in doubt for this window suppresses the
 * startup flicker while still surfacing a genuinely expired sign-in within seconds.
 */
export const AGY_AUTH_SETTLE_MS = 5_000;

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

  // agy startup auth pulse: hold in doubt until AGY_AUTH_SETTLE_MS elapses so a ~300 ms token load never flickers to input.
  if (a.event === 'AgyWaiting' && a.agyWaiting === 'auth' && (!hookMs || now - hookMs < AGY_AUTH_SETTLE_MS)) {
    return '';
  }

  const hookAgo = (now - hookMs) / 1000;
  /*
   * The main transcript alone, where the caller reports it apart (sessions.sh's 8th column); `wroteAgo`
   * counts the subagents in. Weighed against `wroteAgo`, a question the main agent asked stopped
   * overruling the moment one of its subagents wrote, and the conversation read `working` while it
   * waited on the person (agent-3, 2026-12-01, an AskUserQuestion with a subagent running).
   */
  const mainAgo = a.mainAgo === undefined || a.mainAgo === null ? Number(a.wroteAgo) : Number(a.mainAgo);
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
  // News (a Notification that is not an ask or an idle prompt) says nothing about the turn.
  const speaks = SPEAKS_LAST_EVENTS.has(a.event) && (a.event !== 'Notification' || hookAsks(a) || a.notification === 'idle_prompt');
  const overruled = speaks && hookAgo <= mainAgo + 5;

  /*
   * The main agent asked something and stopped. First, because it is the one state that is
   * about the person rather than about the machine, and it has to survive its own subagents:
   * a question raised while six of them are still running is still a question, and it was
   * being drawn as "working" the moment the hook stopped overruling.
   */
  if (overruled && hookAsks(a)) {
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

  /*
   * A subagent in the middle of its turn - a tool call open, or the model's answer awaited - whose
   * transcript has been quiet longer than the window: a test run, a build, a long thought. Once the
   * main agent has stopped and is waiting on it, this is all that says the conversation is busy,
   * and the window alone read it idle and then working again at the subagent's next write.
   * Not across a restart of claude: a subagent quiet since before the last SessionStart or
   * SessionEnd belonged to the claude before it, and is not coming back.
   */
  const subOpenAgo = a.subOpenAgo === undefined || a.subOpenAgo === null ? -1 : Number(a.subOpenAgo);
  const restarted = (a.event === 'SessionStart' || a.event === 'SessionEnd') && hookMs > now - ((subOpenAgo - 1) * 1000);

  if (subOpenAgo >= 0 && subOpenAgo <= OPEN_TURN_SECONDS && !restarted) {
    return 'working';
  }

  /*
   * agy stopped with its background work still running (`fullyIdle: false`), which it takes up by
   * itself when that work ends: 106 of 108 such Stops were followed by agy's own TurnStart, the
   * longest after 283 s. Read as a turn ending, each was a flicker to idle and back, and a stop
   * counted that the person never saw. Not after an error or an Esc, which agy does not take up.
   */
  if (a.event === 'Stop' && a.fullyIdle === false && !/^(ERROR|USER_CANCELED)$/.test(String(a.reason || '')) && hookMs && hookAgo <= OPEN_TURN_SECONDS) {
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
  if (hookAsks(a)) {
    return 'input';
  }
  switch (a.event) {
  case 'UserPromptSubmit':
  case 'PreCompact':
  case 'PreToolUse':
  case 'PostToolUse':
  case 'SubagentStop':
  // agy's (seed/chat-hook.mjs): a turn agy began itself (a timer, a task, a subagent's report), and the
  // model calls inside a turn. Without them a busy agy conversation read idle once its transcript was
  // quiet for ninety seconds - a long command, a long thought.
  case 'TurnStart':
  case 'PreInvocation':
  case 'PostInvocation':
    return 'working';
  // agy waiting on its person: a plan to review, a permission, a sign-in (chat-hook.mjs `title`). Its own
  // event rather than a Notification, which a page from before agy's dialogs would draw as claude's.
  case 'AgyWaiting':
    return 'input';
  case 'Notification':
    // An idle prompt, or news (a usage limit reset, a login): neither is the person being asked.
    return 'idle';
  default:
    return 'idle';
  }
}
