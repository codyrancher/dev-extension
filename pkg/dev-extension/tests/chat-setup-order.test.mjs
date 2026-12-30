// The composable's setup run whole, in its own order, with Vue's own reactivity (N=2's blank chat, 2026-12-17).
//
// 0.3.10002 drew every chat view blank: `useConversation`'s setup subscribed to dev-api's list with `onConversations`,
// which calls a listener at once when the list is already loaded (conversations.ts), and the listener reached a
// `const` declared further down the setup: "Cannot access 'qo' before initialization". The page rig cuts the module
// into pieces and puts them back in an order of its own, with a `watch` that runs nothing, so it never saw the order.
// This runs chat-conversation.ts as it is, top to bottom, with its parts chat-adapter.ts and chat-turns.ts: their .mjs imports are the real
// modules, Vue is the real Vue (a getter is read when its watch is made, an immediate watch runs at once),
// `onConversations` fires at once when the list is loaded as the real one does, and the other TypeScript modules are
// stand-ins that answer the way theirs do when nothing has been read yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The composable, and its parts. */
const FILES = Object.fromEntries(['./chat-conversation', './chat-adapter', './chat-turns'].map((name) => [name, fs.readFileSync(path.join(PKG, `${ name }.ts`), 'utf8')]));
const SOURCE = FILES['./chat-conversation'];
const VUE = import.meta.resolve('vue');

// The browser the setup runs in: Vue's DOM runtime reads a document when it loads, so the DOM comes first.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rancher.test/dashboard' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;

/** The stand-in TypeScript modules: each name answers as the real one does with nothing read yet. */
const STAND_INS = `
import { computed, ref } from ${ JSON.stringify(VUE) };
export const rig = globalThis.__setupRig;
const none = () => undefined;
export const parseTranscript = () => ({ messages: [], agents: [], notes: [] });
export const renderMarkdown = (t) => String(t || '');
export const renderPlain = (t) => String(t || '');
export const linkPaths = (t) => String(t || '');
export const toolSummary = () => '';
export const projectKey = (p) => String(p || '');
export const agentsFrom = () => [];
export const noteFrom = () => null;
export const notePageStream = none;
export const podStateText = async () => '';
export class PodStateUnavailable extends Error {}
export const startConversationPane = async () => ({});
export const typeIntoConversation = async () => ({});
export const pressConversationKeys = async () => ({});
export const readConversationPlace = async () => ({ text: '', ready: true });
export const conversationReady = async () => false;
export const setConversationThinking = async () => ({});
export const writeConversationImage = async () => '';
export const writeConversationAttachment = async () => '';
export const conversationChatUrl = (id) => 'wss://rancher.test/chat/' + id;
export const conversationsHeard = rig.heard;
export function onConversations(listener) {
  rig.listeners.add(listener);
  // As conversations.ts: the list held now, at once.
  if (rig.heard.answer) { listener(rig.heard.answer); }
  return () => rig.listeners.delete(listener);
}
export const conversationBorn = () => 0;
export const conversationLaunch = () => null;
export const restConversation = async () => ({});
export const startedAdapter = () => '';
export const startInLine = async () => ({});
// As chat-line.ts: its immediate watch reads what the chat handed over inside the call, with nothing waiting.
export function useChatLine({ id, row, own, pending }) {
  void [id.value, row.value, own.value, pending.value.length];
  return { line: computed(() => null), out: computed(() => null), waits: computed(() => false), say: none, settle: none };
}
export function useChatKept({ id, row, own, atRest, said }) {
  void [id.value, row.value, own.value, atRest.value, said.value];
  return { kept: ref([]), line: computed(() => null), words: computed(() => ''), holds: computed(() => false), settle: none, heard: none };
}
export const useWorkspaceWake = () => ({ words: computed(() => ''), sent: async () => {} });
export const parseMcpList = () => [];
export const isSafeOptionValue = () => true;
export const noOptions = () => ({ read: false, failed: false, models: [], efforts: [], model: '', modelSource: '', effort: '', modelEfforts: {} });
export const parseOptions = () => null;
export const podExecOnce = async () => '';
export const statPodPath = async () => null;
export const readPodFileBase64 = async () => '';
export const listPodDir = async () => [];
export const imagePathFor = (d, n) => d + '/' + n;
export const kubectlPrefix = () => [];
export const fitImage = async (b) => b;
export const sessionCommand = (id, mode = 'claude') => ['/seed/shell.sh', id, '', '', mode];
export const resolveAgentPodName = async () => 'agent-0';
export const currentOwner = () => 'u-fake';
export const DEV_API = 'https://rancher.test/dev-api';
export const devFetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
export const taskDone = none;
export const agentSignedInAt = () => 0;
export const askAgentSignin = async () => ({});
export const signinAsk = { open: false };
export const SIGNIN_PREVIEW = '';
`;

