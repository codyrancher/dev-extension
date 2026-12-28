<script>
// The heading over a column of rows: a glyph and the section's name.
import { UiIcon, UiNavItem, UiText } from '../ui';

export default {
  name: 'NavHead',

  components: { UiIcon, UiNavItem, UiText },

  props: {
    label: {
      type:     String,
      required: true,
    },
    /** The glyph, from Rancher's icon font. */
    icon: {
      type:     String,
      required: true,
    },
  },
};
</script>

<template>
  <UiNavItem
    as="div"
    compact
  >
    <template #glyph>
      <UiIcon
        :name="icon"
        size="sm"
        tone="accent"
      />
    </template>
    <template #name>
      <UiText
        size="xs"
        weight="semibold"
        uppercase
        truncate
      >
        {{ label }}
      </UiText>
    </template>
  </UiNavItem>
</template>
