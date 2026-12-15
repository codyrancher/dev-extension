<script>
// A compact switch between two or three views of one thing: one control whose segments are joined, the one on show
// pressed. A conversation's Terminal and Chat, in the header of whatever shows the conversation.
//
// It looks like the chips it replaced: 24 tall, 11px words, the control's edge, and the selected tint with the accent
// for the one on show. At 760 and under every segment is a 44px square target at least, and draws its `short` words
// when it has some, so a phone's header keeps its room for the title. It holds no state: the caller says which is on
// show and hears which was pressed.
//
// A segment may carry a `count`, drawn after its words as a tab's is (UiTabBar), and then named "Yours, 4" with its
// `title` the hover text; a count of null draws none (still being read). `fill` takes the row's width and shares it
// equally between the segments, which a phone draws 44 tall: a pull request's Needs you, Yours and All.
export default {
  name: 'UiSegmented',

  props: {
    /** The view on show, by id. */
    modelValue: {
      type:    String,
      default: '',
    },

    /**
     * `{ id, label, short?, title?, count? }` per view: `short` is drawn at a phone's width, `title` is its name and hover
     * text, or with a `count` key its hover text alone, the name being "label, count".
     */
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

    /** The row's whole width, the segments sharing it equally; 44 tall at 760 and under. */
    fill: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue'],

  methods: {
    pick(id) {
      if (id !== this.modelValue) {
        this.$emit('update:modelValue', id);
      }
    },

    hasCount(o) {
      return o.count !== undefined && o.count !== null && o.count !== '';
    },

    /** A segment's name: "Yours, 4" when it counts something, else its title or words, as before counts. */
    nameOf(o) {
      if (!('count' in o)) {
        return o.title || o.label;
      }

      return this.hasCount(o) ? `${ o.label }, ${ o.count }` : o.label;
    },
  },
};
</script>

<template>
  <div
    class="ui-segmented"
    :class="{ 'ui-segmented--fill': fill }"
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
      :aria-label="nameOf(o)"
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
      <span
        v-if="hasCount(o)"
        class="ui-segmented__count"
        aria-hidden="true"
      >{{ o.count }}</span>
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

  // A count after the words, on a faint fill of the text color, as a tab's count is drawn (UiTabBar).
  &__count {
    min-width:     16px;
    margin-left:   var(--dev-space-1);
    padding:       0 5px;
    border-radius: 8px;
    background:    color-mix(in srgb, var(--body-text) 9%, transparent);
    color:         var(--body-text);
    font-size:     10px;
    font-weight:   600;
    line-height:   16px;
    text-align:    center;
  }

  &__seg--on &__count {
    background: color-mix(in srgb, var(--dev-accent) 16%, transparent);
    color:      var(--dev-accent);
  }

  // `fill`: the row's width, every segment an equal share of it.
  &--fill {
    display: flex;
    flex:    1 1 auto;
    width:   100%;
  }

  &--fill &__seg {
    flex:       1 1 0;
    min-width:  0;
    min-height: 24px;
    padding:    0 var(--dev-space-3);
    font-size:  12px;
  }

  // A phone: every segment a 44px square target at least, with the short words where there are some.
  @media (max-width: 760px) {
    &__seg {
      min-width:  44px;
      min-height: 44px;
      font-size:  14px;
    }

    &__words--long { display: none; }
    &__words--short { display: inline; }

    &--fill &__seg {
      min-width:  0;
      min-height: 44px;
      font-size:  14px;
    }

    &__count {
      min-width:   20px;
      font-size:   12px;
      line-height: 20px;
    }
  }
}
</style>
