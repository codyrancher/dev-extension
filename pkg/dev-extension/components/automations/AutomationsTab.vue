<script>
/**
 * The automations, as a table like every other list here: what each is, what it does and when, how
 * its last run went, and the two things a person does to one - run it, edit it. Its name opens the
 * rest: every run, and every event that reached it without running it, with the list or the
 * constraint that stopped it.
 *
 * Definitions are read from their ConfigMaps once (agent-defs.ts) and then watched as dev-api's
 * `/automations/defs` (step 10), which it pushes when one is saved or removed; runs and attempts are
 * dev-api's, watched (`/automations/status`), so a run an event, a schedule or another dashboard
 * starts shows up here as it happens.
 */
import {
  Box,
  Card,
  Divider,
  Row,
  Section,
  Spacer,
  Stack,
  UiBadge,
  UiBanner,
  UiButton,
  UiCode,
  UiDialog,
  UiDot,
  UiIcon,
  UiLink,
  UiLoading,
  UiMenu,
  UiModal,
  UiTable,
  UiText,
} from '../../ui';
import RunLog from './RunLog.vue';
import EventOutcomes from './EventOutcomes.vue';
import '../../design/studio';
import { NarrowMixin } from '../../design/narrow';
import { narrowed } from '../../issue-table';
import {
  listAgents, listRuns, runAutomation, deleteAgent, saveAgent, skillOf, triggersOf, DEFS_PATH, defsOf
} from '../../agent-defs';
import { watch } from '../../events';
import { STATUS_PATH, duration, stamp } from '../../automations';
import { exitNote } from '../../dev-api/automation-rules.mjs';
import { RUN_LIVE_STATES, runStateWord, runStateTone } from '../../automation-run-state.mjs';
import {
  DEV_PRODUCT, BLANK_CLUSTER, AGENT_EDIT_ROUTE, DEV_API_IN_CLUSTER, SETTINGS_ROUTE
} from '../../config/constants';

const HEADERS = [
  {
    name: 'state', label: 'State', value: 'stateWord', sort: ['stateWord', 'name'], width: 100
  },
  {
    name: 'name', label: 'Name', value: 'name', sort: ['name'], width: 220
  },
  { name: 'what', label: 'Does', value: 'whatText' },
  {
    name: 'last', label: 'Last run', value: 'lastMs', sort: ['lastMs:desc'], width: '38%'
  },
  {
    name: 'actions', label: '', align: 'right', width: 60
  },
];

const NARROW = ['state', 'name', 'what', 'last', 'actions'];

/**
 * An automation's runs, newest first as dev-api lists them: how each went, when, what set it
 * off, what it came to, how long it took, and the way in to its log. No column sorts; the order
 * is the history.
 */
const RUN_HEADERS = [
  {
    name: 'state', label: 'State', value: 'state', width: 100
  },
  {
    name: 'when', label: 'Started', value: 'when', width: 110
  },
  { name: 'trigger', label: 'Set off by', value: 'trigger' },
  { name: 'outcome', label: 'Came to', value: 'outcome' },
  {
    name: 'took', label: 'Took', value: 'took', width: 70, align: 'right'
  },
  {
    name: 'log', label: '', width: 50, align: 'right'
  },
];

/** A phone keeps how it went, when, what it came to and the way in. */
const NARROW_RUN = ['state', 'when', 'outcome', 'log'];

const KIND_WORDS = { agent: 'Agent', script: 'Script', review: 'Review' };

/** What an automation's Did-not-run list keeps: blocked and erroring first, they are the ones to look at. */
const ATTEMPTS_SHOWN = 30;

