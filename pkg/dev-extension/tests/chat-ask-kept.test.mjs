// A structured claude chat's several questions keep what was answered (10026's surprise 15): going Back from the review
// cleared a multi-select's ticks, and Next then sent its answer as blank. Every step keeps its answer through Back and
// Next, and through a state or event frame repeated for the same request: a multi-select's ticks, a single pick and
// Other's words. The review's head says how many are answered, a blank one on a chat with no terminal is "Not
// answered.", and a box row's number is on its box's line. ChatQuestion is compiled from its .vue file and mounted over
// the page's own conversation (the page rig), so each step is a click on what the card draws, and what goes back is
// checked through claude-stream-adapter.mjs to the input claude reads.
import { test } from 'node:test';
import * as chatDialog from '../chat-dialog.mjs';
import assert from 'node:assert/strict';
import { signinCli, signinCopy } from '../agent-signin.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { freshSteps, stepChoose, stepDialog } from '../chat-ask-steps.mjs';
import {
  read, makeRig, flush, socketOf, connected,
} from './chat-p1-page-rig.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const dom = new JSDOM('<!doctype html><html><body></body></html>');

Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, Element: dom.window.Element, SVGElement: dom.window.SVGElement, KeyboardEvent: dom.window.KeyboardEvent,
});
globalThis.CSS = globalThis.CSS || { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };

const Vue = await import('vue');
const { h, createApp, nextTick } = Vue;

/* ── ChatQuestion, mounted ────────────────────────────────────────────────────────────────────────────────────── */

/** A ui/ stand-in: its slots in order, the DOM's attributes, a row's mark and a line that wraps; UiInput is a v-model box. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z]|role$|disabled$)/.test(key)) {
          attrs[key] = value;
        }
      }
      for (const flag of ['mono', 'wrap']) {
        if (this.$attrs[flag] !== undefined && this.$attrs[flag] !== false) {
          attrs[`data-${ flag }`] = '';
        }
      }
      for (const prop of ['variant', 'justify']) {
        if (this.$attrs[prop]) {
          attrs[`data-${ prop }`] = this.$attrs[prop];
        }
      }
      if (name === 'UiInput') {
        return h('input', {
          ...attrs, value: this.$attrs.modelValue ?? '', onInput: (e) => this.$attrs['onUpdate:modelValue']?.(e.target.value),
        });
      }
      const tag = name === 'UiChip' || name === 'UiButton' || this.$attrs.as === 'button' ? 'button' : 'div';

      return h(tag, attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

const ChatQuestion = (() => {
  const { descriptor } = parse(read('components/chat/ChatQuestion.vue'), { filename: 'ChatQuestion.vue', sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'ask-kept', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                  Vue,
    '../../ui':           new Proxy({}, { get: (_, name) => primitive(String(name)) }),
    '../../now':          { useNow: () => Vue.ref(0) },
    '../../connect':      { askState: { open: false }, askedByItself: new Set() },
    '../../agent-signin.mjs': { signinCli, signinCopy },
    '../../agent-signin': { askAgentSignin: async() => {}, signinAsk: { open: false } },
    '../../chat':         { renderMarkdown: (t) => `<p>${ t }</p>` },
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

/** What the card shows, read off its DOM: where it is, what is ticked or picked, Other's words, and whether it has Back. */
function seen(host) {
  const card = host.querySelector('[data-testid="chat-dialog"]');

  if (!card) {
    return null;
  }
  const rows = [...card.querySelectorAll('[data-testid="chat-dialog-option"]')];
  const label = (r) => r.querySelector('[data-ui="UiText"]:not([data-mono])')?.textContent.trim() || r.textContent.trim();

  return {
    head:    card.querySelector('[data-ui="UiText"]')?.textContent.trim() || '',
    ticked:  rows.filter((r) => r.getAttribute('aria-pressed') === 'true').map(label),
    picked:  rows.filter((r) => r.getAttribute('aria-current') === 'true').map(label),
    other:   card.querySelector('[data-field="other"] input')?.value ?? null,
    back:    !!card.querySelector('[data-testid="chat-dialog-back"]'),
    // Its words in order, one text apart.
    text:    [...card.querySelectorAll('[data-ui="UiText"]')].map((n) => n.textContent.trim()).filter(Boolean).join(' '),
    // What the answer bar holds, in order: a box row as `box`, a button as its words and its variant; its line's justify.
    bar:     [...(card.querySelector('[data-testid="chat-dialog-answers"]')?.querySelectorAll('[data-field], [data-ui="UiButton"]') || [])]
      .filter((n) => !n.closest('[data-field]') || n.matches('[data-field]'))
      .map((n) => (n.matches('[data-field]') ? 'box' : `${ n.textContent.trim() }:${ n.dataset.variant }:${ n.parentElement.dataset.justify || 'start' }${ n.hasAttribute('data-card-face') ? ':face' : '' }`)),
    chips:   card.querySelectorAll('[data-ui="UiChip"]').length,
  };
}

