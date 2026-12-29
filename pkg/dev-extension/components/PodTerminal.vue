<script>
// A terminal onto a pod - the agent pod, unless told otherwise - modelled on the Claude Harness's.
//
// The harness runs a node-pty per browser socket, and that pty's command is
// `tmux new-session -A` running claude in a loop. There is no server to run one
// here, so the pty comes from Kubernetes instead: the exec subresource gives a
// real TTY in the pod, through Rancher's cluster proxy, authenticated by the
// session cookie the page already has. Everything on the far side of it is the
// same idea, and lives in seed/pod/: tmux for a session that outlives
// the browser tab, and claude looping inside it.
//
// The protocol is `base64.channel.k8s.io`, which is what the dashboard's own
// container shell speaks: each frame is a channel digit followed by base64.
// Channel 0 is stdin, 1 stdout, 2 stderr, 3 error, and 4 carries a JSON
// {Width, Height} on resize.
//
// Since step A5b of the data-model refactor, one of the agent pod's conversations is not an exec
// any more: the socket goes to dev-api (`/conversations/{id}/terminal`), which passes it through
// to agents-api in that pod, which attaches the pane under a PTY of its own and speaks the same
// protocol back. So the only thing that differs is where `connect` points. What is new is that
// such a socket can open and say it is not there yet - agents-api down, or not serving terminals
// until a release replaces it - and that is asked for again by itself (afterTerminalClose). Any
// other pane (a pod the host finds itself, another namespace, a command that carries itself
// elsewhere) is the exec subresource as before.
//
// Since step C5 that socket opens through ui-aggregator-api (`streams/terminal/proxy`, dev-api's same
// route after it), which carries the person to dev-api, and by dev-api's service proxy only for an
// open that learned the aggregator is absent (afterAggregatorRefused).
import { markRaw } from 'vue';
import { takeConversationFocus, onConversationFocus, focusUnlessBusy } from '../chat-focus';
import { partWords, reloadPart } from '../page-parts';
import { base64Decode, base64Encode } from '@shell/utils/crypto';
import Socket, {
  EVENT_CONNECTED,
  EVENT_CONNECTING,
  EVENT_DISCONNECTED,
  EVENT_MESSAGE,
  EVENT_CONNECT_ERROR,
} from '@shell/utils/socket';
import {
  execUrl, writeImageToPod, imagePathFor, kubectlPrefix, fitImage, IMAGE_MAX, AGENT_NS, AGENT_CONTAINER,
} from '../pod';
import { agentPod, sessionCommand } from '../agent';
import {
  writeConversationImage, conversationTerminalUrl, conversationLaunch, heardConversations
} from '../conversations';
import { conversationMachine, isConversationId } from '../conversation-id.mjs';
import { terminalRetry } from '../terminal-socket.mjs';
import { uiAggStreamProbe } from '../ui-aggregator-stream.mjs';
import { notePageStream } from '../page-calls';
// ── theme (2026-11-27): the terminal's colors follow Rancher's light and dark, live ──
import { pageTerminalTheme, watchTerminalTheme, TERMINAL_MIN_CONTRAST } from '../terminal-theme.mjs';
import ChatPane from './ChatPane.vue';
import PodFileViewer from './PodFileViewer';
import {
  Box, Row, UiButton, UiChip, UiSegmented, UiSpinner, UiText,
} from '../ui';
import { CONVERSATION_HEAD } from '../conversation-head';
import { CONVERSATION_VIEWS } from '../conversation-modal.mjs';

/** The terminal's own code: a part of the page in a file of its own, read when the first terminal is wanted. */
async function terminalCode() {
  const [{ Terminal }, { FitAddon }, { CanvasAddon }] = await Promise.all([
    import(/* webpackChunkName: "xterm" */ '@xterm/xterm'),
    import(/* webpackChunkName: "xterm" */ '@xterm/addon-fit'),
    import(/* webpackChunkName: "xterm" */ '@xterm/addon-canvas'),
  ]);

  return { Terminal, FitAddon, CanvasAddon };
}

/** Which face of a pane somebody last chose, per conversation. */
const VIEW_KEY = (session) => `agents.view.${ session }`;

/**
 * Chat, unless this conversation was explicitly put in the terminal.
 *
 * The default used to be the other way round, from when the terminal was the only face this
 * had and the chat was the new thing to opt into. It is the other way round now: what a
 * conversation is for is reading what the agent said and answering it, and the terminal is for
 * the times you want to see the raw session. So the remembered choice still wins - somebody who
 * chose the terminal for a conversation gets the terminal back - and everything that has no
 * choice remembered opens as chat.
 */
function rememberedView(session) {
  try {
    return localStorage.getItem(VIEW_KEY(session)) === 'terminal' ? 'terminal' : 'chat';
  } catch {
    return 'chat';
  }
}

// The dashboard's own build pulls this in globally; an extension's does not, so
// without it a built extension renders the terminal unstyled.
import '@xterm/xterm/css/xterm.css';

// Channel prefixes, as above.
const STDIN = '0';
const STDOUT = '1';
const STDERR = '2';
const ERROR = '3';
const RESIZE = '4';

// How often to look for a running pod while there isn't one. A cold pod is
// pulling an image and installing, so this is a wait of a minute or two.
const POD_POLL_MS = 3000;

// Where a pasted image lands in the agent pod: its writable tree, and the one its own shell
// starts in, is /workspace, owned by the same uid the exec drops to. Dotted, so it stays out of
// the file browser that lists it. Another pod says where its own goes (the `imageDir` prop).
const AGENT_IMAGE_DIR = '/workspace/.images';
const AGENT_HOME = '/workspace/.home';

const URL_RE = /\bhttps?:\/\/[^\s"'`<>()[\]]+/g;
// A path has to contain a separator, so a bare word, a flag, or a sentence is never a link. The
// optional :line:col suffix is stripped off the opened path but kept in the underlined text,
// because that is how an agent prints a location and how a person expects to click it.
// The character before a path only has to be one a path cannot contain. The narrower class this
// used to be - whitespace and a few brackets - missed every path a TUI draws hard against its own
// frame: `__/workspace/.images/shot.png` at a composer's left edge matched nothing at all. Letters
// and digits still block a match, so `and/or` in a sentence stays prose.
const PATH_RE = /(?:^|[^A-Za-z0-9.@+\-])((?:~|\.{1,2})?\/[\w.@+\-]+(?:\/[\w.@+\-]+)*\/?|[A-Za-z0-9][\w.@+\-]*(?:\/[\w.@+\-]+)+\/?)(?::\d+(?::\d+)?)?/g;
// What a slash between words is not: a date, a fraction, and the few English constructions
// that use one. Without this every "and/or" in a sentence lights up as a file.
const NOT_A_PATH = /^(?:\d+\/\d+(?:\/\d+)?|(?:and|or|either|his|her|its|s?he|yes|no|on|off|true|false|w|n|km|mi)\/[a-z]{1,3})$/i;
// Trailing punctuation belongs to the sentence the path sits in, not to the name.
const TRAILING = /[.,;:!?)\]}'"`]+$/;

// A grid smaller than this is a measurement taken before the box was laid out, not a real size.
const MIN_COLS = 20;
const MIN_ROWS = 5;

// A phone at 13px gets about twenty columns - far too narrow for a TUI that assumes eighty. Nine
// gets it to a usable width without becoming unreadable. Matched live rather than measured once,
// so rotating the phone or resizing a window re-fits.
const MOBILE_TERMINAL = '(max-width: 760px)';
const mobileQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(MOBILE_TERMINAL) : null;

function terminalFontSize() {
  return mobileQuery?.matches ? 9 : 13;
}

// How far one wheel notch scrolls tmux's scrollback on a touch drag.
const TOUCH_LINE_PX = 24;

