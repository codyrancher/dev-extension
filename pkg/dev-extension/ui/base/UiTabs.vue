<script>
// Tab strip wrapping Rancher's Tabbed component with mobile-friendly table defaults.
import Tabbed from '@shell/components/Tabbed';

export default {
  name: 'UiTabs',

  components: { Tabbed },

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
  },

  emits: ['changed'],
};
</script>

<template>
  <Tabbed
    :default-tab="defaultTab || undefined"
    class="ui-tabs"
    :class="{ 'ui-tabs--responsive-tables': responsiveTables }"
    @changed="$emit('changed', $event)"
  >
    <slot />
  </Tabbed>
</template>

<style lang="scss" scoped>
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