/**
 * The card a host draws for the page's conversation `mod`, its choices and its Next going to the conversation. The rig's
 * refs are its own build's, which this Vue does not track, so the card is handed the conversation's card after each step.
 */
function mountOver(mod) {
  const host = document.createElement('div');
  const dialog = Vue.shallowRef(mod.pane.value.dialog);

  document.body.appendChild(host);
  const app = createApp({
    render: () => (dialog.value ? h(ChatQuestion, {
      dialog: dialog.value, agent: 'Claude', onChoose: (o) => mod.choose(o), onNext: () => mod.nextQuestion(),
    }) : null),
  });

  app.mount(host);
  const settle = async() => {
    await flush();
    dialog.value = mod.pane.value.dialog;
    await nextTick();
  };
  const find = (what) => {
    const row = [...host.querySelectorAll('[data-testid="chat-dialog-option"]')].find((r) => r.textContent.replace(/\s+/g, ' ').includes(what));

    assert.ok(row, `a row "${ what }" in: ${ seen(host)?.text }`);

    return row;
  };

  return {
    host,
    seen:  () => seen(host),
    tap:   async(what) => {
      find(what).click();
      await settle();
    },
    type:  async(words) => {
      const box = host.querySelector('[data-field="other"] input');

      box.value = words;
      box.dispatchEvent(new window.Event('input'));
      await nextTick();
    },
    other: async() => {
      host.querySelector('[data-field="other"] [data-testid="chat-dialog-field"]').click();
      await settle();
    },
    back:  async() => {
      host.querySelector('[data-testid="chat-dialog-back"]').click();
      await settle();
    },
    next:  async() => {
      host.querySelector('[data-testid="chat-dialog-next"]').click();
      await settle();
    },
    settle,
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

/* ── The page, and claude behind it ───────────────────────────────────────────────────────────────────────────── */

const COLOR = { question: 'Which color should the marker use?', header: 'Color', multiSelect: false, options: [{ label: 'red' }, { label: 'green' }, { label: 'blue' }] };
const SHAPE = { question: 'Which shape should it be?', header: 'Shape', multiSelect: false, options: [{ label: 'round' }, { label: 'square' }] };
// The last a multi-select, as in the run that found it; one label has a comma, which its joined answer cannot be split on.
const EXTRAS = { question: 'Which extras should it have?', header: 'Extras', multiSelect: true, options: [{ label: 'border' }, { label: 'shadow, soft' }, { label: 'label' }] };

/** claude's can_use_tool for AskUserQuestion through the adapter: the request it opens, and what it writes to claude. */
function claudeAsks(questions, id = 'cr-1') {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-kept', spawn: () => null });
  const written = [];

  adapter._writeJson = (msg) => written.push(msg);
  adapter._handleControlRequest({
    type: 'control_request', request_id: id, request: {
      subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions }, tool_use_id: 'toolu_ask',
    },
  });

  return { adapter, written, request: adapter.state.activeRequests[0] };
}

/** The adapter's state and its request_open event again, for the same request, as either may come on any change. */
async function again(mod, request, card) {
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'question', turns: [], activeRequests: [request] } });
  await card.settle();
  socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'request_open', request } });
  await card.settle();
}

const answered = (mod) => mod.rig.frames.filter((f) => f.cmd === 'respond_input' || f.cmd === 'respond_request');

