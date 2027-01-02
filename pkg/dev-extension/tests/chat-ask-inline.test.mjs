// Questions in the history (spec 6.1, QH1, QH2): every dialog ChatQuestion draws is the last of the transcript, in the
// drawer's ChatPane and in InlineChat's ChatTurns, so the transcript is the one thing that scrolls. Nothing in the card
// scrolls on its own. At the bottom the card is followed into view. Read back, nothing moves: the drawer's status row
// says a question is waiting (the inline chat's jump does, having no row), and one press brings the card into view.
//
// The templates are read as Vue's parser reads them. ChatTurns is compiled from its .vue file and mounted in a DOM, with
// ui/ stand-ins that draw their slots. ChatPane's watcher and scroll methods run on a stand-in `this`, as
// chat-p1-pinned.test.mjs runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signinCli, signinCopy } from '../agent-signin.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { removalExtract, removalNotice } from '../chat-dialog.mjs';

import { read } from './chat-p1-page-rig.mjs';
import * as pin from '../chat-ask-pin.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const dom = new JSDOM('<!doctype html><html><body></body></html>');

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);

const Vue = await import('vue');
const {
  h, reactive, nextTick, createApp,
} = Vue;

/* ── The templates, as Vue's parser reads them ───────────────────────────────────────────────────────────────── */

const ELEMENT = 1;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;

function ast(file) {
  return parse(read(file), { filename: path.basename(file) }).descriptor.template.ast;
}

const kids = (node) => (node.children || []).filter((c) => c.type === ELEMENT);
const attr = (node, name) => (node.props || []).find((p) => p.type === ATTRIBUTE && p.name === name)?.value?.content;
const bound = (node, name) => (node.props || []).find((p) => p.type === DIRECTIVE && p.name === 'bind' && p.arg?.content === name)?.exp?.content;
const vIf = (node) => (node.props || []).find((p) => p.type === DIRECTIVE && p.name === 'if')?.exp?.content;
const slotOf = (node) => (node.props || []).find((p) => p.type === DIRECTIVE && p.name === 'slot')?.arg?.content;
const has = (node, name) => attr(node, name) !== undefined || bound(node, name) !== undefined;

function all(node, keep, under = []) {
  const found = keep(node) ? [{ node, under }] : [];

  return found.concat(...kids(node).map((c) => all(c, keep, [...under, node])));
}

const byTag = (root, tag) => all(root, (n) => n.tag === tag);
const byTestid = (root, id) => all(root, (n) => attr(n, 'data-testid') === id);

/* ── ChatPane ─────────────────────────────────────────────────────────────────────────────────────────────────── */

test('QH1: the drawer\'s card is the last of the log, which is the only scroller it is in', () => {
  const root = ast('components/ChatPane.vue');
  const [log, ...more] = all(root, (n) => attr(n, 'ref') === 'log');

  assert.ok(log && !more.length, 'one log');
  const cards = byTag(root, 'ChatQuestion');

  // After the history, or in the newest turn when it is that turn's question or plan (chat-card-in-turn.test.mjs).
  assert.equal(cards.length, 2, 'two places for the card, one drawn at a time');
  assert.ok(cards.every((c) => c.under.includes(log.node)), 'inside the log, not above the composer');
  const [stack] = kids(log.node);
  const last = kids(stack).at(-1);

  assert.equal(stack.tag, 'Stack');
  assert.equal(attr(last, 'data-testid'), 'chat-dialog-box', 'the last of the history: what the ask chip lands on');
  assert.equal(vIf(last), 'pane.dialog && !cardInTurn');
  assert.equal(kids(last)[0].tag, 'ChatQuestion');
  const boxes = byTestid(root, 'chat-dialog-box');

  assert.equal(boxes.length, 2);
  // Neither box takes a height of its own or scrolls anything: the log is the one scroller.
  for (const { node } of boxes) {
    for (const name of ['scroll', 'max-height', 'min-height', 'fill']) {
      assert.ok(!has(node, name), `the card's box has no ${ name }`);
    }
  }
  // The log was held at 120 pixels while the card scrolled first; with the card in it, it is never sized for one.
  assert.ok(!has(log.node, 'min-height'), 'the log has no height for a question');
});

test('QH1: nothing the drawer measures leaves room for a card outside the log', () => {
  const pane = read('components/ChatPane.vue');
  const size = pane.slice(pane.indexOf('    sizeStripList() {'), pane.indexOf('\n    },', pane.indexOf('    sizeStripList() {')));

  assert.doesNotMatch(size, /chat-dialog|dialog/, 'the strip\'s list is sized from what is fixed, and the card is not');
  assert.doesNotMatch(pane, /pane\.dialog \? '120px'/);
});

/** A ChatPane option, from its source: `head` is its first line, as the file writes it. */
function option(head, ...names) {
  const pane = read('components/ChatPane.vue');
  const at = pane.indexOf(`    ${ head }`);

  assert.ok(at >= 0, `ChatPane has ${ head }`);
  const body = pane.slice(at + 4, pane.indexOf('\n    },', at) + 6).replace(/^'[^']+'/, 'watched');

  // eslint-disable-next-line no-new-func
  return (...values) => new Function(...names, `return function ${ body }`)(...values);
}

/** A log 600 high over `height` of content, scrolled to `top`, and the drawer's `this` over it. */
function drawer(height, top, atBottom) {
  const el = { scrollHeight: height, clientHeight: 600, scrollTop: top };
  const self = {
    el, atBottom, lastLogTop: top, logEl: () => el, $nextTick: (fn) => fn(), agentName: 'Claude', $el: null, askSeen: true, watched: 0,
  };

  self.watchAsk = () => self.watched++;

  self.scrollToEnd = option('scrollToEnd(force = false, user = false) {', 'scrollHeld')(() => false).bind(self);
  self.onScroll = option('onScroll() {')().bind(self);
  self.askEl = option('askEl() {')().bind(self);
  self.showAsk = option('showAsk(user = false) {', 'askTop', 'scrollHeld')(pin.askTop, () => false).bind(self);
  el.getBoundingClientRect = () => ({ top: 100 });

  return self;
}

