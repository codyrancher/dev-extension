<script>
/**
 * The mark on a UiTimeline's rail, also drawn by UiTimelineKey so a legend shows exactly what the rail does.
 * `milestone` is a 28px tinted square with its `marker` (a stage's number, as a page's stepper numbers it), `step`
 * a 22px accent ring with an `icon` (or a `marker`), `person` a 22px green ring with an `icon` (a step the person
 * takes). `current` fills it in its ink with a halo. Hidden from assistive technology: what it means is said in
 * words by whatever draws it.
 */
export default {
  name: 'UiTimelineNode',

  props: {
    variant: {
      type:    String,
      default: 'step',
      validator(v) {
        return ['step', 'milestone', 'person'].includes(v);
      },
    },
    marker: {
      type:    [String, Number],
      default: '',
    },
    icon: {
      type:    String,
      default: '',
    },
    current: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <span
    class="ui-timeline-node"
    :class="[`ui-timeline-node--${ variant }`, { 'ui-timeline-node--current': current }]"
    aria-hidden="true"
  >
    <i
      v-if="icon"
      :class="icon"
    />
    <template v-else>{{ marker }}</template>
  </span>
</template>

<style lang="scss" scoped>
.ui-timeline-node {
  --ui-node-ink: var(--dev-accent);

  display:              inline-flex;
  flex:                 0 0 auto;
  align-items:          center;
  justify-content:      center;
  box-sizing:           border-box;
  width:                22px;
  height:               22px;
  border:               2px solid color-mix(in srgb, var(--ui-node-ink) 70%, transparent);
  border-radius:        50%;
  background:           var(--body-bg);
  color:                var(--ui-node-ink);
  font-size:            var(--dev-font-xs);
  font-weight:          600;
  line-height:          1;
  font-variant-numeric: tabular-nums;

  i { font-size: 11px; }

  &--person { --ui-node-ink: var(--dev-hue-green); }

  &--milestone {
    width:         28px;
    height:        28px;
    border:        0;
    border-radius: var(--dev-r-ctl, 4px);
    background:    color-mix(in srgb, var(--ui-node-ink) 16%, var(--body-bg));
    font-size:     var(--dev-font-sm);

    i { font-size: 13px; }
  }

  &--current {
    border-color: var(--ui-node-ink);
    background:   var(--ui-node-ink);
    box-shadow:   0 0 0 4px color-mix(in srgb, var(--ui-node-ink) 22%, transparent);
    color:        var(--body-bg);
  }
}
</style>
