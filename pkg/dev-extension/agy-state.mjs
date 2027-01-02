/**
 * What Antigravity (`agy`) is doing and asking, from what it writes and draws (2026-11-26).
 *
 * claude says what it is doing through hooks, its Notification hook above all: "waiting for you".
 * agy has no such hook, so the chat had only the transcript's steps and the footer to go on. It read
 * every turn as idle as soon as a system reminder landed, and it never drew a question, a plan review
 * or a permission prompt: an agy that asked something sat under "Working for ..." with a Stop button,
 * and a message typed into the chat was pasted into the question and answered it.
 *
 * Four things say what agy is doing, and this reads all of them:
 *
 *   - the transcript (`transcript_full.jsonl`): the steps, including the system messages that say a
 *     background task finished, a timer fired or a subagent reported;
 *   - the hook state file (seed/chat-hook.mjs): PreInvocation, PostInvocation and Stop, the last with
 *     agy's reason (`terminationReason`), its `error`, and whether background work is still running;
 *   - the status file `<pane>.agy.json`, which agy's `title` command writes on every change of state
 *     (chat-hook.mjs `title`): `agent_state` (idle, working, tool_use, reviewing, authenticating,
 *     initializing, error), a pending tool confirmation, queued input, background tasks, subagents;
 *   - the pane: the question dialog itself, the footer, and the status line above the prompt.
 *
 * The answers have the shapes the chat already draws: deriveState's state (chat-state.mjs) and the
 * ConversationDialog (chat-conversation.ts), with `press: 'agy'` for a dialog answered agy's way:
 * arrow keys and Enter, Esc to skip. A digit is not known to work in agy's dialogs, so none is sent.
 *
 * Plain JavaScript, importing only agy-listing.mjs, and every top-level name starts with `agy` or `AGY_`:
 * the page imports it, and the seed carries it (gen-seed.mjs's SHARED) for chat-hook.mjs's `title`.
 */

import { agyPendingQuestion } from './agy-listing.mjs';

export { agyPendingQuestion };

/* ── System messages ─────────────────────────────────────────────────────────────────────────── */

/**
 * The envelope agy wraps every SYSTEM_MESSAGE step in, and the inner `[Message]` line of an event.
 * The preamble's own sentence names the tag ("The following is a <SYSTEM_MESSAGE> not actually sent
 * by the user"), so the body is the tag that starts a line, to the closing tag or the end of a cut line.
 */
const AGY_SYSTEM_BODY = /(?:^|\n)<SYSTEM_MESSAGE>\n?([\s\S]*?)(?:\n?<\/SYSTEM_MESSAGE>\s*$|$)/;
const AGY_MESSAGE = /^\[Message\] timestamp=(\S*) sender=(\S*) priority=(\S*) content=([\s\S]*)$/;
const AGY_TASK_ID = /^[0-9a-f-]{8,}\/task-\d+$/i;
const AGY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One SYSTEM_MESSAGE step's body, sorted into what it is.
 *
 * `reminder` is agy nudging its own model ("Reminder: work efficiently"), the commonest by far, and
 * `other` is a system message that is not an event (context a hook injected, for one): neither is
 * part of the conversation. The rest are events the agent reacts to, and without them it started
 * turns nobody could see the cause of.
 *
 * @param {string} content the step's `content`
 * @returns {{ kind: string, sender?: string, priority?: string, at?: string, text: string,
 *   taskId?: string, result?: string, seconds?: number, role?: string, typeName?: string, id?: string }}
 */
export function agySystemMessage(content) {
  const raw = String(content || '');
  const body = (AGY_SYSTEM_BODY.exec(raw)?.[1] ?? raw).trim();

  if (/^Reminder: work efficiently/.test(body)) {
    return { kind: 'reminder', text: body };
  }
  const m = AGY_MESSAGE.exec(body);

  if (!m) {
    return { kind: 'other', text: body };
  }
  const [, at, sender, priority, said] = m;
  const text = said.trim();
  const base = { sender, priority, at, text };

  if (AGY_TASK_ID.test(sender)) {
    const finished = /^Task id "([^"]+)" finished with result:\s*([\s\S]*)$/.exec(text);
    const canceled = /^Task id "([^"]+)" was canceled with result:\s*([\s\S]*)$/.exec(text);
    const running = /^Background command is still running after (\d+)s:\s*([\s\S]*)$/.exec(text);

    if (finished) {
      return { ...base, kind: 'task-finished', taskId: finished[1], result: finished[2] };
    }
    if (canceled) {
      return { ...base, kind: 'task-canceled', taskId: canceled[1], result: canceled[2] };
    }
    if (running) {
      return { ...base, kind: 'task-running', taskId: sender, seconds: Number(running[1]), result: running[2] };
    }

    // A timer's own prompt, handed back when it fires (`schedule`).
    return { ...base, kind: 'wakeup', taskId: sender };
  }
  if (sender === 'system') {
    const failed = /^The subagent (.+?) \(([^)]*)\) with id "([^"]+)" encountered an error and has either stopped or failed to start execution:\s*([\s\S]*)$/.exec(text);
    const idle = /^Subagent (\S+) has gone idle\.(?: This was the subagent's most recent response:)?\s*([\s\S]*)$/.exec(text);

    if (failed) {
      return {
        ...base, kind: 'subagent-error', role: failed[1], typeName: failed[2], id: failed[3], result: failed[4],
      };
    }
    if (idle) {
      return { ...base, kind: 'subagent-idle', id: idle[1], result: idle[2] };
    }
    if (/^\[Notice\] All your subagents and background tasks have been stopped/.test(text)) {
      return { ...base, kind: 'restart' };
    }

    return { ...base, kind: 'system' };
  }

  // Another conversation: a subagent reporting to its parent (`send_message`), or the parent
  // handing a subagent its task.
  return { ...base, kind: 'message' };
}

/** The first line of some text, cut to `max` with an ellipsis. */
export function agyLine(text, max = 160) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';

  return line.length > max ? `${ line.slice(0, max - 1) }…` : line;
}

/** A run's exit code out of agy's wording, or null: both "Command exited with code 1." and "The command exited with code 1". */
export function agyExitCode(text) {
  const m = /(?:^|\n)\s*(?:the )?command exited with code (-?\d+)/i.exec(String(text || ''));

  return m ? Number(m[1]) : null;
}

