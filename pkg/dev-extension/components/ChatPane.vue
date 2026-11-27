<script>
// The chat view of a pane: the same tmux session as the terminal, drawn as messages.
//
// Claude Code's own UI is a terminal one, and it is the one the agent runs in: the login, the
// permission prompts, the questions it asks, the surveys, all of it happens there and needs no
// OAuth of its own. This view does not replace that; it reads it. The transcript claude writes
// is what the messages come from, the pane's last lines are what the prompts come from, and
// what a person types or clicks here goes into the pane as keystrokes. Switching between this
// and the terminal (PodTerminal's toggle) changes nothing about the session.
//
// Reaching the pane: the same way the terminal does. The pane's argv says where it runs - in
// the pod this component is pointed at, or, when it starts with `kubectl exec`, in another pod
// that pod reaches - and every read and write here is a short exec along the same path.
//
// What is left in this file is the drawer's *skin*. Everything that is not drawn - reading the
// transcript, deriving what the conversation is doing, the send path, the queue, the pending
// messages, the questions, the subagents, the model options - moved to chat-conversation.ts,
// because the Focus deck's bar had to become a chat rather than a button that opens one, and
// there are only two other ways to do that: embed this whole component in a bar, which drags
// the drawer's layout onto it, or write the send path a second time, which drifts. There are
// four places in here that know what "claude has not recorded this message yet" means and two
// copies of them would disagree within a week. So: one conversation, two skins. See
// components/focus/FocusChatBar.vue for the other one.
//
// This component is also three slots now - `transcript`, `message` and `composer` - each
// defaulting to exactly the markup it drew before. A host that wants the same conversation in
// a different shape overrides one of them rather than forking the file.
import { useConversation, customizeFor } from '../chat-conversation';
import { thumbHtml } from '../chat';
import { readLook, writeLook } from '../look';
import { toolGroup } from '../chat-state.mjs';
import { useImageFont } from '../draft-images.mjs';
import { AGY_MODES } from '../agy-model.mjs';
import { takeConversationFocus, onConversationFocus, focusUnlessBusy } from '../chat-focus';
import PodFileViewer from './PodFileViewer.vue';
import DevDialog from './DevDialog.vue';
import { UiModal as DevModal } from '../ui'; // ── workspace design ── the library's modal from its index, never by file
import MediaViewer from './focus/MediaViewer.vue';
import ChatQuestion from './chat/ChatQuestion.vue';
import SubagentStrip from './chat/SubagentStrip.vue';
import SubagentPanel from './chat/SubagentPanel.vue';
import SubagentLaunch from './chat/SubagentLaunch.vue';
import SubagentAnnouncer from './chat/SubagentAnnouncer.vue';
import CredentialWait from './chat/CredentialWait.vue';
import { credentialWaits } from '../chat-transcript.mjs';
import {
  STATE_WORD, rowElapsed, costText, launchRow, LAUNCH_TOOLS, stripLine,
} from '../subagents.mjs';
import ask from './ask';
import './hljs-theme.scss';
import {
  Box, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiDisclosure, UiDot, UiIcon, UiIconButton, UiImage, UiInput, UiLink, UiMenuItem, UiNavItem, UiRichText, UiText, UiTextarea
} from '../ui';

/**
 * How many earlier pages (a quarter of a megabyte each) one press of the "mine" buttons reads looking
 * for a message of yours: six megabytes past the last one held, where a review's last prompt was under
 * two megabytes back (2026-11-18).
 */
const MINE_SEEK_PAGES = 24;