// The row a phone keyboard is missing. Termux, Blink and iSH all ship one for
// the same reason: without arrows there is no way to go back and fix a typo,
// and without Esc there is no way out of a menu.
//
// Kept deliberately short. It also had start-of-line, end-of-line and delete-word - the three
// glyphs nobody could name without hovering them, on a row where hovering is not available.
// Every one of them is a Ctrl chord the armed Ctrl below can still send, so nothing became
// impossible; the row just stopped spending a third of a phone's width on three characters.
const KEY_BAR = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  {
    label: '\u2190', seq: '\x1b[D', appSeq: '\x1bOD', title: 'Left'
  },
  {
    label: '\u2192', seq: '\x1b[C', appSeq: '\x1bOC', title: 'Right'
  },
  {
    label: '\u2191', seq: '\x1b[A', appSeq: '\x1bOA', title: 'Up / previous'
  },
  {
    label: '\u2193', seq: '\x1b[B', appSeq: '\x1bOB', title: 'Down / next'
  },
  {
    label: '\u21b5', seq: '\r', title: 'Enter'
  },
];

/**
 * The control code for a letter, so an armed Ctrl can be applied to it.
 */
function ctrlByteFor(key) {
  if (key.length !== 1) {
    return null;
  }

  const code = key.toUpperCase().charCodeAt(0);

  return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : null;
}

