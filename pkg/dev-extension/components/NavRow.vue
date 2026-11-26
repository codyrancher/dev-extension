<script>
// One row of the nav: a status dot, a name with a line under it, and whatever goes on the end.
//
// Two lists in this product draw rows of this shape - the workspaces and the Ranchers - and
// they were two different shapes: different heights, different insets, the dot in a slot of one
// width here and no slot at all there. A row that is two pixels shorter than the row above it
// is a difference nobody can name and everybody sees, so the shape is one component and the
// numbers it uses are tokens (--dev-row, --dev-row-tall, --dev-row-glyph) rather than this
// file's own opinion.
//
// `tall` is about the second line rather than about the content: a row that will have a detail
// line keeps the height for it from the moment it appears, so the name does not jump down when
// the status finally loads.
import { UiNavItem } from '../ui';

export default {
  name: 'NavRow',

  components: { UiNavItem },

  props: {
    /** What the row is: a div, or a link/button when the whole row is pressable. */
    tag: {
      type:    String,
      default: 'div',
    },
    /** Passed through when `tag` is a router-link. */
    to: {
      type:    [String, Object],
      default: null,
    },
    /** Keep the height for a second line, whether or not there is one yet. */
    tall: {
      type:    Boolean,
      default: false,
    },
    /** Drawn as the current row. */
    current: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <UiNavItem
    :as="tag"
    :to="to"
    :tall="tall"
    :current="current"
  >
    <template
      v-if="$slots.glyph"
      #glyph
    >
      <slot name="glyph" />
    </template>
    <template #name>
      <slot name="name" />
    </template>
    <template
      v-if="tall || $slots.detail"
      #detail
    >
      <slot name="detail" />
    </template>
    <template
      v-if="$slots.trail"
      #trail
    >
      <slot name="trail" />
    </template>
  </UiNavItem>
</template>
