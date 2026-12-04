<script>
/**
 * A month as a calendar: `weekdays` heading seven columns and `weeks` of seven days, each day
 * `{ date, day, label, inMonth, today, items }`, an item `{ key, label, title, tone, mark, shape, icon, value }`
 * drawn as a button that emits `select` with its `value`: its UiGanttMark (`mark` is the mark's kind, `shape` its
 * shape), an icon font class (`icon-warning` on what is late) and its label in `tone` (`default`, `done`,
 * `attention`, `error`, `muted`), so its state is never a color alone. `caption` names the month. Days of the next
 * and last month are drawn faint, their items with them: they place the month, and are not part of it.
 *
 * Below 760px it is an agenda instead: only the month's days that have items, one under the other, each with its
 * full `label` ("Tue, Dec 9"), since seven columns of items do not fit a phone.
 */
import UiGanttMark from './UiGanttMark.vue';

export default {
  name: 'UiMonthGrid',

  components: { UiGanttMark },

  props: {
    caption: {
      type:    String,
      default: '',
    },
    weekdays: {
      type:    Array,
      default: () => [],
    },
    weeks: {
      type:    Array,
      default: () => [],
    },
    /** What the agenda says on a phone when the month has nothing in it. */
    empty: {
      type:    String,
      default: '',
    },
  },

  emits: ['select'],

  computed: {
    hasItems() {
      return this.weeks.some((week) => week.some((d) => d.inMonth && d.items.length));
    },
  },
};
</script>

<template>
  <table class="ui-month">
    <caption class="ui-month__caption">
      {{ caption }}
    </caption>
    <thead class="ui-month__head">
      <tr>
        <th
          v-for="name in weekdays"
          :key="name"
          scope="col"
          class="ui-month__weekday"
        >
          {{ name }}
        </th>
      </tr>
    </thead>
    <tbody class="ui-month__body">
      <tr
        v-for="(week, w) in weeks"
        :key="w"
        class="ui-month__week"
      >
        <td
          v-for="d in week"
          :key="d.date"
          class="ui-month__day"
          :class="{ 'ui-month__day--out': !d.inMonth, 'ui-month__day--today': d.today, 'ui-month__day--empty': !d.inMonth || !d.items.length }"
          :aria-current="d.today ? 'date' : undefined"
        >
          <span
            class="ui-month__number"
            aria-hidden="true"
          >{{ d.day }}</span>
          <span class="ui-month__label">{{ d.label }}</span>
          <span
            v-if="d.items.length"
            class="ui-month__items"
          >
            <button
              v-for="item in d.items"
              :key="item.key"
              type="button"
              class="ui-month__item"
              :class="`ui-month__item--${ item.tone || 'default' }`"
              :aria-label="item.title || item.label"
              v-clean-tooltip="item.title || undefined"
              @click="$emit('select', item.value)"
            >
              <UiGanttMark
                v-if="item.mark"
                :kind="item.mark"
                :shape="item.shape || 'diamond'"
              />
              <i
                v-if="item.icon"
                class="icon ui-month__icon"
                :class="item.icon"
                aria-hidden="true"
              />
              <span class="ui-month__item-label">{{ item.label }}</span>
            </button>
          </span>
        </td>
      </tr>
      <tr
        v-if="!hasItems && empty"
        class="ui-month__none"
      >
        <td colspan="7">
          {{ empty }}
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style lang="scss" scoped>
.ui-month {
  width:           100%;
  table-layout:    fixed;
  border-collapse: collapse;
  border:          1px solid var(--border);
  border-radius:   var(--dev-card-radius);
  background:      var(--dev-card-bg, var(--body-bg));
}

.ui-month__caption {
  padding:     0 0 var(--dev-space-4);
  color:       var(--body-text);
  font-size:   var(--dev-font-md, 14px);
  font-weight: 600;
  text-align:  left;
}

