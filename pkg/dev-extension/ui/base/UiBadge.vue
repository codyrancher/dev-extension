<script>
// Semantic status or count badge on canonical status tokens; or, given a `color` of the caller's (a GitHub label's,
// a board column's), tinted in it - with a leading `dot` of it, or as a scoped label's two halves (`scope`).
import { TONES } from '../tokens';

export default {
  name: 'UiBadge',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /**
     * `button` for a badge that opens what it names (My Work's workspace badge): the same pill inside a button, so it
     * is reached by Tab and pressed by Enter or Space, with an edge on hover and a ring on keyboard focus. Its `title`
     * is the button's, so it shows wherever the target is.
     */
    as: {
      type:      String,
      default:   'span',
      validator: (v) => ['span', 'button'].includes(v),
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => TONES.includes(v),
    },

    size: {
      type:      String,
      default:   'sm',
      validator: (v) => ['xs', 'sm', 'md'].includes(v),
    },

    /** Any CSS color (a GitHub label's `#d73a4a`): the badge tinted in it, readable in both themes. Over `tone`. */
    color: {
      type:    String,
      default: '',
    },

    /** A dot of the color before the words: a state, as a board column's status. */
    dot: {
      type:    Boolean,
      default: false,
    },

    /** The dot's own color on a badge left in its tone: the hue says which column, the badge stays neutral. */
    dotColor: {
      type:    String,
      default: '',
    },

    /** A scoped label's scope (`kind` of `kind/bug`): drawn as the first half, on a stronger fill; the slot is the value. */
    scope: {
      type:    String,
      default: '',
    },

    /** No fill, a dashed edge in the muted color: something that has not started (a planned release). */
    outline: {
      type:    Boolean,
      default: false,
    },

    /**
     * A light muted fill inside a solid muted edge: something that could not be read. The edge keeps it visible on a
     * tinted card, where the muted tone's own fill is the card's color, and solid keeps it apart from `outline`.
     */
    unknown: {
      type:    Boolean,
      default: false,
    },

    /**
     * A 1px ring in the badge's own text color: a label that says whose, not a state (the walk's "Yours"), so ownership
     * is a different channel from the tones, which say what happened.
     */
    edge: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <!-- The button is the target and the pill inside it is the badge itself, so a 24 tall target leaves the pill its size. -->
  <button
    v-if="as === 'button'"
    v-clean-tooltip="title || undefined"
    type="button"
    class="ui-badge-button"
  >
    <UiBadge v-bind="{ ...$props, as: 'span', title: '' }">
      <slot />
    </UiBadge>
  </button>
  <span
    v-else
    v-clean-tooltip="title || undefined"
    class="ui-badge"
    :class="[color ? 'ui-badge--colored' : `ui-badge--tone-${ tone }`, `ui-badge--size-${ size }`, { 'ui-badge--dot': dot, 'ui-badge--scoped': !!scope, 'ui-badge--outline': outline, 'ui-badge--unknown': unknown, 'ui-badge--edge': edge }]"
    :style="color || dotColor ? { ...(color ? { '--ui-badge-color': color } : {}), ...(dotColor ? { '--ui-badge-dot': dotColor } : {}) } : undefined"
  >
    <template v-if="scope">
      <span class="ui-badge__scope">{{ scope }}</span>
      <span class="ui-badge__value"><slot /></span>
    </template>
    <slot v-else />
  </span>
</template>

<style lang="scss" scoped>
.ui-badge {
  display:       inline-flex;
  align-items:   center;
  gap:           var(--dev-space-1);
  border-radius: 999px;
  font-weight:   600;
  line-height:   1.2;
  white-space:   nowrap;

  &--size-xs { font-size: var(--dev-font-xs, 11px); padding: 2px 6px; } /* 11px, the type floor (desktop.md §7) */
  &--size-sm { font-size: 11px; padding: 2px 8px; }
  &--size-md { font-size: 12px; padding: 4px 10px; }

  &--tone-default   { color: var(--body-text);        background: var(--sortable-table-header-bg); }
  &--tone-muted     { color: var(--muted);            background: var(--sortable-table-header-bg); }
  // The tone's own color on an opaque fill of it (`--dev-badge-fill`, design/tokens.css): one known ground
  // wherever the badge sits, so the word is 4.5:1 on a card, a hovered row or a tinted one alike. A
  // transparent wash took on what was behind it, and passed on one ground and failed on the next.
  &--tone-accent,
  &--tone-done,
  &--tone-working,
  &--tone-attention,
  &--tone-asking,
  &--tone-waiting,
  &--tone-error,
  &--tone-info,
  &--tone-idle {
    color:      var(--ui-badge-tint);
    background: color-mix(in srgb, var(--ui-badge-tint) var(--dev-badge-fill), var(--body-bg));
  }

  &--tone-accent    { --ui-badge-tint: var(--dev-accent); }
  &--tone-done      { --ui-badge-tint: var(--status-done); }
  &--tone-working   { --ui-badge-tint: var(--status-working); }
  &--tone-attention { --ui-badge-tint: var(--status-attention); }
  &--tone-asking    { --ui-badge-tint: var(--status-asking); }
  &--tone-waiting   { --ui-badge-tint: var(--status-waiting); }
  &--tone-error     { --ui-badge-tint: var(--status-error); }
  &--tone-info      { --ui-badge-tint: var(--status-info); }
  &--tone-idle      { --ui-badge-tint: var(--status-idle); }

  // A color of the caller's: one opaque fill of it, as the tones have, and its words mixed toward the body text by the
  // theme's ink share (`--dev-label-ink-mix`), so a pale label (#ededed) and a dark one (#0e8a16) both read 4.5:1.
  // Its edge a hairline of the color pulled a little toward the text, so a near-white label (#ededed) still has one on
  // white, as GitHub draws its labels; a state's (`dot`) edge firmer, so a board column reads as a status, not a tag.
  &--colored {
    --ui-badge-edge: color-mix(in srgb, var(--ui-badge-color), var(--body-text) 30%);

    color:      color-mix(in srgb, var(--ui-badge-color), var(--body-text) var(--dev-label-ink-mix));
    background: color-mix(in srgb, var(--ui-badge-color) calc(var(--dev-badge-fill) * 1.6), var(--body-bg));
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ui-badge-edge) 40%, transparent);
  }

  &--colored.ui-badge--dot {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ui-badge-edge) 80%, transparent);
  }

  // A state's dot, in the color itself (or the words' when there is none).
  &--dot::before {
    content:       '';
    flex:          none;
    width:         6px;
    height:        6px;
    border-radius: 50%;
    background:    var(--ui-badge-dot, var(--ui-badge-color, currentColor));
  }

  &--outline {
    color:          var(--muted);
    background:     transparent;
    outline:        1px dashed var(--muted);
    outline-offset: -1px;
  }

  &--unknown {
    color:      var(--muted);
    background: color-mix(in srgb, var(--muted) 10%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--muted) 55%, transparent);
  }

  &--edge {
    box-shadow: inset 0 0 0 1px currentColor;
  }

  // A scoped label: the scope on a stronger fill of the color, the value on the badge's own, as one pill.
  &--scoped {
    gap:      0;
    padding:  0;
    overflow: hidden;
  }
}

