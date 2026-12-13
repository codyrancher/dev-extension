<script>
// Settings → Hooks (Live Hooks Phase 4, design.md §8.1, S-11): administrator cluster switch for Live Hooks.
// Phase 5 tool controls are deferred to Phase 5.
import { getHooksSummary, setClusterHooksEnabled } from '../../api';
import { settingsSource, readDevSettings } from '../../settings-source';
import { hooksState, applyHooksSnapshot } from '../../hooks/loader';
import {
  Section, Stack, UiDialog, UiNoticeRow, UiResultLine, UiSkeleton, UiSwitch, UiText,
} from '../../ui';

export default {
  name: 'HooksSettingsSection',

  components: {
    Section, Stack, UiDialog, UiNoticeRow, UiResultLine, UiSkeleton, UiSwitch, UiText,
  },

  props: {
    open: {
      type:    Boolean,
      default: false,
    },

    tone: {
      type:    String,
      default: 'plain',
    },

    /** Optional initial data for unit tests / previews. */
    initialData: {
      type:    Object,
      default: null,
    },
  },

  emits: ['update:open'],

  data() {
    return {
      loading:        !this.initialData,
      loadError:      '',
      saveError:      '',
      saving:         false,
      confirmOffOpen: false,
      peopleWithHooks: Number(this.initialData?.peopleWithHooks || 0),
      hooksEnabled:    this.initialData?.hooksEnabled !== undefined
        ? Boolean(this.initialData.hooksEnabled)
        : settingsSource.settings?.hooksEnabled !== false,
    };
  },

  computed: {
    sectionMeta() {
      if (this.loading || this.loadError) {
        return '';
      }
      const statePart = this.hooksEnabled ? 'On for everyone' : 'Off for everyone';
      const n = Number(this.peopleWithHooks || 0);
      const countPart = n === 1 ? '1 person has hooks' : `${ n } people have hooks`;

      return `${ statePart } · ${ countPart }`;
    },
  },

  mounted() {
    if (!this.initialData) {
      void this.load();
    }
  },

  methods: {
    async load() {
      this.loading = true;
      this.loadError = '';
      try {
        const [, summary] = await Promise.all([
          readDevSettings(),
          getHooksSummary(),
        ]);

        this.hooksEnabled = settingsSource.settings?.hooksEnabled !== false;
        this.peopleWithHooks = Number(summary?.peopleWithHooks || 0);
      } catch {
        this.loadError = 'Could not read the hooks settings.';
      } finally {
        this.loading = false;
      }
    },

    onToggle(next) {
      this.saveError = '';
      if (!next) {
        this.confirmOffOpen = true;

        return;
      }
      void this.applyEnabled(true);
    },

    async confirmTurnOff() {
      await this.applyEnabled(false);
      if (!this.saveError) {
        this.confirmOffOpen = false;
      }
    },

    async applyEnabled(enabled) {
      if (this.saving) {
        return;
      }
      this.saving = true;
      this.saveError = '';
      try {
        await setClusterHooksEnabled(enabled);
        this.hooksEnabled = enabled;
        if (settingsSource.settings && typeof settingsSource.settings === 'object') {
          settingsSource.settings.hooksEnabled = enabled;
        }
        hooksState.clusterEnabled = enabled;
        await applyHooksSnapshot(hooksState.hooks, { isLiveUpdate: true });
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <Section
    id="hooks"
    :open="open"
    boxed
    collapsible
    :tone="tone"
    title="Hooks"
    icon="icon-code"
    :meta="sectionMeta"
    data-testid="settings-hooks"
    head-testid="settings-hooks-toggle"
    @update:open="$emit('update:open', $event)"
  >
    <Stack gap="3">
      <Stack
        v-if="loading"
        gap="2"
        aria-busy="true"
        data-testid="settings-hooks-loading"
      >
        <UiSkeleton width="45%" />
        <UiSkeleton width="80%" />
      </Stack>

      <UiNoticeRow
        v-else-if="loadError"
        as="div"
        tone="muted"
        :message="loadError"
        action-label="Try again"
        data-testid="settings-hooks-error"
        @action="load"
      />

      <Stack
        v-else
        gap="2"
      >
        <UiSwitch
          label="Hooks for everyone"
          :model-value="hooksEnabled"
          :busy="saving"
          data-testid="settings-hooks-switch"
          @update:model-value="onToggle"
        />
        <UiText
          size="sm"
          tone="muted"
        >
          People change their own pages, bar and menu. Off stops every hook on this Rancher at once, and keeps them for when it is on again.
        </UiText>
        <UiResultLine
          v-if="saveError"
          tone="error"
          data-testid="settings-hooks-save-error"
        >
          {{ saveError }}
        </UiResultLine>
      </Stack>
    </Stack>

    <UiDialog
      v-if="confirmOffOpen"
      title="Turn hooks off for everyone?"
      message="Every person's hooks stop running, and Workbench's own pages show in their place. Nothing is deleted, and they run again when you turn this back on."
      confirm-label="Turn them off"
      :busy="saving"
      data-testid="settings-hooks-confirm-off"
      @confirm="confirmTurnOff"
      @cancel="confirmOffOpen = false"
    />
  </Section>
</template>
