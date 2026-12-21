<script>
// Workspaces filter bar: matches My Work's NextUpFilterBar and WorkbenchFilterField.
// One search/filter field holding free text and qualifier terms (`repo:`, `role:`, `state:`),
// beside outlined picker buttons (`Repository`, `Role`, `State`) whose popovers read and write
// those terms so the field always shows everything applied. On a phone the picker buttons share
// one row and the filter field sits full-width underneath.
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiSkeleton, UiText,
} from '../ui';
import { NarrowMixin } from '../design/narrow';
import { viewChoice, withViewChoice } from '../workbench-views.mjs';
import { nextUpRepoId, nextUpRepoLabel } from '../next-up-filter.mjs';
import { ownerHue } from '../next-up-refs.mjs';
import { ROLES } from '../workspace-roles.mjs';
import { RUN_STATES } from '../workspace-inventory.mjs';
import {
  workspaceRepoGroups, workspaceRoleOptions, workspaceStateOptions,
} from '../workspace-filter.mjs';

/** Past this many repositories the Repository picker opens with a search box, matching NextUpFilterBar. */
const SEARCH_FROM = 8;

export default {
  name: 'WorkspacesFilterBar',

  mixins: [NarrowMixin],

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiSkeleton, UiText,
  },

  props: {
    /** The active filter string (free text plus `repo:`, `role:`, `state:` terms). */
    modelValue: {
      type:    String,
      default: '',
    },
    /** All workspace rows in the current scope, before filtering. */
    rows: {
      type:    Array,
      default: () => [],
    },
    /** Current scope (`mine`, `shared`, `all`), used for placeholder copy and owner matching. */
    scope: {
      type:    String,
      default: 'mine',
    },
    /** While the list is loading, show skeleton placeholders where the pickers will sit. */
    loading: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue'],

  data() {
    return {
      repoOpen:   false,
      repoSearch: '',
      opened:     {},
      roleOpen:   false,
      stateOpen:  false,
    };
  },

  computed: {
    search: {
      get() {
        return this.modelValue;
      },
      set(val) {
        this.$emit('update:modelValue', val);
      },
    },

    placeholder() {
      return this.scope === 'all'
        ? 'Filter: repo:rancher/dashboard role:developer state:running, or find a person'
        : 'Filter: repo:rancher/dashboard role:developer state:running';
    },

    ariaLabel() {
      return this.scope === 'all'
        ? 'Filter workspaces by text, person, repo:, role:, or state:'
        : 'Filter workspaces by text, repo:, role:, or state:';
    },

    repos() {
      return viewChoice(this.modelValue, 'repo').map((r) => String(r).toLowerCase());
    },

    repo() {
      return this.repos.length === 1 ? nextUpRepoId(this.repos[0]) : '';
    },

    roles() {
      return viewChoice(this.modelValue, 'role').map((r) => String(r).toLowerCase());
    },

    states() {
      return viewChoice(this.modelValue, 'state').map((s) => String(s).toLowerCase());
    },

    allRepoGroups() {
      return workspaceRepoGroups(this.rows, this.modelValue, { scope: this.scope });
    },

    repoGroups() {
      return workspaceRepoGroups(this.rows, this.modelValue, { scope: this.scope, search: this.repoSearch });
    },

    repoCount() {
      return this.allRepoGroups.owners.reduce((n, o) => n + o.repos.length, 0);
    },

    repoSearchable() {
      return this.repoCount > SEARCH_FROM || !!this.repoSearch;
    },

    repoPickerShown() {
      return this.repoCount > 1 || this.repos.length > 0;
    },

    repoLabel() {
      if (this.repos.length > 1) {
        return `Repositories: ${ this.repos.length }`;
      }
      if (!this.repos.length) {
        return 'Repository';
      }

      return `Repo: ${ this.repo ? nextUpRepoLabel(this.repo).replace(/^All /, 'all of ') : this.repos[0] }`;
    },

    shortRepoLabel() {
      if (this.repos.length > 1) {
        return `${ this.repos.length } repos`;
      }
      if (!this.repos.length) {
        return 'Repo';
      }
      const id = this.repo || this.repos[0];

      return id.endsWith('/*') ? `all ${ id.slice(0, -2) }` : id.split('/').pop();
    },

    roleOptions() {
      return workspaceRoleOptions(this.rows, this.modelValue, { scope: this.scope });
    },

    rolePickerShown() {
      return this.roleOptions.items.length > 1 || this.roles.length > 0;
    },

    roleLabel() {
      if (this.roles.length > 1) {
        return `Roles: ${ this.roles.length }`;
      }
      if (!this.roles.length) {
        return 'Role';
      }
      const found = ROLES.find((r) => r.id === this.roles[0]);

      return `Role: ${ found ? found.label : this.roles[0] }`;
    },

    shortRoleLabel() {
      if (this.roles.length > 1) {
        return `${ this.roles.length } roles`;
      }
      if (!this.roles.length) {
        return 'Role';
      }
      const found = ROLES.find((r) => r.id === this.roles[0]);

      return found ? found.label : this.roles[0];
    },

    stateOptions() {
      return workspaceStateOptions(this.rows, this.modelValue, { scope: this.scope });
    },

    statePickerShown() {
      return this.stateOptions.items.length > 1 || this.states.length > 0;
    },

    stateLabel() {
      if (this.states.length > 1) {
        return `States: ${ this.states.length }`;
      }
      if (!this.states.length) {
        return 'State';
      }
      const found = RUN_STATES[this.states[0]];

      return `State: ${ found ? found.label : this.states[0] }`;
    },

    shortStateLabel() {
      if (this.states.length > 1) {
        return `${ this.states.length } states`;
      }
      if (!this.states.length) {
        return 'State';
      }
      const found = RUN_STATES[this.states[0]];

      return found ? found.label : this.states[0];
    },
  },

  methods: {
    colorOf(owner) {
      return `var(--dev-hue-${ ownerHue(owner) })`;
    },

    isOwnerOpen(group) {
      if (this.repoSearch) {
        return true;
      }
      if (group.owner in this.opened) {
        return this.opened[group.owner];
      }

      return !!this.repo && this.repo !== group.id && this.repo.startsWith(`${ group.owner }/`);
    },

    toggleOwnerOpen(group) {
      this.opened = { ...this.opened, [group.owner]: !this.isOwnerOpen(group) };
    },

    anchorEl(refName) {
      const el = this.$refs[refName];

      return el?.$el || el || null;
    },

    toggleRepo() {
      if (this.repoOpen) {
        this.closeRepo();

        return;
      }
      this.roleOpen = false;
      this.stateOpen = false;
      this.repoSearch = '';
      this.repoOpen = true;
      this.$nextTick(() => this.$refs.repoSearchInput?.focus?.());
    },

    closeRepo() {
      this.repoOpen = false;
      this.repoSearch = '';
    },

    chooseRepo(id) {
      this.closeRepo();
      const next = withViewChoice(this.modelValue, 'repo', id ? [id] : [], { first: true });

      if (next !== this.modelValue) {
        this.$emit('update:modelValue', next);
      }
    },

    toggleRoleMenu() {
      if (this.roleOpen) {
        this.roleOpen = false;

        return;
      }
      this.repoOpen = false;
      this.stateOpen = false;
      this.roleOpen = true;
    },

    chooseRole(id) {
      this.roleOpen = false;
      const next = withViewChoice(this.modelValue, 'role', id ? [id] : [], { first: true });

      if (next !== this.modelValue) {
        this.$emit('update:modelValue', next);
      }
    },

    toggleStateMenu() {
      if (this.stateOpen) {
        this.stateOpen = false;

        return;
      }
      this.repoOpen = false;
      this.roleOpen = false;
      this.stateOpen = true;
    },

    chooseState(id) {
      this.stateOpen = false;
      const next = withViewChoice(this.modelValue, 'state', id ? [id] : [], { first: true });

      if (next !== this.modelValue) {
        this.$emit('update:modelValue', next);
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="2"
    data-testid="dev-workspaces-filters"
  >
    <Row
      gap="2"
      align="center"
      :wrap="narrow"
    >
      <Box
        v-if="!narrow"
        fill
        min-width="0"
      >
        <UiInput
          v-model="search"
          type="search"
          icon="icon-search"
          clearable
          size="sm"
          :placeholder="placeholder"
          :aria-label="ariaLabel"
          data-testid="dev-workspaces-search"
          @keydown.esc.prevent="search = ''"
        />
      </Box>

      <UiSkeleton
        v-if="loading"
        size="control"
        width="16em"
      />
      <template v-else>
        <UiButton
          v-if="repoPickerShown"
          ref="repoButton"
          variant="secondary"
          :left-icon="repos.length ? 'checkmark' : ''"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="repoOpen ? 'true' : 'false'"
          aria-haspopup="true"
          :aria-label="repoLabel"
          data-testid="dev-workspaces-repo-button"
          @click="toggleRepo"
        >
          {{ narrow ? shortRepoLabel : repoLabel }}
        </UiButton>

        <UiButton
          v-if="rolePickerShown"
          ref="roleButton"
          variant="secondary"
          :left-icon="roles.length ? 'checkmark' : ''"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="roleOpen ? 'true' : 'false'"
          aria-haspopup="true"
          :aria-label="roleLabel"
          data-testid="dev-workspaces-role-button"
          @click="toggleRoleMenu"
        >
          {{ narrow ? shortRoleLabel : roleLabel }}
        </UiButton>

        <UiButton
          v-if="statePickerShown"
          ref="stateButton"
          variant="secondary"
          :left-icon="states.length ? 'checkmark' : ''"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="stateOpen ? 'true' : 'false'"
          aria-haspopup="true"
          :aria-label="stateLabel"
          data-testid="dev-workspaces-state-button"
          @click="toggleStateMenu"
        >
          {{ narrow ? shortStateLabel : stateLabel }}
        </UiButton>
      </template>

      <Box
        v-if="narrow"
        min-width="100%"
      >
        <UiInput
          v-model="search"
          type="search"
          icon="icon-search"
          clearable
          size="sm"
          :placeholder="placeholder"
          :aria-label="ariaLabel"
          data-testid="dev-workspaces-search"
          @keydown.esc.prevent="search = ''"
        />
      </Box>
    </Row>

    <!-- Repository picker popover (same owner-grouped structure as My Work's NextUpFilterBar) -->
    <UiPopover
      :open="repoOpen"
      :anchor="anchorEl('repoButton')"
      :sheet="narrow"
      :width="narrow ? '' : '320px'"
      aria-label="Choose a repository"
      @close="closeRepo"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
        data-testid="dev-workspaces-repo-picker"
      >
        <Stack gap="1">
          <UiInput
            v-if="repoSearchable"
            ref="repoSearchInput"
            v-model="repoSearch"
            type="search"
            placeholder="Find a repository"
            aria-label="Find a repository"
            clearable
          />
          <UiMenuItem
            :selected="!repo && !repos.length"
            data-testid="dev-workspaces-repo-all"
            @click="chooseRepo('')"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!repos.length"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText size="xs">
              All repositories
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ repoGroups.total }}
            </UiText>
          </UiMenuItem>
          <Divider />
          <template
            v-for="group in repoGroups.owners"
            :key="group.id"
          >
            <Row gap="0">
              <UiIconButton
                :icon="isOwnerOpen(group) ? 'icon-chevron-down' : 'icon-chevron-right'"
                size="sm"
                :aria-label="`${ isOwnerOpen(group) ? 'Fold' : 'Open' } ${ group.owner }'s repositories`"
                :aria-expanded="isOwnerOpen(group) ? 'true' : 'false'"
                :data-testid="`dev-workspaces-repo-fold-${ group.owner }`"
                @click="toggleOwnerOpen(group)"
              />
              <UiMenuItem
                :selected="repo === group.id"
                :data-testid="`dev-workspaces-repo-owner-${ group.owner }`"
                @click="chooseRepo(group.id)"
              >
                <Box
                  min-width="16px"
                  :shrink="false"
                >
                  <UiIcon
                    v-if="repo === group.id"
                    name="icon-checkmark"
                    size="sm"
                    tone="accent"
                  />
                </Box>
                <UiDot
                  size="sm"
                  :color="colorOf(group.owner)"
                />
                <UiText
                  size="xs"
                  weight="semibold"
                  :tone="group.count ? 'default' : 'muted'"
                >
                  {{ group.owner }}
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                  tabular
                >
                  {{ group.count }}
                </UiText>
              </UiMenuItem>
            </Row>
            <template v-if="isOwnerOpen(group)">
              <UiMenuItem
                v-for="r in group.repos"
                :key="r.id"
                :selected="repo === r.id"
                :data-testid="`dev-workspaces-repo-${ r.id }`"
                @click="chooseRepo(r.id)"
              >
                <Box
                  min-width="28px"
                  :shrink="false"
                />
                <Box
                  min-width="16px"
                  :shrink="false"
                >
                  <UiIcon
                    v-if="repo === r.id"
                    name="icon-checkmark"
                    size="sm"
                    tone="accent"
                  />
                </Box>
                <UiText
                  size="xs"
                  :tone="r.count ? 'default' : 'muted'"
                >
                  {{ r.name }}
                </UiText>
                <Spacer />
                <UiText
                  size="xs"
                  tone="muted"
                  tabular
                >
                  {{ r.count }}
                </UiText>
              </UiMenuItem>
            </template>
          </template>
          <UiText
            v-if="repoSearch && !repoGroups.owners.length"
            size="xs"
            tone="muted"
          >
            No repository matches "{{ repoSearch }}".
          </UiText>
        </Stack>
      </Box>
    </UiPopover>

    <!-- Role picker popover -->
    <UiPopover
      :open="roleOpen"
      :anchor="anchorEl('roleButton')"
      :sheet="narrow"
      :width="narrow ? '' : '240px'"
      aria-label="Choose a role"
      @close="roleOpen = false"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
        data-testid="dev-workspaces-role-picker"
      >
        <Stack gap="1">
          <UiMenuItem
            :selected="!roles.length"
            data-testid="dev-workspaces-role-any"
            @click="chooseRole('')"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!roles.length"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText size="xs">
              Any role
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ roleOptions.total }}
            </UiText>
          </UiMenuItem>
          <Divider />
          <UiMenuItem
            v-for="item in roleOptions.items"
            :key="item.id"
            :selected="item.chosen"
            :data-testid="`dev-workspaces-role-${ item.id }`"
            @click="chooseRole(item.chosen ? '' : item.id)"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="item.chosen"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText
              size="xs"
              :tone="item.count ? 'default' : 'muted'"
            >
              {{ item.label }}
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ item.count }}
            </UiText>
          </UiMenuItem>
        </Stack>
      </Box>
    </UiPopover>

    <!-- State picker popover -->
    <UiPopover
      :open="stateOpen"
      :anchor="anchorEl('stateButton')"
      :sheet="narrow"
      :width="narrow ? '' : '240px'"
      aria-label="Choose a state"
      @close="stateOpen = false"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
        data-testid="dev-workspaces-state-picker"
      >
        <Stack gap="1">
          <UiMenuItem
            :selected="!states.length"
            data-testid="dev-workspaces-state-any"
            @click="chooseState('')"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!states.length"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText size="xs">
              Any state
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ stateOptions.total }}
            </UiText>
          </UiMenuItem>
          <Divider />
          <UiMenuItem
            v-for="item in stateOptions.items"
            :key="item.id"
            :selected="item.chosen"
            :data-testid="`dev-workspaces-state-${ item.id }`"
            @click="chooseState(item.chosen ? '' : item.id)"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="item.chosen"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText
              size="xs"
              :tone="item.count ? 'default' : 'muted'"
            >
              {{ item.label }}
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ item.count }}
            </UiText>
          </UiMenuItem>
        </Stack>
      </Box>
    </UiPopover>
  </Stack>
</template>
