// C13: a tool row ends with its turn (designs/machines/reviews/c13-tool-row-ended-designer.md). On 0.3.10045 an agy
// killed mid-turn left "RUN Run step 4 of 8" running for ever: a row was drawn as running whenever it had no result.
// Now a call its turn left without a result, once the turn has ended, stops moving and says how the turn ended:
// "Stopped" (the person's Stop), "Interrupted" (an error, a crash, the CLI ending it) or "No result" (done), in the idle
// tone; opened it says "Nothing came back."; a group line counts them after its failures. A turn still running keeps
// its running mark. A call with an error result is a result, and is drawn as before.
//
// The chain is the page's own: adapter turns through chat-conversation.ts's normalizeAdapterTurn (a state frame, live
// or after a reload, is read by it) and its turns derivation, then drawn by the drawer (ChatPane's tool rows, its own
// template) and by a workspace page's chat (ChatTurn over ChatToolRow, both compiled), with ui/ stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';

import {
  Vue, PKG, read, mount, flush,
} from './sfc-mount-rig.mjs';
import { fnOf } from './chat-p1-page-rig.mjs';
import { callEnded, CALL_ENDED } from '../chat-interrupted.mjs';
import { toolGroup } from '../chat-state.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { h } = Vue;
const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
const chatSource = read('chat-conversation.ts');

