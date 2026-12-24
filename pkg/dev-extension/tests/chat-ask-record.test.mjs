// What an answered question, permission or plan leaves in the history (spec QH3; the coordinator's ruling 2: the
// design's exact copy, ask-inline-design.md section 3). Questions and plans are read from their call in the
// transcript; a permission from what this page chose, while it is open; pickers, trust and the rest leave nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  ASKING_TOOLS, answersIn, askRecord, decisionOf, lastingLabel, looseRecord, permissionMark, planKey, saidIn,
} from '../chat-ask-record.mjs';
import { parseClaudeTranscript } from '../chat-transcript.mjs';
import {
  makeRig, flush, socketOf, connected, read, chatSource, PKG,
} from './chat-p1-page-rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REJECTED = 'The user doesn\'t want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).';
const ask = (questions, result) => ({
  id: 'toolu_q', name: 'AskUserQuestion', input: { questions: questions.map((question) => ({ question })) }, result,
});

test('each question\'s answer is read from its result, by the questions it asked', () => {
  const two = 'Your questions have been answered: "Which approach?"="Patch the parser (Recommended)", "Which tests?"="Unit, e2e". You can now continue with the user\'s answers in mind.';

  assert.deepEqual(answersIn(two, ['Which approach?', 'Which tests?']), ['Patch the parser (Recommended)', 'Unit, e2e'], 'a multi-select\'s ticks, joined as claude joins them');
  assert.deepEqual(answersIn(two, ['Which tests?', 'Which approach?']), ['Unit, e2e', 'Patch the parser (Recommended)'], 'in the order they were asked, whatever order the result has');
  assert.deepEqual(answersIn('User has answered your questions: "Name?"="Say "hi" first". You can now continue.', ['Name?']), ['Say "hi" first'], 'an older release\'s words, and a quote inside an answer');
  assert.deepEqual(answersIn(two, ['Which approach?', 'Left blank?']), ['Patch the parser (Recommended)', ''], 'one left blank');
  assert.deepEqual(answersIn('"Q"="A"', ['Q']), ['A'], 'with nothing after it');
  assert.equal(saidIn(`${ REJECTED } To tell you how to proceed, the user said:\n  use the other port  `), 'use the other port');
  assert.equal(saidIn(REJECTED), '');
});

test('a question\'s record: who asked what, and what was answered, in the design\'s words', () => {
  assert.deepEqual(askRecord(ask(['Which approach?'], '"Which approach?"="Rewrite the reader". You can now continue'), 'Claude').pairs, [
    { asked: 'Claude asked: Which approach?', said: 'You answered: Rewrite the reader', quiet: false },
  ]);
  assert.deepEqual(askRecord(ask(['One?', 'Two?'], '"One?"="Yes". You can now continue'), 'Claude').pairs.map((p) => [p.said, p.quiet]), [['You answered: Yes', false], ['Not answered.', true]], 'several, one left blank');
  assert.deepEqual(askRecord(ask(['One?'], `${ REJECTED } To tell you how to proceed, the user said:\nThe user wants to clarify these questions.`), 'Claude').pairs, [
    { asked: 'Claude asked: One?', said: 'You replied in a message instead.', quiet: true },
  ], 'talked over: the message follows as the person\'s turn');
  assert.equal(askRecord(ask(['One?'], REJECTED), 'Antigravity').pairs[0].said, 'Not answered. Antigravity stopped asking.', 'withdrawn: the turn stopped');
  assert.equal(askRecord(ask(['One?'], undefined), 'Claude'), null, 'still waiting: it is the card, not a record');
  assert.equal(askRecord(ask([], '"Q"="A"'), 'Claude'), null, 'nothing asked that can be said');
  assert.equal(askRecord({ id: 'b', name: 'Bash', input: {}, result: 'ok' }, 'Claude'), null, 'a tool call is not a question');
  assert.deepEqual([...ASKING_TOOLS].sort(), ['AskUserQuestion', 'ExitPlanMode']);
});

