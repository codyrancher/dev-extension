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
//   Notification      claude is waiting: an idle prompt, a permission prompt, a question
//   SessionEnd        claude exited, and why
//
// and as the status line (`status`), which is not a hook: it writes only what the session has cost.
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
      const file = path.join(DIR, `${ SESSION }.cost.json`);
      const tmp = `${ file }.${ process.pid }`;

      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(tmp, `${ JSON.stringify({ usd, sessionId: String(payload.session_id || ''), at: new Date().toISOString() }) }\n`);
      fs.renameSync(tmp, file);
    } catch { /* the transcript's own cost-state is the fallback */ }
  }
  process.exit(0);
}

const AGY_MODEL_RATES = [
  [/claude.*opus/i, { input: 5, cacheRead: 0.5, output: 25 }],
  [/claude.*sonnet/i, { input: 3, cacheRead: 0.3, output: 15 }],
  [/claude.*haiku/i, { input: 0.8, cacheRead: 0.08, output: 4 }],
  [/gemini.*flash/i, { input: 0.3, cacheRead: 0.03, output: 2.5 }],
  [/gpt-oss/i, { input: 0.5, cacheRead: 0.05, output: 2 }],
];
const AGY_DEFAULT_RATE = { input: 1.25, cacheRead: 0.125, output: 10 };

function estimateAgyTranscriptCost(transcriptFile) {
  if (!transcriptFile) {
    return null;
  }
  let text = '';

  try {
    text = fs.readFileSync(transcriptFile, 'utf8');
  } catch {
    return null;
  }
  let total = 0;
  let steps = 0;

  for (const line of text.split('\n')) {
    if (!line.includes('"type":"PLANNER_RESPONSE"') || (!line.includes('"input_tokens"') && !line.includes('"output_tokens"'))) {
      continue;
    }
    try {
      const entry = JSON.parse(line);

      if (entry?.type !== 'PLANNER_RESPONSE') {
        continue;
      }
      const input = Math.max(0, Number(entry.input_tokens) || 0);
      const cacheRead = Math.max(0, Number(entry.cache_read_tokens) || 0);
      const output = Math.max(0, Number(entry.output_tokens) || 0);

      if (!input && !cacheRead && !output) {
        continue;
      }
      const model = String(entry.model || '');
      const rate = AGY_MODEL_RATES.find(([re]) => re.test(model))?.[1] || AGY_DEFAULT_RATE;

      total += (input * rate.input + cacheRead * rate.cacheRead + output * rate.output) / 1_000_000;
      steps++;
    } catch { /* skip partial line */ }
  }

  return steps > 0 ? Math.round(total * 10000) / 10000 : null;
}

// Antigravity (`agy`) sends camelCase hook payloads (`hookEventName`, `conversationId`, `transcriptPath`).
const isAgyHook = Boolean(payload.hookEventName || payload.conversationId);
const rawEvent = payload.hook_event_name || payload.hookEventName || process.argv[2] || 'unknown';
const mappedEvent = rawEvent === 'PreInvocation' ? 'UserPromptSubmit' : rawEvent;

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
if (payload.reason) {
  event.reason = payload.reason;
}
if (payload.stop_hook_active !== undefined) {
  event.stopHookActive = !!payload.stop_hook_active;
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
    try {
      fs.writeFileSync(path.join(DIR, `${ SESSION }.id`), `${ event.sessionId }\n`);
    } catch { /* the loop's own watcher is the fallback */ }
  }
  // For Antigravity (`agy`) hooks, estimate the session's USD cost from the transcript's token counts
  // on PostInvocation / Stop and write the same `<pane>.cost.json` file Claude's status line writes.
  // Keep the figure monotonically non-decreasing for the same sessionId so a partial read or
  // transcript compaction/trim can never reset the session's cost backwards.
  if (isAgyHook && (rawEvent === 'PostInvocation' || rawEvent === 'Stop') && event.sessionId && event.transcript) {
    const estimated = estimateAgyTranscriptCost(event.transcript);

    if (Number.isFinite(estimated) && estimated >= 0) {
      try {
        const costFile = path.join(DIR, `${ SESSION }.cost.json`);
        let prevUsd = 0;

        try {
          const prev = JSON.parse(fs.readFileSync(costFile, 'utf8') || 'null');

          if (prev?.sessionId === event.sessionId && Number.isFinite(Number(prev.usd))) {
            prevUsd = Number(prev.usd);
          }
        } catch { /* no previous cost file */ }
        const usd = Math.max(prevUsd, estimated);
        const costTmp = `${ costFile }.${ process.pid }`;

        fs.writeFileSync(costTmp, `${ JSON.stringify({ usd, sessionId: event.sessionId, estimated: true, at: new Date().toISOString() }) }\n`);
        fs.renameSync(costTmp, costFile);
      } catch { /* the transcript reader is the fallback */ }
    }
  }
  const tmp = `${ state }.${ process.pid }`;

  // Rename, so a reader never sees half a file.
  fs.writeFileSync(tmp, `${ JSON.stringify(event) }\n`);
  fs.renameSync(tmp, state);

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
if (context.trim()) {
  try {
    fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }));
  } catch { /* a hook must never fail the turn it is observing */ }
} else if (isAgyHook) {
  // Antigravity expects every hook command to output a JSON object on stdout.
  try {
    fs.writeSync(1, '{}');
  } catch { /* best-effort */ }
}

const NOTIFY = new Set(['UserPromptSubmit', 'Stop', 'Notification', 'SessionEnd']);

if (NOTIFY.has(event.event)) {
  const api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080';

  try {
    await fetch(`${ api }/conversations/ring?id=${ encodeURIComponent(SESSION) }`, { method: 'POST', signal: AbortSignal.timeout(1000) });
  } catch { /* the sweep will find it */ }
}

process.exit(0);
