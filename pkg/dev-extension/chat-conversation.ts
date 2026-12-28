// A conversation, with nothing drawn: what it is, what it is doing, and how to say something to it.
//
// This is the whole of what ChatPane.vue used to own privately - reading the transcript claude
// writes, reading the pane it runs in, deriving what state the conversation is in, sending, the
// queue, the pending messages, the questions, the tool calls, the subagents, the model options -
// lifted out so that *where* a conversation is drawn is a separate question from *what* it is.
//
// It was lifted because a second view needed to be a chat rather than a button that opens one,
// and the only two ways to do that from a 4,137-line component are to embed the component (which
// drags its drawer, its toggle and its own idea of layout along) or to write the send path a
// second time (which drifts: there are four places in here that know what "claude has not
// recorded this message yet" means, and two copies of them would disagree within a week). So
// neither: one conversation, two skins. ChatPane.vue is the drawer's skin and
// components/chat/InlineChat.vue is the compact one, and both of them call this.
//
// Two things feed it, both read out of the pod the pane runs in - see chat.ts for the detail:
//
//   - the transcript claude writes as it goes, which is what the messages, the tool calls and
//     their results are rendered from;
//   - the last lines of the pane itself, which is where a question with numbered answers, a
//     permission prompt or the login flow shows up.
//
// For a pane in the agent pod both are pushed, since step A5c: agents-api reads them when they
// change and sends the read down a socket (see "The push"), and the read by asking every 1.5
// seconds is what the chat falls back on while there is no socket to be had.
//
// What it is *not* is a store. There is no `provide`/`inject` here and there is no module-level
// singleton, deliberately: a UMD-loaded extension gets its own copy of vue, so an injection
// that crosses the extension boundary resolves to `undefined` - it works on the dev server and
// is silently dead in the installed plugin. A host creates one of these and passes what it
// returns to its children as props, which is the one arrangement that cannot break that way.

import { canonicalTool, formatToolOutput, turnBlocks } from './chat-format.mjs';
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch,
} from 'vue';
import {
  parseTranscript, renderMarkdown, renderPlain, linkPaths, toolSummary, projectKey,
  agentsFrom, noteFrom,
  type ChatAgent, type ChatMessage, type ChatToolCall,
} from './chat';
import {
  ago, deriveState, foldModel, noModelEvidence, parseEntries, reconcilePending, unwrapPasted,
  questionStep, isPreviewQuestion, chatAboutKey, paneAsk, isCliText, promptKey, matchesPromptKey, sentSeen,
  sentVerdict, storedPending, sentCheckWait, resendPlan, SENT_SLACK_MS, updateWords, RAW_WORDS, machineHeldTurn, keptMessages,
} from './chat-state.mjs';
import {
  dialogFromState, sendRoute, choiceKeys, stillShowing, highlighted, surveyOnScreen, composerDraft, paneHasComposer, chatRowOnScreen, onLastRow, permissionDetail,
} from './chat-dialog.mjs';
import { isCompactText, noteOf } from './chat-transcript.mjs';
import {
  RESTART_NONE, inTurn, restartDrops, restartFailure, restartLook, updateLine,
} from './chat-restart.mjs';
import { agyState, agyDialog, agyDialogKeys } from './agy-state.mjs';
import {
  modelInfo as describeModel, pickedChoice, settlePicked,
} from './chat-model.mjs';
import {
  AGY_COMMANDS, AGY_CUSTOMIZE, agyTailText,
} from './agent-clis.mjs';
import {
  agyFooter, agyModels, agyModelId, agyModeKeys, agyModelInfo,
} from './agy-model.mjs';
import {
  frameNonce, isFramed, readFrames, readSpan, spliceEarlier,
} from './chat-frames.mjs';
import { chatReadScript, CHAT_READ_CAP } from './chat-read.mjs';
import {
  chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine,
} from './chat-quiet.mjs';
import {
  chatCacheKey, chatCacheSnapshot, chatCacheJoins, chatCacheFits, chatCacheHeld, chatCacheHold, chatCacheLetGo, chatCacheStore,
} from './chat-cache.mjs';
import {
  chatSocketQuery, chatSocketRetry, CHAT_SOCKET_BEAT_MS, CHAT_SOCKET_CLOSE_RESTART, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS,
} from './chat-socket.mjs';
import { wasStable } from './events-retry.mjs';
import {
  subagentRows, newFold, foldLine, newLedger, ledgerLine, agySubs, isLive,
} from './subagents.mjs';
import { uiAggStreamProbe } from './ui-aggregator-stream.mjs';
import { notePageStream } from './page-calls';
import {
  commandsScript, earlierScript, optionsScript, thinkingScript
} from './agent-reads.mjs';
import { podStateText, PodStateUnavailable } from './pod-state';
import {
  startConversationPane, typeIntoConversation, pressConversationKeys, readConversationPlace, conversationReady, setConversationThinking, writeConversationImage, writeConversationAttachment,
  conversationChatUrl, conversationsHeard, onConversations, conversationBorn, conversationLaunch, restConversation, startInLine, startedAdapter,
} from './conversations';
import { conversationMachine, conversationProject } from './conversation-id.mjs';
import { callEnded } from './chat-interrupted.mjs';
import { createHookConversationContext } from './chat-blocks.mjs';
import { pageVisit } from './visit-gate.mjs';
import type { HookConversationContext, HookConversationModalOptions } from './hooks/surface';
import { conversationCostIn, chatCost } from './conversation-cost.mjs';
import { freeImageChar, expandImages, markImages } from './draft-images.mjs';
import { readDraft, writeDraft, readSending, writeSending, draftSaver } from './page-memory.mjs';
import { useChatLine, useWorkspaceWake } from './chat-line';
import { paneSendScript, paneReadyScript } from './pane-send.mjs';
import {
  parseMcpList, isSafeOptionValue, noOptions, parseOptions, type ChatOptions, type McpServer,
} from './chat-options';
import {
  podExecOnce, statPodPath, readPodFileBase64, listPodDir, imagePathFor, kubectlPrefix, fitImage, type PodTarget,
} from './pod';
import { sessionCommand } from './agent';
import { resolveAgentPodName } from './agent-now';
import { currentOwner, DEV_API, devFetch } from './api';
import { taskDone } from './task-done';
import { connectionLooksSecret } from './connections.mjs';
import { chatSignedOut } from './agent-signin.mjs';
import { note as devNote } from './dev-log.mjs';
import { askAgentSignin, SIGNIN_PREVIEW } from './agent-signin';
import {
  ASKING_TOOLS, askRecord, decisionOf, looseRecord, permissionMark, planKey,
} from './chat-ask-record.mjs';
import {
  freshSteps, stepChoose, stepDialog, stepQuestions,
} from './chat-ask-steps.mjs';
import type { SessionMode } from './agent';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The conversations this browser keeps (chat-cache.mjs), in IndexedDB; opened on first use, shared by every chat. */
const KEPT = chatCacheStore(typeof indexedDB === 'undefined' ? null : indexedDB);
/** The longest a chat waits to learn whose it is, and then for what this browser kept, before reading from nothing. */
const KEPT_OWNER_WAIT_MS = 1_200;
const KEPT_LOOK_WAIT_MS = 600;
/** How often what a chat holds is kept while its transcript grows. */
const KEPT_SAVE_MS = 2_000;

export type AdapterMode = 'tmux' | 'acp' | 'stream-json';

/** Where the conversation is, and what it is allowed to touch. The host's props, in other words. */
export interface ConversationSource {
  /** The conversation id, for the Studio's default argv. */
  session: string;
  /** Which CLI holds this conversation, and how the pane runs. See sessionCommand. */
  mode?: SessionMode;
  /** Structured transport preference (`'tmux'` default, `'acp'` for agy, `'stream-json'` for claude). */
  adapter?: AdapterMode;
  /** The argv the pane runs, when it is not one of the agent pod's own conversations. */
  command?: string[] | null;
  namespace: string;
  container: string;
  /** Where a pasted image is written, so its path can go into the message. */
  imageDir?: string;
  home?: string;
  /** Answers the pod name, when it is not the agent pod. */
  findPod?: (() => Promise<string | null>) | null;
  /** What to call the pod in a sentence somebody reads. */
  label?: string;
  /**
   * Whether to read at all.
   *
   * Reading is a socket held open (the push, step A5c) or a read every 1.5 seconds, and a chat can
   * be on the page before anybody looks at it. So a host says when it wants reading to start, and
   * a host that does not care leaves this alone.
   */
  enabled?: boolean;
}

/** Something a turn said and what it did next. */
export interface ConversationBlock {
  key: string;
  text: string;
  html: string;
  rows: ConversationTurn['toolRows'];
  records: AskRecord[];
}

/** One message as something to draw: the parsed turn, plus the HTML and the tool rows. */
export interface ConversationTurn extends ChatMessage {
  html: string;
  queued: boolean;
  inQueue: boolean;
  failed: boolean;
  /** Older than the wait and nothing read so far records it, but no complete read has said it is not there. */
  unconfirmed?: boolean;
  /** Sent from a structured chat: its state is the socket's (held, sent, refused), which heldBadge says in both skins. */
  structured?: boolean;
  /** Held on this page until the socket can take it. */
  held?: boolean;
  /** Typed while the conversation waits in line for room: to be handed to dev-api, or kept there (chat-line.ts). */
  lined?: 'ask' | 'kept';
  /** Of those, one whose conversation has a place in line now: the status row says it, so the message has no badge. */
  inLine?: boolean;
  /** Of those, one read back from the agent pod: typed in another browser. */
  elsewhere?: boolean;
  /** Why its ack refused it, said on its bubble under "not sent" (adapterErrorOf), or '' when that says nothing. */
  refused?: string;
  /** Sent, and the agent rests or wakes: its badge says it goes once the agent is ready (BD-1w). */
  waking?: boolean;
  /**
   * `ended`: a call its turn left without a result, once the turn ended (chat-interrupted.mjs, callEnded). `over`: one
   * the person had decided, whose own word stays, so nothing says it still runs.
   */
  toolRows: (ChatToolCall & { summary: string; summaryHtml: string; decided?: AskMark | null; ended?: { word: string; part: string }; over?: boolean })[];
  /**
   * What is drawn above the turn's last words, in the order it came: each something it said and the steps it took next,
   * with the records of what it asked among them (chat-format.mjs, turnBlocks). One block with no text for a turn that
   * took its steps before it spoke. `said` is the text after them, which `html` draws.
   */
  blocks?: ConversationBlock[];
  said?: string;
  /** What an answered question, plan or subagent's permission left here, drawn after the tool rows (QH3). */
  records?: AskRecord[];
  /** The open card is this turn's question or plan, so it is drawn here, where its record goes once answered. */
  asking?: boolean;
}

/** A permission's row, as what this page chose for it says at its end and under it (chat-ask-record.mjs). */
export interface AskMark {
  word: string;
  tone: string;
  check: boolean;
  label: string;
  lines: string[];
}

/** A record in the history in place of a card (chat-ask-record.mjs): a question's pairs, or a plan's or a permission's line. */
export interface AskRecord {
  kind: 'question' | 'plan' | 'permission';
  key: string;
  pairs?: { asked: string; said: string; quiet: boolean }[];
  title?: string;
  tone?: string;
  label?: string;
  lines?: string[];
  plan?: string;
  command?: string;
}

/** What this page knew of one permission or plan it put up, by its call: asked, and what was chosen. */
interface AskMemo {
  asked?: boolean;
  decision?: 'allow' | 'deny';
  label?: string;
  words?: string;
  stopped?: boolean;
  agent?: string;
  description?: string;
  command?: string;
  /** The last turn when it was answered: where a record with no row here of its own is drawn. */
  turnKey?: string;
}

/** A command this pane can be sent: claude's own, or a file in the pod. */
export interface ChatCommand {
  name: string;
  help: string;
  source: string;
  path?: string;
}

/** The subagent rows: who is still writing, and what each last said. */
export interface ChatAgentRow extends ChatAgent {
  working: boolean;
  last: string;
  when: string;
}

/**
 * One choice in a dialog. `input` is a row that wants words, not a click ("No, keep planning",
 * "Other…"). `action` is what the chat does for a row of its own rather than the CLI's: `other`
 * answers the question with the words typed into the row (`text`), `deny` turns a permission down
 * and sends the words as the next message, `dismiss` closes a notice, `escape` closes a picker.
 * The whole model is written down for both CLIs' readers in /tmp/cli-audit/dialog-interface.md.
 */
export interface DialogOption {
  key: string;
  label: string;
  description?: string;
  selected: boolean;
  input?: boolean;
  /** A preview the question offers beside this answer (AskUserQuestion's `preview`). */
  preview?: string;
  action?: 'other' | 'deny' | 'dismiss' | 'escape' | 'next' | 'back';
  /** The words an `input` row was given, when it is chosen; drawn, what it was answered with on a question gone back to. */
  text?: string;
}

/**
 * What the pane is asking, when it is asking something a text box cannot answer.
 *
 * `press` is how a choice is put to the CLI, because its dialogs do not all take a key the same
 * way (chat-state.mjs, questionStep): `pick` is the digit alone, `move` is the digit and then
 * Enter, `toggle` is the digit as a tick in a multi-select, `keys` is a dialog read off the pane
 * and answered the way it always was. `review` is the screen after the last of several
 * questions, where the answers are submitted.
 */
export interface ConversationDialog {
  kind: string;
  /** Which dialog this is: question, plan, permission, trust, login-method, rate-limit, survey, notice, mcp-server, elicitation, rewind, picker, onboarding, generic. */
  type?: string;
  /** Whose dialog: the CLI that drew it, which decides how it is answered. */
  cli?: 'claude' | 'agy';
  header?: string;
  prompt: string;
  options: DialogOption[];
  url: string;
  /**
   * `keys`: a numbered row's digit, which a select takes as the choice (Enter only if the same
   * dialog is still up after it); `arrows`: Up/Down from the highlight, then Enter; `agy`: agy's
   * own keys, from agyDialogKeys; `adapter`: structured protocol request answered by requestId.
   */
  press?: 'pick' | 'move' | 'toggle' | 'keys' | 'arrows' | 'agy' | 'adapter';
  /** Structured adapter request identifier for zero-keystroke RPC responses. */
  requestId?: string;
  /** Which of several questions this is, 1-based. */
  step?: { at: number; of: number };
  /** A multi-select's button: Next, or Submit on the last question. */
  next?: string;
  /** A stepped question after the first has a Back to the one before it (chat-ask-steps.mjs). */
  back?: boolean;
  /** What was answered, on the review screen. */
  answers?: { question: string; answer: string }[];
  /**
   * What a message typed while this is open does: ask to clarify, reject a plan with it, answer
   * with it (`other`), or dismiss the dialog first. None: it is refused, with `refuse` saying why.
   */
  reply?: 'clarify' | 'feedback' | 'other' | 'dismiss';
  refuse?: string;
  /** What a permission is about, from claude's own record rather than the screen. */
  detail?: { tool?: string; title?: string; command?: string; description?: string; path?: string; diff?: string; url?: string; agent?: string; id?: string; scrolled?: boolean };
  /** The CLI's warning on the dialog: the safety check's "can't be sure it read this command". */
  warning?: string;
  /** A countdown the CLI is running, and what it does at zero; `readAt` is when it was read. */
  countdown?: { seconds: number; readAt: number; does: 'block' | 'continue' | 'resume'; text: string } | null;
  /** The review screen says some questions have no answer. */
  unanswered?: boolean;
  otherKey?: string;
  dismissKey?: string;
  /** agy: whether the dialog is drawn right now. */
  onScreen?: boolean;
  /** The question tool call's id, so a host's own state about it can reset when it changes. */
  id?: string;
  /** The call a structured permission is about, as its adapter names it (`toolCall.toolCallId`). */
  callId?: string;
  /** Every question a structured claude question asks, as its tool was given them (chat-ask-steps.mjs). */
  questions?: any[];
  /** Drawn on the step the person is on, from `questions`: what is chosen on it is this page's until the last. */
  stepped?: boolean;
  /** Read off the pane rather than the transcript: it is on screen by construction. See paneAsk. */
  fromPane?: boolean;
  /** The key of the dialog's "Chat about this" row, when it was read off the pane. */
  chatKey?: string;
}

const POLL_MS = 1500;
/** How long an ask over the push waits for its answer before the caller goes on without it. */
const PUSH_ASK_MS = 10_000;
const CHUNK = 3000;
const THUMB_MAX = 400_000;
const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
};

/**
 * What the send script can end with, said the way the chat shows it: in plain words, without the agent pod's
 * own (a pane, a shell, tmux), which said nothing a person could act on (the fresh-install test, C8).
 */
const SAY_FAILURE: Record<string, string> = {
  NOAGENT:  'The agent isn\'t running in this conversation, so your message wasn\'t sent. The terminal view shows why it stopped.',
  NOBUFFER: 'Your message couldn\'t be handed to the agent. Send it again.',
  NOPANE:   'This conversation isn\'t running. Open it again and it starts where it left off.',
  STUCK:    'Your message reached the agent but wasn\'t sent: it is still in the agent\'s message box. Send it again.',
  NOTTYPED: 'The agent didn\'t take your message. It may have been tidying up the conversation; send it again.',
  DIALOG:   'The agent looks like it\'s waiting on an answer, so your message wasn\'t sent.',
};

export const DIALOG_REFUSAL_COPY = {
  noCard:  'The agent looks like it\'s waiting on an answer, so your message wasn\'t sent.',
  card:    'The agent is waiting on an answer above, so your message wasn\'t sent.',
  command: 'The agent looks like it\'s waiting on an answer, so the command wasn\'t sent.',
} as const;

/** Plain-English refusal copy, matching whether a question card is visible above the composer. */
export function dialogRefusalMessage(opts: { hasDialog?: boolean; isCommand?: boolean } = {}): string {
  if (opts.isCommand) {
    return DIALOG_REFUSAL_COPY.command;
  }

  return opts.hasDialog ? DIALOG_REFUSAL_COPY.card : DIALOG_REFUSAL_COPY.noCard;
}

/** Tag an Error as a dialog refusal so send() offers the "Send anyway" recovery action. */
export function dialogRefusalError(message: string): Error & { dialogRefusal: true } {
  return Object.assign(new Error(message), { dialogRefusal: true as const });
}

/** Whether an error came from a dialog/question guard rather than a transport or agent failure. */
export function isDialogRefusalError(e: unknown): boolean {
  return !!(e && typeof e === 'object' && (e as { dialogRefusal?: unknown }).dialogRefusal === true);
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
  const tools: ChatToolCall[] = rawTools.map((t: any, ti: number) => {
    const rawOut = t?.result !== undefined ? t.result : (t?.rawOutput !== undefined && t?.rawOutput !== null ? t.rawOutput : undefined);
    const status = String(t?.status || '').toLowerCase();
    const terminal = status === 'completed' || status === 'failed' || status === 'error' || status === 'cancelled';
    const isErr = Boolean(t?.resultIsError || t?.isError || t?.error || status === 'failed' || status === 'error');
    const formatted = rawOut !== undefined ? formatToolOutput(rawOut) : (terminal ? '' : undefined);

    return {
      id:            String(t?.id || t?.toolCallId || t?.callId || `tool-${ index }-${ ti }`),
      name:          String(t?.name || t?.title || 'tool'),
      ...(typeof t?.kind === 'string' && t.kind ? { kind: t.kind } : {}),
      ...(typeof t?.title === 'string' && t.title ? { title: t.title } : {}),
      input:         t?.input && typeof t.input === 'object' ? t.input : (t?.rawInput && typeof t.rawInput === 'object' ? t.rawInput : (t?.args && typeof t.args === 'object' ? t.args : {})),
      result:        formatted,
      resultIsError: isErr,
      isError:       isErr,
      ...(Number.isFinite(t?.textAt) ? { textAt: t.textAt } : {}),
      ...(Number.isFinite(t?.startedAt) ? { at: new Date(t.startedAt).toISOString() } : {}),
    } as ChatToolCall;
  });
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
    ? { ...permissionDetail(tool, input), ...(req.toolCall?.toolCallId ? { id: String(req.toolCall.toolCallId) } : {}) } : null;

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
    ...(req.toolCall?.toolCallId ? { callId: String(req.toolCall.toolCallId) } : {}),
    ...(questions ? { questions } : {}),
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
    // What agents-api holds for a machine that has not taken it (C8): a pod chat has none.
    machineHeld:  Array.isArray(src.machineHeld) ? src.machineHeld.filter((t: any) => typeof t === 'string' && t) : [],
    resting:      !!src.resting,
    waking:       !!src.waking,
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
  case 'chat':
    return `Not connected, so the ${ kind } did not open. Try again in a moment.`;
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
 * RESULT_CODES: the state's `errorCode`, the ERROR event's `code`). Any other code is said by its words, as any error is.
 */
export const ADAPTER_CODE_WORDS: Readonly<Record<string, (agent: string) => string>> = Object.freeze({
  'max-turns':      (agent: string) => `${ agent } stopped after the most steps one message allows. Send a message to have it go on.`,
  'max-budget':     (agent: string) => `${ agent } stopped because this conversation reached its spending limit. To go on, use Fork from here, or start a new conversation.`,
  'output-retries': (agent: string) => `${ agent } could not finish its reply and gave up after trying again. Send a message to try once more.`,
});

/**
 * Codes a machine chat's page says above the chat instead (C3): `signed-out` is the CLI not signed in on the machine,
 * which the machine's line says with a way to a terminal there (machineChatNotice), so the red line would say it twice.
 * A pod chat's is said by its words, as any code's.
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
  if (saidByStatusRow(src) || (machine && MACHINE_SAID_CODES.has(String(src?.errorCode || '')))) {
    return '';
  }

  return adapterErrorLine(src?.error, agent, src?.errorCode);
}

export function escapeText(text: unknown): string {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Claude Code's interactive managers: commands that open a full-screen picker rather than
 * answering in the conversation.
 *
 * No chat can draw any of these, so sending one is the one thing a chat does that leaves the
 * pane in a state it has to hand to the terminal. Listed because knowing *what was sent* is the
 * only reliable way to know that has happened - the pane's own shape cannot be told apart from
 * an ordinary finished turn, which is the mistake an earlier version of this warning made.
 */
const MANAGER_COMMANDS = [
  // The ones this always listed, but /vim: 2.1.332 has no such command.
  'mcp', 'permissions', 'hooks', 'memory', 'agents', 'model', 'config', 'resume',
  // The rest of claude's `local-jsx` commands that open a picker of their own when typed bare (from
  // the 2.1.332 binary's command table), /rewind first: it was offered in the menu and then left
  // the chat looking idle over its picker.
  'rewind', 'effort', 'login', 'theme', 'tui', 'export', 'tasks', 'plan', 'skills', 'plugin', 'plugins', 'ide', 'add-dir', 'feedback', 'bug',
  'extra-usage', 'upgrade', 'privacy-settings', 'terminal-setup', 'rate-limit-options', 'output-style', 'statusline', 'workflows', 'session',
  'diff', 'fast', 'btw', 'install-github-app', 'pr-comments', 'branch',
];

/** Of those, the ones that take an argument instead of opening a picker when given one (`/model sonnet`). */
const ARGUMENT_COMMANDS = ['model', 'effort', 'add-dir', 'export', 'feedback', 'bug', 'plan', 'btw', 'branch', 'resume', 'theme', 'tui'];

/** The manager a message opens, if it opens one: `/mcp`, `/mcp something`, and nothing else. */
export function managerIn(text: string): string {
  const said = String(text || '').trim();
  const match = /^\/([a-z-]+)\b(.*)$/s.exec(said);

  if (!match || !MANAGER_COMMANDS.includes(match[1])) {
    return '';
  }

  return ARGUMENT_COMMANDS.includes(match[1]) && match[2].trim() && match[1] !== 'resume' ? '' : match[1];
}

/**
 * Slash commands that answer in the terminal and nowhere else.
 *
 * `/model` writes what it did into the transcript as a local-command line, and a chat shows that
 * as a note. `/cost`, `/usage`, `/status` and the rest print to the pane only - the transcript
 * has no record they were even typed - so after sending one of these the pane is read and what
 * it printed is shown instead. A person asking what this session cost gets the same answer in
 * either view.
 */
const TERMINAL_ONLY = ['cost', 'usage', 'status', 'context', 'doctor', 'help', 'todos', 'release-notes', 'version'];

export function terminalOnly(text: string): boolean {
  const match = /^\/([a-z-]+)\b/.exec(String(text || '').trim());

  return !!match && TERMINAL_ONLY.includes(match[1]);
}

/** The verifier's switch, for a comparison with and without the warm (CC-4): `dev-chat-no-warm` set to '1'. */
export function noWarmIn(store: { getItem(key: string): string | null } | undefined): boolean {
  try {
    return store?.getItem('dev-chat-no-warm') === '1';
  } catch {
    return false;
  }
}
/** Read once, when the page loads: it changes nothing else, and a tab already open keeps what it had. */
const noWarmAtLoad = noWarmIn(typeof localStorage === 'undefined' ? undefined : localStorage);

/** How many pages back seekModel will read for a reply: a megabyte, on top of the first read's. */
const MODEL_SEEK_PAGES = 4;

/** Forward reads one check of a sent message may make (a megabyte each) before it says it cannot tell. */
const SENT_CHECK_READS = 8;
/** Earlier pages one check reads back, for a copy whose send is not in the transcript's tail. */
const SENT_CHECK_PAGES = 4;
/** How long the word on why Send again sent nothing stays under the box. */
const NOTICE_MS = 10_000;

/** A message's own name, which it is sent by (`messageId`): no two alike, in any tab or browser, as one is taken once. */
const pendingKey = () => `pending-${ Date.now().toString(36) }-${ Math.random().toString(36).slice(2, 10) }`;

function readPending(paneId: string): any[] {
  // Not one of them `failed` from where it was kept: only this view's own check says that (storedPending). A
  // structured one's is its ack's, and stands; one that was on its way goes again after the open, unless the
  // conversation has it by then (drainHeld).
  return readSending(paneId).flatMap((p: any) => {
    // One of a conversation in line, which chat-line.ts sees to.
    if (p?.lined) {
      return typeof p.text === 'string' ? [p] : [];
    }
    if (!p?.structured) {
      return storedPending([p]);
    }

    return typeof p.text === 'string' ? [p.failed ? p : { ...p, held: true }] : [];
  });
}

/**
 * The messages this page has on the socket, or has had taken, by their key: true once the agent has one, and a key goes
 * when it did not arrive. A second view of the conversation (the drawer closed and opened again) waits on it, and never
 * sends one of these itself.
 */
const onItsWay = new Map<string, Promise<boolean>>();
/** The messages this page is typing into a terminal now: not yet asked about, by any view, as they may still arrive. */
const typing = new Set<string>();
/** Of those, the ones that were typed in line (sendLined). */
const linedTyped = new Set<string>();
/** The closed views that still have something to send, by conversation: what hands it to the next view (takeOver). */
const leaving = new Map<string, Set<() => void>>();

/** A view of the conversation opens: what a closed one still held is kept, for this one to read and to send. */
function takeOver(paneId: string): void {
  for (const hand of [...(leaving.get(paneId) || [])]) {
    hand();
  }
}

/**
 * Claude Code's own slash commands, for the ones that are not files anywhere.
 *
 * The custom half of the list is read out of the pod, which is authoritative: a project's
 * commands and skills are files, and files can be listed. The built-in half cannot be - claude
 * knows them, the filesystem does not - so it is written here, and that is why an unrecognised
 * command is reported as "not one I know of" and never as invalid, and never blocks sending.
 * This list going stale must cost a hint, not a message.
 */
export const BUILTIN_COMMANDS: ChatCommand[] = [
  ['/add-dir', 'Add another working directory'],
  ['/agents', 'Manage agent configurations'],
  ['/clear', 'Clear the conversation history'],
  ['/compact', 'Summarize the conversation so far'],
  ['/config', 'Open the config panel'],
  ['/context', 'Show what is in the context window'],
  ['/cost', 'Token usage for this session'],
  ['/doctor', 'Check the installation'],
  ['/exit', 'Leave'],
  ['/export', 'Export the conversation'],
  ['/help', 'List the commands claude actually has'],
  ['/hooks', 'Configure hooks'],
  ['/init', 'Write a CLAUDE.md for this repository'],
  ['/login', 'Sign in'],
  ['/logout', 'Sign out'],
  ['/mcp', 'MCP servers and their tools'],
  ['/memory', 'Edit the memory files'],
  ['/model', 'Choose the model'],
  ['/permissions', 'Edit tool permissions'],
  ['/resume', 'Resume an earlier conversation'],
  ['/review', 'Review a pull request'],
  ['/rewind', 'Go back to an earlier point'],
  ['/status', 'Version, account and connectivity'],
  ['/todos', 'The current todo list'],
  ['/usage', 'Plan usage limits'],
].map(([name, help]) => ({ name, help, source: 'built-in' }));

/** Antigravity's, in the same shape. See AGY_COMMANDS for where the list comes from. */
export const AGY_BUILTIN_COMMANDS: ChatCommand[] = AGY_COMMANDS
  .map((pair: string[]) => ({ name: pair[0], help: pair[1], source: 'built-in' as const }));

/**
 * The built-in commands for one CLI.
 *
 * A menu showing the wrong CLI's commands is worse than no menu: every entry in it is a message
 * the pane will answer with "unknown command", and the person picked it from a list this product
 * showed them.
 */
export function builtinCommandsFor(cli: string): ChatCommand[] {
  return cli === 'agy' ? AGY_BUILTIN_COMMANDS : BUILTIN_COMMANDS;
}

/** And the pickers, likewise. */
export function customizeFor(cli: string) {
  return cli === 'agy' ? AGY_CUSTOMIZE : CUSTOMIZE;
}

/**
 * The Customize section of the command menu.
 *
 * The VS Code extension's `/` menu has one, and what is in it is "MCP servers, slash commands,
 * output styles, hooks, memory, permissions and plugins" - claude's own pickers, reached from
 * the command menu rather than from buttons on the prompt box. Only the ones a chat can actually
 * open are listed: each is a slash command typed into the pane, and its dialog comes back
 * through the path a chat already draws options for.
 */
export const CUSTOMIZE = [
  { command: 'mcp', help: 'MCP servers' },
  { command: 'permissions', help: 'tool permissions' },
  { command: 'hooks', help: 'hooks' },
  { command: 'memory', help: 'the memory files' },
  { command: 'agents', help: 'subagent definitions' },
];

/**
 * What has been chosen here for a question still open, by `<tool use id>:<question index>`: the
 * labels, for the review screen, and the keys ticked in a multi-select, for its boxes.
 */
export type DialogPicks = Record<string, { labels: string[]; keys: string[] }>;

export function pickKey(id: string, index: number): string {
  return `${ id }:${ index }`;
}

/**
 * The template's view of the state: the same four things a chat always drew, decided by
 * chat-state.mjs, and the dialog, built by chat-dialog.mjs for claude and by agy-state.mjs for
 * Antigravity. A picker the chat cannot draw is kept apart from the dialog (`picker`): it is
 * something to get out of, which is what the takeover banner offers.
 */
function paneFromState(state: any, paneText = '', picks: DialogPicks = {}, more: { entries?: any[]; hook?: any; cli?: string } = {}): { busy: boolean; idle: boolean; gone: boolean; dialog: ConversationDialog | null; picker: ConversationDialog | null; status: string } {
  const gone = state.phase === 'gone' || state.phase === 'absent';
  const made = gone ? null : dialogFromState(state, paneText, picks, {
    ...more,
    otherCli: (s: any, text: string, chosen: any) => (s.question?.cli === 'agy' ? agyDialog(s.question, text, chosen) : null),
  }) as ConversationDialog | null;
  const picker = made?.kind === 'picker' ? made : null;

  return {
    busy: state.phase === 'working', idle: state.phase === 'idle', gone, dialog: picker ? null : made, picker, status: state.status || '',
  };
}

function b64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

export { createHookConversationContext };

export type Conversation = ReturnType<typeof useConversation>;

/**
 * One conversation, read and written.
 *
 * `source` is a getter rather than a plain object so a host can change which conversation this
 * is without tearing the composable down. Everything derived from it recomputes, and the watcher
 * below throws away the transcript that belonged to the old one.
 */