export default {
  name: 'PodTerminal',

  components: {
    Box, ChatPane, PodFileViewer, Row, UiButton, UiChip, UiSegmented, UiSpinner, UiText,
  },

  /**
   * The header the view around this pane draws its Terminal/Chat switch in (conversation-head.ts): the conversation
   * dialog's, a discussion's, a tab strip, the review agent's panel. None: the pane draws the switch itself, above
   * the transcript.
   */
  inject: { conversationHead: { from: CONVERSATION_HEAD, default: null } },

  props: {
    /** Handed to the chat: a name for a different look. See ChatPane's `skin`. */
    skin: {
      type:    String,
      default: '',
    },

    // Which conversation to attach to, when it is one of the agent pod's. One pane, one
    // session; it is a prop so a second pane would be a second conversation rather than a fight
    // over one.
    session: {
      type:    String,
      default: 'agent-1',
    },

    /**
     * What the pane runs: the assistant, or a plain login shell.
     *
     * Empty means "the CLI this conversation was made with" (its launch), and claude when nothing
     * recorded one. A caller that means a particular one -
     * the Terminal tab, which means a shell - says so and is not overridden.
     */
    mode: {
      type:      String,
      default:   '',
      validator: (value) => ['', 'claude', 'agy', 'shell'].includes(value),
    },

    // What to exec, spelled out, instead of the session/mode pair above. Another extension
    // placing this pane somewhere of its own - a workspace's conversation list, a pull request's
    // review, Extension Studio's editor over one of its dev-server pods - says exactly what it
    // wants run and where. Every pane is the same xterm, the same protocol, the same reconnect,
    // the same image paste and clickable paths; only what runs and in which pod differ, and
    // those are these four props.
    command: {
      type:    Array,
      default: null,
    },

    // Which pod, found rather than named: a pod's name changes across a restart and the pane
    // is expected to survive that by finding the new one. Async, answers the pod's name or null
    // while there is none. The agent pod unless told otherwise.
    findPod: {
      type:    Function,
      default: null,
    },

    namespace: {
      type:    String,
      default: AGENT_NS,
    },

    container: {
      type:    String,
      default: AGENT_CONTAINER,
    },

    // Where a pasted image is written in that pod, and the pane's home there (the user the
    // exec drops to reads it).
    imageDir: {
      type:    String,
      default: AGENT_IMAGE_DIR,
    },

    home: {
      type:    String,
      default: AGENT_HOME,
    },

    // What the overlay says while there is no pod, and what the pod is called in messages.
    waitingText: {
      type:    String,
      default: 'Waiting for the agent pod',
    },

    label: {
      type:    String,
      default: 'the agent',
    },

    /**
     * A socket of the host's own, for a terminal that is not one of the agent pod's conversations (a machine's,
     * MachineTerminal.vue): `(size, road) => url`, speaking a conversation terminal's protocol. It is opened, refused,
     * asked for again and given up on as a conversation's terminal is, with no pod to find and no chat beside it.
     */
    socketUrl: {
      type:    Function,
      default: null,
    },

    /**
     * The box at the terminal's bottom right, worded by the host: `{ text, tone, spinner, button }`, drawn whatever the
     * state, its button saying `box-action`. Null keeps the pane's own words and its Reconnect.
     */
    box: {
      type:    Object,
      default: null,
    },
  },

  /**
   * `state`: the connection's, for whatever is drawing a dot for it (the Studio's session row). `report`: what a host
   * that words the box needs, `{ state, status, retrying, gaveUp, drawn }`, `status` being the last Status the socket
   * sent. A refusal opens the socket for the Status that says why, so `state` is `open` with a `status` until it closes.
   * `typed`: the first key typed since the socket opened. `box-action`: the host's box button.
   */
  emits: ['state', 'report', 'typed', 'box-action'],

  watch: {
    state: {
      immediate: true,
      handler(v) {
        this.$emit('state', v);
      },
    },

    report: {
      immediate: true,
      handler(v) {
        this.$emit('report', v);
      },
    },
  },

  data() {
    // Structured from its first frame when this tab made it (conversationLaunch has dev-api's answer): before the
    // listing is read, the chat would otherwise start on tmux and draw the Chat/Terminal switch, then take it away.
    const born = conversationLaunch(this.session)?.adapter;
    // A machine chat is structured, whoever made it: agents-api starts no pane for one and refuses its terminal, so the
    // tmux face a reloaded tab would otherwise start on is one it cannot have (designs/machines/spec.md C12).
    const machine = conversationMachine(this.session) ? (this.mode === 'agy' ? 'acp' : 'stream-json') : '';
    const structured = born === 'acp' || born === 'stream-json' ? born : machine;

    return {
      VIEWS: CONVERSATION_VIEWS,
      /** Which CLI this person holds conversations with, when the caller did not say. */
      prefCli: '',
      /** Structured adapter preference (`'acp'` | `'stream-json'`) for terminal <-> chat hand-off. */
      prefAdapter: structured,
      /** A structured chat's agent runs in its terminal: the one time such a chat has the Chat/Terminal switch. */
      inTerminal:  false,
      /** The listing has named this conversation, so whether it is structured is known (`prefAdapter`). */
      listed:      false,
      KEY_BAR,
      // 'waiting' (no pod yet) | 'connecting' | 'open' | 'closed'
      state:        'waiting',
      // The path a clicked link opened, and the pod to read it from.
      viewerPath:   '',
      viewerPod:    '',
      fitFrame:     0,
      settleTimer:  null,
      kbInset:      0,
      touchY:       0,
      touchAcc:     0,
      // Set while an image is on its way into the pod, and if it failed to get there.
      pasting:      false,
      imageError:   '',
      error:        '',
      // A conversation's terminal that is being asked for again: what it last said, shown until it opens.
      notice:       '',
      // A switch to the terminal that waits on the chat's connection.
      switching:    '',
      // The terminal's own code could not be read (page-parts.ts partWords: `{ words, gone }`): nothing is connected.
      partLost:     null,
      // The last Status the socket sent on channel 3, which says how it ended (afterTerminalClose).
      heard:        null,
      // A spell of asking again: when it began, how many asks, the next one's timer, and whether
      // the reconnect under way is one of them.
      retrySince:   0,
      retries:      0,
      retryTimer:   null,
      retrying:     false,
      // A spell of asking again that ran out (terminalRetry's give-up), until a person reconnects or it opens.
      gaveUp:       false,
      // A key typed since the socket opened.
      typed:        false,
      // Output has come from a socket of this pane's: what a host words as reconnecting rather than connecting.
      drawn:        false,
      // The road the next conversation's socket opens on (C5): ui-aggregator-api's unless the open
      // before it learned it is absent, and why ('' for the aggregator's).
      road:         'ui-aggregator-api',
      roadWhy:      '',
      terminal:     null,
      fitAddon:     null,
      socket:       null,
      // Input typed before the socket opened, replayed on connect.
      backlog:      [],
      resizeObserver: null,
      podPollTimer: null,
      unmounted:    false,
      // Touch only: the keys a phone keyboard does not have, which are most of
      // what a TUI is driven with.
      showKeyBar:   false,
      ctrlArmed:    false,
      dprTimer:     null,
      /** Whether the chat says this person only reads it. */
      reader:       false,
      // The terminal, or the chat drawn over the same session. See ChatPane. A structured one has no terminal.
      view:         this.socketUrl ? 'terminal' : (structured ? 'chat' : rememberedView(this.session)),
    };
  },

  computed: {
    /** The CLI: the host's mode, else what the pane's own command names (shell.sh's fourth argument), else its launch. */
    runs() {
      const argv = this.command || [];
      const at = argv.indexOf('/seed/shell.sh');
      const named = at >= 0 && ['claude', 'agy'].includes(argv[at + 4]) ? argv[at + 4] : '';

      return this.mode || named || this.prefCli || 'claude';
    },

    /** Known CLI passed to ChatPane, left empty until mode, command, or launch identifies it. */
    chatMode() {
      const argv = this.command || [];
      const at = argv.indexOf('/seed/shell.sh');
      const named = at >= 0 && ['claude', 'agy'].includes(argv[at + 4]) ? argv[at + 4] : '';

      return this.mode || named || this.prefCli || '';
    },

    statusText() {
      return this.partLost?.words || {
        waiting:    this.waitingText,
        connecting: 'Connecting',
        closed:     'Disconnected',
      }[this.state] || '';
    },

    /** Structured conversations stream directly over ACP / stream-json with no tmux view needed; a host's socket has no chat, a reader only the chat. */
    showViewSwitch() {
      return !this.socketUrl && !this.reader && (this.inTerminal || !this.structuredAdapter());
    },

    /** A machine workspace's chat: its CLI runs on the machine, with no pane here to show as a terminal. */
    onMachine() {
      return Boolean(conversationMachine(this.session));
    },

    report() {
      return {
        state: this.state, status: this.heard, retrying: this.retrySince > 0, gaveUp: this.gaveUp, drawn: this.drawn,
      };
    },
  },

  async mounted() {
    // The switch goes in the view's header, which draws it from this claim; first, so it is there with the pane.
    this.conversationHead?.claim({
      uid:     this.$.uid,
      session: () => this.session,
      view:    () => this.view,
      setView: (view) => this.setView(view),
      hidden:  () => !this.showViewSwitch,
    });
    // Which CLI to open with, before anything is exec'd: the one this conversation was made with, never
    // Settings' default, which overrode the new-conversation menu's Claude Code with Antigravity
    // (2026-12-09). Claude when nothing recorded one: shell.sh then takes the pane's own record or launch,
    // where an explicit `agy` would force it.
    if (this.session && !this.socketUrl) {
      const record = await this.readListing();

      this.prefCli = conversationLaunch(this.session, record)?.cli === 'agy' ? 'agy' : '';
      if (this.structuredAdapter() && this.view === 'terminal') {
        this.view = 'chat';
      }
    }

    // A handle for looking at what this pane believes: which images it has read, which it gave
    // up on, what the grid is. Cheap, and the alternative is guessing from the outside.
    if (this.$el) {
      this.$el.__mcTerm = this;
    }

    // A chat never shown as a terminal makes none: every one of them loaded xterm and kept a canvas and a timer for it.
    if (this.view === 'terminal') {
      await this.setupTerminal();
    }
    // Closed while it was getting here: nothing below may be put on a page that has let it go.
    if (this.unmounted) {
      return;
    }
    /*
     * Attached only when it is wanted: the terminal on show, or a pane the chat has found running.
     *
     * Attaching is what starts a pane (shell.sh's `new-session -A`), so a conversation resting with
     * nobody in it was woken by being looked at - opening its tab, or its sheet on a phone, to read
     * what it said resumed claude in it (2026-11-26, two conversations woken by a screenshot). The
     * chat reads the transcript without a pane, and sending a message is what wakes it, as it says.
     */
    if (this.view === 'terminal') {
      this.attachTerminal();
    }

    // A socket that dropped while nobody was looking is the common case: a laptop sleeps, a tab
    // sits in the background for an hour, the pod restarts. Coming back to the tab is exactly
    // when somebody wants the session, so that is when it is reattached - rather than leaving
    // them to notice the dead pane and press a button.
    this.onRefocus = () => {
      this.reconnectIfDropped();
      // Coming back to the tab is also when a stale grid shows itself, so re-measure.
      this.settleFits();
    };
    this.onViewport = () => this.onViewportResize();
    this.onFontQuery = () => this.onFontSizeQuery();
    window.visualViewport?.addEventListener('resize', this.onViewport);
    window.visualViewport?.addEventListener('scroll', this.onViewport);
    this.onViewportResize();
    mobileQuery?.addEventListener?.('change', this.onFontQuery);
    this.xtermEl()?.addEventListener('touchstart', this.onTouchStartBound = (e) => this.onTouchStart(e), { passive: true });
    this.xtermEl()?.addEventListener('touchmove', this.onTouchMoveBound = (e) => this.onTouchMove(e), { passive: false });
    // The layout is not settled the moment this mounts: measure again once it is.
    this.settleFits();
    window.addEventListener('pagehide', this.detachClient);
    window.addEventListener('focus', this.onRefocus);
    document.addEventListener('visibilitychange', this.onRefocus);
    this.xtermEl()?.addEventListener('focusin', this.onRefocus);
    // A conversation somebody just opened takes the cursor here when the terminal is its view (chat-focus.ts);
    // in the chat view the chat's box takes it (ChatPane).
    this.takeFocus();
    this.stopFocus = onConversationFocus((id) => {
      if (id === this.agentConversation()) {
        this.takeFocus();
      }
    });
  },

  beforeUnmount() {
    this.unmounted = true;
    this.conversationHead?.release(this.$.uid);
    this.stopFocus?.();
    clearTimeout(this.settleTimer);
    cancelAnimationFrame(this.fitFrame);
    window.visualViewport?.removeEventListener('resize', this.onViewport);
    window.visualViewport?.removeEventListener('scroll', this.onViewport);
    mobileQuery?.removeEventListener?.('change', this.onFontQuery);
    this.xtermEl()?.removeEventListener('touchstart', this.onTouchStartBound);
    this.xtermEl()?.removeEventListener('touchmove', this.onTouchMoveBound);
    window.removeEventListener('focus', this.onRefocus);
    document.removeEventListener('visibilitychange', this.onRefocus);
    this.xtermEl()?.removeEventListener('focusin', this.onRefocus);
    clearTimeout(this.podPollTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.dprTimer);
    this.resizeObserver?.disconnect();
    window.removeEventListener('pagehide', this.detachClient);
    // Only this end goes away. The tmux session in the pod keeps running, which
    // is the whole point of it: reopening the editor reattaches to it.
    this.detachClient();
    this.socket?.disconnect();
    this.stopTheme?.(); // ── theme ──
    this.terminal?.dispose();
  },

  methods: {
    xtermEl() {
      return this.$refs.xterm?.$el || this.$refs.xterm;
    },

    /** The terminal's connection, once: see mounted for when it is wanted. */
    async attachTerminal() {
      if (this.attachAsked || this.unmounted) {
        return;
      }
      this.attachAsked = true;
      await this.setupTerminal();
      if (!this.partLost) {
        this.connectWhenPodIsUp();
      }
    },

    /** What the line over a terminal whose code did not load offers: the page again, or only the code. */
    partAgain() {
      if (this.partLost?.gone) {
        reloadPart();

        return;
      }
      this.partLost = null;
      this.terminalMade = null;
      this.attachAsked = false;
      this.attachTerminal();
    },

    /** This conversation as the listing has it, if it does, with its adapter kept. */
    async readListing() {
      const heard = await heardConversations().catch(() => null);
      const record = (heard?.conversations || []).find((c) => c?.id === this.session);

      this.listed ||= !!record;
      if (record?.endedByShare) {
        // Nothing runs it any more, whatever it ran on and whichever face it was last seen in: attaching would start one.
        this.reader = true;
        this.prefAdapter = '';
        this.view = 'chat';
      } else if (record?.adapter === 'acp' || record?.adapter === 'stream-json') {
        this.prefAdapter = record.adapter;
      }

      return record;
    },

    /** Active structured adapter (`'acp'` or `'stream-json'`) for this conversation, or `''` for tmux. */
    structuredAdapter() {
      const raw = this.$refs.chat?.adapterMode;
      const live = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;

      if (live === 'acp' || live === 'stream-json') {
        return live;
      }

      return this.prefAdapter === 'acp' || this.prefAdapter === 'stream-json' ? this.prefAdapter : '';
    },

    /** The chat's word on the pane: `open` once it is running, which is when the terminal follows. */
    onChatState(state) {
      if (state === 'open' && !this.structuredAdapter()) {
        this.attachTerminal();
      }
    },

    /** The chat's adapter, and whether its terminal has it: undefined, and as it was here, until the chat has heard. */
    onChatAdapter(mode, inTerminal) {
      this.inTerminal = !this.onMachine && (inTerminal ?? this.inTerminal);
      if (mode === 'acp' || mode === 'stream-json') {
        this.prefAdapter = mode;
        if (this.view === 'terminal') {
          this.view = 'chat';
        }
      } else if (mode === 'tmux' && !this.onMachine && !this.inTerminal) {
        this.prefAdapter = '';
      }
    },

    /**
     * Terminal or chat: two faces of one conversation; the choice is kept per conversation. A structured conversation is
     * handed to its terminal first, on the chat's connection: the view changes only once that is done, and stays when it
     * cannot be (ER-5). Inert while it waits, so a second press does nothing. Chat only shows the chat: a view ends
     * nobody's turn, and the chat itself has the button that stops the terminal.
     */
    async setView(view) {
      const prev = this.view;

      if (this.switching) {
        return;
      }
      if (view === 'terminal' && this.onMachine) {
        return;
      }
      if (view === 'terminal' && prev !== 'terminal') {
        const adapter = this.structuredAdapter();

        if (adapter) {
          this.switching = 'terminal';
          // Its code before anything: a chat handed to a terminal that cannot be drawn is gone from this tab. The page
          // says why it did not load (page-parts.ts).
          if (!(await terminalCode().catch(() => null))) {
            this.switching = '';

            return;
          }
          const handed = await this.$refs.chat?.handoffToTmux?.()?.catch?.(() => false);

          this.switching = '';
          // The chat stays, saying why on its error line.
          if (!handed) {
            return;
          }
          this.prefAdapter = adapter;
          this.inTerminal = true;
        }
      } else if (prev === 'terminal' && view === 'chat' && this.structuredAdapter()) {
        // Let go of, and not asked for again: a terminal opened behind the chat would take the conversation back.
        clearTimeout(this.retryTimer);
        this.detachClient();
        const leaving = this.socket;

        if (leaving) {
          leaving.devLeaving = true;
          leaving.disconnect();
        }
        this.socket = null;
        this.attachAsked = false;
        this.state = 'closed';
      }
      this.view = view;
      try {
        localStorage.setItem(VIEW_KEY(this.session), view);
      } catch { /* a browser without storage forgets, which is fine */ }
      if (view === 'terminal') {
        // The terminal asked for: attached now, which starts a resting pane (and says so by doing it).
        this.attachTerminal();
        this.$nextTick(() => {
          this.scheduleFit?.();
          this.terminal?.focus?.();
        });
      }
    },

    /**
     * Type something at the prompt on the user's behalf, then put them back
     * where they were: focused, and at the bottom of the scrollback.
     *
     * Avoid re-focusing if xterm's textarea is already focused: calling focus()
     * immediately after sending bare Esc (`\x1b`) can emit a focus-in sequence
     * (`\x1b[I`) inside tmux's escape-time window and swallow the Esc key.
     */
    sendKeys(data) {
      this.send(STDIN + base64Encode(data));
      this.terminal?.scrollToBottom();
      const textarea = this.xtermEl()?.querySelector?.('textarea.xterm-helper-textarea');

      if (!textarea || document.activeElement !== textarea) {
        this.terminal?.focus();
      }
    },

    tapKey(key) {
      const seq = typeof key === 'string'
        ? key
        : (key.appSeq && this.terminal?.modes?.applicationCursorKeysMode ? key.appSeq : key.seq);

      this.sendKeys(seq);
      this.ctrlArmed = false;
    },

    // Sticky rather than held: a touch screen has no chords, so Ctrl applies to
    // whatever is typed next.
    armCtrl() {
      this.ctrlArmed = !this.ctrlArmed;
      const textarea = this.xtermEl()?.querySelector?.('textarea.xterm-helper-textarea');

      if (!textarea || document.activeElement !== textarea) {
        this.terminal?.focus();
      }
    },

    /**
     * Is the canvas drawing at the display's resolution? Its backing store has
     * to be its CSS size times the device pixel ratio; anything else is the
     * browser rescaling a bitmap, which is what soft glyphs actually are.
     */
    canvasScaleWrong() {
      const canvas = this.xtermEl()?.querySelector('canvas.xterm-text-layer');

      if (!canvas) {
        return false;
      }

      const rect = canvas.getBoundingClientRect();

      if (rect.width < 20 || rect.height < 20) {
        return false;
      }

      const dpr = window.devicePixelRatio || 1;

      return Math.abs((canvas.width / rect.width) - dpr) > 0.05
        || Math.abs((canvas.height / rect.height) - dpr) > 0.05;
    },

    /** The terminal itself, made once, when it is first wanted. */
    setupTerminal() {
      this.terminalMade ||= this.makeTerminal();

      return this.terminalMade;
    },

    async makeTerminal() {
      let code = null;

      try {
        code = await terminalCode();
      } catch (e) {
        this.partLost = partWords(e) || { words: String(e?.message || e), gone: false };
      }
      if (!code || this.unmounted) {
        return;
      }
      // Raw, as the addon is: through this component's proxy each chunk of output was read a property at a time.
      const terminal = markRaw(new code.Terminal({
        allowProposedApi: true,
        cursorBlink:      true,
        fontSize:         terminalFontSize(),
        // Harness Terminal is bundled with the extension (assets/fonts). The
        // rest of the list is what a browser has anyway, for the moment before
        // the webfont loads and for the case where it failed to.
        fontFamily:       '"Harness Terminal", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        // ── theme: the dashboard's light or dark, with an ANSI palette for each (terminal-theme.mjs) ──
        theme:            pageTerminalTheme(),
      }));
      // ── theme: any foreground lifted to 4.5:1 against its cell, whatever a program paints ──
      terminal.options.minimumContrastRatio = TERMINAL_MIN_CONTRAST;

      this.fitAddon = markRaw(new code.FitAddon());
      terminal.loadAddon(this.fitAddon);
      // Canvas rather than webgl: this pane sits next to an iframe running a
      // whole second dashboard, and webgl contexts are a limited resource.
      terminal.loadAddon(new code.CanvasAddon());

      // tmux emits the selection as OSC 52 when a drag ends (see pod/tmux.conf),
      // which is what makes drag-select copy to the browser clipboard. Without
      // a handler the sequence is silently dropped.
      terminal.parser.registerOscHandler(52, (payload) => {
        const encoded = payload.split(';')[1];

        try {
          navigator.clipboard?.writeText(base64Decode(encoded));
        } catch { /* clipboard permission, or a payload that isn't base64 */ }

        return true;
      });

      terminal.open(this.xtermEl());
      terminal.onData((input) => {
        this.noteTyped();
        // Mobile soft keyboards (Android IME / iOS) often emit keydown with key='Unidentified',
        // bypassing attachCustomKeyEventHandler; apply an armed Ctrl here as well so Ctrl+<key>
        // chords work reliably on touch screens.
        if (this.ctrlArmed && input.length === 1) {
          const byte = ctrlByteFor(input);

          if (byte) {
            this.ctrlArmed = false;
            this.send(STDIN + base64Encode(byte));

            return;
          }
        }
        this.send(STDIN + base64Encode(input));
      });

      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') {
          return true;
        }

        // Ctrl/Cmd+V is read off the clipboard directly. xterm handles the keystroke itself and
        // no `paste` event follows it, so the DOM listener below never sees a screenshot pasted
        // the ordinary way - which is the way everybody pastes one. Text is left alone: this
        // only claims the keystroke when the clipboard actually holds an image.
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'v') {
          this.pasteFromClipboard();
        }

        // Ctrl armed from the key bar applies to the next character typed:
        // there is no chord on a touch screen.
        if (this.ctrlArmed) {
          const byte = ctrlByteFor(event.key);

          if (byte) {
            event.preventDefault();
            this.ctrlArmed = false;
            this.sendKeys(byte);

            return false;
          }
        }

        // Shift+Enter inserts a newline instead of submitting, so a list can be
        // typed into the assistant's composer.
        if (event.key === 'Enter' && event.shiftKey) {
          event.preventDefault();
          this.sendKeys('\x1b\r');

          return false;
        }

        return true;
      });

      // A phone has no arrows, Esc, Tab or Ctrl, and those are how a TUI is
      // driven. Every mobile terminal grows this row for the same reason.
      this.showKeyBar = window.matchMedia?.('(pointer: coarse)').matches || false;

      // The canvas renderer sizes its backing store by devicePixelRatio when it
      // lays out. Change the ratio afterwards - browser zoom, or a window moved
      // to a display with a different scale - and it keeps drawing at the old
      // resolution, which the browser then rescales: the terminal goes soft
      // while everything around it stays sharp. Some of those changes arrive
      // with no event to hang this off, so it is a slow check rather than a
      // listener.
      this.dprTimer = setInterval(() => {
        if (document.hidden || !this.canvasScaleWrong()) {
          return;
        }

        this.terminal?.clearTextureAtlas?.();
        this.fit();
      }, 2000);

      // An image pasted or dropped on the pane becomes a file in the pod, and its path is
      // typed at the prompt. That is the whole trick: claude reads an image from a path, so
      // handing it one is the same thing as attaching it. xterm's own paste handling only ever
      // sees text, which is why this listens on the element rather than through the terminal.
      const pane = this.xtermEl();

      // Capture, not bubble. xterm's paste handler lives on the textarea inside this element and
      // calls stopPropagation, so a listener here never sees a real Ctrl+V - only the synthetic
      // events a test dispatches at this element directly, which is exactly how this looked
      // tested and was not. Capture runs on the way down, ahead of xterm.
      pane.addEventListener('paste', (event) => this.onImages(event, event.clipboardData), true);
      pane.addEventListener('dragover', (event) => event.preventDefault());
      pane.addEventListener('drop', (event) => this.onImages(event, event.dataTransfer));

      this.terminal = terminal;
      // ── theme: and again whenever Rancher switches the body between light and dark ──
      this.stopTheme = watchTerminalTheme((theme) => {
        terminal.options.theme = theme;
      });

      // Paths and URLs the session prints become links. xterm's own provider is what the
      // harness terminal uses and it activates fine with tmux mouse reporting on - an overlay
      // of anchors over the screen does not, because it takes the clicks that focus the
      // terminal and typing stops working.
      terminal.registerLinkProvider({ provideLinks: (row, callback) => callback(this.linksFor(row, terminal)) });

      // The pane is resizable (the editor's divider) and the window is too, so
      // the size is watched rather than taken once.
      this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
      this.resizeObserver.observe(this.xtermEl());
      this.fit();
    },

    // Wait for a pod, then connect. It is a wait rather than an error because the pod is made
    // for us: the editor will not mount this pane until the install has reported the Deployment
    // exists. This used to call ensureExtension itself, which made the object the checklist was
    // about to report on and so kept the install invisible - the same mistake in three places.
    async connectWhenPodIsUp() {
      // Whatever went wrong last time is over: this is a fresh wait, and the
      // error belongs to the connection that ended. Left in place, the exec
      // subresource's parting shot when a pod is killed ("exit code 137") would
      // sit there as the status forever, because the overlay shows the error in
      // preference to the state and nothing else clears it until a socket
      // opens, which cannot happen while there is no pod.
      this.error = '';
      if (this.socketUrl && !this.unmounted) {
        this.connect(null);

        return;
      }

      while (!this.unmounted) {
        const pod = await this.locatePod();

        // Closed while the pod was looked for: a socket opened now would be nobody's to close.
        if (pod && !this.unmounted) {
          this.connect(pod);

          return;
        }

        this.state = 'waiting';
        await new Promise((resolve) => {
          this.podPollTimer = setTimeout(resolve, POD_POLL_MS);
        });
      }
    },

    /** The pod, from whoever knows how to find it; the agent pod by default. */
    async locatePod() {
      try {
        return this.findPod ? await this.findPod() : await agentPod();
      } catch {
        return null;
      }
    },

    /**
     * Open the terminal's socket.
     *
     * One of the agent pod's conversations goes through dev-api to agents-api (step A5b), so the page
     * opens nothing into that pod. A pane anywhere else has no agents-api in front of it and is the
     * exec subresource, as it always was (podExecUrl). Both speak `base64.channel.k8s.io`, so
     * everything after the URL is the same.
     */
    connect(pod) {
      const target = this.terminalTarget();
      const road = this.road;
      const because = this.roadWhy;
      const url = target?.url ? target.url(this.terminalSize(), road) : target ? conversationTerminalUrl(target.id, target.mode, this.terminalSize(), road) : this.podExecUrl(pod);
      const socket = new Socket(url, false, 0, 'base64.channel.k8s.io');
      let opened = false;

      // A fallback lasts one open: the next one tries the aggregator again.
      this.road = 'ui-aggregator-api';
      this.roadWhy = '';
      this.heard = null;

      socket.addEventListener(EVENT_CONNECTING, () => {
        this.state = 'connecting';
        this.error = '';
      });

      socket.addEventListener(EVENT_CONNECTED, () => {
        opened = true;
        if (target) {
          notePageStream({
            stream: 'terminal', path: road, status: 101, why: because, at: new Date().toISOString(),
          });
        }
        this.state = 'open';
        this.gaveUp = false;
        this.typed = false;
        this.fit();
        this.flush();
        this.terminal?.focus();
      });

      socket.addEventListener(EVENT_CONNECT_ERROR, () => {
        this.state = 'closed';
        // dev-api's socket that did not open is asked for again, and says so (afterTerminalClose).
        if (!target) {
          this.error = 'Could not open a shell in the pod';
        }
      });

      socket.addEventListener(EVENT_DISCONNECTED, () => {
        // One this pane let go of says nothing of the one that takes its place.
        if (socket.devLeaving) {
          return;
        }
        this.state = 'closed';
        if (target) {
          if (!opened && road === 'ui-aggregator-api') {
            this.afterAggregatorRefused(socket, url, pod);
          } else {
            this.afterTerminalClose();
          }
        }
      });

      socket.addEventListener(EVENT_MESSAGE, (event) => {
        const data = event.detail.data;
        const channel = data.substr(0, 1);
        const message = base64Decode(data.substr(1));

        // stdout and stderr are both the pane; there is one TTY behind them.
        if (channel === STDOUT || channel === STDERR) {
          // Output is a terminal that works: any spell of asking for it again is over.
          if (this.retrySince || this.notice) {
            this.retrySince = 0;
            this.retries = 0;
            this.notice = '';
          }
          this.drawn = true;
          this.terminal?.write(message);

          return;
        }

        if (channel === ERROR && message) {
          // Not output: a Status object saying how the exec ended. Printing it
          // would put `{"status":"Success"}` on screen every time a shell exits
          // normally, so only a failure is worth surfacing, and as a status
          // rather than as terminal output.
          try {
            const status = JSON.parse(message);

            this.heard = status;
            // One that says to wait (dev-api's terminal not there yet) is a notice while it is asked
            // for again; any other failure is the error, as an exec's always was.
            if (status.status !== 'Success' && status.details?.retryAfterSeconds) {
              this.notice = status.message || '';
            } else if (status.status !== 'Success') {
              this.error = status.message || 'The shell exited with an error';
            }
          } catch {
            this.error = message;
          }
        }
      });

      this.socket = socket;
      socket.connect();
    },

    /**
     * Which conversation's terminal this is and how it is attached, when dev-api can open it: one of
     * the agent pod's conversations (agentConversation), attached by shell.sh as every caller attaches
     * one, whose fourth argument is the mode. Null for anything else, which is an exec's.
     */
    terminalTarget() {
      if (this.socketUrl) {
        return { url: this.socketUrl };
      }
      const id = this.agentConversation();
      const argv = this.command?.length ? this.command : sessionCommand(this.session, this.runs);
      const at = argv.indexOf('/seed/shell.sh');

      if (!id || at < 0 || !isConversationId(id)) {
        return null;
      }

      return { id, mode: argv[at + 4] || 'claude' };
    },

    /**
     * The exec subresource, for a pane that is not one of the agent pod's conversations: a pod the
     * host finds itself, another namespace, or a command that carries itself into another pod. No
     * agents-api serves those, so they are opened where they run, as every pane was before step A5b.
     */
    podExecUrl(pod) {
      const argv = this.command?.length ? this.command : sessionCommand(this.session, this.runs);

      return execUrl(pod, argv, true, this.container, this.namespace);
    },

    /** The grid as measured, for the pane to be drawn at from its first frame; none before there is one. */
    terminalSize() {
      const { cols = 0, rows = 0 } = this.terminal || {};

      return cols >= MIN_COLS && rows >= MIN_ROWS ? { cols, rows } : {};
    },

    /**
     * A conversation's terminal through ui-aggregator-api closed without opening (C5). A socket cannot
     * say why, so its path is asked once with a plain GET (ui-aggregator-stream.mjs): a 404 or a 503
     * nobody marked is the aggregator absent, and the same terminal opens by dev-api's service proxy at
     * once; anything else (the aggregator there, the person refused) is a close like any other, asked for
     * again on the aggregator's road (afterTerminalClose). Nothing is done if another socket has been
     * opened, or the pane has gone, meanwhile.
     */
    async afterAggregatorRefused(socket, url, pod) {
      const why = await uiAggStreamProbe(url);

      notePageStream({
        stream: 'terminal', path: why.absent ? 'dev-api' : 'ui-aggregator-api', status: why.status, why: why.why, at: new Date().toISOString(),
      });
      if (this.unmounted || this.socket !== socket) {
        return;
      }
      if (why.absent) {
        this.road = 'dev-api';
        this.roadWhy = why.why;
        this.connect(pod);

        return;
      }
      this.afterTerminalClose();
    },

    /**
     * A conversation's terminal closed, and nobody here closed it.
     *
     * Asked for again by itself while the Status it ended with says to wait, or when it ended with
     * none - it never opened (a dev-api from before this route, or none answering) or it dropped on the
     * way (dev-api replaced): tmux kept the pane, so opening it again only redraws it. For
     * TERMINAL_RETRY_MS from the first refusal, then it says it gave up (terminal-socket.mjs,
     * terminalRetry). Anything else - the shell ended, too many terminals, a pod with no PTY - is left
     * closed with what it said, for a person to reconnect, as an exec's end always was. A tab nobody
     * is looking at waits for somebody to come back to it (reconnectIfDropped), as before.
     */
    afterTerminalClose() {
      if (this.unmounted) {
        return;
      }
      const next = terminalRetry({
        status: this.heard, since: this.retrySince, now: Date.now(), attempt: this.retries,
      });

      if (!next.retry) {
        if (next.said) {
          this.error = next.said;
        }
        this.gaveUp = Boolean(next.said);
        this.notice = '';
        this.retrySince = 0;
        this.retries = 0;

        return;
      }
      if (document.hidden) {
        this.notice = '';

        return;
      }
      this.retrySince = this.retrySince || Date.now();
      this.retries += 1;
      this.notice = next.said;
      this.state = 'connecting';
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.retrying = true;
        this.reconnect();
      }, next.delayMs);
    },

    /**
     * Reattach, but only if this end is actually dead.
     *
     * Focus fires for every click into the pane and every tab switch, and tearing down a healthy
     * socket on each of those would drop the session it is meant to protect. `waiting` is a pod
     * that has not come up yet and `connecting` is already on its way, so neither is ours to
     * restart either.
     */
    async reconnectIfDropped() {
      // A refusal (409) is final until what it was refused for is mended: asked again on every focus, a machine whose
      // sign-in is refused would be refused on every focus too. A person's Reconnect still asks.
      const dropped = () => !this.unmounted && !document.hidden && this.state === 'closed' && Number(this.heard?.code) !== 409;

      if (!dropped()) {
        return;
      }
      // A chat that has moved off its terminal since: opening one would take the conversation back to it. One that no
      // listing has named may be such a chat, so it is asked about first, and left as it is while that is not known.
      if (this.agentConversation()) {
        if (!this.listed && !this.structuredAdapter()) {
          await this.readListing();
        }
        if (this.structuredAdapter() || !this.listed || !dropped()) {
          return;
        }
      }

      this.reconnect();
    },

    /** Reattach: tmux still has the session, so this picks up where it left off rather than starting anything. */
    async reconnect() {
      // A person's reconnect, or a tab come back to, starts a fresh spell of asking; the timer's goes on with one.
      if (!this.retrying) {
        this.retrySince = 0;
        this.retries = 0;
        this.notice = '';
        this.gaveUp = false;
      }
      this.retrying = false;
      clearTimeout(this.retryTimer);
      const leaving = this.socket;

      // On its way from here on: a tab come back to says so twice (its focus, and that it is visible), and a second
      // connection drew all of the output twice.
      this.state = 'connecting';
      this.socket = null;
      // Closed from here: not a close to answer by asking again.
      if (leaving) {
        leaving.devLeaving = true;
      }
      await leaving?.disconnect();
      this.terminal?.reset();
      this.connectWhenPodIsUp();
    },

    /**
     * The whole logical line a row belongs to, and how to get back from it to the screen.
     *
     * A path or a URL longer than the pane wraps, and xterm keeps the continuation in the next
     * row with `isWrapped` set. Reading one row at a time therefore sees two halves of a name
     * and matches neither - or worse, matches each half as a link to something that does not
     * exist. Rows in a wrapped run are exactly `cols` wide, so an index into the joined text maps
     * straight back to a row and a column.
     */
    logicalLine(terminal, row) {
      const buf = terminal.buffer.active;
      let first = row;

      while (first > 1 && buf.getLine(buf.viewportY + first - 1)?.isWrapped) {
        first -= 1;
      }

      let text = '';
      let last = first;

      for (let r = first; r <= terminal.rows; r++) {
        const line = buf.getLine(buf.viewportY + r - 1);

        if (!line || (r > first && !line.isWrapped)) {
          break;
        }

        const next = buf.getLine(buf.viewportY + r);
        const continues = !!next?.isWrapped;

        // Every row but the last in the run is full width, so it is taken untrimmed - trimming
        // would lose the columns that make the index arithmetic work.
        text += continues ? line.translateToString(false) : line.translateToString(true);
        last = r;

        if (!continues) {
          break;
        }
      }

      return {
        text,
        first,
        last,
        at: (index) => ({ row: first + Math.floor(index / terminal.cols), col: index % terminal.cols }),
      };
    },

    /**
     * The links on a row: every URL, and every path that looks like one on purpose.
     *
     * Matched against the whole logical line, so a name that wrapped is one link rather than two
     * broken halves. The range can span rows, which is what makes the underline continue onto
     * the next one and either half open the same thing.
     */
    linksFor(row, terminal) {
      const line = terminal.buffer.active.getLine(row - 1);

      if (!line) {
        return undefined;
      }

      const logical = this.logicalLine(terminal, row);
      const { text } = logical;
      const links = [];
      const taken = [];
      const add = (raw, index, activate) => {
        if (taken.some(([s2, e2]) => index < e2 && s2 < index + raw.length)) {
          return;
        }

        taken.push([index, index + raw.length]);

        const from = logical.at(index);
        const to = logical.at(index + raw.length - 1);

        // Only offer it on the rows it actually covers: xterm asks per row, and a link claiming
        // rows it does not touch would underline text it has nothing to do with.
        if (row < from.row || row > to.row) {
          return;
        }

        links.push({
          range: {
            start: { x: from.col + 1, y: from.row }, end: { x: to.col + 1, y: to.row },
          },
          text:        raw,
          decorations: { pointerCursor: true, underline: true },
          activate,
        });
      };

      URL_RE.lastIndex = 0;
      for (let hit = URL_RE.exec(text); hit; hit = URL_RE.exec(text)) {
        const raw = hit[0].replace(TRAILING, '');

        add(raw, hit.index, (_event, t) => window.open(t, '_blank', 'noopener'));
      }

      PATH_RE.lastIndex = 0;
      for (let hit = PATH_RE.exec(text); hit; hit = PATH_RE.exec(text)) {
        const raw = (hit[1] || '').replace(TRAILING, '');
        const index = hit.index + hit[0].indexOf(hit[1] || '');

        if (raw.length < 3 || NOT_A_PATH.test(raw)) {
          continue;
        }

        // A relative path has to look like one: a file with an extension, or deep enough that it
        // cannot be a sentence with a slash in it.
        const rooted = /^[~/.]/.test(raw);
        const hasExt = /\.[A-Za-z0-9]{1,8}$/.test(raw);
        const depth = (raw.match(/\//g) || []).length;

        if (!rooted && !hasExt && depth < 2) {
          continue;
        }

        // The line reference an agent appends (file.ts:253) is not part of the name.
        add(raw, index, (_event, t) => this.openPath(t.replace(/:\d+(?::\d+)?$/, '')));
      }

      return links.length ? links : undefined;
    },

    /**
     * The clipboard, for when the keystroke never becomes a paste event this can see.
     *
     * Reading it needs permission the browser may refuse; saying so beats the silence that made
     * a refused read look like nothing had happened at all.
     */
    async pasteFromClipboard() {
      try {
        const items = await navigator.clipboard.read();

        for (const item of items) {
          const type = item.types.find((t) => t.startsWith('image/'));

          if (!type) {
            continue;
          }

          const blob = await item.getType(type);

          await this.onImages({ preventDefault: () => {} }, { files: [new File([blob], 'clipboard', { type })] });

          return;
        }
      } catch (e) {
        this.imageError = `could not read the clipboard: ${ e.message || e }`;
        setTimeout(() => {
          this.imageError = '';
        }, 6000);
      }
    },

    /** Open a path from this session's own pod. */
    async openPath(path) {
      const pod = await this.locatePod();

      if (!pod) {
        return;
      }

      this.viewerPod = pod;
      this.viewerPath = path;
    },

    /** The terminal takes the cursor, when this conversation was asked to have it and the terminal is what shows it. */
    takeFocus() {
      if (this.view === 'terminal' && takeConversationFocus(this.agentConversation())) {
        this.$nextTick(() => focusUnlessBusy(this.terminal?.textarea));
      }
    },

    /**
     * The conversation this pane is, when it is one of the agent pod's own: then an image goes to it
     * through dev-api (step A5a), and '' means a pane in another pod, which still takes one by exec.
     * The same test the chat makes (chat-conversation.ts, inAgentPod).
     */
    agentConversation() {
      const argv = this.command?.length ? this.command : sessionCommand(this.session, this.runs);
      const at = argv.indexOf('/seed/shell.sh');

      if (this.socketUrl || this.findPod || this.namespace !== AGENT_NS || kubectlPrefix(argv).length) {
        return '';
      }

      return at >= 0 ? argv[at + 1] : this.session;
    },

    async onImages(event, source) {
      const files = [...(source?.files || [])].filter((file) => file.type.startsWith('image/'));

      // A host's socket reaches no pod an image could be written to.
      if (!files.length || this.socketUrl) {
        return;
      }

      event.preventDefault();
      this.imageError = '';

      const conversation = this.agentConversation();

      if (conversation) {
        for (const file of files) {
          try {
            this.pasting = true;
            // One request, which a screenshot over the limit would have refused whole: made a JPEG first.
            const { bytes, extension } = await fitImage(file, file.size > IMAGE_MAX && typeof createImageBitmap === 'function');
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const path = await writeConversationImage(conversation, `${ stamp }.${ extension }`, bytes);

            this.send(STDIN + base64Encode(`${ path } `));
          } catch (e) {
            this.imageError = e.message || String(e);
          } finally {
            this.pasting = false;
          }
        }

        return;
      }

      // The same pod the session is attached to, resolved the same way the socket resolves it,
      // so an image lands in the filesystem the shell on screen is actually looking at.
      const pod = await this.locatePod();

      if (!pod) {
        this.imageError = 'no running pod to write the image to';

        return;
      }

      for (const file of files) {
        // Named for when it arrived rather than what the clipboard called it: a pasted
        // screenshot is usually called `image.png` every single time.
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const extension = (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '');
        // In this conversation's own directory, which is what lets ending it take its pictures
        // with it. See imagePathFor.
        const path = imagePathFor(this.imageDir, this.session, `${ stamp }.${ extension }`);

        try {
          this.pasting = true;
          await writeImageToPod(
            {
              pod, container: this.container, namespace: this.namespace, home: this.home,
            },
            path, await file.arrayBuffer(), this.label,
          );
          // A trailing space, so a second image or a sentence after it does not run together
          // with the path.
          this.send(STDIN + base64Encode(`${ path } `));
        } catch (e) {
          this.imageError = e.message || String(e);
        } finally {
          this.pasting = false;
        }
      }
    },

    /** The first key typed on an open socket, said once: a host's box may say something only until then. */
    noteTyped() {
      if (!this.typed && this.state === 'open') {
        this.typed = true;
        this.$emit('typed');
      }
    },

    /**
     * Tell tmux this terminal is leaving, with its own detach keys.
     *
     * For an exec, closing the socket does not do it: the kubelet leaves an exec's process running, so
     * the client stays attached in the pod for good, one per page load, and a tab that dies without
     * getting here is what `sessions.sh reap-clients` is for. A conversation's terminal through dev-api
     * (step A5b) is hung up on by agents-api when its socket closes; detaching first costs nothing.
     */
    detachClient() {
      // A host's socket ends its own client when it closes; its tmux, if any, is the person's, prefix and all.
      if (this.state === 'open' && !this.socketUrl) {
        this.socket.send(STDIN + base64Encode('\x02d'));
      }
    },

    send(frame) {
      if (this.state === 'open') {
        this.socket.send(frame);
      } else {
        this.backlog.push(frame);
      }
    },

    /**
     * Type a line into the session from outside it, as the Studio composer does.
     *
     * This is exactly what a person typing the same words would produce - stdin, then a
     * carriage return - so claude cannot tell the two apart, and neither can the terminal:
     * the text appears in the scrollback the way anything else typed does.
     *
     * `\r` rather than `\n`, matching what xterm sends for Enter. A newline reaches most
     * readline implementations as a literal rather than as a submit.
     */
    sendText(text) {
      if (!text) {
        return;
      }

      this.send(STDIN + base64Encode(`${ text }\r`));
    },

    flush() {
      const backlog = this.backlog;

      this.backlog = [];
      backlog.forEach((frame) => this.socket.send(frame));
    },

    fit() {
      // Measuring a box that is not laid out yet is how the grid ends up a sliver and stays
      // there: fit() commits an 11x5 grid quite happily, and nothing measures again until
      // something forces a resize. Skip until there is a real box.
      const box = this.xtermEl()?.getBoundingClientRect();

      if (!this.fitAddon || !box || box.width < 40 || box.height < 20) {
        return;
      }

      try {
        this.fitAddon.fit();
        this.sendResize();
      } catch { /* a fit against a box mid-layout */ }
    },

    sendResize() {
      if (this.state !== 'open' || !this.terminal) {
        return;
      }

      const { cols, rows } = this.terminal;

      // A grid this small is a bad measurement, and telling tmux about it makes it repaint the
      // pane at that size - which is the state somebody then has to resize the window to escape.
      if (!cols || !rows || cols < MIN_COLS || rows < MIN_ROWS) {
        return;
      }

      this.send(RESIZE + base64Encode(JSON.stringify({ Width: Math.floor(cols), Height: Math.floor(rows) })));
    },

    /**
     * Re-fitting alone does not repair a bad paint.
     *
     * FitAddon.fit() only resizes when the computed grid DIFFERS from what the terminal already
     * has, so a terminal that measured its box while the font or the canvas was not ready keeps
     * its wrong-looking output for ever: every later fit is a no-op. That is why the fix has
     * always been to resize the window by hand.
     *
     * So this does three things a fit cannot: re-measure the character cell, drop the glyph
     * cache, and repaint every row.
     */
    revive() {
      if (!this.terminal) {
        return;
      }

      try {
        this.terminal.clearTextureAtlas?.();
      } catch { /* older xterm */ }
      try {
        this.terminal._core?._charSizeService?.measure?.();
      } catch { /* private, and allowed to move */ }

      const box = this.xtermEl()?.getBoundingClientRect();
      const dims = box && box.width >= 40 && box.height >= 20 ? this.fitAddon?.proposeDimensions() : null;

      if (dims && Number.isFinite(dims.cols) && Number.isFinite(dims.rows) && dims.cols >= MIN_COLS && dims.rows >= MIN_ROWS) {
        try {
          if (dims.cols !== this.terminal.cols || dims.rows !== this.terminal.rows) {
            this.terminal.resize(dims.cols, dims.rows);
          } else {
            // The numbers already match, so resize() would decline. Bounce by a column and back:
            // that is a real relayout, which re-sizes the renderer's canvas as well as the grid,
            // and is exactly what dragging the window edge did by hand.
            this.terminal.resize(Math.max(MIN_COLS, dims.cols - 1), dims.rows);
            this.terminal.resize(dims.cols, dims.rows);
          }

          this.sendResize();
        } catch { /* ignore */ }
      }

      try {
        this.terminal.refresh(0, this.terminal.rows - 1);
      } catch { /* ignore */ }
    },

    /** Coalesce the several triggers into one pass per frame. */
    scheduleFit(hard = false) {
      if (this.fitFrame) {
        return;
      }

      this.fitFrame = requestAnimationFrame(() => {
        this.fitFrame = 0;

        if (hard) {
          this.revive();
        } else {
          this.fit();
        }
      });
    },

    /**
     * Becoming visible is not one moment: the element is inserted, the flex layout settles, the
     * font resolves, and the first frame paints - each a chance to measure too early. One revive
     * once the layout has had a frame or two, rather than a burst of them, which is four chances
     * to be right and four visible flashes.
     */
    settleFits() {
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => this.scheduleFit(true), 150);
    },

    /** The phone keyboard must never bury the conversation, terminal prompt, or key bar. */
    onViewportResize() {
      const vv = window.visualViewport;
      const root = this.$el;

      if (!vv || !root?.style) {
        return;
      }

      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));

      // Ignore the small continuous changes a scroll produces; only a keyboard opening or
      // closing is worth a refit.
      if (Math.abs(covered - this.kbInset) < 12) {
        return;
      }

      this.kbInset = covered;
      root.style.setProperty('--kb-inset', `${ covered }px`);
      this.xtermEl()?.style?.setProperty('--kb-inset', `${ covered }px`);
      this.scheduleFit();
      requestAnimationFrame(() => {
        this.terminal?.scrollToBottom();
        this.$refs.chat?.scrollToEnd?.();
      });
    },

    onFontSizeQuery() {
      if (!this.terminal) {
        return;
      }

      this.terminal.options.fontSize = terminalFontSize();
      this.scheduleFit(true);
    },

    // tmux owns the scrollback - the xterm viewport only holds the current screen - so a touch
    // drag is turned into wheel notches for tmux rather than a scroll of an empty viewport.
    onTouchStart(event) {
      this.touchY = event.touches[0]?.clientY ?? 0;
      this.touchAcc = 0;
    },

    onTouchMove(event) {
      const y = event.touches[0]?.clientY ?? 0;
      const dy = y - this.touchY;

      this.touchY = y;
      this.touchAcc += dy;

      const lines = Math.trunc(this.touchAcc / TOUCH_LINE_PX);

      if (!lines) {
        return;
      }
      this.touchAcc -= lines * TOUCH_LINE_PX;
      event.preventDefault();
      this.wheel(Math.abs(lines), lines > 0);
    },

    /** Wheel notches, as tmux expects them. */
    wheel(lines, up) {
      const seq = up ? '\x1b[A' : '\x1b[B';

      this.sendKeys(seq.repeat(Math.min(lines, 10)));
    },
  },
};
</script>

