<script>
// The tour of what this Live build changed (live-tour.mjs), under the Dev menu's Live section and, like it, an admin's:
// Make a tour of what's new asks the Live workspace's agent for one (the my-guided-tour skill), in a conversation of its
// own; this browser then says it is being made; once it is saved (GET /tours, pushed on dev-api's hub) Play the tour of
// what's new plays it, here in a Live tab, or after switching this tab to Live. Its own component beside LiveMenu.vue:
// the section is the slot's, and its tests hold it to just that.
import { isAdminUser } from '@shell/store/type-map';
import { watch as watchApi } from '../events';
import { OUR_VERSION } from '../api';
import { switchToLive } from '../channel';
import { liveTabOf } from '../live-menu.mjs';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import { liveReleaseSha } from '../live-differs.mjs';
import {
  liveTourRow, liveTourPrompt, liveTourTitle, liveTourWorkspace, liveTourWorthAsking
} from '../live-tour.mjs';
import { requestWorkspace } from '../workspace-service';
import { releaseNotice } from '../release-notice';
import { playTourById, playAfterReload } from '../tour-play';
import {
  Box, Stack, UiIcon, UiMenuItem, UiText
} from '../ui';

/** This browser's ask for a tour of a Live build: `{ id, at }`, so the row says it is being made. */
const ASKED_KEY = 'dev.liveTour.asked';

function readAsked() {
  try {
    return JSON.parse(localStorage.getItem(ASKED_KEY) || 'null');
  } catch (e) {
    return null;
  }
}

export default {
  name: 'LiveTourRow',

  components: {
    Box, Stack, UiIcon, UiMenuItem, UiText,
  },

  props: {
    /** live-differs.mjs's `{ differs, why, fp }`, from DevShell. */
    liveDiff: { type: Object, default: null },
  },

  /** `close`: playing the tour, so the menu goes. */
  emits: ['close'],

  data() {
    return {
      record: undefined, tours: [], stops: [], tab: liveTabOf(window), asked: readAsked(), asking: false, error: '',
    };
  },

  computed: {
    /** An admin, as LiveMenu.vue asks it: the shell's flag first, since isAdminUser throws before the store is ready. */
    admin() {
      if (!this.$store.state?.managementReady) {
        return false;
      }
      try {
        return !!isAdminUser(this.$store.getters);
      } catch (e) {
        return false;
      }
    },

    workspace() {
      return liveTourWorkspace(this.record);
    },

    installed() {
      return releaseNotice.installed || OUR_VERSION;
    },

    /** The commit the installed release was built from, as dev-api's release record knows it; '' when it does not. */
    installedSha() {
      return liveReleaseSha(this.record?.release, this.installed);
    },

    row() {
      const differs = liveTourWorthAsking({ differs: !!this.liveDiff?.differs, installedSha: this.installedSha, build: this.record?.build });
      const row = liveTourRow({
        differs, build: this.record?.build, tours: this.tours, asked: this.asked,
      });

      // Nobody to ask while the Live slot has no workspace; a saved tour still plays
      return row.state === 'make' && !this.workspace ? { ...row, state: '' } : row;
    },
  },

  watch: {
    admin: {
      immediate: true,
      handler(admin) {
        if (!admin || this.stops.length) {
          return;
        }
        this.stops = [
          watchApi('/live', (record) => {
            this.record = record || null;
          }, { every: LIVE_FEED_EVERY_MS }),
          watchApi('/tours', (list) => {
            this.tours = Array.isArray(list) ? list : [];
          }, { every: LIVE_FEED_EVERY_MS }),
        ];
      },
    },
  },

  beforeUnmount() {
    this.stops.forEach((stop) => stop());
  },

  methods: {
    /** Ask the Live workspace's agent, once per build (`once`: a second ask says where the first went and does nothing). */
    async make() {
      if (this.asking) {
        return;
      }
      const build = this.record?.build || {};
      const { id } = this.row;

      this.asking = true;
      this.error = '';
      try {
        await requestWorkspace({
          name:    this.workspace,
          create:  false,
          message: {
            prompt: liveTourPrompt({ installed: this.installed, installedSha: this.installedSha, build }), title: liveTourTitle(build.sha), once: id,
          },
        });
        this.asked = { id, at: new Date().toISOString() };
        try {
          localStorage.setItem(ASKED_KEY, JSON.stringify(this.asked));
        } catch (e) {}
      } catch (e) {
        this.error = `The Live workspace could not be asked: ${ e?.message || e }`;
      } finally {
        this.asking = false;
      }
    },

    /** Play it: here in a Live tab; a stable tab switches to Live first, and the tour plays once it has. */
    play() {
      const { id } = this.row;

      this.$emit('close');
      if (this.tab.active === 'live') {
        playTourById(id).catch(() => {});
      } else {
        playAfterReload(id);
        switchToLive();
      }
    },
  },
};
</script>

<template>
  <template v-if="admin && row.state">
    <UiMenuItem
      v-if="row.state === 'make' || row.state === 'play'"
      :data-testid="`dev-menu-live-tour-${ row.state }`"
      :title="row.detail"
      :disabled="asking"
      @click="row.state === 'play' ? play() : make()"
    >
      <template #icon>
        <UiIcon
          :name="row.state === 'play' ? 'icon-play' : 'icon-compass'"
          size="xs"
          tone="muted"
        />
      </template>
      {{ asking ? 'Asking the Live workspace…' : row.label }}
    </UiMenuItem>
    <Box
      v-else
      gutter
      pad="1"
      data-testid="dev-menu-live-tour-asked"
    >
      <Stack gap="1">
        <UiText size="sm">
          {{ row.label }}
        </UiText>
        <UiText
          size="xs"
          tone="muted"
        >
          {{ row.detail }}
        </UiText>
      </Stack>
    </Box>
    <Box
      v-if="error"
      gutter
      pad="1"
    >
      <UiText
        size="xs"
        tone="attention"
        role="alert"
        data-testid="dev-menu-live-tour-error"
      >
        {{ error }}
      </UiText>
    </Box>
  </template>
</template>
