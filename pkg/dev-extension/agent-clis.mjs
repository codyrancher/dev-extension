/**
 * The agent CLIs a conversation can be held with, and how to read what each one wrote.
 *
 * Everything in the chat view - the turns, the tool calls, the state dot, Next up's cards - is
 * built on one shape: ChatMessage, out of parseTranscript. That shape is not claude's; it is
 * ours. What IS claude's is the file it comes from: JSONL whose lines are `{type: 'user' |
 * 'assistant', message: {content}}`. So supporting a second CLI starts here, with the one place
 * that knows a vendor's file format, rather than in the twenty places that read a conversation.
 *
 * Antigravity (`agy`, Google's replacement for gemini-cli) writes a transcript too, and a
 * different one: one directory per conversation rather than per project, and one *step* per line
 * instead of one message -
 *
 *   ~/.gemini/antigravity-cli/brain/<conversation-uuid>/.system_generated/logs/transcript.jsonl
 *   {"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE",
 *    "created_at":"...","content":"...","tool_calls":[{"name":"run_command","args":{...}}]}
 *
 * - which is read here into the same ChatMessage shape, so the view does not learn a second
 * vocabulary. The differences that matter and cannot be papered over:
 *
 *   - a tool call has no id, so a result cannot be matched to its call. agy records the result
 *     as the next MODEL step's text rather than as a block pointing back at the call, so calls
 *     are listed with their arguments and no `result`, and the view draws them that way.
 *   - `status: 'RUNNING'` is a step still happening, which claude's transcript has no equivalent
 *     of: it writes the line when the turn is over.
 *
 * Which reader to use is decided by looking at a line, not by configuration: a conversation knows
 * what wrote it, and a pane that changed CLI mid-life would otherwise be read with the wrong one.
 *
 * Plain JavaScript, importing only agy-state.mjs (which imports nothing), so `node --test` loads it
 * directly - see tests/agent-clis.test.mjs.
 *
 * What is NOT here, deliberately. A registry of CLIs - binaries, labels, where each keeps its
 * record - because nothing starts a pane with a chosen CLI yet: that lives in the seed's
 * shell.sh, which ships from a generated file and is a change of a different kind to this one.
 * A table nothing reads is a table that is wrong by the time something does; the two paths above
 * are the whole of what it would say today, and they are written where they are used.
 */

import {
  agySystemMessage, agyLine, agyExitCode, agyStepsBusy, agyScreen,
} from './agy-state.mjs';
import { callsAfter } from './chat-format.mjs';

/**
 * What a new conversation can be held with, in the order the split button offers them: the
 * first is what the plain press does.
 *
 * Here rather than in a component because three places need it - the drawer's tab row, a
 * workspace's conversation list and Settings - and a list of CLIs that differs between them is
 * the same bug as two steppers. It lived in Settings once, as exactly that kind of copy.
 *
 * `icon` is one of Rancher's own glyph names, because the split button's menu is one row per
 * choice: an icon and a name, read at a glance by somebody who already knows which one they
 * want. `what` is the longer sentence for the places that have room for it - Settings, and the
 * row's own tooltip - and is deliberately not drawn in the menu, which was three lines tall per
 * choice and read like documentation at the moment of a one-click decision.
 */
/**
 * Each provider's own mark, drawn rather than approximated.
 *
 * The paths are the official ones from Simple Icons (CC0 as a set; the marks themselves are the
 * providers' trademarks, used here to say which provider a conversation is with, which is what
 * they are for). 24x24, single path, `currentColor` - so a mark takes the colour of the row it
 * is in and dims with it, the same as the glyph it replaces.
 *
 * Antigravity has no mark in any icon set, and its site renders its logo in script rather than
 * serving an SVG. It wore Google's Gemini mark until 2026-11-20, which said the model and not the
 * program - and agy runs Claude models too. Its own is the arch its CLI draws in its banner, traced
 * here as one path in the same 24x24 box. If Antigravity publishes an SVG, this is the line to change.
 */
