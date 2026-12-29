// A person whose share of somebody's workspaces was taken away is told that they keep the transcripts of what ended. Nothing
// showed them: the lists of conversations come from the agent pod, which lists none that ended, and the pod's own read
// found no transcript for one, since its id file goes with it. dev-api's rows are listed, and each opens and reads.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileTemplate, parse } from '@vue/compiler-sfc';

import {
  Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import * as ended from '../conversation-ended.mjs';
import { chatReadScript } from '../chat-read.mjs';
import { readFrames } from '../chat-frames.mjs';

const { h } = Vue;

globalThis.cancelAnimationFrame ||= () => {};
const row = (id, info, extra = {}) => ({
  id, workspace: 'lte-fake', state: 'ended', readOnly: true, endedByShare: { ownerName: 'Alex Fake', ...info }, ...extra,
});
const REMOVED = row('p-lte-fake-1', { kind: 'removed' }, { title: 'Fix the flaky list' });
const VIEWER = row('p-lte-fake-2', { kind: 'downgraded' });
const LOST = row('p-lte-other_shell-list-vue-3', { kind: 'owner-removed', ownerName: 'Bo Fake' }, { workspace: 'lte-other', cli: 'agy' });
const ANSWER = { conversations: [REMOVED, { id: 'agent-1', state: 'idle' }, VIEWER, LOST, { ...REMOVED, id: 'p-lte-fake-4', title: '' }] };

test('the bell\'s "Read them" opens the phone\'s list, and on a desktop the Assistant\'s tab, and nothing once the page is gone', async() => {
  const source = read('pages/DevShell.vue');
  const method = (name) => source.slice(source.indexOf(`\n    ${ name }() {`), source.indexOf('\n    },\n', source.indexOf(`\n    ${ name }() {`)) + 7);
  const line = (start) => source.split('\n').find((l) => l.trim().startsWith(start) && l.includes('dev:open-conversations'));
  let asked = 0;
  const shell = (narrow) => {
    // eslint-disable-next-line no-new-func
    const made = new Function('openAssistant', `return { ${ method('openConversations') } ${ method('showConversations') } on() { ${ line('window.addEventListener') } }, off() { ${ line('window.removeEventListener') } } }`)(() => {
      asked += 1;
    });
    const page = { ...made, narrow, conversations: false, drawer: true };

    page.showConversations = page.showConversations.bind(page);

    return page;
  };
  // What the bell does with the action, as InboxPanel has it.
  const panel = read('components/InboxPanel.vue');
  const at = panel.indexOf('if (item.action?.id === \'read-transcripts\')');
  // eslint-disable-next-line no-new-func
  const press = new Function('item', 'CustomEvent', 'closeInbox', `return (async() => { ${ panel.slice(at, panel.indexOf('\n      }\n', at) + 8) } })();`);
  let gone = () => {};
  const closing = () => new Promise((resolve) => {
    gone = resolve;
  });
  const bell = (close = async() => {}) => press({ action: { id: 'read-transcripts' } }, window.CustomEvent, close);

  const phone = shell(true);

  phone.on();
  const pressed = bell(closing);

  await flush();
  assert.equal(phone.conversations, false, 'not before the sheet has stepped back: its Back would take the list away');
  gone();
  await pressed;
  phone.off();
  assert.deepEqual([phone.conversations, phone.drawer, asked], [true, false, 0]);

  const desktop = shell(false);

  desktop.on();
  await bell();
  assert.deepEqual([desktop.conversations, asked], [false, 1]);
  desktop.off();
  await bell();
  assert.equal(asked, 1);
});

test('each is under what ended it, by the name it had, or where it was from, or its number', () => {
  const sessions = ended.endedConversations(ANSWER);

  assert.deepEqual(ended.endedGroups(sessions).map((g) => [g.label, g.sessions.map((s) => s.title)]), [
    ['Ended with your access to Alex Fake\'s workspaces', ['Fix the flaky list', 'Conversation 4']],
    ['Ended when you became a viewer of Alex Fake\'s workspaces', ['Conversation 2']],
    ['Ended when Bo Fake lost access', ['shell-list-vue']],
  ]);
  assert.deepEqual(sessions.map((s) => s.cli), ['', '', 'agy', '']);
  assert.equal(ended.endedWords({ endedByShare: {} }), 'ended with your access to the owner\'s workspaces', 'a record with neither name nor kind');
  assert.equal(ended.endedWords({ id: 'agent-1' }), '');
  assert.equal(ended.endedWords(undefined), '');
  assert.deepEqual(ended.endedConversations(null), []);
});

test('the pod\'s read of one that ended finds its transcript by what its hook last wrote, and only once it is gone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ended-'));
  const home = path.join(root, 'home');
  const uuid = '48646f0e-ee93-4ee9-81c5-000000000001';
  const agy = '48646f0e-ee93-4ee9-81c5-000000000002';
  const line = '{"type":"user","message":{"role":"user","content":"what was said"}}\n';
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const readOf = (id, cli = 'claude') => readFrames(execFileSync('bash', ['-c', chatReadScript({
    id, off: 0, sub: '', soff: 0, nonce: 'n0nce123', projKey: '-workspaces-lte-fake-dashboard', cli,
  })], { env: { ...process.env, HOME: home } }).toString(), 'n0nce123');

  try {
    // As the hook writes it, with a prompt that quotes the same words.
    write('sessions/p-lte-fake-1.state.json', `${ JSON.stringify({ event: 'Stop', sessionId: uuid, prompt: 'why is "sessionId":"nothing" here' }) }\n`);
    write(`home/.claude/projects/-workspaces-lte-fake-dashboard/${ uuid }.jsonl`, line);
    write('home/.claude/projects/-workspaces-lte-fake-dashboard/another.jsonl', '{}\n');
    write('sessions/p-lte-fake-2.state.json', `${ JSON.stringify({ event: 'Stop', sessionId: agy }) }\n`);
    write(`home/.gemini/antigravity-cli/brain/${ agy }/.system_generated/logs/transcript.jsonl`, line);
    write('sessions/p-lte-fake-3.state.json', '{"event":"Stop"}\n');

    assert.equal(readOf('p-lte-fake-1').data, line);
    assert.equal(readOf('p-lte-fake-2', 'agy').data, line);
    assert.equal(readOf('p-lte-fake-3').file, '');
    // A new conversation that was given its number: what the last one's hook wrote is not its own.
    fs.mkdirSync(path.join(root, 'sessions/p-lte-fake-1'));
    assert.equal(readOf('p-lte-fake-1').file, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const importsOf = (file) => [...parse(read(file)).descriptor.script.content.matchAll(/^import\s+(\w+)?\s*,?\s*(?:\{([\s\S]*?)\})?\s*from '([^']+)';$/gm)].flatMap(([, one, many, from]) => [
  ...(one ? [[one, from]] : []), ...(many || '').split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean).map((n) => [n, from]),
]);
/** What a component imports: `given` where a test says, a stub for a component, and a function that answers nothing. */
const depsOf = (file, given) => Object.fromEntries(importsOf(file).map(([name, from]) => [name, name in given ? given[name] : (
  /\.vue$|\/ui$|PodTerminal$/.test(from) ? stub(name) : () => undefined
)]));

