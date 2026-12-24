<script>
// Reusable attention chips for conversations waiting on an answer (`state === 'input'`).
// Pass `:asks` + `@pick` to control navigation in-place (WorkspaceRail), or omit `:asks` to subscribe
// to live conversations automatically (My Work, workspace rows) and jump straight to the conversation on click.
import {
  Row, UiChip, UiIcon, UiText,
} from '../ui';
import {
  ASK_CHIP_SETTLE_MS, asksFromConversations, askDestination, nextAskSettleMs,
} from '../ask-chips.mjs';
import { onConversations } from '../conversations';
import { workspaceRoute } from '../home/run-action';
import { openAgentPanel } from '../overlay';

export default {
  name: 'ConversationAskChips',

  components: {
    Row, UiChip, UiIcon, UiText,
  },

  props: {
    /** Explicit list of `{ id, title, workspace?, comment?, sentence? }` (`sentence`: the title says it asks, and nothing follows it). When null, subscribes to live conversations. */
    asks: {
      type:    Array,
      default: null,
    },

    /** When self-fed (`asks === null`), limit to one workspace; empty shows all workspaces and drawer chats. */
    workspace: {
      type:    String,
      default: '',
    },

    /** Include the workspace name on each chip (useful on cross-workspace pages like My Work). */
    showWorkspace: {
      type:    Boolean,
      default: false,
    },

    testid: {
      type:    String,
      default: 'conversation-ask-chips',
    },
  },

  emits: ['pick'],

  data() {
    return {
      heard:       null,
      stop:        null,
      now:         Date.now(),
      settleTimer: null,
    };
  },

  computed: {
    items() {
      if (Array.isArray(this.asks)) {
        return this.asks;
      }

      return asksFromConversations(this.heard, {
        workspace: this.workspace,
        now:       this.now,
        settleMs:  ASK_CHIP_SETTLE_MS,
      });
    },
  },

  watch: {
    asks: {
      immediate: true,
      handler(val) {
        if (Array.isArray(val)) {
          this.stop?.();
          this.stop = null;
          this.clearSettleTimer();
        } else if (!this.stop) {
          this.stop = onConversations((answer) => {
            this.heard = answer;
            this.scheduleSettle();
          });
        }
      },
    },
    workspace() {
      this.scheduleSettle();
    },
  },

  beforeUnmount() {
    this.stop?.();
    this.stop = null;
    this.clearSettleTimer();
  },

  methods: {
    clearSettleTimer() {
      if (this.settleTimer !== null) {
        clearTimeout(this.settleTimer);
        this.settleTimer = null;
      }
    },

    scheduleSettle() {
      this.clearSettleTimer();
      if (Array.isArray(this.asks)) {
        return;
      }
      const now = Date.now();

      this.now = now;
      const wait = nextAskSettleMs(this.heard, {
        workspace: this.workspace,
        now,
        settleMs:  ASK_CHIP_SETTLE_MS,
      });

      if (wait > 0) {
        // Add a small cushion so an early-firing browser timer does not stall until the next poll.
        this.settleTimer = setTimeout(() => {
          this.settleTimer = null;
          this.scheduleSettle();
        }, wait + 20);
      }
    },

    onClick(ask) {
      if (typeof this.$.vnode?.props?.onPick === 'function') {
        this.$emit('pick', ask);

        return;
      }
      const dest = askDestination(ask);

      if (!dest) {
        return;
      }
      if (dest.kind === 'workspace') {
        this.$router?.push(workspaceRoute(dest.workspace, dest.view));
      } else {
        openAgentPanel(dest.id).catch(() => {});
      }
    },
  },
};
</script>

<template>
  <Row
    v-if="items.length"
    gap="2"
    align="center"
    wrap
    :data-testid="testid"
  >
    <UiChip
      v-for="ask in items"
      :key="ask.id"
      size="sm"
      tone="attention"
      :data-testid="`${ testid }-item`"
      @click="onClick(ask)"
    >
      <UiIcon
        name="icon-comment"
        size="xs"
      />
      <UiText
        v-if="showWorkspace && ask.workspace"
        weight="medium"
      >
        {{ ask.workspace }}
      </UiText>
      <UiText
        v-if="showWorkspace && ask.workspace"
        size="xs"
        tone="muted"
      >
        ·
      </UiText>
      <UiText weight="medium">
        {{ ask.title }}
      </UiText>
      <!-- A permission's name says it asks already ("Claude asks to run Bash"). -->
      <UiText
        v-if="!ask.sentence"
        size="xs"
        tone="muted"
      >
        needs an answer
      </UiText>
    </UiChip>
  </Row>
</template>
