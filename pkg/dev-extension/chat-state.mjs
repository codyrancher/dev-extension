// What a conversation is doing, decided from what claude wrote down rather than from what its
// terminal looks like.
//
// Plain JavaScript on purpose. This is imported by the chat view (ChatPane.vue, through
// chat.ts) and by the verifier (scripts/chat-verify.mjs), which holds it, chat-dialog.mjs and
// chat-transcript.mjs to fixtures of every screen and record claude writes, checks a claude
// binary for every word they key on, and drives a throw-away claude through the screens it
// draws without a login. One source, so the thing that is tested is the thing that ships.
//
// Four inputs, in order of authority:
//
//   1. the transcript - claude's own record: turns start with a user prompt line, end with a
//      `turn_duration` system line (or an interrupt), and in between the model's stop_reason
//      says whether it is waiting on a tool; questions are a tool_use with no result yet; the
//      input queue is written as `queue-operation` lines as it changes.
//   2. the hook state file (seed/chat-hook.mjs) - SessionStart, UserPromptSubmit, Stop,
//      Notification, SessionEnd - for the moments the transcript is silent: the seconds before
//      a prompt line lands, and an exit.
//   3. whether the claude process is alive in the pane, which outranks both: a transcript
//      cannot say that its writer died mid-turn.
//   4. the pane's last lines, for what no other channel carries: the login flow, and the dialogs
//      claude draws without a hook to say so (a trust dialog, the login method select, the
//      rate-limit menu, a survey: chat-dialog.mjs reads them), and what the screen alone says is
//      happening - a compaction, an API retry, an automatic resume after a usage limit.

import { agoCompact, formatDuration } from './time-format.mjs';

/** @typedef {{ phase: 'absent'|'gone'|'idle'|'working'|'question'|'waiting'|'login', since: string, status: string, verb: string, queue: string[], question: object|null, login: object|null, model: string, modelName: string, modelFrom: string, effort: string, effortSeen: boolean, pendingModel: string, pendingEffort: string, fallbackFrom: string, modelMark: string, effortMark: string, promptMark: string, answeredMark: string, mode: string, permissionMode: string, title: string, cost: object|null, outputTokens: number, lastEnd: string, interrupted: boolean, screen: string, notice: { message: string, type: string, at: string }|null, limit: { message: string, resetsAt: string, resumeAt: string, auto: boolean }|null, retry: { error: string, inSeconds: number, attempt: number, of: number }|null, compacting: boolean, update: string }} ChatState */
import { agyUserText, agyStepCostUsd } from './agent-clis.mjs';
import {
  screenDialog, paneNotices, dialogStatus, paneAsk as askOnPane, paneHasComposer,
} from './chat-dialog.mjs';

const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** How long a Notification that is news (not an ask) is shown for. */
const NOTICE_MS = 120_000;

/**
 * Whether a hook firing is claude asking the person for something.
 *
 * The same answer agent-activity.mjs's `hookAsks` gives the conversation listing, kept here because
 * the browser runs none of agents-api's rules (refactor step A3); tests/chat-dialog.test.mjs holds
 * the two to the same answer for every type. Every Notification but `idle_prompt` used to count,
 * and the CLI sends news that way too: "Usage limit reset — Claude is continuing your task"
 * (`quota_auto_resume_fired`), "Claude Code login successful" (`auth_success`), `agent_completed`.
 * Each read as "Claude is waiting for you" while it was working.
 *
 * @param {{ event?: string, notification?: string }|null} hook
 * @returns {boolean}
 */
export function chatHookAsks(hook) {
  return !!hook && (hook.event === 'PermissionRequest' || hook.event === 'Elicitation' || hook.event === 'AgyWaiting' ||
    (hook.event === 'Notification' && CHAT_ASK_TYPES.has(String(hook.notification || ''))));
}

const CHAT_ASK_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'worker_permission_prompt', 'agent_needs_input']);

/** Parse transcript lines, dropping the partial and the unreadable. */
export function parseEntries(lines) {
  const out = [];

  for (const line of lines) {
    if (!line || !line.trim()) {
      continue;
    }
    try {
      const entry = JSON.parse(line);

      if (entry && typeof entry === 'object') {
        out.push(entry);
      }
    } catch {
      // A line cut mid-write; the next read completes it.
    }
  }

  return out;
}

function blocksOf(entry) {
  const content = entry?.message?.content;

  if (typeof content === 'string') {
    return [{ type: 'text', text: content }];
  }

  return Array.isArray(content) ? content : [];
}

function textOf(entry) {
  return blocksOf(entry).filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n').trim();
}

/** A user line that is the person (or a queued prompt) speaking - not a tool result, not the CLI's furniture. */
export function isPromptEntry(entry) {
  if (entry.type !== 'user' || entry.isMeta === true) {
    // isMeta: the CLI's own line (the `[Image: source: …]` companion of a pasted image), not
    // the person's and not a turn of its own.
    return false;
  }
  const blocks = blocksOf(entry);

  if (blocks.some((b) => b.type === 'tool_result')) {
    return false;
  }
  const text = textOf(entry);

  if (!text && !blocks.some((b) => b.type === 'image')) {
    return false;
  }
  if (/^\[Request interrupted by user/.test(text)) {
    return false;
  }
  // A local command (`/model`, `/cost`), its output and the caveat the CLI writes above them
  // are all user lines; the command ran inside the CLI and no turn started for it. Matched on
  // the tag families rather than a list of tags: `<local-command-caveat>` was the one the list
  // did not have, and it read as a prompt for twenty seconds after every `/model`.
  // A `!command` run in the terminal (`<bash-input>`, `<bash-stdout>`) and a `#` memory line are
  // the same: the CLI's, and no turn.
  if (/^<(local-command-|command-|bash-(?:input|stdout|stderr)>|user-memory-input>)/.test(text)) {
    return false;
  }
  // A background task's completion (`<task-notification>`) is a user line too, and it does
  // start a turn - claude picks the result up and works - so it counts here, for the phase.
  // It is not the person speaking, and the chat shows it as a note (chat.ts, noteFrom).

  return true;
}

export function isInterruptEntry(entry) {
  return entry.type === 'user' && /^\[Request interrupted by user/.test(textOf(entry));
}

function isTurnEnd(entry) {
  if (entry.type === 'system' && (entry.subtype === 'turn_duration' || entry.subtype === 'stop_hook_summary')) {
    return true;
  }
  if (entry.type === 'assistant') {
    const stop = entry.message?.stop_reason;

    return stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens';
  }

  return isInterruptEntry(entry);
}

/**
 * The conversation so far, folded and handed back to the model.
 *
 * A compact writes it into the transcript as a plain `user` line - not meta, real text, no
 * tool results - so every test isPromptEntry makes says it is somebody speaking.
 */
function isCompactSummary(entry) {
  return entry.isCompactSummary === true ||
    /^This session is being continued from a previous conversation/.test(textOf(entry));
}

/**
 * A line that starts a turn.
 *
 * NOT a compact's summary, and that omission is what left a finished conversation reading
 * "Working for 104h 45m". A compact lands AFTER the turn that triggered it has ended, so its
 * summary became the newest turn start with no end after it and `lastStart > lastEnd` stayed
 * true for ever. Measured on six live transcripts: in every one, the summary sits after the
 * last `turn_duration`, and `deriveState` on one of them - a workspace deleted days ago -
 * answers `working`.
 *
 * A `<task-notification>` and a `<system-reminder>` DO start one: claude picks either up and
 * works. So this is not `!isCliPrompt`, which covers all three; only the summary is excluded,
 * because only the summary is the conversation being handed back rather than something new
 * arriving in it.
 */
function isTurnStart(entry) {
  return (isPromptEntry(entry) && !isCompactSummary(entry)) || !!metaTurnStart(entry) ||
    (entry.type === 'queue-operation' && entry.operation === 'dequeue');
}

/**
 * A turn the CLI started for itself, written as a meta user line: what woke it, or ''.
 *
 * A /loop or ScheduleWakeup prompt (`turnOrigin: scheduled`), the resume after a usage limit
 * resets (`origin.kind: auto-continuation`), a message from another session (`peer`) and the
 * notice that a session it was watching went idle. Each starts a real turn - claude reads it and
 * works - and none was counted as one, so the chat said "Ready" over all of that work.
 *
 * @param {object} entry
 * @returns {''|'scheduled'|'auto-continuation'|'peer'|'idle-notice'}
 */
export function metaTurnStart(entry) {
  // `promptSource: system` on most; a peer's message delivered between turns carries only its
  // `origin` (2.1.332).
  if (entry?.type !== 'user' || entry.isMeta !== true || (entry.promptSource !== 'system' && !entry.origin?.kind)) {
    return '';
  }
  const kind = String(entry.origin?.kind || '');
  const said = textOf(entry);

  if (entry.turnOrigin === 'scheduled' || entry.wakeupSource || kind === 'scheduled') {
    return 'scheduled';
  }
  if (kind === 'auto-continuation' || /^Your claude\.ai usage limit has reset/i.test(said)) {
    return 'auto-continuation';
  }
  if (kind === 'peer' || kind === 'coordinator' || /^Another Claude session sent a message/i.test(said) || /^\s*<(agent-message|cross-session-message|teammate-message)\b/.test(said)) {
    return 'peer';
  }
  if (/^\[Cross-session idle notice\]/.test(said)) {
    return 'idle-notice';
  }

  return '';
}

/**
 * The usage limit the conversation stopped on, while it still applies.
 *
 * The CLI writes it as a synthetic assistant line (`isApiErrorMessage`, `error: rate_limit`) and,
 * when it will carry on by itself, an informational line "Usage limit reached · continuing
 * automatically at 7:20pm · esc to cancel"; "Usage limit reset · continuing automatically" or a
 * reply after it ends it. The chat drew the error as ordinary prose and then said "Ready".
 *
 * @param {object[]} entries
 * @param {{ resume?: { at: string } | null }} [notices] what the screen says (paneNotices)
 * @returns {null | { message: string, resetsAt: string, resumeAt: string, auto: boolean }}
 */
export function usageLimit(entries, notices = {}, screenRead = false) {
  let resumeAt = notices?.resume?.at || '';
  let auto = !!notices?.resume;
  // With the screen read, it alone says whether the resume is still coming: Escape cancels it
  // there and writes nothing to the transcript, whose "continuing automatically" line stays.
  const fromScreen = screenRead;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];

    if (isRealReply(entry) || (isTurnStart(entry) && metaTurnStart(entry) !== 'auto-continuation' && !isApiErrorEntry(entry))) {
      return null;
    }
    if (entry.type === 'system' && entry.subtype === 'informational') {
      const said = String(entry.content || '');

      if (/^Usage limit reset/i.test(said)) {
        return null;
      }
      const at = /continuing automatically at ([^·]+?)\s*(?:·|$)/i.exec(said);

      if (at && !resumeAt) {
        resumeAt = at[1].trim();
        auto = auto || !fromScreen;
      }
      continue;
    }
    if (metaTurnStart(entry) === 'auto-continuation') {
      return null;
    }
    if (isApiErrorEntry(entry) && isLimitText(entry)) {
      const message = textOf(entry);

      return {
        message, resetsAt: /resets ([^·\n]+)/i.exec(message)?.[1]?.trim() || '', resumeAt, auto,
      };
    }
  }

  return null;
}

