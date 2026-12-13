<script>
// A box: one border, one corner, one inset and one gap, so two boxed things side by side are
// the same shape.
//
// There were seven of these, each written where it was first needed - a Settings card, a tool
// on the Tools page, an event source, a part of the automation editor, a share, a static site, a
// note. All of them were a 1px border and a 4px corner, and each chose its own padding, its own
// background and its own title row. Nothing in any one was wrong; side by side they were seven
// boxes that almost agreed. A box with a title in it is a `Section boxed`, which draws this.
//
// `interactive` and `selected` are the option card - a box the whole of which is pressed, and
// the one that is chosen - which three dialogs drew for themselves as well.
import { SPACE, spaceVar } from '../tokens';

const step = (value) => SPACE.includes(Number(value));

export default {
  name: 'Card',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /** The element: a section or an article, or a button or a label when the whole box is one. */
    as: {
      type:    String,
      default: 'div',
    },

    /** The inset, a step on the space scale. Omit to use `--dev-card-pad`. */
    pad: {
      type:      [String, Number],
      default:   null,
      validator: (value) => value === null || step(value),
    },

    /** The gap between the things in it, a step on the space scale. */
    gap: {
      type:      [String, Number],
      default:   4,
      validator: step,
    },

    /**
     * The surface.
     *
     *   plain    a border on the page's own background: most boxes
     *   raised   the box background, for a box over another surface or a strip of controls
     *   accent   in the accent, for the one box that is the point of what is around it
     *   warning  something in it needs fixing
     */
    tone: {
      type:      String,
      default:   'plain',
      validator: (value) => ['plain', 'raised', 'accent', 'warning'].includes(value),
    },

    /**
     * Lay what is in it out in a line rather than a column: an option card's radio or mark
     * beside its words.
     */
    row: {
      type:    Boolean,
      default: false,
    },

    /** The whole box is a control: it answers the pointer. */
    interactive: {
      type:    Boolean,
      default: false,
    },

    /** The chosen one of a set of interactive cards. */
    selected: {
      type:    Boolean,
      default: false,
    },

    /** Stretch to fill parent vertical height with internal flex layout. */
    fill: {
      type:    Boolean,
      default: false,
    },
    /**
     * ── workspace design ── A row of a list rather than a box: no border, radius or ground of its own, so a
     * list of them reads as one list with dividers (the pull request's threads) and not as a box per item
     * inside a boxed column. Selected, it takes the current row's ground and the accent bar.
     */
    flat: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    style() {
      return {
        padding: this.pad === null ? 'var(--dev-card-pad)' : spaceVar(this.pad),
        gap:     spaceVar(this.gap),
      };
    },
  },
};
</script>

<template>
  <component
    v-clean-tooltip="title || undefined"
    :is="as"
    class="dev-card"
    :class="[`dev-card--${ tone }`, { 'dev-card--row': row, 'dev-card--interactive': interactive, 'dev-card--selected': selected, 'dev-card--fill': fill, 'dev-card--flat': flat }]"
    :style="style"
  >
    <slot />
  </component>
</template>

<style lang="scss" scoped>
.dev-card {
  display:        flex;
  flex-direction: column;
  flex-shrink:    0;
  min-width:      0;
  border:         1px solid var(--dev-card-border);
  border-radius:  var(--dev-card-radius);
  background:     var(--dev-card-bg);
  color:          var(--body-text);
  text-align:     left;
}

.dev-card--fill {
  flex:       1 1 0%;
  height:     100%;
  min-height: 0;
  overflow:   hidden;
}

// A button as a card keeps none of the button: Rancher gives every button a 40px floor and
// centres its text, and a card is as tall as what is in it. Its edge is a control's, 3:1 (WCAG 1.4.11):
// a card that can be pressed is a control, and a divider's edge left it at 1.2-1.6:1.
button.dev-card {
  border-color:  var(--dev-control-border);
  width:         100%;
  min-height:    0;
  align-items:   stretch;
  white-space:   normal;
  overflow-wrap: anywhere;
  font:          inherit;
  line-height:   inherit;
}

.dev-card--row {
  flex-direction: row;
  align-items:    flex-start;
}

.dev-card--raised  { background: var(--box-bg); }
.dev-card--accent  { border-color: var(--dev-accent); background: color-mix(in srgb, var(--dev-accent) 6%, transparent); }
.dev-card--warning { border-color: var(--warning); background: var(--warning-banner-bg); }

.dev-card--interactive {
  cursor:     pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;

  // Not while the pointer is on a control inside it - a label chip on a note, a link - which
  // is what that press will reach instead.
  &:hover:not(:disabled):not(:has(:is(a, button, [role="button"]):hover)) {
    border-color: var(--dev-accent);
  }

  &:focus-visible {
    border-color: var(--dev-accent);
    box-shadow:   0 0 0 1px var(--dev-accent);
    outline:      none;
  }

  &:disabled,
  &[aria-disabled="true"] {
    opacity: 0.55;
    cursor:  default;
  }
}

.dev-card--selected {
  border-color: var(--dev-accent);
  box-shadow:   0 0 0 1px var(--dev-accent);
  background:   color-mix(in srgb, var(--dev-accent) 6%, transparent);
}

/* ── workspace design ── a list's row: no box of its own. */
.dev-card--flat {
  border:        0;
  border-radius: 0;
  background:    transparent;

  &.dev-card--selected {
    border:     0;
    background: var(--dev-row-current, var(--nav-hover));
    box-shadow: inset 3px 0 0 var(--dev-accent);
  }
}
</style>
