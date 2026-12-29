// Surprise 10: a structured claude chat never asked the page. With --print, claude 2.1.353 asks only a host it is told
// of (`--permission-prompt-tool stdio`, what the Agent SDK's own transport passes); without one it refused the command
// itself, an error result saying it "needs approval", and offered neither AskUserQuestion nor ExitPlanMode. The fake
// claude here does what the real one did when probed offline (a fake Messages API, a scratch HOME): it asks only with
// that flag and outside bypass, runs or refuses the tool by the answer, gives a denial's message as the tool's error,
// and takes a question's answer only as the tool's whole input with `answers` keyed by each question's text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { hydrateClaudeTurns, richerToolInput } from '../seed/agent/adapter-history.mjs';
import { ADAPTER_EVENT_TYPES, answersByQuestion } from '../seed/agent/provider-adapter.mjs';
import { makeRig, flush, socketOf, connected } from './chat-p1-page-rig.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : '');
const mode = argv.includes('--dangerously-skip-permissions') ? 'bypassPermissions' : (flag('--permission-mode') || 'default');
// What claude's mode is now. It says a change as system/status, and each turn's init says the mode as it is then.
let current = mode;
const host = flag('--permission-prompt-tool') === 'stdio';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const waiting = new Map();
let n = 0;
const ask = (request) => new Promise((resolve) => {
  const id = 'cr-' + (++n);
  waiting.set(id, resolve);
  send({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', display_name: request.tool_name, ...request } });
});
const result = (id, content, isError) => send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });

