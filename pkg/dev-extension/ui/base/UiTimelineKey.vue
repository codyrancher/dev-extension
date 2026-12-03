<script>
/**
 * What a UiTimeline's marks mean, drawn with the very same marks (UiTimelineNode): `items` is
 * `[{ variant, marker?, icon?, label }]`, one per kind of mark, in a wrapping row. A list to a screen reader, which
 * hears the labels only.
 */
import UiTimelineNode from './UiTimelineNode.vue';

export default {
  name: 'UiTimelineKey',

  components: { UiTimelineNode },

  props: {
    items: {
      type:    Array,
      default: () => [],
    },
    /** What the key is for, for a screen reader ("What the marks mean"). */
    ariaLabel: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <ul
    class="ui-timeline-key"
    :aria-label="ariaLabel || undefined"
  >
    <li
      v-for="item in items"
      :key="item.label"
      class="ui-timeline-key__item"
    >
      <span class="ui-timeline-key__mark">
        <UiTimelineNode
          :variant="item.variant"
          :marker="item.marker || ''"
          :icon="item.icon || ''"
        />
      </span>
      <span class="ui-timeline-key__label">{{ item.label }}</span>
    </li>
  </ul>
</template>

<style lang="scss" scoped>
.ui-timeline-key {
  display:    flex;
  flex-wrap:  wrap;
  gap:        var(--dev-space-3) var(--dev-space-5);
  margin:     0;
  padding:    0;
  list-style: none;
}

.ui-timeline-key__item {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-3);
  min-width:   0;
}

.ui-timeline-key__mark {
  display:         inline-flex;
  justify-content: center;
  width:           28px;
}

.ui-timeline-key__label {
  color:       var(--body-text);
  font-size:   var(--dev-font-sm);
  line-height: var(--dev-font-sm-lh);
}
</style>
