// Phase 2 Wave 1: Client canonical adapter projection, WebSocket command routing, and Terminal <-> Chat hand-off.
//
// Proves:
//   1. Canonical `adapter_state` and `adapter_event` frames project `phase`, `turns`, `queue`, and
//      `pane.dialog` (from `activeRequests`) directly, completely bypassing `deriveState`, `agyState`,
//      `dialogFromState`, and `reconcilePending`.
//   2. Zero phantom dialogs when `activeRequests` is empty, even if `paneText` contains lookalike prompts.
//   3. `send()`, `stop()`, `choose()`, and `answerOther()` route over WebSocket commands (`send_turn`,
//      `interrupt`, `respond_request`, `respond_input`) in structured adapter mode, with immediate
//      `adapter_ack` handling; a refused message stays on the log as not sent, never back in the box (P1).
//   4. `send()` keeps legacy `say()` for a tmux conversation; a structured one with the socket closed is held,
//      never typed into tmux, and goes on the socket once it opens (P1).
//   5. `handoffToTmux()` and `handoffToAdapter()` work both when the socket is open and when queued on connect.
//   6. `PodTerminal.vue` wires Terminal -> Chat `handoffToAdapter()` and skips background tmux attach for structured adapters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chatSocketMessage } from '../chat-socket.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const chatSource = read('chat-conversation.ts');
const podTerminalSource = read('components/PodTerminal.vue');
const chatPaneSource = read('components/ChatPane.vue');
const inlineChatSource = read('components/chat/InlineChat.vue');
const workspaceRailSource = read('components/WorkspaceRail.vue');

function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  const rest = text.slice(start);
  const m = /\n\}(?: as const;)?\n/.exec(rest);

  assert.ok(m, `${ head } end not found`);

  return rest.slice(0, m.index + m[0].length);
}

function innerFn(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf('\n  }\n', start) + 5);
}