let built = null;

/** FILES with their imports pointed at the real .mjs modules, the real Vue, each other, and the stand-ins. */
async function load() {
  if (built) {
    return built;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-setup-order-'));
  const standIns = path.join(dir, 'stand-ins.mjs');

  fs.writeFileSync(standIns, STAND_INS);
  const pointed = (source) => source.replace(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)';$/gm, (whole, typeOnly, what, from) => {
    if (typeOnly) {
      return '';
    }
    if (from === 'vue') {
      return `import ${ what } from ${ JSON.stringify(VUE) };`;
    }
    if (from.endsWith('.mjs')) {
      return `import ${ what } from ${ JSON.stringify(pathToFileURL(path.join(PKG, from)).href) };`;
    }

    return `import ${ what.replace(/\btype\s+\w+\s*,?/g, '') } from ${ JSON.stringify(pathToFileURL(FILES[from] ? path.join(dir, `${ from }.ts`) : standIns).href) };`;
  });

  for (const [name, source] of Object.entries(FILES)) {
    fs.writeFileSync(path.join(dir, `${ name }.ts`), pointed(source));
  }
  globalThis.__setupRig = { heard: { answer: null }, listeners: new Set() };
  built = { mod: await import(pathToFileURL(path.join(dir, 'chat-conversation.ts')).href), vue: await import(VUE), rig: globalThis.__setupRig };

  return built;
}

/** A list as dev-api sends it, with this conversation in it. */
const LISTED = (cli, adapter) => ({
  conversations: [{
    id: 'conv-fake-1', cli, owner: 'u-fake', ...(adapter ? { adapter } : {}), state: 'idle',
  }],
});

/**
 * The setup run once as a component's is: mounted in an app, so its onMounted runs, then unmounted, so its
 * onBeforeUnmount does. An error in the setup goes to the app's handler, as on the page, where it leaves the view
 * blank. Timers are held, and what was started is let settle before the unmount.
 */
async function setUp({ listed = null, source = {} } = {}) {
  const { mod, vue, rig } = await load();

  rig.heard.answer = listed;
  const realSet = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const failures = [];
  let conversation = null;

  globalThis.setTimeout = () => 0;
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  const late = (e) => failures.push(e);

  process.on('unhandledRejection', late);
  try {
    const app = vue.createApp({
      setup() {
        conversation = mod.useConversation(() => ({
          session: 'conv-fake-1', namespace: 'dev-agents', container: 'agent', mode: 'claude', ...source,
        }));

        return () => null;
      },
    });

    app.config.errorHandler = (e) => failures.push(e);
    app.config.warnHandler = () => {};
    const host = document.createElement('div');

    document.body.appendChild(host);
    app.mount(host);
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    app.unmount();
    host.remove();
  } catch (e) {
    failures.push(e);
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.setInterval = realInterval;
    globalThis.clearInterval = realClear;
    process.off('unhandledRejection', late);
  }

  return { conversation, thrown: failures[0] || null, listeners: rig.listeners.size };
}

const CASES = [
  ['a structured claude chat, the list loaded', { listed: LISTED('claude', 'stream-json'), source: { adapter: 'stream-json' } }],
  ['a structured agy chat, the list loaded', { listed: LISTED('agy', 'acp'), source: { mode: 'agy', adapter: 'acp' } }],
  ['a tmux claude chat, the list loaded', { listed: LISTED('claude'), source: { adapter: 'tmux' } }],
  ['a tmux agy chat, the list loaded', { listed: LISTED('agy'), source: { mode: 'agy' } }],
  ['a structured chat, the list not loaded yet', { listed: null, source: { adapter: 'stream-json' } }],
  ['a tmux chat, the list not loaded yet', { listed: null, source: {} }],
  ['a chat not reading yet (enabled false), the list loaded', { listed: LISTED('claude', 'stream-json'), source: { adapter: 'stream-json', enabled: false } }],
  ['a pod pane, not a conversation, the list loaded', { listed: LISTED('claude'), source: { session: '', command: ['bash', '-l'] } }],
];