test('a plan\'s record: approved, with the choice when it says more than yes; or not, with what was said', () => {
  const plan = (result) => ({
    id: 'toolu_p', name: 'ExitPlanMode', input: { plan: '# Plan\n\n1. Do it' }, result,
  });
  const yes = askRecord(plan('User has approved your plan. You can now start coding.'), 'Claude', { decision: 'allow', label: 'Yes, and auto-accept edits (shift+tab)' });

  assert.deepEqual([yes.kind, yes.title, yes.tone, yes.label, yes.lines, yes.plan], ['plan', 'Plan approved', 'done', 'Yes, and auto-accept edits', [], '# Plan\n\n1. Do it']);
  assert.equal(askRecord(plan('User has approved your plan.'), 'Claude', { decision: 'allow', label: 'Yes' }).label, '', 'a plain yes says nothing more');
  assert.equal(askRecord(plan('User has approved your plan.'), 'Claude').label, '', 'approved somewhere else: no choice to show');
  const no = askRecord(plan(`${ REJECTED } To tell you how to proceed, the user said:\nsplit step 2`), 'Claude');

  assert.deepEqual([no.title, no.tone, no.label, no.lines], ['Plan not approved', 'muted', '', ['You said: split step 2']]);
  assert.deepEqual(askRecord(plan(REJECTED), 'Claude', { decision: 'deny', words: 'not yet' }).lines, ['You said: not yet']);
  assert.deepEqual(askRecord(plan(REJECTED), 'Claude').lines, []);
});

test('a permission\'s row says what was chosen at its end, and what came with it under it', () => {
  const row = (result) => ({ id: 'toolu_b', name: 'Bash', input: { command: 'git push' }, result });

  assert.deepEqual(permissionMark(row(undefined), { asked: true, decision: 'allow', label: 'Yes, and don\'t ask again for git commands in /workspaces/x' }, 'Claude'), {
    word: 'Allowed', tone: 'done', check: true, label: 'Yes, and don\'t ask again for git commands in /workspaces/x', lines: [],
  }, 'allowed, the lasting choice under it');
  assert.equal(permissionMark(row('ok'), { decision: 'allow', label: 'Yes' }, 'Claude').label, '');
  assert.deepEqual(permissionMark(row(REJECTED), { decision: 'deny', words: 'use the other remote' }, 'Claude'), {
    word: 'Denied', tone: 'muted', check: false, label: '', lines: ['You said: use the other remote'],
  }, 'denied, never in the error tone, with the words once');
  assert.deepEqual(permissionMark(row(`${ REJECTED } To tell you how to proceed, the user said:\nnot now`), { decision: 'deny' }, 'Claude').lines, ['You said: not now'], 'the words from the result when the page has none');
  assert.equal(permissionMark(row('ok'), { asked: true }, 'Claude').word, 'Answered somewhere else');
  assert.deepEqual(permissionMark(row('Permission for this command was denied by a built-in Claude Code safety check, not by the user.'), { asked: true }, 'Claude').lines, ['Not answered in time. Claude went on without it.']);
  assert.deepEqual(permissionMark(row(REJECTED), { asked: true, stopped: true }, 'Claude').lines, ['Not answered. Claude stopped asking.']);
  assert.equal(permissionMark(row(undefined), { asked: true }, 'Claude'), null, 'still asking: the card says so');
  assert.equal(permissionMark(row('ok'), null, 'Claude'), null, 'never asked here: as it was');
});

test('a subagent\'s permission, which has no row here, is one line where it was answered', () => {
  assert.deepEqual(looseRecord({
    decision: 'allow', label: 'Yes', agent: 'reviewer', description: 'Run the unit tests', command: 'yarn test',
  }, 'toolu_s'), {
    kind: 'permission', key: 'record-toolu_s', title: 'Allowed: Run the unit tests', tone: 'done', label: '', lines: ['Asked by a subagent: reviewer'], command: 'yarn test',
  });
  const denied = looseRecord({ decision: 'deny', words: 'not that one', command: `${ 'x'.repeat(100) }\nsecond` }, 'k');

  assert.deepEqual([denied.title, denied.tone, denied.lines], [`Denied: ${ 'x'.repeat(79) }…`, 'muted', ['You said: not that one']], 'its first command line, truncated, when it has no description');
  assert.equal(looseRecord({ asked: true }, 'k'), null, 'only what was answered here');
});

test('what a choice did, and the lasting part of its label', () => {
  assert.equal(decisionOf({ key: 'deny', action: 'deny' }), 'deny');
  assert.equal(decisionOf({ key: 'reject_once', label: 'Reject' }), 'deny');
  assert.equal(decisionOf({ key: '3', label: 'No, and tell Claude what to do differently (esc)' }), 'deny');
  assert.equal(decisionOf({ key: '1', label: 'Yes' }), 'allow');
  assert.equal(decisionOf({ key: 'allow_once', label: 'Allow once' }), 'allow');
  assert.equal(decisionOf({ key: '2', label: 'Nobody else' }), 'allow', 'a word that starts with no is not a no');
  assert.equal(lastingLabel('Allow once'), '');
  assert.equal(lastingLabel('Yes, allow all edits during this session (shift+tab)'), 'Yes, allow all edits during this session');
  assert.equal(planKey('  # Plan\n\n1. Do it  '), 'plan:# Plan 1. Do it');
  assert.equal(planKey(''), '');
});