/** A card in a drawer's log, `height` tall, its top `at` pixels below the log's own (as the log is scrolled now). */
function cardIn(self, height, at, answer = null) {
  const card = {
    offsetHeight: height, getBoundingClientRect: () => ({ top: 100 + at }), querySelector: (q) => (q === 'button, [role="radio"], input, textarea' ? answer : null),
  };

  self.el.querySelector = (q) => (q === '[data-testid="chat-dialog-box"]' ? card : null);

  return card;
}

test('QH2: a card arriving at the bottom is followed into view; read back, the log does not move', () => {
  const said = [];
  const asked = option('\'pane.dialog\'(now, before) {', 'announce')((text) => said.push(text));
  const atEnd = drawer(1800, 1200, true);
  const card = { type: 'permission' };

  // The card is drawn, 300 tall: the log is 300 taller, and the card fits its view.
  atEnd.el.scrollHeight += 300;
  cardIn(atEnd, 300, 900);
  asked.call(atEnd, card, null);
  assert.equal(atEnd.el.scrollTop, 2100, 'to the end, which is its choices, above the composer');
  assert.equal(atEnd.atBottom, true);
  assert.deepEqual(said, ['Claude is waiting for your answer.'], 'said once, politely (the design, section 4)');
  assert.equal(atEnd.askSeen, false, 'not yet seen: the disc pulses until it is');
  assert.equal(atEnd.watched, 1);
  // The next of several questions, or a picker's rows redrawn: nothing moves, and it is not said again.
  atEnd.askSeen = true;
  atEnd.el.scrollHeight += 40;
  asked.call(atEnd, { ...card, step: { at: 2, of: 2 } }, card);
  assert.equal(atEnd.el.scrollTop, 2100, 'a change inside an open card does not move the view');
  assert.deepEqual([said.length, atEnd.askSeen, atEnd.watched], [1, true, 1]);

  // Taller than the view: shown from its top, 8 pixels under the log's, with its answer row held at the bottom.
  const tall = drawer(1800, 1200, true);

  tall.el.scrollHeight += 900;
  cardIn(tall, 900, 600);
  asked.call(tall, card, null);
  assert.equal(tall.el.scrollTop, 1200 + 600 - 8, 'the card\'s first line at the top of the view');
  assert.equal(tall.atBottom, false, 'off the bottom, so the scroll it makes is not followed back down');

  const back = drawer(1800, 1200, true);

  back.el.scrollTop = 400;
  back.onScroll();
  assert.equal(back.atBottom, false, 'the reader scrolled up');
  back.el.scrollHeight += 300;
  cardIn(back, 300, 2000);
  asked.call(back, card, null);
  assert.equal(back.el.scrollTop, 400, 'nothing moves under the reader');
  // Answered: no card to follow.
  atEnd.el.scrollTop = 1500;
  asked.call(atEnd, null, card);
  assert.equal(atEnd.el.scrollTop, 1500);
  assert.equal(said.length, 3, 'the one read back was said too');
  // A viewer is not told it waits for them, and their row has no word to stop pulsing.
  const viewer = drawer(1800, 1200, true);

  viewer.typedBy = 'Fake';
  cardIn(viewer, 300, 600);
  asked.call(viewer, card, null);
  assert.deepEqual([said.length, viewer.askSeen, viewer.el.scrollTop], [3, true, 1800], 'not said; still followed');
});

test('QH2: with a card open, the status row says so in the work word\'s place, and the ⇩ bottom jump is as it was', () => {
  const root = ast('components/ChatPane.vue');
  const [asking] = byTestid(root, 'chat-status-asking');
  const [dot, press] = kids(asking.node);

  assert.equal(vIf(asking.node), 'view === \'main\' && asksYou');
  assert.deepEqual([dot.tag, attr(dot, 'tone'), bound(dot, 'pulse')], ['UiDot', 'asking', '!askSeen']);
  assert.equal(press.tag, 'UiButton');
  assert.equal((press.props || []).find((p) => p.type === DIRECTIVE && p.name === 'on' && p.arg?.content === 'click')?.exp?.content, 'toQuestion');
  const [words] = kids(press);

  assert.deepEqual([words.tag, attr(words, 'tone'), words.children[0].content.trim()], ['UiText', 'asking', 'Waiting for your answer'], 'the disc and the word in one token');
  // The work word is the one it replaces: the next of the row, in the same v-if chain.
  const row = asking.under.at(-1);
  const work = kids(row)[kids(row).indexOf(asking.node) + 1];

  assert.equal(attr(work, 'data-testid'), 'chat-status-work');
  assert.equal((work.props || []).find((p) => p.type === DIRECTIVE && p.name === 'else-if')?.exp?.content, 'view === \'main\' && anyWorking');
  const left = option('statusLeft() {')();
  const asksYou = option('asksYou() {')();
  const open = { dialog: { type: 'question' } };

  assert.equal(asksYou.call({ pane: open, typedBy: '' }), true);
  assert.equal(asksYou.call({ pane: open, typedBy: 'Fake' }), false, 'a viewer of someone else\'s conversation is not asked');
  assert.equal(asksYou.call({ pane: { dialog: null }, typedBy: '' }), false);
  assert.equal(left.call({ view: 'main', anyWorking: false, asksYou: true }), true, 'the row is drawn for a card alone');
  assert.equal(left.call({ view: 'main', anyWorking: false, asksYou: false }), false);
  assert.equal(left.call({ view: 'sub-1', anyWorking: false, asksYou: true }), false, 'not in a subagent\'s transcript');
  assert.ok(read('components/ChatPane.vue').includes('              &#8681; bottom\n'), 'the jump to the bottom says what it said');
});

