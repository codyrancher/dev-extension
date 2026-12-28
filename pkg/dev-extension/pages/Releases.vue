<script>
/**
 * Releases: where the Rancher release stands, one release at a time, read from what the release console reads (the
 * planning page, GitHub, the registries) through GET /releases. The timeline at the top, the selected release's
 * steps and their proof under it, and the next 30 days beside it (above the list on a phone, where the calendar's
 * agenda already is that list, so it is not drawn twice). It only looks: no
 * button here changes anything anywhere. The rules are releases-model.mjs's and the words releases-view.mjs's.
 */
import {
  Box, Page, Row, Spacer, SplitLayout, Stack, UiBadge, UiBanner, UiButton, UiEmptyState, UiGantt, UiGanttKey,
  UiIconButton, UiLoading, UiMenuItem, UiMonthGrid, UiPopover, UiSpinner, UiSplitButton, UiTabBar, UiText,
} from '../ui';
import ReleasePanel from '../components/releases/ReleasePanel.vue';
import ReleasesList from '../components/releases/ReleasesList.vue';
import ReleasesNext from '../components/releases/ReleasesNext.vue';
import { devApi } from '../http';
import { ask } from '../connect';
import { releasesActiveOf, releasesCheckAll, releasesFacts } from '../releases-model.mjs';
import {
  RELEASES_KEY_TEXT, RELEASES_PROJECT, RELEASES_RANGES, releasesChips, releasesInMonth, releasesLede, releasesListRows,
  releasesBadge, releasesMonth, releasesNext30, releasesPanel, releasesPreview, releasesProblems, releasesTimeline, releasesWindow,
} from '../releases-view.mjs';

/** The person's own day, as `YYYY-MM-DD`. */
function releasesToday() {
  const now = new Date();

  return `${ now.getFullYear() }-${ String(now.getMonth() + 1).padStart(2, '0') }-${ String(now.getDate()).padStart(2, '0') }`;
}

