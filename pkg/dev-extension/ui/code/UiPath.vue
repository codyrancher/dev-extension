<script>
// A file's path where there is not room for all of it: whole words give way from the front.
//
// The directory goes first, a segment at a time, then the leading words of the name - split at
// dots, dashes, underscores and camelCase humps (path-parts.mjs) - behind one ellipsis, until what
// is left fits: `…nav/Group.vue`, `…io.roletemplate.js`, `…DetailEdit.test.ts`. Never half a word,
// and the name's last word and its extension stay whole while they fit at all; past that they are
// cut from the front as well. A place's line (`:169`) is never cut: the end is never given an
// ellipsis, which is what took it (`…cluster.po.ts:…`).
//
// The text is measured (a canvas, in the font it is drawn in, its weight included) against the
// room the element is given, again whenever that room or its container's changes and once the
// page's fonts are in, and what is drawn is checked against it: a fit made in room that has since
// shrunk, or that the canvas got wrong by a few pixels, is fitted again in that much less room. Its width is the whole path's, held to its
// container, so what it shows never changes how much room it has - a cut that made it narrower
// would otherwise never be undone when the room grew. The whole path is its title, and its
// accessible text: the cut is only what is drawn.
import { pathWords, fitPath } from './path-parts.mjs';

let canvas = null;

/**
 * The font an element is drawn in, weight included, as a canvas takes it: from its parts, because
 * the computed `font` shorthand is empty wherever a font property it cannot express is set (a
 * variant), and an empty font would leave the path uncut.
 */
function fontOf(el) {
  const style = getComputedStyle(el);

  return [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].filter(Boolean).join(' ');
}

/** Width of `text` in `font`, by a canvas kept for every path on the page. */
function widthOf(text, font) {
  if (typeof document === 'undefined') {
    return 0;
  }
  canvas = canvas || document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    return 0;
  }
  context.font = font;

  return context.measureText(text).width;
}

export default {
  name: 'UiPath',

  props: {
    path: {
      type:    String,
      default: '',
    },

    /** Just the file's name, without its directory. */
    nameOnly: {
      type:    Boolean,
      default: false,
    },

    mono: {
      type:    Boolean,
      default: false,
    },

    size: {
      type:      String,
      default:   'inherit',
      validator: (v) => ['inherit', 'xs', 'sm', 'md'].includes(v),
    },

    weight: {
      type:      String,
      default:   'inherit',
      validator: (v) => ['inherit', 'normal', 'semibold'].includes(v),
    },
  },

  data() {
    return {
      font:  '',
      room:  Infinity,
      /** Pixels the drawing showed the canvas's measure short by, taken off the room. */
      short: 0,
    };
  },

  computed: {
    words() {
      return pathWords(this.path, { nameOnly: this.nameOnly });
    },

    whole() {
      const {
        dir, head, tail, ext, line,
      } = this.words;

      return `${ dir.join('') }${ head.join('') }${ tail }${ ext }${ line }`;
    },

    /** The whole path's width, plus a pixel for rounding: the element's own width, held to its container. */
    wholeStyle() {
      return this.font ? { width: `${ Math.ceil(widthOf(this.whole, this.font)) + 1 }px` } : null;
    },

    shown() {
      if (!this.font || this.room === Infinity) {
        return { text: this.whole, cut: false, over: false };
      }

      return fitPath(this.words, this.room - this.short, (text) => widthOf(text, this.font));
    },
  },

  watch: {
    path() {
      this.$nextTick(this.measure);
    },
  },

  mounted() {
    this.measure();
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.measure());
      this.observer.observe(this.$el);
      if (this.$el.parentElement) {
        this.observer.observe(this.$el.parentElement);
      }
    }
    document.fonts?.ready?.then(() => this.measure());
  },

  beforeUnmount() {
    this.observer?.disconnect();
  },

  methods: {
    measure() {
      const el = this.$el;

      if (!el?.isConnected) {
        return;
      }
      this.font = fontOf(el);
      this.room = el.clientWidth || Infinity;
      this.short = 0;
      this.$nextTick(() => this.check(3));
    },

    /** Whether what is drawn overflows its room after all; if it does, fit it again in that much less, a few times at most. */
    check(tries) {
      const shown = this.$refs.shown;

      if (!shown?.isConnected || this.room === Infinity || tries <= 0) {
        return;
      }
      const over = shown.scrollWidth - shown.clientWidth;

      if (over > 0) {
        this.short += over + 1;
        this.$nextTick(() => this.check(tries - 1));
      }
    },
  },
};
</script>

<template>
  <span
    class="ui-path"
    :class="[`ui-path--size-${ size }`, `ui-path--weight-${ weight }`, { 'ui-path--mono': mono }]"
    :style="wholeStyle"
    v-clean-tooltip="path || undefined"
  >
    <span class="ui-path__whole">{{ path }}</span>
    <span
      ref="shown"
      class="ui-path__shown"
      aria-hidden="true"
    >{{ shown.text }}</span>
  </span>
</template>

<style lang="scss" scoped>
.ui-path {
  position:       relative;
  display:        inline-block;
  max-width:      100%;
  overflow:       hidden;
  white-space:    nowrap;
  vertical-align: bottom;

  &--mono { font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace); }

  &--size-xs { font-size: 11px; }
  &--size-sm { font-size: 12px; }
  &--size-md { font-size: 13px; }

  &--weight-normal   { font-weight: 400; }
  &--weight-semibold { font-weight: 600; }
}

// What is drawn: the words that fit, cut at the front only. Clipped, never given an ellipsis at
// the end, which would take a place's line number; in practice nothing is over (check()).
.ui-path__shown {
  display:  block;
  overflow: hidden;
}

// The whole path, for a screen reader and for copying the name of the tab: not drawn.
.ui-path__whole {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}
</style>