async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-adapter-client-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function makeAdapterRig() {
  const sendRouteImport = pathToFileURL(path.join(PKG, 'chat-dialog.mjs')).href;
  const chatFramesImport = pathToFileURL(path.join(PKG, 'chat-frames.mjs')).href;
  const chatSocketImport = pathToFileURL(path.join(PKG, 'chat-socket.mjs')).href;
  const chatQuietImport = pathToFileURL(path.join(PKG, 'chat-quiet.mjs')).href;
  const chatFormatImport = pathToFileURL(path.join(PKG, 'chat-format.mjs')).href;
  const chatStateImport = pathToFileURL(path.join(PKG, 'chat-state.mjs')).href;
  const push = chatSource.slice(chatSource.indexOf('  const pushed = ref(false);'), chatSource.indexOf('  /* ── Kept by this browser'));

  return tsModule([
    `import { sendRoute, permissionDetail } from ${ JSON.stringify(sendRouteImport) };`,
    `import { readFrames, readSpan, isFramed, frameNonce } from ${ JSON.stringify(chatFramesImport) };`,
    `import { chatSocketQuery, chatSocketRetry, CHAT_SOCKET_CLOSE_RESTART, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS } from ${ JSON.stringify(chatSocketImport) };`,
    `import { chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine } from ${ JSON.stringify(chatQuietImport) };`,
    `import { formatToolOutput } from ${ JSON.stringify(chatFormatImport) };`,
    `import { isCompactText, noteOf } from ${ JSON.stringify(new URL('../chat-transcript.mjs', import.meta.url).href) };`,
    `import { keptMessages, promptKey, RAW_WORDS } from ${ JSON.stringify(chatStateImport) };`,
    `import { decisionOf, planKey } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-ask-record.mjs')).href) };`,
    `import { freshSteps, stepChoose, stepDialog, stepQuestions } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-ask-steps.mjs')).href) };`,
    'type ChatMessage = any;',
    'type ChatToolCall = any;',
    'type ConversationDialog = any;',
    'type DialogOption = any;',
    'const ref = <T>(value: T) => ({ value });',
    'const computed = <T>(fn: () => T) => ({ get value() { return fn(); } });',
    'const handingOff = ref(false);',
    'export const rig: any = {',
    '  sentFrames: [] as any[],',
    '  calls: [] as any[],',
    '  scrapeCalls: 0,',
    '  reconcileCalls: 0,',
    '  fakeWs: null as any,',
    '  autoAck: true,',
    '  ackOverride: null as ((msg: any) => any) | null,',
    '};',
    'class FakeWebSocket {',
    '  url: string;',
    '  readyState = 1;',
    '  onopen: any = null;',
    '  onmessage: any = null;',
    '  onerror: any = null;',
    '  onclose: any = null;',
    '  constructor(url: string) {',
    '    this.url = url;',
    '    rig.fakeWs = this;',
    '  }',
    '  send(raw: string) {',
    '    const msg = JSON.parse(raw);',
    '    rig.sentFrames.push(msg);',
    '    if (rig.ackOverride) {',
    '      const reply = rig.ackOverride(msg);',
    '      if (reply) {',
    '        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(reply) }));',
    '      }',
    '      return;',
    '    }',
    '    if (rig.autoAck && msg.cmd) {',
    '      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ kind: "adapter_ack", cmd: msg.cmd, cmdId: msg.cmdId, ok: true, adapter: msg.adapter }) }));',
    '    }',
    '  }',
    '  close() { this.readyState = 3; }',
    '}',
    'const WebSocket: any = FakeWebSocket;',
    'const document = { hidden: false };',
    'const PUSH_ASK_MS = 2000;',
    'const enabled = ref(true);',
    'const inAgentPod = ref(true);',
    'const paneId = ref("conv-adapter-1");',
    'const onMachine = ref(false);',
    'const cli = ref<"claude" | "agy">("agy");',
    'const from = ref<any>({ session: "conv-adapter-1", mode: "agy", adapter: "acp" });',
    'const heardList = ref<any>(null);',
    'const workdir = ref("/workspaces/ws/dashboard");',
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
    'const attached = ref(false);',
    'const paneText = ref("Question 1/1:\\n> 1. Fake scrollback option\\n");',
    'const agyStatus = ref<any>(null);',
    'const state = ref<any>({ phase: "absent", status: "", queue: [], question: null, login: null, model: "", effort: "", cost: null });',
    'const pane = ref<any>({ busy: false, idle: false, gone: false, dialog: null, picker: null, status: "" });',
    // What the page remembers of a permission or plan it put up (QH3): choose and stop write it. Its watch, which marks
    // a card seen, is chat-ask-record.test.mjs's to run.
    'const watch = () => {};',
    chatSource.slice(chatSource.indexOf('  const asks = ref<'), chatSource.indexOf('  /**\n   * When the view was last known to be current')),
    'const polledAt = ref("");',
    'const clock = ref(Date.now());',
    'const grew = ref(0);',
    'const restarted = ref(0);',
    'const error = ref("");',
    'const stale = ref("");',
    'const draft = ref("");',
    'const draftImages = ref<Record<string, any>>({});',
    'const uploads = ref<Promise<any>[]>([]);',
    'const pending = ref<any[]>([]);',
    'const sentTexts = ref<string[]>([]);',
    'const sending = ref(false);',
    'const pasting = ref("");',
    'const manager = ref("");',
    'const secretWarning = ref(false);',
    'let secretAllowed = false;',
    'const structured = computed(() => isStructuredConversation());',
    chatSource.slice(chatSource.indexOf('  const canSend = computed('), chatSource.indexOf('\n', chatSource.indexOf('  const canSend = computed('))),
    'const canForceSend = ref(false);',
    'const forcing = ref(false);',
    'let forceNextSend = false;',
    'let sendAfter = false;',
    'let enterOnEmpty = 0;',
    'const tails = ref<any>({});',
    'const picks = ref<any>({});',
    'const picked = ref<any>({ model: null, effort: null });',
    'const optionBusy = ref("");',
    'const agyFamilies = ref<any[]>([{ name: "Gemini 2.5 Pro", id: "gemini-2.5-pro" }]);',
    'const agyPicked = ref<Record<string, string>>({});',
    'const agyModelId = (family: any) => family?.id || "";',
    'const isSafeOptionValue = (v: string) => /^[A-Za-z0-9._:/-]+$/.test(v);',
    'const pickedChoice = (_k: string, v: string) => v;',
    'const start = async() => { rig.calls.push(["start"]); attached.value = true; };',
    'const readOptions = async() => { rig.calls.push(["readOptions"]); };',
    'const applyAgyOption = async(kind: string, value: string) => { rig.calls.push(["applyAgyOption", kind, value]); };',
    'let restoring: any = null;',
    'let trouble = chatTroubleNone();',
    'const sayNotice = (t: string) => rig.calls.push(["notice", t]);',
    'const connectionLooksSecret = () => false;',
    'const expandImages = (t: string) => t;',
    'const sentSeen = () => false;',
    'const releaseImages = () => {};',
    'const poll = async() => { rig.calls.push(["poll"]); };',
    'const readByAsking = async() => { rig.calls.push(["readByAsking"]); };',
    'const wake = async() => { rig.calls.push(["wake"]); attached.value = true; };',
    'const screenNow = async() => paneText.value;',
    'const wait = async() => {};',
    'const waitUntil = async() => true;',
    'const replyToDialog = async() => "";',
    'const terminalOnly = () => false;',
    'const echoTerminal = () => {};',
    'const managerIn = () => "";',
    'const taskDone = (x: any) => rig.calls.push(["taskDone", x]);',
    'const notePick = (...args: any[]) => rig.calls.push(["notePick", ...args]);',
    'const keepNow = () => {};',
    'const devNote = (...args: any[]) => rig.calls.push(["devNote", ...args]);',
    'const checkAgain = new Map();',
    'const typing = new Set<string>();',
    // Not in line for room (chat-line.ts; tests/chat-line.test.mjs has that).
    'const chatLine = { waits: { value: false }, say: () => {}, settle: () => {} };',
    'const workspaceWake = { sent: async() => {} };',
    'const pendingKey = () => `pending-${ Date.now().toString(36) }-${ Math.random() }`;',
    'const onItsWay = new Map<string, Promise<boolean>>();',
    'const sentCheckWait = () => 5000;',
    'const wasStable = () => true;',
    'const uiAggStreamProbe = async() => ({ absent: false, status: 500, why: "" });',
    'const notePageStream = () => {};',
    'const projectKey = () => "-workspaces-ws-dashboard";',
    'const conversationChatUrl = (id: string, q: string) => `ws://fake/${ id }/chat?${ q }`;',
    'const readOk = () => {};',
    'const readFailed = (w: string) => rig.calls.push(["readFailed", w]);',
    'const sayTrouble = () => {};',
    'const absorb = () => true;',
    'const clearManager = () => {};',
    'const deriveState = () => { rig.scrapeCalls++; return { phase: "question", queue: [] }; };',
    'const agyState = () => { rig.scrapeCalls++; return { phase: "question", queue: [] }; };',
    'const paneFromState = () => { rig.scrapeCalls++; return { busy: false, idle: false, gone: false, dialog: { prompt: "PHANTOM" }, picker: null, status: "" }; };',
    'const withPlanFile = (v: any) => v;',
    'const settlePicked = (p: any) => p;',
    'const reconcilePending = (list: any) => { rig.reconcileCalls++; return list; };',
    'const checkUnconfirmed = () => {};',
    'const say = async(text: string) => { rig.calls.push(["say", text]); };',
    'const keys = async(...args: string[]) => { rig.calls.push(["keys", args]); };',
    'const typeText = async(text: string) => { rig.calls.push(["typeText", text]); };',
    'const agyKeys = async() => { rig.calls.push(["agyKeys"]); return true; };',
    'const pressChoice = async() => { rig.calls.push(["pressChoice"]); };',
    'const questionOnScreen = async() => { rig.calls.push(["questionOnScreen"]); return true; };',
    'const denyAndSay = async() => { rig.calls.push(["denyAndSay"]); };',
    'const escapePane = async() => { rig.calls.push(["escapePane"]); };',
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
    innerFn(chatSource, '  async function choose('),
    innerFn(chatSource, '  async function answerOther('),
    innerFn(chatSource, '  async function stop('),
    innerFn(chatSource, '  async function applyOption('),
    push,
    'export {',
    '  cli, from, heardList, adapterMode, state, pane, paneText, messages, draft, pending, error, attached, alive, pushed, reconnecting, reconnectFailed, polledAt, grew, restarted, canSend,',
    '  follow, unfollow, heard, retime, tick, begin, retryReconnect, derive, prunePending, send, choose, answerOther, stop, applyOption, handoffToAdapter, handoffToTmux,',
    '};',
  ]);
}