export default {
  name: 'AutomationsTab',

  components: {
    Box,
    Card,
    Divider,
    Row,
    Section,
    Spacer,
    Stack,
    UiBadge,
    UiBanner,
    UiButton,
    UiCode,
    UiDialog,
    UiDot,
    UiIcon,
    UiLink,
    UiLoading,
    UiMenu,
    UiModal,
    UiTable,
    UiText,
    EventOutcomes,
    RunLog,
  },

  mixins: [NarrowMixin],

  data() {
    return {
      agents:   [],
      status:   { runs: {}, attempts: {} },
      error:    '',
      loaded:   false,
      stopDefs: null,
      unwatch:  null,
      /** The automation whose runs are open: its definition, every run once read, its attempts. */
      open:     null,
      runId:    '',
      /**
       * Run now's result, per automation, shown in its own row (the notification rules: a result on the thing that
       * did it): `started` for two seconds, or the error, which stays until the next press.
       */
      ran:      {},
      removing: null,
      starting: '',
      /** The automation being switched on or off, while that is saved. */
      toggling: '',
      KIND_WORDS,
    };
  },

  watch: {
    // The Assistant's See its runs (quiet-runs spec v2) opens this page at `?runs=<name>`: that automation's runs open
    // once its row is here, and the address lets the ask go, so every press is a new one (quiet-runs review, 2).
    rows() {
      this.showAsked();
    },
    '$route.query.runs'() {
      this.showAsked();
    },
  },

  computed: {
    /** Whose work the review and feedback scripts start the agent for: dev-api's list, $TEAM to a script. */
    team() {
      return this.status?.team || [];
    },

    /** No team set, once dev-api has said so: not while the status is still on its way. */
    teamUnset() {
      return Array.isArray(this.status?.team) && !this.status.team.length;
    },

    headers() {
      return this.narrow ? narrowed(HEADERS, NARROW) : HEADERS;
    },

    runHeaders() {
      return this.narrow ? narrowed(RUN_HEADERS, NARROW_RUN) : RUN_HEADERS;
    },

    /** The open automation's runs, as rows: each run's own words for the columns above. */
    runRows() {
      return (this.open?.runs || []).map((run) => ({
        key:     run.id,
        run,
        state:   runStateWord(run.state),
        when:    stamp(run.startedAt),
        trigger: this.runTrigger(run),
        outcome: this.runOutcome(run),
        took:    duration(run),
      }));
    },

    /** The events that reached the open automation without running it, for EventOutcomes. */
    attemptRows() {
      return (this.open?.attempts || []).map((a) => ({
        key: a.event.id, at: a.at, name: a.event.name, subject: a.event.subject, outcome: a.outcome, condition: a.condition, reason: a.reason,
      }));
    },

    rows() {
      return this.agents.map((def) => {
        const runs = this.status.runs?.[def.name] || [];
        const live = runs.filter((r) => RUN_LIVE_STATES.includes(r.state)).length;
        const last = runs[0] || null;
        const kind = def.action === 'script' ? 'script' : 'agent';

        return {
          key:       def.name,
          name:      def.name,
          def,
          kind,
          live,
          last,
          lastMs:    last ? Date.parse(last.startedAt) || 0 : 0,
          stateWord: def.enabled === false ? 'off' : live ? 'running' : 'on',
          triggers:  this.triggerWords(def),
          does:      this.doesWords(def, kind),
          whatText:  `${ def.description || '' } ${ this.doesWords(def, kind) }`,
          attempts:  this.status.attempts?.[def.name] || [],
        };
      });
    },
  },

  async fetch() {
    await this.refresh();
  },

  mounted() {
    // Pushed by dev-api when a definition is saved or removed; it was a Steve list every 15 s.
    this.stopDefs = watch(DEFS_PATH, (value) => {
      const defs = defsOf(value);

      if (defs) {
        this.agents = defs;
        this.loaded = true;
      }
    }, { every: 60000 });
    this.unwatch = watch(STATUS_PATH, (value) => {
      this.status = value || { runs: {}, attempts: {} };
    }, { every: 5000 });
  },

  beforeUnmount() {
    this.stopDefs?.();
    this.unwatch?.();
  },

  methods: {
    showAsked() {
      const asked = String(this.$route?.query?.runs || '');
      const row = asked ? this.rows.find((r) => r.name === asked) : null;

      if (row) {
        this.show(row);
        this.$router?.replace({
          path: this.$route.path, query: Object.fromEntries(Object.entries(this.$route.query).filter(([name]) => name !== 'runs')), hash: this.$route.hash,
        }).catch(() => {});
      }
    },

    async refresh() {
      try {
        this.agents = await listAgents();
        this.error = '';
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loaded = true;
      }
    },

    /** What it does, in a phrase: the skill or the start of the prompt, or the script's first meaningful line. */
    doesWords(def, kind) {
      if (kind === 'script') {
        const line = String(def.script || '')
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l && !l.startsWith('#') && !/^set\s+-[a-zA-Z]+(\s|$)/.test(l) && !/^set\s+-o\s+/.test(l)) || 'Script automation';

        return line.length > 70 ? `${ line.slice(0, 70) }…` : line;
      }
      const skill = skillOf(def.prompt);

      if (skill) {
        return `/${ skill }`;
      }

      return def.prompt.length > 70 ? `${ def.prompt.slice(0, 70) }…` : def.prompt;
    },

    /** Each trigger as a short phrase. By hand is always there and so goes unsaid. */
    triggerWords(def) {
      const words = [];

      for (const t of triggersOf(def)) {
        if (t.type === 'cron') {
          words.push(`at ${ t.cron } (${ def.tz || 'UTC' })`);
        } else if (t.type === 'api') {
          words.push('on an API call');
        } else if (t.type === 'resource') {
          words.push(`when a ${ t.resource?.type || 'resource' } is ${ t.resource?.event === 'any' ? 'changed' : (t.resource?.event || 'changed') }`);
        } else if (t.type === 'event') {
          const e = t.event || {};
          const names = e.names?.length ? e.names.join(', ') : 'any event';
          const repos = e.repos?.length ? ` in ${ e.repos.join(', ') }` : '';
          const authors = e.authors?.length ? ` by ${ e.authors.map((a) => `@${ String(a).replace(/^@/, '') }`).join(', ') }` : '';

          words.push(`on ${ names }${ repos }${ authors }`);
        }
      }

      return words.length ? words : ['by hand only'];
    },

    editTo(name) {
      return { name: AGENT_EDIT_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, name } };
    },

    apiUrl(def) {
      return `${ DEV_API_IN_CLUSTER }/agents/${ def.name }/trigger`;
    },

    hasApiTrigger(def) {
      return triggersOf(def).some((t) => t.type === 'api');
    },

    async run(row) {
      const name = row.name;

      this.starting = name;
      this.ran = { ...this.ran, [name]: { started: false, error: '' } };
      try {
        const run = await runAutomation(name, { trigger: 'manual' });

        this.runId = run?.id || '';
        this.ran = { ...this.ran, [name]: { started: true, error: '' } };
        setTimeout(() => {
          if (this.ran[name]?.started) {
            this.ran = { ...this.ran, [name]: { started: false, error: '' } };
          }
        }, 2000);
      } catch (e) {
        this.ran = { ...this.ran, [name]: { started: false, error: e.message || String(e) } };
      } finally {
        this.starting = '';
      }
    },

    /** The team is edited on Settings, with the rest of what you set up once. */
    teamTo() {
      return { name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: '#team' };
    },

    /** A row's menu: what can be done to one automation, the delete set apart at the end. */
    rowMenu(row) {
      const on = row.def.enabled !== false;

      return [
        {
          id: 'run', label: this.starting === row.name ? 'Starting…' : 'Run now', icon: 'play', disabled: this.starting === row.name,
        },
        { id: 'edit', label: 'Edit', icon: 'edit' },
        {
          id: 'toggle', label: on ? 'Disable' : 'Enable', icon: on ? 'stop' : 'check', disabled: this.toggling === row.name,
        },
        { divider: true },
        {
          id: 'delete', label: 'Delete', icon: 'trash', danger: true,
        },
      ];
    },

    onRowMenu(row, id) {
      if (id === 'run') {
        this.run(row);
      } else if (id === 'edit') {
        this.$router.push(this.editTo(row.name));
      } else if (id === 'toggle') {
        this.setEnabled(row, row.def.enabled === false);
      } else if (id === 'delete') {
        this.removing = row.def;
      }
    },

    /** On or off, saved back as it is otherwise; an automation that is off listens to nothing. */
    async setEnabled(row, enabled) {
      this.toggling = row.name;
      this.error = '';
      try {
        await saveAgent({ ...row.def, enabled });
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.toggling = '';
      }
    },

    async show(row) {
      this.open = {
        def: row.def, kind: row.kind, triggers: row.triggers, attempts: row.attempts.slice(0, ATTEMPTS_SHOWN), runs: null
      };
      this.open.runs = await listRuns(row.name).catch(() => []);
    },

    async reallyRemove() {
      const def = this.removing;

      this.removing = null;
      this.open = null;
      if (!def) {
        return;
      }
      try {
        await deleteAgent(def.name);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    /** What set a run off: the event's name and subject, a pull request, a resource, or the trigger's word. */
    runTrigger(run) {
      if (run.event) {
        return `${ run.event.name } · ${ run.event.subject }`;
      }
      if (run.pr) {
        return `${ run.pr.repo }#${ run.pr.number }`;
      }

      return run.context?.name ? `${ run.context.event || 'changed' } ${ run.context.name }` : run.trigger;
    },

    /** The one line a run came to: the agent's last word, the script's last line, or why it failed. */
    runOutcome(run) {
      const exit = typeof run.exitCode === 'number' && run.exitCode !== 0 ? exitNote(run.exitCode) : '';

      return [exit, run.result || run.note || (run.workspace ? `in ${ run.workspace }` : '')].filter(Boolean).join(' · ');
    },

    lastStamp(run) {
      return run ? stamp(run.startedAt) : '';
    },

    lastNote(run) {
      return run ? (run.result || run.note || '') : '';
    },

    /** A run's state as a tone and a word (automation-run-state.mjs): a run that did not run is "didn't run", idle. */
    runStateTone,

    runStateWord,
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="automations-list"
  >
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <!--
      Automations start agents for your team's work ($TEAM to a script), so until there is a team
      there is nothing here to run: a line says what to do, in place, rather than an info banner.
    -->
    <UiText
      v-if="teamUnset"
      size="sm"
      data-testid="automation-team"
    >
      Set your team before using automations: they start an agent for the work of the people on it.
      <UiLink
        :to="teamTo()"
        data-testid="automation-team-edit"
      >
        Set your team in Settings
      </UiLink>
    </UiText>

    <Stack
      v-if="!teamUnset && narrow"
      gap="3"
      data-testid="automations-mobile-list"
    >
      <UiLoading
        v-if="!loaded"
        label="Loading automations…"
      />
      <UiText
        v-else-if="!rows.length"
        size="sm"
        tone="muted"
      >
        No automations yet. A review that starts when you are asked for one, a script that posts somewhere when a workspace reaches Merged, a check every morning: each is one automation.
      </UiText>
      <Card
        v-for="row in rows"
        v-else
        :key="row.key"
        tone="plain"
      >
        <Stack gap="3">
          <Row
            gap="2"
            align="center"
          >
            <UiDot
              :tone="row.stateWord === 'running' ? 'accent' : row.stateWord === 'on' ? 'done' : 'muted'"
              :pulse="row.stateWord === 'running'"
            />
            <UiLink
              href="#"
              :data-testid="`agent-card-${ row.name }`"
              @click.prevent="show(row)"
            >
              <UiText
                mono
                weight="semibold"
              >
                {{ row.name }}
              </UiText>
            </UiLink>
            <UiBadge
              :tone="row.kind === 'script' ? 'muted' : 'accent'"
              size="xs"
            >
              {{ KIND_WORDS[row.kind] }}
            </UiBadge>
            <Spacer />
            <UiMenu
              :items="rowMenu(row)"
              :aria-label="`Actions for ${ row.name }`"
              :aria-describedby="ran[row.name] && ran[row.name].error ? `automation-run-error-${ row.name }` : undefined"
              data-testid="automation-actions"
              @select="onRowMenu(row, $event)"
            >
              <template #trigger>
                <UiIcon
                  name="icon-actions"
                  size="sm"
                />
              </template>
            </UiMenu>
          </Row>

          <Stack gap="1">
            <UiText
              v-if="row.def.description"
              size="sm"
            >
              {{ row.def.description }}
            </UiText>
            <UiText
              v-else
              mono
              size="xs"
            >
              {{ row.does }}
            </UiText>
            <UiText
              v-for="w in row.triggers"
              :key="w"
              size="xs"
              tone="muted"
            >
              {{ w }}
            </UiText>
          </Stack>

          <UiText
            v-if="starting === row.name"
            size="xs"
            tone="muted"
            role="status"
            data-testid="automation-run-state"
          >
            Starting…
          </UiText>
          <UiText
            v-else-if="ran[row.name] && ran[row.name].started"
            size="xs"
            tone="done"
            role="status"
            data-testid="automation-run-state"
          >
            Started ✓
          </UiText>
          <UiText
            v-else-if="ran[row.name] && ran[row.name].error"
            :id="`automation-run-error-${ row.name }`"
            size="xs"
            tone="error"
            role="alert"
            data-testid="automation-run-error"
          >
            Not started: {{ ran[row.name].error }}
          </UiText>

          <Divider />

          <UiLink
            v-if="row.last"
            href="#"
            tone="default"
            :title="lastNote(row.last)"
            @click.prevent="runId = row.last.id"
          >
            <Row
              gap="2"
              align="center"
              wrap
            >
              <UiText
                size="xs"
                tone="muted"
              >
                Last run
              </UiText>
              <UiText
                size="xs"
                weight="semibold"
                :tone="runStateTone(row.last.state)"
              >
                {{ runStateWord(row.last.state) }}
              </UiText>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ lastStamp(row.last) }}
              </UiText>
              <Spacer />
              <UiIcon
                name="icon-chevron-right"
                size="xs"
                tone="muted"
              />
            </Row>
          </UiLink>
          <UiText
            v-else
            size="xs"
            tone="muted"
          >
            Never run
          </UiText>
        </Stack>
      </Card>
    </Stack>

    <UiTable
      v-else-if="!teamUnset"
      :headers="headers"
      :rows="rows"
      :search="rows.length > 8"
      :rows-per-page="20"
      :loading="!loaded"
      default-sort-by="name"
      empty="No automations yet. A review that starts when you are asked for one, a script that posts somewhere when a workspace reaches Merged, a check every morning: each is one automation."
    >
      <template #cell:state="{ row }">
        <Row
          gap="2"
          align="center"
        >
          <UiDot
            :tone="row.stateWord === 'running' ? 'accent' : row.stateWord === 'on' ? 'done' : 'muted'"
            :pulse="row.stateWord === 'running'"
          />
          <UiText
            size="xs"
            :tone="row.stateWord === 'running' ? 'accent' : row.stateWord === 'on' ? 'done' : 'muted'"
          >
            {{ row.stateWord === 'running' ? `${ row.live } running` : row.stateWord }}
          </UiText>
        </Row>
      </template>
      <template #cell:name="{ row }">
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiLink
            href="#"
            :data-testid="`agent-card-${ row.name }`"
            @click.prevent="show(row)"
          >
            <UiText
              mono
              weight="semibold"
            >
              {{ row.name }}
            </UiText>
          </UiLink>
          <UiBadge
            :tone="row.kind === 'script' ? 'muted' : 'accent'"
            size="xs"
          >
            {{ KIND_WORDS[row.kind] }}
          </UiBadge>
        </Row>
      </template>
      <template #cell:what="{ row }">
        <Stack gap="1">
          <UiText
            v-if="row.def.description"
            size="sm"
          >
            {{ row.def.description }}
          </UiText>
          <UiText
            v-else
            mono
            size="xs"
          >
            {{ row.does }}
          </UiText>
          <UiText
            v-for="w in row.triggers"
            :key="w"
            size="xs"
            tone="muted"
          >
            {{ w }}
          </UiText>
        </Stack>
      </template>
      <template #cell:last="{ row }">
        <UiLink
          v-if="row.last"
          href="#"
          tone="default"
          :title="lastNote(row.last)"
          @click.prevent="runId = row.last.id"
        >
          <Row
            gap="2"
            align="baseline"
          >
            <UiText
              size="xs"
              weight="semibold"
              :tone="runStateTone(row.last.state)"
            >
              {{ runStateWord(row.last.state) }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ lastStamp(row.last) }}
            </UiText>
          </Row>
        </UiLink>
        <UiText
          v-else
          size="sm"
          tone="muted"
        >
          Never run
        </UiText>
      </template>
      <template #cell:actions="{ row }">
        <Row
          justify="end"
          align="center"
          gap="2"
        >
          <!-- Run now's result, in its own row: starting, started, or the error until the next press. -->
          <UiText
            v-if="starting === row.name"
            size="xs"
            tone="muted"
            role="status"
            data-testid="automation-run-state"
          >
            Starting…
          </UiText>
          <UiText
            v-else-if="ran[row.name] && ran[row.name].started"
            size="xs"
            tone="done"
            role="status"
            data-testid="automation-run-state"
          >
            Started ✓
          </UiText>
          <UiText
            v-else-if="ran[row.name] && ran[row.name].error"
            :id="`automation-run-error-${ row.name }`"
            size="xs"
            tone="error"
            role="alert"
            data-testid="automation-run-error"
          >
            Not started: {{ ran[row.name].error }}
          </UiText>
          <UiMenu
            :items="rowMenu(row)"
            :aria-label="`Actions for ${ row.name }`"
            :aria-describedby="ran[row.name] && ran[row.name].error ? `automation-run-error-${ row.name }` : undefined"
            data-testid="automation-actions"
            @select="onRowMenu(row, $event)"
          >
            <template #trigger>
              <UiIcon
                name="icon-actions"
                size="sm"
              />
            </template>
          </UiMenu>
        </Row>
      </template>
    </UiTable>

    <UiModal
      v-if="open"
      size="wide"
      :title="open.def.name"
      :subtitle="`${ KIND_WORDS[open.kind] } · ${ open.triggers.join(' · ') }`"
      @close="open = null"
    >
      <Box
        pad="4"
        scroll="both"
        data-testid="agent-history-modal"
      >
        <Stack gap="3">
          <UiText
            v-if="open.def.description"
            as="p"
            size="sm"
          >
            {{ open.def.description }}
          </UiText>
          <UiText
            v-if="hasApiTrigger(open.def)"
            as="p"
            size="sm"
            tone="muted"
          >
            From inside the cluster: <UiCode>POST {{ apiUrl(open.def) }}</UiCode>
          </UiText>

          <Section
            level="4"
            title="Runs"
            :count="open.runs ? open.runs.length : '…'"
            gap="3"
          >
            <UiTable
              :headers="runHeaders"
              :rows="runRows"
              :loading="!open.runs"
              empty="Never run."
            >
              <template #cell:state="{ row }">
                <Row
                  gap="2"
                  align="center"
                >
                  <UiDot
                    :tone="runStateTone(row.run.state)"
                    :pulse="row.run.state === 'running' || row.run.state === 'starting'"
                  />
                  <UiText
                    size="xs"
                    weight="semibold"
                    :tone="runStateTone(row.run.state)"
                  >
                    {{ row.state }}
                  </UiText>
                </Row>
              </template>
              <template #cell:when="{ row }">
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ row.when }}
                </UiText>
              </template>
              <template #cell:trigger="{ row }">
                <UiText
                  mono
                  size="xs"
                  tone="muted"
                  :title="row.run.event ? row.run.event.title : (row.run.context ? JSON.stringify(row.run.context) : '')"
                >
                  {{ row.trigger }}
                </UiText>
              </template>
              <template #cell:outcome="{ row }">
                <UiText
                  size="sm"
                  :tone="row.run.state === 'failed' ? 'error' : 'default'"
                  :title="row.outcome || row.run.note || ''"
                >
                  {{ row.outcome }}
                </UiText>
              </template>
              <template #cell:took="{ row }">
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ row.took }}
                </UiText>
              </template>
              <template #cell:log="{ row }">
                <UiLink
                  href="#"
                  data-testid="automation-run-row"
                  @click.prevent="runId = row.run.id"
                >
                  log
                </UiLink>
              </template>
            </UiTable>
          </Section>

          <Section
            level="4"
            title="Did not run on"
            :count="open.attempts.length"
            gap="3"
          >
            <EventOutcomes
              :rows="attemptRows"
              empty="Every event it listens to has run it."
            />
          </Section>

          <Divider />
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiButton
              variant="tertiary"
              size="small"
              @click="$router.push(editTo(open.def.name))"
            >
              Edit
            </UiButton>
            <Spacer />
            <UiButton
              variant="tertiary"
              size="small"
              @click="removing = open.def"
            >
              Delete
            </UiButton>
          </Row>
        </Stack>
      </Box>
    </UiModal>

    <UiModal
      v-if="runId"
      size="wide"
      title="Run"
      @close="runId = ''"
    >
      <RunLog :run-id="runId" />
    </UiModal>

    <UiDialog
      v-if="removing"
      :title="`Delete the automation ${ removing.name }?`"
      message="Its definition, its run history and the output of its runs go; the conversations and workspaces it made stay."
      confirm-label="Delete"
      danger
      @confirm="reallyRemove"
      @cancel="removing = null"
    />
  </Stack>
</template>
