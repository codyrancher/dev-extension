<script>
// Centered empty state with optional icon, description, and actions slot.
export default {
  name: 'UiEmptyState',

  props: {
    icon: {
      type:    String,
      default: '',
    },

    title: {
      type:    String,
      default: '',
    },

    description: {
      type:    String,
      default: '',
    },

    /** Expand to fill remaining vertical flex space so the empty state centers cleanly. */
    fill: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <div
    class="ui-empty"
    :class="{ 'ui-empty--fill': fill }"
  >
    <i
      v-if="icon"
      :class="`icon ${ icon } ui-empty__icon`"
      aria-hidden="true"
    />
    <p
      v-if="title"
      class="ui-empty__title"
    >
      {{ title }}
    </p>
    <p
      v-if="description"
      class="ui-empty__desc"
    >
      {{ description }}
    </p>
    <div
      v-if="$slots.actions"
      class="ui-empty__actions"
    >
      <slot name="actions" />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-empty {
  display:         flex;
  flex-direction:  column;
  align-items:     center;
  justify-content: center;
  gap:             var(--dev-space-2);
  padding:         var(--dev-space-6) var(--dev-space-4);
  text-align:      center;

  &--fill {
    flex:       1 1 auto;
    min-height: 0;
  }

  &__icon  { font-size: 24px; color: var(--muted); }
  &__title { margin: 0; font-size: 14px; font-weight: 600; color: var(--body-text); }
  &__desc  { margin: 0; font-size: 13px; color: var(--muted); max-width: 420px; }
  &__actions { margin-top: var(--dev-space-2); display: flex; gap: var(--dev-space-2); }
}

/*
 * A phone's thumb is at the bottom of the screen, and an action centered at its words' width is a small target in the
 * middle of it (phase1-design.md 5.3). So a state that fills its space puts its actions at the bottom, full width and
 * one under another; the two auto margins split the space left, which keeps the words centered above them.
 */
@media (max-width: 760px) {
  .ui-empty--fill {
    > :first-child { margin-top: auto; }

    .ui-empty__actions {
      flex-direction: column;
      align-self:     stretch;
      margin-top:     auto;
    }
  }
}
</style>
