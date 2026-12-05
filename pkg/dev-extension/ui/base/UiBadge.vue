<script>
// Semantic status or count badge on canonical status tokens.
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
  },
};
</script>

<template>
  <span
    v-clean-tooltip="title || undefined"
    class="ui-badge"
    :class="[`ui-badge--tone-${ tone }`, `ui-badge--size-${ size }`]"
  >
    <slot />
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
  &--tone-info {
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
}
</style>