.ui-badge__scope {
  padding:     2px 5px 2px 8px;
  font-weight: 500;
  background:  color-mix(in srgb, var(--ui-badge-color, var(--muted)) calc(var(--dev-badge-fill) * 3.5), var(--body-bg));
}

.ui-badge__value {
  padding: 2px 8px 2px 5px;
}

.ui-badge--size-xs .ui-badge__scope { padding: 2px 4px 2px 6px; }
.ui-badge--size-xs .ui-badge__value { padding: 2px 6px 2px 4px; }
.ui-badge--size-md .ui-badge__scope { padding: 4px 6px 4px 10px; }
.ui-badge--size-md .ui-badge__value { padding: 4px 10px 4px 6px; }

// `as="button"`: a 24-tall target (WCAG 2.5.8) around the unchanged pill; under a decision card's button on a phone,
// UiDecisionStack makes it 44 without making its row taller. On hover the pill takes an edge in its own text color,
// which every tone already holds at 4.5:1 on its fill, so the edge shows in all of them; the product's one focus ring
// goes on the pill, where the eye already is.
.ui-badge-button {
  display:     inline-flex;
  align-items: center;
  min-height:  24px;
  padding:     0;
  margin:      0;
  border:      0;
  background:  transparent;
  color:       inherit;
  font:        inherit;
  cursor:      pointer;

  // The pill is the button's picture, not a target of its own: the button's title is the one shown, where a pill's
  // own tooltip, empty, took it away the moment the pointer reached the pill.
  .ui-badge {
    pointer-events: none;
    transition:     box-shadow .12s ease;
  }

  // Only where there is a pointer to hover: on a touch screen a tapped badge kept its edge (UiChip's reason).
  @media (hover: hover) {
    &:hover .ui-badge { box-shadow: inset 0 0 0 1px currentColor; }
  }

  &:focus-visible { outline: none; }

  &:focus-visible .ui-badge {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
  }
}
</style>
