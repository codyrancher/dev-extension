// What agents-api says of a chat it runs itself, over a CLI's own protocol, as what the page shows of it.
//
// Two kinds of frame come on the chat's socket: the whole state, and one event for each thing that happens between two
// states. Every event but a word or a call comes with a state that says the same, before it, or after it for a page still
// taking in the one before (`chat.behind`, state-api.mjs). So an event leaves the chat as the state in its place would,
// whichever is heard first (tests/chat-adapter-events.test.mjs). Nothing here is kept: each function takes the chat and
// answers it as it is now, and chat-conversation.ts writes that to the page. A message that did not change is the same
// object after, which chat-turns.ts draws no turn again by.
import type { ChatMessage, ChatToolCall } from './chat';
import type { AdapterMode, ConversationDialog, DialogOption } from './chat-conversation';
import { isSentBackResult, permissionDetail } from './chat-dialog.mjs';
import { formatToolOutput } from './chat-format.mjs';
import { RAW_WORDS, keptMessages } from './chat-state.mjs';
import { isCompactText, noteOf } from './chat-transcript.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A chat's CLI, and whether it runs on one of the person's machines (conversationMachine). */
export interface AdapterOf { cli: 'claude' | 'agy'; machine: boolean }

/** A chat as the frames so far left it. */
export interface AdapterChat {
  mode: AdapterMode;
  /** The last state, with what the events since have said. The first of those takes its turns out: `messages` has them. */
  snapshot: any;
  messages: ChatMessage[];
}

/** The same after one more frame, with what the page draws of its snapshot. */
export interface AdapterShown extends AdapterChat {
  state: any;
  pane: { busy: boolean; idle: boolean; gone: boolean; dialog: ConversationDialog | null; picker: ConversationDialog | null; status: string };
}

/** One of a turn's calls, as the page draws it. */
function drawnCall(raw: any, id: string): ChatToolCall {
  const rawOut = raw?.result !== undefined ? raw.result : (raw?.rawOutput !== undefined && raw?.rawOutput !== null ? raw.rawOutput : undefined);
  const status = String(raw?.status || '').toLowerCase();
  const terminal = status === 'completed' || status === 'failed' || status === 'error' || status === 'cancelled';
  const formatted = rawOut !== undefined ? formatToolOutput(rawOut) : (terminal ? '' : undefined);
  const sentBack = isSentBackResult(formatted);
  const isErr = !sentBack && Boolean(raw?.resultIsError || raw?.isError || raw?.error || status === 'failed' || status === 'error');

  return {
    id:            String(raw?.id || raw?.toolCallId || raw?.callId || id),
    name:          String(raw?.name || raw?.title || 'tool'),
    ...(typeof raw?.kind === 'string' && raw.kind ? { kind: raw.kind } : {}),
    ...(typeof raw?.title === 'string' && raw.title ? { title: raw.title } : {}),
    input:         raw?.input && typeof raw.input === 'object' ? raw.input : (raw?.rawInput && typeof raw.rawInput === 'object' ? raw.rawInput : (raw?.args && typeof raw.args === 'object' ? raw.args : {})),
    result:        formatted,
    resultIsError: isErr,
    isError:       isErr,
    ...(sentBack ? { sentBack: true } : {}),
    ...(Number.isFinite(raw?.textAt) ? { textAt: raw.textAt } : {}),
    ...(Number.isFinite(raw?.startedAt) ? { at: new Date(raw.startedAt).toISOString() } : {}),
  } as ChatToolCall;
}