test('a reply cut off before its first word stays in the chat, so that it can say so; an empty one that runs or was stopped does not', async() => {
  const mod = await makeAdapterRig();
  const shown = (status) => {
    mod.heard(JSON.stringify({
      kind:    'adapter_state',
      adapter: 'stream-json',
      state:   {
        phase: 'idle', activeRequests: [], turns: [{ id: 'q', role: 'user', text: 'hello' }, { id: `q-${ status }`, role: 'assistant', text: '', toolCalls: [], status }],
      },
    }));

    return mod.messages.value.map((m) => [m.role, !!m.interrupted]);
  };

  assert.deepEqual(shown('interrupted'), [['user', false], ['assistant', true]]);
  assert.deepEqual(shown('running'), [['user', false]]);
  assert.deepEqual(shown('cancelled'), [['user', false]]);
});

test('canonical adapter_state projection bypasses screen scraping and emits zero phantom dialogs', async() => {
  const mod = await makeAdapterRig();

  // Even though paneText holds a lookalike question, canonical adapter_state with empty activeRequests yields dialog: null.
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   {
      phase:           'idle',
      status:          'Ready',
      turns:           [{ id: 't1', role: 'user', text: 'hello' }, { id: 't2', role: 'assistant', text: 'hi there' }],
      activeRequests:  [],
      queuedFollowUps: ['next task'],
      model:           'gemini-2.5-pro',
      mode:            'agent',
    },
  }));

  assert.equal(mod.adapterMode.value, 'acp');
  assert.equal(mod.state.value.phase, 'idle');
  assert.deepEqual(mod.state.value.queue, ['next task']);
  assert.equal(mod.state.value.model, 'gemini-2.5-pro');
  assert.equal(mod.pane.value.idle, true);
  assert.equal(mod.pane.value.busy, false);
  assert.equal(mod.pane.value.dialog, null, 'zero phantom dialogs when activeRequests is empty');
  assert.equal(mod.messages.value.length, 2);
  assert.equal(mod.messages.value[1].text, 'hi there');

  // Calling derive(), retime(), and prunePending() in adapter mode must NOT invoke tmux scrapers.
  mod.derive();
  mod.retime();
  mod.prunePending();
  assert.equal(mod.rig.scrapeCalls, 0, 'deriveState/agyState/dialogFromState never called in adapter mode');
  assert.equal(mod.rig.reconcileCalls, 0, 'reconcilePending never called in adapter mode');
});

