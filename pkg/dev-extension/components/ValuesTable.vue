<script>
/**
 * An Apps Plus app's values: each key with its label, its default and, on an installation, the
 * override made there. One component for the app's detail page and the installation's, which
 * drew the same table twice and differed only by that last column.
 */
import { UiTable, UiText, UiCode } from '../ui';

export default {
  name: 'ValuesTable',

  components: { UiTable, UiText, UiCode },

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
  <UiTable
    :headers="headers"
    :rows="rows"
    key-field="name"
    default-sort-by="key"
  >
    <template #cell:key="{ row }">
      <UiText
        v-if="row.label"
        as="div"
        weight="semibold"
      >
        {{ row.label }}
      </UiText>
      <UiCode>{{ row.name }}</UiCode>
    </template>
    <template #cell:default="{ row }">
      <UiText v-if="!blank(row.default)">{{ row.default }}</UiText>
      <UiText
        v-else
        tone="muted"
      >{{ noDefault }}</UiText>
    </template>
    <template #cell:override="{ row }">
      <UiText v-if="!blank(row.override)">{{ row.override }}</UiText>
      <UiText
        v-else
        tone="muted"
      >—</UiText>
    </template>
  </UiTable>
</template>
