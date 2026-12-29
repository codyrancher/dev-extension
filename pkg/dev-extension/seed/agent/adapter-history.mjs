/**
 * On-disk transcript history hydration for structured ProviderAdapters (`acp` and `stream-json`).
 *
 * When `state-api.mjs` restarts and re-attaches a previously active structured conversation,
 * the adapter's in-memory `state.turns` starts empty. This helper reads the tail of the CLI's
 * persisted JSONL transcript and reconstructs canonical turns so the chat never blanks out.
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cutTurnsIn, lightened, newTurn, truncateToolOutput } from './provider-adapter.mjs';

export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_TURNS = 200;
/** The most of a transcript claudeHistory reads back: a day of pictures is half of this. */
export const HISTORY_MAX_BYTES = 1024 * 1024 * 1024;
/** As much of a call's output as the chat draws of it: a long history is sent to the page whole. */
const HISTORY_OUTPUT_CHARS = 6000;
/** How long claudeHistory works before it lets agents-api's other chats have a turn. */
const HISTORY_SLICE_MS = 8;
/** claude's lines about its own requests: a fifth of a long transcript's bytes, and nothing the chat draws. */
const NOT_SAID = /^\{"type":"(?!user"|assistant"|attachment")/;
/** What claude writes as the user and answers nothing to: a command's output, a task's notice, a Stop's mark, a compact's summary. */
const NOT_ASKED = /^\s*<(?!command-message>)|^\[Request interrupted by user|^This session is being continued from a previous conversation/;

const AGY_TOOL_ENVELOPE = /^Created At:\s*\d{4}-\d{2}-\d{2}T/m;
const AGY_ENVELOPE_LINES = /^(?:Created At|Completed At):[^\n]*\n?/gm;
const AGY_EXIT_CODE = /Command exited with code (\d+)/;
const AGY_USER_REQUEST = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g;
const AGY_USER_META_BLOCKS = /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/g;
/**
 * A discussion's context, sent after the person's words as an embedded resource (agy-acp-adapter.mjs, CONTEXT_URI): agy
 * writes it into the message as `Content of <uri>:` and its text, and replays it so. The model's, never the drawn turn's.
 */
export const AGY_CONTEXT = /\s*Content of workbench:\/\/context:\n[\s\S]*$/;

function unwrapAgyUserText(raw) {
  const str = String(raw || '');
  const stripped = str.replace(AGY_USER_META_BLOCKS, '');
  const matches = [];
  let m;

  AGY_USER_REQUEST.lastIndex = 0;
  while ((m = AGY_USER_REQUEST.exec(stripped)) !== null) {
    const inner = m[1].replace(AGY_CONTEXT, '').trim();

    if (inner) {
      matches.push(inner);
    }
  }
  if (matches.length > 0) {
    return matches.join('\n\n');
  }

  return stripped.trim();
}

/**
 * Convert a working directory path into Claude Code's project directory key
 * (`~/.claude/projects/<cwd with all but letters and digits replaced by '-'>`).
 *
 * @param {string} cwd
 * @returns {string}
 */
export function projectKey(cwd) {
  return String(cwd || '').replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Resolve the on-disk JSONL transcript path for a Claude Code session: in its folder's project directory, or in
 * whichever has it, as for a chat that was started from another folder.
 *
 * @param {string} sessionId
 * @param {object} [opts]
 * @param {string} [opts.home]
 * @param {string} [opts.cwd]
 * @returns {string}
 */
export function claudeTranscriptPath(sessionId, opts = {}) {
  if (!sessionId || !opts.cwd) {
    return '';
  }
  const projects = path.join(opts.home || process.env.HOME || os.homedir(), '.claude', 'projects');
  const file = path.join(projects, projectKey(opts.cwd), `${ sessionId }.jsonl`);

  if (fs.existsSync(file)) {
    return file;
  }
  try {
    return fs.readdirSync(projects).map((dir) => path.join(projects, dir, `${ sessionId }.jsonl`)).find((it) => fs.existsSync(it)) || file;
  } catch {
    return file;
  }
}

/**
 * Resolve the on-disk JSONL transcript path for an Antigravity session.
 * Prefers `transcript_full.jsonl` when present, falling back to `transcript.jsonl`.
 *
 * @param {string} sessionId
 * @param {object} [opts]
 * @param {string} [opts.home]
 * @param {string} [opts.geminiDir]
 * @param {string} [opts.appDataDir]
 * @returns {string}
 */
export function agyTranscriptPath(sessionId, opts = {}) {
  if (!sessionId) {
    return '';
  }
  const home = opts.home || process.env.HOME || os.homedir();
  const geminiDir = opts.geminiDir || '.gemini';
  const appDataDir = opts.appDataDir || 'antigravity-cli';
  const logsDir = path.join(home, geminiDir, appDataDir, 'brain', sessionId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');

  if (fs.existsSync(fullPath)) {
    return fullPath;
  }
  const compactPath = path.join(logsDir, 'transcript.jsonl');

  if (fs.existsSync(compactPath)) {
    return compactPath;
  }

  return '';
}

/**
 * Read the tail of a UTF-8 JSONL file, bounded by `maxBytes`.
 * When the file exceeds `maxBytes`, seeks to the tail and discards the first partial line.
 * Fails soft to `[]` if the file is missing or unreadable.
 *
 * @param {string} filePath
 * @param {object} [opts]
 * @param {number} [opts.maxBytes]
 * @returns {Array<string>}
 */
export function readTailLines(filePath, opts = {}) {
  if (!filePath) {
    return [];
  }
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_BYTES;
  let fd = null;

  try {
    const stat = fs.statSync(filePath);

    if (!stat.isFile() || stat.size === 0) {
      return [];
    }
    const truncated = stat.size > maxBytes;
    const readLen = truncated ? maxBytes : stat.size;
    const offset = truncated ? stat.size - maxBytes : 0;
    const buf = Buffer.alloc(readLen);

    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readLen, offset);
    let text = buf.subarray(0, bytesRead).toString('utf8');

    if (truncated) {
      const firstNl = text.indexOf('\n');

      if (firstNl === -1) {
        return [];
      }
      text = text.slice(firstNl + 1);
    }

    return text.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch { /* ignore */ }
    }
  }
}

function extractTextContent(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') {
          return item;
        }
        if (item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') {
          return item.text;
        }

        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') {
    return content.text;
  }

  return '';
}

