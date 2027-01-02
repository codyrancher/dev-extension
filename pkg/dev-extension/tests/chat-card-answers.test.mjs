// A structured card's answers, from the designer's review of 10024 (items 3, 5 and 7). Nothing on the card looks chosen
// before the person chooses: a socket's card has no cursor on it, as the terminal's has. Its rows are numbered, as the
// terminal's card numbers them, and a digit picks its row while focus is in the card. The card is a group named for
// what it asks. Each card is the one the page makes of the request claude-stream-adapter.mjs opens (or agy's), and
// ChatQuestion is compiled from its .vue file and mounted in a DOM with ui/ stand-ins that keep the DOM's attributes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { removalExtract, removalNotice } from '../chat-dialog.mjs';
import { signinCli, signinCopy } from '../agent-signin.mjs';
import {
  read, makeRig, flush, socketOf, connected,
} from './chat-p1-page-rig.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const dom = new JSDOM('<!doctype html><html><body></body></html>');

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;
globalThis.CSS = globalThis.CSS || { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };

const Vue = await import('vue');
const { h, createApp, nextTick } = Vue;

/* ── The cards the page makes ─────────────────────────────────────────────────────────────────────────────────── */

/** The request claude-stream-adapter.mjs opens for claude's can_use_tool of `tool`. */
function claudeRequest(tool, input) {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-card', spawn: () => null });

  adapter._writeJson = () => {};
  adapter._handleControlRequest({
    type: 'control_request', request_id: 'cr-1', request: {
      subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${ tool }`,
    },
  });

  return adapter.state.activeRequests[0];
}

/** The card a structured chat on `cli` draws for `request`. */
async function cardFor(request, cli = 'claude') {
  const mod = await makeRig(cli === 'claude' ? { adapter: 'stream-json', cliName: 'claude' } : { adapter: 'acp', cliName: 'agy' });

  await connected(mod);
  socketOf(mod).say({
    kind: 'adapter_state', adapter: cli === 'claude' ? 'stream-json' : 'acp', state: { phase: request.kind, turns: [], activeRequests: [request] },
  });
  await flush();

  return { mod, dialog: mod.pane.value.dialog };
}

const COLOR = { question: 'Which color should the marker use?', header: 'Color', multiSelect: false, options: [{ label: 'red' }, { label: 'green' }, { label: 'blue' }] };
const SIZES = { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small' }, { label: 'Large' }] };
const ask = (questions) => claudeRequest('AskUserQuestion', { questions });
const bash = () => claudeRequest('Bash', { command: 'git push origin main', description: 'Push the branch' });
const planReq = () => claudeRequest('ExitPlanMode', { plan: '## Steps\n\n1. Write hello.' });
/** agy's permission, as its ACP adapter puts it up: options and nothing chosen. */
const AGY_PERMISSION = {
  requestId: 'p-agy', kind: 'permission', title: 'Run command', prompt: 'Run ls?', toolCall: { toolCallId: 'tc-1', title: 'Run command' },
  options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }],
};

const chosen = (dialog) => dialog.options.filter((o) => o.selected).map((o) => o.label);

/* ── Item 3: nothing arrives chosen ───────────────────────────────────────────────────────────────────────────── */

test('no answer is drawn as chosen when a card arrives: a question, a permission, a plan, agy\'s permission', async() => {
  for (const [what, request, cli] of [
    ['one question', ask([COLOR]), 'claude'],
    ['a permission', bash(), 'claude'],
    ['a plan', planReq(), 'claude'],
    ['agy\'s permission', AGY_PERMISSION, 'agy'],
    ['a question no steps are made for', { ...AGY_PERMISSION, kind: 'question', requestId: 'q-agy', options: AGY_PERMISSION.options }, 'agy'],
    ['a permission that names no answers', { ...AGY_PERMISSION, requestId: 'p-bare', options: [] }, 'agy'],
  ]) {
    const { dialog } = await cardFor(request, cli);

    assert.ok(dialog.options.length >= 2, `${ what } has its answers`);
    assert.deepEqual(chosen(dialog), [], `${ what }: nothing chosen`);
  }
});

test('the review after several questions has nothing chosen either; a multi-select\'s ticks are still drawn', async() => {
  const { mod } = await cardFor(ask([COLOR, SIZES]));

  await mod.choose(mod.pane.value.dialog.options.find((o) => o.label === 'green'));
  await flush();
  await mod.choose(mod.pane.value.dialog.options.find((o) => o.label === 'Large'));
  await flush();
  assert.deepEqual(chosen(mod.pane.value.dialog), ['Large'], 'a tick is the person\'s choice');
  await mod.choose({ key: 'next', label: '', selected: false, action: 'next' });
  await flush();
  assert.equal(mod.pane.value.dialog.kind, 'review');
  assert.deepEqual(chosen(mod.pane.value.dialog), []);
});

/* ── ChatQuestion, mounted ────────────────────────────────────────────────────────────────────────────────────── */

/** A ui/ stand-in: its slots in order, and the attributes the DOM has (role, aria, data, listeners). */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z]|role$|title$|placeholder$|type$|disabled$)/.test(key)) {
          attrs[key] = value;
        }
      }
      // A row's mark is the mono text at its front.
      if (this.$attrs.mono !== undefined && this.$attrs.mono !== false) {
        attrs['data-mono'] = '';
      }
      if (name === 'UiInput') {
        return h('input', attrs);
      }
      const tag = name === 'UiChip' || name === 'UiButton' || this.$attrs.as === 'button' ? 'button' : 'div';

      return h(tag, attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

/** `<script setup lang="ts">` ChatQuestion as the build compiles it, its imports handed in. */
function chatQuestion() {
  const file = 'components/chat/ChatQuestion.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'card-answers', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                Vue,
    '../../ui':         new Proxy({}, { get: (_, name) => primitive(String(name)) }),
    '../../now':        { useNow: () => Vue.ref(0) },
    '../../connect':    { askState: { open: false }, askedByItself: new Set() },
    '../../agent-signin.mjs': { signinCli, signinCopy },
    '../../agent-signin': { askAgentSignin: async() => {}, signinAsk: { open: false } },
    '../../chat':            { renderMarkdown: (t) => `<p>${ t }</p>` },
    '../../chat-dialog.mjs': { removalExtract, removalNotice },
  };

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`ChatQuestion imports ${ from }`);
    }

    return deps[from];
  });
}

const ChatQuestion = chatQuestion();

/** The card mounted for `dialog`, with every choice it emits. */
function mount(dialog) {
  const host = document.createElement('div');
  const picked = [];

  document.body.appendChild(host);
  const app = createApp({ render: () => h(ChatQuestion, { dialog, agent: 'Claude', onChoose: (o) => picked.push(o) }) });

  app.mount(host);
  const card = host.querySelector('[data-testid="chat-dialog"]');

  return {
    host,
    card,
    picked,
    rows:    () => [...host.querySelectorAll('[data-testid="chat-dialog-option"]')],
    // Each row's number or box, as drawn at its front: a box row's beside its box.
    marks:   () => [...host.querySelectorAll('[data-testid="chat-dialog-option"], [data-field]')].map((r) => (r.matches('[data-field]') ? r.querySelector('input').parentElement : r).querySelector(':scope > [data-mono]')?.textContent.trim() || ''),
    press:   async(key, on = card, mods = {}) => {
      on.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
      await nextTick();
    },
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

/* ── Item 5: numbered rows, and their digits ──────────────────────────────────────────────────────────────────── */

test('a question\'s rows are numbered by their place, Other\'s box too, and each says its key to a screen reader', async() => {
  const { dialog } = await cardFor(ask([COLOR]));
  const card = mount(dialog);

  assert.deepEqual(card.marks(), ['1', '2', '3', '4'], 'red, green, blue, then Other');
  assert.deepEqual(card.rows().map((r) => r.getAttribute('aria-keyshortcuts')), ['1', '2', '3']);
  card.unmount();
});

test('a digit picks its row while focus is in the card; Other\'s digit takes the focus into its box, where digits type', async() => {
  const { dialog } = await cardFor(ask([COLOR]));
  const card = mount(dialog);
  const [red] = card.rows();

  red.focus();
  await card.press('2', red);
  assert.deepEqual(card.picked.map((o) => o.label), ['green']);
  await card.press('4', red);
  const box = card.host.querySelector('[data-field="other"] input');

  assert.equal(document.activeElement, box, 'into the box, nothing sent');
  assert.equal(card.picked.length, 1);
  await card.press('1', box);
  assert.equal(card.picked.length, 1, 'a digit typed into the box is the answer\'s, not a pick');
  await card.press('1', red, { ctrlKey: true });
  await card.press('9', red);
  await card.press('0', red);
  assert.equal(card.picked.length, 1, 'a chord, and a digit no row has, pick nothing');
  card.unmount();
});

test('a permission\'s answers are numbered as the terminal numbers them, its No\'s box by its place too', async() => {
  const { dialog } = await cardFor(bash());
  const card = mount(dialog);
  const marks = card.marks();

  assert.equal(marks.length, dialog.options.length);
  assert.deepEqual(marks, dialog.options.map((_, i) => String(i + 1)));
  const allow = card.rows()[0];

  allow.focus();
  await card.press('1', allow);
  assert.deepEqual(card.picked.map((o) => o.key), [dialog.options[0].key]);
  const deny = dialog.options.findIndex((o) => o.action === 'deny');

  await card.press(String(deny + 1), allow);
  assert.equal(document.activeElement, card.host.querySelector(`[data-field="${ dialog.options[deny].key }"] input`), 'No goes to its words first');
  assert.equal(card.picked.length, 1);
  card.unmount();
});

test('a multi-select step keeps its boxes, and a digit ticks by place; the terminal\'s card keeps its own digits', async() => {
  const { mod } = await cardFor(ask([COLOR, SIZES]));

  await mod.choose(mod.pane.value.dialog.options.find((o) => o.label === 'red'));
  await flush();
  const step = mount(mod.pane.value.dialog);

  assert.deepEqual(step.marks(), ['☐', '☐']);
  step.rows()[0].focus();
  await step.press('2', step.rows()[0]);
  assert.deepEqual(step.picked.map((o) => o.label), ['Large']);
  step.unmount();
  const terminal = mount({
    kind: 'options', type: 'question', cli: 'claude', press: 'move', fromPane: true, prompt: 'Which?',
    options: [{ key: '1', label: 'One', selected: true }, { key: '2', label: 'Two', selected: false }],
  });

  assert.deepEqual(terminal.marks(), ['1', '2']);
  terminal.rows()[0].focus();
  await terminal.press('2', terminal.rows()[0]);
  assert.deepEqual(terminal.picked.map((o) => o.key), ['2']);
  terminal.unmount();
});

test('the review screen has no numbers and takes no digit', async() => {
  const card = mount({
    kind: 'review', type: 'question', cli: 'claude', press: 'adapter', requestId: 'cr-1', header: 'Review your answers', prompt: '',
    options: [{ key: 'submit', label: 'Submit answers', selected: false }, { key: 'back', label: 'Back', selected: false }], answers: [], stepped: true,
  });

  assert.deepEqual(card.marks(), ['', '']);
  card.rows()[0].focus();
  await card.press('1', card.rows()[0]);
  assert.deepEqual(card.picked, []);
  card.unmount();
});

/* ── Item 7: the card's name ──────────────────────────────────────────────────────────────────────────────────── */

test('the card is a group named for what it asks: the question, the tool a permission runs, a plan, the review', async() => {
  const names = [];

  for (const request of [ask([COLOR]), bash(), planReq()]) {
    const { dialog } = await cardFor(request);
    const card = mount(dialog);

    assert.equal(card.card.getAttribute('role'), 'group');
    names.push(card.card.getAttribute('aria-label'));
    card.unmount();
  }
  const { dialog } = await cardFor(AGY_PERMISSION, 'agy');
  const agy = mount(dialog);

  names.push(agy.card.getAttribute('aria-label'));
  agy.unmount();
  const review = mount({
    kind: 'review', type: 'question', press: 'adapter', requestId: 'cr-1', header: 'Review your answers', prompt: '', options: [], answers: [],
  });

  names.push(review.card.getAttribute('aria-label'));
  review.unmount();
  assert.deepEqual(names, [
    'Claude asks: Which color should the marker use?',
    'Claude asks to run Bash',
    'Claude asks you to approve a plan',
    'Claude asks to run Run command',
    'Claude asks: Review your answers',
  ]);
});

test('a terminal permission with only the generic header is asked for by name, and a long question is cut', () => {
  const generic = mount({ kind: 'options', type: 'permission', press: 'move', fromPane: true, header: 'Permission', prompt: 'Do you want to proceed?', options: [] });
  const long = mount({ kind: 'options', type: 'question', press: 'move', fromPane: true, prompt: 'x'.repeat(300), options: [] });

  assert.equal(generic.card.getAttribute('aria-label'), 'Claude asks for permission');
  assert.equal(long.card.getAttribute('aria-label').length, 'Claude asks: '.length + 140);
  generic.unmount();
  long.unmount();
});
