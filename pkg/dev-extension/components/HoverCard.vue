<script>
// The card a row shows when the pointer rests on it.
//
// One component, because there were two: the workspace rows had a card teleported to the body,
// and the Rancher rows had a panel positioned inside the section - which, in a section that
// scrolls, made the section scroll, and could only be opened by hovering the one dot it hung
// from. They are the same thing, so they are one thing now, and anything else that wants a
// card on a row gets the same card.
//
// It is a DevPopover beside the row: out of the scrolling column, placed where it fits, and shut
// by Escape, a press elsewhere or a scroll anywhere but in it, as well as by the pointer leaving. It stays while the pointer is
// on the card itself, which is what makes what is in it usable rather than just readable - the
// links, and the row's actions, which is where they belong: a control that is only there while
// the pointer is on the row is a control you have to chase.
//
// When it comes and goes is hover-card.js, which the lists mix in.
import {
  Box, Divider, Row, Stack, UiIcon, UiLink, UiPopover, UiText,
} from '../ui';

export default {
  name: 'HoverCard',

  components: {
    Box, Divider, Row, Stack, UiIcon, UiLink, UiPopover, UiText,
  },

  props: {
    /** What it says and what it hangs from: { anchor, title, lines, links }. See hover-card.js. */
    card: {
      type:     Object,
      required: true,
    },
  },

  /** `keep` and `hide` are the pointer arriving and leaving; `drop` is Escape, a press elsewhere or a scroll. */
  emits: ['keep', 'hide', 'drop'],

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
    open
    side="right"
    role="dialog"
    :aria-label="card.title || 'Details'"
    :anchor="card.anchor"
    :holds="false"
    @close="$emit('drop')"
    @mouseenter="$emit('keep')"
    @mouseleave="$emit('hide')"
  >
    <Box
      ref="card"
      pad="3"
      max-width="340px"
    >
      <Stack gap="2">
        <UiText
          v-if="card.title"
          size="sm"
          weight="semibold"
        >
          {{ card.title }}
        </UiText>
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
        <template v-if="$slots.actions">
          <Divider />
          <Row
            gap="2"
            align="center"
          >
            <slot name="actions" />
          </Row>
        </template>
      </Stack>
    </Box>
  </UiPopover>
</template>