function parseTimestamp(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function appendSection(existing, addition) {
  if (!addition) {
    return existing || '';
  }
  if (!existing) {
    return addition;
  }
  const sep = existing.endsWith('\n') ? '' : '\n\n';

  return existing + sep + addition;
}

/** agy's ask_question under the name of claude's: the chat draws both the same, "… asked", "You answered" (chat-ask-record.mjs). */
export const agyTitle = (name, title = name) => (name === 'ask_question' ? 'AskUserQuestion' : title);

/** What was said to each question, as claude's own result has it; one left out is not in it. */
export function answeredText(questions, words) {
  return (Array.isArray(questions) ? questions : []).flatMap((q, i) => (words[i] ? `"${ q.question }"="${ words[i] }"` : [])).join(', ');
}

function inferAgyToolKind(name) {
  const n = String(name || '').toLowerCase();

  if (!n) {
    return 'other';
  }
  if (/^(run_command|command_status|send_command_input|bash|shell)$/.test(n)) {
    return 'execute';
  }
  if (/^(read_file|view_file|view_file_outline|view_code_item|list_dir|read)$/.test(n)) {
    return 'read';
  }
  if (/^(edit_file|write_file|replace_file_content|multi_replace_file_content|write_to_file|edit|write)$/.test(n)) {
    return 'edit';
  }
  if (/^(grep_search|find_by_name|search_web|grep|glob)$/.test(n)) {
    return 'search';
  }
  if (/^(read_url_content|web_fetch|fetch)$/.test(n)) {
    return 'fetch';
  }

  return 'other';
}

/**
 * Hydrate canonical turns from a Claude Code JSONL transcript.
 *
 * Deduplicates streaming/partial assistant entries by `message.id` and merges multi-step
 * assistant cycles (separated only by `tool_result` user records) into one canonical
 * assistant turn per user prompt, matching live `ClaudeStreamAdapter` turn structure.
 *
 * @param {string} sessionId
 * @param {object} [opts]
 * @param {string} [opts.home]
 * @param {string} [opts.cwd]
 * @param {string} [opts.filePath] Explicit transcript file path override (useful in tests)
 * @param {number} [opts.maxBytes]
 * @param {number} [opts.maxTurns]
 * @returns {Array<object>}
 */
/**
 * A tool call's input when its id comes again: the one already held, if the repeat says less. claude's transcript has
 * an ExitPlanMode a second time after its result, the same id with `input: {}` (the verifier on 10024), and taken
 * as it came it left the plan's record with no plan. Less is fewer keys, every one of them already there.
 */
export function richerToolInput(held, next) {
  const keys = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : null);
  const had = keys(held);
  const now = keys(next);

  return had && now && now.length < had.length && now.every((k) => had.includes(k)) ? held : next;
}

