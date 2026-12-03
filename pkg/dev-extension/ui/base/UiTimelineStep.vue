<script>
/**
 * One step of a UiTimeline: a 28px node on the rail, a small `meta` line above the `title` (a real heading at
 * `headingLevel`), and the default slot under it. Three kinds of node, by `variant`:
 * `step` a numbered ring (`marker`, the step's number), `milestone` a filled square with an `icon` (a place the
 * story passes through, such as a stage), and `person` a ring with an `icon` in the green hue (a step the
 * person takes themselves). `current` marks the step the reader is at: a filled node with a halo and
 * `aria-current="step"`. `last` ends the rail at this node. Anything else (an `id` to scroll to) lands on the
 * list item.
 */
export default {
  name: 'UiTimelineStep',

  props: {
    variant: {
      type:    String,
      default: 'step',
      validator(v) {
        return ['step', 'milestone', 'person'].includes(v);
      },
    },
    /** What the node says: a number, or one or two characters. */
    marker: {
      type:    [String, Number],
      default: '',
    },
    /** The node's icon font class, for a milestone or a person's step. */
    icon: {
      type:    String,
      default: '',
    },
    /** A few words above the title (where this happens, or who does it). */
    meta: {
      type:    String,
      default: '',
    },
    title: {
      type:     String,
      required: true,
    },
    headingLevel: {
      type:    Number,
      default: 4,
    },
    current: {
      type:    Boolean,
      default: false,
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
};
</script>

<template>
  <li
    class="ui-timeline-step"
    :class="[`ui-timeline-step--${ variant }`, { 'ui-timeline-step--current': current, 'ui-timeline-step--last': last }]"
    :aria-current="current ? 'step' : undefined"
  >
    <span
      class="ui-timeline-step__node"
      aria-hidden="true"
    >
      <i
        v-if="icon"
        :class="icon"
      />
      <template v-else>{{ marker }}</template>
    </span>
    <span class="ui-timeline-step__content">
      <span
        v-if="meta"
        class="ui-timeline-step__meta"
      >{{ meta }}</span>
      <component
        :is="headingTag"
        class="ui-timeline-step__title"
      >
        {{ title }}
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
  --ui-step-ink: var(--dev-accent);

  position:              relative;
  display:               grid;
  grid-template-columns: 28px minmax(0, 1fr);
  column-gap:            14px;
  min-width:             0;
  padding-bottom:        22px;

  // The rail: from under this node to the next one.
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

  &--person { --ui-step-ink: var(--dev-hue-green); }
}

.ui-timeline-step__node {
  display:              inline-flex;
  align-items:          center;
  justify-content:      center;
  box-sizing:           border-box;
  width:                28px;
  height:               28px;
  border:               2px solid color-mix(in srgb, var(--ui-step-ink) 70%, transparent);
  border-radius:        50%;
  background:           var(--body-bg);
  color:                var(--ui-step-ink);
  font-size:            var(--dev-font-sm);
  font-weight:          600;
  line-height:          1;
  font-variant-numeric: tabular-nums;

  i { font-size: 13px; }
}

.ui-timeline-step--milestone .ui-timeline-step__node {
  border:        0;
  border-radius: var(--dev-r-ctl, 4px);
  background:    color-mix(in srgb, var(--ui-step-ink) 16%, var(--body-bg));
}

.ui-timeline-step--current .ui-timeline-step__node {
  border-color: var(--ui-step-ink);
  background:   var(--ui-step-ink);
  box-shadow:   0 0 0 4px color-mix(in srgb, var(--ui-step-ink) 22%, transparent);
  color:        var(--body-bg);
}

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
  color:          var(--dev-text-secondary, var(--muted));
  font-size:      var(--dev-font-xs);
  font-weight:    600;
  line-height:    var(--dev-font-xs-lh);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.ui-timeline-step--milestone .ui-timeline-step__meta,
.ui-timeline-step--current .ui-timeline-step__meta { color: var(--ui-step-ink); }

.ui-timeline-step__title {
  margin:      0;
  color:       var(--body-text);
  font-size:   var(--dev-h3);
  font-weight: 600;
  line-height: var(--dev-h3-lh);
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
