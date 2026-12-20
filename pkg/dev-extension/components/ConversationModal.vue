<script>
// The one dialog an agent conversation opens in, from anywhere: a workspace's, the drawer's, a discussion of a finding
// or a thread, the review agent's. On a phone (760 and under) it is every conversation's; on a desktop the ones that
// open over the page (the conversation list's, a workspace's larger view) are drawn in it too.
//
// The person, 2026-12-05: "on mobile all conversations and discussions (any agent conversations) open in the same
// modal component and the terminal/chat toggle needs to go into the header ... to give more space for chat". A phone
// opened them as a sheet with ‹, a dialog with ×, a dock along the bottom, or a box inside the pull request, and the
// Terminal/Chat switch took a row of its own under every header.
//
// What it is: UiModal at its largest and `fill` (the transcript alone scrolls, the composer rides above a phone's
// keyboard), with one header: ×, what the conversation is (`title`, and `about` under it: what a discussion is
// about), whatever the caller adds (`actions`), and the pane's Terminal/Chat switch at the right (the pane claims
// this header, conversation-head.ts). And what it does for every caller alike:
//
// - One at a time. Opening a second, from anywhere, closes the first (`close` with 'replaced') and takes its place
//   and its history entry, so a conversation is never stacked on a conversation and back never lands on one that
//   was replaced. A caller that swaps its own conversation keeps the dialog and changes what is in it.
// - Back closes it. Opening puts an entry in history, so the phone's back gesture, the × and Escape all go one way.
// - The page under it does not move: the page's scroller is held while one is up.
import { Box, Stack, UiModal, UiText } from '../ui';
import ConversationViewSwitch from './ConversationViewSwitch.vue';
import { CONVERSATION_HEAD, createConversationHead } from '../conversation-head';
import { CONVERSATION_MODAL_HISTORY_KEY, conversationModalRegistry } from '../conversation-modal.mjs';
import {
  historyEntryBack, historyEntryIs, historyEntryMark, historyEntryOwner, historyEntryState, historyEntryWhenStill,
} from '../history-entry.mjs';

/** Which conversation dialog is up, page-wide: the drawer is an app of its own, the same module. */
const registry = conversationModalRegistry();
/** The dialogs on the page by token, so the one that takes another's place can tell it to close. */
const mounted = new Map();
let tokens = 0;
/**
 * The mark of the entry a Back has been asked to take and has not landed yet, or ''. history.back() is a task, so until
 * it lands history.state is still the entry it leaves: a dialog closed two ways in one tick (its close, then its caller
 * taking it away) went back once for each, and the phone's ☰ went back three times for two entries, past Workbench's
 * first entry onto the Rancher login page a sign-in leaves under it, which read as being logged out (2026-12-16). An
 * entry is the registry's, not one dialog's: one that takes another's place takes its entry, and a Back on its way.
 */
let leaving = '';

/** Close whichever ConversationModal is currently open (e.g. when opening the mobile nav drawer). */
export function closeConversationModal() {
  if (registry.shown !== null) {
    mounted.get(registry.shown)?.requestClose('drawer');
  }
}

/**
 * Hold the page still under the dialog. The element that scrolls is not `body`: design/mobile.css pins the shell at a
 * phone's width and makes `.dashboard-content > main` the page's one scroller. Both are set, as the workspace's phone
 * sheet did before this was every conversation's.
 */
function holdPage(on) {
  const main = document.querySelector('.dev-root .dashboard-content > main');

  if (main) {
    main.style.overflow = on ? 'hidden' : '';
  }
  const shellMain = document.querySelector('.ui-shell__main');

  if (shellMain) {
    shellMain.style.overflow = on ? 'hidden' : '';
  }
  document.documentElement.style.overscrollBehavior = on ? 'none' : '';
  document.body.style.overflow = on ? 'hidden' : '';
  document.body.style.overscrollBehavior = on ? 'none' : '';
}

/**
 * Whether history is on the dialog's own entry (or one pushed over it), by the mark it was pushed with: the key alone is
 * also on the entries the page before a reload left, where a × that went back landed and did nothing.
 */
function ownEntry(mark = registry.mark) {
  return historyEntryIs(history.state, CONVERSATION_MODAL_HISTORY_KEY, mark);
}