/** Normalize a canonical adapter turn into the view's `ChatMessage` shape. */
export function normalizeAdapterTurn(raw: any, index = 0): ChatMessage {
  const words = typeof raw?.text === 'string'
    ? raw.text
    : (Array.isArray(raw?.content)
      ? raw.content.filter((b: any) => b?.type === 'text' && typeof b?.text === 'string').map((b: any) => b.text).join('')
      : String(raw?.content || ''));
  // What the CLI writes in the person's place is not theirs: its own lines are notes, and a compact's summary is folded,
  // as in a terminal's chat (parseTranscript).
  const cliNote = raw?.role === 'user' ? noteOf(words) : null;
  const role: ChatMessage['role'] = cliNote ? 'note' : (raw?.role === 'user' && isCompactText(words) ? 'summary' : (raw?.role === 'user' || raw?.role === 'note' ? raw.role : 'assistant'));
  const text = cliNote ? cliNote.text : words;
  const rawTools = Array.isArray(raw?.tools) ? raw.tools : (Array.isArray(raw?.toolCalls) ? raw.toolCalls : []);
  const tools: ChatToolCall[] = rawTools.map((t: any, ti: number) => drawnCall(t, `tool-${ index }-${ ti }`));
  const rawAt = raw?.at ?? raw?.timestamp ?? raw?.createdAt ?? '';
  // How its adapter said it ended: the person's Stop, an error or the CLI ending it by itself, or done (callEnded).
  const turnStatus = String(raw?.status || '');
  const ended: ChatMessage['ended'] = turnStatus === 'cancelled' ? 'stopped' : (turnStatus === 'completed' ? 'completed' : (['interrupted', 'error', 'failed'].includes(turnStatus) ? 'interrupted' : undefined));
  const at = typeof rawAt === 'number' && Number.isFinite(rawAt) ? new Date(rawAt).toISOString() : String(rawAt || '');

  return {
    key:      String(raw?.key || raw?.id || `adapter-turn-${ index }`),
    role,
    text,
    tools,
    thinking: typeof raw?.thinking === 'string' ? raw.thinking : (typeof raw?.thought === 'string' ? raw.thought : ''),
    images:   Array.isArray(raw?.images) ? raw.images : [],
    at,
    ...(raw?.parts ? { parts: raw.parts } : {}),
    ...(raw?.tone || cliNote?.tone ? { tone: raw.tone || cliNote?.tone } : {}),
    ...(raw?.detail !== undefined || cliNote?.detail ? { detail: raw.detail ?? cliNote?.detail } : {}),
    ...(raw?.status === 'interrupted' || raw?.interrupted ? { interrupted: true } : {}),
    ...(ended ? { ended } : {}),
  } as ChatMessage;
}

