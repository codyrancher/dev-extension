<script>
/**
 * One step of a UiTimeline: its mark on the rail (UiTimelineNode: `milestone` a numbered square, `step` a ring,
 * `person` a green ring), a small `meta` line above the `title` (a real heading at `headingLevel`), and the default
 * slot under it, at most the product's prose width. `kindLabel` is said before the title to a screen reader only
 * ("Stage 2 of 7", "Your agent", "You"), since the mark is not read; the visible meta is then not read again. `current` marks the step the reader is at: a
 * filled mark, `aria-current="step"` and, with `currentLabel`, a small tag beside the meta ("You are here").
 * `last` ends the rail here. The heading takes focus (`focusHeading()`) for a link that sends the reader to the
 * step; an `id` given to the step lands on its list item, which stops 20px clear of its scroller's top.
 */
import UiTimelineNode from './UiTimelineNode.vue';

export default {
  name: 'UiTimelineStep',

  components: { UiTimelineNode },

  props: {
    variant: {
      type:    String,
      default: 'step',
      validator(v) {
        return ['step', 'milestone', 'person'].includes(v);
      },
    },
    /** What the mark says: a number, or one or two characters. */
    marker: {
      type:    [String, Number],
      default: '',
    },
    /** The mark's icon font class. */
    icon: {
      type:    String,
      default: '',
    },
    /** A few words above the title: whose step it is, or where it is. */
    meta: {
      type:    String,
      default: '',
    },
    title: {
      type:     String,
      required: true,
    },
    /** What kind of step this is, said before the title to a screen reader only. */
    kindLabel: {
      type:    String,
      default: '',
    },
    headingLevel: {
      type:    Number,
      default: 4,
    },
    current: {
      type:    Boolean,
      default: false,
    },
    /** The tag beside the meta while `current`. */
    currentLabel: {
      type:    String,
      default: '',
    },
    last: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    headingTag() {
      return `h${ Math.min(6, Math.max(1, this.headingLevel)) }`;
    },
  },

  methods: {
    /** Put focus on the step's heading without moving the page (the caller scrolls). */
    focusHeading() {
      this.$refs.heading?.focus({ preventScroll: true });
    },
  },
};
</script>

<template>
  <li
    class="ui-timeline-step"
    :class="[`ui-timeline-step--${ variant }`, { 'ui-timeline-step--current': current, 'ui-timeline-step--last': last }]"
    :aria-current="current ? 'step' : undefined"
  >
    <span class="ui-timeline-step__mark">
      <UiTimelineNode
        :variant="variant"
        :marker="marker"
        :icon="icon"
        :current="current"
      />
    </span>
    <span class="ui-timeline-step__content">
      <span
        v-if="meta || (current && currentLabel)"
        class="ui-timeline-step__meta"
      >
        <span
          v-if="meta"
          :aria-hidden="kindLabel ? 'true' : undefined"
        >{{ meta }}</span>
        <span
          v-if="current && currentLabel"
          class="ui-timeline-step__here"
        >{{ currentLabel }}</span>
      </span>
      <component
        :is="headingTag"
        ref="heading"
        class="ui-timeline-step__title"
        tabindex="-1"
      >
        <span
          v-if="kindLabel"
          class="ui-timeline-step__sr"
        >{{ kindLabel }}: </span>{{ title }}
      </component>
      <span
        v-if="$slots.default"
        class="ui-timeline-step__body"
      ><slot /></span>
    </span>
  </li>
</template>

<style lang="scss" scoped>
.ui-timeline-step {
  position:              relative;
  display:               grid;
  grid-template-columns: 28px minmax(0, 1fr);
  column-gap:            14px;
  min-width:             0;
  padding-bottom:        22px;
  scroll-margin-top:     20px;

  // The rail: from under this mark to the next one.
  &::before {
    position:      absolute;
    top:           32px;
    bottom:        4px;
    left:          13px;
    width:         2px;
    border-radius: 1px;
    background:    var(--border);
    content:       '';
  }

  &--last {
    padding-bottom: 0;

    &::before { display: none; }
  }

  // A stage opens a new stretch of the rail: more room above it.
  &--milestone:not(:first-child) { padding-top: var(--dev-space-3); }
}

.ui-timeline-step--milestone:not(:first-child)::before { top: calc(32px + var(--dev-space-3)); }

.ui-timeline-step__mark {
  display:         flex;
  justify-content: center;
  padding-top:     3px;
}

.ui-timeline-step--milestone .ui-timeline-step__mark { padding-top: 0; }

.ui-timeline-step__content {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);
  min-width:      0;
  // A step is read, not scanned: its lines stop at the product's prose width however wide the rail's box is.
  max-width:      var(--dev-prose-max, 720px);
  padding-top:    4px;
}

.ui-timeline-step__meta {
  display:        flex;
  flex-wrap:      wrap;
  align-items:    center;
  gap:            var(--dev-space-3);
  color:          var(--dev-text-secondary, var(--muted));
  font-size:      var(--dev-font-xs);
  font-weight:    600;
  line-height:    var(--dev-font-xs-lh);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.ui-timeline-step--milestone .ui-timeline-step__meta { color: var(--dev-accent); }
.ui-timeline-step--person .ui-timeline-step__meta { color: var(--dev-hue-green); }

.ui-timeline-step__here {
  padding:        0 6px;
  border-radius:  var(--dev-r-xs, 4px);
  background:     var(--dev-accent);
  color:          var(--body-bg);
  letter-spacing: 0.04em;
}

.ui-timeline-step__title {
  margin:      0;
  color:       var(--body-text);
  font-size:   var(--dev-h3);
  font-weight: 600;
  line-height: var(--dev-h3-lh);

  &:focus { outline: none; }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: 2px;
  }
}

.ui-timeline-step--milestone .ui-timeline-step__title { font-size: var(--dev-font-xl); line-height: var(--dev-font-xl-lh); }

.ui-timeline-step__sr {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.ui-timeline-step__body {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4);
  min-width:      0;
  margin-top:     var(--dev-space-1);
  color:          var(--body-text);
  font-size:      var(--dev-font-md);
  line-height:    var(--dev-font-md-lh);
}

@media (max-width: 760px) {
  .ui-timeline-step { column-gap: 10px; }
}
</style>
