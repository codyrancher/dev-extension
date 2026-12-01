<script>
// Next up's filter line (next-up-filter.mjs): the type of work as tabs with their counts, as the pull request view's
// tabs are, and the repository as one button whose picker lists the repositories by owner - a whole owner, or one
// repository - with a search once there are more than eight. It only chooses: NextUpWidget keeps the choices in the
// person's preferences and filters the cards, and the tabs control its list (`next-up-<filter>`).
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  NEXT_UP_FILTERS, nextUpRepoGroups, nextUpRepoLabel,
} from '../../next-up-filter.mjs';

/** Past this many repositories the picker opens with a search. */
const SEARCH_FROM = 8;

export default {
  name: 'NextUpFilterBar',

  mixins: [NarrowMixin],

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
  },

  props: {
    /** The type of work chosen: `all`, `review`, `development` or `new`. */
    filter: {
      type:    String,
      default: 'all',
    },
    /** The repository chosen: `owner/name`, a whole owner `owner/*`, or '' for every repository. */
    repo: {
      type:    String,
      default: '',
    },
    /** Each type of work's count within the chosen repository (nextUpFilterCounts). */
    counts: {
      type:    Object,
      default: () => ({}),
    },
    /** Every card listed before the filter, for the picker's counts. */
    items: {
      type:    Array,
      default: () => [],
    },
    /** What a card is read by (NextUpWidget's filterContext). */
    context: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['update:filter', 'update:repo'],

  data() {
    return { open: false, search: '' };
  },

  computed: {
    tabs() {
      return NEXT_UP_FILTERS.map((f) => ({ id: f.id, label: f.label, count: this.counts[f.id] ?? 0 }));
    },

    /** The picker's list within the chosen type of work, searched as typed. */
    groups() {
      return nextUpRepoGroups(this.items, this.context, { filter: this.filter, repo: this.repo, search: this.search });
    },

    /** How many repositories there are to choose between, before the search. */
    repoCount() {
      return nextUpRepoGroups(this.items, this.context, { filter: this.filter, repo: this.repo }).owners.reduce((n, o) => n + o.repos.length, 0);
    },

    searchable() {
      return this.repoCount > SEARCH_FROM;
    },

    /** The picker, when there are two repositories to choose between, or one is chosen. */
    pickerShown() {
      return this.repoCount > 1 || !!this.repo;
    },

    label() {
      return nextUpRepoLabel(this.repo);
    },
  },

  methods: {
    chooseFilter(id) {
      this.$emit('update:filter', id);
    },

    /** A repository, a whole owner, or every repository (''): the picker closes and the widget takes it. */
    chooseRepo(id) {
      this.close();
      if (id !== this.repo) {
        this.$emit('update:repo', id);
      }
    },

    /** The button: open the picker with its search empty and focused, or close it. */
    toggle() {
      if (this.open) {
        this.close();

        return;
      }
      this.search = '';
      this.open = true;
      this.$nextTick(() => this.$refs.search?.focus?.());
    },

    close() {
      this.open = false;
      this.search = '';
    },

    anchorEl() {
      const el = this.$refs.button;

      return el?.$el || el || null;
    },
  },
};
</script>

<template>
  <Row
    gap="2"
    wrap
    data-testid="next-up-filter"
  >
    <UiTabBar
      :model-value="filter"
      :tabs="tabs"
      size="sm"
      aria-label="Type of work in Next up"
      id-prefix="next-up"
      @update:model-value="chooseFilter"
    />
    <Spacer />
    <Row
      v-if="pickerShown"
      gap="1"
    >
      <UiButton
        ref="button"
        variant="tertiary"
        size="small"
        right-icon="chevron-down"
        :aria-expanded="open ? 'true' : 'false'"
        aria-haspopup="true"
        data-testid="next-up-repo-button"
        @click="toggle"
      >
        {{ label }}
      </UiButton>
      <UiIconButton
        v-if="repo"
        icon="icon-close"
        size="sm"
        aria-label="Show every repository"
        data-testid="next-up-repo-clear"
        @click="chooseRepo('')"
      />
    </Row>

    <!-- Under its button, or along the bottom of a phone's screen, as the reviewers' picker is. -->
    <UiPopover
      :open="open"
      :anchor="anchorEl()"
      :sheet="narrow"
      aria-label="Choose a repository"
      @close="close"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-width="narrow ? '' : '320px'"
        :max-height="narrow ? '70vh' : 'min(440px, 60vh)'"
        scroll="y"
        data-testid="next-up-repo-picker"
      >
        <Stack gap="1">
          <UiInput
            v-if="searchable"
            ref="search"
            v-model="search"
            type="search"
            placeholder="Find a repository"
            aria-label="Find a repository"
            clearable
          />
          <UiMenuItem
            :selected="!repo"
            data-testid="next-up-repo-all"
            @click="chooseRepo('')"
          >
            <UiText size="xs">
              All repositories
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ groups.total }}
            </UiText>
          </UiMenuItem>
          <template
            v-for="group in groups.owners"
            :key="group.id"
          >
            <Divider />
            <!-- An owner's own row takes every repository of it: all of Harvester's, all of Longhorn's. -->
            <UiMenuItem
              :selected="repo === group.id"
              :data-testid="`next-up-repo-owner-${ group.owner }`"
              @click="chooseRepo(group.id)"
            >
              <UiText
                size="xs"
                weight="semibold"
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
            <UiMenuItem
              v-for="r in group.repos"
              :key="r.id"
              :selected="repo === r.id"
              :data-testid="`next-up-repo-${ r.id }`"
              @click="chooseRepo(r.id)"
            >
              <Box pad-inline="3">
                <UiText size="xs">
                  {{ r.name }}
                </UiText>
              </Box>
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
          <UiText
            v-if="search && !groups.owners.length"
            size="xs"
            tone="muted"
          >
            No repository with cards matches "{{ search }}".
          </UiText>
        </Stack>
      </Box>
    </UiPopover>
  </Row>
</template>
