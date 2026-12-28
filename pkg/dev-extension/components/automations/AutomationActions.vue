<script>
/** What can be done to one automation, one split button with Edit on its face, and beside it what the last press came to. */
import { Row, UiSplitButton, UiText } from '../../ui';

export default {
  name: 'AutomationActions',

  components: { Row, UiSplitButton, UiText },

  props: {
    row: {
      type:     Object,
      required: true,
    },
    /** What a press on it came to, `{ tone, text }`: under way, done, or the error, which stays until the next press. */
    said: {
      type:    Object,
      default: null,
    },
    block: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['pick'],

  computed: {
    menu() {
      const busy = this.said?.tone === 'muted';
      const on = this.row.def.enabled !== false;

      return [
        // Its waiting run (automation-words.mjs runLine).
        ...(this.row.inLine ? [{ id: 'take-out', label: 'Take it out of line', disabled: busy }] : []),
        {
          id: 'run', label: 'Run now', icon: 'play', disabled: busy
        },
        {
          id: 'toggle', label: on ? 'Disable' : 'Enable', icon: on ? 'stop' : 'check', disabled: busy
        },
        { divider: true },
        {
          id: 'delete', label: 'Delete', icon: 'trash', danger: true, disabled: busy
        },
      ];
    },
  },
};
</script>

<template>
  <Row
    justify="end"
    align="center"
    gap="2"
    :wrap="block"
  >
    <UiText
      v-if="said"
      size="xs"
      :tone="said.tone"
      :role="said.tone === 'error' ? 'alert' : 'status'"
      :data-testid="said.tone === 'error' ? 'automation-run-error' : 'automation-run-state'"
    >
      {{ said.text }}
    </UiText>
    <UiSplitButton
      variant="secondary"
      small
      :block="block"
      :options="[{ id: 'edit', label: 'Edit' }]"
      :menu="menu"
      :label="`Edit ${ row.name }`"
      :menu-title="row.name"
      :more-label="`More for ${ row.name }`"
      testid="automation-actions"
      @pick="$emit('pick', $event)"
    >
      Edit
    </UiSplitButton>
  </Row>
</template>
