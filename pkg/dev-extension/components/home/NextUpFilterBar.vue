<script>
// Next up's filter line (next-up-filter.mjs): the type of work as tabs with their counts, as the pull request view's
// tabs are, and the repository as one button. Its picker is laid out as the tables' View menu (rancher/dashboard
// TableViewControls: a list with checkmarks, a separator, a reset, and a row that says its value and opens a panel of
// its own), drawn with Workbench's own rows:
//
//   - the Repository panel: every repository, the owners collapsed but the chosen one's, each owner's own row taking
//     all of it, with a search past eight; under a separator, "Show in Next up  21 of 22  ›";
//   - the Show in Next up panel: a checkmark per owner and repository, as the View menu's columns have: untick one and
//     it leaves Next up altogether (`hidden`), its cards and its counts; under a separator, the reset.
//
// And the milestones as a second button (2026-12-01): a list with checkmarks, by owner since a card's milestone is its
// plan's and so its owner's (rancher's v2.17.0 is dashboard's and rancher's), each owner's due first then by version;
// several can be ticked, one release per product, and "Any milestone" clears them.
//
// Since 2026-12-02 (the person: "the 3 added filters all together there doesn't work quite well") the two pickers keep
// nothing of their own: they read their checkmarks from the filter's `repo:` and `milestone:` terms and write them back
// (workbench-views.mjs withViewChoice), so the field says everything applied and a saved view keeps all of it. Their
// counts are within the filter less their own terms (`repoContext`, `milestoneContext`), as GitHub's suggestions are.
// The tabs are a line of their own, and under them one line: the Views button, the filter filling the line, the two
// pickers; on a phone they are one line of buttons, Filter the last, which opens the field's line under them (DS-23: five
// lines of controls came before the first card). A chosen picker or view is
// an outlined button with a checkmark and its value, the same in both themes (the review's third round: the kit's
// tertiary fill is a strong navy in dark and a faint tint in light, so it cannot mean "on").
//
// It only chooses: NextUpWidget keeps the choices (the person's preferences and this browser's copy) and filters the
// cards, and the tabs control its list (`next-up-<filter>`).
import {
  Box, Divider, Row, Spacer, Stack, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  NEXT_UP_FILTERS, NEXT_UP_NO_MILESTONE, nextUpRepoGroups, nextUpRepoId, nextUpRepoLabel, nextUpMilestoneGroups, nextUpMilestoneOf,
  nextUpKeeps, nextUpHidden, nextUpRepoOf,
} from '../../next-up-filter.mjs';
import { viewChoice, withViewChoice, withViewValue } from '../../workbench-views.mjs';
import { ownerHue, milestoneDue } from '../../next-up-refs.mjs';

/** Past this many repositories the picker opens with a search. */
const SEARCH_FROM = 8;

