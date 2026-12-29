// Phase 1 Chat Robustness: client send-refusal recovery (chat-conversation.ts, ChatPane.vue, InlineChat.vue).
//
// Runs the real send(), forceSend(), say(), answerOther() and refusal helpers extracted from
// chat-conversation.ts against a lightweight harness to prove:
//   1. Stale cached pane.value.dialog is re-checked via screenNow() + derive() before refusing.
//   2. answerOther() throws when agyKeys() or questionOnScreen() fails (no silent message drop).
//   3. Dialog refusals (route === 'refuse', failed answerOther(), or server DIALOG) set canForceSend
//      with exact design.md copy, while non-dialog errors keep canForceSend false.
//   4. send({ force: true }) / forceSend() bypasses client & server dialog guards, delivers via
//      pressConversationKeys (chunked < 256 chars) + Enter, and clears error & canForceSend.
//   5. ChatPane.vue and InlineChat.vue wire "Send anyway" inside their error note using ui/ primitives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { sendRoute } from '../chat-dialog.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const chatSource = read('chat-conversation.ts');

function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf('\n}', start) + 2);
}

function innerFn(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf('\n  }\n', start) + 5);
}

async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-send-recovery-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function makeSendRig(opts = {}) {
  const sendRouteImport = pathToFileURL(path.join(PKG, 'chat-dialog.mjs')).href;
  const mod = await tsModule([
    `import { sendRoute } from ${ JSON.stringify(sendRouteImport) };`,
    'const ref = <T>(value: T) => ({ value });',
    'const computed = <T>(fn: () => T) => ({ get value() { return fn(); } });',
    'type ConversationDialog = any;',
    'export const rig: any = {',
    `  inAgentPod: ${ opts.inAgentPod === false ? 'false' : 'true' },`,
    '  paneId: "conv-test",',
    '  typeResult: "SENT",',
    '  typeError: null as Error | null,',
    '  keysError: null as Error | null,',
    '  runOut: "SENT",',
    '  freshScreen: "",',
    '  onDerive: null as ((screen: string) => void) | null,',
    '  agyKeysOk: true,',
    '  questionOnScreenOk: true,',
    '  calls: [] as any[],',
    '};',
    'const inAgentPod = computed(() => rig.inAgentPod);',
    'const paneId = ref(rig.paneId);',
    'const draft = ref("");',
    'const draftImages = ref<Record<string, any>>({});',
    'const uploads = ref<Promise<any>[]>([]);',
    'const pending = ref<any[]>([]);',
    'const sentTexts = ref<string[]>([]);',
    'const entries = ref<any[]>([]);',
    'const hook = ref<any>(null);',
    'const file = ref("");',
    'const offset = ref(0);',
    'const state = ref<any>({ phase: "idle", queue: [] });',
    'const pane = ref<any>({ dialog: null, picker: null, idle: true, busy: false, gone: false });',
    'const paneText = ref("cached screen");',
    'const attached = ref(true);',
    'const polledAt = ref("2026-12-15T00:00:00.000Z");',
    'const sending = ref(false);',
    'const pasting = ref("");',
    'const manager = ref("");',
    'const error = ref("");',
    'const secretWarning = ref(false);',
    'let secretAllowed = false;',
    'const canSend = computed(() => !!draft.value.trim() && !sending.value);',
    'const canForceSend = ref(false);',
    'const forcing = ref(false);',
    'const sayNotice = (t: string) => rig.calls.push(["notice", t]);',
    'const connectionLooksSecret = () => false;',
    'const expandImages = (t: string) => t;',
    'const sentSeen = () => false;',
    'const releaseImages = () => {};',
    'const settleEnded = () => {};',
    'const movedOn = () => false;',
    'const boxTaken = () => false;',
    'const typing = new Set<string>();',
    // Not in line for room (chat-line.ts; tests/chat-line.test.mjs has that).
    'const chatLine = { waits: { value: false }, say: () => {}, settle: () => {} };',
    'const chatKept = { holds: { value: false }, heard: () => {}, settle: () => {} };',
    'const workspaceWake = { sent: async() => {} };',
    'const pendingKey = () => `pending-${ Date.now().toString(36) }-${ Math.random() }`;',
    'const poll = async() => { rig.calls.push(["poll"]); if (!canForceSend.value && !forcing.value) { error.value = ""; } };',
    'const wake = async() => { rig.calls.push(["wake"]); attached.value = true; };',
    'const screenNow = async() => { rig.calls.push(["screenNow"]); return rig.freshScreen; };',
    'const derive = () => { rig.calls.push(["derive", paneText.value]); if (rig.onDerive) { rig.onDerive(paneText.value); } };',
    'const wait = async() => {};',
    'const waitUntil = async() => true;',
    'const replyToDialog = async() => "";',
    'const terminalOnly = () => false;',
    'const echoTerminal = () => {};',
    'const managerIn = () => "";',
    'const taskDone = (x: any) => rig.calls.push(["taskDone", x]);',
    'const notePick = (...args: any[]) => rig.calls.push(["notePick", ...args]);',
    'const firstLine = (s: string) => s.split("\\n")[0];',
    'const b64 = (s: string) => Buffer.from(s).toString("base64");',
    'const paneSendScript = () => ["echo SENT"];',
    'const typeIntoConversation = async(id: string, text: string) => {',
    '  rig.calls.push(["typeIntoConversation", id, text]);',
    '  if (rig.typeError) { throw rig.typeError; }',
    '  return rig.typeResult;',
    '};',
    'const pressConversationKeys = async(id: string, keys: string[], extra?: any) => {',
    '  rig.calls.push(["pressConversationKeys", id, keys, extra]);',
    '  if (rig.keysError) { throw rig.keysError; }',
    '};',
    'const run = async(script: string) => { rig.calls.push(["run", script]); return rig.runOut; };',
    'const keys = async(...args: string[]) => { rig.calls.push(["keys", args]); };',
    'const agyKeys = async(dialog: any, action: any) => {',
    '  rig.calls.push(["agyKeys", dialog, action]);',
    '  if (!rig.agyKeysOk) { error.value = "The question is not on the terminal\'s screen right now, so nothing was pressed."; return false; }',
    '  return true;',
    '};',
    'const questionOnScreen = async() => { rig.calls.push(["questionOnScreen"]); return rig.questionOnScreenOk; };',
    fnOf(chatSource, 'const SAY_FAILURE'),
    fnOf(chatSource, 'export const DIALOG_REFUSAL_COPY'),
    fnOf(chatSource, 'export function dialogRefusalMessage('),
    fnOf(chatSource, 'export function dialogRefusalError('),
    fnOf(chatSource, 'export function isDialogRefusalError('),
    'let forceNextSend = false;',
    'let sendAfter = false;',
    'let enterOnEmpty = 0;',
    innerFn(chatSource, '  function forceSend('),
    innerFn(chatSource, '  async function say('),
    innerFn(chatSource, '  async function typeText('),
    innerFn(chatSource, '  async function answerOther('),
    innerFn(chatSource, '  async function send('),
    'export { draft, draftImages, pending, pane, paneText, error, sending, canSend, canForceSend, forcing, send, forceSend, say, answerOther };',
  ]);

  return mod;
}