export default {
  name: 'Releases',

  components: {
    Box, Page, Row, Spacer, SplitLayout, Stack, UiBadge, UiBanner, UiButton, UiEmptyState, UiGantt, UiGanttKey, UiIconButton,
    UiLoading, UiMenuItem, UiMonthGrid, UiPopover, UiSpinner, UiSplitButton, UiTabBar, UiText, ReleasePanel, ReleasesList, ReleasesNext,
  },

  data() {
    const today = releasesToday();

    return {
      today,
      answer:   null,
      failed:   '',
      unset:    '',
      loading:  false,
      view:     'timeline',
      months:   6,
      month:    today.slice(0, 7),
      selected: '',
      menu:     '',
      // The timeline's track as drawn, which decides which labels fit beside which (0 until it is measured).
      trackPx:  0,
      views:    [{ id: 'timeline', label: 'Timeline' }, { id: 'calendar', label: 'Calendar' }, { id: 'list', label: 'List' }],
      ranges:   RELEASES_RANGES,
      project:  RELEASES_PROJECT,
      keyText:  RELEASES_KEY_TEXT,
      keyItems: [
        { kind: 'passed', label: 'Milestone passed' },
        { kind: 'upcoming', label: 'Upcoming' },
        { kind: 'late', label: 'Late' },
        { kind: 'unknown', label: 'Unknown' },
        { kind: 'passed', shape: 'dot', label: 'GA' },
        { icon: 'icon-warning', label: 'At risk or behind' },
      ],
    };
  },

  computed: {
    checked() {
      return this.answer ? releasesCheckAll(this.answer, this.today) : [];
    },
    facts() {
      return this.answer ? releasesFacts(this.answer) : null;
    },
    active() {
      return releasesActiveOf(this.checked, this.today);
    },
    current() {
      return this.checked.find((c) => c.release.version === this.selected) || this.active || this.checked.at(-1) || null;
    },
    /** The months the timeline draws: from the first of last month, so today is near the left in every range. */
    frame() {
      return releasesWindow(this.today, this.months);
    },
    timeline() {
      return releasesTimeline(this.checked, this.frame, this.today, this.current?.release.version || '', this.trackPx);
    },
    inMonth() {
      return releasesInMonth(this.checked, this.month);
    },
    /** The releases the open view shows, which the header counts and the chips add up to. */
    viewed() {
      const shown = this.view === 'timeline' ? this.timeline.shown : this.view === 'calendar' ? this.inMonth : null;

      return shown ? this.checked.filter((c) => shown.includes(c.release.version)) : this.checked;
    },
    lede() {
      return this.answer ? releasesLede(this.view, {
        shown: this.timeline.shown.length, window: this.frame, all: this.checked.length, month: this.calendar.label, inMonth: this.inMonth.length,
      }) : '';
    },
    chips() {
      return releasesChips(this.viewed);
    },
    next30() {
      return releasesNext30(this.checked, this.today);
    },
    listRows() {
      return releasesListRows(this.checked, this.today, this.active?.release.version || '');
    },
    /** The timeline's list on a phone: the releases its window draws, as the header counts them. */
    windowRows() {
      return this.listRows.filter((r) => this.timeline.shown.includes(r.version));
    },
    calendar() {
      return releasesMonth(this.month, this.checked, this.today);
    },
    panel() {
      return this.current && this.facts ? releasesPanel(this.current, this.facts, this.today) : null;
    },
    /** What could not be read, said once above the page; a missing Confluence or GitHub token offers to connect it. */
    problems() {
      return releasesProblems(this.answer, this.checked);
    },
    rangeLabel() {
      return `${ this.months } months`;
    },
  },

  mounted() {
    this.load(false);
  },

  methods: {
    releasesBadge,

    async load(refresh) {
      this.loading = true;
      this.failed = '';
      try {
        // `?releases-preview=` (releases-view.mjs) adds a missing token's error to what was read, for captures.
        this.answer = releasesPreview(await devApi(`/releases${ refresh ? '?refresh=1' : '' }`, { timeoutMs: 120_000 }), typeof window === 'undefined' ? '' : window.location.search);
        this.unset = '';
        this.today = releasesToday();
      } catch (e) {
        const status = Number(e?.status) || 0;
        const message = e?.message || String(e);

        if (status === 404) {
          // An older dev-api has no route at all: say so rather than "No such path."
          this.unset = /no such path/i.test(message) ? 'This Workbench\'s dev-api does not serve the Releases page yet. It comes with the next release.' : 'An administrator adds its sources to the ConfigMap dev-system/dev-settings, as releasePlanning.';
        } else {
          this.failed = message;
        }
      } finally {
        this.loading = false;
      }
    },

    /**
     * Shows a release in the panel. A choice made in a list (the List view, the calendar, the timeline's list on a
     * phone) is far from the panel, so the panel is brought into view; one made on a bar only when the panel is out
     * of view.
     */
    select(version, from = 'bar') {
      this.selected = version;
      this.$nextTick(() => {
        const el = this.$refs.panelCard?.$el;

        if (!el?.getBoundingClientRect || (from === 'bar' && el.getBoundingClientRect().top < window.innerHeight - 120)) {
          return;
        }
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
      });
    },

    anchor(ref) {
      const el = this.$refs[ref];

      return el?.$el || el || null;
    },

    toggle(menu) {
      this.menu = this.menu === menu ? '' : menu;
    },

    setRange(months) {
      this.months = months;
      this.menu = '';
    },

    /** A banner's missing token: its connection's sheet (releases-view.mjs RELEASES_CONNECT). */
    connect(problem) {
      ask(problem.service, { why: problem.why });
    },
  },
};
</script>

