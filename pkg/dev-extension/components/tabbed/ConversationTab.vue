<script>
// What one conversation's tab shows: its CLI's mark, its title (renamed in place), and a caret for its menu.
// How many subagents are at work is said once, in the status row over the composer, not here. The stage's conversation tabs and the drawer's are this one
// component, so they read as one thing.
//
// Everything you can do to a tab is in its own menu, rename and close included, which is what the caret opens -
// right-click opens the same list, so the gesture that used to pop the conversation out still
// works and now says what else it can do. It was a bare right-click with nothing on screen to
// advertise it, which is fine for one hidden action and no good at all for two.
//
// It goes in ConversationTabbed's `tab-header` slot. Purely presentational: it emits, and the page
// that owns the conversation does the renaming, popping and ending, because those are API calls.
import { agentLabel } from '../../workspace-status';
import { cliMark } from '../../agent-clis.mjs';
import { conversationLine } from '../../room';
import { roomChatTitle } from '../../room-words.mjs';
import SMenu from '../ui/SMenu.vue';
import {
  CliMark, Row, UiDot, UiIconButton, UiInput, UiText,
} from '../../ui';

export default {
  name: 'ConversationTab',

  components: {
    CliMark, Row, SMenu, UiDot, UiIconButton, UiInput, UiText,
  },

  emits: ['rename', 'popout', 'close', 'fork', 'stop'],

  props: {
    /** The conversation this tab is for: `{ title }` is all it reads. */
    conversation: {
      type:     Object,
      required: true,
    },

    /** The agent's state, for the mark's tooltip and accessible name (or the dot's tone, with no mark). 'none' is neither. */
    agent: {
      type:    String,
      default: 'none',
    },

    /** Whether this is the tab on show: its controls are drawn, so inactive tabs stay quiet. */
    active: {
      type:    Boolean,
      default: false,
    },

    /**
     * Which CLI holds this conversation, for the mark beside the dot. '' draws none.
     *
     * The dot says what the pane is DOING; this says what it IS, which you cannot otherwise
     * tell without opening the tab - and with two CLIs in one strip that is the first thing you
     * want to know. Absent for a conversation that has never run, because nothing has decided
     * yet.
     */
    cli: {
      type:    String,
      default: '',
    },

    /** Whose CLI that is, when it is not the person's own here: a machine's name, for the mark's tooltip. */
    cliOn: {
      type:    String,
      default: '',
    },

    /**
     * Which of the menu's actions this host offers, in the order they are listed.
     *
     * A prop because the two strips are not the same: a workspace's stage can open a
     * conversation over the page and the drawer cannot - it IS the thing over the page - so a
     * "Open it larger" there would be a row that did nothing. Default is both, which is the
     * stage; the drawer passes the one it has. Rename and close are every tab's, so they are
     * always listed around these.
     */
    actions: {
      type:    Array,
      default: () => ['popout', 'fork'],
    },

    /**
     * What the conversation needs from the person (conversation-unread.mjs): 'results' (an unread reply) or
     * 'question' (it is waiting on an answer). The strip tints the tab for it, never a dot.
     */
    unread: {
      type:    String,
      default: '',
    },

    /** Something chosen from this tab's menu is still running; the caret says so. */
    busy: {
      type:    Boolean,
      default: false,
    },

    /** The host keeps a closed conversation to open again (a workspace's strip), rather than ending it (the drawer's). */
    keepsOnClose: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return {
      renaming: false,
      draft:    '',
    };
  },

  computed: {
    /** It waits for room to start its agent, whether it has never run or was sent a message while it rested. */
    inLine() {
      return ['working', 'input'].includes(this.agent) ? null : conversationLine(this.conversation.id);
    },

    label() {
      return this.inLine ? roomChatTitle(this.inLine) : agentLabel(this.agent);
    },

    /** The state the mark is drawn by: one in line waits, whatever its agent did last. */
    shown() {
      return this.inLine ? 'waiting' : this.agent;
    },

    title() {
      return this.conversation.title || 'Conversation';
    },

    /** The CLI's mark, or '' for a conversation whose CLI nothing has decided. */
    mark() {
      const mark = cliMark(this.cli || this.conversation.cli || '');

      return mark && this.cliOn ? { ...mark, label: `${ this.cliOn }'s ${ mark.label }` } : mark;
    },

    dotTone() {
      const map = {
        working:  'working',
        input:    'asking',
        finished: 'done',
        idle:     'muted',
        // Held until the agent restarts to reach its workspace, or in line for room: still, in the waiting token (phase 3
        // review, section 2).
        waiting:  'waiting',
      };

      return map[this.shown] || 'muted';
    },

    /**
     * The menu's rows, in the order the host asked for.
     *
     * Named here rather than passed in, so both strips call the same thing the same thing: a
     * drawer whose menu said "Branch it" and a stage whose menu said "Fork" would be two
     * features as far as anybody reading the product is concerned.
     */
    menu() {
      const rows = {
        rename: {
          id: 'rename', label: 'Rename', icon: 'icon-edit', what: 'Give this conversation a name', testid: 'dev-conversation-rename',
        },
        close: {
          id: 'close', label: 'Close', icon: 'icon-close', what: this.keepsOnClose ? 'Close this tab; the conversation is kept and can be opened again' : 'End this conversation', testid: 'dev-conversation-close',
        },
        // The agent stops and the tab stays, with everything said in it; a message or Open starts it again (W6).
        stop: {
          id: 'stop', label: 'Stop the agent', icon: 'icon-pause', what: 'Stop the agent; the conversation is kept and can be resumed', testid: 'dev-conversation-stop',
        },
        popout: {
          id: 'popout', label: 'Open it larger', icon: 'icon-external-link', what: 'Show this conversation over the page', testid: 'dev-conversation-popout',
        },
        fork: {
          id: 'fork', label: 'Fork from here', icon: 'icon-copy', what: 'A second conversation that starts with this one\'s history behind it', testid: 'dev-conversation-fork',
        },
      };

      return ['rename', ...(Array.isArray(this.actions) ? this.actions : []), 'close'].map((id) => rows[id]).filter(Boolean);
    },
  },

  methods: {
    startRename() {
      this.renaming = true;
      this.draft = this.conversation.title || '';
      this.$nextTick(() => this.$refs.input?.focus?.());
    },

    commit() {
      if (!this.renaming) {
        return;
      }
      const title = this.draft.trim();

      this.renaming = false;
      if (title && title !== this.conversation.title) {
        this.$emit('rename', title);
      }
    },

    cancel() {
      this.renaming = false;
    },

    /**
     * Right-click: the same list the caret opens, at the caret rather than at the pointer. Not
     * while something chosen from it is still running - see `busy`.
     */
    openMenu() {
      if (!this.busy) {
        this.$refs.menu?.show?.();
      }
    },

    /** One row chosen. The ids are the events, so a new row is a row and nothing else. */
    onMenu(id) {
      if (id === 'rename') {
        this.startRename();
      } else {
        this.$emit(id);
      }
    },

    /** The middle button closes a tab, as it does in a browser. Not while a name is being typed. */
    onMiddle() {
      if (!this.renaming) {
        this.$emit('close');
      }
    },
  },
};
</script>