test('stale cached pane.value.dialog is re-checked via screenNow() before refusing', async() => {
  const mod = await makeSendRig();

  // Cached stale dialog that sendRoute() would refuse.
  mod.pane.value.dialog = { type: 'permission', prompt: 'Allow tool?', options: [{ key: '1', label: 'Yes' }] };
  assert.equal(sendRoute(mod.pane.value.dialog).route, 'refuse');

  // Fresh screen is actually idle — derive() clears pane.value.dialog.
  mod.rig.freshScreen = 'idle composer\n? for shortcuts';
  mod.rig.onDerive = (screen) => {
    if (screen.includes('? for shortcuts')) {
      mod.pane.value.dialog = null;
    }
  };
  mod.draft.value = 'continue with the tests';

  await mod.send();

  assert.ok(mod.rig.calls.some((c) => c[0] === 'screenNow'), 'screenNow() was called before refusing');
  assert.ok(mod.rig.calls.some((c) => c[0] === 'typeIntoConversation' && c[2] === 'continue with the tests'), 'message was sent after stale dialog cleared');
  assert.equal(mod.error.value, '', 'no error surfaced');
  assert.equal(mod.canForceSend.value, false, 'canForceSend remains false');
  assert.equal(mod.draft.value, '', 'draft cleared on success');
});

