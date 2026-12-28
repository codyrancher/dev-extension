<script>
/**
 * The index of what needs the person in a list they scroll (a pull request's Conversation tab, 2026-12-05): one box per
 * item, every box in sight, each saying its state with a glyph as well as a color (○ to go, ✓ marked good, ● new
 * comments, ↩ needs a reply, – skipped, on the canonical --status-* palette), the current one ringed.
 *
 * Two forms of one strip:
 * - the grid (the default), at the top of the list: a summary line over the boxes, ‹ and › at its right end, and the
 *   boxes wrapping into rows. Nothing ever scrolls sideways or is clipped; on a phone the boxes are 44 and seven fit a
 *   row at 390.
 * - `condensed`, for a sticky bar once the grid has scrolled away: ‹, one segment per item colored by its state (the
 *   current one taller) filling the row, and › (the person, 2026-12-05: "just have the pagination fill the row"; where
 *   the current one is, "Item 10 of 20, thread, new comments", is the bar's name for a screen reader). Pressing the
 *   bar opens the whole grid under it; picking a box closes it. A segment is a few pixels at any count, so 25 or 60
 *   items still fit.
 *
 * The boxes are one tab stop: ← and → move between them, Home and End go to the ends, Enter or Space goes to that one.
 * `go` is emitted with the item's index (and the event); the host scrolls to it and says where `current` is now.
 *
 * Whose an item is (the person, 2026-12-11: "difficult to quickly see which are my comments"): a box in a thread the
 * person is in (`own`) has its number underlined, and the summary's own parts (`summaryParts`, "3 yours") are underlined
 * the same way, so the line is the legend. A box that wants a look pulses rather than wearing a corner dot (the person:
 * no dots): one whose agent asks something (`asking`) until it is answered, one with new comments (`fresh`) until it has
 * been current once.
 */
import UiIconButton from './UiIconButton.vue';
import { openSuggestions } from '../../components/layers';
import {
  stripState, boxName, stripBarName,
} from '../attention-strip.mjs';

export default {
  name: 'UiAttentionStrip',

  components: { UiIconButton },

  props: {
    /**
     * One per item: `{ key, label, state, kind, name, fresh, asking, own }`, `state` one of attention-strip.mjs's
     * STRIP_STATES ('todo', 'good', 'new', 'reply', 'skipped', and a thread's since-review 'replied', 'mentioned',
     * 'changed', 'resolved', 'untouched').
     */
    items: {
      type:    Array,
      default: () => [],
    },

    /** The item in view, 0-based; -1 for none. */
    current: {
      type:    Number,
      default: -1,
    },

    /** The line over the grid ("4 of 6 marked good · 2 new"), and the condensed bar's for a screen reader. */
    summary: {
      type:    String,
      default: '',
    },

    /** The line in parts, `[{ text, own }]`, the `own` ones underlined as an own box's number is; over `summary`. */
    summaryParts: {
      type:    Array,
      default: null,
    },

    /** The one-row form, for a sticky bar. */
    condensed: {
      type:    Boolean,
      default: false,
    },

    /** The group's name for a screen reader. */
    label: {
      type:    String,
      default: 'What needs you',
    },

    /** Which view the items are, when it is not the default: the condensed bar's name starts with it ("Your threads"). */
    view: {
      type:    String,
      default: '',
    },
  },

  emits: ['go'],

  data() {
    return {
      /** The condensed bar's grid, opened by a press on the bar. */
      open:    false,
      /** The box holding the group's one tab stop. */
      focusAt: Math.max(0, this.current),
      /** The boxes that have been current, by key: a fresh one stops pulsing once it has. */
      seen:    {},
    };
  },

  computed: {
    boxes() {
      return this.items.map((item, i) => ({
        ...item,
        look: stripState(item.state),
        name: boxName(item, i, this.items.length, this.current),
      }));
    },

    barName() {
      return stripBarName(this.items, this.current, this.summary, this.view);
    },

    /** The summary as parts: its own, else the whole line as one. */
    parts() {
      return this.summaryParts?.length ? this.summaryParts : [{ text: this.summary }];
    },

    gridShown() {
      return !this.condensed || this.open;
    },

    /** The box Tab reaches: a list that got shorter still has one. */
    tabAt() {
      return Math.min(this.focusAt, this.items.length - 1);
    },
  },

  watch: {
    current: {
      immediate: true,
      handler(now) {
        this.focusAt = Math.max(0, now);
        const key = this.items[now]?.key ?? now;

        if (now >= 0 && !this.seen[key]) {
          this.seen = { ...this.seen, [key]: true };
        }
      },
    },

    condensed() {
      this.open = false;
    },

    open(now) {
      this.closeLayer?.();
      this.closeLayer = now ? openSuggestions(() => {
        this.open = false;
        this.$nextTick(() => this.$refs.bar?.focus?.());
      }) : null;
    },
  },

  beforeUnmount() {
    this.closeLayer?.();
  },

  methods: {
    /** Whether a box pulses: its agent asks something, or it has new comments and has not been current yet. */
    pulses(b) {
      return !!b.asking || (!!b.fresh && !this.seen[b.key ?? -1]);
    },

    go(i, event) {
      if (i < 0 || i >= this.items.length) {
        return;
      }
      this.open = false;
      this.$emit('go', i, event);
    },

    step(by, event) {
      const at = this.current < 0 ? (by > 0 ? -1 : this.items.length) : this.current;

      this.go(Math.max(0, Math.min(this.items.length - 1, at + by)), event);
    },

    onKey(event) {
      const last = this.items.length - 1;
      const to = {
        ArrowLeft: this.focusAt - 1, ArrowRight: this.focusAt + 1, Home: 0, End: last,
      }[event.key];

      if (to === undefined) {
        return;
      }
      event.preventDefault();
      this.focusAt = Math.max(0, Math.min(last, to));
      this.$nextTick(() => this.$refs.box?.[this.focusAt]?.focus?.());
    },

    toggle() {
      this.open = !this.open;
      if (this.open) {
        this.$nextTick(() => this.$refs.box?.[Math.max(0, this.current)]?.focus?.());
      }
    },
  },
};
</script>