/** A line the CLI wrote for an API error, not a model's reply. */
function isApiErrorEntry(entry) {
  return entry.type === 'assistant' && entry.isApiErrorMessage === true;
}

/** Whether an API error is a usage limit, by its kind first and its words second. */
function isLimitText(entry) {
  return entry.error === 'rate_limit' || /usage_limit/.test(String(entry.apiError || '')) ||
    /hit your .*limit|reached your .*limit|out of usage|out of .*credits|usage limit/i.test(textOf(entry));
}

/** The model fields of a state with no evidence yet. */
export function noModelEvidence() {
  return {
    model:         '',
    modelName:     '',
    modelFrom:     '',
    effort:        '',
    effortSeen:    false,
    pendingModel:  '',
    pendingEffort: '',
    fallbackFrom:  '',
    modelMark:     '',
    effortMark:    '',
    promptMark:    '',
    answeredMark:  '',
  };
}

/**
 * An id without its `[1m]`.
 *
 * The fold records which model, not which context window. The suffix is no evidence of the window
 * in either direction: from CLI 2.1.311 requestedModel stops carrying it with no /model in sight,
 * and transcripts hold replies with no suffix anywhere at over 800k context tokens. It also
 * depends on how much of the file was read, so keeping it made a reload change the answer.
 */
const baseModel = (id) => String(id || '').trim().replace(/\[1m\]$/i, '');
const markOf = (entry) => String(entry.uuid || entry.timestamp || '');

/**
 * A reply a model actually wrote.
 *
 * `<synthetic>` is what the CLI stamps on an API error it writes down itself. No model ran, and
 * a conversation that ends on one would otherwise read `<synthetic>` for ever.
 */
function isRealReply(entry) {
  const model = entry.message?.model;

  return entry.type === 'assistant' && typeof model === 'string' && !!model &&
    model !== '<synthetic>' && !entry.isApiErrorMessage;
}

/**
 * The text of a line that records a slash command: a user line up to CLI 2.1.317, and since
 * 2.1.328 a `system` line of subtype `local_command` with the same tags in `content`. Reading only
 * the first left `/model` and `/effort` typed from 2.1.328 on unseen by the model label.
 */
export function commandText(entry) {
  if (entry?.type === 'system' && entry.subtype === 'local_command') {
    return typeof entry.content === 'string' ? entry.content.trim() : '';
  }

  return entry?.type === 'user' ? textOf(entry) : '';
}

/** What a slash command printed, ANSI stripped; null for any other line. */
function commandOutput(entry) {
  const said = commandText(entry);

  if (!said) {
    return null;
  }
  const match = /^<local-command-std(?:out|err)>([\s\S]*?)(?:<\/local-command-std(?:out|err)>|$)/.exec(said);

  // eslint-disable-next-line no-control-regex
  return match ? match[1].replace(/\x1b\[[0-9;]*m/g, '').trim() : null;
}

/** The slash command a user line is the record of, without its slash; '' for any other line. */
function commandName(entry) {
  const text = commandText(entry);

  if (!text) {
    return '';
  }

  return (/^<(?:command-|local-command-caveat)/.test(text) && /<command-name>\/?([\w:-]+)<\/command-name>/.exec(text)?.[1]) || '';
}

/**
 * The id `/model` says it set, which is resolved: `/model opus[1m]` prints claude-opus-5[1m].
 *
 * Backticks on newer CLIs, bare on older ones. An older CLI also printed prose ("Set model to
 * Sonnet"), which names no id and is not one to display as a version, so it is ignored.
 */
function setModelFrom(output) {
  const match = /^(?:Set model to|Kept model as)\s+(`?)([^\s`<]+)\1/i.exec(output);

  return match && (match[1] || /^claude-/i.test(match[2]) || /\[1m\]$/i.test(match[2])) ? baseModel(match[2]) : '';
}

/**
 * The level `/effort` says it set; an older CLI's `/model` could set one too ("Set model to X with
 * max effort"). `auto` counts: it is a level chosen, and what was showing is no longer true.
 * Wording from the CLI's binary, since no sampled transcript has one. `Not applied: …` answers
 * nothing.
 */
function setEffortFrom(output) {
  const match = /^Set effort level to\s+`?([a-z]+)`?/i.exec(output) ||
    /^Effort\b.*\bset to '?([a-z]+)'? instead/i.exec(output) ||
    /^Set model to\s+\S+\s+with\s+`?([a-z]+)`?\s+effort\b/i.exec(output);

  return match ? match[1].toLowerCase() : '';
}

/**
 * The model and effort this conversation is on, from its own record, latest evidence winning.
 *
 * Each reply is stamped with both, and that stamp matches the API request every time it can be
 * checked. The rest covers the moments before a reply: `/model` and `/effort` print their answer
 * at once but nothing structured is written until the next turn, so they are held as pending
 * rather than overwriting the running value. A command used mid-turn is followed by more replies
 * from the old model, and those must not flicker the label back; pending ends at a reply that
 * matches it, or at any reply to a prompt newer than the command.
 *
 * Deliberately not read: `advisorModel` (a different model, on most lines), `attachment.model`
 * (on unrelated attachments), `cost-state.modelUsage` (cumulative, includes background haiku).
 */
export function foldModel(entries) {
  const out = noModelEvidence();
  let namedId = ''; // Whose name out.modelName is.
  let replied = false;
  let fallbackTo = ''; // The model the fallback landed on: it is only news while that is running.
  let lastCommand = ''; // Whose answer the next stdout is: the CLI writes the name just above it.
  let pendingModelAt = '';
  let pendingEffortAt = '';

  for (const entry of entries) {
    // A subagent's own model and effort, not this conversation's.
    if (entry.isSidechain) {
      continue;
    }
    if (isTurnStart(entry)) {
      out.promptMark = markOf(entry);
    }

    if (isRealReply(entry)) {
      const served = baseModel(entry.message.model);
      const requested = typeof entry.requestedModel === 'string' ? baseModel(entry.requestedModel) : '';

      if (requested && requested !== served && /^claude-/.test(requested)) {
        out.fallbackFrom = requested;
        fallbackTo = served;
      } else if (requested === served || served !== fallbackTo) {
        out.fallbackFrom = '';
      }
      out.model = served;
      out.modelFrom = 'reply';
      replied = true;
      // Cleared when absent: a model with no effort must not keep the last model's level.
      out.effort = String(entry.perTurnEffort || entry.effort || '');
      out.effortSeen = out.effortSeen || !!out.effort;
      out.answeredMark = out.promptMark;
      if (out.pendingModel && (out.pendingModel === served || out.promptMark !== pendingModelAt)) {
        out.pendingModel = '';
      }
      if (out.pendingEffort && (out.pendingEffort === out.effort || out.promptMark !== pendingEffortAt)) {
        out.pendingEffort = '';
      }
      continue;
    }

    if (entry.type === 'attachment' && entry.attachment?.type === 'model' && entry.attachment.identity?.modelId) {
      const id = baseModel(entry.attachment.identity.modelId);

      namedId = id;
      out.modelName = String(entry.attachment.identity.marketingName || '').replace(/\s*\(1M context\)$/i, '');
      // Written before the reply, so it is what covers the first prompt. For a model already
      // replying it adds nothing unless it names a different one.
      if (!replied || out.model !== id) {
        out.model = id;
        out.modelFrom = 'identity';
      }
      if (id !== fallbackTo) {
        out.fallbackFrom = '';
      }
      if (out.pendingModel && (out.pendingModel === id || out.promptMark !== pendingModelAt)) {
        out.pendingModel = '';
      }
      continue;
    }

    // A refusal's fallback, and the plain fallback (an overload, a model unavailable): both name
    // the model the conversation is on now. Only the first was read, so the label kept naming
    // the model that was no longer answering.
    if (entry.type === 'system' && (entry.subtype === 'model_refusal_fallback' || entry.subtype === 'model_fallback')) {
      out.pendingModel = '';
      if (entry.direction === 'revert') {
        out.fallbackFrom = '';
      } else if (entry.fallbackModel) {
        out.fallbackFrom = baseModel(entry.originalModel);
        out.model = baseModel(entry.fallbackModel);
        out.modelFrom = 'identity';
        fallbackTo = out.model;
      }
      continue;
    }

    lastCommand = commandName(entry) || lastCommand;
    const output = commandOutput(entry);

    if (output === null) {
      continue;
    }
    const model = setModelFrom(output);
    const effort = setEffortFrom(output);

    // By the command that printed it, so one command's answer does not retire a choice of the
    // other's; by the wording too, for a line whose name was before the part of the file read.
    if (model || lastCommand === 'model') {
      out.modelMark = markOf(entry);
    }
    if (effort || lastCommand === 'effort') {
      out.effortMark = markOf(entry);
    }
    lastCommand = '';

    if (model) {
      out.pendingModel = model === out.model ? '' : model;
      pendingModelAt = out.promptMark;
      out.fallbackFrom = '';
    }
    if (effort) {
      out.pendingEffort = effort === out.effort ? '' : effort;
      pendingEffortAt = out.promptMark;
    }
  }

  if (namedId !== out.model) {
    out.modelName = '';
  }

  return out;
}

