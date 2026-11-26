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
import DevModal from './DevModal.vue';
import MediaViewer from './focus/MediaViewer.vue';
import ChatQuestion from './chat/ChatQuestion.vue';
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
    Box, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiDisclosure, UiDot, UiIcon, UiIconButton, UiImage, UiInput, UiLink, UiMenuItem, UiNavItem, UiRichText, UiText, UiTextarea, PodFileViewer, DevDialog, DevModal, MediaViewer, ChatQuestion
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
      notice:         '',
      noticeTimer:    null,
      hydrating:      false,
      atBottom:       true,
      mineIndex:      -1,
      /** A "mine" button is reading earlier pages for a message of yours. */
      seekingMine:    false,
      /** Whether the list of subagents is open. */
      showAgents:     false,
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
  },

  updated() {
    this.hydrate();
  },

  beforeUnmount() {
    clearTimeout(this.noticeTimer);
    this.logObserver?.disconnect();
    this.stopFocus?.();
  },

  methods: {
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
          this.flash('No earlier message of yours in what was read. Press again to read further back.');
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

    flash(text) {
      this.notice = text;
      clearTimeout(this.noticeTimer);
      this.noticeTimer = setTimeout(() => {
        this.notice = '';
      }, 5000);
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

      try {
        if (!await this.pathExists(path)) {
          this.flash(`${ path } is not in the workspace (any more).`);

          return;
        }
        this.viewerPath = path;
      } catch (e) {
        this.flash(e.message || String(e));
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
    <Box
      v-if="agents.length"
      gutter
      pad="2"
      compact
    >
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiChip
          size="xs"
          :selected="showAgents"
          :aria-expanded="String(showAgents)"
          data-testid="chat-subagents-toggle"
          @click="showAgents = !showAgents"
        >
          <Row
            gap="1"
            align="center"
          >
            <UiDot
              v-if="workingAgents"
              size="sm"
              tone="working"
              pulse
            />
            <UiText size="xs">
              {{ agents.length }} subagent{{ agents.length === 1 ? '' : 's' }}<template v-if="workingAgents"> · {{ workingAgents }} working</template>
            </UiText>
            <UiIcon
              :name="showAgents ? 'icon-chevron-up' : 'icon-chevron-down'"
              size="xs"
              tone="muted"
            />
          </Row>
        </UiChip>
        <UiText
          v-if="view !== 'main'"
          size="xs"
          tone="muted"
        >
          showing: {{ (agents.find((a) => a.id === view) || {}).description || view }}
        </UiText>
        <UiButton
          v-if="view !== 'main'"
          variant="link"
          size="small"
          @click="show('main')"
        >
          back to main
        </UiButton>
      </Row>
    </Box>
    <!--
      The subagents, one row each with what it is doing now: the ones at work first, lit and
      moving, then the quiet ones. A row opens that subagent's transcript; the first goes back to
      the main conversation (2026-11-26: it was a column of grey text that did not say which were
      working).
    -->
    <Box
      v-if="agents.length && showAgents"
      gutter
      pad="1"
      compact
    >
      <Box
        bordered
        radius="card"
        tone="raised"
        pad="1"
        data-testid="chat-subagents"
      >
        <Stack gap="1">
          <UiNavItem
            as="button"
            :current="view === 'main'"
            data-testid="chat-subagent-main"
            @click="show('main'); showAgents = false"
          >
            <template #glyph>
              <UiIcon
                name="icon-comment"
                size="sm"
                tone="muted"
              />
            </template>
            <template #name>
              <UiText
                size="sm"
                weight="semibold"
              >
                Main conversation
              </UiText>
            </template>
          </UiNavItem>
          <UiNavItem
            v-for="a in agentRows"
            :key="a.id"
            as="button"
            tall
            :current="view === a.id"
            data-testid="chat-subagent-row"
            :data-working="String(a.working)"
            @click="show(a.id); showAgents = false"
          >
            <template #glyph>
              <UiDot
                size="sm"
                :tone="a.working ? 'working' : 'done'"
                :pulse="a.working"
              />
            </template>
            <template #name>
              <UiText
                size="sm"
                weight="semibold"
                truncate
              >
                {{ a.description }}
              </UiText>
            </template>
            <template #detail>
              <UiText
                size="xs"
                tone="muted"
                truncate
              >
                {{ a.last || (a.working ? 'Starting…' : 'Nothing said yet') }}
              </UiText>
            </template>
            <template #trail>
              <UiBadge
                size="xs"
                :tone="a.working ? 'working' : 'muted'"
              >
                {{ a.working ? 'Working' : 'Idle' }}
              </UiBadge>
              <UiText
                v-if="a.when"
                size="xs"
                tone="muted"
                nowrap
              >
                {{ a.when }}
              </UiText>
            </template>
          </UiNavItem>
        </Stack>
      </Box>
    </Box>

    <slot
      name="transcript"
      :turns="rendered"
      :working="working"
      :status="pane.status"
    >
      <Box
        ref="log"
        scroll="y"
        fill
        gutter="wide"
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
            <template v-if="!attached">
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
              <Box
                :pad="msgPad"
                :tone="m.role === 'user' ? (look.bubbles ? 'accent' : 'transparent') : m.role === 'summary' ? 'warning' : m.role === 'assistant' ? 'subtle' : (m.tone === 'error' || m.tone === 'warning') ? 'warning' : 'transparent'"
                :bordered="m.role === 'user' ? !!look.bubbles : (m.role === 'assistant' || m.role === 'summary' || m.tone === 'error' || m.tone === 'warning')"
                :border-style="m.queued ? 'dashed' : 'solid'"
                :indent="m.role === 'user' && look.bubbles ? 'start' : 'none'"
                radius="card"
                compact
                :data-turn-role="m.role"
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
                  <UiText
                    v-if="m.role === 'summary' && !openSummaries[m.key]"
                    as="p"
                    size="sm"
                    tone="muted"
                    truncate
                  >
                    {{ firstLine(m.text) }}
                  </UiText>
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
          </template>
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
          <!--
            A subagent at work, said the way claude's own work is: claude can be idle, waiting on
            them, while the only sign anything was happening was a count in the chip up top (2026-11-26).
          -->
          <Row
            v-for="a in (view === 'main' ? agentRows.filter((row) => row.working) : [])"
            :key="`working-${ a.id }`"
            gap="2"
            align="center"
            data-testid="chat-subagent-working"
          >
            <UiDot
              tone="working"
              pulse
            />
            <UiText
              size="sm"
              tone="muted"
              truncate
            >
              {{ a.description || 'A subagent' }}<template v-if="a.last">: {{ a.last }}</template>
            </UiText>
            <UiButton
              variant="link"
              size="small"
              @click="show(a.id)"
            >
              View
            </UiButton>
          </Row>
        </Stack>
      </Box>
    </slot>

    <Box
      v-if="notice"
      gutter
      pad="1"
      compact
    >
      <UiBanner
        color="info"
        :label="notice"
      />
    </Box>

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
      gutter
      pad="1"
      compact
    >
      <Box
        pad="2"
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
      gutter
      pad="2"
      compact
    >
      <ChatQuestion
        :dialog="pane.dialog"
        :agent="agentName"
        @choose="choose"
        @next="nextQuestion"
        @code="(text) => { code = text; submitCode(); }"
      />
    </Box>

    <Box
      gutter="wide"
      pad="4"
      compact
    >
      <Row
        gap="2"
        align="center"
        justify="between"
      >
        <Row
          gap="2"
          align="center"
        >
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
          <template v-else-if="pane.gone">
            <UiText
              size="xs"
              tone="muted"
            >
              {{ agentName }} is not running.
            </UiText>
            <UiButton
              v-if="isClaude"
              variant="link"
              size="small"
              @click="login"
            >
              /login
            </UiButton>
          </template>
          <template v-else-if="state.phase === 'waiting'">
            <UiButton
              variant="link"
              size="small"
              title="Answer it in the terminal"
              @click="$emit('view', 'terminal')"
            >
              open the terminal
            </UiButton>
          </template>
          <UiText
            v-else-if="sessionCost"
            size="xs"
            tone="muted"
            mono
            title="Estimated cost for this session"
          >
            ${{ sessionCost.toFixed(2) }}
          </UiText>
        </Row>
        <Row
          gap="1"
          align="center"
        >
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
        </Row>
      </Row>
    </Box>

    <Box
      v-if="takenOver"
      gutter="wide"
      pad="1"
      compact
    >
      <Box
        pad="2"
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
      gutter="wide"
      pad="1"
      compact
    >
      <Box
        pad="2"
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
        gutter="wide"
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
                :placeholder="working ? 'Queue the next message…' : `Message ${ agentName } — / for commands`"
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
            <Box pad="2">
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

