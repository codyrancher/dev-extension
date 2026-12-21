/**
 * The work a conversation has running beside it - its subagents, its background shells and its
 * Monitors - as one list of rows, for the chat's chip, its live strip, its panel and the launch rows
 * in its history (spec: /tmp/subagents-spec/spec.md, 2026-11-27).
 *
 * The chat used to say a subagent was working when it had written in the last 45 seconds, from the
 * last 6 KB of its transcript. So a five-minute Bash read Idle, a finished agent read Working for 45
 * seconds, done and failed both read Idle, and most rows said "Starting…" or "Nothing said yet"
 * because the last line was longer than 6 KB. What each one is doing is better said by what it
 * wrote: a tool call with no result yet is that tool running, however long ago it started; the
 * `<task-notification>` claude writes into the main transcript says it finished, failed or was
 * stopped, with its result, its duration and its tool count; the `.meta.json` beside its transcript
 * says its name, type and parent.
 *
 * Two readers build the rows from the same functions:
 *
 *   - agents-api (seed/agent/state-api.mjs), which follows every subagent's file from an offset it
 *     keeps (`subagentReader`), so a tick reads what was appended and nothing else, and sends the
 *     rows with each chat frame (`@@SUBAGENTS`);
 *   - the page, for a pod whose agents-api is older than that: the main transcript it holds and
 *     each subagent's last line (chat-read.mjs's tails) - fewer facts, the same rules.
 *
 * No imports: agents-api runs this from /seed, and the tests load it as it is.
 */

/** The rows' states, most urgent first. See rowState for how each is decided. */
export const STATES = ['waiting', 'failed', 'working', 'starting', 'done', 'stopped'];
/** What each state is said as, in words: a state is never a color alone. */
export const STATE_WORD = {
  waiting: 'Needs you', failed: 'Failed', working: 'Working', starting: 'Starting', done: 'Done', stopped: 'Stopped',
};
/**
 * Each state's icon and tone. Done is muted rather than green: a finished row must not look more
 * alive than a working one (in the light theme the green read as the most active thing listed).
 */
export const STATE_LOOK = {
  waiting:  { icon: 'icon-warning', tone: 'asking', spin: false },
  failed:   { icon: 'icon-error', tone: 'error', spin: false },
  working:  { icon: 'icon-spinner', tone: 'working', spin: true },
  starting: { icon: 'icon-dot-open', tone: 'working', spin: false },
  done:     { icon: 'icon-checkmark', tone: 'muted', spin: false },
  stopped:  { icon: 'icon-close', tone: 'muted', spin: false },
};
/** Quiet this long with nothing pending, the last line a finished reply: done, if nothing said so. */
export const QUIET_MS = 60_000;
/** Quiet this long with nothing pending and nothing said: taken as over, so a crash is not Working for ever. */
export const GONE_MS = 15 * 60_000;
/** The most a read takes of one subagent's file per tick: the rest waits for the next. */
export const READ_CHUNK = 65_536;

/**
 * Estimated list prices in US dollars per million tokens, by model family, for a subagent's cost from
 * its own usage. claude says what a session cost only for the whole session, so a subagent's share
 * is an estimate, and is drawn as one ("≈"). The same rates agy's estimate uses for Claude models
 * (agent-conversations.mjs, AGY_MODEL_RATES), with cache writes at 1.25 times input.
 */
export const CLAUDE_RATES = [
  [/opus/i, { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }],
  [/sonnet/i, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }],
  [/haiku/i, { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }],
];

/** One message's usage in dollars at its model's rate, or null for a model with no known price. */
export function usdOf(usage, model) {
  const rate = CLAUDE_RATES.find(([re]) => re.test(String(model || '')))?.[1];

  if (!rate || !usage) {
    return null;
  }
  const n = (k) => Math.max(0, Number(usage[k]) || 0);

  return (n('input_tokens') * rate.input + n('output_tokens') * rate.output + n('cache_read_input_tokens') * rate.cacheRead + n('cache_creation_input_tokens') * rate.cacheWrite) / 1_000_000;
}

/** All of one message's tokens, cache included: what claude's own `subagent_tokens` counts. */
function tokensOf(usage) {
  return ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((sum, k) => sum + (Math.max(0, Number(usage?.[k]) || 0)), 0);
}

/* ── Words ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * One line of what an agent said, fit for a row: its first line that says something, with the
 * markup taken off. Never a raw step header ("Created At: 2026-…", agy's) and never link syntax.
 */