/**
 * The CLI's input queue, replayed from its own record of it.
 *
 * `enqueue` adds what was typed while claude was busy; `dequeue` takes the front to start a
 * turn on it; `remove` takes a named one out (absorbed into the running turn, or deleted);
 * `popAll` empties it. What is left is what is still waiting - and it is the CLI's list, not a
 * guess made from matching text, so a message shows as queued exactly as long as it is.
 *
 * It is not a complete ledger, though, and that is worth knowing before trusting the depth it
 * reports. Replayed over a live review conversation (pr-19720, 105 operations), the CLI wrote
 * one `remove` for content it had never written an `enqueue` for, and three `enqueue`s whose
 * items left again with no operation of any kind. So the fold drifts, and the one thing it
 * must not do is turn that drift into the deletion of something real: a `remove` the queue
 * cannot place used to take the FRONT instead, which is how one unplaceable line at 18:48 put
 * the head permanently off by one - from then on every `dequeue` took a phantom and left the
 * item the CLI had actually started a turn on sitting in the list for ever.
 *
 * So an unplaceable `remove` does nothing now. The queue is whose-message-is-waiting, and the
 * answer to "which one did this take out" being unknown is not a licence to take out another.
 * What is left over by the drift is handled where it is read rather than here: the CLI's own
 * lines are not messages, so neither `promptRecords` nor the chat's log counts them.
 *
 * A `dequeue` names nothing either, and taking the front for it is the same mistake in the other
 * direction. The drift leaves its phantoms at the front - a background task's notice the CLI
 * enqueued and then let go of without a word - so the next dequeue took the phantom and the
 * person's message, which claude had just started a turn on, stayed in the list as "in claude's
 * queue" for the rest of the session. Measured on pr-222: "Reduce every comment to be no more
 * than 2 lines." was enqueued, dequeued and answered at 02:46, and read as queued until the pane
 * closed. A dequeue is followed, a few lines on, by the prompt line of the turn it started, so
 * that line says which item went: the one whose words it carries. The front is only the answer
 * when nothing does.
 */
export function foldQueue(entries, sinceIndex = 0) {
  let queue = [];

  for (let i = sinceIndex; i < entries.length; i++) {
    const entry = entries[i];

    if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command') {
      const key = promptKey(entry.attachment.prompt);
      const at = key ? queue.findIndex((queued) => promptKey(queued) === key) : -1;

      if (at >= 0) {
        queue.splice(at, 1);
      }
      continue;
    }
    if (entry.type !== 'queue-operation') {
      continue;
    }
    const content = typeof entry.content === 'string' ? entry.content : '';

    switch (entry.operation) {
    case 'enqueue': queue.push(content); break;
    case 'dequeue': {
      const started = dequeuedKeys(entries, i);
      let at = -1;

      for (const key of started) {
        at = queue.findIndex((queued) => promptKey(queued) === key);
        if (at >= 0) {
          break;
        }
      }
      queue.splice(at >= 0 ? at : 0, 1);
      break;
    }
    case 'remove': {
      let at = queue.indexOf(content);

      if (at < 0) {
        const key = promptKey(content);

        if (key) {
          at = queue.findIndex((queued) => promptKey(queued) === key);
        }
      }
      // Nothing when it names nothing here: see above. The CLI writes these, and the front is
      // not a fair substitute for an item this fold never saw arrive.
      if (at >= 0) {
        queue.splice(at, 1);
      }
      break;
    }
    case 'popAll': queue = []; break;
    default: break;
    }
  }

  return queue;
}

/** How far past a `dequeue` its turn's prompt line is looked for: it lands within a few lines. */
const DEQUEUE_REACH = 60;

/**
 * The words a `dequeue` may have started a turn on, as they compare (promptKey), nearest first;
 * none when the prompt line is not in what has been read yet - the tail of a live file.
 *
 * Every user line up to the next dequeue, meta ones included. What the CLI queues for itself is
 * written as meta when it is dequeued - a /loop or ScheduleWakeup prompt is `isMeta: true` with
 * `promptSource: system` - so a reading of only the person's lines left those in the list.
 */
function dequeuedKeys(entries, at) {
  const end = Math.min(entries.length, at + DEQUEUE_REACH);
  const keys = [];

  for (let j = at + 1; j < end; j++) {
    const entry = entries[j];

    if (entry.type === 'queue-operation' && entry.operation === 'dequeue') {
      break;
    }
    if (entry.type !== 'user' || blocksOf(entry).some((b) => b.type === 'tool_result')) {
      continue;
    }
    const key = promptKey(textOf(entry));

    if (key) {
      keys.push(key);
    }
  }

  return keys;
}

/** The question claude is waiting on, if the last one it asked has no answer yet. */
export function pendingQuestion(entries) {
  const answered = new Set();

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];

    if (entry.type === 'user') {
      for (const b of blocksOf(entry)) {
        if (b.type === 'tool_result') {
          answered.add(b.tool_use_id);
        }
      }
      continue;
    }
    if (entry.type !== 'assistant') {
      continue;
    }
    for (const b of blocksOf(entry)) {
      if (b.type !== 'tool_use') {
        continue;
      }
      if (QUESTION_TOOLS.has(b.name)) {
        if (answered.has(b.id)) {
          return null;
        }

        return {
          id:        b.id,
          tool:      b.name,
          at:        entry.timestamp || '',
          questions: b.name === 'AskUserQuestion' ? (b.input?.questions || []) : [],
          plan:      b.name === 'ExitPlanMode' ? String(b.input?.plan || '') : '',
        };
      }
      // Any other tool call after the question means it was answered and the turn moved on.
      if (!answered.has(b.id)) {
        // An unanswered non-question tool: claude is mid-tool, no question pending.
        return null;
      }
    }
  }

  return null;
}

/**
 * The question claude has up, from its PermissionRequest hook rather than the transcript.
 *
 * Since 2.1.339 the transcript gets an AskUserQuestion or ExitPlanMode call only together with its
 * answer, so while the dialog waits nothing is pending there, and the card was drawn off the screen:
 * the question wrapped to the pane's width and, of several, no way to tell which one is up. The hook
 * carries the call whole (chat-hook.mjs keeps it on the Notification that says the dialog is up), so
 * it is the record, for as long as the call has no result in the transcript and the screen shows its
 * dialog. A subagent's call is not what the conversation waits on.
 *
 * @param {object|null} hook     the hook's state file
 * @param {object[]} entries     the transcript
 * @param {string} paneText
 * @param {number} [now]
 */
export function hookQuestion(hook, entries, paneText, now = Date.now()) {
  const asked = hook?.permission;
  const up = hook?.event === 'PermissionRequest' || (hook?.event === 'Notification' && hook?.notification === 'permission_prompt');

  if (!up || !asked || !QUESTION_TOOLS.has(asked.tool) || asked.agent) {
    return null;
  }
  const questions = asked.tool === 'AskUserQuestion' && Array.isArray(asked.input?.questions) ? asked.input.questions : [];
  const plan = asked.tool === 'ExitPlanMode' ? String(asked.input?.plan || '') : '';
  // 2.1.340 sends no tool_use_id with a question's PermissionRequest, so the call is known by what it
  // asks: answered once the transcript holds the same call with a result.
  const said = (input) => (asked.tool === 'ExitPlanMode' ? String(input?.plan || '') : String(input?.questions?.[0]?.question || ''));
  const key = said(asked.input);
  const results = new Set();

  for (const entry of entries || []) {
    if (entry?.type === 'user') {
      blocksOf(entry).filter((b) => b.type === 'tool_result').forEach((b) => results.add(b.tool_use_id));
    }
  }
  for (const entry of entries || []) {
    if (entry?.type === 'assistant' && blocksOf(entry).some((b) => b.type === 'tool_use' && b.name === asked.tool && results.has(b.id) && (b.id === asked.toolUseId || said(b.input) === key))) {
      return null;
    }
  }
  if (asked.toolUseId && results.has(asked.toolUseId)) {
    return null;
  }
  const shown = asked.tool === 'ExitPlanMode' ? screenDialog(paneText, now)?.type === 'plan' : !!askOnPane(paneText, now);

  if (!shown || !key) {
    return null;
  }

  return {
    id:   String(asked.toolUseId || `asked:${ key.replace(/\s+/g, ' ').slice(0, 80) }`),
    tool: asked.tool,
    at:   hook.at || '',
    questions,
    plan,
  };
}