export default {
  name: 'ConversationModal',

  components: {
    Box, ConversationViewSwitch, Stack, UiModal, UiText,
  },

  provide() {
    return { [CONVERSATION_HEAD]: this.head };
  },

  props: {
    /** What the conversation is: its name, or "Discussing: <file>:<line>". */
    title: {
      type:    String,
      default: 'Conversation',
    },

    /** A quieter line under the title: the whole place a discussion is about, a workspace, a pull request. */
    about: {
      type:    String,
      default: '',
    },

    testid: {
      type:    String,
      default: 'conversation-modal',
    },

    /** On mobile, open below the app header so every conversation (global and workspace) shares the same modal geometry. */
    belowHeader: {
      type:    Boolean,
      default: true,
    },

    /** Header close button icon: `close` (×), `back` (‹), or `list` (conversations list). */
    closeIcon: {
      type:      String,
      default:   'close',
      validator: (v) => ['close', 'back', 'list'].includes(v),
    },

    /** Accessible label for the header close/back button. */
    closeLabel: {
      type:    String,
      default: '',
    },
  },

  /** `close`, with why: 'back' (the back gesture, ×, Escape), or 'replaced' (another conversation took its place). */
  emits: ['close'],

  data() {
    return {
      head:  createConversationHead(),
      token: ++tokens,
    };
  },

  computed: {
    label() {
      return this.about ? `${ this.title }: ${ this.about }` : this.title;
    },
  },

  mounted() {
    // Its entry is held while it is up; one left under the phone's nav when ☰ closed it is stepped off.
    historyEntryOwner(CONVERSATION_MODAL_HISTORY_KEY, (m) => registry.entry && registry.mark === m);
    const { replaced, push } = registry.open(this.token);

    mounted.set(this.token, this);
    if (replaced !== null) {
      mounted.get(replaced)?.$emit('close', 'replaced');
    }
    if (push) {
      // Once the Backs on their way have landed (the ☰ closing a list as this opens), or they would take this entry.
      historyEntryWhenStill(() => {
        if (registry.shown !== this.token || registry.entry || mounted.get(this.token) !== this) {
          return;
        }
        try {
          // Over the state under it (vue-router keeps its position there and reads it back), marked as this entry alone.
          const mark = historyEntryMark('conversation');

          history.pushState(historyEntryState(history.state, CONVERSATION_MODAL_HISTORY_KEY, mark), '');
          registry.pushed(mark);
        } catch {
          // A browser that will not take the entry still gets a dialog that closes by × and Escape.
        }
      });
    }
    holdPage(true);
    window.addEventListener('popstate', this.onPop);
  },

  beforeUnmount() {
    window.removeEventListener('popstate', this.onPop);
    mounted.delete(this.token);
    // Its entry's mark, read before `closed` forgets it: whether history is still on that entry.
    const mark = registry.mark;
    const { pop } = registry.closed(this.token);

    if (registry.shown === null) {
      holdPage(false);
    }
    // Taken away by its caller (a route change, a phone turned wide) with its entry still there: the entry goes too,
    // unless the Back that takes it is already on its way.
    if (pop && ownEntry(mark) && leaving !== mark) {
      historyEntryBack();
    }
  },

  methods: {
    /** ×, Escape or the veil: back through its entry while it has one, so every way out is the same one. */
    requestClose(why) {
      if (registry.shown === this.token && registry.entry) {
        // Asked again before the Back it asked for landed (a second press, or ☰ after ×): the pop closes it.
        if (leaving && leaving === registry.mark) {
          return;
        }
        if (ownEntry() && historyEntryBack()) {
          leaving = registry.mark;

          return;
        }
      }
      this.$emit('close', why || 'button');
    },

    onPop() {
      if (ownEntry()) {
        // The Back took only an entry pushed over this dialog's (a workspace modal's layer for it): its own is still
        // there, and the next close goes back through it.
        leaving = '';

        return;
      }
      if (registry.popped(this.token)) {
        this.$emit('close', 'back');
      }
    },
  },
};
</script>

<template>
  <UiModal
    size="large"
    fill
    :padded="false"
    head-controls
    :below-header="belowHeader"
    :close-icon="closeIcon"
    :close-label="closeLabel"
    :title="label"
    :testid="testid"
    :history-entry="false"
    @close="requestClose"
  >
    <template #title>
      <Box
        min-width="0"
        fill
      >
        <Stack gap="0">
          <UiText
            size="lg"
            weight="bold"
            truncate
            data-testid="conversation-modal-title"
          >
            {{ title }}
          </UiText>
          <UiText
            v-if="about"
            size="xs"
            tone="muted"
            truncate
            data-testid="conversation-modal-about"
          >
            {{ about }}
          </UiText>
        </Stack>
      </Box>
    </template>
    <template #head>
      <slot name="actions" />
      <ConversationViewSwitch :head="head" />
    </template>
    <slot />
  </UiModal>
</template>
