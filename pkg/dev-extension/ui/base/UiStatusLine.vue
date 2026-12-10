<script>
// One line of a checklist or a state: a 16px glyph that says the state, the sentence, and under it the cluster's own
// reason quoted (`quote`) and what to do (`fix`). Setup's checks, its "Dev is installed." lines and the removal's end
// lines are these (P2's design 1.3 to 2.5). No dot: the state is a glyph and the words, in the soft status palette.
//
// A line that passed, waits or informs is quiet (muted); one that warns or failed is in body ink, so the eye finds
// the line that needs something. The glyph column keeps its width in every state, so lines do not move as they
// resolve, and the line keeps its height while running.
//
// `trail` is what ticks, a row's time ("· 40 s"): muted, right after the sentence, in tabular figures so it does not
// jiggle, and hidden from screen readers, so a live region around the lines speaks a line when its state or words
// change and not every second (designs/workspace-start, 2.).
const GLYPHS = {
  ok:      'icon-checkmark',
  warn:    'icon-warning',
  error:   'icon-error',
  info:    'icon-info-circle',
  running: 'icon-spinner icon-spin',
};

/** What a screen reader hears before the sentence, since the glyph says it only by shape and color. */
const SPOKEN = {
  ok: 'Passed', warn: 'Warning', error: 'Failed', info: '', running: 'Checking', idle: 'Not started',
};

export default {
  name: 'UiStatusLine',

  props: {
    /** `ok`, `warn`, `error`, `running`, `idle` (a hollow ring) or `info`. */
    state: {
      type:      String,
      default:   'info',
      validator: (v) => ['ok', 'warn', 'error', 'running', 'idle', 'info'].includes(v),
    },

    /** Body ink even when the state is quiet: a line that is the point of its card ("7 of 7 services are running."). */
    strong: {
      type:    Boolean,
      default: false,
    },

    /** The words a screen reader says before the sentence, when the state's own word is wrong for it. */
    spoken: {
      type:    String,
      default: null,
    },
  },

  // `this.$props.state`, never `this.state`: Rancher's shell gives every component a `state` of its own (the fetch
  // mixin's), which a component's `this` finds before its prop.
  computed: {
    glyph() {
      return GLYPHS[this.$props.state] || '';
    },

    loud() {
      return this.strong || this.$props.state === 'warn' || this.$props.state === 'error';
    },

    said() {
      return this.spoken ?? SPOKEN[this.$props.state] ?? '';
    },
  },
};
</script>

<template>
  <div
    class="ui-status-line"
    :class="[`ui-status-line--${ state }`, { 'ui-status-line--loud': loud }]"
    :data-state="state"
  >
    <span
      class="ui-status-line__glyph"
      aria-hidden="true"
    >
      <i
        v-if="glyph"
        :class="`icon ${ glyph }`"
      />
      <span
        v-else
        class="ui-status-line__ring"
      />
    </span>
    <span class="ui-status-line__body">
      <span class="ui-status-line__head">
        <span class="ui-status-line__text">
          <span
            v-if="said"
            class="ui-status-line__sr"
          >{{ said }}: </span><slot />
        </span>
        <span
          v-if="$slots.trail"
          class="ui-status-line__trail"
          aria-hidden="true"
        ><slot name="trail" /></span>
      </span>
      <span
        v-if="$slots.quote"
        class="ui-status-line__quote"
      ><slot name="quote" /></span>
      <span
        v-if="$slots.fix"
        class="ui-status-line__fix"
      ><slot name="fix" /></span>
    </span>
  </div>
</template>

<style lang="scss" scoped>
.ui-status-line {
  display:               grid;
  grid-template-columns: 16px minmax(0, 1fr);
  column-gap:            var(--dev-space-2);
  align-items:           start;
  min-width:             0;
  color:                 var(--muted);
  font-size:             13px;
  line-height:           18px;

  &--loud { color: var(--body-text); }
}

.ui-status-line__glyph {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           16px;
  height:          18px;
  font-size:       14px;

  .ui-status-line--ok &      { color: var(--status-done); }
  .ui-status-line--warn &    { color: var(--status-attention); }
  .ui-status-line--error &   { color: var(--status-error); }
  .ui-status-line--running & { color: var(--status-working); }
  .ui-status-line--info &,
  .ui-status-line--idle &    { color: var(--muted); }
}

.ui-status-line__ring {
  width:         12px;
  height:        12px;
  border:        1.5px solid var(--muted);
  border-radius: 50%;
}

.ui-status-line__body {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  min-width:      0;
}

.ui-status-line__head {
  display:     flex;
  flex-wrap:   wrap;
  align-items: baseline;
  column-gap:  var(--dev-space-2);
  min-width:   0;
}

.ui-status-line__text {
  flex:          0 1 auto;
  min-width:     0;
  overflow-wrap: anywhere;
}

.ui-status-line__trail {
  color:                var(--muted);
  font-weight:          normal;
  font-variant-numeric: tabular-nums;
  white-space:          nowrap;
}

.ui-status-line__sr {
  position: absolute;
  width:    1px;
  height:   1px;
  overflow: hidden;
  clip:     rect(0 0 0 0);
}

.ui-status-line__quote {
  padding-left:  var(--dev-space-2);
  border-left:   2px solid var(--border);
  color:         var(--muted);
  font-family:   var(--font-family-mono, monospace);
  font-size:     11px;
  line-height:   16px;
  overflow-wrap: anywhere;
  white-space:   pre-wrap;
}

.ui-status-line__fix {
  color:       var(--body-text);
  font-size:   12px;
  line-height: 16px;
}
</style>
