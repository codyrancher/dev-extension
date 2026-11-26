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
import {
  Box,
  Row,
  Section,
  Stack,
  UiBadge,
  UiBanner,
  UiButton,
  UiCheckbox,
  UiChip,
  UiCode,
  UiCombobox,
  UiFacts,
  UiLink,
  UiModal,
  UiTable,
  UiText,
} from '../../ui';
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
    Box,
    Row,
    Section,
    Stack,
    UiBadge,
    UiBanner,
    UiButton,
    UiCheckbox,
    UiChip,
    UiCode,
    UiCombobox,
    UiFacts,
    UiLink,
    UiModal,
    UiTable,
    UiText,
    RunLog,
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

    runnableOptions() {
      return this.runnable.map((d) => ({ value: d.name, label: d.name }));
    },

    openFacts() {
      if (!this.open) {
        return [];
      }
      const s = this.open.summary;
      const rows = [
        { k: 'When', v: stamp(s.at) },
        { k: 'Source', v: { workspace: 'Workspace stage', github: 'GitHub', kubernetes: 'Kubernetes' }[s.source] || s.source },
      ];

      if (s.actor) {
        rows.push({ k: 'By', v: s.self ? 'you' : `@${ s.actor }` });
      }
      if (s.workspace) {
        rows.push({ k: 'Workspace', v: s.workspace });
      }

      return rows;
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

    outcomeTone(outcome) {
      if (outcome === 'run') {
        return 'done';
      }
      if (outcome === 'blocked' || outcome === 'throttled') {
        return 'attention';
      }
      if (outcome === 'error') {
        return 'error';
      }

      return 'muted';
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="automation-events"
  >
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <UiTable
      :headers="headers"
      :rows="rows"
      :search="true"
      :rows-per-page="20"
      :loading="!data"
      default-sort-by="at"
      empty="Nothing recorded yet. The first read of GitHub is the baseline - what you are already part of - and only changes after it are events. A stage moving is one at once."
    >
      <template #header-left>
        <Row
          gap="3"
          align="center"
          wrap
        >
          <Row
            gap="1"
            align="center"
            wrap
          >
            <UiChip
              v-for="s in SOURCES"
              :key="s.value"
              :selected="source === s.value"
              size="sm"
              @click="source = s.value"
            >
              {{ s.label }}
            </UiChip>
          </Row>
          <Row
            gap="3"
            align="center"
            wrap
          >
            <UiCheckbox
              v-model="onlyMatched"
              label="With automations"
            />
            <UiCheckbox
              v-model="showMuted"
              :label="mutedCount ? `Show muted (${ mutedCount })` : 'Show muted'"
            />
          </Row>
        </Row>
      </template>

      <template #cell:source="{ row }">
        <UiBadge
          :tone="row.source === 'workspace' ? 'accent' : row.source === 'kubernetes' ? 'working' : 'muted'"
          size="xs"
        >
          {{ BADGES[row.source] || row.source }}
        </UiBadge>
      </template>
      <template #cell:event="{ row }">
        <UiText
          mono
          size="xs"
        >
          {{ row.name }}
        </UiText>
      </template>
      <template #cell:about="{ row }">
        <UiLink
          href="#"
          :tone="row.muted ? 'muted' : 'default'"
          :data-testid="`automation-event-${ row.id }`"
          @click.prevent="show(row)"
        >
          <Row
            gap="2"
            align="baseline"
            wrap
          >
            <UiText
              mono
              size="xs"
              tone="muted"
            >
              {{ row.subject }}
            </UiText>
            <UiText
              size="sm"
              :tone="row.muted ? 'muted' : 'default'"
            >
              {{ row.title }}
            </UiText>
          </Row>
        </UiLink>
      </template>
      <template #cell:at="{ row }">
        <UiText
          size="sm"
          tone="muted"
          :title="row.at"
        >
          {{ stamp(row.at) }}
        </UiText>
      </template>
      <template #cell:by="{ row }">
        <UiText
          v-if="row.actor"
          size="sm"
          :tone="row.self ? 'accent' : 'default'"
        >
          {{ row.self ? 'you' : `@${ row.actor }` }}
        </UiText>
        <UiText
          v-else
          size="sm"
          tone="muted"
        >
          &ndash;
        </UiText>
      </template>
      <template #cell:workspace="{ row }">
        <UiLink
          v-if="row.workspace"
          :to="workspaceTo(row.workspace)"
        >
          <UiText
            mono
            size="xs"
          >
            {{ row.workspace }}
          </UiText>
        </UiLink>
        <UiText
          v-else
          size="sm"
          tone="muted"
        >
          &ndash;
        </UiText>
      </template>
      <template #cell:automations="{ row }">
        <UiText
          v-if="!row.matches || !row.matches.length"
          size="sm"
          tone="muted"
        >
          none listening
        </UiText>
        <Row
          v-else
          gap="1"
          wrap
        >
          <UiBadge
            v-for="m in row.matches"
            :key="m.automation"
            :tone="outcomeTone(m.outcome)"
            size="xs"
            :title="m.reason || `${ m.automation } ran`"
          >
            {{ m.automation }} {{ OUTCOME_WORDS[m.outcome] || m.outcome }}
          </UiBadge>
        </Row>
      </template>
    </UiTable>

    <UiModal
      v-if="open"
      size="medium"
      :title="open.summary.name"
      @close="open = null"
    >
      <Box
        pad="4"
        scroll="both"
        data-testid="automation-event-detail"
      >
        <Stack gap="3">
          <Row
            gap="2"
            align="baseline"
            wrap
          >
            <UiText
              mono
              size="xs"
              tone="muted"
            >
              {{ open.summary.subject }}
            </UiText>
            <UiText size="md">
              {{ open.summary.title }}
            </UiText>
          </Row>
          <UiFacts
            layout="tiles"
            :rows="openFacts"
          >
            <template #value:Workspace>
              <UiLink :to="workspaceTo(open.summary.workspace)">
                {{ open.summary.workspace }}
              </UiLink>
            </template>
          </UiFacts>
          <Row
            gap="4"
            wrap
          >
            <UiLink
              v-if="open.summary.url"
              :href="open.summary.url"
              external
            >
              Open on GitHub
            </UiLink>
            <UiLink
              v-if="open.summary.workspace && !mutes.includes(open.summary.workspace)"
              href="#"
              @click.prevent="mute(open.summary.workspace)"
            >
              Mute {{ open.summary.workspace }}
            </UiLink>
            <UiLink
              v-else-if="open.summary.workspace"
              href="#"
              @click.prevent="unmute(open.summary.workspace)"
            >
              Unmute {{ open.summary.workspace }}
            </UiLink>
          </Row>

          <Section
            level="4"
            title="Automations"
            gap="3"
          >
            <UiText
              v-if="!open.summary.matches || !open.summary.matches.length"
              as="p"
              size="sm"
              tone="muted"
            >
              No automation listens to {{ open.summary.name }}.
            </UiText>
            <Stack
              v-else
              gap="2"
            >
              <Row
                v-for="m in open.summary.matches"
                :key="m.automation"
                gap="2"
                align="baseline"
                wrap
              >
                <UiBadge
                  :tone="outcomeTone(m.outcome)"
                  size="xs"
                >
                  {{ OUTCOME_WORDS[m.outcome] || m.outcome }}
                </UiBadge>
                <UiText
                  size="sm"
                  weight="semibold"
                >
                  {{ m.automation }}
                </UiText>
                <UiLink
                  v-if="m.runId"
                  href="#"
                  @click.prevent="open = null; runId = m.runId"
                >
                  See the run
                </UiLink>
                <Row
                  v-else
                  gap="1"
                  align="baseline"
                  wrap
                >
                  <UiCode v-if="m.condition">
                    {{ m.condition }}
                  </UiCode>
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ whyText(m) }}
                  </UiText>
                </Row>
              </Row>
            </Stack>

            <Row
              v-if="runnable.length"
              gap="2"
              align="center"
            >
              <UiCombobox
                v-model="runOn"
                :options="runnableOptions"
                placeholder="Run an automation on this…"
                aria-label="Automation to run on this event"
              />
              <UiButton
                variant="secondary"
                size="small"
                :disabled="!runOn || starting"
                @click="runOnOpen"
              >
                {{ starting ? 'Starting' : 'Run it' }}
              </UiButton>
            </Row>
          </Section>

          <UiText
            v-if="open.error"
            as="p"
            size="sm"
            tone="error"
          >
            {{ open.error }}
          </UiText>

          <Section
            level="4"
            title="Payload"
            gap="3"
          >
            <template #badges>
              <UiText
                size="xs"
                tone="muted"
              >
                what a constraint reads as <UiCode>payload</UiCode> or <UiCode>p</UiCode>
              </UiText>
            </template>
            <UiCode block>
              {{ open.event ? JSON.stringify(open.event.payload, null, 2) : 'Reading…' }}
            </UiCode>
          </Section>
        </Stack>
      </Box>
    </UiModal>

    <UiModal
      v-if="runId"
      size="wide"
      title="Run"
      @close="runId = ''"
    >
      <RunLog
        :run-id="runId"
        @event="focusEvent"
      />
    </UiModal>
  </Stack>
</template>
