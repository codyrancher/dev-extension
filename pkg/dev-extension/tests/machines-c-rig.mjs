// The machine workspace page's test rig, shared by machines C1 and C2 (designs/machines/p1-plan.md): the page compiled
// with its imports handed in (sfc-mount-rig.mjs), stand-ins for the parts it draws, and its fixtures, with neutral names.
import {
  Vue, compile, read, stub,
} from './sfc-mount-rig.mjs';
import { terminalRetry } from '../terminal-socket.mjs';
import { conversationMachine } from '../conversation-id.mjs';
import * as words from '../machine-words.mjs';
import {
  machineChatGeneration, machineChatUnnamed, machinePageActions, machinePageEmpty, machinePhoneBar, machineTabs, machineTerminalCloseQuestion,
  machineWorkspaceChats,
} from '../machine-workspace-page.mjs';
import { CLI_CHOICES, cliMark, machineNewChoices, machineNewFace } from '../agent-clis.mjs';
import {
  closedOf, closedLine, closeQuestion, stopQuestion, unmarkMade,
} from '../conversation-close.mjs';

const { h } = Vue;

/** A machine as the page holds it (GET /me/machines whole); neutral names throughout. */
export const machine = (extra = {}) => ({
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

export const terminal = (tab, title, extra = {}) => ({
  tab, title, made: '2026-12-21T09:00:00.000Z', ...extra,
});

/** A machine workspace's chat as dev-api's conversations document has it. */
export const chatRow = (n, extra = {}) => ({
  id: `m-home-server-${ n }`, kind: 'machine', machineWorkspace: 'home-server', born: `2026-12-21T09:0${ n }:30.000Z`, state: 'idle', alive: true, resting: false, cli: 'claude', adapter: 'stream-json', ...extra,
});

export const Tabbed = {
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

export const Split = {
  name:  'UiSplitButton',
  props: ['options', 'menu', 'value', 'label', 'testid', 'variant', 'busy', 'disabled', 'block', 'moreLabel'],
  emits: ['pick'],
  render() {
    const options = this.options || [];
    const face = options.find((o) => o.id === this.value) || options[0];
    const rows = (this.menu?.length ? this.menu : options.filter((o) => o !== face)).filter((r) => !r.divider);

    return h('div', {
      'data-stub': 'UiSplitButton', 'data-testid': this.testid, 'data-variant': this.variant || 'secondary', 'data-busy': this.busy ? '1' : null, 'data-block': this.block === '' || this.block === true ? '1' : null,
    }, [
      h('button', { 'data-face': face?.id, disabled: this.disabled, onClick: () => this.$emit('pick', face?.id) }, this.$slots.default?.()),
      ...rows.map((r) => h('button', {
        'data-row': r.id, 'data-disabled': r.disabled ? '1' : null, 'data-description': r.description || null, onClick: () => this.$emit('pick', r.id),
      }, r.label)),
    ]);
  },
};

export const Menu = {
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

export const Input = {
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

export const Dialog = {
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
export const askMixin = {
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

/** A stand-in for ConversationTab: its title, its actions, and a button for each event it emits. */
const ChatTab = {
  name:  'ConversationTab',
  props: ['conversation', 'agent', 'cli', 'cliOn', 'active', 'busy', 'actions', 'keepsOnClose'],
  emits: ['rename', 'stop', 'close', 'popout', 'fork'],
  render() {
    return h('div', {
      'data-stub': 'ConversationTab', 'data-agent': this.agent || '', 'data-cli': this.cli || '', 'data-cli-on': this.cliOn || '', 'data-actions': (this.actions || []).join(','), 'data-busy': this.busy ? '1' : null,
    }, [
      h('span', { 'data-title': '' }, this.conversation?.title || 'Conversation'),
      h('button', { 'data-rename': '', onClick: () => this.$emit('rename', 'Renamed') }),
      ...(this.actions || []).map((a) => h('button', { [`data-${ a }`]: '', onClick: () => this.$emit(a) })),
      h('button', { 'data-close': '', onClick: () => this.$emit('close') }),
    ]);
  },
};

/**
 * The page mounted with dev-api, the agent pod and the person's preferences stood in for. `conversations` is dev-api's
 * conversations document, `names` the agent pod's names for the workspace's chats (a Map, or null when it is not
 * read), `prefs` the person's preferences and `create` what POST /conversations answers.
 */
export function machinePage({
  doc = null, fail = null, machines = [], query = {}, narrow = false, add = null, conversations = { conversations: [] }, names = null, prefs = {}, create = null,
  strip = null,
} = {}) {
  const calls = {
    created: [], rested: [], patched: [], focused: [], renamedChats: [], chats: [], namesRead: [],
    reads: 0, added: [], renamed: [], removed: [], checked: [], pushed: [], watched: {}, removeWorkspace: [], terminals: [], cards: [], modals: [], removedMachines: [],
    nudged: [],
  };
  const state = {
    doc, fail, conversations, names, prefs,
  };
  const listeners = { chats: null, prefs: null };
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
        if (state.trustFails) {
          throw state.trustFails;
        }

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
    defineAsyncComponent: (load) => stub(/OpenFolderSheet/.test(String(load)) ? 'OpenFolderSheet' : 'AddMachineSheet'),
    Tab:                  stub('Tab'),
    Box:                  stub('Box'),
    Row:                  stub('Row'),
    Spacer:               stub('Spacer'),
    Stack:                stub('Stack'),
    StickyBar:            stub('StickyBar'),
    UiBanner:             stub('UiBanner'),
    UiButton:             stub('UiButton', { tag: 'button' }),
    UiDialog:             Dialog,
    UiDot:                stub('UiDot'),
    UiEmptyState:         stub('UiEmptyState', { slots: ['actions'] }),
    // Page's frame: its title, then the lede and the actions as they are slotted, then the body.
    Page:                 {
      name:         'Page',
      inheritAttrs: false,
      props:        { title: String, fill: Boolean },
      render() {
        return Vue.h('div', { 'data-stub': 'Page', 'data-fill': String(!!this.fill), ...this.$attrs }, [
          Vue.h('h1', { 'data-page-title': '' }, this.title),
          Vue.h('div', { 'data-page-lede': '' }, this.$slots.lede?.()),
          this.$slots.actions ? Vue.h('div', { 'data-page-actions': '' }, this.$slots.actions()) : null,
          ...(this.$slots.default?.() || []),
        ]);
      },
    },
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
    // The real strip and the shell's Tab, for what only their own choosing of a tab shows (realStrip).
    ...strip,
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
      calls.watched[path] = { cb, every: opts?.every, read: opts?.read };

      return () => {};
    },
    nudge:                (path, opts) => calls.nudged.push([path, opts]),
    ConversationTab:      ChatTab,
    MachineChat:          {
      name:  'MachineChat',
      props: ['chat', 'machine'],
      emits: ['fix'],
      created() {
        calls.chats.push(this);
      },
      render() {
        return h('div', { 'data-stub': 'MachineChat', 'data-chat': this.chat?.id || '', 'data-cli': this.chat?.cli || '' });
      },
    },
    NewConversationModal: {
      name:  'NewConversationModal',
      props: ['initialCli', 'busy', 'held', 'clis'],
      emits: ['start', 'close'],
      render() {
        const clis = (this.clis || []).map((c) => `${ c.id }${ c.disabled ? `:${ c.description }` : '' }`).join(',');

        return h('div', { 'data-stub': 'NewConversationModal', 'data-cli': this.initialCli || '', 'data-clis': clis }, [
          h('button', { 'data-start': '', onClick: () => this.$emit('start', { cli: this.initialCli || 'claude', model: 'opus', effort: 'high', mode: 'plan' }) }),
          h('button', { 'data-cancel': '', onClick: () => this.$emit('close') }),
        ]);
      },
    },
    readPrefs:            async() => state.prefs,
    onPrefs:              (cb) => {
      listeners.prefs = cb;

      return () => {};
    },
    patchPrefs:           async(ops) => {
      if (state.prefsFail) {
        throw new Error('dev-api is not answering');
      }
      calls.patched.push(...ops);

      return {};
    },
    focusConversation:    (id) => calls.focused.push(id),
    updateWords:          (kind, held) => `${ kind } held: ${ held.why }`,
    CLI_CHOICES,
    cliMark,
    machineNewChoices,
    machineNewFace,
    createConversation:   async(ask) => {
      calls.created.push(ask);
      if (state.createFails) {
        throw new Error(state.createFails);
      }

      return create ? create(ask) : {
        id: `m-home-server-${ calls.created.length + 1 }`, title: '', cli: ask.cli, started: true, adapter: 'stream-json', machineWorkspace: ask.machineWorkspace,
      };
    },
    machineConversationNames: async(name) => {
      calls.namesRead.push(name);

      return state.names;
    },
    onConversations:      (cb) => {
      listeners.chats = cb;
      if (state.conversations) {
        cb(state.conversations);
      }

      return () => {};
    },
    renameConversation:   async(workspace, id, title) => {
      calls.renamedChats.push([workspace, id, title]);
      if (state.renameFails) {
        throw new Error('dev-api is not answering');
      }
    },
    restConversation:     async(id) => {
      if (state.restFails) {
        throw new Error('agents-api is not answering');
      }
      calls.rested.push(id);
    },
    whileHeld:            async(run, onHeld) => {
      if (state.held) {
        onHeld({ why: state.held });
      }

      return run();
    },
    closedOf,
    unmarkMade,
    closedLine,
    closeQuestion,
    stopQuestion,
    machineTabs,
    machineWorkspaceChats,
    machineChatGeneration,
    machineChatUnnamed,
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
      // Gone from what dev-api answers next, as it is from the record.
      if (state.doc?.terminals) {
        state.doc = { ...state.doc, terminals: state.doc.terminals.filter((t) => t.tab !== tab) };
      }
    },
    renameMachineTerminal: async(name, tab, title) => {
      calls.renamed.push([name, tab, title]);
      if (state.renameFails) {
        throw new Error('dev-api is not answering');
      }

      return terminal(tab, title);
    },
    machineFolderShown:            words.machineFolderShown,
    machineNewKeyUnread:           words.machineNewKeyUnread,
    machineStatus:                 words.machineStatus,
    machinePageActions,
    machinePageEmpty,
    machinePhoneBar,
    machineTerminalCloseQuestion,
    BLANK_CLUSTER:                 '_',
    DEV_PRODUCT:                   'dev',
    WORKSPACES_ROUTE:              'dev-c-cluster-workspaces',
    readKept:                      () => '',
    writeKept:                     () => {},
  };
  const Page = compile('pages/MachineWorkspace.vue', deps);
  const holder = Vue.ref(null);
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => h(Page, { ref: holder }) });

  // Reactive, as the router's is, so a test can move the page to another workspace.
  app.config.globalProperties.$route = Vue.reactive({ params: { name: 'home-server' }, query });
  app.config.globalProperties.$router = { push: (to) => calls.pushed.push(to) };
  app.directive('clean-tooltip', {});
  app.mount(host);
  calls.watched['/me/machines']?.cb({ machines });

  return {
    calls, state, host, vm: () => holder.value, hear: (answer) => listeners.chats?.(answer), prefsHeard: (p) => listeners.prefs?.(p), unmount: () => {
      app.unmount();
      host.remove();
    },
    $: (sel) => host.querySelector(sel),
    $$: (sel) => [...host.querySelectorAll(sel)],
  };
}

export const page = (m = machine(), terminals = [], extra = {}) => ({
  workspace: {
    name: 'home-server', machine: m?.id || 'k3x9q2m7ab', folder: '/home/dev/home-server', made: '', url: '/dashboard/dev/c/_/machine-workspaces/home-server',
  },
  machine:   m && {
    id: m.id, name: m.name, state: m.state, detail: m.detail, tools: m.tools, signIn: m.signIn,
  },
  terminals,
  ...extra,
});

// ── PodTerminal, mounted without xterm ────────────────────────────────────────────────────────────────────────────

export const EVENTS = {
  EVENT_CONNECTED: 'connected', EVENT_CONNECTING: 'connecting', EVENT_DISCONNECTED: 'disconnected', EVENT_MESSAGE: 'message', EVENT_CONNECT_ERROR: 'connect_error',
};

export const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

export function podTerminal() {
  const calls = {
    located: 0, sockets: [], probes: 0, heard: 0, attached: 0, made: 0, reloads: 0, partWords: null,
    // A module of xterm's, which jsdom cannot run; a test that wants the terminal answers it.
    terminalPart: async() => {
      throw new Error('no terminal here');
    },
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

      return calls.listing || null;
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
    conversationMachine,
    terminalPart:             (name) => calls.terminalPart(name),
    partWords:                () => calls.partWords,
    reloadPart:               () => calls.reloads++,
  };
  const source = read('components/PodTerminal.vue').replace("import '@xterm/xterm/css/xterm.css';", '').replace(/\bimport\(\/\*.*?\*\/ ('@xterm\/[^']+')\)/g, 'terminalPart($1)');
  const names = [...source.matchAll(/^import[\s\S]*?from '[^']+';$/gm)].flatMap(([line]) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const head = /^import\s+(\w+)/.exec(line);

    return [...(head ? [head[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim()).filter(Boolean) : [])];
  });
  const deps = { ...Object.fromEntries(names.map((n) => [n, n in named ? named[n] : /^[A-Z]/.test(n) ? stub(n) : () => null])), terminalPart: named.terminalPart };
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
      setupTerminal:    async() => {
        calls.made++;
      },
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

export function mountPod(props, { own = false, listing = null } = {}) {
  const { Bare: Plain, Mounted, calls } = podTerminal();

  calls.listing = listing;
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

/**
 * ConversationTabbed and the shell's Tab as they are, for machinePage's `strip`: the strip picks its own tab when the one
 * it shows goes, which the stand-in above does not, and `$route.hash` is read only with `useHash`.
 */
export async function realStrip() {
  const fs = await import('node:fs');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);

  globalThis.getComputedStyle ??= window.getComputedStyle.bind(window);
  const Tab = compile('Tab.vue', {
    useTabCountWatcher: () => ({ count: Vue.ref(0), isCountVisible: Vue.ref(false) }),
  }, fs.readFileSync(require.resolve('@rancher/shell/components/Tabbed/Tab.vue'), 'utf8'));
  const order = (key) => (t) => (key === 'weight:desc' ? -(t.weight || 0) : String(t[key] ?? ''));
  const ConversationTabbed = compile('components/tabbed/ConversationTabbed.vue', {
    head:      (list) => list[0],
    isEmpty:   (value) => value == null || (typeof value === 'object' && !Object.keys(value).length) || value === '',
    sortBy:    (list, keys) => [...list].sort((a, b) => {
      for (const key of keys) {
        const [x, y] = [order(key)(a), order(key)(b)];

        if (x !== y) {
          return x < y ? -1 : 1;
        }
      }

      return 0;
    }),
    findIndex:                          (list, test) => list.findIndex(test),
    ...await import('../tab-order.mjs'),
    ...await import('../tab-scroll.mjs'),
    ...Object.fromEntries(['UiBadge', 'UiButton', 'UiMenu'].map((name) => [name, { render: () => null }])), // The tabs menu: tab-more.test.mjs's.
    ExtensionPoint:                     { TAB: 'Tab' },
    TabLocation:                        { OTHER: 'other' },
    getApplicableExtensionEnhancements: () => [],
    Tab,
    ref:                                Vue.ref,
    useIsInResourceDetailDrawer:        () => false,
    useIsInResourceDetailPage:          () => false,
    useIsInResourceCreatePage:          () => false,
    useIsInResourceEditPage:            () => false,
  });

  return { ConversationTabbed, Tab };
}
