<script>
/**
 * A time grid of bars: a head column naming each row, a track of `columns` (months, `{ key, label, left, width }` in
 * percent of the track, and `name` when `label` is shortened: the whole name, read instead of the label) and, on each row, `lanes` of bars that do not overlap. A bar is
 * `{ id, label, title, tone, icon, selected, left, width, clipStart, clipEnd, labelAt, labelLeft, marks, end,
 * extension }`, positions in percent:
 * - `tone`: `done`, `attention`, `error` (a tint of that status), `finished` (a quieter done), `unknown` (gray) or
 *   `outline` (a dashed outline, for what is planned);
 * - `icon`: an icon font class drawn before the label (`icon-warning` on a bar at risk), so its state is not a color
 *   alone;
 * - `labelAt`: where the label goes, since the box starts on its first mark: `start` before the box, `end` after its
 *   end (or after `labelLeft`, where a late run ends), or `inside` when neither has room;
 * - `marks`: `[{ key, label, kind, left, title }]`, diamonds (UiGanttMark) with their label under the bar;
 * - `end`: `{ label, kind, left, title }`, the dot at the bar's end;
 * - `extension`: `{ left, width, label }`, a dashed run past the end ("+6d", how late it is).
 * `today` (`{ left, label }`) draws the accent line with its tag. A bar is a button, its label inside it however far
 * out it is drawn: pressing either emits `select` with its id, and `selected` gives it a 2px accent edge, which the
 * focus ring (drawn apart from it) never hides, and which leaves a side the window cuts open.
 *
 * The track's width in pixels is emitted as `track-width` whenever it changes, for a caller that lays its bars out
 * against it (which labels fit beside which).
 *
 * Below 760px the grid gives way to the `narrow` slot (a list, say), since a half year of days does not fit a phone.
 */
import UiGanttMark from './UiGanttMark.vue';

export default {
  name: 'UiGantt',

  components: { UiGanttMark },

  props: {
    columns: {
      type:    Array,
      default: () => [],
    },
    rows: {
      type:    Array,
      default: () => [],
    },
    today: {
      type:    Object,
      default: null,
    },
    /** The head column's heading ("Project"). */
    headLabel: {
      type:    String,
      default: '',
    },
    /** What the chart shows, for a screen reader. */
    ariaLabel: {
      type:    String,
      default: '',
    },
  },

  emits: ['select', 'track-width'],

  mounted() {
    const el = this.$refs.track;

    if (el && typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        if (el.clientWidth) {
          this.$emit('track-width', el.clientWidth);
        }
      });
      this.observer.observe(el);
    }
  },

  beforeUnmount() {
    this.observer?.disconnect();
  },

  methods: {
    at(left) {
      return { left: `${ left }%` };
    },
    span(item) {
      return { left: `${ item.left }%`, width: `${ item.width }%` };
    },
    /** An `end` label past a late run starts where the run ends, measured in the bar's own width. */
    labelStyle(bar) {
      if (bar.labelAt !== 'end') {
        return undefined;
      }
      const past = Math.max(0, (bar.labelLeft ?? (bar.left + bar.width)) - bar.left - bar.width);

      return { left: `calc(100% + ${ (past / Math.max(bar.width, 0.01)) * 100 }% + 8px)` };
    },
  },
};
</script>

