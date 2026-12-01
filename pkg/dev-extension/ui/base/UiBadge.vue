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
  },
};
</script>

<template>
  <span
    v-clean-tooltip="title || undefined"
    class="ui-badge"
    :class="[color ? 'ui-badge--colored' : `ui-badge--tone-${ tone }`, `ui-badge--size-${ size }`, { 'ui-badge--dot': dot, 'ui-badge--scoped': !!scope }]"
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
  &--tone-error {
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

  // A color of the caller's: one opaque fill of it, as the tones have, and its words mixed toward the body text by the
  // theme's ink share (`--dev-tint-ink-mix`), so a pale label (#ededed) and a dark one (#0e8a16) both read 4.5:1.
  // Its edge a hairline of the color pulled a little toward the text, so a near-white label (#ededed) still has one on
  // white, as GitHub draws its labels; a state's (`dot`) edge firmer, so a board column reads as a status, not a tag.
  &--colored {
    --ui-badge-edge: color-mix(in srgb, var(--ui-badge-color), var(--body-text) 30%);

    color:      color-mix(in srgb, var(--ui-badge-color), var(--body-text) var(--dev-tint-ink-mix));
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
</style>