/** Project canonical server `activeRequests` into a `ConversationDialog`, or `null` when empty. */
export function dialogFromAdapterRequests(activeRequests: any, cli: 'claude' | 'agy' = 'agy'): ConversationDialog | null {
  const list: any[] = Array.isArray(activeRequests)
    ? activeRequests.filter(Boolean)
    : (activeRequests && typeof activeRequests === 'object' ? Object.values(activeRequests).filter(Boolean) : []);

  if (!list.length) {
    return null;
  }
  const req = list[0];
  const requestId = String(req.requestId || req.id || '');
  const isPermission = req.kind === 'permission' || req.type === 'permission' || req.kind === 'approval' || req.type === 'approval';
  const type = isPermission ? 'permission' : String(req.type || req.kind || 'question');
  const rawOptions = Array.isArray(req.options) ? req.options : (Array.isArray(req.choices) ? req.choices : []);
  /*
   * `optionId` is how both adapters name a choice, and what each takes back as the decision: a row's number in its
   * place sent claude "2" for Deny, which it read as an allow, and agy an option it never offered. No row arrives
   * chosen: a socket's card has no cursor on it as the terminal's has, so a first row drawn chosen looked answered.
   */
  const options: DialogOption[] = rawOptions.length
    ? rawOptions.map((o: any, i: number) => ({
      key:         String(o?.key ?? o?.optionId ?? o?.id ?? o?.value ?? (i + 1)),
      label:       String(o?.label ?? o?.title ?? o?.name ?? o?.key ?? ''),
      description: o?.description ? String(o.description) : undefined,
      selected:    Boolean(o?.selected),
      ...(o?.input ? { input: true } : {}),
      ...(o?.action ? { action: o.action } : {}),
      ...(o?.preview ? { preview: String(o.preview) } : {}),
    }))
    : (isPermission
      ? [
        { key: 'allow', label: 'Allow', selected: false },
        { key: 'deny', label: 'Deny', selected: false },
      ]
      : []);
  /*
   * claude's No takes the person's words to it with the denial (its control_response `message`), so its Deny row has
   * the card's box for them, as the terminal's "No, and tell Claude what to do instead" has. agy's answer is an option
   * alone (ACP's outcome has no words), so its rows stay as they are.
   */
  const denyAt = isPermission && cli === 'claude' ? rawOptions.findIndex((o: any) => /^reject/.test(String(o?.kind || ''))) : -1;
  const deny = denyAt >= 0 ? options[denyAt] : (isPermission && cli === 'claude' ? options.find((o) => o.key === 'deny') : undefined);

  if (deny) {
    Object.assign(deny, { input: true, action: 'deny' });
  }
  /*
   * claude's ExitPlanMode asks as a permission, the plan in the call's input: the plan card the terminal's road draws
   * (chat-dialog.mjs planDialog). Its Allow approves the plan, and its Deny, with the words, keeps claude planning.
   */
  const plan = isPermission && cli === 'claude' && req.toolCall?.title === 'ExitPlanMode' ? String(req.toolCall?.rawInput?.plan || '') : null;

  if (plan !== null) {
    options.forEach((o, i) => {
      if (o === deny) {
        o.label = 'No, keep planning';
      } else if (/^allow/.test(String(rawOptions[i]?.kind || '')) || o.key === 'allow') {
        o.label = 'Approve';
      }
    });
  }
  /*
   * What a claude permission is about, from the call's own input, as the terminal's card has it from claude's record
   * (chat-dialog.mjs permissionDetail): the command, with Copy, or the file and its change. The request's own words are
   * the model's one line about the call, which go under it rather than in its place.
   */
  const tool = String(req.toolCall?.title || '');
  const input = req.toolCall?.rawInput;
  const said = String(req.prompt || req.question || req.message || '');
  const about = isPermission && cli === 'claude' && plan === null && tool && input && typeof input === 'object' && !req.detail
    ? { ...permissionDetail(tool, input, String(req.warning || '')), ...(req.toolCall?.toolCallId ? { id: String(req.toolCall.toolCallId) } : {}) } : null;

  if (about && !about.description && said && said !== tool) {
    about.description = said.slice(0, 300);
  }
  // Not the Deny row's box: a message from the composer never answers a permission.
  const otherOpt = options.find((o) => o.action === 'other' || (o.input && o.action !== 'deny'));
  // A plan is a permission: a message typed below never answers it, and waits (unlike the terminal's plan, which takes it).
  const reply = plan !== null ? undefined : req.reply || (req.allowOther || otherOpt ? 'other' : undefined);
  const questions = type === 'question' && Array.isArray(req.questions) && req.questions.length ? req.questions : null;

  return {
    kind:      plan !== null ? 'options' : String(req.kind || type),
    type:      plan !== null ? 'plan' : type,
    cli,
    header:    plan !== null ? 'Plan ready' : (req.header ? String(req.header) : (req.title ? String(req.title) : undefined)),
    prompt:    plan ?? (about ? '' : said),
    options,
    url:       String(req.url || ''),
    press:     'adapter',
    requestId,
    id:        requestId || undefined,
    onScreen:  true,
    fromPane:  false,
    ...(reply ? { reply } : {}),
    ...(otherOpt ? { otherKey: otherOpt.key } : {}),
    ...(about ? { detail: about } : (req.detail && typeof req.detail === 'object' ? { detail: req.detail } : {})),
    ...(req.warning ? { warning: String(req.warning) } : {}),
    ...(req.note ? { note: String(req.note) } : {}),
    ...(req.toolCall?.toolCallId ? { callId: String(req.toolCall.toolCallId) } : {}),
    ...(questions ? { questions } : {}),
    ...(req.asker ? { asker: String(req.asker) } : {}),
  };
}

/**
 * When the running turn began, as ISO, for the status row's "Working for 22s": its own record's `createdAt` in the
 * adapter's state, which names the running turn by `turnId`, else what this page kept from that turn's first frame
 * (`turnSince`: a state with no record of it, or its `turn_start` event). '' while no turn runs. The adapter's clock.
 */
export function turnStart(src: any): string {
  const id = String(src?.turnId || '');
  const turn = Array.isArray(src?.turns) ? src.turns.find((t: any) => t?.id === id) : null;
  // `since`: a turn a message of the person's came in the middle of, whose start is before it.
  const made = turn?.since || turn?.createdAt;
  const at = typeof made === 'number' ? made : Date.parse(String(made || '')) || 0;

  if (at > 0) {
    return new Date(at).toISOString();
  }

  return src?.turnSince?.id === id ? String(src.turnSince.at || '') : '';
}