test('the captured answered question reads as its record', () => {
  const lines = fs.readFileSync(path.join(HERE, 'fixtures/claude/transcripts/ask-answered.jsonl'), 'utf8').split('\n').filter(Boolean);
  const call = parseClaudeTranscript(lines).flatMap((m) => m.tools).find((t) => t.name === 'AskUserQuestion');

  assert.deepEqual(askRecord(call, 'Claude').pairs, [
    { asked: 'Claude asked: Which approach should the fix take?', said: 'You answered: Patch the parser (Recommended)', quiet: false },
  ]);
});

/* ── Through a conversation ─────────────────────────────────────────────────────────────────────────────────── */

const PERMISSION = (id, extra = {}) => ({
  requestId: `cr-${ id }`,
  kind:      'permission',
  title:     'Bash',
  prompt:    'Bash',
  options:   [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  toolCall:  { toolCallId: id, title: 'Bash', rawInput: { command: 'git push' } },
  ...extra,
});
const turn = (key, tools) => ({ key, role: 'assistant', text: 'On it.', tools });

/** A structured claude chat with `request` up, over `turns`. */
async function chat(turns, request) {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'permission', turns, activeRequests: [request] } });
  await flush();
  mod.messages.value = turns;

  return mod;
}

test('what was chosen on a permission is remembered by its call; a question\'s choice is not', async() => {
  const asking = [turn('t1', [{ id: 'toolu_b', name: 'Bash', input: { command: 'git push' } }])];
  const yes = await chat(asking, PERMISSION('toolu_b'));

  assert.equal(yes.pane.value.dialog.callId, 'toolu_b', 'the call it is about, as the adapter names it');
  await yes.choose(yes.pane.value.dialog.options[0]);
  await flush();
  assert.deepEqual(yes.asks.value, {
    toolu_b: {
      asked: true, decision: 'allow', label: 'Allow', words: '', turnKey: 't1',
    },
  });

  const typed = await chat(asking, PERMISSION('toolu_b'));

  await typed.choose({ ...typed.pane.value.dialog.options[0], text: 'left in a box' });
  await flush();
  assert.equal(typed.asks.value.toolu_b.words, '', 'words go with a No only');

  const no = await chat(asking, PERMISSION('toolu_b'));

  await no.choose({ ...no.pane.value.dialog.options[1], text: '  push to the fork ' });
  await flush();
  assert.deepEqual([no.asks.value.toolu_b.decision, no.asks.value.toolu_b.words], ['deny', 'push to the fork']);

  const refused = await chat(asking, PERMISSION('toolu_b'));

  refused.rig.answer = () => ({ ok: false, error: 'gone' });
  await refused.choose(refused.pane.value.dialog.options[0]);
  await flush();
  assert.deepEqual(refused.asks.value, {}, 'a choice that did not reach the agent is no answer');

  const q = await chat(asking, { requestId: 'r', kind: 'question', prompt: 'Which?', options: [{ key: '1', label: 'This' }] });

  await q.choose(q.pane.value.dialog.options[0]);
  await flush();
  assert.deepEqual(q.asks.value, {}, 'a question\'s record is its call\'s result');
});

test('a plan is remembered by its call when the hook named it, else by what it says', () => {
  const at = chatSource.indexOf('  function askCall(');
  // eslint-disable-next-line no-new-func
  const askCall = new Function('planKey', `return ${ chatSource.slice(at, chatSource.indexOf('\n  }\n', at) + 4).replace(/\(dialog: ConversationDialog \| null\): string/, '(dialog)') }`)(planKey);

  assert.equal(askCall({ type: 'plan', id: 'toolu_p', prompt: 'Do it' }), 'toolu_p');
  assert.equal(askCall({ type: 'plan', id: 'asked:Do it', prompt: 'Do it' }), 'plan:Do it');
  assert.equal(askCall({ type: 'plan', prompt: 'Do\n  it' }), 'plan:Do it');
  assert.equal(askCall({ type: 'permission', detail: { id: 'toolu_b' }, id: 'x' }), 'toolu_b', 'a terminal\'s permission: the call its hook named');
  assert.equal(askCall({ type: 'permission', callId: 'toolu_c', detail: { id: 'toolu_b' } }), 'toolu_c');
  assert.equal(askCall({ type: 'permission' }), '', 'nothing to key it by: no record');
  assert.equal(askCall({ type: 'question', id: 'toolu_q' }), '', 'a question\'s record is its call\'s result');
  assert.equal(askCall(null), '');
});

