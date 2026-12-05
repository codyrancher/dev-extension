<script>
// Hairline divider on the token border color.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiDivider',

  props: {
    orientation: {
      type:      String,
      default:   'horizontal',
      validator: (v) => ['horizontal', 'vertical'].includes(v),
    },

    space: {
      type:      [String, Number],
      default:   0,
      validator: (v) => Number(v) === 0 || SPACE.includes(Number(v)),
    },

    /** `accent`: a rule that marks a place (a conversation's "New" divider), in the accent. */
    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'accent'].includes(v),
    },

    /**
     * Words on the rule, between two lines ("New since your review"): a separator a screen reader names. Horizontal
     * only.
     */
    label: {
      type:    String,
      default: '',
    },
  },

  computed: {
    dividerStyle() {
      if (!Number(this.space)) {
        return {};
      }
      const s = spaceVar(this.space);

      return this.orientation === 'vertical'
        ? { marginLeft: s, marginRight: s }
        : { marginTop: s, marginBottom: s };
    },
  },
};
</script>

<template>
  <div
    v-if="label && orientation === 'horizontal'"
    class="ui-divider-labeled"
    :class="`ui-divider-labeled--tone-${ tone }`"
    role="separator"
    :aria-label="label"
    :style="dividerStyle"
  >
    <span aria-hidden="true">{{ label }}</span>
  </div>
  <hr
    v-else
    class="ui-divider"
    :class="[`ui-divider--${ orientation }`, `ui-divider--tone-${ tone }`]"
    :style="dividerStyle"
  >
</template>

<style lang="scss" scoped>
.ui-divider {
  border:     none;
  margin:     0;
  flex:       0 0 auto;
  background: var(--dev-card-border);

  &--horizontal {
    width:  100%;
    height: 1px;
  }

  &--vertical {
    width:      1px;
    min-height: 16px;
    align-self: stretch;
  }

  &--tone-accent {
    background: var(--dev-accent);
  }
}

/* A rule with words on it: a line, the words, a line, the words in the rule's color. */
.ui-divider-labeled {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-2);
  width:       100%;
  color:       var(--muted);
  font-size:   var(--dev-font-xs, 12px);
  font-weight: 600;
  white-space: nowrap;

  &::before,
  &::after {
    content:    '';
    flex:       1 1 0;
    height:     1px;
    background: var(--dev-card-border);
  }

  &--tone-accent {
    color: var(--dev-accent);

    &::before,
    &::after { background: var(--dev-accent); }
  }
}
</style>