test('every step keeps its answer through Back, Next and a repeated frame, and Submit sends exactly what was answered', async() => {
  const { adapter, written, request } = claudeAsks([COLOR, SHAPE, EXTRAS]);
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'question', turns: [], activeRequests: [request] } });
  await flush();
  const card = mountOver(mod);
  const at = () => {
    const s = card.seen();

    return [s.head, s.ticked, s.picked, s.other, s.back];
  };

  assert.deepEqual(at(), ['Question 1 of 3', [], [], '', false], 'the first: nothing chosen, and nothing before it');

  // Forward: a single pick, Other's words, and ticks.
  await card.tap('blue');
  assert.deepEqual(at(), ['Question 2 of 3', [], [], '', true]);
  assert.deepEqual(card.seen().bar, ['box', 'Back:secondary:end'], 'a pick\'s bar: its own answer, then Back at the right');
  await card.type('star');
  await card.other();
  assert.deepEqual(at(), ['Question 3 of 3', [], [], null, true]);
  assert.deepEqual(card.seen().bar, ['Back:secondary:end', 'Next:primary:end'], 'a multi-select\'s: Back, then Next');
  await card.tap('border');
  await card.tap('label');
  await again(mod, request, card);
  assert.deepEqual(at(), ['Question 3 of 3', ['border', 'label'], [], null, true], 'ticks kept through the frames');
  await card.next();
  assert.match(card.seen().text, /^All 3 answered Review your answers Which color.*? blue Which shape.*? star Which extras.*? border, label /);
  await again(mod, request, card);
  assert.equal(card.seen().head, 'All 3 answered', 'the review kept through the frames');

  // Back from the review: the multi-select as it was ticked (what 10026 found cleared).
  await card.tap('Back');
  assert.deepEqual(at(), ['Question 3 of 3', ['border', 'label'], [], null, true], 'its ticks kept through the review\'s Back');
  await card.tap('label');
  await card.tap('shadow, soft');

  // Back over every question: Other's words, then the single pick.
  await card.back();
  assert.deepEqual(at(), ['Question 2 of 3', [], [], 'star', true], 'Other\'s words kept');
  await card.type('starfish');
  await again(mod, request, card);
  assert.deepEqual(at(), ['Question 2 of 3', [], [], 'starfish', true], 'words being typed kept through the frames');
  await card.back();
  assert.deepEqual(at(), ['Question 1 of 3', [], ['blue'], '', false], 'the pick kept, and drawn as chosen');
  await again(mod, request, card);
  assert.deepEqual(at(), ['Question 1 of 3', [], ['blue'], '', false]);

  // Forward again over all of them, each as it was left.
  await card.tap('blue');
  assert.deepEqual(at(), ['Question 2 of 3', [], [], 'star', true], 'what was answered, not what was typed and left');
  await card.type('starfish');
  await card.other();
  assert.deepEqual(at(), ['Question 3 of 3', ['border', 'shadow, soft'], [], null, true], 'ticked before Back, kept as its answer');
  await card.next();
  assert.match(card.seen().text, /^All 3 answered Review your answers .*? blue .*? starfish .*? border, shadow, soft A message/);
  assert.deepEqual([card.seen().bar, card.seen().chips], [['Back:secondary:end', 'Submit answers:primary:end:face'], 0], 'the review\'s bar is a step\'s');
  assert.deepEqual(answered(mod), [], 'nothing went before Submit');
  await card.tap('Submit answers');

  const frames = answered(mod).map(({ cmdId, ...frame }) => frame);
  const answers = { 'Which color should the marker use?': 'blue', 'Which shape should it be?': 'starfish', 'Which extras should it have?': 'border, shadow, soft' };

  assert.deepEqual(frames, [{
    cmd: 'respond_input', requestId: 'cr-1', key: 'submit', answer: 'blue', answers,
  }], 'one frame, with every answer');
  await adapter.respondToUserInput(frames[0].requestId, frames[0].answers);
  assert.deepEqual(written.map((m) => m.response.response.updatedInput), [{ questions: [COLOR, SHAPE, EXTRAS], answers }], 'claude reads each answer');
  card.unmount();
});

test('Back is a step\'s own: none on the first, a multi-select\'s ticks are its answer, and a row called back is a row', () => {
  const base = {
    kind: 'question', type: 'question', cli: 'claude', press: 'adapter', requestId: 'cr-1', options: [], questions: [EXTRAS, { ...COLOR, options: [{ label: 'back' }, { label: 'red' }] }],
  };
  const first = freshSteps('cr-1');

  assert.equal(stepDialog(base, first).back, undefined);
  assert.deepEqual(stepChoose(base, first, { key: 'back', action: 'back' }).steps, first, 'nothing before the first');
  const ticked = stepChoose(base, { ...first, ticks: ['label', 'border'] }, { key: 'next', action: 'next' }).steps;

  assert.equal(stepDialog(base, ticked).back, true);
  const row = stepChoose(base, ticked, { key: 'back' }).steps;

  assert.deepEqual([row.review, row.answers['Which color should the marker use?']], [true, 'back'], 'a row called back is its answer, not Back');
  const back = stepChoose(base, ticked, { key: 'back', action: 'back' }).steps;

  assert.deepEqual([back.at, back.ticks], [0, ['border', 'label']]);
  const unticked = stepChoose(base, { ...back, ticks: [] }, { key: 'back', action: 'back' });

  assert.deepEqual([unticked.steps, unticked.error], [{ ...back, ticks: [] }, ''], 'Back on the first does nothing');
});