<template>
  <div class="ui-gantt">
    <div
      class="ui-gantt__wide"
      role="group"
      :aria-label="ariaLabel || undefined"
    >
      <div class="ui-gantt__head">
        <div class="ui-gantt__name ui-gantt__name--head">
          {{ headLabel }}
        </div>
        <div
          ref="track"
          class="ui-gantt__track ui-gantt__track--head"
        >
          <div
            v-for="column in columns"
            :key="column.key"
            class="ui-gantt__month"
            :style="span(column)"
          >
            <span :aria-hidden="column.name && column.name !== column.label ? 'true' : undefined">{{ column.label }}</span>
            <span
              v-if="column.name && column.name !== column.label"
              class="ui-gantt__month-name"
            >{{ column.name }}</span>
          </div>
          <div
            v-if="today"
            class="ui-gantt__today-tag"
            :style="at(today.left)"
          >
            {{ today.label }}
          </div>
        </div>
      </div>
      <div class="ui-gantt__body">
        <div
          v-for="row in rows"
          :key="row.id"
          class="ui-gantt__row"
        >
          <div class="ui-gantt__name">
            <div class="ui-gantt__title">
              {{ row.title }}
            </div>
            <div
              v-if="row.sub"
              class="ui-gantt__sub"
            >
              {{ row.sub }}
            </div>
          </div>
          <div class="ui-gantt__track">
            <div
              v-for="column in columns"
              :key="column.key"
              class="ui-gantt__rule"
              :style="at(column.left)"
            />
            <div
              v-for="(lane, i) in row.lanes"
              :key="i"
              class="ui-gantt__lane"
            >
              <template
                v-for="bar in lane"
                :key="bar.id"
              >
                <div
                  v-if="bar.extension && bar.extension.width > 0"
                  class="ui-gantt__extension"
                  :style="span(bar.extension)"
                >
                  {{ bar.extension.label }}
                </div>
                <button
                  type="button"
                  class="ui-gantt__bar"
                  :class="[`ui-gantt__bar--${ bar.tone }`, { 'ui-gantt__bar--selected': bar.selected, 'ui-gantt__bar--clip-start': bar.clipStart, 'ui-gantt__bar--clip-end': bar.clipEnd }]"
                  :style="span(bar)"
                  :aria-pressed="bar.selected ? 'true' : 'false'"
                  :aria-label="bar.title || bar.label"
                  v-clean-tooltip="bar.title || undefined"
                  :data-testid="`gantt-bar-${ bar.id }`"
                  @click="$emit('select', bar.id)"
                >
                  <span
                    class="ui-gantt__label"
                    :class="`ui-gantt__label--${ bar.labelAt || 'inside' }`"
                    :style="labelStyle(bar)"
                  >
                    <i
                      v-if="bar.icon"
                      class="icon ui-gantt__icon"
                      :class="bar.icon"
                      aria-hidden="true"
                    />{{ bar.label }}
                  </span>
                </button>
                <span
                  v-for="mark in bar.marks"
                  :key="mark.key"
                  class="ui-gantt__mark"
                  :style="at(mark.left)"
                  role="img"
                  :aria-label="mark.title"
                  v-clean-tooltip="mark.title"
                >
                  <UiGanttMark :kind="mark.kind" />
                  <span
                    class="ui-gantt__mark-label"
                    aria-hidden="true"
                  >{{ mark.label }}</span>
                </span>
                <span
                  v-if="bar.end"
                  class="ui-gantt__mark"
                  :style="at(bar.end.left)"
                  role="img"
                  :aria-label="bar.end.title"
                  v-clean-tooltip="bar.end.title"
                >
                  <UiGanttMark
                    :kind="bar.end.kind"
                    shape="dot"
                  />
                  <span
                    class="ui-gantt__mark-label"
                    aria-hidden="true"
                  >{{ bar.end.label }}</span>
                </span>
              </template>
            </div>
          </div>
        </div>
        <div
          v-if="today"
          class="ui-gantt__today"
          aria-hidden="true"
        >
          <div
            class="ui-gantt__today-line"
            :style="at(today.left)"
          />
        </div>
      </div>
    </div>
    <div class="ui-gantt__narrow">
      <slot name="narrow" />
    </div>
  </div>
</template>

<style lang="scss" scoped>
// The head column, and the lane: a 24px bar with its marks' labels under it.
$name: 220px;
$bar-top: 4px;
$bar: 24px;

.ui-gantt__wide {
  border:        1px solid var(--border);
  border-radius: var(--dev-card-radius);
  background:    var(--dev-card-bg, var(--body-bg));
  overflow:      hidden;
}

.ui-gantt__head,
.ui-gantt__row {
  display:               grid;
  grid-template-columns: $name minmax(0, 1fr);
}

.ui-gantt__head {
  border-bottom: 1px solid var(--border);
}

