// Machines P1, step C1 (designs/machines/screens-s1.md, sections 8 to 10): a machine workspace's page, + New with
// Terminal, and a terminal tab, MachineTerminal on PodTerminal over the tab's own socket. Each SFC is compiled and
// mounted in jsdom with its imports handed in (sfc-mount-rig.mjs). Criteria: N1-N3 (Terminal), W3, W4, W6, T2, T3, T6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, flush, click, read, stub,
} from './sfc-mount-rig.mjs';
import * as words from '../machine-words.mjs';
import {
  machinePageActions, machinePageEmpty, machineTerminalBox, machineTerminalCloseQuestion,
} from '../machine-workspace-page.mjs';
import { MACHINE_NEW_CHOICES } from '../agent-clis.mjs';
import { terminalRetry, terminalStatus, TERMINAL_RETRY_MS } from '../terminal-socket.mjs';

const { h } = Vue;

/** A machine as the page holds it (GET /me/machines whole); neutral names throughout. */
const machine = (extra = {}) => ({
  id:         'k3x9q2m7ab',
  name:       'home',
  host:       'home.invalid',
  port:       22,
  user:       'dev',
  signIn:     'key',
  pinned:     { type: 'ssh-ed25519', fingerprint: 'SHA256:9fK2bQ7nT0yLmZpW4sXa71mZcVq1Wq1c' },
  state:      'connected',
  detail:     {},
  tools:      { tmux: '3.3a', claude: false, agy: false },
  made:       '2026-12-20T10:00:00.000Z',
  workspaces: [],
  ...extra,
});

const terminal = (tab, title, extra = {}) => ({
  tab, title, made: '2026-12-21T09:00:00.000Z', ...extra,
});

// ── The page's words (sections 8 and 9) ───────────────────────────────────────────────────────────────────────────

test('the page action is Open <machine> unless the machine needs a fix, which is the face, primary', () => {
  const row = (m) => {
    const a = machinePageActions(m);

    return [a.face.id, a.face.label, a.fix, a.caret.map((r) => (r.divider ? '—' : r.label))];
  };
  const remove = 'Remove the workspace…';

  assert.deepEqual(row(machine()), ['open', 'Open home', false, ['Check again', '—', remove]]);
  assert.deepEqual(row(machine({ state: 'connecting' })), ['open', 'Open home', false, ['—', remove]], 'no Check again while connecting');
  assert.deepEqual(row(machine({ state: 'password-refused', detail: { prompt: 'Verification code:' } })), ['open', 'Open home', false, ['Check again', '—', remove]]);
  assert.deepEqual(row(machine({ state: 'key-refused' })), ['key', 'Add the key line', true, ['Check again', 'Open home', '—', remove]]);
  assert.deepEqual(row(machine({ state: 'password-refused' })), ['password', 'Enter the new password', true, ['Check again', 'Open home', '—', remove]]);
  assert.deepEqual(row(machine({ state: 'host-key-changed' })), ['compare', 'Compare the keys', true, ['Check again', 'Open home', '—', remove]]);
  assert.deepEqual(row(machine({ state: 'unreachable' })), ['check', 'Check again', true, ['Open home', '—', remove]]);
  assert.equal(machinePageActions(machine()).caret.at(-1).danger, true);
});

test('with nothing open, the body says where a terminal opens and from what', () => {
  assert.deepEqual(machinePageEmpty(machine(), '~/home-server'), {
    title: 'Nothing open yet', text: 'Open a terminal on home, in ~/home-server, from New.',
  });
});

test('+ New offers Terminal alone in P1a, so its split has no caret (N1)', () => {
  assert.deepEqual(MACHINE_NEW_CHOICES.map((c) => [c.id, c.label, c.icon]), [['terminal', 'Terminal', 'icon-terminal']]);
});

test('closing a tab asks only when a program other than the shell runs in it (T5)', () => {
  assert.equal(machineTerminalCloseQuestion(terminal('a1', 'Terminal 1')), null);
  assert.deepEqual(machineTerminalCloseQuestion(terminal('a2', 'Terminal 2', { running: 'top' })), {
    title: 'Close Terminal 2?', message: 'top is still running in it. Closing the tab ends it.', confirmLabel: 'Close', danger: true,
  });
  assert.equal(machineTerminalCloseQuestion(terminal('a2', 'Terminal 2', { running: true })).message, 'A program is still running in it. Closing the tab ends it.');
});

// ── A terminal's box (section 10) ─────────────────────────────────────────────────────────────────────────────────

const wait = (message) => terminalStatus({ message, code: 503, reason: 'ServiceUnavailable', retryAfterSeconds: 2 });
const refused = (message) => terminalStatus({ message, code: 409, reason: 'Refused' });

test('the box says each state of section 10 in its token, with its button', () => {
  const box = (m, report, extra = {}) => {
    const b = machineTerminalBox({ machine: m, report, ...extra });

    return b && [b.text, b.tone, Boolean(b.spinner), b.button || '', b.action || ''];
  };
  const home = machine();

  assert.deepEqual(box(home, { state: 'connecting' }), ['Connecting to home…', 'waiting', true, '', '']);
  assert.equal(box(home, { state: 'open' }), null, 'open: no box');
  assert.deepEqual(box(machine({ tools: { tmux: false } }), { state: 'open' }, { tmux: false }), ['No tmux on home: this terminal ends if the connection drops.', 'muted', false, '', '']);
  assert.equal(box(machine({ tools: { tmux: false } }), { state: 'open' }, { tmux: false, typed: true }), null, 'until the first key');
  assert.deepEqual(box(home, { state: 'connecting', retrying: true, drawn: true }), ['Reconnecting to home…', 'waiting', true, '', '']);
  assert.deepEqual(box(home, { state: 'connecting', retrying: true }), ['Connecting to home…', 'waiting', true, '', ''], 'a first connect that waits is still connecting');
  assert.deepEqual(box(home, { state: 'closed', gaveUp: true, drawn: true }), ['Lost the connection to home.', 'attention', false, 'Reconnect', 'reconnect']);
  assert.deepEqual(box(machine({ state: 'unreachable' }), { state: 'connecting', retrying: true }), ['No answer from home.', 'attention', false, 'Reconnect', 'reconnect']);
  assert.deepEqual(box(machine({ state: 'key-refused' }), { state: 'closed', status: refused('x') }), ['home refused the key.', 'error', false, 'Add the key line', 'key']);
  assert.deepEqual(box(machine({ state: 'password-refused' }), { state: 'closed', status: refused('x') }), ['home refused the password.', 'error', false, 'Enter the new password', 'password']);
  assert.deepEqual(box(machine({ state: 'host-key-changed' }), { state: 'closed', status: refused('x') }), ["home's host key changed.", 'error', false, 'Compare the keys', 'compare']);
  assert.deepEqual(box(home, { state: 'closed', status: refused('The machine refused its password: enter it again on its card.') }),
    ['The machine refused its password: enter it again on its card.', 'error', false, 'Open home', 'open'], 'a machine read before the refusal: agents-api\'s words');
  assert.deepEqual(box(home, { state: 'closed', status: terminalStatus({ message: 'The connection to the machine dropped, and with no tmux there the shell ended with it.', exitCode: 255 }) }),
    ['This terminal ended when the connection dropped.', 'muted', false, 'Open a new shell', 'reconnect']);
  assert.deepEqual(box(home, { state: 'closed', status: terminalStatus({ ok: true }) }), ['The shell exited.', 'muted', false, 'Open a new shell', 'reconnect']);
  assert.deepEqual(box(home, { state: 'closed', status: terminalStatus({ message: 'command terminated with non-zero exit code', exitCode: 2 }) }),
    ['The shell exited.', 'muted', false, 'Open a new shell', 'reconnect']);
  assert.deepEqual(box(home, { state: 'closed', status: terminalStatus({ message: 'Too many terminals', code: 429, reason: 'Refused' }) }),
    ['Too many terminals', 'error', false, 'Reconnect', 'reconnect']);
});