/* ── Questions, from the transcript ──────────────────────────────────────────────────────────── */

/**
 * The background tasks still running, by their task id: a run_command or timer agy moved to the
 * background (a GENERIC step with status RUNNING, "Tool is running as a background task with task
 * id: <id>"), until a system message says it finished or was canceled, or a server restart stopped
 * them all. `daemon` is a run_command started with IsDaemon, which agy itself does not wait on.
 *
 * @param {object[]} entries
 * @returns {{ id: string, daemon: boolean, name: string, what: string, log: string }[]} `log` is relative to the pane's home
 */
export function agyOpenTasks(entries) {
  const open = new Map();
  let pending = [];

  for (const step of entries || []) {
    if (!step || typeof step !== 'object') {
      continue;
    }
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];

    if (calls.length) {
      pending = [...calls];
      continue;
    }
    if (step.type === 'GENERIC') {
      const call = pending.shift();
      const id = /background task with task id: (\S+)/.exec(String(step.content || ''))?.[1];

      if (step.status === 'RUNNING' && id) {
        open.set(id, {
          id,
          daemon: !!(call?.args?.IsDaemon === true || call?.args?.IsDaemon === 'true'),
          name:   String(call?.name || ''),
          what:   String(call?.args?.toolSummary || call?.args?.CommandLine || call?.args?.Prompt || '').split('\n')[0].slice(0, 160),
          // Its output as it runs: `<conversation>/task-<n>` is `brain/<conversation>/.system_generated/tasks/task-<n>.log`.
          log:    `.gemini/antigravity-cli/brain/${ id.replace(/\/task-(\d+)$/, '/.system_generated/tasks/task-$1.log') }`,
        });
      }
      continue;
    }
    if (step.type === 'SYSTEM_MESSAGE') {
      const event = agySystemMessage(step.content);

      if (event.kind === 'task-finished' || event.kind === 'task-canceled') {
        open.delete(event.taskId);
      } else if (event.kind === 'wakeup') {
        open.delete(event.taskId);
      } else if (event.kind === 'restart') {
        open.clear();
      }
    }
  }

  return [...open.values()];
}

/**
 * The plan a plan review is about: the last markdown artifact the agent wrote into its own
 * brain directory (plan mode and `/plan` write one there before asking for a review), or ''.
 */
export function agyLatestArtifact(entries) {
  const steps = entries || [];

  for (let i = steps.length - 1; i >= 0; i--) {
    for (const call of [...(steps[i]?.tool_calls || [])].reverse()) {
      const path = String(call?.args?.Path || call?.args?.AbsolutePath || '');

      if (call?.name === 'write_file' && /\/antigravity-cli\/brain\/[^/]+\/[^/]+\.md$/.test(path)) {
        return { path, text: String(call.args.Content || '') };
      }
    }
  }

  return null;
}

/* ── The pane ────────────────────────────────────────────────────────────────────────────────── */

const AGY_ROW = /^\s*(>|❯|›|▸|▶)?\s*(\d{1,2})\.\s+(.*\S)\s*$/;
const AGY_BOX = /^(\[[ xX✓✔×]\]|☐|☑|☒|□|■|◻|◼|○|●)\s*/;
const AGY_TICKED = /^(\[[xX✓✔×]\]|☑|☒|■|◼|●)/;
const AGY_WRITE_IN = /^Write-in\b/i;
const AGY_RULE = /^\s*[─━═]{10,}\s*$/;
const AGY_QUEUED = /^\s*▸\s+(.*\S)\s*$/;
const AGY_QUEUED_HINT = /\s*\(alt\+m to send immediately\)\s*$/i;
// agy's own permission prompts, as its binary spells them; an agent's reply asking "Do you want to
// proceed?" over a numbered list is not one (the PM's adversarial case, 2026-11-26).
const AGY_PERMISSION = /^\s*(Run this command\?|Allow access to this URL\?|Allow calling this tool\?)\s*$/m;
// agy's standalone plan-review hint bar: anchored so quoted prose mentioning the phrase never blocks sends.
const AGY_REVIEW_BAR = /^\s*(?:[●○▸ℹ]\s+)?Press ctrl\+r to review pending artifacts(?:\s*(?:[·|•]|or|,)\s*.*)?$/i;
const AGY_KEY_NAMES = {
  enter: 'Enter', space: 'Space', tab: 'Tab', esc: 'Escape', '→': 'Right', '←': 'Left', right: 'Right', left: 'Left', x: 'x', y: 'y', n: 'n',
};

function agyLines(paneText) {
  return String(paneText || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[│┃▎╭╮╰╯]/g, ' ').replace(/\s+$/, ''));
}

/** Where the bottom-most composer box sits in `shown` (`{ open, close }` rule indices), or null. */
function agyComposerBounds(shown) {
  const rule = (l) => /^\s*[─━═]{3,}/.test(l);
  const limit = Math.max(1, shown.length - 16);

  for (let c = shown.length - 1; c >= limit; c--) {
    if (/^\s*(?:❯|›|>)\s*\d{1,2}\.\s/.test(shown[c])) {
      return null;
    }
    if (!rule(shown[c])) {
      continue;
    }
    let o = c - 1;

    while (o >= 0 && !rule(shown[o])) {
      o--;
    }
    if (o >= 0 && /^\s*(>|❯)(?:\s|$)/.test(shown[o + 1] || '') && !/^\s*(>|❯)\s*\d{1,2}\.\s/.test(shown[o + 1] || '')) {
      return { open: o, close: c };
    }
  }

  return null;
}