/** A list's split button: its face and its press. */
const UiSplitButton = {
  props: ['label', 'value'], emits: ['pick'], render() { return h('button', { 'aria-label': this.label, onClick: () => this.$emit('pick', this.value) }, this.$slots.default?.()); },
};
const UiText = { props: { as: { default: 'span' } }, render() { return h(this.as, this.$slots.default?.()); } };
const EndedConversations = compile('components/agent/EndedConversations.vue', {
  ...depsOf('components/agent/EndedConversations.vue', {}), ...ended, UiSplitButton, UiText,
});

let view = null;
let listeners = new Set();
const onConversations = (listener) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};
const tell = async(answer) => {
  listeners.forEach((one) => one(answer));
  await flush();
};
const labels = () => [...view.host.querySelectorAll('h3, button')].map((el) => el.getAttribute('aria-label') || (el.tagName === 'H3' && el.textContent.trim())).filter(Boolean);
const pressed = async(label) => {
  click([...view.host.querySelectorAll('button')].find((el) => el.getAttribute('aria-label') === label));
  await flush();
};
const open = () => view.host.querySelector('[data-stub="ConversationModal"]');
const pane = () => view.host.querySelector('[data-stub="PodTerminal"]')?.getAttribute('session') || '';

afterEach(() => {
  view?.unmount();
  view = null;
  listeners = new Set();
});