test('canonical adapter_event deltas stream assistant text, open/resolve requests, and update queue', async() => {
  const mod = await makeAdapterRig();

  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { phase: 'idle', turns: [], activeRequests: [] },
  }));

  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'turn_start', turn: { id: 'u1', role: 'user', text: 'fix bug' } } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'turn_delta', turnId: 'a1', delta: 'Working on ' } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'turn_delta', turnId: 'a1', delta: 'the fix.' } }));
  assert.equal(mod.state.value.phase, 'working');
  assert.equal(mod.pane.value.busy, true);
  assert.equal(mod.messages.value.at(-1).text, 'Working on the fix.');

  // Open a permission request with explicit requestId.
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:    'request_opened',
      request: {
        requestId: 'req-42',
        kind:      'permission',
        prompt:    'Run yarn test?',
        options:   [{ key: 'allow', label: 'Allow' }, { key: 'deny', label: 'Deny' }],
      },
    },
  }));
  assert.equal(mod.pane.value.dialog?.requestId, 'req-42');
  assert.equal(mod.pane.value.dialog?.press, 'adapter');
  assert.equal(mod.pane.value.dialog?.type, 'permission');

  // Resolving req-42 clears the dialog immediately.
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'request_resolved', requestId: 'req-42' } }));
  assert.equal(mod.pane.value.dialog, null);
  assert.equal(mod.state.value.phase, 'working');

  // Turn completes -> idle.
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'turn_complete' } }));
  assert.equal(mod.state.value.phase, 'idle');
  assert.equal(mod.pane.value.idle, true);
});

test('send(), stop(), choose(), and answerOther() route over WebSocket commands in adapter mode', async() => {
  const mod = await makeAdapterRig();

  mod.follow();
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { phase: 'idle', turns: [], activeRequests: [] },
  }));

  // 1. send() -> send_turn
  mod.draft.value = 'Run the suite';
  await mod.send();
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'send_turn');
  assert.equal(mod.rig.sentFrames.at(-1).text, 'Run the suite');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'send_turn frame validates against chatSocketMessage');
  assert.equal(mod.draft.value, '', 'draft cleared after adapter_ack');
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'say'), 'legacy say() not called when adapter socket is open');

  // 2. stop() -> interrupt (zero Escape keys)
  await mod.stop();
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'interrupt');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'interrupt frame validates against chatSocketMessage');
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'keys'), 'no Escape keystrokes in adapter mode');

  // 3. choose() on permission -> respond_request
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:    'request_opened',
      request: { requestId: 'perm-1', kind: 'permission', prompt: 'Allow bash?' },
    },
  }));
  await mod.choose({ key: 'allow', label: 'Allow', selected: true });
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'respond_request');
  assert.equal(mod.rig.sentFrames.at(-1).requestId, 'perm-1');
  assert.equal(mod.rig.sentFrames.at(-1).decision, 'allow');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'respond_request frame validates against chatSocketMessage');

  // 4. choose() on question -> respond_input
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   {
      phase:          'question',
      activeRequests: [{
        requestId:  'q-9',
        kind:       'question',
        prompt:     'Which branch?',
        allowOther: true,
        options:    [{ key: '1', label: 'main' }, { key: '2', label: 'dev' }],
      }],
    },
  }));
  await mod.choose({ key: '2', label: 'dev', selected: false });
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'respond_input');
  assert.equal(mod.rig.sentFrames.at(-1).requestId, 'q-9');
  assert.equal(mod.rig.sentFrames.at(-1).answer, 'dev');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'respond_input frame validates against chatSocketMessage');

  // 5. answerOther() -> respond_input with free text
  await mod.answerOther('release-2.14');
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'respond_input');
  assert.equal(mod.rig.sentFrames.at(-1).requestId, 'q-9');
  assert.equal(mod.rig.sentFrames.at(-1).answer, 'release-2.14');

  // 6. A refused message stays on the log as not sent (its bubble says so), never back in the box or in red (P1, M4).
  mod.rig.ackOverride = (msg) => ({ kind: 'adapter_ack', cmd: msg.cmd, cmdId: msg.cmdId, ok: false, error: 'Adapter busy' });
  mod.heard(JSON.stringify({ kind: 'adapter_state', adapter: 'acp', state: { phase: 'idle', activeRequests: [] } }));
  mod.draft.value = 'keep me on failure';
  await mod.send();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(mod.draft.value, '', 'the box is not refilled');
  assert.equal(mod.error.value, '', 'no red line: the bubble says it');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.failed, !!p.held]), [['keep me on failure', true, false]]);
});

test('a tmux conversation keeps say(); a structured one with the socket closed is held, never said, and goes on the socket once it opens', async() => {
  const mod = await makeAdapterRig();

  // The rig's host says acp: structured from the start (P1, C1).
  assert.equal(mod.adapterMode.value, 'acp');
  // A tmux conversation: its host says so, and so does its mode.
  mod.from.value = { session: 'conv-adapter-1', mode: 'agy', adapter: 'tmux' };
  mod.adapterMode.value = 'tmux';
  mod.attached.value = true;
  mod.polledAt.value = '2026-12-16T00:00:00.000Z';
  mod.draft.value = 'legacy tmux message';
  await mod.send();
  assert.ok(mod.rig.calls.some((c) => c[0] === 'say' && c[1] === 'legacy tmux message'), 'tmux mode uses legacy say()');

  // Structured with the socket closed: held on the log, the box free, nothing said into tmux.
  mod.from.value = { session: 'conv-adapter-1', mode: 'agy', adapter: 'acp' };
  mod.adapterMode.value = 'acp';
  mod.unfollow();
  mod.rig.calls.length = 0;
  mod.rig.sentFrames.length = 0;
  mod.rig.fakeWs = null;
  mod.pending.value = [];
  mod.draft.value = 'held while the socket is closed';
  await mod.send();
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'say' || c[0] === 'wake' || c[0] === 'keys'), 'never typed into tmux');
  assert.equal(mod.draft.value, '');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.held]), [['held while the socket is closed', true]]);
  assert.ok(mod.rig.fakeWs, 'the hold asked for the socket');
  mod.rig.fakeWs.onopen?.();
  mod.heard(JSON.stringify({ kind: 'adapter_state', adapter: 'acp', state: { phase: 'idle', activeRequests: [] } }));
  assert.equal(mod.rig.sentFrames.filter((f) => f.cmd === 'send_turn').length, 1);
  assert.equal(mod.rig.sentFrames.find((f) => f.cmd === 'send_turn').text, 'held while the socket is closed');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(mod.pending.value, [], 'delivered on its ack');
});