<template>
  <Page
    eyebrow="Planning"
    title="Release timeline"
    :lede="lede"
    data-testid="releases-page"
  >
    <template #actions>
      <template v-if="answer">
        <UiTabBar
          v-model="view"
          variant="segmented"
          :tabs="views"
          aria-label="View"
        />
        <UiButton
          ref="projectButton"
          variant="secondary"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="menu === 'project' ? 'true' : 'false'"
          aria-haspopup="true"
          data-testid="releases-project"
          @click="toggle('project')"
        >
          {{ project }}
        </UiButton>
        <UiButton
          ref="rangeButton"
          variant="secondary"
          size="medium"
          right-icon="chevron-down"
          :aria-expanded="menu === 'range' ? 'true' : 'false'"
          aria-haspopup="true"
          :disabled="view !== 'timeline'"
          data-testid="releases-range"
          @click="toggle('range')"
        >
          {{ rangeLabel }}
        </UiButton>
      </template>
      <UiIconButton
        icon="icon-refresh"
        aria-label="Read every source again"
        :disabled="loading"
        data-testid="releases-refresh"
        @click="load(true)"
      />
    </template>

    <UiPopover
      :open="menu === 'project'"
      :anchor="anchor('projectButton')"
      width="240px"
      aria-label="Project"
      @close="menu = ''"
    >
      <UiMenuItem
        selected
        @click="menu = ''"
      >
        {{ project }}
      </UiMenuItem>
    </UiPopover>
    <UiPopover
      :open="menu === 'range'"
      :anchor="anchor('rangeButton')"
      width="160px"
      aria-label="Months shown"
      @close="menu = ''"
    >
      <UiMenuItem
        v-for="count in ranges"
        :key="count"
        :selected="count === months"
        :data-testid="`releases-range-${ count }`"
        @click="setRange(count)"
      >
        {{ count }} months
      </UiMenuItem>
    </UiPopover>

    <UiLoading
      v-if="!answer && !unset && !failed"
      label="Reading the planning page, GitHub and the registries"
    />
    <UiEmptyState
      v-else-if="unset"
      icon="icon-history"
      title="No release plan yet"
      :description="unset"
    />
    <UiBanner
      v-else-if="failed && !answer"
      color="error"
      :label="`The release sources could not be read: ${ failed }`"
    />

    <Stack
      v-if="answer"
      gap="5"
    >
      <UiBanner
        v-for="problem in problems"
        :key="problem.key"
        color="warning"
      >
        <Row
          gap="4"
          align="center"
          wrap
          fill
        >
          <UiText>{{ problem.text }}</UiText>
          <Spacer v-if="problem.connect" />
          <UiSplitButton
            v-if="problem.connect"
            variant="secondary"
            small
            :options="[{ id: problem.service, label: problem.face }]"
            :value="problem.service"
            :label="problem.face"
            :testid="`releases-connect-${ problem.service }`"
            @pick="connect(problem)"
          >
            {{ problem.face }}
          </UiSplitButton>
        </Row>
      </UiBanner>

      <Row
        gap="4"
        align="center"
        wrap
      >
        <Row
          gap="2"
          align="center"
          wrap
          data-testid="releases-chips"
        >
          <UiBadge
            v-for="chip in chips"
            :key="chip.status"
            size="md"
            v-bind="releasesBadge(chip.tone)"
          >
            {{ chip.label }}
          </UiBadge>
          <UiSpinner
            v-if="loading"
            size="sm"
            label="Reading again"
          />
        </Row>
        <Spacer />
        <UiGanttKey
          v-if="view !== 'list'"
          :items="keyItems"
          :note="keyText"
          :wide-only="view === 'timeline'"
          aria-label="What the marks mean"
        />
      </Row>

      <Box
        v-if="view !== 'calendar'"
        only="narrow"
        data-testid="releases-next-narrow"
      >
        <ReleasesNext :rows="next30" />
      </Box>

      <UiGantt
        v-if="view === 'timeline'"
        :columns="timeline.columns"
        :rows="timeline.rows"
        :today="timeline.today"
        head-label="Release line"
        aria-label="Release timeline"
        data-testid="releases-timeline"
        @select="select"
        @track-width="trackPx = $event"
      >
        <template #narrow>
          <ReleasesList
            :rows="windowRows"
            :selected="current ? current.release.version : ''"
            @select="select($event, 'list')"
          />
        </template>
      </UiGantt>
      <Stack
        v-else-if="view === 'calendar'"
        gap="3"
        data-testid="releases-calendar"
      >
        <Row
          gap="2"
          align="center"
        >
          <UiIconButton
            icon="icon-chevron-left"
            :aria-label="`Show ${ calendar.prevName }`"
            @click="month = calendar.prev"
          />
          <UiIconButton
            icon="icon-chevron-right"
            :aria-label="`Show ${ calendar.nextName }`"
            @click="month = calendar.next"
          />
          <UiButton
            variant="secondary"
            size="small"
            @click="month = today.slice(0, 7)"
          >
            This month
          </UiButton>
        </Row>
        <UiMonthGrid
          :caption="calendar.label"
          :weekdays="calendar.weekdays"
          :weeks="calendar.weeks"
          empty="Nothing is dated this month."
          @select="select($event, 'list')"
        />
      </Stack>
      <ReleasesList
        v-else
        :rows="listRows"
        :selected="current ? current.release.version : ''"
        @select="select($event, 'list')"
      />

      <SplitLayout
        side-at="end"
        side-width="340px"
        :fill="false"
      >
        <ReleasePanel
          v-if="panel"
          ref="panelCard"
          :panel="panel"
        />
        <template #side>
          <Box
            only="wide"
            data-testid="releases-next"
          >
            <ReleasesNext :rows="next30" />
          </Box>
        </template>
      </SplitLayout>
    </Stack>
  </Page>
</template>
