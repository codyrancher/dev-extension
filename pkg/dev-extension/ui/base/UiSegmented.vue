<script>
// A compact switch between two or three views of one thing: one control whose segments are joined, the one on show
// pressed. A conversation's Terminal and Chat, in the header of whatever shows the conversation.
//
// It looks like the chips it replaced: 24 tall, 11px words, the control's edge, and the selected tint with the accent
// for the one on show. At 760 and under every segment is a 44px square target at least, and draws its `short` words
// when it has some, so a phone's header keeps its room for the title. It holds no state: the caller says which is on
// show and hears which was pressed.
export default {
  name: 'UiSegmented',

  props: {
    /** The view on show, by id. */
    modelValue: {
      type:    String,
      default: '',
    },

    /** `{ id, label, short?, title? }` per view: `short` is drawn at a phone's width, `title` is its name and hover text. */
    options: {
      type:    Array,
      default: () => [],
    },

    /** What the segments switch between, for a screen reader ("Show the conversation as"). */
    label: {
      type:    String,
      default: '',
    },

    /** A test id for the control, and `<id>-<option id>` for each segment. */
    testid: {
      type:    String,
      default: '',
    },
  },

  emits: ['update:modelValue'],

  methods: {
    pick(id) {
      if (id !== this.modelValue) {
        this.$emit('update:modelValue', id);
      }
    },
  },
};
</script>

<template>
  <div
    class="ui-segmented"
    role="group"
    :aria-label="label || null"
    :data-testid="testid || null"
  >
    <button
      v-for="o in options"
      :key="o.id"
      type="button"
      class="ui-segmented__seg"
      :class="{ 'ui-segmented__seg--on': o.id === modelValue }"
      :aria-pressed="o.id === modelValue ? 'true' : 'false'"
      :aria-label="o.title || o.label"
      :data-testid="testid ? `${ testid }-${ o.id }` : null"
      v-clean-tooltip="o.title || undefined"
      @click="pick(o.id)"
    >
      <span
        class="ui-segmented__words"
        :class="{ 'ui-segmented__words--long': !!o.short }"
        aria-hidden="true"
      >{{ o.label }}</span>
      <span
        v-if="o.short"
        class="ui-segmented__words ui-segmented__words--short"
        aria-hidden="true"
      >{{ o.short }}</span>
    </button>
  </div>
</template>

<style lang="scss" scoped>
.ui-segmented {
  display:       inline-flex;
  flex:          0 0 auto;
  align-items:   stretch;
  // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11), as a chip's.
  border:        1px solid var(--dev-control-border);
  border-radius: var(--dev-r-ctl);
  overflow:      hidden;

  &__seg {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    min-height:      22px;
    margin:          0;
    padding:         0 7px;
    border:          0;
    border-radius:   0;
    background:      transparent;
    color:           var(--body-text);
    font:            inherit;
    font-size:       11px;
    font-weight:     500;
    line-height:     1.3;
    white-space:     nowrap;
    cursor:          pointer;

    & + & { border-left: 1px solid var(--dev-control-border); }

    @media (hover: hover) {
      &:hover:not(.ui-segmented__seg--on) {
        background: var(--default-hover-bg, var(--sortable-table-header-bg));
      }
    }

    &:focus-visible {
      outline:        2px solid var(--dev-accent);
      outline-offset: -2px;
    }

    // On show: the selected tint and the accent, as a selected chip.
    &--on {
      background:  var(--dev-tint-selected);
      color:       var(--dev-accent);
      font-weight: 600;
      cursor:      default;
    }
  }

  &__words--short { display: none; }

  // A phone: every segment a 44px square target at least, with the short words where there are some.
  @media (max-width: 760px) {
    &__seg {
      min-width:  44px;
      min-height: 44px;
      font-size:  14px;
    }

    &__words--long { display: none; }
    &__words--short { display: inline; }
  }
}
</style>
