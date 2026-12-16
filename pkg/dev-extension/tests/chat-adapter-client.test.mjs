// Phase 2 Wave 1: Client canonical adapter projection, WebSocket command routing, and Terminal <-> Chat hand-off.
//
// Proves:
//   1. Canonical `adapter_state` and `adapter_event` frames project `phase`, `turns`, `queue`, and
//      `pane.dialog` (from `activeRequests`) directly, completely bypassing `deriveState`, `agyState`,
//      `dialogFromState`, and `reconcilePending`.
//   2. Zero phantom dialogs when `activeRequests` is empty, even if `paneText` contains lookalike prompts.
//   3. `send()`, `stop()`, `choose()`, and `answerOther()` route over WebSocket commands (`send_turn`,
//      `interrupt`, `respond_request`, `respond_input`) in structured adapter mode, with immediate
//      `adapter_ack` handling and draft restoration on failure.
//   4. `send()` falls back cleanly to legacy `say()` when `adapterMode === 'tmux'` or the socket is closed.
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
  const push = chatSource.slice(chatSource.indexOf('  const pushed = ref(false);'), chatSource.indexOf('  /* ── Kept by this browser'));

  return tsModule([
    `import { sendRoute } from ${ JSON.stringify(sendRouteImport) };`,
    `import { readFrames, readSpan, isFramed, frameNonce } from ${ JSON.stringify(chatFramesImport) };`,
    `import { chatSocketQuery, chatSocketRetry, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS } from ${ JSON.stringify(chatSocketImport) };`,
    `import { chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine } from ${ JSON.stringify(chatQuietImport) };`,
    'type ChatMessage = any;',
    'type ChatToolCall = any;',
    'type ConversationDialog = any;',
    'type DialogOption = any;',
    'const ref = <T>(value: T) => ({ value });',
    'const computed = <T>(fn: () => T) => ({ get value() { return fn(); } });',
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
    'const canSend = computed(() => !!draft.value.trim() && !sending.value);',
    'const canForceSend = ref(false);',
    'const forcing = ref(false);',
    'let forceNextSend = false;',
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
    fnOf(chatSource, 'export function projectAdapterState('),
    innerFn(chatSource, '  function derive('),
    innerFn(chatSource, '  function prunePending('),
    innerFn(chatSource, '  async function send('),
    innerFn(chatSource, '  async function choose('),
    innerFn(chatSource, '  async function answerOther('),
    innerFn(chatSource, '  async function stop('),
    innerFn(chatSource, '  async function applyOption('),
    push,
    'export {',
    '  cli, adapterMode, state, pane, paneText, messages, draft, pending, error, attached, alive, pushed, polledAt, grew, restarted,',
    '  follow, unfollow, heard, retime, derive, prunePending, send, choose, answerOther, stop, applyOption, handoffToAdapter, handoffToTmux,',
    '};',
  ]);
}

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

  // 6. Failed adapter_ack restores draft and surfaces error
  mod.rig.ackOverride = (msg) => ({ kind: 'adapter_ack', cmd: msg.cmd, cmdId: msg.cmdId, ok: false, error: 'Adapter busy' });
  mod.heard(JSON.stringify({ kind: 'adapter_state', adapter: 'acp', state: { phase: 'idle', activeRequests: [] } }));
  mod.draft.value = 'keep me on failure';
  await mod.send();
  assert.equal(mod.draft.value, 'keep me on failure', 'draft restored when adapter_ack fails');
  assert.equal(mod.error.value, 'Adapter busy');
});

test('tmux default and closed-socket fallback preserve legacy say() and Escape behavior', async() => {
  const mod = await makeAdapterRig();

  // Default adapterMode is tmux.
  assert.equal(mod.adapterMode.value, 'tmux');
  mod.attached.value = true;
  mod.polledAt.value = '2026-12-16T00:00:00.000Z';
  mod.draft.value = 'legacy tmux message';
  await mod.send();
  assert.ok(mod.rig.calls.some((c) => c[0] === 'say' && c[1] === 'legacy tmux message'), 'tmux mode uses legacy say()');

  // Even in acp mode, if socket is closed/unavailable, send() falls back cleanly to legacy say().
  mod.adapterMode.value = 'acp';
  mod.unfollow();
  mod.rig.calls.length = 0;
  mod.draft.value = 'fallback when socket closed';
  await mod.send();
  assert.ok(mod.rig.calls.some((c) => c[0] === 'say' && c[1] === 'fallback when socket closed'), 'closed socket falls back to legacy say()');
});

test('handoffToTmux() and handoffToAdapter() emit WebSocket hand-off commands (including queued on open)', async() => {
  const mod = await makeAdapterRig();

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

  // When socket is not yet open, handoffToAdapter queues and flushes on ws.onopen.
  mod.unfollow();
  mod.adapterMode.value = 'tmux';
  mod.rig.sentFrames.length = 0;
  await mod.handoffToAdapter('stream-json');
  assert.equal(mod.adapterMode.value, 'stream-json');
  assert.ok(mod.rig.fakeWs, 'follow() opened a new socket');
  mod.rig.fakeWs.onopen();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(mod.rig.sentFrames.at(-1).cmd, 'handoff_to_adapter');
  assert.equal(mod.rig.sentFrames.at(-1).adapter, 'stream-json');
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

  // Legacy tmux mode falls back to typing `/model` via say().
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

  assert.match(stateApiSrc, /const queueFile = `\$\{ AGENT_ROOT \}\/\.queue\/\$\{ id \}`/);
  assert.match(stateApiSrc, /adapterInst\.sendTurn\(queuedText\.trim\(\)\)/);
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