for (const [name, opts] of CASES) {
  test(`setup runs whole, in its own order: ${ name }`, async() => {
    const { conversation, thrown } = await setUp(opts);

    assert.equal(thrown, null, `setup threw: ${ thrown && thrown.stack }`);
    assert.equal(typeof conversation?.send, 'function', 'the conversation came back');
  });
}

test('the list loaded before the chat: heard in the setup, and let go of at the unmount', async() => {
  const { conversation, thrown, listeners } = await setUp({ listed: LISTED('agy', 'acp'), source: { mode: 'claude', adapter: 'acp' } });

  assert.equal(thrown, null);
  assert.equal(conversation.cli.value, 'agy', 'the CLI from the list it found loaded, over the host\'s word');
  assert.equal(listeners, 0, 'unsubscribed when it went');
});

test('what can call back during the setup comes after every const and let of it, so it never reaches one not made yet', () => {
  const start = SOURCE.indexOf('export function useConversation(');
  const lines = SOURCE.slice(start, SOURCE.indexOf('\n}\n', start)).split('\n');
  // A statement of the setup's own, from its first line to the line that closes it at the same depth.
  const statementAt = (i) => {
    let end = i;

    while (end < lines.length && !/^ {2}\S.*;$/.test(lines[end]) && !/^ {2}\}.*\);$/.test(lines[end])) {
      end++;
    }

    return lines.slice(i, end + 1).join('\n');
  };
  // onConversations hands a loaded list over inside the call; an immediate watch runs inside its own.
  const callsBack = lines
    .map((line, i) => (/^ {2}(?:const \w+ = )?(?:onConversations|watchEffect)\(/.test(line)
      || (/^ {2}watch\(/.test(line) && /immediate: true/.test(statementAt(i))) ? i : -1))
    .filter((i) => i >= 0);

  assert.ok(callsBack.length >= 2, 'the list subscription and the immediate watch of `enabled` are found');
  const first = Math.min(...callsBack);
  const later = lines.slice(first + 1).filter((line) => /^ {2}(?:const|let|var|class) /.test(line));

  assert.deepEqual(later, [], `declared after the first thing that can call back (${ lines[first].trim() })`);
});

test('a held first message is drawn: in the turns the transcript walks, though not yet in `messages` (round 7c finding 1)', async() => {
  const { mod, vue } = await load();
  const realSet = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  let conversation = null;

  globalThis.setTimeout = () => 0;
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  const host = document.createElement('div');
  const app = vue.createApp({
    setup() {
      conversation = mod.useConversation(() => ({
        session: 'conv-fake-1', namespace: 'dev-agents', container: 'agent', mode: 'claude', adapter: 'stream-json',
      }));

      return () => null;
    },
  });

  app.config.warnHandler = () => {};
  try {
    document.body.appendChild(host);
    app.mount(host);
    await vue.nextTick();
    assert.deepEqual(conversation.turns.value, [], 'nothing drawn: the empty line has its place');
    // As send() keeps one the socket has not taken yet.
    conversation.pending.value = [{
      key: 'pending-fake-1', role: 'user', text: 'the first message', tools: [], thinking: '', images: [], at: new Date().toISOString(), queued: true, sentAt: Date.now(), structured: true, held: true,
    }];
    await vue.nextTick();
    assert.equal(conversation.messages.value.length, 0, 'not a turn of the conversation yet');
    assert.deepEqual(conversation.turns.value.map((t) => t.text), ['the first message'], 'but drawn, so the empty line is not');
  } finally {
    app.unmount();
    host.remove();
    globalThis.setTimeout = realSet;
    globalThis.setInterval = realInterval;
    globalThis.clearInterval = realClear;
  }
});
