/**
 * Close conversations that are doing nothing, so an idle one stops holding a claude or an agy.
 *
 * A conversation is its transcript, not its process: the session goes, the directory, the id and
 * the transcript stay, and the next attach or send resumes it where it was. What makes that safe is
 * only ever closing one with nothing in progress, so everything here that cannot be read keeps the
 * conversation. Being wrong that way costs a few hundred megabytes for another pass; being wrong
 * the other way kills somebody's work.
 *
 * In progress means: a turn with no end, a tool call with no result (which is also a question
 * waiting for its answer), something started in the background that has not reported back, a
 * subagent whose own transcript has no end, a wake-up still due, a cron not deleted, or any process
 * under claude that is not an MCP server.
 *
 * An Antigravity conversation (agy-session.sh) closes with the same bias, read in agy's own terms.
 * Its pane resumes by the uuid in its `<id>.id` (follow_conversation keeps it), so one without a
 * uuid stays. In progress means: a prompt queued for it, here or in agy's own input queue; agy not
 * idle by its `title` status, or as the chat reads it (agyState: a question, a permission, a plan
 * to review, a sign-in, a turn running, background tasks or subagents, a Stop that is not fully
 * idle); steps that say a turn has not ended or a call has no result (agyStepsBusy), unless agy's
 * Stop hook came after them; or any process under agy that is not an MCP server, where an idle agy
 * runs none at all. Until 2026-12-03 only claude closed: 28 idle agy processes built up, the oldest
 * idle for 71 hours, each holding seven inotify instances, and together they used up the node's
 * limit for the user they run as.
 *
 * `decide` has no disk and no clock of its own, and tests/rest-idle.test.mjs holds each refusal.
 * Run as the pane's user (sessions.sh rest-idle), since a tmux server belongs to a user. Run directly
 * with `--dry-run`, it prints what it would do and closes nothing.
 *
 * A restart still brings a closed conversation back, because boot.sh restores every pane record
 * and changing it would roll the pod. Thirty idle minutes later it is closed again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const IDLE_MS = 30 * 60_000;
/** How much of a transcript is read: many turns, and a line can be a pasted image. */
const TAIL_BYTES = 1024 * 1024;
/**
 * Something in the background that never reported back has died with a claude before now. For a subagent it is a
 * day of silence in its own transcript, which it writes at every step: a step is a tool call (ten minutes for a
 * Bash, more only when one hangs, as a verifier's did for over an hour on 2026-12-21) or a nested agent, whose own
 * transcript is read too. A subagent of an earlier claude is dead at once, by when this one started.
 */
export const BACKGROUND_LIMIT_MS = 24 * 3600_000;
export const CRON_LIFETIME_MS = 7 * 24 * 3600_000;
/** Time for a wake-up to fire and be written down, past when it was due. */
const WAKE_MARGIN_MS = 10 * 60_000;
const BACKGROUND_TOOLS = new Set(['Workflow', 'Monitor']);
/** The children every idle claude has. Anything else under it may be somebody's job. */
export const QUIET_CHILD = /mcp|\[MainThread\]/i;
/** A bound on a mistake: the next pass takes the next few. */
const CLOSES_PER_PASS = 20;

const SESSIONS = '/workspace/sessions';
/** The panes' home, spelled out as sessions.sh does: this runs through exec, where $HOME is root's. */
const AGENT_HOME = '/workspace/.home';
const AGY_CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The pane's last lines, as many as the chat reads (chat-read.mjs) for agyState to look at. */
const SCREEN_LINES = 60;

/**
 * agy's own reading of what it is doing, the one the chat draws (agy-state.mjs). It is beside this
 * file in /seed, where gen-seed.mjs copies it, and at the package's root in the repository, which
 * is where the tests load this from. Without it no agy conversation closes.
 */
const agy = await import('./agy-state.mjs').catch(() => import('../../agy-state.mjs')).catch(() => null);

/**
 * The last thing that happened in a transcript, or NaN.
 *
 * Not the file's mtime: the CLI rewrites a few lines of its own at the end of an idle conversation's
 * transcript about once an hour, and those carry no timestamp. See `states` in sessions.sh.
 */