const MARKS = {
  antigravity: { label: 'Antigravity', path: 'M12 2C8.6 2 7.3 6.6 6.1 11.4 5 15.9 3.8 19.9 1 21.2l.5 1.4c4.2-.5 6-3.7 7.3-7.3C9.7 12.6 10.5 11 12 11s2.3 1.6 3.2 4.3c1.3 3.6 3.1 6.8 7.3 7.3l.5-1.4c-2.8-1.3-4-5.3-5.1-9.8C16.7 6.6 15.4 2 12 2Z' },
  claude: { label: 'Claude', path: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' },
};

export const CLI_CHOICES = [
  {
    id: 'claude', label: 'Claude Code', icon: 'icon-ai', mark: MARKS.claude, what: 'The default. Hooks, the queue and the state dot all understand it.',
  },
  {
    id: 'agy', label: 'Antigravity', icon: 'icon-gemini', mark: MARKS.antigravity, what: "Google's agy. Its transcript is read and resumed, and its questions, plan reviews and permission prompts are answered from the chat.",
  },
];

/**
 * The new-conversation split's rows: each CLI on Settings' defaults, and a dialog to choose its model,
 * effort and mode (NewConversationModal.vue).
 */
export const NEW_CONVERSATION_CHOICES = [
  ...CLI_CHOICES,
  {
    id: 'choose', label: 'Choose model and effort…', icon: 'icon-gear', what: 'A CLI, its model, effort and mode for this one conversation.',
  },
];

/** A machine workspace's Terminal row (designs/machines/screens-s1.md, section 9), last in its + New. */
export const MACHINE_TERMINAL_CHOICE = {
  id: 'terminal', label: 'Terminal', icon: 'icon-terminal', what: 'A shell on the machine, in the workspace\'s folder.',
};

/**
 * A machine workspace's + New: Workbench's own Claude working on the machine, which needs nothing there; the CLIs the
 * machine itself has, each signed in there; Choose model and effort…, a divider, then Terminal (screens-s1.md, section
 * 9). One its check did not find there stays in its place, disabled, saying why (N3); `tools` is that check, a version
 * for each found, false for each not, null before any check. A Windows machine's own are not run by Workbench yet.
 *
 * A row's `cli` and `machineAgent` are what POST /conversations is asked for.
 */
export function machineNewChoices(machine) {
  const name = machine?.name || 'the machine';
  const tools = machine?.tools || {};
  const [claude] = CLI_CHOICES;
  const theirs = machine?.os === 'windows' ? [] : CLI_CHOICES.map((choice) => ({
    ...choice,
    id:           `machine-${ choice.id }`,
    label:        `${ name }'s ${ choice.label }`,
    what:         `The one installed on ${ name }, with its own sign-in and settings.`,
    cli:          choice.id,
    machineAgent: 'machine',
    ...(tools[choice.id] ? { description: 'With its own sign-in' } : { disabled: true, description: tools[choice.id] === false ? `Not found on ${ name }` : `Not checked on ${ name } yet` }),
  }));

  return [
    {
      ...claude,
      what:         `Your Workbench Claude, with your skills and agents, working on ${ name }.`,
      cli:          claude.id,
      machineAgent: 'workbench',
      // What tells the two Claudes apart, where there are two.
      ...(theirs.length ? { description: 'With your skills and tools' } : {}),
    },
    ...theirs,
    NEW_CONVERSATION_CHOICES.find((choice) => choice.id === 'choose'),
    { id: 'divider', divider: true },
    MACHINE_TERMINAL_CHOICE,
  ];
}

/** + New's face on a machine: Workbench's Claude, or the machine's Antigravity for whom Settings starts that (`cli`). */
export function machineNewFace(machine, cli = '') {
  return cli === 'agy' && machine?.os !== 'windows' && machine?.tools?.agy ? 'machine-agy' : 'claude';
}

/** A CLI's mark by id, for the places that have the id and not the choice. */
export function cliMark(id) {
  return (CLI_CHOICES.find((choice) => choice.id === id) || {}).mark || null;
}

/**
 * Which CLI wrote these lines: 'claude', 'agy', or '' when nothing says.
 *
 * Decided on the first line that parses and is recognisable, rather than on the first line at
 * all: a transcript read from a byte offset starts with half a line, and a file whose first
 * lines are a summary or a system banner should not be undecidable because of them.
 */
export function transcriptKind(lines) {
  for (const line of lines || []) {
    let entry;

    try {
      entry = JSON.parse(String(line));
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    // agy: a step, numbered and sourced. Checked first because its lines also carry a `type`.
    if (typeof entry.step_index === 'number' && typeof entry.source === 'string') {
      return 'agy';
    }
    if ((entry.type === 'user' || entry.type === 'assistant') && entry.message) {
      return 'claude';
    }
  }

  return '';
}

/**
 * What the person actually typed, out of the envelope agy records it in.
 *
 * agy does not store a user turn as the words somebody wrote. It stores the prompt it sent the
 * model, which wraps those words in `<USER_REQUEST>` and appends an `<ADDITIONAL_METADATA>`
 * block of its own - the local time, and whatever else it wants the model to know. Drawn
 * literally, a chat showing "Say hello" in the terminal shows seven lines of XML in the view.
 *
 * It also breaks the matching of a message somebody has just sent: the view holds a sent message
 * as pending until the transcript shows it, and compares the text to do that, so an envelope
 * meant every message stayed marked "no record of this" for ever, with a `send again` beside it.
 *
 * Anything outside the envelope is kept as it is: a transcript written by a version that does
 * not wrap, or a turn agy records some other way, must not come out empty.
 */
export function agyUserText(content) {
  const wrapped = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);

  if (wrapped) {
    // Less a discussion's context, which agy writes in after the words (seed/agent/adapter-history.mjs, AGY_CONTEXT).
    return wrapped[1].replace(/\s*Content of workbench:\/\/context:\n[\s\S]*$/, '');
  }

  // No envelope, but possibly the metadata block on its own, which is agy's and not the
  // person's.
  return content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>\s*/g, '').trim();
}

