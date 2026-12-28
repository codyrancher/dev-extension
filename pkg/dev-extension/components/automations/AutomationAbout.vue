<script>
/** What an automation does, its description or else its first words, and what sets it off. */
import { Stack, UiText } from '../../ui';

export default {
  name: 'AutomationAbout',

  components: { Stack, UiText },

  props: {
    row: {
      type:     Object,
      required: true,
    },
  },
};
</script>

<template>
  <Stack gap="1">
    <UiText
      :size="row.def.description ? 'sm' : 'xs'"
      :mono="!row.def.description"
    >
      {{ row.def.description || row.does }}
    </UiText>
    <UiText
      v-for="w in row.triggers"
      :key="w"
      size="xs"
      tone="muted"
    >
      {{ w }}
    </UiText>
  </Stack>
</template>