test('a refusal opens its socket only to say why: open with a Status is never "no box"', () => {
  // dev-api answers the upgrade, sends the Status, then closes (server.mjs, refuseTerminal).
  assert.deepEqual(machineTerminalBox({ machine: machine(), report: { state: 'open', status: wait('Connecting to the machine; trying again.') } }),
    { text: 'Connecting to home…', tone: 'waiting', spinner: true }, 'a wait is a wait from its first frame');
  assert.equal(machineTerminalBox({ machine: machine({ state: 'key-refused' }), report: { state: 'open', status: refused('x') } }).text, 'home refused the key.');
});

// ── PodTerminal on a host's socket ────────────────────────────────────────────────────────────────────────────────

const EVENTS = {
  EVENT_CONNECTED: 'connected', EVENT_CONNECTING: 'connecting', EVENT_DISCONNECTED: 'disconnected', EVENT_MESSAGE: 'message', EVENT_CONNECT_ERROR: 'connect_error',
};
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

function podTerminal() {
  const calls = {
    located: 0, sockets: [], probes: 0, heard: 0, attached: 0,
  };

  class Socket {
    constructor(url) {
      this.url = url;
      this.handlers = {};
      this.sent = [];
      calls.sockets.push(this);
      // The shell's Socket is an EventTarget, which Vue's data leaves as it is; the pane compares it by identity.
      Vue.markRaw(this);
    }

    addEventListener(event, fn) {
      (this.handlers[event] ||= []).push(fn);
    }

    emit(event, detail = {}) {
      (this.handlers[event] || []).forEach((fn) => fn({ detail }));
    }

    connect() {
      this.connecting = true;
    }

    send(frame) {
      this.sent.push(frame);
    }

    disconnect() {
      this.gone = true;
    }
  }
  const named = {
    Socket,
    ...EVENTS,
    terminalRetry,
    base64Encode:             b64,
    base64Decode:             (text) => Buffer.from(text, 'base64').toString('utf8'),
    AGENT_NS:                 'agents',
    AGENT_CONTAINER:          'agent',
    IMAGE_MAX:                1,
    kubectlPrefix:            () => [],
    sessionCommand:           () => ['/seed/shell.sh', 'c-1'],
    conversationLaunch:       () => null,
    heardConversations:       async() => {
      calls.heard++;

      return null;
    },
    conversationTerminalUrl:  (id, mode, size, road) => `conversation:${ id }:${ road }`,
    uiAggStreamProbe:         async() => {
      calls.probes++;

      return { absent: false };
    },
    takeConversationFocus:    () => false,
    onConversationFocus:      () => () => {},
    pageTerminalTheme:        () => ({}),
    watchTerminalTheme:       () => () => {},
    CONVERSATION_HEAD:        Symbol('head'),
    CONVERSATION_VIEWS:       [],
    isConversationId:         () => true,
    allHash:                  async(o) => o,
  };
  const source = read('components/PodTerminal.vue').replace("import '@xterm/xterm/css/xterm.css';", '');
  const names = [...source.matchAll(/^import[\s\S]*?from '[^']+';$/gm)].flatMap(([line]) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const head = /^import\s+(\w+)/.exec(line);

    return [...(head ? [head[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim()).filter(Boolean) : [])];
  });
  const deps = Object.fromEntries(names.map((n) => [n, n in named ? named[n] : /^[A-Z]/.test(n) ? stub(n) : () => null]));
  const Pod = compile('components/PodTerminal.vue', deps, source);
  // No xterm in jsdom: the pane is mounted without its terminal, which none of this needs.
  const Bare = {
    ...Pod, mounted() {}, beforeUnmount() {}, methods: { ...Pod.methods, locatePod: async() => (calls.located++, null) },
  };
  // Its own mount and unmount, with what needs a real terminal or a laid-out page left out.
  const Mounted = {
    ...Pod,
    methods: {
      ...Pod.methods,
      locatePod:        async() => (calls.located++, null),
      setupTerminal:    async() => {},
      attachTerminal() {
        calls.attached++;
      },
      settleFits() {},
      onViewportResize() {},
      takeFocus() {},
    },
  };

  return { Bare, Mounted, calls };
}

