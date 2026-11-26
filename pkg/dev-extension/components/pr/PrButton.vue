<script>
// The review panel's button: the harness's AppButton, in Rancher's colours.
import { UiButton } from '../../ui';

const VARIANT_MAP = {
  primary: 'primary',
  ghost:   'tertiary',
  default: 'secondary',
  danger:  'secondary',
  accent:  'secondary',
  success: 'secondary',
};

const SIZE_MAP = {
  mini: 'small',
  sm:   'small',
  md:   'medium',
};

export default {
  name: 'PrButton',

  components: { UiButton },

  props: {
    /** What the button means: default, primary, danger, ghost, accent, success. */
    variant: {
      type:    String,
      default: 'default',
    },
    /** The row it sits in: mini, sm, md. */
    size: {
      type:    String,
      default: 'md',
    },
    disabled: {
      type:    Boolean,
      default: false,
    },
    /** Its action is under way: a spinner, and no second press. */
    waiting: {
      type:    Boolean,
      default: false,
    },
    title: {
      type:    String,
      default: '',
    },
    type: {
      type:    String,
      default: 'button',
    },
  },

  computed: {
    uiVariant() {
      return VARIANT_MAP[this.variant] || 'secondary';
    },
    uiSize() {
      return SIZE_MAP[this.size] || 'medium';
    },
  },
};
</script>

<template>
  <UiButton
    :type="type"
    :variant="uiVariant"
    :size="uiSize"
    :left-icon="waiting ? 'spinner' : ''"
    :disabled="disabled || waiting"
    :aria-busy="waiting ? 'true' : undefined"
    :title="title || undefined"
  >
    <slot />
  </UiButton>
</template>