// The question tool's dialog read off the pane (questionStep, paneAsk and the keys it takes) lives
// in chat-dialog.mjs now, with every other dialog of the CLI's; these names are kept here for the
// callers and tests that have always imported them from this file.
export {
  questionStep, paneAsk, chatAboutKey, isPreviewQuestion,
} from './chat-dialog.mjs';

const OAUTH_RE = /(https:\/\/(?:claude\.com|claude\.ai|console\.anthropic\.com)\/[^\s]*oauth[^\s]*)/i;

/** The login flow, the one state only the pane shows. */
export function loginFrom(paneText) {
  const flat = String(paneText || '').replace(/\r/g, '').split('\n').slice(-40).map((l) => l.replace(/[│┃]/g, ' ').trimEnd()).join('\n');
  const url = OAUTH_RE.exec(flat.replace(/\n(?=\S)/g, ''))?.[1] || '';
  const code = /Paste code here/i.test(flat);

  if (!url && !code) {
    return null;
  }

  return { kind: code ? 'code' : 'login', url };
}

/** The spinner's verb, when the pane has one ("Herding" from "✻ Herding… (5m 30s · ↓ 25.2k tokens)"). */
export function verbFrom(paneText) {
  const lines = String(paneText || '').replace(/\r/g, '').split('\n').slice(-12);

  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*[✻✽✶✳·∗*]\s*([A-Z][a-z]+)(?: [a-z]+)?…/.exec(lines[i]);

    if (m) {
      return m[1];
    }
  }

  return '';
}

export function duration(ms) {
  return formatDuration(ms);
}

export function tokens(n) {
  return n >= 1000 ? `${ (n / 1000).toFixed(1) }k` : String(n);
}

/**
 * The state, from the four inputs.
 *
 * @param {object} input
 * @param {object[]} input.entries   parsed transcript lines, in file order
 * @param {object|null} input.hook   the last hook event (chat-hook.mjs), or null
 * @param {boolean} input.attached   the tmux session exists
 * @param {boolean} input.alive      a claude process is running in it
 * @param {string} input.paneText    the pane's last lines
 * @param {string} [input.cli]       which CLI holds the pane; claude's screen readers run for claude only
 * @param {number} [input.now]       ms
 * @returns {ChatState}
 */
export function deriveState(input) {
  const {
    entries = [], hook = null, attached = false, alive = false, paneText: rawPane = '', cli = 'claude',
  } = input;
  // claude's screen readers read claude's screens only: another CLI's pane is read by its own reader
  // (agy-state.mjs), and its words read as claude's are a survey to dismiss or a dialog that is not.
  const paneText = cli === 'claude' ? rawPane : '';
  const now = input.now || Date.now();
  const state = {
    phase:          'idle',
    since:          '',
    status:         '',
    verb:           '',
    queue:          [],
    question:       null,
    login:          null,
    ...foldModel(entries),
    mode:           '',
    permissionMode: '',
    title:          '',
    cost:           null,
    outputTokens:   0,
    lastEnd:        '',
    interrupted:    false,
    screen:         '',
    notice:         null,
    limit:          null,
    retry:          null,
    compacting:     false,
    update:         '',
    context:        '',
  };

  // The facts that ride on the transcript whatever the phase is.
  let lastStart = -1;
  let lastEnd = -1;
  let lastStartAt = '';
  let lastEndAt = '';
  let sessionStartIndex = 0;

  let agyCost = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (entry.type === 'mode' && entry.mode) {
      state.mode = entry.mode;
    }
    if (entry.type === 'permission-mode' && entry.permissionMode) {
      state.permissionMode = entry.permissionMode;
    }
    if (entry.type === 'ai-title' && entry.aiTitle) {
      state.title = entry.aiTitle;
    }
    if (entry.type === 'cost-state') {
      state.cost = {
        totalCostUSD: entry.totalCostUSD || 0, modelUsage: entry.modelUsage || {}, totalDuration: entry.totalDuration || 0,
      };
    } else if (entry.type === 'PLANNER_RESPONSE' || entry.type === 'CHECKPOINT') {
      agyCost += agyStepCostUsd(entry);
    }
    if (isTurnStart(entry)) {
      lastStart = i;
      lastStartAt = entry.timestamp || lastStartAt;
    }
    if (isTurnEnd(entry)) {
      lastEnd = i;
      lastEndAt = entry.timestamp || lastEndAt;
      state.interrupted = isInterruptEntry(entry);
    }
  }
  if (!state.cost && agyCost > 0) {
    state.cost = {
      totalCostUSD: Math.round(agyCost * 10000) / 10000, modelUsage: {}, totalDuration: 0,
    };
  }

  // The hook's SessionStart, if newer than the transcript's last queue activity, empties the
  // queue: claude starts with nothing queued, whatever the file still says was.
  if (hook?.event === 'SessionStart' && hook.at) {
    const startedAt = Date.parse(hook.at);

    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].type === 'queue-operation' && Date.parse(entries[i].timestamp || '') < startedAt) {
        sessionStartIndex = i + 1;
        break;
      }
    }
  }
  state.queue = foldQueue(entries, sessionStartIndex);
  state.lastEnd = lastEndAt;

  // Output this turn, for the status line.
  if (lastStart > lastEnd) {
    for (let i = lastStart; i < entries.length; i++) {
      if (entries[i].type === 'assistant') {
        state.outputTokens += Number(entries[i].message?.usage?.output_tokens || 0);
      }
    }
  }

  // Liveness first: nothing below can be true of a claude that is not running.
  if (!attached) {
    state.phase = 'absent';
    state.queue = [];

    return state;
  }
  if (!alive) {
    state.phase = 'gone';
    state.queue = [];
    // The pane's loop (claude-session.sh) says what it is doing when claude is not there:
    // restarting in a moment, or giving up after three quick exits and waiting for Enter.
    // Its own words beat a guess, and the last one is the one that stands.
    const loop = String(paneText || '').match(/\[claude (?:exited|keeps exiting|cannot connect)[^\]]*\]/g);

    if (loop && loop.length) {
      // Without its terminal-only half ("Ctrl-C for a shell"), which is no use to anybody reading the chat.
      state.status = loop[loop.length - 1].slice(1, -1).replace(/,? *Ctrl-C for a shell/i, '');
      state.status = state.status.charAt(0).toUpperCase() + state.status.slice(1);
    } else if (hook?.event === 'SessionEnd') {
      state.status = `Claude exited (${ hook.reason || 'unknown' })`;
    } else {
      state.status = 'Claude isn\'t running';
    }

    return state;
  }

  state.login = loginFrom(paneText);
  if (state.login) {
    state.phase = 'login';
    state.status = 'Claude needs you to sign in';

    return state;
  }

  state.question = pendingQuestion(entries) || hookQuestion(hook, entries, paneText, now);
  if (state.question) {
    state.phase = 'question';
    state.since = state.question.at;
    state.status = state.question.tool === 'ExitPlanMode' ? 'Waiting for you to approve the plan' : 'Waiting for your answer';

    return state;
  }

  const hookAt = hook?.at ? Date.parse(hook.at) : 0;
  // What only the screen says: an API retry, a compaction, the resume after a usage limit.
  const notices = paneNotices(paneText);

  state.retry = notices.retry;
  // The PreCompact hook with nothing after it, or the screen's "Compacting conversation…" while a
  // turn is open. Not over a turn known to be over: a reply that quotes the spinner line just above
  // the composer read as a compaction, and a finished conversation as Working (2026-11-26). A
  // `/compact` typed after a turn has ended is the hook's to say.
  const turnOver = lastStart <= lastEnd || ((hook?.event === 'Stop' || hook?.event === 'StopFailure') && hookAt >= (Date.parse(lastStartAt || '') || 0));

  state.compacting = (hook?.event === 'PreCompact' && !!hookAt && now - hookAt < 10 * 60_000) || (notices.compacting && !turnOver);
  state.update = notices.update;
  state.context = notices.context;
  state.limit = usageLimit(entries, notices, !!String(paneText || '').trim());

  /*
   * A dialog on the screen, in any phase.
   *
   * Read only while a Notification hook said one was up, a dialog was drawn for as long as that
   * hook was the newest thing - and any line written after it (a parallel tool finishing, a
   * subagent, a background task's notice) made it "spent": the chat said "Working" and the card
   * went while the prompt still waited in the pane. And the dialogs that send no Notification at
   * all - the folder trust dialog, the login method select, the rate-limit menu, a new MCP server -
   * were never drawn. The screen is what is true now, so a dialog on it is waiting, whatever the
   * hook last said; chat-dialog.mjs knows each one by its own words, and needs the composer gone.
   */
  const screen = screenDialog(paneText, now);

  if (screen?.blocking) {
    state.phase = 'waiting';
    state.since = chatHookAsks(hook) && hook.at ? hook.at : (lastEndAt > lastStartAt ? lastEndAt : lastStartAt);
    state.status = dialogStatus(screen);
    state.screen = screen.type;

    return state;
  }
  if (screen && !screen.blocking) {
    // A survey or notice above a composer that still listens: drawn, but nothing is waiting.
    state.screen = screen.type;
  }
  // A question drawn before the transcript has its call, with the composer gone.
  const asking = askOnPane(paneText, now);

  if (asking && !paneHasComposer(paneText)) {
    state.phase = 'waiting';
    state.since = hook?.at || lastStartAt;
    state.status = 'Waiting for your answer';
    state.screen = 'question';

    return state;
  }

  // claude said it is waiting - a permission prompt, a question the transcript has not caught
  // up with, an idle prompt - and nothing has started since. The Notification hook is the CLI
  // saying so directly, and it outranks the transcript's "a turn is open" for as long as no
  // newer prompt has been submitted. Only the types that ask (hookAsks): the CLI also sends news
  // as a Notification - a usage limit reset, a login - and that is not the person being waited on.

  const startMs = lastStartAt ? Date.parse(lastStartAt) : 0;
  const endMs = lastEndAt ? Date.parse(lastEndAt) : 0;
  // A notification is spent once claude has written anything after it: the answer went in,
  // the turn moved on, and the CLI sends no "no longer waiting" of its own.
  let activityMs = 0;

  for (let i = entries.length - 1; i >= 0 && !activityMs; i--) {
    if ((entries[i].type === 'user' || entries[i].type === 'assistant') && entries[i].timestamp) {
      activityMs = Date.parse(entries[i].timestamp);
    }
  }

  const asks = chatHookAsks(hook) || (hook?.event === 'Notification' && hook.notification === 'idle_prompt');

  if (hook?.event === 'Notification' && !asks && hookAt && now - hookAt < NOTICE_MS) {
    state.notice = { message: String(hook.message || ''), type: String(hook.notification || ''), at: hook.at };
  }
  if (asks && hookAt && hookAt >= startMs - 2000 && hookAt > endMs && hookAt >= activityMs - 2000) {
    // "Waiting for your input" is sent for an empty prompt *and* for a dialog left open a
    // minute - the CLI does not distinguish. The transcript does: a turn that has started and
    // not ended is a dialog inside a turn, which is "waiting", not "ready". Reading idle_prompt
    // as idle regardless is how a question left open came to be shown as a free prompt.
    if (hook.notification === 'idle_prompt' && lastStart <= lastEnd) {
      state.phase = 'idle';
      state.since = hook.at;
      state.status = state.interrupted ? 'Interrupted' : 'Ready';
      state.queue = [];

      return state;
    }
    state.phase = 'waiting';
    state.since = hook.at;
    state.status = hook.event === 'PermissionRequest' ? 'Claude is asking for permission'
      : hook.event === 'Elicitation' ? `${ hook.server ? `MCP server ${ hook.server }` : 'An MCP server' } is asking for input`
      : hook.notification === 'idle_prompt' ? 'Claude is waiting for you in the terminal' : (hook.message || 'Claude is waiting for you in the terminal');

    return state;
  }

  // Working, by the transcript's order; the hook can only move it forward in time, which is
  // the case it exists for: the seconds between Enter and the prompt line landing, and the
  // Stop that lands before turn_duration does.
  let working = lastStart > lastEnd;

  if (hook && hookAt) {
    const startAt = lastStartAt ? Date.parse(lastStartAt) : 0;
    const endAt = lastEndAt ? Date.parse(lastEndAt) : 0;

    if (hook.event === 'UserPromptSubmit' && hookAt > endAt && hookAt >= startAt - 2000) {
      working = true;
      if (!lastStartAt || hookAt > startAt) {
        lastStartAt = hook.at;
      }
    } else if ((hook.event === 'Stop' || hook.event === 'StopFailure') && hookAt >= startAt) {
      working = false;
    } else if (hook.event === 'Notification' && hook.notification === 'idle_prompt' && hookAt >= startAt) {
      working = false;
    }
  }

  /*
   * A compaction is work the transcript does not open a turn for: `/compact` is a command, and a
   * message typed while it runs is lost (the box is not taking input), which the chat used to
   * report as "the pane never took the message" after saying "Ready" for the minute it took.
   */
  if (working || state.compacting) {
    state.phase = 'working';
    state.since = lastStartAt;
    state.verb = state.compacting ? 'Compacting' : (verbFrom(paneText) || 'Working');
    const elapsed = lastStartAt ? now - Date.parse(lastStartAt) : 0;

    state.status = state.compacting ? 'Compacting the conversation…'
      : `${ state.verb } for ${ duration(elapsed) }${ state.outputTokens ? ` · ↓ ${ tokens(state.outputTokens) } tokens` : '' }`;
    if (state.retry) {
      // An API error being retried: still working, but not making progress, and worth saying.
      state.status += ` · ${ state.retry.error }, retrying${ state.retry.of ? ` (${ state.retry.attempt }/${ state.retry.of })` : '' } in ${ state.retry.inSeconds }s`;
    }

    return state;
  }

  state.phase = 'idle';
  state.since = lastEndAt;
  state.status = state.interrupted ? 'Interrupted' : 'Ready';
  if (state.limit) {
    state.status = state.limit.auto && state.limit.resumeAt ? `Usage limit · continuing automatically at ${ state.limit.resumeAt }` : `Usage limit${ state.limit.resetsAt ? ` · resets ${ state.limit.resetsAt }` : '' }`;
  }
  /*
   * Nothing is queued in a conversation that is not doing anything.
   *
   * The CLI starts on the head of its queue the moment a turn ends - the dequeue lands within a
   * second of the turn's end, measured on every transcript in the pod - so an idle claude with
   * something in its queue is a state the CLI does not have. What the fold holds here is drift
   * (see foldQueue): items the CLI let go of without writing it down. Across 51 transcripts
   * every one of the 24 the fold still held at the end was one of those, and the chat drew the
   * person's among them as "in claude's queue" under a conversation that had long since
   * answered it.
   */
  state.queue = [];

  return state;
}

