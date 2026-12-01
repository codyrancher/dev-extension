<script>
// Next up's filter line (next-up-filter.mjs): the type of work as tabs with their counts, as the pull request view's
// tabs are, and the repository as one button whose picker lists the repositories by owner - a whole owner, or one
// repository - with a search once there are more than eight. Each owner and repository has a checkbox, as a calendar
// list does: untick one and it leaves Next up altogether (`hidden`), its cards and its counts. It only chooses:
// NextUpWidget keeps the choices in the person's preferences and filters the cards, and the tabs control its list
// (`next-up-<filter>`).
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiCheckbox, UiDot, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  NEXT_UP_FILTERS, nextUpRepoGroups, nextUpRepoLabel,
} from '../../next-up-filter.mjs';
import { ownerHue } from '../../next-up-refs.mjs';

/** Past this many repositories the picker opens with a search. */
const SEARCH_FROM = 8;

export default {
  name: 'NextUpFilterBar',

  mixins: [NarrowMixin],

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiCheckbox, UiDot, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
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
    /** The repositories (`owner/name`) and owners (`owner/*`) the person left out of Next up. */
    hidden: {
      type:    Array,
      default: () => [],
    },
  },

  emits: ['update:filter', 'update:repo', 'update:hidden'],

  data() {
    return { open: false, search: '' };
  },

  computed: {
    tabs() {
      return NEXT_UP_FILTERS.map((f) => ({ id: f.id, label: f.label, count: this.counts[f.id] ?? 0 }));
    },

    /** The picker's list within the chosen type of work, searched as typed. */
    groups() {
      return nextUpRepoGroups(this.items, this.context, {
        filter: this.filter, repo: this.repo, search: this.search, hidden: this.hidden,
      });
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

    /** An owner's color, as its cards' dots are drawn (next-up-refs.mjs ownerHue). */
    colorOf(owner) {
      return `var(--dev-hue-${ ownerHue(owner) })`;
    },

    /** A checkbox: tick to bring a repository or a whole owner (`owner/*`) back into Next up, untick to leave it out. */
    show(id, on) {
      const rest = this.hidden.filter((h) => h !== id);

      this.$emit('update:hidden', on ? rest : [...rest, id]);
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
          <UiText
            size="xs"
            tone="muted"
          >
            Untick an owner or a repository to leave it out of Next up.
          </UiText>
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
            <!--
              An owner's own row takes every repository of it: all of Harvester's, all of Longhorn's. Its checkbox
              leaves the whole owner out of Next up; its repositories' checkboxes wait until it is back.
            -->
            <Row gap="1">
              <UiCheckbox
                :model-value="!group.hidden"
                :data-testid="`next-up-show-owner-${ group.owner }`"
                @update:model-value="show(group.id, $event)"
              >
                <UiText sr-only>
                  Show {{ group.owner }}'s repositories in Next up
                </UiText>
              </UiCheckbox>
              <UiMenuItem
                :selected="repo === group.id"
                :disabled="group.hidden"
                :data-testid="`next-up-repo-owner-${ group.owner }`"
                @click="chooseRepo(group.id)"
              >
                <UiDot
                  size="sm"
                  :color="colorOf(group.owner)"
                />
                <UiText
                  size="xs"
                  weight="semibold"
                  :tone="group.hidden ? 'muted' : 'default'"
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
            <Row
              v-for="r in group.repos"
              :key="r.id"
              gap="1"
            >
              <!-- Every checkbox in one column; the repository's name steps in under its owner's. -->
              <UiCheckbox
                :model-value="!r.hidden && !group.hidden"
                :disabled="group.hidden"
                :data-testid="`next-up-show-${ r.id }`"
                @update:model-value="show(r.id, $event)"
              >
                <UiText sr-only>
                  Show {{ r.id }} in Next up
                </UiText>
              </UiCheckbox>
              <UiMenuItem
                :selected="repo === r.id"
                :disabled="r.hidden || group.hidden"
                :data-testid="`next-up-repo-${ r.id }`"
                @click="chooseRepo(r.id)"
              >
                <!-- The indent: as wide as the owner's dot and its gap, plus a step, so a name sits under its owner's. -->
                <Box
                  min-width="20px"
                  :shrink="false"
                />
                <UiText
                  size="xs"
                  :tone="r.hidden || group.hidden ? 'muted' : 'default'"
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
            </Row>
          </template>
          <UiText
            v-if="search && !groups.owners.length"
            size="xs"
            tone="muted"
          >
            No repository with cards matches "{{ search }}".
          </UiText>
          <!-- Once anything is left out, one press brings everything back. -->
          <template v-if="hidden.length">
            <Divider />
            <UiButton
              variant="link"
              size="small"
              data-testid="next-up-show-all"
              @click="$emit('update:hidden', [])"
            >
              Show every repository again
            </UiButton>
          </template>
        </Stack>
      </Box>
    </UiPopover>
  </Row>
</template>
