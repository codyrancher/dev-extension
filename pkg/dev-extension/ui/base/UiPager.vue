<script>
/**
 * The product's one pagination bar, in two forms.
 *
 * A table's (DevTable, My Work's lists): First, Previous, a range label ("1 - 5 of 19"), Next, Last, in the My
 * Work table's button language, 32 on a desktop and 44 on a phone.
 *
 * A run of things gone through one at a time (`items`: review findings, threads): Previous, one numbered box per
 * item, Next, at every count (the person, 2026-11-27: "go back to the boxes for the pagination"). On a desktop the
 * boxes wrap onto further lines; on a phone they are 44 and scroll sideways inside their own row, the current one
 * kept in view, and an edge with more boxes beyond it fades out. A box says one thing, whether the item still needs you (`state`: 'todo', an outline; 'good', the done
 * tint and edge, no check), and the
 * current one is ringed, never filled, so its own state stays readable. The boxes are one tab stop: ← and → move
 * between them, Home and End go to the ends, Enter or Space shows that one.
 */
import UiIconButton from './UiIconButton.vue';

/**
 * Which ends of a row that scrolls sideways have more past them. A pixel of slack either way, because a scroll set to
 * center a box lands on fractions and a row with nothing hidden should never fade.
 */
function scrollEdges({ scrollLeft = 0, scrollWidth = 0, clientWidth = 0 } = {}) {
  const room = scrollWidth - clientWidth;

  return { start: room > 1 && scrollLeft > 1, end: room > 1 && scrollLeft < room - 1 };
}