<template>
  <div
    class="ui-strip"
    :class="{ 'ui-strip--condensed': condensed }"
    data-testid="attention-strip"
  >
    <div
      v-if="!condensed"
      class="ui-strip__head"
    >
      <span
        class="ui-strip__summary"
        data-testid="attention-strip-summary"
      ><span
        v-for="(p, k) in parts"
        :key="k"
        :class="{ 'ui-strip__own': !!p.own }"
      >{{ p.text }}</span></span>
      <span class="ui-strip__arrows">
        <UiIconButton
          icon="icon-chevron-left"
          tone="default"
          aria-label="Previous item"
          :disabled="!items.length || current === 0"
          data-testid="attention-strip-prev"
          @click="step(-1, $event)"
        />
        <UiIconButton
          icon="icon-chevron-right"
          tone="default"
          aria-label="Next item"
          :disabled="!items.length || current === items.length - 1"
          data-testid="attention-strip-next"
          @click="step(1, $event)"
        />
      </span>
    </div>
    <div
      v-else
      class="ui-strip__row"
    >
      <UiIconButton
        icon="icon-chevron-left"
        tone="default"
        aria-label="Previous item"
        :disabled="!items.length || current === 0"
        data-testid="attention-strip-prev"
        @click="step(-1, $event)"
      />
      <button
        ref="bar"
        type="button"
        class="ui-strip__bar"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-label="barName"
        data-testid="attention-strip-bar"
        @click="toggle"
      >
        <span
          v-for="(b, i) in boxes"
          :key="b.key ?? i"
          class="ui-strip__seg"
          :class="[`ui-strip__seg--${ b.look.tone }`, { 'ui-strip__seg--current': i === current }]"
        />
      </button>
      <UiIconButton
        icon="icon-chevron-right"
        tone="default"
        aria-label="Next item"
        :disabled="!items.length || current === items.length - 1"
        data-testid="attention-strip-next"
        @click="step(1, $event)"
      />
    </div>
    <div
      v-if="gridShown && items.length"
      class="ui-strip__grid"
      role="group"
      :aria-label="label"
      @keydown="onKey"
    >
      <button
        v-for="(b, i) in boxes"
        :key="b.key ?? i"
        ref="box"
        type="button"
        class="ui-strip__box"
        :class="[`ui-strip__box--${ b.look.tone }`, { 'ui-strip__box--current': i === current, 'ui-strip__box--own': !!b.own, 'ui-strip__box--pulse': pulses(b), 'ui-strip__box--asking': !!b.asking }]"
        :tabindex="i === tabAt ? 0 : -1"
        :aria-current="i === current ? 'true' : null"
        :aria-label="b.name"
        :data-state="b.state"
        data-testid="attention-strip-box"
        @click="go(i, $event)"
      >
        <span
          class="ui-strip__glyph"
          aria-hidden="true"
        >{{ b.look.glyph }}</span>
        <span class="ui-strip__num">{{ b.label ?? (i + 1) }}</span>
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-strip {
  --ui-strip-box: 32px;

  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);
  min-width:      0;
  width:          100%;

  &__head,
  &__row {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    min-width:   0;
  }

  &__summary {
    flex:        1 1 auto;
    min-width:   0;
    font-size:   var(--dev-font-sm);
    line-height: var(--dev-font-sm-lh);
    font-weight: 600;
    color:       var(--body-text);
  }

  &__arrows {
    display:     inline-flex;
    flex:        0 0 auto;
    gap:         var(--dev-space-1);
  }

  /*
   * Every box in sight: as many columns as fit, never a sideways scroll, never a box cut at the edge. The padding is
   * the current box's ring (2px, 1px out), which a clipping parent flush with the grid would otherwise cut.
   */
  &__grid {
    display:               grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap:                   6px;
    min-width:             0;
    padding:               3px;
  }

  &__box {
    position:             relative;
    display:              inline-flex;
    align-items:          center;
    justify-content:      center;
    gap:                  3px;
    min-width:            0;
    height:               var(--ui-strip-box);
    padding:              0 4px;
    border:               1px solid var(--ui-strip-tone);
    border-radius:        var(--dev-r-ctl);
    background:           color-mix(in srgb, var(--ui-strip-tone) 14%, var(--body-bg));
    color:                var(--body-text);
    font:                 inherit;
    font-size:            var(--dev-font-sm);
    line-height:          1;
    font-variant-numeric: tabular-nums;
    cursor:               pointer;

    &:hover { background: color-mix(in srgb, var(--ui-strip-tone) 26%, var(--body-bg)); }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }

    /* The one in view: a 2px ring outside the box, in the text color, so its own state's color still reads. */
    &--current {
      outline:        2px solid var(--body-text);
      outline-offset: 1px;
      font-weight:    600;
    }

    /*
     * Wanting a look: a halo of the info color (the asking color while the agent asks something) breathing around the
     * box, never its opacity, so its number keeps its contrast in every frame. Held still for reduced motion.
     */
    &--pulse {
      --ui-strip-pulse: var(--status-info);

      animation: ui-strip-pulse 2.4s ease-in-out infinite;
    }

    &--asking { --ui-strip-pulse: var(--status-asking); }
  }

  /* A thread the person is in: its number underlined, as the summary's own words are. */
  &__box--own &__num,
  &__own {
    text-decoration-line:      underline;
    text-decoration-color:     var(--body-text);
    text-decoration-thickness: 2px;
    text-underline-offset:     3px;
  }

  &__glyph {
    color:       var(--ui-strip-tone);
    font-weight: 700;
  }

  &__box--attention,
  &__seg--attention { --ui-strip-tone: var(--status-attention); }

  &__box--done,
  &__seg--done { --ui-strip-tone: var(--status-done); }

  &__box--info,
  &__seg--info { --ui-strip-tone: var(--status-info); }

  &__box--idle,
  &__seg--idle { --ui-strip-tone: var(--status-idle); }

  &__box--waiting,
  &__seg--waiting { --ui-strip-tone: var(--status-waiting); }

  /* The condensed bar: one segment per item, the current one taller, all of them in one press target filling the row. */
  &__bar {
    flex:          1 1 0;
    display:       flex;
    align-items:   center;
    gap:           2px;
    min-width:     64px;
    height:        32px;
    padding:       0 var(--dev-space-1);
    border:        1px solid transparent;
    border-radius: var(--dev-r-ctl);
    background:    transparent;
    cursor:        pointer;

    &:hover { border-color: var(--dev-control-border); }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }
  }

  &__seg {
    flex:          1 1 0;
    min-width:     2px;
    height:        8px;
    border-radius: 2px;
    background:    var(--ui-strip-tone);

    &--current {
      height:     18px;
      box-shadow: 0 0 0 1px var(--body-text);
    }
  }
}

@keyframes ui-strip-pulse {
  0%,
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ui-strip-pulse) 0%, transparent); }
  50%  { box-shadow: 0 0 0 3px color-mix(in srgb, var(--ui-strip-pulse) 55%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .ui-strip__box--pulse {
    animation:  none;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--ui-strip-pulse) 55%, transparent);
  }
}

@media (max-width: 760px) {
  /* A thumb's targets: every box and arrow 44, seven boxes to a row at 390. */
  .ui-strip {
    --ui-strip-box: 44px;

    & :deep(.ui-icon-btn) {
      flex:   0 0 auto;
      width:  44px;
      height: 44px;
    }

    &__bar {
      height: 44px;
    }
  }
}
</style>
