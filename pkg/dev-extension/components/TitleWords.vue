<script>
// A pull request's or an issue's title as GitHub draws one: what is between backticks is inline code.
import { UiCode } from '../ui';

export default {
  name: 'TitleWords',

  components: { UiCode },

  props: {
    text: {
      type:    String,
      default: '',
    },
  },

  computed: {
    /** Plain text and code by turns, plain first. */
    parts() {
      return this.text.split(/`([^`]+)`/);
    },
  },
};
</script>

<template>
  <template
    v-for="(part, i) in parts"
    :key="i"
  >
    <UiCode v-if="i % 2">
      {{ part }}
    </UiCode>
    <template v-else>
      {{ part }}
    </template>
  </template>
</template>