export function lastStampMs(tail) {
  const stamps = String(tail || '').match(/"timestamp":"[^"]+"/g);

  return stamps ? Date.parse(stamps[stamps.length - 1].slice(13, -1)) : NaN;
}

/** The last thing that happened in an agy transcript, or NaN: each step carries its `created_at`. */
export function lastStepMs(steps) {
  return (steps || []).reduce((last, step) => {
    const at = Date.parse(step?.created_at || '');

    return Number.isFinite(at) && (Number.isNaN(last) || at > last) ? at : last;
  }, NaN);
}

function contentOf(entry) {
  const content = entry?.message?.content;

  return Array.isArray(content) ? content : [];
}

function textOf(entry) {
  const content = entry?.message?.content;

  return typeof content === 'string' ? content : contentOf(entry).map((block) => block?.text || '').join('\n');
}

function resultText(block) {
  return typeof block?.content === 'string' ? block.content : (Array.isArray(block?.content) ? block.content : []).map((b) => b?.text || '').join('\n');
}

/**
 * The ids a delivered `<task-notification>` names: its tool call's and its task's (a subagent's agent id). Only
 * where one is delivered: the CLI's request logs carry every tool's description, which quotes the tag, and the ids of
 * calls that have not reported.
 */
function notified(entry, line) {
  if (!['user', 'attachment', 'queue-operation'].includes(entry.type)) {
    return [];
  }

  return [...line.matchAll(/<task-notification>[\s\S]{0,4000}?<\/task-notification>/g)]
    .flatMap(([block]) => [...block.matchAll(/<(task-id|tool-use-id)>([^<]{1,200})<\/\1>/g)].map((m) => m[2]));
}

/**
 * What the end of a transcript says is in progress, or '' when nothing is.
 *
 * @param {string} tail The transcript's last bytes. The first line may be cut, and is skipped.
 * @param {number} now The clock.
 * @param {number} wroteMs When the transcript last moved.
 * @param {boolean} sidechains A subagent's own transcript, every line of which is a sidechain's.
 * @returns {string} Why this conversation must stay, or ''.
 */
