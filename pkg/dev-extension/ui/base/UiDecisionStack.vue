<script>
/**
 * A decision card's action (nextup-cards-v3.md §2): the one control (the default slot: Next up's split button),
 * and an optional `link` under it; on Next up the action is the split button alone. Laid out by the card's own
 * width, from UiItemCard's `ui-item-card` container:
 * - desktop (the card 600 and over): the control `--dev-card-action` (256) by 32, the link 6 under it on its left
 *   edge;
 * - phone (the card under 600, or a viewport of 760 or less): the card's whole width, the control 44 tall with a
 *   44 caret, and the link a 24 row 4 under it, its label centered, a link or button in it a 44 target that adds no
 *   height.
 * A long label on a plain button wraps rather than spills.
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
      v-if="$slots.link"
      class="ui-decision-stack__link"
    >
      <slot name="link" />
    </span>
  </span>
</template>

<style lang="scss" scoped>
/* A desktop card, and anywhere outside a decision card: one column, the control 256 wide, the link 6 under it. */
.ui-decision-stack {
  display:        flex;
  flex-direction: column;
  align-items:    flex-start;
  gap:            var(--dev-space-3);
  min-width:      0;
}

.ui-decision-stack__main {
  display:        flex;
  flex-direction: column;
  width:          var(--dev-card-action, 256px);
  max-width:      100%;
  min-width:      0;

  > :deep(*) { width: 100%; min-height: 32px; }

  /* A long confirm ("Confirm: Send 3 replies on #N") wraps rather than spills. */
  > :deep(.ui-button.ui-button--medium.btn-medium:not(.btn-sm)) {
    height:         auto;
    padding-top:    6px;
    padding-bottom: 6px;
    line-height:    var(--dev-font-md-lh, 18px);
    white-space:    normal;
  }

  /* The split button: 32 tall, its caret 32 square, the face's label 14/20 600 on one line with an ellipsis. */
  :deep(.split-btn .split-btn__main),
  :deep(.split-btn .split-btn__more) { min-height: 32px; }

  :deep(.split-btn .split-btn__main) {
    font-size:   var(--dev-font-base, 14px);
    font-weight: 600;
    line-height: var(--dev-font-base-lh, 20px);
    white-space: nowrap;
  }

  :deep(.split-btn .split-btn__text) {
    display:       block;
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  :deep(.split-btn .split-btn__more) { flex: 0 0 32px; min-width: 32px; padding: 0; }
}

.ui-decision-stack__link {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-5);
  min-width:   0;
  min-height:  24px;

  > :deep(*) { min-height: 24px; white-space: nowrap; }
}

/* A phone: the card's whole width, a 44 control with a 44 caret, and the link a 24 row 4 under it. */
@mixin phone {
  .ui-decision-stack {
    align-items: stretch;
    gap:         var(--dev-space-2);
    width:       100%;
  }

  .ui-decision-stack__main { width: 100%; }

  .ui-decision-stack .ui-decision-stack__main {
    > :deep(*) { min-height: 44px; }

    :deep(.split-btn .split-btn__main),
    :deep(.split-btn .split-btn__more) { min-height: 44px; }

    :deep(.split-btn .split-btn__more) { flex: 0 0 44px; min-width: 44px; }
  }

  .ui-decision-stack__link {
    --ui-button-flush-h: 44px;

    justify-content: center;
  }

  /*
   * Something to touch under the button keeps the 24 row words have ("No workspace yet"), so a card with a workspace
   * is no taller than one without (the person, 2026-12-04; the design review's third round had made it a 44 row).
   * Its target is 44 all the same, unseen: it reaches the stack's gap up to the button, and 16 down, the card's 12
   * of padding and 4 of the space after it. It keeps its own width, centered as the words are.
   */
  .ui-decision-stack__link:has(a, button) {
    :deep(a),
    :deep(button) {
      box-sizing:     border-box;
      min-height:     44px;
      padding-top:    var(--dev-space-2);
      padding-bottom: 16px;
      margin-top:     calc(-1 * var(--dev-space-2));
      margin-bottom:  -16px;
    }
  }
}

@container ui-item-card (max-width: 597.98px) {
  @include phone;
}

/* A stacked card (UiItemCard `stacked`) is its own container, by its own name. */
@container ui-item-card-stacked (max-width: 597.98px) {
  @include phone;
}

@media (max-width: 760px) {
  @include phone;
}
</style>