/** The phone's list of conversations, over a pod that lists `sessions` and what the tab `kept`. */
async function phoneList({ sessions = [], kept = {}, resumeLast = false, answer = null } = {}) {
  const memory = new Map(Object.entries(kept));
  const List = compile('components/GlobalConversations.vue', depsOf('components/GlobalConversations.vue', {
    ...ended,
    UiSplitButton,
    EndedConversations,
    onConversations: (listener) => {
      const stop = onConversations(listener);

      answer && listener(answer);

      return stop;
    },
    installState:          { admin: false },
    agentNow:              Vue.reactive({ agent: { state: 'up' }, now: 0, pressed: '' }),
    agentStartView:        () => null,
    agentWake:             async() => undefined,
    whenAgentUp:           (make) => make(),
    panelSessions:         async() => sessions,
    ensureAgentCredential: async() => undefined,
    readPrefs:             async() => ({}),
    arrange:               (list) => list,
    readDrawerState:       () => ({ order: [] }),
    readKept:              (key) => memory.get(key) || '',
    writeKept:             (key, value) => memory.set(key, value),
    conversationLabel:     (id) => id,
  }));

  view = mount(() => h(List, { resumeLast }));
  await flush(8);

  return memory;
}

test('the phone\'s list has them under the person\'s own, and each opens to read', async() => {
  const memory = await phoneList({ sessions: [{ id: 'agent-1', title: 'My own' }], kept: { 'conversations-last-chat': 'agent-1' } });
  const own = ['My own', 'New conversation'];

  assert.deepEqual(labels(), own, 'the pod lists none that ended');
  await tell(ANSWER);
  assert.deepEqual(labels(), [
    ...own, 'Ended with your access to Alex Fake\'s workspaces', 'Read Fix the flaky list', 'Read Conversation 4',
    'Ended when you became a viewer of Alex Fake\'s workspaces', 'Read Conversation 2', 'Ended when Bo Fake lost access', 'Read shell-list-vue',
  ]);
  await pressed('Read Conversation 2');
  assert.equal(pane(), VIEWER.id);
  assert.equal(open().getAttribute('title'), 'Conversation 2');
  assert.equal(memory.get('conversations-last-chat'), 'agent-1', 'the Assistant\'s button opens the last one that goes on');
  await tell({ conversations: [] });
  assert.equal(open(), null, 'given the workspaces again, it is one to go on with, and not one that ended');
});

test('one that was open to read is open again after a reload, and not taken for one that is gone', async() => {
  await phoneList({ sessions: [{ id: 'agent-1', title: 'My own' }], kept: { 'conversations-chat': REMOVED.id }, answer: ANSWER });
  assert.equal(pane(), REMOVED.id);
});

test('with none of their own, the list says nothing of having none beside the ones that ended', async() => {
  await phoneList({ answer: ANSWER });
  assert.doesNotMatch(view.host.textContent, /No conversations yet/);
  view.unmount();
  await phoneList();
  assert.match(view.host.textContent, /No conversations yet/);
});