export function inProgress(tail, now, wroteMs, sidechains = false) {
  const open = new Set();
  const named = new Map();
  // What started in the background, by every id its notification may name, in order: a subagent resumed after it
  // reported is pending again, and only a later notification ends that.
  const background = [];
  const pending = (name, ...ids) => background.find((b) => ids.some((id) => b.ids.has(id)))?.ids.add(ids.at(-1)) ||
    background.push({ name, ids: new Set(ids) });
  let wake = null;
  let last = '';

  for (const line of String(tail || '').split('\n')) {
    let entry;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    // Of any entry that delivers one: one that lands mid-turn is an attachment, not a user message.
    for (const id of notified(entry, line)) {
      background.splice(0, background.length, ...background.filter((b) => !b.ids.has(id)));
    }
    if (!sidechains && entry.isSidechain) {
      continue;
    }
    if (entry.type === 'assistant') {
      for (const block of contentOf(entry)) {
        if (block?.type === 'tool_use') {
          open.add(block.id);
          named.set(block.id, block.name);
          // The CLI has written it as a string.
          if (String(block.input?.run_in_background) === 'true' || BACKGROUND_TOOLS.has(block.name)) {
            pending(block.name, block.id);
          }
          if (block.name === 'ScheduleWakeup') {
            wake = block.input?.stop === true ? null : {
              at:    Date.parse(entry.timestamp) || 0,
              delay: Number(block.input?.delaySeconds) || 0,
            };
          }
        }
      }
      last = entry.message?.stop_reason === 'end_turn' ? 'ended' : 'assistant';
    } else if (entry.type === 'user') {
      const results = contentOf(entry).filter((block) => block?.type === 'tool_result');
      const text = textOf(entry);

      for (const block of results) {
        const said = resultText(block);
        const agent = /agentId: ([\w-]{1,100})/.exec(said)?.[1];
        const resumed = /"resumedAgentId":\s*"([\w-]{1,100})"/.exec(said)?.[1];

        open.delete(block.tool_use_id);
        // An Agent runs on after its call's result, which says so: one that ran in the call says nothing of the kind.
        if (named.get(block.tool_use_id) === 'Agent' && agent && /Async agent launched|in the background/.test(said)) {
          pending('Agent', block.tool_use_id, agent);
        }
        // A SendMessage that woke a finished subagent started it again, and its next notification is its end.
        if (resumed) {
          pending('A resumed subagent', resumed);
        }
      }
      if (/^\[Request interrupted by user/.test(text.trim())) {
        last = 'ended';
      } else if (!entry.isMeta && !results.length) {
        last = 'prompt';
      } else if (results.length) {
        last = 'result';
      }
    } else if (entry.type === 'system' && ['turn_duration', 'stop_hook_summary'].includes(entry.subtype)) {
      last = 'ended';
    }
  }

  if (open.size) {
    return 'a tool call has no result yet';
  }
  if (last !== 'ended') {
    return last ? 'the turn has not ended' : 'the transcript shows no finished turn';
  }
  if (wake && now < wake.at + (wake.delay * 1000) + WAKE_MARGIN_MS) {
    return 'a wake-up is still due';
  }
  if (now - wroteMs < BACKGROUND_LIMIT_MS && background.length) {
    return `${ background[0].name } in the background has not reported back`;
  }

  return '';
}

/** Whether a subagent's transcript, last written at `wroteMs`, may be one still running in the claude that started at `started`. */
export function subagentMayRun(wroteMs, started, now) {
  return !(wroteMs < started) && !(now - wroteMs >= BACKGROUND_LIMIT_MS);
}

/** When a process (processes()'s) started, at the earliest, since ps counts whole seconds; NaN with none. */
export function startedOf(proc, now) {
  return proc ? now - ((proc.elapsed + 1) * 1000) : NaN;
}

/**
 * Why a conversation's subagents (subagentsOf's) keep it, or '': one that may still run in its claude, and dies when
 * it closes, with no end in its own transcript.
 */
export function subagentWorking(subagents, started, now) {
  const working = (subagents || []).find((s) => subagentMayRun(s.wroteMs, started, now) && (typeof s.tail !== 'string' || inProgress(s.tail, now, s.wroteMs, true)));

  return working ? `subagent ${ working.id } is still working` : '';
}

/**
 * The subagents beside a transcript, `<session>/subagents/agent-<id>.jsonl`: `{ id, wroteMs, tail }`, the tail read
 * only of one that may still run (and null when it cannot be read). However long ago it was launched.
 */
export function subagentsOf(transcript, started, now) {
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  let files = [];

  try {
    files = fs.readdirSync(dir).filter((file) => /^agent-[\w-]{1,100}\.jsonl$/.test(file));
  } catch {}

  return files.map((file) => {
    const wroteMs = mtimeOf(path.join(dir, file));

    return { id: file.slice(6, -6), wroteMs, tail: subagentMayRun(wroteMs, started, now) ? tailOf(path.join(dir, file)) : '' };
  });
}

/**
 * Whether one conversation may close.
 *
 * @param {object} c What was read about it.
 * @param {string} c.command What the pane was started with.
 * @param {number} c.windows Its tmux windows.
 * @param {number} c.claudes The claude processes directly under the pane.
 * @param {string[]} c.children Every process under claude, as its arguments.
 * @param {string} c.conversation The id this pane resumes by, from `<id>.id`.
 * @param {boolean} c.queued Whether a prompt is waiting for it.
 * @param {string|null} c.tail The end of its transcript, or null when it could not be read.
 * @param {number} c.crons CronCreate calls in the transcript beyond its CronDelete calls.
 * @param {number[]} c.activity Every time something touched it, in ms; a NaN means unknown.
 * @param {number} c.started When its claude started, in ms, at the earliest; NaN when unknown.
 * @param {object[]} c.subagents subagentsOf's: `{ id, wroteMs, tail }`.
 * @param {number} now The clock.
 * @returns {string} Why it must stay, or '' when it may close.
 */
export function decide(c, now) {
  if (/agy-session\.sh/.test(c.command || '')) {
    return decideAgy(c, now);
  }
  if (!/claude-session\.sh/.test(c.command || '') || c.windows !== 1 || c.claudes !== 1) {
    return 'not one claude in its own pane';
  }
  if (!c.conversation) {
    return 'nothing to resume it by';
  }
  if (c.queued) {
    return 'a prompt is waiting';
  }
  if (c.tail === null || c.tail === undefined) {
    return 'its transcript could not be read';
  }
  if (!c.activity?.length || c.activity.some((at) => !Number.isFinite(at))) {
    return 'its last activity could not be read';
  }
  const latest = Math.max(...c.activity);

  if (now - latest < IDLE_MS) {
    return 'active in the last 30 minutes';
  }
  const loud = (c.children || []).find((args) => !QUIET_CHILD.test(args));

  if (loud !== undefined) {
    return 'something is running under claude';
  }
  if (c.crons > 0 && now - latest < CRON_LIFETIME_MS) {
    return 'a cron has not been deleted';
  }
  const working = subagentWorking(c.subagents, c.started, now);

  return working || inProgress(c.tail, now, latest);
}

/**
 * Whether one Antigravity conversation may close: `decide`'s bias, in what agy writes and draws.
 *
 * @param {object} c What was read about it.
 * @param {number} c.windows Its tmux windows.
 * @param {number} c.agys The agy processes directly under the pane.
 * @param {string[]} c.children Every process under agy, as its arguments.
 * @param {string} c.conversation The uuid this pane resumes by, from `<id>.id`.
 * @param {boolean} c.queued Whether a prompt is waiting for it in the queue directory.
 * @param {object|null} c.status agy's `title` status, `<id>.agy.json` (agyStatusOf's shape), or null.
 * @param {object|null} c.hook The state file's last event, or null.
 * @param {object[]|null} c.steps The end of its transcript, parsed, or null when it could not be read.
 * @param {string|null} c.screen The pane's last lines, or null when they could not be read.
 * @param {number[]} c.activity Every time something touched it, in ms; a NaN means unknown.
 * @param {number} now The clock.
 * @returns {string} Why it must stay, or '' when it may close.
 */
function decideAgy(c, now) {
  if (c.windows !== 1 || c.agys !== 1) {
    return 'not one agy in its own pane';
  }
  // agy-session.sh resumes by this uuid alone, and without one its next start is a new conversation.
  if (!AGY_CONVERSATION.test(c.conversation || '')) {
    return 'nothing to resume it by';
  }
  if (c.queued) {
    return 'a prompt is waiting';
  }
  if (!agy) {
    return 'what Antigravity is doing could not be read';
  }
  // A status about another conversation says nothing about this one: a /clear it has not caught up with.
  if (!c.status || c.status.conversation !== c.conversation) {
    return 'its state could not be read';
  }
  if (!Array.isArray(c.steps)) {
    return 'its transcript could not be read';
  }
  if (typeof c.screen !== 'string') {
    return 'its screen could not be read';
  }
  if (!c.activity?.length || c.activity.some((at) => !Number.isFinite(at))) {
    return 'its last activity could not be read';
  }
  if (now - Math.max(...c.activity) < IDLE_MS) {
    return 'active in the last 30 minutes';
  }
  if ((c.children || []).some((args) => !QUIET_CHILD.test(args))) {
    return 'something is running under agy';
  }
  // agy's own word. The chat lets the footer outrank it; closing takes both to say idle.
  if (c.status.state !== 'idle') {
    return `Antigravity says it is ${ c.status.state || 'in no state' }`;
  }
  if (c.status.confirming) {
    return 'not idle: Antigravity is asking permission';
  }
  // Read as the chat reads it, from a base of working, so that nothing to go on reads as busy.
  const read = agy.agyState({ phase: 'working', since: '' }, {
    entries: c.steps, hook: c.hook, status: c.status, paneText: c.screen, now,
  });

  if (read.agyQueued > 0) {
    return 'a prompt is waiting in Antigravity\'s queue';
  }
  if (read.phase !== 'idle') {
    return `Antigravity is not idle: ${ read.status || read.phase }`;
  }
  const busy = agy.agyStepsBusy(c.steps);
  /*
   * A turn agy ended other than by a reply (an error, an Esc, one of its limits) ends its transcript on
   * whatever it was doing, and an error is written to agy's database and seldom to the transcript: 2 of
   * the 25 conversations rested by hand on 2026-12-03 stopped on a 404 and ended on a tool's result, so
   * by their steps they would never close. agy's Stop hook, after the last step, says such a turn is
   * over. One that ended with a reply (NO_TOOL_CALL) has the reply in its steps, so it is not trusted
   * over them.
   */
  const stopped = c.hook?.event === 'Stop' && !!c.hook.terminationReason && c.hook.terminationReason !== 'NO_TOOL_CALL' &&
    Date.parse(c.hook.at) >= lastStepMs(c.steps);

  if (busy === null) {
    return 'the transcript shows no finished turn';
  }

  return busy && !stopped ? 'the turn has not ended' : '';
}

function tmux(...args) {
  return execFileSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return NaN;
  }
}

