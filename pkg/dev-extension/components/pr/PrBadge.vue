<script>
// A status pill: a PR's state, a comment's status, a count. The harness's AppBadge.
import { UiBadge } from '../../ui';

const TONE_MAP = {
  neutral: 'muted',
  success: 'done',
  open:    'done',
  warning: 'attention',
  error:   'error',
  closed:  'error',
  accent:  'accent',
  merged:  'accent',
};

export default {
  name: 'PrBadge',

  components: { UiBadge },

  props: {
    /** neutral, success, warning, error, accent, open, merged, closed. */
    tone: {
      type:    String,
      default: 'neutral',
    },
    title: {
      type:    String,
      default: '',
    },
  },

  computed: {
    uiTone() {
      return TONE_MAP[this.tone] || 'muted';
    },
  },
};
</script>

<template>
  <UiBadge
    :tone="uiTone"
    size="xs"
    :title="title || undefined"
  >
    <slot />
  </UiBadge>
</template>
