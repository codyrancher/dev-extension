<script>
// Standard action button wrapping Rancher's RcButton.
import { RcButton } from '@components/RcButton';

export default {
  name: 'UiButton',

  components: { RcButton },

  props: {
    variant: {
      type:      String,
      default:   'secondary',
      validator: (v) => ['primary', 'secondary', 'tertiary', 'link'].includes(v),
    },

    size: {
      type:      String,
      default:   'medium',
      validator: (v) => ['small', 'medium', 'large'].includes(v),
    },

    leftIcon: {
      type:    String,
      default: '',
    },

    rightIcon: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /** Optional minimum button width (e.g. '150px') for uniform action rows. */
    minWidth: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <RcButton
    class="ui-button"
    :class="{ 'ui-button--uniform': !!minWidth }"
    :style="minWidth ? { minWidth } : undefined"
    :variant="variant"
    :size="size"
    :left-icon="leftIcon || undefined"
    :right-icon="rightIcon || undefined"
    :disabled="disabled"
    v-bind="$attrs"
  >
    <slot />
  </RcButton>
</template>

<style lang="scss" scoped>
.ui-button--uniform {
  justify-content: center;
  text-align:      center;
  height:          36px;
  white-space:     nowrap;
}

@media (max-width: 760px) {
  .ui-button--uniform {
    width:     100%;
    min-width: 0 !important;
  }
}
</style>
