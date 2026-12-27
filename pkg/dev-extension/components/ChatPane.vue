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
// so that a chat drawn somewhere else need not embed this whole component, which drags the
// drawer's layout along, or write the send path a second time, which drifts. There are four
// places in here that know what "claude has not recorded this message yet" means and two
// copies of them would disagree within a week. So: one conversation, two skins. See
// components/chat/InlineChat.vue for the other one.
//
// This component is also three slots now - `transcript`, `message` and `composer` - each
// defaulting to exactly the markup it drew before. A host that wants the same conversation in
// a different shape overrides one of them rather than forking the file.
import { computed, markRaw, ref, watch } from 'vue';
import { useConversation, customizeFor } from '../chat-conversation';
import { appLinkPressed, linkPaths, renderMarkdown, thumbInto } from '../chat';
import { hasWorkbenchFence, parseChatBlocks } from '../chat-blocks.mjs';
import { hasActiveChatHooks } from '../hooks/loader';
import { readLook } from '../look';
import { alike, heldBadge, queuedTitle, toolGroup, updateWords } from '../chat-state.mjs';
import { startHeldOf, releaseStart } from '../start-holds.mjs';
import { conversationLaunch } from '../conversations';
import { thoughtPreview } from '../chat-format.mjs';
import { useImageFont } from '../draft-images.mjs';
import { AGY_MODES } from '../agy-model.mjs';
import { readDraft } from '../page-memory.mjs';
import { takeConversationAsk, onConversationFocus, focusUnlessBusy } from '../chat-focus';
import { announce, scrollHeld } from '../design/attention';
import { askTop, followsGrowth } from '../chat-ask-pin.mjs';
import PodFileViewer from './PodFileViewer.vue';
import DevDialog from './DevDialog.vue';
import { UiModal as DevModal } from '../ui'; // ── workspace design ── the library's modal from its index, never by file
import MediaViewer from './media/MediaViewer.vue';
import ChatQuestion from './chat/ChatQuestion.vue';
import ChatAskRecord from './chat/ChatAskRecord.vue';
import ChatHookBlock from './chat/ChatHookBlock.vue';
import ChatHookModalHost from './chat/ChatHookModalHost.vue';
import SubagentStrip from './chat/SubagentStrip.vue';
import SubagentPanel from './chat/SubagentPanel.vue';
import SubagentLaunch from './chat/SubagentLaunch.vue';
import SubagentAnnouncer from './chat/SubagentAnnouncer.vue';
import CredentialWait from './chat/CredentialWait.vue';
import ToolTime from './chat/ToolTime.vue';
import TurnTime from './chat/TurnTime.vue';
import { credentialWaitsOf } from '../chat-transcript.mjs';
import { STRIP_STATE_RESERVE, showLabel, stripState, workingLabel } from '../subagent-show.mjs';
import {
  STATE_WORD, rowElapsed, costText, launchRow, LAUNCH_TOOLS, isLive,
} from '../subagents.mjs';
import ask from './ask';
import './hljs-theme.scss';
import {
  Box, Divider, Row, Spacer, Stack, StatusBar, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiCopyButton, UiDisclosure, UiDot, UiIcon, UiIconButton, UiImage, UiInput, UiLink, UiMenuItem, UiNavItem, UiRichText, UiSplitButton, UiText, UiTextarea, UiWorking,
} from '../ui';
import { CONNECTION_CHAT_WARNING } from '../connections.mjs';
import { SIGNIN_CHAT } from '../agent-signin.mjs';
import { restartQuestion } from '../chat-restart.mjs';
import { continueAfterInterrupted, interruptedLine } from '../chat-interrupted.mjs';
import { pressHold } from '../chat-press-hold.mjs';

/**
 * How many earlier pages (a quarter of a megabyte each) one press of the "mine" buttons reads looking
 * for a message of yours: six megabytes past the last one held, where a review's last prompt was under
 * two megabytes back (2026-11-18).
 */
const MINE_SEEK_PAGES = 24;

/** One turn of the transcript: what it is handed, as a component, so that what it reads draws it alone. */
const OneTurn = (_props, { slots }) => slots.default();

