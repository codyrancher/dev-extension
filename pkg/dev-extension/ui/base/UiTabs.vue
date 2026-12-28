<script>
// Rancher's Tabbed under Workbench's own tab strip (UiTabBar), with mobile-friendly table defaults.
//
// The strip lists Tabbed's own tabs in place of Tabbed's strip, and choosing one selects it in Tabbed, so its panels
// and its URL hash work as Rancher's do. On a phone UiTabBar is one section switcher, sticky here at the top of the
// page's scroller.
import Tabbed from '@shell/components/Tabbed';
import UiTabBar from './UiTabBar.vue';

export default {
  name: 'UiTabs',

  components: { Tabbed, UiTabBar },

  props: {
    defaultTab: {
      type:    String,
      default: '',
    },

    /** Apply responsive mobile wrapping to tables inside tab panels. */
    responsiveTables: {
      type:    Boolean,
      default: false,
    },

    /** What the tabs choose between: the strip's name for a screen reader, and the title of a phone's sheet. */
    label: {
      type:    String,
      default: 'Sections',
    },
  },

  emits: ['changed'],

  data() {
    return { mounted: false };
  },

  computed: {
    /**
     * Tabbed's tabs as the strip lists them, once Tabbed has them (they register as they mount). A badge only when
     * Tabbed draws one: it hides a 0.
     */
    sections() {
      const tabs = this.mounted ? (this.$refs.tabbed?.sortedTabs || []) : [];

      return tabs.filter((t) => !t.disabled).map((t) => ({
        id: t.name, label: t.labelDisplay || t.name, count: t.badge || '',
      }));
    },

    shown() {
      const tabs = this.mounted ? (this.$refs.tabbed?.sortedTabs || []) : [];

      return (tabs.find((t) => t.active) || tabs[0])?.name || '';
    },
  },

  mounted() {
    this.mounted = true;
  },

  methods: {
    choose(name) {
      this.$refs.tabbed?.select(name);
    },
  },
};
</script>

<template>
  <div class="ui-tabs-host">
    <UiTabBar
      v-if="sections.length > 1"
      class="ui-tabs__strip"
      :model-value="shown"
      :tabs="sections"
      :aria-label="label"
      @update:model-value="choose"
    />
    <Tabbed
      ref="tabbed"
      :default-tab="defaultTab || undefined"
      class="ui-tabs"
      :class="{ 'ui-tabs--responsive-tables': responsiveTables, 'ui-tabs--own-strip': sections.length > 1 }"
      @changed="$emit('changed', $event)"
    >
      <slot />
    </Tabbed>
  </div>
</template>

<style lang="scss" scoped>
// The host adds no box of its own: the strip and Tabbed lay out as Tabbed alone did.
.ui-tabs-host { display: contents; }

// A phone's switcher stays at the top of the page's scroller while a tab's content scrolls under it.
// Pulls over the page's top and side inset with an opaque backdrop so scrolled content never peeks behind or above it.
@media (max-width: 760px) {
  .ui-tabs__strip {
    position:      sticky;
    top:           calc(-1 * var(--dev-inset));
    z-index:       3;
    margin-top:    calc(-1 * var(--dev-inset));
    margin-inline: calc(-1 * var(--dev-inset));
    padding:       var(--dev-inset) var(--dev-inset) var(--dev-space-3);
    background:    var(--body-bg);
  }
}

// Tabbed's own strip is not drawn, and its panel is not boxed: under the strip it is the page's content.
.ui-tabs--own-strip > :deep(ul.tabs) { display: none; }

.ui-tabs--own-strip > :deep(ul.tabs + .tab-container) {
  padding: var(--dev-space-5) 0 0;
  border:  0;
}

@media (max-width: 760px) {
  .ui-tabs--own-strip > :deep(ul.tabs + .tab-container) { padding-top: 0; }
}

@media (max-width: 760px) {
  .ui-tabs--responsive-tables {
    :deep(table.sortable-table td) { overflow-wrap: anywhere; }
    :deep(table.sortable-table tbody td:nth-child(2))::before { content: none !important; }
  }
}
</style>
