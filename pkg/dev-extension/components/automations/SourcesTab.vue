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
  UiCombobox,
  UiDot,
  UiFacts,
  UiIconButton,
  UiSkeleton,
  UiSplitButton,
  UiText,
} from '../../ui';
import { watch } from '../../events';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../../config/constants';
import {
  EVENTS_PATH, pollNow, setMutes
} from '../../automations';
import { subscribeNow } from '../../now';
import { agoWords } from '../../time-format.mjs';

export default {
  name: 'SourcesTab',

  components: {
    Row,
    Section,
    Stack,
    UiBadge,
    UiBanner,
    UiCombobox,
    UiDot,
    UiFacts,
    UiIconButton,
    UiSkeleton,
    UiSplitButton,
    UiText,
  },

  data() {
    return {
      data:      null,
      now:       Date.now(),
      reading:   false,
      error:     '',
      muteDraft: '',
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

    /** The likelier first: with no token, or one GitHub refuses, there is nothing to update until there is one. */
    githubActions() {
      const update = { id: 'update', label: 'Update now', icon: 'refresh' };
      const token = { id: 'token', label: 'Configure token', icon: 'gear' };

      return this.github.ok === false && /token|credential/i.test(this.github.error || '') ? [token, update] : [update, token];
    },

    nextPoll() {
      const minutes = Math.round((Date.parse(this.github.next || '') - this.now) / 60_000);

      return Number.isNaN(minutes) ? '—' : minutes < 1 ? 'in a moment' : `in ${ minutes } minute${ minutes === 1 ? '' : 's' }`;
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

    /** Each source as its card draws it, its facts left out until the first answer. */
    sources() {
      const watches = this.kubernetes.watches || [];
      const stagesFailed = !this.stages.live && !!this.stages.error;
      const unresolved = (this.kubernetes.unresolved || []).length > 0;
      const card = (id, title, failed, live, [status, last, next]) => ({
        id,
        title,
        tone:  !this.data ? 'muted' : failed ? 'error' : 'done',
        pulse: live,
        facts: this.data ? [{ k: 'Status', v: status, tone: failed ? 'bad' : '' }, { k: 'Last update', v: last }, { k: 'Next update', v: next }] : null,
      });

      return [
        card('github', 'GitHub', this.github.ok === false, false, [this.githubStatus, agoWords(this.github.at, this.now) || 'Not yet', this.nextPoll]),
        card('stages', 'Workspace stages', stagesFailed, !!this.stages.live, [this.stagesStatus, agoWords(this.stages.at || this.stages.since, this.now) || '—', this.stages.live ? 'Real-time' : 'Every minute']),
        card('kubernetes', 'Kubernetes', unresolved, watches.length > 0 && watches.every((w) => w.live), [this.k8sStatus, watches.length ? 'Live watch' : '—', watches.length ? 'Real-time' : '—']),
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
      this.now = Date.now();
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
    pickGithub(id) {
      if (id === 'token') {
        this.$router.push(this.githubTokenTo);
      } else {
        this.readNow();
      }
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
      v-for="source in sources"
      :key="source.id"
      boxed
      :data-testid="`source-${ source.id }`"
    >
      <template #title>
        <Row
          gap="2"
          align="center"
        >
          <UiDot
            :tone="source.tone"
            :pulse="source.pulse"
          />
          <UiText weight="semibold">
            {{ source.title }}
          </UiText>
        </Row>
      </template>
      <template
        v-if="source.id === 'github'"
        #actions
      >
        <UiSplitButton
          variant="secondary"
          small
          :options="[githubActions[0]]"
          :menu="[githubActions[1]]"
          :label="githubActions[0].label"
          :busy="reading"
          testid="automation-poll"
          @pick="pickGithub"
        >
          {{ githubActions[0].label }}
        </UiSplitButton>
      </template>
      <UiSkeleton
        v-if="!source.facts"
        width="62%"
      />
      <UiFacts
        v-else
        layout="tiles"
        :rows="source.facts"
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
