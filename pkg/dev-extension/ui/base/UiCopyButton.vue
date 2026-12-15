<script>
// A small copy control: a copy glyph that puts `text` on the clipboard and says "Copied" beside itself for a moment,
// to a screen reader too (politely). Where the clipboard refuses, what `selects` names is selected and the line says
// how to copy it. A press never takes the focus from where it was, so a composer keeps its cursor and a phone its
// keyboard; only the refusal moves it here, so the key press that copies the selection is not a field's.
import { copyOrSelect, copyStatus } from '../copy.mjs';

/** How long each outcome stays said: a refusal longer, since it asks the person to do something. */
const SAID_MS = { copied: 1500, selected: 6000, failed: 4000 };

export default {
  name: 'UiCopyButton',

  props: {
    /** What is copied, or a function answering it at the press (for content read from the page). */
    text: {
      type:     [String, Function],
      required: true,
    },

    /** Its name, saying what it copies: "Copy message", "Copy code". */
    label: {
      type:    String,
      default: 'Copy',
    },

    /**
     * `inline` in a row of controls; `corner` over the top right corner of the block it sits in, which is positioned
     * and marked `data-copy-block` (UiRichText's code and quotes, UiCode's `copy`).
     */
    placement: {
      type:      String,
      default:   'inline',
      validator: (v) => ['inline', 'corner'].includes(v),
    },

    /**
     * On a desktop, drawn only while what it belongs to is hovered or holds the focus (an inline control's nearest
     * `[data-copy-scope]`, a corner's `[data-copy-block]`), and while it is focused itself. On a phone, always.
     */
    reveal: {
      type:    Boolean,
      default: false,
    },

    /**
     * What is selected when the clipboard refuses: an element, a function answering one, or a selector looked up in
     * the nearest `[data-copy-scope]`. '' selects nothing.
     */
    selects: {
      type:    [String, Function, Object],
      default: '',
    },
  },

  emits: ['copied'],

  data() {
    return { outcome: '' };
  },

  computed: {
    said() {
      if (typeof window === 'undefined') {
        return copyStatus(this.outcome);
      }

      return copyStatus(this.outcome, window.navigator.platform, !!window.matchMedia?.('(hover: none)').matches);
    },
  },

  beforeUnmount() {
    clearTimeout(this.saidTimer);
  },

  methods: {
    target() {
      if (typeof this.selects === 'function') {
        return this.selects() || null;
      }
      if (typeof this.selects === 'string') {
        return this.selects ? this.$el?.closest?.('[data-copy-scope]')?.querySelector(this.selects) || null : null;
      }

      return this.selects || null;
    },

    async copy() {
      const text = typeof this.text === 'function' ? this.text() : this.text;
      const outcome = await copyOrSelect(String(text ?? ''), { select: this.target(), focus: this.$refs.button });

      this.outcome = outcome;
      clearTimeout(this.saidTimer);
      this.saidTimer = setTimeout(() => {
        this.outcome = '';
      }, SAID_MS[outcome] || 1500);
      if (outcome === 'copied') {
        this.$emit('copied');
      }
    },
  },
};
</script>

<template>
  <span
    class="ui-copy-btn"
    :class="[`ui-copy-btn--${ placement }`, { 'ui-copy-btn--reveal': reveal, 'ui-copy-btn--said': !!outcome }]"
  >
    <!-- Empty but there, so the live region is in place before it has anything to say. -->
    <span
      class="ui-copy-btn__said"
      role="status"
    >{{ said }}</span>
    <button
      ref="button"
      v-clean-tooltip="label"
      type="button"
      class="ui-copy-btn__button"
      :aria-label="label"
      @mousedown.prevent
      @click.stop="copy"
    >
      <span class="ui-copy-btn__face">
        <i
          class="icon"
          :class="outcome === 'copied' ? 'icon-checkmark' : 'icon-copy'"
          aria-hidden="true"
        />
      </span>
    </button>
  </span>
</template>

<style lang="scss" scoped>
.ui-copy-btn {
  display:     inline-flex;
  align-items: center;
  flex:        0 0 auto;
  min-width:   0;

  // Over a block's corner, clear of its edge: the block scrolls under it, the control stays.
  &--corner {
    position: absolute;
    top:      4px;
    right:    4px;
    z-index:  1;
  }
}