test('confirmed dialog refusal keeps draft, uses exact design.md copy, and enables canForceSend', async() => {
  const mod = await makeSendRig();

  mod.pane.value.dialog = { type: 'permission', prompt: 'Allow tool?', options: [{ key: '1', label: 'Yes' }] };
  mod.rig.freshScreen = 'Allow tool?\n> 1. Yes';
  mod.draft.value = 'my unsent message';

  await mod.send();

  assert.equal(mod.draft.value, 'my unsent message', 'draft restored');
  assert.equal(mod.pending.value.length, 0, 'failed pending entry removed');
  assert.equal(mod.error.value, "The agent is waiting on an answer above, so your message wasn't sent.");
  assert.equal(mod.canForceSend.value, true, 'canForceSend enabled');
  assert.equal(mod.forcing.value, false);

  // Slash command refused while dialog is present uses command-specific copy.
  mod.draft.value = '/status';
  await mod.send();
  assert.equal(mod.error.value, "The agent looks like it's waiting on an answer, so the command wasn't sent.");
  assert.equal(mod.canForceSend.value, true);
});

test('answerOther() throws on agyKeys() failure so send() preserves draft, error, and enables canForceSend', async() => {
  const mod = await makeSendRig();

  mod.pane.value.dialog = {
    type:    'question',
    press:   'agy',
    reply:   'other',
    prompt:  'Pick one',
    options: [{ key: '1', label: 'A' }],
  };
  mod.rig.freshScreen = 'stale screen without question';
  mod.rig.agyKeysOk = false;
  mod.draft.value = 'do not drop this message';

  await mod.send();

  assert.equal(mod.draft.value, 'do not drop this message', 'draft must not be silently dropped');
  assert.equal(mod.pending.value.length, 0, 'optimistic pending entry removed');
  assert.match(mod.error.value, /not on the terminal's screen right now/);
  assert.equal(mod.canForceSend.value, true, 'canForceSend enabled after failed answerOther');
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'taskDone'), 'taskDone must not fire on failed answerOther');
});

