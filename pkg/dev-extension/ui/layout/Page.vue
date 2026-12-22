<script>
// Standard page frame with header, inset padding, and optional full-height flex fill.
import PageHeader from './PageHeader.vue';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'UiPage',

  components: { PageHeader },

  mixins: [NarrowMixin],

  props: {
    title: {
      type:     String,
      required: true,
    },

    lede: {
      type:    String,
      default: '',
    },

    /** A small muted line above the title (PageHeader's `eyebrow`). */
    eyebrow: {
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
    /** Where the `#actions` slot sits on phone (`<= 760px`): `'head'` (default) or `'foot'` (full-width at bottom, G5). */
    phoneActions: {
      type:      String,
      default:   'head',
      validator: (v) => ['head', 'foot'].includes(v),
    },
  },

  computed: {
    actionsAtFoot() {
      return this.phoneActions === 'foot' && this.narrow;
    },
  },
};
</script>

<template>
  <div
    class="dev-page ui-page"
    :class="{
      'ui-page--fill': fill,
      'ui-page--content': width === 'content',
      'ui-page--cards': cards,
      'ui-page--phone-actions-foot': phoneActions === 'foot',
    }"
  >
    <PageHeader
      :title="title"
      :lede="lede"
      :eyebrow="eyebrow"
    >
      <template
        v-if="$slots.eyebrow"
        #eyebrow
      >
        <slot name="eyebrow" />
      </template>
      <template
        v-if="$slots.lede"
        #lede
      >
        <slot name="lede" />
      </template>
      <template
        v-if="$slots.actions && !actionsAtFoot"
        #actions
      >
        <slot name="actions" />
      </template>
    </PageHeader>

    <slot />

    <div
      v-if="$slots.actions && actionsAtFoot"
      class="ui-page__foot-actions"
    >
      <slot name="actions" />
    </div>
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

  /*
   * A fill page with a body that fills (a Stack or Box with `fill` directly in it) is a column, and that body alone
   * grows into the height the header leaves: a machine workspace's terminal strip down to the footer. It is at least
   * the screen's height on a phone too, where the page grows with its rows, so an action bar after a Spacer sits at the
   * foot of the screen. Every other child keeps its own height. A fill page without such a body stays a block: as a
   * column, Automations on a phone lost its lede's second line under the tab switcher, and its first line of content
   * fell to the foot of the screen (N1).
   */
  &--fill:has(> .stack--fill, > .ui-box--fill) {
    display:        flex;
    flex:           1 0 auto;
    flex-direction: column;

    > :not(.stack--fill):not(.ui-box--fill) {
      flex: none;
    }
  }

  /* Each of the page's blocks, its header included, stops at the column's width; nothing centers them. */
  &--content > * {
    max-width: var(--dev-content-max, 1200px);
  }
}

/*
 * A page of boxed card widgets (My Work): each widget's header is one 48px row whether it is open or shut (it was
 * 45 open and 55 shut), so a shut widget is its header and nothing under it.
 */
.ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press),
.ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press.dev-section__head--open) {
  box-sizing:    border-box;
  min-height:    48px;
  padding-block: 0;
}

@media (max-width: 760px) {
  .ui-page {
    padding: var(--dev-inset) var(--dev-inset) var(--dev-space-6);
  }

  .ui-page--fill {
    height: auto;
  }

  /*
   * A content page's widgets on a phone. Each widget is one bordered box with its cards INSIDE it (the person,
   * 2026-11-28: the cards "share the same border as the accordion, they don't appear to be inside"): 12px of the
   * section's own surface between its inner edge and each card's border, both sides, as desktop has 16. Not a
   * borderless sunk band: a box with a border around its cards reads as nesting the same way at every width, and a
   * shut section is still a box of its own rather than a stripe.
   *
   * Every line of a section that is not a card - its header, "Show all", a disclosure, a notice - starts where the
   * cards' words start (`--ui-cards-text`: the 12px inset and a card's own 16px, its border included, UiItemCard on
   * a phone), and its card lists reach back out by that 16px to the inset. A header is one 48px row whether open or
   * shut, so a shut section is just its header.
   */
  .ui-page--cards :deep(.dev-section--boxed) {
    --ui-cards-inset:   12px;
    --ui-cards-text:    calc(var(--ui-cards-inset) + 16px);

    padding-inline:     var(--ui-cards-text) !important;
  }

  .ui-page--cards :deep(.dev-section--boxed .ui-list--grid) {
    margin-inline: -16px;
  }

  .ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press),
  .ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press.dev-section__head--open) {
    flex-wrap:      nowrap;
    /* Over the phone's 44px touch rule (design/mobile.css, !important). */
    min-height:     48px !important;
    margin-inline:  calc(-1 * var(--ui-cards-text));
    padding-inline: var(--ui-cards-text);
  }

  /* Its chevron in a 44px box whose right edge is the cards' content edge, over their split buttons' carets. */
  .ui-page--cards :deep(.dev-section--boxed > .dev-section__head--press > .dev-section__chevron) {
    display:         flex;
    flex:            0 0 44px;
    align-items:     center;
    justify-content: center;
    height:          44px;
    margin-left:     calc(-1 * var(--dev-space-3));
  }

  .ui-page--phone-actions-foot .ui-page__foot-actions {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2);
    width:          100%;
    margin-top:     var(--dev-space-4);

    > * {
      width: 100%;
    }
  }
}
</style>
