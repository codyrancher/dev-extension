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
import ask from './ask';

/**
 * How many earlier pages (a quarter of a megabyte each) one press of the "mine" buttons reads looking
 * for a message of yours: six megabytes past the last one held, where a review's last prompt was under
 * two megabytes back (2026-11-18).
 */
const MINE_SEEK_PAGES = 24;

export default {
  name: 'ChatPane',

  components: {
    PodFileViewer, DevDialog, DevModal, MediaViewer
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
    if (typeof ResizeObserver !== 'undefined' && this.$refs.log) {
      this.logObserver = new ResizeObserver(() => {
        if (this.atBottom) {
          this.scrollToEnd(true);
        }
      });
      this.logObserver.observe(this.$refs.log);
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
        this.$nextTick(() => focusUnlessBusy(this.$refs.box));
      }
    },

    /* ── The log: where it is scrolled, and what is open in it ───────────────────────────── */

    scrollToEnd(force = false) {
      const el = this.$refs.log;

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
      const el = this.$refs.log;
      const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;

      await this.loadEarlier();
      this.$nextTick(() => {
        if (el) {
          el.scrollTop = el.scrollHeight - fromBottom;
        }
      });
    },

    onScroll() {
      const el = this.$refs.log;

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
      const held = () => [...(this.$refs.log?.querySelectorAll('.mc-chat__msg--user') || [])];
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
      mine.forEach((el) => el.classList.remove('mc-chat__msg--found'));
      mine[next].classList.add('mc-chat__msg--found');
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
      const el = this.$refs.box;

      if (!el) {
        return;
      }
      el.style.height = 'auto';
      el.style.height = `${ el.scrollHeight }px`;
    },

    /** The layer follows the box when the box scrolls. */
    syncGhost() {
      const ghost = this.$refs.ghost;
      const box = this.$refs.box;

      if (ghost && box) {
        ghost.scrollTop = box.scrollTop;
      }
    },

    /** Where the cursor is, after anything that could have moved it. */
    syncCaret(event) {
      const box = event?.target || this.$refs.box;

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
      const box = this.$refs.box;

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
      this.$nextTick(() => this.$refs.box?.focus());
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
      const list = this.$refs.slashList;
      const item = list?.querySelector?.('.mc-chat__slash-item--on');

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
        const box = this.$refs.box;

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
      if (this.hydrating || !this.$refs.log) {
        return;
      }
      const waiting = [...this.$refs.log.querySelectorAll('.mc-chat__media:not([data-done])')];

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
      if (this.$refs.log?.querySelector('.mc-chat__media:not([data-done])')) {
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
  <div
    class="mc-chat"
    :data-phase="state.phase"
    :data-hook="hook ? hook.event + (hook.notification ? ':' + hook.notification : '') : ''"
    :data-polled="polledAt"
    :data-pushed="pushed ? 'yes' : 'no'"
    :data-entries="entries.length"
    :data-file="file"
    :class="[`mc-chat--${ look.size }`, `mc-chat--${ look.density }`, skin ? `mc-chat--skin-${ skin }` : '', { 'mc-chat--flat': !look.bubbles, 'mc-chat--no-times': !look.times }]"
    @drop="onDrop"
    @dragover.prevent
  >
    <!--
      The subagents this conversation launched, behind one button: the ones still writing
      first, each with the first line of the last thing it said. Picking one shows its whole
      transcript here in place of the main conversation.
    -->
    <div
      v-if="agents.length"
      class="mc-chat__pick"
    >
      <button
        type="button"
        class="mc-chat__pick-btn"
        :class="{ 'mc-chat__pick-btn--open': showAgents }"
        @click="showAgents = !showAgents"
      >
        {{ showAgents ? '▾' : '▸' }} {{ agents.length }} subagent{{ agents.length === 1 ? '' : 's' }}<template v-if="workingAgents"> · {{ workingAgents }} working</template>
      </button>
      <span
        v-if="view !== 'main'"
        class="mc-chat__pick-current"
      >showing: {{ (agents.find((a) => a.id === view) || {}).description || view }}</span>
      <button
        v-if="view !== 'main'"
        type="button"
        class="mc-chat__link"
        @click="show('main')"
      >
        back to main
      </button>
    </div>
    <div
      v-if="agents.length && showAgents"
      class="mc-chat__agents"
    >
      <button
        v-for="a in agentRows"
        :key="a.id"
        type="button"
        class="mc-chat__agent"
        :class="{ 'mc-chat__agent--on': view === a.id, 'mc-chat__agent--working': a.working }"
        @click="show(a.id); showAgents = false"
      >
        <span class="mc-chat__agent-dot" />
        <span class="mc-chat__agent-name">{{ a.description }}</span>
        <span class="mc-chat__agent-last">{{ a.last || (a.working ? 'working' : 'nothing said yet') }}</span>
        <span class="mc-chat__agent-when">{{ a.when }}</span>
      </button>
    </div>
    <!--
      The conversation, as a slot.
      
      What is handed out is what it takes to draw one: the turns with their HTML and their
      tool rows already worked out, whether claude is mid-turn, and what it says it is doing.
      A host overriding this brings its own scroller, which is why `scrollToEnd` and
      `stepMine` both tolerate `$refs.log` not being there.
    -->
    <slot
      name="transcript"
      :turns="rendered"
      :working="working"
      :status="pane.status"
    >
    <div
      ref="log"
      class="mc-chat__log"
      @click="onLogClick"
      @keydown.enter="onLogClick"
      @scroll.passive="onScroll"
    >
      <!--
        Everything before what is held. The first read of a long transcript takes only its last
        megabyte, so this is how the rest of it is reached - and the scroll is anchored across the
        join, because a page that arrives by moving the reader somewhere else is not readable.
      -->
      <div
        v-if="file && !atStart"
        class="mc-chat__earlier"
      >
        <button
          type="button"
          class="mc-chat__link"
          :disabled="loadingEarlier"
          data-testid="chat-earlier"
          @click="readEarlier"
        >
          {{ loadingEarlier ? 'Reading earlier…' : 'Load earlier' }}
        </button>
      </div>
      <p
        v-if="!messages.length && !error"
        class="mc-chat__empty"
      >
        <template v-if="!attached">Nothing is running in this conversation yet. Say something to start it.</template>
        <template v-else-if="!file">Waiting for the conversation to begin.</template>
        <template v-else>Nothing has been said yet.</template>
      </p>
      <template
        v-for="m in rendered"
        :key="m.key"
      >
        <!--
          One turn, as a slot: who said it, what they said, what it did, and what came back.
          A host that draws turns differently - bubbles in a bar, say - replaces this and
          keeps everything else, including the reconciling that decides whether a message is
          `queued`, `inQueue` or `failed`.
        -->
        <slot
          name="message"
          :turn="m"
          :when="when"
        >
          <div
            class="mc-chat__msg"
            :class="[`mc-chat__msg--${ m.role }`, { 'mc-chat__msg--queued': m.queued }]"
          >
        <div class="mc-chat__meta">
          <span class="mc-chat__who">{{ m.role === 'user' ? 'You' : m.role === 'summary' ? 'Summary' : m.role === 'note' ? `${ agentName } Code` : agentName }}</span>
          <!--
            When it was sent, held or not. The state used to stand in this slot ("not recorded",
            "queued"), so a message stuck at the foot of the log said nothing about whether it was
            from a minute ago or yesterday; the state is the note beside it. A held message keeps
            its time even with times hidden: the time is part of what is wrong with it.
          -->
          <span
            class="mc-chat__when"
            :class="{ 'mc-chat__when--held': m.failed || m.queued }"
          >{{ when(m.at) }}</span>
          <!--
            Said, rather than shown as an ordinary message, because it is not in the
            conversation yet: claude is mid-turn and has this waiting in its input queue. It
            turns into a normal message the moment the transcript records it.
          -->
          <span
            v-if="m.failed"
            class="mc-chat__queued-note mc-chat__queued-note--failed"
            :title="`Nothing ${ agentName } writes down mentions this message - not the transcript, not its input queue, not the submit hook. Usually the paste into the pane did not land.`"
          >not recorded: {{ agentName }} has no record of this ·
            <button
              type="button"
              class="mc-chat__link"
              @click="resend(m)"
            >send again</button> ·
            <button
              type="button"
              class="mc-chat__link"
              title="Take it off the log, sending nothing"
              @click="discard(m)"
            >remove</button></span>
          <span
            v-else-if="m.inQueue"
            class="mc-chat__queued-note"
            :title="`In ${ agentName }'s input queue: it starts on this when the current turn ends`"
          >in {{ agentName }}'s queue</span>
          <span
            v-else-if="m.queued"
            class="mc-chat__queued-note"
            :title="`Sent; waiting for ${ agentName } to record it`"
          >sending</span>
          <button
            v-if="m.role === 'summary'"
            type="button"
            class="mc-chat__link"
            @click="toggleSummary(m.key)"
          >
            {{ openSummaries[m.key] ? 'Hide' : 'Show' }}
          </button>
        </div>
        <!-- A compact's summary: the conversation so far, folded. Shown on request. -->
        <div
          v-if="m.role === 'summary' && !openSummaries[m.key]"
          class="mc-chat__body mc-chat__summary-line"
        >
          {{ firstLine(m.text) }}
        </div>
        <div
          v-if="m.thinking"
          class="mc-chat__thought"
        >
          <button
            type="button"
            class="mc-chat__disclose"
            :aria-expanded="thoughtOpen(m.key) ? 'true' : 'false'"
            @click="toggleThought(m.key)"
          >
            <!-- No arrow typed here: `__disclose` draws it, flipped by aria-expanded. Both drew one. -->
            Thinking
          </button>
          <pre
            v-if="thoughtOpen(m.key)"
            class="mc-chat__pre"
          >{{ m.thinking }}</pre>
        </div>
        <!--
          What it ran, under its thinking and above what it said, which is the order it happened
          in. Two or more fold into one Commands row (see toolGroup): a turn that ran fifteen
          commands used to end in fifteen lines between its answer and the next message. Closed,
          the row still says what is running and what failed, and shows any image a call returned.
        -->
        <div
          v-for="g in (m.toolRows.length ? [toolGroup(m.toolRows)] : [])"
          :key="`cmds-${ m.key }`"
          class="mc-chat__cmds"
          :class="{ 'mc-chat__cmds--grouped': g.grouped }"
        >
          <button
            v-if="g.grouped"
            type="button"
            class="mc-chat__disclose mc-chat__cmds-head"
            :aria-expanded="groupOpen(m.key) ? 'true' : 'false'"
            @click="toggleGroup(m.key)"
          >
            <span class="mc-chat__cmds-label">{{ g.label }}</span>
            <span
              v-if="g.failed"
              class="mc-chat__cmds-failed"
            >{{ g.failed }} failed</span>
            <template v-if="g.running && !groupOpen(m.key)">
              <span class="mc-chat__tool-name mc-chat__cmds-now">{{ g.running.label || g.running.name }}</span>
              <span
                class="mc-chat__tool-summary"
                v-html="g.running.summaryHtml"
              />
              <span class="mc-chat__tool-state">…</span>
            </template>
          </button>
          <div
            v-if="g.grouped && !groupOpen(m.key) && g.images.length"
            class="mc-chat__shots"
          >
            <img
              v-for="(image, i) in g.images"
              :key="i"
              :src="image"
              class="mc-chat__shot"
              alt="image a command returned"
              @click="viewerData = image"
            >
          </div>
          <div
            v-if="!g.grouped || groupOpen(m.key)"
            class="mc-chat__cmds-list"
          >
            <div
              v-for="t in m.toolRows"
              :key="t.id"
              class="mc-chat__tool"
              :class="{ 'mc-chat__tool--error': t.resultIsError, 'mc-chat__tool--pending': t.result === undefined }"
            >
              <button
                type="button"
                class="mc-chat__disclose"
                :aria-expanded="toolOpen(t.id) ? 'true' : 'false'"
                @click="toggleTool(t.id)"
              >
                <span class="mc-chat__tool-name">{{ t.label || t.name }}</span>
                <span
                  class="mc-chat__tool-summary"
                  v-html="t.summaryHtml"
                />
                <span
                  v-if="t.result === undefined"
                  class="mc-chat__tool-state"
                >…</span>
              </button>
              <div
                v-if="toolOpen(t.id)"
                class="mc-chat__tool-detail"
              >
                <span class="mc-chat__io">IN</span>
                <pre class="mc-chat__pre">{{ JSON.stringify(t.input, null, 2) }}</pre>
                <span
                  v-if="t.result !== undefined"
                  class="mc-chat__io"
                >OUT</span>
                <pre
                  v-if="t.result !== undefined"
                  class="mc-chat__pre mc-chat__pre--result"
                >{{ t.result.slice(0, 6000) }}{{ t.result.length > 6000 ? '\n…' : '' }}</pre>
              </div>
              <!-- An image the tool returned is worth seeing without opening the row. -->
              <div
                v-if="t.images && t.images.length"
                class="mc-chat__shots"
              >
                <img
                  v-for="(image, i) in t.images"
                  :key="i"
                  :src="image"
                  class="mc-chat__shot"
                  alt="image the tool returned"
                  @click="viewerData = image"
                >
              </div>
            </div>
          </div>
        </div>
        <div
          v-if="(m.role === 'assistant' || m.role === 'note' || (m.role === 'summary' && openSummaries[m.key])) && m.html"
          class="mc-chat__body mc-chat__md"
          v-html="m.html"
        />
        <div
          v-else-if="m.role === 'user'"
          class="mc-chat__body mc-chat__user-text"
          v-html="m.html"
        />
        <ul
          v-if="m.images.length"
          class="mc-chat__images"
        >
          <li
            v-for="(image, i) in m.images"
            :key="`${ i }-${ image.slice(0, 40) }`"
          >
            <img
              v-if="image.startsWith('data:')"
              :src="image"
              class="mc-chat__shot"
              alt="attached image"
              @click="viewerData = image"
            >
            <template v-else>🖼 {{ image }}</template>
          </li>
        </ul>
          </div>
        </slot>
      </template>
      <!-- Working: said where the next message will appear, moving, so it reads as happening. -->
      <div
        v-if="working"
        class="mc-chat__msg mc-chat__msg--assistant mc-chat__working"
      >
        <span class="mc-chat__dots"><i /><i /><i /></span>
        <span class="mc-chat__shimmer">{{ pane.status || 'Working' }}</span>
        <button
          type="button"
          class="mc-chat__link"
          data-testid="chat-stop"
          @click="stop"
        >
          Stop
        </button>
      </div>
    </div>
    </slot>

    <div
      v-if="notice"
      class="mc-chat__notice"
    >
      {{ notice }}
    </div>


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
      <pre class="mc-chat__panel-text">{{ panel.text }}</pre>
    </DevModal>
    <!-- A picture from the conversation, zoomable, the way every picture in the product opens. -->
    <MediaViewer
      v-if="viewerData"
      :items="[{ kind: 'image', src: viewerData, label: 'Image', caption: '', at: '' }]"
      @close="viewerData = ''"
    />

    <!-- What the pane is asking, when it is asking something a text box cannot answer. -->
    <div
      v-if="pane.dialog"
      class="mc-chat__dialog"
    >
      <div
        v-if="pane.dialog.header || pane.dialog.step"
        class="mc-chat__dialog-header"
      >
        <span
          v-if="pane.dialog.step"
          class="mc-chat__dialog-step"
        >{{ pane.dialog.kind === 'review' ? `All ${ pane.dialog.step.of } answered` : `Question ${ pane.dialog.step.at } of ${ pane.dialog.step.of }` }}</span>
        <span v-if="pane.dialog.header">{{ pane.dialog.header }}</span>
      </div>
      <pre
        v-if="pane.dialog.prompt"
        class="mc-chat__dialog-prompt"
      >{{ pane.dialog.prompt }}</pre>
      <!-- The review screen after the last of several questions: what goes back, then Submit. -->
      <ul
        v-if="pane.dialog.kind === 'review'"
        class="mc-chat__dialog-answers"
      >
        <li
          v-for="(a, i) in pane.dialog.answers"
          :key="i"
        >
          <span class="mc-chat__dialog-q">{{ a.question }}</span>
          <span class="mc-chat__dialog-a">{{ a.answer || 'answered in the terminal' }}</span>
        </li>
      </ul>
      <div
        v-if="pane.dialog.kind === 'options' || pane.dialog.kind === 'yes-no' || pane.dialog.kind === 'review'"
        class="mc-chat__options"
      >
        <button
          v-for="o in pane.dialog.options"
          :key="o.key"
          type="button"
          class="mc-chat__option"
          :class="{ 'mc-chat__option--selected': o.selected }"
          :title="o.description || ''"
          :aria-pressed="pane.dialog.press === 'toggle' ? String(o.selected) : null"
          @click="choose(o)"
        >
          <span
            v-if="pane.dialog.kind !== 'review'"
            class="mc-chat__option-key"
          >{{ pane.dialog.press === 'toggle' ? (o.selected ? '☑' : '☐') : o.key }}</span> {{ o.label }}
          <span
            v-if="o.description"
            class="mc-chat__option-desc"
          >{{ o.description }}</span>
        </button>
        <button
          v-if="pane.dialog.next"
          type="button"
          class="mc-chat__option mc-chat__option--next"
          @click="nextQuestion"
        >
          {{ pane.dialog.next }} →
        </button>
        <span
          v-if="!pane.dialog.options.length"
          class="mc-chat__dialog-hint"
        >The choices are in the terminal; they show here once they are on its screen.</span>
      </div>
      <p
        v-if="pane.dialog.reply"
        class="mc-chat__dialog-hint"
      >
        {{ pane.dialog.reply === 'feedback' ? 'Or type below what should change and send it.' : `Or type below to answer in your own words: ${ agentName } is told you want to talk it over, and gets your message.` }}
      </p>
      <div
        v-if="pane.dialog.kind === 'login' || pane.dialog.kind === 'code'"
        class="mc-chat__login"
      >
        <a
          v-if="pane.dialog.url"
          :href="pane.dialog.url"
          target="_blank"
          rel="noopener noreferrer"
          class="mc-chat__option"
        >Open the sign-in page</a>
        <div class="mc-chat__code">
          <input
            v-model="code"
            type="text"
            placeholder="Paste the code here"
            @keydown.enter.prevent="submitCode"
          >
          <button
            type="button"
            class="mc-chat__option"
            @click="submitCode"
          >
            Send
          </button>
        </div>
      </div>
    </div>

    <!--
      One row between the conversation and the box: what the pane is doing on the left, the ways
      of getting around it on the right.

      These were two full-width rows stacked, each with its own padding and - because one was
      inset 18px and the other by the gutter - neither lined up with the box under them or the
      conversation above. The two say different kinds of thing but neither fills a row, and the
      space they took between the transcript and the box was most of what made this view feel
      loose at the bottom.
    -->
    <div class="mc-chat__footer">
      <div class="mc-chat__status">
        <span v-if="error" class="mc-chat__error">{{ error }}</span>
        <template v-else-if="pasting">{{ pasting }}</template>
        <template v-else-if="pane.gone">
          {{ agentName }} is not running.
          <button
            v-if="isClaude"
            type="button"
            class="mc-chat__link"
            @click="login"
          >
            /login
          </button>
        </template>
        <template v-else-if="state.phase === 'waiting'">
          <button
            type="button"
            class="mc-chat__link"
            title="Answer it in the terminal"
            @click="$emit('view', 'terminal')"
          >
            open the terminal
          </button>
        </template>
        <span
          v-else-if="sessionCost"
          class="mc-chat__cost"
          title="Estimated cost for this session"
        >${{ sessionCost.toFixed(2) }}</span>
      </div>
      <!--
        Getting around: the caret, your messages one by one, and the bottom.

        The caret keys are here rather than on the composer's own row because this is the row of
        things that move you around, and they are two more of those. The terminal's key bar -
        Esc, Tab, Ctrl, home, end, word-delete - is for driving a TUI and is hidden in this view
        (see PodTerminal); what a text box actually wants on a phone is a way to put the caret
        back one character to fix a typo, which is these two and nothing else.

        `@mousedown.prevent` is what makes them work at all: without it the box loses focus on
        the press, the selection collapses, and the arrow moves a caret that is no longer there.
      -->
      <div class="mc-chat__nav">
        <template v-if="coarse">
          <button
            type="button"
            class="mc-chat__navbtn mc-chat__navbtn--caret"
            title="Move the cursor left"
            @mousedown.prevent
            @click="moveCaret(-1)"
          >
            &#8592;
          </button>
          <button
            type="button"
            class="mc-chat__navbtn mc-chat__navbtn--caret"
            title="Move the cursor right"
            @mousedown.prevent
            @click="moveCaret(1)"
          >
            &#8594;
          </button>
        </template>
        <button
          type="button"
          class="mc-chat__navbtn"
          :title="seekingMine ? 'Reading earlier for a message of yours…' : 'Your previous message'"
          :disabled="seekingMine"
          @click="stepMine(-1)"
        >
          &#8593; mine
        </button>
        <button
          type="button"
          class="mc-chat__navbtn"
          title="Your next message"
          :disabled="seekingMine"
          @click="stepMine(1)"
        >
          &#8595; mine
        </button>
        <button
          v-if="!atBottom"
          type="button"
          class="mc-chat__navbtn mc-chat__navbtn--bottom"
          title="Jump to the bottom"
          @click="scrollToEnd(true)"
        >
          &#8681; bottom
        </button>
      </div>
    </div>

    <!--
      The model picker, with Effort as a row inside it rather than as a control of its own -
      "when the current model supports effort levels, the picker also shows an Effort row". It
      is a property of the model, and a second button on the bar for it said otherwise.
    -->
    <div
      v-if="menu === 'actions'"
      class="mc-chat__menu mc-chat__menu--actions"
    >
      <p class="mc-chat__menu-head">
        Context
      </p>
      <button
        type="button"
        class="mc-chat__menu-item"
        data-testid="chat-attach"
        @click="$refs.filePick.click(); menu = ''"
      >
        <span class="mc-chat__menu-name">Attach file…</span>
        <span class="mc-chat__menu-note">uploaded to the pod, path put in the message</span>
      </button>
      <button
        type="button"
        class="mc-chat__menu-item"
        data-testid="chat-mention"
        @click="openFiles"
      >
        <span class="mc-chat__menu-name">Mention file from this project…</span>
        <span class="mc-chat__menu-note">@path</span>
      </button>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="runCommand('/compact')"
      >
        <span class="mc-chat__menu-name">Compact conversation</span>
        <span class="mc-chat__menu-note">/compact</span>
      </button>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="clearConversation"
      >
        <span class="mc-chat__menu-name">Clear conversation</span>
        <span class="mc-chat__menu-note">/clear</span>
      </button>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="openManager('rewind')"
      >
        <span class="mc-chat__menu-name">Rewind…</span>
        <span class="mc-chat__menu-note">in the terminal</span>
      </button>
      <p class="mc-chat__menu-head">
        Model
      </p>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="menu = 'model'"
      >
        <span class="mc-chat__menu-name">Switch model…</span>
        <span class="mc-chat__menu-note">{{ modelInfo.label }}</span>
      </button>
      <button
        v-if="isClaude"
        type="button"
        class="mc-chat__menu-item"
        data-testid="chat-thinking"
        :disabled="thinking === null || optionBusy === 'thinking'"
        @click="toggleThinking"
      >
        <span class="mc-chat__menu-name">Thinking</span>
        <span class="mc-chat__menu-note">{{ thinking === null ? '…' : thinking ? 'on' : 'off' }}</span>
      </button>
      <p class="mc-chat__menu-head">
        Account
      </p>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="runCommand('/usage')"
      >
        <span class="mc-chat__menu-name">Account &amp; usage</span>
        <span class="mc-chat__menu-note">/usage<template v-if="sessionCost"> · ${{ sessionCost.toFixed(2) }} this session</template></span>
      </button>
      <button
        type="button"
        class="mc-chat__menu-item"
        @click="runCommand('/status')"
      >
        <span class="mc-chat__menu-name">Status</span>
        <span class="mc-chat__menu-note">/status</span>
      </button>
      <p class="mc-chat__menu-head">
        Appearance
      </p>
      <div class="mc-chat__look">
        <span class="mc-chat__look-label">Text</span>
        <button
          v-for="v in ['small', 'medium', 'large']"
          :key="v"
          type="button"
          class="mc-chat__effort"
          :class="{ 'mc-chat__effort--on': look.size === v }"
          @click="setLook('size', v)"
        >
          {{ v }}
        </button>
      </div>
      <div class="mc-chat__look">
        <span class="mc-chat__look-label">Files</span>
        <button
          v-for="v in ['rendered', 'raw']"
          :key="v"
          type="button"
          class="mc-chat__effort"
          :class="{ 'mc-chat__effort--on': look.files === v }"
          :title="v === 'rendered' ? 'Markdown rendered, code and diffs highlighted' : 'The bytes as they are'"
          @click="setLook('files', v)"
        >
          {{ v }}
        </button>
      </div>
      <div class="mc-chat__look">
        <span class="mc-chat__look-label">Spacing</span>
        <button
          v-for="v in ['compact', 'comfortable']"
          :key="v"
          type="button"
          class="mc-chat__effort"
          :class="{ 'mc-chat__effort--on': look.density === v }"
          @click="setLook('density', v)"
        >
          {{ v }}
        </button>
      </div>
      <button
        v-for="t in lookToggles"
        :key="t.key"
        type="button"
        class="mc-chat__menu-item"
        @click="setLook(t.key, !look[t.key])"
      >
        <span class="mc-chat__menu-tick">{{ look[t.key] ? '✓' : '' }}</span>
        <span class="mc-chat__menu-name">{{ t.label }}</span>
      </button>
    </div>
    <div
      v-if="files.open"
      class="mc-chat__menu mc-chat__menu--files"
    >
      <p class="mc-chat__menu-head">
        Mention a file<span class="mc-chat__menu-note">{{ files.loading ? 'reading the checkout…' : `${ files.list.length } files` }}</span>
      </p>
      <input
        ref="fileFilter"
        v-model="files.filter"
        type="text"
        class="mc-chat__file-filter"
        placeholder="Filter by path"
        @keydown.escape.prevent="files.open = false"
        @keydown.enter.prevent="fileMatches[0] && pickFile(fileMatches[0])"
      >
      <button
        v-for="f in fileMatches"
        :key="f"
        type="button"
        class="mc-chat__menu-item mc-chat__menu-item--file"
        @click="pickFile(f)"
      >
        <span class="mc-chat__menu-name">{{ f }}</span>
      </button>
      <p
        v-if="!files.loading && !fileMatches.length"
        class="mc-chat__menu-note mc-chat__menu-empty"
      >
        Nothing matches.
      </p>
    </div>
    <div
      v-if="menu === 'model'"
      class="mc-chat__menu"
    >
      <p class="mc-chat__menu-head">
        Model
      </p>
      <p
        v-if="modelInfo.status"
        class="mc-chat__menu-status"
      >
        {{ [modelInfo.status, ...modelInfo.notes].join(' ') }}
      </p>
      <p
        v-if="!options.read"
        class="mc-chat__menu-status"
      >
        {{ options.failed ? `Could not read the choices from ${ agentName }. Open this again to retry.` : `Reading the choices from ${ agentName }…` }}
      </p>
      <button
        v-for="value in modelChoices"
        :key="value"
        type="button"
        class="mc-chat__menu-item"
        :class="{ 'mc-chat__menu-item--on': value === modelInfo.family }"
        @click="setOption('model', value)"
      >
        <span class="mc-chat__menu-tick">{{ value === modelInfo.family ? '✓' : '' }}</span>
        <span class="mc-chat__menu-name">{{ value }}</span>
      </button>

      <template v-if="effortChoices.length">
        <p class="mc-chat__menu-head">
          Effort<span
            v-if="modelInfo.effort && modelInfo.effortSource !== 'running'"
            class="mc-chat__menu-note"
          >{{ modelInfo.effortNote }}</span>
        </p>
        <div class="mc-chat__efforts">
          <button
            v-for="value in effortChoices"
            :key="value"
            type="button"
            class="mc-chat__effort"
            :class="{ 'mc-chat__effort--on': value === modelInfo.effort }"
            @click="setOption('effort', value)"
          >
            {{ value }}
          </button>
        </div>
      </template>

      <!-- agy's own: what Shift+Tab steps through in its pane, which its footer names. -->
      <template v-if="!isClaude && modelInfo.mode">
        <p class="mc-chat__menu-head">
          Mode
        </p>
        <div class="mc-chat__efforts">
          <button
            v-for="value in agyModes"
            :key="value"
            type="button"
            class="mc-chat__effort"
            :class="{ 'mc-chat__effort--on': value === modelInfo.mode }"
            @click="setOption('mode', value)"
          >
            {{ value }}
          </button>
        </div>
      </template>
    </div>

    <!--
      The commands, while one is being typed. Above the box rather than below it, because the
      box is already at the bottom of the panel and a menu under it would be off-screen.

      Customize is the extension's own section of this menu - "MCP servers, slash commands,
      output styles, hooks, memory, permissions and plugins" - so MCP is reached from here
      rather than from a button of its own on the bar.
    -->
    <div
      v-if="slashOpen"
      class="mc-chat__slash-anchor"
    >
      <ul
        ref="slashList"
        class="mc-chat__slash"
      >
        <li v-if="customize.length && slashSpot && !slashSpot.name.slice(1)">
          <p class="mc-chat__menu-head">
            Customize
          </p>
        </li>
        <li
          v-for="c in customize"
          v-show="slashSpot && !slashSpot.name.slice(1)"
          :key="`customize-${ c.command }`"
        >
          <button
            type="button"
            class="mc-chat__slash-item"
            @click="openManager(c.command)"
          >
            <span class="mc-chat__slash-name">/{{ c.command }}</span>
            <span class="mc-chat__slash-help">{{ c.help }}</span>
            <span
              v-if="c.command === 'mcp'"
              class="mc-chat__slash-source"
            >{{ mcp.read ? `${ mcp.servers.filter((x) => x.ok).length }/${ mcp.servers.length }` : '' }}</span>
          </button>
        </li>
        <li
          v-for="(c, i) in slashMatches"
          :key="c.name"
        >
          <button
            type="button"
            class="mc-chat__slash-item"
            :class="{ 'mc-chat__slash-item--on': i === slashIndex }"
            @mouseenter="slashIndex = i"
            @click="pickCommand(c)"
          >
            <span class="mc-chat__slash-name">{{ c.name }}</span>
            <span class="mc-chat__slash-help">{{ c.help }}</span>
            <span class="mc-chat__slash-source">{{ c.source }}</span>
          </button>
        </li>
      </ul>
    </div>

    <!--
      A pane the chat cannot draw, said out loud with the two ways out of it.

      Without this, a full-screen picker in the pane looked exactly like a chat that had
      stopped working: nothing drawn, no error, and every message typed going somewhere the
      conversation never saw.
    -->
    <div
      v-if="takenOver"
      class="mc-chat__takeover"
    >
      <div class="mc-chat__takeover-head">
        <span>{{ agentName }} is showing something here that the chat cannot draw.</span>
        <button
          type="button"
          class="mc-chat__navbtn"
          title="Send Escape to close it"
          data-testid="chat-escape"
          @click="escapePane"
        >
          Escape
        </button>
        <button
          type="button"
          class="mc-chat__navbtn"
          title="Open the terminal, where it can be used"
          @click="$emit('view', 'terminal')"
        >
          Open the terminal
        </button>
      </div>
      <pre class="mc-chat__takeover-tail">{{ paneTail }}</pre>
    </div>

    <!-- What a name in the message is, when one is clicked. -->
    <div
      v-if="details"
      class="mc-chat__details"
    >
      <div class="mc-chat__details-head">
        <code>{{ details.name }}</code>
        <span class="mc-chat__details-kind">{{ details.source === 'skill' ? 'skill' : 'command' }}</span>
        <button
          type="button"
          class="mc-chat__details-close"
          title="Close"
          @click="details = null"
        >×</button>
      </div>
      <p class="mc-chat__details-about">{{ details.about || 'Reading what it does…' }}</p>
      <p
        v-if="details.path"
        class="mc-chat__details-path"
      >{{ details.path }}</p>
    </div>
    <!--
      The composer, as a slot: the one control a host is most likely to want in a shape of
      its own. The Focus deck's bar is a single line along the bottom of the page when it is
      shut, which is not a box with a pill row under it however it is styled.
    -->
    <slot
      name="composer"
      :draft="draft"
      :can-send="canSend"
      :sending="sending"
      :working="working"
      :send="send"
    >
    <!--
      The prompt box: one bordered box with the text area and the controls inside it, which is
      where Claude Code's VS Code extension puts them - "click the model name at the bottom of
      the prompt box", "click the mode indicator at the bottom of the prompt box". They were a
      row of outlined pills above the box, which read as four buttons competing with the thing
      somebody is actually doing. Here they are quiet text until they are wanted.
    -->
    <div
      class="mc-chat__box"
      :class="{ 'mc-chat__box--focus': focused }"
    >
      <!--
        The names in the message, marked where they are.
        
        A textarea cannot colour part of its own text, so the marks are drawn on a layer over
        it: same text, same wrapping, invisible except for the command names, and transparent
        to the pointer everywhere but on one of them - where a click asks what the skill does.
      -->
      <div
        ref="ghost"
        class="mc-chat__ghost"
        aria-hidden="true"
        @click="onGhostClick"
        v-html="draftMarked"
      />
      <textarea
        ref="box"
        v-model="draft"
        data-testid="chat-input"
        class="mc-chat__textarea"
        rows="1"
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
      <div class="mc-chat__bar">
        <!-- The actions menu: what the desktop chat keeps under its "+", backed by the CLI. -->
        <button
          type="button"
          class="mc-chat__pill mc-chat__pill--icon"
          :class="{ 'mc-chat__pill--on': menu === 'actions' }"
          title="Attach, mention a file, clear, model, usage, appearance"
          data-testid="chat-actions"
          @click="toggleMenu('actions')"
        >
          +
        </button>
        <input
          ref="filePick"
          type="file"
          multiple
          class="mc-chat__hidden"
          data-testid="chat-attach-input"
          @change="attachPicked"
        >
        <!--
          The model, and the effort level, which the picker carries as a row of its own.

          Either CLI's: claude's from its transcript and settings, agy's from the footer it draws
          (agy-model.mjs), each set with that CLI's own slash commands.
        -->
        <button
          v-if="options.read || modelInfo.known"
          type="button"
          class="mc-chat__pill mc-chat__pill--model"
          :class="{ 'mc-chat__pill--on': menu === 'model' }"
          :title="modelInfo.title || 'Model'"
          :aria-label="optionBusy === 'model' || optionBusy === 'effort' ? 'Model: changing' : (modelInfo.spoken || 'Model')"
          :disabled="optionBusy === 'model' || optionBusy === 'effort'"
          @click="toggleMenu('model')"
        >
          <!-- Separate spans so the name is what gives way: the effort is the part that varies. -->
          <span class="mc-chat__pill-name">{{ optionBusy === 'model' || optionBusy === 'effort' ? '…' : (modelInfo.modelText || 'model') }}</span>
          <span
            v-if="modelInfo.effortText"
            class="mc-chat__pill-part"
          >· {{ modelInfo.effortText }}</span>
          <svg
            class="mc-chat__chev"
            width="8"
            height="8"
            viewBox="0 0 8 8"
            aria-hidden="true"
          ><path
            d="M1 2.5 L4 5.5 L7 2.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          /></svg>
        </button>

        <!--
          There is no permissions control here, deliberately.

          Every pane starts claude with `--dangerously-skip-permissions` (see
          seed/claude-session.sh), so the mode is not a thing that changes and a button showing
          it was a button that only ever opened a picker. That picker is a full-screen terminal
          UI: the chat could not draw it and, before the warning below existed, could not leave
          it either - which is how a button that looked like a label ended a conversation.

          If a permission prompt does appear, the warning below says so and the terminal is one
          press away, which is where it can be answered.
        -->

        <span class="mc-chat__bar-gap" />

        <!--
          `/` opens the same menu typing one does, which is what the extension's command menu
          button does, and is where MCP servers and the rest of Customize live.
        -->
        <button
          type="button"
          class="mc-chat__pill mc-chat__pill--icon"
          title="Commands, MCP servers and settings"
          data-testid="chat-commands"
          @click="openCommandMenu"
        >
          /
        </button>
        <button
          type="button"
          class="mc-chat__send"
          data-testid="chat-send"
          :disabled="!canSend"
          :title="canSend ? 'Send' : 'Nothing to send'"
          @click="send"
        >
          {{ sending ? '…' : '↑' }}
        </button>
      </div>
    </div>
    </slot>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </div>
</template>

<style lang="scss" scoped>
.mc-chat {
  /*
   * The one inset every element that lines up with the prompt box is measured from.
   *
   * It was written out at each of them - the log, the menus, the action row, the box - and
   * they drifted: the action row sat a gutter further in than the box it belongs to. One
   * value, and they cannot.
   */
  --mc-chat-gutter: 18px;

  position:       relative;
  display:        flex;
  flex-direction: column;
  height:         100%;
  min-height:     0;
  min-width:      0;
  background:     var(--terminal-bg, var(--body-bg));
  color:          var(--body-text);
  /*
   * A real prose font, not the terminal's.
   *
   * The chat is drawn where the terminal is, so with no family of its own it inherited the
   * harness-terminal monospace - which has no em-dash glyph, so every "—" in an agent's reply
   * came out as "_". Prose belongs in a proportional font anyway; code and the option pills
   * still ask for monospace explicitly where they need it.
   */
  font-family:    -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size:      13px;
  line-height:    1.5;

  &__log {
    flex:       1 1 auto;
    overflow:   auto;
    // The top inset clears the view toggle that floats over this corner (PodTerminal's
    // __tools): on a touch screen there is no hover to hide it, so without this the first
    // line of the conversation is read through a pair of buttons.
    padding:    32px var(--mc-chat-gutter) 0;
    min-height: 0;
  }

  // The way back through a transcript longer than one read: a line of its own at the top of the
  // log, so it is where a person looks when they have scrolled as far as there is.
  &__earlier {
    display:         flex;
    justify-content: center;
    padding:         var(--dev-space-2) 0 var(--dev-space-3);
  }

  &__empty { color: var(--muted); }

  &__msg {
    position:      relative;
    // A turn is separated from the next by more than the lines inside it are from each other,
    // which is what makes a conversation readable as turns rather than as one column of boxes.
    // It was 10px between messages and 10px of padding inside them, so the gap between two
    // people talking measured the same as the gap between a heading and its own text.
    margin:        0 0 14px;
    padding:       10px 14px 10px 16px;
    border-radius: var(--r-md);
    max-width:     100%;
    border:        1px solid transparent;

    &:last-child { margin-bottom: 0; }

    &--user {
      background:   color-mix(in srgb, var(--link) 12%, transparent);
      border-color: color-mix(in srgb, var(--link) 22%, transparent);
      margin-left:  36px;
    }

    &--assistant {
      background:   color-mix(in srgb, var(--body-text) 4%, transparent);
      border-color: color-mix(in srgb, var(--body-text) 9%, transparent);
    }

    // Sent, but not in the transcript yet. A dashed edge rather than a faded message: it has
    // to be legible - it is what the person just wrote - while still not claiming to be part
    // of the conversation.
    &--queued {
      border-style: dashed;
      border-color: color-mix(in srgb, var(--link) 45%, transparent);
      background:   color-mix(in srgb, var(--link) 6%, transparent);
    }
  }

  &__queued-note {
    color:          var(--muted);
    font-size:      10px;
    letter-spacing: 0.04em;
    text-transform: uppercase;

    &--failed { color: var(--error, #d9534f); text-transform: none; letter-spacing: 0; }
  }

  &__msg--note {
    opacity: 0.8;

    .mc-chat__body { font-family: monospace; font-size: 11px; white-space: pre-wrap; color: var(--muted); }
  }

  &__shots {
    display:   flex;
    flex-wrap: wrap;
    gap:       6px;
    margin:    6px 0 2px;
  }

  &__shot {
    max-width:     240px;
    max-height:    160px;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    cursor:        zoom-in;
    object-fit:    contain;
    background:    var(--body-bg);
  }

  &__panel-text {
    margin:      0;
    padding:     12px 14px;
    border:      0;
    background:  transparent;
    overflow:    auto;
    font-size:   12px;
    line-height: 1.45;
    white-space: pre;
  }

  &__dialog-header {
    font-weight: 600;
    margin:      0 0 4px;
  }

  &__hidden { display: none; }

  &__menu--actions, &__menu--files {
    max-height: min(60vh, 520px);
    overflow-y: auto;

    .mc-chat__menu-item { justify-content: flex-start; gap: 8px; }
    .mc-chat__menu-note { margin-left: auto; padding-left: 12px; white-space: nowrap; }
  }

  &__menu-item--file .mc-chat__menu-name { font-family: monospace; font-size: 11px; }

  &__file-filter {
    width:         100%;
    box-sizing:    border-box;
    margin:        2px 0 6px;
    padding:       5px 8px;
    border:        1px solid var(--border);
    border-radius: var(--r-sm);
    background:    var(--body-bg);
    color:         var(--body-text);
    font-size:     12px;
  }

  &__menu-empty { padding: 6px 8px; }

  &__look {
    display:     flex;
    align-items: center;
    gap:         4px;
    padding:     2px 8px 6px;
  }

  &__look-label {
    color:     var(--muted);
    font-size: 11px;
    min-width: 56px;
  }

  &__io {
    display:        inline-block;
    margin:         4px 0 2px;
    color:          var(--muted);
    font-size:      9px;
    letter-spacing: 0.08em;
    font-family:    monospace;
  }

  /* Appearance: each preference is one class on the root. */
  &--small { font-size: 11px; .mc-chat__body { font-size: 11px; } }
  &--large { font-size: 14px; .mc-chat__body { font-size: 14px; } }
  &--compact { .mc-chat__msg { margin: 4px 0; } .mc-chat__meta { margin-bottom: 1px; } }
  &--flat { .mc-chat__msg--user .mc-chat__body { background: transparent; border: 0; padding-left: 0; } }
  &--no-times { .mc-chat__when:not(.mc-chat__when--held) { display: none; } }

  &__option-desc {
    display:   block;
    color:     var(--muted);
    font-size: 11px;
    margin:    2px 0 0 18px;
  }

  &__meta {
    display:     flex;
    flex-wrap:   wrap;
    gap:         8px;
    align-items: baseline;
    margin:      0 0 6px;
  }

  &__who {
    font-weight:    600;
    font-size:      11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--muted);
  }
  &__msg--user &__who { color: var(--link); }
  &__when { color: var(--muted); font-size: 11px; }

  &__user-text { word-break: break-word; }

  &__md {
    word-break: break-word;

    :deep(p) { margin: 0 0 8px; }
    :deep(p:last-child) { margin-bottom: 0; }
    :deep(pre) {
      background:    var(--body-bg);
      border:        1px solid var(--border);
      border-radius: var(--r-sm);
      padding:       8px 10px;
      overflow:      auto;
      font-size:     12px;
      margin:        6px 0;
    }
    :deep(code) { font-family: monospace; font-size: 12px; }
    :deep(p code), :deep(li code) { background: color-mix(in srgb, var(--body-text) 8%, transparent); padding: 0 4px; border-radius: var(--dev-r-xs); }
    :deep(ul), :deep(ol) { margin: 4px 0 8px; padding-left: 22px; }
    :deep(h3), :deep(h4), :deep(h5), :deep(h6) { margin: 8px 0 4px; font-size: 13px; }
    :deep(blockquote) { border-left: 3px solid var(--border); margin: 6px 0; padding-left: 10px; color: var(--muted); }
    :deep(a) { color: var(--link); }

    // A table scrolls sideways in its own box: the chat is narrow and often docked, and a wide
    // table must not widen the panel.
    :deep(.mc-chat__table-wrap) {
      max-width:   100%;
      overflow-x:  auto;
      margin:      6px 0;
    }
    :deep(table) {
      border-collapse: collapse;
      font-size:       12px;
    }
    :deep(th), :deep(td) {
      border:      1px solid var(--border);
      padding:     4px 8px;
      text-align:  left;
      white-space: nowrap;
    }
    :deep(th) {
      background:   color-mix(in srgb, var(--body-text) 6%, transparent);
      font-weight:  600;
    }
  }

  // A path, wherever it is said: the thing a click opens.
  :deep(.mc-chat__path) {
    color:           var(--link);
    text-decoration: none;
    font-family:     monospace;
    font-size:       12px;
    word-break:      break-all;
    cursor:          pointer;
  }

  :deep(.mc-chat__path:hover) { text-decoration: underline; }

  :deep(.mc-chat__media) {
    display:        inline-flex;
    align-items:    center;
    vertical-align: middle;
    margin:         0 4px 0 0;
    cursor:         pointer;
  }

  // The thumbnail is one line tall, so it sits in the sentence rather than breaking it.
  :deep(.mc-chat__thumb) {
    height:         1.4em;
    width:          auto;
    max-width:      6em;
    object-fit:     cover;
    border-radius: var(--dev-r-xs);
    border:         1px solid var(--border);
    vertical-align: middle;
    background:     var(--body-bg);
    transition:     transform 0.12s ease;
  }

  :deep(.mc-chat__thumb:hover) { transform: scale(1.6); position: relative; z-index: 2; }

  // A pasted screenshot is its thumbnail alone (chat.ts linkPaths), so it is drawn as a picture
  // rather than a one-line mark in a sentence: big enough to tell one from the next.
  :deep(.mc-chat__media--shot) { margin: 2px 6px 2px 0; }
  :deep(.mc-chat__media--shot .mc-chat__thumb) { height: auto; max-height: 96px; max-width: 180px; }
  :deep(.mc-chat__media--shot .mc-chat__thumb:hover) { transform: none; border-color: var(--link); }

  :deep(.mc-chat__chip) {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    height:          1.4em;
    min-width:       1.6em;
    padding:         0 4px;
    border-radius: var(--dev-r-xs);
    border:          1px solid var(--border);
    background:      var(--body-bg);
    font-size:       10px;
    color:           var(--link);
  }

  :deep(.mc-chat__chip--missing) { color: var(--muted); text-decoration: line-through; }

  // A paste, folded the way the input box folded it when it was pasted. Closed, it is one
  // line saying how much there is; open, it is the paste, scrolling in its own box rather
  // than pushing the rest of the conversation off the screen.
  :deep(.mc-chat__paste) {
    margin: 4px 0;
  }

  :deep(.mc-chat__paste > summary) {
    cursor:        pointer;
    display:       inline-flex;
    align-items:   center;
    gap:           4px;
    padding:       1px 8px;
    border:        1px solid var(--border);
    border-radius: var(--r-md);
    background:    var(--body-bg);
    color:         var(--muted);
    font-size:     11px;
    user-select:   none;
  }

  :deep(.mc-chat__paste > summary:hover) { color: var(--link); border-color: color-mix(in srgb, var(--link) 40%, var(--border)); }
  :deep(.mc-chat__paste[open] > summary) { margin-bottom: 2px; }

  /*
   * The marker the wrap never had.
   *
   * This pane already wrapped pasted text, so nothing ran off the edge here - but a wrapped
   * line and two real lines looked the same, which for a paste is a change of meaning. Each
   * line is its own block now (see `chat.ts`), so the indent hangs per line: flush left is a
   * real line, indented is the one above continuing.
   */
  :deep(.mc-chat__ln) {
    display:     block;
    padding-left: 1.4em;
    text-indent: -1.4em;
  }

  :deep(.mc-chat__paste > pre) {
    margin:        0;
    padding:       6px 8px;
    font-size:     11px;
    background:    var(--body-bg);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    white-space:   pre-wrap;
    word-break:    break-word;
    max-height:    320px;
    overflow:      auto;
  }

  &__images {
    list-style:  none;
    padding:     0;
    margin:      6px 0 0;
    font-family: monospace;
    font-size:   12px;
    color:       var(--muted);
  }

  // Tool calls: one line each, an accordion. The badge is the tool, the rest is what it did.
  &__tool {
    margin:       2px 0 0;
    font-size:    12px;
    line-height:  1.35;

    &--error .mc-chat__tool-name { background: color-mix(in srgb, var(--error) 22%, transparent); color: var(--error); }
    &--pending .mc-chat__tool-name { background: color-mix(in srgb, var(--link) 18%, transparent); color: var(--link); }
  }

  &__disclose {
    background:  none;
    border:      0;
    padding:     1px 0;
    min-height:  0;
    color:       var(--muted);
    cursor:      pointer;
    text-align:  left;
    font-size:   12px;
    display:     flex;
    gap:         6px;
    align-items: baseline;
    max-width:   100%;
    width:       100%;
    // A flex item's minimum is its content, so without this the summary's ellipsis never
    // engaged and a long path pushed the row wider than the pane instead of being cut.
    min-width:   0;

    &::before {
      content:   '▸';
      flex:      0 0 auto;
      font-size: 9px;
      color:     var(--muted);
    }

    &:hover { color: var(--body-text); }
  }

  &__tool-detail + &__disclose::before, &__disclose[aria-expanded='true']::before { content: '▾'; }

  &__tool-name {
    flex:          0 0 auto;
    font-weight:   600;
    font-size:     10px;
    line-height:   16px;
    padding:       0 5px;
    border-radius: var(--dev-r-xs);
    background:    color-mix(in srgb, var(--body-text) 8%, transparent);
    color:         var(--body-text);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  &__tool-summary {
    color:         var(--muted);
    font-family:   monospace;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    min-width:     0;
  }
  &__tool-state { color: var(--link); }

  &__pre {
    margin:        4px 0 0;
    padding:       6px 8px;
    font-size:     11px;
    background:    var(--body-bg);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    white-space:   pre-wrap;
    word-break:    break-word;
    max-height:    320px;
    overflow:      auto;

    &--result { border-color: color-mix(in srgb, var(--link) 40%, var(--border)); }
  }

  &__thought { margin: 0 0 6px; color: var(--muted); }

  // A message's commands, under its thinking. Folded once there are two or more: the head says
  // how many, what failed and what is running, and opens to the rows, indented under it.
  &__cmds { margin: 0 0 6px; }

  &__cmds-head { font-size: 12px; }

  &__cmds-label { flex: 0 0 auto; }

  &__cmds-failed { flex: 0 0 auto; color: var(--error); }

  &__cmds--grouped &__cmds-list {
    margin:       2px 0 0 4px;
    padding-left: 10px;
    border-left:  1px solid var(--border);
  }


  // Working: three dots that breathe, and a status that shimmers, like a reply being typed.
  &__working {
    display:     flex;
    align-items: center;
    gap:         10px;
    color:       var(--muted);
  }

  &__dots {
    display: inline-flex;
    gap:     4px;

    i {
      width:         7px;
      height:        7px;
      border-radius: 50%;
      background:    var(--link);
      opacity:       0.35;
      animation:     mc-chat-bounce 1.2s infinite ease-in-out;

      &:nth-child(2) { animation-delay: 0.15s; }
      &:nth-child(3) { animation-delay: 0.3s; }
    }
  }

  &__shimmer {
    background:              linear-gradient(90deg, var(--muted) 0%, var(--body-text) 45%, var(--muted) 90%);
    background-size:         200% 100%;
    -webkit-background-clip: text;
    background-clip:         text;
    color:                   transparent;
    animation:               mc-chat-shimmer 2.2s linear infinite;
  }

  &__notice {
    position:      absolute;
    left:          18px;
    right:         18px;
    bottom:        118px;
    z-index:       4;
    padding:       8px 12px;
    border-radius: var(--r-sm);
    background:    color-mix(in srgb, var(--warning) 18%, var(--body-bg));
    border:        1px solid color-mix(in srgb, var(--warning) 50%, transparent);
    font-size:     12px;
    box-shadow:    0 4px 14px rgba(0, 0, 0, 0.25);
  }

  &__dialog {
    flex:          0 0 auto;
    margin:        0 18px 8px;
    padding:       10px 12px;
    border:        1px solid var(--link);
    border-radius: var(--r-md);
    background:    color-mix(in srgb, var(--link) 8%, transparent);
  }

  &__dialog-prompt {
    margin:      0 0 8px;
    white-space: pre-wrap;
    font-family: inherit;
    font-size:   12px;
  }

  &__options {
    display:   flex;
    flex-wrap: wrap;
    gap:       6px;
  }

  &__option {
    border:          1px solid var(--border);
    background:      var(--body-bg);
    color:           var(--body-text);
    border-radius: var(--r-sm);
    padding:         4px 10px;
    min-height:      0;
    font-size:       12px;
    cursor:          pointer;
    text-decoration: none;

    &:hover { border-color: var(--link); color: var(--link); }
    &--selected { border-color: var(--link); }
  }

  &__option-key {
    display:     inline-block;
    min-width:   14px;
    color:       var(--muted);
    font-family: monospace;
  }

  &__option--next { border-color: var(--link); color: var(--link); }

  &__dialog-step {
    margin-right: 8px;
    color:        var(--muted);
    font-weight:  normal;
    font-size:    11px;
  }

  &__dialog-answers {
    display:        flex;
    flex-direction: column;
    gap:            4px;
    margin:         0 0 8px;
    padding:        0;
    list-style:     none;
    font-size:      12px;
  }

  &__dialog-q { display: block; color: var(--muted); }
  &__dialog-a { display: block; font-weight: 600; }

  &__dialog-hint {
    margin:    8px 0 0;
    color:     var(--muted);
    font-size: 11px;
  }

  &__login { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  &__code { display: flex; gap: 6px; }
  &__code input { height: 28px; font-size: 12px; padding: 0 8px; }

  // Nothing in it is no line at all. It was holding a row's height open between the action
  // row and the box whether or not it had anything to say, which is most of the gap that was
  // there.
  &__status:empty { display: none; padding: 0; }

  // One row under the conversation: the status on the left, the ways of getting around on the
  // right, both inset to the gutter so they line up with the box below and the log above.
  &__footer {
    flex:            0 0 auto;
    display:         flex;
    align-items:     center;
    gap:             8px;
    padding:         14px var(--mc-chat-gutter);
    min-height:      26px;
  }

  &__status {
    flex:        1 1 auto;
    min-width:   0;
    padding:     0;
    font-size:   11px;
    color:       var(--muted);
    display:     flex;
    gap:         8px;
    align-items: center;
  }

  &__cost {
    white-space:          nowrap;
    font-variant-numeric: tabular-nums;
  }

  &__error { color: var(--error); }

  &__link {
    background: none;
    border:     0;
    padding:    0;
    min-height: 0;
    color:      var(--link);
    cursor:     pointer;
    font-size:  11px;
  }

  // ── The prompt box ──
  // One bordered box with the text area and the controls inside it. The border used to be on
  // the textarea, with the send button beside it and four outlined pills on a row above; that
  // is four competing rectangles around the one thing somebody is doing. The box owns the
  // border, everything inside it is borderless, and the controls are quiet text until hovered.
  &__box {
    flex:          0 0 auto;
    display:       flex;
    flex-direction: column;
    position:      relative;
    margin:        0 var(--mc-chat-gutter) 12px;
    border:        1px solid var(--border);
    border-radius: var(--r-sm);
    background:    var(--body-bg);
    transition:    border-color 0.12s ease;

    &--focus { border-color: var(--link); }
  }

  /*
   * The box and the layer over it have to agree about every pixel of type, or the marks drift
   * off the words they belong to: same font, same size, same line height, same padding, same
   * wrapping. Only the marks paint; everything else on the layer is invisible.
   */
  &__textarea,
  &__ghost {
    padding:     9px 11px 4px;
    font-size:   13px;
    font-family: inherit;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }

  // One line to start with, and as many as three once there is something to show.
  //
  // It was three lines whatever was in it, which is two lines of empty box between the
  // conversation and what you are typing for as long as you are typing one line - and this view
  // is mostly read, so those lines cost you history. The height is set from the content in
  // script (autoGrow); the maximum is here, because it is a layout decision, and past it the
  // box scrolls rather than taking the page.
  //
  // `flex: 0 0 auto` so the height that script sets is the height it gets: with `1 1 auto` the
  // box's own flex stretched it back out.
  &__textarea {
    flex:       0 0 auto;
    resize:     none;
    overflow-y: auto;
    min-height: calc(1.45em + 13px);
    max-height: calc(4.35em + 13px);
    border:     0;
    background: transparent;
    color:      var(--body-text);
    position:   relative;
    z-index:    0;

    &:focus { outline: none; }
    &::placeholder { color: var(--muted); }
  }

  &__ghost {
    position:      absolute;
    inset:         0;
    overflow:      hidden;
    color:         transparent;
    pointer-events: none;
    z-index:       1;
  }

  /*
   * One command name, where it sits in the message. Clickable; the rest of the layer is not.
   *
   * `:deep`, because the marks are written into the layer as HTML and a scoped stylesheet
   * stamps its attribute on elements the template creates - not on these. Without it the rule
   * matched nothing: no tint, and `pointer-events: auto` never reached the mark, so a click
   * went through to the textarea underneath and nothing opened.
   */
  :deep(.mc-chat__cmd) {
    padding:        1px 0;
    border-radius: var(--dev-r-xs);
    background:     color-mix(in srgb, var(--success) 22%, transparent);
    box-shadow:     0 1px 0 color-mix(in srgb, var(--success) 55%, transparent);
    color:          transparent;
    cursor:         pointer;
    pointer-events: auto;

    &:hover { background: color-mix(in srgb, var(--success) 38%, transparent); }
  }

  /*
   * A picture in the message (draft-images.mjs). Its character is blank and a thumbnail wide in
   * the box; here the thumbnail is laid over it, a little taller than the letters beside it.
   */
  :deep(.mc-chat__draft-img) {
    position: relative;

    img {
      position:      absolute;
      left:          0.05em;
      top:           50%;
      width:         1.5em;
      height:        1.3em;
      transform:     translateY(-50%);
      object-fit:    cover;
      border-radius: var(--dev-r-xs);
      box-shadow:    0 0 0 1px var(--border);
    }
  }

  /* What a clicked name is: its kind, what it does, and where it lives. */
  &__details {
    margin:        0 var(--mc-chat-gutter) 6px;
    padding:       8px 10px;
    border:        1px solid var(--border);
    border-radius: var(--r-sm);
    background:    var(--box-bg);
  }

  &__details-head {
    display:     flex;
    align-items: center;
    gap:         8px;
  }

  &__details-kind {
    color:          var(--muted);
    font-size:      11px;
    text-transform: uppercase;
    letter-spacing: .05em;
  }

  &__details-close {
    margin-left: auto;
    min-height:  0;
    padding:     0 4px;
    border:      0;
    background:  transparent;
    color:       var(--muted);
    font-size:   16px;
    line-height: 1;
    cursor:      pointer;

    &:hover { color: var(--body-text); }
  }

  &__details-about {
    margin:    6px 0 0;
    font-size: 12px;
  }

  &__details-path {
    margin:    4px 0 0;
    color:     var(--muted);
    font-size: 11px;
    word-break: break-all;
  }

  // The row along the bottom of the box: model, permissions, then the command menu and send.
  &__bar {
    display:     flex;
    align-items: center;
    gap:         2px;
    padding:     3px 5px 5px;
  }

  &__bar-gap { flex: 1 1 auto; }

  // Quiet text, not a chip. It reads as a label until it is wanted, which is what keeps four
  // controls from competing with the message being written.
  &__pill {
    display:       flex;
    align-items:   center;
    gap:           4px;
    max-width:     40%;
    padding:       3px 7px;
    border:        0;
    border-radius: var(--r-sm);
    background:    transparent;
    color:         var(--muted);
    font-size:     11px;
    font-family:   inherit;
    white-space:   nowrap;
    overflow:      hidden;
    text-overflow: ellipsis;
    cursor:        pointer;

    &:hover:not(:disabled), &--on {
      background: color-mix(in srgb, var(--body-text) 8%, transparent);
      color:      var(--body-text);
    }

    &:disabled { opacity: 0.5; cursor: default; }

    // The command menu. A bare "/" is punctuation until it has an edge, and it belongs beside
    // send rather than adrift between the gap and it. Its geometry is shared with send above.
    &--icon {
      margin-right: 5px;
      border-color: var(--border);
      font-family:  var(--mc-terminal-font, monospace);
      font-size:    13px;

      &:hover { border-color: var(--link); }
    }
  }

  &__pill-name {
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
  }

  &__pill-part { flex: 0 0 auto; }

  // The name and version are what it is for, and a docked panel can be 220px wide. The gap in the
  // bar gives way before this does.
  &__pill--model { max-width: 70%; }

  &__chev { flex: 0 0 auto; opacity: 0.8; }

  // The pair at the right of the bar. One variable, one radius, one border width.
  &__pill--icon,
  &__send {
    flex:            0 0 auto;
    display:         flex;
    align-items:     center;
    justify-content: center;
    width:           var(--mc-chat-btn, 30px);
    height:          var(--mc-chat-btn, 30px);
    min-height:      0;
    padding:         0;
    border-width:    1px;
    border-style:    solid;
    border-radius: var(--r-sm);
    line-height:     1;
  }

  /*
   * Rancher's stylesheet sizes every `button` on the page, and these are on its page.
   *
   * That is why the model rows and the effort pills came out two and three times their
   * intended height: the shell sets a min-height and a line-height for a form control, this
   * component's buttons are list rows and 11px chips, and nothing here was saying otherwise.
   * Setting the padding and the font size is not enough - the properties that were winning are
   * the ones this never mentioned. So they are named, once, for every button in the pane.
   */
  button {
    min-height:  0;
    margin:      0;
    line-height: 1.35;
    box-shadow:  none;
  }

  // ── The command menu ──
  // Anchored on a zero-height row right above the prompt box so opening the typeahead never
  // pushes the input box down or shifts the layout under the person's cursor.
  &__slash-anchor {
    position: relative;
    flex:     0 0 0;
    height:   0;
    z-index:  10;
  }

  &__slash {
    position:      absolute;
    left:          var(--mc-chat-gutter);
    right:         var(--mc-chat-gutter);
    bottom:        -1px;
    margin:        0;
    padding:       3px;
    list-style:    none;
    max-height:    min(40vh, 220px);
    overflow:      auto;
    border:        1px solid var(--border);
    border-bottom: 0;
    border-radius: var(--r-sm) var(--r-sm) 0 0;
    background:    var(--body-bg);
    box-shadow:    0 -4px 16px rgba(0, 0, 0, 0.25);

    li { list-style: none; }
  }

  &__slash-item {
    display:       flex;
    gap:           6px;
    align-items:   baseline;
    width:         100%;
    padding:       4px 8px;
    border:        0;
    border-radius: var(--r-sm);
    background:    transparent;
    color:         var(--body-text);
    font-size:     12px;
    font-family:   inherit;
    text-align:    left;
    cursor:        pointer;

    &:hover, &--on { background: color-mix(in srgb, var(--link) 14%, transparent); }
  }

  &__slash-name {
    flex:        0 0 auto;
    font-family: var(--mc-terminal-font, monospace);
    font-weight: 600;
  }

  &__slash-help {
    flex:          1 1 auto;
    min-width:     0;
    color:         var(--muted);
    font-size:     11px;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  &__slash-source {
    flex:           0 0 auto;
    color:          var(--muted);
    font-size:      10px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  // Square, at the row's own height: an arrow is a glyph, not a word, and giving it a word's
  // padding is what made it an oval.
  &__navbtn--caret {
    width:      var(--mc-chat-nav, 26px);
    padding:    0;
    font-size:  13px;
  }

  &__takeover {
    flex:          0 0 auto;
    margin:        0 18px 6px;
    padding:       8px 10px;
    border:        1px solid var(--warning);
    border-radius: var(--r-sm);
    background:    color-mix(in srgb, var(--warning) 10%, transparent);
    font-size:     12px;
  }

  &__takeover-head {
    display:     flex;
    flex-wrap:   wrap;
    gap:         6px;
    align-items: center;
  }

  &__takeover-head > span { flex: 1 1 auto; min-width: 0; }

  &__takeover-tail {
    margin:      6px 0 0;
    max-height:  84px;
    overflow:    auto;
    color:       var(--muted);
    font-family: var(--mc-terminal-font, monospace);
    font-size:   11px;
    white-space: pre-wrap;
  }


  // Whichever menu is open, the box below it loses its top corners so the two read as one.
  &__slash-anchor + &__box,
  &__slash + &__box,
  &__slash-hint + &__box {
    margin-top:              0;
    border-top-left-radius:  0;
    border-top-right-radius: 0;
  }

  // ── The pickers ──
  &__menu {
    flex:          0 0 auto;
    // Zero bottom margin and the box's own top margin removed below: the picker is opened
    // from the box and belongs to it, and 6px of daylight between them read as two panels.
    margin:        0 var(--mc-chat-gutter) -1px;
    padding:       3px;
    border:        1px solid var(--border);
    border-bottom: 0;
    border-radius: var(--r-sm) var(--r-sm) 0 0;
    background:    var(--body-bg);
    max-height:    46vh;
    overflow:      auto;
  }

  // The box loses its top corners while a menu is sitting on it.
  &__menu + &__box {
    margin-top:                 0;
    border-top-left-radius:     0;
    border-top-right-radius:    0;
  }

  &__menu-head {
    display:        flex;
    align-items:    baseline;
    gap:            6px;
    margin:         5px 0 1px;
    padding:        0 8px;
    color:          var(--muted);
    font-size:      10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  &__menu-note { text-transform: none; letter-spacing: 0; font-size: 10px; }

  // A full id is long and the menu is narrow on a phone: it wraps rather than being cut, since
  // the version at the end of it is the point.
  &__menu-status {
    margin:        0 0 3px;
    padding:       0 8px;
    color:         var(--muted);
    font-size:     11px;
    overflow-wrap: anywhere;
  }

  &__menu-item {
    display:       flex;
    align-items:   baseline;
    gap:           6px;
    width:         100%;
    padding:       4px 8px;
    border:        0;
    border-radius: var(--r-sm);
    background:    transparent;
    color:         var(--body-text);
    font-size:     12px;
    font-family:   inherit;
    text-align:    left;
    cursor:        pointer;

    &:hover { background: color-mix(in srgb, var(--link) 14%, transparent); }
    &--on { color: var(--link); }
  }

  &__menu-tick {
    flex:      0 0 12px;
    color:     var(--link);
    font-size: 11px;
  }

  &__menu-name { flex: 0 0 auto; }

  &__menu-help {
    flex:          1 1 auto;
    min-width:     0;
    color:         var(--muted);
    font-size:     11px;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  // Effort is a row of its own inside the model picker, because it is a property of the model
  // rather than a second thing to choose - which is how claude's own picker has it.
  &__efforts {
    display:   flex;
    flex-wrap: wrap;
    gap:       4px;
    padding:   2px 8px 6px;
  }

  &__effort {
    padding:       2px 9px;
    line-height:   1.5;
    border:        1px solid var(--border);
    border-radius: var(--r-pill);
    background:    transparent;
    color:         var(--muted);
    font-size:     11px;
    font-family:   inherit;
    cursor:        pointer;

    &:hover { border-color: var(--link); color: var(--body-text); }

    &--on {
      border-color: var(--link);
      background:   color-mix(in srgb, var(--link) 16%, transparent);
      color:        var(--body-text);
    }
  }

  &__send {
    // A transparent border rather than none, so the two are the same box: a filled button
    // beside an outlined one is a pixel narrower and shorter otherwise, and side by side that
    // is the difference you can see without being able to name it.
    border-color: transparent;
    background:   var(--link);
    color:        var(--dev-on-accent);
    font-size:    15px;
    cursor:       pointer;

    // Legible rather than ghostly: it is the control somebody is looking for.
    &:disabled {
      background: color-mix(in srgb, var(--link) 30%, transparent);
      color:      color-mix(in srgb, var(--link-text, #fff) 70%, transparent);
      cursor:     default;
    }
  }

  &__mcp {
    display:     flex;
    gap:         8px;
    align-items: baseline;
    padding:     5px 8px;
    font-size:   12px;
  }

  &__mcp-dot {
    flex:          0 0 auto;
    width:         7px;
    height:        7px;
    border-radius: 50%;
    align-self:    center;
    background:    var(--muted);

    &--ok  { background: var(--success); }
    &--bad { background: var(--error); }
  }

  &__mcp-name {
    flex:          1 1 auto;
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }


}

.mc-chat {
  &__pick {
    flex:          0 0 auto;
    display:       flex;
    align-items:   center;
    gap:           8px;
    padding:       6px 18px;
    border-bottom: 1px solid var(--border);
    font-size:     11px;
    color:         var(--muted);
  }

  &__pick-btn {
    min-height:    0;
    height:        24px;
    padding:       0 10px;
    font-size:     11px;
    border-radius: var(--r-md);
    border:        1px solid var(--border);
    background:    transparent;
    color:         var(--body-text);
    cursor:        pointer;

    &:hover, &--open { border-color: var(--link); color: var(--link); }
  }

  &__pick-current { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

  &__agents {
    flex:           0 0 auto;
    max-height:     40%;
    overflow:       auto;
    border-bottom:  1px solid var(--border);
    padding:        4px 10px;
    display:        flex;
    flex-direction: column;
    gap:            2px;
  }

  &__agent {
    display:       grid;
    grid-template-columns: 10px minmax(120px, 220px) 1fr auto;
    gap:           8px;
    align-items:   center;
    min-height:    0;
    padding:       4px 8px;
    border:        1px solid transparent;
    border-radius: var(--r-sm);
    background:    transparent;
    color:         var(--body-text);
    text-align:    left;
    font-size:     12px;
    cursor:        pointer;

    &:hover { background: color-mix(in srgb, var(--body-text) 5%, transparent); }
    &--on { border-color: var(--link); }
  }

  &__agent-dot {
    width:         8px;
    height:        8px;
    border-radius: 50%;
    background:    var(--muted);
    opacity:       0.5;
  }
  &__agent--working &__agent-dot { background: var(--primary); opacity: 1; animation: mc-chat-pulse 1.4s infinite ease-in-out; }

  &__agent-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  &__agent-last { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  &__agent-when { color: var(--muted); font-size: 11px; }

  /*
   * The row that floats over the bottom of the log.
   *
   * It spans the pane rather than hugging the right edge, so the caret keys sit on the left -
   * under the thumb that is about to reach into the message box below them - and the ones that
   * move the log stay on the right where they were. Bunched together on the right they read as
   * one group of four, which they are not: two act on the box and two act on the log.
   */
  /*
   * A row of its own, between the log and the prompt box.
   *
   * It used to float over the log at a fixed offset from the bottom, which meant it sat on
   * whatever line of the conversation happened to be there - a message with buttons through
   * it, and text under a control that could not be read or clicked. Being absolute also meant
   * that offset was a guess about the height of everything below it, and every change to the
   * composer made the guess wrong again.
   *
   * In the column it takes the room it needs and nothing is underneath it.
   */
  &__nav {
    flex:            0 0 auto;
    margin-left:     auto;
    display:         flex;
    justify-content: flex-end;
    align-items:     center;
    // Enough to read as two pairs rather than four buttons, and the same step the prompt box's
    // own controls use.
    gap:             5px;
    // No padding of its own: it is the right-hand half of __footer, which owns the inset and
    // the gap to the box. It had both, which is how it ended up on a different column from the
    // status line it was sitting above.
    padding:         0;
  }

  // Everything after the caret keys goes to the right; they stay at the left.
  &__navbtn--caret + :not(&__navbtn--caret) { margin-left: auto; }

  /*
   * The controls that float over the log.
   *
   * They were 24px pills with a 12px radius - fully round ends - which made the two arrows
   * into wide ovals beside two word-shaped ones, four different silhouettes in a row of four.
   * Now they are one height, one radius and one padding, the arrows are square at that height,
   * and the two groups are separated by the gap between them rather than by being different
   * shapes.
   *
   * 26px matches the prompt box's own buttons below, so a glance down the right-hand edge sees
   * one size rather than three.
   */
  &__navbtn {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    min-height:      0;
    height:          var(--mc-chat-nav, 26px);
    padding:         0 10px;
    font-size:       11px;
    line-height:     1;
    border-radius: var(--r-sm);
    border:          1px solid var(--border);
    background:      var(--body-bg);
    color:           var(--muted);
    cursor:          pointer;
    opacity:         0.85;

    &:hover { opacity: 1; color: var(--link); border-color: var(--link); }
    &--bottom { color: var(--link); opacity: 1; }
  }

  &__msg--summary {
    background:   color-mix(in srgb, var(--warning) 8%, transparent);
    border-color: color-mix(in srgb, var(--warning) 30%, transparent);
  }

  &__summary-line {
    color:         var(--muted);
    white-space:   nowrap;
    overflow:      hidden;
    text-overflow: ellipsis;
  }

  &__msg--found { box-shadow: 0 0 0 2px var(--link); }
}

/* ── Phones ──
   760px, the breakpoint the rest of this extension already uses (PodTerminal's font switch,
   and the Dev extension's whole mobile sheet).

   What is wrong at this width is not the layout, which is a column and stays one. It is that
   every horizontal measurement in here was chosen for a docked panel on a desktop: 18px of
   padding either side of the log plus 16px inside each message plus a 36px indent on your own
   messages spends 88px of a 390px screen on nothing, and the text that is left wraps every
   four or five words. So the gutters come in, the indent becomes a hint rather than a margin,
   and the vertical rhythm is kept - the room saved goes to the words. ── */
@media (max-width: 760px) {
  .mc-chat {
    &__log { padding: 30px var(--mc-chat-gutter) 6px; }

    &__msg {
      margin:        0 0 12px;
      padding:       9px 11px 9px 12px;
      border-radius: var(--r-sm);
    }

    /* Enough to tell the two apart at a glance, which is all the indent was ever doing; the
       colour and the "You" label do the rest. */
    &__msg--user { margin-left: 14px; }

    /* Three items on one line - who, when, and whether it is queued - do not fit beside a
       timestamp at this width, and __meta already wraps. This keeps the wrap tidy. */
    &__meta { gap: 6px; }

    /* The menus and the box share the page's gutter, which is 10px here rather than 18. */
    --mc-chat-gutter: 10px;

    &__slash-help { display: none; }
    &__slash-hint { padding: 4px 10px 0; }

    &__box { margin: 0 var(--mc-chat-gutter) 10px; }

    /* The controls stay on one row: two names, then the command menu and send. The model name
       is the one that can be long, so it is the one that gets the room and the ellipsis. */
    &__bar { padding: 2px 4px 4px; }
    &__pill { max-width: 34%; }
    &__pill--model { max-width: 46%; }

    /* Thumb-sized. 26px is right beside a 13px control on a desktop and too small to hit on
       glass, and these two are the controls somebody uses on every message. */
    // Thumb-sized, and all of them from the same two variables so they cannot drift apart.
    --mc-chat-btn: 36px;
    --mc-chat-nav: 32px;

    &__send { font-size: 17px; }
    &__pill--icon { font-size: 15px; }
    &__navbtn { padding: 0 12px; }

    &__textarea { min-height: calc(1.45em + 10px); padding: 8px 10px 2px; }

    &__footer { padding: 0 var(--mc-chat-gutter) 4px; }

    /* The subagent list: name, last words and time on one row is three columns in 370px. */
    &__agents { padding: 0 10px; }

    &__agent {
      flex-wrap: wrap;
      gap:       4px 8px;
    }

    &__agent-last {
      flex-basis: 100%;
      order:      3;
    }

    &__pick { padding: 6px 10px; }

    /* A wide tool result or a code block scrolls in its own box rather than widening the
       message, which on a phone widens the page. */
    &__pre,
    &__md pre {
      max-width: 100%;
      overflow-x: auto;
    }
  }
}

@keyframes mc-chat-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(0.6); opacity: 0.5; }
}

@keyframes mc-chat-bounce {
  0%, 80%, 100% { transform: translateY(0); opacity: 0.35; }
  40% { transform: translateY(-4px); opacity: 1; }
}

@keyframes mc-chat-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
</style>

<style lang="scss" src="./hljs-theme.scss"></style>