test('handoffToTmux() and handoffToAdapter() emit WebSocket hand-off commands (one with no socket goes when it opens in time)', async() => {
  const mod = await makeAdapterRig();

  // The person's own conversation: only its owner's switch hands it over (plan 8.4).
  mod.heardList.value = { conversations: [{ id: 'conv-adapter-1', owner: 'fake-owner' }] };
  mod.follow();
  mod.adapterMode.value = 'acp';

  await mod.handoffToTmux();
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'handoff_to_tmux');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'handoff_to_tmux validates');
  assert.equal(mod.adapterMode.value, 'tmux');

  // When socket is open, handoffToAdapter sends immediately.
  await mod.handoffToAdapter('acp');
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'handoff_to_adapter');
  assert.equal(mod.rig.sentFrames.at(-1).adapter, 'acp');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'handoff_to_adapter validates');
  assert.equal(mod.adapterMode.value, 'acp');

  // With no socket, it waits for one as the other commands do (plan 8.7), and goes when it opens in time.
  mod.unfollow();
  mod.adapterMode.value = 'tmux';
  mod.rig.sentFrames.length = 0;
  const going = mod.handoffToAdapter('stream-json');

  assert.ok(mod.rig.fakeWs, 'it opened a new socket');
  assert.equal(mod.rig.sentFrames.length, 0, 'nothing sent before it opens');
  mod.rig.fakeWs.onopen();
  assert.equal(await going, true);
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'handoff_to_adapter');
  assert.equal(mod.rig.sentFrames.at(-1).adapter, 'stream-json');
  assert.equal(mod.adapterMode.value, 'stream-json');
});

test('applyOption routes model/effort/mode over set_model and set_mode in adapter mode, falling back to tmux when adapterMode is tmux', async() => {
  const mod = await makeAdapterRig();

  mod.follow();
  mod.cli.value = 'claude';
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'stream-json',
    state:   { phase: 'idle', model: 'sonnet', effort: 'medium', activeRequests: [] },
  }));

  await mod.applyOption('model', 'opus');
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'set_model');
  assert.equal(mod.rig.sentFrames.at(-1).model, 'opus');
  assert.equal(mod.rig.sentFrames.at(-1).effort, 'medium');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'set_model validates');
  assert.equal(mod.state.value.model, 'opus');
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'say'), 'does not type /model into tmux in adapter mode');

  await mod.applyOption('effort', 'high');
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'set_model');
  assert.equal(mod.rig.sentFrames.at(-1).model, 'opus');
  assert.equal(mod.rig.sentFrames.at(-1).effort, 'high');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'set_model effort validates');
  assert.equal(mod.state.value.effort, 'high');

  await mod.applyOption('mode', 'plan');
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'set_mode');
  assert.equal(mod.rig.sentFrames.at(-1).mode, 'plan');
  assert.ok(chatSocketMessage(JSON.stringify(mod.rig.sentFrames.at(-1))), 'set_mode validates');
  assert.equal(mod.state.value.mode, 'plan');

  // A tmux conversation still types `/model` via say().
  mod.from.value = { session: 'conv-adapter-1', mode: 'agy', adapter: 'tmux' };
  mod.adapterMode.value = 'tmux';
  mod.attached.value = true;
  await mod.applyOption('model', 'haiku');
  assert.ok(mod.rig.calls.some((c) => c[0] === 'say' && c[1] === '/model haiku'), 'tmux fallback types /model');
});

test('ClaudeStreamAdapter partial streaming deltas and server-owned queuedFollowUps render cleanly', async() => {
  const mod = await makeAdapterRig();

  mod.cli.value = 'claude';
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'stream-json',
    state:   { phase: 'working', turns: [], activeRequests: [], queuedFollowUps: ['follow-up 1'] },
  }));

  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'thinking_delta', turnId: 'c1', delta: 'Let me check...' } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'message_delta', turnId: 'c1', delta: 'Hello ' } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'assistant_partial', turnId: 'c1', delta: 'world!' } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'tool_use', tool: { id: 'tc1', name: 'Bash', input: { command: 'ls' } } } }));
  mod.heard(JSON.stringify({ kind: 'adapter_event', event: { type: 'tool_result', tool: { id: 'tc1', result: 'ok' } } }));

  const last = mod.messages.value.at(-1);

  assert.equal(last.thinking, 'Let me check...');
  assert.equal(last.text, 'Hello world!');
  assert.equal(last.tools.length, 1);
  assert.equal(last.tools[0].result, 'ok');
  assert.deepEqual(mod.state.value.queue, ['follow-up 1']);

  // ChatPane and InlineChat render ChatQuestion and queued follow-ups with ui/ primitives.
  assert.match(chatPaneSource, /<ChatQuestion[\s\S]{0,120}:dialog="pane\.dialog"/);
  assert.match(chatPaneSource, /v-else-if="m\.inQueue"/);
  assert.match(inlineChatSource, /<ChatQuestion[\s\S]{0,120}:dialog="pane\.dialog"/);
  assert.match(inlineChatSource, /waitingCount/);
});

