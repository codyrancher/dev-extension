<script>
// The YAML an App renders to, one block a file with its name over it: on an App's page, an Installation's and its form.
import {
  Stack, UiCode, UiText,
} from '../ui';

export default {
  name: 'RenderedFiles',

  components: { Stack, UiCode, UiText },

  props: {
    /** `{ name, content }` per file. */
    files: {
      type:     Array,
      required: true,
    },
  },
};
</script>

<template>
  <Stack gap="4">
    <Stack
      v-for="file in files"
      :key="file.name"
      gap="1"
    >
      <UiText
        size="sm"
        mono
      >
        {{ file.name }}
      </UiText>
      <UiCode
        block
        :copy="file.content || ''"
        :copy-label="`Copy ${ file.name }`"
      >
        {{ file.content }}
      </UiCode>
    </Stack>
  </Stack>
</template>
