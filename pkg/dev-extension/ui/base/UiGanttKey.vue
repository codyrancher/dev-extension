<script>
/**
 * What a UiGantt's marks mean, drawn with the same UiGanttMarks: `items` is `[{ kind, shape?, label }]` in a wrapping
 * row, or `{ icon, label }` for an icon a bar carries (`icon-warning`), and `note` a last muted item for what needs
 * words rather than a mark ("FC feature complete · …"). A list to a screen reader.
 */
import UiGanttMark from './UiGanttMark.vue';

export default {
  name: 'UiGanttKey',

  components: { UiGanttMark },

  props: {
    items: {
      type:    Array,
      default: () => [],
    },
    note: {
      type:    String,
      default: '',
    },
    /** What the key is for, for a screen reader ("What the marks mean"). */
    ariaLabel: {
      type:    String,
      default: '',
    },
    /** Hidden on a phone, where a UiGantt gives way to its narrow slot and draws none of the marks it explains. */
    wideOnly: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <ul
    class="ui-gantt-key"
    :class="{ 'ui-gantt-key--wide-only': wideOnly }"
    :aria-label="ariaLabel || undefined"
  >
    <li
      v-for="item in items"
      :key="item.label"
      class="ui-gantt-key__item"
    >
      <i
        v-if="item.icon"
        class="icon ui-gantt-key__icon"
        :class="item.icon"
        aria-hidden="true"
      />
      <UiGanttMark
        v-else
        :kind="item.kind"
        :shape="item.shape || 'diamond'"
      />
      {{ item.label }}
    </li>
    <li
      v-if="note"
      class="ui-gantt-key__item ui-gantt-key__item--note"
    >
      {{ note }}
    </li>
  </ul>
</template>

<style lang="scss" scoped>
.ui-gantt-key {
  display:         flex;
  flex-wrap:       wrap;
  align-items:     center;
  justify-content: flex-end;
  gap:             var(--dev-space-2) var(--dev-space-4);
  margin:          0;
  padding:         0;
  list-style:      none;
}

.ui-gantt-key__item {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-3);
  color:       var(--body-text);
  font-size:   var(--dev-font-xs);
  line-height: var(--dev-font-xs-lh);
  white-space: nowrap;

  &--note { color: var(--muted); }
}

.ui-gantt-key__icon {
  font-size:   12px;
  line-height: 1;
}

@media (max-width: 760px) {
  .ui-gantt-key { justify-content: flex-start; }

  .ui-gantt-key--wide-only { display: none; }

  .ui-gantt-key__item { white-space: normal; }
}
</style>
