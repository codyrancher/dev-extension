<script>
// Give a group access (multi-user Phase 5, design.md §6.4, N1.5): picks one Rancher group via server-searched
// UiCombobox (G3) so everyone in that group can use Workbench.
import {
  Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { searchRancherGroups, setAccessGroup } from '../../api';

export default {
  name: 'GroupAccessSheet',

  components: {
    Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** Currently configured group name (empty when no group is set yet). */
    currentGroup: { type: String, default: '' },
  },

  emits: ['close', 'saved'],

  data() {
    return {
      query:     '',
      picked:    null,
      options:   [],
      searching: false,
      noGroups:  false,
      saving:    false,
      done:      false,
      error:     '',
      searchSeq: 0,
    };
  },

  computed: {
    title() {
      return this.currentGroup ? 'Change the group' : 'Give a group access';
    },

    emptyText() {
      const q = this.query.trim();

      return q.length >= 2 ? `No group matches “${ q }”.` : '';
    },

    doneLabel() {
      return this.picked?.label ? `Using ${ this.picked.label }` : 'Group saved';
    },
  },

  mounted() {
    this.runSearch('');
  },

  methods: {
    async runSearch(q) {
      const seq = ++this.searchSeq;

      this.searching = true;
      try {
        const groups = await searchRancherGroups(q);

        if (seq !== this.searchSeq) {
          return;
        }
        const mapped = (groups || []).map((g) => ({
          value:  String(g.id || g.groupId || ''),
          label:  String(g.name || g.displayName || g.id || ''),
          detail: String(g.kind || g.detail || ''),
        }));

        this.options = mapped;
        if (!q && !mapped.length) {
          this.noGroups = true;
        }
      } catch {
        if (seq === this.searchSeq) {
          this.options = [];
        }
      } finally {
        if (seq === this.searchSeq) {
          this.searching = false;
        }
      }
    },

    onQuery(q) {
      this.picked = null;
      this.error = '';
      this.runSearch(q);
    },

    onSelect(opt) {
      this.picked = opt;
      this.query = opt?.label || opt?.value || '';
      this.error = '';
    },

    async submit() {
      if (!this.picked || this.saving || this.done) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await setAccessGroup(this.picked.value, this.picked.label);
        this.done = true;
        this.$emit('saved', this.picked);
        setTimeout(() => this.$emit('close'), 500);
      } catch (e) {
        this.error = `Could not use ${ this.picked.label }: ${ e?.message || e }.`;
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
    data-testid="group-access-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiText as="p">
          Everyone in one Rancher group can use Workbench.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          People who join the group get access the next time they open Workbench. People who leave it lose it.
        </UiText>
      </Stack>

      <UiNoticeRow
        v-if="noGroups"
        as="div"
        tone="muted"
        wrap
        message="This Rancher signs people in without groups. Give access to people one at a time."
        data-testid="group-access-empty"
      />
      <UiField
        v-else
        label="Group"
      >
        <UiCombobox
          v-model="query"
          :options="options"
          server-search
          :debounce-ms="250"
          :loading="searching"
          :empty="emptyText"
          placeholder="Find a group"
          aria-label="Find a group"
          input-test-id="group-access-search"
          list-test-id="group-access-results"
          @update:query="onQuery"
          @select="onSelect"
        />
      </UiField>

      <UiResultLine
        v-if="error"
        tone="error"
        data-testid="group-access-error"
      >
        {{ error }}
      </UiResultLine>
    </Stack>

    <template
      v-if="!noGroups"
      #footer
    >
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[{ id: 'use', label: 'Use this group' }]"
          value="use"
          :menu="[]"
          label="Use this group"
          :face-disabled="!picked"
          :busy="saving"
          :done="done"
          :done-label="doneLabel"
          :block="narrow"
          testid="group-access-submit"
          @pick="submit"
        >
          Use this group
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
