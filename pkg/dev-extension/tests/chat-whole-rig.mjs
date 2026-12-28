// chat-conversation.ts whole and mounted, over the real Vue and its real .mjs modules, with only what reaches outside the
// page standing in: the calls to dev-api and the pod, recorded in `rig.calls` and answered by `rig.on`, and the socket.
// Unlike the sliced rigs nothing of the composable is left out, so a test can open a chat, use it and leave it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

import { markers } from '../chat-frames.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VUE = import.meta.resolve('vue');
export const ID = 'conv-fake-1';

// Vue's DOM runtime reads a document when it loads, so the DOM comes first.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rancher.test/dashboard', pretendToBeVisual: true });

for (const name of ['window', 'document', 'Element', 'SVGElement', 'localStorage', 'sessionStorage', 'CustomEvent']) {
  globalThis[name] = name === 'window' ? dom.window : dom.window[name];
}

/** What each outside call answers when a test says nothing: what the real one says with nothing to say. */
const ANSWERS = {
  renderMarkdown:        (t) => String(t || ''),
  renderPlain:           (t) => String(t || ''),
  linkPaths:             (t) => String(t || ''),
  toolSummary:           () => '',
  projectKey:            (p) => String(p || '').replace(/[/.]/g, '-'),
  agentsFrom:            () => [],
  noteFrom:              () => null,
  parseTranscript:       () => [],
  typeIntoConversation:  async() => 'SENT',
  startConversationPane: async() => '',
  readConversationPlace: async() => ({ text: '', ready: true }),
  conversationChatUrl:   (id, query) => `wss://rancher.test/chat/${ id }?${ query }`,
  conversationBorn:      () => 0,
  conversationLaunch:    () => null,
  startedAdapter:        () => '',
  // room.ts's stream: `rig.room(doc)` is a reading of GET /capacity, null a dev-api without it.
  watch:                 (path, onValue) => { rig.room = onValue; return () => {}; },
  nudge:                 () => {},
  parseMcpList:          () => [],
  isSafeOptionValue:     () => true,
  noOptions:             () => ({ read: false, failed: false, models: [], efforts: [], model: '', modelSource: '', effort: '', modelEfforts: {} }),
  parseOptions:          () => null,
  imagePathFor:          (dir, name) => `${ dir }/${ name }`,
  kubectlPrefix:         () => [],
  sessionCommand:        (id, mode = 'claude') => ['/seed/shell.sh', id, '', '', mode],
  resolveAgentPodName:   async() => 'agent-0',
  currentOwner:          async() => 'u-fake',
  devFetch:              async() => ({ ok: false, status: 503, json: async() => ({}), text: async() => '' }),
};
const VALUES = { DEV_API: '"https://rancher.test/dev-api"', SIGNIN_PREVIEW: '""', PodStateUnavailable: 'class extends Error {}' };

export const rig = {
  calls: [], on: {}, sockets: [], listeners: new Set(), list: null,
};

/** A stand-in called: recorded, and answered by the test's own (`rig.on`) or the default above. */
rig.call = (name, args) => {
  rig.calls.push([name, ...args]);

  return (rig.on[name] || ANSWERS[name] || (async() => undefined))(...args);
};
globalThis.__chatWhole = rig;

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    rig.sockets.push(this);
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  say(frame) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  send(raw) {
    const msg = JSON.parse(raw);

    this.sent.push(msg);
    const reply = msg.cmd && (rig.on.command || (() => ({ ok: true })))(msg);

    if (reply) {
      queueMicrotask(() => this.say({ kind: 'adapter_ack', cmd: msg.cmd, cmdId: msg.cmdId, ...reply }));
    }
  }

  close(code = 1000) {
    if (this.readyState !== 3) {
      this.readyState = 3;
      this.closed = code;
    }
  }
}
globalThis.WebSocket = FakeSocket;

let loaded = null;

