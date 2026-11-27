<script>
// One widget on My Work: a collapsible section with its count and the widget's own content, which is
// loaded only when it is open (home/widgets.ts). Whether it starts collapsed is the layout's; opening and
// closing it here lasts the visit, since the layout is the ConfigMap's to say (home-layout.mjs).
import { Box, Section, UiIcon, UiText } from '../../ui';
import { WIDGETS } from '../../home/widgets';
import { WIDGET_TYPES } from '../../home-layout.mjs';
import { home } from '../../home/home-data';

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
      return this.entry?.count(this.widget) ?? null;
    },

    /** "GitHub as of 2 min ago", in Next up's header rather than a line of its own (the audit's N6). */
    githubAge() {
      if (this.widget.type !== 'next-up') {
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
      :title="widget.title"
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
        v-if="githubAge"
        #actions
      >
        <UiText
          size="sm"
          tone="muted"
          data-testid="next-up-github-age"
        >
          {{ githubAge }}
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
