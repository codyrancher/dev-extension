// When a tool call began, on its row and on a folded run of them, and what a structured chat draws of a compaction
// (2026-12-25): the state's own start on each call, a summary folded and claude's own notices as notes, never the person's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { mount, PKG, read, Vue } from './sfc-mount-rig.mjs';
import { fnOf } from './chat-p1-page-rig.mjs';
import { canonicalTool } from '../chat-format.mjs';
import { fullTime } from '../chat-state.mjs';
import { parseClaudeTranscript } from '../chat-transcript.mjs';
import { agoCompact } from '../time-format.mjs';

const require = createRequire(import.meta.url);
const { parse, compileScript } = require('@vue/compiler-sfc');
const ts = require('typescript');
const START = Date.parse('2026-12-25T10:00:00.000Z');

async function pageFn(name, more = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-times-'));
  const file = path.join(dir, 'fn.ts');
  const url = (f) => JSON.stringify(pathToFileURL(path.join(PKG, f)).href);

  fs.writeFileSync(file, [
    `import { formatToolOutput } from ${ url('chat-format.mjs') };`, `import { isCompactText, noteOf } from ${ url('chat-transcript.mjs') };`,
    'type ChatMessage = any; type ChatToolCall = any;', ...more, fnOf(read('chat-conversation.ts'), `export function ${ name }(`),
  ].join('\n'));
  try {
    return (await import(pathToFileURL(file).href))[name];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const normalizeAdapterTurn = await pageFn('normalizeAdapterTurn');

test('a structured call keeps when it began, through to the row the page draws; one with no start has none', () => {
  const turn = normalizeAdapterTurn({
    id: 't', role: 'assistant', text: '', toolCalls: [
      { toolCallId: 'a', title: 'Bash', rawInput: { command: 'x' }, status: 'in_progress', startedAt: START },
      { toolCallId: 'b', title: 'Bash', rawInput: { command: 'y' }, status: 'completed', rawOutput: 'ok' },
    ],
  }, 0);

  assert.deepEqual(turn.tools.map((c) => c.at), ['2026-12-25T10:00:00.000Z', undefined]);
  assert.equal(canonicalTool(turn.tools[0]).at, '2026-12-25T10:00:00.000Z');
});

test('a terminal chat\'s call began when its line was written', () => {
  const messages = parseClaudeTranscript([
    { type: 'user', uuid: 'u', timestamp: '2026-12-25T09:59:00.000Z', message: { role: 'user', content: 'FAKE' } },
    { type: 'assistant', uuid: 'a', timestamp: '2026-12-25T10:00:00.000Z', message: { id: 'm', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: {} }] } },
    { type: 'assistant', uuid: 'b', timestamp: '2026-12-25T10:00:07.000Z', message: { id: 'm', content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: {} }] } },
  ].map((l) => JSON.stringify(l)));

  assert.deepEqual(messages.at(-1).tools.map((c) => c.at), ['2026-12-25T10:00:00.000Z', '2026-12-25T10:00:07.000Z']);
});

test('in a structured chat a compaction\'s summary is a summary and claude\'s notices are notes; the person\'s words stay theirs', () => {
  const drawn = (text) => {
    const m = normalizeAdapterTurn({ id: 'u', role: 'user', text }, 0);

    return [m.role, m.text];
  };
  const summary = 'This session is being continued from a previous conversation that ran out of context. FAKE';

  assert.deepEqual(drawn(summary), ['summary', summary]);
  assert.deepEqual(drawn('[Request interrupted by user]'), ['note', 'Interrupted']);
  assert.equal(drawn('<task-notification><summary>FAKE done</summary><status>completed</status></task-notification>')[0], 'note');
  assert.deepEqual(drawn('Is this session is being continued from a previous conversation?'), ['user', 'Is this session is being continued from a previous conversation?']);
  // claude quoting one is still claude.
  assert.equal(normalizeAdapterTurn({ id: 'a', role: 'assistant', text: summary }, 0).role, 'assistant');
});