export default {
  name: 'UiPager',

  components: { UiIconButton },

  props: {
    /** 1-based current page. */
    page: {
      type:     Number,
      required: true,
    },

    /** Total number of pages. */
    total: {
      type:     Number,
      required: true,
    },

    /** A table's range text, e.g. `1 - 5 of 19`. */
    label: {
      type:    String,
      default: '',
    },

    /**
     * One per item, gone through one at a time: `{ key, label, state: 'todo' | 'good' | '', fresh, asking, name }`.
     * `fresh` (something new since the review) and `asking` (the agent asks the person something) each put a 6px dot
     * at the box's top right; asking's wins, being the one that waits on the person.
     */
    items: {
      type:    Array,
      default: null,
    },

    /** Show First and Last (a table's). Defaults to true without items. */
    showEnds: {
      type:    Boolean,
      default: null,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /** What one item is, for the names: "finding" makes "Previous finding" and "Finding 2 of 7, to go". */
    noun: {
      type:    String,
      default: 'page',
    },

  },

  emits: ['page'],

  data() {
    return {
      /** The box holding the group's one tab stop, 0-based. */
      focusAt:   Math.max(0, this.page - 1),
      /** Where the boxes scroll (a phone), whether more of them lie past the start and past the end of the row. */
      fadeStart: false,
      fadeEnd:   false,
    };
  },

  computed: {
    hasItems() {
      return Array.isArray(this.items) && this.items.length > 0;
    },

    ends() {
      return this.showEnds === null ? !this.hasItems : this.showEnds;
    },

    text() {
      return this.label || `${ this.page } of ${ this.total }`;
    },

    Noun() {
      return `${ this.noun.charAt(0).toUpperCase() }${ this.noun.slice(1) }`;
    },

  },

  watch: {
    page(now) {
      this.focusAt = Math.max(0, now - 1);
      this.$nextTick(() => this.keepInView());
    },

    // The boxes can arrive after the pager does (items read late), and their row only exists while there are any.
    'items.length'() {
      this.$nextTick(() => this.track());
    },
  },

  mounted() {
    this.$nextTick(() => this.track());
  },

  beforeUnmount() {
    this.resized?.disconnect();
  },

  methods: {
    go(next, event) {
      const clamped = Math.max(1, Math.min(this.total, next));

      if (clamped !== this.page) {
        this.$emit('page', clamped, event);
      }
    },

    /** "Finding 2 of 7, to go, the agent asks you something, current". */
    nameOf(item, i) {
      const state = item.state === 'good' ? ', marked good' : item.state === 'todo' ? ', to go' : '';
      const asks = item.asking ? ', the agent asks you something' : '';

      return `${ this.Noun } ${ i + 1 } of ${ this.items.length }${ state }${ asks }${ item.fresh ? ', replied since your review' : '' }${ i + 1 === this.page ? ', current' : '' }`;
    },

    /** The marker group's keys: one tab stop, the arrows inside it. */
    onKey(event) {
      const last = this.items.length - 1;
      const to = { ArrowLeft: this.focusAt - 1, ArrowRight: this.focusAt + 1, Home: 0, End: last }[event.key];

      if (to === undefined) {
        return;
      }
      event.preventDefault();
      this.focusAt = Math.max(0, Math.min(last, to));
      this.$nextTick(() => this.$refs.markers?.[this.focusAt]?.focus?.());
    },

    /**
     * Watch the row's size: a pager mounted in a sheet that is still opening has no width yet, so the first
     * keepInView finds nothing to scroll, and the observer's first report (and a phone turned sideways) runs it again.
     */
    track() {
      const row = this.$refs.row || null;

      if (row !== this.observed) {
        this.resized?.disconnect();
        this.resized = null;
        this.observed = row;
        if (row && typeof ResizeObserver !== 'undefined') {
          this.resized = new ResizeObserver(() => this.keepInView());
          this.resized.observe(row);
        }
      }
      this.keepInView();
    },

    /**
     * Where the boxes scroll sideways (a phone), the current one in the middle of their row: by the row's own scroll,
     * not scrollIntoView, which would move every scroller around it too.
     */
    keepInView() {
      const row = this.$refs.row;
      const on = row?.querySelector?.('[aria-current="true"]');

      if (row && on && row.scrollWidth > row.clientWidth) {
        const r = row.getBoundingClientRect();
        const b = on.getBoundingClientRect();

        row.scrollLeft += (b.left + b.width / 2) - (r.left + r.width / 2);
      }
      this.edges();
    },

    /**
     * Which edges of the scrolling row have boxes beyond them, on every scroll and resize: a box cut at the edge
     * read as the last one, with only the › to say otherwise.
     */
    edges() {
      const { start, end } = scrollEdges(this.$refs.row || {});

      this.fadeStart = start;
      this.fadeEnd = end;
    },
  },
};
</script>

<template>
  <div
    class="ui-pager"
    :class="{ 'ui-pager--items': hasItems }"
  >
    <template v-if="!hasItems">
      <button
        v-if="ends"
        type="button"
        class="btn btn-sm role-multi-action ui-pager__btn"
        data-testid="pagination-first"
        aria-label="First page"
        :disabled="disabled || page <= 1"
        @click="go(1, $event)"
      >
        <i class="icon icon-chevron-beginning" />
      </button>
      <button
        type="button"
        class="btn btn-sm role-multi-action ui-pager__btn"
        data-testid="pagination-prev"
        aria-label="Previous page"
        :disabled="disabled || page <= 1"
        @click="go(page - 1, $event)"
      >
        <i class="icon icon-chevron-left" />
      </button>
      <span class="ui-pager__label">{{ text }}</span>
      <button
        type="button"
        class="btn btn-sm role-multi-action ui-pager__btn"
        data-testid="pagination-next"
        aria-label="Next page"
        :disabled="disabled || page >= total"
        @click="go(page + 1, $event)"
      >
        <i class="icon icon-chevron-right" />
      </button>
      <button
        v-if="ends"
        type="button"
        class="btn btn-sm role-multi-action ui-pager__btn"
        data-testid="pagination-last"
        aria-label="Last page"
        :disabled="disabled || page >= total"
        @click="go(total, $event)"
      >
        <i class="icon icon-chevron-end" />
      </button>
    </template>

    <template v-else>
      <UiIconButton
        icon="icon-chevron-left"
        tone="default"
        :aria-label="`Previous ${ noun }`"
        :disabled="disabled || page <= 1"
        data-testid="pagination-prev"
        @click="go(page - 1, $event)"
      />
      <span
        ref="row"
        class="ui-pager__markers"
        :class="{ 'ui-pager__markers--fade-start': fadeStart, 'ui-pager__markers--fade-end': fadeEnd }"
        role="group"
        :aria-label="`${ Noun }s`"
        @keydown="onKey"
        @scroll.passive="edges"
      >
        <button
          v-for="(item, idx) in items"
          :key="item.key ?? idx"
          ref="markers"
          type="button"
          class="ui-pager__marker"
          :class="[
            item.state ? `ui-pager__marker--${ item.state }` : '',
            {
              'ui-pager__marker--on':     idx + 1 === page,
              'ui-pager__marker--fresh':  !!item.fresh,
              'ui-pager__marker--asking': !!item.asking,
            },
          ]"
          :tabindex="idx === focusAt ? 0 : -1"
          :aria-current="idx + 1 === page ? 'true' : null"
          :aria-label="nameOf(item, idx)"
          v-clean-tooltip="item.name || undefined"
          :disabled="disabled"
          data-testid="pagination-marker"
          @click="go(idx + 1, $event)"
        >
          {{ item.label ?? (idx + 1) }}
        </button>
      </span>
      <UiIconButton
        icon="icon-chevron-right"
        tone="default"
        :aria-label="`Next ${ noun }`"
        :disabled="disabled || page >= total"
        data-testid="pagination-next"
        @click="go(page + 1, $event)"
      />
    </template>

    <slot name="end" />
  </div>