/** Project a canonical `adapter_state` snapshot directly into `state`, `pane`, and optional `turns` without screen scraping. */
export function projectAdapterState(
  snap: any,
  cli: 'claude' | 'agy' = 'agy',
  machine = false,
  // What each turn was worked out to be last time: a state that brings one new turn then works out one.
  worked = new WeakMap<object, ChatMessage>(),
): {
  state: any;
  pane: { busy: boolean; idle: boolean; gone: boolean; dialog: ConversationDialog | null; picker: ConversationDialog | null; status: string };
  turns: ChatMessage[] | null;
} {
  const src = snap && typeof snap === 'object' ? snap : {};
  const dialog = dialogFromAdapterRequests(src.activeRequests, cli);
  const rawPhase = String(src.phase || (dialog ? 'question' : 'idle'));
  let phase = rawPhase === 'running' || rawPhase === 'busy'
    ? 'working'
    : (rawPhase === 'ready' ? 'idle' : rawPhase);

  // At rest, or being woken from it (CC-1, CC-4): not running, as a pane at rest is `absent`, and not gone.
  if (src.resting || src.waking) {
    phase = 'absent';
  }
  const rawQueue = Array.isArray(src.queuedFollowUps)
    ? src.queuedFollowUps
    : (Array.isArray(src.queue) ? src.queue : []);
  const queue = rawQueue
    .map((q: any) => (typeof q === 'string' ? q : String(q?.text || '')))
    .filter(Boolean);
  const status = String(src.status || '');
  const gone = phase === 'gone' || phase === 'absent';
  const busy = phase === 'working';
  const idle = phase === 'idle';
  const state = {
    phase,
    status,
    since:    turnStart(src),
    queue,
    question: dialog ? { id: dialog.id, requestId: dialog.requestId, prompt: dialog.prompt } : null,
    login:    null,
    model:    String(src.model || ''),
    effort:   String(src.effort || ''),
    mode:     String(src.mode || ''),
    cost:     src.usage && typeof src.usage === 'object' ? src.usage : (src.cost || null),
    // The warning box under the transcript (statusLine): never beside a status row that says it (N=2, ST-7).
    error:    adapterErrorOf(src, cli === 'agy' ? 'Antigravity' : 'Claude', machine),

    // Why it is gone, when agents-api says: agy's `resume-failed` (CC-2) is said as such, not as "not running".
    closedReason: src.closedReason ? String(src.closedReason) : '',
    // When its CLI was refused for not being signed in (ms), 0 for never.
    signedOutAt:  src.errorCode === 'signed-out' ? Number(src.erroredAt) || 0 : 0,
    // What agents-api holds for a machine that has not taken it (C8): a pod chat has none.
    machineHeld:  Array.isArray(src.machineHeld) ? src.machineHeld.filter((t: any) => typeof t === 'string' && t) : [],
    resting:      !!src.resting && !src.terminal,
    // Something waits for it that came while there was no room to start its agent (chat-line.ts useChatKept).
    kept:         !!src.kept,
    waking:       !!src.waking,
    // Its agent runs in its terminal: nothing here wakes it, and agents-api refuses what would (state-api.mjs `wake`).
    terminal:     !!src.terminal,
  };
  const pane = {
    busy,
    idle,
    gone,
    dialog: gone ? null : dialog,
    picker: null,
    status,
  };
  const turns = Array.isArray(src.turns)
    ? src.turns
      .map((t: any, i: number) => {
        // One with no key of its own is named by its place, which can change.
        const keyed = t && typeof t === 'object' && (t.key || t.id);
        const turn = (keyed && worked.get(t)) || normalizeAdapterTurn(t, i);

        if (keyed) {
          worked.set(t, turn);
        }

        return turn;
      })
      // One cut off before it said anything stays: its line, with Continue, is all there is to say so.
      .filter((m: ChatMessage) => (m.role !== 'assistant' && m.role !== 'note') || Boolean(m.text || m.thinking || m.interrupted || (m.tools && m.tools.length)))
    : null;

  return { state, pane, turns };
}

/**
 * What a structured chat says when one of its roads failed (the designer's ER-1 to ER-4), never the socket's or
 * agents-api's own words, which go to the log. `kind` is what did not happen because no socket opened in time -
 * `stop`, `answer`, `model`, `effort` or `mode` - and '' for any other failure.
 */
