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
import { Banner } from '@components/Banner';
import { RcButton } from '@components/RcButton';
import Facts from '../ui/Facts.vue';
import Section from '../../design/Section.vue';
import { watch } from '../../events';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../../config/constants';
import {
  EVENTS_PATH, pollNow, setMutes, near, stamp
} from '../../automations';

export default {
  name: 'SourcesTab',

  components: {
    Banner, RcButton, Facts, Section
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
  },

  mounted() {
    this.unwatch = watch(EVENTS_PATH, (value) => {
      this.data = value;
      this.now = Date.now();
    }, { every: 5000 });
    this.clock = setInterval(() => {
      this.now = Date.now();
    }, 15000);
  },

  beforeUnmount() {
    this.unwatch?.();
    clearInterval(this.clock);
  },

  methods: {
    near,
    stamp,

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
  <div
    class="sources"
    data-testid="automation-sources"
  >
    <Banner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <Section
      boxed
      :class="{ 'source--bad': github.ok === false }"
      data-testid="source-github"
    >
      <template #title>
        <span class="source__dot" />GitHub
      </template>
      <template #actions>
        <router-link
          :to="githubTokenTo"
          class="source__cfg"
          data-testid="source-github-settings"
        >
          Configure token
        </router-link>
        <RcButton
          variant="tertiary"
          size="small"
          :left-icon="reading ? 'spinner' : 'refresh'"
          :disabled="reading"
          data-testid="automation-poll"
          @click="readNow"
        >
          {{ reading ? 'Updating' : 'Update now' }}
        </RcButton>
      </template>
      <Facts layout="tiles">
        <div>
          <dt>Status</dt>
          <dd :class="{ 'source__err': github.ok === false }">{{ githubStatus }}</dd>
        </div>
        <div>
          <dt>Last update</dt>
          <dd>{{ github.at ? `${ stamp(github.at) } (${ near(github.at, now) })` : 'Not yet' }}</dd>
        </div>
        <div>
          <dt>Next update</dt>
          <dd>{{ github.next ? near(github.next, now) : '—' }}</dd>
        </div>
      </Facts>
    </Section>

    <Section
      boxed
      :class="{ 'source--live': stages.live, 'source--bad': !stages.live && stages.error }"
      data-testid="source-stages"
    >
      <template #title>
        <span class="source__dot" />Workspace stages
      </template>
      <Facts layout="tiles">
        <div>
          <dt>Status</dt>
          <dd :class="{ 'source__err': !stages.live && stages.error }">{{ stagesStatus }}</dd>
        </div>
        <div>
          <dt>Last update</dt>
          <dd>{{ stages.at ? near(stages.at, now) : (stages.since ? stamp(stages.since) : '—') }}</dd>
        </div>
        <div>
          <dt>Next update</dt>
          <dd>{{ stages.live ? 'Real-time' : 'Every minute' }}</dd>
        </div>
      </Facts>
    </Section>

    <Section
      boxed
      :class="{ 'source--live': kubernetes.watches.length && kubernetes.watches.every((w) => w.live), 'source--bad': (kubernetes.unresolved || []).length }"
      data-testid="source-kubernetes"
    >
      <template #title>
        <span class="source__dot" />Kubernetes
      </template>
      <Facts layout="tiles">
        <div>
          <dt>Status</dt>
          <dd :class="{ 'source__err': (kubernetes.unresolved || []).length }">{{ k8sStatus }}</dd>
        </div>
        <div>
          <dt>Last update</dt>
          <dd>{{ kubernetes.watches.length ? 'Live watch' : '—' }}</dd>
        </div>
        <div>
          <dt>Next update</dt>
          <dd>{{ kubernetes.watches.length ? 'Real-time' : '—' }}</dd>
        </div>
      </Facts>
    </Section>

    <Section
      boxed
      title="Muted workspaces"
      data-testid="source-mutes"
    >
      <p class="source__what">
        Muted workspaces still record events, but stay hidden on Events and do not trigger automations.
      </p>
      <div class="source__mutes">
        <span
          v-if="!mutes.length"
          class="text-muted"
        >None muted.</span>
        <span
          v-for="m in mutes"
          :key="m"
          class="source__muted"
        >
          {{ m }}
          <a
            href="#"
            class="source__unmute"
            :aria-label="`Unmute ${ m }`"
            title="Unmute"
            @click.prevent="unmute(m)"
          >&times;</a>
        </span>
        <select
          v-if="knownWorkspaces.length"
          v-model="muteDraft"
          class="source__select"
          aria-label="Mute a workspace"
          data-testid="automation-mute-pick"
          @change="mute(muteDraft)"
        >
          <option value="">
            Mute a workspace&hellip;
          </option>
          <option
            v-for="w in knownWorkspaces"
            :key="w.name"
            :value="w.name"
          >
            {{ w.name }} ({{ w.n }} event{{ w.n === 1 ? '' : 's' }})
          </option>
        </select>
      </div>
    </Section>
  </div>
</template>

<style lang="scss" scoped>
.sources {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4);
}

/* One boxed Section per source: its name, whether it is live, and what it read. */
.source {
  // Inside the title, before the name: green, with a ring while it is watched live, red when
  // the last read failed.
  &__dot {
    display:        inline-block;
    width:          8px;
    height:         8px;
    margin-right:   var(--dev-space-3);
    border-radius:  50%;
    background:     var(--success);
    vertical-align: middle;
  }

  &--live &__dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 25%, transparent); }
  &--bad &__dot { background: var(--error); }

  &__who { color: var(--muted); font-size: 13px; }

  &__cfg {
    color:           var(--dev-accent);
    font-size:       12px;
    font-weight:     500;
    text-decoration: none;
    white-space:     nowrap;

    &:hover { text-decoration: underline; }
  }

  &__what { margin: 0; color: var(--muted); font-size: 13px; max-width: 900px; }

  &__sets, &__watches {
    list-style:     none;
    margin:         0;
    padding:        0;
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-1);
    font-size:      13px;

    code { border: 0; padding: 0; overflow-wrap: anywhere; }
  }

  &__watches li { display: flex; flex-wrap: wrap; gap: 0 var(--dev-space-3); }

  &__ok { color: var(--success); }
  &__err { color: var(--error); }

  &__mutes { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dev-space-2); font-size: 13px; }

  &__muted {
    display:       inline-flex;
    align-items:   center;
    gap:           var(--dev-space-1);
    padding:       0 var(--dev-space-1) 0 var(--dev-space-2);
    border:        1px solid var(--border);
    border-radius: var(--r-md, 12px);
    font-family:   monospace;
    font-size:     12px;
  }

  &__unmute { padding: 0 4px; color: var(--muted); text-decoration: none; &:hover { color: var(--error); } }

  &__select {
    width:         auto;
    max-width:     100%;
    min-height:    0;
    padding:       4px 8px;
    font-size:     13px;
    color:         var(--input-text);
    background:    var(--input-bg);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl, 4px);
  }
}

@media (max-width: 760px) {
  .source__select { width: 100%; }
  .source__watches li { gap: 2px var(--dev-space-2); }
}
</style>
