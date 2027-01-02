// A structured claude chat's asks on the page (surprise 10's page half): AskUserQuestion's several questions stepped
// here as the terminal's dialog steps them, with one answer each sent once at the end by each question's text
// (chat-ask-steps.mjs), and ExitPlanMode drawn as the plan card, its Allow the approval and its Deny, with the words,
// what keeps claude planning. Each request is the one claude-stream-adapter.mjs makes of claude's can_use_tool, and
// what the page sends goes back through the adapter to the control_response claude reads.
import { test } from 'node:test';
import * as chatDialog from '../chat-dialog.mjs';
import { signinCli, signinCopy } from '../agent-signin.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';

import {
  freshSteps, stepChoose, stepDialog, stepQuestions,
} from '../chat-ask-steps.mjs';
import { askRecord } from '../chat-ask-record.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import {
  read, makeRig, flush, socketOf, connected, typed, turnsOf,
} from './chat-p1-page-rig.mjs';

const QUESTIONS = [
  { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] },
  { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small' }, { label: 'Medium' }, { label: 'Large' }] },
  { question: 'Which shape?', header: 'Shape', multiSelect: false, options: [{ label: 'Round' }, { label: 'Square' }] },
];
const PLAN = '## Steps\n\n1. Make a file.\n2. Test it.';