test('the drawer has them on the Assistant\'s tab while it is open, and reads one in a dialog', async(t) => {
  const file = 'components/AgentPanel.vue';
  const panel = compile(file, depsOf(file, { ...ended, onConversations }));
  const template = parse(read(file)).descriptor.template.content;
  const part = (first, last) => template.slice(template.indexOf(first), template.indexOf(last, template.indexOf(first)));
  const { code, errors } = compileTemplate({
    source:          `<div>${ part('<!-- What ended with their share', '\n          </Box>\n        </Box>\n      </Tab>') }${ part('<ConversationModal\n      v-if="!narrow', '\n    <UiNoticeRow\n      v-if="quietLine && !byId') }</div>`,
    filename:        'AgentPanel.vue',
    id:              'panel',
    compilerOptions: { mode: 'function' },
  });
  const state = Vue.reactive({
    ended: [], reading: '', narrow: false, refused: false, agentBody: null, agentNow: {}, statesTimer: null,
  });

  assert.deepEqual(errors, []);
  for (const name of ['startPolling', 'stopPolling']) {
    state[name] = panel.methods[name].bind(state);
  }
  // Its timer would keep the run from ending when something above the drawer's close fails.
  t.after(() => state.stopPolling());
  view = mount(() => h({
    components: { Box: stub('Box'), ConversationModal: stub('ConversationModal'), AgentStateBody: stub('AgentStateBody'), PodTerminal: stub('PodTerminal'), EndedConversations },
    setup:      () => Vue.toRefs(state),
    computed:   { readingSession: panel.computed.readingSession },
    methods:    { agentPick() {} },
    // eslint-disable-next-line no-new-func
    render:     new Function('Vue', code)(Vue),
  }));
  await tell(ANSWER);
  assert.deepEqual(labels(), [], 'a drawer nobody opened listens to nothing');
  state.startPolling();
  await tell(ANSWER);
  assert.equal(labels().length, 7);
  await pressed('Read Fix the flaky list');
  assert.equal(pane(), REMOVED.id);
  state.stopPolling();
  await flush();
  assert.equal(open(), null, 'and it is not up again when the drawer next opens');
  assert.equal(listeners.size, 0);
  // Their agent is not theirs to open any more, and it is what reads the transcripts.
  state.refused = true;
  await flush();
  assert.deepEqual(labels(), []);
});

test('one last seen as its terminal is shown as its chat, and no terminal is asked for', async() => {
  const file = 'components/PodTerminal.vue';
  // eslint-disable-next-line no-new-func
  const viewKey = new Function(`${ /^const VIEW_KEY = .*$/m.exec(read(file))[0] }\nreturn VIEW_KEY;`)();
  const asked = [];
  const paneOf = async(record) => {
    const ChatPane = stub('ChatPane');
    const Pane = compile(file, depsOf(file, {
      ChatPane,
      conversationLaunch:  () => ({ adapter: '' }),
      heardConversations:  async() => ({ conversations: [record] }),
      conversationMachine: () => '',
      sessionCommand:      () => [],
      onConversationFocus: () => () => {},
    }), read(file).replace(/^import '[^']+';$/gm, ''));

    for (const name of ['setupTerminal', 'attachTerminal']) {
      Pane.methods[name] = async() => asked.push(name);
    }
    // Nothing here has a size to measure.
    Pane.methods.settleFits = () => {};
    localStorage.setItem(viewKey(record.id), 'terminal');
    view = mount(() => h(Pane, { session: record.id }));
    await flush(8);
    const shown = view.host.querySelector('[data-stub="ChatPane"]');

    return { chat: !!shown, adapter: shown?.getAttribute('adapter') };
  };

  assert.deepEqual(await paneOf({ ...REMOVED, adapter: 'stream-json' }), { chat: true, adapter: '' });
  assert.deepEqual(asked, []);
  view.unmount();
  assert.equal((await paneOf({ id: 'p-lte-fake-1' })).chat, false, 'one that goes on is where it was last seen');
  assert.deepEqual(asked, ['setupTerminal', 'attachTerminal']);
});