<template>
  <!-- Right-click opens the tab's own menu, the caret below opens the same one, and the tab's
       click (in ConversationTabbed) still switches to it. -->
  <Row
    gap="3"
    align="center"
    data-testid="dev-conversation-tab"
    :data-conversation="conversation.id || null"
    :data-unread="unread || null"
    @contextmenu.prevent.stop="openMenu"
    @mousedown.middle.prevent
    @auxclick.middle.stop.prevent="onMiddle"
  >
    <!--
      The name, double click to rename in place. The input swallows the clicks and keys it sits
      under so the tab does not select and the strip does not navigate while a name is typed.
    -->
    <UiInput
      v-if="renaming"
      ref="input"
      v-model="draft"
      type="text"
      data-testid="dev-conversation-rename-input"
      :aria-label="`Rename ${ title }`"
      @click.stop
      @mousedown.stop
      @dblclick.stop
      @keydown.enter.stop.prevent="commit"
      @keydown.esc.stop.prevent="cancel"
      @keydown.stop
      @focusout="commit"
    />
    <template v-else>
      <!--
        Which CLI holds the conversation, said by its own mark in the tab's text colour (the accent
        when active). It does not animate: what the agent is doing is in its tooltip and accessible
        name ("Claude · working"). The dot, which pulses while working, is left for a conversation no
        CLI has run yet, which has no mark.
      -->
      <CliMark
        v-if="mark && shown !== 'waiting'"
        :mark="mark"
        :size="13"
        :status="agent && agent !== 'none' ? label : ''"
      />
      <UiDot
        v-else-if="shown && shown !== 'none'"
        size="sm"
        :tone="dotTone"
        :pulse="shown === 'working'"
        :title="mark ? `${ mark.label } · ${ label }` : label"
        :data-agent="shown"
      />
      <UiText
        size="md"
        truncate
        :title="title"
        data-testid="dev-conversation-tab-name"
        @dblclick.stop.prevent="startRename"
      >
        {{ title }}
      </UiText>
      <!-- The tab's menu, on hover or focus, in reserved trailing space so the tab holds its width. -->
      <!--
        The caret is a spinner and opens nothing while something chosen from it is still running:
        the two slow actions take a second or two in the pod, and a fork pressed twice is two
        copies of one history and a tab nobody meant.
      -->
      <SMenu
        v-if="menu.length"
        ref="menu"
        :items="menu"
        :aria-label="title"
        @select="onMenu"
      >
        <template #toggle="{ open, toggle }">
          <UiIconButton
            :icon="busy ? 'icon-spinner icon-spin' : 'icon-chevron-down'"
            :aria-label="`Actions for ${ title }`"
            size="sm"
            :disabled="busy"
            data-testid="dev-conversation-tab-menu"
            :aria-expanded="open ? 'true' : 'false'"
            aria-haspopup="menu"
            @click.stop.prevent="toggle"
            @mousedown.stop
            @dblclick.stop
          />
        </template>
      </SMenu>
    </template>
  </Row>
</template>