test('QH2: pressing the word brings the card into view wherever the reader was, with the keyboard on its first answer', () => {
  const focused = [];
  const answer = { focus: (o) => focused.push(o) };
  const self = drawer(2100, 400, false);
  const held = drawer(2100, 400, false);

  cardIn(self, 300, 1300, answer);
  self.toQuestion = option('toQuestion() {')().bind(self);
  self.toQuestion();
  assert.deepEqual([self.el.scrollTop, self.atBottom], [2100, true], 'the card is the end of the log');
  assert.deepEqual(focused, [{ preventScroll: true }]);
  // A landing holding the log gives way to the person's own press.
  held.scrollToEnd = option('scrollToEnd(force = false, user = false) {', 'scrollHeld')(() => true).bind(held);
  cardIn(held, 300, 1300);
  option('toQuestion() {')().call(held);
  assert.equal(held.el.scrollTop, 2100);

  // A tall card is brought in from its top, wherever the reader was, landing or not: the ask chip's landing too.
  const tall = drawer(2100, 400, false);

  tall.showAsk = option('showAsk(user = false) {', 'askTop', 'scrollHeld')(pin.askTop, () => true).bind(tall);
  cardIn(tall, 900, 800, answer);
  option('toQuestion() {')().call(tall);
  assert.deepEqual([tall.el.scrollTop, tall.atBottom, focused.length], [400 + 800 - 8, false, 2]);
  // An arrival while a landing holds the log leaves it to the landing.
  const landing = drawer(2100, 400, true);

  landing.showAsk = option('showAsk(user = false) {', 'askTop', 'scrollHeld')(pin.askTop, () => true).bind(landing);
  cardIn(landing, 900, 800);
  landing.showAsk();
  assert.equal(landing.el.scrollTop, 400);
});

test('QH2: the disc pulses until the card has been in the log\'s view once', () => {
  const made = [];

  globalThis.IntersectionObserver = class {
    constructor(fn, opts) {
      this.fn = fn;
      this.opts = opts;
      this.seen = [];
      this.off = false;
      made.push(this);
    }

    observe(el) {
      this.seen.push(el);
    }

    disconnect() {
      this.off = true;
    }
  };
  const card = {};
  const self = drawer(2100, 400, false);

  self.askSeen = false;
  self.el.querySelector = (q) => (q === '[data-testid="chat-dialog-box"]' ? card : null);
  self.watchAsk = option('watchAsk() {')().bind(self);
  self.watchAsk();
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].opts.root, made[0].seen], [self.el, [card]], 'in the log\'s own view');
  self.watchAsk();
  assert.equal(made.length, 1, 'one watch for one card');
  made[0].fn([{ isIntersecting: false }]);
  assert.equal(self.askSeen, false);
  made[0].fn([{ isIntersecting: true }]);
  assert.deepEqual([self.askSeen, made[0].off], [true, true]);
  // A new card, after it was answered: watched again.
  self.askSeen = false;
  self.el.querySelector = () => ({});
  self.watchAsk();
  assert.deepEqual([made.length, made[0].off], [2, true]);
  delete globalThis.IntersectionObserver;
});

/* ── InlineChat ───────────────────────────────────────────────────────────────────────────────────────────────── */

test('QH1: the inline chat draws one card, in its history', () => {
  const root = ast('components/chat/InlineChat.vue');
  const [turns] = byTag(root, 'ChatTurns');
  const cards = byTag(root, 'ChatQuestion');

  assert.equal(bound(turns.node, 'asking'), '!!pane.dialog');
  assert.equal(cards.length, 1);
  assert.ok(cards[0].under.includes(turns.node));
  assert.equal(slotOf(cards[0].under.at(-1)), 'ask', 'in ChatTurns\' ask slot');
});

/* ── ChatQuestion ─────────────────────────────────────────────────────────────────────────────────────────────── */

test('QH1: nothing inside the card scrolls on its own except Q91 safety-check code blocks: a command, a diff, a plan and a preview are drawn in full', () => {
  const root = ast('components/chat/ChatQuestion.vue');
  const capped = all(root, (n) => has(n, 'max-height') || has(n, 'scroll'));

  // Only Q91 safety-check blocks (`chat-dialog-removal` and the disclosure's `chat-dialog-detail`) cap at 260px.
  assert.deepEqual(capped.map((c) => [c.node.tag, attr(c.node, 'data-testid'), attr(c.node, 'max-height')]), [
    ['UiCode', 'chat-dialog-removal', '260px'],
    ['UiCode', 'chat-dialog-removal', '260px'],
    ['UiCode', 'chat-dialog-detail', '260px'],
  ]);
  // And each still wraps, so a long line is never a sideways scroll.
  const blocks = byTag(root, 'UiCode');

  assert.equal(blocks.length, 7);
  assert.ok(blocks.every((b) => attr(b.node, 'wrap') !== undefined || (b.node.props || []).some((p) => p.name === 'wrap')));
  // A command drawn whole is copied whole, from its corner (the design, section 1).
  const [command] = blocks.filter((b) => vIf(b.node) === 'detail.command');

  assert.equal(bound(command.node, 'copy'), 'detail.command');
  assert.equal(attr(command.node, 'copy-label'), 'Copy command');
});

/* ── ChatTurns, mounted ───────────────────────────────────────────────────────────────────────────────────────── */

/** A ui/ primitive's stand-in: its slots in order, its DOM attributes and listeners kept. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z]|(title|disabled|solid|min-height|tone)$)/.test(key)) {
          attrs[key] = value;
        }
      }
      const slots = Object.values(this.$slots).map((fn) => fn());

      return h(name === 'UiChip' ? 'button' : 'div', attrs, slots.flat());
    },
  };
}

/** A `<script setup lang="ts">` component as the build compiles it, with its imports handed in by module. */
function setupComponent(file, deps) {
  // Options of its own, so the parser's cache hands it a descriptor of its own: compiling the template inline rewrites
  // the AST it holds, which `ast()` reads.
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'ask-inline', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => {
    if (what.startsWith('{')) {
      return `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`;
    }

    return `const ${ what } = __dep(${ JSON.stringify(from) }).default;`;
  }).replace('export default _sfc_main;', 'return _sfc_main;');

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)(deps);
}