<template>
  <Box
    fill
    position="relative"
    tone="terminal"
  >
    <!--
      Terminal or chat: two faces of one tmux session (the chat reads the transcript claude writes and the pane's own
      prompts, and types into the pane). The switch is in the header of the view this pane is in, which this pane
      claimed (conversation-head.ts): it floated over the transcript's top right, where it covered the first message
      and its Copy, and on a phone it took a row of its own under the dialog's header (the person, 2026-12-05). A view
      with no header gets it here, at the top right, above the transcript rather than over it.
    -->
    <Box
      v-if="!conversationHead && showViewSwitch"
      pad="1"
      gutter="transcript"
      compact
    >
      <Row justify="end">
        <UiSegmented
          :model-value="view"
          :options="VIEWS"
          label="Show the conversation as"
          testid="conversation-view"
          @update:model-value="setView"
        />
      </Row>
    </Box>
    <ChatPane
      v-if="view === 'chat'"
      ref="chat"
      :skin="skin"
      :session="session"
      :mode="chatMode"
      :adapter="prefAdapter"
      :command="command"
      :find-pod="findPod"
      :namespace="namespace"
      :container="container"
      :image-dir="imageDir"
      :home="home"
      :label="label"
      @view="setView"
      @state="onChatState"
      @adapter="onChatAdapter"
      @reader="(only) => { reader = only; }"
    />
    <Box
      v-show="view === 'terminal'"
      ref="xterm"
      fill
      layer
    />
    <!--
      Touch only, and terminal only: the keys a phone keyboard does not have, which are most of
      what a TUI is driven with. The chat view is a text box rather than a TUI - Esc, Tab and an
      armed Ctrl mean nothing to it, and the row was ten keys of noise under the composer. What
      a text box does want on a phone is a way to move the caret, and ChatPane draws that above
      its own box, where it is next to the thing it acts on.
    -->
    <Box
      v-if="showKeyBar && view === 'terminal'"
      pad="2"
      tone="surface"
      bordered
      compact
    >
      <Row
        gap="1"
        align="center"
        wrap
      >
        <UiChip
          size="sm"
          :selected="ctrlArmed"
          title="Ctrl - applies to the next key you type"
          @mousedown.prevent
          @click="armCtrl"
        >
          Ctrl
        </UiChip>
        <UiChip
          v-for="key in KEY_BAR"
          :key="key.label"
          size="sm"
          :title="key.title || key.label"
          @mousedown.prevent
          @click="tapKey(key)"
        >
          {{ key.label }}
        </UiChip>
      </Row>
    </Box>
    <!--
      A pasted image takes a second or two to get into the pod, and until the path appears at
      the prompt nothing else says anything happened.
    -->
    <Box
      v-if="pasting || imageError"
      anchor="bottom-right"
      pad="1"
      :tone="imageError ? 'warning' : 'raised'"
      bordered
      radius="ctl"
    >
      <UiText
        size="xs"
        :tone="imageError ? 'error' : 'default'"
      >
        {{ imageError || 'Putting the image in the pod' }}
      </UiText>
    </Box>
    <!-- A DevModal, which takes itself to the body: the panel this terminal sits in is animated
         with a transform, and a fixed child of a transform opens against the panel. -->
    <PodFileViewer
      v-if="viewerPath"
      :pod="viewerPod"
      :path="viewerPath"
      :container="container"
      :namespace="namespace"
      :home="home"
      @close="viewerPath = ''"
    />
    <!--
      The terminal's own connection, over the terminal. Not over the chat: there the terminal is not
      attached until it is wanted, so it said "Waiting for the agent pod" for ever, hanging over the
      composer; the chat says what it is doing in its own rows.
    -->
    <Box
      v-if="box && view === 'terminal'"
      anchor="bottom-right"
      pad="2"
      tone="surface"
      bordered
      radius="ctl"
      data-testid="terminal-box"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiSpinner
          v-if="box.spinner"
          size="sm"
          :tone="box.tone || 'muted'"
        />
        <UiText
          size="xs"
          :tone="box.tone || 'muted'"
          role="status"
        >
          {{ box.text }}
        </UiText>
        <UiButton
          v-if="box.button"
          variant="link"
          size="small"
          data-testid="terminal-box-action"
          @click="$emit('box-action')"
        >
          {{ box.button }}
        </UiButton>
      </Row>
    </Box>
    <Box
      v-else-if="state !== 'open' && view === 'terminal'"
      anchor="bottom-right"
      pad="2"
      tone="surface"
      bordered
      radius="ctl"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiText
          size="xs"
          tone="muted"
        >
          {{ error || notice || statusText }}
        </UiText>
        <UiButton
          v-if="partLost"
          variant="link"
          size="small"
          data-testid="terminal-part-again"
          @click="partAgain"
        >
          {{ partLost.gone ? 'Reload page' : 'Try again' }}
        </UiButton>
        <UiButton
          v-else-if="state === 'closed'"
          variant="link"
          size="small"
          @click="reconnect"
        >
          Reconnect
        </UiButton>
      </Row>
    </Box>
  </Box>
</template>