export function adapterTroubleLine(kind: string, agent: string): string {
  switch (kind) {
  case 'stop':
    return `Not connected, so ${ agent } did not stop. Try again in a moment.`;
  case 'answer':
    return 'Not connected, so your answer was not sent. Try again in a moment.';
  case 'model':
  case 'effort':
  case 'mode':
    return `Not connected, so the ${ kind } did not change. Try again in a moment.`;
  case 'terminal':
    return 'Not connected, so the terminal did not open. Try again in a moment.';
  case 'chat':
    return 'Not connected, so the terminal was not stopped. Try again in a moment.';
  default:
    return `Something went wrong reaching ${ agent }. Try again in a moment.`;
  }
}

/*
 * The words the adapters write themselves into a state's or an event's `error` (seed/agent), as against the CLI's own
 * (a rate limit, an API error), which are shown as they are (M6). The first list is a CLI that exited, never started
 * or is no longer there: the status row already says so (ST-6, or ST-9 after a failed warm), so the red line is empty.
 * The second is any other failure of the adapter's own, said as ER-4. tests/chat-p1-page-routing.test.mjs reads every
 * error the adapters can write and fails on one that is in neither list.
 */
export const ADAPTER_EXIT_WORDS: RegExp[] = [
  /^(Claude stream|ACP) process (exited|error)\b/,
  /^(Claude stream|ACP) session (paused|closed)$/,
  /^(Claude stream-json|ACP transport) stdin is not writable$/,
  /^(Claude stream-json|ACP) session is not active$/,
  /^Cannot send ACP RPC ".*": process is not running$/,
  // A message the CLI exited before taking: its bubble says "not sent" (BD-4).
  /^The message was not sent: \w+ exited before taking it\b/,
];
export const ADAPTER_OWN_WORDS: RegExp[] = [
  /^Claude stream turn failed$/,
  /^ACP RPC error \(.*\)$/,
  /^ACP RPC ".*" timed out after \d+ms$/,
  /^Cannot send an empty turn$/,
  /^Could not open a fresh session after hitting the 24 MB inline media limit$/,
  /^No active (user-input )?request with id ".*"$/,
  /^No active adapter session for conversation ".*"$/,
  /^No adapter factory registered for mode ".*"$/,
  /^Factory for adapter ".*" must be a function$/,
  /^Unsupported adapter mode: /,
  /^Invalid canonical phase: /,
  /^Invalid conversation id for (adapter flag|session id file): /,
  /^sessionsDir is required$/,
  /^\w+\.\w+\(\) is not implemented$/,
];

/**
 * The designer's words for a claude turn that ended on a limit (ER-6 to ER-8), by the adapter's code for it (claude's
 * RESULT_CODES: the state's `errorCode`, the ERROR event's `code`), and for a chat whose terminal has its agent, by the
 * code of agents-api's refusal (state-api.mjs). Any other code is said by its words, as any error is.
 */
export const ADAPTER_CODE_WORDS: Readonly<Record<string, (agent: string) => string>> = Object.freeze({
  'max-turns':      (agent: string) => `${ agent } stopped after the most steps one message allows. Send a message to have it go on.`,
  'max-budget':     (agent: string) => `${ agent } stopped because this conversation reached its spending limit. To go on, use Fork from here, or start a new conversation.`,
  'output-retries': (agent: string) => `${ agent } could not finish its reply and gave up after trying again. Send a message to try once more.`,
  'in-terminal':          (agent: string) => `${ agent } is running in the terminal. Press “Stop it and go on here” first.`,
  'terminal-not-stopped': () => 'The terminal did not stop, so nothing was started here. Try again in a moment.',
});

/**
 * Codes a machine chat's page says above the chat instead (C3): `signed-out` is the CLI not signed in on the machine,
 * which the machine's line says with a way to a terminal there (machineChatNotice), so the red line would say it twice.
 * Claude Code's in the pod is said by its words, as any code's; Antigravity's by the chat's own signed-out line.
 */
export const MACHINE_SAID_CODES: ReadonlySet<string> = new Set(['signed-out']);

/**
 * What the chat says for a live state's or an event's `error` (M6): a known code's words (ER-6 to ER-8); else an error
 * turn's words, which are claude's own message to the person (a usage limit, a prompt too long), as they are; ER-4 for the
 * adapter's own or anything raw; nothing for an exit. A gone state's is never drawn at all (adapterErrorOf).
 */
