<script>
// Automations: what happened, and what runs when it does.
//
// The frame every page here has (Page) and the tabs My Work and a workspace have (Rancher's
// Tabbed, which keeps the tab in the address - `#automations`, `#events`, `#sources`). Events is the log dev-api
// keeps - workspace stages moving, and what happens on the GitHub issues and pull requests you are
// part of - with what each did to every automation that listens to it. Automations is the
// definitions (agent-defs.ts): an agent, a script or a review, what sets it off, and its runs.
import { Page, UiButton, UiTabs, UiTab } from '../ui';
import EventsTab from '../components/automations/EventsTab.vue';
import AutomationsTab from '../components/automations/AutomationsTab.vue';
import SourcesTab from '../components/automations/SourcesTab.vue';
import {
  DEV_PRODUCT, BLANK_CLUSTER, AGENT_EDIT_ROUTE
} from '../config/constants';

const TABS = ['automations', 'events', 'sources'];

export default {
  name: 'Automations',

  components: {
    UiTabs, UiTab, UiButton, Page, EventsTab, AutomationsTab, SourcesTab
  },

  data() {
    const asked = String(this.$route?.hash || '').replace(/^#/, '');

    return { tab: TABS.includes(asked) ? asked : 'automations' };
  },

  computed: {
    newTo() {
      return { name: AGENT_EDIT_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },
  },

  methods: {
    onTab(tab) {
      const name = tab?.selectedName || tab;

      if (TABS.includes(name)) {
        this.tab = name;
      }
    },
  },
};
</script>

<template>
  <Page
    title="Automations"
    lede="Event-driven and scheduled automations, recent events, and connected sources."
    fill
  >
    <template #actions>
      <UiButton
        variant="primary"
        size="small"
        data-testid="agents-new"
        @click="$router.push(newTo)"
      >
        New automation
      </UiButton>
    </template>

    <UiTabs
      :default-tab="tab"
      responsive-tables
      @changed="onTab"
    >
      <UiTab
        name="automations"
        label="Automations"
        :weight="3"
      >
        <AutomationsTab />
      </UiTab>
      <UiTab
        name="events"
        label="Events"
        :weight="2"
      >
        <EventsTab />
      </UiTab>
      <UiTab
        name="sources"
        label="Sources"
        :weight="1"
      >
        <SourcesTab />
      </UiTab>
    </UiTabs>
  </Page>
</template>
