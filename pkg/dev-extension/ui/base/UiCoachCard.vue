<script>
/**
 * A card that floats over a UiSpotlight and says what it points at: a guided tour's step. The `eyebrow` names the tour
 * and `meta` where the step is in it ("3 of 13"); the `title` is the step's, and focus goes to it as each step shows
 * (`focusTitle`), so a keyboard and a screen reader start each step at its words. The default slot is the words, the
 * `info` slot a box headed `infoLabel` for what matters with nothing to point at, `actions` the buttons. Placed by its
 * owner at `top` and `left` (screen pixels) and `width`; `size()` measures it so the owner can place it.
 */
let ids = 0;

export default {
  name: 'UiCoachCard',

  props: {
    title: {
      type:     String,
      required: true,
    },
    eyebrow: {
      type:    String,
      default: '',
    },
    meta: {
      type:    String,
      default: '',
    },
    infoLabel: {
      type:    String,
      default: 'Additional information',
    },
    top: {
      type:    Number,
      default: 0,
    },
    left: {
      type:    Number,
      default: 0,
    },
    width: {
      type:    Number,
      default: 400,
    },
  },

  data() {
    ids += 1;

    return { titleId: `ui-coach-card-title-${ ids }` };
  },

  methods: {
    /** Its size as drawn: `{ width, height }`. */
    size() {
      const el = this.$el;

      return { width: el?.offsetWidth || this.width, height: el?.offsetHeight || 0 };
    },

    focusTitle() {
      this.$refs.title?.focus({ preventScroll: true });
    },
  },
};
</script>

<template>
  <section
    class="ui-coach-card"
    role="dialog"
    aria-modal="false"
    :aria-labelledby="titleId"
    :style="{ top: `${ top }px`, left: `${ left }px`, width: `${ width }px` }"
    data-testid="ui-coach-card"
  >
    <div
      v-if="eyebrow || meta"
      class="ui-coach-card__head"
    >
      <span class="ui-coach-card__eyebrow">{{ eyebrow }}</span>
      <span
        v-if="meta"
        class="ui-coach-card__meta"
      >{{ meta }}</span>
    </div>
    <h2
      :id="titleId"
      ref="title"
      class="ui-coach-card__title"
      tabindex="-1"
    >
      {{ title }}
    </h2>
    <div class="ui-coach-card__body">
      <slot />
    </div>
    <div
      v-if="$slots.info"
      class="ui-coach-card__info"
    >
      <span class="ui-coach-card__info-label">{{ infoLabel }}</span>
      <slot name="info" />
    </div>
    <div
      v-if="$slots.actions"
      class="ui-coach-card__actions"
    >
      <slot name="actions" />
    </div>
  </section>
</template>

<style lang="scss" scoped>
.ui-coach-card {
  position:       fixed;
  z-index:        calc(var(--dev-z-tour) + 1);
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  max-width:      calc(100vw - 32px);
  max-height:     calc(100vh - 32px);
  overflow-y:     auto;
  padding:        var(--dev-space-5);
  background:     var(--body-bg);
  color:          var(--body-text);
  border:         1px solid var(--border);
  border-top:     3px solid var(--dev-accent);
  border-radius:  var(--dev-r-ctl);
  box-shadow:     var(--dev-shadow-popover);
  white-space:    normal;
}

.ui-coach-card__head {
  display:         flex;
  justify-content: space-between;
  gap:             var(--dev-space-3);
  color:           var(--dev-text-secondary, var(--muted));
  font-size:       var(--dev-font-sm);
  line-height:     var(--dev-font-sm-lh);
}

.ui-coach-card__eyebrow {
  min-width:     0;
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
}

.ui-coach-card__meta {
  flex:                 none;
  font-variant-numeric: tabular-nums;
}

.ui-coach-card__title {
  margin:      0;
  font-size:   var(--dev-font-lg);
  font-weight: 600;
  line-height: var(--dev-font-lg-lh);

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
  }

  &:focus:not(:focus-visible) { outline: none; }
}

.ui-coach-card__body {
  min-width: 0;
}

.ui-coach-card__info {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  padding:        var(--dev-space-3);
  background:     var(--dev-card-bg);
  border:         1px solid var(--dev-card-border);
  border-radius:  var(--dev-r-ctl);
}

.ui-coach-card__info-label {
  color:       var(--dev-accent);
  font-size:   var(--dev-font-sm);
  font-weight: 600;
  line-height: var(--dev-font-sm-lh);
}

.ui-coach-card__actions {
  display:         flex;
  flex-wrap:       wrap;
  justify-content: flex-end;
  align-items:     center;
  gap:             var(--dev-space-2);
  margin-top:      var(--dev-space-1);
}
</style>