/**
 * What the chat's CLI had said of each turn it was cut off in (`<id>.cut`, CliAdapter `_keepCut`), put back into `turns`,
 * its transcript's: a CLI writes a message there only once it is complete. Each goes to the reply to the last thing asked
 * before the cut, made when there is none; one the transcript has to its end, or further, stays as it is there.
 */
function withCutTurns(turns, file) {
  for (const { from, at, text, thought } of cutTurnsIn(file)) {
    const asked = turns.findLastIndex((t) => t.role === 'user' && t.createdAt <= at);
    const reply = turns[asked + 1];

    if (asked < 0) {
      continue;
    }
    if (reply?.role !== 'assistant') {
      turns.splice(asked + 1, 0, Object.assign(newTurn(`cut-${ from }`, 'interrupted'), { createdAt: from, text, thought }));
      continue;
    }
    // Letters alone: a chat and its transcript do not put the same space between two messages.
    const more = text.replace(/\s+/g, '').length - reply.text.replace(/\s+/g, '').length;

    if (reply.createdAt >= from && (reply.stopReason ? reply.stopReason === 'tool_use' : more >= 0)) {
      Object.assign(reply, { status: 'interrupted' }, more > 0 ? { text, thought } : {});
    }
  }
}

export function hydrateClaudeTurns(sessionId, opts = {}) {
  try {
    const fold = claudeTurnFold(opts);

    for (const line of readTailLines(opts.filePath || claudeTranscriptPath(sessionId, opts), opts)) {
      fold.line(line);
    }

    return fold.done();
  } catch {
    return [];
  }
}

/** A transcript's size when it is more than hydrateClaudeTurns reads of it, else 0. */
export function beyondTail(filePath) {
  try {
    const { size } = fs.statSync(filePath);

    return size > DEFAULT_MAX_BYTES ? size : 0;
  } catch {
    return 0;
  }
}

/**
 * The same turns from the whole transcript, read in slices so agents-api goes on answering meanwhile. The tail alone
 * loses them: a few pictures fill it, and a chat of 14 messages came back from a restart as one turn with none of
 * them (2026-12-25). `upTo` is the file's size when the tail was read (beyondTail), so the two cover the same turns.
 *
 * @returns {Promise<Array<object>>} `[]` with nothing beyond the tail, and for a file that cannot be read.
 */
