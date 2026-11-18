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
import DevPopover from './DevPopover.vue';

export default {
  name: 'HoverCard',

  components: { DevPopover },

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
      const panel = this.$refs.card?.closest('.dev-popover');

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
  <DevPopover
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
    <div
      ref="card"
      class="dev-card"
    >
      <div
        v-if="card.title"
        class="dev-card__title"
      >
        {{ card.title }}
      </div>
      <!-- Whatever this row has that is not a line of text: the meters on a Rancher's card. -->
      <slot name="body" />
      <div
        v-for="(line, i) in card.lines || []"
        :key="i"
        class="dev-card__line"
      >
        {{ line }}
      </div>
      <div
        v-if="(card.links || []).length"
        class="dev-card__links"
      >
        <a
          v-for="link in card.links"
          :key="link.url"
          :href="link.url"
          target="_blank"
          rel="noopener noreferrer"
        ><i class="icon icon-external-link" /><span>{{ link.label }}</span></a>
      </div>
      <div
        v-if="$slots.actions"
        class="dev-card__actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </DevPopover>
</template>

<style lang="scss" scoped>
  .dev-card {
    max-width:     340px;
    padding:       10px 12px;
    font-size:     12px;
    line-height:   1.4;
    color:         var(--body-text);

    &__title {
      font-weight:   600;
      margin-bottom: 4px;
      word-break:    break-word;
    }

    &__line { color: var(--muted); }

    &__links {
      display:    flex;
      gap:        12px;
      margin-top: 8px;

      // The underline is on the words, not on the anchor: an inline-flex anchor underlines its
      // icon and the gap beside it too, which draws a rule with a notch in it.
      a {
        display:         inline-flex;
        align-items:     center;
        gap:             4px;
        text-decoration: none;

        span { text-decoration: underline; }
      }
    }

    // The row's own controls, under a rule: they are part of the card rather than floating in
    // it, and they are the last thing in it because they are the one part that does something.
    &__actions {
      display:     flex;
      align-items: center;
      gap:         var(--dev-space-2);
      margin-top:  8px;
      padding-top: 8px;
      border-top:  1px solid var(--border);
    }
  }
</style>