export default {
  name: 'ChatPane',

  components: {
    Box, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiDisclosure, UiDot, UiIcon, UiIconButton, UiImage, UiInput, UiLink, UiMenuItem, UiNavItem, UiRichText, UiText, UiTextarea, PodFileViewer, DevDialog, DevModal, MediaViewer, ChatQuestion, SubagentStrip, SubagentPanel, SubagentLaunch, SubagentAnnouncer, CredentialWait
  },

  mixins: [ask],

  props: {
    session:   { type: String, default: 'agent-1' },
    /**
     * A name for a different look, or '' for this component's own.
     *
     * The chat is one component in several places - a workspace's conversations, the panel's
     * drawer - and those places do not agree about what a conversation should look like.
     * Rather than fork it, the root carries `mc-chat--skin-<name>` and whoever wants a
     * different one ships a stylesheet for that class: nothing in here knows about any skin,
     * and a page that asks for none is byte-for-byte what it was.
     */
    skin:      { type: String, default: '' },
    /** Which CLI holds this conversation: the pane resolves it, this is told. */
    mode:      { type: String, default: 'claude' },
    command:   { type: Array, default: null },
    findPod:   { type: Function, default: null },
    namespace: { type: String, required: true },
    container: { type: String, required: true },
    imageDir:  { type: String, default: '/workspace/.images' },
    home:      { type: String, default: '/workspace/.home' },
    label:     { type: String, default: 'the agent' },
  },

  emits: ['state', 'view'],

  /**
   * The conversation, and the two things this file renames on the way out.
   *
   * Spread first and overridden after, because a `setup` binding shadows a method of the same
   * name - Vue resolves setupState before ctx - so adjusting one means replacing the key here
   * rather than declaring a method beside it. `openManager` needs to bring the terminal
   * forward as well, and `pickCommand` is a method of this component that calls the
   * conversation's and then moves the caret, so the conversation's goes out under another name.
   */
  setup(props, { emit }) {
    const conversation = useConversation(() => ({
      session:   props.session,
      mode:      props.mode,
      command:   props.command,
      namespace: props.namespace,
      container: props.container,
      imageDir:  props.imageDir,
      home:      props.home,
      findPod:   props.findPod,
      label:     props.label,
      // The drawer's chat reads from the moment it is on screen, which is what it always did.
      enabled:   true,
    }));

    return {
      ...conversation,
      agyModes:        AGY_MODES,
      // `rendered` is what this template has always called the turns.
      rendered:        conversation.turns,
      pickCommandText: conversation.pickCommand,

      /**
       * Open one of claude's own managers, and go to the terminal, because that is where it is.
       *
       * `/permissions`, `/mcp`, `/memory` and the rest are full-screen pickers - keyboard-driven
       * terminal UIs, not prompts with options in them. Opening one from the chat drew nothing,
       * and since Escape is only offered while claude is working there was no way back either:
       * every message typed afterwards went into the picker instead of the conversation. The
       * terminal can drive them perfectly well, and switching to it is what somebody wanted when
       * they pressed the button. The chat is one keypress away again afterwards.
       */
      async openManager(name) {
        await conversation.openManager(name);
        // After the command, so the terminal opens on the manager rather than on the prompt.
        emit('view', 'terminal');
      },
    };
  },

  data() {
    return {
      openTools:      {},
      openThoughts:   {},
      /** Which messages' Commands rows are open, by message key; the rest follow `look.commands`. */
      openGroups:     {},
      openSummaries:  {},
      /** The path open in the viewer, and an image from the transcript itself, open large. */
      viewerPath:     '',
      viewerData:     '',
      /**
       * The "Mention file" picker: the checkout's files, read once per opening, and the filter.
       * What it inserts is `@path`, which claude resolves at submit the way typing it would.
       */
      files:          {
        open: false, list: [], filter: '', loading: false,
      },
      /**
       * How the log looks, kept per browser. Every one of these is a class on the root and
       * nothing else, so a preference is a line of CSS rather than a branch in the template.
       */
      look:           readLook(),
      /**
       * A click in the log that failed (a path no longer in the workspace), said under the message it
       * was clicked in, until it is closed or clicked again. It was a 5-second banner over the composer.
       */
      pathError:      null,
      /** What the "mine" buttons found (or did not), beside them, for a few seconds. */
      mineNote:       '',
      mineNoteTimer:  null,
      hydrating:      false,
      atBottom:       true,
      mineIndex:      -1,
      /** A "mine" button is reading earlier pages for a message of yours. */
      seekingMine:    false,
      /** Whether the background work panel is open, and how tall it may be. */
      panelOpen:      false,
      panelHeight:    '60vh',
      /** What the panel hangs from: the control that opened it. */
      panelAnchor:    null,
      /** How tall the status line's list may be: see sizeStripList. */
      stripListMax:   '200px',
      /** Whether the status row's list of subagents is open, and its id, for Show's aria-controls. */
      stripOpen:      false,
      stripListId:    `subagent-strip-list-${ Math.random().toString(36).slice(2, 9) }`,
      /** Where the main log was scrolled when a subagent's transcript took its place. */
      mainScroll:     null,
      /** That place, on the way back, until the main log has been drawn again and put there. */
      restoreTo:      null,
      /** The panel's element id, for the chip's aria-controls. */
      panelId:        `subagent-panel-${ Math.random().toString(36).slice(2, 9) }`,
      slashIndex:     0,
      slashDismissed: false,
      /** The skill a marked name was clicked on, and what has been read about each. */
      details:        null,
      detailsCache:   {},
      /** Which menu is open. */
      menu:           '',
      focused:        false,
      /** A touch screen, which is the only place the caret keys are worth the room. */
      coarse:         typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches,
    };
  },

  computed: {
    /**
     * Whose conversation this is, in the words the view uses.
     *
     * The pane runs whichever CLI the conversation was created with and cannot change its mind,
     * so this is a fact about the conversation rather than a setting. It was not read at all
     * once: an Antigravity conversation said "Claude is not running in this pane", offered
     * `/login`, and invited you to "Message Claude" - three statements about a program that was
     * not there, under a pane that had just said `agy is not installed`.
     */
    // `cli` is the conversation's own (chat-conversation.ts): the pane's command names it where the host's
    // mode does not, and a workspace's tab passes `claude` for every pane (2026-11-20).
    agentName() {
      return this.cli === 'agy' ? 'Antigravity' : 'Claude';
    },

    /**
     * Whether the affordances that are claude's alone belong on this pane.
     *
     * `/login`, the model picker and the thinking level are all claude's own slash commands and
     * its own option file; agy has neither, so offering them is offering something that does
     * nothing. The rest of the menu - attach, mention a file, clear - is about the pane and
     * works for either.
     */
    isClaude() {
      return this.cli !== 'agy';
    },

    /**
     * What the conversation's state says that is neither a dialog nor a phase: a usage limit (and
     * when it carries on by itself), news the CLI sent as a Notification ("Usage limit reset —
     * Claude is continuing your task"), an update waiting for a restart, an agy error or queue.
     * A line above the composer, because it is about what happens next, not about what was said.
     */
    /** What each message was refused for want of, by its key: what the agent said and what its tools answered. */
    credentialWaitsByKey() {
      const out = {};

      for (const m of this.rendered) {
        if (m.role !== 'assistant' && m.role !== 'note') {
          continue;
        }
        const waits = credentialWaits([m.text, ...(m.tools || []).map((t) => (typeof t.result === 'string' ? t.result : ''))].join('\n'));

        if (waits.length) {
          out[m.key] = waits;
        }
      }

      return out;
    },

    /** The status row's words about the subagents (stripLine): said once, there. */
    stripWords() {
      return stripLine(this.subagents, !this.working && !this.pane.dialog);
    },
    /** The subagent whose transcript is on show. */
    viewedRow() {
      return this.view === 'main' ? null : this.subagents.find((r) => r.id === this.view) || null;
    },
    viewedLine() {
      const r = this.viewedRow;

      return r ? [STATE_WORD[r.state], rowElapsed(r, Date.now()), costText(r)].filter(Boolean).join(' · ') : '';
    },

    statusLine() {
      const s = this.state || {};

      if (s.limit) {
        return s.limit.auto && s.limit.resumeAt
          ? `${ s.limit.message || 'Usage limit reached' } · ${ this.agentName } continues automatically at ${ s.limit.resumeAt }`
          : `${ s.limit.message || 'Usage limit reached' }`;
      }
      if (s.error && s.phase !== 'working') {
        return s.error;
      }
      if (s.notice?.message) {
        return s.notice.message;
      }
      if (s.agyWarning) {
        return s.agyWarning;
      }
      if (s.agyQueued) {
        return `${ s.agyQueued } in ${ this.agentName }'s queue`;
      }

      return s.update || s.context || '';
    },

    /** The menu is open while a name is still being typed and there is something to offer. */
    slashOpen() {
      return !!this.slashSpot && !this.slashDismissed && this.slashMatches.length > 0;
    },

    /** The Customize section of the command menu: this CLI's own pickers, by slash command. */
    customize() {
      return customizeFor(this.cli);
    },

    fileMatches() {
      const q = this.files.filter.trim().toLowerCase();
      const list = q ? this.files.list.filter((f) => f.toLowerCase().includes(q)) : this.files.list;

      return list.slice(0, 40);
    },

    lookToggles() {
      return [
        { key: 'bubbles', label: 'Your messages in a bubble' },
        { key: 'thoughts', label: 'Thinking open by default' },
        { key: 'commands', label: 'Commands open by default' },
        { key: 'toolIo', label: 'Tool input and output open by default' },
        { key: 'times', label: 'Show times' },
      ];
    },

    richSize() {
      return { small: 'sm', medium: 'md', large: 'lg' }[this.look.size] || 'md';
    },

    msgGap() {
      return this.look.density === 'compact' ? 3 : 4;
    },

    msgPad() {
      return this.look.density === 'compact' ? 3 : 4;
    },
  },

  watch: {
    // Another conversation in this pane: if it was the one asked for, it takes the cursor too.
    paneId() {
      this.takeFocus();
    },

    // A new name being typed starts the menu at the top again, and un-dismisses it: Escape
    // hides the menu for the command being typed, not for the rest of the session.
    //
    // The box is also sized from here rather than from the input handler, so a message put in
    // from somewhere else - a queued prompt, a paste, the box cleared after a send - sizes it
    // too. See autoGrow.
    draft(now, before) {
      this.slashIndex = 0;
      if (!now.startsWith('/') || now.slice(0, 1) !== before.slice(0, 1)) {
        this.slashDismissed = false;
      }
      this.$nextTick(() => {
        this.autoGrow();
        this.scrollSlashSelected();
      });
    },

    /**
     * New transcript landed, or a different transcript did.
     *
     * The conversation counts both rather than telling anybody where to scroll - it draws
     * nothing and holds no refs. A log stays at the bottom only while the person is already
     * there, so reading back is not interrupted; a restart - the first load, a different
     * conversation, a subagent tab - goes to the bottom unconditionally, because that is where
     * the conversation is.
     */
    grew() {
      this.$nextTick(() => this.scrollToEnd());
    },

    restarted() {
      this.mineIndex = -1;
      // Back from a subagent's transcript: the main log where it was left, not its bottom.
      if (this.restoreTo) {
        this.$nextTick(() => requestAnimationFrame(() => this.applyRestore()));

        return;
      }
      this.atBottom = true;
      this.$nextTick(() => this.scrollToEnd(true));
    },

    /**
     * A message just sent, which is drawn the moment it is sent rather than when the transcript
     * catches up with it. It goes to the bottom wherever the person was reading, without waiting
     * for the poll that `grew` counts - that is half a second behind the message.
     */
    'pending.length'(now, before) {
      if (now > before) {
        this.$nextTick(() => this.scrollToEnd(true));
      }
    },

    /** The working row is one more row at the bottom, and it arrives between polls too. */
    working(now) {
      if (now) {
        this.$nextTick(() => this.scrollToEnd());
      }
    },

    /** Every poll, not only on a change: this is what PodTerminal's status line reads. */
    polledAt() {
      this.$emit('state', this.attached ? 'open' : 'waiting');
    },
  },

  mounted() {
    // A picture in the draft is one character the width of its thumbnail, in the box and in the
    // layer that draws the thumbnail over it alike (draft-images.mjs).
    useImageFont(this.$refs.box);
    useImageFont(this.$refs.ghost);
    // Anything typed into this pane and not yet recorded, from a previous visit - which the
    // box has to be sized for before it is seen.
    this.$nextTick(() => {
      this.autoGrow();
      if (!this.coarse) {
        this.$refs.box?.focus?.({ preventScroll: true });
      }
    });
    // A conversation somebody just opened takes the cursor here when this is what draws it (chat-focus.ts):
    // asked for before this was mounted, or while it already was - a tab brought back to the front.
    this.takeFocus();
    this.stopFocus = onConversationFocus((id) => {
      if (id === this.paneId) {
        this.takeFocus();
      }
    });
    const logNode = this.logEl();

    if (typeof ResizeObserver !== 'undefined' && logNode) {
      this.logObserver = new ResizeObserver(() => {
        if (this.atBottom) {
          this.scrollToEnd(true);
        }
      });
      this.logObserver.observe(logNode);
    }
    // Escape in a subagent's transcript goes back to the main one, unless something open above it takes it.
    this.onEscape = (event) => {
      if (event.key === 'Escape' && this.view !== 'main' && !event.defaultPrevented && !this.panelOpen && this.$el?.contains?.(event.target)) {
        this.backToMain();
      }
    };
    this.$el?.addEventListener?.('keydown', this.onEscape);
  },

  updated() {
    this.hydrate();
  },

  beforeUnmount() {
    clearTimeout(this.mineNoteTimer);
    clearTimeout(this.restoreTimer);
    this.logObserver?.disconnect();
    this.stopFocus?.();
    this.$el?.removeEventListener?.('keydown', this.onEscape);
  },

  methods: {
    /* ── Background work: the chip, its panel, a subagent's own transcript ───────────────────── */

    /**
     * The status line's list at most 200 pixels, and less when the chat has not the room: what is left
     * of it after the composer, the row above it, the line itself and the few lines of history kept
     * (the log's 120). A 200-pixel list in a 420-pixel drawer pushed the composer off the bottom.
     */
    sizeStripList() {
      const root = this.$el;
      const log = this.logEl();
      const strip = this.$refs.stripBox?.$el || this.$refs.stripBox;

      if (!root || !log || !strip) {
        return;
      }
      const dialog = root.querySelector('[data-testid="chat-dialog-box"]');
      const fixed = [...root.children].filter((c) => c !== log && c !== strip && c !== dialog).reduce((n, c) => n + c.getBoundingClientRect().height, 0);
      // The link to the whole panel under the list; the status row is with the rest of what is fixed.
      const room = root.clientHeight - fixed - 120 - 28;

      this.stripListMax = `${ Math.max(56, Math.min(200, Math.floor(room))) }px`;
    },

    toggleStrip() {
      if (!this.stripOpen) {
        this.sizeStripList();
      }
      this.stripOpen = !this.stripOpen;
    },

    /** Closed from the list with Escape: the focus back on Show. */
    closeStrip(open) {
      this.stripOpen = open;
      if (!open) {
        this.$nextTick(() => this.stripToggleEl()?.focus?.({ preventScroll: true }));
      }
    },

    /** The status line's Show, which is where the focus goes when what opened something is gone. */
    stripToggleEl() {
      return this.$el?.querySelector?.('[data-testid="subagent-strip-open"]') || null;
    },

    /** The panel, at most 60% as tall as this chat. */
    openPanel(from = null) {
      const top = this.logEl()?.getBoundingClientRect().top;
      const bottom = this.boxEl()?.getBoundingClientRect().bottom;
      // The chat's body: from the top of the transcript down to the composer.
      const body = Number.isFinite(top) && Number.isFinite(bottom) && bottom > top ? bottom - top : this.$el?.clientHeight || 0;

      this.panelHeight = body ? `${ Math.max(160, Math.floor(body * 0.6)) }px` : '60vh';
      this.panelAnchor = from || this.stripToggleEl();
      this.panelOpen = true;
    },

    closePanel() {
      this.panelOpen = false;
    },

    /** A subagent's transcript in the log's place, with where the main log was kept for the way back. */
    viewSubagent(id) {
      if (id === this.view) {
        return;
      }
      if (this.view === 'main') {
        const el = this.logEl();
        const top = el?.getBoundingClientRect().top || 0;
        // The message at the top of the view, and how far down it sat: thumbnails and reads draw the log
        // again on the way back, and a message stays put where a pixel offset does not.
        const anchor = el ? [...el.querySelectorAll('[data-turn-key]')].find((n) => n.getBoundingClientRect().bottom > top) : null;

        this.mainScroll = el ? {
          top: el.scrollTop, bottom: this.atBottom, from: document.activeElement, id, key: anchor?.dataset.turnKey || '', offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
        } : null;
      }
      this.show(id);
      this.$nextTick(() => this.$refs.backToMain?.$el?.focus?.({ preventScroll: true }));
    },

    /** Back to the main log, where it was left (±1 row), and focus where it was. */
    backToMain() {
      if (this.view === 'main') {
        return;
      }
      this.restoreTo = this.mainScroll || { top: 0, bottom: true, from: null };
      this.mainScroll = null;
      // Not "at the bottom" in between, or the main log's redraw is followed down to its end.
      this.atBottom = this.restoreTo.bottom;
      this.show('main');
      this.$nextTick(() => requestAnimationFrame(() => this.applyRestore(true)));
      // Whichever comes later - this, or the view's restart - puts it back; after a moment nothing does.
      clearTimeout(this.restoreTimer);
      this.restoreTimer = setTimeout(() => {
        this.restoreTo = null;
      }, 1500);
    },

    /**
     * Put the main log back where it was, and focus back on what opened the subagent's transcript,
     * else on the chip. The log is drawn again over a few frames, so a place further down than it is
     * yet tall is tried again each frame, for up to a second.
     */
    applyRestore(focus = false, frames = 0) {
      const was = this.restoreTo;
      const el = this.logEl();

      if (!was) {
        return;
      }
      if (focus) {
        was.focus = true;
      }
      const anchor = el && was.key ? el.querySelector(`[data-turn-key="${ CSS.escape(was.key) }"]`) : null;

      if (el && was.bottom) {
        el.scrollTop = el.scrollHeight;
      } else if (el && anchor) {
        el.scrollTop += anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - was.offset;
      } else if (el) {
        el.scrollTop = was.top;
      }
      if (el) {
        this.atBottom = was.bottom;
      }
      // Held still for a few frames once the anchor is there: thumbnails above it fill in meanwhile.
      const off = anchor ? Math.round(anchor.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;

      was.still = off !== null && off === was.lastOff ? (was.still || 0) + 1 : 0;
      was.lastOff = off;
      const short = !el || (!was.bottom && (anchor ? was.still < 5 : el.scrollHeight - el.clientHeight < was.top - 2));
      // What opened it, drawn again since (the strip's View, a launch row's), else the chip.
      const target = was.from?.isConnected ? was.from : (was.id && this.$el?.querySelector?.(`[data-subagent-open="${ CSS.escape(was.id) }"]`)) || this.stripToggleEl();

      if (was.focus && target) {
        target.focus?.({ preventScroll: true });
        // Taken only once it is shown again: a hidden control does not take the focus.
        was.focus = document.activeElement !== target;
      }
      if ((short || was.focus) && frames < 60) {
        requestAnimationFrame(() => this.applyRestore(false, frames + 1));
      }
    },

    /** The subagents a message's tool calls started, each with the row that says how it is doing. */
    launchesIn(m) {
      return (m.toolRows || []).filter((t) => LAUNCH_TOOLS.includes(t.name)).map((t) => ({ call: t, row: launchRow(this.subagents, t) })).filter((l) => l.row);
    },

    /** From a note about work that ended to where it was started; the panel when that is not in the view. */
    toLaunch(id) {
      const el = this.logEl()?.querySelector?.(`[data-launch="${ CSS.escape(id) }"]`);

      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.querySelector?.('button')?.focus?.({ preventScroll: true });
      } else {
        this.openPanel();
      }
    },

    /** The cursor into the box, when this conversation was asked to have it; not on a touch screen, where it is a keyboard. */
    takeFocus() {
      if (takeConversationFocus(this.paneId) && !this.coarse) {
        this.$nextTick(() => focusUnlessBusy(this.boxEl()));
      }
    },

    logEl() {
      const ref = this.$refs.log;

      return ref && ref.$el ? ref.$el : ref;
    },

    boxEl() {
      const ref = this.$refs.box;

      return ref && ref.$el ? ref.$el : ref;
    },

    ghostEl() {
      const ref = this.$refs.ghost;

      return ref && ref.$el ? ref.$el : ref;
    },

    slashListEl() {
      const ref = this.$refs.slashList;

      return ref && ref.$el ? ref.$el : ref;
    },

    /* ── The log: where it is scrolled, and what is open in it ───────────────────────────── */

    scrollToEnd(force = false) {
      const el = this.logEl();

      if (el && (force || this.atBottom)) {
        el.scrollTop = el.scrollHeight;
        this.atBottom = true;
      }
    },

    onBoxFocus() {
      this.focused = true;
      if (this.atBottom) {
        requestAnimationFrame(() => this.scrollToEnd(true));
      }
    },

    /**
     * An earlier page, with the reader left where they were.
     *
     * The log grows at the top, so holding `scrollTop` would move the text under the reader by
     * the height of what arrived. What is held instead is the distance from the bottom, which is
     * the one measure a prepend does not change.
     */
    async readEarlier() {
      const el = this.logEl();
      const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;

      await this.loadEarlier();
      this.$nextTick(() => {
        if (el) {
          el.scrollTop = el.scrollHeight - fromBottom;
        }
      });
    },

    onScroll() {
      const el = this.logEl();

      this.atBottom = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    },

    /**
     * Your own messages, one at a time, in either direction: to find the one you are after.
     *
     * With none of yours held, or going up from the earliest that is, it reads earlier pages until
     * one more of yours is there or the transcript begins. The log holds only the last stretch of a
     * long conversation, which can be all the agent's own work, and the button did nothing there
     * (the owner's word, 2026-11-18). A bounded search: past MINE_SEEK_PAGES it says so, and pressing
     * again reads on.
     */
    async stepMine(direction) {
      if (this.seekingMine) {
        return;
      }
      const held = () => [...(this.logEl()?.querySelectorAll('[data-turn-role="user"]') || [])];
      let mine = held();
      let next;

      if (!mine.length || (direction < 0 && this.mineIndex === 0)) {
        const before = mine.length;

        this.seekingMine = true;
        try {
          for (let page = 0; page < MINE_SEEK_PAGES && !this.atStart && held().length === before; page++) {
            await this.readEarlier();
            await this.$nextTick();
          }
        } finally {
          this.seekingMine = false;
        }
        mine = held();
        if (mine.length === before && !this.atStart) {
          this.sayMine('No earlier message of yours in what was read. Press again to read further back.');
        }
        if (!mine.length) {
          return;
        }
        // What arrived is above what was held: the latest of yours when there was none, else the
        // one just above the earliest, or that earliest again at the beginning of the transcript.
        const came = mine.length - before;

        next = !before ? mine.length - 1 : Math.max(0, came - 1);
      } else {
        next = this.mineIndex < 0 ? (direction > 0 ? 0 : mine.length - 1) : Math.min(mine.length - 1, Math.max(0, this.mineIndex + direction));
      }

      this.mineIndex = next;
      mine.forEach((el) => el.removeAttribute('data-found'));
      mine[next].setAttribute('data-found', 'true');
      mine[next].scrollIntoView({ block: 'center', behavior: 'smooth' });
      this.atBottom = false;
    },

    toggleSummary(key) {
      this.openSummaries = { ...this.openSummaries, [key]: !this.openSummaries[key] };
    },

    toggleTool(id) {
      this.openTools = { ...this.openTools, [id]: !this.toolOpen(id) };
    },

    toolOpen(id) {
      return id in this.openTools ? this.openTools[id] : this.look.toolIo;
    },

    toggleThought(key) {
      this.openThoughts = { ...this.openThoughts, [key]: !this.thoughtOpen(key) };
    },

    thoughtOpen(key) {
      return key in this.openThoughts ? this.openThoughts[key] : this.look.thoughts;
    },

    toolGroup,

    toggleGroup(key) {
      this.openGroups = { ...this.openGroups, [key]: !this.groupOpen(key) };
    },

    groupOpen(key) {
      return key in this.openGroups ? this.openGroups[key] : !!this.look.commands;
    },

    setLook(key, value) {
      this.look = { ...this.look, [key]: value };
      writeLook(this.look);
    },

    /** A word beside the "mine" buttons about what they found: not an error, so it goes again by itself. */
    sayMine(text) {
      this.mineNote = text;
      clearTimeout(this.mineNoteTimer);
      this.mineNoteTimer = setTimeout(() => {
        this.mineNote = '';
      }, 6000);
    },

    /* ── The box: its size, its caret, and the layer that marks command names ────────────── */

    /**
     * Size the box to what is in it, up to the maximum the stylesheet sets.
     *
     * Height to `auto` first, or scrollHeight only ever reports the height it already has and
     * the box grows and never shrinks. Driven by a watcher on the draft rather than by the
     * input handler, so a message put in from somewhere else - a queued prompt, a paste, the
     * box being cleared after a send - sizes it too.
     */
    autoGrow() {
      const el = this.boxEl();

      if (!el?.style) {
        return;
      }
      el.style.height = 'auto';
      el.style.height = `${ el.scrollHeight }px`;
    },

    /** The layer follows the box when the box scrolls. */
    syncGhost() {
      const ghost = this.ghostEl();
      const box = this.boxEl();

      if (ghost && box) {
        ghost.scrollTop = box.scrollTop;
      }
    },

    /** Where the cursor is, after anything that could have moved it. */
    syncCaret(event) {
      const box = event?.target || this.boxEl();

      this.caret = box?.selectionStart ?? this.draft.length;
      this.$nextTick(() => this.syncGhost());
    },

    /**
     * Move the caret in the message box, which a thumb cannot do.
     *
     * `@mousedown.prevent` on the button is what makes it work at all: without it the box loses
     * focus on the press, the selection collapses, and the arrow moves a caret that is no
     * longer anywhere.
     */
    moveCaret(by) {
      const box = this.boxEl();

      if (!box) {
        return;
      }
      const at = Math.max(0, Math.min(box.value.length, (box.selectionStart ?? 0) + by));

      box.focus();
      box.setSelectionRange(at, at);
    },

    /* ── The command menu ────────────────────────────────────────────────────────────────── */

    /** The `/` button: the command menu, opened the way typing a slash opens it. */
    openCommandMenu() {
      this.menu = '';
      this.slashDismissed = false;
      if (!this.draft.startsWith('/')) {
        this.draft = `/${ this.draft }`;
      }
      this.slashIndex = 0;
      this.$nextTick(() => this.boxEl()?.focus());
      if (!this.mcp.read && !this.mcp.loading) {
        this.readMcp();
      }
    },

    toggleMenu(kind) {
      this.menu = this.menu === kind ? '' : kind;
      // A read that failed is only retried by somebody who wants the answer.
      if (this.menu === 'model' && this.options.failed && !this.options.read) {
        this.readOptions();
      }
    },

    scrollSlashSelected() {
      const list = this.slashListEl();
      const item = list?.querySelector?.('[data-selected="true"]');

      if (!list || !item) {
        return;
      }
      if (this.slashIndex === 0) {
        list.scrollTop = 0;

        return;
      }
      item.scrollIntoView?.({ block: 'nearest' });
    },

    moveSlash(direction) {
      const n = this.slashMatches.length;

      this.slashIndex = n ? (this.slashIndex + direction + n) % n : 0;
      this.$nextTick(() => this.scrollSlashSelected());
    },

    /** Put a command in the box in place of the name being typed, ready for its argument. */
    pickCommand(item) {
      const at = this.pickCommandText(item);

      this.slashIndex = 0;
      this.$nextTick(() => {
        const box = this.boxEl();

        box?.focus();
        box?.setSelectionRange?.(at, at);
      });
    },

    onKeydown(event) {
      // While the typeahead is open it owns the keys that move and choose. Enter picks the
      // highlighted command rather than sending, which is the one place this changes what a
      // key already did - and only while a menu is visibly open under the box.
      if (this.slashOpen) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          this.moveSlash(event.key === 'ArrowDown' ? 1 : -1);

          return;
        }
        if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.isComposing)) {
          event.preventDefault();
          this.pickCommand(this.slashMatches[this.slashIndex] || this.slashMatches[0]);

          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          this.slashDismissed = true;

          return;
        }
      }

      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.send();
      }
    },

    /** A click on a marked name: what does that skill do? */
    async onGhostClick(event) {
      const name = event?.target?.dataset?.name;

      if (!name) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const found = this.commands.find((c) => c.name.toLowerCase() === name.toLowerCase());

      if (!found) {
        return;
      }
      this.details = { ...found, about: this.detailsCache[found.name] ?? '' };
      if (this.detailsCache[found.name] !== undefined || !found.path) {
        return;
      }
      // The first lines of the file: a skill's frontmatter says what it is for, and a command's
      // first paragraph is the same thing by another name.
      const about = await this.readAbout(found);

      this.detailsCache = { ...this.detailsCache, [found.name]: about };
      if (this.details?.name === found.name) {
        this.details = { ...this.details, about };
      }
    },

    /* ── The menus that act ──────────────────────────────────────────────────────────────── */

    /**
     * A menu action that is a slash command: the menu out of the way, then sent as typed.
     *
     * It was called `command`, which is also the name of this component's `command` prop - and
     * props resolve before methods, so `command('/compact')` was `null('/compact')`. Compact,
     * Clear, Account & usage and Status threw on every click for as long as that was true.
     */
    async runCommand(text) {
      this.menu = '';
      await this.sendCommand(text);
    },

    async clearConversation() {
      this.menu = '';
      if (!await this.askQuestion({
        title:        'Clear this conversation?',
        message:      `${ this.agentName } forgets everything said so far.`,
        confirmLabel: 'Clear',
        danger:       true,
      })) {
        return;
      }
      await this.sendCommand('/clear');
    },

    async setOption(kind, value) {
      this.menu = '';
      await this.applyOption(kind, value);
    },

    /** Files chosen with the Attach button: images shrink as pasted ones do. */
    attachPicked(event) {
      for (const picked of [...(event.target.files || [])]) {
        this.attachImage(picked);
      }
      event.target.value = '';
      this.$nextTick(() => this.$refs.box?.focus());
    },

    /** The checkout's files, for the mention picker. */
    async openFiles() {
      this.menu = '';
      this.files = {
        ...this.files, open: true, loading: true, filter: '',
      };
      this.$nextTick(() => this.$refs.fileFilter?.focus());
      try {
        this.files = { ...this.files, list: await this.readFiles(), loading: false };
      } catch (e) {
        this.files = { ...this.files, loading: false };
        this.error = e.message || String(e);
      }
    },

    pickFile(path) {
      this.mention(path);
      this.files = { ...this.files, open: false };
      this.$nextTick(() => this.$refs.box?.focus());
    },

    /* ── The pictures and the paths in what was said ─────────────────────────────────────── */

    /** An image pasted or dropped: into the pod beside the pane, its path into the draft. */
    onPaste(event) {
      const items = [...(event.clipboardData?.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/'));

      if (!items.length) {
        return;
      }
      event.preventDefault();
      items.forEach((item) => this.attachImage(item.getAsFile()));
    },

    onDrop(event) {
      const dropped = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));

      if (!dropped.length) {
        return;
      }
      event.preventDefault();
      dropped.forEach((one) => this.attachImage(one));
    },

    /** Thumbnails for every media placeholder the log has not filled in yet, one after another. */
    async hydrate() {
      const logNode = this.logEl();

      if (this.hydrating || !logNode) {
        return;
      }
      const waiting = [...logNode.querySelectorAll('.mc-chat__media:not([data-done])')];

      if (!waiting.length) {
        return;
      }
      this.hydrating = true;
      try {
        for (const el of waiting) {
          const path = el.dataset.path;
          const kind = el.dataset.kind;

          el.dataset.done = '1';
          el.innerHTML = thumbHtml(path, kind, kind === 'video' ? '' : await this.thumbFor(path));
        }
      } finally {
        this.hydrating = false;
      }
      // Thumbnails change the height; stay at the bottom if that is where the person was.
      this.scrollToEnd();
      if (this.logEl()?.querySelector('.mc-chat__media:not([data-done])')) {
        this.hydrate();
      }
    },

    /** A click on a path or a thumbnail: the viewer, or a word about a file that is not there. */
    async onLogClick(event) {
      const hit = event.target.closest('[data-path]');

      if (!hit) {
        return;
      }
      event.preventDefault();
      const path = hit.dataset.path;
      const key = hit.closest('[data-turn-key]')?.dataset.turnKey || '';

      // Clicked again: a retry, which clears what the last one said.
      this.pathError = null;
      try {
        if (!await this.pathExists(path)) {
          this.pathError = { key, text: `${ path } is not in the workspace (any more).` };

          return;
        }
        this.viewerPath = path;
      } catch (e) {
        this.pathError = { key, text: `${ path } could not be opened: ${ e.message || String(e) }` };
      }
    },

    /** The panel modal: closed by its button or by Esc. */
  },
};
</script>

