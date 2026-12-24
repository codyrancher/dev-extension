// The run log's card in its own turn (InlineChat's ChatTurns), as the drawer's is (chat-card-in-turn.test.mjs): the
// turn whose question or plan the card is (the conversation's `asking`) draws it right after its records, through
// ChatTurn's `ask` slot, so that turn is not an empty bubble over the card and the record lands where the card was.
// The pin's ref is the box in the turn then: the jump to the question brings that box into view.
//
// ChatTurns is compiled from its .vue file and mounted in a DOM, with ui/ stand-ins that draw their slots and a ChatTurn
// stand-in that draws its turn and its `ask` slot. ChatTurn's own template is read as Vue's parser reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';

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

/** A ui/ stand-in: its slots in order, its DOM attributes and listeners kept. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z]|title$)/.test(key)) {
          attrs[key] = value;
        }
      }

      return h(name === 'UiChip' ? 'button' : 'div', attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

/** `<script setup lang="ts">` ChatTurns as the build compiles it, its imports handed in. */
function chatTurns() {
  const file = 'components/chat/ChatTurns.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'run-log-card', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => (what.startsWith('{')
    ? `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`
    : `const ${ what } = __dep(${ JSON.stringify(from) }).default;`)).replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = {
    vue:                     Vue,
    '../../ui':              new Proxy({}, { get: (_, name) => primitive(String(name)) }),
    // A turn, and its `ask` slot where ChatTurn draws it: after what the turn holds.
    './ChatTurn.vue':        { default: { props: ['turn'], render() { return h('div', { 'data-turn': this.turn.key }, [h('p', { 'data-records': '' }), this.$slots.ask?.()]); } } },
    './SubagentStrip.vue':   { default: { render: () => h('div', { 'data-testid': 'strip' }) } },
    '../../chat':            { thumbHtml: () => '' },
    '../../design/narrow':   { isNarrow: () => false },
    '../../chat-ask-pin.mjs': pin,
  };

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`ChatTurns imports ${ from }`);
    }

    return deps[from];
  });
}

const ChatTurns = chatTurns();

/** ChatTurns over `turns`, with a stand-in card for its ask slot, its log 300 high over 1000 and read back to 100. */
async function mount(turns, asking = true) {
  const props = reactive({
    turns, working: true, asking, grew: 0, restarted: 0,
  });
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = createApp({ render: () => h(ChatTurns, props, { ask: () => h('section', { 'data-testid': 'card' }) }) });

  app.mount(host);
  await nextTick();
  const log = host.querySelector('[data-ui="Box"] [data-ui="Box"]');
  let top = 700;

  Object.defineProperty(log, 'scrollTop', { get: () => top, set: (v) => { top = v; }, configurable: true });
  Object.defineProperty(log, 'scrollHeight', { get: () => 1000, configurable: true });
  Object.defineProperty(log, 'clientHeight', { get: () => 300, configurable: true });
  log.dispatchEvent(new window.Event('scroll'));
  // Read back: scrolled up from the end.
  top = 100;
  log.dispatchEvent(new window.Event('scroll'));
  await settle();

  return {
    props, host, log, app, cards: () => [...host.querySelectorAll('[data-testid="card"]')],
  };
}

const settle = async() => {
  for (let i = 0; i < 4; i++) {
    await nextTick();
  }
};

const TURNS = [{ key: 't1', role: 'user' }, { key: 't2', role: 'assistant', asking: true }];

test('the card is in the turn whose question it is, after that turn\'s records, and not again after the list', async() => {
  const { host, cards, app } = await mount(TURNS);
  const [card] = cards();

  assert.equal(cards().length, 1);
  const turn = host.querySelector('[data-turn="t2"]');

  assert.ok(turn.contains(card), 'in its turn');
  assert.ok(turn.querySelector('[data-records]').compareDocumentPosition(card) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'after its records');
  assert.equal(host.querySelector('[data-turn="t1"]').children.length, 1, 'the other turn draws no card');
  app.unmount();
});

test('with no turn asking, the card is after the list as before; with no question, it is nowhere', async() => {
  const after = await mount([{ key: 't1', role: 'user' }, { key: 't2', role: 'assistant' }]);
  const [card] = after.cards();
  const stack = after.log.firstElementChild;

  assert.equal(after.cards().length, 1);
  assert.equal(stack.lastElementChild, card.parentElement, 'the last of the log');
  assert.equal(after.host.querySelector('[data-turn="t2"]').contains(card), false);
  after.app.unmount();
  const none = await mount(TURNS, false);

  assert.deepEqual(none.cards(), [], 'a turn marked asking draws no card when nothing is asked');
  none.app.unmount();
});

test('the card moves between its places as the turn starts or stops holding it', async() => {
  const { props, host, cards, app } = await mount([{ key: 't1', role: 'user' }, { key: 't2', role: 'assistant' }]);

  props.turns = TURNS;
  await settle();
  assert.equal(cards().length, 1);
  assert.ok(host.querySelector('[data-turn="t2"]').contains(cards()[0]));
  props.turns = [{ key: 't1', role: 'user' }, { key: 't2', role: 'assistant' }];
  await settle();
  assert.equal(cards().length, 1);
  assert.equal(host.querySelector('[data-turn="t2"]').contains(cards()[0]), false);
  app.unmount();
});

test('the pin\'s ref is the box in the turn: the jump to the question brings that box into view', async() => {
  const { host, log, cards, app } = await mount(TURNS);
  const box = cards()[0].parentElement;

  // A card taller than the log, whose top is 400 below the log's: askTop places it from its top.
  Object.defineProperty(box, 'offsetHeight', { get: () => 500, configurable: true });
  box.getBoundingClientRect = () => ({ top: 400, bottom: 900, left: 0, right: 0, height: 500, width: 0 });
  log.getBoundingClientRect = () => ({ top: 0, bottom: 300, left: 0, right: 0, height: 300, width: 0 });
  const want = pin.askTop(log, box);

  assert.ok(want !== null && want !== 1000 - 300, 'a place of its own, not the end of the log');
  const jump = host.querySelector('[data-testid="chat-turns-newest"]');

  assert.equal(jump?.textContent.trim(), '↓ question waiting');
  jump.click();
  await settle();
  assert.equal(log.scrollTop, want);
  app.unmount();
});

/* ── ChatTurn's own template ──────────────────────────────────────────────────────────────────────────────────── */

test('ChatTurn draws its ask slot right after its records, where an answered question\'s record goes', () => {
  const ELEMENT = 1;
  const root = parse(read('components/chat/ChatTurn.vue'), { filename: 'ChatTurn.vue' }).descriptor.template.ast;
  const find = (node, keep, under = null) => (keep(node) ? [{ node, under }] : []).concat(...(node.children || []).filter((c) => c.type === ELEMENT).map((c) => find(c, keep, node)));
  // The last of them: the ones before it are drawn in the blocks of a turn that spoke between its steps.
  const record = find(root, (n) => n.tag === 'ChatAskRecord').at(-1);
  const slots = find(root, (n) => n.tag === 'slot' && (n.props || []).some((p) => p.name === 'name' && p.value?.content === 'ask'));

  assert.equal(slots.length, 1);
  const siblings = record.under.children.filter((c) => c.type === ELEMENT);

  assert.equal(slots[0].under, record.under, 'beside the records');
  assert.equal(siblings.indexOf(slots[0].node), siblings.indexOf(record.node) + 1, 'right after them');
});