/** agy's step sources, as roles. SYSTEM steps are read apart (agySystemMessage): most are agy talking to itself. */
function roleOfStep(entry) {
  if (entry.source === 'USER_EXPLICIT' || entry.type === 'USER_INPUT') {
    return 'user';
  }

  return entry.source === 'MODEL' ? 'assistant' : '';
}

/**
 * Estimated per-million-token USD rates for agy's models, used only when agy has not said what a
 * session cost: its `title` command's payload carries `cost.total_usd` (chat-hook.mjs `title`), which
 * is agy's own figure at list prices and includes subagents. Google publishes no list price for the
 * `gemini-4-*` models this CLI runs, so they take the default rather than an invented one.
 */
const AGY_MODEL_RATES = [
  [/claude.*opus/i, { input: 5, cacheRead: 0.5, output: 25 }],
  [/claude.*sonnet/i, { input: 3, cacheRead: 0.3, output: 15 }],
  [/claude.*haiku/i, { input: 0.8, cacheRead: 0.08, output: 4 }],
  [/gemini.*flash/i, { input: 0.3, cacheRead: 0.03, output: 2.5 }],
  [/gpt-oss/i, { input: 0.5, cacheRead: 0.05, output: 2 }],
];
const AGY_DEFAULT_RATE = { input: 1.25, cacheRead: 0.125, output: 10 };

/**
 * Estimated USD for one Antigravity transcript step that called a model: a `PLANNER_RESPONSE`, or
 * a `CHECKPOINT`, which is the model summarising the conversation when it compacts and carries the
 * same token counts.
 */
export function agyStepCostUsd(entry) {
  if (entry?.type !== 'PLANNER_RESPONSE' && entry?.type !== 'CHECKPOINT') {
    return 0;
  }
  const input = Math.max(0, Number(entry.input_tokens) || 0);
  const cacheRead = Math.max(0, Number(entry.cache_read_tokens) || 0);
  const output = Math.max(0, Number(entry.output_tokens) || 0);

  if (!input && !cacheRead && !output) {
    return 0;
  }
  const model = String(entry.model || '');
  const rate = AGY_MODEL_RATES.find(([re]) => re.test(model))?.[1] || AGY_DEFAULT_RATE;

  return (input * rate.input + cacheRead * rate.cacheRead + output * rate.output) / 1_000_000;
}

/** A tool's output as agy wraps it: its times first, often twice over. */
const AGY_TOOL_ENVELOPE = /^Created At: \d{4}-\d\d-\d\dT/;
const AGY_ENVELOPE_LINES = /^((Created|Completed) At: \S+\n)+/;
const AGY_BACKGROUND = /background task with task id: (\S+)/;

/** What a backgrounded call was, in a few words: agy's own summary of it, its command, or its timer. */
function agyCallWhat(call) {
  const args = call?.input || {};

  if (call?.name === 'schedule') {
    return agyLine(`timer: ${ args.Prompt || args.CronExpression || '' }`, 120);
  }

  return agyLine(args.toolSummary || args.CommandLine || args.command || call?.name || '', 120);
}

