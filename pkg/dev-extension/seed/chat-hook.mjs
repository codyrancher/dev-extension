// What claude is doing, written down by claude itself.
//
// The chat view used to read a conversation's state off the terminal: regexes over the last
// forty lines of a TUI, looking for "esc to interrupt" and a bare prompt. That is guesswork
// about a picture, and it guessed wrong in both directions - "working" hours after claude had
// stopped, because a spinner line was still in the scrollback, and "ready" while it was mid-tool.
//
// Claude Code has hooks for exactly these moments, and this is the one script behind all of
// them. It is registered (claude-defaults.mjs) for:
//
//   SessionStart      claude is up, on this transcript
//   UserPromptSubmit  a turn began, and what it began with
//   Stop              the turn is over
//   StopFailure       the turn is over because of an API error, and which (a usage limit, ...)
//   Notification      claude is waiting: an idle prompt, a permission prompt, a question
//   PermissionRequest claude is about to ask for permission, and for which tool call: the chat's
//                     permission card shows the command or the change from this, not a picture
//                     of it cut to a 24-row screen. It decides nothing - it prints nothing.
//   PreCompact        a compaction began (PostCompact: it ended)
//   Elicitation       an MCP server asks the person for input
//   SessionEnd        claude exited, and why
//
// and as the status line (`status`), which is not a hook: it writes only what the session has cost.
//
// Antigravity (`agy`) runs it too (agy-session.sh registers it): SessionStart, PreInvocation,
// PostInvocation and Stop, and as agy's `title` command, which is agy's one way of saying what it is
// doing - waiting for an answer, a review or a permission - since it has no Notification hook.
//
// Each firing rewrites one small file, `<sessions>/<pane>.state.json`, with the latest event,
// and appends a line to `<pane>.events.jsonl` so a sequence can be read back when something
// looks wrong. The pane is MC_SESSION, which shell.sh puts in claude's environment; the hook
// payload itself only knows the transcript's uuid.
//
// Nothing here is authoritative on its own. The chat crosses it with the transcript (which
// carries the turn boundaries too) and with whether the claude process is alive - a hook can
// only record what claude lived to tell it.
import fs from 'node:fs';
import path from 'node:path';

const HOME = process.env.HOME || '/app/.home';
const SESSION = process.env.MC_SESSION || '';
const DIR = path.join(path.dirname(HOME), 'sessions');

let payload = {};

try {
  payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  // A hook with nothing readable on stdin still records that it fired.
}

if (!SESSION) {
  process.exit(0);
}

// Antigravity (`agy`) sends camelCase hook payloads (`hookEventName`, `conversationId`, `transcriptPath`).
const isAgyHook = Boolean(payload.hookEventName || payload.conversationId);

/**
 * Whether this hook was invoked by a nested `claude` subprocess rather than the pane's own top-level
 * `claude` (whose parent PID is `MC_LOOP_PID` from `claude-session.sh`).
 *
 * Every process inside a tmux pane inherits `MC_SESSION`, so a nested `claude -p` probe launched from
 * a tool call or subshell would otherwise overwrite `<SESSION>.id`, `.state.json`, `.cost.json`, and
 * `.events.jsonl`. Walking `/proc/<pid>` catches both nested `claude` -> `claude` ancestry (even on
 * panes started before `MC_LOOP_PID`) and any `claude` whose parent is not `MC_LOOP_PID`.
 */
function isNestedClaudeHook({
  ppid = process.ppid,
  loopPid = Number(process.env.MC_LOOP_PID || 0),
  procDir = process.env.MC_PROC_DIR || '/proc',
} = {}) {
  const claudes = [];
  const seen = new Set();
  let cur = Number(ppid);

  for (let hops = 0; hops < 16 && Number.isInteger(cur) && cur > 1 && !seen.has(cur); hops++) {
    seen.add(cur);
    let comm = '';
    let status = '';

    try {
      comm = fs.readFileSync(path.join(procDir, String(cur), 'comm'), 'utf8').trim();
      status = fs.readFileSync(path.join(procDir, String(cur), 'status'), 'utf8');
    } catch {
      break;
    }
    const parent = Number(/^PPid:\s*(\d+)/m.exec(status)?.[1] || 0);

    if (comm === 'claude') {
      claudes.push({ pid: cur, ppid: parent });
    }
    cur = parent;
  }
  if (claudes.length >= 2) {
    return true;
  }
  if (Number.isInteger(loopPid) && loopPid > 1 && claudes.length === 1 && claudes[0].ppid !== loopPid) {
    return true;
  }

  return false;
}