const agySquash = (text) => String(text || '').replace(/[─╌═]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The hint bar's keys: "↑/↓ Navigate · enter Select · esc Skip" as `{ select: 'Enter', skip: 'Escape' }`,
 * so a dialog is answered with the keys it says it takes rather than ones guessed in advance.
 */
export function agyHintKeys(line) {
  const keys = {};

  for (const part of String(line || '').split('·')) {
    const m = /^\s*(\S+)\s+(.+?)\s*$/.exec(part);
    const key = m && AGY_KEY_NAMES[m[1].toLowerCase()];

    if (key) {
      keys[m[2].toLowerCase()] = key;
    }
  }

  return keys;
}

/**
 * agy's question dialog as the pane draws it, or null when it is not on screen.
 *
 *     Question 1/1: Which comment or description would you like the screenshot added to?
 *     > 1. (Recommended) The pending reply on RcButtonSplit.vue (showing destructive split buttons)
 *       2. The pending reply on RcButton.stories.ts ...
 *       5. Write-in...
 *       ↑/↓ Navigate · enter Select · esc Skip
 *
 * `cursor` is the highlighted row's index (the `>` beside it); `writeIn` the Write-in row's.
 *
 * @param {string} paneText
 * @returns {null | { at: number, of: number, prompt: string, options: { n: number, label: string, ticked: boolean }[],
 *   cursor: number, writeIn: number, multi: boolean, keys: Record<string, string> }}
 */
export function agyQuestionScreen(paneText) {
  const lines = agyLines(paneText).slice(-60);
  let head = -1;

  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*Question \d+\/\d+:/.test(lines[i])) {
      head = i;
      break;
    }
  }
  if (head < 0) {
    return null;
  }
  const [, at, of, first] = /^\s*Question (\d+)\/(\d+):\s*(.*)$/.exec(lines[head]);
  const prompt = [first.trim()];
  const options = [];
  let cursor = -1;
  let hint = '';
  let hintAt = -1;
  let gap = false;

  for (let i = head + 1; i < lines.length; i++) {
    const line = lines[i];
    const row = AGY_ROW.exec(line);

    if (/Navigate|enter Select|esc Skip|space Toggle/i.test(line) && line.includes('·')) {
      hint = line;
      hintAt = i;
      break;
    }
    if (row && Number(row[2]) === options.length + 1) {
      const label = row[3].trim();

      if (row[1]) {
        cursor = options.length;
      }
      options.push({ n: Number(row[2]), label: label.replace(AGY_BOX, ''), ticked: AGY_TICKED.test(label), boxed: AGY_BOX.test(label) });
      continue;
    }
    if (!line.trim() || /^\s*[─━═]+\s*$/.test(line)) {
      gap = gap || (options.length > 0 && !line.trim());
      continue;
    }
    if (/^\s*(esc to cancel|\? for shortcuts)/.test(line)) {
      return null;
    }
    // Words after a blank line below the options are not the dialog's: it was answered and is
    // scrollback, with the conversation gone on under it. A 50-row pane read 60 lines deep keeps one in view.
    if (gap && options.length) {
      return null;
    }
    // A wrapped line: the question's own, before the first option, or the last option's.
    if (options.length) {
      options[options.length - 1].label += ` ${ line.trim() }`;
    } else {
      prompt.push(line.trim());
    }
  }
  // The live dialog is at the bottom: its hint bar, then the footer and at most a status line, never `? for shortcuts`.
  const afterHint = hintAt >= 0 ? lines.slice(hintAt + 1).filter((l) => l.trim()) : [];

  if (!options.length || hintAt < 0 || afterHint.length > 2 || afterHint.some((l) => /^\s*\? for shortcuts\b/.test(l))) {
    return null;
  }
  const writeIn = options.findIndex((o) => AGY_WRITE_IN.test(o.label));

  return {
    at:      Number(at),
    of:      Number(of),
    prompt:  prompt.join(' ').trim(),
    options: options.map(({ n, label, ticked }) => ({ n, label, ticked })),
    cursor:  cursor < 0 ? 0 : cursor,
    writeIn,
    multi:   options.some((o) => o.boxed) || /toggle/i.test(hint),
    keys:    agyHintKeys(hint),
  };
}

/**
 * A numbered list with a highlight that is not the question dialog: a permission prompt, the trust
 * dialog, a plan review's choices. Read from the last such list on screen, with the line above it as
 * its prompt.
 */
function agyListScreen(lines) {
  let rows = [];
  let first = -1;

  for (let i = 0; i < lines.length; i++) {
    const row = AGY_ROW.exec(lines[i]);

    if (!row) {
      continue;
    }
    if (!rows.length || Number(row[2]) !== rows[rows.length - 1].n + 1) {
      rows = [];
      first = i;
    }
    rows.push({ n: Number(row[2]), label: row[3].trim(), marked: !!row[1] });
  }
  if (rows.length < 2) {
    return null;
  }
  const cursor = Math.max(0, rows.findIndex((r) => r.marked));

  return { rows: rows.map(({ n, label }) => ({ n, label })), cursor, first };
}

/**
 * Messages waiting in agy's input queue, drawn as `▸ <text>` lines immediately above the composer's
 * top rule (`───`), with `(alt+m to send immediately)` appended to the last one.
 *
 * agy writes no `queue-operation` lines to its transcript while a turn is running; these lines on
 * the pane (together with `pending_input_count` in `<pane>.agy.json`) are the only record of what
 * was queued until the running turn finishes.
 *
 * @param {string[]} shown non-empty lines of the pane
 * @returns {string[]}
 */
export function agyQueuedScreen(shown) {
  let open = -1;

  for (let close = shown.length - 1; close >= Math.max(1, shown.length - 16); close--) {
    if (!AGY_RULE.test(shown[close])) {
      continue;
    }
    let ruleAbove = -1;

    for (let i = close - 1; i >= Math.max(0, close - 12); i--) {
      if (AGY_RULE.test(shown[i])) {
        ruleAbove = i;
        break;
      }
    }
    if (ruleAbove >= 1 && /^\s*(>|❯)(?!\s*\d+\.\s)/.test(shown[ruleAbove + 1] || '')) {
      open = ruleAbove;
      break;
    }
  }
  if (open < 1) {
    return [];
  }
  const queued = [];
  let tail = '';

  for (let i = open - 1; i >= 0; i--) {
    const line = shown[i];
    const m = AGY_QUEUED.exec(line);

    if (m) {
      const joined = `${ m[1] }${ tail ? ` ${ tail }` : '' }`.replace(AGY_QUEUED_HINT, '').trim();

      tail = '';
      if (joined) {
        queued.unshift(joined);
      }
      continue;
    }
    if (AGY_QUEUED_HINT.test(line) && !line.replace(AGY_QUEUED_HINT, '').trim()) {
      continue;
    }
    // A wrapped continuation line under a `▸` queued item in a narrow pane.
    if (/^\s{2,}\S/.test(line) && i > 0 && AGY_QUEUED.test(shown[i - 1])) {
      tail = line.replace(AGY_QUEUED_HINT, '').trim();
      continue;
    }
    break;
  }

  return queued;
}