<template>
  <Box
    fill
    position="relative"
    tone="terminal"
    :data-phase="state.phase"
    :data-hook="hook ? hook.event + (hook.notification ? ':' + hook.notification : '') : ''"
    :data-polled="polledAt"
    :data-pushed="pushed ? 'yes' : 'no'"
    :data-entries="entries.length"
    :data-file="file"
    @drop="onDrop"
    @dragover.prevent
  >
    <!--
      In a subagent's own transcript, the way back: "← Main", whose it is, its state, time and cost.
      Nothing else sits above the transcript, and nothing is laid over it (design consult, section 6).
    -->
    <Box
      v-if="view !== 'main'"
      gutter="transcript"
      pad="1"
      compact
    >
      <Row
        gap="2"
        align="center"
        data-testid="chat-subagent-bar"
      >
        <UiButton
          ref="backToMain"
          variant="link"
          size="small"
          data-testid="chat-subagent-back"
          @click="backToMain"
        >
          ← Main
        </UiButton>
        <UiText
          size="sm"
          weight="semibold"
          truncate
        >
          {{ viewedRow ? viewedRow.name : view }}
        </UiText>
        <UiText
          v-if="viewedRow"
          size="xs"
          tone="muted"
          nowrap
        >
          {{ viewedLine }}
        </UiText>
      </Row>
    </Box>
    <SubagentAnnouncer :rows="subagents" />
    <!--
      Everything running beside the conversation (components/chat/SubagentPanel.vue): what needs
      you, what is working, what is done, what was stopped or ended before this turn. Opened from the
      status line's list, and never taller than 60% of this chat - on a phone too, where a sheet along
      the bottom covered the composer.
    -->
    <SubagentPanel
      :open="panelOpen && subagents.length > 0"
      :anchor="panelAnchor"
      :rows="subagents"
      :turn-at="turnAt"
      :current="view === 'main' ? '' : view"
      :sheet="false"
      side="above"
      :max-height="panelHeight"
      :panel-id="panelId"
      @close="closePanel"
      @view="(id) => (id === 'main' ? backToMain() : viewSubagent(id))"
    />

    <slot
      name="transcript"
      :turns="rendered"
      :working="working"
      :status="pane.status"
    >
      <!-- At least a few lines of history while a question is up: the card gives way and scrolls first. -->
      <Box
        ref="log"
        scroll="y"
        fill
        :min-height="pane.dialog ? '120px' : ''"
        gutter="transcript"
        clearance
        @click="onLogClick"
        @keydown.enter="onLogClick"
        @scroll.passive="onScroll"
      >
        <Stack :gap="msgGap">
          <Row
            v-if="file && !atStart"
            justify="center"
          >
            <UiButton
              variant="link"
              size="small"
              :disabled="loadingEarlier"
              data-testid="chat-earlier"
              @click="readEarlier"
            >
              {{ loadingEarlier ? 'Reading earlier…' : 'Load earlier' }}
            </UiButton>
          </Row>
          <UiText
            v-if="!messages.length && !error"
            as="p"
            size="sm"
            tone="muted"
          >
            <template v-if="!attached && !polledAt">
              Reading this conversation…
            </template>
            <template v-else-if="!attached">
              Nothing is running in this conversation yet. Say something to start it.
            </template>
            <template v-else-if="!file">
              Waiting for the conversation to begin.
            </template>
            <template v-else>
              Nothing has been said yet.
            </template>
          </UiText>
          <template
            v-for="m in rendered"
            :key="m.key"
          >
            <slot
              name="message"
              :turn="m"
              :when="when"
            >
              <!--
                What is addressed to the model rather than the person (another agent's message, a
                background task's notice): one muted line saying what it is, its words folded under
                it. Never "You", never prose (chat-transcript.mjs, tone `quiet`).
              -->
              <Box
                v-if="m.role === 'note' && m.tone === 'quiet'"
                pad="1"
                bleed
                compact
                data-turn-role="note"
                :data-turn-key="m.key"
                data-turn-tone="quiet"
              >
                <UiDisclosure
                  v-if="m.detail"
                  :open="thoughtOpen(`detail:${ m.key }`)"
                  @toggle="toggleThought(`detail:${ m.key }`)"
                >
                  <template #summary>
                    <UiText
                      size="xs"
                      tone="muted"
                      truncate
                    >
                      {{ m.text }}
                    </UiText>
                  </template>
                  <UiCode
                    block
                    wrap
                    max-height="320px"
                  >
                    {{ m.detail }}
                  </UiCode>
                </UiDisclosure>
                <Row
                  v-else
                  gap="2"
                  align="center"
                >
                  <UiText
                    size="xs"
                    tone="muted"
                    truncate
                  >
                    {{ m.text }}
                  </UiText>
                  <UiButton
                    v-if="m.launch"
                    variant="link"
                    size="small"
                    data-testid="chat-note-launch"
                    @click="toLaunch(m.launch)"
                  >
                    see launch ↑
                  </UiButton>
                </Row>
              </Box>
              <Box
                v-else
                :pad="msgPad"
                :tone="m.role === 'user' ? (look.bubbles ? 'accent' : 'transparent') : m.role === 'summary' ? 'warning' : m.role === 'assistant' ? 'subtle' : (m.tone === 'error' || m.tone === 'warning') ? 'warning' : 'transparent'"
                :bordered="m.role === 'user' ? !!look.bubbles : (m.role === 'assistant' || m.role === 'summary' || m.tone === 'error' || m.tone === 'warning')"
                :border-style="m.queued ? 'dashed' : 'solid'"
                :indent="m.role === 'user' && look.bubbles ? 'start' : 'none'"
                :bleed="!(m.role === 'user' && look.bubbles)"
                radius="card"
                compact
                :data-turn-role="m.role"
                :data-turn-key="m.key"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText
                      size="xs"
                      weight="semibold"
                      :tone="m.tone === 'error' ? 'error' : m.tone === 'warning' ? 'attention' : 'muted'"
                      uppercase
                    >
                      {{ m.role === 'user' ? 'You' : m.role === 'summary' ? 'Summary' : m.role === 'note' ? (m.tone === 'error' ? 'Error' : isClaude ? 'Claude Code' : agentName) : agentName }}
                    </UiText>
                    <UiText
                      v-if="look.times || m.failed || m.queued || m.inQueue"
                      size="xs"
                      :tone="m.failed ? 'error' : m.queued ? 'attention' : 'muted'"
                    >
                      {{ when(m.at) }}
                    </UiText>
                    <Row
                      v-if="m.failed"
                      gap="1"
                      align="center"
                      :title="`Nothing ${ agentName } writes down mentions this message - not the transcript, not its input queue, not the submit hook. Usually the paste into the pane did not land.`"
                    >
                      <UiText
                        size="xs"
                        tone="error"
                      >
                        not recorded: {{ agentName }} has no record of this ·
                      </UiText>
                      <UiButton
                        variant="link"
                        size="small"
                        @click="resend(m)"
                      >
                        send again
                      </UiButton>
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        ·
                      </UiText>
                      <UiButton
                        variant="link"
                        size="small"
                        title="Take it off the log, sending nothing"
                        @click="discard(m)"
                      >
                        remove
                      </UiButton>
                    </Row>
                    <UiBadge
                      v-else-if="m.inQueue"
                      size="xs"
                      tone="waiting"
                      :title="`In ${ agentName }'s input queue: it starts on this when the current turn ends`"
                    >
                      in {{ agentName }}'s queue
                    </UiBadge>
                    <UiBadge
                      v-else-if="m.queued"
                      size="xs"
                      tone="working"
                      :title="`Sent; waiting for ${ agentName } to record it`"
                    >
                      sending
                    </UiBadge>
                    <UiButton
                      v-if="m.role === 'summary'"
                      variant="link"
                      size="small"
                      @click="toggleSummary(m.key)"
                    >
                      {{ openSummaries[m.key] ? 'Hide' : 'Show' }}
                    </UiButton>
                  </Row>
                  <!-- Prose, so no wider than the rest of it (--dev-prose-max): it ran the transcript's width, 1,100 pixels. -->
                  <Box
                    v-if="m.role === 'summary' && !openSummaries[m.key]"
                    max-width="var(--dev-prose-max)"
                  >
                    <UiText
                      as="p"
                      size="sm"
                      tone="muted"
                      truncate
                    >
                      {{ firstLine(m.text) }}
                    </UiText>
                  </Box>
                  <UiDisclosure
                    v-if="m.thinking"
                    :open="thoughtOpen(m.key)"
                    @toggle="toggleThought(m.key)"
                  >
                    <template #summary>
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        Thinking
                      </UiText>
                    </template>
                    <UiCode
                      block
                      wrap
                      max-height="320px"
                    >
                      {{ m.thinking }}
                    </UiCode>
                  </UiDisclosure>
                  <Stack
                    v-for="g in (m.toolRows.length ? [toolGroup(m.toolRows)] : [])"
                    :key="`cmds-${ m.key }`"
                    gap="1"
                  >
                    <UiDisclosure
                      v-if="g.grouped"
                      :open="groupOpen(m.key)"
                      indented
                      @toggle="toggleGroup(m.key)"
                    >
                      <template #summary>
                        <UiText
                          size="xs"
                          tone="muted"
                        >
                          {{ g.label }}
                        </UiText>
                        <UiText
                          v-if="g.failed"
                          size="xs"
                          tone="error"
                        >
                          {{ g.failed }} failed
                        </UiText>
                        <template v-if="g.running && !groupOpen(m.key)">
                          <UiText
                            size="xs"
                            weight="semibold"
                            mono
                          >
                            {{ g.running.label || g.running.name }}
                          </UiText>
                          <UiRichText
                            inline
                            :html="g.running.summaryHtml"
                          />
                          <UiText
                            size="xs"
                            tone="accent"
                          >
                            …
                          </UiText>
                        </template>
                      </template>
                      <Stack gap="1">
                        <template
                          v-for="t in m.toolRows"
                          :key="t.id"
                        >
                          <UiDisclosure
                            :open="toolOpen(t.id)"
                            :tone="t.resultIsError ? 'error' : t.result === undefined ? 'accent' : 'default'"
                            @toggle="toggleTool(t.id)"
                          >
                            <template #summary>
                              <UiText
                                size="xs"
                                weight="semibold"
                                mono
                                :tone="t.resultIsError ? 'error' : 'default'"
                              >
                                {{ t.label || t.name }}
                              </UiText>
                              <UiRichText
                                inline
                                :html="t.summaryHtml"
                              />
                              <UiText
                                v-if="t.result === undefined"
                                size="xs"
                                tone="accent"
                              >
                                …
                              </UiText>
                            </template>
                            <Stack gap="1">
                              <UiText
                                size="xs"
                                tone="muted"
                                weight="semibold"
                              >
                                IN
                              </UiText>
                              <UiCode
                                block
                                wrap
                                max-height="320px"
                              >
                                {{ JSON.stringify(t.input, null, 2) }}
                              </UiCode>
                              <UiText
                                v-if="t.result !== undefined"
                                size="xs"
                                tone="muted"
                                weight="semibold"
                              >
                                OUT
                              </UiText>
                              <UiCode
                                v-if="t.result !== undefined"
                                block
                                wrap
                                max-height="320px"
                              >
                                {{ t.result.slice(0, 6000) }}{{ t.result.length > 6000 ? '\n…' : '' }}
                              </UiCode>
                            </Stack>
                          </UiDisclosure>
                          <Row
                            v-if="t.images && t.images.length"
                            gap="2"
                            wrap
                          >
                            <UiImage
                              v-for="(image, i) in t.images"
                              :key="i"
                              :src="image"
                              alt="image the tool returned"
                              width="160px"
                              @click="viewerData = image"
                            />
                          </Row>
                        </template>
                      </Stack>
                    </UiDisclosure>
                    <Row
                      v-if="g.grouped && !groupOpen(m.key) && g.images.length"
                      gap="2"
                      wrap
                    >
                      <UiImage
                        v-for="(image, i) in g.images"
                        :key="i"
                        :src="image"
                        alt="image a command returned"
                        width="160px"
                        @click="viewerData = image"
                      />
                    </Row>
                    <Stack
                      v-if="!g.grouped"
                      gap="1"
                    >
                      <template
                        v-for="t in m.toolRows"
                        :key="t.id"
                      >
                        <UiDisclosure
                          :open="toolOpen(t.id)"
                          :tone="t.resultIsError ? 'error' : t.result === undefined ? 'accent' : 'default'"
                          @toggle="toggleTool(t.id)"
                        >
                          <template #summary>
                            <UiText
                              size="xs"
                              weight="semibold"
                              mono
                              :tone="t.resultIsError ? 'error' : 'default'"
                            >
                              {{ t.label || t.name }}
                            </UiText>
                            <UiRichText
                              inline
                              :html="t.summaryHtml"
                            />
                            <UiText
                              v-if="t.result === undefined"
                              size="xs"
                              tone="accent"
                            >
                              …
                            </UiText>
                          </template>
                          <Stack gap="1">
                            <UiText
                              size="xs"
                              tone="muted"
                              weight="semibold"
                            >
                              IN
                            </UiText>
                            <UiCode
                              block
                              wrap
                              max-height="320px"
                            >
                              {{ JSON.stringify(t.input, null, 2) }}
                            </UiCode>
                            <UiText
                              v-if="t.result !== undefined"
                              size="xs"
                              tone="muted"
                              weight="semibold"
                            >
                              OUT
                            </UiText>
                            <UiCode
                              v-if="t.result !== undefined"
                              block
                              wrap
                              max-height="320px"
                            >
                              {{ t.result.slice(0, 6000) }}{{ t.result.length > 6000 ? '\n…' : '' }}
                            </UiCode>
                          </Stack>
                        </UiDisclosure>
                        <Row
                          v-if="t.images && t.images.length"
                          gap="2"
                          wrap
                        >
                          <UiImage
                            v-for="(image, i) in t.images"
                            :key="i"
                            :src="image"
                            alt="image the tool returned"
                            width="160px"
                            @click="viewerData = image"
                          />
                        </Row>
                      </template>
                    </Stack>
                  </Stack>
                  <!-- The subagents this message started, each said where it was started and kept live (SubagentLaunch). -->
                  <SubagentLaunch
                    v-for="l in launchesIn(m)"
                    :key="`launch-${ l.call.id }`"
                    :row="l.row"
                    :data-launch="l.call.id"
                    viewable
                    @view="viewSubagent"
                  />
                  <UiRichText
                    v-if="(m.role === 'assistant' || m.role === 'note' || (m.role === 'summary' && openSummaries[m.key])) && m.html"
                    :html="m.html"
                    :size="richSize"
                    :mono="m.role === 'note'"
                  />
                  <!-- What a note carries under its line: a background agent's report, a command's output. -->
                  <UiDisclosure
                    v-if="m.role === 'note' && m.detail"
                    :open="thoughtOpen(`detail:${ m.key }`)"
                    @toggle="toggleThought(`detail:${ m.key }`)"
                  >
                    <template #summary>
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        Details
                      </UiText>
                    </template>
                    <UiCode
                      block
                      wrap
                      max-height="320px"
                    >
                      {{ m.detail }}
                    </UiCode>
                  </UiDisclosure>
                  <UiRichText
                    v-else-if="m.role === 'user'"
                    :html="m.html"
                    :size="richSize"
                  />
                  <Row
                    v-if="m.images.length"
                    gap="2"
                    wrap
                  >
                    <Box
                      v-for="(image, i) in m.images"
                      :key="`${ i }-${ image.slice(0, 40) }`"
                    >
                      <UiImage
                        v-if="image.startsWith('data:')"
                        :src="image"
                        alt="attached image"
                        width="160px"
                        @click="viewerData = image"
                      />
                      <UiText
                        v-else
                        size="xs"
                        tone="muted"
                        mono
                      >
                        🖼 {{ image }}
                      </UiText>
                    </Box>
                  </Row>
                </Stack>
              </Box>
            </slot>
            <!-- What failed here, in place, until closed or tried again (it was a 5-second banner). -->
            <Row
              v-if="pathError && pathError.key === m.key"
              gap="2"
              align="center"
              role="alert"
              data-testid="chat-inline-error"
            >
              <UiIcon
                name="icon-error"
                size="sm"
                tone="error"
              />
              <UiText
                size="xs"
                tone="error"
              >
                {{ pathError.text }}
              </UiText>
              <UiButton
                variant="link"
                size="small"
                @click="pathError = null"
              >
                Close
              </UiButton>
            </Row>
            <!-- A credential this message was refused for, with a way to connect it: the inbox item's copy in place. -->
            <CredentialWait
              v-for="w in (credentialWaitsByKey[m.key] || [])"
              :key="`wait-${ m.key }-${ w.service }`"
              :wait="w"
            />
          </template>
          <Row
            v-if="pathError && !pathError.key"
            gap="2"
            align="center"
            role="alert"
            data-testid="chat-inline-error"
          >
            <UiIcon
              name="icon-error"
              size="sm"
              tone="error"
            />
            <UiText
              size="xs"
              tone="error"
            >
              {{ pathError.text }}
            </UiText>
            <UiButton
              variant="link"
              size="small"
              @click="pathError = null"
            >
              Close
            </UiButton>
          </Row>
          <Row
            v-if="working"
            gap="2"
            align="center"
          >
            <UiDot
              tone="working"
              pulse
            />
            <UiText
              size="sm"
              tone="muted"
            >
              {{ pane.status || 'Working' }}
            </UiText>
            <UiButton
              variant="link"
              size="small"
              data-testid="chat-stop"
              @click="stop"
            >
              Stop
            </UiButton>
          </Row>
        </Stack>
      </Box>
    </slot>


    <PodFileViewer
      v-if="viewerPath && media"
      :pod="media.pod"
      :path="viewerPath"
      :container="media.container"
      :namespace="media.namespace"
      :home="media.home"
      @close="viewerPath = ''"
    />
    <DevModal
      v-if="panel"
      size="medium"
      :padded="false"
      :title="panel.title"
      @close="panel = null"
    >
      <UiCode
        block
        wrap
      >
        {{ panel.text }}
      </UiCode>
    </DevModal>
    <MediaViewer
      v-if="viewerData"
      :items="[{ kind: 'image', src: viewerData, label: 'Image', caption: '', at: '' }]"
      @close="viewerData = ''"
    />

    <Box
      v-if="statusLine"
      gutter="transcript"
      pad="1"
      compact
    >
      <Box
        pad="2"
        bleed
        :tone="state.limit || state.error ? 'warning' : 'subtle'"
        bordered
        radius="ctl"
        data-testid="chat-status-line"
      >
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiText size="xs">
            {{ statusLine }}
          </UiText>
          <Spacer />
          <UiChip
            v-if="state.limit && state.limit.auto"
            size="xs"
            title="Escape, which is how the terminal cancels the automatic resume"
            @click="cancelResume"
          >
            Don't continue automatically
          </UiChip>
        </Row>
      </Box>
    </Box>

    <!--
      What the pane is asking: one renderer for every dialog, the Focus bar's and this drawer's
      (components/chat/ChatQuestion.vue). What a choice presses is the conversation's business.
    -->
    <Box
      v-if="pane.dialog"
      gutter="transcript"
      pad="2"
      scroll="y"
      max-height="50%"
      data-testid="chat-dialog-box"
    >
      <ChatQuestion
        :dialog="pane.dialog"
        :agent="agentName"
        @choose="choose"
        @next="nextQuestion"
        @code="(text) => { code = text; submitCode(); }"
      />
    </Box>

    <!--
      What is running beside the conversation, opened: its list, directly above the status row that
      says it (components/chat/SubagentStrip.vue, drawn here without its own line). Kept while a
      subagent's transcript is shown, so the View that opened it is there to take the focus back.
    -->
    <Box
      v-show="subagents.length && view === 'main'"
      ref="stripBox"
      gutter="transcript"
      compact
    >
      <SubagentStrip
        :rows="subagents"
        :waiting="!working && !pane.dialog"
        :turn-at="turnAt"
        :max-list="stripListMax"
        :open="stripOpen"
        :list-id="stripListId"
        lineless
        viewable
        listed
        @view="viewSubagent"
        @all="openPanel"
        @update:open="closeStrip"
      />
    </Box>

    <!--
      The status row: what the conversation is doing, on one line of one control row, as one
      role="status" - the subagents' line, resting or not running, the cost - then its links, then the
      controls (workspace spec, criterion 8). The cost was said only when nothing else was.
    -->
    <Box
      gutter="transcript"
      pad="1"
      compact
    >
      <!-- Wraps on a phone: its touch-sized controls under the status, not off the side of the screen. -->
      <Row
        gap="2"
        align="center"
        justify="between"
        wrap
      >
        <Row
          gap="2"
          align="center"
          fill
        >
          <Box
            fill
            min-width="0"
            min-height="24px"
            role="status"
            data-testid="chat-status-row"
          >
            <Row
              gap="2"
              align="center"
            >
              <UiIcon
                v-if="view === 'main' && stripWords.live"
                name="icon-spinner"
                size="sm"
                tone="accent"
                spin
              />
              <Box
                v-if="view === 'main' && subagents.length"
                fill
                min-width="0"
              >
                <UiText
                  size="xs"
                  tone="muted"
                  truncate
                  :title="stripWords.text"
                  data-testid="subagent-strip-summary"
                >
                  {{ stripWords.text }}
                </UiText>
              </Box>
              <UiText
                v-if="error"
                size="xs"
                tone="error"
              >
                {{ error }}
              </UiText>
              <UiText
                v-else-if="pasting"
                size="xs"
                tone="muted"
              >
                {{ pasting }}
              </UiText>
              <!--
                Resting: no pane, everything said is above, and the box below wakes it. Reading it does
                not (PodTerminal attaches only when the terminal is wanted or the pane is running).
              -->
              <UiText
                v-else-if="state.phase === 'absent' && messages.length"
                size="xs"
                tone="muted"
                data-testid="chat-resting"
              >
                {{ agentName }} is resting. Sending a message wakes it.
              </UiText>
              <UiText
                v-else-if="pane.gone"
                size="xs"
                tone="muted"
              >
                {{ agentName }} is not running.
              </UiText>
              <UiText
                v-if="sessionCost"
                size="xs"
                tone="muted"
                mono
                nowrap
                title="Estimated cost for this session"
              >
                ${{ sessionCost.toFixed(2) }}
              </UiText>
            </Row>
          </Box>
          <UiButton
            v-if="!error && !pasting && !(state.phase === 'absent' && messages.length) && pane.gone && isClaude"
            variant="link"
            size="xs"
            @click="login"
          >
            /login
          </UiButton>
          <UiButton
            v-else-if="!error && !pasting && state.phase === 'waiting'"
            variant="link"
            size="xs"
            title="Answer it in the terminal"
            @click="$emit('view', 'terminal')"
          >
            open the terminal
          </UiButton>
        </Row>
        <Row
          gap="1"
          align="center"
        >
          <UiButton
            v-if="subagents.length && view === 'main'"
            variant="link"
            size="xs"
            :aria-expanded="String(stripOpen)"
            :aria-controls="stripListId"
            data-testid="subagent-strip-open"
            @click="toggleStrip"
          >
            {{ stripOpen ? 'Hide ▴' : 'Show ▾' }}
          </UiButton>
          <template v-if="coarse">
            <UiChip
              size="xs"
              title="Move the cursor left"
              @mousedown.prevent
              @click="moveCaret(-1)"
            >
              &#8592;
            </UiChip>
            <UiChip
              size="xs"
              title="Move the cursor right"
              @mousedown.prevent
              @click="moveCaret(1)"
            >
              &#8594;
            </UiChip>
          </template>
          <UiText
            v-if="mineNote"
            size="xs"
            tone="muted"
            role="status"
            data-testid="chat-mine-note"
          >
            {{ mineNote }}
          </UiText>
          <UiChip
            size="xs"
            :title="seekingMine ? 'Reading earlier for a message of yours…' : 'Your previous message'"
            :disabled="seekingMine"
            @click="stepMine(-1)"
          >
            &#8593; mine
          </UiChip>
          <UiChip
            size="xs"
            title="Your next message"
            :disabled="seekingMine"
            @click="stepMine(1)"
          >
            &#8595; mine
          </UiChip>
          <UiChip
            v-if="!atBottom"
            size="xs"
            tone="accent"
            title="Jump to the bottom"
            @click="scrollToEnd(true)"
          >
            &#8681; bottom
          </UiChip>
          <!-- The host's view switch (PodTerminal's terminal/chat): in this row, not over the transcript. -->
          <slot name="views" />
        </Row>
      </Row>
    </Box>

    <Box
      v-if="takenOver"
      gutter="transcript"
      pad="1"
      compact
    >
      <Box
        pad="2"
        bleed
        tone="warning"
        bordered
        radius="ctl"
      >
        <Stack gap="2">
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiText size="xs">
              {{ agentName }} is showing something here that the chat cannot draw.
            </UiText>
            <Spacer />
            <UiChip
              size="xs"
              title="Send Escape to close it"
              data-testid="chat-escape"
              @click="escapePane"
            >
              Escape
            </UiChip>
            <UiChip
              size="xs"
              title="Open the terminal, where it can be used"
              @click="$emit('view', 'terminal')"
            >
              Open the terminal
            </UiChip>
          </Row>
          <UiCode
            block
            wrap
            max-height="84px"
          >
            {{ paneTail }}
          </UiCode>
        </Stack>
      </Box>
    </Box>

    <Box
      v-if="details"
      gutter="transcript"
      pad="1"
      compact
    >
      <Box
        pad="2"
        bleed
        tone="raised"
        bordered
        radius="ctl"
      >
        <Stack gap="1">
          <Row
            gap="2"
            align="center"
          >
            <UiCode>{{ details.name }}</UiCode>
            <UiBadge size="xs">
              {{ details.source === 'skill' ? 'skill' : 'command' }}
            </UiBadge>
            <Spacer />
            <UiIconButton
              icon="icon-close"
              aria-label="Close"
              size="sm"
              @click="details = null"
            />
          </Row>
          <UiText
            as="p"
            size="xs"
          >
            {{ details.about || 'Reading what it does…' }}
          </UiText>
          <UiText
            v-if="details.path"
            as="p"
            size="xs"
            tone="muted"
            mono
          >
            {{ details.path }}
          </UiText>
        </Stack>
      </Box>
    </Box>


    <slot
      name="composer"
      :draft="draft"
      :can-send="canSend"
      :sending="sending"
      :working="working"
      :send="send"
    >
      <Box
        gutter="transcript"
        pad="4"
        flush-top
        compact
      >
        <Box position="relative">
          <!-- Floating menus anchored cleanly above the composer without shifting the chat log -->
          <Box
            v-if="menu === 'actions'"
            anchor="above"
            pad="2"
            tone="surface"
            bordered
            radius="card"
            scroll="y"
            max-height="60vh"
          >
            <Stack gap="1">
              <UiText
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Context
              </UiText>
              <UiMenuItem
                data-testid="chat-attach"
                @click="$refs.filePick?.click(); menu = ''"
              >
                <UiText size="xs">
                  Attach file…
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  uploaded to the pod, path put in the message
                </UiText>
              </UiMenuItem>
              <UiMenuItem
                data-testid="chat-mention"
                @click="openFiles"
              >
                <UiText size="xs">
                  Mention file from this project…
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  @path
                </UiText>
              </UiMenuItem>
              <UiMenuItem @click="runCommand('/compact')">
                <UiText size="xs">
                  Compact conversation
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  /compact
                </UiText>
              </UiMenuItem>
              <UiMenuItem @click="clearConversation">
                <UiText size="xs">
                  Clear conversation
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  /clear
                </UiText>
              </UiMenuItem>
              <UiMenuItem @click="openManager('rewind')">
                <UiText size="xs">
                  Rewind…
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  in the terminal
                </UiText>
              </UiMenuItem>
              <UiText
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Model
              </UiText>
              <UiMenuItem @click="menu = 'model'">
                <UiText size="xs">
                  Switch model…
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ modelInfo.label }}
                </UiText>
              </UiMenuItem>
              <UiMenuItem
                v-if="isClaude"
                data-testid="chat-thinking"
                :disabled="thinking === null || optionBusy === 'thinking'"
                @click="toggleThinking"
              >
                <UiText size="xs">
                  Thinking
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ thinking === null ? '…' : thinking ? 'on' : 'off' }}
                </UiText>
              </UiMenuItem>
              <UiText
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Account
              </UiText>
              <UiMenuItem @click="runCommand('/usage')">
                <UiText size="xs">
                  Account &amp; usage
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  /usage<template v-if="sessionCost"> · ${{ sessionCost.toFixed(2) }} this session</template>
                </UiText>
              </UiMenuItem>
              <UiMenuItem @click="runCommand('/status')">
                <UiText size="xs">
                  Status
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  /status
                </UiText>
              </UiMenuItem>
              <UiText
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Appearance
              </UiText>
              <Row
                gap="2"
                align="center"
              >
                <UiText
                  size="xs"
                  tone="muted"
                >
                  Text
                </UiText>
                <UiChip
                  v-for="v in ['small', 'medium', 'large']"
                  :key="v"
                  size="xs"
                  :selected="look.size === v"
                  @click="setLook('size', v)"
                >
                  {{ v }}
                </UiChip>
              </Row>
              <Row
                gap="2"
                align="center"
              >
                <UiText
                  size="xs"
                  tone="muted"
                >
                  Files
                </UiText>
                <UiChip
                  v-for="v in ['rendered', 'raw']"
                  :key="v"
                  size="xs"
                  :selected="look.files === v"
                  :title="v === 'rendered' ? 'Markdown rendered, code and diffs highlighted' : 'The bytes as they are'"
                  @click="setLook('files', v)"
                >
                  {{ v }}
                </UiChip>
              </Row>
              <Row
                gap="2"
                align="center"
              >
                <UiText
                  size="xs"
                  tone="muted"
                >
                  Spacing
                </UiText>
                <UiChip
                  v-for="v in ['compact', 'comfortable']"
                  :key="v"
                  size="xs"
                  :selected="look.density === v"
                  @click="setLook('density', v)"
                >
                  {{ v }}
                </UiChip>
              </Row>
              <UiMenuItem
                v-for="t in lookToggles"
                :key="t.key"
                :selected="!!look[t.key]"
                @click="setLook(t.key, !look[t.key])"
              >
                <UiText size="xs">
                  {{ look[t.key] ? '✓' : ' ' }}
                </UiText>
                <UiText size="xs">
                  {{ t.label }}
                </UiText>
              </UiMenuItem>
            </Stack>
          </Box>

          <Box
            v-if="files.open"
            anchor="above"
            pad="2"
            tone="surface"
            bordered
            radius="card"
            scroll="y"
            max-height="60vh"
          >
            <Stack gap="2">
              <Row
                gap="2"
                align="center"
              >
                <UiText
                  size="xs"
                  weight="semibold"
                  tone="muted"
                >
                  Mention a file
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ files.loading ? 'reading the checkout…' : `${ files.list.length } files` }}
                </UiText>
              </Row>
              <UiInput
                ref="fileFilter"
                v-model="files.filter"
                type="text"
                placeholder="Filter by path"
                @keydown.escape.prevent="files.open = false"
                @keydown.enter.prevent="fileMatches[0] && pickFile(fileMatches[0])"
              />
              <Stack gap="1">
                <UiMenuItem
                  v-for="f in fileMatches"
                  :key="f"
                  @click="pickFile(f)"
                >
                  <UiText
                    size="xs"
                    mono
                    truncate
                  >
                    {{ f }}
                  </UiText>
                </UiMenuItem>
              </Stack>
              <UiText
                v-if="!files.loading && !fileMatches.length"
                as="p"
                size="xs"
                tone="muted"
              >
                Nothing matches.
              </UiText>
            </Stack>
          </Box>

          <Box
            v-if="menu === 'model'"
            anchor="above"
            pad="2"
            tone="surface"
            bordered
            radius="card"
            scroll="y"
            max-height="46vh"
          >
            <Stack gap="2">
              <UiText
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Model
              </UiText>
              <UiText
                v-if="modelInfo.status"
                as="p"
                size="xs"
                tone="muted"
              >
                {{ [modelInfo.status, ...modelInfo.notes].join(' ') }}
              </UiText>
              <UiText
                v-if="!options.read"
                as="p"
                size="xs"
                tone="muted"
              >
                {{ options.failed ? `Could not read the choices from ${ agentName }. Open this again to retry.` : `Reading the choices from ${ agentName }…` }}
              </UiText>
              <Stack gap="1">
                <UiMenuItem
                  v-for="value in modelChoices"
                  :key="value"
                  :selected="value === modelInfo.family"
                  @click="setOption('model', value)"
                >
                  <UiText size="xs">
                    {{ value === modelInfo.family ? '✓' : ' ' }}
                  </UiText>
                  <UiText size="xs">
                    {{ value }}
                  </UiText>
                </UiMenuItem>
              </Stack>

              <template v-if="effortChoices.length">
                <Row
                  gap="2"
                  align="center"
                >
                  <UiText
                    size="xs"
                    weight="semibold"
                    tone="muted"
                  >
                    Effort
                  </UiText>
                  <UiText
                    v-if="modelInfo.effort && modelInfo.effortSource !== 'running'"
                    size="xs"
                    tone="muted"
                  >
                    {{ modelInfo.effortNote }}
                  </UiText>
                </Row>
                <Row
                  gap="1"
                  wrap
                >
                  <UiChip
                    v-for="value in effortChoices"
                    :key="value"
                    size="xs"
                    :selected="value === modelInfo.effort"
                    @click="setOption('effort', value)"
                  >
                    {{ value }}
                  </UiChip>
                </Row>
              </template>

              <template v-if="!isClaude && modelInfo.mode">
                <UiText
                  as="p"
                  size="xs"
                  weight="semibold"
                  tone="muted"
                >
                  Mode
                </UiText>
                <Row
                  gap="1"
                  wrap
                >
                  <UiChip
                    v-for="value in agyModes"
                    :key="value"
                    size="xs"
                    :selected="value === modelInfo.mode"
                    @click="setOption('mode', value)"
                  >
                    {{ value }}
                  </UiChip>
                </Row>
              </template>
            </Stack>
          </Box>

          <Box
            v-if="slashOpen"
            anchor="above"
            pad="1"
            tone="surface"
            bordered
            radius="card"
            scroll="y"
            max-height="220px"
          >
            <Stack
              ref="slashList"
              gap="1"
            >
              <UiText
                v-if="customize.length && slashSpot && !slashSpot.name.slice(1)"
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Customize
              </UiText>
              <UiMenuItem
                v-for="c in customize"
                v-show="slashSpot && !slashSpot.name.slice(1)"
                :key="`customize-${ c.command }`"
                @click="openManager(c.command)"
              >
                <UiText
                  size="xs"
                  mono
                  weight="semibold"
                >
                  /{{ c.command }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                  truncate
                >
                  {{ c.help }}
                </UiText>
                <UiText
                  v-if="c.command === 'mcp'"
                  size="xs"
                  tone="muted"
                >
                  {{ mcp.read ? `${ mcp.servers.filter((x) => x.ok).length }/${ mcp.servers.length }` : '' }}
                </UiText>
              </UiMenuItem>
              <UiMenuItem
                v-for="(c, i) in slashMatches"
                :key="c.name"
                :selected="i === slashIndex"
                @mouseenter="slashIndex = i"
                @click="pickCommand(c)"
              >
                <UiText
                  size="xs"
                  mono
                  weight="semibold"
                >
                  {{ c.name }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                  truncate
                >
                  {{ c.help }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ c.source }}
                </UiText>
              </UiMenuItem>
            </Stack>
          </Box>

          <Box
            tone="surface"
            bordered
            pad="2"
            bleed
            :focus-ring="focused"
            radius="ctl"
          >
            <Box position="relative">
              <UiRichText
                ref="ghost"
                ghost
                aria-hidden="true"
                :html="draftMarked"
                @click="onGhostClick"
              />
              <UiTextarea
                ref="box"
                v-model="draft"
                borderless
                data-testid="chat-input"
                :rows="1"
                :placeholder="view !== 'main' ? 'Messages go to the main conversation' : working ? 'Queue the next message…' : `Message ${ agentName } — / for commands`"
                :title="'Enter to send, Shift+Enter for a new line, / for commands, paste an image to attach it'"
                @keydown="onKeydown"
                @keyup="syncCaret"
                @click="syncCaret"
                @select="syncCaret"
                @input="syncCaret"
                @paste="onPaste"
                @scroll="syncGhost"
                @focus="onBoxFocus"
                @blur="focused = false"
              />
            </Box>
            <Box>
              <Row
                gap="1"
                align="center"
              >
                <UiChip
                  size="xs"
                  subtle
                  square
                  :selected="menu === 'actions'"
                  title="Attach, mention a file, clear, model, usage, appearance"
                  data-testid="chat-actions"
                  @click="toggleMenu('actions')"
                >
                  +
                </UiChip>
                <UiInput
                  ref="filePick"
                  type="file"
                  multiple
                  hidden
                  data-testid="chat-attach-input"
                  @change="attachPicked"
                />
                <UiChip
                  v-if="options.read || modelInfo.known"
                  size="xs"
                  subtle
                  :selected="menu === 'model'"
                  :title="modelInfo.title || 'Model'"
                  :aria-label="optionBusy === 'model' || optionBusy === 'effort' ? 'Model: changing' : (modelInfo.spoken || 'Model')"
                  :disabled="optionBusy === 'model' || optionBusy === 'effort'"
                  @click="toggleMenu('model')"
                >
                  <UiText size="xs">
                    {{ optionBusy === 'model' || optionBusy === 'effort' ? '…' : (modelInfo.modelText || 'model') }}
                  </UiText>
                  <UiText
                    v-if="modelInfo.effortText"
                    size="xs"
                    tone="muted"
                  >
                    · {{ modelInfo.effortText }}
                  </UiText>
                  <UiIcon
                    name="icon-chevron-down"
                    size="xs"
                  />
                </UiChip>

                <Spacer />

                <UiChip
                  size="xs"
                  subtle
                  square
                  title="Commands, MCP servers and settings"
                  data-testid="chat-commands"
                  @click="openCommandMenu"
                >
                  /
                </UiChip>
                <UiChip
                  size="xs"
                  square
                  solid
                  data-testid="chat-send"
                  :disabled="!canSend"
                  :title="canSend ? 'Send' : 'Nothing to send'"
                  @click="send"
                >
                  {{ sending ? '…' : '↑' }}
                </UiChip>
              </Row>
            </Box>
          </Box>
        </Box>
      </Box>
    </slot>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Box>
</template>

