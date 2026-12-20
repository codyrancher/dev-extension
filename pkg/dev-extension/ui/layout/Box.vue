<script>
// Generic surface, positioning, and spacing container on the token scale.
// Replaces one-off `<div>` wrappers that apply padding, border, radius, background, scroll, or overlay positioning.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiBox',

  props: {
    as: {
      type:      String,
      default:   'div',
      validator: (v) => ['div', 'section', 'article', 'aside', 'main', 'nav', 'form'].includes(v),
    },

    pad: {
      type:      [String, Number],
      default:   0,
      validator: (v) => Number(v) === 0 || SPACE.includes(Number(v)),
    },

    tone: {
      type:      String,
      default:   'transparent',
      validator: (v) => ['transparent', 'surface', 'raised', 'sunk', 'accent', 'subtle', 'warning', 'terminal', 'band'].includes(v),
    },

    /** A 1px edge; `'clear'` is a transparent one, so a borderless box's contents line up with a bordered sibling's. */
    bordered: {
      type:      [Boolean, String],
      default:   false,
      validator: (v) => typeof v === 'boolean' || v === 'clear',
    },

    borderStyle: {
      type:      String,
      default:   'solid',
      validator: (v) => ['solid', 'dashed'].includes(v),
    },

    /**
     * A bordered box's edge in a --status-* color, over a tint of it: something staged and still to go
     * (`attention`), marked good (`done`), set aside (`idle`), or news to act on (`info`, a notice with its action).
     * '' keeps the card border.
     */
    edgeTone: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'attention', 'done', 'idle', 'info'].includes(v),
    },

    /** `left`: a 2px rule down the left edge with room after it, a reply under what it answers. */
    rule: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'left'].includes(v),
    },

    radius: {
      type:      String,
      default:   'none',
      validator: (v) => ['none', 'xs', 'ctl', 'card'].includes(v),
    },

    fill: {
      type:    Boolean,
      default: false,
    },

    /** Prevent flex shrinking in a column or row. */
    compact: {
      type:    Boolean,
      default: false,
    },

    scroll: {
      type:      String,
      default:   'none',
      validator: (v) => ['none', 'y', 'x', 'both'].includes(v),
    },

    /** Omit top padding (useful for stacked sections below an already-padded header or bar). */
    flushTop: {
      type:    Boolean,
      default: false,
    },

    /** Omit bottom padding: a pinned footer inside it then meets the edge it is pinned to (Next up's findings sheet). */
    flushBottom: {
      type:    Boolean,
      default: false,
    },

    /** Pad the bottom by the device's safe area (the home bar), so a footer's controls stay clear of it. */
    safeBottom: {
      type:    Boolean,
      default: false,
    },

    /** Apply standard page inset padding (`var(--dev-inset)`). */
    inset: {
      type:    Boolean,
      default: false,
    },

    /**
     * Apply standard horizontal content gutter (`true` = 10px, `'wide'` = 18px desktop / 10px mobile,
     * `'transcript'` = `--dev-transcript-inset`, 16px desktop / 10px mobile: the one inset around everything in a
     * conversation). A `'transcript'` box that scrolls (`scroll="y"`) keeps its scrollbar's gutter and takes its
     * width out of its right padding, so its content ends at the inset whether a scrollbar shows or not; and it is
     * the containing block of anything absolutely placed inside it, so nothing in the history escapes its scroll.
     */
    gutter: {
      type:    [Boolean, String],
      default: false,
    },

    /**
     * Pulled out sideways by its own padding and border, so what is inside it starts where the text
     * around it does.
     */
    bleed: {
      type:    Boolean,
      default: false,
    },

    /** Top padding of the gutter's own width: the first thing in it as far below the edge above as from the sides. */
    insetTop: {
      type:    Boolean,
      default: false,
    },

    /** Bottom padding of the gutter's own width, and the device's safe area under it (a composer at a box's foot). */
    insetBottom: {
      type:    Boolean,
      default: false,
    },

    /**
     * Side padding on the space scale when it is not `pad`'s (`0` for none): a box with room above and
     * below its contents and none beside them, or the reverse.
     */
    padInline: {
      type:      [String, Number],
      default:   null,
      validator: (v) => v === null || Number(v) === 0 || SPACE.includes(Number(v)),
    },

    /** Reserve top padding (32px desktop / 30px mobile) to clear a floating corner toolbar. */
    clearance: {
      type:    Boolean,
      default: false,
    },

    /** Positioning mode for local overlay anchoring. */
    position: {
      type:      String,
      default:   'static',
      validator: (v) => ['static', 'relative', 'absolute'].includes(v),
    },

    /**
     * Floating overlay anchor inside a `position="relative"` parent. `top-inset` is the top right of a
     * conversation, its right edge on the conversation's one inset (`--dev-transcript-inset`).
     */
    anchor: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'top-right', 'top-inset', 'bottom-right', 'above'].includes(v),
    },

    /** Fade in on parent hover/focus-within (always visible on coarse touch pointers). */
    hoverReveal: {
      type:    Boolean,
      default: false,
    },

    /** Absolute pointer-transparent overlay matching its relative parent's box (e.g. ghost text layer). */
    overlay: {
      type:    Boolean,
      default: false,
    },

    /** Establish an isolated stacking context (`position: relative; z-index: 0`). */
    layer: {
      type:    Boolean,
      default: false,
    },

    /** Highlight border with accent color (e.g. focused composite input container). */
    focusRing: {
      type:    Boolean,
      default: false,
    },

    /** Horizontal indent or alignment within a column ('start' indents from left; 'end' aligns right up to 78%). */
    indent: {
      type:      String,
      default:   'none',
      validator: (v) => ['none', 'start', 'end'].includes(v),
    },

    /** Optional max-width constraint (e.g. '1000px'). */
    maxWidth: {
      type:    String,
      default: '',
    },

    /** Optional min-width constraint (e.g. '240px'). */
    minWidth: {
      type:    String,
      default: '',
    },

    /** Optional max-height constraint (e.g. '160px'). */
    maxHeight: {
      type:    String,
      default: '',
    },

    /** Optional min-height constraint (e.g. '320px'). */
    minHeight: {
      type:    String,
      default: '',
    },

    /**
     * `scroll-padding-top` of a scroller with a sticky bar at its top (a CSS length, e.g. '42px'; a number is px):
     * scrollIntoView, focus and a landing then stop clear of the bar rather than under it.
     */
    scrollPadTop: {
      type:    [String, Number],
      default: '',
    },

    /** Clip overflowing children (`overflow: hidden`). */
    clip: {
      type:    Boolean,
      default: false,
    },

    /** Prevent flex shrinking when false (`flex-shrink: 0`). */
    shrink: {
      type:    Boolean,
      default: true,
    },

    /** Full-viewport fixed sheet overlay (e.g. mobile discussion sheet). */
    sheet: {
      type:    Boolean,
      default: false,
    },

    /** Center horizontally with margin-inline: auto and width: 100%. */
    center: {
      type:    Boolean,
      default: false,
    },

    /** Lock to viewport height with overflow: hidden. */
    viewport: {
      type:    Boolean,
      default: false,
    },

    /** Fixed dimmed backdrop scrim behind an expanded panel. */
    backdrop: {
      type:    Boolean,
      default: false,
    },

    /** Elevate above a backdrop scrim with relative z-index. */
    elevated: {
      type:    Boolean,
      default: false,
    },

    /**
     * Shown only on a wide screen (`wide`) or only on a phone (`narrow`, 760px and under): the same thing placed where
     * each layout reads it (the Releases page's next 30 days beside its panel, and above its list on a phone).
     */
    only: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'wide', 'narrow'].includes(v),
    },
  },

  data() {
    return {
      /** A transcript scroller's own scrollbar width, measured: 10 for a thin one, 0 for an overlay one. */
      scrollbarWidth: 0,
    };
  },

  computed: {
    gutterWidth() {
      return this.gutter === 'wide' ? 'var(--dev-gutter-wide, 18px)' : this.gutter === 'transcript' ? 'var(--dev-transcript-inset, 16px)' : 'var(--dev-space-4)';
    },

    /** A conversation's scrolling transcript: its right edge is the inset, whatever the scrollbar takes. */
    transcriptScroller() {
      return this.gutter === 'transcript' && (this.scroll === 'y' || this.scroll === 'both');
    },

    boxStyle() {
      const style = {};

      if (this.inset) {
        style.padding = 'var(--dev-page-top, var(--dev-space-2)) var(--dev-inset) var(--dev-inset)';
      } else if (this.gutter) {
        const px = this.gutterWidth;
        const py = Number(this.pad) > 0 ? spaceVar(this.pad) : '0px';

        style.padding = `${ py } ${ px }`;
      } else if (Number(this.pad) > 0) {
        style.padding = spaceVar(this.pad);
      }
      if (this.padInline !== null) {
        style.paddingInline = Number(this.padInline) > 0 ? spaceVar(this.padInline) : '0px';
      }
      if (this.gutter && (this.insetTop || this.insetBottom)) {
        const px = this.gutterWidth;

        if (this.insetTop) {
          style.paddingTop = px;
        }
        if (this.insetBottom) {
          style.paddingBottom = `calc(${ px } + env(safe-area-inset-bottom, 0px))`;
        }
      }
      if (this.transcriptScroller) {
        style.paddingRight = `max(0px, calc(var(--dev-transcript-inset, 16px) - ${ this.scrollbarWidth }px))`;
      }
      if (this.bleed && !this.inset) {
        const px = this.gutter ? this.gutterWidth : Number(this.pad) > 0 ? spaceVar(this.pad) : '0px';

        style.marginInline = `calc(-1 * (${ px } + ${ this.bordered ? '1px' : '0px' }))`;
      }
      if (this.clearance) {
        style.paddingTop = '32px';
      }
      if (this.flushTop) {
        style.paddingTop = '0px';
      }
      if (this.flushBottom) {
        style.paddingBottom = '0px';
      }
      if (this.safeBottom) {
        style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
      }
      if (this.maxWidth) {
        style.maxWidth = this.maxWidth;
      }
      if (this.minWidth) {
        style.minWidth = this.minWidth;
      }
      if (this.maxHeight) {
        style.maxHeight = this.maxHeight;
      }
      if (this.minHeight) {
        style.minHeight = this.minHeight;
      }
      if (this.scrollPadTop !== '' && this.scrollPadTop !== null) {
        style.scrollPaddingTop = typeof this.scrollPadTop === 'number' ? `${ this.scrollPadTop }px` : this.scrollPadTop;
      }

      return style;
    },
  },

  mounted() {
    if (this.transcriptScroller) {
      this.measureScrollbar();
      if (typeof ResizeObserver !== 'undefined') {
        this.resized = new ResizeObserver(() => this.measureScrollbar());
        this.resized.observe(this.$el);
      }
    }
  },

  beforeUnmount() {
    this.resized?.disconnect();
  },

  methods: {
    /** The scrollbar's width: what the box is wide less what its content gets and its borders. */
    measureScrollbar() {
      const el = this.$el;

      if (!el || typeof getComputedStyle === 'undefined') {
        return;
      }
      const cs = getComputedStyle(el);
      const width = el.offsetWidth - el.clientWidth - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0);

      this.scrollbarWidth = Math.max(0, Math.round(width));
    },
  },
};
</script>