/**
 * Everything the pane says that the transcript does not: the footer, whether a turn is running,
 * the status line above the prompt, and any dialog or error drawn there.
 *
 * @param {string} paneText
 */
export function agyScreen(paneText) {
  const lines = agyLines(paneText);
  const shown = lines.filter((l) => l.trim());
  const footer = (shown[shown.length - 1] || '').trim();
  const bottom = shown.slice(-12).join('\n');
  // What a prompt or an error drawn now could be in: above the composer and the footer, not deep in
  // the scrollback a tall pane keeps in view (shell.sh starts panes 50 rows high, the read takes 60).
  const near = shown.slice(-18).join('\n');
  const all = shown.slice(-40).join('\n');
  const tasks = Number(/·\s*(\d+)\s+task\(s\)/.exec(footer)?.[1] || 0);
  const subagents = Number(/·\s*(\d+)\s+(?:sub)?agent\(s\)/.exec(footer)?.[1] || 0);
  const queue = agyQueuedScreen(shown);
  const composer = agyComposerBounds(shown);
  const tailLines = shown.slice(-3);
  const busy = tailLines.some((l) => /^\s*esc to cancel\b/.test(l)) || /\(esc to cancel\)/.test(bottom);
  const question = agyQuestionScreen(paneText);
  const out = {
    drawn:         !!footer,
    idle:          false,
    busy,
    tasks,
    subagents,
    queue,
    running:       /^\s*●\s+\[\d{2}:\d{2}:\d{2}\].*\brunning\b/m.test(bottom),
    verb:        '',
    steps:       '',
    question,
    prompt:      null,
    login:       null,
    error:       '',
    interrupted: false,
    notSent:     /Message not sent: canceled before it was sent/.test(bottom),
    blocked:     /Blocked · (\w+)/.exec(bottom)?.[1] || '',
    openElsewhere: /already open in another CLI instance/.test(all),
  };

  // The status line above the prompt (1.5.16): "Thinking... 12s", "Running command... 18s".
  const said = /^\s*(?:[⠁-⣿✶✻✽·●○◐◓◑◒]\s*)?(Thinking|Running command|Running commands|Compacting conversation|Initializing agent|Running \w+)(?:\.\.\.|…)?(?:\s+(\d[\dhms ]*))?\s*$/m.exec(bottom);
  const retry = /Model unavailable \(attempt (\d+)\/(\d+)\)(?:, retrying in (\d+s))?/.exec(bottom);

  if (retry) {
    out.verb = `Retrying the model (attempt ${ retry[1] }/${ retry[2] })`;
  } else if (said) {
    out.verb = said[1].replace(/ conversation$/, '').replace(/ agent$/, '');
  }
  out.steps = /(\d+\/\d+ steps)/.exec(bottom)?.[1] || '';

  // `? for shortcuts` is agy at an empty prompt; with words in the composer (or a new model name,
  // missing effort, or notification line under the footer), a live composer with no working signal
  // or dialog means agy is idle and ready for input.
  const footerIdle = tailLines.some((l) => /^\s*\? for shortcuts\b/.test(l))
    || /^(?:(?:auto|plan|accept-edits) · )?(?:Gemini|Claude|GPT|Gemma|Orchestrator)\b.* · (?:low|medium|high|xhigh|max)\b/.test(footer);

  out.idle = !out.busy && !out.question && (footerIdle || (!!composer && !out.verb && !queue.length && !/^\s*Press up to edit queued messages\b/i.test(footer)));

  // Quota, capacity and the agent stopping on an error: drawn on screen and nowhere else.
  const error = /(RESOURCE_EXHAUSTED \(code 429\):[^\n]*|You have exhausted your quota[^\n]*|Individual quota reached[^\n]*|Your organization's prepaid balance is insufficient[^\n]*|AI: Out of credits|Agent stopped with an error[^\n]*|UNAUTHENTICATED \(code 401\)[^\n]*)/.exec(near);

  if (error) {
    out.error = error[1].trim();
  }
  out.interrupted = /^\s*(?:[⎿└]\s*)?Interrupted\b/m.test(shown.slice(-8).join('\n'));

  /*
   * Signing in: agy's own sign-in screen - its method select, or the box for the code Google hands
   * back - drawn where a prompt is not. A Google URL anywhere in the scrollback (an agent's output, a
   * link it printed) is not a sign-in, and reading it as one put an idle chat behind "needs you to
   * sign in" and refused every message (the PM's finding, 2026-11-26).
   */
  const askedCode = /paste the authorization code below:|Enter the authorization code:/i.test(near);
  const signIn = askedCode || /^\s*(?:Select login method:|Authentication failed:|Got an error: token exchange failed)/m.test(near);

  if (signIn && !out.idle && !out.busy) {
    const tail = shown.slice(-18);
    const at = tail.findIndex((l) => /https:\/\/accounts\.google\.com\//.test(l));
    let url = at < 0 ? '' : /(https:\/\/accounts\.google\.com\/\S*)/.exec(tail[at])[1];

    // A URL wider than the pane wraps: the lines after it that are nothing but URL are the rest of it.
    for (let i = at + 1; at >= 0 && i < tail.length && /^[A-Za-z0-9%._~:/?#[\]@!$&'()*+,;=-]+$/.test(tail[i].trim()); i++) {
      url += tail[i].trim();
    }
    out.login = { kind: askedCode ? 'code' : 'login', url, ...(/Authentication failed:|Got an error: token exchange failed/.test(near) ? { refused: true } : {}) };
  }

  // A dialog takes the composer's place: with agy's prompt footer drawn, none is up - except the plan
  // review's hint, which agy draws as a standalone bar adjacent to its prompt.
  if (!out.question) {
    const list = agyListScreen(shown.slice(-30));
    const above = list ? shown.slice(-30).slice(Math.max(0, list.first - 6), list.first).map((l) => l.trim()).filter(Boolean) : [];
    const permission = AGY_PERMISSION.exec(near);
    const reviewZone = composer
      ? [...shown.slice(Math.max(0, composer.open - 2), composer.open), ...shown.slice(composer.close + 1)]
      : shown.slice(-4);
    const reviewBar = reviewZone.some((l) => AGY_REVIEW_BAR.test(l));

    if (out.idle && !reviewBar) {
      // agy at its prompt: nothing on screen is a dialog.
    } else if (/Do you trust the contents of this project\?/.test(near) && !out.idle) {
      out.prompt = {
        kind: 'trust', prompt: 'Do you trust the contents of this project?', rows: list?.rows || [], cursor: list?.cursor || 0,
      };
    } else if (/Choose your color scheme:|Terms of Service & Data Use/.test(near) && !out.idle) {
      out.prompt = {
        kind: 'onboarding', prompt: /Terms of Service/.test(all) ? 'Antigravity\'s terms of service' : 'Antigravity\'s first-run setup', rows: [], cursor: 0,
      };
    } else if (permission && !out.idle) {
      out.prompt = {
        kind: 'permission', prompt: [permission[1], ...above.filter((l) => /^Reason:/.test(l))].join('\n'), rows: list?.rows || [], cursor: list?.cursor || 0,
      };
    // agy's own standalone hint bar only: quoted prose mentioning the phrase is not a live review.
    } else if (reviewBar) {
      out.prompt = {
        kind: 'review', prompt: 'Antigravity is waiting for you to review its plan.', rows: list?.rows || [], cursor: list?.cursor || 0, approveAll: /shift\+a/i.test(reviewZone.join('\n')),
      };
    }
  }

  return out;
}

/* ── The state ───────────────────────────────────────────────────────────────────────────────── */

/** The status `title` command's payload, as chat-hook.mjs keeps it: only what is read, and never the email. */
export function agyStatusOf(payload, now = Date.now()) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const model = payload.model && typeof payload.model === 'object' ? payload.model : null;

  return {
    at:            new Date(now).toISOString(),
    conversation:  String(payload.conversation_id || payload.session_id || ''),
    title:         String(payload.conversation_title || '').slice(0, 200),
    transcript:    String(payload.transcript_path || ''),
    version:       String(payload.version || ''),
    state:         String(payload.agent_state || ''),
    mode:          String(payload.cycle_mode || ''),
    model:         model ? { id: String(model.id || ''), name: String(model.display_name || ''), effort: String(model.effort || '') } : null,
    confirming:    !!payload.tool_confirmation_pending,
    queued:        Math.max(0, Number(payload.pending_input_count) || 0),
    tasks:         Math.max(0, Number(payload.task_count) || 0),
    subagents:     (Array.isArray(payload.subagents) ? payload.subagents : []).slice(0, 50).map((s) => ({
      name: String(s?.name || ''), role: String(s?.role || ''), status: String(s?.status || ''),
    })),
    cost:          payload.cost && Number.isFinite(Number(payload.cost.total_usd)) ? {
      usd: Number(payload.cost.total_usd), subagents: Number(payload.cost.subagent_usd) || 0, estimated: !!payload.cost.estimated,
    } : null,
    quota:         agyQuotaOf(payload.quota),
    contextUsed:   Number.isFinite(Number(payload.context_window?.used_percentage)) ? Number(payload.context_window.used_percentage) : null,
  };
}

/** The quota bucket closest to running out, `{ left, resetIn }` (left a fraction), or null. */
function agyQuotaOf(quota) {
  let low = null;

  for (const bucket of Object.values(quota && typeof quota === 'object' ? quota : {})) {
    const left = Number(bucket?.remaining_fraction);

    if (Number.isFinite(left) && !bucket?.disabled && (!low || left < low.left)) {
      low = { left, resetIn: Number(bucket.reset_in_seconds) || 0 };
    }
  }

  return low;
}

/**
 * Which Notification, if any, the status says agy is waiting on: what chat-hook.mjs writes into the
 * state file so the conversation listing reads `input` for it, as it does for claude's. The types are
 * claude's (agent-activity.mjs, HOOK_ASK_TYPES), so the rules every listing runs count agy's asks as
 * they count claude's; `kind` is agy's own word for it.
 *
 * @param {ReturnType<typeof agyStatusOf>} status
 * @param {boolean} asking whether the transcript has an ask_question with no answer
 * @returns {null | { kind: 'permission'|'review'|'auth'|'question', notification: string, message: string }}
 */
export function agyWaitingOf(status, asking = false) {
  if (!status) {
    return null;
  }
  if (status.confirming) {
    return { kind: 'permission', notification: 'permission_prompt', message: 'Antigravity is asking permission to run a tool' };
  }
  if (status.state === 'reviewing') {
    return { kind: 'review', notification: 'agent_needs_input', message: 'Antigravity is waiting for you to review its plan' };
  }
  if (status.state === 'authenticating') {
    return { kind: 'auth', notification: 'agent_needs_input', message: 'Antigravity needs you to sign in' };
  }
  // An open question is a tool still running, whatever state agy calls that; idle is one cancelled.
  if (asking && status.state !== 'idle') {
    return { kind: 'question', notification: 'elicitation_dialog', message: 'Antigravity is asking you a question' };
  }

  return null;
}

/** Plain-English duration, as claude's status line says it. */
function agyDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));

  if (s < 60) {
    return `${ s }s`;
  }
  const m = Math.floor(s / 60);

  return m < 60 ? `${ m }m ${ s % 60 }s` : `${ Math.floor(m / 60) }h ${ m % 60 }m`;
}