.ui-copy-btn__said {
  margin-right: var(--dev-space-2);
  color:        var(--muted);
  font-size:    var(--dev-font-xs);
  line-height:  var(--dev-font-xs-lh);
  white-space:  nowrap;

  &:empty { margin-right: 0; }
}

// Over code its words need a ground of their own, as the glyph's face has.
.ui-copy-btn--corner .ui-copy-btn__said:not(:empty) {
  padding:       2px 6px;
  border-radius: var(--dev-r-ctl);
  background:    var(--body-bg);
  color:         var(--body-text);
}

.ui-copy-btn__button {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           24px;
  height:          24px;
  min-height:      0;
  margin:          0;
  padding:         0;
  border:          none;
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  color:           var(--muted);
  font:            inherit;
  cursor:          pointer;

  &:hover,
  &:focus-visible { color: var(--body-text); }

  // The ring goes round the glyph a person sees, not round a phone's larger, invisible target.
  &:focus-visible { outline: none; }
  &:focus-visible .ui-copy-btn__face {
    outline:        var(--dev-focus-ring);
    outline-offset: 1px;
  }
}

.ui-copy-btn__face {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           24px;
  height:          24px;
  box-sizing:      border-box;
  border-radius:   var(--dev-r-ctl);
  transition:      background 0.12s ease;

  .icon {
    margin:    0;
    font-size: 12px;
  }
}

// In a row of 16px text (a turn's who and when), its 24px reach past the row rather than growing it.
.ui-copy-btn--inline .ui-copy-btn__button { margin: -4px 0; }

.ui-copy-btn__button:hover .ui-copy-btn__face { background: var(--nav-hover, var(--accent-btn)); }

// A glyph over code or a quote: its edge is a control's, 3:1 on whatever it sits on (WCAG 1.4.11).
.ui-copy-btn--corner .ui-copy-btn__face {
  border:     1px solid var(--dev-control-border);
  background: color-mix(in srgb, var(--body-bg) 88%, transparent);
}

.ui-copy-btn--corner .ui-copy-btn__button:hover .ui-copy-btn__face { background: var(--body-bg); }

.ui-copy-btn--said .icon-checkmark { color: var(--status-done); }

// A desktop with a mouse: out of the way until what it copies is under the pointer or holds the focus. Never on a
// screen that cannot hover, nor on a phone-wide one, where it is always there.
@media (hover: hover) and (min-width: 761px) {
  .ui-copy-btn--reveal {
    opacity:    0;
    transition: opacity 0.12s ease;
  }

  [data-copy-scope]:hover .ui-copy-btn--reveal.ui-copy-btn--inline,
  [data-copy-scope]:focus-within .ui-copy-btn--reveal.ui-copy-btn--inline,
  [data-copy-block]:hover .ui-copy-btn--reveal.ui-copy-btn--corner,
  [data-copy-block]:focus-within .ui-copy-btn--reveal.ui-copy-btn--corner,
  .ui-copy-btn--reveal:focus-within,
  .ui-copy-btn--reveal.ui-copy-btn--said {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-copy-btn--reveal,
  .ui-copy-btn__face { transition: none; }
}

// A finger's target: 44 square, its face still small. In a row the extra height reaches past the row rather than
// growing it, so every turn's header stays one line tall; in a corner it reaches into the block, from the corner.
@media (max-width: 760px) {
  .ui-copy-btn__button {
    width:  44px;
    height: 44px;
  }

  .ui-copy-btn__face {
    width:  28px;
    height: 28px;
  }

  .ui-copy-btn--inline .ui-copy-btn__button { margin: -14px -8px -14px 0; }

  .ui-copy-btn--corner {
    top:         0;
    right:       0;
    align-items: flex-start;
  }

  // Level with the face, which sits at the target's top right.
  .ui-copy-btn--corner .ui-copy-btn__said { margin-top: 9px; }

  .ui-copy-btn--corner .ui-copy-btn__button {
    align-items:     flex-start;
    justify-content: flex-end;
    padding:         5px;
  }
}
</style>
