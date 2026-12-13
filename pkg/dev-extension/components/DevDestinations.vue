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
import { resolveNavBar } from '../hooks/nav-surface.mjs';
import { hooksState } from '../hooks/loader';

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

  computed: {
    /** The entries this person on this screen gets, resolved through the data-driven nav surface. */
    shown() {
      // Touch versionBump so live nav hook updates recompute the bar immediately.
      void hooksState.versionBump;

      return resolveNavBar({
        narrow:     this.narrow,
        record:     !!meNow.record?.owner,
        workspaces: this.workspaces,
        settings:   settingsSource.settings,
        routes:     {
          'my-work':   MY_WORK_ROUTE,
          workspaces:  WORKSPACES_ROUTE,
          tools:       TOOLS_ROUTE,
          automations: AGENTS_ROUTE,
          notes:       STRATA_ROUTE,
          releases:    RELEASES_ROUTE,
          settings:    SETTINGS_ROUTE,
        },
      });
    },
  },

  created() {
    readMe().catch(() => undefined);
  },

  methods: {
    to(entry) {
      if (typeof entry === 'string') {
        return { name: entry, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
      }
      if (entry?.route) {
        return { name: entry.route, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
      }
      const raw = String(entry?.to || '').replace(/^\/+/, '');

      return `/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ raw }`;
    },

    /** This entry's page, or one under it: Strata's note and label pages light Notes, a workspace lights Workspaces. */
    isActive(entry) {
      const route = typeof entry === 'string' ? entry : entry?.route;

      if (route) {
        const name = String(this.$route.name || '');

        return name === route || name.startsWith(`${ route }-`);
      }
      const raw = String(entry?.to || '').replace(/^\/+/, '');
      const full = `/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ raw }`;
      const path = String(this.$route.path || '');

      return Boolean(raw) && (path === full || path.startsWith(`${ full }/`));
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
      :key="`list-${ global.id }`"
    >
      <UiNavItem
        v-if="global.action"
        as="button"
        :data-testid="global.testid || `dev-nav-${ global.action }`"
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
        :to="to(global)"
        :current="isActive(global)"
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
      :key="global.id"
    >
      <UiNavItem
        v-if="global.action"
        as="button"
        bar
        :data-testid="global.testid || `dev-nav-${ global.action }`"
        @click="$emit(global.action)"
      >
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
      <UiNavItem
        v-else
        bar
        :to="to(global)"
        :current="isActive(global)"
        :aria-current="isActive(global) ? 'page' : undefined"
        :data-testid="global.testid || `dev-nav-${ global.label.toLowerCase().replace(/\s+/g, '-') }`"
      >
        <template #name>
          {{ global.label }}
        </template>
      </UiNavItem>
    </template>
  </Row>
</template>