function mountPod(props, { own = false } = {}) {
  const { Bare: Plain, Mounted, calls } = podTerminal();
  const Bare = own ? Mounted : Plain;
  const holder = Vue.ref(null);
  const heard = { report: [], typed: 0, box: 0, state: [] };
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(Bare, {
      ref:          holder,
      ...props,
      onReport:     (r) => heard.report.push(r),
      onTyped:      () => heard.typed++,
      'onBox-action': () => heard.box++,
      onState:      (s) => heard.state.push(s),
    }),
  });

  app.mount(host);

  return {
    calls, heard, host, vm: () => holder.value, unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('a host socket opens its own address, with no pod to find, and no chat beside it', async(t) => {
  const asked = [];
  const p = mountPod({ session: 'machine:home-server:a1', socketUrl: (size, road) => (asked.push([size, road]), `ws://machine/${ road }`) });

  t.after(p.unmount);
  const vm = p.vm();

  assert.equal(vm.view, 'terminal');
  assert.equal(vm.showViewSwitch, false);
  await vm.connectWhenPodIsUp();
  assert.equal(p.calls.located, 0, 'no pod is looked for');
  assert.equal(p.calls.sockets.length, 1);
  assert.equal(p.calls.sockets[0].url, 'ws://machine/ui-aggregator-api');
  assert.deepEqual(asked, [[{}, 'ui-aggregator-api']]);
  assert.equal(vm.agentConversation(), '', 'not a conversation of the agent pod');
});

test('a host\'s terminal reads no conversation record on mount, and attaches at once', async(t) => {
  // The rig's window has no animation frames; the pane cancels one as it goes.
  globalThis.cancelAnimationFrame ||= () => {};
  const host = mountPod({ session: 'machine:home-server:a1', socketUrl: () => 'ws://machine' }, { own: true });
  const pod = mountPod({ session: 'c-1' }, { own: true });

  t.after(() => {
    host.unmount();
    pod.unmount();
  });
  await flush(8);
  assert.equal(host.calls.heard, 0);
  assert.equal(host.calls.attached, 1);
  assert.equal(pod.calls.heard, 1, 'a conversation still reads its record');
});

test('a pod conversation\'s terminal still opens its conversation\'s socket', async(t) => {
  const p = mountPod({ session: 'c-1' });

  t.after(p.unmount);
  p.vm().connect({});
  assert.equal(p.calls.sockets[0].url, 'conversation:c-1:ui-aggregator-api');
});

test('the report says open, the Status heard, a wait being asked again, output drawn, and a spell given up', async(t) => {
  const p = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' });

  t.after(p.unmount);
  const vm = p.vm();
  const last = () => p.heard.report.at(-1);

  vm.connect(null);
  let s = p.calls.sockets.at(-1);

  s.emit(EVENTS.EVENT_CONNECTED);
  await flush();
  assert.deepEqual({ ...last(), status: null }, {
    state: 'open', status: null, retrying: false, gaveUp: false, drawn: false,
  });
  s.emit(EVENTS.EVENT_MESSAGE, { data: `1${ b64('dev@home:~$ ') }` });
  await flush();
  assert.equal(last().drawn, true, 'output came');

  // A connection with tmux dropped: a wait, asked again.
  const status = wait('Connecting to the machine; trying again.');

  s.emit(EVENTS.EVENT_MESSAGE, { data: `3${ b64(JSON.stringify(status)) }` });
  await flush();
  assert.deepEqual(last().status, status);
  assert.equal(last().state, 'open');
  s.emit(EVENTS.EVENT_DISCONNECTED);
  await flush(8);
  assert.equal(last().retrying, true);
  assert.equal(last().gaveUp, false);
  clearTimeout(vm.retryTimer);

  // Past two minutes of asking: given up.
  vm.retrySince = Date.now() - TERMINAL_RETRY_MS - 1;
  vm.connect(null);
  s = p.calls.sockets.at(-1);
  s.emit(EVENTS.EVENT_MESSAGE, { data: `3${ b64(JSON.stringify(status)) }` });
  s.emit(EVENTS.EVENT_DISCONNECTED);
  await flush(8);
  assert.equal(last().gaveUp, true);
  assert.equal(last().retrying, false);

  // A person's Reconnect starts afresh.
  await vm.reconnect();
  await flush();
  assert.equal(last().gaveUp, false);
  p.calls.sockets.at(-1).emit(EVENTS.EVENT_CONNECTED);
  await flush();
  assert.equal(last().state, 'open');
  assert.equal(last().drawn, true, 'drawn stays: a reconnect is a reconnect');
});

test('a final Status is not a give-up', async(t) => {
  const p = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' });

  t.after(p.unmount);
  const vm = p.vm();

  vm.connect(null);
  const s = p.calls.sockets.at(-1);

  s.emit(EVENTS.EVENT_CONNECTED);
  s.emit(EVENTS.EVENT_MESSAGE, { data: `3${ b64(JSON.stringify(refused('x'))) }` });
  s.emit(EVENTS.EVENT_DISCONNECTED);
  await flush(8);
  assert.deepEqual(p.heard.report.at(-1), {
    state: 'closed', status: refused('x'), retrying: false, gaveUp: false, drawn: false,
  });
});

test('the first key on an open socket is said once, and again after the next open', async(t) => {
  const p = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' });

  t.after(p.unmount);
  const vm = p.vm();

  vm.noteTyped();
  assert.equal(p.heard.typed, 0, 'not before it opens');
  vm.connect(null);
  p.calls.sockets.at(-1).emit(EVENTS.EVENT_CONNECTED);
  vm.noteTyped();
  vm.noteTyped();
  assert.equal(p.heard.typed, 1);
  vm.connect(null);
  p.calls.sockets.at(-1).emit(EVENTS.EVENT_CONNECTED);
  vm.noteTyped();
  assert.equal(p.heard.typed, 2);
  assert.match(read('components/PodTerminal.vue'), /terminal\.onData\(\(input\) => \{\n\s+this\.noteTyped\(\);/, 'every key typed goes through it');
});

test('leaving sends no tmux detach down a host socket, which ends its own client; a pod conversation still detaches', async(t) => {
  const host = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' });
  const pod = mountPod({ session: 'c-1' });

  t.after(() => {
    host.unmount();
    pod.unmount();
  });
  for (const p of [host, pod]) {
    p.vm().connect({});
    p.calls.sockets.at(-1).emit(EVENTS.EVENT_CONNECTED);
    p.vm().detachClient();
  }
  assert.deepEqual(host.calls.sockets[0].sent, []);
  assert.deepEqual(pod.calls.sockets[0].sent, [`0${ b64('\x02d') }`]);
});

test('an image pasted into a host terminal is left to the terminal: there is no pod to write it to', async(t) => {
  const p = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine' });

  t.after(p.unmount);
  let prevented = false;

  await p.vm().onImages({ preventDefault: () => (prevented = true) }, { files: [{ type: 'image/png', size: 1 }] });
  assert.equal(prevented, false);
  assert.equal(p.calls.located, 0);
});

test('a host-worded box is a status with its spinner and button; without one the pane keeps its own Reconnect', async(t) => {
  const worded = mountPod({
    session: 'machine:w:a1', socketUrl: () => 'ws://machine', box: {
      text: 'Lost the connection to home.', tone: 'attention', button: 'Reconnect',
    },
  });
  const plain = mountPod({ session: 'c-1' });

  t.after(() => {
    worded.unmount();
    plain.unmount();
  });
  await flush();
  const box = worded.host.querySelector('[data-testid="terminal-box"]');

  assert.ok(box);
  const text = box.querySelector('[role="status"]');

  assert.equal(text.textContent.trim(), 'Lost the connection to home.');
  assert.equal(text.getAttribute('tone'), 'attention');
  click(box.querySelector('[data-testid="terminal-box-action"]'));
  assert.equal(worded.heard.box, 1);
  assert.equal(worded.host.querySelector('[data-stub="UiSpinner"]'), null);

  plain.vm().view = 'terminal';
  plain.vm().state = 'closed';
  await flush();
  assert.equal(plain.host.querySelector('[data-testid="terminal-box"]'), null);
  assert.match(plain.host.textContent, /Reconnect/, 'the pane\'s own box');
});

test('a spinning box draws its spinner, and an open terminal with no words has no box', async(t) => {
  const spinning = mountPod({ session: 'machine:w:a1', socketUrl: () => 'ws://machine', box: { text: 'Reconnecting to home…', tone: 'waiting', spinner: true } });
  const none = mountPod({ session: 'machine:w:a2', socketUrl: () => 'ws://machine', box: null });

  t.after(() => {
    spinning.unmount();
    none.unmount();
  });
  none.vm().state = 'open';
  await flush();
  assert.ok(spinning.host.querySelector('[data-testid="terminal-box"] [data-stub="UiSpinner"]'));
  assert.equal(spinning.host.querySelector('[data-testid="terminal-box-action"]'), null);
  assert.equal(none.host.querySelector('[data-testid="terminal-box"]'), null);
});

// ── MachineTerminal ────────────────────────────────────────────────────────────────────────────────────────────────

function machineTerminal(props) {
  const seen = { reconnects: 0, fixes: [], refused: 0 };
  const Pod = {
    name:  'PodTerminal',
    props: ['session', 'mode', 'label', 'socketUrl', 'box'],
    emits: ['report', 'typed', 'box-action'],
    methods: {
      reconnect() {
        seen.reconnects++;
      },
    },
    render() {
      return h('div', { 'data-stub': 'PodTerminal', 'data-box': this.box ? this.box.text : '' });
    },
  };
  const Term = compile('components/machines/MachineTerminal.vue', {
    PodTerminal:        Pod,
    machineTerminalUrl: (name, tab, size, road) => `wss://example.test/${ name }/${ tab }/${ size.cols || 0 }x${ size.rows || 0 }/${ road }`,
    machineTerminalBox,
  });
  const holder = Vue.ref(null);
  const host = document.createElement('div');
  const state = Vue.reactive({ machine: props.machine });

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(Term, {
      ref: holder, workspace: 'home-server', tab: 'a1', machine: state.machine, onFix: (id) => seen.fixes.push(id), onRefused: () => seen.refused++,
    }),
  });

  app.mount(host);

  return {
    seen, host, state, vm: () => holder.value, pod: () => holder.value.$refs.terminal, unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('a terminal tab opens its own socket and says its machine\'s state in the box', async(t) => {
  const m = machineTerminal({ machine: machine({ state: 'key-refused' }) });

  t.after(m.unmount);
  const pod = m.pod();

  assert.equal(pod.socketUrl({ cols: 80, rows: 24 }, 'dev-api'), 'wss://example.test/home-server/a1/80x24/dev-api');
  assert.equal(pod.session, 'machine:home-server:a1');
  assert.equal(m.host.querySelector('[data-stub="PodTerminal"]').dataset.box, 'Connecting to home…');

  pod.$emit('report', { state: 'open', status: refused('The machine refused Workbench\'s key.'), retrying: false, gaveUp: false, drawn: false });
  await flush();
  assert.equal(m.seen.refused, 1, 'the page reads the machine again');
  pod.$emit('report', { state: 'closed', status: m.vm().report.status, retrying: false, gaveUp: false, drawn: false });
  await flush();
  assert.equal(m.seen.refused, 1, 'once per Status');
  assert.equal(m.host.querySelector('[data-stub="PodTerminal"]').dataset.box, 'home refused the key.');
  pod.$emit('box-action');
  assert.deepEqual(m.seen.fixes, ['key']);
  assert.equal(m.seen.reconnects, 0);
});

test('Reconnect and Open a new shell reattach in the terminal itself', async(t) => {
  const m = machineTerminal({ machine: machine() });

  t.after(m.unmount);
  m.pod().$emit('report', { state: 'closed', status: null, retrying: false, gaveUp: true, drawn: true });
  await flush();
  assert.equal(m.host.querySelector('[data-stub="PodTerminal"]').dataset.box, 'Lost the connection to home.');
  m.pod().$emit('box-action');
  assert.equal(m.seen.reconnects, 1);
  assert.deepEqual(m.seen.fixes, []);
});

test('the no-tmux line goes with the first key, and comes back on the next open', async(t) => {
  const m = machineTerminal({ machine: machine({ tools: { tmux: false, claude: false, agy: false } }) });

  t.after(m.unmount);
  const box = () => m.host.querySelector('[data-stub="PodTerminal"]').dataset.box;

  m.pod().$emit('report', { state: 'open', status: null, retrying: false, gaveUp: false, drawn: false });
  await flush();
  assert.equal(box(), 'No tmux on home: this terminal ends if the connection drops.');
  m.pod().$emit('typed');
  await flush();
  assert.equal(box(), '');
  m.pod().$emit('report', { state: 'closed', status: terminalStatus({ message: 'dropped', exitCode: 255 }), retrying: false, gaveUp: false, drawn: true });
  await flush();
  assert.equal(box(), 'This terminal ended when the connection dropped.');
  m.pod().$emit('report', { state: 'open', status: null, retrying: false, gaveUp: false, drawn: true });
  await flush();
  assert.equal(box(), 'No tmux on home: this terminal ends if the connection drops.');
});

// ── The page ──────────────────────────────────────────────────────────────────────────────────────────────────────

const Tabbed = {
  name:    'ConversationTabbed',
  props:   ['defaultTab', 'flat'],
  emits:   ['changed'],
  data:    () => ({ active: '' }),
  methods: {
    select(name) {
      this.active = name;
      this.$emit('changed', { tab: { name }, selectedName: name });
    },
  },
  render() {
    const tabs = (this.$slots.default?.() || []).flatMap((v) => (Array.isArray(v.children) && !v.props ? v.children : [v])).filter((v) => v.props?.name);
    const on = this.active || this.defaultTab;

    return h('div', { 'data-stub': 'ConversationTabbed', 'data-on': on || '' }, [
      ...tabs.map((v) => h('div', { 'data-head': v.props.name }, this.$slots['tab-header']?.({ tab: { name: v.props.name, active: v.props.name === on } }))),
      h('div', { 'data-extras': '' }, this.$slots['tab-row-extras']?.()),
      ...tabs,
    ]);
  },
};

const Split = {
  name:  'UiSplitButton',
  props: ['options', 'menu', 'value', 'label', 'testid', 'variant', 'busy', 'disabled', 'block', 'moreSheet', 'moreLabel'],
  emits: ['pick', 'more'],
  render() {
    const options = this.options || [];
    const face = options.find((o) => o.id === this.value) || options[0];
    const rows = (this.menu?.length ? this.menu : options.filter((o) => o !== face)).filter((r) => !r.divider);

    return h('div', {
      'data-stub': 'UiSplitButton', 'data-testid': this.testid, 'data-variant': this.variant || 'secondary', 'data-busy': this.busy ? '1' : null, 'data-block': this.block === '' || this.block === true ? '1' : null,
    }, [
      h('button', { 'data-face': face?.id, disabled: this.disabled, onClick: () => this.$emit('pick', face?.id) }, this.$slots.default?.()),
      ...rows.map((r) => h('button', { 'data-row': r.id, onClick: () => this.$emit('pick', r.id) }, r.label)),
      this.moreSheet === '' || this.moreSheet === true ? h('button', { 'data-more': '', onClick: () => this.$emit('more') }) : null,
    ]);
  },
};

const Menu = {
  name:  'SMenu',
  props: ['items'],
  emits: ['select'],
  render() {
    return h('div', { 'data-stub': 'SMenu' }, [
      this.$slots.toggle?.({ open: false, toggle: () => {} }),
      ...(this.items || []).map((i) => h('button', { 'data-item': i.id, onClick: () => this.$emit('select', i.id) }, i.label)),
    ]);
  },
};

const Input = {
  name:         'UiInput',
  inheritAttrs: false,
  props:        ['modelValue'],
  emits:        ['update:modelValue'],
  methods:      {
    focus() {
      this.$el.focus();
    },
  },
  render() {
    return h('input', { ...this.$attrs, value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value) });
  },
};

const Dialog = {
  name:  'UiDialog',
  props: ['title', 'message', 'confirmLabel', 'danger'],
  emits: ['confirm', 'cancel'],
  render() {
    return h('div', { 'data-stub': 'UiDialog', 'data-title': this.title, 'data-message': this.message }, [
      h('button', { 'data-confirm': '', onClick: () => this.$emit('confirm') }, this.confirmLabel),
      h('button', { 'data-cancel': '', onClick: () => this.$emit('cancel') }, 'Cancel'),
    ]);
  },
};

/** A stand-in for components/ask.ts: the question on screen, and the yes or no it resolves to. */
const askMixin = {
  data: () => ({ asking: null }),
  methods: {
    askQuestion(question) {
      return new Promise((resolve) => {
        this.asking = {
          question, answer: (ok) => {
            this.asking = null;
            resolve(ok);
          },
        };
      });
    },
  },
};

function machinePage({
  doc = null, fail = null, machines = [], query = {}, narrow = false, add = null,
} = {}) {
  const calls = {
    reads: 0, added: [], renamed: [], removed: [], checked: [], pushed: [], watched: {}, removeWorkspace: [], terminals: [], cards: [], modals: [], removedMachines: [],
  };
  const state = { doc, fail };
  const Remove = {
    name: 'RemoveMachine',
    methods: {
      async removeWorkspace(workspace, m) {
        calls.removeWorkspace.push([workspace.name, m.name]);

        return state.removeAnswer ?? true;
      },
      async removeMachine(m) {
        calls.removedMachines.push(m.name);

        return true;
      },
      async trust() {
        return true;
      },
      useKey() {
        return new Promise((resolve) => {
          calls.useKey = resolve;
        });
      },
    },
    render: () => null,
  };
  const deps = {
    defineAsyncComponent: () => stub('AddMachineSheet'),
    Tab:                  stub('Tab'),
    Box:                  stub('Box'),
    Row:                  stub('Row'),
    Spacer:               stub('Spacer'),
    Stack:                stub('Stack'),
    StickyBar:            stub('StickyBar'),
    UiActionSheet:        {
      name:  'UiActionSheet',
      props: ['items', 'title'],
      emits: ['pick', 'close'],
      render() {
        return h('div', { 'data-stub': 'UiActionSheet', title: this.title }, (this.items || []).filter((i) => !i.divider).map((i) => h('button', { 'data-item': i.id, onClick: () => this.$emit('pick', i.id) }, i.label)));
      },
    },
    UiBanner:             stub('UiBanner'),
    UiButton:             stub('UiButton', { tag: 'button' }),
    UiDialog:             Dialog,
    UiDot:                stub('UiDot'),
    UiEmptyState:         stub('UiEmptyState', { slots: ['actions'] }),
    UiHeading:            stub('UiHeading'),
    UiIcon:               stub('UiIcon'),
    UiIconButton:         stub('UiIconButton', { tag: 'button' }),
    UiInput:              Input,
    UiLoading:            stub('UiLoading'),
    UiModal:              {
      name:  'UiModal',
      props: ['title', 'size', 'fill'],
      emits: ['close'],
      created() {
        calls.modals.push(this);
      },
      render() {
        return h('div', { 'data-stub': 'UiModal', title: this.title }, this.$slots.default?.());
      },
    },
    UiSpinner:            stub('UiSpinner'),
    UiSplitButton:        Split,
    UiText:               stub('UiText'),
    ConversationTabbed:   Tabbed,
    SMenu:                Menu,
    MachineTerminal:      {
      name:  'MachineTerminal',
      props: ['workspace', 'tab', 'machine'],
      emits: ['fix', 'refused'],
      created() {
        calls.terminals.push(this);
      },
      render() {
        return h('div', { 'data-stub': 'MachineTerminal', workspace: this.workspace, tab: this.tab });
      },
    },
    MachineCard:          {
      name:  'MachineCard',
      props: ['machine', 'mode', 'working', 'said'],
      emits: ['act', 'changed', 'close'],
      created() {
        calls.cards.push(this);
      },
      render() {
        return h('div', {
          'data-stub': 'MachineCard', mode: this.mode, 'data-working': this.working || '', 'data-said': this.said ? this.said.text : '',
        });
      },
    },
    RemoveMachine:        Remove,
    ask:                  askMixin,
    NarrowMixin:          { data: () => ({ narrow }) },
    watch:                (path, cb, opts) => {
      calls.watched[path] = { cb, every: opts?.every };

      return () => {};
    },
    MACHINE_NEW_CHOICES,
    addMachineTerminal:   async(name, title) => {
      calls.added.push([name, title]);
      if (add) {
        return add();
      }

      return terminal(`t${ calls.added.length + 1 }`, `Terminal ${ calls.added.length + 1 }`);
    },
    checkMachine:         (id) => new Promise((resolve) => calls.checked.push([id, resolve])),
    machinesIn:           (d) => d?.machines || [],
    readMachineWorkspace: async(name) => {
      calls.reads++;
      if (state.fail) {
        throw state.fail;
      }

      return JSON.parse(JSON.stringify(state.doc));
    },
    removeMachineTerminal: async(name, tab) => {
      if (state.closeFails) {
        throw new Error('dev-api is not answering');
      }
      calls.removed.push([name, tab]);
    },
    renameMachineTerminal: async(name, tab, title) => {
      calls.renamed.push([name, tab, title]);
      if (state.renameFails) {
        throw new Error('dev-api is not answering');
      }

      return terminal(tab, title);
    },
    machineFolderShown:            words.machineFolderShown,
    machineStatus:                 words.machineStatus,
    machinePageActions,
    machinePageEmpty,
    machineTerminalCloseQuestion,
    BLANK_CLUSTER:                 '_',
    DEV_PRODUCT:                   'dev',
    WORKSPACES_ROUTE:              'dev-c-cluster-workspaces',
  };
  const Page = compile('pages/MachineWorkspace.vue', deps);
  const holder = Vue.ref(null);
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => h(Page, { ref: holder }) });

  app.config.globalProperties.$route = { params: { name: 'home-server' }, query };
  app.config.globalProperties.$router = { push: (to) => calls.pushed.push(to) };
  app.directive('clean-tooltip', {});
  app.mount(host);
  calls.watched['/me/machines']?.cb({ machines });

  return {
    calls, state, host, vm: () => holder.value, unmount: () => {
      app.unmount();
      host.remove();
    },
    $: (sel) => host.querySelector(sel),
    $$: (sel) => [...host.querySelectorAll(sel)],
  };
}

