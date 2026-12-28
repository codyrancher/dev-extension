<script>
/** The automations already on a message's item, a line each: how each stands, and the way to its conversation or its runs. */
import { Row, UiButton, UiText } from '../../ui';
import { alongsideSay } from '../../assistant-feed.mjs';

export default {
  name: 'AssistantAlongside',

  components: { Row, UiButton, UiText },

  props: {
    items: {
      type:    Array,
      default: () => [],
    },
  },

  emits: ['act'],

  methods: {
    alongsideSay,
    open(a) {
      this.$emit('act', a.conversation ? { message: { conversation: a.conversation, workspace: a.workspace }, action: { id: 'open-conversation' } } : { message: {}, action: { id: 'open-runs', automation: a.automation } });
    },
  },
};
</script>

<template>
  <Row
    v-for="a in items"
    :key="a.key"
    gap="2"
    align="center"
    wrap
    data-testid="assistant-message-alongside"
  >
    <UiText
      size="sm"
      tone="secondary"
    >
      {{ alongsideSay(a).words }}<template v-if="a.conversation || a.count">
        ·
      </template>
    </UiText>
    <UiButton
      v-if="a.conversation || a.count"
      variant="link"
      size="small"
      flush
      :data-testid="a.conversation ? undefined : 'assistant-message-alongside-runs'"
      @click="open(a)"
    >
      {{ alongsideSay(a).action }}
    </UiButton>
  </Row>
</template>
