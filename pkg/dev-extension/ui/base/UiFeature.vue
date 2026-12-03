<script>
/**
 * One point of a story, as a tile: an icon in a tinted 32px square (its `hue`, a categorical `--dev-hue-*`), a
 * `title` at 14/20 semibold and the default slot under it at 13/18 in the secondary text. A `meta` slot under
 * that holds small facts (chips, a link). With `interactive` the whole tile is a button that emits `select`
 * (a tile that takes you to where its point is made); its title is the button's name and the rest its
 * description. Several go in a Grid.
 */
export default {
  name: 'UiFeature',

  props: {
    /** The icon font class (`icon-play`, `icon-flask`). */
    icon: {
      type:    String,
      default: '',
    },
    /** The categorical hue of the icon and its square: violet, blue, green, orange, red, teal, gray or mauve. */
    hue: {
      type:    String,
      default: 'blue',
      validator(v) {
        return ['violet', 'blue', 'green', 'orange', 'red', 'teal', 'gray', 'mauve'].includes(v);
      },
    },
    title: {
      type:     String,
      required: true,
    },
    /** The whole tile is a button that emits `select`. */
    interactive: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['select'],

  data() {
    return { uid: `ui-feature-${ Math.random().toString(36).slice(2, 9) }` };
  },

  computed: {
    /** A button's description: its text, then its meta (where it leads). */
    describedBy() {
      return [this.$slots.default && `${ this.uid }-body`, this.$slots.meta && `${ this.uid }-meta`].filter(Boolean).join(' ') || undefined;
    },
  },
};
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    class="ui-feature"
    :class="[`ui-feature--hue-${ hue }`, { 'ui-feature--interactive': interactive }]"
    :type="interactive ? 'button' : undefined"
    :aria-labelledby="interactive ? `${ uid }-title` : undefined"
    :aria-describedby="interactive ? describedBy : undefined"
    @click="interactive && $emit('select')"
  >
    <span
      v-if="icon"
      class="ui-feature__mark"
      aria-hidden="true"
    >
      <i :class="icon" />
    </span>
    <span class="ui-feature__text">
      <span
        :id="`${ uid }-title`"
        class="ui-feature__title"
      >{{ title }}</span>
      <span
        v-if="$slots.default"
        :id="`${ uid }-body`"
        class="ui-feature__body"
      ><slot /></span>
      <span
        v-if="$slots.meta"
        :id="`${ uid }-meta`"
        class="ui-feature__meta"
      ><slot name="meta" /></span>
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-feature {
  --ui-feature-hue: var(--dev-hue-blue);

  display:               grid;
  grid-template-columns: 32px minmax(0, 1fr);
  column-gap:            12px;
  align-items:           start;
  box-sizing:            border-box;
  width:                 100%;
  min-width:             0;
  height:                100%;
  margin:                0;
  padding:               14px 16px;
  border:                1px solid var(--border);
  border-radius:         var(--dev-card-radius);
  background:            var(--dev-card-bg, var(--body-bg));
  color:                 var(--body-text);
  font:                  inherit;
  text-align:            left;
  // Rancher sets `button { white-space: nowrap }`: an interactive tile is a button, and its words must wrap.
  white-space:           normal;

  &--interactive {
    cursor:     pointer;
    transition: border-color 120ms ease, background-color 120ms ease;

    &:focus-visible {
      outline:        2px solid var(--dev-accent);
      outline-offset: 2px;
    }
  }

  @media (hover: hover) {
    &--interactive:hover {
      border-color: color-mix(in srgb, var(--dev-accent) 55%, var(--border));
      background:   color-mix(in srgb, var(--dev-accent) 4%, var(--dev-card-bg, var(--body-bg)));
    }
  }
}

.ui-feature--hue-violet { --ui-feature-hue: var(--dev-hue-violet); }
.ui-feature--hue-blue   { --ui-feature-hue: var(--dev-hue-blue); }
.ui-feature--hue-green  { --ui-feature-hue: var(--dev-hue-green); }
.ui-feature--hue-orange { --ui-feature-hue: var(--dev-hue-orange); }
.ui-feature--hue-red    { --ui-feature-hue: var(--dev-hue-red); }
.ui-feature--hue-teal   { --ui-feature-hue: var(--dev-hue-teal); }
.ui-feature--hue-gray   { --ui-feature-hue: var(--dev-hue-gray); }
.ui-feature--hue-mauve  { --ui-feature-hue: var(--dev-hue-mauve); }

.ui-feature__mark {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           32px;
  height:          32px;
  border-radius:   var(--dev-r-ctl, 4px);
  background:      color-mix(in srgb, var(--ui-feature-hue) 16%, transparent);
  color:           var(--ui-feature-hue);
  font-size:       16px;
}

.ui-feature__text {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);
  min-width:      0;
}

.ui-feature__title {
  font-size:   var(--dev-font-base);
  font-weight: 600;
  line-height: var(--dev-font-base-lh);
}

.ui-feature__body {
  color:       var(--dev-text-secondary, var(--muted));
  font-size:   var(--dev-font-md);
  line-height: var(--dev-font-md-lh);
  text-wrap:   pretty;
}

.ui-feature__meta {
  display:   flex;
  flex-wrap: wrap;
  gap:       var(--dev-space-3);
  margin-top: var(--dev-space-2);
}

@media (max-width: 760px) {
  .ui-feature { padding: 12px; }
}
</style>