.ui-month__weekday {
  padding:        var(--dev-space-3) var(--dev-space-4);
  border-bottom:  1px solid var(--border);
  color:          var(--muted);
  font-size:      var(--dev-font-xs);
  font-weight:    600;
  letter-spacing: .05em;
  text-align:     left;
  text-transform: uppercase;
}

.ui-month__day {
  height:         96px;
  padding:        var(--dev-space-3) var(--dev-space-4);
  border:         1px solid var(--border);
  vertical-align: top;

  &--out .ui-month__number { color: color-mix(in srgb, var(--muted) 55%, transparent); }

  &--out .ui-month__item {
    --ui-month-ink: var(--muted);

    border-color: color-mix(in srgb, var(--border) 60%, transparent);
    background:   transparent;
    font-weight:  400;
  }

  &--out .ui-gantt-mark { opacity: .6; }

  &--today .ui-month__number {
    padding:       0 var(--dev-space-2);
    border-radius: var(--dev-r-xs);
    background:    var(--dev-accent);
    color:         var(--body-bg);
  }
}

.ui-month__number {
  display:     inline-block;
  color:       var(--body-text);
  font-size:   var(--dev-font-sm);
  font-weight: 600;
  line-height: 18px;
}

// The day's full name is for a screen reader on a desktop, and the agenda's heading on a phone.
.ui-month__label {
  position: absolute;
  width:    1px;
  height:   1px;
  overflow: hidden;
  clip:     rect(0 0 0 0);
}

.ui-month__items {
  display:        flex;
  flex-direction: column;
  align-items:    flex-start;
  gap:            var(--dev-space-2);
  margin-top:     var(--dev-space-2);
}

// An item reads as text on the cell, not as a faint pill: the page's own text color, a hairline edge, and the
// status ink only where there is a status. Rancher gives every button a 40px min-height; this takes it back.
.ui-month__item {
  display:       inline-flex;
  align-items:   center;
  gap:           var(--dev-space-2);
  max-width:     100%;
  min-height:    24px;
  margin:        0;
  padding:       2px var(--dev-space-3);
  border:        1px solid var(--border);
  border-radius: var(--dev-r-xs);
  background:    var(--body-bg);
  color:         var(--ui-month-ink, var(--body-text));
  font:          inherit;
  font-size:     var(--dev-font-xs);
  font-weight:   600;
  line-height:   16px;
  text-align:    left;
  cursor:        pointer;

  &:hover { border-color: var(--ui-month-ink, var(--body-text)); }

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset, 2px);
  }

  &--done      { --ui-month-ink: color-mix(in srgb, var(--status-done) 60%, var(--body-text)); }
  &--attention { --ui-month-ink: color-mix(in srgb, var(--status-attention) 55%, var(--body-text)); }
  &--error     { --ui-month-ink: color-mix(in srgb, var(--status-error) 65%, var(--body-text)); }
  &--muted     { --ui-month-ink: var(--muted); }
}

.ui-month__item-label {
  overflow:      hidden;
  white-space:   nowrap;
  text-overflow: ellipsis;
}

.ui-month__icon {
  font-size:   12px;
  line-height: 1;
}

.ui-month__none { display: none; }

@media (max-width: 760px) {
  .ui-month,
  .ui-month__body,
  .ui-month__week,
  .ui-month__day { display: block; }

  .ui-month { border: 0; background: transparent; }

  .ui-month__caption { display: block; }

  .ui-month__head,
  .ui-month__day--empty { display: none; }

  .ui-month__day {
    height:     auto;
    padding:    var(--dev-space-4) 0;
    border:     0;
    border-top: 1px solid var(--border);
  }

  .ui-month__number { display: none; }

  .ui-month__label {
    position:    static;
    width:       auto;
    height:      auto;
    overflow:    visible;
    clip:        auto;
    color:       var(--body-text);
    font-size:   var(--dev-font-sm);
    font-weight: 600;
  }

  .ui-month__items { flex-flow: row wrap; }

  .ui-month__item { min-height: 44px; }

  .ui-month__none {
    display: block;
    color:   var(--muted);
    font-size: var(--dev-font-sm);
  }
}
</style>
