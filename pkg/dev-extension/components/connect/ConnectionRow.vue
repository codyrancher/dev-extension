<script>
// One connection in Settings → Connections (the design's 3.3): its name, its status in words in its tone,
// one muted line of facts (identity, masked hint, last check, expiry, then its own), and one split button,
// right-aligned, whose face is the most likely action for the status. No dot, no badge box, no overflow menu.
import {
  Stack, Row, UiText, UiListRow, UiSplitButton, UiActionSheet,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'ConnectionRow',

  components: {
    Stack, Row, UiText, UiListRow, UiSplitButton, UiActionSheet,
  },

  mixins: [NarrowMixin],

  props: {
    /** connections.mjs's connectionRow(): `{ id, name, statusText, tone, line, face, caret }`, and `note`, a sentence under them. */
    row: { type: Object, required: true },
    busy: { type: Boolean, default: false },
    done: { type: Boolean, default: false },
    doneLabel: { type: String, default: '' },
  },

  emits: ['pick'],

  data() {
    return { sheet: false };
  },

  computed: {
    rows() {
      return (this.row.caret || []).filter((r) => r.id);
    },
  },
};
</script>

<template>
  <UiListRow
    :data-testid="`connection-${ row.id }`"
    :data-connection="row.id"
  >
    <template #title>
      <Row
        gap="3"
        align="baseline"
        wrap
      >
        <UiText weight="semibold">
          {{ row.name }}
        </UiText>
        <UiText
          size="md"
          :tone="row.tone"
          :data-testid="`connection-${ row.id }-status`"
        >
          {{ row.statusText }}
        </UiText>
      </Row>
    </template>
    <template
      v-if="(row.line && row.line.length) || row.note"
      #meta
    >
      <Stack gap="1">
        <UiText
          v-if="row.line && row.line.length"
          size="sm"
          tone="muted"
          :data-testid="`connection-${ row.id }-line`"
        >
          {{ row.line.join(' · ') }}
        </UiText>
        <!-- A row that is not a credential (Settings → Skills) says why it is in its state in a sentence of its own. -->
        <UiText
          v-if="row.note"
          as="p"
          size="md"
          :data-testid="`connection-${ row.id }-note`"
        >
          {{ row.note }}
        </UiText>
      </Stack>
    </template>
    <!-- One split button: right-aligned beside the row on a desktop, full width under it on a phone (the design's 3.3). -->
    <template
      v-if="!narrow"
      #actions
    >
      <UiSplitButton
        variant="secondary"
        :options="[row.face]"
        :value="row.face.id"
        :menu="row.caret"
        :label="`${ row.face.label }: ${ row.name }`"
        :more-label="`More for ${ row.name }`"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :block="narrow"
        :more-sheet="narrow"
        :testid="`connection-${ row.id }-face`"
        @pick="(id) => $emit('pick', id)"
        @more="sheet = true"
      >
        {{ row.face.label }}
      </UiSplitButton>
    </template>
    <template
      v-else
      #detail
    >
      <UiSplitButton
        variant="secondary"
        :options="[row.face]"
        :value="row.face.id"
        :menu="row.caret"
        :label="`${ row.face.label }: ${ row.name }`"
        :more-label="`More for ${ row.name }`"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :block="narrow"
        :more-sheet="narrow"
        :testid="`connection-${ row.id }-face`"
        @pick="(id) => $emit('pick', id)"
        @more="sheet = true"
      >
        {{ row.face.label }}
      </UiSplitButton>
    </template>
  </UiListRow>
  <UiActionSheet
    v-if="sheet && rows.length"
    :title="row.name"
    :items="row.caret"
    @pick="(id) => { sheet = false; $emit('pick', id); }"
    @close="sheet = false"
  />
</template>
