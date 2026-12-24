// The one shape the chat view knows, and the layer each CLI's transcript is translated into.
//
// Two CLIs hold conversations here now and a third is a matter of time. Each writes its own
// transcript in its own vocabulary, and until this existed the view read those vocabularies
// directly: `chat.ts` understood claude's tool names, `agent-clis.mjs` produced something
// structurally similar for agy, and the parts of the view that switched on a name - the badge, the
// one-line summary - only ever knew claude's. What that looked like is a row reading `RUN_COMMAND`
// with the whole shell command spilled beside it, next to claude's `BASH` with a sentence, in the
// same transcript.
//
// So the vocabulary is here, once, and every adapter ends by passing through it. A CLI that names
// its tools differently is a line in TOOL_KINDS; it is not a second switch statement in the view.
//
// WHAT IS CANONICAL. A tool call's `kind` - what it DID, in a dozen words the product owns - and
// a `summary`, the one line a person reads without opening it. Not its name, which is the CLI's
// business, and not its arguments, which are kept exactly as they arrived so the detail pane can
// show what was really sent.
//
// Plain JavaScript and no imports, so `node --test` loads it directly - see
// tests/chat-format.test.mjs, which checks the mapping against the tool names and argument keys
// both CLIs actually emit (read off a real transcript of each rather than imagined).

/**
 * What a tool call did. The whole vocabulary: a kind that is not here is `other`, which draws a
 * plain badge and the first string it can find, which is what every unknown tool got before.
 */
export const TOOL_KINDS = ['run', 'read', 'write', 'edit', 'search', 'find', 'agent', 'skill', 'ask', 'plan', 'wait', 'task', 'other'];

/**
 * Each CLI's name for each kind, lowercased because the two disagree about case and nothing
 * should turn on that: claude writes `Bash` and `AskUserQuestion`, agy writes `run_command` and
 * `read_file`.
 */
const KIND_BY_NAME = {
  // claude
  bash: 'run',
  read: 'read',
  write: 'write',
  edit: 'edit',
  multiedit: 'edit',
  grep: 'search',
  glob: 'find',
  agent: 'agent',
  task: 'agent',
  skill: 'skill',
  askuserquestion: 'ask',
  exitplanmode: 'ask',
  enterplanmode: 'ask',
  todowrite: 'plan',
  // claude's tools the corpus has that each read as a bare TOOL row (2026-11-26).
  schedulewakeup: 'wait',
  monitor: 'wait',
  webfetch: 'read',
  websearch: 'search',
  sendmessage: 'agent',
  taskstop: 'task',
  taskoutput: 'task',
  bashoutput: 'task',
  killshell: 'task',
  listagents: 'agent',
  taskcreate: 'plan',
  taskupdate: 'plan',
  tasklist: 'plan',
  taskget: 'plan',
  toolsearch: 'find',
  // agy (antigravity). `manage_task` lists, checks and kills background tasks; it was a PLAN row
  // reading "the plan · status" for a task check. `update_steps` is agy's checklist, TodoWrite's twin.
  run_command: 'run',
  read_file: 'read',
  view_file: 'read',
  write_file: 'write',
  edit_file: 'edit',
  search_web: 'search',
  manage_task: 'task',
  update_steps: 'plan',
  schedule: 'wait',
  ask_question: 'ask',
  invoke_subagent: 'agent',
  manage_subagents: 'agent',
  send_message: 'agent',
  define_subagent: 'agent',
};

/** The badge, one word per kind, so the same act reads the same whichever CLI did it. */
export const KIND_LABEL = {
  run:    'RUN',
  read:   'READ',
  write:  'WRITE',
  edit:   'EDIT',
  search: 'SEARCH',
  find:   'FIND',
  agent:  'AGENT',
  skill:  'SKILL',
  ask:    'ASK',
  plan:   'PLAN',
  wait:   'WAIT',
  task:   'TASK',
  other:  'TOOL',
};