export function plainLine(text, max = 140) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');

  for (const raw of lines) {
    const line = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, '')
      .replace(/[*_]{2}([^*_]+)[*_]{2}/g, '$1')
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    if (!line || /^(?:Created At|Updated At|Step Id|Step Type|Status|Type):/i.test(line) || /^[-=_*~`]{3,}$/.test(line)) {
      continue;
    }

    return line.length > max ? `${ line.slice(0, max - 1).trimEnd() }…` : line;
  }

  return '';
}

/** The first sentence of a line, for an activity: "Reading the tests." of a paragraph that goes on. */
export function firstSentence(text, max = 120) {
  const line = plainLine(text, 400);
  const end = /^(.+?[.!?])(?:\s|$)/.exec(line)?.[1] || line;

  return end.length > max ? `${ end.slice(0, max - 1).trimEnd() }…` : end;
}

/**
 * What a tool call is doing, as a row says it: "Bash: Run the suite", "Read: chat-state.mjs".
 * Its own description where it gave one, else the part of its input that names what it works on.
 */
export function toolLabel(name, input = {}) {
  const tool = String(name || 'Tool').replace(/^mcp__([^_]+)__/, '$1 · ');
  const pick = input.description || input.command || input.file_path || input.notebook_path || input.pattern || input.url || input.query
    || input.skill || input.prompt || input.subject || input.to || input.task_id || input.shell_id || '';
  const what = plainLine(String(pick).split('/').length > 3 && (input.file_path || input.notebook_path) ? String(pick).split('/').slice(-2).join('/') : pick, 90);

  return what ? `${ tool }: ${ what }` : tool;
}

/** "42s", "3m 12s", "1h 04m", "2d 3h": how long something has been going, at a glance. */
export function elapsedText(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));

  if (s < 60) {
    return `${ s }s`;
  }
  if (s < 3600) {
    return `${ Math.floor(s / 60) }m ${ String(s % 60).padStart(2, '0') }s`;
  }
  if (s < 86400) {
    return `${ Math.floor(s / 3600) }h ${ String(Math.floor(s / 60) % 60).padStart(2, '0') }m`;
  }

  return `${ Math.floor(s / 86400) }d ${ Math.floor(s / 3600) % 24 }h`;
}

/** A row's cost: `$1.82≈` from its usage at a list price, else its tokens, else nothing. */
export function costText(row) {
  if (row?.usd !== null && row?.usd !== undefined && Number.isFinite(row.usd) && row.usd > 0) {
    return `$${ row.usd.toFixed(2) }${ row.usdEstimated ? '≈' : '' }`;
  }
  const t = Number(row?.tokens) || 0;

  if (!t) {
    return '';
  }

  return t >= 1_000_000 ? `${ (t / 1_000_000).toFixed(1) }M tok` : t >= 1000 ? `${ Math.round(t / 1000) }k tok` : `${ t } tok`;
}

/** A row's tokens, for a tooltip beside its estimate. */
export function tokensTitle(row) {
  const t = Number(row?.tokens) || 0;

  return t ? `${ t.toLocaleString('en-US') } tokens${ row?.usdEstimated ? ', priced at list rates (an estimate)' : '' }` : '';
}

/* ── One subagent's own transcript ─────────────────────────────────────────────────────────── */

/** What is known of one subagent from its own transcript: plain data, kept between reads. */
export function newFold() {
  return {
    startedAt: '', lastAt: '', model: '', assistant: 0, toolUses: 0, tokens: 0, usd: 0, priced: true,
    msgId: '', msgTokens: 0, msgUsd: 0,
    pending: {}, activity: null, text: '', endTurn: false, apiError: '', peer: null,
    // When it was last given something new to do after it had answered: a resume by SendMessage.
    resumedAt: '',
    // Replies seen in the history (the backfill), to tell a resume there from the first prompt; and
    // the first time the follower saw, which is where its time runs from until the history is read.
    histReplies: 0, windowFrom: '',
  };
}

/** The text of a message's content, string or blocks. */
function contentText(content) {
  if (typeof content === 'string') {
    return content;
  }

  return Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text || '').join('\n') : '';
}

/**
 * One line of a subagent's transcript, folded in.
 *
 * `history` is a line from before where the follower started (agents-api's backfill): it counts
 * toward the tokens, the tools and the start, and says nothing about what is happening now.
 *
 * @param {object} fold newFold's shape; changed in place and returned.
 * @param {string|object} line A JSONL line or the parsed entry.
 * @param {{ history?: boolean }} [how]
 */
export function foldLine(fold, line, how = {}) {
  let e = line;

  if (typeof line === 'string') {
    if (!line.trim()) {
      return fold;
    }
    try {
      e = JSON.parse(line);
    } catch {
      e = how.history ? null : partialLine(line);
    }
  }
  if (!e || typeof e !== 'object') {
    return fold;
  }
  const at = typeof e.timestamp === 'string' ? e.timestamp : '';

  if (at && (!fold.startedAt || at < fold.startedAt)) {
    fold.startedAt = at;
  }
  if (how.history) {
    if (e.type === 'assistant') {
      countUsage(fold, e);
      fold.histReplies++;
      for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (b?.type === 'tool_use') {
          fold.toolUses++;
        }
      }
    } else if (e.type === 'user' && fold.histReplies > 0 && at > fold.resumedAt && isResume(e)) {
      // A resume before where the follower began: a day-old agent resumed an hour ago ran for an hour.
      fold.resumedAt = at;
    }

    return fold;
  }
  if (at && (!fold.windowFrom || at < fold.windowFrom)) {
    fold.windowFrom = at;
  }
  if (at && at > fold.lastAt) {
    fold.lastAt = at;
  }

  const blocks = Array.isArray(e.message?.content) ? e.message.content : [];

  if (e.type === 'assistant') {
    fold.assistant++;
    fold.model = e.message?.model && e.message.model !== '<synthetic>' ? e.message.model : fold.model;
    countUsage(fold, e);
    if (e.isApiErrorMessage) {
      fold.apiError = plainLine(contentText(e.message?.content)) || 'API error';

      return fold;
    }
    fold.apiError = '';
    for (const b of blocks) {
      if (b?.type === 'tool_use') {
        const label = toolLabel(b.name, b.input || {});

        fold.toolUses++;
        fold.pending[b.id] = { label, at };
        fold.activity = { label, since: at };
        fold.endTurn = false;
        if (b.name === 'SendMessage' && b.input?.to) {
          fold.peer = { dir: 'to', who: String(b.input.to), at };
        }
      } else if (b?.type === 'text' && String(b.text || '').trim()) {
        fold.text = plainLine(b.text);
        if (!Object.keys(fold.pending).length) {
          fold.activity = { label: firstSentence(b.text), since: at };
        }
      }
    }
    if (e.message?.stop_reason === 'end_turn' && !Object.keys(fold.pending).length) {
      fold.endTurn = true;
    }
  } else if (e.type === 'user') {
    for (const b of blocks) {
      if (b?.type === 'tool_result' && fold.pending[b.tool_use_id]) {
        delete fold.pending[b.tool_use_id];
      }
    }
    const said = contentText(e.message?.content);
    const from = /<(?:agent|teammate)-message\s+from="([^"]+)"/.exec(said)?.[1];

    if (from) {
      fold.peer = { dir: 'from', who: from, at };
    }
    // Words, not a tool's result, after it had already answered: it was resumed, and its time runs from here.
    if ((fold.assistant > 0 || fold.histReplies > 0) && at > fold.resumedAt && isResume(e)) {
      fold.resumedAt = at;
    }
    // Something new to answer: a result, or a message. Not finished until it says so again.
    if (blocks.some((b) => b?.type === 'tool_result') || said.trim()) {
      fold.endTurn = false;
      const open = Object.values(fold.pending).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];

      fold.activity = open ? { label: open.label, since: open.at } : fold.activity;
    }
  }

  return fold;
}

/** A JSON string's contents from where a pattern found it, unescaped as far as it goes. */
function jsonString(raw) {
  try {
    return JSON.parse(`"${ raw.replace(/\\?$/, '') }"`);
  } catch {
    return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
}

/**
 * An assistant line cut short - chat-read.mjs's tails stop at 3000 characters, and most lines
 * with a tool call are longer - read for the little a row needs: the tool and what it said it was
 * for, or the first words of a reply. Null for anything else.
 */
function partialLine(line) {
  // `"type":"assistant"` is near the end of claude's line, past where it was cut; the message's role is near its start.
  if (!/"type":"assistant"|"role":"assistant"/.test(line)) {
    return null;
  }
  const tool = /"type":"tool_use","id":"([^"]+)","name":"([^"]+)","input":\{([\s\S]*)/.exec(line);
  const text = /"type":"text","text":"((?:[^"\\]|\\.)*)/.exec(line);
  const content = [];

  if (tool) {
    const input = {};

    for (const key of ['description', 'command', 'file_path', 'pattern', 'url', 'query', 'prompt', 'to', 'skill']) {
      const found = new RegExp(`"${ key }":"((?:[^"\\\\]|\\\\.)*)`).exec(tool[3]);

      if (found) {
        input[key] = jsonString(found[1]);
      }
    }
    content.push({
      type: 'tool_use', id: tool[1], name: tool[2], input,
    });
  } else if (text) {
    content.push({ type: 'text', text: jsonString(text[1]) });
  }

  // Cut inside its thinking: it is an assistant line all the same, and what it is doing is thinking.
  if (!content.length && /"type":"thinking"/.test(line)) {
    content.push({ type: 'text', text: 'Thinking' });
  }

  return { type: 'assistant', timestamp: /"timestamp":"([^"]+)"/.exec(line)?.[1] || '', message: { content } };
}

/** A user line that gives the agent something new to do: words (a prompt, a SendMessage), not a tool's result. */
function isResume(e) {
  const content = e.message?.content;

  if (e.isMeta) {
    return false;
  }

  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) {
    return false;
  }

  return !!contentText(content).trim();
}

/** The lines a claude backfill reads: replies, for their usage, and words to it, for a resume. Not tools' results. */
export function claudeHistoryLine(line) {
  return line.includes('"type":"assistant"') || (line.includes('"type":"user"') && !line.includes('"tool_use_id"'));
}

/**
 * A message's usage, counted once. claude writes an assistant message as a line per content block,
 * each repeating the message's usage, so a line with the message id just counted replaces what that
 * message added rather than adding to it.
 */
function countUsage(fold, e) {
  const usage = e.message?.usage;

  if (!usage) {
    return;
  }
  const id = e.message?.id || '';
  const tokens = tokensOf(usage);
  const usd = usdOf(usage, e.message?.model);

  if (usd === null && tokens) {
    fold.priced = false;
  }
  if (id && id === fold.msgId) {
    fold.tokens += tokens - fold.msgTokens;
    fold.usd += (usd || 0) - fold.msgUsd;
  } else {
    fold.tokens += tokens;
    fold.usd += usd || 0;
  }
  fold.msgId = id;
  fold.msgTokens = tokens;
  fold.msgUsd = usd || 0;
}

/* ── One agy subagent's own transcript ─────────────────────────────────────────────────────── */

/** agy's tools by what they do, for a row: "Run: npm test", not "run_command: npm test". */
const AGY_TOOL = {
  run_command: 'Run', read_file: 'Read', view_file: 'Read', write_to_file: 'Write', replace_file_content: 'Edit', multi_replace_file_content: 'Edit',
  grep_search: 'Search', find_by_name: 'Find', list_dir: 'List', send_message: 'Message', invoke_subagent: 'Agent', read_url_content: 'Fetch', search_web: 'Search',
};

/** An agy tool call as a row says it: its kind, and the argument that names what it works on. */
export function agyToolLabel(name, args = {}) {
  const tool = AGY_TOOL[name] || String(name || 'Tool').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

  return toolLabel(tool, {
    description: args.Description || args.Summary, command: args.CommandLine, file_path: args.AbsolutePath || args.Path || args.TargetFile,
    query: args.Query, url: args.Url, prompt: args.Role || args.Prompt, subject: args.Message,
  });
}

/**
 * One step of an agy subagent's transcript, folded in: its first and last `created_at`, the tokens
 * and estimated cost of each reply (`cost` is agy's per-step estimate, agent-conversations.mjs's
 * agyStepCostUsd, handed in), its tool calls, and what it is doing now. agy has no per-subagent
 * total, so this is the only place one comes from.
 */
export function agyFoldLine(fold, line, cost = () => 0, how = {}) {
  let e = line;

  if (typeof line === 'string') {
    try {
      e = JSON.parse(line);
    } catch {
      return fold;
    }
  }
  if (!e || typeof e !== 'object') {
    return fold;
  }
  const at = typeof e.created_at === 'string' ? e.created_at : '';

  if (at && (!fold.startedAt || at < fold.startedAt)) {
    fold.startedAt = at;
  }
  const reply = e.type === 'PLANNER_RESPONSE' || e.type === 'CHECKPOINT';
  const calls = Array.isArray(e.tool_calls) ? e.tool_calls : [];

  if (reply) {
    fold.tokens += ['input_tokens', 'cache_read_tokens', 'output_tokens'].reduce((n, k) => n + (Math.max(0, Number(e[k]) || 0)), 0);
    fold.usd += Number(cost(e)) || 0;
    fold.toolUses += calls.length;
  }
  if (how.history) {
    return fold;
  }
  if (at && at > fold.lastAt) {
    fold.lastAt = at;
  }
  if (e.type === 'PLANNER_RESPONSE') {
    fold.assistant++;
    fold.model = e.model || fold.model;
    if (calls.length) {
      const last = calls[calls.length - 1];

      fold.activity = { label: agyToolLabel(last.name, last.args || {}), since: at };
    } else if (typeof e.content === 'string' && e.content.trim()) {
      fold.activity = { label: firstSentence(e.content), since: at };
    }
    if (typeof e.content === 'string' && e.content.trim()) {
      fold.text = plainLine(e.content);
    }
  }

  return fold;
}

/* ── The main transcript: launches, notifications, stops ──────────────────────────────────── */

/** What the main transcript says about the work it started, gathered as lines go by. */
export function newLedger() {
  return {
    launches: {}, byAgent: {}, notes: {}, stops: {}, events: {}, turnAt: '',
  };
}

/** The text of a `<tag>` in a notification, or ''. */
function tagOf(text, name) {
  return new RegExp(`<${ name }>([\\s\\S]*?)</${ name }>`).exec(text)?.[1]?.trim() || '';
}

/**
 * One `<task-notification>`, taken apart: whose it is, how it ended, and what it reported.
 * Null for text that is not one, and for a Monitor's event, which says the monitor is still going.
 */
export function notificationOf(text, at = '') {
  return notificationsOf(text, at).find((n) => n.status) || null;
}

/**
 * Every task a text's `<task-notification>`s name, one entry each: a notice can carry several, and one notice can
 * name several tasks that ended together (review round 1, 1), each taking that notice's status. A Monitor's event has
 * no status, and is kept with `status: ''`: the monitor spoke, and is still going.
 */
export function notificationsOf(text, at = '') {
  const s = String(text || '');
  const out = [];

  for (let start = s.indexOf('<task-notification>'); start >= 0; start = s.indexOf('<task-notification>', start + 1)) {
    const end = s.indexOf('</task-notification>', start);
    const body = s.slice(start, end < 0 ? undefined : end);
    const status = tagOf(body, 'status').toLowerCase();
    const usage = tagOf(body, 'usage');
    const ids = [...body.matchAll(/<task-id>([\s\S]*?)<\/task-id>/g)].map((m) => m[1].trim()).filter(Boolean);

    for (const id of new Set(ids)) {
      out.push({
        id,
        toolUseId:  ids.length === 1 ? tagOf(body, 'tool-use-id') : '',
        status,
        summary:    tagOf(body, 'summary'),
        result:     tagOf(body, 'result'),
        outputFile: ids.length === 1 ? tagOf(body, 'output-file') : '',
        tokens:     ids.length === 1 ? Number(tagOf(usage, 'subagent_tokens') || tagOf(usage, 'total_tokens')) || 0 : 0,
        toolUses:   ids.length === 1 ? Number(tagOf(usage, 'tool_uses')) || 0 : 0,
        durationMs: ids.length === 1 ? Number(tagOf(usage, 'duration_ms')) || 0 : 0,
        at,
      });
    }
  }

  return out;
}

/**
 * claude's own bookkeeping, never a turn: `api-request` and `api-request-blob` carry what was sent to the model, which
 * replays earlier tool calls and results with no time of their own (review round 1, 1), and the file history.
 */
const LEDGER_SKIPS = /^(?:api-request|file-history|data-flow)/;

/** The id a tool's result gave the work it started: an agent's `agentId:`, a shell's or a Monitor's task. */
function startedId(text) {
  return /agentId:\s*([0-9a-z]{8,})/i.exec(text)?.[1]
    || /running in background with ID:\s*([0-9a-z]+)/i.exec(text)?.[1]
    || /Monitor started \(task ([0-9a-z]+)/i.exec(text)?.[1]
    || '';
}

/** Whether a user line is the person's own prompt, which starts a turn. */
function isPrompt(e, said) {
  if (e.type !== 'user' || e.isMeta || e.isSidechain || e.toolUseResult) {
    return false;
  }
  if (Array.isArray(e.message?.content) && e.message.content.some((b) => b?.type === 'tool_result')) {
    return false;
  }
  if ((e.origin?.kind && e.origin.kind !== 'human') || e.promptSource === 'agent' || e.promptSource === 'system') {
    return false;
  }

  return !!said.trim() && !/^\s*<(?:task-notification|system-reminder|agent-message|cross-session-message|teammate-message|local-command|command-name|bash-)/.test(said);
}

/**
 * One line of the main transcript, folded into the ledger: an Agent or Task call (a subagent), a
 * Bash run in the background or a Monitor (background work), the result that named each one's id,
 * a TaskStop or KillShell, and every notification - wherever claude put it, in a user line, a queued
 * command or a queue operation, all of which say the same one once.
 */
export function ledgerLine(ledger, line) {
  let e = line;

  if (typeof line === 'string') {
    if (!/task-notification|"tool_use"|"tool_result"|"type":"user"/.test(line) || /^\{"type":"(?:api-request|file-history|data-flow)/.test(line)) {
      return ledger;
    }
    try {
      e = JSON.parse(line);
    } catch {
      return ledger;
    }
  }
  if (!e || typeof e !== 'object' || LEDGER_SKIPS.test(String(e.type || ''))) {
    return ledger;
  }
  const at = typeof e.timestamp === 'string' ? e.timestamp : '';
  const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
  const said = typeof e.message?.content === 'string' ? e.message.content : contentText(blocks) || e.attachment?.prompt || e.content || '';

  if (isPrompt(e, typeof said === 'string' ? said : '') && at > ledger.turnAt) {
    ledger.turnAt = at;
  }
  if (typeof said === 'string' && said.includes('<task-notification>')) {
    for (const note of notificationsOf(said, at)) {
      if (!note.status) {
        // A Monitor's event: it is still going, as of now.
        ledger.events = ledger.events || {};
        if (at > (ledger.events[note.id] || '')) {
          ledger.events[note.id] = at;
        }
        continue;
      }
      const held = ledger.notes[note.id];

      // The same notification, said again in another record: the first one's time stands.
      if (!held || held.status !== note.status || held.durationMs !== note.durationMs || held.result !== note.result) {
        ledger.notes[note.id] = { ...note, count: (held?.count || 0) + 1 };
      }
    }
  }
  for (const b of blocks) {
    if (b?.type === 'tool_use') {
      const input = b.input || {};
      const was = ledger.launches[b.id];

      if (was) {
        // The same call said again (a copy, or a record with no time of its own): what was learned of it stands.
        was.at = was.at || at;
      } else if (b.name === 'Agent' || b.name === 'Task') {
        ledger.launches[b.id] = {
          toolUseId: b.id, kind: 'agent', at, name: String(input.name || ''), description: String(input.description || ''),
          type: String(input.subagent_type || ''), background: !!input.run_in_background, id: '', answered: false,
        };
      } else if ((b.name === 'Bash' && input.run_in_background) || b.name === 'Monitor') {
        ledger.launches[b.id] = {
          toolUseId: b.id, kind: b.name === 'Monitor' ? 'monitor' : 'shell', at, name: plainLine(input.description || input.command, 80),
          description: plainLine(input.command || input.description, 200), type: b.name === 'Monitor' ? 'Monitor' : 'shell', background: true, id: '',
          answered: false, timeoutMs: Number(input.timeout_ms) || 0,
        };
      } else if ((b.name === 'TaskStop' || b.name === 'KillShell' || b.name === 'KillBash') && (input.task_id || input.shell_id)) {
        const id = String(input.task_id || input.shell_id);

        ledger.stops[id] = ledger.stops[id] && (!at || ledger.stops[id] < at) ? ledger.stops[id] : at;
      }
    } else if (b?.type === 'tool_result' && ledger.launches[b.tool_use_id]) {
      const id = startedId(contentText(Array.isArray(b.content) ? b.content : [{ type: 'text', text: String(b.content || '') }]));

      // Answered: a call whose answer named no id started nothing (refused, or failed before it ran).
      ledger.launches[b.tool_use_id].answered = true;
      if (id) {
        ledger.launches[b.tool_use_id].id = id;
        ledger.byAgent[id] = b.tool_use_id;
      }
    }
  }

  return ledger;
}

/* ── Rows ──────────────────────────────────────────────────────────────────────────────────── */

/**
 * A row's state, first match wins (spec 2.3):
 *
 *   1. stopped: a notification that says killed or stopped, a TaskStop on the id, or agy's KILLED;
 *   2. failed: a notification that says failed, or the last assistant line an API error;
 *   3. waiting: a permission or question hook naming this agent;
 *   4. working: a tool call with no result yet, or a write in the last minute - including one
 *      after the last notification, which is the agent resumed;
 *   5. done: a completed notification, or meta's `finished`; failing those, a finished reply with
 *      nothing pending and a minute of quiet;
 *   6. starting: a transcript with no reply in it yet.
 *
 * A notification only counts while nothing was written after it: an agent resumed by SendMessage
 * notifies again when it stops again.
 */
export function rowState({
  fold, note, stopAt = '', waiting = false, finished = false, killed = false, exists = true, tailOnly = false,
}, now) {
  const last = fold?.lastAt || '';
  const fresh = (at) => !last || !at || at >= last;
  const quiet = last ? now - Date.parse(last) : Infinity;
  // A fold made from one last line (the page's, before agents-api sends rows) cannot see the result
  // that may have followed its tool call: the call counts as running only while the file is being
  // written to, and past that the row is taken as over.
  const pending = fold && Object.keys(fold.pending).length > 0 && (!tailOnly || quiet < GONE_MS);

  if (tailOnly && !pending && quiet >= GONE_MS && !killed && !(note && fresh(note.at))) {
    return stopAt && fresh(stopAt) ? 'stopped' : 'done';
  }

  if (killed || (note && (note.status === 'killed' || note.status === 'stopped') && fresh(note.at)) || (stopAt && fresh(stopAt) && !(note?.status === 'completed' && fresh(note.at)))) {
    return 'stopped';
  }
  if ((note?.status === 'failed' && fresh(note.at)) || fold?.apiError) {
    return 'failed';
  }
  if (waiting) {
    return 'waiting';
  }
  if (note && fresh(note.at) && note.status === 'completed') {
    return 'done';
  }
  if (pending || quiet < QUIET_MS) {
    return fold && !fold.assistant && !pending && exists ? 'starting' : 'working';
  }
  if (finished || fold?.endTurn) {
    return 'done';
  }
  if (!fold || !fold.assistant) {
    return note || !exists ? 'done' : 'starting';
  }

  return quiet > GONE_MS ? 'done' : 'working';
}

/**
 * Every row, from what is known about each one.
 *
 * @param {object} known
 * @param {'claude'|'agy'} [known.cli]
 * @param {{ id: string, meta?: object, fold?: object, exists?: boolean, killed?: boolean, name?: string, status?: string, failed?: string, report?: string }[]} known.subs
 *   Each subagent: its `.meta.json` (claude), its fold, and what agy's own files say.
 * @param {ReturnType<typeof newLedger>} [known.ledger] The main transcript's launches and notifications.
 * @param {Record<string, boolean>} [known.waits] Agent ids a permission or question hook names.
 * @param {number} now
 */
export function subagentRows({ cli = 'claude', subs = [], ledger = newLedger(), waits = {} }, now) {
  const rows = [];
  const seen = new Set();

  for (const s of subs) {
    if (!s?.id || seen.has(s.id)) {
      continue;
    }
    seen.add(s.id);
    const meta = s.meta || {};
    const launchId = meta.toolUseId || ledger.byAgent[s.id] || '';
    const launch = ledger.launches[launchId] || null;
    const note = ledger.notes[s.id] || null;
    const fold = s.fold || null;
    const description = plainLine(meta.description || launch?.description || s.description || '', 200);
    const name = plainLine(meta.name || launch?.name || s.name || description || s.id.slice(0, 8), 80);
    let state = rowState({
      fold, note, stopAt: ledger.stops[s.id], waiting: !!waits[s.id], finished: !!meta.finished, killed: !!s.killed, exists: s.exists !== false, tailOnly: !!s.tailOnly,
    }, now);

    // agy says it in its own status and its own notes: these stand over the guess from timestamps.
    if (cli === 'agy' && !s.killed) {
      const recent = !!fold?.lastAt && now - Date.parse(fold.lastAt) < QUIET_MS;

      if (s.failed) {
        state = 'failed';
      } else if (s.status === 'running') {
        state = 'working';
      } else if (s.status === 'completed') {
        state = 'done';
      } else if (s.report || fold?.endTurn) {
        state = recent ? 'working' : 'done';
      }
    }
    // A fold made from one last line knows when that line was written, not when the agent started.
    const startedAt = (s.tailOnly ? launch?.at : fold?.startedAt || launch?.at) || '';
    const ended = state === 'done' || state === 'failed' || state === 'stopped';
    const endedAt = ended ? (s.endedAt || (note?.at && note.at >= (fold?.lastAt || '') ? note.at : fold?.lastAt || note?.at || '')) : '';
    const durationMs = ended && note?.durationMs && note.at >= (fold?.lastAt || '') ? note.durationMs : 0;
    // One last line's usage is not what an agent cost: a row made from a tail says only what its notification counted.
    const tokens = s.tailOnly ? note?.tokens || 0 : Math.max(fold?.tokens || 0, note?.tokens || 0);
    const priced = !s.tailOnly && !!fold && fold.priced && fold.usd > 0;
    const result = note?.result || s.report || (state === 'done' && fold?.text) ? {
      summary: plainLine(note?.result || s.report || fold?.text || ''), full: note?.result || s.report || '', outputFile: note?.outputFile || '',
    } : null;

    rows.push({
      id:          s.id,
      cli,
      kind:        'agent',
      name,
      description,
      type:        String(meta.agentType || launch?.type || s.type || ''),
      parentId:    meta.parentAgentId || '',
      depth:       Number(meta.spawnDepth) || 1,
      launchId,
      state,
      activity:    state === 'working' || state === 'waiting' ? activityOf(fold, s) : null,
      startedAt,
      // What its time is counted from: its last resume, else its start. A day-old agent resumed a
      // minute ago has been at it for a minute, not a day (pm-cli read 22h 51m).
      // Until the history before the follower's window has been read, a resume in it is not known:
      // its time runs from the first line seen rather than from the day it started.
      runFrom:     [
        fold?.resumedAt && fold.resumedAt > startedAt ? fold.resumedAt : s.partial && fold?.windowFrom ? fold.windowFrom : startedAt,
        // Working again after it said it had finished: resumed since, whatever else is known.
        isLiveState(state) && note?.at && note.at > startedAt ? note.at : '',
      ].reduce((a, b) => (b > a ? b : a), ''),
      endedAt,
      durationMs,
      tokens,
      usd:         priced ? fold.usd : null,
      usdEstimated: priced,
      toolUses:    Math.max(fold?.toolUses || 0, note?.toolUses || 0),
      result,
      error:       state === 'failed' ? plainLine(s.failed || fold?.apiError || note?.result || note?.summary || 'Failed') : '',
      peer:        fold?.peer || null,
      lastAt:      fold?.lastAt || '',
    });
  }

  // Background shells and Monitors: claude's own work running beside the turn, said as rows too.
  for (const launch of Object.values(ledger.launches)) {
    if (launch.kind === 'agent' || !launch.id || seen.has(launch.id)) {
      continue;
    }
    seen.add(launch.id);
    const note = ledger.notes[launch.id];
    const stopAt = ledger.stops[launch.id];
    const spoke = launch.kind === 'monitor' ? ledger.events?.[launch.id] : '';
    const expired = launchExpired(launch, now) || (!!spoke && now - Date.parse(spoke) > MONITOR_QUIET_MS);
    const state = stopAt || note?.status === 'killed' || note?.status === 'stopped' ? 'stopped'
      : note?.status === 'failed' ? 'failed' : note || (expired && launch.kind === 'monitor') ? 'done' : expired ? 'stopped' : 'working';

    rows.push({
      id: launch.id, cli, kind: launch.kind, name: launch.name || launch.type, description: launch.description, type: launch.type, parentId: '', depth: 1,
      launchId: launch.toolUseId, state, activity: state === 'working' ? { label: launch.kind === 'monitor' ? 'Watching' : 'Running', since: launch.at } : null,
      startedAt: launch.at, endedAt: note?.at || stopAt || '', durationMs: note?.durationMs || 0, tokens: 0, usd: null, usdEstimated: false, toolUses: 0,
      result: note ? { summary: plainLine(note.summary || note.result), full: note.result || '', outputFile: note.outputFile || '' } : null,
      error: state === 'failed' ? plainLine(note?.summary || 'Failed') : '', peer: null, lastAt: note?.at || launch.at,
    });
  }

  return nest(rows);
}

/** A row as it goes on the wire, a tmux read's or a structured chat's: a report's whole text is the page's to fold, cut to a few lines. */
export function wireRow(row) {
  return row.result ? { ...row, result: { ...row.result, full: String(row.result.full || '').slice(0, 1500) } } : row;
}

/**
 * Whether background work has had its time: a Monitor ends at its timeout; anything with no word for hours most likely
 * ended with its pane. One with no time of its own (known only from a record that replays it) cannot be dated, and has.
 */
function launchExpired(launch, now) {
  const age = now - Date.parse(launch.at || '');

  if (!Number.isFinite(age)) {
    return true;
  }

  return launch.kind === 'monitor' ? age > (launch.timeoutMs || 30 * 60_000) : age > 6 * 3600_000;
}

/**
 * How long a Monitor that has spoken counts as going with no further word: one that ends by itself says so only rarely
 * (review round 1, 1: 2 of 52), and a wait-until monitor ends with its one event.
 */
export const MONITOR_QUIET_MS = 10 * 60_000;

/**
 * How much of what the main agent started in the background is still going, by its own transcript (the ledger): a
 * shell or a Monitor, or a subagent started with `run_in_background`, with no notification, no TaskStop and not past
 * its time (launchExpired, as the strip draws them). What was started before `since` (when this claude started) went
 * with the claude before it. A conversation whose main agent stopped with any of it going reads `working`
 * (agent-conversations.mjs foldConversation; assistant-cards-brief spec v1, 3).
 */
export function backgroundLive(ledger, now, since = 0) {
  let live = 0;

  for (const launch of Object.values(ledger?.launches || {})) {
    // Started: its answer named the work's id, or it is still waiting for that answer (a call a moment old). The chat's
    // strip draws only what has an id; a call answered without one started nothing. A stop counts even known only from
    // a record with no time of its own.
    const started = launch.id || (!launch.answered && now - (Date.parse(launch.at || '') || 0) < 2 * 60_000);
    const spoke = launch.kind === 'monitor' && launch.id ? ledger.events?.[launch.id] : '';

    if (!launch.background || !started || (Date.parse(launch.at || '') || 0) < since || (launch.id && (ledger.notes[launch.id] || Object.hasOwn(ledger.stops, launch.id))) || launchExpired(launch, now)) {
      continue;
    }
    if (spoke && now - Date.parse(spoke) > MONITOR_QUIET_MS) {
      continue;
    }
    live++;
  }

  return live;
}

/** What a working row is doing now: the tool running, or what it last said, with the latest message to or from a peer standing in for both. */
function activityOf(fold, s) {
  const act = fold?.activity || (s.activity ? { label: plainLine(s.activity), since: fold?.lastAt || '' } : null);

  if (fold?.peer && (!act || fold.peer.at >= act.since)) {
    return { label: `${ fold.peer.dir === 'to' ? '→' : '←' } ${ fold.peer.who }`, since: fold.peer.at };
  }

  return act && act.label ? act : null;
}

/**
 * Each row's parent, and its children's count: a depth-2 agent (a fork or an Explore agent started
 * by a subagent) is listed under the agent that started it, which meta's `parentAgentId` names, or,
 * failing that, the subagent whose Agent call meta's `toolUseId` is.
 */
function nest(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));

  for (const r of rows) {
    r.children = 0;
  }
  for (const r of rows) {
    if (r.parentId && byId.has(r.parentId)) {
      byId.get(r.parentId).children++;
    } else {
      r.parentId = r.depth > 1 ? r.parentId : '';
    }
  }

  return rows;
}

/* ── What each surface draws ───────────────────────────────────────────────────────────────── */

const URGENT = { waiting: 0, failed: 1 };

/** Whether a row is still going: what the strip and the chip's "working" count. */
export function isLive(row) {
  return row.state === 'working' || row.state === 'starting' || row.state === 'waiting';
}

/** Longest running first: what has been going longest is the one most worth a look. */
function byStart(a, b) {
  return String(a.startedAt || '9').localeCompare(String(b.startedAt || '9'));
}

/** Most recently ended first. */
function byEnd(a, b) {
  return String(b.endedAt || b.lastAt || '').localeCompare(String(a.endedAt || a.lastAt || ''));
}

/**
 * The one status line above the composer: everything said once (design consult, section 6).
 * `Waiting on 6 subagents · 22 done · Designer consult, Rebuild the Pull…` while the CLI's own turn
 * is over, `6 subagents working · …` while it is not; `28 subagents · all done` when nothing is going.
 *
 * @param {object[]} rows
 * @param {boolean} waiting Whether the CLI itself is idle, waiting on them.
 * @returns {{ text: string, live: number }}
 */
export function stripLine(rows, waiting = false) {
  const live = rows.filter(isLive);
  const count = (state) => rows.filter((r) => r.state === state).length;
  const agents = rows.every((r) => r.kind === 'agent');
  const noun = (n) => `${ agents ? 'subagent' : 'task' }${ n === 1 ? '' : 's' }`;
  const clip = (str) => (str.length > 18 ? `${ str.slice(0, 17).trimEnd() }…` : str);
  const extra = [count('done') && `${ count('done') } done`, count('failed') && `${ count('failed') } failed`, count('waiting') && `${ count('waiting') } ${ count('waiting') === 1 ? 'needs' : 'need' } you`];

  if (!live.length) {
    return { text: [`${ rows.length } ${ noun(rows.length) }`, count('done') === rows.length ? 'all done' : '', ...extra.slice(count('done') === rows.length ? 1 : 0)].filter(Boolean).join(' · '), live: 0 };
  }
  const names = [...live].sort((a, b) => ((URGENT[a.state] ?? 9) - (URGENT[b.state] ?? 9)) || byStart(a, b)).slice(0, 2).map((r) => clip(r.name));

  return {
    text: [waiting ? `Waiting on ${ live.length } ${ noun(live.length) }` : `${ live.length } ${ noun(live.length) } working`, ...extra, names.join(', ')].filter(Boolean).join(' · '),
    live: live.length,
  };
}

/**
 * The status line's list, opened: what needs you, then what is working (longest running first), then
 * what is done and stopped (most recent first). What ended before this turn is the panel's.
 */
export function stripList(rows, turnAt = '') {
  return panelOf(rows, { doneShown: Infinity, turnAt }).filter((s) => s.key !== 'earlier').flatMap((s) => s.rows);
}

/**
 * The panel's sections: Needs you (waiting, failed), Working (longest running first), Done (most
 * recent first, `doneShown` of them), Stopped, and Earlier - what ended before the current turn
 * began, folded. Children follow their parent within a section. `filter` keeps the rows whose name,
 * type or state word contains it.
 *
 * @returns {{ key: string, title: string, rows: object[], hidden: number, folded: boolean }[]}
 */
export function panelOf(rows, { filter = '', doneShown = 5, turnAt = '' } = {}) {
  const want = String(filter || '').trim().toLowerCase();
  const kept = want ? rows.filter((r) => [r.name, r.type, r.description, STATE_WORD[r.state], r.kind].some((v) => String(v || '').toLowerCase().includes(want))) : rows;
  const earlier = (r) => !!turnAt && !isLive(r) && r.state !== 'waiting' && (r.endedAt || r.lastAt || r.startedAt || '') < turnAt;
  const withChildren = (list) => {
    const ids = new Set(list.map((r) => r.id));
    const top = list.filter((r) => !r.parentId || !ids.has(r.parentId));
    const out = [];

    for (const r of top) {
      out.push(r);
      out.push(...list.filter((c) => c.parentId === r.id));
    }

    return out;
  };
  const needs = kept.filter((r) => (r.state === 'waiting' || r.state === 'failed') && !earlier(r));
  const working = kept.filter((r) => r.state === 'working' || r.state === 'starting').sort(byStart);
  const done = kept.filter((r) => r.state === 'done' && !earlier(r)).sort(byEnd);
  const stopped = kept.filter((r) => r.state === 'stopped' && !earlier(r)).sort(byEnd);
  const before = kept.filter((r) => earlier(r) && r.state !== 'waiting').sort(byEnd);

  return [
    { key: 'needs', title: 'Needs you', rows: withChildren(needs), hidden: 0, folded: false },
    { key: 'working', title: 'Working', rows: withChildren(working), hidden: 0, folded: false },
    { key: 'done', title: 'Done', rows: withChildren(done).slice(0, doneShown), hidden: Math.max(0, done.length - doneShown), folded: false },
    { key: 'stopped', title: 'Stopped', rows: withChildren(stopped), hidden: 0, folded: true },
    { key: 'earlier', title: 'Earlier', rows: withChildren(before), hidden: 0, folded: true },
  ].filter((s) => s.rows.length || s.hidden);
}

/** A panel this long gets a filter field. */
export const FILTER_FROM = 15;

/** Line 2 of a row: what it is doing, what it produced, or why it failed. */
export function rowDetail(row, now) {
  if (row.state === 'failed') {
    return row.error;
  }
  if (row.state === 'done' || row.state === 'stopped') {
    return row.result?.summary || (row.state === 'stopped' ? 'Stopped before it finished' : '');
  }
  if (row.activity?.label) {
    const since = row.activity.since ? Date.parse(row.activity.since) : NaN;

    return Number.isFinite(since) && now - since >= 60_000 ? `${ row.activity.label } · ${ elapsedText(now - since) }` : row.activity.label;
  }

  return '';
}

/** How long a row has run: its notification's duration once it ended, else from its start. */
export function rowElapsed(row, now) {
  if (row.durationMs) {
    return elapsedText(row.durationMs);
  }
  const from = Date.parse(row.runFrom || row.startedAt || '');
  const to = row.endedAt ? Date.parse(row.endedAt) : now;

  // Nothing rather than "0s" for an end whose start is not known.
  return Number.isFinite(from) && Number.isFinite(to) && to > from ? elapsedText(to - from) : '';
}

/** The type chip: nothing for the default kind of agent. */
export function typeChip(row) {
  const t = String(row.type || '');

  return !t || t === 'general-purpose' ? '' : t;
}

/**
 * What a polite live region says as rows end, batched: rows that changed to done or failed since
 * the last time, said once. Ten finishing at once are one sentence.
 */
export function endedSince(before, rows) {
  const ended = rows.filter((r) => (r.state === 'done' || r.state === 'failed') && before[r.id] && before[r.id] !== r.state && isLiveState(before[r.id]));

  if (!ended.length) {
    return '';
  }
  const failed = ended.filter((r) => r.state === 'failed');
  const done = ended.filter((r) => r.state === 'done');
  const say = (list, word) => (list.length === 1 ? `${ list[0].name } ${ word }` : list.length ? `${ list.length } subagents ${ word }` : '');

  return [say(done, 'finished'), say(failed, 'failed')].filter(Boolean).join('; ');
}

function isLiveState(state) {
  return state === 'working' || state === 'starting' || state === 'waiting';
}

/* ── agy ───────────────────────────────────────────────────────────────────────────────────── */

/**
 * agy's rows' facts, from what the page already has: each subagent file's role (the tail's name,
 * which chat-read.mjs suffixes " (stopped)" for a KILLED descriptor), its last step, agy's title
 * status (`subagents[{name, role, status}]`, once the release that records it is in), and the
 * parent's own notes ("Subagent X failed: …", "X went idle", "Report from X").
 *
 * @param {{ id: string, name: string, at: number, last?: string }[]} tails
 * @param {{ name?: string, role?: string, status?: string }[]} status
 * @param {{ text: string, detail?: string }[]} notes The parent's notes, as the chat draws them (agent-clis.mjs).
 */
export function agySubs(tails, status = [], notes = [], launches = {}) {
  return tails.map((t) => {
    const killed = / \(stopped\)$/.test(t.name || '');
    const role = String(t.name || '').replace(/ \(stopped\)$/, '') || t.id.slice(0, 8);
    const said = status.find((s) => s.role === role || s.name === role || s.name === t.id);
    const mine = (re) => [...notes].reverse().map((n) => ({ n, m: re.exec(String(n?.text || '')) })).find(({ m }) => m && m[1].trim() === role);
    const failed = mine(/^Subagent (.+?) failed:?\s*([\s\S]*)$/);
    const report = mine(/^Report from (.+)$/);
    const idle = mine(/^(?:Subagent )?(.+?) went idle$/);
    const at = t.at ? new Date(t.at * 1000).toISOString() : '';
    // Started when its parent's invoke_subagent ran, by its id, else by its role; ended when it said so.
    const launched = launches[t.id] || launches[role] || '';
    const ended = (failed || report || idle)?.n?.at || '';
    const fold = {
      ...newFold(), startedAt: launched, lastAt: at, assistant: t.last ? 1 : 0, activity: t.last ? { label: plainLine(t.last), since: at } : null, endTurn: !!(idle || report),
    };

    return {
      id:     t.id,
      name:   role,
      killed,
      status: said?.status || '',
      failed: failed ? plainLine(failed.n.detail || failed.m[2]) || 'Failed' : '',
      report: report ? String(report.n.detail || '').trim() : idle ? String(idle.n.detail || '').trim() : '',
      fold,
      endedAt: ended,
      exists: true,
      type:   '',
    };
  });
}

/* ── agents-api's reader ───────────────────────────────────────────────────────────────────── */

/**
 * Follows one conversation's subagents from offsets it keeps, for agents-api to send with each
 * chat frame. A tick reads what was appended since the last - at most READ_CHUNK of each file, the
 * rest next time - and never a whole file again. A subagent first seen with a long transcript is
 * followed from its last READ_CHUNK, which is where what it is doing now is; the bytes before are
 * counted for its tokens and tools afterwards, a megabyte at a time between reads (`backfill`).
 *
 * Offsets are bytes: `io.read` reads exactly the length asked for, which the size said is there.
 *
 * What a backfill counted is kept (`io.load` / `io.save`, when given): by the file's path, its first
 * line and how far it reached. A transcript only grows, so a later first sight - a conversation this
 * process dropped from its eight, or agents-api started again - takes those totals and counts only the
 * bytes after them. Without it, every first sight read every subagent's whole history again: about
 * 248 MB on a conversation with two dozen of them.
 *
 * @param {object} io File access, injected so the tests run it on fixtures.
 * @param {(path: string) => Promise<{ size: number, mtimeMs: number } | null>} io.stat
 * @param {(path: string, from: number, length: number) => Promise<string>} io.read
 * @param {(dir: string) => Promise<string[]>} io.list
 */
export function subagentReader(io, {
  chunk = READ_CHUNK, mainChunk = 4 << 20, backfillChunk = 1 << 20, later = (fn) => setTimeout(fn, 5), keep = 500, agyCost = () => 0,
} = {}) {
  const convs = new Map();
  /** Backfilled totals by path: `{ head, to, tokens, usd, toolUses, priced, startedAt }`. Loaded once. */
  let kept = null;
  let saving = false;

  async function keptTotals() {
    if (!kept) {
      kept = (io.load ? await io.load().catch(() => null) : null) || {};
    }

    return kept;
  }

  /** Written after a backfill finishes, the newest `keep` of them, one write at a time. */
  function saveKept() {
    if (!io.save || saving) {
      return;
    }
    saving = true;
    const newest = Object.entries(kept).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, keep);

    kept = Object.fromEntries(newest);
    Promise.resolve(io.save(kept)).catch(() => {}).finally(() => {
      saving = false;
    });
  }

  /** One file followed from an offset, its whole lines handed to `take`; the first one dropped when it began mid-line. */
  async function follow(track, path, take, limit) {
    const st = await io.stat(path);

    if (!st || st.size === track.offset) {
      return 'same';
    }
    if (st.size < track.offset) {
      return 'shrunk';
    }
    const length = Math.min(limit, st.size - track.offset);
    const parts = (track.carry + await io.read(path, track.offset, length)).split('\n');

    track.carry = parts.pop() || '';
    track.offset += length;
    for (const line of parts) {
      if (track.skipFirst) {
        track.skipFirst = false;
        continue;
      }
      take(line);
    }

    return 'read';
  }

  /** The bytes before where a long file was first followed: tokens and tools only, a slice at a time until done. */
  async function backfill(sub, path) {
    const back = sub.back;

    if (!back || back.running || back.at >= back.to) {
      return;
    }
    back.running = true;
    try {
      const length = Math.min(backfillChunk, back.to - back.at);
      const parts = (back.carry + await io.read(path, back.at, length)).split('\n');

      // Picked up where a kept backfill stopped: the line it stopped in was counted then.
      if (back.skipFirst) {
        back.skipFirst = false;
        parts.shift();
      }

      back.at += length;
      // The last line runs on into what the follower already has: it was counted there.
      back.carry = back.at >= back.to ? '' : parts.pop() || '';
      if (back.at >= back.to) {
        parts.pop();
      }
      const was = { tokens: sub.fold.tokens, usd: sub.fold.usd, toolUses: sub.fold.toolUses };

      for (const line of parts) {
        if (sub.replies(line)) {
          sub.take(line, { history: true });
        }
      }
      sub.hist.tokens += sub.fold.tokens - was.tokens;
      sub.hist.usd += sub.fold.usd - was.usd;
      sub.hist.toolUses += sub.fold.toolUses - was.toolUses;
    } finally {
      back.running = false;
    }
    if (back.at < back.to) {
      later(() => backfill(sub, path).catch(() => {}));
    } else if (kept) {
      kept[path] = {
        head: sub.head, to: back.to, ...sub.hist, priced: sub.fold.priced, startedAt: sub.fold.startedAt, resumedAt: sub.fold.resumedAt, histReplies: sub.fold.histReplies, at: Date.now(),
      };
      saveKept();
    }
  }

  /**
   * One subagent's transcript, followed: from its last READ_CHUNK on first sight, with what is
   * before that counted between reads, or taken from what an earlier backfill kept.
   *
   * @param {string} path Its transcript.
   * @param {(fold: object, line: string, how?: object) => object} fold How one of its lines is folded in.
   * @param {(line: string) => boolean} replies Whether a line is one the backfill reads.
   */
  async function firstSight(path, fold, replies) {
    const size = (await io.stat(path))?.size || 0;
    const start = Math.max(0, size - chunk);
    const first = start > 0 ? (await io.read(path, 0, Math.min(4096, size))).split('\n')[0] : '';
    const head = first.slice(0, 200);
    const held = start > 0 ? (await keptTotals())[path] : null;
    // What an earlier backfill counted, when this is the same file and it has only grown since.
    const from = held && held.head === head && held.to <= start ? held : null;
    const sub = {
      track: { offset: start, carry: '', skipFirst: start > 0 }, fold: newFold(), meta: null, metaAt: -1, head, replies,
      hist: { tokens: from?.tokens || 0, usd: from?.usd || 0, toolUses: from?.toolUses || 0 },
      back: start > (from?.to || 0) ? {
        at: from?.to || 0, to: start, carry: '', running: false, skipFirst: !!from,
      } : null,
    };

    sub.take = (line, how) => fold(sub.fold, line, how);
    if (from) {
      Object.assign(sub.fold, {
        tokens: from.tokens, usd: from.usd, toolUses: from.toolUses, priced: from.priced !== false, startedAt: from.startedAt || '',
        resumedAt: from.resumedAt || '', histReplies: from.histReplies || 0,
      });
    } else if (start > 0) {
      // The start is the first line's, which a follower from the tail never sees.
      sub.take(first, { history: true });
    }

    return sub;
  }

  /** Read what was appended to a subagent's file, and queue the backfill between reads. */
  async function keepUp(conv, id, sub, path) {
    if (await follow(sub.track, path, (line) => sub.take(line), chunk) === 'shrunk') {
      conv.subs.delete(id);

      return false;
    }
    if (sub.back && sub.back.at < sub.back.to && !sub.back.running && !sub.back.queued) {
      sub.back.queued = true;
      later(() => backfill(sub, path).catch(() => {}));
    }

    return true;
  }

  /**
   * An agy conversation's subagents: their descriptors beside its transcript
   * (`<brain>/<uuid>/.system_generated/subagents/<id>.json`, the role, the type and whether it was
   * killed) and each one's own transcript (`<brain>/<id>/.system_generated/logs/transcript.jsonl`),
   * followed the same way. Its states are the page's to settle from agy's title status and notes;
   * what only this can say is when each started, what it is doing and what it has cost.
   */
  async function agyRows(file, now) {
    const at = /^(.*)\/([^/]+)\/\.system_generated\/logs\/[^/]+$/.exec(file);

    if (!at) {
      return [];
    }
    const [, brain, uuid] = at;
    const key = `agy:${ file }`;
    let conv = convs.get(key);

    if (!conv) {
      conv = { subs: new Map() };
      convs.set(key, conv);
      if (convs.size > 8) {
        convs.delete(convs.keys().next().value);
      }
    }
    const dir = `${ brain }/${ uuid }/.system_generated/subagents`;
    const names = await io.list(dir).catch(() => []);
    const subs = [];

    await keptTotals();
    for (const name of names) {
      const id = /^([0-9a-f-]{8,})\.json$/i.exec(name)?.[1];

      if (!id) {
        continue;
      }
      const path = `${ brain }/${ id }/.system_generated/logs/transcript.jsonl`;

      if (!await io.stat(path)) {
        continue;
      }
      let sub = conv.subs.get(id);

      if (!sub) {
        sub = await firstSight(path, (fold, line, how) => agyFoldLine(fold, line, agyCost, how), (line) => line.includes('"type":"PLANNER_RESPONSE"'));
        conv.subs.set(id, sub);
      }
      const descSt = await io.stat(`${ dir }/${ name }`);

      if (descSt && descSt.mtimeMs !== sub.metaAt) {
        try {
          sub.meta = JSON.parse(await io.read(`${ dir }/${ name }`, 0, Math.min(descSt.size, 65536)));
          sub.metaAt = descSt.mtimeMs;
        } catch { /* half-written: the next read */ }
      }
      if (!await keepUp(conv, id, sub, path)) {
        continue;
      }
      const d = sub.meta?.subagentDescriptor || {};

      subs.push({
        id, name: String(d.role || ''), type: String(d.typeName || ''), killed: sub.meta?.state === 'SUBAGENT_STATE_KILLED', fold: sub.fold, exists: true,
      });
    }

    return subagentRows({ cli: 'agy', subs }, now);
  }

  return {
    /**
     * The rows for one claude transcript, read up to now.
     *
     * @param {string} file The main transcript (`<project>/<session>.jsonl`).
     * @param {{ now?: number, waits?: Record<string, boolean> }} [how]
     */
    async rows(file, how = {}) {
      const now = how.now ?? Date.now();

      if (!file || !file.endsWith('.jsonl')) {
        return [];
      }
      if (how.cli === 'agy') {
        return agyRows(file, now);
      }
      let conv = convs.get(file);

      if (!conv) {
        const size = (await io.stat(file))?.size || 0;
        const start = Math.max(0, size - mainChunk);

        // The main transcript's launches and notifications: from its last few megabytes on first
        // sight, which hold this turn's and more, and followed from there.
        conv = { main: { offset: start, carry: '', skipFirst: start > 0 }, ledger: newLedger(), subs: new Map() };
        convs.set(file, conv);
        if (convs.size > 8) {
          convs.delete(convs.keys().next().value);
        }
      }
      if (await follow(conv.main, file, (line) => ledgerLine(conv.ledger, line), mainChunk) === 'shrunk') {
        convs.delete(file);

        return this.rows(file, how);
      }

      const dir = `${ file.slice(0, -'.jsonl'.length) }/subagents`;
      const names = await io.list(dir).catch(() => []);

      await keptTotals();
      const subs = [];

      for (const name of names) {
        const id = /^agent-([0-9a-z]+)\.jsonl$/i.exec(name)?.[1];

        if (!id) {
          continue;
        }
        const path = `${ dir }/${ name }`;
        let sub = conv.subs.get(id);

        if (!sub) {
          sub = await firstSight(path, foldLine, claudeHistoryLine);
          conv.subs.set(id, sub);
        }
        const metaPath = `${ dir }/agent-${ id }.meta.json`;
        const metaSt = await io.stat(metaPath);

        if (metaSt && metaSt.mtimeMs !== sub.metaAt) {
          try {
            sub.meta = JSON.parse(await io.read(metaPath, 0, Math.min(metaSt.size, 65536)));
            sub.metaAt = metaSt.mtimeMs;
          } catch { /* half-written: the next read */ }
        }
        if (!await keepUp(conv, id, sub, path)) {
          continue;
        }
        subs.push({
          id, meta: sub.meta || {}, fold: sub.fold, partial: !!sub.back && sub.back.at < sub.back.to,
        });
      }

      return subagentRows({ cli: 'claude', subs, ledger: conv.ledger, waits: how.waits || {} }, now);
    },

    /** When the current turn began in a transcript followed here, for the panel's Earlier group. */
    turnAt(file) {
      return convs.get(file)?.ledger.turnAt || '';
    },
  };
}

/** Tool calls that start a subagent, in either CLI. */
export const LAUNCH_TOOLS = ['Agent', 'Task', 'invoke_subagent'];

/**
 * The row a launching tool call started: by the call's id (meta's `toolUseId`, the notification's
 * `tool-use-id`), else by the agent id its result named, else - agy, whose call names a role - by
 * the role. Null for a call that starts nothing known.
 */
export function launchRow(rows, call) {
  if (!call || !LAUNCH_TOOLS.includes(call.name)) {
    return null;
  }
  const byCall = rows.find((r) => r.launchId && r.launchId === call.id);

  if (byCall) {
    return byCall;
  }
  const id = /agentId:\s*([0-9a-z]{8,})/i.exec(String(call.result || ''))?.[1] || /"conversationId":\s*"([^"]+)"/.exec(String(call.result || ''))?.[1];
  const role = String(call.input?.Role || call.input?.role || '');

  return rows.find((r) => (id && r.id === id) || (role && r.cli === 'agy' && r.name === role)) || null;
}