export default {
  name: 'NextUpFilterBar',

  mixins: [NarrowMixin],

  components: {
    Box, Divider, Row, Spacer, Stack, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiMenuItem, UiPopover, UiTabBar, UiText,
  },

  props: {
    /** The type of work chosen: `all`, `review`, `development` or `new`. */
    filter: {
      type:    String,
      default: 'all',
    },
    /** The filter in use (GitHub's project syntax): the pickers' choices are its `repo:` and `milestone:` terms. */
    search: {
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
    /** What a card is read by for the repository picker's counts: the filter less its `repo:` terms. */
    repoContext: {
      type:    Object,
      default: null,
    },
    /** And for the milestone picker's: the filter less its `milestone:` terms and `no:milestone`. */
    milestoneContext: {
      type:    Object,
      default: null,
    },
  },

  emits: ['update:filter', 'update:hidden', 'update:search'],

  data() {
    return {
      open: false, repoSearch: '', panel: 'repo', opened: {}, milestonesOpen: false, milestoneSearch: '',
      /** On a phone, whether the filter's own line is open under the buttons. */
      fieldOpen: false,
    };
  },

  computed: {
    /** The repositories the filter asks for (`repo:`), in lower case. */
    repos() {
      return viewChoice(this.search, 'repo').map((r) => String(r).toLowerCase());
    },

    /** The one repository or owner checked in the picker, '' for every repository or several typed. */
    repo() {
      return this.repos.length === 1 ? nextUpRepoId(this.repos[0]) : '';
    },

    /** The milestone titles the filter asks for (`milestone:`), in lower case, and whether it asks for none. */
    titles() {
      return viewChoice(this.search, 'milestone').map((t) => String(t).toLowerCase());
    },

    noMilestone() {
      return viewChoice(this.search, 'no').some((v) => String(v).toLowerCase() === 'milestone');
    },

    tabs() {
      return NEXT_UP_FILTERS.map((f) => ({ id: f.id, label: f.label, count: this.counts[f.id] ?? 0 }));
    },

    /**
     * The picker's list: every repository with cards in any type of work, counted within the chosen one (0 where it has
     * none), searched as typed, with what is left out marked.
     */
    groups() {
      return nextUpRepoGroups(this.items, this.repoContext || this.context, {
        filter: this.filter, repo: this.repo, search: this.repoSearch, hidden: this.hidden,
      });
    },

    /**
     * The milestone picker's list (nextUpMilestoneGroups): within the tab and the filter less its milestone terms,
     * searched as typed, checked by the titles the filter asks for (a title is every owner's that has it). A title asked
     * for that no card here has keeps a row at 0, so it can be let go of. "No milestone" counts what `no:milestone`
     * keeps: work whose milestone line says none, and work no release could hold (an agent's).
     */
    milestoneGroups() {
      const ctx = this.milestoneContext || this.context;
      const list = nextUpMilestoneGroups(this.items, ctx, { filter: this.filter, search: this.milestoneSearch, hidden: this.hidden });
      const owners = list.owners.map((o) => ({ ...o, milestones: o.milestones.map((m) => ({ ...m, chosen: this.titles.includes(String(m.title).toLowerCase()) })) }));
      const seen = new Set(owners.flatMap((o) => o.milestones.map((m) => String(m.title).toLowerCase())));
      const missing = this.titles.filter((t) => !seen.has(t) && (!this.milestoneSearch || t.includes(this.milestoneSearch.toLowerCase())));

      if (missing.length) {
        owners.push({
          owner: '', count: 0, milestones: missing.map((t) => ({ id: `~asked/${ t }`, title: viewChoice(this.search, 'milestone').find((x) => String(x).toLowerCase() === t) || t, due: '', count: 0, chosen: true })),
        });
      }
      const none = (this.items || []).filter((i) => nextUpKeeps(i, { filter: this.filter }, ctx) && !nextUpHidden(nextUpRepoOf(i, ctx), this.hidden))
        .filter((i) => {
          const m = nextUpMilestoneOf(i, ctx);

          return !m || m.id === NEXT_UP_NO_MILESTONE;
        }).length;

      return { ...list, owners, none: { id: NEXT_UP_NO_MILESTONE, count: none, chosen: this.noMilestone } };
    },

    /** The milestone button, once any card has a milestone line or the filter asks for one. */
    milestonePickerShown() {
      const all = nextUpMilestoneGroups(this.items, this.context, { hidden: this.hidden });

      return all.owners.length > 0 || this.titles.length > 0 || this.noMilestone;
    },

    milestoneSearchable() {
      return this.milestoneGroups.owners.reduce((n, o) => n + o.milestones.length, 0) > SEARCH_FROM || !!this.milestoneSearch;
    },

    /** The milestone button's words: what the filter asks for, else the picker's name. */
    milestoneLabel() {
      if (this.noMilestone && !this.titles.length) {
        return 'Milestone: none';
      }
      if (this.titles.length > 1 || (this.titles.length && this.noMilestone)) {
        return `Milestones: ${ this.titles.length + (this.noMilestone ? 1 : 0) }`;
      }

      return this.titles.length ? `Milestone: ${ viewChoice(this.search, 'milestone')[0] }` : 'Milestone';
    },

    milestoneChosen() {
      return this.titles.length > 0 || this.noMilestone;
    },

    /** What the pickers' numbers count: the cards in the tab on show (the line under the filters says all tabs). */
    countsIn() {
      return this.filter === 'all' ? 'Counts in all tabs' : `Counts in ${ NEXT_UP_FILTERS.find((f) => f.id === this.filter)?.label || 'this tab' }`;
    },

    /** The Repository panel's owners: only what is still in Next up. */
    repoOwners() {
      return this.groups.owners.filter((o) => !o.hidden).map((o) => {
        const repos = o.repos.filter((r) => !r.hidden);

        return { ...o, repos, count: repos.reduce((n, r) => n + r.count, 0) };
      }).filter((o) => o.repos.length);
    },

    /**
     * The Show in Next up panel's list: every repository with cards in any type of work, what is left out included and
     * marked, searched as typed. Not the chosen tab's, because what is left out is left out of every tab, and a tab
     * with none of a hidden repository's cards would otherwise drop the one row that brings it back.
     */
    showGroups() {
      return nextUpRepoGroups(this.items, this.context, {
        filter: 'all', repo: this.repo, search: this.repoSearch, hidden: this.hidden,
      });
    },

    /** Every repository with cards in any type of work, before the search, and how many of them are still in. */
    tally() {
      const all = nextUpRepoGroups(this.items, this.context, { filter: 'all', hidden: this.hidden }).owners;
      const repos = all.flatMap((o) => o.repos.map((r) => ({ ...r, out: o.hidden || r.hidden })));

      return { total: repos.length, shown: repos.filter((r) => !r.out).length };
    },

    searchable() {
      return this.tally.total > SEARCH_FROM;
    },

    /** The picker, when there are two repositories to choose between, one is asked for, or some are left out. */
    pickerShown() {
      return this.tally.total > 1 || this.repos.length > 0 || this.hidden.length > 0;
    },

    /** The repository button's words: what the filter asks for, else the picker's name. */
    label() {
      if (this.repos.length > 1) {
        return `Repositories: ${ this.repos.length }`;
      }
      if (!this.repos.length) {
        return 'Repository';
      }

      return `Repo: ${ this.repo ? nextUpRepoLabel(this.repo).replace(/^All /, 'all of ') : this.repos[0] }`;
    },

    /**
     * The buttons' words on a phone, where the three share one line: the value alone once there is one (the fill says
     * it is chosen, the name says what), the picker's short name before. Their aria-label keeps the long words.
     */
    shortLabel() {
      if (this.repos.length > 1) {
        return `${ this.repos.length } repos`;
      }
      if (!this.repos.length) {
        return 'Repo';
      }
      const id = this.repo || this.repos[0];

      return id.endsWith('/*') ? `all ${ id.slice(0, -2) }` : id.split('/').pop();
    },

    shortMilestoneLabel() {
      return this.milestoneChosen ? this.milestoneLabel.replace(/^Milestones?: /, '').replace(/^none$/, 'No milestone').replace(/^(\d+)$/, '$1 milestones') : 'Milestone';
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

    /**
     * Whether an owner's repositories are open under it: as the person left it this visit, else open when it holds the
     * chosen repository, and always while searching.
     */
    isOpen(group) {
      if (this.repoSearch) {
        return true;
      }
      if (group.owner in this.opened) {
        return this.opened[group.owner];
      }

      return !!this.repo && this.repo !== group.id && this.repo.startsWith(`${ group.owner }/`);
    },

    toggleOpen(group) {
      this.opened = { ...this.opened, [group.owner]: !this.isOpen(group) };
    },

    /** A checkmark row: bring a repository or a whole owner (`owner/*`) back into Next up, or leave it out. */
    toggleShown(id, out) {
      const rest = this.hidden.filter((h) => h !== id);

      this.$emit('update:hidden', out ? rest : [...rest, id]);
    },

    /** A repository, a whole owner, or every repository (''): written into the filter's `repo:`, and the picker closes. */
    chooseRepo(id) {
      this.close();
      const next = withViewChoice(this.search, 'repo', id ? [id] : [], { first: true });

      if (next !== this.search) {
        this.$emit('update:search', next);
      }
    },

    /** Move between the two panels, the search kept for the one opened. */
    goTo(panel) {
      this.panel = panel;
      this.repoSearch = '';
      this.$nextTick(() => this.$refs.search?.focus?.());
    },

    /** A phone's Filter button: its line, and the keyboard with it when it opens. */
    toggleField() {
      this.fieldOpen = !this.fieldOpen;
      if (this.fieldOpen) {
        this.$nextTick(() => this.$refs.field?.$el?.querySelector?.('input')?.focus());
      }
    },

    /** The button: open the picker on its Repository panel with its search empty and focused, or close it. */
    toggle() {
      if (this.open) {
        this.close();

        return;
      }
      this.repoSearch = '';
      this.panel = 'repo';
      this.open = true;
      this.$nextTick(() => this.$refs.search?.focus?.());
    },

    close() {
      this.open = false;
      this.repoSearch = '';
    },

    /** From the line under the filters ("10 repositories hidden"): the picker opened on Manage repositories. */
    openManage() {
      this.repoSearch = '';
      this.panel = 'show';
      this.open = true;
    },

    anchorEl() {
      const el = this.$refs.button;

      return el?.$el || el || null;
    },

    /** The milestone button: open its picker with the search empty, or close it. */
    toggleMilestones() {
      if (this.milestonesOpen) {
        this.closeMilestones();

        return;
      }
      this.milestoneSearch = '';
      this.milestonesOpen = true;
      this.$nextTick(() => this.$refs.milestoneSearch?.focus?.());
    },

    closeMilestones() {
      this.milestonesOpen = false;
      this.milestoneSearch = '';
    },

    milestoneAnchorEl() {
      const el = this.$refs.milestoneButton;

      return el?.$el || el || null;
    },

    /**
     * A milestone's checkmark: its title taken into the filter's `milestone:` or out of it, and "No milestone" let go of
     * (a card has a milestone or none, so asking for both would keep nothing). The picker stays open so another can be.
     */
    toggleMilestone(m) {
      const t = String(m.title).toLowerCase();
      const asked = viewChoice(this.search, 'milestone');
      const next = m.chosen ? asked.filter((x) => String(x).toLowerCase() !== t) : [...asked, m.title];

      this.$emit('update:search', withViewValue(withViewChoice(this.search, 'milestone', next, { first: true }), 'no', 'milestone', false));
    },

    /** No milestone: `no:milestone` on its own, or let go of. */
    toggleNoMilestone() {
      const without = withViewChoice(this.search, 'milestone', []);

      this.$emit('update:search', withViewValue(this.noMilestone ? this.search : without, 'no', 'milestone', !this.noMilestone, { first: true }));
    },

    /** Any milestone: the filter's milestone terms let go of. */
    anyMilestone() {
      if (this.milestoneChosen) {
        this.$emit('update:search', withViewValue(withViewChoice(this.search, 'milestone', []), 'no', 'milestone', false));
      }
    },

    /** When a milestone is due, in words and a tone (next-up-refs.mjs milestoneDue), or null. */
    dueOf(m) {
      return milestoneDue(m.due);
    },
  },
};
</script>

<template>
  <Stack
    gap="2"
    data-testid="next-up-filter"
  >
    <!--
      In a box that may shrink (Box: min-width 0), so on a phone the strip scrolls inside the row rather than running
      past the widget's edge, and its end fades where more tabs are (the design review's fourth round, 2026-12-01).
      A line of its own (2026-12-02): the filter's line under it has the width a typed filter needs.
    -->
    <Box>
      <UiTabBar
        :model-value="filter"
        :tabs="tabs"
        size="sm"
        aria-label="Type of work in the Workbench"
        id-prefix="next-up"
        @update:model-value="chooseFilter"
      />
    </Box>
    <!--
      The filter's line: the host's Views button (WorkbenchViews), its filter field (WorkbenchFilterField) taking what
      the buttons leave, then the pickers, all a medium button's height. On a phone the field is a line of its own under
      them, so a filter can be read, and is there once Filter is pressed.
    -->
    <Row
      gap="2"
      :wrap="narrow"
      data-testid="workbench-filter-row"
    >
      <slot name="views" />
      <slot
        v-if="!narrow"
        name="field"
      />
      <UiButton
        v-if="pickerShown"
        ref="button"
        variant="secondary"
        :left-icon="repos.length ? 'checkmark' : ''"
        size="medium"
        right-icon="chevron-down"
        :aria-expanded="open ? 'true' : 'false'"
        aria-haspopup="true"
        :aria-label="label"
        data-testid="next-up-repo-button"
        @click="toggle"
      >
        {{ narrow ? shortLabel : label }}
      </UiButton>
      <UiButton
        v-if="milestonePickerShown"
        ref="milestoneButton"
        variant="secondary"
        :left-icon="milestoneChosen ? 'checkmark' : ''"
        size="medium"
        right-icon="chevron-down"
        :aria-expanded="milestonesOpen ? 'true' : 'false'"
        aria-haspopup="true"
        :aria-label="milestoneLabel"
        data-testid="next-up-milestone-button"
        @click="toggleMilestones"
      >
        {{ narrow ? shortMilestoneLabel : milestoneLabel }}
      </UiButton>
      <UiButton
        v-if="narrow"
        variant="secondary"
        :left-icon="search ? 'checkmark' : ''"
        size="medium"
        :aria-expanded="fieldOpen ? 'true' : 'false'"
        data-testid="workbench-filter-button"
        @click="toggleField"
      >
        Filter
      </UiButton>
      <!-- Shut it is hidden rather than gone: what was typed a moment ago is still to be applied. -->
      <Box
        v-if="narrow"
        v-show="fieldOpen"
        ref="field"
        min-width="100%"
      >
        <slot name="field" />
      </Box>
    </Row>

    <!--
      The milestones, by owner: a checkmark each, the picker staying open so several can be ticked (one release per
      product). Its counts are within the tab and the repository; a ticked one with no cards here stays, at 0.
    -->
    <UiPopover
      :open="milestonesOpen"
      :anchor="milestoneAnchorEl()"
      :sheet="narrow"
      :width="narrow ? '' : '320px'"
      aria-label="Choose milestones"
      @close="closeMilestones"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
        data-testid="next-up-milestone-picker"
      >
        <Stack gap="1">
          <Box pad-inline="4">
            <UiText
              size="xs"
              tone="muted"
            >
              {{ countsIn }}
            </UiText>
          </Box>
          <UiInput
            v-if="milestoneSearchable"
            ref="milestoneSearch"
            v-model="milestoneSearch"
            type="search"
            placeholder="Find a milestone"
            aria-label="Find a milestone"
            clearable
          />
          <UiMenuItem
            :selected="!milestoneChosen"
            data-testid="next-up-milestone-any"
            @click="anyMilestone"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!milestoneChosen"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText size="xs">
              Any milestone
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ milestoneGroups.any }}
            </UiText>
          </UiMenuItem>
          <Divider />
          <template
            v-for="group in milestoneGroups.owners"
            :key="group.owner"
          >
            <!-- An owner names its milestones; it is not a choice of its own. Inset as a row is, its dot over the checkmarks. -->
            <Box
              v-if="group.owner"
              pad-inline="4"
              :data-testid="`next-up-milestone-owner-${ group.owner }`"
            >
              <Row
                gap="1"
                align="center"
              >
                <UiDot
                  size="sm"
                  :color="colorOf(group.owner)"
                />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ group.owner }}
                </UiText>
              </Row>
            </Box>
            <UiMenuItem
              v-for="m in group.milestones"
              :key="m.id"
              role="menuitemcheckbox"
              :aria-checked="m.chosen ? 'true' : 'false'"
              :data-testid="`next-up-milestone-${ m.id }`"
              @click="toggleMilestone(m)"
            >
              <Box
                min-width="16px"
                :shrink="false"
              >
                <UiIcon
                  v-if="m.chosen"
                  name="icon-checkmark"
                  size="sm"
                  tone="accent"
                />
              </Box>
              <UiText
                size="xs"
                :tone="m.count ? 'default' : 'muted'"
              >
                {{ m.title }}
              </UiText>
              <UiText
                v-if="dueOf(m)"
                size="xs"
                :tone="dueOf(m).tone"
              >
                · {{ dueOf(m).text }}
              </UiText>
              <Spacer />
              <UiText
                size="xs"
                tone="muted"
                tabular
              >
                {{ m.count }}
              </UiText>
            </UiMenuItem>
          </template>
          <UiText
            v-if="milestoneSearch && !milestoneGroups.owners.length"
            size="xs"
            tone="muted"
          >
            No milestone matches "{{ milestoneSearch }}".
          </UiText>
          <Divider />
          <!-- Work that no release holds: planned work never put in a milestone. -->
          <UiMenuItem
            role="menuitemcheckbox"
            :aria-checked="milestoneGroups.none.chosen ? 'true' : 'false'"
            data-testid="next-up-milestone-none"
            @click="toggleNoMilestone"
          >
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="milestoneGroups.none.chosen"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Box>
            <UiText
              size="xs"
              :tone="milestoneGroups.none.count ? 'default' : 'muted'"
            >
              No milestone
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ milestoneGroups.none.count }}
            </UiText>
          </UiMenuItem>
        </Stack>
      </Box>
    </UiPopover>

    <!-- Under its button, or along the bottom of a phone's screen, as the reviewers' picker is. -->
    <!-- A fixed width, so the search, the hint and the counts wrap inside it rather than run past its edge. -->
    <UiPopover
      :open="open"
      :anchor="anchorEl()"
      :sheet="narrow"
      :width="narrow ? '' : '320px'"
      :aria-label="panel === 'repo' ? 'Choose a repository' : 'Manage repositories'"
      @close="close"
    >
      <Box
        :pad="narrow ? 4 : 2"
        :max-height="narrow ? '70vh' : 'min(480px, 64vh)'"
        scroll="y"
        :data-testid="panel === 'repo' ? 'next-up-repo-picker' : 'next-up-show-picker'"
      >
        <!-- ── The Repository panel ── -->
        <Stack
          v-if="panel === 'repo'"
          gap="1"
        >
          <Box pad-inline="4">
            <UiText
              size="xs"
              tone="muted"
            >
              {{ countsIn }}
            </UiText>
          </Box>
          <UiInput
            v-if="searchable"
            ref="search"
            v-model="repoSearch"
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
            <Box
              min-width="16px"
              :shrink="false"
            >
              <UiIcon
                v-if="!repo"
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
              {{ groups.total }}
            </UiText>
          </UiMenuItem>
          <Divider />
          <template
            v-for="group in repoOwners"
            :key="group.id"
          >
            <!-- An owner: its chevron folds its repositories; its row takes all of it (all of Harvester's). -->
            <Row gap="0">
              <UiIconButton
                :icon="isOpen(group) ? 'icon-chevron-down' : 'icon-chevron-right'"
                size="sm"
                :aria-label="`${ isOpen(group) ? 'Fold' : 'Open' } ${ group.owner }'s repositories`"
                :aria-expanded="isOpen(group) ? 'true' : 'false'"
                :data-testid="`next-up-repo-fold-${ group.owner }`"
                @click="toggleOpen(group)"
              />
              <UiMenuItem
                :selected="repo === group.id"
                :data-testid="`next-up-repo-owner-${ group.owner }`"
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
                <!-- An owner with nothing in this tab stays, dimmed: the list is what Show in Next up has ticked. -->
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
            <template v-if="isOpen(group)">
              <UiMenuItem
                v-for="r in group.repos"
                :key="r.id"
                :selected="repo === r.id"
                :data-testid="`next-up-repo-${ r.id }`"
                @click="chooseRepo(r.id)"
              >
                <!-- Stepped in under its owner's name: the chevron's width, then the checkmark's column. -->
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
            v-if="repoSearch && !repoOwners.length"
            size="xs"
            tone="muted"
          >
            No repository with cards matches "{{ repoSearch }}".
          </UiText>
          <Divider />
          <!-- As the View menu's "Columns configuration": its value on the right, and a panel of its own. -->
          <UiMenuItem
            data-testid="next-up-show-open"
            @click="goTo('show')"
          >
            <Box
              min-width="16px"
              :shrink="false"
            />
            <UiText size="xs">
              Manage repositories
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ tally.shown }} of {{ tally.total }} shown
            </UiText>
            <UiIcon
              name="icon-chevron-right"
              size="sm"
              tone="muted"
            />
          </UiMenuItem>
        </Stack>

        <!-- ── The Show in Next up panel ── -->
        <Stack
          v-else
          gap="1"
        >
          <UiMenuItem
            data-testid="next-up-show-back"
            @click="goTo('repo')"
          >
            <UiIcon
              name="icon-chevron-left"
              size="sm"
              tone="muted"
            />
            <UiText
              size="xs"
              weight="semibold"
            >
              Manage repositories
            </UiText>
            <Spacer />
            <UiText
              size="xs"
              tone="muted"
              tabular
            >
              {{ tally.shown }} of {{ tally.total }}
            </UiText>
          </UiMenuItem>
          <UiText
            size="xs"
            tone="muted"
          >
            Untick an owner or a repository to leave it out of the Workbench, in every tab, its cards and its counts.
          </UiText>
          <UiInput
            v-if="searchable"
            ref="search"
            v-model="repoSearch"
            type="search"
            placeholder="Find a repository"
            aria-label="Find a repository"
            clearable
          />
          <Divider />
          <template
            v-for="group in showGroups.owners"
            :key="group.id"
          >
            <Row gap="0">
              <UiIconButton
                :icon="isOpen(group) ? 'icon-chevron-down' : 'icon-chevron-right'"
                size="sm"
                :aria-label="`${ isOpen(group) ? 'Fold' : 'Open' } ${ group.owner }'s repositories`"
                :aria-expanded="isOpen(group) ? 'true' : 'false'"
                :data-testid="`next-up-show-fold-${ group.owner }`"
                @click="toggleOpen(group)"
              />
              <UiMenuItem
                role="menuitemcheckbox"
                :aria-checked="group.hidden ? 'false' : 'true'"
                :data-testid="`next-up-show-owner-${ group.owner }`"
                @click="toggleShown(group.id, group.hidden)"
              >
                <Box
                  min-width="16px"
                  :shrink="false"
                >
                  <UiIcon
                    v-if="!group.hidden"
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
            <template v-if="isOpen(group)">
              <UiMenuItem
                v-for="r in group.repos"
                :key="r.id"
                role="menuitemcheckbox"
                :aria-checked="r.hidden || group.hidden ? 'false' : 'true'"
                :disabled="group.hidden"
                :data-testid="`next-up-show-${ r.id }`"
                @click="toggleShown(r.id, r.hidden)"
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
                    v-if="!r.hidden && !group.hidden"
                    name="icon-checkmark"
                    size="sm"
                    tone="accent"
                  />
                </Box>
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
            </template>
          </template>
          <Divider />
          <!-- The reset, as the View menu's: every repository back in. -->
          <UiMenuItem
            :disabled="!hidden.length"
            data-testid="next-up-show-all"
            @click="$emit('update:hidden', [])"
          >
            <Box
              min-width="16px"
              :shrink="false"
            />
            <UiText size="xs">
              Reset · show every repository
            </UiText>
          </UiMenuItem>
        </Stack>
      </Box>
    </UiPopover>
  </Stack>
</template>