<template>
  <component
    :is="as"
    class="ui-box"
    :class="[
      `ui-box--tone-${ tone }`,
      `ui-box--radius-${ radius }`,
      `ui-box--scroll-${ scroll }`,
      `ui-box--pos-${ position }`,
      `ui-box--indent-${ indent }`,
      anchor ? `ui-box--anchor-${ anchor }` : '',
      edgeTone ? `ui-box--edge-${ edgeTone }` : '',
      rule ? `ui-box--rule-${ rule }` : '',
      {
        'ui-box--bordered':     bordered === true,
        'ui-box--bordered-clear': bordered === 'clear',
        'ui-box--gutter-stable': transcriptScroller,
        'ui-box--dashed':       bordered && borderStyle === 'dashed',
        'ui-box--fill':         fill,
        'ui-box--clip':         clip,
        'ui-box--no-shrink':    !shrink,
        'ui-box--compact':      compact,
        'ui-box--hover-reveal': hoverReveal,
        'ui-box--overlay':      overlay,
        'ui-box--layer':        layer,
        'ui-box--focus-ring':   focusRing,
        'ui-box--sheet':        sheet,
        'ui-box--center':       center,
        'ui-box--viewport':     viewport,
        'ui-box--backdrop':     backdrop,
        'ui-box--elevated':     elevated,
        'ui-box--only-wide':    only === 'wide',
        'ui-box--only-narrow':  only === 'narrow',
      },
    ]"
    :style="boxStyle"
  >
    <slot />
  </component>
