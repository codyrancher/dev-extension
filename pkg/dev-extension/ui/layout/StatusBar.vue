<script>
/**
 * A status row with its controls, and a note under both when there is one: a conversation's foot, what it is doing
 * on the left and its controls on the right.
 *
 * The status takes what the controls leave and truncates; the controls keep their width. A note (`#note`: what went
 * wrong, a read that keeps failing, what a control found) is a row of its own under them, at full width and wrapped,
 * so a sentence is never squeezed into a column beside the controls. On a phone it was, one or two words a line
 * between "Working for 2m 34s · Stop" and the cursor and "mine" buttons (2026-12-03).
 */
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'StatusBar',

  props: {
    /** A step on the space scale between the status and the controls, and between the row and the note. */
    gap: {
      type:      [String, Number],
      default:   2,
      validator: (v) => SPACE.includes(Number(v)),
    },

    /** Stack controls full-width underneath the status on phone (<= 760px). */
    stackNarrow: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    gapStyle() {
      return { '--ui-status-bar-gap': spaceVar(this.gap) };
    },
  },
};
</script>

<template>
  <div
    class="ui-status-bar"
    :class="{ 'ui-status-bar--stack-narrow': stackNarrow }"
    :style="gapStyle"
  >
    <div class="ui-status-bar__row">
      <div class="ui-status-bar__status">
        <slot />
      </div>
      <div
        v-if="$slots.controls"
        class="ui-status-bar__controls"
      >
        <slot name="controls" />
      </div>
    </div>
    <div
      v-if="$slots.note"
      class="ui-status-bar__note"
    >
      <slot name="note" />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-status-bar {
  display: flex;
  flex-direction: column;
  gap: var(--ui-status-bar-gap);
  min-width: 0;

  &__row {
    display: flex;
    align-items: center;
    gap: var(--ui-status-bar-gap);
    min-width: 0;
  }

  // Empty, it still takes the room, so the controls stay at the right edge.
  &__status {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
  }

  &__controls {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: flex-end;
  }

  &__note {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  @media (max-width: 760px) {
    &--stack-narrow &__row {
      flex-direction: column;
      align-items:    stretch;
    }

    &--stack-narrow &__controls {
      width:           100%;
      justify-content: stretch;
    }
  }
}
</style>
