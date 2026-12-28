<script>
// One widget on My Work: a collapsible section with its count and the widget's own content, which is
// loaded only when it is open (home/widgets.ts). Whether it starts collapsed is the layout's; opening and
// closing it here lasts the visit, since the layout is the ConfigMap's to say (home-layout.mjs).
import {
  Box, Section, UiButton, UiIcon, UiText,
} from '../../ui';
import { openAssistant } from '../../overlay';
import { meNow } from '../../api';
import { WIDGETS } from '../../home/widgets';
import { WIDGET_TYPES, widgetNeedsGithub } from '../../home-layout.mjs';
import { home } from '../../home/home-data';
import { setupCardTitle } from '../../setup-status.mjs';
import { firstStepsNow } from '../../home/first-steps';
import { widgetDescription } from '../../first-run-copy.mjs';
import { NarrowMixin } from '../../design/narrow';
import { readKept, writeKept } from '../../page-memory.mjs';
import { useNow } from '../../now';
import { agoWords } from '../../time-format.mjs';
import {
  HEIGHTS_KEPT, heightsFromKept, withHeight, keptHeights, reserveFor,
} from '../../my-work-cache.mjs';

/** How long a body's size is left to settle before it is kept as the widget's height. */
const MEASURE_MS = 800;

/** The longest a body is held at its kept height: something left busy in it (a spinning button) never clips it for good. */
const RESERVE_MAX_MS = 20_000;

/** The widgets' heights as this browser last measured them (my-work-cache.mjs): read once a page load, kept as they settle. */
let heights = null;

function heightsNow() {
  heights = heights || heightsFromKept(readKept(HEIGHTS_KEPT));

  return heights;
}

export default {
  name: 'HomeFrame',

  mixins: [NarrowMixin],

  components: {
    Box, Section, UiButton, UiIcon, UiText,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
    open: {
      type:    Boolean,
      default: true,
    },
    /** GitHub is connected and its token works (My Work's `connected`). */
    connected: {
      type:    Boolean,
      default: true,
    },
  },

  emits: ['update:open', 'hide'],

  setup: () => ({ now: useNow(30_000) }),

  provide() {
    return { readWidgetAgain: () => this.tries++ };
  },

  data() {
    return {
      /** How often a widget that could not be read was asked for again (WidgetUnread). */
      tries:   0,
      /**
       * The body's last height on this screen while what is in it loads (its code, then its first read): the space it
       * will fill, held (no more and no less) so the widgets under it do not move when it lands. 0 for none kept, or
       * once it has landed.
       */
      reserve: 0,
    };
  },

  created() {
    this.reserve = this.open ? reserveFor(heightsNow(), this.narrow ? 'narrow' : 'wide', this.widget.id) : 0;
  },

  computed: {
    /**
     * The Workbench's Suggested work (the Assistant, spec step 1): the dock open on the Assistant, for anyone the
     * dock opens for: whoever GET /me answers a record, as its gate says (AgentPanel.vue mayOpen, D's N=43). It ranks
     * GitHub's work, so it is offered once GitHub is connected.
     */
    suggests() {
      return this.connected && this.widget.type === 'next-up' && !!meNow.record?.owner;
    },

    entry() {
      return WIDGETS[this.widget.type];
    },

    def() {
      return WIDGET_TYPES[this.widget.type];
    },

    count() {
      // A widget that lists GitHub's work counts nothing before GitHub is connected, or once its token stopped
      // working: its one line says so, and a number beside it would contradict it (onboarding P3, the design's 2.2).
      if (!this.connected && widgetNeedsGithub(this.widget)) {
        return null;
      }

      return this.entry?.count(this.widget) ?? null;
    },

    /**
     * The title, and for Get set up what is left: "Last step · Connect GitHub" on a first visit, the count of open
     * steps otherwise (setup-status.mjs, setupCardTitle). A saved token that stopped working is the card's own heading.
     */
    title() {
      if (this.widget.type === 'setup' && this.firstSteps) {
        return this.firstSteps.closing ? 'First steps' : this.firstSteps.heading;
      }

      return this.widget.type === 'setup' ? setupCardTitle(this.widget.title, home.setup?.steps) : this.widget.title;
    },

    /** First steps, when the setup widget draws it (onboarding P4): its heading and "0 of 3 done". */
    firstSteps() {
      return this.widget.type === 'setup' ? firstStepsNow() : null;
    },

    /** What the section is, as its title's hover text and accessible description (R11). */
    description() {
      return widgetDescription(this.widget);
    },

    /** "GitHub as of 25 minutes ago", in Next up's header, once that is old enough to matter: My Work's own "updated" says the rest. */
    githubAge() {
      if (this.widget.type !== 'next-up' || !this.connected) {
        return '';
      }
      const at = Date.parse(home.queue.checkedAt || home.queue.standing?.checkedAt || '') || 0;

      if (!at) {
        return '';
      }

      return this.now - at < 10 * 60_000 ? '' : `GitHub as of ${ agoWords(new Date(at).toISOString(), this.now) }`;
    },
  },

  watch: {
    // A collapsed widget reads once, so its badge says something; it is not read again until opened.
    open: {
      immediate: true,
      handler(open) {
        if (!open) {
          this.entry?.prime?.(this.widget);
        }
      },
    },
  },

  mounted() {
    this.followBody();
  },

  updated() {
    // A body opened after the page drew: followed from now on, so its height is kept too.
    this.followBody();
  },

  beforeUnmount() {
    this.stopBody?.();
  },

  methods: {
    /**
     * The body is loading while anything in it says so (`aria-busy`: a widget's skeleton, the skeleton its frame draws
     * before its code is here). Until nothing does, it holds its reserve; once nothing does, its height is kept for the
     * next visit, a moment after it last changed.
     */
    followBody() {
      const el = this.$refs.body?.$el || this.$refs.body;

      if (el === this.followed) {
        return;
      }
      this.stopBody?.();
      this.followed = el;
      if (!el || typeof MutationObserver === 'undefined') {
        this.reserve = 0;

        return;
      }
      let timer = null;
      const held = this.reserve ? setTimeout(() => {
        this.reserve = 0;
      }, RESERVE_MAX_MS) : null;
      const busy = () => !el.firstElementChild || !!el.querySelector('[aria-busy="true"]');
      const keep = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const px = el.getBoundingClientRect().height;

          if (this.open && !busy() && px > 0) {
            heights = withHeight(heightsNow(), this.narrow ? 'narrow' : 'wide', this.widget.id, px);
            writeKept(HEIGHTS_KEPT, keptHeights(heights));
          }
        }, MEASURE_MS);
      };
      const check = () => {
        if (!busy()) {
          this.reserve = 0;
          keep();
        }
      };
      const changes = new MutationObserver(check);
      const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => !this.reserve && !busy() && keep());

      changes.observe(el, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'],
      });
      sizes?.observe(el);
      this.stopBody = () => {
        clearTimeout(timer);
        clearTimeout(held);
        changes.disconnect();
        sizes?.disconnect();
        this.followed = null;
      };
      check();
    },

    /** Suggested work: the dock on the Assistant, the person picking what they want. */
    suggest() {
      openAssistant('');
    },

    /** Focus the widget itself, for an old tab's link. */
    focusFrame() {
      (this.$refs.root?.$el || this.$refs.root)?.focus?.();
    },
  },
};
</script>