const page = (m = machine(), terminals = [], extra = {}) => ({
  workspace: {
    name: 'home-server', machine: m?.id || 'k3x9q2m7ab', folder: '/home/dev/home-server', made: '', url: '/dashboard/dev/c/_/machine-workspaces/home-server',
  },
  machine:   m && {
    id: m.id, name: m.name, state: m.state, detail: m.detail, tools: m.tools, signIn: m.signIn,
  },
  terminals,
  ...extra,
});

test('loading, then a workspace that is not here or not yours, or whose machine is gone: one empty state', async(t) => {
  for (const [fail, doc] of [[Object.assign(new Error('no'), { status: 404 }), null], [Object.assign(new Error('no'), { status: 403 }), null], [null, page(null)]]) {
    const p = machinePage({ doc, fail });

    t.after(p.unmount);
    assert.ok(p.$('[data-stub="UiLoading"]'), 'loading first');
    await flush();
    const empty = p.$('[data-testid="workspace-cant-open"]');

    assert.equal(empty.getAttribute('title'), "You can't open this workspace");
    assert.equal(empty.getAttribute('description'), "It isn't here, or it isn't yours.");
    click(p.$('[data-testid="workspace-cant-open-go"] [data-face]'));
    assert.deepEqual(p.calls.pushed.at(-1), { name: 'dev-c-cluster-workspaces', params: { product: 'dev', cluster: '_' } });
  }
});

