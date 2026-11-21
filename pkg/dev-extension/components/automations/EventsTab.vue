<script>
/**
 * The events log: everything dev-api has recorded, newest first, and what each did.
 *
 * A table like every other list in this product - DevTable, which design/mobile.css turns into one
 * card per row on a phone - with the columns ordered for that card: where it came from and what
 * happened on the first line, what it is about on the second, then when, by whom, and what it set
 * off. A row opens into the whole event: its payload, which is what a constraint reads, and every
 * automation that listens to it with what happened there - it ran, or the list or the constraint
 * that stopped it.
 *
 * How each source is doing, and which workspaces are muted, is the Sources tab. A muted workspace's
 * events are still recorded here, hidden until Show muted.
 */
import { Banner } from '@components/Banner';
import { Checkbox } from '@components/Form/Checkbox';
import { RcButton } from '@components/RcButton';
import DevModal from '../DevModal.vue';
import DevTable from '../ui/DevTable.vue';
import Facts from '../ui/Facts.vue';
import Section from '../../design/Section.vue';
import RunLog from './RunLog.vue';
import { watch } from '../../events';
import { NarrowMixin } from '../../design/narrow';
import { narrowed } from '../../issue-table';
import {
  EVENTS_PATH, readEvent, setMutes, stamp, OUTCOME_WORDS
} from '../../automations';
import { listAgents, runAutomation } from '../../agent-defs';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE
} from '../../config/constants';

const HEADERS = [
  {
    name: 'source', label: 'Source', value: 'source', sort: ['source', 'atMs:desc'], width: 100
  },
  {
    name: 'event', label: 'Event', value: 'name', sort: ['name', 'atMs:desc'], width: 190
  },
  {
    name: 'about', label: 'About', value: 'aboutText', sort: ['subject', 'atMs:desc']
  },
  {
    name: 'at', label: 'When', value: 'atMs', sort: ['atMs:desc'], width: 120
  },
  {
    name: 'by', label: 'By', value: 'actor', sort: ['actor', 'atMs:desc'], width: 130
  },
  {
    name: 'workspace', label: 'Workspace', value: 'workspace', sort: ['workspace', 'atMs:desc'], width: 150
  },
  {
    name: 'automations', label: 'Automations', value: 'outcomeText', width: 230
  },
];

/** What a phone keeps: the card's first line, what it is about, when, and what it set off. */
const NARROW = ['source', 'event', 'about', 'at', 'automations'];

const SOURCES = [
  { value: '', label: 'Every source' },
  { value: 'github', label: 'GitHub' },
  { value: 'workspace', label: 'Workspaces' },
  { value: 'kubernetes', label: 'Kubernetes' },
];

const BADGES = { github: 'GitHub', workspace: 'Stage', kubernetes: 'K8s' };