const ChatTurns = setupComponent('components/chat/ChatTurns.vue', (from) => {
  if (from === 'vue') {
    return Vue;
  }
  if (from === '../../ui') {
    return new Proxy({}, { get: (_, name) => primitive(String(name)) });
  }
  if (from === './ChatTurn.vue') {
    return { default: { props: ['turn'], render() { return h('div', { 'data-turn': this.turn.key }); } } };
  }
  if (from === './SubagentStrip.vue') {
    return { default: { render: () => h('div', { 'data-testid': 'strip' }) } };
  }
  if (from === '../../chat') {
    return { thumbHtml: () => '' };
  }
  if (from === '../../design/narrow') {
    return { isNarrow: () => false };
  }
  if (from === '../../chat-ask-pin.mjs') {
    return pin;
  }
  throw new Error(`ChatTurns imports ${ from }`);
});

/** ChatTurns over two turns, with a stand-in card for its ask slot, its log 300 high over 1000 at the bottom. */
async function mountTurns(extra = {}) {
  const props = reactive({
    turns: [{ key: 't1', role: 'user' }, { key: 't2', role: 'assistant' }], working: false, asking: false, grew: 0, restarted: 0, ...extra,
  });
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = createApp({ render: () => h(ChatTurns, props, { ask: () => h('section', { 'data-testid': 'card' }) }) });

  app.mount(host);
  await nextTick();
  const log = host.querySelector('[data-ui="Box"] [data-ui="Box"]');
  let top = 700;
  const size = { scrollHeight: 1000, clientHeight: 300 };

  Object.defineProperty(log, 'scrollTop', { get: () => top, set: (v) => { top = v; }, configurable: true });
  Object.defineProperty(log, 'scrollHeight', { get: () => size.scrollHeight, configurable: true });
  Object.defineProperty(log, 'clientHeight', { get: () => size.clientHeight, configurable: true });
  log.dispatchEvent(new window.Event('scroll'));

  return {
    props, host, log, size, app,
  };
}

const settle = async() => {
  for (let i = 0; i < 4; i++) {
    await nextTick();
  }
};

test('QH1, QH2: in ChatTurns the card is the log\'s last item, after the working row, and only while asking', async() => {
  const { props, host, log, app } = await mountTurns({ working: true });

  assert.equal(host.querySelector('[data-testid="card"]'), null, 'no question, no card');
  props.asking = true;
  await settle();
  const card = host.querySelector('[data-testid="card"]');
  const stack = log.firstElementChild;

  assert.ok(card && log.contains(card), 'in the log, where it scrolls with the history');
  assert.equal(stack.lastElementChild, card.parentElement, 'last: nothing drawn after it pushes it out of view');
  assert.ok(stack.querySelector('[data-testid="strip"]').compareDocumentPosition(card) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'after the working row');
  props.turns = [...props.turns, { key: 't3', role: 'assistant' }];
  await settle();
  assert.equal(stack.lastElementChild, card.parentElement, 'a turn that arrives is drawn above it');
  app.unmount();
});

test('QH2: in ChatTurns a card arriving at the bottom is followed; read back, nothing moves and the jump says so', async() => {
  const atEnd = await mountTurns();

  atEnd.size.scrollHeight = 1300;
  atEnd.props.asking = true;
  await settle();
  assert.equal(atEnd.log.scrollTop, 1300, 'followed: its choices are in view');
  atEnd.app.unmount();

  const back = await mountTurns();

  back.log.scrollTop = 100;
  back.log.dispatchEvent(new window.Event('scroll'));
  await settle();
  const jump = () => back.host.querySelector('[data-testid="chat-turns-newest"]');

  assert.equal(jump()?.textContent.trim(), '↓ newest', 'read back: the jump to the newest');
  back.size.scrollHeight = 1300;
  back.props.asking = true;
  await settle();
  assert.equal(back.log.scrollTop, 100, 'nothing moves under the reader');
  assert.equal(jump().textContent.trim(), '↓ question waiting');
  assert.equal(jump().getAttribute('title'), 'Jump to the question waiting for your answer');
  jump().click();
  await settle();
  assert.equal(back.log.scrollTop, 1300, 'one press: the end of the log, where the card is');
  back.app.unmount();
});

/** The log's ResizeObserver, caught at mount, and sizes to give what it measures. */
async function mountObserved() {
  const made = [];

  globalThis.ResizeObserver = class {
    constructor(fn) {
      this.fn = fn;
      made.push(this);
    }

    observe() {}

    disconnect() {}
  };
  const turned = await mountTurns();

  delete globalThis.ResizeObserver;
  const heights = { stack: 1000, card: 0 };
  const stack = turned.log.firstElementChild;

  Object.defineProperty(stack, 'offsetHeight', { get: () => heights.stack, configurable: true });
  const changed = async() => {
    const box = stack.querySelector('[data-testid="card"]')?.parentElement;

    if (box) {
      Object.defineProperty(box, 'offsetHeight', { get: () => heights.card, configurable: true });
    }
    made.at(-1).fn([]);
    await settle();
  };

  return { ...turned, heights, changed };
}

