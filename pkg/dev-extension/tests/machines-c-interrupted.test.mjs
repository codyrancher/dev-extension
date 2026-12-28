// A turn agy ended by itself (the seed's `interrupted`, chat-conversation.ts's `interrupted: true`) after saying some of
// its reply, "Done 1. Done 2.", ended silently: ChatPane said "Interrupted before replying." and offered Continue only
// for a turn with no text. Now a turn cut off partway ends with "Stopped before it finished." (the words a stopped
// subagent gets, subagents.mjs) and Continue. A Stop the person pressed is `cancelled`, which is not `interrupted`, and
// says nothing. A workspace page's chat (InlineChat's ChatTurn) said nothing either way; it says the same now, by the
// same rule (chat-interrupted.mjs).
//
// The drawer is ChatPane's own template, from a turn's segments through the line, with ChatPane's own interruptedOf; the
// page's is ChatTurns over ChatTurn, both compiled from their .vue files. Both are mounted with stand-ins for ui/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';

import {
  Vue, PKG, read, compile, mount, flush, click,
} from './sfc-mount-rig.mjs';
import { fnOf } from './chat-p1-page-rig.mjs';
import * as interrupted from '../chat-interrupted.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { h } = Vue;

/** chat-conversation.ts's normalizeAdapterTurn, cut out with what it calls. */
async function normalize() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupted-'));
  const file = path.join(dir, 'turn.ts');

  fs.writeFileSync(file, [
    `import { formatToolOutput } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-format.mjs')).href) };`,
    `import { isCompactText, noteOf } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-transcript.mjs')).href) };`,
    'type ChatMessage = any;',
    'type ChatToolCall = any;',
    fnOf(read('chat-conversation.ts'), 'export function normalizeAdapterTurn('),
  ].join('\n'));

  return (await import(pathToFileURL(file).href)).normalizeAdapterTurn;
}

const normalizeAdapterTurn = await normalize();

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