test('PodTerminal.vue hands off to structured adapter on terminal -> chat transition and guards background attach', () => {
  assert.match(podTerminalSource, /structuredAdapter\(\)/);
  assert.match(podTerminalSource, /if \(state === 'open' && !this\.structuredAdapter\(\)\) \{\n\s+this\.attachTerminal\(\);/);
  assert.match(podTerminalSource, /this\.\$refs\.chat\?\.handoffToTmux\?\.\(\)/);
  assert.match(podTerminalSource, /else if \(prev === 'terminal' && view === 'chat'\)/);
  assert.match(podTerminalSource, /this\.\$refs\.chat\?\.handoffToAdapter\?\.\(adapter\)/);
});

test('chatAdapter preference defaults new conversations to structured mode with tmux opt-out in Settings', async() => {
  const { prefsPatchCheck, prefsPatchApply } = await import('../prefs-patch.mjs');
  const { prefsFromStored } = await import('../prefs-of.mjs');

  assert.equal(prefsPatchCheck([{ op: 'set', path: 'chatAdapter', value: 'structured' }]), '');
  assert.equal(prefsPatchCheck([{ op: 'set', path: 'chatAdapter', value: 'tmux' }]), '');
  assert.notEqual(prefsPatchCheck([{ op: 'set', path: 'chatAdapter', value: 'bogus' }]), '');

  const patched = prefsPatchApply({}, [{ op: 'set', path: 'chatAdapter', value: 'tmux' }]);

  assert.equal(prefsFromStored(patched).chatAdapter, 'tmux');
  assert.equal(prefsFromStored({ chatAdapter: 'structured' }).chatAdapter, 'structured');
  assert.equal(prefsFromStored({ chatAdapter: 'invalid' }).chatAdapter, undefined);

  const serverSrc = read('dev-api/server.mjs');
  const settingsSrc = read('pages/Settings.vue');
  const stateApiSrc = read('seed/agent/state-api.mjs');

  assert.match(serverSrc, /function preferredAdapterFor\(cli, chatAdapter\)/);
  assert.match(serverSrc, /chatAdapter === 'tmux'[\s\S]{0,60}return 'tmux'/);
  assert.match(serverSrc, /cli === 'agy' \? 'acp' : 'stream-json'/);
  assert.match(serverSrc, /conversationPaneStart\(id, launch\.cli, \{ adapter \}\)/);

  assert.match(settingsSrc, /data-testid="settings-structured-chat"/);
  assert.match(settingsSrc, /@update:model-value="setChatAdapter"/);
  assert.match(settingsSrc, /path: 'chatAdapter'/);

  assert.match(stateApiSrc, /const QUEUE_DIR = `\$\{ AGENT_ROOT \}\/\.queue`;/);
  assert.match(stateApiSrc, /await mgr\.submitTurn\(id, queued\.text\.trim\(\)\)/);
  assert.match(stateApiSrc, /runWrite\(\['unqueue', id\], queued\.text\)/);
});

test('realtime adapter events: thought channel, toolCall shape, request_open, empty assistant filter, numeric createdAt', async() => {
  const mod = await makeAdapterRig();
  const ts = Date.parse('2026-12-16T09:30:00.000Z');

  // Empty in-progress assistant placeholder is filtered out; numeric createdAt becomes ISO; thought & toolCall fields map cleanly.
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'stream-json',
    state:   {
      phase: 'working',
      turns: [
        { id: 'user-t1', role: 'user', text: 'Check files', createdAt: ts },
        { id: 't1', role: 'assistant', text: '', thought: '', toolCalls: [], createdAt: ts },
      ],
      activeRequests: [],
    },
  }));
  assert.equal(mod.messages.value.length, 1, 'empty assistant placeholder is hidden until content/thought/tool arrives');
  assert.equal(mod.messages.value[0].at, '2026-12-16T09:30:00.000Z');

  // Thinking delta over channel:'thought' goes to thinking, not text.
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: { type: 'turn_delta', turnId: 't1', channel: 'thought', text: 'Inspecting repo...' },
  }));
  assert.equal(mod.messages.value.length, 2);
  assert.equal(mod.messages.value[1].thinking, 'Inspecting repo...');
  assert.equal(mod.messages.value[1].text, '');

  // Text delta appends to text.
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: { type: 'turn_delta', turnId: 't1', channel: 'text', text: 'Found 3 files.' },
  }));
  assert.equal(mod.messages.value[1].text, 'Found 3 files.');

  // tool_call & tool_result with adapter's toolCall:{toolCallId,title,rawInput,rawOutput} shape.
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:     'tool_call',
      turnId:   't1',
      toolCall: { toolCallId: 'call-1', title: 'Read', status: 'in_progress', rawInput: { path: 'README.md' } },
    },
  }));
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:     'tool_result',
      turnId:   't1',
      toolCall: { toolCallId: 'call-1', title: 'Read', status: 'completed', rawOutput: 'ok' },
    },
  }));
  assert.equal(mod.messages.value[1].tools.length, 1);
  assert.equal(mod.messages.value[1].tools[0].id, 'call-1');
  assert.equal(mod.messages.value[1].tools[0].name, 'Read');
  assert.deepEqual(mod.messages.value[1].tools[0].input, { path: 'README.md' });
  assert.equal(mod.messages.value[1].tools[0].result, 'ok');

  // request_open opens live dialog immediately.
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:    'request_open',
      request: { requestId: 'req-42', kind: 'permission', prompt: 'Allow Bash?' },
    },
  }));
  assert.equal(mod.pane.value.dialog?.requestId, 'req-42');
  assert.equal(mod.pane.value.dialog?.type, 'permission');
});