</template>

<style lang="scss" scoped>
.ui-box {
  min-width:  0;
  min-height: 0;
  box-sizing: border-box;

  &--tone-transparent { background: transparent; }
  &--tone-surface     { background: var(--body-bg); }
  &--tone-raised      { background: var(--dev-card-bg); }
  &--tone-sunk        { background: var(--sortable-table-header-bg); }
  /*
   * `band`: kept as a name so a host that asks for it still draws, but it draws nothing of its own (the
   * person, 2026-11-27: Next up looks like every other widget). `pad` is an inline style, so only
   * `!important` takes it away.
   */
  &--tone-band        { background: transparent; padding: 0 !important; }
  // The ground for what is drawn opaque inside it over a translucent card (StickyBar's accent tone).
  &--tone-terminal    { background: var(--terminal-bg, var(--body-bg)); --dev-ground: var(--terminal-bg, var(--body-bg)); }
  &--tone-accent      { background: color-mix(in srgb, var(--dev-accent) 12%, transparent); }
  &--tone-subtle      { background: color-mix(in srgb, var(--body-text) 4%, transparent); }
  &--tone-warning     { background: color-mix(in srgb, var(--warning) 8%, transparent); }

  &--bordered         { border: 1px solid var(--dev-card-border); }
  &--bordered-clear   { border: 1px solid transparent; }
  /*
   * A transcript scroller (`transcriptScroller`) is also `position: relative`. Screen-reader-only text in a turn
   * (a button's `ui-button__said`) is absolutely placed, and without a positioned scroller it was placed against the
   * conversation's root instead, outside this box's clip, hanging below the conversation by the history's whole
   * height: the dialog body or sheet that held the conversation grew by that much and scrolled as one.
   */
  &--gutter-stable    { scrollbar-gutter: stable; position: relative; }
  &--gutter-stable    { overscroll-behavior-y: contain; }
  &--bordered#{&}--tone-accent  { border-color: color-mix(in srgb, var(--dev-accent) 26%, transparent); }
  &--bordered#{&}--tone-subtle  { border-color: color-mix(in srgb, var(--body-text) 9%, transparent); }
  &--bordered#{&}--tone-warning { border-color: color-mix(in srgb, var(--warning) 35%, transparent); }
  &--dashed           { border-style: dashed; }

  &--edge-attention   { --ui-box-edge: var(--status-attention); }
  &--edge-done        { --ui-box-edge: var(--status-done); }
  &--edge-idle        { --ui-box-edge: var(--status-idle); }
  &--edge-info        { --ui-box-edge: var(--status-info); }

  &--edge-attention,
  &--edge-done,
  &--edge-idle,
  &--edge-info {
    border-color: var(--ui-box-edge);
    background:   color-mix(in srgb, var(--ui-box-edge) 7%, var(--body-bg));
  }

  &--rule-left {
    border-left:  2px solid var(--dev-card-border);
    padding-left: var(--dev-space-3);
  }

  &--focus-ring       { border-color: var(--dev-accent); }

  &--radius-none      { border-radius: 0; }
  &--radius-xs        { border-radius: var(--dev-r-xs); }
  &--radius-ctl       { border-radius: var(--dev-r-ctl); }
  &--radius-card      { border-radius: var(--dev-card-radius); }

  &--fill             { display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; }
  &--no-shrink        { flex-shrink: 0; }
  &--compact          { flex: 0 0 auto; }

  &--scroll-none      { overflow: visible; }
  &--scroll-y         { overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; }
  &--scroll-x         { overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }
  &--scroll-both      { overflow: auto; scrollbar-width: thin; }
  &--clip             { overflow: hidden; }

  &--pos-relative     { position: relative; }
  &--pos-absolute     { position: absolute; }
  &--layer            { position: relative; z-index: 0; }

  &--overlay {
    position:       absolute;
    inset:          0;
    overflow:       hidden;
    color:          transparent;
    white-space:    pre-wrap;
    overflow-wrap:  break-word;
    pointer-events: none;
    z-index:        1;

    :deep(.mc-chat__draft-img) {
      position: relative;

      img {
        position:      absolute;
        left:          0.05em;
        top:           50%;
        width:         1.5em;
        height:        1.3em;
        transform:     translateY(-50%);
        object-fit:    cover;
        border-radius: var(--dev-r-xs);
        box-shadow:    0 0 0 1px var(--border);
        // The one thing on the layer a press lands on: it opens the picture large (the composer's viewer).
        cursor:         zoom-in;
        pointer-events: auto;
      }
    }
  }

  &--anchor-top-right {
    position: absolute;
    top:      var(--dev-space-1);
    right:    var(--dev-space-3);
    z-index:  6;
  }

  &--anchor-top-inset {
    position: absolute;
    top:      var(--dev-space-1);
    right:    var(--dev-transcript-inset, 16px);
    z-index:  6;
  }

  &--anchor-bottom-right {
    position: absolute;
    right:    var(--dev-space-3);
    bottom:   var(--dev-space-2);
    z-index:  4;
  }

  &--anchor-above {
    position:      absolute;
    left:          0;
    right:         0;
    bottom:        100%;
    z-index:       10;
    margin-bottom: var(--dev-space-1);
    box-shadow:    0 -4px 16px var(--shadow, var(--border));
  }

  &--hover-reveal {
    padding:         2px;
    border-radius:   var(--dev-r-ctl);
    background:      color-mix(in srgb, var(--terminal-bg, var(--body-bg)) 88%, transparent);
    backdrop-filter: blur(3px);
    opacity:         0;
    pointer-events:  none;
    transition:      opacity 0.15s ease;
  }

  &--pos-relative:hover > &--hover-reveal,
  &--hover-reveal:focus-within {
    opacity:        1;
    pointer-events: auto;
  }

  @media (pointer: coarse) {
    &--hover-reveal {
      opacity:        1;
      pointer-events: auto;
    }
  }

  &--indent-start {
    margin-left: 36px;

    @media (max-width: 760px) {
      margin-left: 14px;
    }
  }

  &--indent-end {
    align-self: flex-end;
    max-width:  78%;
  }

  &[data-found='true'] {
    box-shadow: 0 0 0 2px var(--dev-accent);
  }

  // Over the page and its shell header (z-index 100, which held the sheet's back button under it),
  // and under the drawer panel and modals (--dev-z-panel, --dev-z-modal), so a dialog opened from a
  // sheet still comes up over it. 200 is what the rail's phone conversation sheet had before the
  // 0.3.861 migration.
  &--sheet {
    position:       fixed;
    inset:          0;
    z-index:        200;
    display:        flex;
    flex-direction: column;
    height:         auto;
    max-width:      none;
    margin:         0;
    border:         0;
    border-radius:  0;
    padding-bottom: env(safe-area-inset-bottom);
  }

  &--center {
    width:         100%;
    margin-inline: auto;
  }

  &--viewport {
    height:   100%;
    overflow: hidden;
  }

  &--backdrop {
    position:   fixed;
    inset:      0;
    z-index:    40;
    background: color-mix(in srgb, var(--body-bg) 72%, transparent);
  }

  &--elevated {
    position: relative;
    z-index:  45;
  }
}

// Each hides only where it is not wanted, so where it shows it keeps the display the rest of its props gave it.
@media (min-width: 761px) {
  .ui-box--only-narrow { display: none; }
}

@media (max-width: 760px) {
  .ui-box--only-wide { display: none; }
}
</style>
