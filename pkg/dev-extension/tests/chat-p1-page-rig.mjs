// The page rig for P1's page tests (C2, C4, C6, C7): chat-conversation.ts itself, sliced. The real send, resend, stop,
// choose, answerOther, applyOption, restartNow, every function that types into or reads a terminal and the whole push
// section. What reaches the pod is recorded: each request agents-api would get for the pane (`rig.requests`) and each
// frame on the chat socket (`rig.frames`). The socket is a fake that opens, answers and drops when the test says.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
export const chatSource = read('chat-conversation.ts');

export function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);
  const rest = text.slice(start);
  const m = /\n\}(?: as const;)?\n/.exec(rest);

  return rest.slice(0, m.index + m[0].length);
}

export function innerFn(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf('\n  }\n', start) + 5);
}

export function lineOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf(';\n', start) + 2);
}

/** The functions that type into, start or read a conversation's terminal, and what they return when they do not. */
export const FLOOR = ['keys', 'say', 'start', 'wake', 'screenNow', 'typeText', 'questionOnScreen'];
/** The actions of M7 that have no structured meaning: each returns without a request. */
export const NO_TMUX = ['nextQuestion', 'submitCode', 'cancelResume', 'escapePane', 'openManager', 'applyAgyOption'];
/** What writes to a pane or starts one: a structured chat's path never reaches these but through restartNow's start. */
export const TMUX_WRITES = ['pressConversationKeys', 'typeIntoConversation', 'startConversationPane', 'conversationReady', 'paneSendScript', 'paneReadyScript'];