export function tailOf(file) {
  let fd;

  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);

    fs.readSync(fd, buffer, 0, length, size - length);

    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function countOf(text, name) {
  return text.split(`"name":"${ name }"`).length - 1;
}

/** Whole, unlike the tail: a cron set long ago still fires. Only asked of what is otherwise idle. */
export function cronsIn(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');

    return countOf(text, 'CronCreate') - countOf(text, 'CronDelete');
  } catch {
    return 1;
  }
}

export function processes() {
  return execFileSync('ps', ['-eo', 'pid=,ppid=,etimes=,comm=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').map((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);

    return row && {
      pid: Number(row[1]), parent: Number(row[2]), elapsed: Number(row[3]), comm: row[4], args: row[5]
    };
  }).filter(Boolean);
}

export function underneath(all, pid) {
  const found = [];
  const stack = [pid];

  while (stack.length) {
    const at = stack.pop();

    for (const child of all.filter((p) => p.parent === at)) {
      found.push(child);
      stack.push(child.pid);
    }
  }

  return found;
}

/** The id a pane resumes by, from `<id>.id`, or ''. */
function conversationOf(id) {
  try {
    return fs.readFileSync(path.join(SESSIONS, `${ id }.id`), 'utf8').trim();
  } catch {
    return '';
  }
}

