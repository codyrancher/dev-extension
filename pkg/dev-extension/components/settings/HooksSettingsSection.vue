<script>
// Settings → Hooks (Live Hooks Phase 4 & 5, design.md §8.1, S-11, D3-D5, T-11):
// administrator cluster switch for Live Hooks + "Tools of people's own" controls
// (cluster tools switch, granted users list + combobox, allowed image prefixes, and limits).
import { getHooksSummary, listPeople, setClusterHooksEnabled } from '../../api';
import { settingsSource, readDevSettings, patchDevSettings } from '../../settings-source';
import { hooksState, applyHooksSnapshot } from '../../hooks/loader';
import { DEFAULT_TOOL_IMAGES, DEFAULT_TOOL_LIMITS, toolImagesOpenLine } from '../../hooks/tool-yaml.mjs';
import {
  Grid, Row, Section, Stack, UiButton, UiCombobox, UiDialog, UiField, UiInput, UiList,
  UiListRow, UiNoticeRow, UiResultLine, UiSkeleton, UiSwitch, UiText, UiTextarea,
} from '../../ui';

export default {
  name: 'HooksSettingsSection',

  components: {
    Grid, Row, Section, Stack, UiButton, UiCombobox, UiDialog, UiField, UiInput, UiList,
    UiListRow, UiNoticeRow, UiResultLine, UiSkeleton, UiSwitch, UiText, UiTextarea,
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
    const initImages = Array.isArray(this.initialData?.hooksToolsImages)
      ? this.initialData.hooksToolsImages
      : (Array.isArray(settingsSource.settings?.hooksToolsImages) && settingsSource.settings.hooksToolsImages.length > 0
        ? settingsSource.settings.hooksToolsImages
        : [...DEFAULT_TOOL_IMAGES]);
    const initLimits = this.initialData?.hooksToolsLimits || settingsSource.settings?.hooksToolsLimits || DEFAULT_TOOL_LIMITS;

    return {
      loading:             !this.initialData,
      loadError:           '',
      saveError:           '',
      saving:              false,
      savingTools:         false,
      savingUsers:         false,
      savingImages:        false,
      savedImages:         false,
      savingLimits:        false,
      savedLimits:         false,
      confirmOffOpen:      false,
      peopleWithHooks:     Number(this.initialData?.peopleWithHooks || 0),
      hooksEnabled:        this.initialData?.hooksEnabled !== undefined
        ? Boolean(this.initialData.hooksEnabled)
        : settingsSource.settings?.hooksEnabled !== false,
      toolsEnabled:        this.initialData?.hooksToolsEnabled !== undefined
        ? Boolean(this.initialData.hooksToolsEnabled)
        : settingsSource.settings?.hooksToolsEnabled !== false,
      toolsUsers:          Array.isArray(this.initialData?.hooksToolsUsers)
        ? [...this.initialData.hooksToolsUsers]
        : (Array.isArray(settingsSource.settings?.hooksToolsUsers) ? [...settingsSource.settings.hooksToolsUsers] : []),
      allPeople:           Array.isArray(this.initialData?.people) ? [...this.initialData.people] : [],
      addUserQuery:        '',
      imagesText:          initImages.join('\n'),
      limitsCpu:           String(initLimits.cpu ?? DEFAULT_TOOL_LIMITS.cpu),
      limitsMemory:        String(initLimits.memory || DEFAULT_TOOL_LIMITS.memory),
      limitsMaxRunning:    String(initLimits.maxRunning ?? DEFAULT_TOOL_LIMITS.maxRunning),
      limitsMaxLeaseHours: String(initLimits.maxLeaseHours ?? DEFAULT_TOOL_LIMITS.maxLeaseHours),
    };
  },

  computed: {
    /** How open the list in the box is, in words, or '' when no entry admits a whole registry. */
    imagesOpenLine() {
      return toolImagesOpenLine(this.imagesText);
    },

    sectionMeta() {
      if (this.loading || this.loadError) {
        return '';
      }
      const statePart = this.hooksEnabled ? 'On for everyone' : 'Off for everyone';
      const n = Number(this.peopleWithHooks || 0);
      const countPart = n === 1 ? '1 person has hooks' : `${ n } people have hooks`;

      return `${ statePart } · ${ countPart }`;
    },

    addUserOptions() {
      const granted = new Set((this.toolsUsers || []).map((u) => String(u?.id || u || '')));

      return (this.allPeople || [])
        .filter((p) => p && p.userId && !granted.has(String(p.userId)))
        .map((p) => {
          const name = String(p.displayName || p.name || p.login || p.userId);
          const login = String(p.login || p.username || '');

          return {
            value:  String(p.userId),
            label:  name,
            detail: login ? `@${ login }` : '',
          };
        });
    },
  },

  mounted() {
    if (!this.initialData) {
      void this.load();
    }
  },

  methods: {
    syncFromSettings() {
      const s = settingsSource.settings || {};

      this.hooksEnabled = s.hooksEnabled !== false;
      this.toolsEnabled = s.hooksToolsEnabled !== false;
      this.toolsUsers = Array.isArray(s.hooksToolsUsers) ? [...s.hooksToolsUsers] : [];
      const imgs = Array.isArray(s.hooksToolsImages) && s.hooksToolsImages.length > 0
        ? s.hooksToolsImages
        : [...DEFAULT_TOOL_IMAGES];

      this.imagesText = imgs.join('\n');
      const lim = s.hooksToolsLimits || DEFAULT_TOOL_LIMITS;

      this.limitsCpu = String(lim.cpu ?? DEFAULT_TOOL_LIMITS.cpu);
      this.limitsMemory = String(lim.memory || DEFAULT_TOOL_LIMITS.memory);
      this.limitsMaxRunning = String(lim.maxRunning ?? DEFAULT_TOOL_LIMITS.maxRunning);
      this.limitsMaxLeaseHours = String(lim.maxLeaseHours ?? DEFAULT_TOOL_LIMITS.maxLeaseHours);
    },

    async load() {
      this.loading = true;
      this.loadError = '';
      try {
        const [, summary, peopleRes] = await Promise.all([
          readDevSettings(),
          getHooksSummary(),
          listPeople().catch(() => null),
        ]);

        this.syncFromSettings();
        this.peopleWithHooks = Number(summary?.peopleWithHooks || 0);
        const peopleList = Array.isArray(peopleRes) ? peopleRes : (Array.isArray(peopleRes?.people) ? peopleRes.people : []);

        this.allPeople = peopleList;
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

    async onToggleTools(next) {
      if (this.savingTools) {
        return;
      }
      this.savingTools = true;
      this.saveError = '';
      try {
        await patchDevSettings({ hooksToolsEnabled: Boolean(next) });
        this.toolsEnabled = Boolean(next);
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.savingTools = false;
      }
    },

    async onPickToolUser(userId) {
      const id = String(userId || '').trim();

      this.addUserQuery = '';
      if (!id || this.savingUsers) {
        return;
      }
      if (this.toolsUsers.some((u) => String(u?.id || u) === id)) {
        return;
      }
      const found = (this.allPeople || []).find((p) => String(p?.userId || '') === id);
      const entry = {
        id,
        login: String(found?.login || found?.username || ''),
        name:  String(found?.displayName || found?.name || found?.login || id),
      };
      const next = [...this.toolsUsers, entry];

      this.savingUsers = true;
      this.saveError = '';
      try {
        await patchDevSettings({ hooksToolsUsers: next });
        this.toolsUsers = next;
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.savingUsers = false;
      }
    },

    async removeToolUser(userId) {
      const id = String(userId || '').trim();

      if (!id || this.savingUsers) {
        return;
      }
      const next = this.toolsUsers.filter((u) => String(u?.id || u) !== id);

      this.savingUsers = true;
      this.saveError = '';
      try {
        await patchDevSettings({ hooksToolsUsers: next });
        this.toolsUsers = next;
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.savingUsers = false;
      }
    },

    async saveImages() {
      if (this.savingImages) {
        return;
      }
      const list = String(this.imagesText || '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      this.savingImages = true;
      this.savedImages = false;
      this.saveError = '';
      try {
        await patchDevSettings({ hooksToolsImages: list });
        this.savedImages = true;
        setTimeout(() => {
          this.savedImages = false;
        }, 1500);
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.savingImages = false;
      }
    },

    async saveLimits() {
      if (this.savingLimits) {
        return;
      }
      const limits = {
        cpu:           Number(this.limitsCpu) || DEFAULT_TOOL_LIMITS.cpu,
        memory:        String(this.limitsMemory || '').trim() || DEFAULT_TOOL_LIMITS.memory,
        maxRunning:    Math.floor(Number(this.limitsMaxRunning)) || DEFAULT_TOOL_LIMITS.maxRunning,
        maxLeaseHours: Math.floor(Number(this.limitsMaxLeaseHours)) || DEFAULT_TOOL_LIMITS.maxLeaseHours,
      };

      this.savingLimits = true;
      this.savedLimits = false;
      this.saveError = '';
      try {
        await patchDevSettings({ hooksToolsLimits: limits });
        this.savedLimits = true;
        setTimeout(() => {
          this.savedLimits = false;
        }, 1500);
      } catch (err) {
        this.saveError = err instanceof Error ? err.message : String(err);
      } finally {
        this.savingLimits = false;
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
    <Stack gap="4">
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
        gap="4"
      >
        <Stack gap="2">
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
        </Stack>

        <Section
          variant="label"
          title="Tools of people's own"
          data-testid="settings-hooks-tools"
        >
          <Stack gap="4">
            <Stack gap="2">
              <UiSwitch
                label="People can add tools"
                :model-value="toolsEnabled"
                :busy="savingTools"
                data-testid="settings-hooks-tools-switch"
                @update:model-value="onToggleTools"
              />
              <UiText
                size="sm"
                tone="muted"
              >
                A tool is a container a person defines and starts for their own workspaces, within the limits below.
              </UiText>
            </Stack>

            <Stack gap="2">
              <UiText
                size="xs"
                weight="semibold"
                tone="muted"
              >
                Who may add them
              </UiText>
              <UiList
                v-if="toolsUsers.length > 0"
                boxed
                label="Who may add tools"
                data-testid="settings-hooks-tools-users"
              >
                <UiListRow
                  v-for="u in toolsUsers"
                  :key="u.id || u"
                  :data-testid="`settings-hooks-tools-user-${ u.id || u }`"
                >
                  <template #title>
                    <UiText>{{ u.name || u.login || u.id || u }}</UiText>
                  </template>
                  <template
                    v-if="u.login"
                    #meta
                  >
                    <UiText
                      size="sm"
                      tone="muted"
                    >
                      @{{ u.login }}
                    </UiText>
                  </template>
                  <template #actions>
                    <UiButton
                      variant="secondary"
                      size="small"
                      :disabled="savingUsers"
                      :data-testid="`settings-hooks-tools-remove-${ u.id || u }`"
                      @click="removeToolUser(u.id || u)"
                    >
                      Remove
                    </UiButton>
                  </template>
                </UiListRow>
              </UiList>
              <UiText
                v-else
                size="sm"
                tone="muted"
                data-testid="settings-hooks-tools-users-empty"
              >
                Nobody may add tools yet.
              </UiText>
              <UiCombobox
                :model-value="addUserQuery"
                :options="addUserOptions"
                placeholder="Add someone"
                aria-label="Add someone"
                input-test-id="settings-hooks-tools-add-user"
                @update:model-value="onPickToolUser"
              />
            </Stack>

            <Stack gap="2">
              <UiField
                label="Images tools may use"
                hint="One registry or image prefix a line. A tool's image must start with one of these."
              >
                <UiTextarea
                  v-model="imagesText"
                  :rows="4"
                  aria-label="Images tools may use"
                  data-testid="settings-hooks-tools-images"
                />
              </UiField>
              <UiText
                v-if="imagesOpenLine"
                size="sm"
                tone="muted"
                data-testid="settings-hooks-tools-images-open"
              >
                {{ imagesOpenLine }}
              </UiText>
              <Row justify="end">
                <UiButton
                  variant="secondary"
                  size="small"
                  :loading="savingImages"
                  :done="savedImages"
                  done-label="Saved"
                  data-testid="settings-hooks-tools-save-images"
                  @click="saveImages"
                >
                  Save images
                </UiButton>
              </Row>
            </Stack>

            <Stack gap="2">
              <Grid
                cols="4"
                gap="3"
              >
                <UiField label="CPUs per tool">
                  <UiInput
                    v-model="limitsCpu"
                    aria-label="CPUs per tool"
                    data-testid="settings-hooks-tools-cpu"
                  />
                </UiField>
                <UiField label="Memory per tool">
                  <UiInput
                    v-model="limitsMemory"
                    aria-label="Memory per tool"
                    data-testid="settings-hooks-tools-memory"
                  />
                </UiField>
                <UiField label="Running at once, per person">
                  <UiInput
                    v-model="limitsMaxRunning"
                    aria-label="Running at once, per person"
                    data-testid="settings-hooks-tools-max-running"
                  />
                </UiField>
                <UiField label="Longest run, in hours">
                  <UiInput
                    v-model="limitsMaxLeaseHours"
                    aria-label="Longest run, in hours"
                    data-testid="settings-hooks-tools-max-lease"
                  />
                </UiField>
              </Grid>
              <Row justify="end">
                <UiButton
                  variant="secondary"
                  size="small"
                  :loading="savingLimits"
                  :done="savedLimits"
                  done-label="Saved"
                  data-testid="settings-hooks-tools-save-limits"
                  @click="saveLimits"
                >
                  Save limits
                </UiButton>
              </Row>
            </Stack>
          </Stack>
        </Section>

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
