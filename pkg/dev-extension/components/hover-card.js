// The behaviour behind HoverCard: which row's card is up, and when it comes and goes.
//
// A mixin rather than a composable because the lists that use it are options-API components,
// and because what it provides is a few handlers and one piece of state - the shape a mixin is
// actually good at. The timing is hover-open.ts, which the Focus view's corner card shares;
// where the card goes is HoverCard's.
import { hoverOpen } from './hover-open';

export default {
  data() {
    return {
      /** The row the pointer is resting on, what its card says and the row it hangs from, or null. */
      card: null,
    };
  },

  created() {
    this.cardHover = hoverOpen(() => {
      this.card = this.cardNext;
    }, () => {
      this.card = null;
    });
  },

  beforeUnmount() {
    this.cardHover.cancel();
  },

  methods: {
    /**
     * Open a card for one row, beside it.
     *
     * `content` is what the card says - { title, lines, links } - and anything else the row
     * wants to put in the card's slots rides along on `item`.
     *
     * Named `openCard` rather than `showCard` because a list that mixes this in usually has its
     * own `showCard`, which decides whether a row has a card at all and then calls this.
     */
    openCard(item, event, content = {}) {
      // Read now: `currentTarget` is only the row while the event is being delivered.
      const anchor = event?.currentTarget;

      if (!anchor?.getBoundingClientRect) {
        return;
      }
      this.cardNext = {
        item, ...content, anchor
      };
      this.cardHover.enter();
    },

    /** The pointer reached the card itself, so it stays. */
    keepCard() {
      this.cardHover.cancel();
    },

    hideCard() {
      this.cardHover.leave();
    },

    /** Shut it at once, for when what it was about has just been acted on. */
    dropCard() {
      this.cardHover.cancel();
      this.card = null;
    },
  },
};
