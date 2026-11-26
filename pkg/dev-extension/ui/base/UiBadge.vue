<script>
// Semantic status or count badge on canonical status tokens.
import { TONES } from '../tokens';

export default {
  name: 'UiBadge',

  props: {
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

  &--size-xs { font-size: 10px; padding: 2px 6px; }
  &--size-sm { font-size: 11px; padding: 2px 8px; }
  &--size-md { font-size: 12px; padding: 4px 10px; }

  &--tone-default   { color: var(--body-text);        background: var(--sortable-table-header-bg); }
  &--tone-muted     { color: var(--muted);            background: var(--sortable-table-header-bg); }
  &--tone-accent    { color: var(--dev-accent);       background: color-mix(in srgb, var(--dev-accent) 14%, transparent); }
  &--tone-done      { color: var(--status-done);      background: color-mix(in srgb, var(--status-done) 14%, transparent); }
  &--tone-working   { color: var(--status-working);   background: color-mix(in srgb, var(--status-working) 14%, transparent); }
  &--tone-attention { color: var(--status-attention); background: color-mix(in srgb, var(--status-attention) 16%, transparent); }
  &--tone-asking    { color: var(--status-asking);    background: color-mix(in srgb, var(--status-asking) 16%, transparent); }
  &--tone-waiting   { color: var(--status-waiting);   background: color-mix(in srgb, var(--status-waiting) 14%, transparent); }
  &--tone-error     { color: var(--status-error);     background: color-mix(in srgb, var(--status-error) 14%, transparent); }
}

// On white the softened status colours are pale for text this small: an amber badge measured 2.6:1
// on its own wash, where 10px text needs 4.5:1. The light theme's badges take their tone's colour
// deeper toward the text, so the word reads and the hue still says which state it is; the dark
// theme's are already light enough.
// A plain descendant selector: scoped styles mark only the badge, so `body.theme-light` matches as it
// is (`:global()` here would have dropped the badge half of the selector).
body.theme-light .ui-badge--tone-done      { color: color-mix(in srgb, var(--status-done), var(--body-text) 45%); }
body.theme-light .ui-badge--tone-working   { color: color-mix(in srgb, var(--status-working), var(--body-text) 40%); }
body.theme-light .ui-badge--tone-attention { color: color-mix(in srgb, var(--status-attention), var(--body-text) 55%); }
body.theme-light .ui-badge--tone-waiting   { color: color-mix(in srgb, var(--status-waiting), var(--body-text) 40%); }
body.theme-light .ui-badge--tone-error     { color: color-mix(in srgb, var(--status-error), var(--body-text) 35%); }
</style>