/* ── The review, and a box row's number ───────────────────────────────────────────────────────────────────────── */

function mountCard(dialog) {
  const host = document.createElement('div');
  const app = createApp({ render: () => h(ChatQuestion, { dialog, agent: 'Claude' }) });

  app.mount(host);

  return { host, seen: () => seen(host), unmount: () => app.unmount() };
}

test('the review says how many are answered, once, and a blank one on a chat with no terminal is "Not answered."', () => {
  const base = {
    kind: 'question', type: 'question', cli: 'claude', press: 'adapter', requestId: 'cr-1', options: [], questions: [COLOR, SHAPE, EXTRAS],
  };
  const review = (answers) => mountCard(stepDialog(base, { ...freshSteps('cr-1'), review: true, answers }));
  const blank = review({ 'Which color should the marker use?': 'red', 'Which shape should it be?': 'round' });

  assert.match(blank.seen().text, /^2 of 3 answered Review your answers Which color.*? red .*? round Which extras should it have\? Not answered\. A message/);
  assert.doesNotMatch(blank.seen().text, /Some questions/, 'the head says it, and each blank');
  blank.unmount();
  const all = review({ 'Which color should the marker use?': 'red', 'Which shape should it be?': 'round', 'Which extras should it have?': 'label' });

  assert.match(all.seen().text, /^All 3 answered Review your answers Which/);
  all.unmount();

  // The terminal's own review: a blank there is one its screen did not show, answered or not.
  const terminal = (unanswered) => mountCard({
    kind: 'review', type: 'question', cli: 'claude', header: 'Review your answers', prompt: '', step: { at: 2, of: 2 }, unanswered, reply: 'clarify',
    options: [{ key: 'submit', label: 'Submit answers', selected: true }, { key: 'back', label: 'Back', selected: false }],
    answers: [{ question: 'Which color?', answer: 'red' }, { question: 'Which shape?', answer: '' }],
  });
  const read = terminal(false);

  assert.match(read.seen().text, /^All 2 answered .*? Which shape\? answered in the terminal Submit answers Back /);
  assert.deepEqual([read.seen().chips, read.seen().bar], [2, []], 'the terminal\'s review keeps its chips, as its screen lists them');
  read.unmount();
  const skipped = terminal(true);

  assert.match(skipped.seen().text, /^1 of 2 answered Review your answers Which color\? red/);
  skipped.unmount();
});

test('a server\'s form says whose it is over the question, and what a field is for under it', () => {
  const card = mountCard(stepDialog({
    kind: 'question', type: 'question', cli: 'claude', press: 'adapter', requestId: 'form-1', asker: 'lunch', options: [],
    questions: [{ question: 'Outside', note: 'If the weather holds', header: 'Details of the table', closed: true, options: [{ label: 'Yes' }, { label: 'No' }] }],
  }, freshSteps('form-1')));

  assert.match(card.seen().text, /^The “lunch” server asks Details of the table Outside If the weather holds .*Yes .*No/);
  assert.equal(card.seen().other, null, 'and no box for words the form has no field for');
  card.unmount();
});

test('a box row\'s number is on its box\'s line, Other\'s and a No\'s alike; a question come back to starts with its answer', () => {
  const card = mountCard(stepDialog({
    kind: 'question', type: 'question', cli: 'claude', press: 'adapter', requestId: 'cr-1', options: [], questions: [COLOR],
  }, { ...freshSteps('cr-1'), answers: { 'Which color should the marker use?': 'teal' } }));
  const no = mountCard({
    type: 'permission', kind: 'options', press: 'adapter', requestId: 'cr-2', prompt: 'Run it?',
    options: [{ key: 'allow', label: 'Allow', selected: false }, { key: 'deny', label: 'No', selected: false, input: true, action: 'deny' }],
  });

  for (const [mounted, key, number] of [[card, 'other', '4'], [no, 'deny', '2']]) {
    const box = mounted.host.querySelector(`[data-field="${ key }"] input`);
    const line = box.parentElement;
    const mark = line.querySelector(':scope > [data-mono]');

    assert.equal(mark?.textContent.trim(), number, `${ key }: its number beside its box`);
    assert.ok(!line.hasAttribute('data-wrap') && !line.querySelector('[data-testid="chat-dialog-field"]'), `${ key }: a line of its own that does not wrap`);
    assert.equal(line.parentElement.dataset.justify, 'end', `${ key }: its button, wrapped under it, at the right`);
  }
  assert.equal(card.seen().other, 'teal', 'mounted on a question answered with its own words: they are in the box');
  card.unmount();
  no.unmount();
});
