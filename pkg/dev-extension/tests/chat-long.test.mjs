// A long chat stays quick (2026-12-27): with 200 turns and 4,000 calls each letter typed took 89 ms of the page and each
// word a working agent streamed 400, since every turn was worked out and drawn again for each. A turn is now worked out
// and drawn when it changes, and agents-api cuts the oldest calls' long outputs as each turn ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileTemplate } from '@vue/compiler-sfc';

import {
  compile, flush, mount, PKG, read, Vue,
} from './sfc-mount-rig.mjs';
import { keptMessages } from '../chat-state.mjs';
import { ADAPTER_EVENT_TYPES, ProviderAdapter } from '../seed/agent/provider-adapter.mjs';

const { h, ref, shallowRef } = Vue;
const PANE = read('components/ChatPane.vue');
const call = (id, more = {}) => ({ id, name: 'Bash', input: { command: `echo ${ id }` }, result: 'ok', ...more });
const turn = (key, tools = [], more = {}) => ({
  key, role: 'assistant', text: `said ${ key }`, tools, thinking: '', images: [], at: '2026-12-27T10:00:00Z', ...more,
});

/** chat-conversation.ts's `turns` over Vue's own reactivity, and how often each call was worked out. */
async function conversation(messages) {
  const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const source = read('chat-conversation.ts');
  const at = source.indexOf('  /** The calls drawn in this transcript');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-long-'));
  const file = path.join(dir, 'turns.ts');
  const rig = {
    computed: Vue.computed, shown: shallowRef(messages), asks: ref({}), pane: ref({ dialog: null }), thumbs: ref({}), worked: [],
  };

  globalThis.chatLong = rig;
  fs.writeFileSync(file, [
    `import { canonicalTool as canonical, turnBlocks } from ${ url('chat-format.mjs') };`,
    `import { ASKING_TOOLS, askRecord, looseRecord, permissionMark, planKey } from ${ url('chat-ask-record.mjs') };`,
    `import { callEnded } from ${ url('chat-interrupted.mjs') };`,
    'type ChatMessage = any; type ChatToolCall = any; type ConversationTurn = any; type AskRecord = any;',
    'const { computed, shown, asks, pane, thumbs, worked } = (globalThis as any).chatLong;',
    'const canonicalTool = (t: any) => { worked.push(t.id); return canonical(t); };',
    'const renderPlain = (t: string) => t; const renderMarkdown = (t: string) => t; const linkPaths = (h: string) => h; const escapeText = (t: string) => String(t);',
    'const waitsOnWake = () => false; const agyReportNote = () => ({}); const agentWord = () => "Claude";',
    source.slice(at, source.indexOf('  /** Every command that could be typed here', at)),
    'export { turns };',
  ].join('\n'));
  try {
    rig.turns = (await import(pathToFileURL(file).href)).turns;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  rig.read = () => {
    rig.worked.length = 0;
    const turns = rig.turns.value;

    return { turns, worked: rig.worked.slice() };
  };

  return rig;
}

test('a turn is worked out again only when it changes, or when what is remembered about it does', async() => {
  const chat = await conversation([turn('a', [call('a1')]), turn('b', [call('b1')]), turn('c', [call('c1')])]);
  const first = chat.read();

  assert.deepEqual(first.worked, ['a1', 'b1', 'c1']);

  // A streamed word: applyAdapterEvent puts another object in the turn's place and leaves the rest.
  chat.shown.value = [...chat.shown.value.slice(0, 2), { ...chat.shown.value[2], text: 'said c, and more' }];
  const second = chat.read();

  assert.deepEqual(second.worked, ['c1']);
  assert.deepEqual(second.turns.map((t, i) => t === first.turns[i]), [true, true, false]);
  assert.equal(second.turns[2].text, 'said c, and more');

  // A permission answered is on its own call's turn alone.
  chat.asks.value.b1 = { asked: true, decision: 'allow', label: 'Allow', turnKey: 'b' };
  const third = chat.read();

  assert.equal(third.turns[1].toolRows[0].decided.word, 'Allowed');
  assert.deepEqual([third.turns[0] === second.turns[0], third.turns[2] === second.turns[2]], [true, true]);
  // So every answer is written under its call: a table replaced whole reaches every turn.
  assert.doesNotMatch(read('chat-conversation.ts'), /\basks\.value = /);
});

test('what a turn takes from its place follows the list: a call left open is over once a later turn speaks, a record moves on', async() => {
  const open = turn('a', [call('a1', { result: undefined })]);
  const chat = await conversation([open]);

  chat.asks.value.gone = { asked: true, decision: 'deny', command: 'git push', turnKey: 'not here' };
  const [alone] = chat.read().turns;

  assert.equal(alone.toolRows[0].ended, undefined, 'the last turn may still be running it');
  assert.equal(alone.records.length, 1, 'a record with no turn here is under the last one');

  chat.shown.value = [open, turn('b')];
  const [was, now] = chat.read().turns;

  assert.ok(was.toolRows[0].ended, 'the same message, now behind another');
  assert.deepEqual([was.records.length, now.records.length], [0, 1]);
});

test('messages read again are the objects they were while they say the same', () => {
  const before = [turn('a', [call('a1')]), turn('b', [call('b1')])];
  const again = structuredClone(before);

  again[1].tools[0].result = 'ok, and more';
  const now = keptMessages(before, [...again, turn('c')]);

  assert.deepEqual([now[0] === before[0], now[1] === again[1], now.length], [true, true, 3]);
  for (const other of [{ ...before[0], ended: 'stopped' }, { ...before[0], images: ['x'] }, { ...before[0], text: undefined }]) {
    assert.equal(keptMessages(before, [other])[0], other);
  }
  const { thinking, ...less } = before[0];

  assert.equal(keptMessages(before, [less])[0], less, `a field gone (${ thinking.length }) is a change`);
});

test('a letter typed draws no turn, a changed turn draws itself, and what a turn reads of the pane it follows', async() => {
  // ChatPane's own opening tags, so what is measured is what it says of the log and of each turn.
  const tag = (name, from) => PANE.slice(PANE.indexOf(from), PANE.indexOf('>\n', PANE.indexOf(`v-memo="[${ name }]"`)) + 1).replace(/\s@[\w.-]+="[^"]*"/g, '');
  const log = tag('', '<Box\n        ref="log"');
  const each = tag('m, m.key === newKey, m.key === firstNewKey', '<OneTurn\n');
  const { code, errors } = compileTemplate({
    source: `<Box>{{ draft }}<slot name="transcript">${ log }${ each }<hr v-if="divider" /><Probe :m="m" :on="isNew === m.key" /></OneTurn></Box></slot></Box>`,
    filename: 'ChatPane.vue', id: 'long', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const one = /\nconst OneTurn = ([^\n]*);\n/.exec(PANE)[1];
  const draft = ref('');
  const isNew = ref('');
  const newKey = ref('');
  const rendered = shallowRef([turn('a'), turn('b'), turn('c')]);
  const drawn = [];
  // Named by its own render, for a parent that hands it anything at all: an update with nothing changed is one too.
  const Probe = { props: ['m', 'on'], render() { return h('p', `${ this.m.text }${ this.on ? ' (new)' : ''}`); }, beforeUpdate() { drawn.push(this.m.key); } };
  const seen = [];
  const Pane = {
    components: {
      Probe,
      Box:     { render() { return h('div', this.$slots.default?.()); } },
      // eslint-disable-next-line no-new-func
      OneTurn: ((OneTurn) => (props, ctx) => {
        seen.push(1);

        return OneTurn(props, ctx);
      })(new Function(`return ${ one };`)()),
    },
    setup:  () => ({
      draft, isNew, newKey, firstNewKey: newKey, rendered,
    }),
    // eslint-disable-next-line no-new-func
    render: new Function('Vue', code)(Vue),
  };
  const view = mount(() => h(Pane));
  const said = () => [...view.host.querySelectorAll('p')].map((p) => p.textContent);
  const after = async(change) => {
    drawn.length = 0;
    seen.length = 0;
    change();
    await flush();

    return [seen.length, drawn.slice()];
  };

  await flush();
  assert.deepEqual(said(), ['said a', 'said b', 'said c']);
  assert.deepEqual(await after(() => { draft.value = 'x'; }), [0, []], 'a letter');
  assert.ok(view.host.textContent.startsWith('x'));
  assert.deepEqual(await after(() => { rendered.value = [...rendered.value.slice(0, 2), { ...rendered.value[2], text: 'more' }]; }), [1, ['c']], 'a word');
  assert.deepEqual(said(), ['said a', 'said b', 'more']);
  await after(() => { isNew.value = 'b'; });
  assert.deepEqual([said(), drawn], [['said a', 'said b (new)', 'more'], ['b']], 'the pane\'s own news, by the turn it is about');
  // Read by a press in it: where the new line was, and nowhere else.
  assert.equal((await after(() => { newKey.value = 'c'; }))[0], 1);
  assert.equal(view.host.querySelector('hr')?.nextElementSibling?.textContent, 'more');
  assert.equal((await after(() => { newKey.value = ''; }))[0], 1);
  view.unmount();
});

/** ChatPane's own options, its imports stood in for by `deps` or by nothing. */
function paneOptions(deps = {}) {
  const source = PANE.replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const names = (source.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => [
    /^import\s+(\w+)/.exec(line)?.[1],
    ...(/\{([\s\S]*)\}/.exec(line)?.[1] || '').split(',').map((n) => n.trim().split(/\s+as\s+/).pop()),
  ]).filter(Boolean);

  return compile('components/ChatPane.vue', { ...Object.fromEntries(names.map((n) => [n, {}])), ...deps }, source);
}

test('a row opened, and work starting or stopping, draws the turn it is about and no other', () => {
  const { data, methods } = paneOptions({ readLook: () => ({}), interruptedLine: (m, { latest }) => ({ words: m.key, canContinue: latest }) });
  const pane = Vue.reactive({
    ...data.call({}), ...methods, look: {}, working: false, reconnecting: false, isLatestTurn: (m) => m.key === 'b',
  });
  const reads = [];
  const turnOf = (key, more = {}) => Vue.effect(() => {
    reads.push(key);
    pane.toolOpen(`${ key }1`);
    pane.thoughtOpen(key);
    pane.groupOpen(key);
    pane.interruptedOf({ key, role: 'assistant', ...more });
  });
  const after = (change) => {
    reads.length = 0;
    change();

    return reads.slice();
  };

  turnOf('a');
  turnOf('b', { interrupted: true });
  assert.deepEqual(after(() => pane.toggleTool('a1')), ['a']);
  assert.equal(pane.toolOpen('a1'), true);
  assert.deepEqual(after(() => pane.toggleTool('a1')), ['a']);
  assert.equal(pane.toolOpen('a1'), false);
  assert.deepEqual(after(() => pane.toggleThought('b')), ['b']);
  assert.deepEqual(after(() => pane.toggleGroup('a')), ['a']);
  assert.deepEqual(after(() => {
    pane.working = true;
  }), ['b'], 'only a turn that ended so asks whether work goes on');
});

test('the table of credential waits is the one it was while it says the same', () => {
  const waits = paneOptions({
    alike: (a, b) => JSON.stringify(a) === JSON.stringify(b), credentialWaitsOf: (text) => (text === 'refused' ? [{ service: 'github' }] : []),
  }).computed.credentialWaitsByKey;
  const pane = (list) => ({ rendered: list, waitsRead: new WeakMap() });
  const refused = turn('a', [], { text: 'refused' });
  const before = waits.call(pane([refused, turn('b')]));

  assert.deepEqual(Object.keys(before), ['a']);
  assert.equal(waits.call(pane([refused, turn('b'), turn('c')]), null, before), before);
  assert.notEqual(waits.call(pane([turn('b')]), null, before), before);
});

test('as a turn ends, the oldest calls\' long inputs and outputs are cut from what every state carries; the newest and what was asked stay whole', () => {
  const long = 'x'.repeat(40_000);
  const adapter = new ProviderAdapter({ id: 'chat', adapter: 'stream-json' });
  const made = (n, title = 'Bash') => ({ toolCallId: `c${ n }`, title, status: 'completed', rawInput: { command: `echo ${ n }`, content: long }, rawOutput: long });

  adapter.state.turns = [
    { id: 't0', role: 'assistant', text: long, toolCalls: [made('q', 'AskUserQuestion'), ...Array.from({ length: 40 }, (_, n) => made(n))] },
    { id: 't1', role: 'assistant', text: 'done', toolCalls: [made('new')] },
  ];
  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, { delta: 'x' });
  assert.ok(JSON.stringify(adapter.snapshot().turns).length > 3_000_000, 'a running turn\'s calls are left alone');

  adapter.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, { turnId: 't1' });
  const [old, last] = adapter.snapshot().turns;

  assert.ok(JSON.stringify([old, last]).length < 1_300_000);
  assert.equal(old.text, long, 'every word said');
  assert.equal(old.toolCalls.length, 41, 'and every call');
  assert.deepEqual([old.toolCalls[0].rawOutput, last.toolCalls[0].rawOutput], [long, long]);
  assert.deepEqual([old.toolCalls[1].rawInput.command, old.toolCalls[1].rawInput.content.length, old.toolCalls[1].rawOutput.length], ['echo 0', 501, 501]);
});

test('a terminal\'s transcript is held as it was read: its state is worked out from thousands of records on every tick', () => {
  const chat = read('chat-conversation.ts');

  for (const name of ['messages', 'lines', 'entries', 'sub']) {
    assert.match(chat, new RegExp(`\n  const ${ name } = shallowRef<`), name);
  }
  assert.doesNotMatch(chat, /\b(?:messages|lines|entries)\.value\.(?:push|splice|unshift|sort)\(/, 'nor changed in place, which nothing would hear');
});