export function adapterErrorLine(raw: unknown, agent: string, code: unknown = ''): string {
  const text = String(raw || '').trim();

  if (!text || ADAPTER_EXIT_WORDS.some((re) => re.test(text))) {
    return '';
  }
  if (Object.hasOwn(ADAPTER_CODE_WORDS, String(code || ''))) {
    return ADAPTER_CODE_WORDS[String(code)](agent);
  }

  return ADAPTER_OWN_WORDS.some((re) => re.test(text)) || RAW_WORDS.some((re) => re.test(text)) ? adapterTroubleLine('', agent) : text;
}

/**
 * A state the status row already says why of, so the red line is empty: a CLI that is gone (ST-6; ST-9 when a warm
 * failed), agy's failed reopen (ST-7), a chat at rest. A gone state's error is the CLI's stderr or an exit's words, never
 * a sentence for a person (finding 7 of 10012: a start's, on its first gone state, before any says resting).
 */
export function saidByStatusRow(src: any): boolean {
  return src?.phase === 'gone' || src?.closedReason === 'resume-failed' || !!src?.resting;
}

/**
 * The red line for an adapter's state, or the snapshot its events left: the one rule every road draws `error` by.
 * `machine`: the conversation runs on one of the person's machines (conversationMachine).
 */
export function adapterErrorOf(src: any, agent: string, machine = false): string {
  if (saidByStatusRow(src) || ((machine || agent === 'Antigravity') && MACHINE_SAID_CODES.has(String(src?.errorCode || '')))) {
    return '';
  }

  return adapterErrorLine(src?.error, agent, src?.errorCode);
}

/** The adapter a frame names, else the CLI's own: only a structured chat has frames. */
function modeOf(said: unknown, was: AdapterMode, cli: AdapterOf['cli']): AdapterMode {
  if (said === 'acp' || said === 'stream-json' || said === 'tmux') {
    return said;
  }

  return was !== 'tmux' ? was : (cli === 'agy' ? 'acp' : 'stream-json');
}

/**
 * The chat once a whole state is heard. One without its turns leaves the messages as they are, and so does one with none
 * of a session that has some: a start says so before it has read them back.
 */
export function heardState(was: AdapterChat, said: any, of: AdapterOf, worked?: WeakMap<object, ChatMessage>): AdapterShown {
  const held = was.snapshot || {};
  const snapshot = {
    activeRequests: [],
    ...held,
    ...said,
    // Each state's own, absent when there is nothing to say: `waking` comes on the waking frame alone.
    resting:        !!said.resting,
    kept:           !!said.kept,
    waking:         !!said.waking,
    terminal:       !!said.terminal,
    closedReason:   said.closedReason || '',
    errorCode:      said.errorCode || '',
    machineHeld:    Array.isArray(said.machineHeld) ? said.machineHeld : [],
  };
  // The running turn's start, kept with its id: the events after this state come without the turns it was read from.
  const since = turnStart(snapshot);

  if (since) {
    snapshot.turnSince = { id: String(snapshot.turnId), at: since };
  }
  const { turns, ...shown } = projectAdapterState(snapshot, of.cli, of.machine, worked);
  const kept = !turns || (!turns.length && was.messages.length > 0 && (
    ['working', 'reconnecting'].includes(shown.state.phase) || (said.sessionId && said.sessionId === held.sessionId)
  ));

  return {
    mode: modeOf(said.terminal ? 'tmux' : said.adapter, was.mode, of.cli), snapshot, ...shown, messages: kept ? was.messages : keptMessages(was.messages, withThoughts(turns, was.messages)),
  };
}

/** A state's turns with the thoughts heard as they came, which a turn read back from a transcript can be without. */
function withThoughts(turns: ChatMessage[], had: ChatMessage[]): ChatMessage[] {
  const before = new Map(had.map((m) => [m.key, m]));

  return turns.map((turn) => {
    const thinking = !turn.thinking && before.get(turn.key)?.thinking;

    return thinking ? { ...turn, thinking } : turn;
  });
}

/** What an event says is new: some of the snapshot, and the messages when it changes them. */
interface News { snapshot?: Record<string, any>; messages?: ChatMessage[] }

/** `messages` with the CLI's turn `turnId` as `change` makes it: a new one, after the others, when it is none of them. */
function withTurn(messages: ChatMessage[], { turnId, ts }: any, change: (turn: ChatMessage) => ChatMessage): ChatMessage[] {
  return messages.some((m) => m.key === turnId)
    ? messages.map((m) => (m.key === turnId ? change(m) : m))
    : [...messages, change(normalizeAdapterTurn({ id: turnId, role: 'assistant', createdAt: ts }))];
}

