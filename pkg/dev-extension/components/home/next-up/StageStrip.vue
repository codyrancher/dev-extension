<script>
// One line over a stopped or stalled agent in Next up's modal: the workspace's stage and what comes
// next. The rail's stage header is part of the workspace page and cannot be hosted, and the person
// deciding what to tell the agent needs only where the work is, not the stepper.
import { Row, UiBadge, UiText } from '../../../ui';
import { stageStrip } from './next-up-views.mjs';

export default {
  name: 'NextUpStageStrip',

  components: { Row, UiBadge, UiText },

  props: {
    /** The workspace's status (workspace-status.ts): `stage`, `stageLabel`, `label`. Null draws nothing. */
    status: {
      type:    Object,
      default: null,
    },
  },

  computed: {
    strip() {
      return stageStrip(this.status);
    },
  },
};
</script>

<template>
  <Row
    v-if="strip"
    gap="2"
    align="center"
    wrap
    role="note"
    data-testid="next-up-stage-strip"
  >
    <UiBadge size="sm">
      {{ strip.stage }}
    </UiBadge>
    <UiText
      v-if="strip.note"
      size="sm"
    >
      {{ strip.note }}
    </UiText>
    <UiText
      v-if="strip.next"
      size="sm"
      tone="muted"
    >
      Next: {{ strip.next }}
    </UiText>
  </Row>
</template>