async function turn(text) {
  const [tool, arg] = text.split(' ');
  const id = 'toolu_' + tool;
  const QUESTIONS = [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }];
  if (arg === 'three') {
    QUESTIONS.push(
      { question: 'Which shape?', header: 'Shape', multiSelect: false, options: [{ label: 'Round', description: 'r', preview: '( )' }, { label: 'Square', description: 's', preview: '[ ]' }] },
      { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small', description: 's' }, { label: 'Large', description: 'l' }] },
    );
  }
  const input = tool === 'Bash' ? { command: 'touch ' + arg, description: 'make a file' }
    : tool === 'AskUserQuestion' ? { questions: QUESTIONS } : { plan: '1. Make a file.', planFilePath: '/nonexistent/plan.md' };
  const offered = host || tool === 'Bash';

  send({ type: 'system', subtype: 'init', session_id: 'fake-session', model: 'fake-model', permissionMode: current });
  if (!offered) {
    result(id, '<tool_use_error>Error: No such tool available: ' + tool + '</tool_use_error>', true);
  } else {
    send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input }] } });
    const asks = tool === 'Bash' ? current !== 'bypassPermissions' : tool === 'AskUserQuestion' || current === 'plan';

    if (asks && !host) {
      result(id, 'touch in ' + arg + ' needs approval.', true);
    } else {
      const answer = asks ? await ask({ tool_name: tool, input, tool_use_id: id, ...(tool === 'Bash' ? { description: 'make a file' } : { requires_user_interaction: true }) }) : { behavior: 'allow' };

      fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool, asked: asks, answer }) + '\\n');
      if (answer.behavior === 'deny') {
        result(id, answer.message, true);
      } else if (tool === 'Bash') {
        fs.writeFileSync(arg, 'ran');
        result(id, '(Bash completed with no output)');
      } else if (tool === 'AskUserQuestion' && !Array.isArray(answer.updatedInput?.questions)) {
        result(id, '<tool_use_error>The permission handler returned updatedInput for AskUserQuestion that failed schema validation: The required parameter \\'questions\\' is missing</tool_use_error>', true);
      } else if (tool === 'AskUserQuestion') {
        result(id, 'Your questions have been answered: ' + JSON.stringify(answer.updatedInput.answers));
      } else {
        // As claude 2.1.353 does once a plan is approved: its new mode, before the tool's result.
        current = 'default';
        send({ type: 'system', subtype: 'status', status: null, permissionMode: current, session_id: 'fake-session' });
        result(id, 'User has approved exiting plan mode.');
      }
      // As claude's transcript had it on 10024: the call again after its result, the same id with an empty input.
      if (tool === 'ExitPlanMode') {
        send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input: {} }] } });
      }
    }
  }
  send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } });
  send({ type: 'result', subtype: 'success', session_id: 'fake-session', result: 'done' });
}

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
  } else if (msg.type === 'control_response') {
    waiting.get(msg.response.request_id)?.(msg.response.response);
  } else if (msg.type === 'user') {
    send({ ...msg, isReplay: true });
    turn((msg.message.content || []).map((b) => b.text || '').join(''));
  }
});
`;

/**
 * A chat on the fake claude, in `mode` as agents-api gives it (state-api.mjs, buildStructuredAttachOpts): bypass is
 * `dangerouslySkipPermissions`, any other mode `--permission-mode` with bypass allowed. `answer(req)` answers each ask.
 */
async function chat(t, { mode, say, answer, onEvent }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-asks-'));
  const bin = path.join(dir, 'claude');
  const log = path.join(dir, 'asked.log');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
  const adapter = new ClaudeStreamAdapter({
    id: 'conv-asks',
    bin,
    cwd: dir,
    env: { ...process.env, FAKE_LOG: log },
    ...(mode === 'bypassPermissions'
      ? { dangerouslySkipPermissions: true }
      : { permissionMode: mode, allowDangerouslySkipPermissions: true }),
  });
  const opened = [];
  const results = [];

  adapter.on('error', () => {});
  adapter.on('event', (e) => {
    onEvent?.(e, adapter);
    if (e.type === ADAPTER_EVENT_TYPES.REQUEST_OPEN) {
      opened.push(e.request);
      // As the page does: on the request it was shown, once the state has it.
      setImmediate(() => answer(adapter, e.request));
    } else if (e.type === ADAPTER_EVENT_TYPES.TOOL_RESULT) {
      results.push(e.toolCall);
    }
  });
  await adapter.startSession();
  t.after(() => adapter.close().catch(() => {}));
  const marker = path.join(dir, 'ran');

  await adapter.sendTurn(say.replace('MARKER', marker));
  const asked = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];

  const calls = adapter.state.turns.flatMap((turn) => turn.toolCalls || []);

  return { opened, results, ran: fs.existsSync(marker), asked, args: adapter.spawnArgs, mode: adapter.state.mode, calls };
}

const allow = (adapter, req) => adapter.respondToRequest(req.requestId, 'allow');
// The page's No with the words in its row's box (chat-conversation.ts, adapterChoose).
const denyWith = (words) => (adapter, req) => adapter.respondToRequest(req.requestId, { optionId: 'deny', behavior: 'deny', message: words });
// Nothing is to be asked: one that is, is turned down so the turn ends, and the test says so.
const never = (adapter, req) => adapter.respondToRequest(req.requestId, 'deny');

for (const mode of ['manual', 'acceptEdits', 'plan']) {
  test(`${ mode }: a command that needs permission asks the page, and Allow runs it`, async(t) => {
    const r = await chat(t, { mode, say: 'Bash MARKER', answer: allow });

    assert.deepEqual(r.opened.map((q) => [q.kind, q.title]), [['permission', 'Bash']], 'one card, for the command');
    assert.equal(r.ran, true, 'the command ran');
    assert.deepEqual(r.results.map((c) => c.status), ['completed']);
    // Mutation: no --permission-prompt-tool - claude refuses it itself ("needs approval"), with no card.
  });
}

test('Deny with words sends claude a deny with them, and the command does not run', async(t) => {
  const r = await chat(t, { mode: 'manual', say: 'Bash MARKER', answer: denyWith('use the other folder') });

  assert.equal(r.opened.length, 1);
  assert.deepEqual(r.asked.map((a) => a.answer), [{ behavior: 'deny', message: 'use the other folder' }], 'what claude read');
  assert.equal(r.ran, false, 'the command did not run');
  assert.deepEqual(r.results.map((c) => [c.status, c.rawOutput]), [['error', 'use the other folder']], 'and claude has the words');
  // Mutations: a deny that drops its message - claude is given "Denied by user"; a deny read as an allow - it runs.
});

test('bypass mode never asks: the command runs with no card', async(t) => {
  const r = await chat(t, { mode: 'bypassPermissions', say: 'Bash MARKER', answer: never });

  assert.deepEqual(r.opened, []);
  assert.equal(r.ran, true);
  assert.ok(r.args.includes('--dangerously-skip-permissions'));
  // Mutation: bypass started with bypass only allowed (--allow-dangerously-skip-permissions) - claude asks.
});

test('a question is asked in every mode, bypass too, as its own card, and its answer reaches claude by the question', async(t) => {
  for (const mode of ['manual', 'bypassPermissions']) {
    const r = await chat(t, { mode, say: 'AskUserQuestion', answer: (adapter, req) => adapter.respondToUserInput(req.requestId, { [req.requestId]: 'Blue' }) });

    assert.deepEqual(r.opened.map((q) => [q.kind, q.title, q.prompt]), [['question', 'Color', 'Which color?']], mode);
    assert.deepEqual(r.opened[0].options.map((o) => [o.optionId, o.name, !!o.input]), [['Red', 'Red', false], ['Blue', 'Blue', false], ['other', 'Other', true]]);
    assert.deepEqual(r.results.map((c) => [c.status, c.rawOutput]), [['completed', 'Your questions have been answered: {"Which color?":"Blue"}']], mode);
  }
  // Mutations: no --permission-prompt-tool - claude has no AskUserQuestion; the answer without the questions -
  // claude refuses it as invalid input; the page's answer left keyed by the request - claude reads no answer.
});

test('plan mode: ExitPlanMode asks the page, Allow approves the plan and a Deny keeps planning with its words', async(t) => {
  const yes = await chat(t, { mode: 'plan', say: 'ExitPlanMode', answer: allow });

  assert.deepEqual(yes.opened.map((q) => [q.kind, q.title, q.toolCall?.rawInput?.plan]), [['permission', 'ExitPlanMode', '1. Make a file.']]);
  assert.deepEqual(yes.results.map((c) => c.status), ['completed']);

  const no = await chat(t, { mode: 'plan', say: 'ExitPlanMode', answer: denyWith('add a test first') });

  assert.deepEqual(no.results.map((c) => [c.status, c.rawOutput]), [['error', 'add a test first']]);
});

test('the page draws the question card with its answers and a box for one\'s own, and either reaches claude', async(t) => {
  const r = await chat(t, { mode: 'manual', say: 'AskUserQuestion', answer: (adapter, req) => adapter.respondToUserInput(req.requestId, {}) });
  const [card] = r.opened;
  const sent = [];

  for (const pick of [(options) => options[1], (options) => ({ ...options.find((o) => o.action === 'other'), text: 'Green, like moss' })]) {
    const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

    await connected(mod);
    socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'question', turns: [], activeRequests: [card] } });
    await flush();
    const { dialog } = mod.pane.value;

    assert.deepEqual([dialog.type, dialog.header, dialog.prompt], ['question', 'Color', 'Which color?']);
    assert.deepEqual(dialog.options.map((o) => [o.key, o.label, !!o.input]), [['Red', 'Red', false], ['Blue', 'Blue', false], ['other', 'Other', true]]);
    await mod.choose(pick(dialog.options));
    await flush();
    const frame = mod.rig.frames.find((f) => f.cmd === 'respond_input');

    sent.push(answersByQuestion(card.questions, frame.answers));
  }
  assert.deepEqual(sent, [{ 'Which color?': 'Blue' }, { 'Which color?': 'Green, like moss' }], 'what claude is given, by the question');
});

/** An adapter whose claude has passed on an MCP server's form (2.1.358's `elicitation` request), and what goes back. */
function formed(body) {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-form', spawn: () => null });
  const sent = [];

  adapter.started = true;
  // As its stdin has it: a field left blank is not in it.
  adapter._writeJson = (m) => sent.push(JSON.parse(JSON.stringify(m.response || m.request)));
  adapter._handleControlRequest({ type: 'control_request', request_id: 'form-1', request: { subtype: 'elicitation', mcp_server_name: 'tables', message: 'Details of the table', mode: 'form', ...body } });

  return { adapter, sent, request: adapter.state.activeRequests[0] };
}

const TABLE = {
  type: 'object', required: ['name', 'guests', 'time'], properties: {
    name: { type: 'string', title: 'Name', description: 'Whose table it is' }, guests: { type: 'integer', title: 'Guests' },
    outside: { type: 'boolean', title: 'Outside' }, time: { type: 'string', title: 'Time', enum: ['18:00', '20:00'] },
    extras: { type: 'array', title: 'Extras', items: { type: 'string', enum: ['candle', 'cake'] } },
  },
};

test('an MCP server\'s form is asked of the person as claude\'s questions are, and goes back by its fields', async() => {
  const { adapter, sent, request } = formed({ requested_schema: TABLE });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });
  const card = () => mod.pane.value.dialog;
  const choose = async(key, text) => {
    await mod.choose({ ...card().options.find((o) => o.key === key), ...(text ? { text } : {}) });
    await flush();
  };
  const seen = () => [card().header, card().prompt, card().options.map((o) => o.label)];

  await connected(mod);
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'question', turns: [], activeRequests: [request] } });
  await flush();
  assert.deepEqual([...seen(), card().asker, card().note], ['Details of the table', 'Name', ['Other'], 'tables', 'Whose table it is']);
  await choose('other', 'Sam');
  await choose('other', '4');
  assert.deepEqual([...seen(), card().reply], ['Details of the table', 'Outside', ['Yes', 'No', 'Leave it blank'], undefined], 'no words of one\'s own where the form has no field for them');
  await choose('Leave it blank');
  assert.deepEqual(seen()[2], ['18:00', '20:00'], 'a field it needs cannot be left out');
  await choose('20:00');
  await choose('candle');
  await choose('cake');
  await mod.nextQuestion();
  await flush();
  await choose('submit');
  const frame = mod.rig.frames.find((f) => f.cmd === 'respond_input');

  await adapter.respondToUserInput(frame.requestId, frame.answers);
  assert.deepEqual(sent, [{ subtype: 'success', request_id: 'form-1', response: { action: 'accept', content: { name: 'Sam', guests: 4, time: '20:00', extras: ['candle', 'cake'] } } }]);
  assert.deepEqual(adapter.state.activeRequests, []);
});

test('an MCP server\'s form dismissed, stopped, or not one the card can draw is answered no, in the form\'s own words', async() => {
  const dismissed = formed({ requested_schema: TABLE });

  await dismissed.adapter.respondToRequest('form-1', 'cancel');
  assert.deepEqual(dismissed.sent.map((m) => m.response), [{ action: 'decline' }]);

  const stopped = formed({ requested_schema: TABLE });

  await stopped.adapter.interruptTurn();
  assert.deepEqual(stopped.sent[0].response, { action: 'cancel' });

  // A page to open, which claude tells its servers it can show too.
  const page = formed({ mode: 'url', url: 'https://example.com/sign-in' });

  assert.deepEqual([page.sent.map((m) => m.response), page.request], [[{ action: 'decline' }], undefined]);
  assert.match(page.adapter.state.turns.at(-1).text, /Workbench can't show this form, so it was declined: Details of the table/);
});

test('answersByQuestion keeps answers given by question, and gives the others to the questions left in order', () => {
  const qs = [{ question: 'A?' }, { question: 'B?' }];

  assert.deepEqual(answersByQuestion(qs, { 'B?': 'b' }), { 'B?': 'b' });
  assert.deepEqual(answersByQuestion(qs, { 'cr-1': 'a' }), { 'A?': 'a' });
  assert.deepEqual(answersByQuestion(qs, { 'B?': 'b', 'cr-1': 'a' }), { 'B?': 'b', 'A?': 'a' });
  assert.deepEqual(answersByQuestion([], { x: 'y' }), { x: 'y' }, 'no questions known: as given');
});

test('several questions: the request carries them all, whole and in order, and one answer to them all reaches claude by question', async(t) => {
  // The page steps through them and answers once at the end, by question text (C's ChatQuestion): a multi-select's
  // ticks joined with ", ", a question left blank left out, which claude takes as unanswered.
  const r = await chat(t, {
    mode:   'manual',
    say:    'AskUserQuestion three',
    answer: (adapter, req) => adapter.respondToUserInput(req.requestId, { 'Which color?': 'Blue', 'Which sizes?': 'Small, Large' }),
  });
  const [card] = r.opened;

  assert.deepEqual(card.questions.map((q) => [q.question, q.multiSelect, q.options.map((o) => o.preview || o.label)]), [
    ['Which color?', false, ['Red', 'Blue']],
    ['Which shape?', false, ['( )', '[ ]']],
    ['Which sizes?', true, ['Small', 'Large']],
  ]);
  assert.deepEqual(r.asked.map((a) => a.answer.updatedInput.answers), [{ 'Which color?': 'Blue', 'Which sizes?': 'Small, Large' }], 'one answer, by question');
  assert.equal(r.asked[0].answer.updatedInput.questions.length, 3, 'with the questions as asked');
  assert.deepEqual(r.results.map((c) => c.status), ['completed']);
  // Mutations: the request with the first question only; an answer by question taken as one for the next unanswered -
  // "Small, Large" goes to the shape.
});

test('a plan approved: the mode claude says it is in now is the chat\'s at once, not at its next turn', async(t) => {
  const changes = [];
  const r = await chat(t, {
    mode:    'plan',
    say:     'ExitPlanMode',
    answer:  allow,
    onEvent: (e, adapter) => e.type === ADAPTER_EVENT_TYPES.MODEL_CHANGED && changes.push([e.mode, adapter.state.mode]),
  });

  assert.equal(r.mode, 'default', 'the turn is over, and no init has come since the approval');
  assert.deepEqual(changes, [['default', 'default']], 'said once, with the state');

  const kept = await chat(t, { mode: 'plan', say: 'ExitPlanMode', answer: denyWith('not yet') });

  assert.equal(kept.mode, 'plan', 'a plan turned down stays in plan mode');
  // Mutation: system/status not read - the mode is still plan until the next turn's init.
});

const PLAN_INPUT = { plan: '1. Make a file.', planFilePath: '/nonexistent/plan.md' };

test('ExitPlanMode again after its result, with an empty input: the call keeps its plan, approved or turned down', async(t) => {
  for (const answer of [allow, denyWith('not yet')]) {
    const r = await chat(t, { mode: 'plan', say: 'ExitPlanMode', answer });

    assert.deepEqual(r.calls.filter((c) => c.title === 'ExitPlanMode').map((c) => c.rawInput), [PLAN_INPUT], 'one call, with its plan');
  }
  // Mutations: the stream's repeat taken as it comes; richerToolInput giving the repeat back - the plan is {}.
});

test('a transcript with 10024\'s sequence: the call, its result, the call again with {}: history keeps the plan', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-plan-history-'));
  const file = path.join(dir, 'transcript.jsonl');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The repeat as a message of its own and as one more line of the call's own message: the evidence says neither.
  for (const repeatId of ['m-2', 'm-1']) {
    const row = (n, type, message) => JSON.stringify({ uuid: `u-${ n }`, timestamp: `2026-12-20T10:00:0${ n }.000Z`, sessionId: 'S', type, message });

    fs.writeFileSync(file, `${ [
      row(1, 'user', { role: 'user', content: 'Make a short plan.' }),
      row(2, 'assistant', { id: 'm-1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_plan', name: 'ExitPlanMode', input: PLAN_INPUT }] }),
      row(3, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_plan', content: 'User has approved your plan.' }] }),
      row(4, 'assistant', { id: repeatId, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_plan', name: 'ExitPlanMode', input: {} }] }),
      row(5, 'assistant', { id: 'm-3', role: 'assistant', content: [{ type: 'text', text: 'done' }] }),
    ].join('\n') }\n`);
    const calls = hydrateClaudeTurns('S', { filePath: file }).flatMap((turn) => turn.toolCalls || []);

    assert.deepEqual(calls.filter((c) => c.title === 'ExitPlanMode').map((c) => c.rawInput), [PLAN_INPUT], repeatId);
  }
  // Mutation: hydration's repeat taken as it comes - the plan is {}.
});

test('richerToolInput: a repeat with fewer keys, all held already, keeps what is held; anything else is the repeat', () => {
  assert.deepEqual(richerToolInput(PLAN_INPUT, {}), PLAN_INPUT);
  assert.deepEqual(richerToolInput(PLAN_INPUT, { plan: 'other' }), PLAN_INPUT);
  assert.deepEqual(richerToolInput({}, PLAN_INPUT), PLAN_INPUT, 'a stream\'s {} before the whole input');
  assert.deepEqual(richerToolInput({ a: 1 }, { b: 2 }), { b: 2 }, 'other keys: the repeat');
  assert.deepEqual(richerToolInput({ a: 1, b: 2 }, { c: 3 }), { c: 3 }, 'fewer keys, but one not held: the repeat');
  assert.equal(richerToolInput(null, null), null);
});
