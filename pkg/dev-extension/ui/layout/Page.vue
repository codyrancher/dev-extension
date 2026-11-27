<script>
// Standard page frame with header, inset padding, and optional full-height flex fill.
import PageHeader from '../../design/PageHeader.vue';

export default {
  name: 'UiPage',

  components: { PageHeader },

  props: {
    title: {
      type:     String,
      required: true,
    },

    lede: {
      type:    String,
      default: '',
    },

    /** Fill available viewport height (for pages whose body is a tabbed/scrollable panel). */
    fill: {
      type:    Boolean,
      default: false,
    },
    /**
     * `content`: the page is one column of at most `--dev-content-max` (1200px), left-aligned at the
     * inset beside the sidebar and never centered (the desktop audit's §1, 2026-11-27). `full`: edge to edge.
     */
    width: {
      type:      String,
      default:   'full',
      validator: (v) => ['full', 'content'].includes(v),
    },
    /**
     * A page of boxed card widgets (My Work): on a phone each boxed section gives up its side padding and
     * side borders, so the page's own inset is the only one and a card is the screen less 10px a side.
     */
    cards: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <div
    class="dev-page ui-page"
    :class="{ 'ui-page--fill': fill, 'ui-page--content': width === 'content', 'ui-page--cards': cards }"
  >
    <PageHeader
      :title="title"
      :lede="lede"
    >
      <template
        v-if="$slots.lede"
        #lede
      >
        <slot name="lede" />
      </template>
      <template
        v-if="$slots.actions"
        #actions
      >
        <slot name="actions" />
      </template>
    </PageHeader>

    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-page {
  padding:    var(--dev-page-top, var(--dev-space-2)) var(--dev-inset) var(--dev-inset);
  overflow-y: auto;

  &--fill {
    height:     100%;
    min-height: 0;
  }

  /* Each of the page's blocks, its header included, stops at the column's width; nothing centers them. */
  &--content > * {
    max-width: var(--dev-content-max, 1200px);
  }
}

@media (max-width: 760px) {
  .ui-page {
    padding: var(--dev-inset) var(--dev-inset) var(--dev-space-6);
  }

  .ui-page--fill {
    height: auto;
  }

  /*
   * A content page's widgets on a phone (the cards-grid addendum, 2026-11-27): the page's 10px inset is
   * the only side inset, so a card is the screen less 10px a side (370 at 390). Each boxed section keeps
   * its header and its top and bottom room, and gives up its side padding and side borders, the same for
   * every widget on the page.
   */
  .ui-page--cards :deep(.dev-section--boxed) {
    padding-inline:     0 !important;
    border-inline-width: 0;
    border-radius:      0;
  }

  .ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press) {
    margin-inline:  0;
    padding-inline: 0;
  }
}
</style>
