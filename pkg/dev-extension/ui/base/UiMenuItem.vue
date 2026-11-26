<script>
// Compact, full-width, left-aligned menu or picker row for floating popovers and command lists.
export default {
  name: 'UiMenuItem',

  props: {
    to: {
      type:    [String, Object],
      default: null,
    },

    selected: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : 'button';
    },
  },
};
</script>

<template>
  <component
    :is="tag"
    :to="to || undefined"
    :type="tag === 'button' ? 'button' : undefined"
    class="ui-menu-item"
    :class="{ 'ui-menu-item--selected': selected }"
    :data-selected="selected ? 'true' : undefined"
    :disabled="tag === 'button' ? disabled : undefined"
  >
    <span
      v-if="$slots.icon"
      class="ui-menu-item__icon"
    >
      <slot name="icon" />
    </span>
    <span class="ui-menu-item__content">
      <slot />
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-menu-item {
  display:         flex;
  align-items:     center;
  gap:             8px;
  width:           100%;
  min-width:       0;
  min-height:      30px;
  margin:          0;
  padding:         5px var(--dev-space-4);
  border:          0;
  border-radius:   var(--dev-r-xs);
  background:      transparent;
  color:           var(--body-text);
  font-size:       13px;
  font-family:     inherit;
  line-height:     1.35;
  text-align:      left;
  text-decoration: none;
  box-shadow:      none;
  box-sizing:      border-box;
  cursor:          pointer;

  &__icon {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    flex:            0 0 16px;
    width:           16px;
    height:          16px;
    font-size:       15px;
    line-height:     1;

    :deep(svg) {
      width:   16px;
      height:  16px;
      display: block;
    }
  }

  &__content {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    flex:        1 1 auto;
    min-width:   0;
  }

  &:hover:not(:disabled),
  &--selected {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--body-text);
  }

  &--selected {
    color: var(--dev-accent);
  }

  &:disabled {
    opacity: 0.5;
    cursor:  default;
  }
}
</style>