async function load() {
  if (loaded) {
    return loaded;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-whole-'));
  const standIns = path.join(dir, 'stand-ins.mjs');
  const names = new Set();
  // Its own code too: what its adapter says, what it draws of its transcript, the line a new conversation waits in, and the reading that goes by.
  const whole = ['./chat-adapter', './chat-line', './chat-turns', './room'];
  const source = (file) => fs.readFileSync(path.join(PKG, `${ file }.ts`), 'utf8').replace(/import\('\.\/workspace-service'\)/g, () => {
    const called = ['workspaceStart', 'setWorkspaceRunningVia'].map((n) => `${ n }: (...args) => globalThis.__chatWhole.call('${ n }', args)`);

    return `Promise.resolve({ ${ called.join(', ') } })`;
  }).replace(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)';$/gm, (all, typeOnly, what, from) => {
    if (typeOnly) {
      return '';
    }
    const at = from === 'vue' ? VUE : pathToFileURL(from.endsWith('.mjs') ? path.join(PKG, from) : (whole.includes(from) ? path.join(dir, `${ from }.ts`) : standIns)).href;
    const plain = what.replace(/\btype\s+\w+\s*,?/g, '');

    if (at === pathToFileURL(standIns).href) {
      plain.replace(/[{}\s]/g, '').split(',').filter(Boolean).forEach((n) => names.add(n));
    }

    return `import ${ plain } from ${ JSON.stringify(at) };`;
  });

  for (const file of ['./chat-conversation', ...whole]) {
    fs.writeFileSync(path.join(dir, `${ file }.ts`), source(file));
  }
  fs.writeFileSync(standIns, [
    'const rig = globalThis.__chatWhole;',
    ...[...names].filter((n) => n !== 'onConversations').map((n) => `export const ${ n } = ${ VALUES[n] || `(...args) => rig.call('${ n }', args)` };`),
    // As conversations.ts: the list held now is handed over at once, inside the call.
    'export const onConversations = (listener) => { rig.listeners.add(listener); if (rig.list) { listener(rig.list); } return () => rig.listeners.delete(listener); };',
  ].join('\n'));
  try {
    loaded = { mod: await import(pathToFileURL(path.join(dir, 'chat-conversation.ts')).href), vue: await import(VUE) };
    rig.line = await import(pathToFileURL(path.join(dir, 'chat-line.ts')).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return loaded;
}

/** One read of a terminal's chat as agents-api answers it: the pane's screen, and the transcript's lines. */
export function readAnswer(url, { screen = '', entries = [], hook = null } = {}) {
  const at = new URLSearchParams(url.split('?')[1]);
  const m = markers(at.get('n'));
  const data = entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
  const off = Number(at.get('off')) || 0;

  return [
    `${ m.file }/home/.claude/projects/fake/a.jsonl`, `${ m.size } ${ data.length }`, `${ m.from } ${ off }`,
    ...(data.length > off ? [m.data, data.slice(off), m.endData] : []),
    ...(hook ? [m.hook, JSON.stringify(hook), m.endHook] : []),
    `${ m.alive } 1`, m.pane, screen,
  ].join('\n');
}

const realSet = globalThis.setTimeout;
const realNow = Date.now;
let ahead = 0;

/** Let what is queued run, timers and all: each of the page's waits takes a hundredth of its time here. */
export const settle = (ms = 40) => new Promise((resolve) => {
  realSet(resolve, ms);
});
/** The clock moved on by `ms`, for what is measured by the time and not by a timer. */
export const later = (ms) => {
  ahead += ms;
};

/**
 * One chat, mounted as a component's is. `leave()` unmounts it, `move(id)` shows another conversation in it. `again`:
 * one more view beside those already open or closed, with what the rig has recorded and answers left as it is.
 */
export async function openChat({ id = ID, source = {}, list = null, on = {}, again = false } = {}) {
  const { mod, vue } = await load();

  if (!again) {
    rig.calls.length = 0;
    rig.sockets.length = 0;
    rig.on = on;
    rig.list = list;
    ahead = 0;
  }
  Date.now = () => realNow() + ahead;
  globalThis.setTimeout = (fn, ms = 0, ...rest) => realSet(fn, ms / 100, ...rest);
  let chat = null;
  const session = vue.ref(id);
  const app = vue.createApp({
    setup() {
      chat = mod.useConversation(() => ({
        session: session.value, namespace: 'dev-agents', container: 'agent', mode: 'claude', ...source,
      }));

      return () => null;
    },
  });
  const host = document.createElement('div');

  app.config.warnHandler = () => {};
  document.body.appendChild(host);
  app.mount(host);
  let open = true;
  const leave = () => {
    if (open) {
      open = false;
      app.unmount();
      host.remove();
    }
  };

  return {
    chat, leave, move(id) {
      session.value = id;
    },
    // Its sockets drop too, so that what a closed view still had on its way is over before the next test reads what is kept.
    async done() {
      leave();
      for (const socket of rig.sockets.filter((one) => one.readyState !== 3)) {
        socket.readyState = 3;
        socket.onclose?.({ code: 1006 });
      }
      await settle();
      globalThis.setTimeout = realSet;
      Date.now = realNow;
      localStorage.clear();
    },
  };
}

export const calls = (name) => rig.calls.filter((c) => c[0] === name).map((c) => c.slice(1));
/** What this browser keeps for the conversation: its messages on their way, and the draft. */
export const kept = (id = ID) => {
  const read = (key) => Object.entries(localStorage).filter(([k]) => k.startsWith(key)).map(([, v]) => JSON.parse(v)[id]).find(Boolean);

  return { pending: (read('mc-chat.pending') || []).map((p) => p.text), draft: read('mc-chat.drafts')?.text || '' };
};
