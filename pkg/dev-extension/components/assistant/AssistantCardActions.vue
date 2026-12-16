<script>
/**
 * A Workbench card's buttons where the Assistant shows it (assistant.ts WorkbenchCard): on a Needs-you card, on a pick
 * and on a held row alike (review round 1, 3), so every start asks first in its place, the same way. Its face, busy
 * while its start awaits the answer; Open workspace beside it, saying in the board's words when it makes one and what
 * it did; the card's last error. It only shows: the feed says what a press means (`press`, `confirm`, `cancel`,
 * `open-workspace`).
 */
import {
  Row, Stack, UiButton, UiSkeleton, UiText,
} from '../../ui';

export default {
  name: 'AssistantCardActions',

  components: {
    Row, Stack, UiButton, UiSkeleton, UiText,
  },

  props: {
    /** The card (assistant.ts WorkbenchCard), with a face to press. */
    card: {
      type:     Object,
      required: true,
    },
    /** What its start asks first, while it asks; '' otherwise. */
    confirm: {
      type:    String,
      default: '',
    },
    /** What it is about, for the names a screen reader hears. */
    title: {
      type:    String,
      default: '',
    },
    /** Its face drawn as the primary button. */
    primary: {
      type:    Boolean,
      default: false,
    },
    /** The test ids' stem (`assistant-message`, `assistant-pick`) and the face's own (`card`, `press`). */
    testid: {
      type:    String,
      default: 'assistant-message',
    },
    faceId: {
      type:    String,
      default: 'card',
    },
  },

  emits: ['press', 'confirm', 'cancel', 'open-workspace'],

  computed: {
    open() {
      return this.card.openWorkspace || null;
    },
    /** Open workspace's name for a screen reader: the card it is on, and that it makes one where there is none. */
    openSay() {
      return this.open ? `${ this.open.label } for “${ this.title }”${ this.open.makes ? ': none yet, makes one and starts no agent' : '' }` : '';
    },
  },

  methods: {
    /** Pressed while its start or its workspace is under way: nothing, as on the card. */
    face() {
      if (!this.card.busy) {
        this.$emit('press');
      }
    },
    openWorkspace() {
      if (!this.open.making) {
        this.$emit('open-workspace');
      }
    },
  },
};
</script>

<template>
  <Stack gap="1">
    <!-- The card's own words come with its face (review round 1, 10): "The agent stopped here...". -->
    <UiText
      v-if="card.line"
      size="sm"
      tone="secondary"
      :data-testid="`${ testid }-card-line`"
    >
      {{ card.line }}
    </UiText>
    <Row
      v-if="confirm"
      gap="3"
      align="center"
      wrap
      role="group"
      :aria-label="confirm"
    >
      <UiText size="sm">
        {{ confirm }}
      </UiText>
      <UiButton
        variant="primary"
        size="small"
        :data-testid="`${ testid }-confirm`"
        @click="$emit('confirm')"
      >
        {{ card.label }}
      </UiButton>
      <UiButton
        variant="link"
        size="small"
        flush
        :data-testid="`${ testid }-cancel`"
        @click="$emit('cancel')"
      >
        Not now
      </UiButton>
    </Row>
    <Row
      v-else
      gap="3"
      align="center"
      wrap
    >
      <!-- A count not read yet is a placeholder, as on the board's card, never another button meanwhile. -->
      <UiSkeleton
        v-if="card.counting"
        size="control"
        width="120px"
        :data-testid="`${ testid }-${ faceId }-counting`"
      />
      <UiButton
        v-else
        :variant="primary ? 'primary' : 'secondary'"
        size="small"
        :busy="card.busy"
        keep-focus
        :data-testid="`${ testid }-${ faceId }`"
        @click="face"
      >
        {{ card.label }}
      </UiButton>
      <UiButton
        v-if="open"
        variant="tertiary"
        size="small"
        :busy="open.making"
        keep-focus
        :aria-label="openSay"
        :data-testid="`${ testid }-open-workspace`"
        @click="openWorkspace"
      >
        {{ open.making ? 'Making a workspace…' : open.label }}
      </UiButton>
      <slot />
    </Row>
    <!-- One that makes a workspace says so where it is seen, in the board's words (review round 1, 11). -->
    <UiText
      v-if="open && open.hint && !open.making && !confirm"
      size="xs"
      tone="muted"
      :data-testid="`${ testid }-open-hint`"
    >
      {{ open.hint }}
    </UiText>
    <!-- Kept in the page while nothing is said, so what it says next is announced. -->
    <UiText
      sr-only
      role="status"
    >
      {{ open && open.making ? `Making a workspace for “${ title }”…` : '' }}
    </UiText>
    <UiText
      v-if="card.note && !card.error"
      size="sm"
      tone="done"
      :data-testid="`${ testid }-card-note`"
    >
      {{ card.note }}
    </UiText>
    <UiText
      v-if="card.error"
      size="sm"
      tone="error"
      role="alert"
      :data-testid="`${ testid }-card-error`"
    >
      {{ card.error }}
    </UiText>
  </Stack>
</template>