test('a permission put up here is remembered as asked, with who asked and what; Stop while it asks says so', async() => {
  const mod = await chat([], PERMISSION('toolu_sub', { detail: { agent: 'reviewer', description: 'Run the unit tests', command: 'yarn test' } }));
  const seen = mod.rig.watchers.find((w) => typeof w.src === 'function' && w.src() === 'toolu_sub');

  assert.ok(seen, 'watched by its call');
  seen.cb('toolu_sub');
  assert.deepEqual(mod.asks.value.toolu_sub, {
    asked: true, agent: 'reviewer', description: 'Run the unit tests', command: 'yarn test',
  });
  await mod.stop();
  await flush();
  assert.equal(mod.asks.value.toolu_sub.stopped, true);
  // Answered, then stopped: still what was chosen.
  const answered = await chat([], PERMISSION('toolu_b'));

  await answered.choose(answered.pane.value.dialog.options[0]);
  await answered.stop();
  await flush();
  assert.equal(answered.asks.value.toolu_b.stopped, undefined);
});

/** The turn derivation, sliced from the conversation: what each turn draws for a transcript and what the page chose. */
async function turnsOf(shownTurns, asks, dialog = null) {
  const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const at = chatSource.indexOf('  /** The calls drawn in this transcript');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ask-record-'));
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
    `const pane = ref({ dialog: ${ JSON.stringify(dialog) } });`,
    'const thumbs = ref({});',
    'const renderPlain = (t: string) => t; const renderMarkdown = (t: string) => t; const linkPaths = (h: string) => h; const escapeText = (t: string) => String(t);',
    'const waitsOnWake = () => false; const agyReportNote = () => ({}); const agentWord = () => "Claude";',
    chatSource.slice(at, chatSource.indexOf('  /** Every command that could be typed here', at)),
    'export { turns };',
  ].join('\n'));
  try {
    return (await import(pathToFileURL(file).href)).turns.value;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a permission\'s row says what was chosen; turned down or stopped, it is muted, not failed', async() => {
  const rows = (result, isError = false) => [turn('t1', [{ id: 'toolu_b', name: 'Bash', input: { command: 'git push' }, result, resultIsError: isError }])];
  const [yes] = await turnsOf(rows('pushed'), { toolu_b: { asked: true, decision: 'allow', label: 'Allow' } });

  assert.deepEqual(yes.toolRows[0].decided, {
    word: 'Allowed', tone: 'done', check: true, label: '', lines: [],
  });
  const [no] = await turnsOf(rows(REJECTED, true), { toolu_b: { asked: true, decision: 'deny', words: 'push to the fork' } });

  assert.deepEqual([no.toolRows[0].decided.word, no.toolRows[0].decided.lines, no.toolRows[0].resultIsError], ['Denied', ['You said: push to the fork'], false]);
  const [stopped] = await turnsOf(rows(REJECTED, true), { toolu_b: { asked: true, stopped: true } });

  assert.deepEqual([stopped.toolRows[0].decided.lines, stopped.toolRows[0].resultIsError], [['Not answered. Claude stopped asking.'], false]);
  const [failed] = await turnsOf(rows('exit 1', true), { toolu_b: { asked: true, decision: 'allow', label: 'Allow' } });

  assert.equal(failed.toolRows[0].resultIsError, true, 'allowed, and then it failed: that is still a failure');
  const [elsewhere] = await turnsOf(rows('ok'), { toolu_b: { asked: true } });

  assert.equal(elsewhere.toolRows[0].decided.word, 'Answered somewhere else');
  const [never] = await turnsOf(rows('ok'), {});

  assert.equal(never.toolRows[0].decided, undefined, 'a call nobody asked about here is drawn as it always was');
});

