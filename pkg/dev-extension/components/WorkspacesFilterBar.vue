<script>
// Workspaces filter bar: matches My Work's NextUpFilterBar and WorkbenchFilterField.
// One search/filter field holding free text and qualifier terms (`repo:`, `role:`, `state:`),
// beside outlined picker buttons (`Repository`, `Role`, `State`) whose popovers read and write
// those terms so the field always shows everything applied. On a phone the pickers are one sheet,
// behind one Filter button beside the field.
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiSkeleton, UiText,
} from '../ui';
import { NarrowMixin } from '../design/narrow';
import { viewChoice, withViewChoice } from '../workbench-views.mjs';
import { nextUpRepoId, nextUpRepoLabel } from '../next-up-filter.mjs';
import { ownerHue } from '../next-up-refs.mjs';
import { ROLES } from '../workspace-roles.mjs';
import { workspaceOptions, workspaceRepoGroups, workspaceStateLabel } from '../workspace-filter.mjs';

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
      /** The picker that is open, `all` for the phone's sheet of every one, or ''. */
      open:       '',
      repoSearch: '',
      opened:     {},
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
      if (this.narrow) {
        return 'Filter';
      }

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
      return this.chosenOf('repo');
    },

    repo() {
      return this.repos.length === 1 ? nextUpRepoId(this.repos[0]) : '';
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

    /** The pickers with more than one thing to choose from, or with something chosen; `label` says what. */
    pickers() {
      const repoSaid = (id) => (this.repo ? nextUpRepoLabel(this.repo).replace(/^All /, 'all of ') : id);
      const list = [
        {
          id: 'repo', name: 'Repository', short: 'Repo', many: 'Repositories', count: this.repoCount, said: repoSaid,
        },
        {
          id: 'role', name: 'Role', short: 'Role', many: 'Roles', said: (id) => ROLES.find((r) => r.id === id)?.label || id,
        },
        {
          id: 'state', name: 'State', short: 'State', many: 'States', said: workspaceStateLabel,
        },
      ];

      return list.map((picker) => {
        const chosen = this.chosenOf(picker.id);
        const options = picker.id === 'repo' ? null : workspaceOptions(this.rows, this.modelValue, picker.id, { scope: this.scope });
        const [first] = chosen;
        const label = chosen.length > 1 ? `${ picker.many }: ${ chosen.length }` : first ? `${ picker.short }: ${ picker.said(first) }` : picker.name;

        return {
          ...picker, chosen, options, label, count: options ? options.items.length : picker.count,
        };
      }).filter((picker) => picker.count > 1 || picker.chosen.length);
    },

    /** What the buttons are: one per picker, or on a phone one for them all. */
    buttons() {
      if (!this.narrow || !this.pickers.length) {
        return this.pickers;
      }
      const chosen = this.pickers.filter((picker) => picker.chosen.length);

      return [{
        id: 'filter', open: 'all', name: 'Filter', chosen, label: ['Filter', ...chosen.map((picker) => picker.label)].join(', '),
      }];
    },

    openPickers() {
      return this.pickers.filter((picker) => this.open === 'all' || this.open === picker.id);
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

    chosenOf(key) {
      return viewChoice(this.modelValue, key).map((value) => String(value).toLowerCase());
    },

    /** The button the panel hangs from; on a phone it is a sheet and hangs from none. */
    anchorEl() {
      const els = (this.$refs.buttons || []).map((button) => button.$el || button);

      return els.find((el) => el.dataset.testid === `dev-workspaces-${ this.open }-button`) || null;
    },

    toggle(button) {
      const next = button.open || button.id;

      this.open = this.open === next ? '' : next;
      this.repoSearch = '';
      if (this.open === 'repo') {
        this.$nextTick(() => [this.$refs.repoSearchInput].flat()[0]?.focus?.());
      }
    },

    close() {
      this.open = '';
      this.repoSearch = '';
    },

    choose(key, id) {
      this.close();
      const next = withViewChoice(this.modelValue, key, id ? [id] : [], { first: true });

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
    >
      <Box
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
        :width="narrow ? '6em' : '16em'"
      />
      <template v-else>
        <UiButton
          v-for="button in buttons"
          :key="button.id"
          ref="buttons"
          variant="secondary"
          :left-icon="button.chosen.length ? 'checkmark' : ''"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="open === (button.open || button.id) ? 'true' : 'false'"
          aria-haspopup="true"
          :aria-label="button.label"
          :data-testid="`dev-workspaces-${ button.id }-button`"
          @click="toggle(button)"
        >
          {{ button.open ? button.name : button.label }}
        </UiButton>
      </template>
    </Row>

    <!-- One picker under its button (the repositories grouped by owner, as in My Work's NextUpFilterBar); on a phone, all of them. -->
    <UiPopover
      :open="openPickers.length > 0"
      :anchor="open ? anchorEl() : null"
      :sheet="narrow"
      :width="narrow ? '' : open === 'repo' ? '320px' : '240px'"
      :aria-label="narrow ? 'Filter the workspaces' : `Choose a ${ open === 'repo' ? 'repository' : open }`"
      @close="close"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
      >
        <Stack :gap="narrow ? 4 : 1">
          <Stack
            v-for="picker in openPickers"
            :key="picker.id"
            gap="1"
            :data-testid="`dev-workspaces-${ picker.id }-picker`"
          >
            <UiText
              v-if="narrow"
              size="xs"
              tone="muted"
            >
              {{ picker.name }}
            </UiText>
            <UiInput
              v-if="picker.id === 'repo' && repoSearchable"
              ref="repoSearchInput"
              v-model="repoSearch"
              type="search"
              placeholder="Find a repository"
              aria-label="Find a repository"
              clearable
            />
            <UiMenuItem
              :selected="!picker.chosen.length"
              :data-testid="`dev-workspaces-${ picker.id }-${ picker.id === 'repo' ? 'all' : 'any' }`"
              @click="choose(picker.id, '')"
            >
              <Box
                min-width="16px"
                :shrink="false"
              >
                <UiIcon
                  v-if="!picker.chosen.length"
                  name="icon-checkmark"
                  size="sm"
                  tone="accent"
                />
              </Box>
              <UiText size="xs">
                {{ picker.id === 'repo' ? 'All repositories' : `Any ${ picker.id }` }}
              </UiText>
              <Spacer />
              <UiText
                size="xs"
                tone="muted"
                tabular
              >
                {{ (picker.options || repoGroups).total }}
              </UiText>
            </UiMenuItem>
            <Divider />
            <template v-if="picker.id === 'repo'">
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
                  @click="choose('repo', group.id)"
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
                  @click="choose('repo', r.id)"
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
            </template>
            <template v-else>
              <UiMenuItem
                v-for="item in picker.options.items"
                :key="item.id"
                :selected="item.chosen"
                :data-testid="`dev-workspaces-${ picker.id }-${ item.id }`"
                @click="choose(picker.id, item.chosen ? '' : item.id)"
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
            </template>
          </Stack>
        </Stack>
      </Box>
    </UiPopover>
  </Stack>
</template>
