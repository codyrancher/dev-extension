<script>
// Borderless navigation/list row primitive with glyph, name, optional detail line, and trailing slot.
export default {
  name: 'UiNavItem',

  props: {
    as: {
      type:      String,
      default:   'div',
      validator: (v) => ['div', 'button', 'router-link'].includes(v),
    },

    to: {
      type:    [String, Object],
      default: null,
    },

    tall: {
      type:    Boolean,
      default: false,
    },

    current: {
      type:    Boolean,
      default: false,
    },

    /** Shows something on hover or focus (a hover card): lit under the pointer, with a focus ring. */
    hint: {
      type:    Boolean,
      default: false,
    },

    /** A heading's height rather than a row's, so a section's name sits close to what is under it. */
    compact: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : this.as;
    },
  },
};
</script>

<template>
  <component
    :is="tag"
    :to="to || undefined"
    :type="tag === 'button' ? 'button' : undefined"
    class="ui-nav-item"
    :class="{
      'ui-nav-item--tall': tall,
      'ui-nav-item--compact': compact,
      'ui-nav-item--current': current,
      'ui-nav-item--hint': hint,
      'ui-nav-item--interactive': tag === 'button' || tag === 'router-link',
    }"
  >
    <span
      v-if="$slots.glyph"
      class="ui-nav-item__glyph"
    >
      <slot name="glyph" />
    </span>
    <span class="ui-nav-item__body">
      <span class="ui-nav-item__name">
        <slot name="name" />
      </span>
      <span
        v-if="$slots.detail"
        class="ui-nav-item__detail"
      >
        <slot name="detail" />
      </span>
    </span>
    <span
      v-if="$slots.trail"
      class="ui-nav-item__trail"
    >
      <slot name="trail" />
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-nav-item {
  display:         flex;
  align-items:     center;
  gap:             var(--dev-nav-gap, var(--dev-space-2));
  flex:            0 0 auto;
  width:           100%;
  min-width:       0;
  min-height:      var(--dev-row, 32px);
  padding:         4px var(--dev-nav-pad-r, 12px) 4px var(--dev-nav-pad-l, 16px);
  border:          none;
  border-radius:   0;
  background:      transparent;
  color:           var(--body-text);
  font-family:     inherit;
  font-size:       14px;
  line-height:     1.25;
  text-align:      left;
  text-decoration: none;
  box-sizing:      border-box;

  // Two lines, close together: the name and its status line are one thing, and the rows of a
  // long list read as a list rather than as a column of separate blocks.
  &--tall {
    min-height:     var(--dev-row-tall, 36px);
    padding-top:    2px;
    padding-bottom: 2px;
  }

  &--compact {
    min-height:     var(--dev-row-compact, 24px);
    padding-top:    2px;
    padding-bottom: 2px;
  }

  &--interactive {
    cursor: pointer;

    &:hover {
      background: var(--nav-hover, var(--accent-btn));
    }
  }

  &--hint {
    &:hover {
      background: var(--nav-hover, var(--accent-btn));
    }

    &:focus-visible {
      outline:        2px solid var(--primary);
      outline-offset: -2px;
    }
  }

  &--current {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--body-text);

    .ui-nav-item__name {
      font-weight: 600;
    }
  }

  &__glyph {
    flex:            0 0 auto;
    width:           var(--dev-row-glyph, 16px);
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
  }

  &__body {
    flex:           1 1 auto;
    min-width:      0;
    display:        flex;
    flex-direction: column;
    gap:            1px;
  }

  &__name {
    display:       block;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    color:         var(--body-text);
  }

  &__detail {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    min-width:   0;
    min-height:  15px;
    font-size:   11px;
    line-height: 1.3;
    color:       var(--muted);
    overflow:    hidden;
  }

  &__trail {
    flex:        0 0 auto;
    display:     inline-flex;
    align-items: center;
    gap:         var(--dev-space-1);
  }
}

@media (max-width: 760px) {
  .ui-nav-item {
    min-height: 44px;

    &__name {
      white-space: normal;
      max-height:  2.7em;
      line-height: 1.3;
    }
  }
}
</style>