</template>

<style lang="scss" scoped>
.ui-pager {
  display:         flex;
  align-items:     center;
  justify-content: center;
  gap:             var(--dev-space-2);
  min-width:       0;

  &--items {
    justify-content: flex-start;
    flex:            0 1 auto;
  }

  &__btn {
    flex:            0 0 auto;
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    min-width:       32px;
    height:          32px;
    min-height:      32px;
    padding:         0 8px;
    border-radius:   var(--dev-r-ctl);
  }

  &__label {
    flex:                 0 0 auto;
    display:              inline-flex;
    align-items:          center;
    justify-content:      center;
    padding:              0 var(--dev-space-3);
    color:                var(--muted);
    font-size:            12px;
    font-variant-numeric: tabular-nums;
    white-space:          nowrap;
  }

  /* Every box, wrapping onto further lines when there are many; on a phone, one row that scrolls (below). */
  &__markers {
    display:     flex;
    flex-wrap:   wrap;
    align-items: center;
    gap:         var(--dev-space-2);
    flex:        0 1 auto;
    min-width:   0;
  }

  /* To go: an edge and the number. Marked good: the done ground and edge, no check. Current: either, ringed in its own color. */
  &__marker {
    flex:                 0 0 auto;
    position:             relative;
    display:              inline-flex;
    align-items:          center;
    justify-content:      center;
    gap:                  var(--dev-space-1);
    min-width:            28px;
    height:               28px;
    min-height:           0;
    padding:              0 var(--dev-space-3);
    border:               1px solid var(--dev-control-border);
    border-radius:        var(--dev-r-ctl);
    background:           transparent;
    color:                var(--body-text);
    font:                 inherit;
    font-size:            var(--dev-font-sm);
    line-height:          var(--dev-font-sm-lh);
    font-variant-numeric: tabular-nums;
    cursor:               pointer;

    &:hover:not(:disabled) { border-color: var(--dev-accent); }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }

    &--good {
      border-color: var(--status-done);
      background:   color-mix(in srgb, var(--status-done) var(--dev-badge-fill, 16%), var(--body-bg));
      color:        var(--status-done);
    }

    &--on {
      box-shadow:  inset 0 0 0 2px var(--dev-accent);
      font-weight: 600;
    }

    /* The current box rings in its own state's color: green when marked good (the 2px ring and the weight still say current). */
    &--good#{&}--on {
      box-shadow: inset 0 0 0 2px var(--status-done);
    }

    &--fresh::after,
    &--asking::after {
      content:       '';
      position:      absolute;
      top:           3px;
      right:         3px;
      width:         6px;
      height:        6px;
      border-radius: 50%;
      background:    var(--dev-accent);
    }

    /* A question waiting on the person outranks something new: one dot, in the asking color. */
    &--asking::after {
      background: var(--status-asking);
    }
  }

}

@media (max-width: 760px) {
  .ui-pager {
    flex-wrap: nowrap;
    gap:       var(--dev-space-3);

    &__btn {
      min-width:  44px !important;
      height:     44px !important;
      min-height: 44px !important;
      padding:    0 10px !important;
    }

    &__label {
      padding: 0 var(--dev-space-2);
    }

    /* A thumb's targets: the arrows and every box 44, the boxes one row that scrolls inside itself. */
    &--items :deep(.ui-icon-btn) {
      flex:   0 0 auto;
      width:  44px;
      height: 44px;
    }

    &__markers {
      --ui-pager-fade-start: 0px;
      --ui-pager-fade-end:   0px;

      flex:            1 1 auto;
      flex-wrap:       nowrap;
      overflow-x:      auto;
      scrollbar-width: none;
      padding:         2px;
      /*
       * An edge with more boxes past it fades out. A mask rather than a painted gradient, so the boxes fade into
       * whatever ground the pager sits on (a tracker's raised head, a dialog, the page) in either theme.
       */
      -webkit-mask-image: linear-gradient(to right, transparent, currentColor var(--ui-pager-fade-start), currentColor calc(100% - var(--ui-pager-fade-end)), transparent);
      mask-image:         linear-gradient(to right, transparent, currentColor var(--ui-pager-fade-start), currentColor calc(100% - var(--ui-pager-fade-end)), transparent);

      &::-webkit-scrollbar { display: none; }
    }

    /* One box's pitch, so the box at the edge visibly fades rather than only a sliver of the next one. */
    &__markers--fade-start { --ui-pager-fade-start: 48px; }
    &__markers--fade-end   { --ui-pager-fade-end:   48px; }

    &__marker {
      flex:       0 0 auto;
      min-width:  44px;
      height:     44px;
      min-height: 44px;
    }
  }
}
</style>
