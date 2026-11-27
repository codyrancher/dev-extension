<script>
/**
 * A card's decision column (resolve-in-card.md §1): the primary first (the default slot), at most one
 * `secondary`, and a `link` (Look closer) last, each the column's full width at 32 on a desktop, 6 apart,
 * the link a flush text link at the foot (two links, a confirm's Cancel and Look closer, side by side). A
 * long primary ("Confirm: Send 3 replies on #N, ask @a again", §2) wraps rather than spills. On a phone the
 * primary stays full width at 44 and the secondary and the link share one 44 row, so a card with both stays
 * inside its height budget; the link alone is a 44 row of its own.
 */
export default {
  name: 'UiDecisionStack',
};
</script>

<template>
  <span class="ui-decision-stack">
    <span class="ui-decision-stack__main">
      <slot />
    </span>
    <span
      v-if="$slots.secondary || $slots.link"
      class="ui-decision-stack__foot"
      :class="{ 'ui-decision-stack__foot--pair': !!$slots.secondary && !!$slots.link }"
    >
      <span
        v-if="$slots.secondary"
        class="ui-decision-stack__secondary"
      >
        <slot name="secondary" />
      </span>
      <span
        v-if="$slots.link"
        class="ui-decision-stack__link"
      >
        <slot name="link" />
      </span>
    </span>
  </span>
</template>

<style lang="scss" scoped>
.ui-decision-stack,
.ui-decision-stack__foot {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  min-width:      0;
}

.ui-decision-stack__main {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  min-width:      0;

  > :deep(*) { width: 100%; min-height: 32px; }

  /* A long confirm ("Confirm: Send 3 replies on #N, ask @a again") wraps rather than spills. */
  > :deep(.ui-button.ui-button--medium.btn-medium:not(.btn-sm)) {
    height:      auto;
    padding-top: 6px;
    padding-bottom: 6px;
    line-height: var(--dev-font-md-lh, 18px);
    white-space: normal;
  }
}

.ui-decision-stack__secondary {
  > :deep(*) { width: 100%; min-height: 32px; }
}

.ui-decision-stack__secondary { display: flex; min-width: 0; }

.ui-decision-stack__link {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-5);
  min-width:   0;

  > :deep(*) { min-height: 24px; }
}

@media (max-width: 760px) {
  .ui-decision-stack__main > :deep(*),
  .ui-decision-stack__main > :deep(.ui-button.ui-button--medium.btn-medium:not(.btn-sm)),
  .ui-decision-stack__secondary > :deep(*),
  .ui-decision-stack__link > :deep(*) { min-height: 44px; }

  .ui-decision-stack__foot--pair {
    flex-direction: row;

    > * { flex: 1 1 0; }
  }

  .ui-decision-stack__link { justify-content: center; gap: var(--dev-space-3); }
  .ui-decision-stack__link > :deep(*) { flex: 1 1 0; justify-content: center; }
}
</style>
