<script>
// Automations: what happened, and what runs when it does.
//
// The frame every page here has (Page) and the tabs they have, which keep the one shown in the address (`#automations`,
// `#events`, `#sources`). Events is the log dev-api keeps - workspace stages moving, and what happens on the GitHub issues and pull
// requests you are part of - with what each did to every automation that listens to it. Automations is the definitions
// (agent-defs.ts): an agent or a script, what sets it off, and its runs. A run is opened here, from either tab or by
// the address (`?run=<id>`, what a workspace's rail links to).
//
// Automations start agents for the team's work, so until there is a team the page's one button sets it (the designer's
// R21): a new automation would have nobody to work for.
//
// Someone without an agent of their own (multi-user P2.13 part 2, design review R2-S9) reads design B3's line once above
// the tabs, so nobody sets up automations without knowing each run will be skipped.
import {
  Box, Page, UiButton, UiModal, UiStatusLine, UiTab, UiTabs,
} from '../ui';
import { meNow, readMe } from '../api';
import { meRecordPanel, meRecordPanelCopy } from '../me-record.mjs';
import { watch } from '../events';
import { STATUS_PATH } from '../automations';
import EventsTab from '../components/automations/EventsTab.vue';
import AutomationsTab from '../components/automations/AutomationsTab.vue';
import RunLog from '../components/automations/RunLog.vue';
import SourcesTab from '../components/automations/SourcesTab.vue';
import {
  DEV_PRODUCT, BLANK_CLUSTER, AGENT_EDIT_ROUTE, SETTINGS_ROUTE
} from '../config/constants';

const TABS = ['automations', 'events', 'sources'];

export default {
  name: 'Automations',

  components: {
    Box, Page, RunLog, UiButton, UiModal, UiStatusLine, UiTab, UiTabs, EventsTab, AutomationsTab, SourcesTab
  },

  data() {
    const asked = String(this.$route?.hash || '').replace(/^#/, '');

    return {
      /** The tab it opens on. */
      tab:   TABS.includes(asked) ? asked : 'automations',
      meNow,
      /** The run whose log is open, '' for none. */
      runId: '',
      /** The team's logins, or null until dev-api has said who is on it. */
      team:  null,
    };
  },

  computed: {
    /** Design B3's line, when the agent here is someone else's; null otherwise, and while GET /me has not answered. */
    notOwn() {
      const whose = meRecordPanel({ me: this.meNow.record, known: this.meNow.known });

      return whose.state === 'other' ? meRecordPanelCopy(whose) : null;
    },

    /** No team set, once dev-api has said so: not while the answer is still on its way. */
    teamUnset() {
      return !!this.team && !this.team.length;
    },

    /** The page's one button and where it goes: a new automation, or the team that has to be there first. */
    first() {
      const params = { product: DEV_PRODUCT, cluster: BLANK_CLUSTER };

      return this.teamUnset ? { label: 'Set your team in Settings', testid: 'automation-team-edit', to: { name: SETTINGS_ROUTE, params, hash: '#team' } } : { label: 'New automation', testid: 'agents-new', to: { name: AGENT_EDIT_ROUTE, params } };
    },
  },

  watch: {
    // The address lets the ask go once the run is open, so asking again opens it again.
    '$route.query.run': {
      immediate: true,
      handler(asked) {
        if (asked) {
          const { run, ...query } = this.$route.query;

          this.runId = String(run);
          this.$router?.replace({ path: this.$route.path, query, hash: this.$route.hash }).catch(() => {});
        }
      },
    },
  },

  mounted() {
    readMe().catch(() => undefined);
    this.unwatch = watch(STATUS_PATH, (value) => {
      this.team = Array.isArray(value?.team) ? value.team : null;
    }, { every: 5000 });
  },

  beforeUnmount() {
    this.unwatch?.();
  },

  methods: {
    /** From a run to the event that started it, in the Events tab. */
    openEvent(id) {
      this.runId = '';
      this.$refs.tabs.choose('events');
      this.$refs.events.show(id);
    },
  },
};
</script>

<template>
  <Page
    title="Automations"
    lede="Work Workbench does for you when something happens, or on a schedule."
    fill
    phone-actions="foot"
  >
    <template #actions>
      <UiButton
        variant="primary"
        size="small"
        :data-testid="first.testid"
        @click="$router.push(first.to)"
      >
        {{ first.label }}
      </UiButton>
    </template>

    <Box
      v-if="notOwn"
      pad="3"
      pad-inline="0"
      data-testid="agents-not-own"
    >
      <UiStatusLine
        state="info"
        strong
      >
        {{ notOwn.line }}
        <template #fix>
          {{ notOwn.fix }}
        </template>
      </UiStatusLine>
    </Box>
    <UiTabs
      ref="tabs"
      :default-tab="tab"
      label="Automations"
      responsive-tables
    >
      <UiTab
        name="automations"
        label="Automations"
        :weight="3"
      >
        <AutomationsTab
          :team-unset="teamUnset"
          @run="runId = $event"
        />
      </UiTab>
      <UiTab
        name="events"
        label="Events"
        :weight="2"
      >
        <EventsTab
          ref="events"
          @run="runId = $event"
        />
      </UiTab>
      <UiTab
        name="sources"
        label="Sources"
        :weight="1"
      >
        <SourcesTab />
      </UiTab>
    </UiTabs>

    <UiModal
      v-if="runId"
      size="wide"
      title="Run"
      @close="runId = ''"
    >
      <RunLog
        :run-id="runId"
        @event="openEvent"
      />
    </UiModal>
  </Page>
</template>
