<script>
// Alert banner wrapping Rancher's Banner component.
import { Banner } from '@components/Banner';

export default {
  name: 'UiBanner',

  components: { Banner },

  props: {
    color: {
      type:      String,
      default:   'info',
      validator: (v) => ['info', 'success', 'warning', 'error'].includes(v),
    },

    label: {
      type:    String,
      default: '',
    },

    closable: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['close'],
};
</script>

<template>
  <Banner
    :color="color"
    :label="label"
    :closable="closable"
    @close="$emit('close')"
  >
    <slot />
  </Banner>
</template>