/** `<pane>.<name>` written whole: renamed into place, so a reader never sees half a file. */
function keep(name, value) {
  const file = path.join(DIR, `${ SESSION }.${ name }`);

  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(`${ file }.${ process.pid }`, `${ JSON.stringify(value) }\n`);
  fs.renameSync(`${ file }.${ process.pid }`, file);
}

/** Which CLI owns this session (`'claude'`, `'agy'`, or `''`), from env, `.launch`, or `.adapter`. */
function sessionCliOf(dir, session, env = process.env) {
  const fromEnv = String(env.MC_SESSION_CLI || '').trim().toLowerCase();

  if (fromEnv === 'claude' || fromEnv === 'agy') {
    return fromEnv;
  }
  if (!session) {
    return '';
  }
  try {
    const first = fs.readFileSync(path.join(dir, `${ session }.launch`), 'utf8').split('\n')[0].trim().toLowerCase();

    if (first === 'claude' || first === 'agy') {
      return first;
    }
  } catch { /* no .launch */ }
  try {
    const adapter = fs.readFileSync(path.join(dir, `${ session }.adapter`), 'utf8').split('\n')[0].trim().toLowerCase();

    if (adapter === 'acp') {
      return 'agy';
    }
    if (adapter === 'stream-json') {
      return 'claude';
    }
  } catch { /* no .adapter */ }

  return '';
}

const ownerCli = sessionCliOf(DIR, SESSION);
const hookCli = process.argv[2] === 'status' ? 'claude' : (process.argv[2] === 'title' || isAgyHook ? 'agy' : 'claude');

if (ownerCli && ownerCli !== hookCli) {
  if (isAgyHook && process.argv[2] !== 'title') {
    process.stdout.write('{}\n');
  }
  process.exit(0);
}

if (process.argv[2] !== 'title' && !isAgyHook && isNestedClaudeHook()) {
  process.exit(0);
}

/*
 * The status line (claude-defaults.mjs), which claude runs after each reply with what the session
 * has cost so far.
 *
 * The transcript carries the cost too, as a `cost-state` line, but the CLI writes one only when it
 * flushes the session - on an exit or a resume, not as it goes. So a conversation that had run
 * since it started showed no cost at all, and the rest showed what they cost when they last
 * restarted. The status line is where claude hands over its running total as it changes.
 *
 * A file of its own, `<pane>.cost.json`, rather than a field in the state file: claude runs this at
 * the end of a turn just as it runs the Stop hook, and two writers each reading the state file and
 * renaming over it could put back the event before the Stop, which is the firing dev-api counts a
 * turn by. Nothing reads this file as an event, so losing a race here costs one reply's figure.
 *
 * It prints nothing, because whatever it printed would be drawn under the prompt in the terminal.
 */
if (process.argv[2] === 'status') {
  const usd = Number(payload?.cost?.total_cost_usd);

  if (Number.isFinite(usd) && usd >= 0) {
    try {
      keep('cost.json', { usd, sessionId: String(payload.session_id || ''), at: new Date().toISOString() });
    } catch { /* the transcript's own cost-state is the fallback */ }
  }
  process.exit(0);
}

/*
 * agy's `title` command (agy-session.sh puts it in agy's settings.json), which agy runs on every change
 * of its state, at most every 300 ms, with its status-line payload on stdin. Its stdout becomes the
 * terminal's title, which tmux keeps out of the pane, so it prints nothing.
 *
 * It is the only place agy says it is waiting on the person: `agent_state` (reviewing, authenticating,
 * error, ...) and `tool_confirmation_pending`, besides its queued input, its background tasks and
 * subagents, and what the session has cost by its own reckoning, subagents included. Kept in
 * `<pane>.agy.json` (agy-state.mjs, agyStatusOf: only what is read, never the account's email) for the
 * chat, and, when agy starts waiting, as `AgyWaiting` in the state file, which is how the conversation
 * listing learns that a conversation wants its person (agent-activity.mjs reads `input` from it).
 */
