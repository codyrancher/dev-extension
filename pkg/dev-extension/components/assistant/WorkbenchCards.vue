<script>
/**
 * The Workbench's cards for the Assistant where My Work's board is not drawn (assistant-cards-brief spec v1, 1): the
 * board itself, from My Work's own layout and data sources, drawing nothing (NextUpWidget `headless`), so a card's
 * button, its Open workspace and its section are the board's on every page. The Dev pages and the dock each mount one;
 * only one runs at a time, and none while My Work draws its board.
 *
 * What it costs (review round 1, 6): the layout is read once, not followed (My Work follows it while it is drawn);
 * nothing at all when the layout has no Next up; and what the board reads (its sources, the statuses, interrupt duty)
 * is held by the host whether My Work draws the board or not, and kept a few seconds after a host goes, so moving
 * between pages, or from a Dev page to the dock, never starts it again.
 */
import { defineAsyncComponent, reactive } from 'vue';
import { assistantLive } from '../../assistant';
import { layoutOf } from '../../home-layout.mjs';
import { layoutSource, readLayout } from '../../home/layout-source';
import { useSources, setHomeStore } from '../../home/home-data';
import { watchNextUp } from '../../home/next-up-data';
import { watchDuty } from '../../home/interrupt-duty';
import { WIDGETS } from '../../home/widgets';

// My Work's own chunk (home/widgets.ts), loaded once a host runs it.
const NextUpWidget = defineAsyncComponent(() => import(/* webpackChunkName: "my-work-next" */ '../home/widgets/NextUpWidget.vue'));

/** How long what the board reads outlives its host: long enough for the next host to take it over. */
const CARDS_LINGER_MS = 5000;
/** How long the Assistant waits for a board that has not come: then its messages show with their own buttons. */
const CARDS_WAIT_MS = 15_000;

/** Which mounted host runs the board: its id, 0 for none. */
const host = reactive({ runs: 0 });
let hosts = 0;

export default {
  name: 'WorkbenchCards',

  components: { NextUpWidget },

  data() {
    hosts += 1;

    return {
      id: hosts, host, live: assistantLive, layout: layoutSource,
    };
  },

  computed: {
    /** My Work's board as its layout has it (its repositories and rules); null with no Next up in it, or before it is read. */
    widget() {
      return this.layout.read ? layoutOf(this.layout.doc).widgets.find((w) => w.type === 'next-up') || null : null;
    },

    elected() {
      return this.host.runs === this.id;
    },

    /** What the board reads, held while this is the host and the layout has a board. */
    holds() {
      return this.elected && !!this.widget;
    },

    /** The board drawn here, for nobody to see: only while My Work's is not drawn. */
    runs() {
      return this.holds && !this.live.boardDrawn;
    },

    /** A board is on its way to lend the cards: the layout is being read, or the board is loading. */
    expected() {
      return this.elected && (!this.layout.read || (!!this.widget && !this.live.boardDrawn));
    },
  },

  watch: {
    'host.runs': {
      immediate: true,
      handler(runs) {
        if (!runs) {
          host.runs = this.id;
        }
      },
    },

    elected: {
      immediate: true,
      handler(elected) {
        if (elected && !this.layout.read) {
          readLayout();
        }
      },
    },

    holds: {
      immediate: true,
      handler(holds) {
        if (holds && !this.release) {
          setHomeStore(this.$store);
          const stops = [useSources(WIDGETS['next-up'].sources), watchNextUp(), watchDuty()];

          this.release = () => stops.forEach((stop) => stop());
        } else if (!holds) {
          this.letGo();
        }
      },
    },

    expected: {
      immediate: true,
      handler(expected) {
        if (!this.elected) {
          return;
        }
        assistantLive.cardsExpected = expected;
        clearTimeout(this.waitTimer);
        if (expected) {
          this.waitTimer = setTimeout(() => {
            assistantLive.cardsExpected = false;
          }, CARDS_WAIT_MS);
        }
      },
    },
  },

  beforeUnmount() {
    clearTimeout(this.waitTimer);
    this.letGo();
    if (host.runs === this.id) {
      host.runs = 0;
      assistantLive.cardsExpected = false;
    }
  },

  methods: {
    /** Let go of what the board reads, a moment later: a host that takes over in the meantime keeps it going. */
    letGo() {
      const release = this.release;

      this.release = null;
      if (release) {
        setTimeout(release, CARDS_LINGER_MS);
      }
    },
  },
};
</script>

<template>
  <NextUpWidget
    v-if="runs"
    :widget="widget"
    headless
  />
</template>