<template>
  <Box
    :id="widget.id"
    ref="root"
    tabindex="-1"
    :data-testid="`home-widget-${ widget.type }`"
  >
    <!-- Every widget, Next up included, in the same frame (the person, 2026-11-27: nothing sticks out). -->
    <Section
      boxed
      collapsible
      :level="2"
      :title="title"
      :description="description"
      :count="count"
      :open="open"
      :head-testid="`home-widget-head-${ widget.id }`"
      @update:open="$emit('update:open', $event)"
    >
      <template
        v-if="def.note"
        #badges
      >
        <UiIcon
          name="icon-info"
          size="sm"
          tone="muted"
          :label="def.note"
        />
      </template>
      <template
        v-if="githubAge || suggests || (firstSteps && !firstSteps.closing)"
        #actions
      >
        <UiButton
          v-if="suggests"
          variant="secondary"
          size="small"
          data-testid="workbench-suggested-work"
          @click="suggest"
        >
          Suggested work
        </UiButton>
        <!--
          A phone's widget head is one 48px row (ui/layout/Page.vue): beside Suggested work, GitHub's age did not fit, and
          the title was squeezed to "Work" under the button (2026-12-02). My Work's own "updated N ago" still says it.
        -->
        <UiText
          v-if="githubAge && !(suggests && narrow)"
          size="sm"
          tone="muted"
          data-testid="next-up-github-age"
        >
          {{ githubAge }}
        </UiText>
        <UiText
          v-else-if="firstSteps && !firstSteps.closing"
          size="md"
          tone="muted"
          data-testid="first-steps-count"
        >
          {{ firstSteps.count }}
        </UiText>
      </template>
      <!--
        While it loads, exactly its last height: the widgets under it neither drop when it lands nor rise while its
        skeleton is shorter or taller than what it stands for. Let go the moment nothing in it is busy.
      -->
      <Box
        ref="body"
        :min-height="reserve ? `${ reserve }px` : undefined"
        :max-height="reserve ? `${ reserve }px` : undefined"
        :clip="!!reserve"
      >
        <component
          :is="entry.component"
          :key="tries"
          :widget="widget"
          @remove="$emit('hide')"
        />
      </Box>
    </Section>
  </Box>
</template>