/** ACP tool kinds mapped onto our canonical vocabulary. */
const ACP_KIND_MAP = {
  read:    'read',
  edit:    'edit',
  write:   'write',
  execute: 'run',
  run:     'run',
  search:  'search',
  find:    'find',
  fetch:   'read',
  think:   'plan',
  plan:    'plan',
  ask:     'ask',
  agent:   'agent',
  skill:   'skill',
  wait:    'wait',
  task:    'task',
  other:   'other',
};

/** What a tool name (and optional ACP kind fallback) means here. */
export function toolKind(name, fallbackKind = '') {
  const byName = KIND_BY_NAME[String(name || '').trim().toLowerCase()];

  if (byName) {
    return byName;
  }

  return ACP_KIND_MAP[String(fallbackKind || '').trim().toLowerCase()] || 'other';
}

/**
 * One argument, as a plain value.
 *
 * agy encodes every argument as JSON *inside* a JSON string - `{"Path": "\"/workspace/x\""}`, and
 * `{"EndLine": "600"}` for a number - so reading `args.Path` straight gives a path wrapped in
 * quotation marks, which is what a summary then prints. claude's are already plain. Unwrapping
 * what parses and leaving alone what does not handles both without either adapter having to say
 * which it is.
 */
export function plain(value) {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();

  if (!(trimmed.startsWith('"') && trimmed.endsWith('"')) && !/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return value;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** The first of these keys the input actually has, as a plain value. */
function first(input, keys) {
  for (const key of keys) {
    if (input[key] !== undefined && input[key] !== null && input[key] !== '') {
      return plain(input[key]);
    }
  }

  return '';
}

/**
 * The line beside the badge: what this call was about, in one glance.
 *
 * Read by KIND and not by name, which is the point of the kind - `run` asks for the description
 * the CLI wrote and falls back to the command, whether that description arrived as claude's
 * `description` or agy's `toolSummary`, and whether the command is `command` or `CommandLine`.
 */
export function toolSummary(kind, input = {}) {
  const at = (input && typeof input === 'object') ? input : {};

  switch (kind) {
  case 'run':
    return String(first(at, ['description', 'toolSummary', 'command', 'CommandLine'])).slice(0, 140);
  case 'read':
  case 'write':
    return String(first(at, ['file_path', 'Path', 'path', 'AbsolutePath', 'url']));
  case 'edit': {
    const path = String(first(at, ['file_path', 'Path', 'path']));
    const target = String(first(at, ['Target', 'old_string']));

    return target ? `${ path } · ${ target.replace(/\s+/g, ' ').slice(0, 60) }` : path;
  }
  case 'search': {
    const pattern = String(first(at, ['pattern', 'Query', 'query']));
    const where = String(first(at, ['path', 'Path']));

    return `${ pattern }${ where ? ` in ${ where }` : '' }`;
  }
  case 'find':
    return String(first(at, ['pattern', 'Pattern', 'glob', 'query']));
  case 'agent': {
    // agy's four subagent tools, told apart by what they carry: a message, a list or kill, a
    // definition, and a start, which names its subagent's role.
    if (at.Recipient !== undefined) {
      return `message to ${ String(plain(at.Recipient)).slice(0, 8) } · ${ String(first(at, ['Message'])).replace(/\s+/g, ' ').slice(0, 120) }`;
    }
    if (at.Action !== undefined) {
      const ids = Array.isArray(at.ConversationIds) ? at.ConversationIds.length : 0;

      return `${ plain(at.Action) } subagents${ ids ? ` · ${ ids }` : '' }`;
    }
    if (at.Name !== undefined && at.SystemPrompt !== undefined) {
      return `define ${ plain(at.Name) }${ at.Description ? ` · ${ String(plain(at.Description)).slice(0, 100) }` : '' }`;
    }

    return String(first(at, ['description', 'Role', 'prompt', 'Prompt'])).slice(0, 140);
  }
  case 'skill':
    return String(first(at, ['skill', 'Skill']));
  case 'ask': {
    // agy's ask_question carries its questions; say the first, which is what was asked.
    const asked = Array.isArray(at.questions) && at.questions.length && typeof at.questions[0]?.question === 'string' && !at.questions[0].header ? at.questions : null;

    return asked ? `${ asked.length > 1 ? `${ asked.length } questions · ` : '' }${ asked[0].question.slice(0, 120) }` : 'asked a question';
  }
  case 'plan': {
    // agy's update_steps: how far through, and the step being worked on.
    if (Array.isArray(at.steps)) {
      const done = at.steps.filter((s) => /^(done|completed)$/i.test(String(s?.status || ''))).length;
      const now = at.steps.find((s) => /^(in_progress|running)$/i.test(String(s?.status || '')));

      return `${ done }/${ at.steps.length } steps${ now?.title ? ` · ${ String(now.title).slice(0, 100) }` : '' }`;
    }
    const action = String(first(at, ['Action', 'action']));

    return action ? `the plan · ${ action }` : 'updated the plan';
  }
  case 'task': {
    const action = String(first(at, ['Action', 'action'])) || 'task';
    const id = String(first(at, ['TaskId', 'taskId'])).replace(/^.*\//, '');

    return `${ action }${ id ? ` ${ id }` : '' }`;
  }
  case 'wait': {
    const seconds = first(at, ['DurationSeconds', 'delaySeconds']);
    const cron = String(first(at, ['CronExpression']));
    // A Monitor says what it watches (`description`, `command`); a wakeup why it will wake.
    const why = String(first(at, ['Prompt', 'reason', 'description', 'command'])).slice(0, 100);

    return `${ seconds ? `${ seconds }s` : cron ? `cron ${ cron }` : 'waiting' }${ why ? ` · ${ why }` : '' }`;
  }
  default: {
    // agy writes its own one-line summary on most calls (`toolSummary`); an MCP call is named
    // `mcp_<server>_<tool>` and says nothing more about itself.
    const anything = [at.toolSummary, ...Object.values(at)].map(plain).find((v) => typeof v === 'string' && v);

    return String(anything || '').slice(0, 140);
  }
  }
}

/**
 * A 1-line preview of an assistant's reasoning text.
 *
 * Strips leading markdown markers and collapses whitespace. While actively thinking (`live: true`),
 * returns the latest non-empty line so the preview tracks live progress; once settled (`live: false`),
 * returns the first non-empty sentence as a stable summary.
 */
export function thoughtPreview(text, { live = false } = {}) {
  if (typeof text !== 'string' || !text.trim()) {
    return '';
  }
  const cleanLine = (line) => line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+|`+)/g, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = text.split(/\r?\n/).map(cleanLine).filter(Boolean);

  if (!lines.length) {
    return '';
  }
  let chosen = live ? lines[lines.length - 1] : lines[0];

  if (!live) {
    const sentence = /^(.+?[.!?])(?:\s+|$)/.exec(chosen);

    if (sentence && sentence[1].length >= 12) {
      chosen = sentence[1];
    }
  }

  return chosen.length > 140 ? `${ chosen.slice(0, 139).trimEnd() }…` : chosen;
}

/**
 * Format a structured tool output (`rawOutput` / `result`) into readable text.
 *
 * Extracts `.text` from content-block arrays (`[{ type: 'text', text }]`) or simple text wrappers,
 * and pretty-prints structured objects instead of dumping single-line escaped JSON.
 */
export function formatToolOutput(rawOut) {
  if (rawOut === undefined || rawOut === null) {
    return undefined;
  }
  if (typeof rawOut === 'string') {
    return rawOut;
  }
  if (Array.isArray(rawOut)) {
    const textBlocks = rawOut.filter((b) => b && typeof b === 'object' && typeof b.text === 'string');

    if (textBlocks.length && textBlocks.length === rawOut.length) {
      return textBlocks.map((b) => b.text).join('\n');
    }
    if (textBlocks.length && rawOut.every((b) => b && typeof b === 'object' && typeof b.type === 'string')) {
      return rawOut
        .map((b) => (typeof b.text === 'string' ? b.text : (typeof b.content === 'string' ? b.content : JSON.stringify(b, null, 2))))
        .join('\n');
    }

    return JSON.stringify(rawOut, null, 2);
  }
  if (typeof rawOut === 'object') {
    const keys = Object.keys(rawOut);

    if (typeof rawOut.text === 'string' && keys.every((k) => k === 'type' || k === 'text')) {
      return rawOut.text;
    }
    if (Array.isArray(rawOut.content)) {
      const extracted = formatToolOutput(rawOut.content);

      if (typeof extracted === 'string' && keys.every((k) => k === 'type' || k === 'content' || k === 'isError')) {
        return extracted;
      }
    }

    return JSON.stringify(rawOut, null, 2);
  }

  return String(rawOut);
}

/**
 * One tool call in the canonical shape: what it did, what to call it, what to say about it.
 *
 * `name` is kept as the CLI wrote it - the detail pane shows it, and a bug report wants the real
 * name - and `label` is what the badge draws.
 */
export function canonicalTool(call) {
  const kind = toolKind(call?.name, call?.kind);
  // claude names an MCP server's tool `mcp__<server>__<tool>`: which server and tool is the news.
  const mcp = /^mcp__(.+?)__(.+)$/.exec(String(call?.name || ''));
  let summary = toolSummary(kind, call?.input);

  if (!summary && typeof call?.title === 'string' && call.title.trim()) {
    const trimmed = call.title.trim();
    const stripped = trimmed.replace(/^(?:read|edit|write|run|execute|search|find|fetch)\s+/i, '').trim();

    summary = (stripped || trimmed).slice(0, 140);
  }

  return {
    ...call,
    kind,
    label:   KIND_LABEL[kind] || KIND_LABEL.other,
    summary: mcp ? `${ mcp[1] } · ${ mcp[2] }${ summary ? ` · ${ summary }` : '' }` : summary,
  };
}

/**
 * WHERE A CALL CAME. A turn is one text and one list of calls, and claude writes a line, runs some steps, and writes the
 * next line: drawn as all the calls and then all the text, a turn of eighty steps was eleven sentences in a row with
 * nothing to say what each was about (2026-12-24). So each call carries `textAt`, how much of its turn's text came
 * before it, and turnBlocks cuts the text there.
 *
 * `callsAfter` is for a reader joining a later line's calls to a turn: `calls` moved past the text already there.
 */
export function callsAfter(turnText, moreText, calls) {
  const by = String(turnText || '').length + (turnText && moreText ? 2 : 0);

  for (const call of calls) {
    call.textAt = (call.textAt || 0) + by;
  }

  return calls;
}

/**
 * A turn's words and calls in the order they came: `{ blocks, tail }`.
 *
 * `blocks` are what is drawn above the turn's last words, each `{ key, text, items }`: something it said and the calls
 * it made next. `tail` is the text after the last call, its answer once it is done. A turn whose calls all came before
 * its words, or that says nothing of where they came (an adapter from before `textAt`), is one block with no text and
 * its whole text as the tail, as every turn was drawn.
 */
export function turnBlocks(text, items) {
  const whole = String(text || '');
  const list = (Array.isArray(items) ? items : []).map((item) => ({ item, at: Math.min(Math.max(Number(item?.textAt) || 0, 0), whole.length) }));
  const blocks = [];
  let from = 0;

  // In the order the calls were made: one whose place is before the last one's (its text was cut) stays after it.
  for (const { item, at } of list) {
    const said = at > from ? whole.slice(from, at).trim() : '';

    from = Math.max(from, at);
    if (said || !blocks.length) {
      blocks.push({ key: blocks.length, text: said, items: [] });
    }
    blocks[blocks.length - 1].items.push(item);
  }

  return { blocks, tail: from ? whole.slice(from).trim() : whole };
}