test('a read that fails says so and keeps what was read on show; the next read clears it', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]) });

  t.after(p.unmount);
  await flush();
  p.state.fail = new Error('timed out');
  await p.vm().read();
  await flush();
  assert.equal(p.$('[data-stub="UiBanner"]').getAttribute('label'), 'Workbench could not read home-server. It tries again by itself.');
  assert.ok(p.$('[data-head="a1"]'), 'the tabs stay');
  p.state.fail = null;
  await p.vm().read();
  await flush();
  assert.equal(p.$('[data-stub="UiBanner"]'), null);
});

test('the machine line says a state with no detail by its word alone, and a prompt as part of its word', async(t) => {
  for (const [detail, said] of [[{}, 'Password refused'], [{ prompt: 'Verification code:' }, 'Asks for more than a password: it asked "Verification code:"']]) {
    const m = machine({ state: 'password-refused', detail });
    const p = machinePage({ doc: page(m), machines: [m] });

    t.after(p.unmount);
    await flush();
    const texts = [...p.$('[data-testid="machine-workspace-line"]').querySelectorAll('[data-stub="UiText"]')];

    assert.deepEqual(texts.map((n) => [n.textContent, n.getAttribute('tone')]), [['home', null], [said, 'error'], ['~/home-server', 'muted']]);
  }
});