function jsonOf(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Everything `decide` needs, from the pod. */
function readConversation(id, row, clients, all, now) {
  const pane = Number(row.pane);
  const claudes = all.filter((p) => p.parent === pane && p.comm === 'claude');
  const started = startedOf(claudes.length === 1 && claudes[0], now);
  const conversation = conversationOf(id);
  let transcript = '';
  let hookMs = NaN;

  try {
    const state = JSON.parse(fs.readFileSync(path.join(SESSIONS, `${ id }.state.json`), 'utf8'));

    hookMs = Date.parse(state.at);
    transcript = path.basename(state.transcript || '') === `${ conversation }.jsonl` ? state.transcript : '';
  } catch { /* no transcript to read keeps it, below */ }

  const tail = transcript ? tailOf(transcript) : null;
  const subagents = (() => {
    try {
      const dir = `${ transcript.replace(/\.jsonl$/, '') }/subagents`;

      return fs.readdirSync(dir).map((file) => mtimeOf(path.join(dir, file)));
    } catch {
      return [];
    }
  })();

  return {
    command:  row.command,
    windows:  Number(row.windows),
    claudes:  claudes.length,
    children: claudes.flatMap((claude) => underneath(all, claude.pid)).map((p) => p.args),
    conversation,
    queued:   fs.existsSync(path.join(path.dirname(SESSIONS), '.queue', id)),
    tail,
    started,
    // Not read for a pane decide keeps anyway: with no one claude, every subagent may be running.
    subagents: transcript && claudes.length === 1 ? subagentsOf(transcript, started, now) : [],
    // The whole transcript, so read only when `decide` gets as far as asking.
    get crons() {
      return transcript ? cronsIn(transcript) : 1;
    },
    activity: [Number(row.activity) * 1000, lastStampMs(tail), hookMs, ...subagents, ...(clients.get(`mc-${ id }`) || [])],
  };
}

/** Everything `decide` needs about an agy pane, from the pod. */
function readAgyConversation(id, row, clients, all) {
  const pane = Number(row.pane);
  const agys = all.filter((p) => p.parent === pane && p.comm === 'agy');
  const conversation = conversationOf(id);
  const hook = jsonOf(path.join(SESSIONS, `${ id }.state.json`));
  const status = jsonOf(path.join(SESSIONS, `${ id }.agy.json`));
  const brain = path.join(AGENT_HOME, '.gemini', 'antigravity-cli', 'brain');
  // By the uuid and not the state file's path: agy-session.sh's mark_started writes the state with no
  // transcript every time agy starts, so a pane restored at boot names none until its next turn.
  const tail = AGY_CONVERSATION.test(conversation) ? tailOf(path.join(brain, conversation, '.system_generated', 'logs', 'transcript_full.jsonl')) : null;
  const steps = tail === null ? null : tail.split('\n').flatMap((line) => {
    try {
      const step = JSON.parse(line);

      return step && typeof step === 'object' ? [step] : [];
    } catch {
      return [];
    }
  });
  // A subagent writes a transcript of its own, listed under its parent's brain: see `states` in sessions.sh.
  const subagents = (() => {
    try {
      const listed = fs.readdirSync(path.join(brain, conversation, '.system_generated', 'subagents')).filter((file) => file.endsWith('.json'));

      return listed.map((file) => path.join(brain, path.basename(file, '.json'), '.system_generated', 'logs', 'transcript.jsonl'))
        .filter((file) => fs.existsSync(file))
        .map(mtimeOf);
    } catch {
      return [];
    }
  })();
  const screen = (() => {
    try {
      return tmux('capture-pane', '-p', '-t', `=mc-${ id }:`).split('\n').slice(-SCREEN_LINES).join('\n');
    } catch {
      return null;
    }
  })();

  return {
    command:  row.command,
    windows:  Number(row.windows),
    agys:     agys.length,
    children: agys.flatMap((p) => underneath(all, p.pid)).map((p) => p.args),
    conversation,
    queued:   fs.existsSync(path.join(path.dirname(SESSIONS), '.queue', id)),
    status,
    hook,
    steps,
    screen,
    activity: [Number(row.activity) * 1000, lastStepMs(steps), Date.parse(hook?.at), Date.parse(status?.at), ...subagents, ...(clients.get(`mc-${ id }`) || [])],
  };
}

function main(dryRun) {
  const now = Date.now();
  const all = processes();
  const clients = new Map();

  for (const line of tmux('list-clients', '-F', '#{session_name}|#{client_activity}').split('\n')) {
    const [session, at] = line.split('|');

    if (session) {
      clients.set(session, [...(clients.get(session) || []), Number(at) * 1000]);
    }
  }
  // Not tabs: tmux writes a control character in a format's output as an underscore.
  const format = '#{session_name}|#{pane_pid}|#{session_windows}|#{session_activity}|#{pane_start_command}';
  let closed = 0;

  for (const line of tmux('list-panes', '-a', '-F', format).split('\n')) {
    const [session, pane, windows, activity, ...command] = line.split('|');
    const id = /^mc-([A-Za-z0-9_-]+)$/.exec(session || '')?.[1];

    if (!id) {
      continue;
    }
    const row = {
      pane, windows, activity, command: command.join('|')
    };
    const read = /agy-session\.sh/.test(row.command) ? readAgyConversation : readConversation;
    const why = decide(read(id, row, clients, all, now), now);

    if (why) {
      console.log(`KEEP ${ id }: ${ why }`);
    } else if (closed >= CLOSES_PER_PASS) {
      console.log(`LATER ${ id }`);
    } else {
      closed += 1;
      console.log(`${ dryRun ? 'WOULD-REST' : 'RESTED' } ${ id }`);
      if (!dryRun) {
        // First, so the hook knows this exit is not news and the listing never calls it finished.
        fs.writeFileSync(path.join(SESSIONS, `${ id }.resting`), `${ new Date(now).toISOString() }\n`);
        tmux('kill-session', '-t', `=${ session }`);
      }
    }
  }
  console.log('@@END');
}

// By real path: /seed is a ConfigMap, so this file is a symlink, and import.meta.url is what it
// points at while argv is the link. Compared plainly they never match and this does nothing, silently.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.includes('--dry-run'));
}
