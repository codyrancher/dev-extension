<script>
// Tab strip wrapping Rancher's Tabbed component with mobile-friendly table defaults.
//
// On a phone (ui/tab-mode.mjs) Tabbed's strip gives way to one section switcher (UiTabSwitcher), sticky at the top
// of the page's scroller, listing Tabbed's own tabs; choosing one selects it in Tabbed, so its panels and its URL
// hash work as they do on a desktop.
import Tabbed from '@shell/components/Tabbed';
import UiTabSwitcher from './UiTabSwitcher.vue';
import { onTabsModeChange, windowTabsMode } from '../tab-mode.mjs';

export default {
  name: 'UiTabs',

  components: { Tabbed, UiTabSwitcher },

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

    /** What the tabs choose between: a phone's switcher says it, and its sheet is titled with it. */
    label: {
      type:    String,
      default: 'Sections',
    },
  },

  emits: ['changed'],

  data() {
    return { mode: windowTabsMode(), mounted: false };
  },

  computed: {
    /**
     * Tabbed's tabs as the switcher lists them, once Tabbed has them (they register as they mount). A badge only when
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
    this.stopMode = onTabsModeChange((mode) => {
      this.mode = mode;
    });
  },

  beforeUnmount() {
    this.stopMode?.();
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
    <UiTabSwitcher
      v-if="mode === 'switcher' && sections.length > 1"
      class="ui-tabs__switcher"
      :model-value="shown"
      :tabs="sections"
      :label="label"
      @update:model-value="choose"
    />
    <Tabbed
      ref="tabbed"
      :default-tab="defaultTab || undefined"
      class="ui-tabs"
      :class="{ 'ui-tabs--responsive-tables': responsiveTables, 'ui-tabs--switcher': mode === 'switcher' && sections.length > 1 }"
      @changed="$emit('changed', $event)"
    >
      <slot />
    </Tabbed>
  </div>
</template>

<style lang="scss" scoped>
// The host adds no box of its own: the switcher and Tabbed lay out as Tabbed alone did.
.ui-tabs-host { display: contents; }

// The switcher stays at the top of the page's scroller while a tab's content scrolls under it.
// Pulls over the page's top and side inset with an opaque backdrop so scrolled content never peeks behind or above it.
.ui-tabs__switcher {
  position:      sticky;
  top:           calc(-1 * var(--dev-page-top, var(--dev-space-2)));
  z-index:       3;
  margin-top:    calc(-1 * var(--dev-space-2));
  margin-inline: calc(-1 * var(--dev-inset));
  padding:       var(--dev-space-2) var(--dev-inset) var(--dev-space-3);
  background:    var(--body-bg);
}

@media (max-width: 760px) {
  .ui-tabs__switcher {
    top:         calc(-1 * var(--dev-inset));
    margin-top:  calc(-1 * var(--dev-inset));
    padding-top: var(--dev-inset);
  }
}

// The switcher is the strip on a phone: Tabbed's own strip is not drawn, its panels are.
.ui-tabs--switcher > :deep(ul.tabs) { display: none; }

@media (max-width: 760px) {
  .ui-tabs--responsive-tables {
    :deep(table.sortable-table) { min-width: 0; }

    :deep(table.sortable-table td) {
      overflow-wrap: anywhere;
      white-space:   normal;
    }

    :deep(.sortable-table-header) { flex-wrap: wrap; }

    :deep(table.sortable-table tbody td:nth-child(2))::before { content: none !important; }

    :deep(.sortable-table-header .bulk),
    :deep(.sortable-table-header .search) { flex: 1 1 100%; min-width: 0; }

    :deep(.sortable-table-header .search input) { width: 100%; min-width: 0; }
  }
}
</style>