test('the title, the machine line in its state with the folder under the home, and the action for the state', async(t) => {
  const m = machine({ state: 'unreachable', detail: { why: 'timeout' } });
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-stub="UiHeading"]').textContent, 'home-server');
  const line = p.$('[data-testid="machine-workspace-line"]');

  assert.equal(line.querySelector('[data-stub="UiDot"]').getAttribute('tone'), 'attention');
  assert.deepEqual([...line.querySelectorAll('[data-stub="UiText"]')].map((n) => [n.textContent, n.getAttribute('tone')]), [
    ['home', null], ['Not answering: timed out', 'attention'], ['~/home-server', 'muted'],
  ]);
  const action = p.$('[data-testid="machine-workspace-action"]');

  assert.equal(action.dataset.variant, 'primary', 'a fix is primary');
  assert.equal(action.querySelector('[data-face]').textContent, 'Check again');
  assert.deepEqual([...action.querySelectorAll('[data-row]')].map((n) => n.textContent), ['Open home', 'Remove the workspace…']);

  // Check again runs here, and the line says so meanwhile.
  click(action.querySelector('[data-face]'));
  await flush();
  assert.deepEqual(p.calls.checked.map(([id]) => id), [m.id]);
  assert.match(line.textContent, /Signing in to home as dev…/);
  assert.ok(line.querySelector('[data-stub="UiSpinner"]'));
  assert.equal(p.$('[data-testid="machine-workspace-action"]').dataset.busy, '1');
  const reads = p.calls.reads;

  p.calls.checked[0][1]({ state: 'connected' });
  await flush();
  assert.equal(p.calls.reads, reads + 1, 'what the check found is read');
  assert.doesNotMatch(p.$('[data-testid="machine-workspace-line"]').textContent, /Signing in/);
});

test('connected: no word, a secondary Open home that opens the machine sheet; connecting spins', async(t) => {
  const m = machine();
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  assert.deepEqual([...p.$$('[data-testid="machine-workspace-line"] [data-stub="UiText"]')].map((n) => n.textContent), ['home', '~/home-server']);
  const action = p.$('[data-testid="machine-workspace-action"]');

  assert.equal(action.dataset.variant, 'secondary');
  assert.equal(p.$('[data-stub="MachineCard"]'), null);
  click(action.querySelector('[data-face]'));
  await flush();
  const sheet = p.$('[data-stub="MachineCard"]');

  assert.equal(sheet.getAttribute('mode'), 'sheet');

  p.state.doc = page(machine({ state: 'connecting' }));
  await p.vm().read();
  await flush();
  assert.ok(p.$('[data-testid="machine-workspace-line"] [data-stub="UiSpinner"]'));
});

test('each fix face opens the machine sheet, where that fix is', async(t) => {
  for (const state of ['key-refused', 'password-refused', 'host-key-changed']) {
    const m = machine({ state });
    const p = machinePage({ doc: page(m), machines: [m] });

    t.after(p.unmount);
    await flush();
    click(p.$('[data-testid="machine-workspace-action"] [data-face]'));
    await flush();
    assert.ok(p.$('[data-stub="MachineCard"]'), state);
  }
});

test('the sheet\'s own fixes: removing the machine leaves the page; Use a key instead spins the card, then says what came of it', async(t) => {
  const m = machine({ signIn: 'password' });
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-testid="machine-workspace-action"] [data-face]'));
  await flush();
  const card = p.calls.cards.at(-1);

  assert.equal(card.machine.user, 'dev');
  card.$emit('act', 'use-key');
  await flush();
  assert.equal(p.$('[data-stub="MachineCard"]').dataset.working, 'use-key');
  p.calls.useKey({ tone: 'done', text: 'home now signs in with a key.' });
  await flush();
  assert.equal(p.$('[data-stub="MachineCard"]').dataset.working, '');
  assert.equal(p.$('[data-stub="MachineCard"]').dataset.said, 'home now signs in with a key.');
  p.calls.cards.at(-1).$emit('close');
  await flush();
  assert.equal(p.$('[data-stub="MachineCard"]'), null);

  click(p.$('[data-testid="machine-workspace-action"] [data-face]'));
  await flush();
  p.calls.cards.at(-1).$emit('act', 'remove');
  await flush();
  assert.deepEqual(p.calls.removedMachines, ['home']);
  assert.deepEqual(p.calls.pushed, [{ name: 'dev-c-cluster-workspaces', params: { product: 'dev', cluster: '_' } }]);
});

test('a machine not set up opens Add a machine where the sheet would be', async(t) => {
  const m = machine({ state: 'new' });
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-testid="machine-workspace-action"] [data-face]'));
  await flush();
  assert.ok(p.$('[data-stub="AddMachineSheet"]'));
  assert.equal(p.$('[data-stub="MachineCard"]'), null);
});

test('the state on show is the page\'s own read, which a refusal brings forward, over the list\'s', async(t) => {
  const listed = machine();
  const p = machinePage({ doc: page(machine({ state: 'key-refused' })), machines: [listed] });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-testid="machine-workspace-action"] [data-face]').textContent, 'Add the key line');
});

test('nothing open: the strip has + New alone, the body says what to do, and New opens a terminal at once (N1, N2)', async(t) => {
  const m = machine({ state: 'password-refused' });
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  const empty = p.$('[data-testid="machine-workspace-empty"]');

  assert.equal(empty.getAttribute('title'), 'Nothing open yet');
  assert.equal(empty.getAttribute('description'), 'Open a terminal on home, in ~/home-server, from New.');
  assert.equal(empty.getAttribute('icon'), 'icon-terminal');
  const add = p.$('[data-testid="machine-terminal-new"]');

  assert.deepEqual([...add.querySelectorAll('[data-row]')], [], 'Terminal alone: no caret rows');
  click(add.querySelector('[data-face]'));
  await flush();
  assert.deepEqual(p.calls.added, [['home-server', undefined]], 'opened while the machine is refused, with no setup asked first');
  assert.ok(p.$('[data-head="t2"]'));
  assert.equal(p.$('[data-stub="ConversationTabbed"]').dataset.on, 't2', 'the new tab is the one on show');
  assert.equal(p.$('[data-testid="machine-workspace-empty"]'), null);
  assert.equal(p.$('[data-stub="MachineTerminal"]').getAttribute('workspace'), 'home-server');
  assert.equal(p.$('[data-stub="MachineTerminal"]').getAttribute('tab'), 't2');
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-stub="ConversationTabbed"]').dataset.on, 't3', 'each new tab is shown');
});