export async function claudeHistory(filePath, opts = {}) {
  let handle = null;

  if (!opts.upTo) {
    return [];
  }
  try {
    handle = await fs.promises.open(filePath, 'r');
    const end = Math.min(opts.upTo, (await handle.stat()).size);
    const max = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : HISTORY_MAX_BYTES;
    const fold = claudeTurnFold({ maxOutput: HISTORY_OUTPUT_CHARS, ...opts });
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let at = Math.max(0, end - max);
    // A read that starts inside a line drops it.
    let cut = at > 0;
    let parts = [];
    let since = Date.now();
    const take = (line) => {
      if (!cut && !NOT_SAID.test(line.toString('latin1', 0, 40))) {
        fold.line(line.toString('utf8'));
      }
      cut = false;
    };

    while (at < end) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, end - at), at);

      if (!bytesRead) {
        break;
      }
      at += bytesRead;
      let from = 0;

      for (let nl; (nl = chunk.subarray(0, bytesRead).indexOf(10, from)) !== -1; from = nl + 1) {
        take(Buffer.concat([...parts, chunk.subarray(from, nl)]));
        parts = [];
        if (Date.now() - since > HISTORY_SLICE_MS) {
          await new Promise((resolve) => setImmediate(resolve));
          since = Date.now();
        }
      }
      // Copied: the next read is into the same buffer.
      from < bytesRead && parts.push(Buffer.from(chunk.subarray(from, bytesRead)));
    }
    parts.length && take(Buffer.concat(parts));

    return lightened(fold.done());
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** claude's transcript lines into canonical turns: `line(text)` for each in order, then `done()` for the last of them. */
function claudeTurnFold(opts = {}) {
  const maxTurns = Number.isFinite(opts.maxTurns) && opts.maxTurns > 0 ? opts.maxTurns : DEFAULT_MAX_TURNS;
  const turns = [];
  const toolCallsById = new Map();
  let currentAssistant = null;
  // message.id -> its { texts, thoughts, toolCalls, after }, `after` being how many of its texts each call followed, which the message's later lines add to (or replace).
  let currentSteps = [];
  let currentStepsById = new Map();
  let seq = 0;

  const finalizeAssistant = (isFinal = false) => {
    if (!currentAssistant) {
      return;
    }
    let text = '';
    let thought = '';
    const toolCalls = [];
    const seenTools = new Set();

    for (const step of currentSteps) {
      for (const t of step.thoughts) {
        thought = appendSection(thought, t);
      }
      // How long the turn's text is before the step's first text, its second, and so on: where each call came in it.
      const lengths = [text.length];

      for (const t of step.texts) {
        text = appendSection(text, t);
        lengths.push(text.length);
      }
      for (const call of step.toolCalls) {
        if (!seenTools.has(call.toolCallId)) {
          seenTools.add(call.toolCallId);
          call.textAt = lengths[step.after.get(call.toolCallId)] ?? text.length;
          toolCalls.push(call);
        }
      }
    }
    currentAssistant.text = text;
    currentAssistant.thought = thought;
    currentAssistant.toolCalls = toolCalls;
    // The last one, ended before its answer: nothing said yet, or a tool asked for and no message after it.
    if (isFinal && (!text.trim() || currentAssistant.stopReason === 'tool_use')) {
      currentAssistant.status = 'interrupted';
    }
    if (text || thought || toolCalls.length > 0) {
      turns.push(currentAssistant);
    }
    currentAssistant = null;
    currentSteps = [];
    currentStepsById = new Map();
  };

  // The person's words, ending claude's turn before them.
  const say = (entry, text, createdAt) => {
    finalizeAssistant();
    seq += 1;
    turns.push({
      id:          entry.uuid ? `hist-${ entry.uuid }` : `hist-user-${ seq }`,
      role:        'user',
      text,
      attachments: [],
      createdAt,
    });
    // As many as are kept, and no more held meanwhile: a long transcript has thousands.
    turns.length > maxTurns * 2 && turns.splice(0, turns.length - maxTurns);
  };

  const line = (raw) => {
    let entry;

    try {
      entry = JSON.parse(raw);
    } catch {
      return;
    }
    // A subagent's lines are its row's, in a transcript old enough to hold them.
    if (!entry || typeof entry !== 'object' || entry.isMeta || entry.isSidechain) {
      return;
    }
    // A message claude read in the middle of its turn: written as an attachment, not as a user line.
    if (entry.attachment?.type === 'queued_command' && (entry.attachment.commandMode || 'prompt') === 'prompt') {
      const words = extractTextContent(entry.attachment.prompt).trim();

      words && !entry.attachment.isMeta && say(entry, words, parseTimestamp(entry.timestamp, Date.now()));

      return;
    }

    const type = entry.type || entry.message?.role || '';
    const createdAt = parseTimestamp(entry.timestamp || entry.created_at, Date.now());

    if (type === 'user') {
      const content = entry.message?.content ?? entry.content;

      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || block.type !== 'tool_result') {
            continue;
          }
          const callId = block.tool_use_id || '';
          const call = callId ? toolCallsById.get(callId) : null;

          if (call) {
            call.status = block.is_error ? 'error' : 'completed';
            call.rawOutput = truncateToolOutput(extractTextContent(block.content), opts.maxOutput);
          }
        }
      }

      const userText = extractTextContent(content).trim();

      userText && say(entry, userText, createdAt);

      return;
    }

    if (type === 'assistant') {
      const content = entry.message?.content ?? entry.content;

      if (!Array.isArray(content) && typeof content !== 'string') {
        return;
      }
      // What claude puts itself, on its next start, where a reply was cut off: no reply (chat-transcript.mjs leaves it out too).
      if (entry.message?.model === '<synthetic>' && /^No response requested\.?$/i.test(extractTextContent(content).trim())) {
        return;
      }
      if (!currentAssistant) {
        seq += 1;
        currentAssistant = {
          id:        entry.uuid ? `hist-${ entry.uuid }` : `hist-asst-${ seq }`,
          role:      'assistant',
          text:      '',
          thought:   '',
          toolCalls: [],
          status:    'completed',
          createdAt,
        };
      }

      const msgId = entry.message?.id || `anon-${ seq }-${ currentSteps.length }`;
      const texts = [];
      const thoughts = [];
      const toolCalls = [];
      const after = new Map();

      if (typeof content === 'string') {
        if (content) {
          texts.push(content);
        }
      } else {
        for (const block of content) {
          if (!block || typeof block !== 'object') {
            continue;
          }
          if (block.type === 'text' && typeof block.text === 'string' && block.text) {
            texts.push(block.text);
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
            thoughts.push(block.thinking);
          } else if (block.type === 'tool_use') {
            const toolCallId = block.id || `hist-tool-${ seq }-${ toolCalls.length }`;
            const existing = toolCallsById.get(toolCallId);
            const call = existing || {
              toolCallId,
              title:     block.name || '',
              kind:      'tool_use',
              status:    'completed',
              rawInput:  block.input ?? null,
              rawOutput: null,
              startedAt: createdAt,
            };

            if (block.name) {
              call.title = block.name;
            }
            if (block.input !== undefined) {
              call.rawInput = richerToolInput(call.rawInput, block.input);
            }
            toolCallsById.set(toolCallId, call);
            toolCalls.push(call);
            after.set(toolCallId, texts.length);
          }
        }
      }

      const prevStep = currentStepsById.get(msgId);
      const model = entry.message?.model;

      // What ran, for a chat read back before claude says it again (its init comes only with a turn); not
      // `<synthetic>`, claude's name for a message it wrote itself.
      if (/^[^<]/.test(model || '')) {
        currentAssistant.model = model;
      }
      if (entry.message?.stop_reason) {
        currentAssistant.stopReason = entry.message.stop_reason;
      }
      if (prevStep && Array.isArray(content) && content.length === 1) {
        // claude writes each block of a message on a line of its own under the message's id: each adds to it, and
        // a text it already has (said again) is not added twice; a call said again is one (finalizeAssistant).
        // Replacing kept only the last line, losing every text a tool call followed.
        const add = (held, more) => held.push(...more.filter((t) => !held.includes(t)));

        const had = prevStep.texts.length;

        add(prevStep.texts, texts);
        add(prevStep.thoughts, thoughts);
        prevStep.toolCalls.push(...toolCalls);
        for (const [id, n] of after) {
          if (!prevStep.after.has(id)) {
            prevStep.after.set(id, had + n);
          }
        }
      } else if (prevStep) {
        // Several blocks: the whole message so far, as older transcripts wrote it.
        prevStep.texts = texts;
        prevStep.thoughts = thoughts;
        prevStep.toolCalls = toolCalls;
        prevStep.after = after;
      } else {
        const step = {
          texts, thoughts, toolCalls, after,
        };

        currentStepsById.set(msgId, step);
        currentSteps.push(step);
      }
    }
  };

  return {
    line,
    done: () => {
      // `running`: its claude may still be at the last turn, which is then not said cut off.
      finalizeAssistant(!opts.running);
      withCutTurns(turns, opts.cut);
      const last = turns.at(-1);

      // Asked and nothing written since: claude went before its first message was complete, and nothing kept its words.
      !opts.running && last?.role === 'user' && !NOT_ASKED.test(last.text) && turns.push(Object.assign(newTurn(`${ last.id }-cut`, 'interrupted'), { createdAt: last.createdAt }));

      return turns.length > maxTurns ? turns.slice(-maxTurns) : turns;
    },
  };
}