test('answerOther() throws on Claude questionOnScreen() failure so send() preserves draft and error', async() => {
  const mod = await makeSendRig();

  mod.pane.value.dialog = {
    type:     'question',
    press:    'pick',
    reply:    'other',
    otherKey: '3',
    prompt:   'Pick one',
    options:  [{ key: '1', label: 'A' }, { key: '3', label: 'Type something.', action: 'other' }],
  };
  mod.rig.freshScreen = 'question not drawn yet';
  mod.rig.questionOnScreenOk = false;
  mod.draft.value = 'keep my claude answer';

  await mod.send();

  assert.equal(mod.draft.value, 'keep my claude answer', 'draft must not be silently dropped');
  assert.match(mod.error.value, /not on the terminal's screen yet/);
  assert.equal(mod.canForceSend.value, true);
});

test('server DIALOG refusal uses exact copy, sets canForceSend, and forceSend() delivers directly without dialog guard', async() => {
  const mod = await makeSendRig();

  mod.rig.typeResult = 'DIALOG';
  const longMessage = `Please check this long message: ${ 'abcde '.repeat(50) }end.`;

  mod.draft.value = longMessage;

  await mod.send();

  assert.equal(mod.draft.value, longMessage, 'draft restored on DIALOG');
  assert.equal(mod.error.value, "The agent looks like it's waiting on an answer, so your message wasn't sent.");
  assert.equal(mod.canForceSend.value, true, 'canForceSend true on DIALOG');

  // Now click "Send anyway" -> forceSend() / send({ force: true }).
  mod.rig.calls.length = 0;
  await mod.forceSend();

  assert.ok(!mod.rig.calls.some((c) => c[0] === 'typeIntoConversation'), 'forceSend bypasses typeIntoConversation/pane-send dialog guard');
  const keyCalls = mod.rig.calls.filter((c) => c[0] === 'pressConversationKeys');

  assert.ok(keyCalls.length >= 1, 'forceSend delivers text via pressConversationKeys');
  for (const [, , batch, extra] of keyCalls) {
    assert.deepEqual(extra, { literal: true });
    assert.ok(batch.length <= 16, 'batch respects KEYS_MAX (16)');
    for (const piece of batch) {
      assert.ok(piece.length <= 200, `piece length ${ piece.length } stays under KEY_MAX (256)`);
    }
  }
  assert.equal(keyCalls.flatMap((c) => c[2]).join(''), longMessage, 'all chunks reconstruct full message');
  assert.ok(mod.rig.calls.some((c) => c[0] === 'keys' && c[1][0] === 'Enter'), 'forceSend presses Enter');
  assert.equal(mod.draft.value, '', 'draft cleared on forced send success');
  assert.equal(mod.error.value, '', 'error cleared on forced send success');
  assert.equal(mod.canForceSend.value, false, 'canForceSend cleared on forced send success');
  assert.equal(mod.forcing.value, false, 'forcing cleared in finally');
});

test('non-dialog error (NOAGENT / failed forceSend) clears canForceSend and shows the real error', async() => {
  const mod = await makeSendRig();

  // First trigger a dialog refusal so canForceSend is true.
  mod.rig.typeResult = 'DIALOG';
  mod.draft.value = 'hello';
  await mod.send();
  assert.equal(mod.canForceSend.value, true);

  // Next send hits NOAGENT (non-dialog failure) -> canForceSend must clear.
  mod.rig.typeResult = 'NOAGENT';
  await mod.send();
  assert.equal(mod.canForceSend.value, false, 'canForceSend cleared on non-dialog error');
  assert.match(mod.error.value, /isn't running/);
  assert.equal(mod.draft.value, 'hello', 'draft preserved');

  // Re-trigger DIALOG, then simulate forced send failing with a transport error.
  mod.rig.typeResult = 'DIALOG';
  await mod.send();
  assert.equal(mod.canForceSend.value, true);

  mod.rig.keysError = new Error('network lost');
  await mod.forceSend();
  assert.equal(mod.canForceSend.value, false, 'canForceSend cleared when forced send fails');
  assert.equal(mod.forcing.value, false);
  assert.equal(mod.error.value, 'network lost');
  assert.equal(mod.draft.value, 'hello');
});

test('ChatPane.vue and InlineChat.vue wire "Send anyway" with ui/ primitives and design.md props', () => {
  const chatPane = read('components/ChatPane.vue');
  const inlineChat = read('components/chat/InlineChat.vue');

  for (const [name, src] of [['ChatPane.vue', chatPane], ['InlineChat.vue', inlineChat]]) {
    assert.match(src, /v-if="(?:error && \()?canForceSend \|\| forcing\)?"/, `${ name } gates refusal action on canForceSend || forcing`);
    assert.match(src, /chat-dialog-refusal/, `${ name } has chat-dialog-refusal testid`);
    assert.match(src, /data-testid="chat-send-anyway"/, `${ name } has chat-send-anyway testid`);
    assert.match(src, /variant="secondary"[\s\S]*?size="small"[\s\S]*?reach/, `${ name } uses UiButton variant="secondary" size="small" reach`);
    assert.match(src, /:busy="sending"/, `${ name } binds :busy="sending"`);
    assert.match(src, /:disabled="sending \|\| !canSend"/, `${ name } binds :disabled="sending || !canSend"`);
    assert.match(src, /title="Send your message directly to the agent, even if it looks like a prompt is open"/, `${ name } has exact tooltip copy`);
    assert.match(src, /Send anyway/, `${ name } has exact button label`);
  }

  // InlineChat destructures canForceSend and forcing from chat.
  assert.match(inlineChat, /canForceSend,\s*forcing/, 'InlineChat destructures canForceSend and forcing');
});