export function useConversation(source: () => ConversationSource) {
  const from = computed(() => source());
  const enabled = computed(() => from.value.enabled !== false && !!(from.value.session || from.value.command?.length) && !chatLine.waits.value);

  /* ── Where it is ──────────────────────────────────────────────────────────────────────────── */

  /** The pane's argv, and what it says about where the pane is. */
  const argv = computed<string[]>(() => (from.value.command?.length ? from.value.command : sessionCommand(from.value.session, from.value.mode || 'claude')));

  /**
   * Which CLI holds this conversation, for the two things in the read that differ by it: where
   * the transcript is, and which program's presence in the pane means "running".
   *
   * Everything else in the read is the same for both, and the pieces that are claude's alone -
   * the hook state file, the subagent transcripts - simply come back empty for agy rather than
   * needing a branch of their own.
   */
  const shellAt = computed(() => argv.value.indexOf('/seed/shell.sh'));
  const paneId = computed(() => (shellAt.value >= 0 ? argv.value[shellAt.value + 1] : from.value.session));
  /** dev-api's conversations document, as last heard (onConversations, below): each pane's cost and CLI. */
  const heardList = ref<any>(conversationsHeard.answer || null);
  /**
   * Who alone may type here, when it is not this person: the conversation's row is somebody else's, or their own that
   * ended with their share of a workspace. From the row, so no place that draws a chat has to say it; '' for theirs.
   */
  const typedBy = computed<string>(() => {
    const row = (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value);

    return !row?.readOnly ? '' : (row.endedByShare ? 'nobody' : String(row.ownerDisplayName || '').trim().split(/\s+/)[0] || 'its owner');
  });
  /** Whether a machine's own CLI holds it, whose page says some of what the red line would (C3): not Workbench's agent there. */
  const onMachine = computed(() => !!conversationMachine(paneId.value) && (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value)?.machineAgent !== 'workbench');
  /*
   * The pane's CLI. First what the pane itself runs, from its own record as dev-api's document carries it
   * (agents-api reads it off the pane); then what its command names (shell.sh's fourth argument); then what
   * the host said. A command is built by whoever opened the chat, and a discussion's named claude for a
   * conversation made on Settings' default CLI, Antigravity: "Claude is not running", /login, an opus pill
   * over agy's pane, its transcript never found (2026-11-20). The pane is the one thing that cannot be wrong.
   */
  const cli = computed<'claude' | 'agy'>(() => {
    const listed = (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value)?.cli;

    if (listed === 'agy' || listed === 'claude') {
      return listed;
    }
    const named = shellAt.value >= 0 ? argv.value[shellAt.value + 4] : '';

    return named === 'agy' || (named !== 'claude' && from.value.mode === 'agy') ? 'agy' : 'claude';
  });
  /** Whether the pane's CLI is known from dev-api's list, an explicit caller mode/command, or a completed poll. */
  const cliKnown = computed<boolean>(() => {
    const listed = (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value)?.cli;

    if (listed === 'agy' || listed === 'claude') {
      return true;
    }
    if (from.value.mode === 'agy' || from.value.mode === 'claude') {
      return true;
    }
    if (from.value.command?.length && shellAt.value >= 0) {
      const named = argv.value[shellAt.value + 4];

      if (named === 'agy' || named === 'claude') {
        return true;
      }
    }

    return !!polledAt.value;
  });
  const workdir = computed(() => (shellAt.value >= 0 && argv.value[shellAt.value + 2]) || '/workspace/conversations');
  const paneHome = computed(() => (shellAt.value >= 0 && argv.value[shellAt.value + 3]) || from.value.home || '/workspace/.home');

  /** Everything up to the `--` of a `kubectl exec`, when the pane is in another pod: see kubectlPrefix. */
  const prefix = computed<string[]>(() => kubectlPrefix(argv.value));

  /**
   * Whether the pane is one of the agent pod's own, which is every conversation this product
   * opens: then agents-api reads it, types into it, presses its keys and writes its images, dev-api
   * starts it, and nothing here execs for any of it (`run` refuses to).
   * A pane reached by a `kubectl exec` into somewhere else (`prefix`), or one the host found a pod
   * for itself (`findPod`, the public terminal's way onto another pod), is in a pod no agents-api
   * serves, and is still read and started by exec, as it always was.
   */
  const inAgentPod = computed(() => !prefix.value.length && !from.value.findPod);

  /* ── What it is ───────────────────────────────────────────────────────────────────────────── */

  // Shallow: a message is replaced, never changed in place, and a long chat's thousands of calls are read on every event.
  const messages = shallowRef<ChatMessage[]>([]);
  // Shallow for the same reason: read through a deep one, a long transcript's state took sixteen times as long, each tick.
  const lines = shallowRef<string[]>([]);
  const remainder = ref('');
  const offset = ref(0);
  /**
   * The byte the held history begins at, and whether there is anything before it.
   *
   * The first read of a long transcript takes only its last megabyte - the whole of one does not
   * arrive through a single exec - which used to be the end of it: everything earlier was simply
   * unreachable, so a conversation that had run all day opened on its last hour and that was all
   * there was. `loadEarlier` reads the page before this, and `historyStart` walks back to 0.
   */
  const historyStart = ref(0);
  const loadingEarlier = ref(false);
  /** The file seekModel last went looking in, so it goes once per transcript. */
  let seekingModelIn = '';
  /** Goes up when a page was joined onto the front, for a host that keeps its place while it is. */
  const prepended = ref(0);
  /** Nothing earlier to ask for: the view holds the transcript from its first byte. */
  const atStart = computed(() => historyStart.value <= 0);
  const file = ref('');
  const entries = shallowRef<any[]>([]);
  const hook = ref<any>(null);
  const alive = ref(false);
  const attached = ref(false);
  const paneText = ref('');
  /** agy's own status, as its read carries it (agy-state.mjs reads it); null for claude. */
  const agyStatus = ref<any>(null);
  /**
   * The plan file claude wrote for this session (`<home>/.claude/plans/<name>-of-<session>.md`), for
   * a plan read off the screen: 2.1.332 often has no ExitPlanMode call in the transcript while the
   * plan waits, and the screen holds only its last lines ("↑ 41 more lines"). `tail` is the screen's
   * plan it was read for: a revised plan rewrites the same file, so a new tail reads it again.
   */
  const planFile = ref<{ session: string; tail: string; text: string }>({ session: '', tail: '', text: '' });
  /**
   * What the conversation is doing, decided from claude's own record rather than from the look
   * of its terminal: see chat-state.mjs, which is also what the verifier runs. `pane` below is
   * derived from it for whoever is drawing.
   */
  const state = ref<any>({
    phase: 'absent', status: '', queue: [], question: null, login: null, model: '', effort: '', cost: null,
  });
  const pane = ref<{ busy: boolean; idle: boolean; gone: boolean; dialog: ConversationDialog | null; picker: ConversationDialog | null; status: string }>({
    busy: false, idle: false, dialog: null, picker: null, gone: false, status: '',
  });
  /**
   * The permissions and plans this page put up, by their call, and what was chosen (QH3). A permission leaves nothing
   * in the transcript of its own, so this is its record, for as long as the page is open: no store of its own.
   */
  // Written one call at a time: a turn reads its own calls' alone, so an answer draws its turn and no other.
  const asks = ref<Record<string, AskMemo>>({});

  /** The call a permission or plan card is about: its adapter's, its hook's, or for a plan without one, what it says. */
  function askCall(dialog: ConversationDialog | null): string {
    if (!dialog || (dialog.type !== 'permission' && dialog.type !== 'plan')) {
      return '';
    }
    // A plan's own id is its call's when the hook named it (hookQuestion's `asked:` is a stand-in for one).
    const planId = dialog.type === 'plan' && dialog.id && !dialog.id.startsWith('asked:') ? dialog.id : '';
    const id = dialog.callId || dialog.detail?.id || planId;

    return id || (dialog.type === 'plan' ? planKey(dialog.prompt) : '');
  }

  watch(() => askCall(pane.value.dialog), (call) => {
    const d = pane.value.dialog;

    if (call && d?.type === 'permission' && !asks.value[call]) {
      asks.value[call] = {
        asked: true, agent: d.detail?.agent || '', description: d.detail?.description || d.detail?.title || d.prompt || '', command: d.detail?.command || '',
      };
    }
  });

  /*
   * Where the person is in a structured claude question's several questions, by its request (chat-ask-steps.mjs), and
   * the request's card as the adapter gave it, under the step drawn from it.
   */
  const steps = ref<any>(freshSteps());
  let stepBase: ConversationDialog | null = null;

  /** A pane from the adapter's state, its question card drawn on the step the person is on. */
  function withSteps<T extends { dialog: ConversationDialog | null }>(p: T): T {
    const d = p.dialog;

    if (!d || !stepQuestions(d).length) {
      stepBase = null;

      return p;
    }
    if (steps.value.id !== (d.requestId || '')) {
      steps.value = freshSteps(d.requestId || '');
    }
    stepBase = d;

    return { ...p, dialog: stepDialog(d, steps.value) as ConversationDialog };
  }

  /**
   * A choice on a stepped card: the next step drawn here, or once nothing is left to ask, every answer sent in one
   * respond_input, by its question's text. 'stepped' when nothing went.
   */
  async function stepAnswer(chosen: DialogOption | { key: string; action?: string; text?: string }): Promise<'sent' | 'failed' | 'busy' | 'stepped'> {
    const base = stepBase;

    if (!base) {
      return 'failed';
    }
    const out = stepChoose(base, steps.value, chosen);

    if (out.error) {
      error.value = out.error;

      return 'failed';
    }
    if (!out.send) {
      steps.value = out.steps;
      pane.value = { ...pane.value, dialog: stepDialog(base, out.steps) as ConversationDialog };
      error.value = '';

      return 'stepped';
    }
    const first = Object.values(out.send)[0] || '';

    return adapterChoose(base, { key: 'submit', label: first } as DialogOption, out.send);
  }

  /** What was chosen on a permission or plan card, remembered by its call for the record. */
  function noteAnswer(dialog: ConversationDialog | null, chosen: DialogOption): void {
    const call = askCall(dialog);

    if (!call || !dialog) {
      return;
    }
    const decision = decisionOf(chosen);
    const last = messages.value[messages.value.length - 1];

    asks.value[call] = {
      ...(asks.value[call] || {}),
      asked:   true,
      decision,
      label:   chosen.label || '',
      words:   decision === 'deny' ? String(chosen.text || '').trim() : '',
      turnKey: asks.value[call]?.turnKey || last?.key || '',
    };
  }
  /**
   * When the view was last known to be current, as ISO: a read landing, or the tick of a push that
   * is live. One that stops moving is a view that stopped being true.
   */
  const polledAt = ref('');
  /**
   * Two counters a host watches instead of being told where to scroll.
   *
   * `grew` goes up whenever a poll landed new transcript; `restarted` goes up when the thing
   * being read changed outright - a first load, a different conversation, a subagent tab. A log
   * stays at the bottom only while the person is already there, and jumps to it unconditionally
   * on a restart, and those are two different events rather than one boolean. Counters rather
   * than events because this has no emitter: a host watches a number.
   */
  const grew = ref(0);
  const restarted = ref(0);
  const error = ref('');
  /**
   * What the chat says about its reads failing, or '' (chat-quiet.mjs): a failed read is retried quietly, and only
   * reads failing for CHAT_QUIET_AFTER_MS with none getting through say anything, in one quiet line that the next
   * good read takes away. `error` is for what a press of the person's did not do.
   */
  const stale = ref('');
  /**
   * Why a press of Send again sent nothing (resendPlan): not an error, and kept past the reads that clear `error`,
   * since the read that follows the check is usually the one that draws the message as recorded. Gone after
   * NOTICE_MS, or at the next send.
   */
  const notice = ref('');
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The run of failed reads this line is about; reset by any read that lands. */
  let trouble = chatTroubleNone();
  /** What is drawn is this browser's kept copy (chat-cache.mjs), and no read has joined it yet. */
  const fromCache = ref(false);
  const polling = ref(false);
  /** The time the view's derivations were last made at: what "still writing" is asked against. */
  const clock = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;

  // Which conversation is shown: the main one, or one of the subagents it launched (by agent
  // id), whose transcript is followed the same way with an offset of its own.
  const view = ref('main');
  const sub = shallowRef<{ offset: number; lines: string[]; remainder: string; messages: ChatMessage[] }>({
    offset: 0, lines: [], remainder: '', messages: [],
  });
  // The subagents' last words and when they last wrote, read on every poll.
  const tails = ref<Record<string, { at: number; last: string; name: string; raw?: string }>>({});
  /** The subagents as rows, as agents-api sends them with a read (subagents.mjs); null from one that does not. */
  const sentSubagents = ref<{ rows: any[]; turnAt: string } | null>(null);

  /* ── What is on its way ───────────────────────────────────────────────────────────────────── */

  /**
   * What is being typed, kept by conversation in this browser (page-memory.mjs) so a refresh, a phone
   * reloading the tab, or the view being drawn again for new data does not take it: read back here, and
   * written as it is typed (see the draft's watch under Lifecycle).
   */
  takeOver(paneId.value);
  const draft = ref(readDraft(paneId.value));
  /**
   * The pictures in the draft, by the one character each is in it (draft-images.mjs): the path it
   * is sent as, and a preview of the pasted file for the box to draw. Kept until the draft is sent,
   * rather than dropped when a character goes, so an undo that brings one back brings its picture.
   */
  const draftImages = ref<Record<string, { path: string; url: string }>>({});
  /** Where the cursor is in the box, so the command menu can follow it. */
  const caret = ref(0);
  const sending = ref(false);
  const code = ref('');
  const pasting = ref('');
  /**
   * What has been sent from a box and is not in the transcript yet.
   *
   * Everything in the log comes from the transcript claude writes, and claude writes a user turn
   * when it *starts* on it. So a message sent while it is working goes into its input queue and
   * is written minutes later, or not until the current turn ends - and until then a view had
   * cleared the box and shown nothing anywhere, which reads as the message having been dropped.
   * These are held here and drawn at the end of the log, marked as queued, until the transcript
   * catches up with them (see prunePending).
   */
  const pending = ref<any[]>(readPending(paneId.value));
  /** Whether it waits in line for room, and what is typed meanwhile. While it does nothing is read, and nothing opened. */
  const chatLine = useChatLine({
    id:      paneId,
    row:     computed(() => (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value) || null),
    own:     computed(() => inAgentPod.value && !typedBy.value),
    pending,
    start:   (id, ask) => startInLine(id, { ...ask, cli: cli.value === 'agy' ? 'agy' : '', room: 'wait' }),
    queued:  (id) => readConversationPlace(id, 'queued').then((read) => read.text),
    send:    (copy) => sendLined(copy),
    refused: (e) => e?.message || String(e),
  });
  /** Its workspace, started for a message to it when it is paused. */
  const workspaceWake = useWorkspaceWake(paneId);
  /** Full texts of messages sent in this conversation, so truncated terminal queue lines (`▸ ...`) expand back to the full prompt. */
  const sentTexts = ref<string[]>(pending.value.map((p: any) => String(p?.text || '')).filter(Boolean));
  /**
   * Images being written into the pod, whose paths are already in the box.
   *
   * Pasting puts the path in immediately and uploads behind it, so this is the only thing that
   * still has to be waited for - and only at Send, and only if it has not finished by then.
   * Typing the rest of the message usually outlasts the upload.
   */
  const uploads = ref<Promise<void>[]>([]);
  /** What the terminal printed for a command the transcript does not record (see TERMINAL_ONLY). */
  const echoes = ref<any[]>([]);
  /** The terminal's panel for /usage, /status and the like, for a host to show until it is closed. */
  const panel = ref<{ title: string; text: string } | null>(null);
  /** What was chosen here in the question dialog still open: see DialogPicks. */
  const picks = ref<DialogPicks>({});
  /**
   * The interactive command last put into the pane, while its picker is still up.
   *
   * Set when one is sent and cleared the moment the conversation moves on - see `clearManager`.
   * It exists so `takenOver` is something known rather than something inferred.
   */
  const manager = ref('');

  /* ── What it can be set to ────────────────────────────────────────────────────────────────── */

  /** Read from claude rather than listed in a file: claude updates itself inside that pod. */
  const options = ref<ChatOptions>(noOptions());
  /** What the menu just sent, held apart from `options` and `state` until the transcript answers. */
  const picked = ref<any>({ model: null, effort: null });
  /*
   * agy's side of the same picker (agy-model.mjs): its models, as `agy models` lists them; its footer, as the
   * last screen read after a change saw it until the chat's own screen moves; what was sent and not yet drawn.
   */
  const agyFamilies = ref<any[]>([]);
  const agyRead = ref<any>(null);
  const agyPicked = ref<Record<string, string>>({});
  const agyNow = computed(() => {
    if (adapterMode.value !== 'tmux' && (state.value.model || state.value.effort || state.value.mode)) {
      return { model: state.value.model || '', effort: state.value.effort || '', mode: state.value.mode || '' };
    }

    return agyRead.value || agyFooter(paneText.value);
  });
  /*
   * What the pane was started with: dev-api's record of it, or what this tab was answered when it made it
   * (conversationLaunch). Only for the CLI the pane runs: a launch of the other one says nothing about it.
   */
  const launch = computed<any>(() => {
    const made = conversationLaunch(paneId.value, (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value));

    return made && (!made.cli || made.cli === cli.value) ? made : null;
  });
  /**
   * The model and effort to draw, the one answer for every surface: claude's transcript and settings, agy's
   * footer, and before either has said anything, what the conversation was started with.
   */
  const modelInfo = computed<any>(() => (cli.value === 'agy'
    ? agyModelInfo({
      footer: agyNow.value, picked: agyPicked.value, families: agyFamilies.value, launch: launch.value,
    })
    : describeModel({
      state: state.value, options: options.value, picked: picked.value, launch: launch.value,
    })));
  /** What the model menu lists: claude's from its help, agy's families; and the efforts the model on screen takes. */
  const modelChoices = computed<string[]>(() => (cli.value === 'agy' ? agyFamilies.value.map((f) => f.name) : options.value.models));
  const effortChoices = computed<string[]>(() => (cli.value === 'agy' ? modelInfo.value.efforts || [] : options.value.efforts));
  const mcp = ref<{ read: boolean; loading: boolean; servers: McpServer[]; error: string }>({
    read: false, loading: false, servers: [], error: '',
  });
  /** Whether claude thinks before answering: the alwaysThinkingEnabled setting in the pane's home. */
  const thinking = ref<boolean | null>(null);
  const optionBusy = ref('');
  /** The commands that are files in this pod. */
  const custom = ref<ChatCommand[]>([]);
  /** Where the files a message names live. Looked up once, then kept. */
  const media = ref<PodTarget | null>(null);
  /** Thumbnails fetched from the pod: path -> data URL, or 'missing'/'large'. */
  const thumbs = ref<Record<string, string>>({});

  /* ── Derived ──────────────────────────────────────────────────────────────────────────────── */

  /**
   * The subagents this conversation launched, for the tabs.
   *
   * Two CLIs say it in two places. claude names one in the `Agent` call that started it and
   * answers with its id, so the transcript holds the whole list - `agentsFrom`. agy writes a
   * file per subagent instead (`<brain>/<session>/.system_generated/subagents/<id>.json`,
   * carrying `subagentDescriptor.role`), and its transcript says nothing about them at all; the
   * frame lists that directory and sends each one's name beside its mtime, so here they come
   * off the tails. Which is also why an agy subagent appears a poll later than a claude one -
   * it appears when the directory does.
   */
  const agents = computed<ChatAgent[]>(() => {
    if (cli.value !== 'agy') {
      // And the ones the read found on disk whose launch is before the part of the transcript held,
      // named by their own `.meta.json` (chat-read.mjs).
      const found = agentsFrom(messages.value);
      const known = new Set(found.map((a) => a.id));

      return [...found, ...Object.entries(tails.value).filter(([id]) => !known.has(id)).map(([id, t]) => ({ id, description: t.name || id.slice(0, 8) }))];
    }

    return Object.entries(tails.value).map(([id, t]) => ({ id, description: t.name || id.slice(0, 8) }));
  });

  /** The main transcript's launches, notifications and stops, as the view holds it: for rows made here. */
  const ledger = computed(() => {
    const held = newLedger();

    for (const e of entries.value) {
      ledgerLine(held, e);
    }

    return held;
  });

  /** Subagent ids a hook names as asking: the permission prompt or question a subagent put up. */
  const asking = computed<Record<string, boolean>>(() => {
    const h = hook.value;
    const id = h?.permission?.agentId || h?.agentId || '';

    return id && (h.event === 'PermissionRequest' || h.event === 'Elicitation' || h.notification === 'worker_permission_prompt' || h.notification === 'permission_prompt') ? { [id]: true } : {};
  });

  /**
   * Everything running beside the conversation, as rows (subagents.mjs): its subagents, background
   * shells and Monitors, each with its state, what it is doing, how long it has run and what it cost.
   *
   * agents-api's rows when its read carries them: it follows every subagent's file and the main
   * transcript from offsets it keeps. Otherwise the same rules over what the view has - the main
   * transcript it holds and each subagent's last line - which know less (no names from `.meta.json`,
   * no nesting) and say the same states. agy's are always made here, from its files' roles, its
   * title status and its notes.
   */
  const subagents = computed<any[]>(() => {
    const now = clock.value;

    if (cli.value === 'agy') {
      const list = Object.entries(tails.value).map(([id, t]) => ({ id, name: t.name, at: t.at, last: t.last }));
      const notes = messages.value.filter((m) => m.role === 'note').map((m) => ({ text: m.text, detail: m.detail, at: m.at }));
      const rows = subagentRows({ cli: 'agy', subs: agySubs(list, state.value.agySubagents || [], notes, agyLaunches.value.at), ledger: ledger.value }, now);
      const sent = new Map((sentSubagents.value?.rows || []).map((r) => [r.id, r]));

      // agents-api's rows say what only a subagent's own transcript can: when it started, what it is
      // doing, what it has cost. Whether it is still going is agy's own status and notes, read here.
      return sent.size ? rows.map((r: any) => {
        const s = sent.get(r.id);

        return s ? {
          ...r,
          startedAt:    s.startedAt || r.startedAt,
          runFrom:      s.runFrom || r.runFrom,
          tokens:       s.tokens,
          usd:          s.usd,
          usdEstimated: s.usdEstimated,
          toolUses:     s.toolUses,
          activity:     isLive(r) ? s.activity || r.activity : r.activity,
          endedAt:      r.endedAt || (isLive(r) ? '' : s.lastAt),
        } : r;
      }) : rows;
    }
    if (sentSubagents.value) {
      return sentSubagents.value.rows.map((r) => (asking.value[r.id] && isLive(r) ? { ...r, state: 'waiting' } : r));
    }
    const ids = new Set([
      ...Object.values(ledger.value.launches).filter((l: any) => l.kind === 'agent' && l.id).map((l: any) => l.id),
      ...Object.keys(tails.value),
    ]);
    const subs = [...ids].map((id) => {
      const t = tails.value[id];
      const fold: any = newFold();

      if (t?.raw) {
        foldLine(fold, t.raw);
      }
      const wrote = t?.at ? new Date(t.at * 1000).toISOString() : '';

      fold.lastAt = wrote > fold.lastAt ? wrote : fold.lastAt;
      // A line cut short has lost its timestamp: what it is doing has gone on since the file was last written.
      if (fold.activity && !fold.activity.since) {
        fold.activity.since = wrote;
      }

      return {
        id, meta: { description: t?.name || '' }, fold, exists: !!t, tailOnly: true,
      };
    });

    return subagentRows({
      cli: 'claude', subs, ledger: ledger.value, waits: asking.value,
    }, now);
  });

  /**
   * agy's subagents by when their parent started them: the invoke_subagent call's step, by the id its
   * result names and by its role. `call` is the call's id by the same keys, for a note to point at.
   */
  const agyLaunches = computed(() => {
    const at: Record<string, string> = {};
    const call: Record<string, string> = {};

    if (cli.value === 'agy') {
      for (const m of messages.value) {
        for (const t of m.tools || []) {
          if (t.name !== 'invoke_subagent') {
            continue;
          }
          const id = /"conversationId":\s*"([^"]+)"/.exec(String(t.result || ''))?.[1];
          const role = String((t.input as any)?.Role || '');

          for (const k of [id, role].filter(Boolean) as string[]) {
            at[k] = at[k] || m.at || '';
            call[k] = t.id;
          }
        }
      }
    }

    return { at, call };
  });

  /** When the person's current turn began, for the panel's Earlier group: agy's, its last prompt. */
  const turnAt = computed(() => {
    if (cli.value === 'agy') {
      return [...messages.value].reverse().find((m) => m.role === 'user')?.at || '';
    }

    return sentSubagents.value?.turnAt || ledger.value.turnAt || '';
  });

  /**
   * The subagents in the older shape - id, description, working, last line, when - for what still
   * reads it, the ones still going first. Made from the rows above, so both say the same.
   */
  const agentRows = computed<ChatAgentRow[]>(() => subagents.value.filter((r) => r.kind === 'agent').map((r) => ({
    id: r.id, description: r.name, working: isLive(r), last: r.activity?.label || r.result?.summary || r.error || '', when: r.lastAt ? when(r.lastAt) : '',
  })).sort((x, y) => Number(y.working) - Number(x.working)));

  const workingAgents = computed(() => agentRows.value.filter((a) => a.working).length);

  /** The newest message, when the machine has not taken it yet: drawn queued, not sent (C8, chat-state.mjs). */
  const heldOnMachine = computed(() => machineHeldTurn(messages.value, state.value.machineHeld));

  const shown = computed<any[]>(() => {
    if (view.value !== 'main') {
      return sub.value.messages;
    }

    /*
     * Only on the main conversation: a message typed here goes to claude, never to one of the
     * subagents whose transcript the tabs show.
     *
     * What is drawn is what the PERSON is waiting on claude to read. The CLI queues its own
     * lines the same way - a background task finishing, a system reminder, a slash command -
     * and those used to be drawn here too, as a note apiece. On a review with a dozen
     * background agents reporting in that was the whole bottom of the log: a stack of
     * "Background task completed: Monitor event…" cards pinned under the newest turn, which is
     * the one thing a person opens this to read.
     *
     * They are not lost by being left out. Each one appears in the history where claude reads
     * it, once, as the note it is - the path above this does that. And the fold these come from
     * leaves phantoms behind (see foldQueue), so some of those cards were waiting on nothing at
     * all and would never have gone away.
     */
    const fullCandidates = [
      ...pending.value.map((p: any) => String(p?.text || '')),
      ...sentTexts.value,
    ].filter(Boolean);
    const usedCandidates = new Set<number>();
    const queued = (state.value.queue || []).map((raw: string, i: number) => {
      let text = unwrapPasted(raw);

      if (/(?:\.{3}|…)\s*$/.test(text) && !isCliText(text) && noteFrom(text) === null) {
        const rawKey = promptKey(text);
        const rawPrefix = text.replace(/(?:\.{3}|…)\s*$/, '').replace(/\s+/g, ' ').trim();
        const hit = fullCandidates.findIndex((cand, idx) => {
          if (usedCandidates.has(idx)) {
            return false;
          }
          const candFlat = cand.replace(/\s+/g, ' ').trim();

          return (rawPrefix.length >= 16 && candFlat.startsWith(rawPrefix)) || matchesPromptKey(rawKey, promptKey(cand));
        });

        if (hit >= 0) {
          usedCandidates.add(hit);
          text = fullCandidates[hit];
        }
      }

      // Only what the person typed. Another agent's message is queued like anything typed
      // (`<agent-message from="…">`) and was drawn as "You · in Claude's queue" (2026-11-26).
      return isCliText(text) || noteFrom(text) !== null ? null : {
        key: `queue-${ i }-${ text.slice(0, 24) }`, role: 'user', text, tools: [], thinking: '', images: [], at: '', queued: true, inQueue: true,
      };
    }).filter((m: any) => m?.text);

    const queuedKeys = queued.map((q: any) => promptKey(q.text)).filter(Boolean);
    const remainingPending = pending.value.filter((p: any) => {
      const pk = promptKey(p?.text || '');

      return !hiddenByTurn(p) && (!pk || !queuedKeys.some((qk: string) => matchesPromptKey(qk, pk)));
    });

    const extra = [...echoes.value, ...queued, ...remainingPending];
    const held = heldOnMachine.value;
    const said = held ? messages.value.map((m) => (m.key === held ? { ...m, structured: true, queued: true, machineHeld: true } : m)) : messages.value;

    return extra.length ? [...said, ...extra] : said;
  });

  /**
   * An agy subagent's "Report from <role>" (or "<role> went idle" with its words): one line that points
   * at where it was started, whose row holds the report, rather than the report said a second time.
   */
  function agyReportNote(m: ChatMessage): Partial<ChatMessage> {
    const role = cli.value === 'agy' && m.role === 'note' ? (/^Report from (.+)$/.exec(m.text) || /^(?:Subagent )?(.+?) went idle$/.exec(m.text))?.[1] : '';
    const launch = role ? agyLaunches.value.call[role] : '';

    return launch ? {
      text: `${ role } reported`, tone: 'quiet', detail: undefined, launch,
    } : {};
  }

  /** The calls drawn in this transcript, so a remembered permission with none of its own is drawn where it was answered. */
  const drawnCalls = computed(() => new Set(shown.value.flatMap((m) => (m.tools || []).map((t: ChatToolCall) => t.id))));

  /**
   * The turn whose call the open card is: a question's or a plan's, which is hidden while it asks. The card is drawn in
   * that turn, where its record goes once answered, so the turn is not an empty bubble over the card and the answer
   * does not jump into it. Only the newest of claude's turns: a call an older turn left unanswered is not this card's.
   * And only a turn with no words: they are drawn under its tool rows, and the card is the last of the chat.
   */
  const askingTurn = computed(() => {
    const dialog = pane.value.dialog;
    const tool = dialog?.type === 'question' ? 'AskUserQuestion' : (dialog?.type === 'plan' ? 'ExitPlanMode' : '');
    // The card's own call, by its id when the card has one (a socket's card does; the terminal's does not).
    const mine = (t: ChatToolCall) => t?.name === tool && t.result === undefined && (!dialog?.callId || t.id === dialog.callId);
    const last = shown.value.filter((m) => m.role === 'assistant').at(-1);

    return tool && last && !String(last.text || '').trim() && (last.tools || []).some(mine) ? last.key : '';
  });

  /** The agent's last turn: one before it has ended whatever its adapter says, as the agent speaks again only once a turn's calls are done. */
  const lastSaid = computed(() => shown.value.map((m) => m.role).lastIndexOf('assistant'));

  /** The remembered permissions with no call in this transcript, by the turn each is drawn under: its own, else the last. */
  const looseCalls = computed(() => {
    const under: Record<string, string[]> = {};
    const calls = Object.entries(asks.value).filter(([call]) => !call.startsWith('plan:') && !drawnCalls.value.has(call));

    for (const [call, memo] of calls) {
      const key = shown.value.some((m) => m.key === memo.turnKey) ? memo.turnKey : shown.value.at(-1)?.key;

      (under[key || ''] ||= []).push(call);
    }

    return under;
  });

  /**
   * Each turn worked out once, and again only when something it reads changes: a computed of its own, kept by its message.
   * One list worked every turn out for each word that streamed in, 400 ms of a desktop's page at 200 turns and 4,000 calls
   * (2026-12-27). What a turn takes from its place in the list is `place`, so another turn's news is not its own.
   */
  const drawnTurns = new WeakMap<object, { place: string; turn: { value: ConversationTurn } }>();
  /** Every turn as something to draw. The one place a message becomes HTML. */
  const turns = computed<ConversationTurn[]>(() => shown.value.map((m, at) => {
    const asking = !!askingTurn.value && m.key === askingTurn.value;
    const past = at < lastSaid.value;
    const loose = looseCalls.value[m.key] || [];
    const place = JSON.stringify([asking, past, loose]);
    let kept = drawnTurns.get(m);

    if (kept?.place !== place) {
      kept = { place, turn: computed(() => drawnTurn(m, { asking, past, loose })) };
      drawnTurns.set(m, kept);
    }

    return kept!.turn.value;
  }));

  function drawnTurn(m: any, { asking, past, loose }: { asking: boolean; past: boolean; loose: string[] }): ConversationTurn {
    return inOrder({
      ...m,
      ...agyReportNote(m),
      ...(asking ? { asking: true } : {}),
      html:     m.role === 'user' ? renderPlain(m.text, m.parts) : '',
      queued:   !!m.queued,
      inQueue:  !!m.inQueue,
      failed:   !!m.failed,
      waking:   waitsOnWake(m),
      ...(m.lined && !m.failed && chatLine.line.value ? { inLine: true } : {}),
      unconfirmed: !!(m as any).unconfirmed && !m.failed,
      // Through the canonical layer on the way to the view: a tool call arrives here in whatever
      // vocabulary its CLI writes, and leaves with the badge and the one-line summary the view
      // draws, keyed on what the call DID. See chat-format.mjs - this is the one place a message
      // becomes something drawable, so it is the one place that has to do it.
      // A question or a plan answered is its record, in place of its row; still waiting, it is the card at the end.
      toolRows: m.tools.filter((t: ChatToolCall) => !recordOf(t) && !(ASKING_TOOLS.has(t.name) && t.result === undefined && pane.value.dialog)).map((t: ChatToolCall) => {
        const call = canonicalTool(t);
        // The images a tool read in agy's transcript are named (`media`), not carried: drawn once read.
        const read = (Array.isArray((t as any).media) ? (t as any).media : []).map((one: any) => thumbs.value[one?.path]).filter((d: string) => d && d.startsWith('data:'));

        // A backgrounded command's output file (agy's `outputFile`), as a path the log opens like any other.
        const output = typeof (t as any).outputFile === 'string' && (t as any).outputFile ? ` · output ${ escapeText((t as any).outputFile) }` : '';
        const decided = permissionMark(t, asks.value[t.id] || null, agentWord());

        // Turned down, or stopped while it asked, is the person's doing: muted, never in the error tone of a call that failed.
        const quiet = decided && (decided.word === 'Denied' || !decided.word) ? { resultIsError: false } : {};
        const end = m.ended || (past ? 'completed' : '');
        const ended = callEnded(t.result, decided, end);

        return {
          ...call, ...(read.length && !call.images?.length ? { images: read } : {}), summaryHtml: linkPaths(`${ escapeText(call.summary) }${ output }`), ...(decided ? { decided, ...quiet } : {}), ...(ended ? { ended } : {}), ...(end && !ended && t.result === undefined ? { over: true } : {}),
        };
      }),
      records: [
        ...m.tools.map((t: ChatToolCall) => recordOf(t)).filter(Boolean),
        ...loose.map((call) => looseRecord(asks.value[call], call)).filter(Boolean),
      ] as AskRecord[],
    } as ConversationTurn);
  }

  /**
   * The turn with its words among its steps, where they came. A turn that spoke only after its steps is drawn as it
   * always was: its rows in one block, its records after them, its text at the end.
   */
  function inOrder(turn: ConversationTurn): ConversationTurn {
    if (turn.role === 'user') {
      return turn;
    }
    const draw = (text: string) => linkPaths(renderMarkdown(text));
    const { blocks, tail } = turnBlocks(turn.text, turn.tools);
    const mixed = blocks.some((block: any) => block.text);
    const rows = new Map(turn.toolRows.map((row) => [row.id, row]));
    const placed = new Set<AskRecord>();
    const out = (mixed ? blocks : [{ key: 0, text: '', items: turn.tools }]).map((block: any): ConversationBlock => {
      const records = mixed ? block.items.map((call: ChatToolCall) => recordOf(call)).filter(Boolean) as AskRecord[] : [];

      records.forEach((record) => placed.add(record));

      return {
        // The first block's fold keeps the turn's own key: what was opened before the turn spoke again stays open.
        key: block.key ? `${ turn.key }:${ block.key }` : turn.key,
        text: block.text,
        html: block.text ? draw(block.text) : '',
        rows: block.items.map((call: ChatToolCall) => rows.get(call.id)).filter(Boolean),
        records,
      };
    }).filter((block: ConversationBlock) => block.text || block.rows.length || block.records.length);
    const said = mixed ? tail : turn.text;
    const keys = new Set([...placed].map((record) => record.key));

    return {
      ...turn, blocks: out, said, html: draw(said), records: (turn.records || []).filter((record) => !keys.has(record.key)),
    };
  }

  /** The record a question or plan call has once answered, with what this page chose for it when it did. */
  function recordOf(t: ChatToolCall): AskRecord | null {
    if (!ASKING_TOOLS.has(t?.name)) {
      return null;
    }
    const memo = asks.value[t.id] || (t.name === 'ExitPlanMode' ? asks.value[planKey((t.input as any)?.plan)] : undefined);

    return askRecord(t, agentWord(), memo || null) as AskRecord | null;
  }

  /** Every command that could be typed here: claude's own, then this pod's own. */
  const commands = computed<ChatCommand[]>(() => [...builtinCommandsFor(cli.value), ...custom.value]);

  /**
   * The command being typed at the cursor, wherever the cursor is.
   *
   * The menu used to open only for a slash in the first column, which is where claude's own
   * commands have to be - but half of what people type a skill's name into is a sentence ("when
   * CI is green run /my-pr-create"), and having to remember the name exactly because the menu
   * will not help you anywhere but the front is the wrong way round. So the menu follows the
   * cursor: a slash that starts a word, with the word still being typed.
   */
  const slashSpot = computed<{ name: string; start: number; end: number } | null>(() => {
    const at = Math.min(caret.value ?? draft.value.length, draft.value.length);
    const before = draft.value.slice(0, at);
    const match = /(^|[\s([{"'`])\/([a-zA-Z0-9_:-]*)$/.exec(before);

    if (!match) {
      return null;
    }
    const name = `/${ match[2] }`;

    return { name, start: at - name.length, end: at };
  });

  const slashMatches = computed<ChatCommand[]>(() => {
    if (!slashSpot.value) {
      return [];
    }
    const typed = slashSpot.value.name.toLowerCase();

    return commands.value.filter((c) => c.name.toLowerCase().startsWith(typed));
  });

  /**
   * The draft with its command names marked and its pictures drawn, for a layer over the box.
   *
   * Only names this pod actually has are marked: a path with a slash in it, or a name claude has
   * never heard of, is left as plain text rather than promised something it cannot do. The
   * pictures go in after the names, so nothing a name is matched against is markup.
   */
  const draftMarked = computed(() => {
    const known = new Map(commands.value.map((c) => [c.name.toLowerCase(), c]));
    const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    return `${ markImages(escape(draft.value).replace(/(^|[\s([{"'`])(\/[a-zA-Z0-9_:-]+)/g, (all, lead, name) => {
      const found = known.get(name.toLowerCase());

      return found ? `${ lead }<mark class="mc-chat__cmd" data-name="${ name }">${ name }</mark>` : all;
    }), draftImages.value) }\n`;
  });

  /** Structured (a socket to agents-api's adapter) rather than tmux: what every road below asks before it goes. */
  const structured = computed(() => isStructuredConversation());
  /**
   * A structured chat takes a message whatever its socket is doing: one sent while it connects or reconnects is held
   * here and goes once it can (drainHeld). A tmux one still waits for its reconnect, which is where its send goes.
   */
  const canSend = computed(() => !!draft.value.trim() && !sending.value && (!reconnecting.value || structured.value));
  /** The messages held on this page for the socket, which the note counts (NT-1). */
  const heldCount = computed(() => pending.value.filter((p: any) => p?.structured && p.held && !p.failed).length);
  /** A send waiting to learn which road it takes (C6): connecting too, as it waits on the same socket. */
  const roadWait = ref(false);
  /** A Chat/Terminal switch waiting for the socket (plan 8.7): connecting too, as the commands' wait is busy at once. */
  const handingOff = ref(false);
  /** Connecting (M3): no state heard since this chat began, said a second in, or at once when a message is held. */
  const connecting = computed(() => (structured.value && !stateHeard.value && (connectDue.value || heldCount.value > 0)) || roadWait.value || handingOff.value);
  /**
   * A structured message that has left for an agent not up yet: the conversation rests or wakes (BD-1w, NT-3). Read off
   * the state on every draw, never kept on the message: the page sends 30-50 ms after a warm and the waking frame comes
   * 70-130 ms after it, so a mark made as the message left missed it in 5 of 7 runs (D22), and either order says the same.
   */
  function waitsOnWake(p: any): boolean {
    return !!p?.structured && !!p.queued && !p.held && !p.lined && !p.failed && !p.inQueue && !!(state.value?.resting || state.value?.waking);
  }
  /** Sent while the agent wakes, waiting on its start (BD-1w): counted in the note until it is ready (NT-3). */
  const wakingCount = computed(() => pending.value.filter(waitsOnWake).length);
  /** The held messages, said while the socket is not there (NT-1): one sentence for both skins. */
  const heldNote = computed(() => {
    if (heldCount.value && (connecting.value || reconnecting.value)) {
      return heldCount.value === 1 ? '1 message will send once connected.' : `${ heldCount.value } messages will send once connected.`;
    }
    if (!wakingCount.value) {
      return '';
    }
    const agent = typeof agentWord === 'function' ? agentWord() : 'the agent';

    return wakingCount.value === 1 ? `1 message will send once ${ agent } is ready.` : `${ wakingCount.value } messages will send once ${ agent } is ready.`;
  });
  /** True only when the last send was refused by a dialog/question guard, enabling "Send anyway". */
  const canForceSend = ref(false);
  /** True while a forced send is in flight so the recovery button keeps its busy state. */
  const forcing = ref(false);
  /** The draft looks like a token and was held (S-8); `secretAllowed` is Send anyway's one pass. */
  const secretWarning = ref(false);
  let secretAllowed = false;

  /** Send anyway: the one message the warning held goes as it is. */
  function sendAnyway(): Promise<void> {
    secretAllowed = true;

    return send();
  }

  /** Bypass dialog-refusal guards and deliver the current draft directly to the agent. */
  let forceNextSend = false;
  /** Enter with words in the box while the last send was still leaving: those words go once it has (D22). */
  let sendAfter = false;
  /**
   * When an Enter found the box empty. A keyboard's commit can reach the box after the key that ends it, on a page
   * busy drawing (D22 at 390: the key's default was stopped, so it was heard, and the words landed after it).
   */
  let enterOnEmpty = 0;
  /** How soon after that Enter the words it was pressed for can still land: far under any second keystroke. */
  const ENTER_LANDS_MS = 250;

  function forceSend(): Promise<void> {
    forceNextSend = true;

    return send();
  }

  /** Clear it: the draft goes, and the warning with it. */
  function clearSecretDraft(): void {
    draft.value = '';
    secretWarning.value = false;
  }

  const working = computed(() => pane.value.busy);

  /** Working only on a message the machine has not taken: the status row says it waits for the machine, not that it works. */
  const machineWaiting = computed(() => working.value && !!heldOnMachine.value);

  /**
   * The pane is showing a full-screen picker no chat can draw.
   *
   * Known positively, from what was sent, and NOT inferred from the pane's shape. The first
   * version of this asked "not busy, not idle, no dialog, not gone" - which sounds like a
   * description of a takeover and is really a description of everything readPane does not
   * classify. A finished turn whose last line is claude's own status - `Cooked for 10m 11s ·
   * done` - is none of them: not busy, because it says done, and not idle, because the prompt
   * row is not empty. So the warning fired on ordinary completed work, repeatedly, and told the
   * person their conversation was broken when it was not.
   *
   * Never for a structured chat, which has no terminal for a picker to take: what would open one is not offered there.
   */
  const takenOver = computed(() => !structured.value && attached.value && !pane.value.gone && (!!pane.value.picker || (!!manager.value && !pane.value.dialog)));

  /** The last few lines of it, so what has taken the pane over is at least legible: the picker's own words when it was recognised. */
  const paneTail = computed(() => pane.value.picker?.prompt || paneText.value.split('\n').filter((l) => l.trim()).slice(-6).join('\n'));

  /**
   * Claude Code says it is not signed in, in its footer or as the last thing the conversation said (C8): the chat
   * says so in those words, with Sign in, rather than whatever a send then failed with. `?signin-preview=chat` draws it.
   */
  const signedOut = computed(() => (SIGNIN_PREVIEW === 'chat' && cli.value !== 'agy') || chatSignedOut({ cli: cliKnown.value ? cli.value : '', screen: paneText.value, messages: messages.value }));

  /**
   * When a subagent last wrote, said the way a turn's own stamp says it.
   *
   * Relative, not the wall clock, for the reason ChatTurn gives: in a conversation the
   * question is how long ago, not what o'clock. The two sat next to each other answering it
   * differently.
   */
  function when(iso: string): string {
    return ago(iso);
  }

  function firstLine(text: string): string {
    return (text || '').split('\n').find((l) => l.trim()) || '';
  }

  /* ── Reaching the pod ─────────────────────────────────────────────────────────────────────── */

  async function locatePod(): Promise<string | null> {
    try {
      const find = from.value.findPod;

      return find ? await find() : await resolveAgentPodName();
    } catch {
      return null;
    }
  }

  /**
   * Run a script where the pane runs, as the pane's user, with its home. The script travels
   * base64 in one argument, so nothing in it is ever quoted for a shell.
   *
   * Only for a pane in another pod, since step A5a: the agent pod's are reached through dev-api, and
   * an exec into it from here would be the page going round agents-api, which owns that pod.
   */
  async function run(script: string, timeoutMs = 20000): Promise<string> {
    if (inAgentPod.value) {
      throw new Error('the agent pod is reached through dev-api, not by exec');
    }
    const pod = await locatePod();

    if (!pod) {
      throw new Error('no running pod');
    }
    const path = `/tmp/.chat-${ Date.now().toString(36) }${ Math.random().toString(36).slice(2, 7) }.sh`;
    const wrapped = `export HOME=${ paneHome.value }; export PATH=$HOME/.local/bin:$PATH; ${ script }`;
    const inner = `echo ${ b64(wrapped) } | base64 -d > ${ path } && chmod 755 ${ path } && if [ "$(id -u)" = 0 ]; then su node -s /bin/bash -c "/bin/bash ${ path }" 2>&1; else /bin/bash ${ path } 2>&1; fi; rm -f ${ path }`;

    return podExecOnce(pod, [...prefix.value, '/bin/sh', '-c', inner], timeoutMs, from.value.container, from.value.namespace);
  }

  /**
   * The chat's read: agents-api's, through dev-api (pod-state.ts), for a pane in the agent pod.
   *
   * This is the read that was costing: a live conversation polls every 1.5 seconds, so two of
   * them opened about eighty exec sockets a minute - a WebSocket handshake and a forked process
   * each - to learn something that usually had not changed. The pod serves the same script
   * (chat-read.mjs) over a plain GET, which dev-api passes through to it.
   *
   * And only that, since step A4b. When dev-api cannot answer, this throws, and the chat says so
   * over what it last read rather than reading it another way: an exec beside every read was the
   * page reaching into the agent pod behind dev-api's back, and it hid an outage that the page
   * should show. An answer without this read's frames is refused the same way - the pod and this
   * page disagree about what a read looks like, and nothing is taken from it.
   *
   * A pane outside the agent pod (`inAgentPod`) has no agents-api to ask, and is read by exec.
   */
  async function readChat(at: Parameters<typeof chatReadScript>[0] & { home: string }, nonce: string): Promise<string> {
    if (!inAgentPod.value) {
      return run(chatReadScript(at));
    }
    let out: string;

    try {
      out = await podStateText(`/chat?${ new URLSearchParams({
        id: at.id, off: String(at.off), sub: at.sub, soff: String(at.soff), n: nonce, proj: at.projKey, home: at.home, cli: at.cli,
      }) }`);
    } catch (e) {
      if (e instanceof PodStateUnavailable) {
        throw new Error(`Not read just now - ${ e.message }. This is the conversation as it was last read.`);
      }
      throw e;
    }
    if (!isFramed(out, nonce)) {
      throw new Error('agents-api answered the chat\'s read without its frames, so nothing was taken from it.');
    }

    return out;
  }

  /**
   * One of the chat's other reads - an earlier page, the menus' options, the commands - the same
   * way: agents-api's answer through dev-api for a pane in the agent pod, or a thrown error that says
   * why not; exec for a pane anywhere else. `isAnswer` is what proves the read actually ran, and an
   * answer that is not one is refused rather than shown as an empty one.
   */
  async function runRead(path: string, script: string, isAnswer: (out: string) => boolean, timeoutMs?: number): Promise<string> {
    if (!inAgentPod.value) {
      return run(script, timeoutMs);
    }
    const out = await podStateText(path);

    if (!isAnswer(out)) {
      throw new Error(`agents-api's answer to ${ path.split('?')[0] } was not one.`);
    }

    return out;
  }

  /**
   * Keys into the pane: a name tmux knows (Enter, Escape) or a literal string.
   *
   * Never into a structured chat's, which has no terminal (P1): every road above takes the socket first, and this, with
   * say, typeText, start, wake, screenNow and questionOnScreen, is the floor under them, so that a road added later
   * cannot reach a pane by mistake.
   */
  async function keys(...args: string[]): Promise<void> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    if (inAgentPod.value) {
      await pressConversationKeys(paneId.value, args.map(String));

      return;
    }
    const quoted = args.map((a) => `'${ String(a).replace(/'/g, `'\\''`) }'`).join(' ');

    await run(`tmux send-keys -t "=mc-${ paneId.value }:" ${ quoted }`);
  }

  /**
   * Text into the pane as one paste, then Enter: what the person typed, whatever is in it.
   *
   * And then checked, because one Enter is not reliably taken: a TUI still reading a bracketed
   * paste when the Enter arrives swallows it, and two live panes were found holding a message
   * that had never been entered, hours after the page said it was sent.
   *
   * The check is pane-send.mjs's now, which is the same one the rail's actions run. It was a
   * second copy of it, and it kept the half of the bug the rail's copy had already had fixed:
   * "the message is not in the composer" was read as "it was submitted", and it also means
   * "it never arrived". For a pane in the agent pod agents-api runs it, and this is one call to
   * dev-api with nothing read before it: the message is what a person is waiting on.
   */
  async function say(text: string): Promise<void> {
    if (!text.trim() || (typeof isStructuredConversation === 'function' && isStructuredConversation())) {
      return;
    }
    if (typeof forcing !== 'undefined' && forcing.value) {
      const flat = String(text || '').replace(/[\r\n]+/g, ' ').trim();

      if (!flat) {
        return;
      }
      if (inAgentPod.value) {
        const pieces: string[] = [];

        for (let i = 0; i < flat.length; i += 200) {
          const chunk = flat.slice(i, i + 200);

          if (/^[A-Za-z0-9^_-]+$/.test(chunk)) {
            pieces.push(...chunk);
          } else {
            pieces.push(chunk);
          }
        }
        for (let i = 0; i < pieces.length; i += 16) {
          await pressConversationKeys(paneId.value, pieces.slice(i, i + 16), { literal: true });
        }
      } else {
        await run(`tmux send-keys -l -t "=mc-${ paneId.value }:" -- '${ flat.replace(/'/g, `'\\''`) }'`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      await keys('Enter');

      return;
    }
    if (inAgentPod.value) {
      const said = await typeIntoConversation(paneId.value, text);

      if (said === 'DIALOG') {
        throw Object.assign(new Error(SAY_FAILURE.DIALOG), { dialogRefusal: true });
      }
      if (said !== 'SENT') {
        throw new Error(SAY_FAILURE[said] || `The agent didn't take your message${ said ? ` (${ said })` : '' }. Send it again.`);
      }

      return;
    }
    // Enough of the first line to be this message and not some other text on the screen, and
    // short enough that the composer's own wrapping cannot break it across two lines.
    const probe = (text.split(/\r?\n|(?:^|\s)\/\S+\.(?:png|jpe?g|gif|webp|bmp)(?=\s|$)/i).map((s) => s.replace(/\s+/g, ' ').trim()).find((s) => s.length >= 4) || firstLine(text) || text).trim().slice(0, 48);
    const pane = `"=mc-${ paneId.value }:"`;
    const out = await run([
      `F=/tmp/.chat-say-${ Date.now().toString(36) }`,
      'P=$F.probe',
      `echo ${ b64(text) } | base64 -d > $F`,
      `echo ${ b64(probe) } | base64 -d > $P`,
      ...paneSendScript({
        pane,
        file:   '$F',
        frag:   '$P',
        // The hook's log for this pane, named the way everything else here names it: the
        // sessions directory sits beside the pane's HOME. It is the one check that can speak
        // for a paste the CLI folded into `[Pasted text #1]`, which never shows its own text.
        events: `"$(dirname "$HOME")/sessions/${ paneId.value }.events.jsonl"`,
        buffer: 'chat',
      }),
    ].join('\n'), 30000);
    const said = out.trim().split('\n').pop() || '';

    if (said === 'DIALOG') {
      throw Object.assign(new Error(SAY_FAILURE.DIALOG), { dialogRefusal: true });
    }
    if (said !== 'SENT') {
      throw new Error(SAY_FAILURE[said] || `The agent didn't take your message${ out.trim() ? `: ${ out.trim().slice(-160) }` : '' }`);
    }
  }

  /**
   * Start the pane detached, so a conversation opened here first has somewhere to go.
   *
   * dev-api starts one in the agent pod (startConversationPane), in its workspace's checkout with its
   * commands tunnelled into the workspace's pod, which the exec this was until step A4b left out. A
   * pane anywhere else is still started by exec in its own pod.
   */
  async function start(): Promise<void> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    if (inAgentPod.value) {
      await startConversationPane(paneId.value, { cli: cli.value === 'agy' ? 'agy' : '' });
      // Started structured (B3: never run, and the setting on): nothing to wait for in a pane, which never comes.
      if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
        return;
      }
    } else {
      const list = shellAt.value >= 0 ? [...argv.value.slice(shellAt.value, shellAt.value + 4), 'start'] : null;

      if (!list) {
        throw new Error('This conversation can\'t be started from here; open the terminal view.');
      }
      const pod = await locatePod();

      if (!pod) {
        throw new Error('no running pod');
      }
      await podExecOnce(pod, [...prefix.value, ...list], 30000, from.value.container, from.value.namespace);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  /**
   * Start a conversation that is not running and wait until it can take a message, saying how long
   * that took. Idle ones are closed after half an hour (seed/agent/rest-idle.mjs), so this is an
   * ordinary part of sending now, and it should be seen rather than look like a hang.
   */
  async function wake(): Promise<boolean> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return true;
    }
    const began = Date.now();

    pasting.value = 'Waking this conversation…';
    try {
      await start();
      if (chatLine.waits.value) {
        pasting.value = '';

        return false;
      }
      // Its start ran it structured (B3): the socket's road from here, and no pane is waited for.
      if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
        pasting.value = '';

        return true;
      }
      if (cli.value !== 'agy' && inAgentPod.value) {
        await conversationReady(paneId.value);
      } else if (cli.value !== 'agy') {
        await run(paneReadyScript({ pane: `"=mc-${ paneId.value }:"` }).join('\n'), 70000);
      }
      const woke = `Woke in ${ Math.round((Date.now() - began) / 1000) }s`;

      pasting.value = woke;
      setTimeout(() => {
        // Its own line alone: an attachment's or another send's may be there by now.
        if (pasting.value === woke) {
          pasting.value = '';
        }
      }, 8000);

      return false;
    } catch (e) {
      pasting.value = '';
      throw e;
    }
  }

  /* ── Reading ──────────────────────────────────────────────────────────────────────────────── */

  /** The transcript as held now: what is drawn, and what the conversation's state is worked out from. */
  function hold(held: string[]): void {
    const all = held.concat(remainder.value.trim() ? [remainder.value] : []);

    lines.value = held;
    messages.value = keptMessages(messages.value, parseTranscript(all));
    entries.value = parseEntries(all);
  }

  /**
   * The page of transcript before the one being held, joined onto the front.
   *
   * A quarter of a megabyte at a time rather than the megabyte the first read takes: this one is
   * asked for by a person who is waiting for it, and four quick steps back read better than one
   * slow one. The seam between the pages - both ends of a byte-cut read land mid-line - is
   * spliceEarlier's, and tested there.
   */
  async function loadEarlier(): Promise<void> {
    if (loadingEarlier.value || atStart.value || !file.value) {
      return;
    }
    loadingEarlier.value = true;
    try {
      const nonce = frameNonce();
      const out = await runRead(
        `/earlier?${ new URLSearchParams({
          file: file.value, start: String(historyStart.value), n: nonce, home: paneHome.value,
        }) }`,
        earlierScript({ file: file.value, start: historyStart.value, nonce }),
        (text) => text.includes(`@@FROM-${ nonce }`),
      );
      const frame = readFrames(out, nonce);

      if (frame.back === null || frame.from === null) {
        return;
      }
      historyStart.value = frame.from;
      hold(spliceEarlier(lines.value, frame.back, frame.from));
      prepended.value++;
    } catch (e: any) {
      // A read like any other: retried by asking again, and said only if reads go on failing (chat-quiet.mjs).
      readFailed(e.message || String(e));
    } finally {
      loadingEarlier.value = false;
    }
  }

  /**
   * Read it now: over the push when there is one (step A5c), which reads at once and answers when it
   * has, or by asking. What a caller that has just done something calls to see what it did.
   */
  async function poll(): Promise<void> {
    if (!enabled.value || !inView()) {
      return;
    }
    // Before the socket's ask: an adapter's socket pushes every change and answers no ask, so one would only be
    // waited out (10 s) by whatever read after a send.
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      follow();

      return;
    }
    if (socket && socket.readyState === 1) {
      return askPush();
    }

    return readByAsking();
  }

  /** Everything the transcript, the pane, the hook and the subagents say, in one round trip. */
  async function readByAsking(): Promise<void> {
    if (!enabled.value || polling.value || !inView() || restoring || !chatTroubleDue(trouble, Date.now()) || (typeof isStructuredConversation === 'function' && isStructuredConversation())) {
      return;
    }
    polling.value = true;
    try {
      const subId = view.value === 'main' ? '' : view.value;
      // The frame's nonce, fresh for this read: every marker below carries it, so nothing the
      // transcript happens to quote can close a block. See chat-frames.mjs.
      const nonce = frameNonce();
      /*
       * The script is chat-read.mjs now, not a hundred lines in the middle of this function.
       *
       * Same script, same markers, same seven values going into it - it was lifted out
       * verbatim. What it buys is a second caller: the pod can run this read over HTTP
       * instead of the browser opening a WebSocket and forking a process for it every 1.5
       * seconds, and two copies of this much shell would have been identical on the day
       * they were written and never again.
       */
      const at = {
        id:      paneId.value,
        off:     offset.value,
        sub:     subId,
        soff:    sub.value.offset,
        nonce,
        projKey: projectKey(workdir.value),
        cli:     cli.value,
        home:    paneHome.value,
      };
      const out = await readChat(at, nonce);

      const before = messages.value.length;

      // A read that does not join what is held - the view moved while it was out - is left for the next.
      absorb(out, nonce, { off: at.off, soff: at.soff, sub: at.sub });
      // After absorb, which is what moves the transcript on: a queued message is retired by the
      // line claude has just written for it, and a picker is over once claude is writing into the
      // conversation again.
      prunePending();
      clearManager(messages.value.length > before);
      clearOldError();
      readOk();
      polledAt.value = new Date().toISOString();
    } catch (e: any) {
      readFailed(e.message || String(e));
    } finally {
      polling.value = false;
    }
  }

  /** A read that failed: nothing said yet, and the next one after a wait that grows (chat-quiet.mjs). */
  function readFailed(why: string): void {
    trouble = chatTroubleFailed(trouble, Date.now(), why);
    sayTrouble();
  }

  /** A read that landed: whatever was failing is over. */
  function readOk(): void {
    if (trouble.count) {
      trouble = chatTroubleNone();
    }
    sayTrouble();
  }

  /** The quiet line for how long reads have been failing, or ''; again on the tick, since the time is in it. */
  function sayTrouble(): void {
    const line = chatTroubleLine(trouble, Date.now(), { held: messages.value.length > 0 });

    if (stale.value !== line) {
      stale.value = line;
    }
  }

  /**
   * One read, taken apart and folded in.
   *
   * The taking-apart is chat-frames.mjs; what is left here is what the view does with each piece:
   * which of them means "a different conversation, start again", which of them moves the offset,
   * and which of them is only kept when the read actually carried it.
   *
   * `from` is where the read was asked from: the offset, the subagent and its offset. A read by
   * asking is asked from what the view holds; a pushed one follows agents-api's offsets, and the
   * bytes of one that does not join what the view holds are not added (readSpan), which is what
   * keeps a line from being drawn twice or a gap from opening. That is the `false` this returns, and
   * the push is then asked to read from the view's own offsets. The rest of a read - the pane, the
   * hook, the subagents' last lines - is how things are now, and is taken either way.
   */
  function absorb(out: string, nonce: string, from: { off: number; soff: number; sub: string }): boolean {
    const frame = readFrames(out, nonce);
    const size = frame.size;
    const span = readSpan({ file: file.value, offset: offset.value }, { file: frame.file, size, off: from.off });
    let joins = span.use;

    clock.value = Date.now();
    if (span.restart) {
      // A different transcript (the id file appeared, or the conversation restarted): start over,
      // with this read's bytes only if it was asked from the start - otherwise they are from the old
      // file's offset, and the next read asks from 0.
      file.value = frame.file;
      offset.value = 0;
      historyStart.value = 0;
      lines.value = [];
      remainder.value = '';
      messages.value = [];
      entries.value = [];
      state.value = { ...state.value, ...noModelEvidence() };
      picked.value = { model: null, effort: null };
      seekingModelIn = '';
      restarted.value++;
    }

    /*
     * The first read joined to a kept copy (chat-cache.mjs) says whether the copy is still this file's: nothing new,
     * or bytes that begin with a whole record. Bytes that begin mid-record are a file rewritten in place, so the copy
     * goes and the conversation is read again from nothing. A different or shorter file was a restart, above.
     */
    if (fromCache.value && span.restart) {
      fromCache.value = false;
    } else if (fromCache.value && span.use) {
      const joined = frame.data === null ? 'ok' : chatCacheJoins(remainder.value + frame.data);

      if (joined === 'rewritten') {
        forgetKept();

        return false;
      }
      if (joined === 'ok') {
        fromCache.value = false;
        keepSoon();
      }
    }

    // Where this read began is where the held history begins - but only on the read that began
    // it. Every read after that one is a delta from the end and says nothing about the front.
    if (span.use && frame.from !== null && !offset.value) {
      historyStart.value = frame.from;
    }

    if (span.use && frame.data !== null) {
      const text = remainder.value + frame.data;
      const parts = text.split('\n');

      remainder.value = parts.pop() || '';
      const first = !messages.value.length;

      offset.value = size;
      hold(lines.value.concat(parts.filter((l) => l.trim())));
      // The first load lands at the bottom, where the conversation is; after that, only while
      // the person is already there, so reading back is not interrupted. The host decides;
      // `restarted` is how it knows which of the two this is.
      if (first) {
        restarted.value++;
      }
      grew.value++;
      keepSoon();
    }

    if (view.value !== 'main' && from.sub !== view.value) {
      // Read for another view, a moment ago: what it carries of a subagent is not this one's.
      joins = false;
    } else if (view.value !== 'main') {
      // The same rule for the subagent's transcript, which has no file of its own to change to.
      const subSpan = readSpan({ offset: sub.value.offset }, { size: frame.ssize || null, off: from.soff });

      if (subSpan.restart) {
        sub.value = {
          offset: 0, lines: [], remainder: '', messages: [],
        };
      }
      joins = joins && subSpan.use;
      if (subSpan.use && frame.sdata !== null) {
        const text = sub.value.remainder + frame.sdata;
        const parts = text.split('\n');
        const rest = parts.pop() || '';
        const all = sub.value.lines.concat(parts.filter((l) => l.trim()));

        sub.value = {
          offset: frame.ssize, lines: all, remainder: rest, messages: parseTranscript(all.concat(rest.trim() ? [rest] : [])),
        };
        grew.value++;
      }
    }

    if (frame.tails.length) {
      const next: Record<string, { at: number; last: string; name: string; raw?: string }> = {};

      for (const { id, at, name, raw } of frame.tails) {
        let last = '';

        if (cli.value === 'agy') {
          // agy's line has `content` and `tool_calls` at the top level; the reader below
          // looks inside `message.content` and finds nothing in one. See agyTailText.
          last = agyTailText(raw, (call) => toolSummary(call as ChatToolCall));
        } else {
          try {
            const entry = JSON.parse(raw);
            const blocks = Array.isArray(entry?.message?.content) ? entry.message.content : [];
            const text = blocks.filter((b: any) => b.type === 'text').map((b: any) => b.text).join(' ').trim();
            const tool = blocks.find((b: any) => b.type === 'tool_use');

            last = text || (tool ? `${ tool.name }: ${ toolSummary({ id: tool.id, name: tool.name, input: tool.input }) }` : '');
          } catch { /* a partial line; keep what we had */ }
        }
        next[id] = {
          at,
          last: (last || tails.value[id]?.last || '').split('\n')[0].slice(0, 140),
          name: name || tails.value[id]?.name || '',
          raw:  cli.value === 'agy' ? '' : raw,
        };
      }
      tails.value = next;
    }
    if (frame.subagents !== undefined) {
      sentSubagents.value = frame.subagents;
    }

    // undefined is "this read did not carry one", which is not the same as a state file that is
    // there and empty: the first keeps what the view had, the second clears it.
    if (frame.hook !== undefined) {
      hook.value = frame.hook;
    }

    attached.value = frame.attached;
    alive.value = frame.alive;
    // agy's status channel (its `title` command's payload): undefined is a read that did not carry
    // one, which keeps what the view had, as the hook's does.
    if ((frame as any).agy !== undefined) {
      agyStatus.value = (frame as any).agy;
    }
    // The screen moved on its own: what it shows now is newer than the read after a change.
    if (cli.value === 'agy' && agyRead.value && JSON.stringify(agyFooter(frame.pane)) !== JSON.stringify(agyFooter(paneText.value))) {
      agyRead.value = null;
    }
    paneText.value = frame.pane;
    derive();
    seekModel();

    return joins;
  }

  /**
   * What the CLI is doing, from what the view holds and the time.
   *
   * deriveState reads claude's transcript markers, the hook's state file and the screen. agy
   * writes none of claude's markers, so its own reader (agy-state.mjs) takes deriveState's answer
   * and says what agy is doing from agy's steps, its status channel and its screen - its questions
   * and prompts included - in the same shape. Whether there is a pane at all is the same question
   * for both, and deriveState already answers it.
   *
   * Run as each read lands, and on the tick while the chat is pushed (retime): the busy line counts
   * seconds, and a pushed chat is not read again while nothing but the time has changed.
   */
  function derive(): void {
    if (typeof adapterMode !== 'undefined' && adapterMode.value !== 'tmux') {
      return;
    }
    const now = Date.now();

    state.value = deriveState({
      entries: entries.value, hook: hook.value, attached: attached.value, alive: alive.value, paneText: paneText.value, now, cli: cli.value,
    } as any);

    if (cli.value === 'agy') {
      state.value = agyState(state.value, {
        entries: entries.value, hook: hook.value, status: agyStatus.value, paneText: paneText.value, now,
      });
    }
    // A question answered or gone takes what was chosen for it along: the next one starts clean.
    if (!state.value.question && Object.keys(picks.value).length) {
      picks.value = {};
    }
    pane.value = withPlanFile(paneFromState(state.value, paneText.value, picks.value, { entries: entries.value, hook: hook.value, cli: cli.value }));
    picked.value = settlePicked(picked.value, state.value);
  }

  /**
   * A plan card read off the screen, with the whole plan from its file once that has been read, and
   * a read of it asked for when it has not. The file is used only when it ends the way the screen's
   * plan does, so another session's plan, or an older one, is never shown for this one.
   */
  function withPlanFile(view: ReturnType<typeof paneFromState>): ReturnType<typeof paneFromState> {
    const dialog = view.dialog;

    if (dialog?.type !== 'plan' || !dialog.fromPane || cli.value !== 'claude') {
      return view;
    }
    const tail = dialog.prompt || '';
    // Compared as words: the screen draws the file's markdown without its marks (`#`, `**`, backticks).
    const squash = (t: string) => t.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const shown = tail.split('\n').filter((l) => l.trim());
    const matches = (text: string) => [shown[0], shown[shown.length - 1]].every((l) => !l || squash(text).includes(squash(l)));

    if (planFile.value.tail === tail && planFile.value.text && matches(planFile.value.text)) {
      return { ...view, dialog: { ...dialog, prompt: planFile.value.text.trim(), detail: { ...(dialog.detail || {}), scrolled: false } } };
    }
    if (planFile.value.tail !== tail) {
      readPlanFile(tail);
    }

    return view;
  }

  /** The session's plan file, read once per plan the screen shows: see planFile. */
  async function readPlanFile(tail: string): Promise<void> {
    const session = (file.value.split('/').pop() || '').replace(/\.jsonl$/, '');

    planFile.value = { session, tail, text: '' };
    if (!session) {
      return;
    }
    try {
      const target = await mediaTarget();
      const dir = `${ paneHome.value }/.claude/plans`;
      const name = target && (await listPodDir(target, dir)).find((e) => !e.dir && e.name.endsWith(`-of-${ session }.md`))?.name;

      if (!target || !name) {
        return;
      }
      const bytes = Uint8Array.from(atob(await readPodFileBase64(target, `${ dir }/${ name }`)), (c) => c.charCodeAt(0));

      if (planFile.value.tail === tail) {
        planFile.value = { session, tail, text: new TextDecoder().decode(bytes).slice(0, 20_000) };
        pane.value = withPlanFile(pane.value);
      }
    } catch { /* the screen's tail stands, and the card says it is only the end */ }
  }

  /**
   * Read further back when the part of the transcript held has no reply in it.
   *
   * The first read takes the last megabyte, and that can be all tool output or a long paste, which
   * would leave a conversation with many replies reading as one nothing has confirmed. Once per
   * file, and bounded: this is for a label, not worth walking a huge transcript for.
   */
  async function seekModel(): Promise<void> {
    const at = file.value;

    if (cli.value === 'agy' || !at || seekingModelIn === at || state.value.modelFrom === 'reply' || !entries.value.length || atStart.value) {
      return;
    }
    seekingModelIn = at;

    for (let page = 0; page < MODEL_SEEK_PAGES && file.value === at && !atStart.value; page++) {
      const from = historyStart.value;

      await loadEarlier();
      if (file.value !== at || historyStart.value === from) {
        return;
      }
      const fold = foldModel(entries.value);

      state.value = { ...state.value, ...fold };
      if (fold.modelFrom === 'reply') {
        return;
      }
    }
  }

  /**
   * Retire what a box sent once claude has recorded it anywhere - as a queued item, as a prompt,
   * or as the hook's UserPromptSubmit - and say so when it has not.
   *
   * The rule and the evidence are in chat-state.mjs, which the verifier runs against a real
   * claude; here it is only the four things to reconcile against.
   */
  function prunePending(): void {
    if (typeof adapterMode !== 'undefined' && adapterMode.value !== 'tmux') {
      return;
    }
    // Cast because chat-state.mjs is JavaScript: its `{ entries = [], … }` default makes TS
    // infer the parameter as `never[]`, so a real transcript line is not assignable to it.
    const lined = pending.value.filter((p: any) => p?.lined);
    const typedIn = lined.length ? pending.value.filter((p: any) => !p?.lined) : pending.value;
    const kept = reconcilePending(typedIn, {
      entries:     entries.value,
      hook:        hook.value,
      queue:       state.value.queue,
      gone:        pane.value.gone,
      busy:        state.value.phase === 'working',
      queuedCount: Math.max(Number((state.value as any).agyQueued) || 0, (state.value.queue || []).length),
    } as any) as any[];

    if (kept !== typedIn) {
      pending.value = [...kept, ...lined];
    }
    checkUnconfirmed();
  }

  /* ── Whether a sent message arrived, asked of the conversation itself ─────────────────────── */

  /** The copy being checked now ('' for none): one check at a time, whatever the tick does meanwhile. */
  let checkingNow = '';
  /** When each copy may be checked again after a check that could not answer, and how many it has had. */
  const checkAgain = new Map<string, { at: number; tries: number }>();

  /**
   * A read made for one question: does the conversation have this copy (sentVerdict)?
   *
   * The full transcript records, never what the view holds - which may be this browser's lean kept copy that no
   * read has joined, or reads that have been failing - from the byte the view held when the copy was sent, to the
   * end of the file; or, for a copy with no such byte or a transcript that is not the one it was sent into, the
   * file's tail read back to before the send. With the hook and the screen as they are now, for the queue and
   * whether claude is busy. Throws when it cannot read: nothing is said then.
   */
  async function readSent(copy: any): Promise<any> {
    const base = {
      id: paneId.value, sub: '', soff: 0, projKey: projectKey(workdir.value), cli: cli.value, home: paneHome.value,
    };
    const held = Number(copy.sentOffset);
    let off = copy.sentFile && Number.isFinite(held) && held > 0 ? held : 0;
    // Whether this read begins at the byte held at the send: then nothing before the send is in it.
    let fromSend = off > 0;
    let lines: string[] = [];
    let rest = '';
    let from: number | null = null;
    let readFile = '';
    let complete = false;
    let last: any = null;

    for (let n = 0; n < SENT_CHECK_READS && !complete; n++) {
      const nonce = frameNonce();
      const frame = readFrames(await readChat({ ...base, off, nonce }, nonce), nonce);

      last = frame;
      if (!frame.file) {
        // No transcript at all: nothing in it, and that is the whole of it.
        from = 0;
        complete = true;
        break;
      }
      if (from === null && off && (frame.file !== copy.sentFile || (frame.size !== null && Number(frame.size) < off))) {
        // Not the transcript it was sent into (a /clear, a resume), or shorter than it was: its tail, dated.
        off = 0;
        fromSend = false;
        continue;
      }
      if (from === null) {
        from = frame.from ?? off;
        readFile = frame.file;
      }
      const parts = (rest + (frame.data || '')).split('\n');

      rest = parts.pop() || '';
      lines.push(...parts.filter((l) => l.trim()));
      const size = Number(frame.size) || 0;

      // A tail read ends at the end of the file by design; one from a byte ends there once it stops short of CAP.
      complete = !off || size - (frame.from ?? off) < CHAT_READ_CAP;
      off = size;
    }
    const all = () => lines.concat(rest.trim() ? [rest] : []);
    let entries = parseEntries(all());
    const oldest = () => entries.reduce((min: number, e: any) => Math.min(min, Date.parse(e?.timestamp || e?.created_at || '') || Infinity), Infinity);

    // The tail of a long transcript may begin after the send: read back past it, a page at a time.
    for (let page = 0; complete && !fromSend && readFile && from && page < SENT_CHECK_PAGES && oldest() > copy.sentAt - SENT_SLACK_MS; page++) {
      const nonce = frameNonce();
      const out = await runRead(
        `/earlier?${ new URLSearchParams({
          file: readFile, start: String(from), n: nonce, home: paneHome.value,
        }) }`,
        earlierScript({ file: readFile, start: from, nonce }),
        (text) => text.includes(`@@FROM-${ nonce }`),
      );
      const back = readFrames(out, nonce);

      if (back.back === null || back.from === null) {
        break;
      }
      lines = spliceEarlier(lines, back.back, back.from);
      from = back.from;
      entries = parseEntries(all());
    }
    const now = Date.now();
    const hookNow = last?.hook ?? null;
    let derived: any = deriveState({
      entries, hook: hookNow, attached: !!last?.attached, alive: !!last?.alive, paneText: last?.pane || '', now, cli: cli.value,
    } as any);

    if (cli.value === 'agy') {
      derived = agyState(derived, {
        entries, hook: hookNow, status: last?.agy ?? null, paneText: last?.pane || '', now,
      });
    }

    return {
      entries,
      hook:        hookNow,
      queue:       derived.queue || [],
      busy:        derived.phase === 'working',
      queuedCount: Math.max(Number(derived.agyQueued) || 0, (derived.queue || []).length),
      file:        readFile,
      from,
      complete,
      now,
    };
  }

  /** Ask about one copy: its verdict, or `unknown` when the conversation could not be read. */
  async function askSent(copy: any): Promise<'recorded' | 'queued' | 'unrecorded' | 'unknown'> {
    try {
      const read = await readSent(copy);
      const others = pending.value.filter((x: any) => x.key !== copy.key).map((x: any) => String(x.text || ''));

      return sentVerdict(copy, read, others) as any;
    } catch {
      return 'unknown';
    }
  }

  /** A copy as the conversation's answer leaves it: gone, waiting in the queue, not recorded, or asked again later. */
  function settleCopy(key: string, verdict: string): void {
    const tries = (checkAgain.get(key)?.tries || 0) + 1;

    if (verdict === 'recorded') {
      checkAgain.delete(key);
      pending.value = pending.value.filter((x: any) => x.key !== key);
      // The line itself is the transcript's to draw: read on to it.
      poll();

      return;
    }
    if (verdict === 'unrecorded') {
      checkAgain.delete(key);
      pending.value = pending.value.map((x: any) => (x.key === key ? {
        ...x, failed: true, unconfirmed: false, inQueue: false,
      } : x));

      return;
    }
    checkAgain.set(key, { at: Date.now() + sentCheckWait(tries), tries });
    pending.value = pending.value.map((x: any) => {
      if (x.key !== key) {
        return x;
      }

      return verdict === 'queued' ? {
        ...x, inQueue: true, unconfirmed: false, failed: false,
      } : {
        ...x, unconfirmed: true, failed: false, inQueue: false,
      };
    });
  }

  /**
   * Check a copy the view has not seen recorded past the wait, one at a time: "no record" is said only once the
   * conversation, read for the purpose, has none (sentVerdict); until then it is not confirmed. A check that could
   * not read is tried again after a wait that grows (sentCheckWait).
   */
  function checkUnconfirmed(): void {
    if (checkingNow || !enabled.value || !inView()) {
      return;
    }
    const now = Date.now();
    const copy = pending.value.find((p: any) => p.unconfirmed && !p.failed && !typing.has(p.key) && (checkAgain.get(p.key)?.at || 0) <= now);

    if (!copy) {
      return;
    }
    const pane = paneId.value;

    checkingNow = copy.key;
    askSent(copy).then((verdict) => {
      if (pane === paneId.value) {
        settleCopy(copy.key, verdict);
      }
    }).finally(() => {
      checkingNow = '';
    });
  }

  /**
   * The picker is gone: the conversation moved on, or the pane is showing something readPane
   * understands again.
   *
   * A manager writes nothing to the transcript, so a transcript that has grown is proof that
   * claude is answering in the conversation again. `idle` and `busy` are the same evidence from
   * the pane's side. Any of them is enough, and being too eager to clear this is the safe
   * direction to be wrong in: the cost is a warning that vanishes early, against one that lies.
   */
  function clearManager(moved: boolean): void {
    if (manager.value && (moved || pane.value.idle || pane.value.busy || pane.value.gone)) {
      manager.value = '';
    }
  }

  /** Main, or one subagent: a different transcript, followed from the start. */
  function show(which: string): void {
    if (which === view.value) {
      return;
    }
    view.value = which;
    sub.value = {
      offset: 0, lines: [], remainder: '', messages: [],
    };
    restarted.value++;
    poll();
  }

  /* ── Saying something ─────────────────────────────────────────────────────────────────────── */

  /**
   * Send what is in the draft.
   *
   * The one send path. Everything that puts words into this conversation - the drawer's box, an
   * inline chat's box - ends here, which is the point of the whole file: there is one definition of what happens
   * between pressing Enter and the message being accounted for.
   *
   * `given` is words that are not the box's (Send again, what to do instead of a refused permission): what is typed
   * there stays as it is. Its caller waits out a send on its way first. A click hands its event, which is not words.
   */
  async function send(given?: unknown): Promise<void> {
    const words = typeof given === 'string' ? given : '';

    if (!words && !canSend.value) {
      forceNextSend = false;
      // The box has words and the last send has not left yet (its road, its uploads): sent after it, never dropped
      // with them still in the box.
      if (sending.value && draft.value.trim()) {
        sendAfter = true;
      } else if (!draft.value.trim()) {
        enterOnEmpty = Date.now();
      }

      return;
    }
    const force = forceNextSend;

    forceNextSend = false;

    sayNotice('');
    // A message that looks like a credential is held, with the warning above the box (onboarding P3, S-8): a
    // token goes where Dev asks for it, masked, never into a transcript. Send anyway lets one that only looks
    // like it through.
    if (!secretAllowed && connectionLooksSecret(words || draft.value)) {
      if (words) {
        draft.value = [draft.value.trimEnd(), words].filter(Boolean).join('\n');
      }
      secretWarning.value = true;

      return;
    }
    secretAllowed = false;
    secretWarning.value = false;

    sending.value = true;
    if (force) {
      forcing.value = true;
    }
    // What puts the message back if it does not go: set once it has left the box.
    let unsent = () => {};
    // Whether a message that did not go is in the box, which is what Send anyway sends.
    let boxed = !words;
    let failed = false;
    const at = paneId.value;
    let typed = '';

    try {
      // Which road it takes, waited for when nothing has said yet (C6): never the pane's by default, which for a
      // structured conversation is a wake that waits a minute for a pane that never comes. Before the text is read,
      // as the uploads are.
      if (typeof roadKnown === 'function') {
        await roadKnown();
      }
      // The pictures are in the message; the bytes may still be going. Waited for here rather than
      // at the paste, which is the whole point: an upload that finished while the sentence was
      // being typed costs nothing at all.
      if (uploads.value.length && !words) {
        pasting.value = `Finishing ${ uploads.value.length === 1 ? 'an attachment' : `${ uploads.value.length } attachments` }`;
        await Promise.all(uploads.value);
      }
      // The view shows another conversation by now, or was closed and opened again: the words are in that one's box.
      if (movedOn(at)) {
        if (words) {
          leaveWords(at, words);
        }

        return;
      }
      // Read after the uploads, which can move a picture's path, and with each picture written out as
      // the path it stands for.
      const text = words.trim() || expandImages(draft.value, draftImages.value).trim();
      // Not for a slash command. Those are the CLI's own: some write a local-command line to the
      // transcript (/model), some print to the terminal only (/cost) and some open a picker
      // (/mcp) - none of them is ever recorded as a prompt, so one tracked here would read "not
      // delivered" twenty seconds after doing exactly what it should.
      const isCommand = /^\//.test(text);
      // A structured chat's message goes by the socket alone, held here until it can (holdTurn): a command too,
      // which a chat connecting would otherwise drop without a word.
      const inLine = chatLine.waits.value;
      const onSocket = inLine || (typeof isStructuredConversation === 'function' && isStructuredConversation());

      if (!inLine) {
        workspaceWake.sent();
      }

      /*
       * Out of the box and into the log the moment Enter is pressed (2026-11-20), as the CLIs' own boxes do.
       * It waited for the send's check, which is a second or more - and longer for a pane being woken - so
       * the text sat there looking unsent. In the log before it reaches the pane, so there is still never a
       * moment the box is empty and the log does not have it; and put back if the send fails, unless
       * something new has been typed since, which is the person's and is not written over: then it stays in
       * the log as not sent, with Send again.
       */
      const held = words ? { draft: words, images: {} } : { draft: draft.value, images: draftImages.value };
      const card = onSocket ? pane.value?.dialog : null;
      /*
       * An open structured question that takes words is answered by what is typed, as its own Other row would be, and
       * that answer is all the message is: never held, so no drain while the answer is on its way (an adapter state
       * comes as the request resolves) also sends it as a turn (surprise 12).
       */
      const answersCard = !isCommand && card?.press === 'adapter' && card.reply === 'other';
      const entry = isCommand && !onSocket ? null : {
        key:      pendingKey(),
        role:     'user',
        text,
        tools:    [],
        thinking: '',
        images:   [],
        at:       new Date().toISOString(),
        queued:   true,
        sentAt:   Date.now(),
        // Where the transcript held here ended at the send: everything claude records for this message comes
        // after it, so the check of whether it arrived reads from here and needs no clock (sentVerdict).
        sentFile:   file.value,
        sentOffset: file.value ? offset.value : null,
        ...(onSocket ? { structured: true, held: !answersCard && !inLine, ...(inLine ? { lined: 'ask' } : {}) } : {}),
      };

      if (!words) {
        draft.value = '';
        draftImages.value = {};
      }
      if (entry) {
        if (!sentTexts.value.includes(text)) {
          sentTexts.value = [...sentTexts.value.slice(-30), text];
        }
        pending.value = [...pending.value, entry];
        if (!onSocket) {
          typed = entry.key;
          typing.add(typed);
        }
      }
      settleEnded();
      // The view shows another conversation by now: nothing of this one goes there. Its copy is kept with its own, which
      // finds that it did not arrive; a command has none.
      const elsewhere = () => {
        if (paneId.value === at) {
          return false;
        }
        if (!entry) {
          leaveWords(at, text);
        }

        return true;
      };

      unsent = () => {
        if (elsewhere()) {
          return;
        }
        if (entry && (!pending.value.some((x) => x.key === entry.key) || sentSeen(text, entry.sentAt, entries.value, hook.value, state.value.queue))) {
          releaseImages(held.images);

          return;
        }
        boxed = !draft.value.trim() && !boxTaken();
        if (boxed) {
          pending.value = entry ? pending.value.filter((x) => x.key !== entry.key) : pending.value;
          draft.value = held.draft;
          draftImages.value = held.images;
        } else {
          releaseImages(held.images);
          if (entry) {
            settleCopy(entry.key, 'unrecorded');
          } else if (boxTaken()) {
            leaveWords(at, text);
          }
        }
      };

      if (inLine) {
        // In line for room (chat-line.ts): kept with the conversation's first message, and gone when it starts.
        chatLine.say();
        releaseImages(held.images);
        canForceSend.value = false;

        return;
      }
      if (onSocket && entry && typeof holdTurn === 'function') {
        if (card && answersCard) {
          const chosen = { key: 'other', label: text, action: 'other', text } as DialogOption;
          const went = await (card.stepped ? stepAnswer(chosen) : adapterChoose(card, chosen));

          if (went !== 'sent' && went !== 'stepped') {
            unsent();

            return;
          }
          pending.value = pending.value.filter((x) => x.key !== entry.key);
          releaseImages(held.images);
          canForceSend.value = false;
          if (went === 'sent') {
            taskDone({ conversation: paneId.value, task: 'answered' });
          }

          return;
        }
        // Held, and on its way as soon as the socket can take it; the box is free for the next one at once. Whether it
        // arrived is its ack's to say, on its bubble, never put back in the box.
        holdTurn();
        releaseImages(held.images);
        canForceSend.value = false;

        return;
      }

      // Routed on a read of the pane, not on none: a view that has not read it yet (just opened)
      // holds no dialog, and would have typed into whatever the pane is showing - and would have
      // woken a pane that was running all along, waiting out the wake's minute first.
      if (!attached.value || !polledAt.value) {
        await poll();
      }
      if (!attached.value) {
        const onSocketNow = await wake();

        if (elsewhere()) {
          return;
        }
        if (chatLine.waits.value) {
          // Never run, and there was no room to start it: this message waits with it.
          const copy = entry || {
            key: pendingKey(), role: 'user', text, tools: [], thinking: '', images: [], at: new Date().toISOString(), queued: true, sentAt: Date.now(),
          };

          pending.value = [...pending.value.filter((x: any) => x.key !== copy.key), { ...copy, structured: true, lined: 'ask' }];
          chatLine.say();
          releaseImages(held.images);
          canForceSend.value = false;

          return;
        }
        if (onSocketNow) {
          // Started structured (B3: made before P1, never run, the setting on): this message, and the chat from here,
          // go on the socket, opened again for what runs now. Held there as any structured send is, never typed.
          const copy = entry || {
            key: pendingKey(), role: 'user', text, tools: [], thinking: '', images: [], at: new Date().toISOString(), queued: true, sentAt: Date.now(),
          };

          pending.value = [...pending.value.filter((x: any) => x.key !== copy.key), { ...copy, structured: true, held: true }];
          unfollow();
          holdTurn();
          releaseImages(held.images);
          canForceSend.value = false;

          return;
        }
        await poll();
      }
      /*
       * Never pasted and entered into a dialog (sendRoute, chat-dialog.mjs): Enter answers it with
       * whatever it has highlighted - "Yes" on a permission prompt, "No, exit" on the trust dialog
       * - and the message never reaches the box. A question takes it as "talk it over", a plan as
       * what to change, a survey is dismissed first; anything else refuses, and the draft stays.
       * The send script in the pod refuses the same way (DIALOG) for a dialog this read missed.
       */
      let replied = '';

      if (!force) {
        let route = sendRoute(pane.value.dialog || pane.value.picker);

        if (route.route === 'refuse' || route.route === 'other' || (isCommand && route.route !== 'send' && route.route !== 'dismiss')) {
          const fresh = await screenNow();

          if (fresh) {
            paneText.value = fresh;
            derive();
            route = sendRoute(pane.value.dialog || pane.value.picker);
          }
        }
        if (route.route === 'refuse' || (isCommand && route.route !== 'send' && route.route !== 'dismiss')) {
          throw dialogRefusalError(dialogRefusalMessage({ hasDialog: !!pane.value.dialog, isCommand }));
        }
        if (route.route === 'other') {
          await answerOther(text);
          pending.value = pending.value.filter((x) => x.key !== entry?.key);
          releaseImages(held.images);
          canForceSend.value = false;
          error.value = '';
          taskDone({ conversation: paneId.value, task: 'answered' });

          return;
        }
        if (route.route === 'dismiss' && route.key) {
          const was = pane.value.dialog;

          await keys(route.key);
          await waitUntil(() => pane.value.dialog !== was && pane.value.dialog?.type !== was?.type, 8);
        }
        // A question or a plan on screen takes this message as its answer instead: see replyToDialog.
        replied = !isCommand && (route.route === 'clarify' || route.route === 'feedback') ? await replyToDialog(text) : '';

        if (replied === 'feedback') {
          // It is the plan's answer, written into the transcript as that: there is no prompt for a
          // held copy to wait on, and one would only turn into "not recorded".
          pending.value = pending.value.filter((x) => x.key !== entry?.key);
          releaseImages(held.images);
          canForceSend.value = false;
          error.value = '';
          taskDone({ conversation: paneId.value, task: 'answered' });

          return;
        }
        if (replied === 'clarify') {
          /*
           * "Chat about this" ends the question and claude answers it at once ("What would you like
           * to clarify?"). The message went in the moment the dialog closed, while that reply was
           * still being written, and the box did not take its Enter: the words sat in it unsent and
           * the log said "not recorded" (live, 2026-11-26). So it waits for that turn to end, and
           * goes through the same routing again if the reply ended on another dialog.
           */
          pasting.value = 'Waiting for the question to close before sending…';
          await waitUntil(() => state.value.phase === 'idle' || state.value.phase === 'waiting' || state.value.phase === 'gone', 90);
          pasting.value = '';
          const after = sendRoute(pane.value.dialog || pane.value.picker);

          if (after.route !== 'send') {
            throw dialogRefusalError(dialogRefusalMessage({ hasDialog: !!pane.value.dialog, isCommand }));
          }
        }
      }
      const before = paneText.value;

      if (elsewhere()) {
        return;
      }
      await say(text);
      if (terminalOnly(text)) {
        echoTerminal(text, before);
      }
      // Typing `/mcp` by hand puts the pane into the same state the Customize menu does, so it is
      // recorded the same way rather than only when the menu was used.
      manager.value = managerIn(text) || manager.value;
      releaseImages(held.images);
      error.value = '';
      // Sent: a question it answered ("talk it over"), else a message to the agent (Next up's Reply).
      if (!isCommand) {
        taskDone({ conversation: paneId.value, task: replied ? 'answered' : 'replied' });
      }
    } catch (e: any) {
      unsent();
      failed = true;
      if (paneId.value === at) {
        // Said anew in the same words too, so it is up as long as the first time.
        error.value = '';
        error.value = e.message || String(e);
        canForceSend.value = !force && boxed && isDialogRefusalError(e);
      }
    } finally {
      if (!failed) {
        canForceSend.value = false;
      }
      sending.value = false;
      forcing.value = false;
      typing.delete(typed);
      if (!failed || canForceSend.value) {
        poll();
      }
      if (sendAfter) {
        sendAfter = false;
        void send();
      }
      settleEnded();
    }
  }

  /** The pictures of a draft that has been sent: their previews were only ever for the box. */
  function releaseImages(images = draftImages.value): void {
    for (const held of Object.values(images)) {
      if (held.url && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        URL.revokeObjectURL(held.url);
      }
    }
    if (images === draftImages.value) {
      draftImages.value = {};
    }
  }

  /**
   * Send a message the pane never recorded, again - once the conversation, asked again now, still has no record of
   * it. Otherwise nothing is typed, and the chat says why: claude already has it, it is waiting in claude's queue,
   * or the conversation could not be read to tell (resendPlan). Pressing this is what put a message in twice.
   */
  function sayNotice(text: string): void {
    notice.value = text;
    if (noticeTimer) {
      clearTimeout(noticeTimer);
    }
    noticeTimer = text ? setTimeout(() => {
      notice.value = '';
    }, NOTICE_MS) : null;
  }

  async function resend(p: any): Promise<void> {
    const copy = pending.value.find((x: any) => x.key === p.key) || p;

    if (copy.lined) {
      chatLine.say();

      return;
    }
    if (copy.structured) {
      // Its ack said the agent does not have it, so nothing is asked of the transcript (askSent), where an earlier
      // message in the same words would read as this one arrived. Held again, in its place, and sent on the socket.
      pending.value = pending.value.map((x: any) => (x.key === copy.key ? {
        ...x, held: true, failed: false, code: '', refused: '', seen: undefined, seenQueue: undefined, lostAck: undefined,
      } : x));
      if (typeof holdTurn === 'function') {
        holdTurn();
      }

      return;
    }
    if (checkingNow === copy.key || sending.value) {
      return;
    }
    const at = paneId.value;

    checkingNow = copy.key;
    pasting.value = 'Checking whether it arrived…';
    let verdict: string;

    try {
      verdict = await askSent(copy);
    } finally {
      checkingNow = '';
      pasting.value = '';
    }
    // Another conversation by now, or no view: the copy is kept with its own, for the next view to check and offer.
    if (paneId.value !== at || ended) {
      return;
    }
    const plan = resendPlan(verdict as any, cli.value === 'agy' ? 'Antigravity' : 'Claude');

    if (!plan.send) {
      settleCopy(copy.key, verdict);
      sayNotice(plan.note);

      return;
    }
    // One sent from the box while this one was being checked goes first.
    while (sending.value) {
      await wait(200);
    }
    if (paneId.value !== at || ended) {
      return;
    }
    pending.value = pending.value.filter((x) => x.key !== copy.key);
    // Let through once already, if it had to be.
    secretAllowed = true;
    await send(copy.text);
  }

  /** One typed in line that dev-api does not have, of a conversation that runs: sent as any other. */
  async function sendLined(copy: any): Promise<void> {
    const at = paneId.value;

    await roadKnown();
    while (sending.value && !isStructuredConversation()) {
      await wait(200);
    }
    if (movedOn(at) || ended) {
      return;
    }
    if (isStructuredConversation()) {
      heldAs(copy.key, { lined: undefined, held: true });
      holdTurn();

      return;
    }
    pending.value = pending.value.filter((x: any) => x.key !== copy.key);
    // Two views of the conversation have it: typed by the first of them.
    if (!linedTyped.has(copy.key)) {
      linedTyped.add(copy.key);
      secretAllowed = true;
      await send(copy.text);
    }
  }

  /**
   * Take a message the pane never recorded off the log, sending nothing.
   *
   * "Send again" was the only way out of a held copy, so one that was no longer wanted - overtaken
   * by what was said since, or sent again by hand - sat at the foot of the conversation in red for
   * good, and the log keeps it across reloads (`writeSending`). Only for one claude has no record
   * of: a message in claude's own input queue is not this log's to take back.
   */
  function discard(p: any): void {
    pending.value = pending.value.filter((x) => x.key !== p.key);
  }

  /** Put a command in the box in place of the name being typed, ready for its argument. */
  function pickCommand(command: ChatCommand): number {
    const spot = slashSpot.value || { start: 0, end: draft.value.length };
    const after = draft.value.slice(spot.end);
    const head = `${ draft.value.slice(0, spot.start) }${ command.name }`;
    const gap = after.startsWith(' ') || after.startsWith('\n') ? '' : ' ';

    draft.value = `${ head }${ gap }${ after }`;
    caret.value = head.length + gap.length;

    return caret.value;
  }

  /** Mention a file: `@path`, which claude resolves at submit the way typing it would. */
  function mention(path: string): void {
    draft.value = `${ draft.value }${ draft.value && !draft.value.endsWith(' ') ? ' ' : '' }@${ path } `;
  }

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * The screen as it is this moment, not as the last read had it: what a key is about to land on.
   *
   * A choice is computed from the highlight on screen, and a card is a read old; between the two
   * the dialog can have moved on, or a different one come up. So every key that answers something
   * read off the screen is decided against a fresh look.
   */
  async function screenNow(): Promise<string> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return paneText.value;
    }
    try {
      const text = inAgentPod.value
        ? (await readConversationPlace(paneId.value, 'screen')).text
        : await run(`tmux capture-pane -p -t "=mc-${ paneId.value }:" | tail -n 60`);

      return text || paneText.value;
    } catch {
      return paneText.value;
    }
  }

  /** Keys in chunks the pod takes in one press (agents-api's KEYS_MAX). */
  async function keysInChunks(list: string[]): Promise<void> {
    for (let i = 0; i < list.length; i += 16) {
      await keys(...list.slice(i, i + 16));
    }
  }

  /**
   * Words typed into the pane as they are, with no Enter: an answer's free text, agy's Write-in.
   *
   * Through the keys route with `literal`, which an agents-api from before it ignores, and then
   * tmux reads a lone word like `Enter` or `Up` as the key of that name. So a single word that
   * could be a key is pressed a character at a time, which every version types as characters.
   */
  async function typeText(text: string): Promise<void> {
    const flat = String(text || '').replace(/[\r\n]+/g, ' ').trim();

    if (!flat || (typeof isStructuredConversation === 'function' && isStructuredConversation())) {
      return;
    }
    if (inAgentPod.value) {
      const pieces: string[] = [];

      for (let i = 0; i < flat.length; i += 200) {
        const chunk = flat.slice(i, i + 200);

        if (/^[A-Za-z0-9^_-]+$/.test(chunk)) {
          pieces.push(...chunk);
        } else {
          pieces.push(chunk);
        }
      }

      for (let i = 0; i < pieces.length; i += 16) {
        await pressConversationKeys(paneId.value, pieces.slice(i, i + 16), { literal: true });
      }

      return;
    }
    await run(`tmux send-keys -l -t "=mc-${ paneId.value }:" -- '${ flat.replace(/'/g, `'\\''`) }'`);
  }

  /** Read again until `gone` says the dialog is down, for up to `tries` half-seconds. */
  async function waitUntil(gone: () => boolean, tries = 16): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
      await wait(500);
      await poll();
      if (gone()) {
        return true;
      }
    }

    return false;
  }

  /**
   * Answer the dialog the way that dialog takes an answer: see ConversationDialog.press.
   *
   * It was always the option's digit and then Enter, which is right for none of claude's selects
   * as 2.1.332 draws them: a numbered select takes the digit as the choice (measured: the login
   * select moved on at "3"), so the Enter answered whatever came up next - the next question, the
   * next permission prompt - and an unnumbered one (the trust dialog) ignores digits altogether.
   */
  async function choose(option: DialogOption | { key: string }): Promise<void> {
    const dialog = pane.value.dialog || pane.value.picker;
    const chosen = option as DialogOption;
    // Whether the choice reached the pane: then the question is answered (or dismissed), and Next up hears it.
    let pressed = false;
    // Whether the words that followed a denial did not go, which send() has said in `error`.
    let unsaid = false;

    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      // Over the socket whatever the row is, Other, Deny and Escape included: there is no screen to press keys on.
      if (dialog && await (dialog.stepped ? stepAnswer(chosen) : adapterChoose(dialog, chosen)) === 'sent') {
        noteAnswer(dialog, chosen);
        taskDone({ conversation: paneId.value, task: 'answered' });
        canForceSend.value = false;
        error.value = '';
      }

      return;
    }
    try {
      if (chosen.action === 'other') {
        await answerOther(chosen.text || '');
        pressed = true;

        return;
      }
      if (chosen.action === 'deny') {
        await denyAndSay(chosen.text || '');
        unsaid = !!String(chosen.text || '').trim() && !!error.value;
        noteAnswer(dialog, chosen);
        pressed = true;

        return;
      }
      if (chosen.action === 'escape') {
        await escapePane();
        pressed = true;

        return;
      }
      if (!dialog) {
        return;
      }
      if (dialog.press === 'agy') {
        pressed = await agyKeys(dialog, { pick: chosen.key });

        return;
      }
      if ((dialog.press === 'keys' || dialog.press === 'arrows') && chosen.input) {
        // A row that opens a text field in the terminal ("No, keep planning"): the words go in
        // from the box below, and pressing it here would leave the field open and empty.
        pasting.value = 'Type below what should change and send it: it goes back with the plan.';

        return;
      }
      if (dialog.press === 'keys' || dialog.press === 'arrows') {
        await pressChoice(dialog, chosen);
        noteAnswer(dialog, chosen);
        pressed = true;

        return;
      }
      if (dialog.press && !await questionOnScreen()) {
        error.value = '';
        error.value = 'That question is not what the terminal shows right now (not drawn yet, or it has moved on), so nothing was pressed. Look again and choose.';

        return;
      }
      if (dialog.kind === 'review') {
        await keys(chosen.key === 'back' ? 'Left' : 'Enter');
      } else if (dialog.press === 'toggle') {
        await keys(chosen.key);
        notePick(dialog, chosen, true);
      } else if (dialog.press === 'move') {
        await keys(chosen.key);
        await wait(250);
        await keys('Enter');
        notePick(dialog, chosen, false);
        noteAnswer(dialog, chosen);
      } else if (dialog.press === 'pick') {
        if (chosen.input) {
          // "No, keep planning" wants to be told what to change, and the box is where words go.
          pasting.value = 'Type what should change below and send it: it goes back with the plan.';
          setTimeout(() => {
            if (pasting.value.startsWith('Type what should change')) {
              pasting.value = '';
            }
          }, 10000);

          return;
        }
        await keys(chosen.key);
        notePick(dialog, chosen, false);
        noteAnswer(dialog, chosen);
      }
      pressed = true;
    } catch (e: any) {
      pressed = false;
      error.value = '';
      error.value = e.message || String(e);
    } finally {
      if (pressed) {
        taskDone({ conversation: paneId.value, task: 'answered' });
        if (!unsaid) {
          canForceSend.value = false;
          error.value = '';
        }
      }
      setTimeout(() => poll(), 400);
    }
  }

  /**
   * One choice put to a dialog read off the screen, decided against the screen as it is now
   * (choiceKeys). A numbered row's digit is pressed alone; Enter follows only if the same dialog
   * is still up afterwards, which is a select that took the digit as a move. Throws when nothing was chosen.
   */
  async function pressChoice(dialog: ConversationDialog, chosen: DialogOption): Promise<void> {
    const now = await screenNow();
    const plan = choiceKeys(dialog, chosen, now);

    if (!plan) {
      throw new Error('That choice is no longer on the terminal\'s screen, so nothing was pressed. Look again at what it shows now.');
    }
    if (plan.keys.length) {
      await keysInChunks(plan.keys);
    }
    if (plan.confirm) {
      await wait(500);
      const after = await screenNow();

      // Only when the dialog is the same one and the highlight is on the choice: anything else
      // means the digit was taken, and an Enter now would answer whatever came next.
      if (stillShowing(dialog, after) && highlighted(chosen, after)) {
        await keys('Enter');
      }
    } else if (plan.then) {
      // Arrows: Enter once the screen shows them landed on the choice, and not before.
      for (let i = 0; i < 8; i++) {
        await wait(250);
        const after = await screenNow();

        if (stillShowing(dialog, after) && highlighted(chosen, after)) {
          await keys(plan.then);

          return;
        }
      }
      throw new Error('The terminal did not move to that choice, so nothing was chosen. Look at what it shows now.');
    }
  }

  /** agy's keys for an action, from agyDialogKeys and the screen now; nothing when its question is not up. */
  async function agyKeys(dialog: ConversationDialog, action: Record<string, unknown>): Promise<boolean> {
    const list = agyDialogKeys(dialog, action, await screenNow());

    if (!list || !list.length) {
      error.value = '';
      error.value = 'The question is not on the terminal\'s screen right now, so nothing was pressed.';

      return false;
    }
    await keysInChunks(list);

    return true;
  }

  /**
   * Answer a question with the person's own words: the dialog's free-text row ("Type something."
   * in claude, Write-in in agy), the words typed into it, Enter once.
   *
   * What typing in the chat box does while a claude question is open is "Chat about this", which
   * turns the question down to talk it over; this is the other thing a person means, and the
   * dialog has a row for it.
   */
  async function answerOther(text: string): Promise<void> {
    const words = String(text || '').trim();
    const dialog = pane.value.dialog;

    if (!words) {
      throw new Error('Type the answer first.');
    }
    if (!dialog) {
      throw new Error('the question is no longer open');
    }
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      // Said on the socket (adapterChoose), whose line is already in `error` when it did not go.
      if (await adapterChoose(dialog, { key: 'other', label: words, action: 'other', text: words } as DialogOption) === 'failed') {
        throw new Error(error.value);
      }

      return;
    }
    if (dialog.press === 'agy') {
      if (!await agyKeys(dialog, { writeIn: true })) {
        throw dialogRefusalError('The question is not on the terminal\'s screen right now, so nothing was pressed.');
      }
    } else {
      const key = dialog.otherKey || dialog.options.find((o) => o.action === 'other')?.key || '';

      if (!key || !await questionOnScreen()) {
        throw dialogRefusalError('The question is not on the terminal\'s screen yet. Give it a moment and answer again.');
      }
      await keys(key);
    }
    await wait(350);
    await typeText(words);
    await wait(250);
    await keys('Enter');
    if (dialog.id) {
      notePick(dialog, { key: dialog.otherKey || 'other', label: words, selected: true }, false);
    }
  }

  /**
   * Turn a plan down with what should change: its feedback row ("Tell Claude what to change" since
   * 2.1.332, "No, keep planning" before), the words typed into it, Enter once.
   *
   * It was the row's digit and then the ordinary send - which pastes and presses Enter until the
   * composer changes. The dialog has no composer, so the send script refuses it (DIALOG), and the
   * words have to go where the row takes them, as an answer of one's own does (answerOther).
   */
  async function planFeedback(dialog: ConversationDialog, text: string): Promise<void> {
    const row = dialog.options.find((o) => o.input && !o.action);
    const now = await screenNow();

    if (!row || !stillShowing(dialog, now)) {
      throw new Error('the plan\'s choices are not on the terminal\'s screen: answer it there');
    }
    await keys(row.key);
    await wait(400);
    await typeText(text);
    await wait(250);
    await keys('Enter');
  }

  /**
   * Turn a permission down and say what to do instead: Escape (claude's "No", which also stops the
   * turn), then, once the prompt is down, the words as the next message - what the prompt's own
   * "Tab to amend" is for, said with keys that do the same thing in every version.
   */
  async function denyAndSay(text: string): Promise<void> {
    await keys('Escape');
    if (!await waitUntil(() => !pane.value.dialog || pane.value.dialog.type !== 'permission', 12)) {
      throw new Error('the prompt did not close; answer it in the terminal');
    }
    if (String(text || '').trim()) {
      const at = paneId.value;

      while (sending.value) {
        await wait(200);
      }
      if (paneId.value !== at) {
        return leaveWords(at, String(text).trim());
      }
      error.value = '';
      await send(String(text).trim());
    }
  }

  /**
   * Whether the question the card shows is up in the pane, so a key goes to the dialog.
   *
   * The card is drawn from the transcript, which records a question as soon as claude asks it; the
   * terminal draws the dialog a moment later, and a key pressed in between went into the prompt
   * box - a stray digit at the front of the person's next message. And it is the question the
   * card is on: a click made after the terminal moved to the next question (another tab answered,
   * or the terminal did) would answer that one instead. Asked of the screen as it is now, not of
   * the last read, twice before saying no.
   */
  async function questionOnScreen(): Promise<boolean> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return false;
    }
    const card = pane.value.dialog;
    const looks = (text: string) => {
      const question = state.value.question;

      if (card?.fromPane && (card.type === 'survey' || card.type === 'notice')) {
        return surveyOnScreen(card, text);
      }
      if (card?.fromPane) {
        const ask = paneAsk(text);

        return !!ask && (card.kind === 'review' ? ask.review : !ask.review && ask.prompt === card.prompt);
      }
      if (!question) {
        return false;
      }
      if (question.tool === 'ExitPlanMode') {
        // Its choices are read off the pane, so having them there is the dialog being there.
        return !!card && stillShowing(card, text);
      }
      const at = questionStep(question, text);

      if (card?.kind === 'review') {
        return at.review;
      }

      return at.seen && !at.review && (!card?.step || at.index === card.step.at - 1);
    };

    for (let i = 0; i < 2; i++) {
      if (looks(await screenNow())) {
        return true;
      }
      await wait(600);
    }
    await poll();

    return false;
  }

  /** A multi-select's Next, or Submit on the last question: the dialog's Tabs binding. */
  async function nextQuestion(): Promise<void> {
    // A structured question's Next is this page's: its answers go once, after the last (stepAnswer).
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      if (pane.value.dialog?.stepped && pane.value.dialog.next) {
        await choose({
          key: 'next', label: '', selected: false, action: 'next',
        });
      }

      return;
    }
    try {
      const dialog = pane.value.dialog;

      if (dialog?.press === 'agy') {
        await agyKeys(dialog, { next: true });

        return;
      }
      if (!await questionOnScreen()) {
        error.value = 'The question is not on the terminal\'s screen yet. Give it a moment and try again.';

        return;
      }
      await keys('Right');
      // 2.1.339's one multi-select question takes Right as a move to its Submit row, and Enter there
      // submits; with several questions, Right is already the next one.
      await wait(400);
      if (onLastRow(await screenNow())) {
        await keys('Enter');
      }
    } catch (e: any) {
      error.value = e.message || String(e);
    } finally {
      setTimeout(() => poll(), 400);
    }
  }

  /** What was chosen, kept for the review screen and for a multi-select's ticks. */
  function notePick(dialog: ConversationDialog, option: DialogOption, toggle: boolean): void {
    const at = pickKey(dialog.id || '', (dialog.step?.at || 1) - 1);
    const was = picks.value[at] || { labels: [], keys: [] };
    const ticked = toggle
      ? (was.keys.includes(option.key) ? was.keys.filter((k) => k !== option.key) : [...was.keys, option.key])
      : [option.key];
    const labels = ticked.map((k) => (k === option.key ? option.label : dialog.options.find((o) => o.key === k)?.label || k));

    picks.value = { ...picks.value, [at]: { labels, keys: ticked } };
    pane.value = withPlanFile(paneFromState(state.value, paneText.value, picks.value, { entries: entries.value, hook: hook.value, cli: cli.value }));
  }

  /**
   * Say something while claude is asking a question, without it landing in the question.
   *
   * Pasted into the dialog, a message became the free-text answer to whichever question the
   * dialog was on, and every Enter the send then pressed to make sure it went answered the next
   * question with its first option. So it is said the way the dialog itself offers. A question is
   * closed with "Chat about this", which tells claude the person wants to clarify and lists what
   * was asked, and the message follows as an ordinary prompt; a plan is turned down with the
   * message as what to change.
   *
   * @returns 'clarify' when the message is still to be sent as a prompt, 'feedback' when it went
   *   in as the plan's answer, '' when nothing was open.
   */
  async function replyToDialog(text: string): Promise<'' | 'clarify' | 'feedback'> {
    const dialog = pane.value.dialog;
    const question = state.value.question;

    // 2.1.339 has no "Chat about this": Escape declines the question and stops the turn, and the
    // message follows as the next prompt, which is the same conversation by another door.
    if (dialog && dialog.reply === 'clarify' && dialog.cli !== 'agy' && !chatRowOnScreen(paneText.value) && !/review your answers/i.test(paneText.value)) {
      if (!await questionOnScreen()) {
        throw new Error('the question is not on the terminal\'s screen yet; send again in a moment');
      }
      await keys('Escape');
      if (await waitUntil(() => !pane.value.dialog && state.value.phase !== 'question')) {
        return 'clarify';
      }
      throw new Error('the question did not close; answer it above, or in the terminal');
    }
    // Before the transcript has the question: the dialog's own "Chat about this" row, by its key.
    if (dialog?.fromPane && dialog.reply === 'clarify') {
      if (dialog.kind === 'review') {
        await keys('Left');
        await wait(400);
        await poll();
      }
      const key = pane.value.dialog?.chatKey;

      if (!key) {
        throw new Error('the question is not where a message can reach it; answer it above, or in the terminal');
      }
      await keys(key);
      if (await waitUntil(() => !pane.value.dialog)) {
        return 'clarify';
      }
      throw new Error('the question did not close; answer it above, or in the terminal');
    }
    // A plan is turned down with the message as what to change, whether its card came from the
    // transcript or, before the transcript had it, off the screen.
    if (dialog?.reply === 'feedback') {
      await planFeedback(dialog, text);

      return 'feedback';
    }
    if (state.value.phase !== 'question' || !question || !dialog?.reply) {
      return '';
    }
    if (!await questionOnScreen()) {
      throw new Error('the question is not on the terminal\'s screen yet; send again in a moment');
    }
    const questions: any[] = Array.isArray(question.questions) ? question.questions : [];
    let at = questionStep(question, paneText.value);

    if (at.review) {
      // The review screen has no "Chat about this"; the last question does.
      await keys('Left');
      await wait(300);
      at = { index: Math.max(0, questions.length - 1), review: false, seen: false };
    }
    const current = questions[at.index] || {};

    if (isPreviewQuestion(current)) {
      // Here a digit only moves the highlight: to the last option, one down, and Enter.
      await keys(String(current.options.length));
      await wait(200);
      await keys('Down');
      await wait(200);
      await keys('Enter');
    } else {
      await keys(chatAboutKey(current));
    }
    // The message goes in once the dialog has closed: a paste that reached it first would be
    // taken as the answer this is here to avoid.
    if (await waitUntil(() => state.value.phase !== 'question')) {
      return 'clarify';
    }
    throw new Error('the question did not close; answer it above, or in the terminal');
  }

  async function submitCode(): Promise<void> {
    const text = code.value.trim();

    // A login code is typed into the CLI's own screen, which a structured chat does not have.
    if (!text || (typeof isStructuredConversation === 'function' && isStructuredConversation())) {
      return;
    }
    try {
      await say(text);
      code.value = '';
    } catch (e: any) {
      error.value = e.message || String(e);
    }
  }

  /**
   * Interrupt the turn: what the Stop button asks for.
   *
   * Two Escapes and then a poll, rather than the one Escape with no read-back this used to
   * send. Both halves were reasons the button looked broken.
   *
   * One Escape is not reliable. `escapePane` below already sends two, 300ms apart, and it does
   * that because one was not enough to get out of a picker - the same input path, the same
   * pane. A lone `\e` arriving through `tmux send-keys` has to be disambiguated from the start
   * of an escape sequence, and whether it is read as a bare Escape depends on what the terminal
   * is doing when it lands. A second one costs a quarter of a second and removes the question.
   *
   * The poll is the other half. Every other key this sends - `choose`, `escapePane` - asks for
   * a read 400ms later, and this did not, so even a successful interrupt left the shimmer and
   * the Stop button on screen until the 1.5s timer came round, and longer when that tick was
   * skipped because an exec was still in flight. Staying lit after the click is the whole of
   * what "the Stop button doesn't work" looks like from the outside, whether or not the turn
   * actually stopped.
   */
  async function stop(): Promise<void> {
    const waiting = pane.value.dialog?.type === 'permission' ? askCall(pane.value.dialog) : '';

    // Stopped while it asked: its record says so, not that it was answered somewhere else.
    if (waiting && !asks.value[waiting]?.decision) {
      asks.value[waiting] = { ...(asks.value[waiting] || {}), asked: true, stopped: true };
    }
    // Interrupted on the socket, waiting for one to open if it must: never Escape typed at a terminal it does not have.
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return adapterStop();
    }
    try {
      await keys('Escape');
      await new Promise((resolve) => setTimeout(resolve, 250));
      await keys('Escape');
    } catch (e: any) {
      error.value = e.message || String(e);
    }
    setTimeout(() => poll(), 400);
  }

  /**
   * Sign Claude Code in: the sign-in sheet (agent-signin.ts), which runs the CLI's own sign-in and takes the code,
   * rather than /login typed here, which met a conversation that was not ready for it and said so in its own words.
   */
  async function login(): Promise<void> {
    error.value = '';
    await askAgentSignin().catch(() => false);
  }

  /**
   * Cancel the automatic resume after a usage limit: one Escape, which is the terminal's own
   * "esc to cancel" there. Not escapePane's two - the second lands on the prompt once the first
   * has cancelled.
   */
  async function cancelResume(): Promise<void> {
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    try {
      await keys('Escape');
    } catch (e: any) {
      error.value = e.message || String(e);
    }
    setTimeout(() => poll(), 400);
  }

  /** Escape, from a pane a chat cannot draw. The one way out that always exists. */
  async function escapePane(): Promise<void> {
    // Escape is a key for a terminal, which a structured chat does not have; nothing there is a picker to leave.
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    // Cleared optimistically: Escape is what closes a picker, and leaving the warning up until
    // the next poll agrees would be the same "says something untrue" problem in miniature.
    manager.value = '';
    try {
      await keys('Escape');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await keys('Escape');
    } catch (e: any) {
      error.value = e.message || String(e);
    }
    setTimeout(() => poll(), 400);
  }

  /* ── Restarting onto an installed update (chat-restart.mjs) ──────────────────────────────── */

  /** The update the CLI last said it has, kept while a dialog covers the line (latchUpdate). */
  const updateSeen = ref<'' | 'installed' | 'failed'>('');
  /** A restart asked for here: queued for the end of the work, running, or failed, with when. */
  const restart = ref<{ step: '' | 'queued' | 'restarting' | 'failed'; at: number; readyAt: number; error: string }>({ ...RESTART_NONE });
  /** Since when nothing a queued restart waits on has been true, or 0 while something is. */
  let restartQuietSince = 0;
  let restartRecheck: ReturnType<typeof setTimeout> | null = null;

  /** Rest and start are dev-api's, so only a claude pane in the agent pod restarts from here. */
  const canRestart = computed(() => inAgentPod.value && cli.value === 'claude');
  /** What restarting now would drop (restartDrops): unrecorded messages, running background work, a typed box. */
  const restartWouldDrop = computed<string[]>(() => restartDrops({
    queued:  (state.value.queue || []).length,
    pending: pending.value.filter((p: any) => p && !p.failed && !hiddenByTurn(p)).length,
    tasks:   subagents.value.filter((r: any) => r && isLive(r)).length,
    draft:   composerDraft(paneText.value),
  }));
  /** The line ChatPane draws: null for none (claude's line only; agy has no such line). */
  const updateNotice = computed(() => (cli.value === 'claude' ? updateLine({
    update: updateSeen.value, step: restart.value.step, error: restart.value.error, phase: state.value.phase, canRestart: canRestart.value,
  }) : null));

  /**
   * Restart the CLI and come back to this conversation: rest it, start it, and wait for it to take a message. The
   * pane's loop resumes the conversation it recorded, with the `claude` installed now. Never in the middle of a turn: a
   * press that lands in one is a restart for when it is done. Asking first about what it would drop is the caller's.
   */
  async function restartNow(): Promise<void> {
    if (!canRestart.value || restart.value.step === 'restarting') {
      return;
    }
    if (inTurn(state.value.phase)) {
      restart.value = { ...RESTART_NONE, step: 'queued' };

      return;
    }
    const id = paneId.value;

    restart.value = {
      ...RESTART_NONE, step: 'restarting', at: Date.now(),
    };
    try {
      if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
        // Ready is its first state on the socket, not a prompt read off a screen it does not have.
        await restConversation(id);
        await startConversationPane(id);
      } else {
        await restConversation(id);
        await startConversationPane(id);
        await conversationReady(id);
      }
      if (paneId.value === id && restart.value.step === 'restarting') {
        restart.value = { ...restart.value, readyAt: Date.now() };
      }
    } catch (e: any) {
      if (paneId.value === id) {
        restart.value = {
          // A held restart's own line (UP-1), whole: not the second half of "Restart failed".
          ...RESTART_NONE, step: 'failed', at: Date.now(), error: e?.notYet === 'held' ? updateWords('error', e) : restartFailure(e?.message || String(e)),
        };
      }
    }
    setTimeout(() => poll(), 400);
  }

  /** Restart once the turn, its background work and anything queued are done (restartMayRun). */
  function restartWhenDone(): void {
    if (canRestart.value && restart.value.step !== 'restarting') {
      restartQuietSince = 0;
      restart.value = { ...RESTART_NONE, step: 'queued' };
      restartTick();
    }
  }

  function cancelRestart(): void {
    if (restart.value.step === 'queued') {
      restart.value = { ...RESTART_NONE };
    }
  }

  /** On every read and tick: the update seen, the restart's step, and a queued restart run once the work is done (restartLook). */
  function restartTick(): void {
    if (restartRecheck) {
      clearTimeout(restartRecheck);
      restartRecheck = null;
    }
    const look = restartLook({ updateSeen: updateSeen.value, restart: restart.value, quietSince: restartQuietSince }, {
      update:   state.value.update || '',
      composer: paneHasComposer(paneText.value),
      phase:    state.value.phase,
      dialog:   !!pane.value.dialog,
      drops:    restartWouldDrop.value,
      readAt:   Date.parse(polledAt.value) || 0,
      now:      Date.now(),
    });

    updateSeen.value = look.updateSeen as typeof updateSeen.value;
    if (look.restart !== restart.value) {
      restart.value = look.restart as typeof restart.value;
    }
    restartQuietSince = look.quietSince;
    if (look.run) {
      restartNow();
    } else if (look.recheckIn) {
      // Quiet, but not yet for long enough: look again then, whether or not a read lands meanwhile.
      restartRecheck = setTimeout(restartTick, look.recheckIn);
    }
  }

  watch([state, polledAt], restartTick);
  // Another conversation: its own line and nothing asked for this one.
  watch(paneId, () => {
    updateSeen.value = '';
    restart.value = { ...RESTART_NONE };
    restartQuietSince = 0;
  });
  onBeforeUnmount(() => {
    if (restartRecheck) {
      clearTimeout(restartRecheck);
    }
  });

  /**
   * Read back what the terminal printed for a command that prints only there, and show it.
   *
   * These commands open a panel (Settings · Status · Config · Usage · Stats) that stays until
   * Esc. So: wait for the panel to actually be there - a busy session draws it late, and a
   * capture taken early found nothing and left the Esc hitting the prompt instead, which is how
   * the terminal came to be stuck inside the panel - then take its text, close it, and check it
   * closed. The text goes into a panel of its own rather than the log: it is the terminal's
   * answer to a question, not part of the conversation.
   */
  async function echoTerminal(command: string, before: string): Promise<void> {
    const seen = new Set(before.split('\n').map((l) => l.trim()));
    const capture = async () => {
      const after = inAgentPod.value
        ? (await readConversationPlace(paneId.value, 'screen')).text
        : await run(`tmux capture-pane -p -t "=mc-${ paneId.value }:" | tail -n 60`);

      return after.split('\n')
        .map((l) => l.replace(/[│┃]/g, ' ').trimEnd())
        .filter((l) => l.trim() && !seen.has(l.trim()) && !/^\s*❯/.test(l) && !/shift\+tab|esc to interrupt|for shortcuts|bypass permissions/i.test(l) && !/^[\s─╌═┌┐└┘╭╮╰╯▔▁]+$/.test(l));
    };
    let fresh: string[] = [];

    try {
      // Up to six seconds for the panel to draw; a panel is several new lines at once.
      for (let i = 0; i < 12 && fresh.length < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        fresh = await capture();
      }
      // Close it, and make sure it closed: one Esc suffices when the panel is up.
      for (let i = 0; i < 3; i++) {
        await keys('Escape');
        await new Promise((resolve) => setTimeout(resolve, 700));
        const still = await capture();

        if (still.length < 3) {
          break;
        }
      }
    } catch {
      return;
    }
    // Nothing to show, or only the shell complaining (a pod still installing its tools answers
    // "tmux: command not found"): that is an error for the status line, not a panel.
    if (!fresh.length) {
      return;
    }
    if (fresh.length <= 2 && /command not found|No such file|error/i.test(fresh.join('\n'))) {
      error.value = fresh.join(' ');

      return;
    }
    panel.value = { title: command, text: fresh.join('\n') };
  }

  /* ── What it can be set to ────────────────────────────────────────────────────────────────── */

  /**
   * What claude in this pod can be set to, asked of claude itself.
   *
   * One exec for all of it: the help, which carries every value the menus offer; the pane's own
   * argv, the environment and the two settings files, which between them decide what a new session
   * starts on and why (claude's own precedence, see currentModel). What a running conversation is
   * on comes from its transcript; this is the fallback until that says, see chat-model.mjs.
   *
   * Read once at mount and again after a change is applied. Not polled: `claude --help` shells
   * out to the binary, and the poll that keeps the transcript current runs every 1.5 seconds.
   */
  async function readOptions(): Promise<void> {
    const conversation = paneId.value;

    // agy's list is the CLI's, the same for every pane, so it is read once: `agy models` asks Google for it.
    // Only where agents-api can read it: an agy pane is the agent pod's, and nothing here execs for one.
    if (cli.value === 'agy') {
      if (agyFamilies.value.length || !inAgentPod.value) {
        return;
      }
      options.value = { ...noOptions(), failed: false };
      const out = (await readConversationPlace(conversation, 'models').catch(() => ({ text: '', ready: false }))).text;

      if (paneId.value !== conversation) {
        return;
      }
      agyFamilies.value = agyModels(out);
      options.value = { ...noOptions(), read: agyFamilies.value.length > 0, failed: !agyFamilies.value.length };

      return;
    }

    // A read that failed before is a read in progress again: the menu says which.
    options.value = { ...options.value, failed: false };
    const out = await runRead(
      `/options?${ new URLSearchParams({ home: paneHome.value }) }`,
      optionsScript(),
      (text) => text.includes('@@HELP') && text.includes('@@END'),
      30000,
    ).catch(() => '');

    // The answer is about the pane it was asked of, and the view may have moved on since.
    if (paneId.value !== conversation) {
      return;
    }
    options.value = parseOptions(out) || { ...options.value, failed: true };
  }

  /** The MCP servers and whether each answered, read only when the menu is opened. */
  async function readMcp(): Promise<void> {
    mcp.value = { ...mcp.value, loading: true, error: '' };

    try {
      // `mcp list` health-checks every server, which is seconds rather than milliseconds.
      const out = inAgentPod.value ? (await readConversationPlace(paneId.value, 'mcp')).text : await run('claude mcp list 2>&1', 60000);

      mcp.value = {
        read: true, loading: false, servers: parseMcpList(out), error: '',
      };
    } catch (e: any) {
      mcp.value = {
        read: true, loading: false, servers: [], error: e.message || String(e),
      };
    }
  }

  /** The footer as the pane draws it now, for the moment after a change: the chat's own screen moves only with a turn. */
  async function readAgyFooter(conversation: string): Promise<void> {
    if (!inAgentPod.value) {
      return;
    }
    const footer: any = agyFooter((await readConversationPlace(conversation, 'screen')).text);

    if (paneId.value === conversation && footer) {
      agyRead.value = footer;
      agyPicked.value = Object.fromEntries(Object.entries(agyPicked.value).filter(([k, v]) => footer[k] !== v));
    }
  }

  /**
   * agy's model, effort or mode, typed as agy's own commands: `/model <id>` (the family at the effort on
   * screen, or medium), `/effort <level>`, and Shift+Tab round its modes to the one asked for.
   */
  async function applyAgyOption(kind: 'model' | 'effort' | 'mode', value: string): Promise<void> {
    // agy's own commands typed into its screen: a structured agy changes these on the socket (applyOption).
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    const conversation = paneId.value;
    const now: any = agyNow.value;
    const family = agyFamilies.value.find((f) => f.name === value);
    const command = kind === 'model' ? `/model ${ agyModelId(family, agyPicked.value.effort || now?.effort || '') }` : `/effort ${ value }`;
    const keysFor = kind === 'mode' ? agyModeKeys(now?.mode || '', value) : [];

    if ((kind === 'model' && !family) || (kind !== 'mode' && !isSafeOptionValue(command.split(' ')[1] || '')) || (kind === 'mode' && !now)) {
      error.value = kind === 'mode' ? 'The mode is not on screen yet to step from.' : `${ value } is not one of Antigravity's choices`;

      return;
    }
    optionBusy.value = kind;
    agyPicked.value = { ...agyPicked.value, [kind]: value };

    try {
      if (!attached.value) {
        await start();
        if (paneId.value !== conversation) {
          return;
        }
      }
      if (kind === 'mode') {
        if (keysFor.length) {
          await keys(...keysFor);
        }
      } else {
        await say(command);
      }
      error.value = '';
      // Twice: a model change redraws the footer at once, an effort can wait for the next frame.
      setTimeout(() => readAgyFooter(conversation).catch(() => {}), 1200);
      setTimeout(() => readAgyFooter(conversation).catch(() => {}), 4000);
    } catch (e: any) {
      if (paneId.value === conversation) {
        agyPicked.value = Object.fromEntries(Object.entries(agyPicked.value).filter(([k]) => k !== kind));
        error.value = e.message || String(e);
      }
    } finally {
      optionBusy.value = '';
    }
  }

  /**
   * Change one of them, by typing claude's own command into the pane.
   *
   * Through claude rather than by writing its settings file, because claude is running: the
   * command changes the conversation that is open, and claude persists the choice itself where it
   * persists one. A settings file written underneath a live session would be read by the next one
   * and not by this one, which is the opposite of what the menu appears to promise.
   */
  async function applyOption(kind: 'model' | 'effort' | 'mode', value: string): Promise<void> {
    // set_model and set_mode on the socket (adapterOption), never `/model` typed in.
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return adapterOption(kind, value);
    }
    if (cli.value === 'agy') {
      return applyAgyOption(kind, value);
    }
    if (kind === 'mode') {
      return;
    }
    if (!isSafeOptionValue(value)) {
      error.value = `${ value } is not a value this can send`;

      return;
    }

    optionBusy.value = kind;
    const conversation = paneId.value;

    // Before it is sent, so the marks are from before anything it causes. Not written to `options`:
    // the re-read below is settings, which would put the old value back.
    picked.value = { ...picked.value, [kind]: pickedChoice(kind, value, state.value) };

    try {
      if (!attached.value) {
        await start();
        // Starting takes seconds, and the view can have moved to another conversation meanwhile:
        // this command was not for that one. say() reads the pane before its first await.
        if (paneId.value !== conversation) {
          return;
        }
      }
      await say(`/${ kind } ${ value }`);
      error.value = '';
      setTimeout(() => readOptions().catch(() => {}), 2500);
    } catch (e: any) {
      // Only this choice, and only if this is still its conversation: `picked` was reset otherwise.
      if (paneId.value === conversation) {
        picked.value = { ...picked.value, [kind]: null };
        error.value = e.message || String(e);
      }
    } finally {
      optionBusy.value = '';
      poll();
    }
  }

  /**
   * Open one of claude's own managers.
   *
   * `/permissions`, `/mcp`, `/memory` and the rest are full-screen pickers - keyboard-driven
   * terminal UIs, not prompts with options in them. No chat can draw one, so the caller's job
   * after this resolves is to put the person where it can be used, which is the terminal.
   */
  async function openManager(command: string): Promise<void> {
    // A manager is a terminal's full-screen picker, and a structured chat has no terminal to open it in (P6 brings
    // Customize back for it).
    if (typeof isStructuredConversation === 'function' && isStructuredConversation()) {
      return;
    }
    optionBusy.value = command;

    try {
      if (!attached.value) {
        await start();
      }
      await say(`/${ command }`);
      error.value = '';
      manager.value = command;
    } catch (e: any) {
      error.value = e.message || String(e);
    } finally {
      optionBusy.value = '';
      poll();
    }
  }

  /**
   * Whether claude thinks before answering, read from and written to the pane's own
   * settings.json - the same key /config's "Thinking mode" flips. claude reads it at the start of
   * each turn, so the change applies to the next message.
   */
  async function readThinking(): Promise<void> {
    try {
      const out = await runRead(
        `/thinking?${ new URLSearchParams({ home: paneHome.value }) }`,
        thinkingScript(),
        (text) => /^(on|off)$/m.test(text),
      );

      thinking.value = !/off/.test(out);
    } catch {
      thinking.value = null;
    }
  }

  async function toggleThinking(): Promise<void> {
    const next = !thinking.value;

    optionBusy.value = 'thinking';
    try {
      if (inAgentPod.value) {
        await setConversationThinking(paneId.value, next);
      } else {
        await run(`node -e "const f=process.env.HOME+'/.claude/settings.json';const fs=require('fs');const s=JSON.parse(fs.readFileSync(f,'utf8'));s.alwaysThinkingEnabled=${ next ? 'true' : 'false' };fs.writeFileSync(f,JSON.stringify(s,null,2)+'\\n')"`);
      }
      thinking.value = next;
    } catch (e: any) {
      error.value = e.message || String(e);
    } finally {
      optionBusy.value = '';
    }
  }

  /**
   * The commands that are files in this pod: the project's, the user's, and the skills.
   *
   * `.claude/commands/<name>.md` is a command called `/<name>`; a directory under it is a
   * namespace, which claude spells `/<dir>:<name>`. A skill is invoked the same way by its
   * directory name. Read once, at mount, because these change when somebody edits the tree and
   * not while a message is being typed.
   */
  async function readCommands(): Promise<void> {
    const out = await runRead(
      `/commands?${ new URLSearchParams({ home: paneHome.value }) }`,
      commandsScript(),
      (text) => text.includes('@@END'),
      15000,
    ).catch(() => null);

    // Not read: the commands it had stay offered, rather than the menu emptying until the next read.
    if (out === null) {
      return;
    }
    const seen = new Set<string>();
    const found: ChatCommand[] = [];

    for (const line of String(out).split('\n')) {
      const cmd = /^CMD (.*\/commands\/(.*)\.md)\s*$/.exec(line);
      const skill = /^SKILL .*\/skills\/([^/]+)\/SKILL\.md\s*$/.exec(line);

      if (cli.value === 'agy' && (cmd || (skill && skill[1] === 'my-text-unslop'))) {
        continue;
      }
      const name = cmd ? `/${ cmd[2].replace(/\//g, ':') }` : (skill ? `/${ skill[1] }` : '');

      if (!name || seen.has(name)) {
        continue;
      }
      seen.add(name);
      found.push({
        name, help: cmd ? 'this pod’s own command' : 'skill', source: cmd ? 'command' : 'skill', path: (cmd ? cmd[1] : line.replace(/^SKILL /, '')).trim(),
      });
    }

    custom.value = found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What a skill or command does, from the first lines of its file. Cached by the caller. */
  async function readAbout(command: ChatCommand): Promise<string> {
    if (!command.path) {
      return '';
    }
    const about = inAgentPod.value
      ? await readConversationPlace(paneId.value, 'command', { path: command.path }).then((read) => read.text, () => '')
      : await run(`sed -n '1,40p' ${ JSON.stringify(command.path) } 2>/dev/null`, 10000).catch(() => '');

    return (/^description:\s*(.+)$/m.exec(String(about))?.[1]
      || String(about).split('\n').map((l) => l.trim()).find((l) => l && !/^(---|#|name:|allowed-tools:)/.test(l))
      || 'No description in the file.').trim();
  }

  /** The checkout's files: what git tracks plus what it has not been told to ignore. */
  async function readFiles(): Promise<string[]> {
    const out = inAgentPod.value ? (await readConversationPlace(paneId.value, 'files')).text : await run(`cd ${ JSON.stringify(workdir.value) } && (git ls-files --cached --others --exclude-standard 2>/dev/null || find . -type f -not -path '*/node_modules/*' -not -path '*/.git/*' | sed 's|^./||') | head -n 4000`, 30000);

    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  }

  /* ── Files a message names ────────────────────────────────────────────────────────────────── */

  /**
   * Where the files a message names live: the pod the pane runs in. For a pane in another pod
   * (kubectl prefix) that pod is looked up by the label its Deployment gives it; the viewer and
   * the thumbnails then read it directly, with the same session that reads this one.
   */
  async function mediaTarget(): Promise<PodTarget | null> {
    if (media.value) {
      return media.value;
    }
    const pod = await locatePod();

    if (!pod) {
      return null;
    }
    if (prefix.value.length) {
      // The last `-n` and `-c`: kubectl's own. The wrapper before it is a `sh -c` of its own.
      const ns = prefix.value[prefix.value.lastIndexOf('-n') + 1];
      const container = prefix.value[prefix.value.lastIndexOf('-c') + 1] || 'workspace';
      const k = prefix.value.findIndex((a) => a === 'kubectl');
      const list = [...prefix.value.slice(0, k + 1), 'get', 'pods', '-n', ns, '-l', `app=${ ns }`, '--field-selector=status.phase=Running', '-o', 'jsonpath={.items[0].metadata.name}'];
      const name = (await podExecOnce(pod, list, 15000, from.value.container, from.value.namespace)).trim();

      if (!name) {
        return null;
      }
      media.value = {
        pod: name, container, namespace: ns, home: paneHome.value,
      };
    } else {
      media.value = {
        pod, container: from.value.container, namespace: from.value.namespace, home: paneHome.value,
      };
    }

    return media.value;
  }

  /** A thumbnail for one path: a data URL, 'missing', or 'large'. Cached, so a repeat is free. */
  async function thumbFor(path: string): Promise<string> {
    const cached = thumbs.value[path];

    if (cached && cached !== 'missing') {
      return cached;
    }
    let data = 'missing';
    let confirmed = false;

    if (inAgentPod.value) {
      try {
        const got = await devFetch(`${ DEV_API }/system/fs/file?path=${ encodeURIComponent(path) }`, { timeoutMs: 10_000 });

        if (got?.kind === 'file' && got?.base64) {
          const ext = (path.split('.').pop() || '').toLowerCase();

          data = `data:${ MIME[ext] || 'image/png' };base64,${ got.base64 }`;
          thumbs.value = { ...thumbs.value, [path]: data };

          return data;
        }
        if (got?.kind === 'none' || got?.kind === 'dir') {
          thumbs.value = { ...thumbs.value, [path]: 'missing' };

          return 'missing';
        }
      } catch { /* fall through to pod exec fallback */ }
    }

    try {
      const target = await mediaTarget();

      if (target) {
        const stat = await statPodPath(target, path);

        confirmed = true;
        if (stat.kind === 'file' && (stat as any).size > 0 && (stat as any).size <= THUMB_MAX) {
          const ext = (path.split('.').pop() || '').toLowerCase();

          data = `data:${ MIME[ext] || 'image/png' };base64,${ await readPodFileBase64(target as PodTarget, path) }`;
        } else if (stat.kind === 'file') {
          data = 'large';
        }
      }
    } catch { /* transient pod lookup / exec error: do not poison cache */ }
    if (data !== 'missing' || confirmed) {
      thumbs.value = { ...thumbs.value, [path]: data };
    }

    return data;
  }

  /** Whether a path a message names is still there, for the host that is about to open it. */
  async function pathExists(path: string): Promise<boolean> {
    const target = await mediaTarget();
    const stat = target ? await statPodPath(target, path) : { kind: 'none' };

    return stat.kind !== 'none';
  }

  /* ── Attachments ──────────────────────────────────────────────────────────────────────────── */

  /**
   * Attach an image: the picture goes in the box now, the bytes go to the pod behind it.
   *
   * The path is decided here rather than after the upload, which is what makes this possible -
   * it is a timestamp and an extension, both known the moment the file arrives. So pasting a
   * screenshot puts its thumbnail in the box immediately, standing for `/workspace/.images/2026-…png`,
   * and you carry on typing the sentence around it. A pane in the agent pod takes the bytes in one request through
   * dev-api, up to IMAGE_MAX, which is why a big one is made a JPEG first (fitImage); a pane in
   * another pod still takes them by exec, in chunks.
   *
   * The upload is registered in `uploads`, and `send()` waits on those and only those - so the
   * wait happens once, at the point it actually matters, and only if the upload has not finished
   * by then. It usually has, because typing the rest of the message takes longer.
   */
  function attachImage(
    blob: File | Blob | null,
    opts?: { filename?: string; raw?: boolean; insertInDraft?: boolean; onUploaded?: (path: string) => void },
  ): Promise<void> {
    if (!blob) {
      return Promise.resolve();
    }

    const insertInDraft = opts?.insertInDraft !== false;
    const rawMode = Boolean(opts?.raw);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const original = (blob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '');
    // Naming the file before the bytes have been read means predicting what fitImage will do with
    // them, so the decision moves here and fitImage is told rather than asked. Only the rare
    // failure below can make this wrong, and it repairs itself.
    const converting = !rawMode && blob.size >= 150_000 && typeof createImageBitmap === 'function';
    const fileName = opts?.filename || `${ stamp }.${ converting ? 'jpg' : original }`;
    let path = imagePathFor(from.value.imageDir || '/workspace/.images', from.value.session, fileName);
    /*
     * In the box before a byte has moved, as one character that the box draws as the picture and
     * send() writes out as its path (draft-images.mjs), so it reads as what it is and one Backspace
     * takes it away. With every character taken, the path itself, as it used to be.
     */
    const mark = freeImageChar(draft.value, draftImages.value);
    // The path moving after it was put in: the character's entry, or the text when there was none.
    const rename = (to: string) => {
      if (insertInDraft) {
        if (mark) {
          draftImages.value = { ...draftImages.value, [mark]: { url: draftImages.value[mark]?.url || '', path: to } };
        } else {
          draft.value = draft.value.split(path).join(to);
        }
      }
      path = to;
    };

    if (insertInDraft) {
      if (mark) {
        draftImages.value = { ...draftImages.value, [mark]: { path, url: typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '' } };
      }
      draft.value = `${ draft.value }${ draft.value && !draft.value.endsWith(' ') ? ' ' : '' }${ mark || path } `;
    }

    const upload: Promise<void> = (async() => {
      try {
        let bytes: Uint8Array;

        if (rawMode) {
          bytes = new Uint8Array(await blob.arrayBuffer());
        } else {
          const { bytes: fittedBytes, extension } = await fitImage(blob, converting);

          bytes = fittedBytes;
          // The conversion was meant to happen and could not - a decoder that threw, or a JPEG
          // that came out bigger than the PNG. The name is already in somebody's message, so the
          // name is what moves: the file is written under its true extension and the text is
          // corrected in place.
          if (extension !== path.split('.').pop()) {
            rename(path.replace(/\.[^.]+$/, `.${ extension }`));
          }
        }
        if (inAgentPod.value) {
          pasting.value = rawMode ? 'Attaching the file' : 'Attaching the image';
          const written = rawMode
            ? await writeConversationAttachment(paneId.value, path.split('/').pop() || '', bytes)
            : await writeConversationImage(paneId.value, path.split('/').pop() || '', bytes);

          // Where agents-api put it is the conversation's own image directory, which is where the
          // path in the box already says unless this pane was told of another: the box follows.
          if (written !== path) {
            rename(written);
          }
          opts?.onUploaded?.(path);

          return;
        }
        let binary = '';

        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        const encoded = btoa(binary);

        await run(`mkdir -p "$(dirname '${ path }')" && : > '${ path }.b64'`);
        for (let i = 0; i < encoded.length; i += CHUNK) {
          pasting.value = `Attaching the ${ rawMode ? 'file' : 'image' } (${ Math.round((i / encoded.length) * 100) }%)`;
          await run(`printf %s '${ encoded.slice(i, i + CHUNK) }' >> '${ path }.b64'`);
        }
        const out = await run(`base64 -d '${ path }.b64' > '${ path }' && rm -f '${ path }.b64' && wc -c < '${ path }'`);

        if (!parseInt(out.trim(), 10)) {
          throw new Error(`the ${ rawMode ? 'file' : 'image' } did not land in ${ from.value.label || 'the agent' }`);
        }
        opts?.onUploaded?.(path);
      } catch (e: any) {
        // Said, and not silently: the path is already in the message, so a failure here is a
        // message about to be sent that names a file which is not there.
        error.value = '';
        error.value = `${ path } could not be attached: ${ e.message || e }`;
        if (!insertInDraft) {
          throw e;
        }
      } finally {
        uploads.value = uploads.value.filter((u) => u !== upload);
        if (!uploads.value.length) {
          pasting.value = '';
        }
      }
    })();

    uploads.value = [...uploads.value, upload];

    return upload;
  }

  /** Upload a hook attachment (image or text/JSON/SVG up to 5 MiB) without inserting it into the draft. */
  async function uploadAttachment(
    blob: Blob,
    safeName: string,
    meta?: { isImage?: boolean },
  ): Promise<{ path: string; url: string }> {
    let uploadedPath = '';

    await attachImage(blob, {
      filename:      safeName,
      raw:           meta ? !meta.isImage : false,
      insertInDraft: false,
      onUploaded:    (p: string) => {
        uploadedPath = p;
      },
    });
    const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '';

    return { path: uploadedPath, url };
  }

  /** Read a workspace/pod file path as a displayable data URL for conversation hooks. */
  async function readHookFileUrl(filePath: string): Promise<string> {
    if (filePath.startsWith('data:') || filePath.startsWith('blob:')) {
      return filePath;
    }
    const thumb = await thumbFor(filePath);

    if (thumb && thumb.startsWith('data:')) {
      return thumb;
    }
    if (thumb === 'large') {
      try {
        const target = await mediaTarget();
        const stat = target ? await statPodPath(target, filePath) : { kind: 'none', size: 0 };

        if (stat.kind === 'file' && (stat as any).size > 0 && (stat as any).size <= 5_000_000) {
          const ext = (filePath.split('.').pop() || '').toLowerCase();

          return `data:${ MIME[ext] || 'image/png' };base64,${ await readPodFileBase64(target as PodTarget, filePath) }`;
        }
      } catch {
        return '';
      }
    }

    return '';
  }

  /** Construct the frozen `HookConversationContext` handle for chat hooks in this conversation. */
  function hookContext(openModal?: (opts: HookConversationModalOptions) => Promise<unknown>): HookConversationContext {
    return createHookConversationContext({
      getId:        () => paneId.value,
      getWorkspace: () => conversationProject(paneId.value) || '',
      getCli:       () => cli.value,
      isBusy:       () => working.value,
      visitGate:    pageVisit(),
      uploadAttachment,
      readFileUrl:  readHookFileUrl,
      openModal,
      sendMessage:  async(text: string, opts?: { draftOnly?: boolean }) => {
        if (opts?.draftOnly) {
          draft.value = draft.value ? `${ draft.value.trimEnd() }\n${ text }` : text;

          return true;
        }
        const prev = draft.value;

        draft.value = prev ? `${ prev.trimEnd() }\n${ text }` : text;
        await send();

        return !secretWarning.value && !error.value;
      },
    }) as HookConversationContext;
  }

  /* ── What it has cost ─────────────────────────────────────────────────────────────────────── */

  /*
   * What this session has cost so far, for the line under the conversation, or null.
   *
   * The transcript's `cost-state` is the CLI's figure as of its last flush (an exit, a resume), so a
   * conversation that has run since it started had none and showed no cost, and the rest showed an
   * old one. agents-api keeps each pane's running total from claude's status line, which dev-api's
   * document carries; the chat shows the larger of the two, since both are this session's and a
   * session's cost only grows. The list itself is heard at the end of the setup (onConversations, below).
   */
  let costFloorPane = '';
  let costFloorUsd = 0;
  const sessionCost = computed<number | null>(() => {
    const row = (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value);
    // An ended row is of the last conversation to have this id, and so is a floor from before the row's `born` moved.
    const listed = row && row.state !== 'gone';
    const currentPane = `${ paneId.value || '' }|${ listed ? row.born || '' : '' }`;

    if (currentPane !== costFloorPane) {
      costFloorPane = currentPane;
      costFloorUsd = 0;
    }
    const raw = chatCost(
      listed ? conversationCostIn(heardList.value, paneId.value) : null,
      state.value?.cost?.totalCostUSD,
    );

    if (raw !== null && raw > costFloorUsd) {
      costFloorUsd = raw;
    }

    return costFloorUsd > 0 ? costFloorUsd : raw;
  });

  /* ── The push ───────────────────────────────────────────────────────────────────────────── */

  /*
   * An open chat, pushed rather than asked for (step A5c of the data-model refactor).
   *
   * The chat read by asking every 1.5 seconds: `/agents-api/chat` through dev-api, about forty
   * requests a minute per open chat, and dev-api made the same forty to agents-api, to learn in
   * nearly all of them that nothing had changed - and a line claude wrote showed up to 1.5 seconds
   * later. Now a chat in the agent pod opens one socket (`/conversations/{id}/chat` on dev-api,
   * passed through to agents-api), and agents-api runs the same read when the transcript, the hook's
   * file or the pane changes and sends it: an idle chat costs the socket and nothing else, and a new
   * line is on its way within a few tens of milliseconds of being written.
   *
   * The view still holds the offsets. agents-api reads on from where it last sent and says where each
   * read was asked from; one that does not join what is held is not added (absorb), and the push is
   * asked to read from the view's offsets instead (`resync`). A socket that drops is opened again from
   * the view's offsets, so nothing is missed and nothing is drawn twice.
   *
   * A hidden tab holds no socket and does no timed work: it closes the push and opens it again when
   * it is shown, and the first read from the offsets it held catches it up. While there is no socket -
   * a dev-api or an agents-api from before this, a rollout, a pod following its most chats - the chat
   * reads by asking as it did, and opens the push again after a wait that doubles (chatSocketRetry).
   *
   * Since step C5 the push opens through ui-aggregator-api (`streams/chat/proxy`, the same route after
   * it), which carries the person to dev-api. A socket through it that closes without opening is
   * followed by one GET of its path (ui-aggregator-stream.mjs); only a 404 or a 503 nobody marked, the
   * aggregator absent, opens that push by dev-api's service proxy instead, at once. Every other open,
   * and every push that opened and dropped, is on the aggregator's road.
   */
  const pushed = ref(false);
  /** When `error` was last said: why a send or a choice failed is there to read a while, whatever reads land meanwhile. */
  let errorAt = 0;
  const ERROR_SHOWN_MS = 10_000;

  watch(error, () => {
    errorAt = Date.now();
  }, { flush: 'sync' });

  /** A read of a terminal's chat landed: what an action before it said goes, unless Send anyway is still offered with it. */
  function clearOldError(): void {
    if (!canForceSend.value && !forcing.value && Date.now() - errorAt > ERROR_SHOWN_MS) {
      error.value = '';
    }
  }
  /** Transient WebSocket drop after an active session was established; holds transcript & draft in place. */
  const reconnecting = ref(false);
  /** True when reconnect retries have not recovered after 10s, offering a manual "Retry now" link. */
  const reconnectFailed = ref(false);
  const RECONNECT_FAIL_MS = 10_000;
  let reconnectFailTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Whether a state has been heard since this chat began reading: until then a structured chat is connecting (M3),
   * said a second in (`connectDue`) so a socket that opens at once never flashes the word.
   */
  const stateHeard = ref(false);
  const connectDue = ref(false);
  const CONNECTING_SHOWN_MS = 1_000;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  /** How long a structured Stop, answer or model change waits for a socket before it says it is not connected. */
  const COMMAND_SOCKET_MS = 10_000;
  /**
   * How long a message on the socket waits for its ack. Not the 10 s every other command has: the ack comes once the CLI
   * has the turn, which after an idle close is a start, and agy's load alone can take 25 s. Past this the socket is
   * taken for lost, and the message goes again after the next open.
   */
  const SEND_TURN_ACK_MS = 45_000;
  /** A structured Stop, or an answer, waiting on the socket: what its control shows at once, and what a second press finds. */
  const stopping = ref(false);
  const answering = ref(false);
  /** The held messages going out, one at a time, and whether this socket has said where the conversation is yet. */
  let draining = false;
  let stateSinceOpen = false;
  /** Commands waiting for the socket to open (socketWithin). */
  const socketWaiters = new Set<() => void>();
  /** Sends waiting to learn the road (roadKnown), and whether this conversation's socket has sent a pane's read. */
  const roadWaiters = new Set<() => void>();
  let readHeard = false;
  /** What the agents-api behind this socket says it does (`features` on its frames): a warm only for one that says `warm`. */
  let socketFeatures = new Set<string>();
  /**
   * A resting chat warmed for its owner (CC-4): at most once a rest, wanted again after an open while the box has focus
   * or text, and why it did not start (ST-9, or ST-7 for agy's failed reopen), which is never an error line.
   */
  let warmedThisRest = false;
  let warmWanted = false;
  let composerFocused = false;
  let liveSinceRest = false;
  const warmFailed = ref<{ code: string } | null>(null);
  /** A warm's ack: a cold agy start with a long transcript to load is well past the 10 s other commands get. */
  const WARM_ACK_MS = 60_000;
  /** When waking this conversation began (a warm, or a message to it at rest), and whether a message waited on it (ST-5, ST-8s). */
  let wakeSince = 0;
  let wokeWithMessage = false;
  /** A message sent to it at rest or waking whose ack has not come: the wake is over when the CLI has it, not before. */
  let wakeAwaitsAck = false;
  const WAKING_WORDS = 'Waking this conversation…';
  /**
   * Active transport mode for this conversation: `'tmux'` (default legacy) or a structured adapter (`'acp'` / `'stream-json'`).
   * Structured from the start when the host knows it is: a chat that began on tmux would draw the terminal switch first.
   */
  const adapterMode = ref<'tmux' | 'acp' | 'stream-json'>(adapterAtStart());
  let adapterSnapshot: any = null;
  /** The turns as this socket last had them, and whether agents-api has been told it may send only the changed ones. */
  let heardTurns: any[] = [];
  let joins = false;
  const worked = new WeakMap<object, ChatMessage>();
  const adapterAcks = new Map<string, { resolve: (frame: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let socket: WebSocket | null = null;
  /** The last ask sent over the push, and what waits on each one's answer. */
  let asked = 0;
  const answers = new Map<number, () => void>();
  /** The resync in flight: frames that do not join, arriving behind it, ask once between them. */
  let resyncing = 0;
  let openedAt = 0;
  let heardAt = 0;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The refusal heard before the last close, which says how long to wait before opening it again. */
  let refused: any = null;
  /** A conversation the push said no to for good (an ask it cannot take): read by asking while it is shown. */
  let refusedFor = '';
  /**
   * The road the next push opens on (C5): ui-aggregator-api's, unless the open before learned it is
   * absent, and why; and the open push's own road, address and whether it opened, for when it closes.
   */
  let road: 'ui-aggregator-api' | 'dev-api' = 'ui-aggregator-api';
  let roadWhy = '';
  let socketRoad: 'ui-aggregator-api' | 'dev-api' = road;
  let socketUrl = '';
  let socketOpened = false;
  /** Asking why a push through the aggregator did not open: nothing else is opened meanwhile. */
  let probing = false;

  /** The adapter the host says this conversation runs on, or tmux when it says none. */
  function adapterAtStart(): 'tmux' | 'acp' | 'stream-json' {
    const given = typeof from !== 'undefined' ? from.value?.adapter : '';

    return given === 'acp' || given === 'stream-json' ? given : 'tmux';
  }

  /**
   * The adapter the conversation itself was written with (`<id>.adapter`), as the page knows it: the listing's row,
   * which names it when it is structured, else the answer dev-api gave when this tab made it. Never what the page would
   * prefer: agents-api takes the socket's word over the flag, and a word that differed would turn a conversation that
   * has run in tmux into a structured one. '' when the page does not know, and agents-api reads the flag itself.
   */
  function ownAdapter(id: string): string {
    const row = typeof heardList !== 'undefined' ? (heardList.value?.conversations || []).find((c: any) => c?.id === id) : null;

    // What this tab's own start of it ran (B3), for a row that names nothing yet: agents-api's word, not a preference.
    const started = typeof startedAdapter === 'function' ? startedAdapter(id) : '';

    if (row) {
      return String(row.adapter || '') || started;
    }

    return (typeof conversationLaunch === 'function' && conversationLaunch(id)?.adapter) || started;
  }

  /** Whether this conversation runs over a structured adapter rather than tmux scraping. */
  function isStructuredConversation(): boolean {
    if (adapterMode.value !== 'tmux') {
      return true;
    }
    const fromAdapter = typeof from !== 'undefined' ? from.value?.adapter : '';

    if (fromAdapter && fromAdapter !== 'tmux') {
      return true;
    }
    // The listing's flag, else the one this tab made it with: a send before either the listing or the first frame
    // arrives must not take the pane's road (a wake that waits a minute for a pane that never comes).
    const own = typeof ownAdapter === 'function' ? ownAdapter(paneId.value) : '';

    return Boolean(own && own !== 'tmux');
  }

  /** Mark a previously-live conversation as transiently reconnecting and arm the 10s stalled notice. */
  function startReconnecting(): void {
    reconnecting.value = true;
    armStalled();
  }

  /** The 10 s after which connecting or reconnecting is said as still connecting (ST-3), with Retry now. */
  function armStalled(): void {
    if (!reconnectFailTimer) {
      reconnectFailTimer = setTimeout(() => {
        reconnectFailTimer = null;
        if (reconnecting.value || stillConnecting()) {
          reconnectFailed.value = true;
        }
      }, RECONNECT_FAIL_MS);
    }
  }

  /** A structured chat that has heard no state yet: connecting, whatever the socket's frames before it say. */
  function stillConnecting(): boolean {
    return !stateHeard.value && isStructuredConversation();
  }

  /** A structured chat begins connecting: said a second from now, and still connecting ten seconds on. */
  function startConnecting(): void {
    if (!stillConnecting()) {
      return;
    }
    if (!connectDue.value && !connectTimer) {
      connectTimer = setTimeout(() => {
        connectTimer = null;
        connectDue.value = true;
      }, CONNECTING_SHOWN_MS);
    }
    armStalled();
  }

  /** Another conversation in this view: nothing heard of it yet, nothing said about connecting to it, nothing warmed. */
  function resetConnecting(): void {
    readHeard = false;
    warmedThisRest = false;
    warmWanted = false;
    liveSinceRest = false;
    warmFailed.value = null;
    wakeSince = 0;
    wokeWithMessage = false;
    wakeAwaitsAck = false;
    stateHeard.value = false;
    connectDue.value = false;
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    reconnectFailed.value = false;
    if (reconnectFailTimer) {
      clearTimeout(reconnectFailTimer);
      reconnectFailTimer = null;
    }
  }

  /**
   * Clear reconnecting indicators once a live frame arrives or the view unfollows. A chat still connecting keeps its
   * stall clock: a beat says the socket is open, not that the conversation has said where it is.
   */
  function clearReconnecting(): void {
    reconnecting.value = false;
    if (stillConnecting() && inView()) {
      return;
    }
    reconnectFailed.value = false;
    if (reconnectFailTimer) {
      clearTimeout(reconnectFailTimer);
      reconnectFailTimer = null;
    }
  }

  /** Retry the chat WebSocket immediately from the "Retry now" link. */
  function retryReconnect(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    attempts = 0;
    refused = null;
    reconnectFailed.value = false;
    if (reconnectFailTimer) {
      clearTimeout(reconnectFailTimer);
      reconnectFailTimer = null;
    }
    if (reconnecting.value) {
      startReconnecting();
    } else {
      startConnecting();
    }
    follow();
  }

  function inView(): boolean {
    return typeof document === 'undefined' || !document.hidden;
  }

  /** The view is gone (onBeforeUnmount): no socket from here on, bar for a send that was on its way as it went. */
  let ended = false;
  /** Another view of the conversation has opened since: what was held here, and what is kept, are that one's (takeOver). */
  let handed = false;
  /** A closed view's messages, and the draft it left: whatever else is kept since is another view's or tab's. */
  let leftKeys = new Set<string>();
  let leftDraft = '';
  /** A closed view waits this long for a socket that says nothing, and then leaves its messages for the next view. */
  let leftTimer: ReturnType<typeof setTimeout> | null = null;
  let waitedOut = false;

  /** Whether this chat is to be pushed now: a pane agents-api reads, read at all, in front of somebody. */
  function pushable(): boolean {
    return !handed && (!ended || sending.value) && inAgentPod.value && enabled.value && inView() && typeof WebSocket !== 'undefined' && refusedFor !== paneId.value;
  }

  /** What a send waited on came after its conversation left this view, or another view of it opened. */
  function movedOn(at: string): boolean {
    return handed || paneId.value !== at;
  }

  /** A closed view's box is not its own any more: words that did not go stay in the log, not over what is typed there. */
  function boxTaken(): boolean {
    return ended && (handed || readDraft(paneId.value) !== leftDraft);
  }

  /** Words that did not go, in the box of the conversation they were for. */
  function leaveWords(id: string, words: string): void {
    writeDraft(id, [readDraft(id), words].filter((t) => t.trim()).join('\n'));
  }

  /** What a closed view still has, kept as it changes, which no watcher does any more. Only its own: see `leftKeys`. */
  function keepLeft(): void {
    const id = paneId.value;

    if (!ended || handed || !id) {
      return;
    }
    for (const p of pending.value) {
      leftKeys.add(p.key);
    }
    writeSending(id, [...readSending(id).filter((p: any) => !leftKeys.has(p?.key)), ...pending.value]);
    if (readDraft(id) === leftDraft) {
      keepDraft(id);
      leftDraft = readDraft(id);
    }
  }

  /**
   * Where a closed view is with what it was sending: kept at every step, and its socket closed once nothing is on its
   * way. A message the socket is opening for goes now, if it opens in time; one still held goes with the next view.
   */
  function settleEnded(): void {
    if (!ended) {
      return;
    }
    keepLeft();
    if (draining || (sending.value && !handed)) {
      return;
    }
    if (!handed && !waitedOut && socket && heldCount.value) {
      leftTimer ||= setTimeout(stopWaiting, CHAT_SOCKET_OPEN_MS);

      return;
    }
    if (leftTimer) {
      clearTimeout(leftTimer);
      leftTimer = null;
    }
    leaving.get(paneId.value)?.delete(handOver);
    unfollow();
  }

  /** A closed view's socket said nothing in time, or that it cannot: its messages wait for the next view. */
  function stopWaiting(): void {
    waitedOut = ended;
    settleEnded();
  }

  /** The next view of the conversation opens (takeOver). A message on the socket now is finished here: see `onItsWay`. */
  function handOver(): void {
    keepLeft();
    handed = true;
    roadMaybeKnown();
    settleEnded();
  }

  /** The view goes. */
  function leave(): void {
    const id = paneId.value;

    ended = true;
    leftKeys = new Set(pending.value.map((p: any) => p.key));
    leftDraft = readDraft(id);
    leaving.set(id, (leaving.get(id) || new Set()).add(handOver));
    settleEnded();
  }

  /** Open the push from the offsets the view holds; nothing while one is open or waiting to be. */
  function follow(): void {
    if (socket || retryTimer || probing || restoring || !pushable()) {
      return;
    }
    const forPane = paneId.value;
    const on = road;
    const because = roadWhy;
    let url: string;

    // A fallback lasts one open: the next one tries the aggregator again.
    road = 'ui-aggregator-api';
    roadWhy = '';
    try {
      const own = ownAdapter(forPane);
      const queryArgs: Record<string, any> = {
        off: offset.value, soff: sub.value.offset, sub: view.value === 'main' ? '' : view.value, proj: projectKey(workdir.value), home: paneHome.value, cli: cli.value,
      };

      if (own === 'acp' || own === 'stream-json') {
        queryArgs.adapter = own;
      }
      url = conversationChatUrl(forPane, chatSocketQuery(queryArgs as any), on);
    } catch {
      // Not a conversation's id, so not a route of dev-api's: there is no push for it to have.
      refusedFor = forPane;

      return;
    }
    const ws = new WebSocket(url);

    socket = ws;
    joins = false;
    stateSinceOpen = false;
    socketFeatures = new Set();
    socketRoad = on;
    socketUrl = url;
    socketOpened = false;
    openedAt = 0;
    heardAt = Date.now();
    refused = null;
    ws.onopen = () => {
      if (socket === ws) {
        socketOpened = true;
        notePageStream({
          stream: 'chat', path: on, status: 101, why: because, at: new Date().toISOString(),
        });
        for (const waiting of [...socketWaiters]) {
          waiting();
        }
      }
    };
    ws.onmessage = (event: MessageEvent) => {
      if (socket === ws && typeof event.data === 'string') {
        heard(event.data);
      }
    };
    ws.onerror = () => {
      // `onclose` always follows, and is where this is dealt with.
    };
    ws.onclose = (ev: CloseEvent) => lost(ws, forPane, ev?.code);
  }

  /** Close the push on purpose: hidden, not read any more, another conversation, unmounted. */
  function unfollow(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (typeof clearReconnecting === 'function') {
      clearReconnecting();
    }
    const ws = socket;

    socket = null;
    pushed.value = false;
    resyncing = 0;
    settle(Infinity);
    settleAdapterAcks('Chat connection closed');
    try {
      ws?.close(1000, 'done');
    } catch { /* already closed */ }
  }

  /** The push went without being asked to: open it again after a wait, reading by asking meanwhile. */
  function lost(ws: WebSocket, forPane: string, closeCode?: number): void {
    if (socket !== ws) {
      return;
    }
    const was = pushed.value;

    socket = null;
    pushed.value = false;
    resyncing = 0;
    settle(Infinity);
    settleAdapterAcks('Chat connection lost');
    roadMaybeKnown();
    if (forPane !== paneId.value || !pushable()) {
      if (typeof clearReconnecting === 'function') {
        clearReconnecting();
      }
      settleEnded();

      return;
    }
    if ((was || (typeof polledAt !== 'undefined' && polledAt.value) || (typeof messages !== 'undefined' && messages.value.length > 0)) && typeof startReconnecting === 'function') {
      startReconnecting();
    }
    // Through the aggregator and never opened: ask why, and take dev-api's road now only if it is absent (C5).
    if (!socketOpened && socketRoad === 'ui-aggregator-api') {
      probing = true;
      uiAggStreamProbe(socketUrl).then((why) => {
        probing = false;
        notePageStream({
          stream: 'chat', path: why.absent ? 'dev-api' : 'ui-aggregator-api', status: why.status, why: why.why, at: new Date().toISOString(),
        });
        if (socket || retryTimer || forPane !== paneId.value || !pushable()) {
          return;
        }
        if (why.absent) {
          road = 'dev-api';
          roadWhy = why.why;
          follow();
        } else {
          again(forPane, false, closeCode);
        }
      });

      return;
    }
    again(forPane, was, closeCode);
  }

  /** Open the push again after a wait, reading by asking meanwhile; never again for a refusal waiting cannot mend. */
  function again(forPane: string, was: boolean, closeCode?: number): void {
    // A socket that was up for a while starts the count again; one that never was, or dropped at once, adds to it.
    attempts = was && wasStable(openedAt, Date.now()) ? 1 : attempts + 1;
    const restartFast = typeof CHAT_SOCKET_CLOSE_RESTART !== 'undefined' && closeCode === CHAT_SOCKET_CLOSE_RESTART && attempts <= 1 && !refused;
    // Someone is looking: no wait past 5 s, unless agents-api asked for longer (a refusal's own wait).
    const wait = restartFast ? 500 : chatSocketRetry({ attempt: attempts, refused, visible: inView() });

    if (wait < 0) {
      refusedFor = forPane;
      roadMaybeKnown();
      if (typeof clearReconnecting === 'function') {
        clearReconnecting();
      }

      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      follow();
    }, wait);
  }

  /** One frame from the push. Anything but a refusal says the socket is there, and the first makes it live. */
  function heard(text: string): void {
    let frame: any;

    heardAt = Date.now();
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (frame?.kind === 'refused') {
      refused = frame;

      return;
    }
    if (!pushed.value) {
      pushed.value = true;
      openedAt = Date.now();
    }
    heardFeatures(frame?.features ?? frame?.state?.features);
    if ((frame?.kind !== 'adapter_state' || frame?.state?.phase !== 'reconnecting') && typeof clearReconnecting === 'function') {
      clearReconnecting();
    }
    if (frame?.kind === 'read' || frame?.kind === 'same') {
      readHeard = true;
    }
    if (frame?.kind === 'read') {
      takePushed(frame);
    } else if (frame?.kind === 'adapter_state') {
      const turns = frame.state?.turns;

      if (Array.isArray(turns)) {
        heardTurns = frame.state.turns = [...heardTurns.slice(0, frame.state.turnsKept || 0), ...turns];
      }
      applyAdapterState(frame);
      joins ||= tell({ cmd: 'joins_turns' });
    } else if (frame?.kind === 'adapter_event') {
      applyAdapterEvent(frame);
    } else if (frame?.kind === 'adapter_ack') {
      applyAdapterAck(frame);
    } else if (frame?.kind === 'error' && isStructuredConversation()) {
      adapterFailed(frame);
      stopWaiting();
    } else if (frame?.kind === 'error') {
      // agents-api's read failed: the same rule as one by asking, said only if it goes on (chat-quiet.mjs).
      readFailed(String(frame.error || 'agents-api could not read it'));
    } else if (frame?.kind === 'same') {
      readOk();
      polledAt.value = new Date().toISOString();
    }
    // A beat says only that the socket is there, which `heardAt` has taken.
    settle(Number(frame?.asked) || 0);
    roadMaybeKnown();
  }

  /** A pushed read folded in as an asked one is, and the push asked to read from here if it did not join. */
  function takePushed(frame: any): void {
    const nonce = String(frame.n || '');

    if (typeof frame.text !== 'string' || !isFramed(frame.text, nonce)) {
      readFailed('agents-api pushed a read without its frames, so nothing was taken from it.');

      return;
    }
    const before = messages.value.length;
    const joins = absorb(frame.text, nonce, { off: Number(frame.off) || 0, soff: Number(frame.soff) || 0, sub: String(frame.sub || '') });

    prunePending();
    clearManager(messages.value.length > before);
    clearOldError();
    readOk();
    polledAt.value = new Date().toISOString();
    if (!joins) {
      resync();
    }
  }

  /** Whether the chat WebSocket is currently open and ready to send frames. */
  function hasOpenSocket(): boolean {
    return !!socket && socket.readyState === 1;
  }

  /** Reject any in-flight adapter command acks when the socket closes or resets. */
  function settleAdapterAcks(reason: string): void {
    for (const [id, entry] of [...adapterAcks]) {
      adapterAcks.delete(id);
      clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error(reason), { notConnected: true }));
    }
  }

  /**
   * Send a structured adapter command over the chat WebSocket and await its `adapter_ack`.
   *
   * What it rejects with says which way it failed, for the line the person reads (adapterTrouble): `notConnected` for
   * a socket that was not there or went, `timedOut` for an ack that did not come, and `ack` (with its `code`) for one
   * that said no.
   */
  function sendAdapterCommand(command: string, payload: Record<string, unknown> = {}, { waitMs = PUSH_ASK_MS }: { waitMs?: number } = {}): Promise<any> {
    if (!hasOpenSocket()) {
      return Promise.reject(Object.assign(new Error('Chat socket is not connected'), { notConnected: true }));
    }
    const cmdId = `cmd-${ ++asked }`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        adapterAcks.delete(cmdId);
        reject(Object.assign(new Error(`Adapter command "${ command }" timed out`), { timedOut: true }));
      }, waitMs);

      adapterAcks.set(cmdId, { resolve, reject, timer });
      if (!tell({ cmd: command, cmdId, ...payload })) {
        adapterAcks.delete(cmdId);
        clearTimeout(timer);
        reject(Object.assign(new Error('Failed to send adapter command'), { notConnected: true }));
      }
    });
  }

  /** Who the conversation is with, as a person reads it. */
  function agentWord(): string {
    return cli.value === 'agy' ? 'Antigravity' : 'Claude';
  }

  /**
   * A structured road's failure as the person reads it (ER-1 to ER-4): what did not happen for want of a socket, or
   * that something went wrong. The socket's and agents-api's own words go to the log, for whoever looks into it.
   */
  function adapterTrouble(e: any, kind: '' | 'stop' | 'answer' | 'model' | 'effort' | 'mode' = ''): string {
    devNote('chat', `${ paneId.value }: ${ kind || 'a structured command' } failed`, e);
    // Held for running replies before anything else (CC-5): never "something went wrong" (ER-4), whatever `busy` is.
    if (e?.notYet === 'held') {
      return updateWords('error', e);
    }

    return adapterTroubleLine(e?.notConnected ? kind : '', agentWord());
  }

  /**
   * agents-api could not open the conversation's adapter (an `error` frame). agy's failed resume (CC-2) is said as
   * the status it is (ST-7), and the chat stops saying it is connecting; anything else is one line, its words logged.
   */
  function adapterFailed(frame: any): void {
    if (frame?.code === 'resume-failed') {
      devNote('chat', `${ paneId.value }: the conversation could not be reopened`, frame.error || '');
      closedFor('resume-failed');

      return;
    }
    error.value = adapterTrouble(new Error(String(frame?.error || 'agents-api could not open the conversation')));
  }

  /** The conversation is gone, and why: the state as agents-api would have said it, for the status row. */
  function closedFor(reason: string): void {
    state.value = { ...state.value, phase: 'gone', closedReason: reason };
    pane.value = {
      ...pane.value, busy: false, idle: false, gone: true, dialog: null, picker: null,
    };
    attached.value = false;
    alive.value = false;
    stateHeard.value = true;
    clearReconnecting();
    polledAt.value = new Date().toISOString();
  }

  /** The socket opened now if a retry was waiting for it: what a person pressed is worth not sitting out the back-off. */
  function openNow(): void {
    if (socket) {
      return;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    follow();
  }

  /** When the network last went (`offline`): a socket that has heard nothing since only looks open. */
  let offlineAt = 0;
  const wentOffline = () => {
    offlineAt = Date.now();
  };

  /**
   * The network back, or the page or its window looked at again (C7): a push waiting out its back-off opens now, counted
   * from the first attempt again, and one that only looks open (nothing heard since the network went, or for longer than
   * a beat) is opened again. Not one agents-api refused, whose wait is its own; never a second socket beside one. A 400,
   * or a hidden tab, leaves no retry waiting and no socket, so there is nothing here to do for either.
   */
  function reconnectNow(why: 'online' | 'focus' | 'visible'): void {
    if (refused) {
      return;
    }
    if (socket) {
      // Nothing since the network went, or past a beat and 10 s more (agents-api beats every 25 s).
      const silent = why === 'online' ? offlineAt > 0 && heardAt < offlineAt : Date.now() - heardAt > CHAT_SOCKET_BEAT_MS + 10_000;

      if (!socketOpened || !silent) {
        return;
      }
      const ws = socket;

      lost(ws, paneId.value);
      try {
        ws.close(4000, 'silent');
      } catch { /* already closed */ }
    }
    if (retryTimer) {
      attempts = 0;
      openNow();
    }
  }
  const onlineNow = () => reconnectNow('online');
  const focusNow = () => reconnectNow('focus');

  /** True once the socket is open, waiting up to `ms` for it (openNow); false when it did not open in time. */
  function socketWithin(ms: number): Promise<boolean> {
    if (hasOpenSocket()) {
      return Promise.resolve(true);
    }
    openNow();

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = (ok: boolean) => {
        if (timer) {
          clearTimeout(timer);
        }
        socketWaiters.delete(opened);
        resolve(ok);
      };
      const opened = () => done(true);

      socketWaiters.add(opened);
      timer = setTimeout(() => done(hasOpenSocket()), ms);
    });
  }

  /** The words two messages are the same by; a command, which has no prompt's key, by itself. */
  const wordsOf = (text: unknown) => promptKey(String(text || '')) || String(text || '').trim();

  /** How many of the conversation's own turns are the person's with these words. */
  function userTurns(text: string): number {
    const key = wordsOf(text);

    return (typeof messages === 'undefined' ? [] : messages.value).filter((m: any) => m?.role === 'user' && wordsOf(m.text) === key).length;
  }

  /** How many messages waiting in the agent's queue have these words. */
  function queuedTurns(text: string): number {
    const key = wordsOf(text);

    return (state.value?.queue || []).filter((q: any) => wordsOf(q) === key).length;
  }

  /**
   * A structured message the conversation has now, as a turn or in its queue: sent (`seen` and `seenQueue` are how many
   * had its words then) and one more has come since. The two are counted together, as a queued one becomes a turn.
   * Hidden while it is there, never taken off for a turn: the adapter draws the turn before the agent takes it, and
   * takes it out again if the agent exits first (forgetTurns), whose ack then says `not-sent` to a copy that has to
   * still be here to say it (0.3.10005).
   */
  function hiddenByTurn(p: any): boolean {
    return !!p?.structured && typeof p.seen === 'number' && userTurns(p.text) + queuedTurns(p.text) > p.seen + (Number(p.seenQueue) || 0);
  }

  /** The agent has certainly had the last message with these words: it is in its queue, or something came after its turn. */
  function hasTaken(text: string): boolean {
    const key = wordsOf(text);
    let after = false;

    for (const m of [...messages.value].reverse()) {
      if (m?.role === 'user' && wordsOf(m.text) === key) {
        return after || queuedTurns(text) > 0;
      }
      after ||= m?.role === 'user' || !!(m?.text || m?.thinking || m?.tools?.length);
    }

    return queuedTurns(text) > 0;
  }

  /**
   * Take off the log what the conversation now has as a turn: a tmux message, whose turn is all the word it gets. A
   * structured one lives until its own ack settles it (drainHeld), whatever turns come and go; one whose ack was lost,
   * until the agent has answered it, so that it is never offered again once its turn is too old to be sent here.
   */
  function pruneDelivered(): void {
    if (typeof pending === 'undefined' || !pending.value.length) {
      return;
    }
    const left = pending.value.filter((p: any) => (p?.structured || p?.lined ? !(p.lostAck && hiddenByTurn(p) && hasTaken(p.text)) : !userTurns(p?.text)));

    if (left.length !== pending.value.length) {
      pending.value = left;
    }
  }

  /** One held message, changed in place, if it is still on the log. */
  function heldAs(key: string, change: Record<string, unknown>): void {
    pending.value = pending.value.map((p: any) => (p.key === key ? { ...p, ...change } : p));
  }

  /** A message was held (send, Send again): on its way at once if the socket can take it, and the chat says it waits. */
  function holdTurn(): void {
    // The next send tries again (ST-9).
    warmFailed.value = null;
    startConnecting();
    openNow();
    sendHeld();
  }

  /** The held message another view of this page is sending: asked about once, however many states come meanwhile. */
  let waitsOn = '';

  /** Another view has it on the socket: taken off here once the agent has it, else sent from here (`onItsWay`). */
  function afterOther(key: string, other: Promise<boolean>): void {
    if (waitsOn === key) {
      return;
    }
    waitsOn = key;
    other.then((took) => {
      waitsOn = '';
      if (took) {
        pending.value = pending.value.filter((p: any) => p.key !== key);
      }
      sendHeld();
    });
  }

  /** What is held, sent now if it can be (drainHeld); nothing waits on it. */
  function sendHeld(): void {
    drainHeld().catch((e) => devNote('chat', `${ paneId.value }: the held messages did not go`, e));
  }

  /**
   * The held messages, in order, once the socket is open and has said where the conversation is: one at a time, each
   * on its ack, so a message sent meanwhile goes after them, never ahead. Only an ack that says no makes one "not sent";
   * a drop, or an ack that does not come, holds it again for the next open - never back in the box, never in red. It goes
   * again under the same `messageId`, so an agents-api that took it the first time says so and does not send it twice.
   */
  async function drainHeld(): Promise<void> {
    if (draining || typeof pending === 'undefined') {
      return;
    }
    draining = true;
    try {
      while (hasOpenSocket() && stateSinceOpen && !handed) {
        const next = pending.value.find((p: any) => p?.structured && p.held && !p.failed);

        if (!next) {
          break;
        }
        const other = onItsWay.get(next.key);

        if (other) {
          afterOther(next.key, other);
          break;
        }
        // On its way before a drop or a reload, and the conversation has its words since: its ack is lost, and it is not
        // sent twice. In the queue or answered, it is there for good. A turn nobody has answered may still be taken back:
        // settled as "not sent" (BD-4), which shows only if it is, with Send again and its words kept.
        if (hiddenByTurn(next)) {
          if (hasTaken(next.text)) {
            pending.value = pending.value.filter((p: any) => p.key !== next.key);
          } else {
            heldAs(next.key, { held: false, lostAck: true });
            settleCopy(next.key, 'unrecorded');
          }
          wakeAnswered();
          continue;
        }
        // Sent while the agent rests or wakes, its badge and the note say it waits for the start (waitsOnWake).
        heldAs(next.key, { held: false, seen: userTurns(next.text), seenQueue: queuedTurns(next.text) });
        keepLeft();
        // Sent to a conversation at rest, or waking: what it waits on, said from here to its ack (ST-5), which a
        // chat with no socket said as connecting first.
        if (state.value?.resting || state.value?.waking) {
          wokeWithMessage = true;
          wakeAwaitsAck = true;
          if (!wakeSince) {
            wakeSince = Date.now();
            pasting.value = WAKING_WORDS;
          }
        }
        let ack: any;

        try {
          const answer = sendAdapterCommand('send_turn', { text: next.text, attachments: [], messageId: next.key }, { waitMs: SEND_TURN_ACK_MS });

          onItsWay.set(next.key, answer.then(() => true, () => {
            onItsWay.delete(next.key);

            return false;
          }));
          ack = await answer;
        } catch (e: any) {
          if (e?.ack) {
            // The agent said it does not have it: "not sent" on its bubble, with Send again (settleCopy's one rule), and
            // why under it when agents-api said why in words a person reads (a picture too large, one no longer there),
            // by the rule the red line has, so a code a machine's line says is not said twice.
            devNote('chat', `${ paneId.value }: a message was refused`, e);
            const refused = adapterErrorOf({ error: e.ack?.error, errorCode: e.code }, agentWord(), onMachine.value);

            heldAs(next.key, { code: String(e.code || ''), refused });
            settleCopy(next.key, 'unrecorded');
            wakeAwaitsAck = false;
            if (wakeSince && !state.value?.waking) {
              wakeDone(false);
            }
            if (e.code === 'resume-failed') {
              closedFor('resume-failed');
            }
            continue;
          }
          heldAs(next.key, { held: true });
          if (e?.timedOut && socket) {
            // Silent past the wait: the socket is taken for lost, and opened again for the message to go on.
            const ws = socket;

            lost(ws, paneId.value);
            try {
              ws.close(4000, 'no ack');
            } catch { /* already closed */ }
          }
          break;
        }
        if (ack?.queued && !ack.already && Array.isArray(state.value?.queue) && !state.value.queue.includes(next.text)) {
          state.value = { ...state.value, queue: [...state.value.queue, next.text] };
        }
        pending.value = pending.value.filter((p: any) => p.key !== next.key);
        wakeAnswered();
        if (!/^\//.test(next.text)) {
          taskDone({ conversation: paneId.value, task: 'replied' });
        }
      }
    } finally {
      draining = false;
      settleEnded();
    }
  }

  /**
   * Nothing has said which road this conversation takes (C6): not the host, not a launch from this tab, not its
   * listing row, and no frame on a socket that could say. A chat with no socket to ask takes the pane's road, as ever.
   */
  function roadUnknown(): boolean {
    if (isStructuredConversation() || stateHeard.value || readHeard || !pushable()) {
      return false;
    }
    const listed = (heardList.value?.conversations || []).some((c: any) => c?.id === paneId.value);

    return !from.value?.adapter && !conversationLaunch(paneId.value) && !listed;
  }

  /** Until the road is known: the listing, or the socket's first frame (an `adapter_state` is structured, a read is not). */
  function roadKnown(): Promise<void> {
    if (!roadUnknown()) {
      return Promise.resolve();
    }
    roadWait.value = true;
    startConnecting();
    openNow();

    return new Promise((resolve) => {
      const check = () => {
        if (!roadUnknown()) {
          roadWaiters.delete(check);
          roadWait.value = roadWaiters.size > 0;
          resolve();
        }
      };

      roadWaiters.add(check);
    });
  }

  /** Something that may say the road came: a frame, the listing, or a socket that is not to be. */
  function roadMaybeKnown(): void {
    for (const check of [...roadWaiters]) {
      check();
    }
  }

  /** The features the socket's frames name (an array, or a comma- or space-separated string); none said leaves them. */
  function heardFeatures(given: unknown): void {
    const list = Array.isArray(given) ? given : (typeof given === 'string' ? given.split(/[\s,]+/) : null);

    if (list) {
      socketFeatures = new Set(list.map(String).filter(Boolean));
    }
  }

  /** The person's own conversation: its row is in their listing, and not another owner's (`readOnly`, CC-4). */
  function ownRow(): boolean {
    const row = typeof heardList !== 'undefined' ? (heardList.value?.conversations || []).find((c: any) => c?.id === paneId.value) : null;

    return !!row && !row.readOnly;
  }

  /**
   * Start a resting chat's agent for its owner before the first message (CC-4): on the composer's focus or the draft's
   * first character, once a rest, and only of an agents-api that says it can. With no socket, or none that has said
   * where the conversation is yet, it goes after the open, if the box still has focus or text then.
   */
  function warm(): void {
    if (noWarmAtLoad || warmedThisRest || !isStructuredConversation() || !ownRow()) {
      return;
    }
    if (!hasOpenSocket() || !stateSinceOpen) {
      warmWanted = true;

      return;
    }
    warmWanted = false;
    if (!state.value?.resting || state.value?.waking || !socketFeatures.has('warm')) {
      return;
    }
    warmedThisRest = true;
    sendAdapterCommand('warm', {}, { waitMs: WARM_ACK_MS }).catch((e: any) => {
      devNote('chat', `${ paneId.value }: the warm did not start the agent`, e);
      if (e?.ack) {
        // Said in the status row, muted (ST-9, ST-7): the next send tries again.
        warmFailed.value = { code: String(e.code || '') };
      } else if (e?.notConnected) {
        warmedThisRest = false;
        warmWanted = true;
      }
    });
  }

  /**
   * The composer's focus: a warm wanted before the open goes after it only while the box has it. Focus alone warms
   * nothing, since a chat opened on the desktop takes the cursor itself, and opening one is not writing in it (CC-4).
   */
  function composerFocus(on: boolean): void {
    composerFocused = on;
  }

  /** A click or tap into the box: its owner means to write, which warms a resting chat, as a keystroke does (CC-4). */
  function composerPress(): void {
    composerFocused = true;
    warm();
  }

  /**
   * What a state says about resting and waking. A rest that follows a live agent is a new rest: warmed again on the next
   * focus, its failed warm forgotten. Waking says so in the status row (ST-8); its end says how long it took when a
   * message waited on it (ST-8s), and nothing when none did (ST-8r).
   */
  function restChanged(before: any, now: any): void {
    // A wake that ends in the CLI exiting was none: its line goes with it, and the status row says it is not running.
    if (now.phase === 'gone' && /^Woke in /.test(pasting.value)) {
      pasting.value = '';
    }
    if (!now.resting && !now.waking && now.phase !== 'gone' && now.phase !== 'absent') {
      liveSinceRest = true;
      warmFailed.value = null;
    } else if (now.resting && liveSinceRest) {
      liveSinceRest = false;
      warmedThisRest = false;
      warmFailed.value = null;
    }
    if (now.waking && !before?.waking) {
      wakeSince = wakeSince || Date.now();
      pasting.value = WAKING_WORDS;
    } else if (before?.waking && !now.waking) {
      // Not on the first state that is not waking while a message waits for its ack: a new adapter's state says idle
      // before its CLI has answered, and says it of a start that then fails (N=2: "Woke in 1s" over a not-sent
      // bubble). The ack is the CLI having the message (L3), and says the wake is over, or that it failed.
      if (wakeAwaitsAck && !now.resting && now.phase !== 'gone') {
        return;
      }
      wakeDone(!now.resting && now.phase !== 'gone' && wokeWithMessage);
    }
  }

  /** The agent has the message sent to a conversation at rest: the wake is over, if no waking state said so first. */
  function wakeAnswered(): void {
    wakeAwaitsAck = false;
    if (wakeSince && wokeWithMessage && !state.value?.waking) {
      wakeDone(true);
    }
  }

  /** Waking is over: `Woke in {n}s` for 8 s when a message waited on it (ST-5, ST-8s), else the row clears (ST-8r). */
  function wakeDone(said: boolean): void {
    const began = wakeSince;

    wakeSince = 0;
    wokeWithMessage = false;
    if (!said || !began) {
      if (pasting.value === WAKING_WORDS) {
        pasting.value = '';
      }

      return;
    }
    const words = `Woke in ${ Math.round((Date.now() - began) / 1000) }s`;

    pasting.value = words;
    setTimeout(() => {
      if (pasting.value === words) {
        pasting.value = '';
      }
    }, 8000);
  }

  /** Interrupt a structured turn: busy at once, on the socket when it opens, and said plainly when it does not. */
  async function adapterStop(): Promise<void> {
    if (stopping.value) {
      return;
    }
    stopping.value = true;
    try {
      if (!await socketWithin(COMMAND_SOCKET_MS)) {
        error.value = adapterTroubleLine('stop', agentWord());

        return;
      }
      await sendAdapterCommand('interrupt');
      error.value = '';
    } catch (e: any) {
      error.value = adapterTrouble(e, 'stop');
    } finally {
      stopping.value = false;
    }
  }

  /**
   * Answer a structured question or permission on the socket: a permission's decision, a choice, or the person's own
   * words for Other. `sent`, `failed` (its line in `error`), or `busy` for a second press while one waits.
   */
  async function adapterChoose(dialog: ConversationDialog, chosen: DialogOption, answers?: Record<string, string>): Promise<'sent' | 'failed' | 'busy'> {
    if (answering.value) {
      return 'busy';
    }
    const requestId = dialog.requestId || dialog.id || '';
    const words = chosen.action === 'other' ? String(chosen.text || '').trim() : (chosen.text || chosen.label || chosen.key);

    if (!words) {
      error.value = 'Type the answer first.';

      return 'failed';
    }
    // A plan is claude's permission for ExitPlanMode: approved or denied, never answered with words alone.
    const permission = (dialog.type === 'permission' || dialog.type === 'plan') && chosen.action !== 'other';
    const note = chosen.action === 'deny' ? String(chosen.text || '').trim() : '';
    // claude's No, with the words from its row's box as the denial's `message`.
    const decision = chosen.action === 'deny' ? { optionId: chosen.key, behavior: 'deny', ...(note ? { message: note } : {}) } : chosen.key;
    const payload: Record<string, unknown> = permission ? { requestId, decision, label: chosen.label } : {
      requestId, ...(chosen.action === 'other' ? {} : { key: chosen.key }), answer: words, answers: answers || { [requestId || 'answer']: words },
    };

    answering.value = true;
    try {
      if (!await socketWithin(COMMAND_SOCKET_MS)) {
        error.value = adapterTroubleLine('answer', agentWord());

        return 'failed';
      }
      await sendAdapterCommand(permission ? 'respond_request' : 'respond_input', payload);
      error.value = '';

      return 'sent';
    } catch (e: any) {
      error.value = adapterTrouble(e, 'answer');

      return 'failed';
    } finally {
      answering.value = false;
    }
  }

  /** A structured model, effort or mode change: set_model or set_mode on the socket, the chip busy while it waits. */
  async function adapterOption(kind: 'model' | 'effort' | 'mode', value: string): Promise<void> {
    if (optionBusy.value) {
      return;
    }
    const family = cli.value === 'agy' && kind === 'model' ? agyFamilies.value.find((f) => f.name === value) : null;
    const resolvedModel = family ? agyModelId(family, state.value.effort || agyPicked.value.effort || '') : value;

    if (kind !== 'mode' && !isSafeOptionValue(resolvedModel)) {
      error.value = `${ value } is not a value this can send`;

      return;
    }
    optionBusy.value = kind;
    const conversation = paneId.value;

    try {
      if (!await socketWithin(COMMAND_SOCKET_MS)) {
        if (paneId.value === conversation) {
          error.value = adapterTroubleLine(kind, agentWord());
        }

        return;
      }
      if (kind === 'mode') {
        await sendAdapterCommand('set_mode', { mode: value });
        state.value = { ...state.value, mode: value };
      } else if (kind === 'model') {
        await sendAdapterCommand('set_model', {
          model: resolvedModel,
          ...(state.value.effort ? { effort: state.value.effort } : {}),
        });
        state.value = { ...state.value, model: resolvedModel };
      } else {
        await sendAdapterCommand('set_model', {
          model:  state.value.model || '',
          effort: value,
        });
        state.value = { ...state.value, effort: value };
      }
      if (paneId.value === conversation) {
        error.value = '';
      }
    } catch (e: any) {
      if (paneId.value === conversation) {
        error.value = adapterTrouble(e, kind);
      }
    } finally {
      optionBusy.value = '';
    }
  }

  /** Apply a canonical `adapter_state` frame directly into `state`, `pane`, and `messages` without screen scraping. */
  function applyAdapterState(frame: any): void {
    const snap = frame?.state && typeof frame.state === 'object' ? frame.state : frame;
    const mode = snap?.adapter || frame?.adapter;

    // Where the conversation is, said: connecting is over, and what was held can go.
    stateHeard.value = true;
    stateSinceOpen = true;

    if (mode === 'acp' || mode === 'stream-json' || mode === 'tmux') {
      adapterMode.value = mode;
    } else if (adapterMode.value === 'tmux') {
      adapterMode.value = cli.value === 'agy' ? 'acp' : 'stream-json';
    }
    const prevSessionId = adapterSnapshot?.sessionId;

    adapterSnapshot = {
      ...(adapterSnapshot || {}),
      ...snap,
      activeRequests: snap?.activeRequests !== undefined ? snap.activeRequests : (adapterSnapshot?.activeRequests || []),
      // Each snapshot's own: `waking` comes on the waking frame alone, and the adapter's state after it says nothing.
      resting:        !!snap?.resting,
      waking:         !!snap?.waking,
      closedReason:   snap?.closedReason || '',
      // Each snapshot's own, as agents-api sends its whole state: a new start's has none until its transport says.
      machineHeld:    Array.isArray(snap?.machineHeld) ? snap.machineHeld : [],
    };
    // The running turn's start, kept with its id: the events after this state come without the turns it was read from.
    const since = turnStart(adapterSnapshot);

    if (since) {
      adapterSnapshot.turnSince = { id: String(adapterSnapshot.turnId), at: since };
    }
    // claude's subagents, as agents-api sends a read's (subagents.mjs rows, and when the turn began): kept when absent.
    if (snap?.subagents !== undefined) {
      sentSubagents.value = snap.subagents;
    }
    if (typeof projectAdapterState === 'function') {
      const projected = projectAdapterState(adapterSnapshot, cli.value, onMachine.value, worked);
      const prevLen = messages.value.length;
      const before = state.value;

      state.value = projected.state;
      restChanged(before, projected.state);
      pane.value = withSteps(projected.pane);
      if (projected.state.phase === 'reconnecting') {
        startReconnecting();
      } else {
        clearReconnecting();
      }
      attached.value = !projected.pane.gone;
      alive.value = !projected.pane.gone;
      if (projected.turns !== null) {
        const sameSessionEmpty = projected.turns.length === 0 && prevLen > 0 && (
          projected.state.phase === 'working'
          || projected.state.phase === 'reconnecting'
          || (prevSessionId && snap?.sessionId && prevSessionId === snap.sessionId)
        );

        if (!sameSessionEmpty) {
          const prevByKey = new Map(messages.value.map((m) => [m.key, m]));
          const mergedTurns = projected.turns.map((turn) => {
            const prev = prevByKey.get(turn.key);

            if (prev && prev.thinking && !turn.thinking) {
              return { ...turn, thinking: prev.thinking };
            }

            return turn;
          });
          const first = !prevLen && mergedTurns.length > 0;

          messages.value = keptMessages(messages.value, mergedTurns);
          pruneDelivered();
          if (first) {
            restarted.value++;
          }
          grew.value++;
        }
      }
    }
    const said = adapterErrorOf(snap, agentWord(), onMachine.value);

    if (snap?.error && said !== String(snap.error).trim()) {
      devNote('chat', `${ paneId.value }: the adapter said`, String(snap.error));
    }
    if (said) {
      error.value = said;
    } else if (typeof canForceSend === 'undefined' || (!canForceSend.value && !forcing.value)) {
      error.value = '';
    }
    readOk();
    clock.value = Date.now();
    polledAt.value = new Date().toISOString();
    sendHeld();
    if (warmWanted && (composerFocused || (typeof draft !== 'undefined' && draft.value.trim()))) {
      warm();
    }
  }

  /** Apply an incremental canonical `adapter_event` frame onto the projected state without screen scraping. */
  function applyAdapterEvent(frame: any): void {
    if (frame?.state && typeof frame.state === 'object') {
      applyAdapterState(frame);

      return;
    }
    const mode = frame?.adapter;

    if (mode === 'acp' || mode === 'stream-json') {
      adapterMode.value = mode;
    } else if (adapterMode.value === 'tmux') {
      adapterMode.value = cli.value === 'agy' ? 'acp' : 'stream-json';
    }
    const ev = frame?.event && typeof frame.event === 'object' ? frame.event : frame;
    const type = String(ev?.type || frame?.type || '');
    const snap: any = {
      ...(adapterSnapshot || {
        phase: state.value?.phase || 'idle',
        status: state.value?.status || '',
        activeRequests: [],
        queuedFollowUps: state.value?.queue || [],
        model: state.value?.model || '',
        effort: state.value?.effort || '',
        mode: state.value?.mode || '',
        usage: state.value?.cost || null,
        error: '',
      }),
    };
    const requests: any[] = Array.isArray(snap.activeRequests)
      ? [...snap.activeRequests]
      : (snap.activeRequests && typeof snap.activeRequests === 'object' ? Object.values(snap.activeRequests) : []);

    if (type === 'phase' || type === 'phase_changed' || type === 'status' || type === 'session_state') {
      if (ev.phase !== undefined) {
        snap.phase = ev.phase;
      }
      if (ev.status !== undefined) {
        snap.status = ev.status;
      }
      if (ev.error !== undefined) {
        snap.error = ev.error;
      }
    } else if (type === 'request_open' || type === 'request_opened' || type === 'request' || type === 'permission_request' || type === 'user_input_request' || type === 'question') {
      const req = ev.request && typeof ev.request === 'object' ? ev.request : ev;
      const reqId = String(req.requestId || req.id || '');
      const idx = reqId ? requests.findIndex((r: any) => String(r?.requestId || r?.id || '') === reqId) : -1;

      if (idx >= 0) {
        requests[idx] = req;
      } else {
        requests.push(req);
      }
      snap.activeRequests = requests;
      if (!ev.phase) {
        snap.phase = req.kind === 'permission' || req.type === 'permission' ? 'permission' : 'question';
      }
    } else if (type === 'request_resolved' || type === 'request_closed' || type === 'request_answered') {
      const reqId = String(ev.requestId || ev.id || '');

      snap.activeRequests = reqId ? requests.filter((r: any) => String(r?.requestId || r?.id || '') !== reqId) : [];
      if (ev.phase !== undefined) {
        snap.phase = ev.phase;
      } else if (!snap.activeRequests.length && (snap.phase === 'question' || snap.phase === 'permission')) {
        snap.phase = 'working';
      }
    } else if (type === 'queue_updated' || type === 'queued' || type === 'follow_up_queued') {
      if (Array.isArray(ev.queuedFollowUps)) {
        snap.queuedFollowUps = ev.queuedFollowUps;
      } else if (Array.isArray(ev.queue)) {
        snap.queuedFollowUps = ev.queue;
      } else if (typeof ev.text === 'string' && ev.text) {
        snap.queuedFollowUps = [...(Array.isArray(snap.queuedFollowUps) ? snap.queuedFollowUps : []), ev.text];
      }
    } else if (type === 'model_changed' || type === 'mode_changed' || type === 'config_changed') {
      if (ev.model !== undefined) {
        snap.model = ev.model;
      }
      if (ev.effort !== undefined) {
        snap.effort = ev.effort;
      }
      if (ev.mode !== undefined) {
        snap.mode = ev.mode;
      }
    } else if (type === 'turn_start' || type === 'turn_started' || type === 'user_message' || type === 'message') {
      const rawTurn = ev.turn && typeof ev.turn === 'object' ? ev.turn : (ev.message && typeof ev.message === 'object' ? ev.message : ev);

      if (typeof normalizeAdapterTurn === 'function') {
        // Keyed as the state keys the same turn (`user-${ turnId }`, both adapters), so the two are one turn: an event's
        // own `id` is the adapter's, never the turn's, and keyed by it the message showed twice until the next state (S8).
        const turnId = rawTurn?.turnId || ev.turnId;
        const turnInput = !rawTurn?.role && (type === 'turn_start' || type === 'turn_started' || type === 'user_message')
          ? { ...rawTurn, role: 'user', id: turnId ? `user-${ turnId }` : (rawTurn !== ev ? rawTurn?.id : undefined) }
          : rawTurn;
        const turn = normalizeAdapterTurn(turnInput, messages.value.length);
        const existingIdx = messages.value.findIndex((m) => m.key === turn.key);

        if (existingIdx >= 0) {
          messages.value = messages.value.map((m, i) => (i === existingIdx ? turn : m));
        } else {
          messages.value = [...messages.value, turn];
        }
        if (turn.role === 'user') {
          pruneDelivered();
        }
        grew.value++;
      }
      if (ev.phase !== undefined) {
        snap.phase = ev.phase;
      } else if (rawTurn?.role === 'user' || type === 'turn_start' || type === 'turn_started') {
        snap.phase = 'working';
      }
      const started = String(rawTurn?.turnId || ev.turnId || '');

      // A turn the state has not named yet starts with its first event, by the adapter's time on it.
      if ((type === 'turn_start' || type === 'turn_started') && started && snap.turnSince?.id !== started) {
        snap.turnId = started;
        snap.turnSince = { id: started, at: new Date(Number(ev.ts) || Date.now()).toISOString() };
      }
    } else if (type === 'turn_delta' || type === 'text_delta' || type === 'content_delta' || type === 'assistant_delta' || type === 'message_delta' || type === 'assistant_partial' || type === 'partial' || type === 'thinking_delta') {
      const delta = String(ev.delta ?? ev.text ?? '');
      const isThought = type === 'thinking_delta' || ev.channel === 'thought' || ev.kind === 'thought';
      const turnKey = String(ev.turnId || ev.key || '');
      const list = messages.value.slice();
      let idx = turnKey ? list.findIndex((m) => m.key === turnKey) : -1;

      if (idx < 0 && list.length && list[list.length - 1].role === 'assistant') {
        idx = list.length - 1;
      }
      if (idx >= 0) {
        const cur = list[idx];

        list[idx] = isThought
          ? { ...cur, thinking: `${ cur.thinking || '' }${ delta }` }
          : { ...cur, text: `${ cur.text || '' }${ delta }` };
      } else if (typeof normalizeAdapterTurn === 'function') {
        list.push(normalizeAdapterTurn({
          key:      turnKey || `adapter-turn-${ list.length }`,
          role:     'assistant',
          text:     isThought ? '' : delta,
          thinking: isThought ? delta : '',
          at:       new Date().toISOString(),
        }, list.length));
      }
      messages.value = list;
      grew.value++;
      snap.phase = ev.phase || 'working';
    } else if (type === 'tool_call' || type === 'tool_use' || type === 'tool_start' || type === 'tool_update' || type === 'tool_result') {
      const tool = ev.toolCall && typeof ev.toolCall === 'object' ? ev.toolCall : (ev.tool && typeof ev.tool === 'object' ? ev.tool : ev);
      const list = messages.value.slice();
      const turnKey = String(ev.turnId || '');
      let idx = turnKey ? list.findIndex((m) => m.key === turnKey) : list.length - 1;

      if (idx < 0 && list.length && list[list.length - 1].role === 'assistant') {
        idx = list.length - 1;
      }
      if (idx < 0 || list[idx].role !== 'assistant') {
        if (typeof normalizeAdapterTurn === 'function') {
          list.push(normalizeAdapterTurn({ key: turnKey || `adapter-turn-${ list.length }`, role: 'assistant', text: '', tools: [], at: new Date().toISOString() }, list.length));
          idx = list.length - 1;
        }
      }
      if (idx >= 0) {
        const cur = list[idx];
        const tools = Array.isArray(cur.tools) ? cur.tools.slice() : [];
        const callId = String(tool.id || tool.toolCallId || tool.callId || `tool-${ tools.length }`);
        const tIdx = tools.findIndex((t: any) => t.id === callId);
        const prevTool: any = tIdx >= 0 ? tools[tIdx] : null;
        const rawOut = tool.result !== undefined ? tool.result : (tool.rawOutput !== undefined && tool.rawOutput !== null ? tool.rawOutput : undefined);
        const rawIn = tool.input && typeof tool.input === 'object' ? tool.input : (tool.rawInput && typeof tool.rawInput === 'object' ? tool.rawInput : null);
        const status = String(tool.status || '').toLowerCase();
        const terminal = status === 'completed' || status === 'failed' || status === 'error' || status === 'cancelled' || type === 'tool_result';
        const isErr = Boolean(tool.resultIsError || tool.isError || tool.error || status === 'failed' || status === 'error' || prevTool?.resultIsError || prevTool?.isError);
        const formatted = rawOut !== undefined
          ? formatToolOutput(rawOut)
          : (prevTool?.result !== undefined ? prevTool.result : (terminal ? '' : undefined));
        const kind = typeof tool.kind === 'string' && tool.kind ? tool.kind : prevTool?.kind;
        const title = typeof tool.title === 'string' && tool.title ? tool.title : prevTool?.title;
        const nextTool: any = {
          id:            callId,
          name:          String(tool.name || tool.title || prevTool?.name || 'tool'),
          ...(kind ? { kind } : {}),
          ...(title ? { title } : {}),
          input:         rawIn || prevTool?.input || {},
          result:        formatted,
          resultIsError: isErr,
          isError:       isErr,
          ...(prevTool?.at || Number.isFinite(tool.startedAt) ? { at: prevTool?.at || new Date(tool.startedAt).toISOString() } : {}),
          // Where it came in the turn's text: as its adapter says, or, from one that does not, here (turnBlocks).
          textAt:        tool.textAt ?? prevTool?.textAt ?? String(cur.text || '').length,
        };

        if (tIdx >= 0) {
          tools[tIdx] = nextTool;
        } else {
          tools.push(nextTool);
        }
        list[idx] = { ...cur, tools };
        messages.value = list;
        grew.value++;
      }
    } else if (type === 'turn_complete' || type === 'turn_done' || type === 'turn_end') {
      snap.phase = ev.phase || (requests.length ? 'question' : 'idle');
      snap.turnId = null;
      if (ev.usage !== undefined) {
        snap.usage = ev.usage;
      }
    } else if (type === 'error' || type === 'turn_error') {
      if (ev.failure === 'not-sent' || ev.failure === 'cli-exited') {
        // The CLI exited: its message's bubble says "not sent" (BD-4), the status row that it is not running (ST-6).
        devNote('chat', `${ paneId.value }: the adapter said`, String(ev.error || ev.failure));
        snap.error = '';
        error.value = '';
      } else {
        // The CLI's own words when it has some (a rate limit, an API error); never a word about adapters when it has none.
        // Its code goes with them (ER-6 to ER-8), and an error with none takes the last one's away.
        snap.error = String(ev.error || ev.message || adapterTroubleLine('', agentWord()));
        if (ev.code) {
          snap.errorCode = String(ev.code);
        } else {
          delete snap.errorCode;
        }
      }
      if (ev.phase !== undefined) {
        snap.phase = ev.phase;
      }
    } else if (type === 'handoff' || type === 'handoff_complete' || type === 'adapter_changed') {
      const next = ev.adapter || ev.to;

      if (next === 'tmux' || next === 'acp' || next === 'stream-json') {
        adapterMode.value = next;
      }
    }
    delete snap.turns;
    adapterSnapshot = snap;
    if (typeof projectAdapterState === 'function') {
      const projected = projectAdapterState(adapterSnapshot, cli.value, onMachine.value);

      state.value = projected.state;
      pane.value = withSteps(projected.pane);
      attached.value = !projected.pane.gone;
      alive.value = !projected.pane.gone;
    }
    if (snap.error) {
      // An exit is said by the status row, not the red line (M6), and so is a failed reopen or warm; the adapter's own
      // words go to the log.
      error.value = adapterErrorOf(snap, agentWord(), onMachine.value);
      if (error.value !== String(snap.error).trim()) {
        devNote('chat', `${ paneId.value }: the adapter said`, String(snap.error));
      }
    }
    readOk();
    clock.value = Date.now();
    polledAt.value = new Date().toISOString();
  }

  /** Resolve a pending command promise when `adapter_ack` arrives over the WebSocket. */
  function applyAdapterAck(frame: any): void {
    const rawId = frame?.cmdId ?? frame?.id ?? frame?.ask;
    const id = rawId !== undefined && rawId !== null ? String(rawId) : '';
    const pendingAck = id ? adapterAcks.get(id) : null;

    if (pendingAck) {
      adapterAcks.delete(id);
      clearTimeout(pendingAck.timer);
      if (frame?.ok === false) {
        pendingAck.reject(Object.assign(new Error(String(frame?.error || 'Adapter command failed')), { ack: frame, code: String(frame?.code || '') }));
      } else {
        pendingAck.resolve(frame);
      }
    }
    if (frame?.adapter === 'tmux' || frame?.adapter === 'acp' || frame?.adapter === 'stream-json') {
      adapterMode.value = frame.adapter;
    }
  }

  /**
   * The socket for a Chat/Terminal switch. A switch is a command, so it takes the commands' rule (M8, plan 8.7): at most
   * 10 s, then ER-5 for the view asked for, and forgotten. Never kept for a later open, which minutes on would convert a
   * conversation long after the person switched.
   */
  async function switchSocket(view: 'chat' | 'terminal'): Promise<boolean> {
    const forPane = paneId.value;
    const opened = await socketWithin(COMMAND_SOCKET_MS);

    // The view moved meanwhile: the socket now open is another conversation's, which nobody switched.
    if (paneId.value !== forPane) {
      return false;
    }
    if (!opened) {
      error.value = adapterTroubleLine(view, agentWord());

      return false;
    }

    return true;
  }

  /** Hand a conversation back from tmux to its structured adapter (e.g. when returning from Terminal to Chat). */
  async function handoffToAdapter(target?: 'acp' | 'stream-json'): Promise<boolean> {
    // The owner's Chat/Terminal switch alone may change what runs (plan 8.4): never another person's conversation.
    if (!ownRow()) {
      return false;
    }
    // A second press while one waits sends nothing more.
    if (handingOff.value) {
      return false;
    }
    const next: 'acp' | 'stream-json' = target
      || (adapterMode.value !== 'tmux' ? adapterMode.value : (cli.value === 'agy' ? 'acp' : 'stream-json'));

    handingOff.value = true;
    try {
      if (!await switchSocket('chat')) {
        return false;
      }
      const ack = await sendAdapterCommand('handoff_to_adapter', { adapter: next });

      if (ack?.ok === false) {
        throw new Error(String(ack.error || 'Could not resume structured adapter'));
      }
      adapterMode.value = (ack?.adapter || next) as 'tmux' | 'acp' | 'stream-json';

      return true;
    } finally {
      handingOff.value = false;
    }
  }

  /** Cleanly hand a structured adapter conversation back to tmux before interactive terminal takeover. */
  async function handoffToTmux(): Promise<boolean> {
    if (!ownRow()) {
      return false;
    }
    if (adapterMode.value === 'tmux') {
      return true;
    }
    // A second press while one waits sends nothing more.
    if (handingOff.value) {
      return false;
    }
    handingOff.value = true;
    try {
      if (!await switchSocket('terminal')) {
        return false;
      }
      const ack = await sendAdapterCommand('handoff_to_tmux');

      if (ack?.ok === false) {
        throw new Error(String(ack.error || 'Could not hand off to terminal'));
      }
      adapterMode.value = 'tmux';
      adapterSnapshot = null;

      return true;
    } finally {
      handingOff.value = false;
    }
  }

  /** One message to agents-api over the push; false when there is no socket to say it on. */
  function tell(message: Record<string, unknown>): boolean {
    try {
      socket?.send(JSON.stringify(message));

      return !!socket;
    } catch {
      return false;
    }
  }

  /** Read from the offsets the view holds: what to do when a read did not join them. Once until it is answered. */
  function resync(): void {
    if (resyncing || !socket || socket.readyState !== 1) {
      return;
    }
    resyncing = ++asked;
    tell({ ask: resyncing, resync: { off: offset.value, soff: sub.value.offset, sub: view.value === 'main' ? '' : view.value } });
  }

  /** Read now over the push, following the view's subagent, and resolve when the answer has landed. */
  function askPush(): Promise<void> {
    const n = ++asked;

    return new Promise((resolve) => {
      const late = setTimeout(() => {
        answers.delete(n);
        resolve();
      }, PUSH_ASK_MS);

      answers.set(n, () => {
        clearTimeout(late);
        resolve();
      });
      if (!tell({ ask: n, sub: view.value === 'main' ? '' : view.value })) {
        settle(n);
      }
    });
  }

  /** Every ask up to `n` answered, and the resync with them. */
  function settle(n: number): void {
    for (const [at, done] of [...answers]) {
      if (at <= n) {
        answers.delete(at);
        done();
      }
    }
    if (resyncing && resyncing <= n) {
      resyncing = 0;
    }
  }

  /**
   * What changes with the time and not the conversation - the busy line's seconds, a message not
   * recorded after a while, which subagents are still writing - done on the tick for a pushed chat,
   * which is not read again while nothing else changes. No request: what is held, derived again.
   */
  function retime(): void {
    clock.value = Date.now();
    if (adapterMode.value === 'tmux') {
      derive();
      prunePending();
    }
    polledAt.value = new Date().toISOString();
  }

  /**
   * The beat, while the tab is shown: a pushed chat's clock, a push that has gone quiet given up on,
   * and otherwise the read by asking that the chat falls back on - with the push opened again first
   * whenever it can be.
   */
  function tick(): void {
    if (!enabled.value || !inView() || restoring) {
      return;
    }
    sayTrouble();
    if (socket) {
      const quiet = Date.now() - heardAt;

      // Opened and never read, or silent past its beats: gone, however open it says it is.
      if ((!pushed.value && quiet > CHAT_SOCKET_OPEN_MS) || quiet > CHAT_SOCKET_SILENCE_MS) {
        const ws = socket;

        lost(ws, paneId.value);
        try {
          ws.close(4000, 'silent');
        } catch { /* already closed */ }
      } else if (pushed.value) {
        retime();
      }

      return;
    }
    follow();
    if (!socket && !isStructuredConversation()) {
      readByAsking();
    }
  }

  /** Start reading: the push where it can be had, else a read by asking, which the tick goes on with. */
  function begin(): void {
    startConnecting();
    follow();
    if (!socket && !isStructuredConversation()) {
      readByAsking();
    }
  }

  /** Hidden: no socket and nothing timed. Shown: the push again, whose first read catches the view up. */
  function onVisibility(): void {
    if (!inView()) {
      unfollow();
      // A phone may not bring this tab back: what it holds is kept now.
      keepNow();
    } else if (enabled.value) {
      // What failed before the tab was put away is not a run of failures now: it starts again from here.
      trouble = chatTroubleNone();
      sayTrouble();
      reconnectNow('visible');
      begin();
    }
  }

  /* ── Kept by this browser (chat-cache.mjs) ───────────────────────────────────────────────── */

  /** Whose conversations this chat keeps and finds: the Rancher principal, '' until known (and then nothing is kept). */
  let keptOwner = '';
  /** The conversation the held lines are of, so a view moving to another keeps the one it is leaving. */
  let heldFor = paneId.value;
  /** Looking for a kept copy: nothing reads until it is drawn or found missing. */
  let restoring: Promise<void> | null = null;
  /** Raw record to kept record, so a save leans only what is new. */
  const leanMemo = new Map<string, string | null>();
  let keepTimer: ReturnType<typeof setTimeout> | null = null;

  const pause = (ms: number) => new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), ms);
  });

  /**
   * Draw what this browser kept of the conversation, if anything, before the first read: that read then asks only
   * for what came after it. Memory first (the drawer closed and opened again), then IndexedDB (a reload). Nothing
   * is drawn for a conversation that is not the person's own key, or once a read has landed.
   */
  async function restore(pane: string): Promise<void> {
    if (!inAgentPod.value || !pane) {
      return;
    }
    const asking = currentOwner().catch(() => '');

    // Known late is still known: what is held from then on is kept, though this open drew nothing kept.
    asking.then((known) => {
      keptOwner ||= known;
    });
    const owner = await Promise.race([asking, pause(KEPT_OWNER_WAIT_MS)]) || '';

    if (pane !== paneId.value) {
      return;
    }
    keptOwner ||= owner;
    const key = chatCacheKey(owner, pane);
    const born = conversationBorn(pane, (heardList.value?.conversations || []).find((c: any) => c?.id === pane));
    const fits = (snap: any) => chatCacheFits(snap, { owner, id: pane, cli: cli.value, born }) && pane === paneId.value && !offset.value && !lines.value.length;

    if (!key) {
      return;
    }
    let snap: any = chatCacheHeld(key);

    if (!fits(snap)) {
      snap = await Promise.race([KEPT.get(key), pause(KEPT_LOOK_WAIT_MS)]);
      if (!fits(snap)) {
        return;
      }
      chatCacheHold(snap);
    }
    file.value = snap.file;
    offset.value = snap.offset;
    historyStart.value = snap.start;
    remainder.value = '';
    hold(snap.lines);
    // The state is not derived from it: whether the conversation is running, working or asking is the first read's.
    fromCache.value = true;
    restarted.value++;
    prunePending();
  }

  /** Look for a kept copy, then read: the push, or by asking; and the menus' reads, which need no transcript. */
  function startReading(): void {
    const pane = paneId.value;

    // From the moment the chat is on screen, not from when the kept copy has been looked for.
    if (typeof startConnecting === 'function') {
      startConnecting();
    }
    const looking: Promise<void> = restore(pane).catch(() => {}).then(() => {
      if (restoring === looking) {
        restoring = null;
      }
      if (pane === paneId.value && enabled.value && !ended) {
        begin();
      }
    });

    restoring = looking;
    readCommands();
    readOptions();
  }

  /** Keep what is held a moment from now, at most once every KEPT_SAVE_MS while the transcript grows. */
  function keepSoon(): void {
    if (!keepTimer && keptOwner) {
      keepTimer = setTimeout(keepNow, KEPT_SAVE_MS);
    }
  }

  /** Keep what is held now: in memory at once, and in IndexedDB behind it. Not a kept copy no read has joined yet. */
  function keepNow(): void {
    if (keepTimer) {
      clearTimeout(keepTimer);
      keepTimer = null;
    }
    if (!keptOwner || !inAgentPod.value || fromCache.value) {
      return;
    }
    const snap = chatCacheSnapshot({
      owner: keptOwner, id: heldFor, cli: cli.value, file: file.value, offset: offset.value, remainder: remainder.value, lines: lines.value,
    }, { memo: leanMemo });

    if (snap) {
      chatCacheHold(snap);
      KEPT.put(snap);
    }
  }

  /** The kept copy was not this file's any more: forgotten, and the conversation read again from nothing. */
  function forgetKept(): void {
    const key = chatCacheKey(keptOwner, heldFor);

    chatCacheLetGo(key);
    KEPT.drop(key);
    fromCache.value = false;
    file.value = '';
    offset.value = 0;
    historyStart.value = 0;
    lines.value = [];
    remainder.value = '';
    messages.value = [];
    entries.value = [];
    leanMemo.clear();
    restarted.value++;
  }

  /* ── Lifecycle ────────────────────────────────────────────────────────────────────────────── */

  // Written on every change rather than at the point of sending: a message is also removed when
  // the transcript catches up with it, and a store that only ever grew would resurrect retired
  // messages on the next visit.
  watch(pending, (list) => writeSending(paneId.value, list), { deep: true });
  // The images agy's tool calls name (`media`), read once each into `thumbs` for the rows above.
  watch(messages, (list) => {
    chatLine.settle(list);
    for (const m of list) {
      for (const t of m.tools || []) {
        for (const one of (Array.isArray((t as any).media) ? (t as any).media : [])) {
          if (one?.path && !thumbs.value[one.path]) {
            thumbFor(String(one.path)).catch(() => {});
          }
        }
      }
    }
  });

  /**
   * The draft, kept as it is typed: a moment after the typing stops, and at once when the box is emptied
   * (a sent message must not come back on the next load). Pictures are kept as the paths they are sent as.
   * Written out too when the page is put away (a refresh, a phone backgrounding the tab) or this view goes.
   */
  const keepDraft = (pane: string) => writeDraft(pane, expandImages(draft.value, draftImages.value));
  const draftSaving = draftSaver(() => keepDraft(paneId.value));

  // A keystroke warms a resting chat for its owner (CC-4), in whichever box it was typed: any change that leaves text,
  // since warm() itself sends one a rest. Heard as it happens (sync), so the draft another conversation brings back
  // when the view moves to it is told apart (draftMoving): that is opening it, which warms nothing (CC-3).
  let draftMoving = false;

  watch(draft, (text) => {
    if (text.trim() && !draftMoving) {
      warm();
    }
    // Words that land whole just after an Enter found the box empty are what it was pressed for: sent once the box has
    // drawn them, so the send's clearing is drawn too. One typed character is the next message.
    if (enterOnEmpty && text.trim()) {
      const landed = !draftMoving && text.trim().length > 1 && Date.now() - enterOnEmpty < ENTER_LANDS_MS;

      enterOnEmpty = 0;
      if (landed) {
        nextTick(() => send());
      }
    }
  }, { flush: 'sync' });
  watch(draft, (text) => {
    if (text.trim()) {
      draftSaving.schedule();
    } else {
      draftSaving.cancel();
      writeDraft(paneId.value, '');
    }
  });
  const flushDraft = () => draftSaving.flush();
  // A phone puts a tab away without a pagehide, and may reload it when it comes back.
  const flushDraftHidden = () => {
    if (document.visibilityState === 'hidden') {
      flushDraft();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', flushDraftHidden);
  }

  /**
   * Everything read about the conversation dropped and read again from nothing: another conversation in this
   * view, whose words must not show inside this one's, or this one's CLI found to be another (its transcript is
   * somewhere else and reads differently).
   */
  function readAgain(now: string): void {
    const another = heldFor !== now;

    // The conversation being left, kept as it was; not this one under another CLI, whose transcript is elsewhere.
    if (heldFor !== now) {
      keepNow();
    }
    heldFor = now;
    trouble = chatTroubleNone();
    stale.value = '';
    fromCache.value = false;
    leanMemo.clear();
    // Nothing of this conversation has been read yet: what the last one's read said is not this one's.
    polledAt.value = '';
    messages.value = [];
    lines.value = [];
    remainder.value = '';
    offset.value = 0;
    file.value = '';
    entries.value = [];
    hook.value = null;
    paneText.value = '';
    tails.value = {};
    sentSubagents.value = null;
    view.value = 'main';
    sub.value = {
      offset: 0, lines: [], remainder: '', messages: [],
    };
    pending.value = readPending(now);
    checkAgain.clear();
    checkingNow = '';
    options.value = noOptions();
    seekingModelIn = '';
    // Or the last conversation's model is what this one says until the first poll lands.
    state.value = { ...state.value, ...noModelEvidence() };
    picked.value = { model: null, effort: null };
    agyRead.value = null;
    agyPicked.value = {};
    media.value = null;
    canForceSend.value = false;
    forcing.value = false;
    // An Enter pressed in the last conversation is not this one's to send.
    sendAfter = false;
    enterOnEmpty = 0;
    error.value = '';
    // The same conversation stays on the road it is on (its CLI learned late is not a reason to type into it);
    // another starts from what its host says.
    if (another || adapterMode.value === 'tmux') {
      adapterMode.value = adapterAtStart();
    }
    adapterSnapshot = null;
    resetConnecting();
    restarted.value++;
    // The push was this conversation's: closed, and the next one opened from nothing.
    unfollow();
    attempts = 0;
    refusedFor = '';
    if (enabled.value) {
      startReading();
    }
  }

  // Another conversation, or this one's CLI learned after the chat began - the document can arrive after a
  // chat its command misnamed. One watcher for both, so a conversation and its CLI changing together read once.
  watch([paneId, cli], ([now, nowCli], [before, beforeCli]) => {
    if (now === before) {
      if (nowCli !== beforeCli) {
        readAgain(now);
      }

      return;
    }
    // Each conversation its own draft: the one being left keeps what was typed in it, and this one gets
    // back its own. From no conversation at all to one (a box typed into before its conversation is
    // made), what was typed was for this one, and stays in the box.
    takeOver(now);
    draftMoving = true;
    draftSaving.cancel();
    if (before) {
      keepDraft(before);
      draft.value = readDraft(now);
      draftImages.value = {};
    }
    draftMoving = false;
    readAgain(now);
  });

  /*
   * dev-api's conversations document, heard from here on. At the end of the setup, after every declaration: a list
   * already loaded is handed to the listener at once, inside this call, and a listener that ran earlier in the setup
   * reached state not yet declared (`roadWaiters`), which threw and left every chat blank (0.3.10002). What can call
   * back at once, this and the immediate watcher below, goes after every `const` and `let` of the setup.
   */
  const unhear = onConversations((answer) => {
    heardList.value = answer;
    roadMaybeKnown();
  });

  /**
   * Reading starts when the host says it may, not at mount.
   *
   * A chat can be on the page before the conversation behind it is made, so a poll on mount would
   * be an exec every 1.5 seconds into a pane that does not exist. `immediate` so a host that is enabled from the start
   * - every chat in the drawer - behaves exactly as it did when this was `mounted()`.
   */
  watch(enabled, (on) => {
    if (!on) {
      unfollow();

      return;
    }
    startReading();
  }, { immediate: true });

  onMounted(() => {
    timer = setInterval(tick, POLL_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', keepNow);
      window.addEventListener('offline', wentOffline);
      window.addEventListener('online', onlineNow);
      window.addEventListener('focus', focusNow);
    }
  });

  onBeforeUnmount(() => {
    if (timer) {
      clearInterval(timer);
    }
    sayNotice('');
    flushDraft();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', flushDraftHidden);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', keepNow);
      window.removeEventListener('offline', wentOffline);
      window.removeEventListener('online', onlineNow);
      window.removeEventListener('focus', focusNow);
    }
    // Kept for the next time this conversation is opened in this tab: the drawer closed, or the page left.
    keepNow();
    resetConnecting();
    unhear();
    leave();
  });

  return {
    // Where
    cli,
    argv,
    shellAt,
    paneId,
    workdir,
    paneHome,
    prefix,
    enabled,
    // What it is
    messages,
    entries,
    hook,
    sessionCost,
    file,
    state,
    pane,
    typedBy,
    paneText,
    paneTail,
    signedOut,
    cliKnown,
    attached,
    alive,
    polledAt,
    pushed,
    reconnecting,
    reconnectFailed,
    retryReconnect,
    adapterMode,
    structured,
    connecting,
    heldCount,
    heldNote,
    chatLine:   chatLine.line,
    chatOut:    chatLine.out,
    wakeWords:  workspaceWake.words,
    warm,
    composerFocus,
    composerPress,
    hiddenByTurn,
    warmFailed,
    clock,
    error,
    stale,
    notice,
    fromCache,
    turns,
    view,
    agents,
    agentRows,
    workingAgents,
    subagents,
    turnAt,
    grew,
    restarted,
    atStart,
    loadingEarlier,
    prepended,
    // What is on its way
    draft,
    draftMarked,
    draftImages,
    caret,
    sending,
    canSend,
    canForceSend,
    forcing,
    working,
    machineWaiting,
    stopping,
    answering,
    pasting,
    pending,
    code,
    panel,
    manager,
    takenOver,
    uploads,
    // What it can be set to
    options,
    modelInfo,
    modelChoices,
    effortChoices,
    mcp,
    thinking,
    optionBusy,
    commands,
    custom,
    slashSpot,
    slashMatches,
    media,
    thumbs,
    // Doing
    run,
    keys,
    say,
    poll,
    loadEarlier,
    start,
    show,
    send,
    forceSend,
    sendAnyway,
    clearSecretDraft,
    secretWarning,
    resend,
    discard,
    pickCommand,
    mention,
    choose,
    nextQuestion,
    answerOther,
    typeText,
    submitCode,
    stop,
    handoffToAdapter,
    handoffToTmux,
    login,
    escapePane,
    cancelResume,
    updateNotice,
    restart,
    restartWouldDrop,
    restartNow,
    restartWhenDone,
    cancelRestart,
    applyOption,
    openManager,
    readOptions,
    readMcp,
    readCommands,
    readThinking,
    toggleThinking,
    readAbout,
    readFiles,
    mediaTarget,
    thumbFor,
    pathExists,
    attachImage,
    uploadAttachment,
    hookContext,
    when,
    firstLine,
  };
}