/** ToolTime.vue (or TurnTime.vue) as the build compiles it, over a clock the test turns. */
function toolTime(clock, name = 'ToolTime') {
  const file = `components/chat/${ name }.vue`;
  const { descriptor } = parse(read(file), { filename: `${ name }.vue`, sourceMap: false });
  const script = compileScript(descriptor, { id: 'tool-time', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main' });
  const asked = [];
  const deps = {
    vue:                     Vue,
    '../../now':             {
      useNow: (ms, active) => {
        asked.push(ms);

        return active ? Vue.computed(() => (active() ? clock.value : 0)) : clock;
      },
    },
    '../../time-format.mjs': { agoCompact },
    '../../chat-state.mjs':  { fullTime },
    '../../ui':              {
      Spacer: { render: () => null },
      UiText: { render() { return Vue.h('span', this.$attrs, this.$slots.default()); }, inheritAttrs: false },
    },
  };
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
    .replace(/^import\s+(\{[\s\S]*?\})\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');

  // eslint-disable-next-line no-new-func
  return { ToolTime: new Function('__dep', code)((from) => deps[from]), asked };
}

test('ToolTime counts seconds for the first minute, then minutes, with the moment itself on hover; no start, nothing', async() => {
  const clock = Vue.ref(START + 3000);
  const { ToolTime, asked } = toolTime(clock);
  const el = (props) => mount(() => Vue.h(ToolTime, props)).host;
  const at = new Date(START).toISOString();
  const row = el({ at });
  const group = el({ at, last: true });
  const none = el({ at: '' });
  const said = (host) => host.querySelector('[data-testid="chat-tool-time"]');

  assert.equal(said(row).textContent, '3s ago');
  assert.equal(said(row).getAttribute('title'), `Started ${ fullTime(at) }`);
  assert.equal(said(group).getAttribute('title'), `The last one started ${ fullTime(at) }`);
  assert.equal(said(none), null);
  clock.value = START + 41_000;
  await Vue.nextTick();
  assert.equal(said(row).textContent, '41s ago');
  clock.value = START + 5 * 60_000;
  await Vue.nextTick();
  assert.equal(said(row).textContent, '5m ago');
  assert.deepEqual([...new Set(asked)].sort((a, b) => a - b), [1000, 15_000]);
});

test('a turn\'s age goes on by itself in both chats, since a turn that has not changed is not drawn again', async() => {
  const clock = Vue.ref(START + 3000);
  const { ToolTime: TurnTime, asked } = toolTime(clock, 'TurnTime');
  const { host } = mount(() => Vue.h('b', [Vue.h(TurnTime, { at: new Date(START).toISOString() })]));

  assert.equal(host.textContent, 'just now');
  clock.value = START + 5 * 60_000;
  await Vue.nextTick();
  assert.equal(host.textContent, '5m ago');
  assert.deepEqual(asked, [15_000]);
  assert.match(read('components/ChatPane.vue'), /<TurnTime :at="m\.at" \/>/);
  assert.match(read('components/chat/ChatTurn.vue'), /const now = useNow\(15_000\);\nconst stamp = computed\([^\n]*agoCompact\(props\.turn\.at, now\.value\)/);
});

test('both chats draw it: on every call\'s row, and on a folded run its last call\'s, only while it is folded', () => {
  const pane = read('components/ChatPane.vue');
  const turn = read('components/chat/ChatTurn.vue');

  assert.equal(pane.split('<ToolTime :at="t.at" />').length, 3, 'ChatPane: a run\'s rows and a lone call');
  assert.match(pane, /<ToolTime v-if="!groupOpen\(b\.key\)" :at="g\.latest" last \/>/);
  assert.match(turn, /<ToolTime v-if="!cmdsShown\(b\.key\)" :at="b\.group\.latest" last \/>/);
  assert.match(read('components/chat/ChatToolRow.vue'), /<ToolTime :at="call\.at" \/>/);
});