/**
 * ── What the CLI does to the words before it writes them down ──────────────────────────
 *
 * A message sent from this view is a bracketed paste into the CLI's input box (say(), in
 * ChatPane), and past about a hundred characters - or at the first newline - the box folds a
 * paste into a placeholder, `[Pasted text #1]`. At submit it writes the placeholder back out
 * into the transcript, wrapped:
 *
 *     <pasted_content id="9232">
 *     Also, it seems like I'm having an issue with the new workspace I just created …
 *     </pasted_content id="9232">
 *
 * So the sentence that was sent and the sentence that was recorded are two different strings,
 * and both of the things this view does with a person's message were wrong about it. The log
 * drew the tags, verbatim, with the sentence inside them. The matcher, comparing character for
 * character, never saw the two as one message, so the copy held while the transcript caught up
 * stayed on screen and then said it had not been delivered. One message, shown twice, the
 * second copy carrying an error.
 *
 * The closing tag carries the id, which makes it not XML, so a general tag strip does not
 * match it. Read here the way the CLI reads it - the id is four hex characters, each tag owns
 * the newline after it, and the blank lines the CLI put around the block come away with it -
 * so text that merely mentions `<pasted_content id="…">` is left alone.
 */

const PASTE_OPEN = '<pasted_content id="';
const PASTE_ID = /^[0-9a-f]{4}$/;

/** @typedef {{ kind: 'text'|'paste', text: string }} PromptPart */

/**
 * A recorded prompt as text, whatever shape it was recorded in.
 *
 * Typed, a prompt is a string. With a file attached to it, the channels that record one write
 * the content blocks claude was handed instead - a text block and an image block, the same
 * shape a user line carries - and `String()` of those is `[object Object],[object Object]`.
 * Which is what the chat printed where a person's sentence belonged, and what promptKey then
 * compared against one, so a message with a screenshot in it never matched the copy waiting
 * for it and sat there reading "not recorded".
 *
 * @param {unknown} prompt
 * @returns {string}
 */
export function promptTextOf(prompt) {
  if (prompt === null || prompt === undefined || typeof prompt === 'string') {
    return String(prompt || '');
  }
  const blocks = Array.isArray(prompt) ? prompt : [prompt];

  return blocks.filter((b) => b?.type === 'text').map((b) => String(b.text || '')).join('\n');
}

/**
 * A recorded prompt split into what was typed and what was pasted, in order.
 *
 * @param {string|unknown} text
 * @returns {PromptPart[]}
 */
export function splitPasted(text) {
  const s = promptTextOf(text);
  /** @type {PromptPart[]} */
  const parts = [];
  let from = 0;
  let at = 0;

  for (;;) {
    const open = s.indexOf(PASTE_OPEN, at);

    if (open < 0) {
      break;
    }
    const idAt = open + PASTE_OPEN.length;
    const id = s.slice(idAt, idAt + 4);

    if (!PASTE_ID.test(id) || !s.startsWith('">\n', idAt + 4)) {
      at = idAt;
      continue;
    }
    const bodyAt = idAt + 4 + 3;
    const close = `\n</pasted_content id="${ id }">`;
    const closeAt = s.indexOf(close, bodyAt - 1);

    if (closeAt < 0) {
      break;
    }
    // The blank line the CLI put in front of the block belongs to the block, not to the
    // sentence before it; the same after it. Taking them here is what makes the unwrapped
    // text read as the one thing the person sent.
    let head = open;

    for (let i = 0; i < 2 && head > from && s[head - 1] === '\n'; i++) {
      head--;
    }
    if (head > from) {
      parts.push({ kind: 'text', text: s.slice(from, head) });
    }
    parts.push({ kind: 'paste', text: s.slice(bodyAt, closeAt) });
    from = closeAt + close.length;
    for (let i = 0; i < 2 && s[from] === '\n'; i++) {
      from++;
    }
    at = from;
  }
  if (from < s.length) {
    parts.push({ kind: 'text', text: s.slice(from) });
  }

  return parts;
}

