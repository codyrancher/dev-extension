<script>
// One connection in Settings → Connections (the design's 3.3): its name, its status in words in its tone,
// one concise muted line of facts, inline input boxes (with a Show/Hide toggle for secret inputs), and one split
// button, right-aligned, whose face is Edit for configured rows (with Check now, Remove and Open <source> in the
// caret menu).
import {
  Stack, Row, UiText, UiField, UiInput, UiSecretInput, UiResultLine, UiListRow, UiSplitButton, UiActionSheet,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { CONNECTION_SECRET_KINDS } from '../../connections.mjs';

export default {
  name: 'ConnectionRow',

  components: {
    Stack, Row, UiText, UiField, UiInput, UiSecretInput, UiResultLine, UiListRow, UiSplitButton, UiActionSheet,
  },

  mixins: [NarrowMixin],

  props: {
    /**
     * connections.mjs's connectionRow(): `{ id, name, statusText, tone, line, face, caret, fields }`, and `note`, a sentence
     * under them. A null `face` draws no button: nothing can be done to it yet (the shared browser still downloading).
     */
    row: { type: Object, required: true },
    busy: { type: Boolean, default: false },
    done: { type: Boolean, default: false },
    doneLabel: { type: String, default: '' },
    /** Whether inline editing is active on this row. */
    editing: { type: Boolean, default: false },
    /** Current inline form values `{ [key]: string }`. */
    editValues: { type: Object, default: () => ({}) },
    /** Inline check/save error or status `{ tone, sentence }`. */
    editOutcome: { type: Object, default: null },
  },

  emits: ['pick', 'update-field', 'save-inline', 'cancel-inline', 'reveal-field'],

  data() {
    return {
      sheet:       false,
      shownFields: {},
    };
  },

  computed: {
    activeFace() {
      if (this.editing) {
        return { id: 'save-inline', label: 'Save' };
      }

      return this.row.face;
    },

    activeCaret() {
      if (this.editing) {
        return [{ id: 'cancel-inline', label: 'Cancel' }, ...(this.row.caret || [])];
      }

      return this.row.caret || [];
    },

    rows() {
      return (this.activeCaret || []).filter((r) => r.id);
    },

    shownLine() {
      return (this.row.line || []).filter(Boolean);
    },

    inlineFields() {
      return Array.isArray(this.row.fields) ? this.row.fields : [];
    },

    showFields() {
      return this.editing && this.inlineFields.length > 0;
    },
  },

  methods: {
    isSecret(field) {
      return CONNECTION_SECRET_KINDS.includes(field.kind);
    },

    toggleField(key) {
      const next = !this.shownFields[key];

      this.shownFields = { ...this.shownFields, [key]: next };
      if (next) {
        this.$emit('reveal-field', key);
      }
    },

    onPick(id) {
      if (id === 'save-inline') {
        this.$emit('save-inline');
      } else if (id === 'cancel-inline') {
        this.$emit('cancel-inline');
      } else {
        this.$emit('pick', id);
      }
    },
  },
};
</script>

<template>
  <UiListRow
    pad="4"
    :data-testid="`connection-${ row.id }`"
    :data-connection="row.id"
  >
    <template #title>
      <Stack
        v-if="narrow"
        gap="1"
      >
        <UiText
          weight="semibold"
        >
          {{ row.name }}
        </UiText>
        <UiText
          size="md"
          :tone="row.tone"
          :data-testid="`connection-${ row.id }-status`"
        >
          {{ row.statusText }}
        </UiText>
      </Stack>
      <Row
        v-else
        gap="3"
        align="baseline"
        wrap
      >
        <UiText
          weight="semibold"
        >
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
      v-if="row.use || shownLine.length || row.note || showFields"
      #meta
    >
      <Stack gap="2">
        <!-- What it is used for: the sheet's own sentence (connections.mjs `why`), so Settings and the sheet say one thing. -->
        <UiText
          v-if="row.use"
          as="p"
          size="md"
          tone="secondary"
          :data-testid="`connection-${ row.id }-use`"
        >
          {{ row.use }}
        </UiText>
        <UiText
          v-if="shownLine.length"
          size="sm"
          tone="muted"
          :data-testid="`connection-${ row.id }-line`"
        >
          {{ shownLine.join(' · ') }}
        </UiText>
        <Stack
          v-if="showFields"
          gap="2"
          :data-testid="`connection-${ row.id }-inline-edit`"
        >
          <UiField
            v-for="field in inlineFields"
            :key="field.key"
            :label="field.label"
            :tooltip="field.tooltip || ''"
            :field-id="`inline-${ row.id }-${ field.key }`"
          >
            <UiSecretInput
              v-if="isSecret(field)"
              :id="`inline-${ row.id }-${ field.key }`"
              :connection="row.id"
              :aria-label="field.label"
              :model-value="editValues[field.key] !== undefined ? editValues[field.key] : ''"
              :readonly="busy"
              toggleable
              :shown="!!shownFields[field.key]"
              :data-testid="`inline-field-${ field.key }`"
              @update:model-value="(v) => $emit('update-field', { key: field.key, value: v })"
              @enter="editing && $emit('save-inline')"
              @toggle="toggleField(field.key)"
            />
            <UiInput
              v-else
              :id="`inline-${ row.id }-${ field.key }`"
              :type="field.kind === 'email' ? 'email' : (field.kind === 'url' ? 'url' : 'text')"
              :aria-label="field.label"
              :model-value="editValues[field.key] || ''"
              :disabled="busy"
              autocomplete="off"
              :data-testid="`inline-field-${ field.key }`"
              @update:model-value="(v) => $emit('update-field', { key: field.key, value: v })"
              @keydown.enter.prevent="editing && $emit('save-inline')"
            />
          </UiField>
          <UiResultLine
            v-if="editOutcome && editOutcome.sentence"
            :tone="editOutcome.tone || 'error'"
            :busy="busy"
            :data-testid="`connection-${ row.id }-inline-result`"
          >
            {{ editOutcome.sentence }}
          </UiResultLine>
        </Stack>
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
      v-if="activeFace && !narrow"
      #actions
    >
      <UiSplitButton
        :variant="editing ? 'primary' : 'secondary'"
        :face-min="activeCaret && activeCaret.length ? '136px' : '168px'"
        :options="[activeFace]"
        :value="activeFace.id"
        :menu="activeCaret"
        :label="`${ activeFace.label }: ${ row.name }`"
        :more-label="`More for ${ row.name }`"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :block="narrow"
        :more-sheet="narrow"
        :testid="`connection-${ row.id }-face`"
        @pick="onPick"
        @more="sheet = true"
      >
        {{ activeFace.label }}
      </UiSplitButton>
    </template>
    <template
      v-else-if="activeFace"
      #detail
    >
      <UiSplitButton
        :variant="editing ? 'primary' : 'secondary'"
        :face-min="activeCaret && activeCaret.length ? '136px' : '168px'"
        :options="[activeFace]"
        :value="activeFace.id"
        :menu="activeCaret"
        :label="`${ activeFace.label }: ${ row.name }`"
        :more-label="`More for ${ row.name }`"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :block="narrow"
        :more-sheet="narrow"
        :testid="`connection-${ row.id }-face`"
        @pick="onPick"
        @more="sheet = true"
      >
        {{ activeFace.label }}
      </UiSplitButton>
    </template>
  </UiListRow>
  <UiActionSheet
    v-if="sheet && rows.length"
    :title="row.name"
    :items="activeCaret"
    @pick="(id) => { sheet = false; onPick(id); }"
    @close="sheet = false"
  />
</template>