.ui-gantt__row + .ui-gantt__row {
  border-top: 1px solid var(--border);
}

.ui-gantt__name {
  display:         flex;
  flex-direction:  column;
  justify-content: center;
  gap:             var(--dev-space-1);
  min-width:       0;
  padding:         var(--dev-space-4) var(--dev-space-5);
  border-right:    1px solid var(--border);

  &--head {
    color:          var(--muted);
    font-size:      var(--dev-font-xs);
    font-weight:    600;
    letter-spacing: .05em;
    text-transform: uppercase;
  }
}

.ui-gantt__title {
  color:       var(--body-text);
  font-size:   13px;
  font-weight: 600;
  line-height: 18px;
}

.ui-gantt__sub {
  color:       var(--muted);
  font-size:   var(--dev-font-xs);
  line-height: var(--dev-font-xs-lh);
}

.ui-gantt__track {
  position:  relative;
  min-width: 0;
  padding:   var(--dev-space-4) 0;

  &--head {
    height:  48px;
    padding: 0;
  }
}

.ui-gantt__month {
  position:     absolute;
  top:          0;
  bottom:       0;
  display:      flex;
  align-items:  flex-start;
  padding-top:  var(--dev-space-4);
  padding-left: var(--dev-space-4);
  border-left:  1px solid var(--border);
  color:        var(--body-text);
  font-size:    var(--dev-font-sm);
  font-weight:  600;
  white-space:  nowrap;
  overflow:     hidden;

  &:first-child { border-left: 0; }
}

// A month shortened to fit says its whole name to a screen reader only.
.ui-gantt__month-name {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.ui-gantt__rule {
  position:    absolute;
  top:         0;
  bottom:      0;
  border-left: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}

.ui-gantt__lane {
  position: relative;
  height:   52px;
}

// Rancher gives every button a 40px min-height and a line-height; the kit's buttons take both back (UiIconButton,
// UiChip), or the bar would be 40 tall with its marks riding its top third.
.ui-gantt__bar {
  position:      absolute;
  top:           $bar-top;
  display:       flex;
  align-items:   center;
  box-sizing:    border-box;
  height:        $bar;
  min-height:    0;
  min-width:     2px;
  margin:        0;
  padding:       0;
  overflow:      visible;
  border:        1px solid var(--ui-gantt-tint, var(--border));
  border-radius: var(--dev-r-xs);
  background:    color-mix(in srgb, var(--ui-gantt-tint, var(--border)) 14%, var(--body-bg));
  color:         var(--ui-gantt-ink, var(--body-text));
  font:          inherit;
  line-height:   16px;
  text-align:    left;
  cursor:        pointer;

  &:hover { background: color-mix(in srgb, var(--ui-gantt-tint, var(--border)) 24%, var(--body-bg)); }

  // The focus ring stands off the bar, so it reads apart from the selection's edge, which hugs it.
  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: 4px;
  }

  // The ink is the status color drawn toward the text color, so a label holds 4.5:1 on the bar's tint and on the
  // track beside it, in both themes.
  &--done      { --ui-gantt-tint: var(--status-done); --ui-gantt-ink: color-mix(in srgb, var(--status-done) 60%, var(--body-text)); }
  &--attention { --ui-gantt-tint: var(--status-attention); --ui-gantt-ink: color-mix(in srgb, var(--status-attention) 55%, var(--body-text)); }
  &--error     { --ui-gantt-tint: var(--status-error); --ui-gantt-ink: color-mix(in srgb, var(--status-error) 65%, var(--body-text)); }

  // A finished release: drawn quieter than one on track, its work behind it.
  &--finished {
    --ui-gantt-tint: color-mix(in srgb, var(--status-done) 40%, var(--border));
    --ui-gantt-ink:  var(--muted);

    background: color-mix(in srgb, var(--status-done) 5%, var(--body-bg));
  }

  // A release whose checks could not be read: gray, neither on track nor late.
  &--unknown { --ui-gantt-tint: var(--muted); --ui-gantt-ink: var(--body-text); }

  // A planned release: an outline only, as the concept draws one whose dates have not come.
  &--outline {
    border-style: dashed;
    border-color: var(--muted);
    background:   var(--body-bg);
  }

  &--clip-start { border-left-width: 0; border-top-left-radius: 0; border-bottom-left-radius: 0; }
  &--clip-end   { border-right-width: 0; border-top-right-radius: 0; border-bottom-right-radius: 0; }

  &--selected {
    border-color: var(--dev-accent);
    box-shadow:   0 0 0 1px var(--dev-accent);
  }

  // A side the window cuts stays open when the bar is selected too: the edge is drawn on the other three.
  &--selected.ui-gantt__bar--clip-start { box-shadow: 0 -1px 0 var(--dev-accent), 0 1px 0 var(--dev-accent), 1px 0 0 var(--dev-accent); }
  &--selected.ui-gantt__bar--clip-end   { box-shadow: 0 -1px 0 var(--dev-accent), 0 1px 0 var(--dev-accent), -1px 0 0 var(--dev-accent); }
  &--selected.ui-gantt__bar--clip-start.ui-gantt__bar--clip-end { box-shadow: 0 -1px 0 var(--dev-accent), 0 1px 0 var(--dev-accent); }
}

