// Surprise 13: a plan turned down in a structured chat was recorded as "Plan approved". claude's result for a
// structured No is an is_error tool_result whose text is the person's own words, never the terminal's "The user doesn't
// want to proceed" sentence (10024, evidence N2/QH-10024-plan-reject-phone-result.json: the call `phMzWF`, then
// `{"r":"phMzWF","err":true,"content":"keep it in the scratch folder instead"}`). The record reads "Plan not approved"
// and "You said: {words}" just answered, with the page's memory of it, and after a reload, from the result alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { askRecord, NO_WORDS } from '../chat-ask-record.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import {
  makeRig, flush, socketOf, connected, chatSource, PKG,
} from './chat-p1-page-rig.mjs';

const WORDS = 'keep it in the scratch folder instead';
const PLAN = '# Plan: write "hello" to /fake/n2.txt\n\n## Context\nYou asked for the word `hello` to be written.';
// The adapter's turns as it publishes them (claude-stream-adapter.mjs: a tool_result's is_error is `status: 'error'`,
// its text `rawOutput`), before and after claude's result for the No.
const asked = { toolCallId: 'phMzWF', title: 'ExitPlanMode', name: 'ExitPlanMode', rawInput: { plan: PLAN }, status: 'pending' };
const TURNS = (call) => [
  { id: 'u1', role: 'user', text: 'make a short plan' },
  { id: 'a1', role: 'assistant', text: '', toolCalls: [call] },
];
const REQUEST = {
  requestId: 'cr-plan', kind: 'permission', title: 'ExitPlanMode', prompt: 'ExitPlanMode', options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }], toolCall: { toolCallId: 'phMzWF', title: 'ExitPlanMode', rawInput: { plan: PLAN } },
};

/** The turn derivation, sliced from the conversation (as chat-ask-record.test.mjs does): each turn's records. */
async function recordsOf(shownTurns, asks) {
  const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const at = chatSource.indexOf('  /** The calls drawn in this transcript');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-plan-record-'));
  const file = path.join(dir, 'turns.ts');

  fs.writeFileSync(file, [
    `import { canonicalTool, turnBlocks } from ${ url('chat-format.mjs') };`,
    `import { ASKING_TOOLS, askRecord, looseRecord, permissionMark, planKey } from ${ url('chat-ask-record.mjs') };`,
    `import { callEnded } from ${ url('chat-interrupted.mjs') };`,
    'type ChatMessage = any; type ChatToolCall = any; type ConversationTurn = any; type AskRecord = any;',
    'const ref = (value: any) => ({ value });',
    'const computed = (fn: any) => ({ get value() { return fn(); } });',
    `const shown = ref(${ JSON.stringify(shownTurns) });`,
    `const asks = ref(${ JSON.stringify(asks) });`,
    'const pane = ref({ dialog: null });',
    'const thumbs = ref({});',
    'const renderPlain = (t: string) => t; const renderMarkdown = (t: string) => t; const linkPaths = (h: string) => h; const escapeText = (t: string) => String(t);',
    'const waitsOnWake = () => false; const agyReportNote = () => ({}); const agentWord = () => "Claude";',
    chatSource.slice(at, chatSource.indexOf('  /** Every command that could be typed here', at)),
    'export { turns };',
  ].join('\n'));
  try {
    return (await import(pathToFileURL(file).href)).turns.value.flatMap((t) => t.records.map((r) => [r.title, r.tone, r.label, r.lines, r.plan]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a plan turned down with words, as claude records a structured No: "Plan not approved" and what was said, answered and after a reload', async() => {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'permission', turns: TURNS(asked), activeRequests: [REQUEST] } });
  await flush();
  await mod.choose({ ...mod.pane.value.dialog.options.find((o) => o.action === 'deny'), text: WORDS });
  await flush();
  assert.equal(mod.rig.frames.find((f) => f.cmd === 'respond_request').decision.message, WORDS);
  // claude's result: the error with the words, and the request gone.
  socketOf(mod).say({
    kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'working', turns: TURNS({ ...asked, status: 'error', rawOutput: WORDS }), activeRequests: [] },
  });
  await flush();
  const shown = mod.messages.value;

  assert.deepEqual(shown[1].tools.map((t) => [t.id, t.result, t.resultIsError]), [['phMzWF', WORDS, true]], 'the row as the page reads it');
  const expected = [['Plan not approved', 'muted', '', [`You said: ${ WORDS }`], PLAN]];

  assert.deepEqual(await recordsOf(shown, mod.asks.value), expected, 'just answered, from the page\'s memory');
  assert.deepEqual(await recordsOf(shown, {}), expected, 'after a reload, from claude\'s result alone');
});

test('a structured No without words, or a call that failed, says no words; an approval is approved', () => {
  const row = {
    name: 'ExitPlanMode', id: 'phMzWF', input: { plan: PLAN }, result: WORDS, resultIsError: true,
  };
  const of = (r, memo = null) => {
    const rec = askRecord(r, 'Claude', memo);

    return [rec.title, rec.lines];
  };

  assert.deepEqual(of({ ...row, result: NO_WORDS }), ['Plan not approved', []], 'the adapter\'s own words are not the person\'s');
  assert.deepEqual(of({ ...row, result: '<tool_use_error>Error: No such tool available: ExitPlanMode</tool_use_error>' }), ['Plan not approved', []], 'claude\'s error is not what was said');
  assert.deepEqual(of({ ...row, result: `  ${ WORDS }\n` }), ['Plan not approved', [`You said: ${ WORDS }`]]);
  assert.deepEqual(of({ ...row, result: 'The user doesn\'t want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.' }), ['Plan not approved', []], 'the terminal\'s No without words is not what was said');
  assert.deepEqual(of({ ...row, result: 'User has approved your plan.', resultIsError: false }), ['Plan approved', []]);
  assert.deepEqual(of(row, { decision: 'deny', words: 'the words typed here' }), ['Plan not approved', ['You said: the words typed here']], 'what the page sent wins');
  assert.deepEqual(of({ ...row, result: 'Plan file saved.', resultIsError: false }, { decision: 'deny' }), ['Plan not approved', []], 'only an error is the words');
});

test('the words a bare No is sent with are the adapter\'s own, the ones the record leaves out', async() => {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-plan', spawn: () => null });
  const written = [];

  adapter.state.activeRequests = [{ requestId: 'cr-plan', kind: 'permission' }];
  adapter._writeJson = (msg) => written.push(msg);
  await adapter.respondToRequest('cr-plan', { optionId: 'deny', behavior: 'deny' });
  assert.equal(written[0].response.response.message, NO_WORDS);
});