export default {
  name: 'EventsTab',

  components: {
    DevTable, Facts, Banner, Checkbox, RcButton, DevModal, RunLog, Section
  },

  mixins: [NarrowMixin],

  emits: ['status'],

  data() {
    return {
      data:        null,
      source:      '',
      showMuted:   false,
      onlyMatched: false,
      /** The event whose whole is open, with its payload once read, or null. */
      open:        null,
      runId:       '',
      error:       '',
      defs:        [],
      runOn:       '',
      starting:    false,
      unwatch:     null,
      SOURCES,
      BADGES,
      OUTCOME_WORDS,
    };
  },

  computed: {
    headers() {
      return this.narrow ? narrowed(HEADERS, NARROW) : HEADERS;
    },

    events() {
      return this.data?.events || [];
    },

    mutes() {
      return this.data?.mutes || [];
    },

    mutedCount() {
      return this.events.filter((e) => e.muted).length;
    },

    rows() {
      return this.events
        .filter((e) => (this.showMuted || !e.muted) && (!this.source || e.source === this.source) && (!this.onlyMatched || e.matches?.length))
        .map((e) => ({
          ...e,
          key:         e.id,
          atMs:        Date.parse(e.at) || 0,
          aboutText:   `${ e.subject } ${ e.title }`,
          outcomeText: (e.matches || []).map((m) => `${ m.automation } ${ OUTCOME_WORDS[m.outcome] || m.outcome }`).join(' '),
        }));
    },

    /** The automations a person might run on the open event, for trying one out on it. */
    runnable() {
      return this.defs;
    },
  },

  mounted() {
    this.unwatch = watch(EVENTS_PATH, (value) => {
      this.data = value;
      this.$emit('status', value);
    }, { every: 5000 });
  },

  beforeUnmount() {
    this.unwatch?.();
  },

  methods: {
    stamp,

    workspaceTo(name) {
      return { name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name } };
    },

    async show(row) {
      const summary = this.events.find((e) => e.id === row.id) || row;

      this.open = { summary, event: null, error: '' };
      this.runOn = '';
      listAgents().then((defs) => {
        this.defs = defs;
      }).catch(() => {});
      try {
        const event = await readEvent(row.id);

        if (this.open?.summary.id === row.id) {
          this.open = { ...this.open, event };
        }
      } catch (e) {
        if (this.open?.summary.id === row.id) {
          this.open = { ...this.open, error: e.message || String(e) };
        }
      }
    },

    async changeMutes(next) {
      this.error = '';
      try {
        const saved = await setMutes(next);

        if (this.data) {
          this.data = {
            ...this.data, mutes: saved, events: this.data.events.map((e) => ({ ...e, muted: !!e.workspace && saved.includes(e.workspace) })),
          };
        }
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    mute(name) {
      if (name && !this.mutes.includes(name)) {
        this.changeMutes([...this.mutes, name]);
      }
    },

    unmute(name) {
      this.changeMutes(this.mutes.filter((m) => m !== name));
    },

    /** Run an automation on the open event, by hand: constraints are not checked, this is the person. */
    async runOnOpen() {
      if (!this.runOn || !this.open) {
        return;
      }
      this.starting = true;
      try {
        const run = await runAutomation(this.runOn, { eventId: this.open.summary.id });

        this.open = null;
        this.runId = run?.id || '';
      } catch (e) {
        this.open = { ...this.open, error: e.message || String(e) };
      } finally {
        this.starting = false;
      }
    },

    /** From a run back to the event that started it. */
    focusEvent(id) {
      this.runId = '';
      const e = this.events.find((x) => x.id === id);

      if (e) {
        this.show(e);
      }
    },

    whyText(m) {
      if (m.outcome === 'run') {
        return '';
      }
      if (m.condition && m.outcome === 'blocked') {
        return `was ${ String(m.reason).split(' was ').pop() }`;
      }
      if (m.condition && m.outcome === 'error') {
        return String(m.reason).replace(m.condition, '').trim();
      }

      return m.reason;
    },
  },
};
</script>

<template>
  <div
    class="events"
    data-testid="automation-events"
  >
    <Banner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <DevTable
      :headers="headers"
      :rows="rows"
      :search="true"
      :rows-per-page="20"
      :loading="!data"
      default-sort-by="at"
      empty="Nothing recorded yet. The first read of GitHub is the baseline - what you are already part of - and only changes after it are events. A stage moving is one at once."
    >
      <template #header-left>
        <div class="events__filters">
          <select
            v-model="source"
            class="events__select"
            aria-label="Source"
          >
            <option
              v-for="s in SOURCES"
              :key="s.value"
              :value="s.value"
            >
              {{ s.label }}
            </option>
          </select>
          <span class="events__toggles">
            <Checkbox
              v-model:value="onlyMatched"
              label="With automations"
            />
            <Checkbox
              v-model:value="showMuted"
              :label="mutedCount ? `Show muted (${ mutedCount })` : 'Show muted'"
            />
          </span>
        </div>
      </template>

      <template #cell:source="{ row }">
        <span
          class="events__badge"
          :class="`events__badge--${ row.source }`"
        >{{ BADGES[row.source] || row.source }}</span>
      </template>
      <template #cell:event="{ row }">
        <span class="events__name">{{ row.name }}</span>
      </template>
      <template #cell:about="{ row }">
        <a
          href="#"
          class="events__about"
          :class="{ 'events__about--muted': row.muted }"
          :data-testid="`automation-event-${ row.id }`"
          @click.prevent="show(row)"
        >
          <span class="events__subject">{{ row.subject }}</span>
          <span class="events__title">{{ row.title }}</span>
        </a>
      </template>
      <template #cell:at="{ row }">
        <time
          class="events__when"
          :datetime="row.at"
          :title="row.at"
        >{{ stamp(row.at) }}</time>
      </template>
      <template #cell:by="{ row }">
        <span
          v-if="row.actor"
          :class="{ 'events__me': row.self }"
        >{{ row.self ? 'you' : `@${ row.actor }` }}</span>
        <span
          v-else
          class="text-muted"
        >&ndash;</span>
      </template>
      <template #cell:workspace="{ row }">
        <router-link
          v-if="row.workspace"
          :to="workspaceTo(row.workspace)"
          class="events__ws"
        >
          {{ row.workspace }}
        </router-link>
        <span
          v-else
          class="text-muted"
        >&ndash;</span>
      </template>
      <template #cell:automations="{ row }">
        <span
          v-if="!row.matches || !row.matches.length"
          class="text-muted"
        >none listening</span>
        <span
          v-else
          class="events__outcomes"
        >
          <span
            v-for="m in row.matches"
            :key="m.automation"
            class="events__outcome"
            :class="`events__outcome--${ m.outcome }`"
            :title="m.reason || `${ m.automation } ran`"
          >{{ m.automation }} {{ OUTCOME_WORDS[m.outcome] || m.outcome }}</span>
        </span>
      </template>
    </DevTable>

    <DevModal
      v-if="open"
      size="medium"
      :title="open.summary.name"
      @close="open = null"
    >
      <div
        class="event"
        data-testid="automation-event-detail"
      >
        <p class="event__about">
          <span class="events__subject">{{ open.summary.subject }}</span>
          {{ open.summary.title }}
        </p>
        <Facts layout="tiles">
          <div>
            <dt>When</dt>
            <dd>{{ stamp(open.summary.at) }}</dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>{{ { workspace: 'Workspace stage', github: 'GitHub', kubernetes: 'Kubernetes' }[open.summary.source] || open.summary.source }}</dd>
          </div>
          <div v-if="open.summary.actor">
            <dt>By</dt>
            <dd>{{ open.summary.self ? 'you' : `@${ open.summary.actor }` }}</dd>
          </div>
          <div v-if="open.summary.workspace">
            <dt>Workspace</dt>
            <dd>
              <router-link :to="workspaceTo(open.summary.workspace)">
                {{ open.summary.workspace }}
              </router-link>
            </dd>
          </div>
        </Facts>
        <div class="event__links">
          <a
            v-if="open.summary.url"
            :href="open.summary.url"
            target="_blank"
            rel="noopener noreferrer"
          >Open on GitHub</a>
          <a
            v-if="open.summary.workspace && !mutes.includes(open.summary.workspace)"
            href="#"
            @click.prevent="mute(open.summary.workspace)"
          >Mute {{ open.summary.workspace }}</a>
          <a
            v-else-if="open.summary.workspace"
            href="#"
            @click.prevent="unmute(open.summary.workspace)"
          >Unmute {{ open.summary.workspace }}</a>
        </div>

        <Section
          level="4"
          title="Automations"
          gap="3"
        >
          <p
            v-if="!open.summary.matches || !open.summary.matches.length"
            class="text-muted event__none"
          >
            No automation listens to {{ open.summary.name }}.
          </p>
          <ul
            v-else
            class="event__evals"
          >
            <li
              v-for="m in open.summary.matches"
              :key="m.automation"
              class="event__eval"
            >
              <span
                class="events__outcome"
                :class="`events__outcome--${ m.outcome }`"
              >{{ OUTCOME_WORDS[m.outcome] || m.outcome }}</span>
              <strong>{{ m.automation }}</strong>
              <a
                v-if="m.runId"
                href="#"
                @click.prevent="open = null; runId = m.runId"
              >See the run</a>
              <span
                v-else
                class="event__why"
              >
                <code v-if="m.condition">{{ m.condition }}</code>
                {{ whyText(m) }}
              </span>
            </li>
          </ul>

          <div
            v-if="runnable.length"
            class="event__try"
          >
            <select
              v-model="runOn"
              class="events__select"
              aria-label="Automation to run on this event"
            >
              <option value="">
                Run an automation on this&hellip;
              </option>
              <option
                v-for="d in runnable"
                :key="d.name"
                :value="d.name"
              >
                {{ d.name }}
              </option>
            </select>
            <RcButton
              variant="secondary"
              size="small"
              :disabled="!runOn || starting"
              @click="runOnOpen"
            >
              {{ starting ? 'Starting' : 'Run it' }}
            </RcButton>
          </div>
        </Section>

        <p
          v-if="open.error"
          class="event__error"
        >
          {{ open.error }}
        </p>

        <Section
          level="4"
          title="Payload"
          gap="3"
        >
          <template #badges>
            <span class="text-muted event__hint">what a constraint reads as <code>payload</code> or <code>p</code></span>
          </template>
          <pre class="event__payload">{{ open.event ? JSON.stringify(open.event.payload, null, 2) : 'Reading…' }}</pre>
        </Section>
      </div>
    </DevModal>

    <DevModal
      v-if="runId"
      size="wide"
      title="Run"
      @close="runId = ''"
    >
      <RunLog
        :run-id="runId"
        @event="focusEvent"
      />
    </DevModal>
  </div>
</template>

<style lang="scss" scoped>
.events {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);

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

  &__filters {
    display:     flex;
    flex-wrap:   wrap;
    align-items: center;
    gap:         var(--dev-space-2) var(--dev-space-4);
  }

  &__toggles {
    display:     inline-flex;
    flex-wrap:   wrap;
    align-items: center;
    gap:         0 var(--dev-space-4);

    :deep(.checkbox-outer-container) { width: auto; margin: 0; }
  }

  &__badge {
    display:        inline-block;
    padding:        0 6px;
    border:         1px solid var(--border);
    border-radius:  var(--r-sm, 4px);
    font-size:      11px;
    font-weight:    600;
    line-height:    18px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--muted);

    &--workspace { color: var(--dev-accent); border-color: color-mix(in srgb, var(--dev-accent) 50%, var(--border)); }
    &--kubernetes { color: var(--info, var(--link)); border-color: color-mix(in srgb, var(--info, var(--link)) 50%, var(--border)); }
  }

  &__name { font-family: monospace; font-size: 12px; }

  &__about {
    display:         flex;
    flex-wrap:       wrap;
    gap:             0 var(--dev-space-2);
    color:           var(--body-text);
    text-decoration: none;

    &:hover .events__title { text-decoration: underline; }
    &--muted { opacity: 0.55; }
  }

  &__subject { font-family: monospace; font-size: 12px; color: var(--muted); }
  &__title { min-width: 0; overflow-wrap: anywhere; }
  &__when { font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--muted); }
  &__me { color: var(--dev-accent); }
  &__ws { font-family: monospace; font-size: 12px; }

  &__outcomes { display: inline-flex; flex-wrap: wrap; gap: 4px; }

  &__outcome {
    padding:       0 7px;
    border:        1px solid var(--border);
    border-radius: var(--r-md, 12px);
    font-size:     11px;
    line-height:   18px;
    white-space:   nowrap;

    &--run { color: var(--success); border-color: var(--success); }
    &--blocked, &--throttled { color: var(--warning); border-color: var(--warning); }
    &--error { color: var(--error); border-color: var(--error); }
    &--disabled, &--muted { color: var(--muted); }
  }
}