/**
 * Hydrate canonical turns from an Antigravity (`agy`) JSONL transcript.
 *
 * Supports Antigravity's native step schema (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC` tool outputs)
 * as well as simplified role-based JSONL entries (`role: 'user' | 'assistant'`, `thought`, `tool_call`, `tool_result`).
 *
 * @param {string} sessionId
 * @param {object} [opts]
 * @param {string} [opts.home]
 * @param {string} [opts.geminiDir]
 * @param {string} [opts.appDataDir]
 * @param {string} [opts.filePath] Explicit transcript file path override (useful in tests)
 * @param {number} [opts.maxBytes]
 * @param {number} [opts.maxTurns]
 * @returns {Array<object>}
 */
export function hydrateAgyTurns(sessionId, opts = {}) {
  try {
    const filePath = opts.filePath || agyTranscriptPath(sessionId, opts);
    const lines = readTailLines(filePath, opts);

    if (lines.length === 0) {
      return [];
    }

    const maxTurns = Number.isFinite(opts.maxTurns) && opts.maxTurns > 0 ? opts.maxTurns : DEFAULT_MAX_TURNS;
    const turns = [];
    const toolCallsById = new Map();
    let currentAssistant = null;
    let pendingCalls = [];
    let seq = 0;

    const finalizeAssistant = (isFinal = false) => {
      if (!currentAssistant) {
        return;
      }
      if (isFinal && !currentAssistant.text.trim() && (currentAssistant.toolCalls.length > 0 || currentAssistant.thought)) {
        currentAssistant.status = 'interrupted';
      }
      if (currentAssistant.text || currentAssistant.thought || currentAssistant.toolCalls.length > 0) {
        turns.push(currentAssistant);
      }
      currentAssistant = null;
      pendingCalls = [];
    };

    const ensureAssistant = (createdAt, stepIdx) => {
      if (!currentAssistant) {
        seq += 1;
        currentAssistant = {
          id:        `hist-agy-${ stepIdx ?? seq }`,
          role:      'assistant',
          text:      '',
          thought:   '',
          toolCalls: [],
          status:    'completed',
          createdAt,
        };
      }

      return currentAssistant;
    };

    for (const line of lines) {
      let entry;

      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const type = String(entry.type || '');
      const source = String(entry.source || '');
      const role = String(entry.role || '').toLowerCase();
      const createdAt = parseTimestamp(entry.created_at || entry.timestamp, Date.now());
      const stepIdx = entry.step_index;

      if (source === 'SYSTEM' || type === 'SYSTEM_MESSAGE' || type === 'CHECKPOINT') {
        continue;
      }

      // 1. User message
      if (type === 'USER_INPUT' || source === 'USER' || role === 'user') {
        const rawText = unwrapAgyUserText(extractTextContent(entry.content ?? entry.text ?? entry.message?.content));

        if (rawText) {
          finalizeAssistant();
          seq += 1;
          turns.push({
            id:          `hist-user-${ stepIdx ?? seq }`,
            role:        'user',
            text:        rawText,
            attachments: [],
            createdAt,
          });
        }
        continue;
      }

      // 2. Explicit tool_result record (generic format)
      if (type === 'tool_result' || type === 'TOOL_RESULT') {
        const callId = entry.toolCallId || entry.tool_call_id || entry.id || '';
        const call = (callId ? toolCallsById.get(callId) : null) || pendingCalls.shift();

        if (call) {
          const outText = extractTextContent(entry.rawOutput ?? entry.output ?? entry.content ?? entry.result);

          call.rawOutput = outText;
          call.status = entry.is_error || entry.isError || entry.status === 'ERROR' ? 'error' : 'completed';
        }
        continue;
      }

      // 3. Explicit tool_call / function_call record (generic format)
      if (type === 'tool_call' || type === 'function_call') {
        const turn = ensureAssistant(createdAt, stepIdx);
        const toolCallId = entry.toolCallId || entry.id || `hist-tool-${ stepIdx ?? seq }-${ turn.toolCalls.length }`;
        const name = entry.title || entry.name || '';
        const call = {
          toolCallId,
          title:     name,
          kind:      entry.kind || inferAgyToolKind(name),
          status:    entry.status || 'completed',
          rawInput:  entry.rawInput ?? entry.args ?? entry.input ?? null,
          rawOutput: entry.rawOutput ?? entry.output ?? null,
        };

        call.textAt = turn.text.length;
        turn.toolCalls.push(call);
        toolCallsById.set(toolCallId, call);
        pendingCalls.push(call);
        continue;
      }

      // 4. Native Antigravity GENERIC tool output step
      const rawCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : (Array.isArray(entry.toolCalls) ? entry.toolCalls : []);
      const contentStr = typeof entry.content === 'string' ? entry.content : extractTextContent(entry.content ?? entry.text);

      if (type !== 'PLANNER_RESPONSE' && (type === 'GENERIC' || source === 'MODEL') && rawCalls.length === 0 && contentStr && (pendingCalls.length > 0 || AGY_TOOL_ENVELOPE.test(contentStr))) {
        const call = pendingCalls.shift() || currentAssistant?.toolCalls?.find((c) => c.rawOutput === null);

        if (call) {
          const body = contentStr.replace(AGY_ENVELOPE_LINES, '').trim();
          const codeMatch = AGY_EXIT_CODE.exec(body);
          const exitCode = codeMatch ? Number(codeMatch[1]) : null;

          // agy's "A1: <answer>", a line for each question.
          const said = call.title === agyTitle('ask_question') ? [...body.matchAll(/^A\d+: ([^]*?)(?=\nA\d+: |$(?![^]))/gm)].map((m) => m[1].trim()) : [];

          call.rawOutput = said.length ? answeredText(call.rawInput?.questions, said.map((one) => (one === 'User Skipped' ? '' : one))) : body;
          call.status = (entry.status === 'ERROR' || (exitCode !== null && exitCode !== 0)) ? 'error' : 'completed';
        }
        continue;
      }

      // 5. Assistant / PLANNER_RESPONSE step
      if (type === 'PLANNER_RESPONSE' || source === 'MODEL' || role === 'assistant') {
        const thoughtText = typeof entry.thinking === 'string'
          ? entry.thinking
          : (typeof entry.thought === 'string' ? entry.thought : '');
        const text = contentStr;

        if (!thoughtText && !text && rawCalls.length === 0) {
          continue;
        }
        const turn = ensureAssistant(createdAt, stepIdx);

        if (thoughtText) {
          turn.thought = appendSection(turn.thought, thoughtText);
        }
        if (text) {
          turn.text = appendSection(turn.text, text);
        }
        for (let i = 0; i < rawCalls.length; i++) {
          const c = rawCalls[i];

          if (!c || typeof c !== 'object') {
            continue;
          }
          const name = String(c.name || c.title || '');
          const toolCallId = c.id || c.toolCallId || `hist-tool-${ stepIdx ?? seq }-${ i }`;
          const call = {
            toolCallId,
            title:     agyTitle(name),
            kind:      c.kind || inferAgyToolKind(name),
            status:    'completed',
            rawInput:  c.args ?? c.rawInput ?? c.input ?? null,
            rawOutput: c.rawOutput ?? c.output ?? null,
          };

          call.textAt = turn.text.length;
          turn.toolCalls.push(call);
          toolCallsById.set(toolCallId, call);
          if (call.rawOutput === null) {
            pendingCalls.push(call);
          }
        }
      }
    }

    finalizeAssistant(true);
    withCutTurns(turns, opts.cut);

    return turns.length > maxTurns ? turns.slice(-maxTurns) : turns;
  } catch {
    return [];
  }
}

/**
 * Hydrate canonical turns for any supported structured adapter mode (`acp` or `stream-json`).
 *
 * @param {'acp' | 'stream-json' | string} adapterMode
 * @param {string} sessionId
 * @param {object} [opts]
 * @returns {Array<object>}
 */
export function hydrateAdapterHistory(adapterMode, sessionId, opts = {}) {
  if (!sessionId) {
    return [];
  }
  if (adapterMode === 'acp') {
    return hydrateAgyTurns(sessionId, opts);
  }
  if (adapterMode === 'stream-json') {
    return hydrateClaudeTurns(sessionId, opts);
  }

  return [];
}