/** A ui/ stand-in: its slots, its DOM attributes and listeners. UiRichText draws its HTML, UiButton is a button. */
function primitive(name) {
  if (name === 'UiRichText') {
    return { props: ['html'], render() { return h('div', { 'data-testid': 'said', innerHTML: this.html }); } };
  }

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

      return h(name === 'UiButton' ? 'button' : (name === 'UiText' ? 'span' : 'div'), attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}
const ui = new Proxy({}, { get: (_, name) => primitive(String(name)) });

/** The drawer: ChatPane's turn body, from its segments to the interrupted line, with ChatPane's own interruptedOf. */
function drawer() {
  const file = 'components/ChatPane.vue';
  const source = read(file).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const { descriptor } = parse(source, { filename: path.basename(file) });
  const names = (descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const headName = /^import\s+(\w+)/.exec(line);

    return [...(headName ? [headName[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  const { interruptedOf } = compile(file, { ...Object.fromEntries(names.map((n) => [n, Vue[n] || {}])), ...interrupted }, source).methods;
  const template = descriptor.template.content;
  const start = template.indexOf('<Stack\n                    v-if="(m.role === \'assistant\' || m.role === \'user\') && turnSegments(m)"');
  const line = template.indexOf('data-testid="chat-turn-interrupted"');
  const end = template.indexOf('</Row>', line) + '</Row>'.length;

  assert.ok(start >= 0 && line > start, 'ChatPane draws a turn\'s text, then its interrupted line');
  const { code, errors } = compileTemplate({
    source: `<div>${ template.slice(start, end) }</div>`, filename: 'ChatPane.vue', id: 'turn-body', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const Body = {
    props:      ['m', 'working', 'reconnecting', 'latest', 'onContinue'],
    components: {
      Stack: ui.Stack, ChatHookBlock: ui.ChatHookBlock, Row: ui.Row, UiText: ui.UiText, UiButton: ui.UiButton, UiRichText: ui.UiRichText,
    },
    data:    () => ({ richSize: 'md', openSummaries: {}, hookConversation: null }),
    methods: {
      interruptedOf,
      turnSegments: () => null,
      isLatestTurn() {
        return this.latest;
      },
      continueInterrupted() {
        this.onContinue();
      },
    },
    render: new Function('Vue', code)(Vue),
  };

  return ({
    turn, working, reconnecting, latest, onContinue,
  }) => h(Body, {
    m: turn, working, reconnecting, latest, onContinue,
  });
}

/** A workspace page's chat: InlineChat's ChatTurns over ChatTurn, both compiled, with what it is handed as InlineChat hands it. */
async function inline() {
  const stand = { default: primitive('Stand') };
  const ChatTurn = setupFrom('components/chat/ChatTurn.vue', {
    vue:                         Vue,
    '../../now':                  { useNow: () => Vue.ref(Date.now()) },
    '../../time-format.mjs':      await import('../time-format.mjs'),
    '../../chat-state.mjs':      await import('../chat-state.mjs'),
    './ChatToolRow.vue':         stand,
    './ChatAskRecord.vue':       stand,
    './ChatHookBlock.vue':       stand,
    './SubagentLaunch.vue':      stand,
    './CredentialWait.vue':      stand,
    './ToolTime.vue':            stand,
    '../../chat':                { linkPaths: (x) => x, renderMarkdown: (x) => x },
    '../../chat-blocks.mjs':     await import('../chat-blocks.mjs'),
    '../../hooks/loader':        { hasActiveChatHooks: () => false },
    '../../chat-transcript.mjs': await import('../chat-transcript.mjs'),
    '../../subagents.mjs':       await import('../subagents.mjs'),
    '../../chat-interrupted.mjs': interrupted,
    '../../ui':                  ui,
  });
  const ChatTurns = setupFrom('components/chat/ChatTurns.vue', {
    vue:                      Vue,
    '../../ui':               ui,
    './ChatTurn.vue':         { default: ChatTurn },
    './SubagentStrip.vue':    stand,
    '../../chat':             { thumbInto: () => {}, appLinkPressed: () => false },
    '../../design/narrow':    { isNarrow: () => false },
    '../../chat-ask-pin.mjs': await import('../chat-ask-pin.mjs'),
  });
  const LATER = {
    key: 'u-2', role: 'user', text: 'and then', html: '<p>and then</p>', tools: [], toolRows: [], images: [], records: [],
  };

  return ({
    turn, working, reconnecting, latest, onContinue,
  }) => h(ChatTurns, {
    turns: latest ? [turn] : [turn, LATER], working, reconnecting, grew: 0, restarted: 0, onContinue,
  });
}

const SKINS = { drawer: drawer(), inline: await inline() };

async function drawn(skin, raw, { working = false, reconnecting = false, latest = true } = {}) {
  const turn = {
    ...normalizeAdapterTurn(raw, 1), html: raw.text ? `<p>${ raw.text }</p>` : '', toolRows: [], records: [],
  };
  const continued = [];
  const view = mount(() => SKINS[skin]({
    turn, working, reconnecting, latest, onContinue: () => continued.push(turn.key),
  }));

  await flush();
  const line = view.host.querySelector('[data-testid="chat-turn-interrupted"]');
  const said = view.host.querySelector('[data-testid="said"]');

  return {
    view,
    continued,
    said:   said?.textContent || '',
    line:   line?.querySelector('[data-stub="UiText"]').textContent.trim() || null,
    button: line?.querySelector('[data-testid="chat-continue-interrupted"]') || null,
    after:  !!(said && line && (said.compareDocumentPosition(line) & 4)),
  };
}

const CUT = {
  id: 'a-1', role: 'assistant', text: 'Done 1. Done 2.', status: 'interrupted',
};

for (const skin of Object.keys(SKINS)) {
  test(`${ skin }: a reply cut off partway ends with its line and Continue, after what it said`, async() => {
    const turn = await drawn(skin, CUT);

    assert.deepEqual([turn.said, turn.line, !!turn.button, turn.after], ['Done 1. Done 2.', 'Stopped before it finished.', true, true]);
    click(turn.button);
    assert.deepEqual(turn.continued, ['a-1']);
    turn.view.unmount();
  });

  test(`${ skin }: a turn cut off before it said anything is still "Interrupted before replying."`, async() => {
    const turn = await drawn(skin, {
      ...CUT, text: '', thought: 'Checking files', toolCalls: [{ toolCallId: 't1', title: 'read_file', status: 'completed' }],
    });

    assert.deepEqual([turn.said, turn.line, !!turn.button], ['', 'Interrupted before replying.', true]);
    turn.view.unmount();
  });

  test(`${ skin }: so is one cut off before its first word, thought or tool`, async() => {
    const turn = await drawn(skin, { ...CUT, text: '' });

    assert.deepEqual([turn.said, turn.line, !!turn.button], ['', 'Interrupted before replying.', true]);
    turn.view.unmount();
  });

  test(`${ skin }: a Stop the person pressed (cancelled) and a finished turn end with nothing`, async() => {
    for (const status of ['cancelled', 'completed']) {
      const turn = await drawn(skin, { ...CUT, status });

      assert.deepEqual([turn.said, turn.line], ['Done 1. Done 2.', null], status);
      turn.view.unmount();
    }
  });

  test(`${ skin }: while the turn is still the one running nothing is said; an earlier cut-off turn has its line, without Continue`, async() => {
    for (const [opts, line] of [
      [{ working: true }, null],
      [{ latest: false }, 'Stopped before it finished.'],
      [{ latest: false, working: true }, 'Stopped before it finished.'],
      [{ reconnecting: true }, 'Stopped before it finished.'],
    ]) {
      const turn = await drawn(skin, CUT, opts);

      assert.deepEqual([turn.line, turn.button], [line, null], JSON.stringify(opts));
      turn.view.unmount();
    }
  });
}

test('only an assistant\'s turn has the line', () => {
  for (const role of ['user', 'note', 'summary']) {
    assert.equal(interrupted.interruptedLine({ role, interrupted: true, text: 'x' }, { latest: true }), null, role);
  }
  assert.deepEqual(interrupted.interruptedLine({ role: 'assistant', interrupted: true, text: 'x' }, { latest: true }), { words: 'Stopped before it finished.', canContinue: true });
});

test('Continue is a message: sent whatever the chat is doing, with what the person had typed ahead of it', () => {
  const sent = [];
  const conversation = (draft) => ({
    draft: { value: draft }, send() {
      sent.push(this.draft.value);
    },
  });

  interrupted.continueAfterInterrupted(conversation(''));
  interrupted.continueAfterInterrupted(conversation('  \n'));
  interrupted.continueAfterInterrupted(conversation('and skip step 5  \n'));
  assert.deepEqual(sent, ['Continue where you left off.', 'Continue where you left off.', 'and skip step 5\nContinue where you left off.']);
});

// ChatPane's Continue is in its setup, over its conversation, which these stand-ins do not make.
test('the drawer\'s Continue carries its conversation on by the same rule', () => {
  const pane = read('components/ChatPane.vue');
  const at = pane.indexOf('      continueInterrupted() {');

  assert.equal(pane.slice(at, pane.indexOf('\n      },\n', at)), '      continueInterrupted() {\n        continueAfterInterrupted(conversation);');
});

test('InlineChat hands its turns the reconnecting state and carries on from their Continue', () => {
  const { descriptor } = parse(read('components/chat/InlineChat.vue'), { filename: 'InlineChat.vue' });
  const find = (node) => (node.tag === 'ChatTurns' ? node : (node.children || []).map(find).find(Boolean));
  const turns = find(descriptor.template.ast);
  const binding = (name, arg) => turns.props.find((p) => p.name === name && p.arg?.content === arg)?.exp?.content;

  assert.deepEqual([binding('on', 'continue'), binding('bind', 'reconnecting'), binding('bind', 'working')], ['continueAfterInterrupted(chat)', 'chat.reconnecting.value', 'working']);
});