/** The same prompt as the person wrote it: the tags gone, nothing else changed. */
export function unwrapPasted(text) {
  return splitPasted(text).map((p) => p.text).join('');
}

/**
 * A prompt's text as it compares, on either side of the CLI.
 *
 * Everything the CLI rewrites between the box and the transcript comes out here, on both
 * sides, so what is compared is the sentence rather than the CLI's rendering of it:
 *
 *   - a paste, wrapped in `<pasted_content>` tags (above);
 *   - an image path - the chat's own screenshots go in as `/workspace/.images/….png` - read,
 *     replaced by `[Image #1]` (or `[Image: source: …]`) and moved to the front;
 *   - a paste the box was still showing folded, as `[Pasted text #1 +40 lines]`, or trimmed,
 *     as `[...Truncated text #1 …]`;
 *   - the spacing left behind by any of it.
 */
export function promptKey(text) {
  return unwrapPasted(text)
    .replace(/\[(?:Image|Pasted text|\.{3}Truncated text)[^\]]*\]/g, ' ')
    .replace(/(^|\s)\/\S+\.(png|jpe?g|gif|webp|bmp)(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The CLI's own user lines rather than a person's: a background task finishing, a reminder,
 * the summary a compact writes back into the conversation.
 *
 * isPromptEntry counts all three, because each of them does start a turn and the phase has to
 * say so. None of them is evidence that a message typed here landed, which is what separates
 * this from that: a `<task-notification>` arriving two seconds after Enter must not be read as
 * the message being delivered.
 */
function isCliPrompt(entry) {
  return isCompactSummary(entry) || isCliText(textOf(entry));
}

/**
 * The same question of a bare string: is this the CLI talking to itself?
 *
 * A background task finishing and a system reminder both reach claude as a user line, and the
 * CLI queues them exactly as it queues something typed. They are not the person speaking, so
 * they are not evidence that anything the person sent has landed, and the chat draws them as
 * notes where claude reads them rather than as messages (chat.ts, noteFrom - which answers this
 * same question more fully for the log, including slash commands and what they printed).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isCliText(text) {
  return MODEL_ONLY.test(String(text || ''));
}

/**
 * What is addressed to the model rather than said by the person: a background task's notice, a
 * system reminder, and a message from another agent or session - `<agent-message from="…">`, which
 * claude delivers as a queued prompt, `<cross-session-message>`, `<teammate-message>` - with the
 * prefix claude writes in front of one it delivers between turns. The queue lists these like
 * anything typed, and a list that drew them drew another agent's report as "You · in Claude's
 * queue" (2026-11-26).
 */
export const MODEL_ONLY = /^\s*(?:Another Claude session sent a message:\s*)?<(task-notification|system-reminder|agent-message|cross-session-message|teammate-message)\b/;

/**
 * Every record of a prompt having reached claude, oldest first.
 *
 * Five channels write one and a message appears in whichever is quickest, so this is the whole
 * evidence that something typed here landed: the CLI's live input queue, the UserPromptSubmit
 * hook, the `enqueue` written when a message is typed into a running turn, the attachment
 * written when that message is absorbed into the turn, and the user line of the transcript.
 *
 * `at` is when claude has it; a queue entry is the live list, so it is now by definition.
 */
export function promptRecords(entries, hook, queue = [], now = Date.now()) {
  const records = [];

  for (const entry of entries) {
    const at = Date.parse(entry.timestamp || '') || 0;

    if (entry.type === 'queue-operation' && entry.operation === 'enqueue') {
      // Another agent's message, a task's notice: queued like anything typed, and no record that
      // something the person sent has landed (the order pass below would retire their copy with it).
      if (!isCliText(entry.content)) {
        records.push({ key: promptKey(entry.content), at });
      }
    } else if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && !['peer', 'coordinator'].includes(String(entry.attachment.origin?.kind || ''))) {
      // Another session's message or a coordinator's is not one of the person's arriving.
      records.push({ key: promptKey(entry.attachment.prompt), at });
    } else if (isPromptEntry(entry) && !isCliPrompt(entry)) {
      records.push({ key: promptKey(textOf(entry)), at });
    } else if (entry.source === 'USER_EXPLICIT' || entry.type === 'USER_INPUT') {
      /*
       * agy's shape: one step per line, the person's words inside the envelope agy sends the
       * model, and `created_at` where claude writes `timestamp`.
       *
       * Without this nothing in an agy transcript ever claimed a sent message, so every message
       * sat as "queued / SENDING" until the twenty seconds ran out and it was marked as having
       * no record - under the answer agy had already given it.
       */
      records.push({ key: promptKey(agyUserText(entry.content)), at: Date.parse(entry.created_at || '') || at });
    }
  }
  if (hook?.event === 'UserPromptSubmit') {
    records.push({ key: promptKey(hook.prompt), at: Date.parse(hook.at || '') || now });
  }
  records.sort((a, b) => a.at - b.at);
  /*
   * Last, and timeless: what is in the queue is waiting right now, whenever it was typed.
   *
   * The CLI's own lines are skipped, for the reason the transcript's are (`isCliPrompt` above):
   * a background task's completion is not a prompt of the person's that landed. It also matters
   * that the fold leaves phantoms behind (see foldQueue) and these are what it leaves: a phantom
   * here is a record with no message behind it, and the second matching pass below claims by
   * ORDER rather than by text - so one would retire a message that genuinely never arrived and
   * the view would stop saying so.
   */
  for (const text of queue) {
    if (!isCliText(text)) {
      records.push({ key: promptKey(text), at: now });
    }
  }

  return records.filter((r) => r.key);
}

/** Clock slack between the moment Enter was pressed here and the timestamp claude writes. */
const GRACE = 2000;
/** How long a message with no record of it in what the view holds may go before it is checked. */
export const UNRECORDED_AFTER = 20000;
/**
 * How far before the moment Enter was pressed a record may be dated and still be the one this send
 * made, when a fresh read has no byte offset to start from (sentVerdict): the browser's clock and
 * the pod's are not the same clock, and a few seconds apart is ordinary.
 */
export const SENT_SLACK_MS = 60_000;

/**
 * Reconcile the copies this view is holding against claude's own record of them.
 *
 * The copies exist for one reason: the seconds between Enter and the transcript line, where a
 * log that showed only what claude had written down would be missing the thing just sent. So
 * the moment there is a record, the copy goes - and what is left on screen is the transcript,
 * once, which is the only version of a message that can be trusted to be what claude read.
 *
 * Matched in two passes, because matching on the text alone is what kept going wrong. First by
 * what was said: each record is spent on at most one copy, so saying the same thing twice
 * retires one and leaves the other showing. Then, for anything still outstanding, by order:
 * an unclaimed prompt claude recorded after this one was sent retires the oldest copy waiting
 * on one. That second pass is the part that does not rot. The CLI reshapes a prompt on its way
 * to the transcript whenever it likes - `[Image #1]` yesterday, `<pasted_content>` today - and
 * every one of those has shown up here as a delivered message wearing "not delivered". Order
 * survives all of it: nothing but this box and the terminal beside it can put a prompt into
 * that pane, and if the person typed one there directly, the message did go in.
 */
/**
 * Compare a recorded or screen-queued prompt key against a sent prompt key.
 *
 * A queued line read off a narrow pane (`▸ ...`) is often truncated at the right margin with `...`
 * or `…`, sometimes mid-path (`/workspace/.imag...`) before `promptKey` could strip the image
 * extension. Stripping a trailing truncated path or ellipsis allows the non-trivial prefix before
 * the cut to match the full prompt key.
 */
export function matchesPromptKey(recordKey, wantedKey) {
  if (wantedKey === null) {
    return true;
  }
  if (recordKey === wantedKey) {
    return true;
  }
  const clean = (k) => String(k || '')
    .replace(/(?:^|\s)\/\S*(?:\.{3}|…)\s*$/, '')
    .replace(/(?:\.{3}|…)\s*$/, '')
    .trim();
  const a = clean(recordKey);
  const b = clean(wantedKey);
  const shorter = Math.min(a.length, b.length);

  return shorter >= 18 && (a.startsWith(b.slice(0, shorter)) || b.startsWith(a.slice(0, shorter)));
}

export function reconcilePending(pending, {
  entries = [], hook = null, queue = [], gone = false, busy = false, queuedCount = 0, now = Date.now(),
} = {}) {
  if (!pending.length) {
    return pending;
  }
  const turnRecords = promptRecords(entries, hook, [], now);
  const queueRecords = promptRecords([], null, queue, now);
  const records = [
    ...turnRecords.map((r) => ({ ...r, fromQueue: false })),
    ...queueRecords.map((r) => ({ ...r, fromQueue: true })),
  ];
  const spent = new Set();
  const claim = (from, wanted) => {
    const hit = records.findIndex((r, i) => !spent.has(i) && (wanted !== null || !r.fromQueue) && r.at >= from - GRACE && matchesPromptKey(r.key, wanted));

    if (hit >= 0) {
      spent.add(hit);
    }

    return hit >= 0;
  };
  // A copy of something that is not a prompt at all - a slash command, an empty box - has
  // nothing to wait for; it is not this list's business.
  const waiting = pending.map((p) => ({ p, key: promptKey(p.text) })).filter((w) => !!w.key);
  const left = waiting.filter((w) => !claim(w.p.sentAt, w.key)).map((w) => w.p);
  // While the agent is busy in a turn or reports items in its input queue (`queuedCount > 0`), a
  // sent message that is not yet in the transcript is waiting in the CLI's queue rather than lost.
  // Not while the pane is gone: there is no claude to have queued anything.
  const holdInQueue = !gone && (busy || queuedCount > 0);
  const still = left.filter((p) => !claim(p.sentAt, null))
    .map((p) => {
      // Said by the check over a complete read (sentVerdict), which answers `queued` rather than this
      // while claude is busy: a turn starting later does not make a message nobody recorded a queued one.
      if (p.failed) {
        return p;
      }
      if (holdInQueue) {
        return p.inQueue && !p.unconfirmed ? p : {
          ...p, inQueue: true, failed: false, unconfirmed: false,
        };
      }
      /*
       * Past the wait with nothing here mentioning it, it is NOT CONFIRMED, never "no record": what
       * this view holds is not a complete account of the transcript. It may be this browser's kept
       * copy that no read has joined yet (0.3.884's chat-cache), reads that are failing quietly
       * (chat-quiet), or a view that stopped reading before the line arrived. On 2026-12-03 a copy
       * persisted by a drawer closed a second after Enter was reopened fourteen minutes later
       * against its kept copy, which ended before the line, was called "no record" before anything
       * was read, and was sent again. `failed` is now set only by the conversation's own check
       * (sentVerdict, over a fresh read of the full transcript), and kept here until a record
       * retires the copy.
       */
      if (now - p.sentAt <= UNRECORDED_AFTER) {
        return p;
      }

      return p.unconfirmed && !p.inQueue ? p : { ...p, unconfirmed: true, inQueue: false };
    });

  return same(pending, still);
}

/** The list it was given when nothing about it changed, so a watcher does not fire on a copy. */
function same(before, after) {
  const unchanged = before.length === after.length && after.every((p, i) => p === before[i]);

  return unchanged ? before : after;
}

/**
 * Whether one message this view sent has reached claude - the single-message form of
 * reconcilePending, for the verifier.
 */
export function sentSeen(text, sentAt, entries, hook, queue) {
  if (!promptKey(text)) {
    return true;
  }

  return !reconcilePending([{ text, sentAt }], {
    entries, hook, queue, now: sentAt,
  }).length;
}

/**
 * What a fresh read of the conversation says about one sent copy: the check that has to pass
 * before the chat says "no record" and offers to send it again (2026-12-03).
 *
 * `read` is a read made for this question, not what the view holds: the full transcript records
 * (never the lean kept copy) from `from`, the byte the read began at, to the end of the file as it
 * was when read (`complete`); the hook's state; the queue and whether claude is busy, derived from
 * the same read. `others` are the keys of the other copies still waiting, whose records are not
 * this one's.
 *
 * - `recorded`: some channel has it - a user line, an `enqueue`, the attachment of a message
 *   absorbed mid-turn, the hook, the live queue - or, as in reconcilePending's second pass, a
 *   prompt nobody else is waiting on was recorded after it was sent.
 * - `queued`: nothing records it, but claude is busy or has a queue, where a message can wait
 *   without a record (agy writes none).
 * - `unrecorded`: nothing records it, and the read covers everything from before the send to now:
 *   from the byte the view held when it was sent (`copy.sentOffset` in `copy.sentFile`), from the
 *   start of the file, or from a record older than the send by SENT_SLACK_MS.
 * - `unknown`: the read does not cover that, so nothing may be said yet.
 *
 * @param {{ text: string, sentAt: number, sentOffset?: number|null, sentFile?: string }} copy
 * @param {{ entries: any[], hook?: any, queue?: string[], busy?: boolean, queuedCount?: number, file?: string, from: number|null, complete: boolean, now?: number }} read
 * @param {string[]} [others]
 * @returns {'recorded'|'queued'|'unrecorded'|'unknown'}
 */
export function sentVerdict(copy, read, others = []) {
  const key = promptKey(copy?.text || '');

  if (!key) {
    return 'recorded';
  }
  const now = read.now || Date.now();
  const entries = read.entries || [];
  const sameFile = !!copy.sentFile && copy.sentFile === read.file && Number.isFinite(copy.sentOffset);
  // From the byte held at the send, everything read is after it; otherwise only what is dated after it.
  const fromSend = sameFile && read.from !== null && read.from >= copy.sentOffset;
  const since = fromSend ? -Infinity : copy.sentAt - SENT_SLACK_MS;
  const records = [
    ...promptRecords(entries, null, [], now).filter((r) => r.at >= since).map((r) => ({ ...r, fromQueue: false })),
    ...promptRecords([], read.hook, [], now).filter((r) => r.at >= copy.sentAt - SENT_SLACK_MS).map((r) => ({ ...r, fromQueue: false })),
    ...promptRecords([], null, read.queue || [], now).map((r) => ({ ...r, fromQueue: true })),
  ];
  const otherKeys = others.map(promptKey).filter(Boolean);

  if (records.some((r) => matchesPromptKey(r.key, key))) {
    return 'recorded';
  }
  if (records.some((r) => !r.fromQueue && !otherKeys.some((k) => matchesPromptKey(r.key, k)))) {
    return 'recorded';
  }
  if (read.busy || (read.queuedCount || 0) > 0) {
    return 'queued';
  }
  const oldest = entries.reduce((min, e) => {
    const at = Date.parse(e?.timestamp || e?.created_at || '') || 0;

    return at && at < min ? at : min;
  }, Infinity);
  const covers = read.complete && read.from !== null && (
    (sameFile && read.from <= copy.sentOffset) || read.from === 0 || oldest <= copy.sentAt - SENT_SLACK_MS
  );

  return covers ? 'unrecorded' : 'unknown';
}

/**
 * The copies a browser kept, as a view starts with them: none of them `failed`.
 *
 * "No record" is said only by this view's own check of the transcript (sentVerdict), and a copy
 * kept from before - another view, a reload, a version before the check - may carry a `failed`
 * that no complete read ever made. So it starts again as not confirmed, and is checked.
 */
export function storedPending(list) {
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.text === 'string')
    .map((p) => (p.failed ? { ...p, failed: false, unconfirmed: true } : p));
}