.event {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  padding:        var(--dev-space-4);
  overflow:       auto;

  &__about { margin: 0; font-size: 14px; display: flex; flex-wrap: wrap; gap: 0 var(--dev-space-2); }

  &__links { display: flex; flex-wrap: wrap; gap: var(--dev-space-2) var(--dev-space-5); }

  &__none { margin: 0; }

  &__evals { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--dev-space-2); }

  &__eval { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--dev-space-1) var(--dev-space-2); }

  &__why { color: var(--muted); overflow-wrap: anywhere; code { border: 0; padding: 0 2px; } }

  &__try { display: flex; flex-wrap: wrap; align-items: center; gap: var(--dev-space-2); }

  &__error { margin: 0; color: var(--error); }

  &__hint { font-size: 12px; code { border: 0; padding: 0 2px; } }

  &__payload {
    margin:        0;
    padding:       var(--dev-space-3);
    max-height:    50vh;
    overflow:      auto;
    font-size:     12px;
    white-space:   pre-wrap;
    overflow-wrap: anywhere;
  }
}

@media (max-width: 760px) {
  .events__filters {
    flex-direction: column;
    align-items:    stretch;
    gap:            var(--dev-space-2);
  }

  .events__select {
    width: 100%;
  }

  .events__toggles {
    gap: 4px var(--dev-space-4);
  }

  .events :deep(table.sortable-table tbody tr) {
    align-items: center;
    gap:         4px 8px;
  }

  .events :deep(table.sortable-table tbody td:nth-child(1)) {
    padding: 0 !important;
  }

  .events :deep(table.sortable-table tbody td:nth-child(2)) {
    flex:      1 1 0 !important;
    min-width: 0;
    padding:   0 !important;
  }

  .events :deep(table.sortable-table tbody td:nth-child(3)) {
    padding: 2px 0 !important;
  }

  .events :deep(table.sortable-table tbody td:nth-child(3) a.events__about) {
    display:        flex !important;
    flex-direction: column;
    align-items:    flex-start;
    gap:            2px;
    min-height:     0 !important;
    padding:        4px 0;
  }

  .events :deep(table.sortable-table tbody td:nth-child(4)) {
    flex:    0 0 auto;
    padding: 2px 0 !important;
  }

  .events :deep(table.sortable-table tbody td:nth-child(5)) {
    flex:           1 1 100% !important;
    flex-direction: column;
    align-items:    flex-start;
    gap:            4px;
    margin-top:     2px;
    padding:        6px 0 0 !important;
    border-top:     1px solid var(--border) !important;
  }

  .events__outcome {
    white-space:   normal;
    overflow-wrap: anywhere;
  }

  .event__try {
    flex-direction: column;
    align-items:    stretch;
  }
}
</style>
