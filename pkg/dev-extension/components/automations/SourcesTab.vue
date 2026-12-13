<script>
/**
 * Where events come from, and how each source is doing.
 *
 * All of it is dev-api's: GitHub is read there every three minutes (it has no push channel short of
 * a webhook on every repository), the stage store and the resources automations name are watched
 * there, and the statuses are what it last said - so this page reads the same answer the Events tab
 * does and draws the half about the sources. Muting is here too: it is a setting on where events
 * come from, not a filter on a list.
 */
import {
  Row,
  Section,
  Stack,
  UiBadge,
  UiBanner,
  UiButton,
  UiCombobox,
  UiDot,
  UiFacts,
  UiIconButton,
  UiLink,
  UiText,
} from '../../ui';
import { watch } from '../../events';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../../config/constants';
import {
  EVENTS_PATH, pollNow, setMutes, near, stamp
} from '../../automations';
import { subscribeNow } from '../../now';

export default {
  name: 'SourcesTab',

  components: {
    Row,
    Section,
    Stack,
    UiBadge,
    UiBanner,
    UiButton,
    UiCombobox,
    UiDot,
    UiFacts,
    UiIconButton,
    UiLink,
    UiText,
  },

  data() {
    return {
      data:      null,
      now:       Date.now(),
      reading:   false,
      error:     '',
      muteDraft: '',
      unwatch:   null,
      clock:     null,
    };
  },

  computed: {
    github() {
      return this.data?.sources?.github || {};
    },

    stages() {
      return this.data?.sources?.workspace || {};
    },

    kubernetes() {
      return this.data?.sources?.kubernetes || { watches: [], unresolved: [] };
    },

    mutes() {
      return this.data?.mutes || [];
    },

    githubTokenTo() {
      return {
        name:   SETTINGS_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        hash:   '#GH_TOKEN',
      };
    },

    githubStatus() {
      if (this.github.ok === false) {
        return this.github.error || 'Error';
      }
      if (this.github.login) {
        return `Connected (@${ this.github.login })`;
      }

      return this.github.at ? 'Connected' : 'Waiting for first sync';
    },

    stagesStatus() {
      if (this.stages.live) {
        return 'Live';
      }
      if (this.stages.error) {
        return `Degraded (${ this.stages.error })`;
      }

      return 'Polling';
    },

    k8sStatus() {
      const unresolved = (this.kubernetes.unresolved || []).length;
      const watches = this.kubernetes.watches || [];

      if (unresolved) {
        return `${ unresolved } unresolved`;
      }
      if (!watches.length) {
        return 'Idle (no resource triggers)';
      }

      return watches.every((w) => w.live)
        ? `Live (${ watches.length } watched)`
        : `Connecting (${ watches.length } watched)`;
    },

    /** Workspaces the log has seen, for the mute picker, the noisiest first. */
    knownWorkspaces() {
      const counts = new Map();

      for (const e of this.data?.events || []) {
        if (e.workspace && !this.mutes.includes(e.workspace)) {
          counts.set(e.workspace, (counts.get(e.workspace) || 0) + 1);
        }
      }

      return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
    },

    githubFacts() {
      return [
        { k: 'Status', v: this.githubStatus, tone: this.github.ok === false ? 'bad' : '' },
        { k: 'Last update', v: this.github.at ? `${ stamp(this.github.at) } (${ near(this.github.at, this.now) })` : 'Not yet' },
        { k: 'Next update', v: this.github.next ? near(this.github.next, this.now) : '—' },
      ];
    },

    stagesFacts() {
      return [
        { k: 'Status', v: this.stagesStatus, tone: !this.stages.live && this.stages.error ? 'bad' : '' },
        { k: 'Last update', v: this.stages.at ? near(this.stages.at, this.now) : (this.stages.since ? stamp(this.stages.since) : '—') },
        { k: 'Next update', v: this.stages.live ? 'Real-time' : 'Every minute' },
      ];
    },

    k8sFacts() {
      return [
        { k: 'Status', v: this.k8sStatus, tone: (this.kubernetes.unresolved || []).length ? 'bad' : '' },
        { k: 'Last update', v: this.kubernetes.watches.length ? 'Live watch' : '—' },
        { k: 'Next update', v: this.kubernetes.watches.length ? 'Real-time' : '—' },
      ];
    },

    workspaceOptions() {
      return this.knownWorkspaces.map((w) => ({
        value:  w.name,
        label:  w.name,
        detail: `${ w.n } event${ w.n === 1 ? '' : 's' }`,
      }));
    },
  },

  mounted() {
    this.unwatch = watch(EVENTS_PATH, (value) => {
      this.data = value;
      this.setNow(Date.now());
    }, { every: 5000 });
    this.stopClock = subscribeNow(15_000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.unwatch?.();
    this.stopClock?.();
  },

  methods: {
    near,
    stamp,

    setNow(t) {
      this.now = t;
    },

    async readNow() {
      this.reading = true;
      this.error = '';
      try {
        await pollNow();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.reading = false;
      }
    },

    async changeMutes(next) {
      this.error = '';
      try {
        const saved = await setMutes(next);

        if (this.data) {
          this.data = { ...this.data, mutes: saved };
        }
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    mute(name) {
      if (name && !this.mutes.includes(name)) {
        this.changeMutes([...this.mutes, name]);
      }
      this.muteDraft = '';
    },

    unmute(name) {
      this.changeMutes(this.mutes.filter((m) => m !== name));
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="automation-sources"
  >
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <Section
      boxed
      data-testid="source-github"
    >
      <template #title>
        <Row
          gap="2"
          align="center"
        >
          <UiDot :tone="github.ok === false ? 'error' : 'done'" />
          <UiText weight="semibold">
            GitHub
          </UiText>
        </Row>
      </template>
      <template #actions>
        <UiLink
          :to="githubTokenTo"
          data-testid="source-github-settings"
        >
          Configure token
        </UiLink>
        <UiButton
          variant="tertiary"
          size="small"
          :left-icon="reading ? 'spinner' : 'refresh'"
          :disabled="reading"
          data-testid="automation-poll"
          @click="readNow"
        >
          {{ reading ? 'Updating' : 'Update now' }}
        </UiButton>
      </template>
      <UiFacts
        layout="tiles"
        :rows="githubFacts"
      />
    </Section>

    <Section
      boxed
      data-testid="source-stages"
    >
      <template #title>
        <Row
          gap="2"
          align="center"
        >
          <UiDot
            :tone="!stages.live && stages.error ? 'error' : 'done'"
            :pulse="!!stages.live"
          />
          <UiText weight="semibold">
            Workspace stages
          </UiText>
        </Row>
      </template>
      <UiFacts
        layout="tiles"
        :rows="stagesFacts"
      />
    </Section>

    <Section
      boxed
      data-testid="source-kubernetes"
    >
      <template #title>
        <Row
          gap="2"
          align="center"
        >
          <UiDot
            :tone="(kubernetes.unresolved || []).length ? 'error' : 'done'"
            :pulse="!!(kubernetes.watches.length && kubernetes.watches.every((w) => w.live))"
          />
          <UiText weight="semibold">
            Kubernetes
          </UiText>
        </Row>
      </template>
      <UiFacts
        layout="tiles"
        :rows="k8sFacts"
      />
    </Section>

    <Section
      boxed
      title="Muted workspaces"
      data-testid="source-mutes"
    >
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        Muted workspaces still record events, but stay hidden on Events and do not trigger automations.
      </UiText>
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiText
          v-if="!mutes.length"
          size="sm"
          tone="muted"
        >
          None muted.
        </UiText>
        <Row
          v-for="m in mutes"
          :key="m"
          gap="1"
          align="center"
        >
          <UiBadge tone="muted">
            <UiText
              mono
              size="xs"
            >
              {{ m }}
            </UiText>
          </UiBadge>
          <UiIconButton
            icon="icon-close"
            size="sm"
            tone="muted"
            :aria-label="`Unmute ${ m }`"
            @click="unmute(m)"
          />
        </Row>
        <UiCombobox
          v-if="knownWorkspaces.length"
          v-model="muteDraft"
          :options="workspaceOptions"
          placeholder="Mute a workspace…"
          aria-label="Mute a workspace"
          input-test-id="automation-mute-pick"
          @select="mute($event)"
        />
      </Row>
    </Section>
  </Stack>
</template>