/** Whether, by its steps alone, a turn is still going: see agyPhase in agent-clis.mjs for the reasoning. */
export function agyStepsBusy(entries) {
  const steps = (entries || []).filter((e) => e && (e.source || e.type));

  if (!steps.length) {
    return null;
  }
  let kind = '';
  // Results still owed: a step that calls several tools is answered by one step per call.
  let owed = 0;

  for (const step of steps) {
    if (step.type === 'SYSTEM_MESSAGE') {
      const event = agySystemMessage(step.content).kind;

      // A reminder lands mid-turn and decides nothing. An event ([Message]) at the very end is a
      // turn about to start; one followed by anything has already been taken up.
      kind = event === 'reminder' || event === 'other' ? kind : 'event';
      continue;
    }
    if (step.type === 'CHECKPOINT' || step.type === 'ERROR_MESSAGE') {
      continue;
    }
    if (step.source === 'USER_EXPLICIT' || step.type === 'USER_INPUT') {
      kind = 'asked';
      owed = 0;
    } else if ((step.tool_calls || []).length) {
      kind = 'call';
      owed = step.tool_calls.length;
    } else if (owed > 0 || /^Created At: /.test(String(step.content || ''))) {
      kind = 'result';
      owed = Math.max(0, owed - 1);
    } else {
      kind = 'reply';
    }
  }
  if (String(steps[steps.length - 1].status || '').toUpperCase() === 'RUNNING') {
    return true;
  }

  return kind !== 'reply' && kind !== '';
}

