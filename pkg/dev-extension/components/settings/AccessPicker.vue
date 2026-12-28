<script>
// Finding one Rancher user, or one Rancher group, and giving them Workbench: the sheet Give access and Give a group
// access both are (design.md §6.4). What it says and what it saves are its host's.
import {
  Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'AccessPicker',

  components: {
    Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** What the test ids start with. */
    name:        { type: String, required: true },
    title:       { type: String, required: true },
    /** What it is, then what it is for. */
    what:        { type: String, required: true },
    use:         { type: String, required: true },
    label:       { type: String, required: true },
    placeholder: { type: String, required: true },
    /** Said in place of the box when this Rancher has none at all, with its own button when `noneAction` names one. */
    none:        { type: String, required: true },
    noneAction:  { type: String, default: '' },
    face:        { type: String, required: true },
    /** What was typed → `[{ value, label, detail }]`. */
    search:      { type: Function, required: true },
    save:        { type: Function, required: true },
    /** The words for a search that found nothing, one that could not be read, a save that worked and one that failed. */
    noMatch:     { type: Function, required: true },
    unread:      { type: String, required: true },
    doneWords:   { type: Function, required: true },
    couldNot:    { type: Function, required: true },
  },

  emits: ['close', 'saved', 'none'],

  data() {
    return {
      query:        '',
      picked:       null,
      options:      [],
      searching:    false,
      /** The last search failed, which is not the same as nobody matching. */
      searchFailed: false,
      nobody:       false,
      saving:       false,
      done:         false,
      error:        '',
      searchSeq:    0,
    };
  },

  computed: {
    pickedName() {
      return this.picked?.label || this.picked?.value || '';
    },

    emptyText() {
      const q = this.query.trim();

      if (this.searchFailed) {
        return this.unread;
      }

      return q.length >= 2 ? this.noMatch(q) : '';
    },
  },

  mounted() {
    this.runSearch('');
  },

  methods: {
    async runSearch(q) {
      const seq = ++this.searchSeq;
      let found = null;

      this.searching = true;
      try {
        found = await this.search(q);
      } catch {
        // Said by emptyText.
      }
      if (seq !== this.searchSeq) {
        return;
      }
      this.searching = false;
      this.searchFailed = !found;
      this.options = found || [];
      this.nobody = this.nobody || (!q && !!found && !found.length);
    },

    onQuery(q) {
      this.picked = null;
      this.error = '';
      this.runSearch(q);
    },

    /** UiCombobox says the option's value. */
    onSelect(value) {
      this.picked = this.options.find((o) => o.value === value) || null;
      this.query = this.pickedName;
      this.error = '';
    },

    async submit() {
      if (!this.picked || this.saving || this.done) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await this.save(this.picked);
        this.done = true;
        this.$emit('saved', this.picked);
        setTimeout(() => this.$emit('close'), 500);
      } catch (e) {
        this.error = `${ this.couldNot(this.pickedName) }: ${ String(e?.message || e).replace(/\.+$/, '') }.`;
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    width="sm"
    :data-testid="`${ name }-sheet`"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiText as="p">
          {{ what }}
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          {{ use }}
        </UiText>
      </Stack>

      <UiNoticeRow
        v-if="nobody"
        as="div"
        tone="muted"
        wrap
        :message="none"
        :action-label="noneAction"
        :data-testid="`${ name }-empty`"
        @action="$emit('none')"
      />
      <UiField
        v-else
        :label="label"
      >
        <UiCombobox
          v-model="query"
          :options="options"
          server-search
          :debounce-ms="250"
          :loading="searching"
          :empty="emptyText"
          :placeholder="placeholder"
          :aria-label="placeholder"
          :input-test-id="`${ name }-search`"
          :list-test-id="`${ name }-results`"
          @update:query="onQuery"
          @select="onSelect"
        />
      </UiField>

      <UiResultLine
        v-if="error"
        tone="error"
        :data-testid="`${ name }-error`"
      >
        {{ error }}
      </UiResultLine>
    </Stack>

    <template
      v-if="!nobody"
      #footer
    >
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[{ id: 'save', label: face }]"
          value="save"
          :menu="[]"
          :label="face"
          :face-disabled="!picked"
          :busy="saving"
          :done="done"
          :done-label="doneWords(pickedName)"
          :block="narrow"
          :testid="`${ name }-submit`"
          @pick="submit"
        >
          {{ face }}
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