/** update_steps' list, drawn as the checklist agy draws above its prompt. */
function agyChecklist(steps) {
  const mark = { completed: '✓', done: '✓', in_progress: '▸', running: '▸', failed: '✗', skipped: '–', cancelled: '–', canceled: '–' };

  return (Array.isArray(steps) ? steps : []).map((s) => `${ mark[String(s?.status || '').toLowerCase()] || '○' } ${ String(s?.title || '') }`).join('\n');
}

/** An answered ask_question, "A1: <label>" per question, as each question and what was said to it. */
function agyAnswers(call, body) {
  const questions = Array.isArray(call?.input?.questions) ? call.input.questions : [];
  const answers = {};

  for (const m of String(body || '').matchAll(/^A(\d+): (.*)$/gm)) {
    answers[Number(m[1])] = m[2] === 'User Skipped' ? '(skipped)' : m[2];
  }
  if (!questions.length || !Object.keys(answers).length) {
    return body;
  }

  return questions.map((q, i) => `${ q?.question || `Question ${ i + 1 }` }\n→ ${ answers[i + 1] ?? '(no answer)' }`).join('\n\n');
}

/** Seconds as the shortest way a person says them: 300 is 5m. */
function agySeconds(seconds) {
  const s = Math.max(0, Number(seconds) || 0);

  return s >= 3600 ? `${ Math.round(s / 360) / 10 }h` : s >= 60 ? `${ Math.round(s / 6) / 10 }m` : `${ s }s`;
}

/**
 * agy's transcript as ChatMessages.
 *
 * One message per step rather than per turn: a step is already the unit agy writes and the unit
 * it numbers, and merging them would mean guessing where its turns begin - which is exactly the
 * kind of guess that reads fine until the day it does not. Consecutive steps of the agent's are
 * merged into one turn below, as claude's lines are, because that guess is the same one claude's
 * reader makes.
 */