/** When the turn in progress began: the last prompt or event step, or the hook's start if later. */
function agyTurnStart(entries, hook) {
  let at = '';

  for (const step of entries || []) {
    if (step?.type === 'USER_INPUT' || (step?.type === 'SYSTEM_MESSAGE' && !['reminder', 'other'].includes(agySystemMessage(step.content).kind))) {
      at = step.created_at || at;
    }
  }
  if (hook?.event === 'UserPromptSubmit' && hook.at && (!at || Date.parse(hook.at) > Date.parse(at))) {
    at = hook.at;
  }

  return at;
}

/** The last error the conversation stopped on, since its last prompt: an ERROR_MESSAGE step's. */
function agyStepError(entries) {
  const steps = entries || [];

  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];

    if (step?.type === 'ERROR_MESSAGE') {
      return String(step.error || step.content || '').replace(/^Error:\s*/, '');
    }
    if (step?.type === 'USER_INPUT' || step?.type === 'PLANNER_RESPONSE') {
      return '';
    }
  }

  return '';
}

/** What a Stop's reason says when it is not a turn ending normally, or ''. */
const AGY_STOP_SAID = {
  MAX_INVOCATIONS:           'it reached its limit of model calls for one turn',
  MAX_FORCED_INVOCATIONS:    'it reached its limit of forced continuations',
  MAX_TOKEN_BUDGET_EXCEEDED: 'it ran out of its token budget',
  TERMINAL_CUSTOM_HOOK:      'a hook stopped it',
};

/**
 * agy's state, in deriveState's shape, from deriveState's answer and everything agy says.
 *
 * deriveState (chat-state.mjs) is claude's and stays so: it decides whether there is a pane at all,
 * which is the same question for both. Everything after that is decided here.
 *
 * @param {object} base deriveState's answer
 * @param {{ entries?: object[], hook?: any, status?: any, paneText?: string, now?: number }} at
 *   `status` is `<pane>.agy.json` (agyStatusOf's shape), null when agy has not written one
 */