test('New is busy while a tab opens, and a tab a read brought first is not drawn twice', async(t) => {
  let finish;
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]), add: () => new Promise((resolve) => (finish = resolve)) });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-testid="machine-terminal-new"] [data-face]').disabled, true);
  assert.ok(p.$('[data-testid="machine-terminal-new"] [data-stub="UiSpinner"]'));
  p.vm().newTerminal();
  assert.equal(p.calls.added.length, 1, 'one press, one tab');
  p.state.doc = page(machine(), [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]);
  await p.vm().read();
  finish(terminal('a2', 'Terminal 2'));
  await flush();
  assert.equal(p.$$('[data-head="a2"]').length, 1);
  assert.equal(p.$('[data-testid="machine-terminal-new"] [data-face]').disabled, false);
});

test('at the cap, New says why in the strip\'s held line', async(t) => {
  let full = true;
  const p = machinePage({
    doc: page(machine()), add: () => (full ? Promise.reject(Object.assign(new Error('40 terminals are open. Close one to open another.'), { status: 409 })) : Promise.resolve(terminal('a9', 'Terminal 9'))),
  });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-testid="rail-start-held"]').textContent, '40 terminals are open. Close one to open another.');
  full = false;
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-testid="rail-start-held"]'), null, 'gone once one opens');
});

test('a tab\'s header is its terminal glyph and title, with Rename and Close in its caret', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]) });

  t.after(p.unmount);
  await flush();
  const head = p.$('[data-head="a2"] [data-testid="machine-terminal-tab"]');

  assert.equal(head.querySelector('[data-stub="UiIcon"]').getAttribute('name'), 'icon-terminal');
  assert.equal(head.querySelector('[data-stub="UiText"]').textContent, 'Terminal 2');
  assert.deepEqual([...head.querySelectorAll('[data-item]')].map((n) => n.textContent), ['Rename', 'Close']);
  assert.equal(head.querySelector('[data-testid="machine-terminal-tab-menu"]').getAttribute('aria-label'), 'Actions for Terminal 2');
  assert.deepEqual(p.$$('[data-stub="Tab"]').map((n) => [n.getAttribute('name'), n.getAttribute('label'), n.getAttribute('weight')]),
    [['a1', 'Terminal 1', '2'], ['a2', 'Terminal 2', '1']], 'in the order they were made');
  assert.equal(p.$$('[data-stub="MachineTerminal"]').length, 2, 'every tab stays attached, as a browser\'s tabs do');
});

test('Rename is typed in the tab and saved for every browser; a failed save puts the old title back', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]) });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-head="a1"] [data-item="rename"]'));
  await flush();
  let input = p.$('[data-head="a1"] input');

  assert.equal(input.value, 'Terminal 1');
  assert.equal(input.getAttribute('aria-label'), 'Rename Terminal 1');
  input.value = 'logs';
  input.dispatchEvent(new window.Event('input'));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  assert.deepEqual(p.calls.renamed, [['home-server', 'a1', 'logs']]);
  assert.equal(p.$('[data-head="a1"] [data-stub="UiText"]').textContent, 'logs');

  p.state.renameFails = true;
  click(p.$('[data-head="a1"] [data-item="rename"]'));
  await flush();
  input = p.$('[data-head="a1"] input');
  input.value = 'build';
  input.dispatchEvent(new window.Event('input'));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  assert.equal(p.$('[data-head="a1"] [data-stub="UiText"]').textContent, 'logs');
  assert.match(p.$('[data-stub="UiBanner"]').getAttribute('label'), /dev-api is not answering/);

  const calls = p.calls.renamed.length;

  for (const [typed, keyName] of [['   ', 'Enter'], ['other', 'Escape']]) {
    click(p.$('[data-head="a1"] [data-item="rename"]'));
    await flush();
    input = p.$('[data-head="a1"] input');
    input.value = typed;
    input.dispatchEvent(new window.Event('input'));
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true }));
    await flush();
    assert.equal(p.$('[data-head="a1"] input'), null, `${ keyName } ends the rename`);
  }
  assert.equal(p.calls.renamed.length, calls, 'a blank title and Escape save nothing');
  assert.equal(p.$('[data-head="a1"] [data-stub="UiText"]').textContent, 'logs');
});

test('Close ends a tab at once with nothing running in it, and asks first when a program is (T5)', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2', { running: 'top' }), terminal('a3', 'Terminal 3')]) });

  t.after(p.unmount);
  await flush();
  p.vm().show('a1');
  await flush();
  click(p.$('[data-head="a1"] [data-item="close"]'));
  await flush();
  assert.deepEqual(p.calls.removed, [['home-server', 'a1']]);
  assert.equal(p.$('[data-head="a1"]'), null);
  assert.equal(p.vm().shown, 'a2', 'the tab that took its place');

  click(p.$('[data-head="a2"] [data-item="close"]'));
  await flush();
  const dialog = p.$('[data-stub="UiDialog"]');

  assert.equal(dialog.dataset.title, 'Close Terminal 2?');
  assert.equal(dialog.dataset.message, 'top is still running in it. Closing the tab ends it.');
  click(dialog.querySelector('[data-cancel]'));
  await flush();
  assert.equal(p.calls.removed.length, 1, 'kept');
  click(p.$('[data-head="a2"] [data-item="close"]'));
  await flush();
  click(p.$('[data-stub="UiDialog"] [data-confirm]'));
  await flush();
  assert.deepEqual(p.calls.removed.at(-1), ['home-server', 'a2']);
});

test('a close dev-api refuses keeps the tab and says why', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]) });

  t.after(p.unmount);
  await flush();
  p.state.closeFails = true;
  click(p.$('[data-head="a1"] [data-item="close"]'));
  await flush();
  assert.ok(p.$('[data-head="a1"]'));
  assert.equal(p.$('[data-stub="UiBanner"]').getAttribute('label'), 'Terminal 1: dev-api is not answering');
});

test('the tabs follow another browser\'s: read again every few seconds while the tab is in front (T6)', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]) });

  t.after(p.unmount);
  await flush();
  assert.ok(p.vm().timer, 'a read on a timer');
  assert.match(read('pages/MachineWorkspace.vue'), /const READ_MS = 5_000;/);
  assert.match(read('pages/MachineWorkspace.vue'), /if \(!document\.hidden\) \{\n\s+this\.read\(\);/);
  p.state.doc = page(machine(), [terminal('a1', 'build'), terminal('a2', 'Terminal 2')]);
  await p.vm().read();
  await flush();
  assert.deepEqual(p.$$('[data-testid="machine-terminal-tab"] [data-stub="UiText"]').map((n) => n.textContent), ['build', 'Terminal 2']);
  p.state.doc = page(machine(), [terminal('a1', 'build'), terminal('a2', 'Terminal 2'), terminal('a3', 'Terminal 3')]);
  await p.vm().read();
  p.vm().show('a3');
  await flush();
  p.state.doc = page(machine(), [terminal('a1', 'build'), terminal('a2', 'Terminal 2')]);
  await p.vm().read();
  await flush();
  assert.equal(p.vm().shown, 'a2', 'the shown tab closed elsewhere: the one beside it, not the first');
});