export function parseAgyTranscript(lines) {
  const messages = [];
  /** The calls still waiting for their answers, in order, so each result step folds into its own. */
  let pending = [];
  /** Calls agy moved to the background, by task id, until a system message says how they ended. */
  const tasks = new Map();
  /** Subagents' roles, by their conversation id, from the invoke_subagent calls that started them. */
  const roles = new Map();
  const seen = new Set();
  /** The last step read, for a nudge: its kind and when. */
  let previous = null;
  const note = (entry, text, extra = {}) => messages.push({
    key: `agy-${ entry.step_index }`, role: 'note', text, tools: [], thinking: '', images: [], at: entry.created_at || '', ...extra,
  });
  const settle = (held, result, error) => {
    held.call.result = [held.call.backgrounded, result].filter(Boolean).join('\n\n');
    held.call.resultIsError = !!error;
    held.message.running = held.message.tools.some((t) => t.backgrounded && t.result === undefined);
  };
  const who = (id) => roles.get(id) || (id ? `subagent ${ String(id).slice(0, 8) }` : 'a subagent');

  for (const line of lines || []) {
    let entry;

    try {
      entry = JSON.parse(String(line));
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    // A step written twice (seen once in 21,800, 2026-11-26): the second copy has no call waiting
    // for it, so it would be folded into whichever call was still without a result.
    if (typeof entry.step_index === 'number') {
      if (seen.has(entry.step_index)) {
        continue;
      }
      seen.add(entry.step_index);
    }
    const was = previous;

    previous = { type: entry.type, at: entry.created_at || '', event: false };

    /*
     * agy's own steps: the reminders it gives its model, which are not part of the conversation,
     * and the events it hands the agent - a background task finished, a timer fired, a subagent
     * reported or failed. Dropped, the agent started turns nobody could see the cause of, and
     * answered "the subagent says..." about a report the chat never showed.
     */
    if (entry.type === 'SYSTEM_MESSAGE') {
      const event = agySystemMessage(entry.content);
      const held = event.taskId ? tasks.get(event.taskId) : null;

      previous.event = !['reminder', 'other'].includes(event.kind);
      switch (event.kind) {
      case 'task-finished': {
        const code = agyExitCode(event.result);

        if (held) {
          tasks.delete(event.taskId);
          settle(held, event.result, code !== null && code !== 0);
        }
        note(entry, `Background task finished: ${ held ? agyCallWhat(held.call) : event.taskId }${ code !== null ? ` · exit ${ code }` : '' }`, { tone: code ? 'warning' : 'info', detail: event.result });
        break;
      }
      case 'task-canceled':
        if (held) {
          tasks.delete(event.taskId);
          settle(held, event.result || 'Canceled', false);
        }
        note(entry, `Background task canceled: ${ held ? agyCallWhat(held.call) : event.taskId }`, { tone: 'info', detail: event.result });
        break;
      case 'task-running':
        note(entry, `Still running after ${ agySeconds(event.seconds) }: ${ held ? agyCallWhat(held.call) : agyLine(event.result, 120) }`, { tone: 'info' });
        break;
      case 'wakeup':
        if (held) {
          tasks.delete(event.taskId);
          settle(held, 'The timer fired.', false);
        }
        note(entry, `Woke on schedule: ${ agyLine(event.text) }`, { tone: 'info', detail: event.text.includes('\n') || event.text.length > 160 ? event.text : undefined });
        break;
      case 'subagent-error':
        note(entry, `Subagent ${ event.role } failed: ${ agyLine(event.result, 200) }`, { tone: 'error', detail: event.result });
        break;
      case 'subagent-idle':
        note(entry, `${ who(event.id).replace(/^subagent/, 'Subagent') } went idle`, { tone: 'info', detail: event.result || undefined });
        break;
      case 'restart':
        for (const [id, stopped] of tasks) {
          tasks.delete(id);
          settle(stopped, 'Stopped by a server restart.', false);
        }
        note(entry, 'A server restart stopped every subagent and background task', { tone: 'warning', detail: event.text });
        break;
      case 'system':
        note(entry, agyLine(event.text, 200), { tone: 'info', detail: event.text.length > 200 || event.text.includes('\n') ? event.text : undefined });
        break;
      case 'message':
        // A subagent's own transcript opens with its task, sent by its parent: the prompt of its view.
        if (entry.step_index === 0) {
          messages.push({
            key: `agy-${ entry.step_index }`, role: 'user', text: event.text, tools: [], thinking: '', images: [], at: entry.created_at || '',
          });
        } else {
          note(entry, roles.has(event.sender) ? `Report from ${ roles.get(event.sender) }` : `Message from ${ who(event.sender) }`, { tone: 'info', detail: event.text });
        }
        break;
      default:
        break;
      }
      continue;
    }
    if (entry.type === 'ERROR_MESSAGE') {
      const said = String(entry.error || entry.content || '').replace(/^Error:\s*/, '');

      note(entry, `Error: ${ agyLine(said, 200) }`, { tone: 'error', detail: said.length > 200 ? said : undefined });
      continue;
    }
    // A compaction: the conversation so far, folded, as claude's compact summary is drawn.
    if (entry.type === 'CHECKPOINT') {
      messages.push({
        key: `agy-${ entry.step_index }`, role: 'summary', text: `Conversation compacted\n\n${ String(entry.content || '').replace(/^# Resuming from a compaction\s*/, '') }`, tools: [], thinking: '', images: [], at: entry.created_at || '',
      });
      continue;
    }
    const role = roleOfStep(entry);

    if (!role) {
      continue;
    }

    /*
     * What a tool said, which is not something the model said.
     *
     * agy writes a turn as a pair of steps: a `PLANNER_RESPONSE` carrying the `tool_calls` and
     * no content, then a `GENERIC` carrying the result and no calls. Both are `source: MODEL`,
     * so the second was being pushed as an assistant message - which is why an Antigravity
     * conversation opened with a wall of
     *
     *     Created At: 2026-10-27T12:55:52Z
     *     Completed At: 2026-10-27T12:55:53Z
     *     Command exited with code 0.
     *     Command output: ...
     *
     * attributed to the agent, one blurb per command it ran before it said anything.
     *
     * Folded into the call it answers instead, where claude's `tool_result` blocks already go,
     * so it reads as a RUN row you can open rather than as the agent talking. Matched on there
     * being a call waiting rather than on the type name alone: `GENERIC` is vague enough that
     * something else may wear it one day, and anything with no call to answer is still shown.
     *
     * A step that calls several tools at once is answered by as many steps, one per call in the
     * order they were made (2026-11-20), so every call waits in order, and a step wearing a tool's
     * envelope ("Created At: ...") is a tool's output wherever it falls - into the next call
     * waiting, else the first still without one, else nowhere.
     */
    const output = role === 'assistant' && !(entry.tool_calls || []).length && typeof entry.content === 'string' && entry.content
      && (pending.length || AGY_TOOL_ENVELOPE.test(entry.content));

    if (output) {
      const host = messages.at(-1);
      const call = pending.shift() || host?.tools?.find((t) => t.result === undefined && !t.backgrounded);
      const body = entry.content.replace(AGY_ENVELOPE_LINES, '');
      const task = entry.status === 'RUNNING' ? AGY_BACKGROUND.exec(body)?.[1] : '';

      if (call && task && host) {
        // Moved to the background: running until a system message says how it ended (above).
        call.backgrounded = body.trim();
        tasks.set(task, { call, message: host });
      } else if (call) {
        const code = agyExitCode(body);

        call.result = call.name === 'update_steps' && /^OK\s*$/.test(body) ? agyChecklist(call.input?.steps) || body
          : call.name === 'ask_question' ? agyAnswers(call, body) : body;
        // A failed step says so in its status (a missing file, an edit whose target was not
        // found); a command, in its exit code. Either is what a collapsed row must be able to say.
        call.resultIsError = entry.status === 'ERROR' || (code !== null && code !== 0);
        if (call.name === 'invoke_subagent') {
          const id = /"conversationId":\s*"([^"]+)"/.exec(body)?.[1];

          if (id) {
            roles.set(id, String(call.input?.Role || call.input?.TypeName || ''));
          }
        }
      }
      // A long output is cut to a preview, and the whole of it is kept in a file the page can open.
      const whole = call && /full output in a file at file:\/\/(\S+?\/output\.txt)/.exec(body)?.[1];

      if (whole) {
        call.outputFile = whole;
      }
      // Images the agent read (a screenshot, a png), kept beside the step; the page loads them.
      if (call && Array.isArray(entry.media) && entry.media.length) {
        call.media = entry.media.map((m) => ({ path: String(m?.uri || '').replace(/^file:\/\//, ''), mime: String(m?.mime_type || '') })).filter((m) => m.path);
      }
      // A tool that is still running means the turn is still going, and the step carrying the
      // answer is the only one that knows: the message holding the call was written before the
      // command started and has said DONE ever since.
      if (entry.status === 'RUNNING' && host) {
        host.running = true;
      }
      continue;
    }
    const raw = typeof entry.content === 'string' ? entry.content : '';
    let text = role === 'user' ? agyUserText(raw) : raw;
    const tools = (Array.isArray(entry.tool_calls) ? entry.tool_calls : []).map((call, i) => ({
      // agy gives a call no id of its own, so one is made from where it is: stable for as long
      // as the step is, which is what a key has to be.
      id:    `${ entry.step_index }-${ i }`,
      name:  String(call?.name || ''),
      input: call?.args ?? {},
      // A step's calls come after what it says.
      ...(role === 'assistant' ? { textAt: text.length } : {}),
    }));
    const thinking = role === 'assistant' && typeof entry.thinking === 'string' ? entry.thinking.trim() : '';

    if (role === 'user') {
      // A model switch agy tells its model about in the prompt; the person did it, but did not write it.
      const switched = /<USER_SETTINGS_CHANGE>\s*The user changed setting `([^`]+)` from .+? to (.+?)\. /.exec(raw);

      if (switched) {
        note(entry, `${ switched[1] === 'Model Selection' ? 'Model' : switched[1] }: ${ switched[2] }`, { tone: 'info' });
        messages[messages.length - 1].key = `agy-${ entry.step_index }-setting`;
      }
      // The pane's own "continue", typed by agy-session.sh when agy left a message from a task or a
      // subagent untaken for a minute (nudge_dropped_wakeup): the seed's words, not the person's.
      if (text.trim() === 'continue' && was?.event && Date.parse(entry.created_at) - Date.parse(was.at) >= 55_000) {
        note(entry, 'Continue (sent automatically: Antigravity had not taken up the message above)', { tone: 'info' });
        continue;
      }
    }
    // A thinking-only step is still the model at work; only a step with nothing at all is skipped.
    if (!text && !tools.length && !thinking) {
      continue;
    }
    text = text || '';
    // This step's calls, answered by the steps after it in the order they were made.
    pending = [...tools];
    const message = {
      key:      `agy-${ entry.step_index }`,
      role,
      text,
      tools,
      thinking,
      images:   [],
      at:       entry.created_at || '',
      // Nothing in claude's transcript means this, and the view can use it to say so: the step
      // is happening as you read it.
      running:  entry.status === 'RUNNING',
    };
    const last = messages[messages.length - 1];

    // Consecutive steps of the agent's are one turn, as claude's lines are (chat.ts, sameTurn: no user
    // turn between and within 90 seconds): a turn of twelve commands was twelve cards (2026-11-20).
    if (role === 'assistant' && last?.role === 'assistant' && Math.abs(Date.parse(message.at) - Date.parse(last.at)) < 90_000) {
      last.tools.push(...callsAfter(last.text, text, tools));
      last.text = [last.text, text].filter(Boolean).join('\n\n');
      last.thinking = [last.thinking, thinking].filter(Boolean).join('\n\n');
      last.running = last.running || message.running;
      continue;
    }
    messages.push(message);
  }

  return messages;
}

/**
 * A line of a transcript cut short (the tails read below take the first few thousand characters),
 * as much of a step as can be read out of it: its type, the start of its content and its first call.
 */
function agyCutStep(raw) {
  const text = String(raw || '');
  const content = /"content":\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1];
  let said = '';

  if (content !== undefined) {
    try {
      said = JSON.parse(`"${ content.replace(/\\u?[0-9a-fA-F]{0,3}$|\\$/, '') }"`);
    } catch {
      said = content.replace(/\\n/g, '\n');
    }
  }
  const name = /"tool_calls":\s*\[\s*\{\s*"name":\s*"([^"]+)"/.exec(text)?.[1];

  return {
    type:       /"type":\s*"(\w+)"/.exec(text)?.[1] || '',
    content:    said,
    tool_calls: name ? [{ name, args: {} }] : [],
  };
}

/**
 * What a subagent's last line says, out of agy's own shape.
 *
 * The claude reader looks in `message.content` blocks; an agy step has `content` and
 * `tool_calls` at the top level, so the same reader finds nothing in one. A tool's output is not
 * something the subagent said (it opened with "Created At: 2026-..." for every subagent between
 * replies), and a line too long for the tail read is read as far as it goes rather than not at all.
 * Returns '' for a line it cannot make sense of.
 *
 * @param {string} raw one JSON line
 * @param {(call: { id: string, name: string, input: unknown }) => string} summarise
 * @returns {string}
 */
export function agyTailText(raw, summarise) {
  let entry;

  try {
    entry = JSON.parse(raw);
  } catch {
    entry = agyCutStep(raw);
  }
  const content = typeof entry?.content === 'string' ? entry.content : '';

  if (entry?.type === 'GENERIC' || AGY_TOOL_ENVELOPE.test(content)) {
    const body = agyLine(content.replace(AGY_ENVELOPE_LINES, ''), 140);

    return body ? `ran: ${ body }` : '';
  }
  if (entry?.type === 'SYSTEM_MESSAGE') {
    return agyLine(agySystemMessage(content).text, 140);
  }
  const text = content.trim();

  if (text) {
    return text;
  }
  const call = (Array.isArray(entry?.tool_calls) ? entry.tool_calls : [])[0];

  return call ? `${ call.name }: ${ summarise({ id: '', name: String(call.name || ''), input: call.args ?? {} }) }` : '';
}

/**
 * Antigravity's slash commands, as agy 1.4.3 itself lists them, with what 1.5.17's reference adds
 * (`/swarm`, `/thinking`, the `/search` and `/conversation` aliases; 2026-11-26).
 *
 * Read out of the CLI rather than written from documentation: `agy` was started in a scratch
 * directory, `/` typed, and its own picker paged through - which is also why the help text is
 * agy's wording and not a paraphrase of it. `agy --help` does not list them, and the binary's
 * strings are mostly noise, so the picker is the only authority there is.
 *
 * The chat offers these for exactly the reason it offers claude's: a command menu that shows the
 * wrong CLI's commands is worse than no menu, because every one of them is a message the pane
 * will answer with "unknown command". Aliases are kept in the name the way agy prints them -
 * `/clear (new)` - because that is what somebody reading the menu is matching against.
 *
 * Stale is a hint going wrong, never a message blocked: an unrecognised command is reported as
 * "not one I know of" and still sent, the same rule BUILTIN_COMMANDS lives under.
 */
export const AGY_COMMANDS = [
  ['/add-dir', 'Add a directory to the workspace'],
  ['/agents', 'List available custom agents'],
  ['/agy-customizations', 'Guide and reference for customising Antigravity'],
  ['/antigravity-guide', 'Comprehensive guide and quick reference'],
  ['/artifact', 'View and review artifacts'],
  ['/boost', 'Invoke the Boost multi-agent orchestrator for complex work'],
  ['/browser', 'Invoke a browser agent for web tasks'],
  ['/btw', 'Ask a side question without interrupting the current turn'],
  ['/changelog', 'Show release notes and changes'],
  ['/clear (new)', 'Clear conversation and start a new one'],
  ['/codesearch (cs, search)', 'Search code in the workspace'],
  ['/compact', 'Compact the conversation now'],
  ['/config (settings)', 'Open settings panel'],
  ['/context', 'Visualize current context usage'],
  ['/copy', 'Copy the last planner response'],
  ['/credits', 'Show remaining G1 credits and purchase link'],
  ['/diff', 'View uncommitted changes and per-turn diffs'],
  ['/effort', 'Set the reasoning effort'],
  ['/exit (quit)', 'Exit the CLI'],
  ['/feedback', 'Submit qualitative feedback to improve the agent'],
  ['/fork (branch)', 'Create a branch of the current conversation at this point'],
  ['/goal', 'Run until the specified goal is completely finished'],
  ['/grill-me', 'Interview me to align on a plan'],
  ['/help', 'Show available commands and keybindings'],
  ['/hooks', 'Manage hook configurations for tool events'],
  ['/keybindings', 'Set custom keybindings'],
  ['/learn', 'Reflect on recent successes or corrections'],
  ['/logout', 'Log out'],
  ['/mcp', 'Manage MCP servers'],
  ['/model', 'Set a model, or run a single prompt on another model'],
  ['/open', 'Open a file or view opened/edited files'],
  ['/permissions', 'Manage tool permissions'],
  ['/plan', 'Plan carefully before executing a task'],
  ['/plugin', 'Manage, discover and install plugins'],
  ['/remote-control', 'Turn on remote control for this session'],
  ['/rename', 'Rename the current conversation'],
  ['/resume (switch, conversation)', 'Browse and resume past conversations'],
  ['/rewind (undo)', 'Rewind conversation to a previous message'],
  ['/schedule', 'Run an instruction on a schedule'],
  ['/skills', 'List available skills'],
  ['/statusline', 'Toggle the statusline'],
  ['/swarm', 'Run a swarm of agents on a task; /swarm board shows their board'],
  ['/tasks', 'View background tasks'],
  ['/teamwork', 'Invoke a team of agents for large work'],
  ['/thinking', 'Show or hide the model\'s thinking (on or off)'],
  ['/title', 'Toggle custom terminal window title'],
  ['/usage (quota)', 'View model quota usage'],
  ['/voice (record)', 'Dictate a prompt using your microphone'],
];

/**
 * The pickers a chat can open for one CLI: a slash command whose dialog the pane draws and the
 * chat hands over to the terminal for. claude's are its own (`/mcp`, `/permissions`, ...); agy's
 * are the ones with a panel behind them rather than an answer.
 */
export const AGY_CUSTOMIZE = [
  { command: 'config', help: 'settings' },
  { command: 'permissions', help: 'tool permissions' },
  { command: 'hooks', help: 'hooks for tool events' },
  { command: 'mcp', help: 'MCP servers' },
  { command: 'plugin', help: 'plugins' },
  { command: 'keybindings', help: 'keybindings' },
];

/**
 * Whether agy is mid-turn, from its transcript and, when there is one, its pane's last lines.
 *
 * The page now asks agyState (agy-state.mjs), which reads agy's hooks and its title status as well;
 * this is the part of it that needs only the steps and the screen, for the places that have only those.
 *
 * The footer decides when it is drawn: `esc to cancel` is a turn running and `? for shortcuts` agy at
 * its prompt, however the last turn ended - except that a background task or subagent still running
 * (`· 1 task(s) · /tasks`, `● [HH:MM:SS] ... running`) keeps it working, because agy takes up a turn
 * when one finishes. Without a footer the steps decide (agyStepsBusy): a system reminder is not a
 * reply, which is what read most turns as idle the moment one landed (2,341 times in the data).
 *
 * Returns '' when there is nothing to say, so a caller can leave whatever it already decided.
 */
export function agyPhase(entries, screen = '') {
  const steps = (entries || []).filter((entry) => entry && (entry.source || entry.type));

  if (!steps.length) {
    return '';
  }
  const seen = agyScreen(screen);

  if (seen.tasks || seen.subagents || seen.running || seen.busy) {
    return 'working';
  }
  if (seen.idle) {
    return 'idle';
  }
  const busy = agyStepsBusy(steps);

  return busy === null ? '' : busy ? 'working' : 'idle';
}
