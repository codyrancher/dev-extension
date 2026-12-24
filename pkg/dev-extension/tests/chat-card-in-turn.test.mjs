// The open card in its own turn, and the focus after an answer (the designer's review of 10024, items 4 and 6).
//
// A question's or a plan's call is hidden while it asks, so its turn had nothing left to draw: an empty "CLAUDE just
// now" bubble sat over the card, and the record jumped into that bubble once the card was answered. The card is now
// drawn in that turn, where its record goes. The turns are the conversation's own derivation, sliced from
// chat-conversation.ts and run over a transcript. ChatPane's template is read as Vue's parser reads it.
//
// After an answer from inside the card, the card is replaced (the next question) or goes, and the focused button with
// it. The focus goes to the next card's first answer, else to the message box. ChatPane's watcher and focus method run
// on a stand-in `this` over a DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse } from '@vue/compiler-sfc';

import { read, chatSource, PKG } from './chat-p1-page-rig.mjs';

/* ── The turn the card is drawn in ────────────────────────────────────────────────────────────────────────────── */

/** The turn derivation, sliced from the conversation: each turn as drawn for `shown` with `dialog` up. */
async function turnsOf(shown, dialog) {
  const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const at = chatSource.indexOf('  /** The calls drawn in this transcript');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-card-in-turn-'));
  const file = path.join(dir, 'turns.ts');

  fs.writeFileSync(file, [
    `import { canonicalTool, turnBlocks } from ${ url('chat-format.mjs') };`,
    `import { ASKING_TOOLS, askRecord, looseRecord, permissionMark, planKey } from ${ url('chat-ask-record.mjs') };`,
    `import { callEnded } from ${ url('chat-interrupted.mjs') };`,
    'type ChatMessage = any; type ChatToolCall = any; type ConversationTurn = any; type AskRecord = any;',
    'const ref = (value: any) => ({ value });',
    'const computed = (fn: any) => ({ get value() { return fn(); } });',
    `const shown = ref(${ JSON.stringify(shown) });`,
    'const asks = ref({});',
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

const turn = (key, role, tools = [], text = '') => ({
  key, role, text, tools, thinking: '', images: [], at: '2026-12-20T10:00:00Z',
});
const askCall = (id, result) => ({ id, name: 'AskUserQuestion', input: { questions: [{ question: 'Which color?', options: [{ label: 'red' }] }] }, ...(result === undefined ? {} : { result }) });
const planCall = (id) => ({ id, name: 'ExitPlanMode', input: { plan: 'Write hello' } });
const QUESTION = { type: 'question', kind: 'question', press: 'adapter', requestId: 'cr-1', callId: 'toolu_q', options: [] };
const asking = (turns) => turns.filter((t) => t.asking).map((t) => t.key);

test('the card is drawn in the turn whose question it is, and that turn draws no row for the call', async() => {
  const shown = [turn('u1', 'user', [], 'Ask me'), turn('a1', 'assistant', [askCall('toolu_q')])];
  const turns = await turnsOf(shown, QUESTION);

  assert.deepEqual(asking(turns), ['a1']);
  assert.deepEqual(turns[1].toolRows, [], 'the call is the card, not a row');
});

test('a plan\'s card is in its ExitPlanMode turn; a permission\'s card stays after the history', async() => {
  const shown = [turn('a1', 'assistant', [planCall('toolu_p')]), turn('a2', 'assistant', [{ id: 'toolu_b', name: 'Bash', input: { command: 'ls' } }])];

  assert.deepEqual(asking(await turnsOf(shown.slice(0, 1), { ...QUESTION, type: 'plan', callId: 'toolu_p' })), ['a1']);
  assert.deepEqual(asking(await turnsOf(shown, { ...QUESTION, type: 'permission', callId: 'toolu_b' })), []);
  assert.deepEqual(asking(await turnsOf(shown.slice(0, 1), { ...QUESTION, type: 'question', callId: 'toolu_p' })), [], 'a question is not a plan\'s call');
});

test('with no call id (the terminal\'s card), the newest of claude\'s turns holds it, never an older turn\'s', async() => {
  const old = turn('a1', 'assistant', [askCall('toolu_old')]);
  const newest = turn('a2', 'assistant', [askCall('toolu_new')]);
  const terminal = { ...QUESTION, callId: undefined, requestId: undefined, press: 'move', fromPane: true };

  assert.deepEqual(asking(await turnsOf([old, turn('u1', 'user', [], 'hi'), newest], terminal)), ['a2']);
  assert.deepEqual(asking(await turnsOf([old, turn('a2', 'assistant', [], 'Done.')], terminal)), [], 'an older turn\'s unanswered call is not this card');
  // A message typed while it asks comes after the turn, and does not move the card out of it.
  assert.deepEqual(asking(await turnsOf([newest, { ...turn('p1', 'user', [], 'later'), queued: true }], terminal)), ['a2']);
});

test('a socket\'s card whose call the newest turn does not have yet is drawn after the history', async() => {
  const shown = [turn('a1', 'assistant', [askCall('toolu_q')])];

  assert.deepEqual(asking(await turnsOf(shown, { ...QUESTION, callId: 'toolu_later' })), []);
  assert.deepEqual(asking(await turnsOf(shown, QUESTION)), ['a1']);
});

test('a turn with words keeps the card after the history: its words are drawn under its tool rows', async() => {
  const worded = turn('a1', 'assistant', [askCall('toolu_q')], 'I need one thing from you.');

  assert.deepEqual(asking(await turnsOf([worded], QUESTION)), []);
});

test('no card, or a card answered (the call has its result), puts nothing in a turn', async() => {
  assert.deepEqual(asking(await turnsOf([turn('a1', 'assistant', [askCall('toolu_q')])], null)), []);
  assert.deepEqual(asking(await turnsOf([turn('a1', 'assistant', [askCall('toolu_q', 'User answered: red')])], QUESTION)), []);
});

/* ── ChatPane's template ──────────────────────────────────────────────────────────────────────────────────────── */

const ELEMENT = 1;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;
const root = parse(read('components/ChatPane.vue'), { filename: 'ChatPane.vue' }).descriptor.template.ast;
const kids = (node) => (node.children || []).filter((c) => c.type === ELEMENT);
const attr = (node, name) => (node.props || []).find((p) => p.type === ATTRIBUTE && p.name === name)?.value?.content;
const dir = (node, name) => (node.props || []).find((p) => p.type === DIRECTIVE && p.name === name)?.exp?.content;

function all(node, keep, under = []) {
  const found = keep(node) ? [{ node, under }] : [];

  return found.concat(...kids(node).map((c) => all(c, keep, [...under, node])));
}

test('in the turn, the card is drawn right after the turn\'s records, where its record goes, and only while it asks', () => {
  const [loop] = all(root, (n) => n.tag === 'template' && dir(n, 'for') === 'm in rendered');
  const boxes = all(loop.node, (n) => attr(n, 'data-testid') === 'chat-dialog-box');

  assert.equal(boxes.length, 1, 'one card in a turn');
  const [{ node: box, under }] = boxes;
  const siblings = kids(under.at(-1));
  const records = siblings.findIndex((n) => n.tag === 'ChatAskRecord');

  assert.equal(dir(box, 'if'), 'm.asking && pane.dialog');
  assert.equal(siblings.indexOf(box), records + 1, 'right after the records');
  assert.equal(kids(box)[0].tag, 'ChatQuestion');
  for (const name of ['dialog', 'agent']) {
    assert.ok((kids(box)[0].props || []).some((p) => p.arg?.content === name), `it is handed its ${ name }`);
  }
});

/** A ChatPane option from its source, from `section` on: `head` is its first line, as the file writes it. */
function option(section, head) {
  const pane = read('components/ChatPane.vue');
  const from = pane.indexOf(section);
  const at = pane.indexOf(`    ${ head }`, from);

  assert.ok(from >= 0 && at >= 0, `ChatPane has ${ head } in ${ section }`);

  // eslint-disable-next-line no-new-func
  return new Function(`return function ${ pane.slice(at + 4, pane.indexOf('\n    },', at) + 6) }`)();
}

test('the card after the history is drawn only when no turn holds it', () => {
  const cardInTurn = option('  computed: {', 'cardInTurn() {');
  const dialog = { type: 'question' };

  assert.equal(cardInTurn.call({ pane: { dialog }, rendered: [{ key: 'a1' }, { key: 'a2', asking: true }] }), true);
  assert.equal(cardInTurn.call({ pane: { dialog }, rendered: [{ key: 'a1' }] }), false);
  assert.equal(cardInTurn.call({ pane: { dialog: null }, rendered: [{ key: 'a1', asking: true }] }), false, 'no card, so the turn draws none');
});

/* ── The focus after an answer ────────────────────────────────────────────────────────────────────────────────── */

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const { document } = dom.window;

/** ChatPane's `this` over a log in the DOM with `card` (HTML) open in it, and its message box. */
function drawer(card, { coarse = false } = {}) {
  document.body.innerHTML = `<div data-log>${ card ? `<div data-testid="chat-dialog-box">${ card }</div>` : '' }</div><textarea data-box></textarea>`;
  const self = {
    coarse,
    cardFocus: false,
    askEl:     () => document.querySelector('[data-testid="chat-dialog-box"]'),
    boxEl:     () => document.querySelector('[data-box]'),
    $nextTick: (fn) => fn(),
  };

  return self;
}

const noteCardFocus = option('  methods: {', 'noteCardFocus(event) {');
const afterAnswer = option('  watch: {', 'cardShape() {');
const ROWS = '<section data-testid="chat-dialog"><button data-testid="chat-dialog-option">Red</button><button data-testid="chat-dialog-option">Blue</button></section>';

test('answered from inside the card, the focus goes to the next card\'s first answer', () => {
  const self = drawer(ROWS);
  const [, blue] = document.querySelectorAll('[data-testid="chat-dialog-option"]');

  blue.focus();
  noteCardFocus.call(self, { target: blue });
  assert.equal(self.cardFocus, true);
  // The next question replaces it: its rows are new, and the pressed one is gone with the old card.
  self.askEl().innerHTML = '<section data-testid="chat-dialog"><button data-testid="chat-dialog-option">Small</button></section>';
  assert.equal(document.activeElement, document.body, 'lost, as on 10024');
  afterAnswer.call(self);
  assert.equal(document.activeElement.textContent, 'Small');
});

test('the next card\'s face takes the focus when it names one: a review\'s Submit answers, after its Back', () => {
  const self = drawer(ROWS);

  self.cardFocus = true;
  self.askEl().innerHTML = '<section data-testid="chat-dialog"><button data-testid="chat-dialog-option">Back</button><button data-testid="chat-dialog-option" data-card-face>Submit answers</button></section>';
  afterAnswer.call(self);
  assert.equal(document.activeElement.textContent, 'Submit answers');
});

test('a next card with only a box to type in takes the focus into the box', () => {
  const self = drawer(ROWS);

  self.cardFocus = true;
  self.askEl().innerHTML = '<section data-testid="chat-dialog"><div data-field="deny"><input aria-label="Deny"></div></section>';
  afterAnswer.call(self);
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Deny');
});

test('the card gone, the focus goes to the message box; on a touch screen it is left, as the box is a keyboard there', () => {
  const desk = drawer(ROWS);

  desk.cardFocus = true;
  desk.askEl().remove();
  afterAnswer.call(desk);
  assert.equal(document.activeElement, desk.boxEl());
  const phone = drawer(ROWS, { coarse: true });

  phone.cardFocus = true;
  phone.askEl().remove();
  afterAnswer.call(phone);
  assert.equal(document.activeElement, document.body);
});

test('focus that was elsewhere is not moved when the card changes', () => {
  const self = drawer(ROWS);
  const box = self.boxEl();

  box.focus();
  noteCardFocus.call(self, { target: box });
  assert.equal(self.cardFocus, false);
  self.askEl().remove();
  afterAnswer.call(self);
  assert.equal(document.activeElement, box);
  document.body.focus();
  // Typing in the box while a new card arrives: the card does not take the cursor.
  const other = drawer(ROWS);

  other.boxEl().focus();
  noteCardFocus.call(other, { target: other.boxEl() });
  other.askEl().innerHTML = '<section data-testid="chat-dialog"><button data-testid="chat-dialog-option">Next</button></section>';
  afterAnswer.call(other);
  assert.equal(document.activeElement, other.boxEl());
});

test('ChatPane listens for the focus from mount to unmount, and the card\'s shape is what an answer changes', () => {
  const pane = read('components/ChatPane.vue');
  const mounted = pane.slice(pane.indexOf('  mounted() {'), pane.indexOf('\n  },', pane.indexOf('  mounted() {')));
  const unmount = pane.slice(pane.indexOf('  beforeUnmount() {'), pane.indexOf('\n  },', pane.indexOf('  beforeUnmount() {')));

  assert.match(mounted, /document\.addEventListener\('focusin', this\.noteCardFocus, true\)/);
  assert.match(unmount, /document\.removeEventListener\('focusin', this\.noteCardFocus, true\)/);
  const shape = option('  computed: {', 'cardShape() {');
  const of = (dialog) => shape.call({ pane: { dialog } });
  const base = { requestId: 'cr-1', kind: 'question', prompt: 'Which color?', step: { at: 1, of: 2 } };

  assert.notEqual(of(base), of({ ...base, step: { at: 2, of: 2 } }), 'the next step');
  assert.notEqual(of(base), of({ ...base, kind: 'review' }), 'the review');
  assert.notEqual(of(base), of({ ...base, requestId: 'cr-2' }), 'the next card');
  assert.notEqual(of(base), of(null), 'gone');
  assert.equal(of(base), of({ ...base }), 'the same card drawn again moves nothing');
});