export function agyState(base, {
  entries = [], hook = null, status = null, paneText = '', now = Date.now(),
} = {}) {
  const state = {
    ...base, question: null, login: null, agyQueued: status?.queued || 0, agyTasks: 0, agySubagents: status?.subagents || [], error: '', agyWarning: '', agyNotSent: false,
  };

  if (base?.phase === 'absent') {
    return state;
  }
  const screen = agyScreen(paneText);

  if (base?.phase === 'gone') {
    const loop = String(paneText || '').match(/\[agy (?:exited|keeps exiting|could not be installed)[^\]]*\]/g);

    // The loop's own words beat a guess (agy-session.sh), and the last one is the one that stands.
    state.status = loop ? loop[loop.length - 1].slice(1, -1).replace(/^agy\b/, 'Antigravity').replace(/,? *Ctrl-C for a shell/i, '') : 'Antigravity isn\'t running';

    return state;
  }
  const hookAt = Date.parse(hook?.at || '') || 0;
  const started = agyTurnStart(entries, hook);
  const startedMs = Date.parse(started) || 0;
  const stopped = hook?.event === 'Stop' && hookAt >= startedMs - 2000 ? hook : null;

  state.queue = screen.queue;
  state.agyQueued = Math.max(status?.queued || 0, screen.queue.length);
  state.agyTasks = status?.tasks || screen.tasks;
  // Said on screen and nowhere else: the conversation open in a second agy, and a message Esc stopped.
  state.agyWarning = screen.openElsewhere ? 'This conversation is also open in another Antigravity on this pod: messages from both may conflict.' : '';
  state.agyNotSent = screen.notSent;

  // The error the last turn ended on: the Stop hook's, agy's state, the screen, or an error step.
  const stopSaid = stopped && (stopped.error || AGY_STOP_SAID[stopped.terminationReason] || (stopped.terminationReason === 'ERROR' ? 'it stopped on an error' : ''));

  state.error = String(stopSaid || status?.error || (status?.state === 'error' ? screen.error || 'Antigravity stopped on an error' : '') || screen.error || agyStepError(entries) || '').slice(0, 400);
  state.interrupted = !!(stopped && stopped.terminationReason === 'USER_CANCELED') || (screen.idle && screen.interrupted);

  // When the live screen is drawn and clearly idle with no dialog, stale `.agy.json` flags
  // (`authenticating`, `confirming`, `reviewing`) or an unclosed `ask_question` cannot block sends.
  const screenIdle = screen.drawn && screen.idle && !screen.question && !screen.prompt && !screen.login;

  // Signing in, which only the screen shows the way through.
  if (screen.login || (!screenIdle && status?.state === 'authenticating')) {
    const login = screen.login || { kind: 'login', url: '' };

    // As a question of agy's too, so the card is drawn by agyDialog in agy's words, not claude's.
    return {
      ...state, phase: 'login', login, question: { cli: 'agy', tool: 'agy_login', id: 'login', at: '', ...login }, status: 'Antigravity needs you to sign in', since: '',
    };
  }

  const asked = agyPendingQuestion(entries);
  // An Esc closes the dialog and leaves the transcript ending on the call: idle with no dialog on
  // screen is a question that was cancelled, not one still open.
  const cancelled = asked && screenIdle;

  if ((asked && !cancelled) || screen.question) {
    const question = asked && !cancelled ? asked : {
      cli: 'agy', tool: 'ask_question', id: `screen-${ agySquash(screen.question.prompt).slice(0, 40) }`, at: '', questions: [], fromPane: true,
    };

    return {
      ...state, phase: 'question', question, since: question.at || started, status: 'Waiting for your answer',
    };
  }
  if (screen.prompt?.kind === 'permission' || (!screenIdle && status?.confirming)) {
    return {
      ...state,
      phase:    'question',
      question: {
        cli: 'agy', tool: 'agy_permission', id: `permission-${ startedMs }`, at: '', prompt: screen.prompt?.prompt || 'Antigravity is asking permission to run a tool.',
      },
      status: 'Waiting for your permission',
    };
  }
  if (screen.prompt?.kind === 'review' || (!screenIdle && status?.state === 'reviewing')) {
    const plan = agyLatestArtifact(entries);

    return {
      ...state,
      phase:    'question',
      question: {
        cli: 'agy', tool: 'agy_review', id: `review-${ startedMs }`, at: '', prompt: screen.prompt?.prompt || 'Antigravity is waiting for you to review its plan.', plan: plan?.text || '', planPath: plan?.path || '', approveAll: !!screen.prompt?.approveAll,
      },
      status: 'Waiting for you to review the plan',
    };
  }
  if (screen.prompt) {
    return {
      ...state,
      phase:    'question',
      question: {
        cli: 'agy', tool: 'agy_screen', kind: screen.prompt.kind, id: `${ screen.prompt.kind }-${ startedMs }`, at: '', prompt: screen.prompt.prompt,
      },
      status: screen.prompt.kind === 'trust' ? 'Antigravity asks whether to trust this directory' : 'Antigravity is showing its first-run setup',
    };
  }
  if (screen.blocked) {
    return {
      ...state, phase: 'waiting', since: started, status: `A subagent is waiting for you in the terminal (${ screen.blocked })`,
    };
  }

  /*
   * Working or not. agy's own word first, when it has written one; then the footer, which is agy's
   * word too; then the steps. Background work - a task, a subagent, a Stop that says it is not
   * fully idle - keeps the conversation busy, because agy takes up a turn when it finishes.
   */
  /*
   * The footer is read on every poll and says it directly ("esc to cancel" or "? for shortcuts"),
   * so it decides when it is drawn; agy's title status is next, then the steps.
   */
  const busyBy = screen.busy ? true : screen.idle ? false
    : status?.state ? ['working', 'tool_use', 'initializing'].includes(status.state) : agyStepsBusy(entries);
  const busy = busyBy === null ? base?.phase === 'working' : busyBy;
  const runningSubagents = (status?.subagents || []).filter((s) => s.status === 'running').length || screen.subagents;
  // A daemon (a dev server, say) runs for as long as it is wanted and agy does not wait on it.
  const daemons = agyOpenTasks(entries).filter((t) => t.daemon).length;
  const tasks = Math.max(0, (status ? status.tasks : screen.tasks) - daemons);
  const background = tasks + runningSubagents + (screen.running && !status && !screen.tasks ? 1 : 0);
  const waitingOn = !busy && (background > 0 || !!(stopped && stopped.fullyIdle === false && !stopped.error && !daemons));

  if (busy || waitingOn) {
    const verb = busy ? screen.verb || 'Working' : 'Waiting on background work';
    const what = [
      tasks ? `${ tasks } background task${ tasks === 1 ? '' : 's' }` : '',
      runningSubagents ? `${ runningSubagents } subagent${ runningSubagents === 1 ? '' : 's' }` : '',
    ].filter(Boolean).join(' and ');

    return {
      ...state,
      phase:  'working',
      since:  started,
      verb,
      status: busy
        ? `${ verb } for ${ agyDuration(now - (startedMs || now)) }${ screen.steps ? ` · ${ screen.steps }` : '' }`
        : `Waiting on ${ what || 'background work' }`,
      error:  '',
    };
  }

  return {
    ...state,
    phase:  'idle',
    since:  stopped?.at || base?.since || '',
    verb:   '',
    status: state.error ? `Stopped: ${ state.error }` : state.interrupted ? 'Interrupted' : 'Ready',
  };
}

/* ── Dialogs ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * The dialog to draw for an agy question, in ConversationDialog's shape (chat-conversation.ts, and
 * /tmp/cli-audit/dialog-interface.md for the contract).
 *
 * `press: 'agy'`: each choice is put to agy with agyDialogKeys, at the moment it is chosen and from
 * the screen as it is then. An ask_question takes words too, by its Write-in row: `reply: 'other'`
 * sends a message typed while it is open there, never as a paste into the dialog (where Enter would
 * choose whatever is highlighted). Every other agy dialog refuses a typed message.
 *
 * @param {any} question state.question (agyState)
 * @param {string} paneText
 * @param {Record<string, { labels: string[], keys: string[] }>} [picks] what was ticked here, by `<id>:<index>`
 */
