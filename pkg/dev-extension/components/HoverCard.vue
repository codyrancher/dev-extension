<script>
// The card a row shows when the pointer rests on it.
//
// One component, because there were two: the workspace rows had a card teleported to the body,
// and the Rancher rows had a panel positioned inside the section - which, in a section that
// scrolls, made the section scroll, and could only be opened by hovering the one dot it hung
// from. They are the same thing, so they are one thing now, and anything else that wants a
// card on a row gets the same card.
//
// It is a DevPopover beside the row, with a point on its near edge aimed at the row it is about:
// out of the scrolling column, placed where it fits, and shut
// by Escape, a press elsewhere or a scroll anywhere but in it, as well as by the pointer leaving. It stays while the pointer is
// on the card itself, which is what makes what is in it usable rather than just readable - the
// links, and the row's actions, which is where they belong: a control that is only there while
// the pointer is on the row is a control you have to chase. The actions sit at the end of the
// title, all the same size, the last glyph on the text's right edge, with no rule in the card;
// a card whose actions are one split button puts it in the `foot` slot instead, drawn last and
// right-aligned (a machine's card).
//
// When it comes and goes is hover-card.js, which the lists mix in.
import { NarrowMixin } from '../design/narrow';
import {
  Box, Row, Stack, UiIcon, UiLink, UiPopover, UiText,
} from '../ui';

export default {
  name: 'HoverCard',

  components: {
    Box, Row, Stack, UiIcon, UiLink, UiPopover, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /**
     * What it says and what it hangs from: { anchor, title, lines, links }, `label` to name it for a screen
     * reader when it shows no title, and `side` ('right', or 'above' for a row along the window's foot). See
     * hover-card.js.
     */
    card: {
      type:     Object,
      required: true,
    },

    /**
     * `cascade`: the card off a row of a hover list (UiPopover's `hover="cascade"`), opened and kept by the popover
     * from the row in the `trigger` slot rather than by hover-card.js, with no `anchor`, and 4px from the row. On a
     * phone it is a sheet over the list it came from.
     */
    hover: {
      type:    [Boolean, String],
      default: false,
    },
  },

  /** `keep` and `hide` are the pointer arriving and leaving; `drop` is Escape, a press elsewhere or a scroll. */
  emits: ['keep', 'hide', 'drop'],

  computed: {
    sheet() {
      return !!this.hover && this.narrow;
    },
  },

  /*
   * A scroll outside the card shuts it. DevPopover follows its anchor through a scroll, so a card left
   * up rode along with the list under it, beside rows it was no longer about. Captured, because the
   * list is an inner scroller whose scroll does not bubble; a scroll inside the card's own panel (one
   * capped to fit) is reading the card, and keeps it.
   */
  mounted() {
    this.dropOnScroll = (event) => {
      const panel = (this.$refs.card?.$el || this.$refs.card)?.closest?.('.dev-popover');

      if (panel && event.target instanceof Node && panel.contains(event.target)) {
        return;
      }
      this.$emit('drop');
    };
    window.addEventListener('scroll', this.dropOnScroll, { capture: true, passive: true });
  },

  beforeUnmount() {
    window.removeEventListener('scroll', this.dropOnScroll, { capture: true });
  },
};
</script>

<template>
  <UiPopover
    :open="!hover"
    :hover="hover"
    :sheet="sheet"
    :side="card.side || 'right'"
    role="dialog"
    :aria-label="card.label || card.title || 'Details'"
    :anchor="card.anchor"
    pointer
    :gap="hover ? 4 : null"
    @close="$emit('drop')"
    @mouseenter="$emit('keep')"
    @mouseleave="$emit('hide')"
  >
    <template #trigger="{ attrs }">
      <slot
        name="trigger"
        :attrs="attrs"
      />
    </template>
    <Box
      ref="card"
      pad="4"
      min-width="240px"
      :max-width="sheet ? '' : '340px'"
    >
      <Stack gap="2">
        <Row
          v-if="card.title || $slots.actions"
          gap="2"
          align="center"
          justify="between"
        >
          <UiText
            v-if="card.title"
            size="sm"
            weight="semibold"
            truncate
          >
            {{ card.title }}
          </UiText>
          <Row
            v-if="$slots.actions"
            gap="1"
            align="center"
          >
            <slot name="actions" />
          </Row>
        </Row>
        <slot name="body" />
        <UiText
          v-for="(line, i) in card.lines || []"
          :key="i"
          size="sm"
          tone="muted"
        >
          {{ line }}
        </UiText>
        <Row
          v-if="(card.links || []).length"
          gap="3"
          wrap
        >
          <UiLink
            v-for="link in card.links"
            :key="link.url"
            :href="link.url"
            external
          >
            <Row
              gap="1"
              align="center"
            >
              <UiIcon
                name="icon-external-link"
                size="xs"
              />
              <UiText
                size="sm"
                tone="accent"
              >
                {{ link.label }}
              </UiText>
            </Row>
          </UiLink>
        </Row>
        <!-- The card's one control, last and at its right edge (designs/machines/screens-s1.md, section 3). -->
        <Row
          v-if="$slots.foot"
          justify="end"
          data-testid="hover-card-foot"
        >
          <slot name="foot" />
        </Row>
      </Stack>
    </Box>
  </UiPopover>
</template>
