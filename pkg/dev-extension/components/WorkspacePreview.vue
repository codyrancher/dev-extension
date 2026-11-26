<script>
// A static preview, from its own page: the link, what it was built at, and the two things to
// do with it - rebuild at the ref's current head, or take it down. See previews.ts.
import { everyWhileShown } from '../read-pacing.mjs';
import AsyncButton from '@shell/components/AsyncButton';
import {
  Box, Row, Stack, UiBadge, UiBanner, UiCode, UiFacts, UiLink, UiText,
} from '../ui';
import { previewState, rebuildPreview, deleteWorkspace } from '../previews';
import { DEV_PRODUCT, BLANK_CLUSTER, WORKSPACES_ROUTE } from '../config/constants';

const REFRESH_MS = 8000;

export default {
  name: 'WorkspacePreview',

  components: {
    AsyncButton, Box, Row, Stack, UiBadge, UiBanner, UiCode, UiFacts, UiLink, UiText,
  },

  props: {
    workspace: { type: Object, required: true },
  },

  async fetch() {
    await this.refresh();
  },

  data() {
    return {
      state: null, error: '', timer: null,
    };
  },

  mounted() {
    // Only while the tab is seen (everyWhileShown).
    this.timer = everyWhileShown(() => this.refresh(), REFRESH_MS);
  },

  beforeUnmount() {
    this.timer?.();
  },

  computed: {
    /** Which build this is, from the name the Share tab gave it. */
    kind() {
      return this.workspace.name.startsWith('storybook-') ? 'storybook' : 'dashboard';
    },

    /** The workspace it was built for. */
    origin() {
      return this.workspace.name.replace(/^(preview|storybook)-/, '');
    },

    factRows() {
      if (!this.state) {
        return [];
      }
      const rows = [{
        k: 'Built at', slot: 'builtAt', v: this.state.ref || ''
      }];

      if (this.kind === 'dashboard') {
        rows.push({ k: 'Talks to', v: this.state.rancherUrl || '' });
      }

      return rows;
    },

    stateTone() {
      if (this.state?.state === 'serving') {
        return 'done';
      }
      if (this.state?.state === 'failed') {
        return 'error';
      }

      return 'attention';
    },
  },

  methods: {
    async refresh() {
      try {
        this.state = await previewState(this.$store, this.origin, this.workspace.cluster, this.kind);
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    async rebuild(done) {
      try {
        await rebuildPreview(this.origin, this.workspace.cluster, this.kind);
        await this.refresh();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    async remove(done) {
      try {
        await deleteWorkspace(this.$store, this.workspace.name);
        done(true);
        this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, query: { all: null } });
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },
  },
};
</script>

<template>
  <Box pad="5">
    <Stack gap="4">
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <template v-if="state">
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiBadge :tone="stateTone">
            {{ state.state }}
          </UiBadge>
          <UiText tone="muted">
            {{ state.detail }}
          </UiText>
        </Row>
        <UiLink
          v-if="state.url && state.state === 'serving'"
          :href="state.url"
          external
        >
          <UiText
            size="lg"
            weight="semibold"
            tone="accent"
          >
            {{ state.url }}
          </UiText>
        </UiLink>
        <Row
          v-if="state.direct && state.state === 'serving'"
          gap="1"
          align="center"
          wrap
        >
          <UiText
            size="sm"
            tone="muted"
          >
            Direct, no login:
          </UiText>
          <UiLink
            :href="state.direct"
            external
          >
            <UiText
              size="sm"
              tone="accent"
            >
              {{ state.direct }}
            </UiText>
          </UiLink>
        </Row>
        <UiFacts :rows="factRows">
          <template #value:builtAt="{ row }">
            <UiCode>{{ row.v }}</UiCode>
          </template>
        </UiFacts>
        <UiText
          as="p"
          tone="muted"
        >
          {{ kind === 'storybook' ? 'Share either link. The first asks for a login on this Rancher; the direct one asks for nothing.' : 'Share the link. It is on this Rancher, so a reviewer signs in the way they always do - GitHub included - and nothing else is theirs to set up.' }}
        </UiText>
        <Row
          gap="3"
          wrap
        >
          <AsyncButton
            mode="apply"
            action-label="Rebuild at current head"
            waiting-label="Restarting"
            success-label="Rebuilding"
            size="sm"
            @click="rebuild"
          />
          <AsyncButton
            mode="delete"
            action-label="Remove preview"
            waiting-label="Removing"
            success-label="Removed"
            size="sm"
            @click="remove"
          />
        </Row>
      </template>
    </Stack>
  </Box>
</template>
