<script>
// Full-area loading state wrapping Rancher's Loading component.
import Loading from '@shell/components/Loading';

export default {
  name: 'UiLoading',

  components: { Loading },

  props: {
    label: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <Loading :label="label || undefined" />
</template>