export default {
  name: 'ChatPane',

  components: {
    OneTurn, Box, Divider, Row, Spacer, Stack, StatusBar, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiCopyButton, UiDisclosure, UiDot, UiIcon, UiIconButton, UiImage, UiInput, UiLink, UiMenuItem, UiNavItem, UiRichText, UiSplitButton, UiText, UiTextarea, UiWorking, PodFileViewer, DevDialog, DevModal, MediaViewer, ChatQuestion, ChatAskRecord, ChatHookBlock, ChatHookModalHost, SubagentStrip, SubagentPanel, SubagentLaunch, SubagentAnnouncer, CredentialWait, ToolTime, TurnTime
  },

  mixins: [ask],

  /** Inside a discussion, when the person last saw its answer (CodeDiscussion): what is newer is under "New". */
  inject: { devTurnsNewSince: { default: null } },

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
    /** Which CLI holds this conversation: the pane resolves it, this is told; empty until known. */
    mode:      { type: String, default: '' },
    /** `acp` or `stream-json` when the host knows the conversation is structured, so the chat never starts on tmux. */
    adapter:   { type: String, default: '' },
    /** A viewer of someone else's conversation: told it rests, not that a message wakes it (ST-4v), and never warming it. */
    viewer:    { type: Boolean, default: false },
    command:   { type: Array, default: null },
    findPod:   { type: Function, default: null },
    namespace: { type: String, required: true },
    container: { type: String, required: true },
    imageDir:  { type: String, default: '/workspace/.images' },
    home:      { type: String, default: '/workspace/.home' },
    label:     { type: String, default: 'the agent' },
  },

  emits: ['state', 'view', 'adapter'],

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
      adapter:   props.adapter === 'acp' || props.adapter === 'stream-json' ? props.adapter : undefined,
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

    watch(conversation.adapterMode, (m) => {
      emit('adapter', m || 'tmux');
    }, { immediate: true });

    const hookModal = ref(null);
    let resolveHookModal = null;

    function openHookModal(opts) {
      if (resolveHookModal) {
        const prev = resolveHookModal;

        resolveHookModal = null;
        prev(undefined);
      }

      return new Promise((resolve) => {
        resolveHookModal = resolve;
        hookModal.value = opts
          ? {
            ...opts,
            component: opts.component ? markRaw(opts.component) : null,
          }
          : null;
      });
    }

    function closeHookModal(result) {
      const resolve = resolveHookModal;

      resolveHookModal = null;
      hookModal.value = null;
      resolve?.(result);
    }

    const hookConversation = conversation.hookContext(openHookModal);

    /** A stretch of a turn's words with its hook blocks cut out, or null when it has none: its last words, or a block's. */
    function turnSegments(m, block = null) {
      const text = block ? block.text : m?.said ?? m?.text;

      if (!m || (m.role !== 'assistant' && m.role !== 'user') || !hasActiveChatHooks() || !hasWorkbenchFence(text)) {
        return null;
      }

      return parseChatBlocks(text, (md) => linkPaths(renderMarkdown(md)), { turnKey: block ? `${ block.key }:said` : m.key });
    }

    // By key, so what asks this of a turn is drawn again when the answer changes and not each time any turn does.
    const latestKey = computed(() => conversation.turns.value.at(-1)?.key || '');
    const lastSaidKey = computed(() => conversation.turns.value.findLast((t) => t.role === 'assistant')?.key || '');

    function isLatestTurn(m) {
      return !!latestKey.value && latestKey.value === m?.key;
    }

    return {
      ...conversation,
      hookModal,
      closeHookModal,
      hookConversation,
      turnSegments,
      isLatestTurn,
      lastSaidKey,
      waitsRead: new WeakMap(),
      agyModes:        AGY_MODES,
      secretWarningText: CONNECTION_CHAT_WARNING,
      signinChat:      SIGNIN_CHAT,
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
      /** The conversation GitHub stopped for carries on once the token is replaced: told so, in its own words. */
      credentialReplaced(service) {
        if (service === 'github' && !conversation.draft.value.trim()) {
          conversation.draft.value = 'Your GitHub token has been replaced. Carry on where you stopped.';
          conversation.send();
        }
      },

      continueInterrupted() {
        continueAfterInterrupted(conversation);
      },

      async openManager(name) {
        // A structured chat offers no manager (its Customize rows are hidden): the terminal is never opened for one.
        if (conversation.structured.value) {
          return;
        }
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
      /** The pictures in the message being written, open large at the one pressed (onGhostClick). */
      draftView:      null,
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
      /** Where the "New" divider was as a press began, kept until it is over (holdNewLine); null when none is down. */
      newHeld:        null,
      /** What the "mine" buttons found (or did not), beside them, for a few seconds. */
      mineNote:       '',
      mineNoteTimer:  null,
      hydrating:      false,
      atBottom:       true,
      /** The open card has been on screen once: the status row's disc stops pulsing for it. */
      askSeen:        false,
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
      /** Whether the focus was last in the open card (noteCardFocus). */
      cardFocus:      false,
      /** The box's next focus puts the caret at the end of words handed in to finish (takeFocus). */
      caretToEnd:     false,
    };
  },

  computed: {
    /** The open card is drawn in the turn whose question or plan it is (the conversation's `asking`), not after the list. */
    cardInTurn() {
      return !!this.pane.dialog && this.rendered.some((m) => m.asking);
    },

    /** What makes the open card another one: answered, the next of several questions, or gone. */
    cardShape() {
      const d = this.pane.dialog;

      return d ? `${ d.requestId || d.id || '' }:${ d.kind || '' }:${ d.step?.at || '' }:${ d.prompt || '' }` : '';
    },

    /**
     * The first of the agent's turns the person has not read (conversation-unread.md): the first after the time the
     * host provides, which is their read mark or, without one, how far back unread goes for that conversation
     * (`seenSince` for a workspace's own, the lookback for a discussion). No time, no divider.
     */
    firstNewKey() {
      // Injected as a ref; Vue may hand it over unwrapped.
      const held = this.devTurnsNewSince;
      const since = held && typeof held === 'object' && 'value' in held ? held.value : held;

      if (since === null || since === undefined) {
        return '';
      }
      if (!since) {
        return '';
      }
      const turns = this.rendered || [];
      const time = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
      const seen = time(since);
      const first = turns.find((m) => m.role === 'assistant' && time(m.at) > seen);

      return first ? first.key : '';
    },

    /** Where the divider is drawn: where it was when a press began, until the press is over (chat-press-hold.mjs). */
    newKey() {
      return this.newHeld === null ? this.firstNewKey : this.newHeld;
    },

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
     * Claude is continuing your task"), an agy error or queue, the context left. A line above the composer, because it
     * is about what happens next, not about what was said. An update waiting for a restart is a line of its own.
     */
    /** What each message was refused for want of, by its key: what the agent said and what its tools answered. */
    credentialWaitsByKey(_, before) {
      const out = {};
      const latestByService = {};

      for (const m of this.rendered) {
        if (m.role !== 'assistant' && m.role !== 'note') {
          continue;
        }
        // Read once a turn: a turn that changes is another object (chat-conversation.ts, turns).
        const waits = this.waitsRead.get(m) || credentialWaitsOf(m.text, m.tools);

        this.waitsRead.set(m, waits);

        if (waits.length) {
          out[m.key] = waits;
          for (const w of waits) {
            latestByService[w.service] = m.key;
          }
        }
      }
      // Each credential wait is shown once, on the latest message that met it, and pops up its modal on that latest turn.
      for (const key of Object.keys(out)) {
        out[key] = out[key].filter((w) => latestByService[w.service] === key);
      }

      // The table it was while it says the same: every turn reads it, and is drawn again for a new one.
      return before && alike(before, out) ? before : out;
    },
    /** The key of the very last rendered turn, so only a live wait at the bottom of the transcript pops up automatically. */
    lastTurnKey() {
      const list = this.rendered || [];

      return list.length ? list[list.length - 1].key : '';
    },

    /** The status row's one word for the work beside the conversation: Working, or Done once nothing is going. */
    stripWord() {
      return stripState(this.subagents);
    },
    /** Whether the agent or any subagent/background task is currently working. */
    anyWorking() {
      // Nothing until a read has landed: a kept copy (chat-cache.mjs) may have been working when it was kept.
      // Not on a machine chat's message the machine has not taken (C8): that row says it waits, and nothing works yet.
      return !!(this.polledAt && ((this.working && !this.machineWaiting) || this.subagents.some((r) => r && isLive(r))));
    },
    /** Whether there are working subagents/tasks for the person to inspect. */
    hasWorkingSubagents() {
      return this.subagents.some((r) => r && isLive(r));
    },
    /** The unified working label: "Working for <duration>" across the agent and its subagents. */
    workingWords() {
      return workingLabel({ since: this.state?.since || this.turnAt || '', rows: this.subagents, now: this.clock || Date.now() });
    },
    /** The width the word's slot keeps, so Show is in one place whichever word it says. */
    stripReserve: () => STRIP_STATE_RESERVE,
    /** The session's cost with its thousands: "$1,871.64". */
    costWords() {
      return (Number(this.sessionCost) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    },
    /** Show's name, for what it opens and the counts the row leaves out: "Show the 6 tasks, 2 working, 3 done". */
    showName() {
      return showLabel(this.subagents, this.stripOpen);
    },
    /** Whether the status row's left has anything to say; without, the cost and the controls hold the row alone. */
    /** A card open for this person to answer: a viewer's row keeps to the work word, since it is not theirs to answer. */
    asksYou() {
      return !!this.pane.dialog && !this.viewer;
    },

    statusLeft() {
      return !!((this.view === 'main' && (this.anyWorking || this.asksYou || this.machineWaiting)) || (this.signedOut && this.isClaude) || this.pasting || this.reconnecting || this.connecting || this.restingShown || this.goneShown);
    },
    /** The socket's one word (ST-1 to ST-3): connecting at first, reconnecting after a drop, and still connecting past 10 s. */
    connectionWords() {
      if (this.reconnectFailed) {
        return 'Still connecting…';
      }

      return this.reconnecting ? 'Reconnecting…' : 'Connecting…';
    },
    /**
     * What a structured chat that is not running says (ST-6), or why it is not, when agents-api said: ST-7 (agy's alone),
     * or ST-9 for a warm that failed, whether agents-api left it at rest or gone.
     */
    goneWords() {
      if (this.state.closedReason === 'resume-failed' || this.warmFailed?.code === 'resume-failed') {
        return 'Antigravity could not reopen this conversation.';
      }
      if (this.warmFailed) {
        return `${ this.agentName } did not start. Sending a message tries again.`;
      }

      return `${ this.agentName } is not running. Sending a message starts it.`;
    },
    /** A fork whose pane start met the hold on restarts (start-holds.mjs): when it starts (UP-4), until it does. */
    startsLaterWords() {
      const held = startHeldOf(this.session);

      return held ? updateWords('start', held) : '';
    },
    /** Made by this tab a moment ago: there is nothing to read yet, so the chat does not say it is reading. */
    madeHere() {
      return !!conversationLaunch(this.session);
    },
    /**
     * Resting, said once a read has landed: before it the transcript may be this browser's kept copy, and the state unread.
     * Not while a restart from the update line runs, whose rest is the first half of it: that line says "Restarting".
     */
    restingShown() {
      // A structured chat rests with nothing said too (CC-1): its box is what wakes it.
      return !!(this.polledAt && this.cliKnown && this.state.phase === 'absent' && (this.messages.length || this.structured)) && this.restart.step !== 'restarting';
    },
    /** At rest, said otherwise than ST-4: why a warm did not start it (ST-9, or ST-7 for agy), or a viewer's line (ST-4v). */
    restingWords() {
      if (this.warmFailed) {
        return this.goneWords;
      }

      return this.viewer ? `${ this.agentName } is resting.` : '';
    },
    /** "Not running", but not before a poll and CLI have settled or between a restart's stop and its start. */
    goneShown() {
      return !!(this.polledAt && this.cliKnown && this.pane.gone) && this.restart.step !== 'restarting' && !this.reconnecting;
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

      // Claude Code's update is a line of its own with its Restart (updateNotice), not a sentence here.
      return s.context || '';
    },

    /** The menu is open while a name is still being typed and there is something to offer. */
    slashOpen() {
      return !!this.slashSpot && !this.slashDismissed && this.slashMatches.length > 0;
    },

    /** The Customize section of the command menu: this CLI's own pickers, by slash command. */
    customize() {
      return customizeFor(this.cli);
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

    /** Under the update line, what makes a turn's gap with the 6 the status row has above its own contents. */
    noticeBelow() {
      return this.msgGap === 4 ? 2 : 0;
    },
  },

  watch: {
    // Another conversation in this pane: if it was the one asked for, it takes the cursor too.
    paneId() {
      this.takeFocus();
    },

    // A held fork's pane started by itself: its hold is over, and a later rest is an ordinary one.
    'state.phase'(phase) {
      if (['idle', 'working', 'waiting', 'question', 'permission'].includes(phase)) {
        releaseStart(this.session);
      }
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
     * Answered from inside the card, the focus is not left on the page's body where the card's button was: it goes to
     * the next card's first answer, else to the message box (not on a touch screen, where that is a keyboard).
     */
    cardShape() {
      if (!this.cardFocus) {
        return;
      }
      this.$nextTick(() => {
        // The card's face when it names one (a review's Submit answers), else its first answer, else its box.
        const card = this.askEl();
        const next = card?.querySelector?.('[data-card-face]') || card?.querySelector?.('[data-testid="chat-dialog-option"], [data-field] input, [data-testid="chat-dialog-field"]');

        if (next) {
          next.focus({ preventScroll: true });
        } else if (!this.coarse) {
          this.boxEl()?.focus?.({ preventScroll: true });
        }
      });
    },

    /**
     * A question put up at the end of the history: brought into view when the log is at the bottom (showAsk), and
     * left where it is when the person has read back, where the status row says it waits. Redrawn (the next of
     * several, a picker's rows), it moves nothing.
     */
    'pane.dialog'(now, before) {
      if (!now || before) {
        return;
      }
      if (!this.viewer) {
        this.askSeen = false;
        announce(`${ this.agentName } is waiting for your answer.`, this.$el);
      }
      this.$nextTick(() => {
        if (this.atBottom) {
          this.showAsk();
        }
        this.watchAsk();
      });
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

    hasWorkingSubagents(now) {
      if (!now && this.stripOpen) {
        this.stripOpen = false;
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
      this.askSizes = {};
      this.logObserver = new ResizeObserver(() => {
        const card = this.askEl();
        // What the history drew is followed; what an open card drew inside itself is not (chat-ask-pin.mjs).
        const follow = followsGrowth(this.askSizes, logNode.firstElementChild?.offsetHeight || 0, card, card?.offsetHeight || 0);

        if (this.atBottom && follow) {
          this.scrollToEnd(true);
        }
      });
      this.logObserver.observe(logNode);
      // And what is in it: a bubble that grows (BTN-1's row on a message not sent) changes no size but its own, and
      // at the bottom it would grow under the jump row, out of sight (N=2, on a phone).
      for (const child of logNode.children) {
        this.logObserver.observe(child);
      }
    }
    // Escape in a subagent's transcript goes back to the main one, unless something open above it takes it.
    this.onEscape = (event) => {
      if (event.key === 'Escape' && this.view !== 'main' && !event.defaultPrevented && !this.panelOpen && this.$el?.contains?.(event.target)) {
        this.backToMain();
      }
    };
    this.$el?.addEventListener?.('keydown', this.onEscape);
    document.addEventListener('focusin', this.noteCardFocus, true);
    this.stopPressHold = pressHold(window, () => this.holdNewLine(), () => this.releaseNewLine());
  },

  updated() {
    this.hydrate();
  },

  beforeUnmount() {
    clearTimeout(this.mineNoteTimer);
    clearTimeout(this.restoreTimer);
    this.logObserver?.disconnect();
    this.askObserver?.disconnect();
    this.stopFocus?.();
    this.$el?.removeEventListener?.('keydown', this.onEscape);
    document.removeEventListener('focusin', this.noteCardFocus, true);
    this.stopPressHold?.();
  },

  methods: {
    /** A press began: the divider stays where it is, though the press marks the conversation read under it. */
    holdNewLine() {
      this.newHeld = this.firstNewKey;
    },

    /** The press is over, its click dispatched: the divider goes where the reading now puts it, or away. */
    releaseNewLine() {
      this.newHeld = null;
    },

    /** The line under a turn its CLI ended by itself, or null: InlineChat's ChatTurn says it by the same rule. */
    interruptedOf(m) {
      return interruptedLine(m, { latest: this.isLatestTurn(m), working: this.working, reconnecting: this.reconnecting });
    },

    /**
     * Whether the focus is in the open card, which an answer replaces or takes away (the `cardShape` watcher). A
     * focused button removed with its card moves nothing, so the last place it was is what counts.
     */
    noteCardFocus(event) {
      this.cardFocus = !!this.askEl()?.contains?.(event.target);
    },

    /**
     * The update line's one action (chat-restart.mjs). A restart now asks first only when it would drop something -
     * a message not yet in the conversation, background work still running, words typed in the terminal - and a
     * turn that started while the question was up makes it a restart for when that turn is done (restartNow).
     */
    async pressRestart(action) {
      if (action === 'cancel') {
        this.cancelRestart();

        return;
      }
      if (action === 'whenDone') {
        this.restartWhenDone();

        return;
      }
      const question = restartQuestion(this.restartWouldDrop);

      if (question && !(await this.askQuestion(question))) {
        return;
      }
      await this.restartNow();
    },

    /* ── Background work: the chip, its panel, a subagent's own transcript ───────────────────── */

    /**
     * The status line's list at most 200 pixels, and less when the chat has not the room: what is left
     * of it after the composer, the row above it, the line itself and the few lines of history kept
     * (120 pixels). A 200-pixel list in a 420-pixel drawer pushed the composer off the bottom.
     */
    sizeStripList() {
      const root = this.$el;
      const log = this.logEl();
      const strip = this.$refs.stripBox?.$el || this.$refs.stripBox;

      if (!root || !log || !strip) {
        return;
      }
      const fixed = [...root.children].filter((c) => c !== log && c !== strip).reduce((n, c) => n + c.getBoundingClientRect().height, 0);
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
      return this.$el?.querySelector?.('[data-testid="chat-status-work"] [data-ui-working-press]') || null;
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

    /** A turn's blocks (chat-conversation.ts, inOrder); a turn made without them is its rows. */
    blocksOf(m) {
      return m.blocks || (m.toolRows?.length ? [{ key: m.key, text: '', rows: m.toolRows }] : []);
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

    /**
     * The cursor into the box, when this conversation was asked to have it. Not on a touch screen, where it is a
     * keyboard, unless the box holds words for the person to finish (Create workspace's "Create a workspace to fix "):
     * then they type next, after those words. A phone browser may refuse a focus that comes this long after the press,
     * so the caret goes to the end on the box's next focus, which is then their first tap.
     */
    takeFocus() {
      const saved = readDraft(this.paneId);

      if (saved && !this.draft) {
        this.draft = saved;
        this.$nextTick(() => this.autoGrow());
      }
      const asked = takeConversationAsk(this.paneId);

      if (asked?.typing) {
        this.caretToEnd = true;
      }
      if (asked && (!this.coarse || asked.typing)) {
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

    /** To the newest; `user` for the person's own press (⇩ bottom), which a landing that holds the log gives way to. */
    scrollToEnd(force = false, user = false) {
      const el = this.logEl();

      // A link landed somewhere in this transcript (design/attention.ts): it stays put while that holds.
      if (!user && scrollHeld(el)) {
        return;
      }

      if (el && (force || this.atBottom)) {
        el.scrollTop = el.scrollHeight;
        this.atBottom = true;
      }
    },

    /** The open card, at the end of the log, or null. */
    askEl() {
      return this.logEl()?.querySelector?.('[data-testid="chat-dialog-box"]') || null;
    },

    /**
     * The open card brought into view (chat-ask-pin.mjs `askTop`): whole at the end when it fits, else from its top
     * with its answer row held at the bottom. `user` for the person's own press, which a landing gives way to.
     */
    showAsk(user = false) {
      const log = this.logEl();
      const top = askTop(log, this.askEl());

      if (top === null) {
        this.scrollToEnd(true, user);

        return;
      }
      if (!user && scrollHeld(log)) {
        return;
      }
      // Off the bottom first, so the scroll this makes is not followed back down (onScroll).
      this.atBottom = false;
      log.scrollTop = top;
    },

    /** Until the open card has been in the log's view once, which is what stops the status row's disc pulsing. */
    watchAsk() {
      const log = this.logEl();
      const card = this.askEl();

      if (this.askSeen || !card || card === this.askWatched || typeof IntersectionObserver === 'undefined') {
        return;
      }
      this.askObserver?.disconnect();
      this.askWatched = card;
      this.askObserver = new IntersectionObserver((seen) => {
        if (seen.some((e) => e.isIntersecting)) {
          this.askSeen = true;
          this.askObserver?.disconnect();
        }
      }, { root: log });
      this.askObserver.observe(card);
    },

    /** The status row's word, pressed: the card in view, and the keyboard on its first answer. */
    toQuestion() {
      this.showAsk(true);
      this.askEl()?.querySelector?.('button, [role="radio"], input, textarea')?.focus?.({ preventScroll: true });
    },

    /** A click or tap into the box: the owner's starts a resting chat's agent (CC-4); a viewer's never does. */
    onBoxPress() {
      if (!this.viewer) {
        this.composerPress();
      }
    },

    onBoxFocus() {
      this.focused = true;
      if (this.caretToEnd) {
        this.caretToEnd = false;
        // After the frame, so a tap's own caret (set once its focus is heard) is the one moved.
        requestAnimationFrame(() => {
          const box = this.boxEl();
          const end = box?.value?.length ?? 0;

          box?.setSelectionRange?.(end, end);
          this.syncCaret();
        });
      }
      // Only kept: the box takes the cursor itself when the chat opens on the desktop, which warms nothing (CC-4).
      this.composerFocus(true);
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

    /**
     * Only the reader's own scroll up leaves the bottom. One the layout made while the log was there (a bubble or a row
     * under the log that grew) is followed down again, so what grew stays in sight and no jump is offered for it.
     */
    onScroll() {
      const el = this.logEl();

      if (!el) {
        this.atBottom = false;

        return;
      }
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      const up = el.scrollTop < (this.lastLogTop || 0);

      this.lastLogTop = el.scrollTop;
      if (!near && this.atBottom && !up) {
        this.scrollToEnd(true);

        return;
      }
      this.atBottom = near;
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

    /** A structured message's badge: the same words, tone and hover as the automations log's (ChatTurn). */
    heldBadgeOf(m) {
      return heldBadge(m, this.agentName, { waking: !!m.waking });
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

    thoughtPreview,

    isThinkingLive(m) {
      if (!m || !m.thinking || m.text || !this.working) {
        return false;
      }
      if (this.lastSaidKey !== m.key) {
        return false;
      }

      return !toolGroup(m.toolRows).running;
    },

    toolGroup,
    queuedTitle,

    toggleGroup(key) {
      this.openGroups = { ...this.openGroups, [key]: !this.groupOpen(key) };
    },

    groupOpen(key) {
      return key in this.openGroups ? this.openGroups[key] : !!this.look.commands;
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

    /** A click on a picture in the message: the pictures, large. A click on a marked name: what does that skill do? */
    async onGhostClick(event) {
      const shot = event?.target?.closest?.('.mc-chat__draft-img img');

      if (shot) {
        event.preventDefault();
        event.stopPropagation();
        const all = [...(shot.closest('.ui-rich--ghost') || event.currentTarget).querySelectorAll('.mc-chat__draft-img img')];

        this.draftView = {
          items: all.map((img, n) => ({
            kind: 'image', src: img.getAttribute('src') || '', label: `Screenshot ${ n + 1 }`, caption: '', at: '',
          })),
          start: Math.max(0, all.indexOf(shot)),
        };

        return;
      }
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
          thumbInto(el, path, kind, kind === 'video' ? '' : await this.thumbFor(path));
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

    /** A click on a path or a thumbnail: the viewer, or a word about a file that is not there. A page link: that page. */
    async onLogClick(event) {
      const hit = event.target.closest('[data-path]');

      if (appLinkPressed(event, this.$router) || !hit) {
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
    :data-cached="fromCache ? 'yes' : 'no'"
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
      <!--
        v-memo: drawn again only for what the transcript itself reads, which its slot follows on its own. Without it each
        letter typed and each poll drew every turn again, since Vue compares nothing inside a slot's default content:
        89 ms a letter on a desktop in a chat of 200 turns, 6 to 18 with it (2026-12-27).
      -->
      <Box
        ref="log"
        scroll="y"
        fill
        gutter="transcript"
        inset-top
        v-memo="[]"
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
          <!-- Only while nothing is drawn: a held, queued or sending message is in `rendered`, not in `messages`. -->
          <UiText
            v-if="!rendered.length && !error"
            as="p"
            size="sm"
            tone="muted"
          >
            <!-- A structured chat has a first state, not a pane to wake or a transcript file to wait for. -->
            <template v-if="!attached && !polledAt && !(structured && madeHere)">
              Reading this conversation…
            </template>
            <template v-else-if="!attached && !structured">
              Nothing is running in this conversation yet. Say something to start it.
            </template>
            <template v-else-if="!file && !structured">
              Waiting for the conversation to begin.
            </template>
            <template v-else>
              Nothing has been said yet.
            </template>
          </UiText>
          <!--
            Each turn in a component of its own, handed nothing but the turn: `turns` keeps the ones that did not change, and
            what else a turn reads it follows by itself. A step of a working agent draws its own turn, not two hundred.
          -->
          <OneTurn
            v-for="m in rendered"
            :key="m.key"
            v-memo="[m]"
          >
            <!-- What the person has not seen of a discussion starts here: a 1px accent rule and "New". -->
            <Row
              v-if="m.key === newKey"
              gap="3"
              align="center"
              data-testid="chat-new-divider"
            >
              <UiText
                size="sm"
                weight="semibold"
                tone="accent"
              >
                New
              </UiText>
              <Box fill>
                <Divider tone="accent" />
              </Box>
            </Row>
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
              <!-- Its words where a turn's are: inside a clear 1px edge and 10 of padding. -->
              <Box
                v-if="m.role === 'note' && m.tone === 'quiet'"
                pad="1"
                pad-inline="4"
                bordered="clear"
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
                :bordered="(m.role === 'user' ? !!look.bubbles : (m.role === 'assistant' || m.role === 'summary' || m.tone === 'error' || m.tone === 'warning')) || 'clear'"
                :border-style="m.queued ? 'dashed' : 'solid'"
                :indent="m.role === 'user' && look.bubbles ? 'start' : 'none'"
                radius="card"
                compact
                :data-turn-role="m.role"
                :data-turn-key="m.key"
                :data-turn-new="m.key === firstNewKey ? 'first' : null"
                data-copy-scope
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
                    <!-- One state, one tone: where the badge says it, the time is muted beside it. -->
                    <UiText
                      v-if="look.times || m.failed || m.queued || m.inQueue"
                      size="xs"
                      :tone="m.failed ? 'error' : m.queued && !(m.structured && heldBadgeOf(m)) ? 'attention' : 'muted'"
                    >
                      <TurnTime :at="m.at" />
                    </UiText>
                    <!-- A structured message's state is its socket's: held, on its way, or refused (heldBadge, both skins). -->
                    <UiBadge
                      v-if="m.structured && heldBadgeOf(m)"
                      size="xs"
                      :tone="heldBadgeOf(m).tone"
                      :title="heldBadgeOf(m).title"
                      data-testid="chat-turn-held"
                    >
                      {{ heldBadgeOf(m).word }}
                    </UiBadge>
                    <Row
                      v-else-if="m.failed"
                      gap="1"
                      align="center"
                      :title="`Nothing ${ agentName } writes down mentions this message - not the transcript, not its input queue, not the submit hook. Usually it never reached the agent.`"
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
                      v-else-if="m.unconfirmed"
                      size="xs"
                      tone="waiting"
                      :title="`Nothing read so far shows ${ agentName } has this, and the conversation has not been read through since it was sent. It is being checked; it is not called missing until a complete read says so.`"
                      data-testid="chat-turn-unconfirmed"
                    >
                      not confirmed yet
                    </UiBadge>
                    <UiBadge
                      v-else-if="m.inQueue"
                      size="xs"
                      tone="waiting"
                      :title="queuedTitle(agentName)"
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
                    <!--
                      The whole message as it was written (markdown, not the drawn HTML), at the row's end: on a
                      desktop while the turn is hovered or focused, on a phone always. Refused, it selects the body.
                    -->
                    <template v-if="(m.role === 'assistant' || m.role === 'user') && m.text && m.text.trim()">
                      <Spacer />
                      <UiCopyButton
                        :text="m.text"
                        label="Copy message"
                        selects="[data-copy-body]"
                        reveal
                        data-testid="chat-copy-message"
                      />
                    </template>
                  </Row>
                  <!-- One line at the turn's width, as the rest of the conversation's text is: it truncates there. -->
                  <Box
                    v-if="m.role === 'summary' && !openSummaries[m.key]"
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
                    indented
                    :tone="isThinkingLive(m) ? 'accent' : 'default'"
                    @toggle="toggleThought(m.key)"
                  >
                    <template #summary>
                      <template v-if="isThinkingLive(m)">
                        <UiWorking size="sm" />
                        <UiText
                          size="xs"
                          tone="accent"
                          nowrap
                        >
                          Thinking…
                        </UiText>
                        <UiText
                          v-if="thoughtPreview(m.thinking, { live: true })"
                          size="xs"
                          tone="muted"
                          truncate
                        >
                          {{ thoughtPreview(m.thinking, { live: true }) }}
                        </UiText>
                      </template>
                      <template v-else>
                        <UiText
                          size="xs"
                          tone="muted"
                          nowrap
                        >
                          Thought
                        </UiText>
                        <UiText
                          v-if="!thoughtOpen(m.key) && thoughtPreview(m.thinking, { live: false })"
                          size="xs"
                          tone="muted"
                          truncate
                        >
                          · {{ thoughtPreview(m.thinking, { live: false }) }}
                        </UiText>
                      </template>
                    </template>
                    <UiCode
                      block
                      wrap
                      max-height="240px"
                    >
                      {{ m.thinking }}
                    </UiCode>
                  </UiDisclosure>
                  <!-- What it said and did, in the order it did: each line of its words over the steps it took next. -->
                  <Stack
                    v-for="b in blocksOf(m)"
                    :key="`block-${ b.key }`"
                    gap="1"
                    data-chat-block
                  >
                    <template
                      v-for="seg in (b.text ? turnSegments(m, b) || [{ kind: 'markdown', key: `${ b.key }:said`, html: b.html }] : [])"
                      :key="seg.key"
                    >
                      <UiRichText
                        v-if="seg.kind === 'markdown' && seg.html"
                        :html="seg.html"
                        :size="richSize"
                        copyable
                        transcript
                      />
                      <ChatHookBlock
                        v-else-if="seg.kind === 'hook'"
                        :segment="seg"
                        :turn="{ key: m.key, at: m.at, latest: isLatestTurn(m) }"
                        :conversation="hookConversation"
                        :rich-size="richSize"
                        transcript
                      />
                    </template>
                    <Stack
                      v-for="g in (b.rows.length ? [toolGroup(b.rows)] : [])"
                      :key="`cmds-${ b.key }`"
                      gap="1"
                    >
                      <UiDisclosure
                        v-if="g.grouped"
                        :open="groupOpen(b.key)"
                        indented
                        @toggle="toggleGroup(b.key)"
                      >
                        <template #summary>
                          <template v-if="g.running && !groupOpen(b.key)">
                            <UiWorking size="sm" data-testid="chat-group-running" />
                            <UiText
                              size="xs"
                              tone="muted"
                              nowrap
                            >
                              {{ g.label }}
                            </UiText>
                            <UiText
                              size="xs"
                              weight="semibold"
                              mono
                              nowrap
                            >
                              {{ g.running.label || g.running.name }}
                            </UiText>
                            <UiRichText
                              inline
                              :html="g.running.summaryHtml"
                            />
                            <UiText
                              v-if="g.failed"
                              size="xs"
                              tone="error"
                              nowrap
                            >
                              · {{ g.failed }} failed
                            </UiText>
                          </template>
                          <template v-else>
                            <UiText
                              size="xs"
                              tone="muted"
                              nowrap
                            >
                              {{ g.label }}
                            </UiText>
                            <UiText
                              v-if="!groupOpen(b.key) && g.breakdown"
                              size="xs"
                              tone="muted"
                              truncate
                            >
                              · {{ g.breakdown }}
                            </UiText>
                            <UiText
                              v-if="g.failed"
                              size="xs"
                              tone="error"
                              nowrap
                            >
                              · {{ g.failed }} failed
                            </UiText>
                            <UiText
                              v-if="g.ended"
                              size="xs"
                              tone="idle"
                              nowrap
                              data-testid="chat-group-ended"
                            >
                              · {{ g.ended }}
                            </UiText>
                          </template>
                          <ToolTime v-if="!groupOpen(b.key)" :at="g.latest" last />
                        </template>
                        <Stack gap="1">
                          <template
                            v-for="t in b.rows"
                            :key="t.id"
                          >
                            <UiDisclosure
                              :open="toolOpen(t.id)"
                              :tone="t.resultIsError ? 'error' : t.result === undefined && !t.ended ? 'accent' : 'default'"
                              @toggle="toggleTool(t.id)"
                            >
                              <template #summary>
                                <UiWorking
                                  v-if="t.result === undefined && !t.ended"
                                  size="sm"
                                  data-testid="chat-tool-running"
                                />
                                <UiText
                                  size="xs"
                                  weight="semibold"
                                  mono
                                  nowrap
                                  :tone="t.resultIsError ? 'error' : 'default'"
                                >
                                  {{ t.label || t.name }}
                                </UiText>
                                <UiRichText
                                  inline
                                  :html="t.summaryHtml"
                                />
                                <template v-if="t.decided && t.decided.word">
                                  <UiIcon
                                    v-if="t.decided.check"
                                    name="icon-checkmark"
                                    size="xs"
                                    :tone="t.decided.tone"
                                  />
                                  <UiText
                                    size="xs"
                                    :tone="t.decided.tone"
                                    nowrap
                                    data-testid="chat-tool-decided"
                                  >
                                    {{ t.decided.word }}
                                  </UiText>
                                </template>
                                <!-- Its turn ended without its result, which nothing will bring now: how it ended, as the mark (callEnded). -->
                                <UiText
                                  v-if="t.ended"
                                  size="xs"
                                  tone="idle"
                                  nowrap
                                  data-testid="chat-tool-ended"
                                >
                                  {{ t.ended.word }}
                                </UiText>
                                <ToolTime :at="t.at" />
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
                                  v-if="t.result !== undefined || t.ended"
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
                                  :copy="t.result"
                                  copy-label="Copy output"
                                >
                                  {{ t.result.slice(0, 6000) }}{{ t.result.length > 6000 ? '\n…' : '' }}
                                </UiCode>
                                <UiText
                                  v-else-if="t.ended"
                                  size="xs"
                                  tone="muted"
                                  data-testid="chat-tool-nothing"
                                >
                                  Nothing came back.
                                </UiText>
                              </Stack>
                            </UiDisclosure>
                            <UiText
                              v-if="t.decided && t.decided.label"
                              size="xs"
                              tone="muted"
                            >
                              {{ t.decided.label }}
                            </UiText>
                            <UiText
                              v-for="line in (t.decided ? t.decided.lines : [])"
                              :key="line"
                              size="sm"
                              :tone="/^You said:/.test(line) ? 'default' : 'muted'"
                            >
                              {{ line }}
                            </UiText>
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
                        v-if="g.grouped && !groupOpen(b.key) && g.images.length"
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
                          v-for="t in b.rows"
                          :key="t.id"
                        >
                          <UiDisclosure
                            :open="toolOpen(t.id)"
                            :tone="t.resultIsError ? 'error' : t.result === undefined && !t.ended ? 'accent' : 'default'"
                            @toggle="toggleTool(t.id)"
                          >
                            <template #summary>
                              <UiWorking
                                v-if="t.result === undefined && !t.ended"
                                size="sm"
                                data-testid="chat-tool-running"
                              />
                              <UiText
                                size="xs"
                                weight="semibold"
                                mono
                                nowrap
                                :tone="t.resultIsError ? 'error' : 'default'"
                              >
                                {{ t.label || t.name }}
                              </UiText>
                              <UiRichText
                                inline
                                :html="t.summaryHtml"
                              />
                              <template v-if="t.decided && t.decided.word">
                                <UiIcon
                                  v-if="t.decided.check"
                                  name="icon-checkmark"
                                  size="xs"
                                  :tone="t.decided.tone"
                                />
                                <UiText
                                  size="xs"
                                  :tone="t.decided.tone"
                                  nowrap
                                  data-testid="chat-tool-decided"
                                >
                                  {{ t.decided.word }}
                                </UiText>
                              </template>
                              <!-- Its turn ended without its result, which nothing will bring now: how it ended, as the mark (callEnded). -->
                              <UiText
                                v-if="t.ended"
                                size="xs"
                                tone="idle"
                                nowrap
                                data-testid="chat-tool-ended"
                              >
                                {{ t.ended.word }}
                              </UiText>
                              <ToolTime :at="t.at" />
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
                                v-if="t.result !== undefined || t.ended"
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
                                :copy="t.result"
                                copy-label="Copy output"
                              >
                                {{ t.result.slice(0, 6000) }}{{ t.result.length > 6000 ? '\n…' : '' }}
                              </UiCode>
                              <UiText
                                v-else-if="t.ended"
                                size="xs"
                                tone="muted"
                                data-testid="chat-tool-nothing"
                              >
                                Nothing came back.
                              </UiText>
                            </Stack>
                          </UiDisclosure>
                          <UiText
                            v-if="t.decided && t.decided.label"
                            size="xs"
                            tone="muted"
                          >
                            {{ t.decided.label }}
                          </UiText>
                          <UiText
                            v-for="line in (t.decided ? t.decided.lines : [])"
                            :key="line"
                            size="sm"
                            :tone="/^You said:/.test(line) ? 'default' : 'muted'"
                          >
                            {{ line }}
                          </UiText>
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
                    <ChatAskRecord
                      v-for="record in b.records || []"
                      :key="record.key"
                      :record="record"
                    />
                  </Stack>
                  <!-- What an answered question or plan left, in place of its row; a subagent's permission, where it was answered. -->
                  <ChatAskRecord
                    v-for="record in m.records || []"
                    :key="record.key"
                    :record="record"
                  />
                  <!-- This turn's question or plan, open: where its record goes once it is answered (cardInTurn). -->
                  <Box
                    v-if="m.asking && pane.dialog"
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
                  <!-- The subagents this message started, each said where it was started and kept live (SubagentLaunch). -->
                  <SubagentLaunch
                    v-for="l in launchesIn(m)"
                    :key="`launch-${ l.call.id }`"
                    :row="l.row"
                    :data-launch="l.call.id"
                    viewable
                    @view="viewSubagent"
                  />
                  <Stack
                    v-if="(m.role === 'assistant' || m.role === 'user') && turnSegments(m)"
                    gap="2"
                    data-copy-body=""
                  >
                    <template
                      v-for="seg in turnSegments(m)"
                      :key="seg.key"
                    >
                      <UiRichText
                        v-if="seg.kind === 'markdown' && seg.html"
                        :html="seg.html"
                        :size="richSize"
                        copyable
                        transcript
                      />
                      <ChatHookBlock
                        v-else-if="seg.kind === 'hook'"
                        :segment="seg"
                        :turn="{ key: m.key, at: m.at, latest: isLatestTurn(m) }"
                        :conversation="hookConversation"
                        :rich-size="richSize"
                        transcript
                      />
                    </template>
                  </Stack>
                  <UiRichText
                    v-else-if="(m.role === 'assistant' || m.role === 'note' || (m.role === 'summary' && openSummaries[m.key])) && m.html"
                    :html="m.html"
                    :size="richSize"
                    :mono="m.role === 'note'"
                    :copyable="m.role !== 'note'"
                    transcript
                    data-copy-body
                  />
                  <!-- A turn its CLI ended by itself, after what it said (chat-interrupted.mjs). -->
                  <Row
                    v-if="interruptedOf(m)"
                    gap="2"
                    align="center"
                    data-testid="chat-turn-interrupted"
                  >
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ interruptedOf(m).words }}
                    </UiText>
                    <UiButton
                      v-if="interruptedOf(m).canContinue"
                      variant="link"
                      size="small"
                      data-testid="chat-continue-interrupted"
                      @click="continueInterrupted"
                    >
                      Continue
                    </UiButton>
                  </Row>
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
                    v-else-if="m.role === 'user' && !turnSegments(m)"
                    :html="m.html"
                    :size="richSize"
                    transcript
                    data-copy-body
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
                  <!-- Why it was not sent, in agents-api's words, when its ack gave any (adapterErrorOf). -->
                  <UiText
                    v-if="m.structured && m.failed && m.refused"
                    size="sm"
                    tone="error"
                    data-testid="chat-turn-refused"
                  >
                    {{ m.refused }}
                  </UiText>
                  <!-- Not sent (BD-4): the one way on is Send again, with Remove behind its caret. -->
                  <Row
                    v-if="m.structured && m.failed"
                    justify="end"
                  >
                    <UiSplitButton
                      variant="secondary"
                      small
                      :options="[{ id: 'again', label: 'Send again' }]"
                      value="again"
                      :menu="[{ id: 'remove', label: 'Remove' }]"
                      label="Send again"
                      testid="chat-turn-resend"
                      @pick="(id) => (id === 'remove' ? discard(m) : resend(m))"
                    >
                      Send again
                    </UiSplitButton>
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
              :latest="m.key === lastTurnKey"
              @connected="credentialReplaced"
            />
          </OneTurn>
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
          <!--
            What the pane is asking, as the last of the history so it scrolls with it: one renderer for every dialog,
            an inline chat's and this drawer's (components/chat/ChatQuestion.vue). What a choice presses is the
            conversation's business. A question or plan whose call is in the newest turn is drawn in that turn instead.
          -->
          <Box
            v-if="pane.dialog && !cardInTurn"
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
    <MediaViewer
      v-if="draftView"
      :items="draftView.items"
      :start="draftView.start"
      @close="draftView = null"
    />

    <Box
      v-if="statusLine"
      gutter="transcript"
      pad="1"
      compact
    >
      <!-- At the inset, as every block is, with its words where a turn's are. -->
      <Box
        pad="2"
        pad-inline="4"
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
      Claude Code's update (chat-restart.mjs): a notice in the soft status palette with its one action, where it was a
      quiet sentence that read like a message (the person, 2026-12-05). At the transcript's inset and a turn's gap from
      what is above and below it, with even room inside. The words and the action share a line when they fit; when
      not, the words wrap beside the icon and the action keeps to the right under them (the person, on a phone).
    -->
    <Box
      v-if="updateNotice"
      gutter="transcript"
      :pad="msgGap"
      flush-bottom
      compact
    >
      <Box
        :pad="noticeBelow"
        pad-inline="0"
        flush-top
      >
        <Box
          pad="4"
          bordered
          radius="ctl"
          :edge-tone="updateNotice.tone"
          role="status"
          data-testid="chat-update-line"
        >
          <Row
            gap="4"
            row-gap="4"
            align="center"
            wrap
          >
            <Row
              gap="2"
              align="center"
            >
              <UiIcon
                :name="updateNotice.icon"
                :spin="updateNotice.spin"
                :tone="updateNotice.tone"
                size="md"
              />
              <UiText size="sm">
                {{ updateNotice.text }}
              </UiText>
            </Row>
            <Row
              v-if="updateNotice.action"
              fill
              justify="end"
            >
              <UiButton
                :variant="updateNotice.action === 'cancel' ? 'tertiary' : 'secondary'"
                size="small"
                reach
                :data-testid="`chat-update-${ updateNotice.action }`"
                @click="pressRestart(updateNotice.action)"
              >
                {{ updateNotice.label }}
              </UiButton>
            </Row>
          </Row>
        </Box>
      </Box>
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
      The status row (workspace-roomier.md §4): on the left what the conversation is doing - one word for
      the work beside it (Working, or Done once nothing is going) with Show right after it, then signed out,
      waking, resting or not running, each its own role="status" - and on the right the controls. 24 of
      content, 6 above and below. Show is outside the status: a press is not news to read out. The word's
      slot keeps the width of "Working" and the counts are in Show's name and its list (the person,
      2026-11-28), so the row is one length in every state and nothing in it moves while the person
      scrolls on a phone. Until a read has landed, what is drawn may be this browser's kept copy
      (chat-cache.mjs), so the row says nothing about whether the conversation is running.
    -->
    <Box
      gutter="transcript"
      pad="3"
      compact
    >
      <!--
        One line at every width: the left takes what the controls leave, and its words truncate before Show
        moves. A sentence - what a press did not do, reads that keep failing, what the "mine" buttons found - is
        a note on a row of its own under the controls (StatusBar), read whole: beside them on a phone it was a
        column of one or two words a line (2026-12-03).
      -->
      <StatusBar>
        <Box
          v-if="statusLeft"
          fill
        >
          <Row
            gap="3"
            align="center"
            data-testid="chat-status-row"
          >
            <!-- What waits for the person, in the work word's place: a press goes to it. -->
            <Row
              v-if="view === 'main' && asksYou"
              gap="2"
              align="center"
              data-testid="chat-status-asking"
            >
              <UiDot
                tone="asking"
                :pulse="!askSeen"
              />
              <UiButton
                variant="link"
                size="xs"
                data-testid="chat-status-ask"
                @click="toQuestion"
              >
                <UiText
                  size="sm"
                  tone="asking"
                >
                  Waiting for your answer
                </UiText>
              </UiButton>
            </Row>
            <!--
              Moving while it works (working-motion-design.md): its words are a timer, read when asked rather than
              every second, and a screen reader is told once that the work began.
            -->
            <UiWorking
              v-else-if="view === 'main' && anyWorking"
              :label="workingWords"
              :pressable="hasWorkingSubagents"
              :announce="`${ agentName } is working.`"
              :aria-label="showName"
              :aria-expanded="String(stripOpen)"
              :aria-controls="stripListId"
              data-testid="chat-status-work"
              @press="toggleStrip"
            />
            <UiButton
              v-if="view === 'main' && working && !machineWaiting"
              variant="link"
              size="xs"
              :busy="stopping"
              data-testid="chat-stop"
              @click="stop"
            >
              {{ stopping ? 'Stopping…' : 'Stop' }}
            </UiButton>
            <!--
              A machine chat's message the machine has not taken (C8): agents-api says working from the send, but
              nothing works on it until the machine answers. The disc and the word in the waiting token, as Connecting.
              No Stop: an interrupt sent now would wait behind the message on the machine and end the turn it starts.
            -->
            <Row
              v-if="view === 'main' && machineWaiting"
              gap="2"
              align="center"
              role="status"
              data-testid="chat-machine-waiting"
            >
              <UiDot
                tone="waiting"
                size="sm"
              />
              <UiText
                size="sm"
                tone="waiting"
                truncate
                :title="`${ agentName } gets your message once the machine answers.`"
              >
                Waiting for the machine
              </UiText>
            </Row>
            <!-- What is left of the line: its words truncate here, with the whole of them in their title. -->
            <Box
              v-if="(signedOut && isClaude) || pasting || reconnecting || connecting || restingShown || goneShown"
              fill
            >
              <Row
                gap="3"
                align="center"
              >
                <Row
                  gap="2"
                  align="center"
                  role="status"
                  data-testid="chat-status-state"
                >
                  <!-- Claude Code signed out says so first: whatever a send failed with after it is that (C8). -->
                  <UiText
                    v-if="signedOut && isClaude"
                    size="sm"
                    tone="error"
                    data-testid="chat-signed-out"
                  >
                    {{ signinChat.line }}
                  </UiText>
                  <UiText
                    v-else-if="pasting"
                    size="sm"
                    tone="muted"
                    truncate
                    :title="pasting"
                  >
                    {{ pasting }}
                  </UiText>
                  <!-- The disc and the word in one token (waiting), still: nothing here is unseen. -->
                  <Row
                    v-else-if="reconnecting || connecting"
                    gap="2"
                    align="center"
                    :data-testid="reconnectFailed ? 'chat-reconnect-stalled' : (reconnecting ? 'chat-reconnecting' : 'chat-connecting')"
                  >
                    <UiDot
                      tone="waiting"
                      size="sm"
                    />
                    <UiText
                      size="sm"
                      tone="waiting"
                      truncate
                      :title="connectionWords"
                    >
                      {{ connectionWords }}
                    </UiText>
                  </Row>
                  <!--
                    A fork whose own start is held (UP-4, the designer's one status-row exception): it replaces the
                    resting line, whose "Sending a message wakes it" is not true while a message cannot start it sooner.
                    The disc and the word in the waiting token, still.
                  -->
                  <Row
                    v-else-if="(restingShown || goneShown) && startsLaterWords"
                    gap="2"
                    align="center"
                    data-testid="chat-starts-later"
                  >
                    <UiDot
                      tone="waiting"
                      size="sm"
                    />
                    <UiText
                      size="sm"
                      tone="waiting"
                      truncate
                      :title="startsLaterWords"
                    >
                      {{ startsLaterWords }}
                    </UiText>
                  </Row>
                  <!--
                    Resting: no pane, everything said is above, and the box below wakes it. Reading it does
                    not (PodTerminal attaches only when the terminal is wanted or the pane is running).
                  -->
                  <UiText
                    v-else-if="restingShown && restingWords"
                    size="sm"
                    tone="muted"
                    truncate
                    :title="restingWords"
                    :data-testid="warmFailed ? 'chat-warm-failed' : 'chat-resting-viewer'"
                  >
                    {{ restingWords }}
                  </UiText>
                  <UiText
                    v-else-if="restingShown"
                    size="sm"
                    tone="muted"
                    truncate
                    :title="`${ agentName } is resting. Sending a message wakes it.`"
                    data-testid="chat-resting"
                  >
                    {{ agentName }} is resting. Sending a message wakes it.
                  </UiText>
                  <UiText
                    v-else-if="structured"
                    size="sm"
                    tone="muted"
                    truncate
                    :title="goneWords"
                    data-testid="chat-gone"
                  >
                    {{ goneWords }}
                  </UiText>
                  <UiText
                    v-else
                    size="sm"
                    tone="muted"
                    truncate
                    :title="`${ agentName } is not running.`"
                  >
                    {{ agentName }} is not running.
                  </UiText>
                </Row>
                <!-- The sign-in sheet (agent-signin.ts), for a Claude Code that says it is not signed in. -->
                <UiButton
                  v-if="signedOut && isClaude"
                  variant="link"
                  size="xs"
                  data-testid="chat-signin"
                  @click="login"
                >
                  {{ signinChat.action }}
                </UiButton>
                <UiButton
                  v-if="(reconnecting || connecting) && reconnectFailed"
                  variant="link"
                  size="xs"
                  @click="retryReconnect"
                >
                  Retry now
                </UiButton>
              </Row>
            </Box>
          </Row>
        </Box>
        <template #controls>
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
              @click="scrollToEnd(true, true)"
            >
              &#8681; bottom
            </UiChip>
          </Row>
        </template>
        <!--
          The notes, under the controls: what a press did not do (in red, until the next good read or the next try),
          that reads have kept failing (chat-quiet.mjs: quiet, and only once they have failed for 20 s with none
          getting through; the next good read takes it away), and what the "mine" buttons found.
        -->
        <template
          v-if="error || stale || notice || mineNote || heldNote || answering"
          #note
        >
          <Stack
            gap="1"
            role="status"
            data-testid="chat-status-note"
          >
            <!-- What waits on the socket: the messages held for it (NT-1), an answer on its way (NT-2). -->
            <UiText
              v-if="heldNote"
              size="sm"
              tone="muted"
              data-testid="chat-held-note"
            >
              {{ heldNote }}
            </UiText>
            <UiText
              v-if="answering"
              size="sm"
              tone="muted"
              data-testid="chat-answering"
            >
              Sending your answer…
            </UiText>
            <Row
              v-if="error"
              gap="3"
              row-gap="2"
              align="center"
              justify="between"
              wrap
              :data-testid="(canForceSend || forcing) ? 'chat-dialog-refusal' : undefined"
            >
              <UiText
                v-if="error"
                size="sm"
                tone="error"
                data-testid="chat-error"
              >
                {{ error }}
              </UiText>
              <Row
                v-if="canForceSend || forcing"
                fill
                justify="end"
              >
                <UiButton
                  variant="secondary"
                  size="small"
                  reach
                  :busy="sending"
                  :disabled="sending || !canSend"
                  title="Send your message directly to the agent, even if it looks like a prompt is open"
                  data-testid="chat-send-anyway"
                  @click="forceSend"
                >
                  Send anyway
                </UiButton>
              </Row>
            </Row>
            <Row
              v-if="stale"
              gap="2"
              align="center"
              data-testid="chat-stale"
            >
              <UiIcon
                name="icon-info"
                size="sm"
                tone="attention"
              />
              <UiText
                size="xs"
                tone="secondary"
              >
                {{ stale }}
              </UiText>
            </Row>
            <!-- Why Send again sent nothing: the check found the message recorded, queued, or could not tell. -->
            <UiText
              v-if="notice"
              size="sm"
              tone="secondary"
              data-testid="chat-notice"
            >
              {{ notice }}
            </UiText>
            <UiText
              v-if="mineNote"
              size="xs"
              tone="muted"
              data-testid="chat-mine-note"
            >
              {{ mineNote }}
            </UiText>
          </Stack>
        </template>
      </StatusBar>
    </Box>

    <Box
      v-if="takenOver"
      gutter="transcript"
      pad="1"
      compact
    >
      <Box
        pad="2"
        pad-inline="4"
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
        pad-inline="4"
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
      <!-- At the inset on three sides: the same distance from the box's left, right and bottom as everything above. -->
      <Box
        gutter="transcript"
        inset-bottom
        compact
      >
        <Box position="relative">
          <!-- Floating menus anchored cleanly above the composer without shifting the chat log -->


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
                v-if="customize.length && slashSpot && !slashSpot.name.slice(1) && !structured"
                as="p"
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Customize
              </UiText>
              <UiMenuItem
                v-for="c in customize"
                v-show="slashSpot && !slashSpot.name.slice(1) && !structured"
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

          <!--
            A message that looks like a token is not sent (onboarding P3, S-8): a credential goes where Dev asks for it,
            masked. The draft stays; Clear it is the face, and Send anyway is there for a log line that only looks like one.
          -->
          <Row
            v-if="secretWarning"
            gap="3"
            align="center"
            justify="between"
            wrap
            data-testid="chat-secret-warning"
          >
            <UiText
              size="sm"
              tone="attention"
            >
              {{ secretWarningText }}
            </UiText>
            <UiSplitButton
              variant="secondary"
              small
              :options="[{ id: 'clear', label: 'Clear it' }]"
              value="clear"
              :menu="[{ id: 'send', label: 'Send anyway' }]"
              label="Clear it"
              testid="chat-secret-clear"
              @pick="(id) => (id === 'send' ? sendAnyway() : clearSecretDraft())"
            >
              Clear it
            </UiSplitButton>
          </Row>
          <!-- Its edges at the inset; the placeholder at the textarea's own 11, and the "+" 10 in. -->
          <Box
            tone="surface"
            bordered
            pad="2"
            pad-inline="0"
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
                @keydown="onKeydown"
                @keyup="syncCaret"
                @click="syncCaret"
                @select="syncCaret"
                @input="syncCaret"
                @paste="onPaste"
                @scroll="syncGhost"
                @focus="onBoxFocus"
                @blur="focused = false; composerFocus(false)"
                @pointerdown="onBoxPress"
              />
            </Box>
            <Box pad-inline="4">
              <Row
                gap="1"
                align="center"
              >
                <!-- "+" attaches at once (2026-12-05: no Thinking option; the model chip sets the effort). -->
                <UiChip
                  size="xs"
                  subtle
                  square
                  title="Attach a file"
                  aria-label="Attach a file"
                  data-testid="chat-attach"
                  @click="$refs.filePick?.click()"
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
                <!-- What this conversation has cost so far, beside the model that is costing it (2026-11-27). -->
                <UiText
                  v-if="sessionCost"
                  size="xs"
                  tone="muted"
                  tabular
                  nowrap
                  title="Cost of this conversation so far"
                  :aria-label="`Cost of this conversation so far: ${ costWords }`"
                  data-testid="chat-cost"
                >
                  {{ costWords }}
                </UiText>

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
                  :title="reconnecting && !structured ? 'Reconnecting to the conversation…' : (canSend ? 'Send' : 'Nothing to send')"
                  @click="send"
                >
                  {{ sending && !structured ? '…' : '↑' }}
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
    <ChatHookModalHost
      :modal="hookModal"
      @close="closeHookModal"
    />
  </Box>
</template>