/** The CLI has the person's message. The state's own turn for it stays: it says more than the event. */
function turnStarted({ snapshot, messages }: AdapterChat, { turnId, text, ts }: any): News {
  const id = `user-${ turnId }`;

  return {
    messages: messages.some((m) => m.key === id) ? messages : [...messages, normalizeAdapterTurn({ id, role: 'user', text, createdAt: ts })],
    snapshot: snapshot.turnId === turnId ? {} : { phase: 'working', turnId, turnSince: { id: turnId, at: new Date(ts || Date.now()).toISOString() } },
  };
}

/** The next of its words, or of its thoughts. */
function turnSaid({ messages }: AdapterChat, event: any): News {
  const part = event.channel === 'thought' ? 'thinking' : 'text';

  return { messages: withTurn(messages, event, (turn) => ({ ...turn, [part]: `${ turn[part] || '' }${ event.text }` })) };
}

/** A call it made, or the same one further on. */
function turnCalled({ messages }: AdapterChat, event: any): News {
  const call = drawnCall(event.toolCall, 'tool');

  return {
    messages: withTurn(messages, event, (turn) => ({
      ...turn, tools: turn.tools.some((t) => t.id === call.id) ? turn.tools.map((t) => (t.id === call.id ? call : t)) : [...turn.tools, call],
    })),
  };
}

/** A turn is over. What comes next, a message it already has or a request still open, is the state's to say. */
function turnEnded({ snapshot }: AdapterChat, { turnId, usage = snapshot.usage }: any): News {
  return { snapshot: { usage, ...(snapshot.turnId === turnId ? { turnId: null, phase: snapshot.activeRequests[0]?.kind || 'idle' } : {}) } };
}

function requestOpened({ snapshot }: AdapterChat, { request }: any): News {
  const others = snapshot.activeRequests.filter((r: any) => r.requestId !== request.requestId);

  return { snapshot: { activeRequests: [...others, request], phase: request.kind } };
}

function requestResolved({ snapshot }: AdapterChat, { requestId }: any): News {
  const activeRequests = snapshot.activeRequests.filter((r: any) => r.requestId !== requestId);
  const waited = snapshot.phase === 'question' || snapshot.phase === 'permission';

  return { snapshot: { activeRequests, phase: waited && !activeRequests.length ? 'working' : snapshot.phase } };
}

/** An error's code goes with its words. A CLI that exited is said elsewhere: on its message, or in the status row. */
function failed(_: AdapterChat, { error, code, failure }: any): News {
  return { snapshot: failure ? { error: '' } : { error: String(error || ''), errorCode: String(code || '') } };
}

/**
 * What each event changes, by the names agents-api gives them (ADAPTER_EVENT_TYPES, provider-adapter.mjs). `state` is
 * never sent as one, and `session_closed` says nothing the state does not.
 */
const EVENTS: Record<string, (chat: AdapterChat, event: any) => News> = {
  turn_start:       turnStarted,
  turn_delta:       turnSaid,
  tool_call:        turnCalled,
  tool_result:      turnCalled,
  turn_end:         turnEnded,
  request_open:     requestOpened,
  request_resolved: requestResolved,
  queue_updated:    (_, { queuedFollowUps }) => ({ snapshot: { queuedFollowUps } }),
  model_changed:    ({ snapshot }, { model = snapshot.model, effort = snapshot.effort, mode = snapshot.mode }) => ({ snapshot: { model, effort, mode } }),
  // As a state says it to a tab opened after this. A chat that comes back says so with a state of its own.
  handoff:          (_, { to }) => (to === 'tmux' ? { snapshot: { phase: 'gone', resting: true, terminal: true, activeRequests: [], turnId: null } } : {}),
  error:            failed,
};

/** The chat once one event is heard. Each names the adapter it is from; `handoff` also names where the chat goes. */
export function heardEvent(was: AdapterChat, event: any, of: AdapterOf): AdapterShown {
  const news = EVENTS[event.type]?.(was, event) || {};
  const snapshot = { ...was.snapshot, ...news.snapshot };

  delete snapshot.turns;
  const { state, pane } = projectAdapterState(snapshot, of.cli, of.machine);

  return {
    mode: modeOf(event.to || event.adapter, was.mode, of.cli), snapshot, state, pane, messages: news.messages || was.messages,
  };
}