test('thoughtPreview tracks latest line live and first sentence when settled', async() => {
  const { thoughtPreview } = await import('../chat-format.mjs');

  const raw = '## Checking files\nFirst sentence here. More detail follows.\n- **Running tests** now';

  assert.equal(thoughtPreview(raw, { live: true }), 'Running tests now');
  assert.equal(thoughtPreview(raw, { live: false }), 'Checking files');
  assert.equal(thoughtPreview('Investigating why the socket dropped. Then checking retry logic.', { live: false }), 'Investigating why the socket dropped.');
  assert.equal(thoughtPreview('', { live: true }), '');
});

test('ACP kind, title fallback, resultIsError, terminal empty output, structured rawOutput, and toolGroup breakdown', async() => {
  const { canonicalTool, formatToolOutput } = await import('../chat-format.mjs');
  const { toolGroup } = await import('../chat-state.mjs');
  const mod = await makeAdapterRig();

  // Structured rawOutput formatting
  assert.equal(formatToolOutput([{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }]), 'line 1\nline 2');
  assert.equal(formatToolOutput({ type: 'text', text: 'hello' }), 'hello');
  assert.equal(formatToolOutput({ ok: true, count: 2 }), '{\n  "ok": true,\n  "count": 2\n}');

  // Normalize ACP tool calls with empty rawInput, terminal null rawOutput, and failed status
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   {
      phase: 'idle',
      turns: [{
        id:        't-acp',
        role:      'assistant',
        thought:   'Need to inspect files first.',
        text:      'Done.',
        toolCalls: [
          { toolCallId: 'c1', kind: 'read', title: 'Read /workspace/foo.ts', status: 'completed', rawInput: {}, rawOutput: null },
          { toolCallId: 'c2', kind: 'execute', title: 'Run git status', status: 'failed', rawInput: {}, rawOutput: { error: 'exit 1' } },
          { toolCallId: 'c3', kind: 'search', title: 'Search useConversation', status: 'completed', rawInput: {}, rawOutput: [{ type: 'text', text: 'match 1' }] },
        ],
      }],
    },
  }));

  const tools = mod.messages.value[0].tools;

  assert.equal(tools.length, 3);
  // Terminal completed tool with rawOutput: null has result === '' (NOT undefined -> never stuck running)
  assert.equal(tools[0].result, '');
  assert.equal(tools[0].resultIsError, false);
  assert.equal(tools[0].isError, false);
  // Failed tool sets BOTH resultIsError and isError, and pretty-prints object output
  assert.equal(tools[1].resultIsError, true);
  assert.equal(tools[1].isError, true);
  assert.match(tools[1].result, /"error": "exit 1"/);
  // Content-block array extracts plain text
  assert.equal(tools[2].result, 'match 1');

  // canonicalTool maps ACP kind + uses title fallback when input is empty
  const rows = tools.map((t) => canonicalTool(t));

  assert.equal(rows[0].kind, 'read');
  assert.equal(rows[0].label, 'READ');
  assert.equal(rows[0].summary, '/workspace/foo.ts');
  assert.equal(rows[1].kind, 'run');
  assert.equal(rows[1].label, 'RUN');
  assert.equal(rows[1].summary, 'git status');
  assert.equal(rows[2].kind, 'search');
  assert.equal(rows[2].label, 'SEARCH');
  assert.equal(rows[2].summary, 'useConversation');

  // toolGroup computes neutral steps label, kind breakdown, failed count, and no stuck running tool
  const group = toolGroup(rows);

  assert.equal(group.grouped, true);
  assert.equal(group.label, '3 steps');
  assert.equal(group.breakdown, '1 read, 1 run, 1 search');
  assert.equal(group.failed, 1);
  assert.equal(group.running, null);
  // Commands alone are not counted twice; one kind the label does not name still is said.
  const alone = (kind) => {
    const { label, breakdown } = toolGroup([{ id: '1', kind, result: '' }, { id: '2', kind, result: '' }]);

    return [label, breakdown];
  };

  assert.deepEqual([alone('run'), alone('read')], [['2 commands', ''], ['2 steps', '2 read']]);
});