/** How long to wait before checking an unconfirmed copy again after a check that could not answer. */
export function sentCheckWait(attempts) {
  return Math.min(30_000, 5_000 * 2 ** Math.max(0, (Number(attempts) || 1) - 1));
}

/**
 * What the page says of a restart Workbench holds until running replies finish (CC-5, the designer's UP-1 to UP-4): the
 * one place these words and their clock time are made. `busy` is how many replies it waits on, or null when that is not
 * known; `until` is when it goes at the latest, said as a short clock time in the person's own zone and locale, with no
 * zone name. `as` is for a test to fix the locale and zone; a page leaves them to the browser.
 *
 * - `error` (UP-1): a chat's error line, when an action met the hold.
 * - `banner` (UP-2): the setup banner's `Waiting: {error}`.
 * - `note` (UP-3): the setup note's `Setting up: {note}.`
 * - `start` (UP-4): the line beside a start that waits.
 *
 * @param {'error'|'banner'|'note'|'start'} kind
 * @param {{ busy?: number|null, until?: string }} [held]
 * @param {{ locale?: string, timeZone?: string }} [as]
 * @returns {string}
 */
export function updateWords(kind, { busy = null, until = '' } = {}, { locale, timeZone } = {}) {
  const at = new Date(until);
  // ICU puts a narrow no-break space before AM and PM; the words are plain text, as the designer wrote them.
  const time = Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone }).replace(/[\u202f\u00a0]/g, ' ');
  const by = time ? `, by ${ time } at the latest` : '';
  const once = typeof busy === 'number' && busy > 0 ? `once ${ busy === 1 ? '1 reply finishes' : `${ busy } replies finish` }` : 'soon';

  switch (kind) {
  case 'error':
    return `Not yet. Workbench will update ${ once }${ by }. Try again then.`;
  case 'banner':
    return `Workbench will update ${ once }${ by }.`;
  case 'note':
    return `waiting for Workbench to update${ by }`;
  default:
    return `Starting once Workbench updates${ by }.`;
  }
}

/** What a message in the agent's queue waits for: claude reads one between two steps of its turn, agy once the turn ends. */
export function queuedTitle(agent) {
  return agent === 'Claude' ? 'Claude has this, and reads it at its next step' : `In ${ agent }'s input queue: it starts on this when the current turn ends`;
}

/**
 * The badge on a message a structured chat holds, in both skins (ChatPane and ChatTurn), so the drawer and the
 * automations log cannot say it two ways: `{ word, tone, title }`, or null for a turn that is not waiting on anything.
 *
 * Only an ack that refused it makes a message "not sent" (`failed`); a drop or a slow ack puts it back to `held`. While
 * the agent is waking, a message already on its way is still `queued`: it waits for the start, and "sending" for
 * twenty seconds would say something is stuck.
 *
 * A machine chat's message the machine has not taken yet (`machineHeld`, machineHeldTurn) is queued too, waiting for
 * the machine rather than for the socket.
 *
 * @param {{ failed?: boolean, inQueue?: boolean, held?: boolean, machineHeld?: boolean, queued?: boolean }} turn
 * @param {string} agent "Claude" or "Antigravity".
 * @param {{ waking?: boolean }} [opts]
 * @returns {{ word: string, tone: string, title: string } | null}
 */
