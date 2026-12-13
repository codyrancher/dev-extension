<script>
// Versions & diff modal (`reviews/phase3-plan-design.md` §1, `design.md` §3.5, `F-8`).
// Shows up to 10 recent versions (plus last working beyond 10), `savedBy` ("You" / "Your agent"),
// inline diff against the current version, and Restore / Open in editor actions.
// Zero Cancel button (`N4`): header × and Escape close; footer holds one control.
import { getMyHookVersions } from '../../api';
import { restoreSingleHookVersion } from '../../hooks/loader';
import {
  hookDisplayTitle,
  formatHookSavedBy,
  hookVersionDiffText,
} from '../../hooks/ui-state.mjs';
import {
  Divider, Row, Stack, UiButton, UiCode, UiIcon, UiModal, UiRowTable, UiSkeleton,
  UiSplitButton, UiStatusLine, UiText,
} from '../../ui';

function formatSavedTime(iso) {
  if (!iso) {
    return '—';
  }
  const d = new Date(iso);

  if (Number.isNaN(d.getTime())) {
    return String(iso);
  }

  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default {
  name: 'HookVersionsModal',

  components: {
    Divider, Row, Stack, UiButton, UiCode, UiIcon, UiModal, UiRowTable, UiSkeleton,
    UiSplitButton, UiStatusLine, UiText,
  },

  props: {
    /** The hook record whose versions are shown. */
    hook: {
      type:     Object,
      required: true,
    },
  },

  emits: ['close', 'restored', 'open-version'],

  data() {
    return {
      loading:         true,
      loadError:       '',
      versions:        [],
      selectedVersion: null,
      restoring:       false,
      restoredDone:    false,
      restoreError:    '',
    };
  },

  computed: {
    title() {
      return `Versions of ${ hookDisplayTitle(this.hook) }`;
    },

    currentVersionNumber() {
      return Number(this.hook?.version || 1);
    },

    currentRecord() {
      return this.versions.find((v) => Number(v.version) === this.currentVersionNumber)
        || this.versions[0]
        || null;
    },

    selectedRecord() {
      return this.versions.find((v) => Number(v.version) === Number(this.selectedVersion))
        || this.currentRecord;
    },

    isSelectedCurrent() {
      return !this.selectedRecord || Number(this.selectedRecord.version) === this.currentVersionNumber;
    },

    tableRows() {
      return this.versions.map((v) => {
        const ver = Number(v.version || 1);
        const isCurrent = ver === this.currentVersionNumber;
        const st = v.status || {};
        let tabState = { label: 'Not run yet', tone: 'idle', icon: 'icon-dot' };

        if (st.state === 'ok' || v.lastWorking) {
          tabState = { label: 'Worked', tone: 'done', icon: 'icon-checkmark' };
        } else if (st.state === 'failed') {
          const lineMatch = /\bline\s+(\d+)\b/i.exec(String(st.error || ''));

          tabState = {
            label: lineMatch ? `Failed: line ${ lineMatch[1] }` : 'Failed',
            tone:  'error',
            icon:  'icon-error',
          };
        }

        return {
          key:       String(ver),
          version:   ver,
          verLabel:  isCurrent ? `${ ver } (current)` : String(ver),
          saved:     formatSavedTime(v.savedAt),
          by:        formatHookSavedBy(v.savedBy || v.meta?.savedBy),
          tabState,
          raw:       v,
        };
      });
    },

    diffText() {
      if (!this.selectedRecord || !this.currentRecord || this.isSelectedCurrent) {
        return '';
      }

      return hookVersionDiffText(this.currentRecord.source || this.hook?.source || '', this.selectedRecord.source || '');
    },

    diffLabel() {
      if (!this.selectedRecord) {
        return '';
      }

      return `Version ${ this.currentVersionNumber } to version ${ this.selectedRecord.version }`;
    },

    restoreOptions() {
      const n = Number(this.selectedRecord?.version || 1);

      return [
        { id: 'restore', label: `Make version ${ n } current` },
        { id: 'open-editor', label: `Open version ${ n } in the editor` },
      ];
    },
  },

  mounted() {
    void this.loadVersions();
  },

  methods: {
    async loadVersions() {
      this.loading = true;
      this.loadError = '';
      try {
        const res = await getMyHookVersions(this.hook.id);
        const list = Array.isArray(res?.versions) ? [...res.versions] : [];

        list.sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
        this.versions = list;
        const firstOther = list.find((v) => Number(v.version) !== this.currentVersionNumber);

        this.selectedVersion = firstOther ? Number(firstOther.version) : (list[0] ? Number(list[0].version) : null);
      } catch (err) {
        this.loadError = err instanceof Error ? err.message : String(err);
      } finally {
        this.loading = false;
      }
    },

    onSelectRow(row) {
      if (row?.version) {
        this.selectedVersion = Number(row.version);
      }
    },

    openCurrentInEditor() {
      this.$emit('open-version', { hookId: this.hook.id, version: this.currentVersionNumber, source: this.currentRecord?.source });
      this.$emit('close');
    },

    async onFooterPick(id) {
      if (!this.selectedRecord || this.restoring) {
        return;
      }
      const ver = Number(this.selectedRecord.version);

      if (id === 'open-editor') {
        this.$emit('open-version', { hookId: this.hook.id, version: ver, source: this.selectedRecord.source });
        this.$emit('close');

        return;
      }
      if (id === 'restore') {
        this.restoring = true;
        this.restoreError = '';
        try {
          await restoreSingleHookVersion(this.hook.id, ver);
          this.restoredDone = true;
          this.$emit('restored', { hookId: this.hook.id, version: ver });
          setTimeout(() => {
            this.restoredDone = false;
            this.$emit('close');
          }, 800);
        } catch (err) {
          this.restoreError = err instanceof Error ? err.message : String(err);
        } finally {
          this.restoring = false;
        }
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    width="md"
    :dismissible="!restoring"
    testid="dev-hook-versions-modal"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="1">
        <UiText size="sm">
          The last ten saved versions of this hook.
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          Pick one to see how it differs from the current one, and make it current if it worked better.
        </UiText>
      </Stack>

      <UiStatusLine
        v-if="loadError"
        state="error"
        data-testid="dev-hook-versions-error"
      >
        Its versions could not be read.
        <template #fix>
          Trying again in a moment.
        </template>
      </UiStatusLine>

      <Stack
        v-else-if="loading"
        gap="3"
        aria-busy="true"
        data-testid="dev-hook-versions-loading"
      >
        <UiSkeleton width="80%" />
        <UiSkeleton width="72%" />
        <UiSkeleton width="66%" />
      </Stack>

      <template v-else>
        <UiText
          v-if="tableRows.length <= 1"
          size="sm"
          tone="muted"
          data-testid="dev-hook-versions-single"
        >
          This is its only version.
        </UiText>

        <UiRowTable
          :columns="['minmax(110px, 1fr)', 'minmax(120px, 1fr)', 'minmax(90px, auto)', 'minmax(110px, auto)']"
          :head="['Version', 'Saved', 'By', 'In your tabs']"
          :rows="tableRows"
          :selected="selectedRecord ? String(selectedRecord.version) : ''"
          press
          label="Hook versions"
          data-testid="dev-hook-versions-table"
          @press="onSelectRow"
        >
          <template #cell="{ row, col }">
            <UiText
              v-if="col === 0"
              weight="semibold"
            >
              {{ row.verLabel }}
            </UiText>
            <UiText
              v-else-if="col === 1"
              size="sm"
              tone="muted"
            >
              {{ row.saved }}
            </UiText>
            <UiText
              v-else-if="col === 2"
              size="sm"
            >
              {{ row.by }}
            </UiText>
            <Row
              v-else
              gap="1"
              align="center"
            >
              <UiIcon
                :name="row.tabState.icon"
                size="xs"
                :tone="row.tabState.tone"
              />
              <UiText
                size="sm"
                :tone="row.tabState.tone === 'error' ? 'error' : 'muted'"
              >
                {{ row.tabState.label }}
              </UiText>
            </Row>
          </template>
        </UiRowTable>

        <template v-if="!isSelectedCurrent && diffText">
          <Divider :label="diffLabel" />
          <UiCode
            block
            max-height="260px"
            data-testid="dev-hook-versions-diff"
          >
            {{ diffText }}
          </UiCode>
        </template>

        <UiStatusLine
          v-if="restoreError"
          state="error"
        >
          {{ restoreError }}
        </UiStatusLine>
      </template>
    </Stack>

    <template
      v-if="!loading && !loadError"
      #footer
    >
      <UiButton
        v-if="isSelectedCurrent"
        variant="primary"
        data-testid="dev-hook-versions-open-current"
        @click="openCurrentInEditor"
      >
        Open in the editor
      </UiButton>
      <UiSplitButton
        v-else
        variant="primary"
        :options="restoreOptions"
        :busy="restoring"
        :done="restoredDone"
        done-label="Done"
        :label="`Make version ${ selectedRecord.version } current`"
        testid="dev-hook-versions-restore"
        @pick="onFooterPick"
      >
        Make version {{ selectedRecord.version }} current
      </UiSplitButton>
    </template>
  </UiModal>
</template>