test('Q45: the log ends with room for the two chips over it, as tall as they are, and they have a ground of their own', async() => {
  const mine = (n) => Array.from({ length: n }, (_, i) => [{ key: `u${ i }`, role: 'user' }, { key: `a${ i }`, role: 'assistant' }]).flat();
  const proto = window.HTMLElement.prototype;
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const observers = [];
  let tall = 22;
  let read = 0;

  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get() {
      if (this.getAttribute('tone') !== 'surface') {
        return 0;
      }
      read += 1;

      return tall;
    },
  });
  globalThis.ResizeObserver = class {
    constructor(fn) {
      Object.assign(this, { fn, on: [] });
      observers.push(this);
    }

    observe(el) {
      this.on.push(el);
    }

    disconnect() {
      this.on = [];
    }
  };
  try {
    const { props, host, log, app } = await mountTurns({ turns: mine(1) });
    const room = () => host.querySelector('[data-testid="chat-turns-room"]');
    const chips = () => [...host.querySelectorAll('button')].find((b) => b.textContent.includes('↑ mine'));

    await settle();
    assert.deepEqual([chips(), room()], [undefined, null], 'one message of theirs: no chips, and no room for them');
    props.turns = mine(2);
    await settle();
    assert.equal(room().getAttribute('min-height'), '22px');
    assert.equal(log.firstElementChild.lastElementChild, room(), 'under everything the log has');
    assert.ok(!log.contains(chips()) && chips().closest('[tone="surface"]'), 'over the log, on a ground of its own');
    // A question waiting is over the room too, so no chip lies on its answers.
    props.asking = true;
    await settle();
    assert.equal(log.firstElementChild.lastElementChild, room());
    // An answer being written draws the log again and again: that measures nothing.
    read = 0;
    for (let i = 0; i < 10; i++) {
      props.grew += 1;
      props.turns = [...props.turns];
      await settle();
    }
    assert.equal(read, 0);
    // They change size, with larger type for example.
    tall = 44;
    observers.filter((o) => o.on.some((el) => el.getAttribute('tone') === 'surface')).forEach((o) => o.fn());
    await settle();
    assert.equal(room().getAttribute('min-height'), '44px');
    app.unmount();
    assert.ok(observers.every((o) => !o.on.length), 'nothing is watched once it is gone');
  } finally {
    Object.defineProperty(proto, 'offsetHeight', height);
    delete globalThis.ResizeObserver;
  }
});

test('QH2: once an open card is in view, what changes inside it moves nothing; what the history draws is followed', async() => {
  const { props, log, size, heights, changed, app } = await mountObserved();

  heights.card = 200;
  heights.stack = 1200;
  size.scrollHeight = 1200;
  props.asking = true;
  await settle();
  assert.equal(log.scrollTop, 1200, 'arrived at the bottom, and fits: whole at the end');
  await changed();
  // The next of several questions, one of a picker's rows, a countdown: the card 60 taller, and the log by as much.
  heights.card = 260;
  heights.stack = 1260;
  size.scrollHeight = 1260;
  await changed();
  assert.equal(log.scrollTop, 1200, 'a change inside the card does not move the view');
  // A turn drawn above it, the working row growing: followed to the bottom as today.
  heights.stack = 1400;
  size.scrollHeight = 1400;
  await changed();
  assert.equal(log.scrollTop, 1400, 'the history\'s growth is followed');
  // Answered: no card, and the history is followed again.
  props.asking = false;
  heights.stack = 1500;
  size.scrollHeight = 1500;
  await changed();
  assert.equal(log.scrollTop, 1500);
  app.unmount();
});

test('QH2: the rules on their own: where a card is shown, and which growth is followed', () => {
  const log = (scrollTop, clientHeight) => ({ scrollTop, clientHeight, getBoundingClientRect: () => ({ top: 50 }) });
  const card = (offsetHeight, top) => ({ offsetHeight, getBoundingClientRect: () => ({ top }) });

  assert.equal(pin.askTop(log(100, 600), card(600, 400)), null, 'a card as tall as the view fits it: the end of the log');
  assert.equal(pin.askTop(log(100, 600), card(601, 400)), 100 + 350 - pin.ASK_TOP_GAP, 'one pixel taller: from its top');
  assert.equal(pin.askTop(log(0, 600), card(900, 52)), 0, 'never above the log\'s start');
  assert.equal(pin.askTop(null, card(900, 0)), null);
  assert.equal(pin.askTop(log(0, 600), null), null);
  assert.equal(pin.ASK_TOP_GAP, 8, 'a landing\'s room above (design/attention.ts)');

  const seen = {};
  const a = {};
  const b = {};

  assert.equal(pin.followsGrowth(seen, 1000, null, 0), true, 'no card: the history is followed');
  assert.equal(pin.followsGrowth(seen, 1200, a, 200), false, 'a card arriving: its arrival placed it');
  assert.equal(pin.followsGrowth(seen, 1260, a, 260), false, 'the card grew, and the log by as much');
  assert.equal(pin.followsGrowth(seen, 1200, a, 200), false, 'and shrank');
  assert.equal(pin.followsGrowth(seen, 1400, a, 200), true, 'the history grew under an unchanged card');
  assert.equal(pin.followsGrowth(seen, 1500, a, 240), true, 'both grew: the history\'s share is followed');
  assert.equal(pin.followsGrowth(seen, 1500, a, 240), true, 'the log\'s own box changed (nothing in it did)');
  assert.equal(pin.followsGrowth(seen, 1600, b, 300), false, 'a different card arriving');
  assert.equal(pin.followsGrowth(seen, 1300, null, 0), true, 'answered');
  assert.deepEqual(seen, { stack: 1300, card: null, height: 0 });
});

/* ── The answer row a tall card holds (the coordinator's ruling 4) ─────────────────────────────────────────────── */

const ChatQuestion = setupComponent('components/chat/ChatQuestion.vue', (from) => {
  if (from === 'vue') {
    return Vue;
  }
  if (from === '../../ui') {
    return new Proxy({}, { get: (_, name) => primitive(String(name)) });
  }
  if (from === '../../now') {
    return { useNow: () => Vue.ref(0) };
  }
  if (from === '../../connect') {
    return { askState: { open: false }, askedByItself: new Set() };
  }
  if (from === '../../agent-signin.mjs') {
    return { signinCli, signinCopy };
  }
  if (from === '../../agent-signin') {
    return { askAgentSignin: async() => {}, signinAsk: { open: false } };
  }
  if (from === '../../chat') {
    return { renderMarkdown: (t) => `<p>${ t }</p>` };
  }
  if (from === '../../chat-dialog.mjs') {
    return { removalExtract, removalNotice };
  }
  throw new Error(`ChatQuestion imports ${ from }`);
});