.ui-gantt__label {
  position:    absolute;
  top:         50%;
  z-index:     3;
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);
  font-size:   var(--dev-font-xs);
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
  transform:   translateY(-50%);

  // Outside the box it clears the first mark (or the end dot) and sits on the track's own color, so the today line
  // passes behind it rather than through its letters.
  &--start,
  &--end {
    padding:    0 var(--dev-space-1);
    background: var(--dev-card-bg, var(--body-bg));
  }

  &--start  { right: calc(100% + 10px); }
  &--inside { left: 14px; }
}

.ui-gantt__bar--clip-start .ui-gantt__label--inside { left: var(--dev-space-3); }

.ui-gantt__icon {
  font-size:   12px;
  line-height: 1;
}

// A mark sits on the bar's middle, its label under the bar.
.ui-gantt__mark {
  position:        absolute;
  top:             $bar-top;
  z-index:         2;
  display:         flex;
  align-items:     center;
  justify-content: center;
  width:           24px;
  height:          $bar;
  margin-left:     -12px;
}

.ui-gantt__mark-label {
  position:       absolute;
  top:            $bar + 3px;
  left:           50%;
  color:          var(--muted);
  font-size:      10px;
  font-weight:    600;
  line-height:    12px;
  letter-spacing: .04em;
  transform:      translateX(-50%);
}

.ui-gantt__extension {
  position:        absolute;
  top:             $bar-top;
  display:         flex;
  align-items:     center;
  justify-content: flex-end;
  box-sizing:      border-box;
  height:          $bar;
  padding:         0 var(--dev-space-3);
  border:          1px dashed var(--status-error);
  border-left:     0;
  border-radius:   0 var(--dev-r-xs) var(--dev-r-xs) 0;
  color:           var(--status-error);
  font-size:       var(--dev-font-xs);
  font-weight:     600;
  white-space:     nowrap;
}

// Today: one line down the body, its tag in the head.
.ui-gantt__body {
  position: relative;
}

.ui-gantt__today {
  position:       absolute;
  inset:          0 0 0 $name;
  pointer-events: none;
}

.ui-gantt__today-line {
  position:    absolute;
  top:         0;
  bottom:      0;
  border-left: 2px solid var(--dev-accent);
}

.ui-gantt__today-tag {
  position:      absolute;
  bottom:        3px;
  z-index:       1;
  padding:       1px var(--dev-space-3);
  border-radius: var(--dev-r-xs);
  background:    var(--dev-accent);
  color:         var(--body-bg);
  font-size:     var(--dev-font-xs);
  font-weight:   600;
  line-height:   16px;
  white-space:   nowrap;
  transform:     translateX(-50%);
}

.ui-gantt__narrow { display: none; }

@media (max-width: 760px) {
  .ui-gantt__wide { display: none; }

  .ui-gantt__narrow { display: block; }
}
</style>