/** A slice of chat-conversation.ts as a module of its own, in a folder that goes with it. */
async function sliced(name, lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tool-ended-${ name }-`));
  const file = path.join(dir, `${ name }.ts`);

  fs.writeFileSync(file, lines.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const { normalizeAdapterTurn } = await sliced('normalize', [
  `import { formatToolOutput } from ${ url('chat-format.mjs') };`,
  `import { isCompactText, noteOf } from ${ url('chat-transcript.mjs') };`,
  'type ChatMessage = any; type ChatToolCall = any;',
  fnOf(chatSource, 'export function normalizeAdapterTurn('),
]);

/** The turns the page draws for these messages: its own derivation, sliced from the conversation. */
async function turnsOf(messages, asks = {}) {
  const at = chatSource.indexOf('  /** The calls drawn in this transcript');

  return (await sliced('turns', [
    `import { canonicalTool, turnBlocks } from ${ url('chat-format.mjs') };`,
    `import { ASKING_TOOLS, askRecord, looseRecord, permissionMark, planKey } from ${ url('chat-ask-record.mjs') };`,
    `import { callEnded } from ${ url('chat-interrupted.mjs') };`,
    'type ChatMessage = any; type ChatToolCall = any; type ConversationTurn = any; type AskRecord = any;',
    'const ref = (value: any) => ({ value });',
    'const computed = (fn: any) => ({ get value() { return fn(); } });',
    `const shown = ref(${ JSON.stringify(messages) });`,
    `const asks = ref(${ JSON.stringify(asks) });`,
    'const pane = ref({ dialog: null });',
    'const thumbs = ref({});',
    'const renderPlain = (t: string) => t; const renderMarkdown = (t: string) => t; const linkPaths = (h: string) => h; const escapeText = (t: string) => String(t);',
    'const waitsOnWake = () => false; const agyReportNote = () => ({}); const agentWord = () => "Antigravity";',
    chatSource.slice(at, chatSource.indexOf('  /** Every command that could be typed here', at)),
    'export { turns };',
  ])).turns.value;
}

/** A state's turns, as an agy chat on a machine has them: the person's message, then a turn running eight steps. */
const STEP = (n, status = 'in_progress', out) => ({
  toolCallId: `s${ n }`, title: `Run step ${ n } of 8`, kind: 'execute', status, rawInput: { command: `sleep 20; echo step-${ n }` }, ...(out ? { rawOutput: out } : {}),
});
const STATE = (status, calls) => [
  { id: 'user-t1', role: 'user', text: 'Run the steps' },
  {
    id: 'a-t1', role: 'assistant', text: '', status, toolCalls: calls,
  },
];
const drawnTurns = (status, calls) => turnsOf(STATE(status, calls).map((t, i) => normalizeAdapterTurn(t, i)));

/* ── The rule ─────────────────────────────────────────────────────────────────────────────────────────────────── */

test('a turn\'s status says how it ended: Stop, an error or the CLI ending it, or done; running says nothing', () => {
  for (const [status, ended] of [
    ['cancelled', 'stopped'], ['interrupted', 'interrupted'], ['error', 'interrupted'], ['failed', 'interrupted'], ['completed', 'completed'],
    ['working', undefined], ['in_progress', undefined], [undefined, undefined], ['constructor', undefined],
  ]) {
    assert.equal(normalizeAdapterTurn({ id: 'a', role: 'assistant', text: 'x', status }).ended, ended, String(status));
  }
});

test('a call ends with its turn only when nothing came back and the person did not decide it', () => {
  assert.deepEqual(CALL_ENDED, {
    stopped:     { word: 'Stopped', part: 'stopped' },
    interrupted: { word: 'Interrupted', part: 'interrupted' },
    completed:   { word: 'No result', part: 'without a result' },
  });
  for (const end of ['stopped', 'interrupted', 'completed']) {
    assert.equal(callEnded(undefined, null, end), CALL_ENDED[end], end);
    assert.equal(callEnded(undefined, { word: '' }, end), CALL_ENDED[end], 'stopped while it asked, nothing chosen');
  }
  assert.equal(callEnded('', null, 'interrupted'), null, 'an empty result is a result');
  assert.equal(callEnded('boom', null, 'interrupted'), null);
  assert.equal(callEnded(undefined, { word: 'Allowed' }, 'stopped'), null, 'the person\'s word stays');
  assert.equal(callEnded(undefined, null, ''), null, 'still running');
  assert.equal(callEnded(undefined, null, undefined), null);
});

test('a group has no running row once its turn ended, and counts the calls that ended after its failures', () => {
  const row = (id, extra) => ({ id, ...extra });
  const ended = toolGroup([row('a', { result: 'ok' }), row('b', { result: 'no', resultIsError: true }), row('c', { ended: CALL_ENDED.interrupted }), row('d', { ended: CALL_ENDED.interrupted })]);

  assert.deepEqual([ended.running, ended.failed, ended.ended], [null, 1, '2 interrupted']);
  const live = toolGroup([row('a', { result: 'ok' }), row('c', {}), row('d', {})]);

  assert.deepEqual([live.running?.id, live.ended], ['d', '']);
  assert.equal(toolGroup([row('a', { ended: CALL_ENDED.completed })]).ended, '1 without a result');
});

test('the page\'s turns: a running turn keeps its call running; an ended one marks it, and nothing else', async() => {
  const calls = [STEP(3, 'completed', 'step-3'), STEP(4), STEP(5, 'failed', 'boom')];
  const [, running] = await drawnTurns('working', calls);

  assert.deepEqual(running.toolRows.map((r) => [r.id, r.result, r.ended]), [['s3', 'step-3', undefined], ['s4', undefined, undefined], ['s5', 'boom', undefined]]);
  for (const [status, word] of [['interrupted', 'Interrupted'], ['error', 'Interrupted'], ['cancelled', 'Stopped'], ['completed', 'No result']]) {
    const [, over] = await drawnTurns(status, calls);

    assert.deepEqual(over.toolRows.map((r) => [r.id, r.ended?.word]), [['s3', undefined], ['s4', word], ['s5', undefined]], status);
    assert.equal(over.toolRows[2].resultIsError, true, 'an error result is drawn as before');
  }
});

test('the page\'s turns: a transcript turn the agent has spoken after is over; its last is live, a message sent to it too', async() => {
  const said = (key, tools) => ({
    key, role: 'assistant', text: '', tools, thinking: '', images: [], at: '',
  });
  const open = { id: 't1', name: 'Bash', input: { command: 'npm test' } };
  const asked = (key) => ({
    key, role: 'user', text: 'and?', tools: [], images: [],
  });
  const [earlier, , last] = await turnsOf([said('a1', [open]), asked('u1'), said('a2', [{ ...open, id: 't2' }]), asked('u2')]);

  assert.deepEqual([earlier.toolRows[0].ended?.word, last.toolRows[0].ended], ['No result', undefined]);
});

/* ── Drawn ────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** A `<script setup lang="ts">` component as the build compiles it, its imports handed in by path. */
function setupFrom(file, deps) {
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: path.basename(file), inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => (what.startsWith('{')
    ? `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`
    : `const ${ what } = __dep(${ JSON.stringify(from) }).default;`)).replace('export default _sfc_main;', 'return _sfc_main;');

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    assert.ok(from in deps, `${ file } imports ${ from }`);

    return deps[from];
  });
}

/** A ui/ stand-in: its slots, its DOM attributes and listeners, and its tone as `data-tone`. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-stub': name };

      for (const [k, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z])/.test(k)) {
          attrs[k] = value;
        }
      }
      if (this.$attrs.tone !== undefined) {
        attrs['data-tone'] = this.$attrs.tone;
      }
      if (name === 'UiRichText') {
        attrs.innerHTML = this.$attrs.html;
      }

      return h(name === 'UiText' ? 'span' : 'div', attrs, name === 'UiRichText' ? undefined : Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}
const ui = new Proxy({}, { get: (_, name) => primitive(String(name)) });

const TOOL_ROW = setupFrom('components/chat/ChatToolRow.vue', { vue: Vue, '../../ui': ui, './ToolTime.vue': { default: primitive('Stand') } });

/** The drawer: ChatPane's tool rows for a turn, its own template from the group to the last row, with its own methods. */
function drawer() {
  const { descriptor } = parse(read('components/ChatPane.vue'), { filename: 'ChatPane.vue' });
  const find = (node) => ((node.props || []).some((p) => p.name === 'for' && /toolGroup\(b\.rows\)/.test(p.exp?.content || ''))
    ? node
    : (node.children || []).map(find).find(Boolean));
  const rows = find(descriptor.template.ast);

  assert.ok(rows, 'ChatPane draws a turn\'s tool rows from toolGroup');
  const { code, errors } = compileTemplate({
    source: `<div><template v-for="b in m.blocks" :key="b.key">${ rows.loc.source }</template></div>`, filename: 'ChatPane.vue', id: 'tool-rows', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const names = ['Stack', 'Row', 'UiDisclosure', 'UiText', 'UiRichText', 'UiWorking', 'UiImage', 'ToolTime'];
  const Rows = {
    props:      ['m'],
    components: { ...Object.fromEntries(names.map((n) => [n, ui[n]])), ChatToolRow: TOOL_ROW },
    data:       () => ({ viewerData: null }),
    methods:    {
      toolGroup,
      groupOpen: () => false,
      toggleGroup: () => {},
      toolOpen: () => true,
      toggleTool: () => {},
    },
    render: new Function('Vue', code)(Vue),
  };

  return (turn) => h(Rows, { m: turn });
}

/** A workspace page's chat: ChatTurn over ChatToolRow, both compiled. */
async function inline() {
  const stand = { default: primitive('Stand') };
  const ChatTurn = setupFrom('components/chat/ChatTurn.vue', {
    vue:                          Vue,
    '../../now':                  { useNow: () => Vue.ref(Date.now()) },
    '../../time-format.mjs':      await import('../time-format.mjs'),
    '../../chat-state.mjs':       await import('../chat-state.mjs'),
    './ChatToolRow.vue':          { default: TOOL_ROW },
    './ChatAskRecord.vue':        stand,
    './ChatHookBlock.vue':        stand,
    './SubagentLaunch.vue':       stand,
    './CredentialWait.vue':       stand,
    './ToolTime.vue':             stand,
    '../../chat':                 { linkPaths: (x) => x, renderMarkdown: (x) => x },
    '../../chat-blocks.mjs':      await import('../chat-blocks.mjs'),
    '../../hooks/loader':         { hasActiveChatHooks: () => false },
    '../../chat-transcript.mjs':  await import('../chat-transcript.mjs'),
    '../../subagents.mjs':        await import('../subagents.mjs'),
    '../../chat-interrupted.mjs': await import('../chat-interrupted.mjs'),
    '../../ui':                   ui,
  });

  return (turn) => h(ChatTurn, { turn, latest: true });
}

const SKINS = { drawer: drawer(), inline: await inline() };

/** A turn of `calls` ended (or not) by `status`, drawn in `skin`: each row by its title, and the group line. */
async function drawn(skin, status, calls) {
  const [, turn] = await drawnTurns(status, calls);
  const view = mount(() => SKINS[skin]({ ...turn, html: '', images: [], records: [] }));

  await flush();
  const rowOf = (n) => [...view.host.querySelectorAll('[data-stub="UiDisclosure"]')].find((d) => d.textContent.includes(`echo step-${ n }`) && !d.querySelector('[data-stub="UiDisclosure"]'));
  const row = (n) => {
    const el = rowOf(n);

    return {
      tone:    el.dataset.tone,
      running: !!el.querySelector('[data-stub="UiWorking"]'),
      word:    el.querySelector('[data-testid="chat-tool-ended"]')?.textContent.trim() || null,
      wordTone: el.querySelector('[data-testid="chat-tool-ended"]')?.dataset.tone || null,
      nothing: el.querySelector('[data-testid="chat-tool-nothing"]')?.textContent.trim() || null,
      out:     [...el.querySelectorAll('[data-stub="UiText"]')].some((t) => t.textContent.trim() === 'OUT'),
    };
  };
  const group = view.host.querySelector('[data-testid="chat-group-ended"]');

  return {
    view,
    row,
    rowOf,
    running: view.host.querySelectorAll('[data-stub="UiWorking"]').length,
    group:   group ? [group.textContent.trim(), group.dataset.tone] : null,
  };
}

const ONE = [STEP(4)];
const THREE = [STEP(3, 'completed', 'step-3'), STEP(4), STEP(5, 'failed', 'boom')];
// Each skin's group line as it writes its parts: the drawer's after a dot, as its failures are.
const GROUP_LINE = { drawer: '· 1 interrupted', inline: '1 interrupted' };

test('a call the person allowed, and then stopped, is over: its word stays, and nothing says it still runs', async() => {
  const asks = { s4: { asked: true, decision: 'allow', label: 'Allow' } };
  const row = async(status) => (await turnsOf(STATE(status, [STEP(4)]).map((t, i) => normalizeAdapterTurn(t, i)), asks))[1].toolRows[0];
  const [allowed, over] = [await row('working'), await row('cancelled')];
  const marks = (call) => {
    const view = mount(() => h(TOOL_ROW, { call, drawer: true }));
    const found = view.host.querySelectorAll('[data-stub="UiWorking"]').length;

    view.unmount();

    return found;
  };

  assert.deepEqual([marks(allowed), !!toolGroup([allowed]).running], [1, true], 'allowed, and running');
  assert.deepEqual([over.decided.word, marks(over), toolGroup([over]).running], ['Allowed', 0, null]);
});

for (const skin of Object.keys(SKINS)) {
  test(`${ skin }: a running turn's row keeps its running mark and its accent`, async() => {
    const live = await drawn(skin, 'working', ONE);

    assert.deepEqual(live.row(4), {
      tone: 'accent', running: true, word: null, wordTone: null, nothing: null, out: false,
    });
    // The id a check reads the running mark by, in both chats (10046: the drawer's had none).
    assert.equal(live.view.host.querySelector('[data-stub="UiWorking"]')?.getAttribute('data-testid'), 'chat-tool-running');
    live.view.unmount();
  });

  test(`${ skin }: once its turn ended, a row with no result stops moving and says how, in the idle tone`, async() => {
    for (const [status, word] of [['interrupted', 'Interrupted'], ['error', 'Interrupted'], ['cancelled', 'Stopped'], ['completed', 'No result']]) {
      const over = await drawn(skin, status, ONE);

      assert.deepEqual(over.row(4), {
        tone: 'default', running: false, word, wordTone: 'idle', nothing: 'Nothing came back.', out: true,
      }, status);
      assert.equal(over.running, 0, status);
      over.view.unmount();
    }
  });

  test(`${ skin }: in a group, the ended turn's line counts its calls after the failures; the others are as they were`, async() => {
    const live = await drawn(skin, 'working', THREE);

    assert.ok(live.running >= 1, 'running while the turn is');
    assert.equal(live.group, null);
    assert.equal(live.rowOf(4).querySelector('[data-stub="UiWorking"]')?.getAttribute('data-testid'), 'chat-tool-running', 'in a group too');
    live.view.unmount();
    const over = await drawn(skin, 'interrupted', THREE);

    assert.deepEqual([over.running, over.group], [0, [GROUP_LINE[skin], 'idle']]);
    assert.deepEqual([over.row(3).word, over.row(3).nothing, over.row(3).out, over.row(5).word, over.row(5).tone], [null, null, true, null, 'error']);
    assert.deepEqual(over.row(4), {
      tone: 'default', running: false, word: 'Interrupted', wordTone: 'idle', nothing: 'Nothing came back.', out: true,
    });
    const text = over.view.host.textContent;

    assert.ok(text.indexOf('1 failed') >= 0 && text.indexOf('1 failed') < text.indexOf('1 interrupted'), 'after the failed count');
    over.view.unmount();
  });
}