test('a terminal refused for its machine reads the machine again, once for a burst; its box\'s fix opens the sheet', async(t) => {
  const m = machine({ state: 'key-refused' });
  const p = machinePage({ doc: page(m, [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]), machines: [m] });

  t.after(p.unmount);
  await flush();
  const [one, two] = p.calls.terminals;

  assert.equal(one.machine.user, 'dev', 'the machine whole, for its words');
  assert.equal(one.machine.state, 'key-refused');
  const before = p.calls.reads;

  one.$emit('refused');
  two.$emit('refused');
  await flush();
  assert.equal(p.calls.reads, before + 1);
  assert.equal(p.$('[data-stub="MachineCard"]'), null);
  two.$emit('fix', 'key');
  await flush();
  assert.ok(p.$('[data-stub="MachineCard"]'));
});

test('a link\'s tab is shown once it is there, and only once', async(t) => {
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]), query: { open: 'conversation', focus: 'a2' } });

  t.after(p.unmount);
  await flush();
  assert.notEqual(p.vm().shown, 'a2');
  p.state.doc = page(machine(), [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]);
  await p.vm().read();
  await flush();
  assert.equal(p.vm().shown, 'a2', 'waited for, then shown');
  p.vm().show('a1');
  await p.vm().read();
  await flush();
  assert.equal(p.vm().shown, 'a1', 'a later read leaves the person where they went');
});

test('Remove the workspace asks first (W6), then goes to the workspaces; kept, it stays', async(t) => {
  const m = machine();
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  p.state.removeAnswer = false;
  click(p.$('[data-testid="machine-workspace-action"] [data-row="remove"]'));
  await flush();
  assert.deepEqual(p.calls.removeWorkspace, [['home-server', 'home']]);
  assert.deepEqual(p.calls.pushed, []);
  p.state.removeAnswer = true;
  click(p.$('[data-testid="machine-workspace-action"] [data-row="remove"]'));
  await flush();
  assert.deepEqual(p.calls.pushed, [{ name: 'dev-c-cluster-workspaces', params: { product: 'dev', cluster: '_' } }]);
});

test('none of a pod workspace\'s rail is on the page (W3), and a pod workspace keeps its own', async(t) => {
  // What the page draws and imports, not what its comments say it leaves out.
  const text = read('pages/MachineWorkspace.vue');
  const source = [...text.matchAll(/^import[\s\S]*?from '[^']+';$/gm)].map(([line]) => line).join('\n') + text.slice(text.indexOf('<template>'));

  for (const part of ['WorkspaceRail', 'StageSteps', 'WorkspaceLinks', 'WorkspacePr', 'WorkspaceReview', 'WorkspacePreview', 'WorkspaceStart', 'MembersSheet', 'requireSetup', 'ConversationTab.vue']) {
    assert.doesNotMatch(source, new RegExp(`\\b${ part.replace('.', '\\.') }\\b`), part);
  }
  const p = machinePage({ doc: page(machine(), [terminal('a1', 'Terminal 1')]) });

  t.after(p.unmount);
  await flush();
  const stubs = new Set(p.$$('[data-stub]').map((n) => n.dataset.stub));

  assert.deepEqual([...stubs].filter((s) => /Workspace|Stage|Members|Pr\b|Preview/.test(s)), []);
  const routes = read('routing/index.ts');

  assert.match(routes, /name:\s+WORKSPACE_ROUTE,\n\s+path:\s+`\$\{ WORKSPACES_PAGE \}\/:workspace`,\n\s+component: WorkspaceDetail,/);
  assert.match(routes, /name:\s+MACHINE_WORKSPACE_ROUTE,\n\s+path:\s+`\$\{ MACHINE_WORKSPACES_PAGE \}\/:name`,\n\s+component: MachineWorkspace,/);
  assert.ok(routes.indexOf('MACHINE_WORKSPACE_ROUTE,\n') < routes.indexOf(':hookPath(.*)*'), 'before the hooks\' catch-all');
});

test('the route is at the address dev-api answers, and lights Workspaces in the nav', () => {
  const text = read('config/constants.ts');

  assert.match(text, /export const MACHINE_WORKSPACES_PAGE = 'machine-workspaces';/);
  assert.match(text, /export const MACHINE_WORKSPACE_ROUTE = `\$\{ WORKSPACES_ROUTE \}-machine`;/);
  assert.match(read('machines-api.ts'), /return `\/dev\/c\/_\/machine-workspaces\/\$\{ encodeURIComponent\(name\) \}`;/);
  assert.match(text, /export const WORKSPACES_ROUTE = `\$\{ DEV_PRODUCT \}-c-cluster-\$\{ WORKSPACES_PAGE \}`;/, 'DevDestinations lights the route its name starts with');
});

test('a phone: the tabs are rows, New terminal is a row, the action is in a bar at the bottom, and a tab opens in a sheet', async(t) => {
  const m = machine({ state: 'unreachable', detail: { why: 'timeout' } });
  const p = machinePage({ doc: page(m, [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]), machines: [m], narrow: true });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-stub="ConversationTabbed"]'), null);
  const rows = p.$$('[data-testid="machine-terminal-row-phone"]');

  assert.deepEqual(rows.map((r) => r.querySelector('[data-face]').textContent), ['Terminal 1', 'Terminal 2']);
  assert.deepEqual([...rows[0].querySelectorAll('[data-row]')].map((n) => n.textContent), ['Rename', 'Close']);
  assert.equal(p.$('[data-testid="machine-terminal-new-phone"]').textContent, 'New terminal');
  const bar = p.$('[data-stub="StickyBar"]');

  assert.equal(bar.getAttribute('edge'), 'bottom');
  assert.equal(bar.previousElementSibling?.dataset.stub, 'Spacer', 'the bar is pushed to the foot of the screen');
  const action = bar.querySelector('[data-testid="machine-workspace-action-phone"]');

  assert.equal(action.dataset.block, '1');
  assert.equal(action.querySelector('[data-face]').textContent, 'Check again');
  click(action.querySelector('[data-more]'));
  await flush();
  assert.deepEqual(p.$$('[data-stub="UiActionSheet"] [data-item]').map((n) => n.textContent), ['Open home', 'Remove the workspace…'], 'the caret is an action sheet');
  click(p.$('[data-stub="UiActionSheet"] [data-item="open"]'));
  await flush();
  assert.equal(p.$('[data-stub="UiActionSheet"]'), null);
  assert.ok(p.$('[data-stub="MachineCard"]'));
  p.calls.cards.at(-1).$emit('close');
  assert.equal(p.$$('[data-stub="MachineTerminal"]').length, 0, 'nothing attached until a row is opened');

  click(rows[1].querySelector('[data-face]'));
  await flush();
  const sheet = p.$('[data-stub="UiModal"]');

  assert.equal(sheet.getAttribute('title'), 'Terminal 2');
  assert.equal(sheet.querySelector('[data-stub="MachineTerminal"]').getAttribute('tab'), 'a2');
  p.calls.modals.at(-1).$emit('close');
  await flush();
  assert.equal(p.$('[data-stub="UiModal"]'), null, 'its × hides the sheet');

  click(p.$('[data-testid="machine-terminal-new-phone"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-stub="UiModal"] [data-stub="MachineTerminal"]').getAttribute('tab'), 't2', 'a new terminal opens in its sheet');
});