export function agyDialog(question, paneText, picks = {}) {
  const screen = agyScreen(paneText);
  const base = {
    cli: 'agy', url: '', press: 'agy', id: question?.id || '', fromPane: !!question?.fromPane, onScreen: question?.tool === 'ask_question' ? !!screen.question : !!screen.prompt,
  };

  if (question?.tool === 'ask_question') {
    const shown = screen.question;
    const questions = Array.isArray(question.questions) ? question.questions : [];
    const of = shown?.of || questions.length || 1;
    const index = Math.min(Math.max(0, (shown?.at || 1) - 1), Math.max(0, of - 1));
    const asked = questions[index];
    const multi = asked ? !!asked.multiSelect : !!shown?.multi;
    const labels = asked?.options?.length ? asked.options.map((o) => o.label) : (shown?.options || []).filter((o, i) => i !== shown.writeIn).map((o) => o.label);
    const ticked = picks[`${ question.id }:${ index }`]?.keys || [];

    return {
      ...base,
      kind:    'options',
      type:    'question',
      header:  of > 1 ? `Question ${ index + 1 } of ${ of }` : 'Question',
      prompt:  asked?.question || shown?.prompt || '',
      options: [
        ...labels.map((label, i) => ({
          key:      String(i + 1),
          label,
          selected: multi ? !!(shown ? shown.options[i]?.ticked : ticked.includes(String(i + 1))) : false,
        })),
        {
          key: 'write-in', label: 'Write in an answer', selected: false, input: true, action: 'other',
        },
        { key: 'skip', label: 'Skip this question', selected: false },
      ],
      step:  of > 1 ? { at: index + 1, of } : undefined,
      next:  multi ? (index >= of - 1 ? 'Submit' : 'Next') : undefined,
      reply: 'other',
    };
  }
  const prompt = screen.prompt;
  const rows = prompt?.rows || [];
  const listed = rows.map((r, i) => ({ key: String(r.n), label: r.label, selected: i === prompt.cursor }));

  if (question?.tool === 'agy_login') {
    return {
      ...base,
      kind:    question.kind === 'code' ? 'code' : 'login',
      type:    'login',
      press:   undefined,
      prompt:  question.kind === 'code' ? 'Antigravity needs you to sign in: open the page, sign in with Google, and paste the code it gives you.' : 'Antigravity needs you to sign in with Google.',
      options: [],
      url:     String(question.url || screen.login?.url || ''),
      refuse:  'Antigravity is waiting for you to sign in, so your message was not typed. Sign in above, or in the terminal.',
    };
  }

  if (question?.tool === 'agy_review') {
    return {
      ...base,
      kind:    'options',
      type:    'plan',
      header:  'Plan ready for review',
      prompt:  String(question.plan || question.prompt || '').slice(0, 4000),
      options: listed.length ? listed : [
        { key: 'review', label: 'Open the review', description: 'Ctrl+R in the terminal', selected: true },
        ...(question.approveAll ? [{ key: 'approve-all', label: 'Approve all', description: 'Shift+A', selected: false }] : []),
      ],
      refuse: 'Antigravity is waiting for you to review its plan: answer it above, or in the terminal.',
    };
  }
  if (question?.tool === 'agy_permission') {
    return {
      ...base,
      kind:    'options',
      type:    'permission',
      header:  'Permission',
      prompt:  String(question.prompt || prompt?.prompt || ''),
      options: listed.length ? listed : [
        { key: 'y', label: 'Allow', selected: true },
        { key: 'n', label: 'Deny', selected: false },
      ],
      refuse: 'Antigravity is asking permission: answer it above, or in the terminal.',
    };
  }

  return {
    ...base,
    kind:    'options',
    type:    question?.kind === 'trust' ? 'trust' : question?.kind === 'onboarding' ? 'onboarding' : 'generic',
    header:  '',
    prompt:  String(question?.prompt || prompt?.prompt || ''),
    options: listed,
    refuse:  'Antigravity is showing a dialog: answer it above, or in the terminal.',
  };
}

/** The arrow presses from one row to another. */
function agyMoves(from, to) {
  const delta = to - from;

  return Array(Math.abs(delta)).fill(delta > 0 ? 'Down' : 'Up');
}

/**
 * The keys that put one choice to agy, read from the screen as it is now; null when the dialog is
 * not on screen (not drawn yet, or another one), so nothing is pressed into the wrong place.
 *
 * `action` is what the person did with the dialog agyDialog drew: `{ pick: key }` for a choice,
 * `{ toggle: key }` for a box in a multi-select, `{ next: true }` for its Next or Submit,
 * `{ back: true }`, `{ skip: true }`, or `{ writeIn: true }` - which only moves to the Write-in row:
 * the caller then types the words (typeText, no Enter) and presses Enter once.
 *
 * Arrows and Enter rather than digits: agy's own hint bar offers "↑/↓ Navigate · enter Select · esc
 * Skip", and a digit is not known to work. The highlight is counted from where the screen shows it,
 * so this is asked at the moment of the press, never from a dialog read a poll ago.
 *
 * @param {any} dialog agyDialog's answer
 * @param {{ pick?: string, toggle?: string, next?: boolean, back?: boolean, skip?: boolean, writeIn?: boolean }} action
 * @param {string} paneText the pane now
 * @returns {string[] | null}
 */
export function agyDialogKeys(dialog, action, paneText) {
  if (!dialog || !action) {
    return null;
  }
  const screen = agyScreen(paneText);

  if (dialog.type === 'question') {
    const shown = screen.question;
    const said = agySquash(dialog.prompt).slice(0, 40);
    const drawn = agySquash(shown?.prompt).slice(0, 40);

    // The question on screen must be the one the card shows: a dialog a step ahead or behind is
    // answered with the wrong rows.
    if (!shown || (said && drawn && !said.startsWith(drawn) && !drawn.startsWith(said))) {
      return null;
    }
    if (action.skip || action.pick === 'skip') {
      return [shown.keys.skip || 'Escape'];
    }
    if (action.back) {
      return ['Left'];
    }
    if (action.next) {
      return [shown.keys.submit || shown.keys.next || (shown.at < shown.of ? 'Right' : 'Enter')];
    }
    if (action.writeIn || action.pick === 'write-in') {
      return shown.writeIn < 0 ? null : agyMoves(shown.cursor, shown.writeIn);
    }
    const target = Number(action.toggle || action.pick) - 1;

    if (!Number.isInteger(target) || target < 0 || target >= shown.options.length || target === shown.writeIn) {
      return null;
    }
    if (action.toggle || shown.multi) {
      return [...agyMoves(shown.cursor, target), shown.keys.toggle || 'Space'];
    }

    return [...agyMoves(shown.cursor, target), shown.keys.select || 'Enter'];
  }

  // Every other dialog: the numbered list on screen, or the keys it names.
  const prompt = screen.prompt;
  const key = String(action.pick || '');

  if (dialog.type === 'plan' && !prompt?.rows?.length) {
    if (key === 'review') {
      return ['C-r'];
    }

    return key === 'approve-all' && prompt?.approveAll ? ['A'] : null;
  }
  if (!prompt) {
    return null;
  }
  if (action.skip) {
    return ['Escape'];
  }
  if (!prompt.rows.length) {
    return dialog.type === 'permission' && (key === 'y' || key === 'n') ? [key] : null;
  }
  const target = prompt.rows.findIndex((r) => String(r.n) === key);

  return target < 0 ? null : [...agyMoves(prompt.cursor, target), 'Enter'];
}