/** A card drawn for `dialog`: what is in its held row, and what is drawn outside it, by test id or primitive. */
function heldRow(dialog, waitsOn = '') {
  const host = document.createElement('div');
  const app = createApp({ render: () => h(ChatQuestion, { dialog, agent: 'Claude', waitsOn }) });

  app.mount(host);
  const bar = host.querySelector('[data-testid="chat-dialog-answers"]');
  const ids = (root, not) => [...root.querySelectorAll('[data-testid]')].filter((n) => !not || !not.contains(n)).map((n) => n.dataset.testid);
  const out = { bar: bar ? { ui: bar.dataset.ui, ids: ids(bar), text: bar.textContent.replace(/\s+/g, ' ').trim() } : null, outside: ids(host, bar), text: host.textContent, open: host.querySelectorAll('[data-testid="chat-dialog-option"]:not([disabled="true"])').length };

  app.unmount();

  return out;
}

const OPTION = (key, label, extra = {}) => ({ key, label, ...extra });

test('a permission\'s answers and its No box are held in one bottom bar; the command is not', () => {
  const held = heldRow({
    type: 'permission', kind: 'options', prompt: 'Do you want to proceed?', detail: { command: 'yarn test' }, options: [OPTION('allow', 'Yes'), OPTION('deny', 'No', { input: true, action: 'deny' })],
  });

  assert.equal(held.bar.ui, 'StickyBar');
  assert.deepEqual(held.bar.ids, ['chat-dialog-option', 'chat-dialog-field']);
  assert.ok(!held.outside.includes('chat-dialog-option') && !held.outside.includes('chat-dialog-field'), 'no answer outside it');
});

test('the press that lets the agent go on is the filled one, never the refusal; an answer of one\'s own is sent with Answer', () => {
  const filled = (dialog) => {
    const host = document.createElement('div');
    const app = createApp({ render: () => h(ChatQuestion, { dialog: { kind: 'options', prompt: 'Go?', ...dialog }, agent: 'Claude' }) });

    app.mount(host);
    const said = [...host.querySelectorAll('[data-testid="chat-dialog-answers"] button, [data-testid="chat-dialog-answers"] [data-testid]')]
      .map((n) => `${ n.lastElementChild ? n.lastElementChild.textContent.trim() : n.textContent.trim() }${ n.getAttribute('solid') === 'true' ? ' (filled)' : '' }`);

    app.unmount();

    return said;
  };
  const deny = (label) => OPTION('deny', label, { input: true, action: 'deny' });

  assert.deepEqual(filled({ type: 'permission', options: [OPTION('allow', 'Allow'), OPTION('always', 'Always allow'), deny('Deny')] }), ['Allow (filled)', 'Always allow', 'Deny']);
  assert.deepEqual(filled({ type: 'plan', options: [OPTION('allow', 'Approve'), deny('No, keep planning')] }), ['Approve (filled)', 'No, keep planning']);
  assert.deepEqual(filled({ type: 'permission', options: [OPTION('n', 'Deny'), OPTION('y', 'Allow')] }), ['Deny', 'Allow'], 'a refusal first is not filled');
  assert.deepEqual(filled({ type: 'question', options: [OPTION('1', 'One', { description: 'a' }), OPTION('other', 'Other', { input: true, action: 'other' })] }), ['Answer (filled)']);
});

test('a question\'s rows are what is asked, so they are not held; its Next and its own-answer box are', () => {
  const held = heldRow({
    type: 'question', kind: 'options', prompt: 'Which?', next: 'Submit', press: 'toggle',
    options: [OPTION('1', 'One', { description: 'the first' }), OPTION('2', 'Two'), OPTION('3', 'Type something', { input: true, action: 'other' })],
  });

  assert.deepEqual(held.bar.ids, ['chat-dialog-field', 'chat-dialog-next'], 'its own answer, then what moves it on (10027)');
  assert.deepEqual(held.outside.filter((id) => id === 'chat-dialog-option'), ['chat-dialog-option', 'chat-dialog-option'], 'the rows, above');
  // A single pick with nothing but its rows: no empty bar.
  assert.equal(heldRow({ type: 'question', kind: 'options', prompt: 'Which?', options: [OPTION('1', 'One'), OPTION('2', 'Two')] }).bar, null);
});

test('somebody else\'s question is shown to who only reads it, with whom it waits on and nothing to press', () => {
  const ask = {
    type: 'question', kind: 'options', prompt: 'Which?', next: 'Submit', press: 'toggle', reply: 'other',
    options: [OPTION('1', 'One'), OPTION('2', 'Two'), OPTION('3', 'Type something', { input: true, action: 'other' })],
  };
  const [mine, theirs] = [heldRow(ask), heldRow(ask, 'Fake')];

  assert.deepEqual([mine.open, theirs.open, theirs.bar], [2, 0, null]);
  assert.match(theirs.text, /Which\?.*One.*Two.*Waiting for Fake to answer\./s);
  assert.doesNotMatch(theirs.text, /type below/);
});

test('a picker\'s Escape, the terminal\'s word, and a preview\'s place', () => {
  assert.equal(heldRow({ kind: 'picker', prompt: 'Pick', options: [] }).bar.text, 'Escape', 'a picker holds its Escape');
  const waiting = heldRow({ type: 'question', kind: 'options', prompt: 'Which?', options: [] });

  assert.equal(waiting.bar.text, 'The choices are in the terminal; they show here once they are on its screen.', 'where its answers will be');
  const preview = heldRow({ type: 'question', kind: 'options', prompt: 'Which?', options: [OPTION('1', 'One', { preview: 'a\nb' }), OPTION('2', 'Two', { preview: 'c' })] });

  assert.equal(preview.bar, null, 'previews are read above the answers, never held with them');
});