/** claude's can_use_tool for `tool`, through the adapter: the request it opens, and what it writes back to claude. */
function adapterFor(tool, input, id = 'cr-1', more = {}) {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-steps', spawn: () => null });
  const written = [];

  adapter._writeJson = (msg) => written.push(msg);
  adapter._handleControlRequest({
    type: 'control_request', request_id: id, request: {
      subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${ tool }`, ...more,
    },
  });

  return { adapter, written, request: adapter.state.activeRequests[0] };
}

/** A structured claude chat on the page rig with `request` open. */
async function pageWith(request) {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  say(mod, [request]);

  return mod;
}

function say(mod, requests) {
  socketOf(mod).say({
    kind: 'adapter_state', adapter: 'stream-json', state: { phase: requests.length ? requests[0].kind : 'idle', turns: [], activeRequests: requests },
  });
}

const card = (mod) => mod.pane.value.dialog;
const rows = (d) => d.options.map((o) => [o.key, o.label, !!o.selected, o.action || '']);
const answered = (mod) => mod.rig.frames.filter((f) => f.cmd === 'respond_input' || f.cmd === 'respond_request');

/* ── The steps, on their own ──────────────────────────────────────────────────────────────────────────────────── */

const BASE = {
  kind: 'question', type: 'question', cli: 'claude', press: 'adapter', requestId: 'cr-1', reply: 'other', questions: QUESTIONS, options: [],
};

test('only a structured question that carries its questions is stepped here', () => {
  assert.equal(stepQuestions(BASE), QUESTIONS);
  assert.equal(stepQuestions({ ...BASE, cli: 'agy' }), QUESTIONS, 'agy\'s too (tests/agy-form-asks.test.mjs)');
  assert.deepEqual(stepQuestions({ ...BASE, type: 'permission' }), []);
  assert.deepEqual(stepQuestions({ ...BASE, questions: [] }), []);
  assert.deepEqual(stepQuestions({ ...BASE, questions: [{ question: 'No answers?' }] }), [], 'a question without its answers is the adapter\'s card');
  assert.equal(stepDialog({ ...BASE, questions: [] }, freshSteps()).stepped, undefined, 'drawn as it came');
});

test('a step is its question: header, words, its answers by label, Other on a single pick, and where it is', () => {
  const first = stepDialog(BASE, freshSteps('cr-1'));

  assert.deepEqual([first.kind, first.header, first.prompt, first.press, first.reply, first.next, first.step, first.stepped], ['options', 'Color', 'Which color?', 'adapter', 'other', undefined, { at: 1, of: 3 }, true]);
  assert.deepEqual(rows(first), [['Red', 'Red', false, ''], ['Blue', 'Blue', false, ''], ['other', 'Other', false, 'other']]);
  assert.deepEqual(first.options.map((o) => o.description), ['warm', 'cool', undefined]);

  const multi = stepDialog(BASE, { ...freshSteps('cr-1'), at: 1, ticks: ['Large'] });

  assert.deepEqual([multi.header, multi.press, multi.reply, multi.next, multi.otherKey, multi.step], ['Sizes', 'toggle', undefined, 'Next', undefined, { at: 2, of: 3 }]);
  assert.deepEqual(rows(multi), [['Small', 'Small', false, ''], ['Medium', 'Medium', false, ''], ['Large', 'Large', true, '']], 'ticked here, no Other');
  const alone = stepDialog({ ...BASE, questions: [QUESTIONS[1]] }, freshSteps('cr-1'));

  assert.deepEqual([alone.next, alone.step], ['Submit', undefined], 'one question: Submit, and no "1 of 1"');
});

test('each answer moves on, kept by its question\'s text; nothing is sent before the last', () => {
  let steps = freshSteps('cr-1');
  let out = stepChoose(BASE, steps, { key: 'Blue', label: 'Blue' });

  assert.deepEqual([out.send, out.error, out.steps.at, out.steps.answers], [null, '', 1, { 'Which color?': 'Blue' }]);
  steps = out.steps;
  out = stepChoose(BASE, steps, { key: 'Large', label: 'Large' });
  out = stepChoose(BASE, out.steps, { key: 'Small', label: 'Small' });
  assert.deepEqual(out.steps.ticks, ['Large', 'Small'], 'ticked, not answered');
  out = stepChoose(BASE, out.steps, { key: 'Large', label: 'Large' });
  assert.deepEqual(out.steps.ticks, ['Small'], 'a second press unticks');
  out = stepChoose(BASE, out.steps, { key: 'Large', label: 'Large' });
  out = stepChoose(BASE, out.steps, { key: 'next', action: 'next' });
  assert.deepEqual([out.send, out.steps.at, out.steps.ticks, out.steps.answers['Which sizes?']], [null, 2, [], 'Small, Large'], 'the ticks in the question\'s order');
  out = stepChoose(BASE, out.steps, { key: 'other', action: 'other', text: '  Oval  ' });
  assert.equal(out.send, null, 'the last of several is reviewed first');
  assert.equal(out.steps.review, true);
  assert.deepEqual(out.steps.answers, { 'Which color?': 'Blue', 'Which sizes?': 'Small, Large', 'Which shape?': 'Oval' });
});

test('the review: every answer, Back to the last question, Submit sends them all; blank ones are left out', () => {
  const steps = { ...freshSteps('cr-1'), review: true, answers: { 'Which color?': 'Red', 'Which shape?': 'Round' } };
  const review = stepDialog(BASE, steps);

  assert.deepEqual([review.kind, review.header, review.step, review.unanswered, review.reply, review.next], ['review', 'Review your answers', { at: 3, of: 3 }, true, undefined, undefined]);
  assert.deepEqual(review.answers, [{ question: 'Which color?', answer: 'Red' }, { question: 'Which sizes?', answer: '' }, { question: 'Which shape?', answer: 'Round' }]);
  assert.deepEqual(rows(review), [['submit', 'Submit answers', false, ''], ['back', 'Back', false, '']]);
  const back = stepChoose(BASE, steps, { key: 'back', label: 'Back' });

  assert.deepEqual([back.send, back.steps.review, back.steps.at], [null, false, 2]);
  assert.deepEqual(stepChoose(BASE, steps, { key: 'submit', label: 'Submit answers' }).send, { 'Which color?': 'Red', 'Which shape?': 'Round' });
  assert.equal(stepChoose(BASE, { ...steps, answers: {} }, { key: 'submit' }).error, 'Answer a question first.');
  assert.equal(stepChoose(BASE, steps, { key: 'Red' }).send, null, 'a row from a card gone by does nothing on the review');
});

test('what chooses nothing: an empty answer of one\'s own, a key from another card, Next on a single pick', () => {
  const steps = freshSteps('cr-1');

  assert.equal(stepChoose(BASE, steps, { key: 'other', action: 'other', text: '  ' }).error, 'Type the answer first.');
  for (const chosen of [{ key: 'Small' }, { key: 'next', action: 'next' }, { key: 'submit' }]) {
    const out = stepChoose(BASE, steps, chosen);

    assert.deepEqual([out.send, out.error, out.steps], [null, '', steps], JSON.stringify(chosen));
  }
  const alone = { ...BASE, questions: [QUESTIONS[1]] };

  assert.equal(stepChoose(alone, steps, { key: 'next', action: 'next' }).error, 'Tick an answer first.', 'one multi-select: something ticked');
  assert.deepEqual(stepChoose({ ...BASE, questions: [QUESTIONS[0]] }, steps, { key: 'Red' }).send, { 'Which color?': 'Red' }, 'one question: answered at once');
  const several = stepChoose(BASE, { ...steps, at: 1 }, { key: 'next', action: 'next' });

  assert.deepEqual([several.steps.at, several.steps.answers], [2, {}], 'one of several may be left blank');
  const gone = stepChoose(BASE, { ...steps, at: 1 }, { key: 'Red', label: 'Red' });

  assert.deepEqual([gone.send, gone.steps.ticks], [null, []], 'a row of the question before ticks nothing');
  // Rows are keyed by their labels, so a label that is a word the card uses is still only a row.
  const words = { ...BASE, questions: [{ question: 'Go on?', options: [{ label: 'next' }, { label: 'back' }] }, QUESTIONS[0]] };

  assert.deepEqual(stepChoose(words, steps, { key: 'next', action: 'next' }).steps, steps, 'Next is not the row called next');
  assert.deepEqual(stepChoose(words, steps, { key: 'next', label: 'next' }).steps.answers, { 'Go on?': 'next' }, 'and the row is its answer');
});

/* ── Several questions, on the page and back to claude ────────────────────────────────────────────────────────── */

test('the page steps through claude\'s questions and sends every answer once, by question, in the input claude reads', async() => {
  const { adapter, written, request } = adapterFor('AskUserQuestion', { questions: QUESTIONS });
  const mod = await pageWith(request);

  assert.deepEqual([card(mod).header, card(mod).step, card(mod).stepped], ['Color', { at: 1, of: 3 }, true]);
  await mod.choose(card(mod).options.find((o) => o.key === 'Blue'));
  await flush();
  assert.deepEqual([card(mod).header, card(mod).press], ['Sizes', 'toggle']);
  // The adapter's state comes again, as it does on any change: the step is kept.
  say(mod, [request]);
  await flush();
  assert.equal(card(mod).header, 'Sizes');
  await mod.choose(card(mod).options.find((o) => o.key === 'Medium'));
  await mod.choose(card(mod).options.find((o) => o.key === 'Small'));
  await flush();
  assert.deepEqual(rows(card(mod)).map((r) => r[2]), [true, true, false], 'ticked here');
  await mod.nextQuestion();
  await flush();
  assert.equal(card(mod).header, 'Shape');
  await mod.choose({ ...card(mod).options.find((o) => o.action === 'other'), text: 'Star' });
  await flush();
  assert.equal(card(mod).kind, 'review');
  assert.deepEqual(answered(mod), [], 'nothing went before the end');
  await mod.choose(card(mod).options.find((o) => o.key === 'submit'));
  await flush();

  const frames = answered(mod);

  assert.equal(mod.error.value, '');

  assert.deepEqual(frames.map((f) => [f.cmd, f.requestId, f.answers]), [['respond_input', 'cr-1', { 'Which color?': 'Blue', 'Which sizes?': 'Small, Medium', 'Which shape?': 'Star' }]]);
  await adapter.respondToUserInput(frames[0].requestId, frames[0].answers);
  assert.deepEqual(written.map((m) => m.response.response.updatedInput), [{
    questions: QUESTIONS, answers: { 'Which color?': 'Blue', 'Which sizes?': 'Small, Medium', 'Which shape?': 'Star' },
  }], 'claude is given its questions back with an answer to each');
  say(mod, []);
  await flush();
  assert.equal(card(mod), null);
});

test('a choice that answers nothing says why on the page, and the card stays where it is', async() => {
  const { request } = adapterFor('AskUserQuestion', { questions: QUESTIONS.slice(1) });
  const mod = await pageWith(request);

  await mod.nextQuestion();
  assert.equal(card(mod).header, 'Shape', 'a multi-select of several may be left blank');
  await mod.choose({ ...card(mod).options.find((o) => o.action === 'other'), text: '' });
  assert.deepEqual([mod.error.value, card(mod).header, answered(mod)], ['Type the answer first.', 'Shape', []]);
  await mod.choose(card(mod).options.find((o) => o.key === 'Round'));
  assert.deepEqual([mod.error.value, card(mod).kind], ['', 'review'], 'said until the next choice');
});

test('a message typed below answers the step it is on, and goes no further as a turn', async() => {
  const { request } = adapterFor('AskUserQuestion', { questions: QUESTIONS });
  const mod = await pageWith(request);

  await typed(mod, 'Teal');
  assert.equal(card(mod).header, 'Sizes', 'the first is answered with it');
  assert.deepEqual([turnsOf(mod), mod.pending.value, answered(mod), mod.draft.value], [[], [], [], ''], 'and is not put back in the box');
  // A multi-select takes no words: a message goes as a turn, as it does under any card it cannot answer.
  await typed(mod, 'wait for me');
  assert.deepEqual([turnsOf(mod), answered(mod), card(mod).header], [['wait for me'], [], 'Sizes']);
});

test('a new request starts at its first question, in an agy chat too', async() => {
  const { request } = adapterFor('AskUserQuestion', { questions: QUESTIONS });
  const mod = await pageWith(request);

  await mod.choose(card(mod).options.find((o) => o.key === 'Red'));
  assert.equal(card(mod).header, 'Sizes');
  say(mod, [{ ...request, requestId: 'cr-2' }]);
  await flush();
  assert.deepEqual([card(mod).header, card(mod).step], ['Color', { at: 1, of: 3 }]);
  assert.deepEqual(mod.steps.value.answers, {});

  // Opened by the adapter's event rather than its state, as a request usually is: stepped the same.
  say(mod, []);
  await flush();
  socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'request_open', request: { ...request, requestId: 'cr-3' } } });
  await flush();
  assert.deepEqual([card(mod).stepped, card(mod).header], [true, 'Color']);
  await mod.choose(card(mod).options.find((o) => o.key === 'Blue'));
  socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'queue_updated', queuedFollowUps: [] } });
  await flush();
  assert.equal(card(mod).header, 'Sizes', 'an event after it keeps the step');

  const agy = await makeRig({ adapter: 'acp', cliName: 'agy' });

  await connected(agy);
  say(agy, [{ ...request, requestId: 'q-agy' }]);
  await flush();
  assert.deepEqual([agy.pane.value.dialog.stepped, agy.pane.value.dialog.header, agy.pane.value.dialog.step], [true, 'Color', { at: 1, of: 3 }]);
});

/* ── The plan ─────────────────────────────────────────────────────────────────────────────────────────────────── */

test('ExitPlanMode is the plan card: the plan, Approve, and No, keep planning with a box for what should change', async() => {
  const { request } = adapterFor('ExitPlanMode', { plan: PLAN, planFilePath: '/fake/plan.md' });
  const mod = await pageWith(request);
  const plan = card(mod);

  assert.deepEqual([plan.type, plan.kind, plan.header, plan.prompt, plan.reply, plan.callId, plan.press], ['plan', 'options', 'Plan ready', PLAN, undefined, 'toolu_ExitPlanMode', 'adapter']);
  assert.deepEqual(plan.options.map((o) => [o.key, o.label, !!o.input, o.action || '']), [['allow', 'Approve', false, ''], ['deny', 'No, keep planning', true, 'deny']]);
  assert.equal(plan.otherKey, undefined, 'no answer of one\'s own: a plan is approved or not');

  const agy = await makeRig({ adapter: 'acp', cliName: 'agy' });

  await connected(agy);
  say(agy, [request]);
  await flush();
  assert.equal(agy.pane.value.dialog.type, 'permission', 'a tool of that name is a plan only on claude');
  say(mod, [{ ...request, toolCall: { ...request.toolCall, title: 'Bash' } }]);
  await flush();
  assert.equal(card(mod).type, 'permission');
});

test('Approve approves, and No with words keeps it planning with them, as claude reads its answer', async() => {
  const cases = [
    [(d) => d.options[0], { requestId: 'cr-1', decision: 'allow', label: 'Approve' }, { behavior: 'allow', optionId: 'allow' }, 'allow', ''],
    [(d) => ({ ...d.options[1], text: 'add a test first' }), { requestId: 'cr-1', decision: { optionId: 'deny', behavior: 'deny', message: 'add a test first' }, label: 'No, keep planning' }, { behavior: 'deny', message: 'add a test first' }, 'deny', 'add a test first'],
    [(d) => ({ ...d.options[1], text: '' }), { requestId: 'cr-1', decision: { optionId: 'deny', behavior: 'deny' }, label: 'No, keep planning' }, { behavior: 'deny', message: 'Denied by user' }, 'deny', ''],
  ];

  for (const [pick, frame, response, decision, words] of cases) {
    const { adapter, written, request } = adapterFor('ExitPlanMode', { plan: PLAN });
    const mod = await pageWith(request);

    await mod.choose(pick(card(mod)));
    await flush();
    const [sent] = answered(mod);

    assert.deepEqual({ cmd: sent.cmd, requestId: sent.requestId, decision: sent.decision, label: sent.label }, { cmd: 'respond_request', ...frame });
    await adapter.respondToRequest(sent.requestId, sent.decision);
    assert.deepEqual(written.map((m) => m.response.response), [response]);
    assert.deepEqual([mod.asks.value.toolu_ExitPlanMode?.decision, mod.asks.value.toolu_ExitPlanMode?.words], [decision, words], 'remembered by its call for the record');
  }
});

test('a message typed below while the plan is open waits, as under a permission: it never answers the plan', async() => {
  const { request } = adapterFor('ExitPlanMode', { plan: PLAN });
  const mod = await pageWith(request);

  await typed(mod, 'split step 2');
  assert.deepEqual(answered(mod), [], 'no approval and no No');
  assert.deepEqual([turnsOf(mod), card(mod).type, mod.asks.value.toolu_ExitPlanMode?.decision], [['split step 2'], 'plan', undefined], 'a turn, and the card still open');
});

test('a plan claude was told no about is "Plan not approved", by its error, with what was said while the page knew', () => {
  const row = {
    name: 'ExitPlanMode', id: 'toolu_ExitPlanMode', input: { plan: PLAN }, result: 'add a test first', resultIsError: true,
  };

  assert.deepEqual([askRecord(row, 'Claude', { decision: 'deny', words: 'add a test first' })].map((r) => [r.title, r.lines]), [['Plan not approved', ['You said: add a test first']]]);
  assert.equal(askRecord(row, 'Claude', null).title, 'Plan not approved', 'read again later, from the error alone');
  assert.equal(askRecord({ ...row, resultIsError: false, result: 'Denied by user' }, 'Claude', { decision: 'deny' }).title, 'Plan not approved', 'the page\'s No');
  assert.equal(askRecord({ ...row, resultIsError: false, result: 'User has approved your plan.' }, 'Claude', null).title, 'Plan approved');
  assert.equal(askRecord({ ...row, resultIsError: true }, 'Claude', { decision: 'allow' }).title, 'Plan approved', 'approved here, whatever came after');
});

/* ── The card ─────────────────────────────────────────────────────────────────────────────────────────────────── */

const require = createRequire(import.meta.url);
const ts = require('typescript');
const dom = new JSDOM('<!doctype html><html><body></body></html>');

Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, Element: dom.window.Element, SVGElement: dom.window.SVGElement,
});
const Vue = await import('vue');

/** A ui/ primitive's stand-in: its slots in order, and the props a test reads as data attributes. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z])/.test(key)) {
          attrs[key] = value;
        } else if (key === 'html' || key === 'placeholder' || key === 'copy') {
          attrs[`data-${ key }`] = value;
        }
      }

      return Vue.h('div', attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

/** ChatQuestion as the build compiles it, its imports handed in. */
const ChatQuestion = (() => {
  const { descriptor } = parse(read('components/chat/ChatQuestion.vue'), { filename: 'ChatQuestion.vue', sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'ask-steps', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                Vue,
    '../../ui':         new Proxy({}, { get: (_, name) => primitive(String(name)) }),
    '../../chat':       { renderMarkdown: (t) => `<md>${ t }</md>` },
    '../../now':        { useNow: () => Vue.ref(0) },
    '../../connect':    { askState: { open: false }, askedByItself: new Set() },
    '../../agent-signin.mjs': { signinCli, signinCopy },
    '../../agent-signin': { askAgentSignin: async() => {}, signinAsk: { open: false } },
    '../../chat-dialog.mjs': chatDialog,
  };

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`ChatQuestion imports ${ from }`);
    }

    return deps[from];
  });
})();

/** What the card draws for `dialog`: its plan's html, its code blocks, its box's placeholder, its hint, its rows' words. */
function mountCard(dialog) {
  const host = document.createElement('div');
  const app = Vue.createApp({ render: () => Vue.h(ChatQuestion, { dialog, agent: 'Claude' }) });

  app.mount(host);
  const plan = host.querySelector('[data-testid="chat-dialog-plan"]');
  const texts = [...host.querySelectorAll('[data-ui="UiText"]')].map((n) => n.textContent.trim());
  const out = {
    plan:        plan ? plan.dataset.html : null,
    code:        host.querySelectorAll('[data-ui="UiCode"]').length,
    placeholder: host.querySelector('[data-ui="UiInput"]')?.dataset.placeholder || '',
    hint:        texts[texts.length - 1],
    rows:        [...host.querySelectorAll('[data-testid="chat-dialog-option"]')].map((n) => [...n.querySelectorAll('[data-ui="UiText"]')].map((t) => t.textContent.trim())),
  };

  app.unmount();

  return out;
}

test('the card draws a plan from claude\'s record as markdown, and one read off the screen as its text', () => {
  const structured = mountCard({
    type: 'plan', kind: 'options', cli: 'claude', press: 'adapter', requestId: 'cr-1', header: 'Plan ready', prompt: PLAN,
    options: [{ key: 'allow', label: 'Approve' }, { key: 'deny', label: 'No, keep planning', input: true, action: 'deny' }],
  });

  assert.equal(structured.plan, `<md>${ PLAN }</md>`, 'the plan, through the chat\'s markdown');
  assert.equal(structured.code, 0, 'not as code');
  assert.equal(structured.placeholder, 'What should change? (optional)');
  assert.equal(structured.hint, 'A message typed below waits until you approve or keep planning.');
  const screen = mountCard({
    type: 'plan', kind: 'options', cli: 'claude', press: 'keys', header: 'Plan ready', prompt: 'Plan text', reply: 'feedback', fromPane: true, options: [],
  });

  assert.deepEqual([screen.plan, screen.code], [null, 1], 'off the screen: its text, as before');
  assert.equal(screen.hint, 'Or type below what should change and send it.', 'the terminal\'s plan still takes a message');
  assert.equal(mountCard({
    type: 'permission', kind: 'options', press: 'adapter', requestId: 'cr-1', prompt: 'Run it?', options: [{ key: 'allow', label: 'Allow' }, { key: 'deny', label: 'Deny', input: true, action: 'deny' }],
  }).placeholder, 'What should it do instead? (optional)');
});

test('a structured card says a message waits for it; a multi-select step has boxes on rows keyed by their labels', () => {
  const permission = mountCard({
    type: 'permission', kind: 'permission', press: 'adapter', requestId: 'cr-1', prompt: 'Run it?', options: [{ key: 'allow', label: 'Allow' }],
  });

  assert.equal(permission.hint, 'A message typed below waits until you allow or deny this.');
  const multi = mountCard(stepDialog(BASE, { ...freshSteps('cr-1'), at: 1, ticks: ['Medium'] }));

  assert.equal(multi.hint, 'Tick every answer that applies, then Next. A message typed below waits until you answer this.');
  assert.deepEqual(multi.rows, [['☐', 'Small'], ['☑', 'Medium'], ['☐', 'Large']]);
  const review = mountCard(stepDialog(BASE, { ...freshSteps('cr-1'), review: true, answers: { 'Which color?': 'Red' } }));

  assert.equal(review.hint, 'A message typed below waits until you answer this.');
  const terminal = mountCard({ type: 'permission', kind: 'options', press: 'keys', prompt: 'Run it?', options: [{ key: '1', label: 'Yes' }] });

  assert.equal(terminal.hint, 'A message typed below waits until this is answered: Enter in the terminal would answer it.', 'the terminal\'s card as it was');
  assert.deepEqual(mountCard({
    type: 'question', kind: 'options', press: 'toggle', prompt: 'Which?', options: [{ key: '1', label: 'One', selected: true }, { key: '2', label: 'Two' }],
  }).rows, [['☑', 'One'], ['☐', 'Two']], 'the terminal\'s numbered boxes as they were');
  assert.deepEqual(mountCard({
    type: 'question', kind: 'options', press: 'pick', prompt: 'Which?', options: [{ key: '1', label: 'One' }, { key: 'Two', label: 'Two' }],
  }).rows, [['1', 'One'], ['Two']], 'a single pick numbers only a row whose key is one');
});

/* ── A permission's card (surprise 12) ────────────────────────────────────────────────────────────────────────── */

test('a structured permission shows what the call does from its input, as the terminal\'s card does, its one line under it', async() => {
  const command = 'for i in $(seq 1 30); do echo "line $i"; done > /tmp/fake-lines.txt';
  // claude says what the call is for in the request too: that is the line under the command, not the card's words.
  const bash = await pageWith(adapterFor('Bash', { command, description: 'Write 30 numbered lines to a temp file' }, 'cr-1', { description: 'Write 30 numbered lines to a temp file' }).request);

  assert.deepEqual([card(bash).header, card(bash).prompt, card(bash).detail], ['Bash', '', {
    tool: 'Bash', command, description: 'Write 30 numbered lines to a temp file', id: 'toolu_Bash',
  }]);
  const edit = await pageWith(adapterFor('Edit', { file_path: '/fake/a.txt', old_string: 'one', new_string: 'two' }, 'cr-2', { description: 'Fix the word' }).request);

  assert.deepEqual([card(edit).prompt, card(edit).detail], ['', {
    tool: 'Edit', path: '/fake/a.txt', diff: '- one\n+ two', id: 'toolu_Edit', description: 'Fix the word',
  }], 'the file and its change, and the request\'s words as the line under them');
  const bare = await pageWith(adapterFor('Read', { file_path: '/fake/a.txt' }, 'cr-3').request);

  assert.deepEqual([card(bare).prompt, card(bare).detail], ['', { tool: 'Read', path: '/fake/a.txt', id: 'toolu_Read' }], 'the tool\'s name is not a line of its own');
  assert.equal(card(await pageWith(adapterFor('ExitPlanMode', { plan: PLAN }).request)).detail, undefined, 'a plan is its text');
  const given = await pageWith({ ...adapterFor('Bash', { command }).request, detail: { command: 'from the adapter' } });

  assert.deepEqual(card(given).detail, { command: 'from the adapter' }, 'an adapter\'s own detail is kept');

  const agy = await makeRig({ adapter: 'acp', cliName: 'agy' });

  await connected(agy);
  say(agy, [adapterFor('Bash', { command }).request]);
  await flush();
  assert.equal(agy.pane.value.dialog.detail, undefined, 'agy\'s input is not claude\'s');
  assert.equal(agy.pane.value.dialog.prompt, 'Bash');
});

test('the card draws that command with Copy, the line under it, and says a message waits', () => {
  const host = document.createElement('div');
  const app = Vue.createApp({
    render: () => Vue.h(ChatQuestion, {
      agent:  'Claude',
      dialog: {
        type: 'permission', kind: 'permission', cli: 'claude', press: 'adapter', requestId: 'cr-1', header: 'Bash', prompt: '', detail: { tool: 'Bash', command: 'touch fake-file', description: 'make a file' }, options: [{ key: 'allow', label: 'Allow' }, { key: 'deny', label: 'Deny', input: true, action: 'deny' }],
      },
    }),
  });

  app.mount(host);
  const detail = host.querySelector('[data-testid="chat-dialog-detail"]');
  const code = detail.querySelector('[data-ui="UiCode"]');
  const texts = [...host.querySelectorAll('[data-ui="UiText"]')].map((n) => n.textContent.trim());

  assert.deepEqual([code.textContent.trim(), code.dataset.copy], ['touch fake-file', 'touch fake-file']);
  assert.ok(texts.includes('make a file'));
  assert.equal(texts.filter((t) => t === 'make a file').length, 1, 'said once');
  assert.equal(texts[texts.length - 1], 'A message typed below waits until you allow or deny this.', 'not the terminal\'s Enter');
  app.unmount();
});