/** A floor function, recording that it was called before anything else it does: a guard above it that failed shows here. */
export function floorFn(name) {
  return innerFn(chatSource, `  async function ${ name }(`).replace(/\{\n/, `{\n    rig.floor.push(${ JSON.stringify(name) });\n`);
}

export async function makeRig({
  adapter = 'acp', cliName = 'agy', listing = null, launch = null, noWarm = false, session = 'conv-fake-1',
} = {}) {
  const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const push = chatSource.slice(chatSource.indexOf('  const pushed = ref(false);'), chatSource.indexOf('  /* ── Kept by this browser'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-routing-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, [
    `import { sendRoute, permissionDetail } from ${ url('chat-dialog.mjs') };`,
    `import { readFrames, readSpan, isFramed, frameNonce } from ${ url('chat-frames.mjs') };`,
    `import { chatSocketQuery, chatSocketRetry, CHAT_SOCKET_BEAT_MS, CHAT_SOCKET_CLOSE_RESTART, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS } from ${ url('chat-socket.mjs') };`,
    `import { chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine } from ${ url('chat-quiet.mjs') };`,
    `import { formatToolOutput } from ${ url('chat-format.mjs') };`,
    `import { isCompactText, noteOf } from ${ url('chat-transcript.mjs') };`,
    `import { keptMessages, promptKey, resendPlan, updateWords, RAW_WORDS } from ${ url('chat-state.mjs') };`,
    `import { RESTART_NONE, inTurn, restartFailure } from ${ url('chat-restart.mjs') };`,
    `import { decisionOf, planKey } from ${ url('chat-ask-record.mjs') };`,
    `import { freshSteps, stepChoose, stepDialog, stepQuestions } from ${ url('chat-ask-steps.mjs') };`,
    `import { conversationMachine } from ${ url('conversation-id.mjs') };`,
    'type ChatMessage = any;',
    'type ChatToolCall = any;',
    'type ConversationDialog = any;',
    'type DialogOption = any;',
    'const ref = <T>(value: T) => ({ value });',
    'const computed = <T>(fn: () => T) => ({ get value() { return fn(); } });',
    // After the draw, as Vue's: a microtask here, which `flush` runs.
    'const nextTick = (fn?: any) => Promise.resolve().then(fn);',
    'export const rig: any = { floor: [] as string[], requests: [] as any[], frames: [] as any[], notes: [] as any[], calls: [] as any[], sockets: [] as any[], answer: null as any, hidden: false, watchers: [] as any[] };',
    'const req = (...r: any[]) => { rig.requests.push(r); };',
    // The socket: closed until the test opens it, and each command answered as `rig.answer` says (ok by default; null holds the ack back).
    'class FakeWebSocket {',
    '  url: string; readyState = 0; onopen: any = null; onmessage: any = null; onerror: any = null; onclose: any = null;',
    '  constructor(u: string) { this.url = u; rig.sockets.push(this); }',
    '  open() { this.readyState = 1; this.onopen?.(); }',
    '  say(frame: any) { this.onmessage?.({ data: JSON.stringify(frame) }); }',
    '  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }',
    '  send(raw: string) {',
    '    const msg = JSON.parse(raw);',
    // What the page can take, said once a socket and never answered: no command of the person's.
    '    if (msg.cmd === "joins_turns") { rig.joins = (rig.joins || 0) + 1; return; }',
    '    rig.frames.push(msg);',
    '    if (!msg.cmd) { return; }',
    '    const reply = rig.answer ? rig.answer(msg) : { ok: true };',
    '    if (reply) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ kind: "adapter_ack", cmd: msg.cmd, cmdId: msg.cmdId, ...reply }) })); }',
    '  }',
    '  close() { this.readyState = 3; }',
    '}',
    'const WebSocket: any = FakeWebSocket;',
    'const document = { get hidden() { return rig.hidden; } };',
    // As Vue's: the source is read when the watch is made (a getter that reaches state not declared yet throws here, as
    // it would on the page), and an immediate one runs at once.
    'const readSource = (src: any) => (Array.isArray(src) ? src.map(readSource) : (typeof src === "function" ? src() : src?.value));',
    'const watch = (src: any, cb: any, opts?: any) => { const now = readSource(src); rig.watchers.push({ src, cb, sync: opts?.flush === "sync" }); if (opts?.immediate) { cb(now, undefined); } };',
    // As conversations.ts: the list held now is handed to a new listener at once, inside the call.
    `rig.heard = ${ JSON.stringify(listing) };`,
    'rig.listeners = [];',
    'const onConversations = (listener: any) => { rig.listeners.push(listener); if (rig.heard) { listener(rig.heard); } return () => { rig.listeners = rig.listeners.filter((l: any) => l !== listener); }; };',
    `const noWarmAtLoad = ${ noWarm };`,
    'const PUSH_ASK_MS = 10_000;',
    'const POLL_MS = 1500;',
    'const enabled = ref(true);',
    'const inAgentPod = ref(true);',
    `const paneId = ref(${ JSON.stringify(session) });`,
    lineOf(chatSource, '  const onMachine = computed('),
    `const cli = ref<any>(${ JSON.stringify(cliName) });`,
    `const from = ref<any>({ session: ${ JSON.stringify(session) }, mode: ${ JSON.stringify(cliName) }${ adapter ? `, adapter: ${ JSON.stringify(adapter) }` : '' } });`,
    `const heardList = ref<any>(${ JSON.stringify(listing) });`,
    `const conversationLaunch = (id: string) => (${ JSON.stringify(launch) });`,
    'const workdir = ref("/workspaces/fake/dashboard");',
    'const paneHome = ref("/workspace/.home");',
    'const view = ref("main");',
    'const sub = ref({ offset: 0, lines: [], remainder: "", messages: [] });',
    'const offset = ref(0);',
    'const historyStart = ref(0);',
    'const file = ref("");',
    'const lines = ref<string[]>([]);',
    'const remainder = ref("");',
    'const messages = ref<any[]>([]);',
    'const entries = ref<any[]>([]);',
    'const hook = ref<any>(null);',
    'const alive = ref(false);',
    'const attached = ref(true);',
    'const paneText = ref("");',
    'const agyStatus = ref<any>(null);',
    'const state = ref<any>({ phase: "idle", status: "", queue: [], question: null, login: null, model: "", effort: "", cost: null });',
    'const pane = ref<any>({ busy: false, idle: true, gone: false, dialog: null, picker: null, status: "" });',
    // What the page remembers of a permission or plan it put up (QH3): choose and stop write it.
    chatSource.slice(chatSource.indexOf('  const asks = ref<'), chatSource.indexOf('  /**\n   * When the view was last known to be current')),
    'const polledAt = ref("");',
    'const clock = ref(Date.now());',
    'const grew = ref(0);',
    'const restarted = ref(0);',
    'const error = ref("");',
    'const stale = ref("");',
    // A sync watcher hears each change as it is made, as Vue's does.
    'const draft: any = (() => { let v = ""; return { get value() { return v; }, set value(next: string) { const was = v; v = next; for (const w of rig.watchers) { if (w.src === draft && w.sync) { w.cb(next, was); } } } }; })();',
    'const draftImages = ref<Record<string, any>>({});',
    'const uploads = ref<Promise<any>[]>([]);',
    'const pending = ref<any[]>([]);',
    'const sentTexts = ref<string[]>([]);',
    'const sending = ref(false);',
    'const pasting = ref("");',
    'const manager = ref("");',
    'const code = ref("");',
    'const secretWarning = ref(false);',
    'let secretAllowed = false;',
    lineOf(chatSource, '  const structured = computed('),
    lineOf(chatSource, '  const canSend = computed('),
    lineOf(chatSource, '  const heldCount = computed('),
    lineOf(chatSource, '  const roadWait = ref('),
    lineOf(chatSource, '  const handingOff = ref('),
    lineOf(chatSource, '  const connecting = computed('),
    innerFn(chatSource, '  function waitsOnWake('),
    lineOf(chatSource, '  const wakingCount = computed('),
    chatSource.slice(chatSource.indexOf('  const heldNote = computed('), chatSource.indexOf('\n  });\n', chatSource.indexOf('  const heldNote = computed(')) + 7),
    lineOf(chatSource, '  const takenOver = computed('),
    'const canForceSend = ref(false);',
    'const forcing = ref(false);',
    'let forceNextSend = false;',
    lineOf(chatSource, '  let sendAfter = '),
    lineOf(chatSource, '  let enterOnEmpty = '),
    lineOf(chatSource, '  const ENTER_LANDS_MS = '),
    'const tails = ref<any>({});',
    'const sentSubagents = ref<any>(null);',
    'const picks = ref<any>({});',
    'const picked = ref<any>({ model: null, effort: null });',
    'const optionBusy = ref("");',
    'const agyFamilies = ref<any[]>([{ name: "Fake Family", id: "fake-family" }]);',
    'const agyPicked = ref<Record<string, string>>({});',
    'const agyNow = ref<any>({});',
    'const agyModelId = (family: any) => family?.id || "";',
    'const isSafeOptionValue = (v: string) => /^[A-Za-z0-9._:/-]+$/.test(v);',
    'const pickedChoice = (_k: string, v: string) => v;',
    'const canRestart = ref(true);',
    'const restart = ref<any>({ ...RESTART_NONE });',
    'const shellAt = ref(-1);',
    'const argv = ref<string[]>([]);',
    'const prefix = ref<string[]>([]);',
    'let restoring: any = null;',
    'let trouble = chatTroubleNone();',
    'let checkingNow = "";',
    'const checkAgain = new Map();',
    'const typing = new Set<string>();',
    'const pendingKey = () => `pending-${ Date.now().toString(36) }-${ Math.random() }`;',
    'const onItsWay = new Map<string, Promise<boolean>>();',
    'const sentCheckWait = () => 5000;',
    // What reaches the pod: recorded, and answered as agents-api would.
    'const pressConversationKeys = async(id: string, k: string[]) => req("keys", id, k);',
    // `rig.holdType`, a promise, keeps a tmux send on its way until the test settles it.
    'const typeIntoConversation = async(id: string, t: string) => { req("type", id, t); if (rig.holdType) { await rig.holdType; } if (rig.fails?.type) { throw rig.fails.type; } return { ok: true }; };',
    // A start answers what it ran as dev-api does (`rig.started`, chats P1 B3), kept as conversations.ts keeps it.
    'const startedAs = new Map<string, string>();',
    'const startedAdapter = (id: string) => startedAs.get(id) || "";',
    'const startConversationPane = async(id: string, o?: any) => { req("start", id); const ran = rig.started || ""; if (ran) { startedAs.set(id, ran); } return ran; };',
    'const conversationReady = async(id: string) => req("ready", id);',
    // Not in line for room, and its workspace not paused (chat-line.ts; tests/chat-line.test.mjs has those).
    'const chatLine = { waits: { value: false }, say: () => {}, settle: () => {} };',
    'const workspaceWake = { sent: async() => {} };',
    'const restConversation = async(id: string) => { req("rest", id); if (rig.fails?.rest) { throw rig.fails.rest; } };',
    'const readConversationPlace = async(id: string, what: string) => { req("read", id, what); return { text: "", ready: true }; };',
    'const run = async(cmd: string) => { req("run", cmd); return ""; };',
    'const askAgentSignin = async() => { rig.calls.push(["signin"]); return true; };',
    'const askSent = async(p: any) => { req("askSent", p.text); return "unrecorded"; };',
    'const paneSendScript = () => [];',
    'const paneReadyScript = () => [];',
    'const devNote = (...args: any[]) => { rig.notes.push(args); };',
    'const sayNotice = (t: string) => rig.calls.push(["notice", t]);',
    'const connectionLooksSecret = () => false;',
    'const expandImages = (t: string) => t;',
    'const sentSeen = () => false;',
    'const releaseImages = () => {};',
    'const wait = async() => {};',
    'const waitUntil = async() => true;',
    'const replyToDialog = async() => "";',
    'const terminalOnly = () => false;',
    'const echoTerminal = async() => {};',
    'const managerIn = () => "";',
    'const taskDone = (x: any) => rig.calls.push(["taskDone", x.task]);',
    'const notePick = () => {};',
    'const keepNow = () => {};',
    'const wasStable = () => true;',
    'const uiAggStreamProbe = async() => ({ absent: false, status: 500, why: "" });',
    'const notePageStream = () => {};',
    'const projectKey = () => "-workspaces-fake-dashboard";',
    'const conversationChatUrl = (id: string, q: string) => `ws://fake/${ id }/chat?${ q }`;',
    'const readOk = () => {};',
    'const readFailed = () => {};',
    'const sayTrouble = () => {};',
    'const absorb = () => true;',
    'const clearManager = () => {};',
    'const deriveState = () => ({ phase: "idle", queue: [] });',
    'const agyState = () => ({ phase: "idle", queue: [] });',
    'const paneFromState = () => ({ busy: false, idle: true, gone: false, dialog: null, picker: null, status: "" });',
    'const withPlanFile = (v: any) => v;',
    'const settlePicked = (p: any) => p;',
    'const reconcilePending = (list: any) => list;',
    'const checkUnconfirmed = () => {};',
    'const agyKeys = async() => { req("agyKeys"); return true; };',
    'const pressChoice = async() => req("pressChoice");',
    'const denyAndSay = async() => req("denyAndSay");',
    'const readAgyFooter = async() => {};',
    'const readOptions = async() => {};',
    'const readByAsking = async() => req("readByAsking");',
    innerFn(chatSource, '  async function poll('),
    fnOf(chatSource, 'export const DIALOG_REFUSAL_COPY'),
    fnOf(chatSource, 'export function dialogRefusalMessage('),
    fnOf(chatSource, 'export function dialogRefusalError('),
    fnOf(chatSource, 'export function isDialogRefusalError('),
    fnOf(chatSource, 'export function normalizeAdapterTurn('),
    fnOf(chatSource, 'export function dialogFromAdapterRequests('),
    // The adapters' own words in a state's error (M6), with the function that says them.
    fnOf(chatSource, 'export const ADAPTER_EXIT_WORDS'),
    fnOf(chatSource, 'export function saidByStatusRow('),
    fnOf(chatSource, 'export function adapterErrorOf('),
    fnOf(chatSource, 'export function turnStart('),
    fnOf(chatSource, 'export function projectAdapterState('),
    fnOf(chatSource, 'export function adapterTroubleLine('),
    innerFn(chatSource, '  function settleCopy('),
    innerFn(chatSource, '  function derive('),
    innerFn(chatSource, '  function prunePending('),
    innerFn(chatSource, '  async function send('),
    innerFn(chatSource, '  async function resend('),
    'function discard(p: any) { pending.value = pending.value.filter((x: any) => x.key !== p.key); }',
    innerFn(chatSource, '  async function choose('),
    innerFn(chatSource, '  async function answerOther('),
    innerFn(chatSource, '  async function stop('),
    innerFn(chatSource, '  async function applyOption('),
    innerFn(chatSource, '  async function restartNow('),
    ...FLOOR.map(floorFn),
    ...NO_TMUX.map((name) => innerFn(chatSource, `  async function ${ name }(`)),
    innerFn(chatSource, '  async function login('),
    push,
    // The draft's watcher that warms: what typing does, run by `typeInto`.
    chatSource.slice(chatSource.indexOf('  // A keystroke warms a resting chat'), chatSource.indexOf('\n  }, { flush: \'sync\' });\n', chatSource.indexOf('  // A keystroke warms a resting chat')) + 27),
    // The draft a conversation gets back when the view moves to it: the paneId watcher's own lines.
    'const readDraft = (id: string) => (rig.drafts || {})[id] || "";',
    'const draftSaving = { cancel: () => {} };',
    'const keepDraft = (id: string) => { rig.kept = [...(rig.kept || []), id]; };',
    `export function draftBack(now: string, before = 'conv-fake-before') {\n${ /\n( +draftMoving = true;\n +draftSaving\.cancel\(\);\n +if \(before\) \{\n[\s\S]*?\n +draftMoving = false;)\n/.exec(chatSource)[1] }\n}`,
    // The setup's subscription to the list, after everything, where the setup has it.
    chatSource.slice(chatSource.indexOf('  const unhear = onConversations('), chatSource.indexOf('\n  });\n', chatSource.indexOf('  const unhear = onConversations(')) + 6),
    'export const read = () => ({ socket, stateSinceOpen, attempts, retryTimer, refused, refusedFor });',
    'export const set = (o: any) => { if ("refused" in o) { refused = o.refused; } if ("refusedFor" in o) { refusedFor = o.refusedFor; } };',
    'export {',
    '  asks, steps, sentSubagents, cli, from, heardList, adapterMode, state, pane, paneText, messages, draft, pending, error, attached, alive, polledAt, canSend, structured, connecting, heldCount, heldNote,',
    '  takenOver, manager, code, optionBusy, stopping, answering, reconnecting, reconnectFailed, restart,',
    '  follow, unfollow, heard, begin, send, resend, discard, choose, answerOther, stop, applyOption, restartNow, login, retryReconnect,',
    '  warm, composerFocus, composerPress, hiddenByTurn, warmFailed, pasting, wakingCount, waitsOnWake, roadWait, reconnectNow, wentOffline, handoffToAdapter, handoffToTmux, poll, askPush, sending, adapterTrouble, paneId,',
    `  ${ [...FLOOR, ...NO_TMUX].join(', ') },`,
    '};',
  ].join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Let what is queued run: acks come on microtasks, and each await in the drain is one more. */
export async function flush(n = 40) {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
  }
}

export const socketOf = (mod) => mod.rig.sockets[mod.rig.sockets.length - 1];
export const stateFrame = (extra = {}) => ({ kind: 'adapter_state', adapter: 'acp', state: { phase: 'idle', activeRequests: [], turns: [], ...extra } });
export const turnsOf = (mod) => mod.rig.frames.filter((f) => f.cmd === 'send_turn').map((f) => f.text);
export const tmuxRequests = (mod) => mod.rig.requests.filter((r) => ['keys', 'type', 'start', 'ready', 'run', 'readByAsking', 'agyKeys', 'pressChoice', 'denyAndSay'].includes(r[0]) || (r[0] === 'read' && r[2] === 'screen'));

/** A structured chat open and told where its conversation is: what a chat on screen has once it is connected. */
export async function connected(mod) {
  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
}

/** Typing into the box: the draft changes, and its watchers hear it as Vue's would (a sync one as it is set). */
export function typeInto(mod, text) {
  const before = mod.draft.value;

  mod.draft.value = text;
  for (const w of mod.rig.watchers) {
    if (w.src === mod.draft && !w.sync) {
      w.cb(text, before);
    }
  }
}

export async function typed(mod, text) {
  mod.draft.value = text;
  await mod.send();
  await flush();
}
