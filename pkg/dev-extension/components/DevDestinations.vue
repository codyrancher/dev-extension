<script>
// Dev's own pages, as one set of controls: `layout="bar"` a row of icon buttons with their names as tooltips (the
// header on a desktop, and the old sidebar's foot), `layout="list"` labeled rows (the phone's drawer).
//
// They were the sidebar's icon row. The sidebar left the desktop on 2026-11-30, when the workspaces became a page of
// their own, so the row moved up into the header and Workspaces joined it as a destination (`workspaces`); the
// sidebar's own row leaves it out, since the list under it is the workspaces.
import ToolMark from './ToolMark.vue';
import StrataMark from './StrataMark.vue';
import ChatMark from './ChatMark.vue';
import ClaudeLogo from './ClaudeLogo.vue';
import { meNow, readMe } from '../api';
import { settingsSource } from '../settings-source';
import { NarrowMixin } from '../design/narrow';
import {
  Row, Stack, UiIcon, UiNavItem
} from '../ui';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACES_ROUTE, MY_WORK_ROUTE, TOOLS_ROUTE, SETTINGS_ROUTE, AGENTS_ROUTE, STRATA_ROUTE,
  RELEASES_ROUTE
} from '../config/constants';

export default {
  name: 'DevDestinations',

  components: {
    ToolMark, StrataMark, ChatMark, ClaudeLogo, Row, Stack, UiIcon, UiNavItem
  },

  mixins: [NarrowMixin],

  props: {
    /** `bar`: icon buttons in a row; `list`: labeled rows. */
    layout: {
      type:      String,
      default:   'bar',
      validator: (v) => ['bar', 'list'].includes(v),
    },

    /** Whether Workspaces is one of them: everywhere but the sidebar, whose list is the workspaces. */
    workspaces: {
      type:    Boolean,
      default: true,
    },
  },

  /** `conversations`: the phone's way to the terminal drawer's conversations; the shell owns that drawer. */
  emits: ['conversations'],

  data() {
    return {
      /*
       * My Work first, because it is the page somebody opens the product to look at; Settings last, because it is the
       * one you go to to change something rather than to work. `list-flat` for My Work because it is a list, and
       * Rancher's `user` icon already means an account elsewhere in the product.
       */
      globals: [
        {
          label: 'My Work', icon: 'icon-list-flat', route: MY_WORK_ROUTE
        },
        {
          label: 'Workspaces', icon: 'icon-folder', route: WORKSPACES_ROUTE, workspaces: true
        },
        // What can be attached to a piece of work, and what is attached now: a mark of its own, because Rancher's
        // font has no tool in it (ToolMark).
        {
          label: 'Tools', mark: 'ToolMark', route: TOOLS_ROUTE
        },
        {
          label: 'Automations', logo: true, route: AGENTS_ROUTE
        },
        // Notes, and the labels on them and on their lines: Strata, brought in as a page.
        {
          label: 'Notes', mark: 'StrataMark', route: STRATA_ROUTE
        },
        // Where the Rancher release stands, only on a cluster whose settings name its planning page.
        {
          label: 'Releases', icon: 'icon-history', route: RELEASES_ROUTE, setting: 'releasePlanning'
        },
        /*
         * The terminal drawer's conversations, on a phone only: a laptop opens those with the chord, a phone has no
         * chord. The only entry that is not a page, which is why it carries an action. For anyone whose GET /me answers a
         * record, as the drawer is (multi-user phase 3, design review 5.1).
         */
        {
          label: 'Conversations', mark: 'ChatMark', action: 'conversations', phone: true, record: true
        },
        {
          label: 'Settings', icon: 'icon-gear', route: SETTINGS_ROUTE
        },
      ],
    };
  },

  computed: {
    /** The entries this person on this screen gets. */
    shown() {
      const record = !!meNow.record?.owner;
      const settings = settingsSource.settings;

      return this.globals.filter((g) => (!g.phone || this.narrow) && (!g.record || record) && (!g.workspaces || this.workspaces) && (!g.setting || settings[g.setting]));
    },
  },

  created() {
    readMe().catch(() => undefined);
  },

  methods: {
    to(route) {
      return { name: route, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    /** This entry's page, or one under it: Strata's note and label pages light Notes, a workspace lights Workspaces. */
    isActive(route) {
      const name = String(this.$route.name || '');

      return name === route || name.startsWith(`${ route }-`);
    },
  },
};
</script>

<template>
  <Stack
    v-if="layout === 'list'"
    gap="1"
    data-testid="dev-destinations"
  >
    <template
      v-for="global in shown"
      :key="`list-${ global.label }`"
    >
      <UiNavItem
        v-if="global.action"
        as="button"
        :data-testid="`dev-nav-${ global.action }`"
        @click="$emit(global.action)"
      >
        <template #glyph>
          <component
            :is="global.mark"
            v-if="global.mark"
          />
          <UiIcon
            v-else
            :name="global.icon"
            size="md"
          />
        </template>
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
      <UiNavItem
        v-else
        :to="to(global.route)"
        :current="isActive(global.route)"
      >
        <template #glyph>
          <ClaudeLogo v-if="global.logo" />
          <component
            :is="global.mark"
            v-else-if="global.mark"
          />
          <UiIcon
            v-else
            :name="global.icon"
            size="md"
          />
        </template>
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
    </template>
  </Stack>
  <!-- The header's row: the pages by name (the person, 2026-11-30: labels rather than icons), the current one underlined. -->
  <Row
    v-else
    gap="1"
    align="center"
    role="navigation"
    aria-label="Workbench"
    data-testid="dev-destinations"
  >
    <template
      v-for="global in shown"
      :key="global.label"
    >
      <UiNavItem
        v-if="global.action"
        as="button"
        bar
        :data-testid="`dev-nav-${ global.action }`"
        @click="$emit(global.action)"
      >
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
      <UiNavItem
        v-else
        bar
        :to="to(global.route)"
        :current="isActive(global.route)"
        :aria-current="isActive(global.route) ? 'page' : undefined"
        :data-testid="`dev-nav-${ global.label.toLowerCase().replace(/\s+/g, '-') }`"
      >
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
    </template>
  </Row>
</template>
