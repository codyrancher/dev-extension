<script>
/**
 * An Apps Plus app's values: each key with its label, its default and, on an installation, the
 * override made there. One component for the app's detail page and the installation's, which
 * drew the same table twice and differed only by that last column.
 */
import DevTable from './ui/DevTable.vue';

export default {
  name: 'ValuesTable',

  components: { DevTable },

  props: {
    /** `{ name, label, default, override? }` per value. */
    rows: {
      type:     Array,
      required: true,
    },

    /** Whether to show the Override column: an installation has one, an app does not. */
    overrides: {
      type:    Boolean,
      default: false,
    },

    /** What an empty default says. */
    noDefault: {
      type:    String,
      default: '—',
    },
  },

  computed: {
    headers() {
      return [
        {
          name: 'key', labelKey: 'appsPlus.values.key', value: 'name', sort: ['name']
        },
        { name: 'default', labelKey: 'appsPlus.values.default', value: 'default' },
        ...(this.overrides ? [{ name: 'override', labelKey: 'appsPlus.values.override', value: 'override' }] : []),
      ];
    },
  },

  methods: {
    blank(value) {
      return String(value ?? '').trim() === '';
    },
  },
};
</script>

<template>
  <DevTable
    :headers="headers"
    :rows="rows"
    key-field="name"
    default-sort-by="key"
  >
    <template #cell:key="{ row }">
      <div
        v-if="row.label"
        class="values-table__label"
      >
        {{ row.label }}
      </div>
      <code>{{ row.name }}</code>
    </template>
    <template #cell:default="{ row }">
      <span v-if="!blank(row.default)">{{ row.default }}</span>
      <span
        v-else
        class="text-muted"
      >{{ noDefault }}</span>
    </template>
    <template #cell:override="{ row }">
      <span v-if="!blank(row.override)">{{ row.override }}</span>
      <span
        v-else
        class="text-muted"
      >—</span>
    </template>
  </DevTable>
</template>

<style lang="scss" scoped>
.values-table__label {
  font-weight: 600;
}
</style>
