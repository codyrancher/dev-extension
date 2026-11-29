<script>
// One widget on My Work: a collapsible section with its count and the widget's own content, which is
// loaded only when it is open (home/widgets.ts). Whether it starts collapsed is the layout's; opening and
// closing it here lasts the visit, since the layout is the ConfigMap's to say (home-layout.mjs).
import { Box, Section, UiIcon, UiText } from '../../ui';
import { WIDGETS } from '../../home/widgets';
import { WIDGET_TYPES } from '../../home-layout.mjs';
import { home, serviceState } from '../../home/home-data';
import { setupCardTitle } from '../../setup-status.mjs';
import { firstStepsNow } from '../../home/first-steps';
import { widgetDescription } from '../../first-run-copy.mjs';

/** The widgets whose content is GitHub's. */
const GITHUB_WIDGETS = ['next-up', 'pr-list', 'issue-list', 'dependabot'];

export default {
  name: 'HomeFrame',

  components: {
    Box, Section, UiIcon, UiText,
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
  },

  emits: ['update:open', 'hide'],

  computed: {
    entry() {
      return WIDGETS[this.widget.type];
    },

    def() {
      return WIDGET_TYPES[this.widget.type];
    },

    count() {
      // A widget that lists GitHub's work counts nothing before GitHub is connected, or once its token stopped
      // working: its one line says so, and a number beside it would contradict it (onboarding P3, the design's 2.2).
      const github = serviceState('github');

      if (GITHUB_WIDGETS.includes(this.widget.type) && (github === 'todo' || github === 'failed')) {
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

    /** "GitHub as of 2 min ago", in Next up's header rather than a line of its own (the audit's N6). */
    githubAge() {
      if (this.widget.type !== 'next-up' || ['todo', 'failed'].includes(serviceState('github'))) {
        return '';
      }
      const at = Date.parse(home.queue.checkedAt || home.queue.standing?.checkedAt || '') || 0;

      if (!at) {
        return '';
      }
      const min = Math.round((Date.now() - at) / 60_000);
      const age = min < 1 ? 'just now' : (min < 60 ? `${ min } min ago` : `${ Math.round(min / 60) } h ago`);

      return `GitHub as of ${ age }`;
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

  methods: {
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
          :title="def.note"
          :aria-label="def.note"
          role="img"
        />
      </template>
      <template
        v-if="githubAge || (firstSteps && !firstSteps.closing)"
        #actions
      >
        <UiText
          v-if="githubAge"
          size="sm"
          tone="muted"
          data-testid="next-up-github-age"
        >
          {{ githubAge }}
        </UiText>
        <UiText
          v-else
          size="md"
          tone="muted"
          data-testid="first-steps-count"
        >
          {{ firstSteps.count }}
        </UiText>
      </template>
      <component
        :is="entry.component"
        :widget="widget"
        @remove="$emit('hide')"
      />
    </Section>
  </Box>
</template>
