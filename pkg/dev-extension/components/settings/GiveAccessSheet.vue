<script>
// Give access to Workbench (multi-user Phase 5, design.md §6.4, N1.1): picks one Rancher user via server-searched
// UiCombobox (G3) and grants Workbench access.
import {
  Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { searchRancherUsers, givePersonAccess } from '../../api';

export default {
  name: 'GiveAccessSheet',

  components: {
    Row, Stack, UiCombobox, UiField, UiModal, UiNoticeRow, UiResultLine, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** User IDs that already have access (excluded from search results). */
    existingIds: { type: Array, default: () => [] },
  },

  emits: ['close', 'given'],

  data() {
    return {
      query:     '',
      picked:    null,
      options:   [],
      searching: false,
      noUsers:   false,
      saving:    false,
      done:      false,
      error:     '',
      searchSeq: 0,
    };
  },

  computed: {
    emptyText() {
      const q = this.query.trim();

      return q.length >= 2 ? `No Rancher user matches “${ q }”.` : '';
    },

    pickedName() {
      return this.picked?.label || this.picked?.value || '';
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
        const users = await searchRancherUsers(q);

        if (seq !== this.searchSeq) {
          return;
        }
        const skip = new Set(this.existingIds.map(String));
        const mapped = (users || [])
          .filter((u) => u && !skip.has(String(u.id || u.userId || '')))
          .map((u) => ({
            value:  String(u.id || u.userId || ''),
            label:  String(u.name || u.displayName || u.username || u.id || ''),
            detail: u.username ? `@${ u.username }` : '',
          }));

        this.options = mapped;
        if (!q && !mapped.length) {
          this.noUsers = true;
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

    openRancherUsers() {
      window.open('/dashboard/c/_/auth/management.cattle.io.user', '_blank', 'noopener');
    },

    async submit() {
      if (!this.picked || this.saving || this.done) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await givePersonAccess(this.picked.value);
        this.done = true;
        this.$emit('given', this.picked);
        setTimeout(() => this.$emit('close'), 500);
      } catch (e) {
        this.error = `Could not give ${ this.pickedName } access: ${ e?.message || e }.`;
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="Give access to Workbench"
    width="sm"
    data-testid="give-access-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiText as="p">
          Turns Workbench on for one person on this Rancher.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          They get their own workspaces, notes and agents. Their agent runs only while they use it.
        </UiText>
      </Stack>

      <UiNoticeRow
        v-if="noUsers"
        as="div"
        tone="muted"
        wrap
        message="Nobody else has a login on this Rancher yet. Add users in Rancher first."
        action-label="Open Users in Rancher"
        data-testid="give-access-empty"
        @action="openRancherUsers"
      />
      <UiField
        v-else
        label="Person"
      >
        <UiCombobox
          v-model="query"
          :options="options"
          server-search
          :debounce-ms="250"
          :loading="searching"
          :empty="emptyText"
          placeholder="Find a Rancher user"
          aria-label="Find a Rancher user"
          input-test-id="give-access-search"
          list-test-id="give-access-results"
          @update:query="onQuery"
          @select="onSelect"
        />
      </UiField>

      <UiResultLine
        v-if="error"
        tone="error"
        data-testid="give-access-error"
      >
        {{ error }}
      </UiResultLine>
    </Stack>

    <template
      v-if="!noUsers"
      #footer
    >
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[{ id: 'give', label: 'Give access' }]"
          value="give"
          :menu="[]"
          label="Give access"
          :face-disabled="!picked"
          :busy="saving"
          :done="done"
          done-label="Access given"
          :block="narrow"
          testid="give-access-submit"
          @pick="submit"
        >
          Give access
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
