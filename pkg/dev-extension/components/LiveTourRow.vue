<script>
// Current Live changes (live-tour.mjs): in the Workbench menu of a Live tab only, under What's new, for an admin as the
// Live section is. While this Live build differs from the installed version: Make a tour of the current Live changes asks
// the Live workspace's agent for one (the my-guided-tour skill), in a conversation of its own; this browser then says it
// is being made; once it is saved (GET /tours, pushed on dev-api's hub) Current Live changes plays it. A normal tab shows
// none of it: What's new is the tour there (whats-new.mjs). Its own component, not LiveMenu.vue's: that section is the
// slot's, and its tests hold it to just that.
import { isAdminUser } from '@shell/store/type-map';
import { watch as watchApi } from '../events';
import { OUR_VERSION } from '../api';
import { liveTabOf } from '../live-menu.mjs';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import { liveReleaseSha } from '../live-differs.mjs';
import {
  liveTourRow, liveTourPrompt, liveTourTitle, liveTourWorkspace, liveTourWorthAsking
} from '../live-tour.mjs';
import { requestWorkspace } from '../workspace-service';
import { releaseNotice } from '../release-notice';
import { playTourById } from '../tour-play';
import {
  Box, Row, Stack, UiButton, UiIcon, UiMenuItem, UiSpinner, UiText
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
    Box, Row, Stack, UiButton, UiIcon, UiMenuItem, UiSpinner, UiText,
  },

  props: {
    /** live-differs.mjs's `{ differs, why, fp }`, from DevShell. */
    liveDiff: { type: Object, default: null },
    /** Render as a compact inline action beside the Live switch instead of a standalone menu row. */
    inline:   { type: Boolean, default: false },
  },

  /** `close`: playing the tour, so the menu goes. `note`: inline status/error note rendered below the Live switch. */
  emits: ['close', 'note'],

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

    inlineNote() {
      if (!this.inline || !this.admin || this.tab.active !== 'live') {
        return null;
      }
      if (this.error) {
        return { tone: 'error', text: this.error, testid: 'dev-menu-live-tour-error' };
      }
      if (this.row.state === 'asked') {
        return { tone: 'muted', text: 'Agent is building a tour of Live changes — ready here when saved.', testid: 'dev-menu-live-tour-note' };
      }

      return null;
    },

    inlineAriaLabel() {
      if (this.asking) {
        return 'Asking the Live workspace to make a tour';
      }
      if (this.row.state === 'play') {
        return this.row.detail ? `Play guided tour of current Live changes (${ this.row.detail })` : 'Play guided tour of current Live changes';
      }

      return 'Make a guided tour of current Live changes';
    },

    inlineTitle() {
      if (this.asking) {
        return 'Sending tour request to the Live workspace…';
      }
      if (this.row.state === 'play') {
        return this.row.detail ? `Play guided tour of unshipped Live changes vs. stable (${ this.row.detail })` : 'Play guided tour of unshipped Live changes vs. stable';
      }

      return 'Ask the Live workspace agent to build a guided tour of unshipped Live changes vs. stable';
    },
  },

  watch: {
    inlineNote: {
      immediate: true,
      handler(note) {
        if (this.inline) {
          this.$emit('note', note);
        }
      },
    },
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

    /** Play it, here: this item is only in a Live tab. */
    play() {
      this.$emit('close');
      playTourById(this.row.id).catch(() => {});
    },
  },
};
</script>

<template>
  <template v-if="admin && tab.active === 'live' && row.state">
    <template v-if="inline">
      <UiButton
        v-if="row.state === 'make' || row.state === 'play'"
        :variant="row.state === 'play' ? 'primary' : 'secondary'"
        size="xs"
        reach
        :busy="asking"
        :disabled="asking"
        :title="inlineTitle"
        :aria-label="inlineAriaLabel"
        :data-testid="`dev-menu-live-tour-${ row.state }`"
        @click="row.state === 'play' ? play() : make()"
      >
        <Row
          gap="1"
          align="center"
        >
          <UiIcon
            v-if="!asking"
            :name="row.state === 'play' ? 'icon-play' : 'icon-compass'"
            size="xs"
          />
          {{ asking ? 'Asking…' : (row.state === 'play' ? 'Play tour' : 'Make tour') }}
        </Row>
      </UiButton>
      <Row
        v-else
        v-clean-tooltip="row.detail || 'The Live workspace agent is building this tour. It will switch to Play here once saved.'"
        gap="1"
        align="center"
        role="status"
        data-testid="dev-menu-live-tour-asked"
      >
        <UiSpinner size="sm" />
        <UiText
          size="xs"
          tone="muted"
        >
          Making tour…
        </UiText>
      </Row>
    </template>
    <template v-else>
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
</template>