test('thoughts survive tool_call events and mid-turn adapter_state snapshots without vanishing', async() => {
  const mod = await makeAdapterRig();

  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { sessionId: 'sess-1', phase: 'working', turns: [] },
  }));
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: { type: 'turn_delta', turnId: 'a1', channel: 'thought', text: 'Analyzing the bug.' },
  }));
  mod.heard(JSON.stringify({
    kind:  'adapter_event',
    event: {
      type:     'tool_call',
      turnId:   'a1',
      toolCall: { toolCallId: 'tc1', kind: 'read', title: 'Read foo.ts', status: 'in_progress' },
    },
  }));
  assert.equal(mod.messages.value[0].thinking, 'Analyzing the bug.', 'tool_call preserves thinking');

  // An empty working snapshot for the same session must not wipe live turns or thinking
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { sessionId: 'sess-1', phase: 'working', turns: [] },
  }));
  assert.equal(mod.messages.value.length, 1);
  assert.equal(mod.messages.value[0].thinking, 'Analyzing the bug.');

  // A snapshot containing the same turn without thought must preserve existing thinking
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   {
      sessionId: 'sess-1',
      phase:     'working',
      turns:     [{ id: 'a1', role: 'assistant', text: '', thought: '', toolCalls: [{ toolCallId: 'tc1', kind: 'read', title: 'Read foo.ts', status: 'completed', rawOutput: null }] }],
    },
  }));
  assert.equal(mod.messages.value[0].thinking, 'Analyzing the bug.');
  assert.equal(mod.messages.value[0].tools[0].result, '');
});

test('structured reconnect never calls readByAsking(), exposes reconnecting state, and wires ChatPane & WorkspaceRail UX', async() => {
  const mod = await makeAdapterRig();

  mod.follow();
  mod.rig.fakeWs.onopen();
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { phase: 'working', turns: [{ id: 'a1', role: 'assistant', thought: 'Still working...', text: '' }] },
  }));
  assert.equal(mod.reconnecting.value, false);

  // Simulate state-api.mjs restart close (1012)
  mod.rig.fakeWs.onclose({ code: 1012 });
  assert.equal(mod.reconnecting.value, true, 'enters reconnecting state after active session drops');
  assert.equal(mod.messages.value.length, 1, 'keeps existing turns mounted during reconnect');
  assert.equal(mod.messages.value[0].thinking, 'Still working...');

  // A structured chat takes a message while it reconnects: it is held, and goes once the socket is back (P1).
  mod.draft.value = 'Draft typed while reconnecting';
  assert.equal(mod.canSend.value, true, 'Send stays enabled while reconnecting');

  // tick() and begin() must NOT invoke readByAsking() in structured mode even with !socket
  mod.rig.calls.length = 0;
  mod.tick();
  mod.begin();
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'readByAsking'), 'readByAsking() never runs in structured mode');

  // retryReconnect() triggers an immediate follow() and clears reconnecting once state arrives
  mod.retryReconnect();
  assert.ok(mod.rig.fakeWs, 'retryReconnect opens a new socket');
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   { phase: 'idle', turns: [{ id: 'a1', role: 'assistant', thought: 'Still working...', text: 'Recovered.' }] },
  }));
  assert.equal(mod.reconnecting.value, false);
  assert.equal(mod.canSend.value, true);

  // Verify ChatPane.vue and WorkspaceRail.vue wiring
  assert.match(chatPaneSource, /chat-reconnecting/);
  assert.match(chatPaneSource, /chat-reconnect-stalled/);
  assert.match(chatPaneSource, /@click="retryReconnect"/);
  assert.match(chatPaneSource, /thoughtPreview\(m\.thinking/);
  assert.match(chatPaneSource, /g\.breakdown/);
  assert.match(workspaceRailSource, /REATTACH_GRACE_MS\s*=\s*8_000/);
  assert.match(workspaceRailSource, /return !!c && !!\(c\.alive \|\| this\.recentLive\[c\.id\] \|\| this\.keptChats\[c\.id\] \|\| chatInLine\(c\.id\)\);/);
  assert.match(workspaceRailSource, /shownConversation\.id === c\.id && chatMounted\(c\) && !popped/);
  assert.match(workspaceRailSource, /phoneChatConversation && chatMounted\(phoneChatConversation\)/);
  assert.match(chatPaneSource, /chat-turn-interrupted/);
  assert.match(chatPaneSource, /chat-continue-interrupted/);

  // Interrupted hydrated turn projects `interrupted: true`
  mod.heard(JSON.stringify({
    kind:    'adapter_state',
    adapter: 'acp',
    state:   {
      phase: 'idle',
      turns: [
        { id: 'u-int', role: 'user', text: 'Finish the task' },
        { id: 'a-int', role: 'assistant', text: '', thought: 'Checking files', toolCalls: [{ toolCallId: 't1', title: 'read_file', status: 'completed', rawOutput: 'ok' }], status: 'interrupted' },
      ],
    },
  }));
  assert.equal(mod.messages.value.length, 2);
  assert.equal(mod.messages.value[1].interrupted, true);

  mod.unfollow();
});