export function heldBadge(turn, agent = 'the agent', { waking = false } = {}) {
  if (!turn) {
    return null;
  }
  if (turn.failed) {
    return { word: 'not sent', tone: 'error', title: `${ agent } didn't get this message.` };
  }
  if (turn.inQueue) {
    return { word: `in ${ agent }'s queue`, tone: 'waiting', title: queuedTitle(agent) };
  }
  if (turn.held) {
    return { word: 'queued', tone: 'waiting', title: 'Sends once connected' };
  }
  if (turn.machineHeld) {
    return { word: 'queued', tone: 'waiting', title: `Waiting for the machine: ${ agent } gets it once the machine answers` };
  }
  if (turn.queued && waking) {
    return { word: 'queued', tone: 'waiting', title: `Sends once ${ agent } is ready` };
  }
  if (turn.queued) {
    return { word: 'sending', tone: 'working', title: `Sent; waiting for ${ agent } to record it` };
  }

  return null;
}

/**
 * Whether two values read from JSON say the same.
 *
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function alike(a, b) {
  if (a === b) {
    return true;
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const keys = Object.keys(a);

  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && alike(a[k], b[k]));
}

/**
 * A list of messages read again, with each one that says what it said before as the object it was. agents-api sends a
 * chat's whole state each time it changes, and a turn is worked out and drawn once per message (`turns`), so without
 * this one new step drew two hundred turns again.
 *
 * @template {{ key: string }} T
 * @param {T[]} before
 * @param {T[]} now
 * @returns {T[]}
 */
export function keptMessages(before, now) {
  const by = new Map(before.map((m) => [m.key, m]));

  return now.map((m) => {
    const was = by.get(m.key);

    return was && alike(was, m) ? was : m;
  });
}

/**
 * The key of the person's newest message on a machine chat while the machine has not taken it (C8), or ''. agents-api
 * names what it holds for a machine that is not answering (`machineHeld`, their texts) and keeps the turn `working`
 * from the send, so without this the message was drawn as sent, with the agent at work on it. A message sent while an
 * earlier turn runs waits in the queue (`inQueue`), not here: only the newest turn can be the one held.
 *
 * @param {Array<{ key: string, role: string, text?: string }>} messages
 * @param {string[]} [held]
 * @returns {string}
 */
export function machineHeldTurn(messages, held = []) {
  const last = (messages || []).filter((m) => m?.role === 'user').at(-1);
  const key = last ? promptKey(String(last.text || '')) : '';

  return key && (held || []).some((text) => matchesPromptKey(promptKey(String(text || '')), key)) ? last.key : '';
}

/**
 * What "send again" does once the conversation has been asked about the copy (sentVerdict): send it
 * only when nothing records it. Otherwise the copy's new state and the sentence that says why it was
 * not sent, so a message claude already has is never typed in twice.
 *
 * @param {'recorded'|'queued'|'unrecorded'|'unknown'} verdict
 * @param {string} agent
 */
export function resendPlan(verdict, agent = 'the agent') {
  switch (verdict) {
  case 'unrecorded':
    return { send: true, copy: null, note: '' };
  case 'recorded':
    return { send: false, copy: 'retire', note: `${ agent } already has that message, so it was not sent again.` };
  case 'queued':
    return { send: false, copy: 'queued', note: `That message is waiting in ${ agent }'s queue, so it was not sent again.` };
  default:
    return { send: false, copy: 'unconfirmed', note: `Couldn't check whether ${ agent } has that message, so it was not sent again. Try again in a moment.` };
  }
}

/**
 * How long ago, in the one unit worth reading at a glance.
 *
 * `5m ago`, `3h ago`, `48d ago`, `2mo ago`: a message from four minutes back and one from
 * yesterday are different in a way a wall clock does not show, and in a conversation that is
 * the difference a reader is actually after. The exact time is still one hover away wherever
 * this is drawn.
 *
 * Here rather than beside any one caller, because there were two of these already - the rail's
 * (`5 min ago`, `3 h ago`) and My Work's (`5m ago`, `2mo ago`) - saying the same thing in two
 * vocabularies on two halves of the same page. This is My Work's, which is the compact one and
 * the one that fits a turn's meta line; both now delegate.
 *
 * @param {string} iso
 * @returns {string}
 */
export function ago(iso) {
  return agoCompact(iso);
}

/** The same moment in full, for the title attribute beside it. */
export function fullTime(iso) {
  const at = iso ? new Date(iso) : null;

  return at && !Number.isNaN(at.getTime()) ? at.toLocaleString() : '';
}

/**
 * A message's tool calls, folded into one "Commands" row once there are enough to be a block.
 *
 * The calls used to be drawn one line each under the message's text, so a turn that ran fifteen
 * commands ended in fifteen lines of RUN and WRITE between its answer and the next message. The
 * chat now draws them as one row under Thinking that opens to the list, and this is what that
 * row says while it is closed: how many, how many failed, and the one still running - the call
 * a person watching a live turn wants to see without opening anything.
 *
 * `grouped` is false below GROUP_AT: one call is one line either way, and a fold around it is a
 * click spent to see a line.
 */
export const TOOL_GROUP_AT = 2;

export function toolGroup(rows) {
  const list = Array.isArray(rows) ? rows : [];
  // A call its ended turn left without a result is not running, and is counted by how the turn ended (chat-interrupted.mjs, callEnded).
  const running = [...list].reverse().find((row) => row && row.result === undefined && !row.ended) || null;
  const unfinished = list.filter((row) => row && row.result === undefined && row.ended);
  const failed = list.filter((row) => row && (row.resultIsError || row.isError)).length;
  const images = list.flatMap((row) => (row && Array.isArray(row.images) ? row.images : []));
  const counts = new Map();
  let hasKind = false;
  let hasNonRun = false;

  for (const row of list) {
    const k = typeof row?.kind === 'string' && row.kind ? row.kind.toLowerCase() : '';

    if (k) {
      hasKind = true;
      if (k !== 'run') {
        hasNonRun = true;
      }
      const verb = k === 'other' ? 'tool' : k;

      counts.set(verb, (counts.get(verb) || 0) + 1);
    }
  }
  // When the last of them began: whether a long run is still getting on, without opening it.
  const latest = list.reduce((at, row) => (row?.at && row.at > at ? row.at : at), '');
  const breakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([verb, n]) => `${ n } ${ verb }`)
    .join(', ');
  const unit = hasKind && hasNonRun
    ? (list.length === 1 ? 'step' : 'steps')
    : (list.length === 1 ? 'command' : 'commands');

  return {
    grouped: list.length >= TOOL_GROUP_AT,
    count:   list.length,
    label:   `${ list.length } ${ unit }`,
    breakdown,
    failed,
    running,
    ended: unfinished.length ? `${ unfinished.length } ${ unfinished[0].ended.part }` : '',
    latest,
    images,
  };
}

/** Up to this many subagents at work get a row each under claude's own working row. */
export const AGENTS_EACH = 2;
/** At most this many rows when the summary line is opened; the rest are in the subagents list. */
export const AGENTS_OPEN = 5;

/**
 * How the subagents at work are said under claude's own working row.
 *
 * A row each while there are a few; past that, one line that names the first two and opens in
 * place to a handful, with the rest left to the subagents list. One row each for every subagent
 * filled the bottom of the history with fifteen of them, up to the composer (2026-11-27).
 *
 * @param {{ id: string, description?: string, last?: string }[]} agents The ones at work.
 * @param {boolean} open Whether the summary line has been opened.
 * @returns {{ summary: string, rows: typeof agents, more: number }} `summary` is '' while each
 *   has a row; `more` is how many an opened line leaves out.
 */
export function workingAgentsLine(agents, open = false) {
  if (agents.length <= AGENTS_EACH) {
    return { summary: '', rows: agents, more: 0 };
  }

  const names = agents.slice(0, 2).map((a) => a.description || 'A subagent');

  return {
    summary: `${ agents.length } subagents working · ${ names.join(', ') }, …`,
    rows:    open ? agents.slice(0, AGENTS_OPEN) : [],
    more:    open ? Math.max(0, agents.length - AGENTS_OPEN) : 0,
  };
}

/*
 * What no person reads, whoever wrote it (N=2: agy's "Session not found: <uuid>" beside ST-7): an id, a JSON body, a
 * stack, a file's path, a process's code. The chat says an error turn's words with any of these as ER-4 and logs them as
 * they are (M6).
 */
export const RAW_WORDS = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\b[0-9a-f]{24,}\b/i,
  /[{[]\s*"[^"\n]+"\s*:/,
  /\n\s*at\s|\bat\s+\S+\s+\(\S+:\d+:\d+\)/,
  /(?:^|[\s(])\/(?:[\w.@-]+\/)+[\w.@-]+/,
  /\b(?:code|signal|errno)=/,
  /\bE(?:NOENT|ACCES|PERM|PIPE|CONNREFUSED|CONNRESET|TIMEDOUT|ADDRINUSE)\b/,
];