if (process.argv[2] === 'title') {
  const lib = await import('./agy-state.mjs').catch(() => null);

  if (lib && SESSION) {
    try {
      const status = lib.agyStatusOf(payload);
      const file = path.join(DIR, `${ SESSION }.agy.json`);
      let before = null;

      try {
        before = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch { /* the first one */ }
      // A question has no state of its own in the payload; it is the transcript's last call, unanswered.
      const transcript = String(status.transcript || '').replace(/\/transcript\.jsonl$/, '/transcript_full.jsonl');
      const asking = !!lib.agyPendingQuestion(agyTailSteps(fs.existsSync(transcript) ? transcript : status.transcript));
      const waiting = lib.agyWaitingOf(status, asking);

      status.waiting = waiting?.kind || '';
      // When agy stops, why: a quota or capacity error is written to its database and nowhere else.
      if ((status.state === 'idle' || status.state === 'error') && status.conversation) {
        status.error = await agyDbError(path.join(HOME, '.gemini', 'antigravity-cli', 'conversations', `${ status.conversation }.db`));
      }
      keep('agy.json', status);
      if (status.cost && status.conversation) {
        keep('cost.json', {
          usd: status.cost.usd, sessionId: status.conversation, estimated: status.cost.estimated, source: 'agy', at: status.at,
        });
      }
      /*
       * Into waiting, and out of it, as an event of agy's own: `AgyWaiting`, which the listing reads as
       * `input` (agent-activity.mjs). Not claude's Notification: a page from before agy's dialogs reads
       * any Notification as "the CLI is waiting" and draws the pane's numbered list as claude's
       * dialog, answered with a digit and Enter - which in agy's question picks the highlighted
       * option. Out of waiting, the event is put back to one that says agy is at work or idle, but
       * only while the state file still holds this command's own: a hook that has written since is newer.
       */
      const state = path.join(DIR, `${ SESSION }.state.json`);
      let wrote = null;

      if (waiting && waiting.kind !== before?.waiting) {
        wrote = {
          event: 'AgyWaiting', at: status.at, sessionId: status.conversation, transcript: fs.existsSync(transcript) ? transcript : status.transcript, cwd: String(payload.cwd || ''), pid: process.ppid, notification: waiting.notification, agyWaiting: waiting.kind, message: waiting.message, cli: 'agy',
        };
      } else if (!waiting && before?.waiting) {
        let held = null;

        try {
          held = JSON.parse(fs.readFileSync(state, 'utf8'));
        } catch { /* nothing to take back */ }
        if (held?.event === 'AgyWaiting') {
          wrote = {
            // Not a Stop, which dev-api counts as a turn ending and agy's own hook sends when one does.
            event: status.state === 'idle' || status.state === 'error' ? 'AgyIdle' : 'PreInvocation', at: status.at, sessionId: status.conversation, transcript: held.transcript || '', cwd: held.cwd || '', pid: process.ppid, cli: 'agy', agyWaitEnded: held.agyWaiting || '',
          };
        }
      }
      if (wrote) {
        keep('state.json', wrote);
        fs.appendFileSync(path.join(DIR, `${ SESSION }.events.jsonl`), `${ JSON.stringify(wrote) }\n`);
        // Startup token checks emit AgyWaiting(auth) for ~300 ms; skip the immediate ring so agents-api's tick promotes only a sign-in stuck past AGY_AUTH_SETTLE_MS.
        if (!(wrote.event === 'AgyWaiting' && wrote.agyWaiting === 'auth')) {
          await fetch(`${ process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080' }/conversations/ring?id=${ encodeURIComponent(SESSION) }`, { method: 'POST', signal: AbortSignal.timeout(1000) }).catch(() => {});
        }
      }
    } catch { /* a status that cannot be kept costs the chat one change, and never agy anything */ }
  }
  process.exit(0);
}

/**
 * The error a conversation stopped on, from agy's own database, or ''.
 *
 * agy writes a step to `conversations/<id>.db` for every error, and to its transcript for almost none:
 * 23 of 26 ERROR_MESSAGE steps (a 429 "Individual quota reached ... Resets in 77h25m8s" above all) were
 * in the database alone, so a conversation that stopped on its quota read as idle with no reason. Read
 * only, and only an error after the last prompt and the last reply: one the model got past is history.
 * The message is the readable run of the step's error blob; its protobuf is not decoded.
 */
async function agyDbError(file) {
  if (!fs.existsSync(file)) {
    return '';
  }
  let db;

  try {
    const { DatabaseSync } = await import('node:sqlite');

    db = new DatabaseSync(file, { readOnly: true });
    // step_type 14 USER_INPUT, 15 PLANNER_RESPONSE, 17 ERROR_MESSAGE (agy-catalog.md, AGY-F10).
    const row = db.prepare('SELECT error_details, step_payload FROM steps WHERE step_type = 17 AND idx > COALESCE((SELECT MAX(idx) FROM steps WHERE step_type IN (14, 15)), -1) ORDER BY idx DESC LIMIT 1').get();

    if (!row) {
      return '';
    }
    const runs = Buffer.from(row.error_details || row.step_payload || []).toString('latin1').split(/[^\x20-\x7e]+/).filter((r) => r.length > 12);

    // The status's own run first ("RESOURCE_EXHAUSTED (code 429): ..."), from where it starts: a run can
    // begin with the byte of the field's length.
    const KNOWN = /RESOURCE_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED|UNAVAILABLE|UNAUTHENTICATED|Individual quota|exhausted your quota/;
    const run = runs.find((r) => KNOWN.test(r)) || runs.sort((a, b) => b.length - a.length)[0] || '';
    const at = run.search(KNOWN);

    return (at > 0 ? run.slice(at) : run.replace(/^[^A-Z](?=[A-Z])/, '')).trim().slice(0, 300);
  } catch {
    return '';
  } finally {
    try {
      db?.close();
    } catch { /* closed */ }
  }
}

/** The last steps of an agy transcript, parsed: enough to see whether its last call is still unanswered. */
function agyTailSteps(file) {
  let fd;

  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const from = Math.max(0, size - 256 * 1024);
    const buffer = Buffer.alloc(size - from);

    fs.readSync(fd, buffer, 0, buffer.length, from);

    return buffer.toString('utf8').split('\n').slice(from ? 1 : 0).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

const rawEvent = payload.hook_event_name || payload.hookEventName || process.argv[2] || 'unknown';

/*
 * A terminal chat that skips permissions sends a removal Claude Code could not read back to claude, as a structured one
 * does (removal-asks.mjs), before anything is said to be waiting. Its hook is not told the reason, so this goes by what it
 * is told: a rule of the person's that asks comes without `permission_suggestions`, a safety check with none in it, and
 * only a removal with something to expand, a cd, a script or a here-document in it can have been unread. Only a pane's
 * own claude has MC_LOOP_PID: a structured chat's hooks fire too, and its adapter answers.
 */
if (rawEvent === 'PermissionRequest' && process.env.MC_LOOP_PID && payload.permission_mode === 'bypassPermissions' && payload.tool_name === 'Bash'
  && Array.isArray(payload.permission_suggestions) && !payload.permission_suggestions.length) {
  const command = String(payload.tool_input?.command || '');

  if (/(?<![\w-])rm(?:dir)?\s/.test(command) && /[$`]|<<|\b(?:cd|pushd|popd)\b|\s-\w*c\s/.test(command)) {
    try {
      const { sendBack, sentBackWords } = await import('./removal-asks.mjs').catch(() => import('./agent/removal-asks.mjs'));
      let kept = null;

      try {
        kept = JSON.parse(fs.readFileSync(path.join(DIR, `${ SESSION }.sent-back.json`), 'utf8'));
      } catch { /* none yet */ }
      const sent = sendBack(kept, { turn: String(payload.prompt_id || ''), agent: String(payload.agent_id || ''), command });

      if (sent) {
        keep('sent-back.json', sent);
        fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: rawEvent, decision: { behavior: 'deny', message: sentBackWords() } } }));
        process.exit(0);
      }
    } catch { /* the person is asked, as before */ }
  }
}

/*
 * agy's PreInvocation is not a prompt. It fires before every model call of a turn - a dozen in a turn
 * of a dozen steps - and was recorded as UserPromptSubmit every time: the turn's clock restarted at each
 * call, dev-api was rung for each, a message waiting in agy's queue was taken as delivered, and the
 * staged context went out with whichever call came first. A turn is one execution of agy's loop, and
 * `initialNumSteps` (the steps there were when it began) is the same for every call in it, so a call
 * starts a turn when that number changes. A turn agy began on its own - a timer, a task finishing, a
 * subagent reporting - repeats the last prompt (`lastUserInput`), and is a turn but not a prompt.
 */
let mappedEvent = rawEvent;
let agyTurn = null;

if (isAgyHook && rawEvent === 'PreInvocation' && SESSION) {
  const turnFile = path.join(DIR, `${ SESSION }.agy-turn.json`);
  let last = null;

  try {
    last = JSON.parse(fs.readFileSync(turnFile, 'utf8'));
  } catch { /* the conversation's first */ }
  const key = `${ payload.conversationId || '' }:${ payload.initialNumSteps ?? '' }`;
  const prompt = String(payload.lastUserInput ?? '');

  if (last?.key === key) {
    mappedEvent = 'PreInvocation';
  } else {
    mappedEvent = !last || last.conversation !== payload.conversationId || last.prompt !== prompt ? 'UserPromptSubmit' : 'TurnStart';
    agyTurn = { key, conversation: payload.conversationId || '', prompt };
  }
} else if (rawEvent === 'PreInvocation') {
  mappedEvent = 'UserPromptSubmit';
}

// Closed for being idle (rest-idle.mjs). Nothing ended as far as anyone reading is concerned, so
// the last thing it really did stays the last thing on record, and nobody is told it stopped.
if (mappedEvent === 'SessionEnd' && fs.existsSync(path.join(DIR, `${ SESSION }.resting`))) {
  process.exit(0);
}

const event = {
  event:      mappedEvent,
  at:         new Date().toISOString(),
  sessionId:  payload.session_id || payload.conversationId || '',
  transcript: payload.transcript_path || payload.transcriptPath || '',
  cwd:        payload.cwd || '',
  pid:        process.ppid,
};

// Antigravity runs subagents inside the same pane (inheriting MC_SESSION) and fires hooks for
// them too, with the subagent's own conversationId. Only top-level interactive conversations
// take a `presence/<id>.lock`; subagents never do. Ignoring hooks whose conversation has no
// presence lock (when the presence directory exists) keeps a subagent's SessionStart, Stop, and
// cost from overwriting the pane's `<session>.id`, state, or cost files.
if (isAgyHook && event.sessionId) {
  const presenceDir = path.join(HOME, '.gemini', 'antigravity-cli', 'presence');

  if (fs.existsSync(presenceDir) && !fs.existsSync(path.join(presenceDir, `${ event.sessionId }.lock`))) {
    try {
      fs.writeSync(1, '{}');
    } catch { /* best-effort */ }
    process.exit(0);
  }
}

// The parts of each payload the chat reads. Kept short on purpose: the transcript has the
// content, this has the moment.
const promptText = payload.prompt !== undefined ? payload.prompt : payload.lastUserInput;

if (promptText !== undefined) {
  event.prompt = String(promptText).slice(0, 2000);
}
if (payload.notification_type) {
  event.notification = payload.notification_type;
  event.message = String(payload.message || '').slice(0, 500);
}
// A subagent's own hook call (a worker's permission prompt among them) names it: see agentId below.
if (!isAgyHook && payload.agent_id) {
  event.agentId = String(payload.agent_id);
}
if (payload.reason) {
  event.reason = payload.reason;
}
if (payload.stop_hook_active !== undefined) {
  event.stopHookActive = !!payload.stop_hook_active;
}

/*
 * The tool call a permission is about, bounded: a heredoc command or an Edit's two strings can run
 * to megabytes, and this file is read on every chat read. Kept on the Notification that follows,
 * which is the CLI saying the prompt is up, so the card has both the moment and the call.
 */
const PERMISSION_FIELD_MAX = 8000;

function boundedInput(input) {
  const out = {};

  for (const [k, v] of Object.entries(input && typeof input === 'object' ? input : {}).slice(0, 20)) {
    if (typeof v === 'string') {
      out[k] = v.slice(0, PERMISSION_FIELD_MAX);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else if (Array.isArray(v)) {
      // MultiEdit's edits: each pair bounded as a string field is.
      out[k] = v.slice(0, 20).map((one) => (one && typeof one === 'object' ? boundedInput(one) : one));
    }
  }

  return out;
}

if (!isAgyHook && mappedEvent === 'PermissionRequest' && payload.tool_name) {
  const fullCmdLen = payload.tool_name === 'Bash' && typeof payload.tool_input?.command === 'string' ? payload.tool_input.command.length : 0;

  event.permission = {
    tool:      String(payload.tool_name),
    input:     boundedInput(payload.tool_input),
    ...(fullCmdLen > PERMISSION_FIELD_MAX ? { truncatedChars: fullCmdLen - PERMISSION_FIELD_MAX } : {}),
    toolUseId: String(payload.tool_use_id || ''),
    agent:     String(payload.agent_type || payload.agent_id || ''),
    // Which subagent is asking, by the id its transcript is named for: the chat's subagent rows say
    // "Needs you" on that one (subagents.mjs).
    agentId:   String(payload.agent_id || ''),
  };
}
if (!isAgyHook && mappedEvent === 'StopFailure') {
  event.error = String(payload.error || '');
  event.message = String(payload.last_assistant_message || payload.error_details || '').slice(0, 500);
}
if (!isAgyHook && mappedEvent === 'PreCompact') {
  event.trigger = String(payload.trigger || '');
}
if (!isAgyHook && mappedEvent === 'Elicitation') {
  event.message = String(payload.message || '').slice(0, 500);
  event.server = String(payload.mcp_server_name || '');
}
/*
 * Why agy stopped, which claude's `reason` does not carry: NO_TOOL_CALL is a turn ending as turns do,
 * USER_CANCELED an Esc, ERROR the turn failing - a quota, an outage - with what failed in `error`, and
 * `fullyIdle: false` is a turn over while background work still runs, which agy takes up when it ends.
 * Dropped, a conversation stopped on a quota read "Ready", and an Esc read as a turn finished.
 */
if (isAgyHook && rawEvent === 'Stop') {
  event.reason = String(payload.terminationReason || '');
  event.terminationReason = event.reason;
  if (payload.error) {
    event.error = String(payload.error).slice(0, 500);
    event.message = event.error;
  }
  if (payload.fullyIdle !== undefined) {
    event.fullyIdle = !!payload.fullyIdle;
  }
  if (payload.continuationActive !== undefined) {
    event.continuationActive = !!payload.continuationActive;
  }
}
if (isAgyHook) {
  event.cli = 'agy';
}

/*
 * Context staged for this conversation's next prompt (agent.ts, stageSessionContext), handed to
 * claude quietly.
 *
 * A discussion opened from a comment or some lines knows what it is about before anyone types,
 * and saying all of that as the conversation's first message filled the chat with a paragraph
 * of routes and line numbers the person never wrote. As hook context claude reads it with the
 * prompt, and the transcript keeps it as an attachment the chat does not draw. Taken once - moved
 * aside rather than deleted, so what a conversation was told can still be read - so it goes with
 * the first prompt and with nothing after.
 */
let context = '';

if (event.event === 'UserPromptSubmit' && SESSION) {
  const staged = path.join(DIR, `${ SESSION }.context.md`);

  try {
    context = fs.readFileSync(staged, 'utf8');
    fs.renameSync(staged, path.join(DIR, `${ SESSION }.context.sent.md`));
  } catch {
    context = '';
  }
  if (context.trim()) {
    event.context = context.length;
  }
}

try {
  fs.mkdirSync(DIR, { recursive: true });
  const state = path.join(DIR, `${ SESSION }.state.json`);

  // Which transcript this pane is on, from the one place that knows for certain. The pane's
  // loop (claude-session.sh) learns it by watching for a new transcript file, which misses
  // when two appear or none does, and a pane without the file resumes by `--continue`'s guess.
  // Every SessionStart - a start, a resume, a /clear - names the current one.
  if (event.event === 'SessionStart' && event.sessionId) {
    // Structured adapters (`acp` / `stream-json`) own `<SESSION>.id` directly via protocol events;
    // only legacy tmux sessions (no `.adapter` file) record `.id` from hooks.
    const structured = fs.existsSync(path.join(DIR, `${ SESSION }.adapter`));

    if (!structured) {
      try {
        fs.writeFileSync(path.join(DIR, `${ SESSION }.id`), `${ event.sessionId }\n`);
      } catch { /* the loop's own watcher is the fallback */ }
    }
  }
  // For Antigravity (`agy`) hooks, estimate the session's USD cost from the transcript's token counts
  // on PostInvocation / Stop and write the same `<pane>.cost.json` file Claude's status line writes.
  // Keep the figure monotonically non-decreasing for the same sessionId so a partial read or
  // transcript compaction/trim can never reset the session's cost backwards.
  if (isAgyHook && (rawEvent === 'PostInvocation' || rawEvent === 'Stop') && event.sessionId && event.transcript) {
    // agents-api's own estimate, from the module beside this one in /seed; null for a transcript with no tokens in it.
    const { costIn } = await import('./agent-conversations.mjs').catch(() => ({}));
    let estimated = null;

    try {
      estimated = costIn?.(fs.readFileSync(event.transcript, 'utf8')) ?? null;
    } catch { /* not written yet */ }
    if (estimated !== null) {
      try {
        const costFile = path.join(DIR, `${ SESSION }.cost.json`);
        let prevUsd = 0;

        try {
          const prev = JSON.parse(fs.readFileSync(costFile, 'utf8') || 'null');

          if (prev?.sessionId === event.sessionId && Number.isFinite(Number(prev.usd))) {
            prevUsd = Number(prev.usd);
            // agy's own figure (the `title` command above), which counts subagents and its own
            // prices, is not overwritten by this estimate from the main transcript's tokens.
            if (prev.source === 'agy') {
              throw new Error('agy has said');
            }
          }
        } catch (e) {
          if (e?.message === 'agy has said') {
            throw e;
          }
        }
        const usd = Math.max(prevUsd, estimated);

        keep('cost.json', { usd, sessionId: event.sessionId, estimated: true, at: new Date().toISOString() });
      } catch { /* the transcript reader is the fallback */ }
    }
  }
  if (agyTurn) {
    keep('agy-turn.json', agyTurn);
  }
  // The permission a prompt is about, carried onto the Notification that says it is up: the
  // state file holds one event, and that Notification would otherwise put the tool call out of it.
  if (event.event === 'Notification' && event.notification === 'permission_prompt' && !isAgyHook) {
    try {
      const was = JSON.parse(fs.readFileSync(state, 'utf8') || '{}');

      if (was.event === 'PermissionRequest' && was.permission && Date.parse(event.at) - Date.parse(was.at) < 120_000) {
        event.permission = was.permission;
      }
    } catch { /* no previous event, or a partial one */ }
  }
  /*
   * The prompt last. The listing reads a state file's first 800 bytes (sessions.sh) and keeps the
   * members whole in them (agent-conversations.mjs, hookOfHead), and a prompt runs to 2000
   * characters: written before agy's `reason` and `fullyIdle`, it took them with it, and a Stop agy
   * would come back from by itself read as a turn ending.
   */
  if (event.prompt !== undefined) {
    const { prompt } = event;

    delete event.prompt;
    event.prompt = prompt;
  }
  keep('state.json', event);
  const log = path.join(DIR, `${ SESSION }.events.jsonl`);

  fs.appendFileSync(log, `${ JSON.stringify(event) }\n`);
  // Bounded: the last thousand lines are more than a debugging session needs.
  try {
    const stat = fs.statSync(log);

    if (stat.size > 512 * 1024) {
      const lines = fs.readFileSync(log, 'utf8').split('\n');

      fs.writeFileSync(log, `${ lines.slice(-500).join('\n') }\n`);
    }
  } catch { /* the trim is best-effort */ }
} catch {
  // A hook must never fail the turn it is observing.
}

/**
 * Tell the watcher to look now, on the event that starts a turn and the three that settle one.
 *
 * The state file above is the record; this is the doorbell. dev-api follows these conversations
 * through agents-api's change stream (server.mjs, the conversation listing), which reaches it a few
 * seconds after agents-api next lists them; the doorbell has dev-api ask for a list read after this
 * file was written. A Stop is what this was first for: a card the person put aside until its agent
 * stopped, which should come back when it stopped. UserPromptSubmit is the other edge, and the page
 * now draws every agent's dot from dev-api's document rather than working it out itself: a turn
 * shorter than agents-api's two-second tick was never `working` there, so without this the dot
 * did not move for it at all, and a longer one moved only when the tick came round.
 *
 * `/conversations/ring`, which starts that read and answers at once, not `/conversations/refresh`,
 * which answers after it: claude waits for this hook on UserPromptSubmit before the turn begins,
 * and the read takes about two seconds, so waiting for it held every prompt for the whole second.
 *
 * It carries no state. agents-api re-reads everything itself, and it must - the two facts that
 * decide a conversation's state are tmux liveness and the transcript's mtime, and a hook can see
 * neither. So this says "look", never "here is what happened", and there is nothing to trust.
 *
 * It does say where to look: the conversation it fired for, `?id=`. dev-api then asks agents-api
 * for that one conversation's facts, a run of a few milliseconds, rather than for a read of every
 * state file in the pod, which takes about two seconds and had to wait out the one already going
 * (2.7 s from UserPromptSubmit and 4.9 s from Stop to the document, measured). A dev-api older than
 * the parameter ignores it and reads the whole list, as before.
 *
 * Addressed by service DNS rather than by an environment variable, because `CLAUDE_HARNESS_API` is
 * set for a workspace's tool commands and is empty in this pod - and adding it to the agent
 * Deployment would reach no cluster that already has one, since that body is only ever created,
 * never patched.
 *
 * Bounded and swallowed, because of the rule above: one second, no retry, every failure ignored. A
 * dev-api that is rolling - which happens on every release - must not add a second to somebody's
 * turn, and the stream and the minute's read are what make losing this harmless. That matters
 * most on UserPromptSubmit, which claude waits on before the turn starts.
 */
// The staged context, as the hook's answer. Written synchronously: stdout is a pipe, and the
// process.exit below would cut an asynchronous write short.
/*
 * agy does not read claude's `hookSpecificOutput`: it takes steps to inject (its hooks.md, "PreInvocation
 * Contract"), and a system message is the one its model reads without it being the person's words. In
 * claude's shape the context was marked sent and never arrived (p-issue-18062: 0 matches in its
 * transcript, and the agent spent sixty steps finding what it had been told and asked about the rest).
 */
if (context.trim() && isAgyHook) {
  try {
    fs.writeSync(1, JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] }));
  } catch { /* a hook must never fail the turn it is observing */ }
} else if (context.trim()) {
  try {
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }));
  } catch { /* a hook must never fail the turn it is observing */ }
} else if (isAgyHook) {
  // Antigravity expects every hook command to output a JSON object on stdout.
  try {
    fs.writeSync(1, '{}');
  } catch { /* best-effort */ }
}

// Not PermissionRequest: claude waits for that hook before it draws the prompt, and the
// Notification right after it rings for the same moment.
const NOTIFY = new Set(['UserPromptSubmit', 'TurnStart', 'Stop', 'StopFailure', 'Notification', 'SessionEnd']);

if (NOTIFY.has(event.event)) {
  const api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080';

  try {
    await fetch(`${ api }/conversations/ring?id=${ encodeURIComponent(SESSION) }`, { method: 'POST', signal: AbortSignal.timeout(1000) });
  } catch { /* the sweep will find it */ }
}

process.exit(0);