test('the held row is drawn on the card\'s own tone', () => {
  const root = ast('components/chat/ChatQuestion.vue');
  const [card] = byTag(root, 'Card').filter((c) => attr(c.node, 'data-testid') === 'chat-dialog');
  const [bar] = byTag(root, 'StickyBar');

  assert.deepEqual([bound(card.node, 'tone'), attr(bar.node, 'edge'), bound(bar.node, 'tone'), vIf(bar.node)], ['tone', 'bottom', 'tone', 'answering']);
  const script = read('components/chat/ChatQuestion.vue');

  assert.match(script, /const tone = computed\(\(\) => \(props\.dialog\.type === 'permission' && props\.dialog\.warning \? 'warning' : 'accent'\)\);/);
  const sticky = read('ui/layout/StickyBar.vue');

  assert.match(sticky, /'sticky-bar--accent': tone === 'accent', 'sticky-bar--warning': tone === 'warning'/);
  assert.match(sticky, /\.sticky-bar--accent \{\n\s+background: color-mix\(in srgb, var\(--dev-accent\) 6%, var\(--dev-ground, var\(--body-bg\)\)\);/, 'the accent Card\'s 6%, opaque');
  assert.match(sticky, /\.sticky-bar--warning \{\n\s+background: var\(--warning-banner-bg\);/, 'the warning Card\'s own');
  assert.ok(sticky.indexOf('.sticky-bar--accent {') > sticky.indexOf('.sticky-bar--sticky {'), 'after the sticky ground, so it wins');
  assert.match(read('ui/layout/Card.vue'), /\.dev-card--accent {2}\{ border-color: var\(--dev-accent\); background: color-mix\(in srgb, var\(--dev-accent\) 6%, transparent\); \}/, 'the Card it matches');
  assert.match(read('ui/layout/Box.vue'), /&--tone-terminal {4}\{ background: var\(--terminal-bg, var\(--body-bg\)\); --dev-ground: var\(--terminal-bg, var\(--body-bg\)\); \}/, 'the drawer\'s ground under the card');
});

/* ── The records, drawn (the coordinator's ruling 2; chat-ask-record.test.mjs has their words) ──────────────── */

const ui = (from) => (from === '../../ui' ? new Proxy({}, { get: (_, name) => primitive(String(name)) }) : null);
const ChatAskRecord = setupComponent('components/chat/ChatAskRecord.vue', (from) => (from === 'vue' ? Vue : ui(from) || (from === '../../chat' ? { renderMarkdown: (t) => `<p>${ t }</p>` } : (() => {
  throw new Error(`ChatAskRecord imports ${ from }`);
})())));
const ChatToolRow = setupComponent('components/chat/ChatToolRow.vue', (from) => (from === 'vue' ? Vue : from === './ToolTime.vue' ? { default: { render: () => null } } : ui(from) || (() => {
  throw new Error(`ChatToolRow imports ${ from }`);
})()));

/** What a component draws, as its primitives in order with their own text: `UiText:Allowed`. */
function drawn(component, props) {
  const host = document.createElement('div');
  const app = createApp({ render: () => h(component, props) });

  app.mount(host);
  const out = [...host.querySelectorAll('[data-ui]')]
    .filter((n) => ['UiText', 'UiIcon', 'UiDisclosure', 'UiRichText', 'UiCode', 'UiWorking'].includes(n.dataset.ui))
    .map((n) => (n.dataset.ui === 'UiText' ? `UiText:${ n.textContent.trim() }` : n.dataset.ui));

  app.unmount();

  return out;
}

test('a record draws its words in the design\'s order; a plan\'s and a subagent\'s say theirs under the row that opens', () => {
  assert.deepEqual(drawn(ChatAskRecord, {
    record: {
      kind: 'question', key: 'k', pairs: [{ asked: 'Claude asked: One?', said: 'You answered: Yes', quiet: false }, { asked: 'Claude asked: Two?', said: 'Not answered.', quiet: true }],
    },
  }), ['UiText:Claude asked: One?', 'UiText:You answered: Yes', 'UiText:Claude asked: Two?', 'UiText:Not answered.']);
  assert.deepEqual(drawn(ChatAskRecord, {
    record: {
      kind: 'plan', key: 'k', title: 'Plan not approved', tone: 'muted', label: '', lines: ['You said: split it'], plan: '# Plan',
    },
  }), ['UiDisclosure', 'UiText:Plan not approved', 'UiRichText', 'UiText:You said: split it']);
  assert.deepEqual(drawn(ChatAskRecord, {
    record: {
      kind: 'permission', key: 'k', title: 'Allowed: Run the tests', tone: 'done', label: 'Yes, for this session', lines: ['Asked by a subagent: reviewer'], command: 'yarn test',
    },
  }), ['UiDisclosure', 'UiText:Allowed: Run the tests', 'UiText:Yes, for this session', 'UiCode', 'UiText:Asked by a subagent: reviewer']);
  const root = ast('components/chat/ChatAskRecord.vue');
  const texts = byTag(root, 'UiText').map((t) => [bound(t.node, 'tone') || attr(t.node, 'tone'), bound(t.node, 'weight') || attr(t.node, 'weight')]);

  assert.deepEqual(texts, [
    ['muted', undefined],
    ['pair.quiet ? \'muted\' : \'default\'', 'pair.quiet ? \'normal\' : \'semibold\''],
    ['record.tone || \'default\'', undefined],
    ['muted', undefined],
    ['/^You said:/.test(line) ? \'default\' : \'muted\'', undefined],
  ], 'muted then semibold (the design\'s table); the title in its own tone, soft green for done');
  const [box] = byTag(root, 'Box');

  assert.deepEqual([vIf(box.node), (box.node.props || []).some((p) => p.name === 'bordered')], ['record.kind === \'question\'', true]);
});

test('a permission\'s row ends with what was chosen, its lasting choice and words under it', () => {
  const call = (decided, extra = {}) => ({
    call: {
      id: 'b', name: 'Bash', label: 'Bash', summaryHtml: 'git push', input: {}, result: 'ok', ...(decided ? { decided } : {}), ...extra,
    },
  });

  const body = ['UiText:IN', 'UiCode', 'UiText:OUT', 'UiCode'];

  assert.deepEqual(drawn(ChatToolRow, call({
    word: 'Allowed', tone: 'done', check: true, label: 'Yes, and don\'t ask again for git commands', lines: [],
  })), ['UiDisclosure', 'UiText:Bash', 'UiRichText', 'UiIcon', 'UiText:Allowed', ...body, 'UiText:Yes, and don\'t ask again for git commands'], 'the check before the word');
  assert.deepEqual(drawn(ChatToolRow, call({
    word: 'Denied', tone: 'muted', check: false, label: '', lines: ['You said: use the fork'],
  })), ['UiDisclosure', 'UiText:Bash', 'UiRichText', 'UiText:Denied', ...body, 'UiText:You said: use the fork']);
  assert.deepEqual(drawn(ChatToolRow, call({
    word: '', tone: 'muted', check: false, label: '', lines: ['Not answered. Claude stopped asking.'],
  })), ['UiDisclosure', 'UiText:Bash', 'UiRichText', ...body, 'UiText:Not answered. Claude stopped asking.'], 'no word: only the line');
  assert.deepEqual(drawn(ChatToolRow, call(null)), ['UiDisclosure', 'UiText:Bash', 'UiRichText', ...body], 'never asked here: as it was');
  assert.deepEqual(drawn(ChatToolRow, call({
    word: 'Allowed', tone: 'done', check: true, label: '', lines: [],
  }, { result: undefined })), ['UiDisclosure', 'UiText:Bash', 'UiRichText', 'UiIcon', 'UiText:Allowed', 'UiText:IN', 'UiCode'], 'allowed and running: the word, not the dots');
  assert.deepEqual(drawn(ChatToolRow, call(null, { result: undefined })), ['UiDisclosure', 'UiText:Bash', 'UiRichText', 'UiWorking', 'UiText:IN', 'UiCode'], 'running: the moving mark');
  const row = read('components/chat/ChatToolRow.vue');

  assert.match(row, /<UiIcon\n\s+v-if="call\.decided\.check"\n\s+name="icon-checkmark"\n\s+size="xs"\n\s+:tone="call\.decided\.tone"/);
  assert.match(row, /v-for="line in \(call\.decided \? call\.decided\.lines : \[\]\)"\n\s+:key="line"\n\s+size="sm"\n\s+:tone="\/\^You said:\/\.test\(line\) \? 'default' : 'muted'"/);
  assert.match(row, /v-if="call\.decided && call\.decided\.label"\n\s+size="xs"\n\s+tone="muted"/, 'the lasting choice, muted xs');
});

test('a plan\'s and a subagent\'s words are under the row that opens, in view while it is closed', () => {
  const host = document.createElement('div');
  const app = createApp({
    render: () => h(ChatAskRecord, {
      record: {
        kind: 'permission', key: 'k', title: 'Denied: Run the tests', tone: 'muted', label: '', lines: ['Asked by a subagent: reviewer', 'You said: not now'], command: 'yarn test',
      },
    }),
  });

  app.mount(host);
  const opens = host.querySelector('[data-ui="UiDisclosure"]');

  assert.ok(!opens.textContent.includes('Asked by a subagent') && !opens.textContent.includes('You said'), 'not in what opens');
  assert.ok(host.textContent.includes('Asked by a subagent: reviewer') && host.textContent.includes('You said: not now'));
  app.unmount();
});

test('QH2: in ChatTurns a tall card is brought in from its top, on arrival and by the jump', async() => {
  const proto = window.HTMLElement.prototype;
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const rect = proto.getBoundingClientRect;
  // The card's box: 500 tall over a 300 log, its top 400 below the log's.
  const isAsk = (el) => el.dataset?.ui === 'Box' && !!el.querySelector?.(':scope > [data-testid="card"]');

  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get() { return isAsk(this) ? 500 : 0; } });
  proto.getBoundingClientRect = function() {
    return { top: isAsk(this) ? 400 : 0, bottom: 0, height: 0 };
  };
  try {
    const atEnd = await mountTurns();

    atEnd.size.scrollHeight = 1500;
    atEnd.props.asking = true;
    await settle();
    assert.equal(atEnd.log.scrollTop, 700 + 400 - 8, 'arrived at the bottom: its first line at the top');
    assert.ok(atEnd.host.querySelector('[data-testid="chat-turns-newest"]'), 'off the bottom, so the jump is there');
    atEnd.app.unmount();

    const back = await mountTurns();

    back.log.scrollTop = 100;
    back.log.dispatchEvent(new window.Event('scroll'));
    back.size.scrollHeight = 1500;
    back.props.asking = true;
    await settle();
    assert.equal(back.log.scrollTop, 100, 'read back: nothing moves');
    back.host.querySelector('[data-testid="chat-turns-newest"]').click();
    await settle();
    assert.equal(back.log.scrollTop, 100 + 400 - 8, 'the jump: to the card\'s top, not the end of the log');
    back.app.unmount();
  } finally {
    Object.defineProperty(proto, 'offsetHeight', height);
    proto.getBoundingClientRect = rect;
  }
});

test('QH2: ChatTurns measures what the log holds, not its scroller, which never reads under its own height', async() => {
  const { props, log, size, heights, changed, app } = await mountObserved();

  // Short of the log's 300: its scrollHeight stays 300 whatever the card does.
  size.clientHeight = 300;
  size.scrollHeight = 300;
  heights.stack = 200;
  heights.card = 100;
  props.asking = true;
  await settle();
  await changed();
  log.scrollTop = 0;
  heights.stack = 260;
  heights.card = 160;
  await changed();
  assert.equal(log.scrollTop, 0, 'the card grew, the log did not follow');
  app.unmount();
});