test('a subagent\'s permission is a record on the turn it was answered under, else on the last', async() => {
  const shownTurns = [turn('t1', [{ id: 'toolu_agent', name: 'Agent', input: {} }]), turn('t2', [])];
  const memo = {
    decision: 'allow', label: 'Allow', agent: 'reviewer', description: 'Run the unit tests', turnKey: 't1',
  };
  const [first, second] = await turnsOf(shownTurns, { toolu_sub: memo });

  assert.deepEqual(first.records.map((r) => [r.title, r.lines]), [['Allowed: Run the unit tests', ['Asked by a subagent: reviewer']]]);
  assert.deepEqual(second.records, []);
  const moved = await turnsOf(shownTurns, { toolu_sub: { ...memo, turnKey: 'gone' } });

  assert.deepEqual(moved.map((t) => t.records.length), [0, 1], 'its turn is not drawn now: the last one');
  const own = await turnsOf([turn('t1', [{ id: 'toolu_sub', name: 'Bash', input: {}, result: 'ok' }])], { toolu_sub: memo });

  assert.deepEqual([own[0].records, own[0].toolRows[0].decided.word], [[], 'Allowed'], 'a call drawn here is said on its row, not twice');
  const asked = await turnsOf(shownTurns, { toolu_sub: { asked: true, turnKey: 't1' } });

  assert.deepEqual(asked.map((t) => t.records.length), [0, 0], 'asked and not answered here: no record');
});

test('an answered question or plan is its record in place of its row; one still waiting is its card', async() => {
  const q = { id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [{ question: 'Which?' }] } };
  const bash = { id: 'b', name: 'Bash', input: {}, result: 'ok' };
  const [answered] = await turnsOf([turn('t1', [{ ...q, result: '"Which?"="This". You can now continue' }, bash])], {});

  assert.deepEqual(answered.toolRows.map((r) => r.name), ['Bash']);
  assert.deepEqual(answered.records.map((r) => r.pairs), [[{ asked: 'Claude asked: Which?', said: 'You answered: This', quiet: false }]]);
  const [waiting] = await turnsOf([turn('t1', [q, bash])], {}, { type: 'question' });

  assert.deepEqual([waiting.toolRows.map((r) => r.name), waiting.records], [['Bash'], []], 'its card is at the end of the history');
  const [noCard] = await turnsOf([turn('t1', [q, bash])], {});

  assert.deepEqual(noCard.toolRows.map((r) => r.name), ['AskUserQuestion', 'Bash'], 'with no card up, its row says it waits');
  const plan = { id: 'toolu_p', name: 'ExitPlanMode', input: { plan: '# Plan\n\n1. Do it' }, result: 'User has approved your plan.' };
  const [approved] = await turnsOf([turn('t1', [plan])], { [planKey(plan.input.plan)]: { asked: true, decision: 'allow', label: 'Yes, and auto-accept edits' } });

  assert.deepEqual([approved.toolRows, approved.records.map((r) => [r.title, r.label])], [[], [['Plan approved', 'Yes, and auto-accept edits']]], 'remembered by what it says, when it had no id');
  const [byId] = await turnsOf([turn('t1', [plan])], { toolu_p: { decision: 'allow', label: 'Yes, and auto-accept edits' } });

  assert.equal(byId.records[0].label, 'Yes, and auto-accept edits');
  const [unseen] = await turnsOf([turn('t1', [plan]), turn('t2', [])], { 'plan:something else': { decision: 'allow', label: 'Yes, and auto-accept edits' } });

  assert.deepEqual([unseen.records[0].label, unseen.records.length], ['', 1], 'a plan\'s choice is never a record of its own');
});

test('both skins draw the records after the tool rows, and the word at the row\'s end', () => {
  const pane = read('components/ChatPane.vue');
  const row = read('components/chat/ChatToolRow.vue');
  const turnView = read('components/chat/ChatTurn.vue');

  assert.match(pane, /<\/Stack>\n\s+<!-- What an answered question or plan left[^\n]+-->\n\s+<ChatAskRecord\n\s+v-for="record in m\.records \|\| \[\]"/);
  assert.equal(pane.match(/data-testid="chat-tool-decided"/g).length, 2, 'in a folded group and out of one');
  assert.equal(pane.match(/v-for="line in \(t\.decided \? t\.decided\.lines : \[\]\)"/g).length, 2);
  assert.match(turnView, /<ChatAskRecord v-for="record in turn\.records \|\| \[\]" :key="record\.key" :record="record" \/>/);
  assert.match(row, /<UiText\n\s+size="xs"\n\s+:tone="call\.decided\.tone"\n\s+nowrap\n\s+data-testid="chat-tool-decided"/);
  assert.match(row, /v-for="line in \(call\.decided \? call\.decided\.lines : \[\]\)"/);
});
