<script>
// A conversation's Terminal/Chat switch, drawn in the header of whatever shows the conversation (conversation-head.ts):
// the conversation dialog's, a discussion's header row, the drawer's or a workspace's tab strip, the review agent's
// panel. The pane it switches claimed the header; nothing is drawn until one has.
import { UiSegmented } from '../ui';
import { CONVERSATION_VIEWS, conversationHeadShown } from '../conversation-modal.mjs';

export default {
  name: 'ConversationViewSwitch',

  components: { UiSegmented },

  props: {
    /** The header the panes claimed (conversation-head.ts `createConversationHead`). */
    head: {
      type:    Object,
      default: null,
    },

    /** Whose switch, when the header is one conversation's of several (a tab strip): its id. Empty: the newest pane's. */
    session: {
      type:    String,
      default: '',
    },
  },

  computed: {
    VIEWS: () => CONVERSATION_VIEWS,

    claim() {
      return conversationHeadShown(this.head?.claims || [], this.session);
    },
  },
};
</script>

<template>
  <UiSegmented
    v-if="claim && !claim.hidden?.()"
    :model-value="claim.view()"
    :options="VIEWS"
    label="Show the conversation as"
    testid="conversation-view"
    @update:model-value="(view) => claim.setView(view)"
  />
</template>
