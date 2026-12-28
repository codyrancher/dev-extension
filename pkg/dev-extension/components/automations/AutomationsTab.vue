<script>
/**
 * The automations, as a table like every other list here (cards on a phone): what each is, what it does and when, how
 * its last run went, and what can be done to it. Its name opens the rest: every run, and every event that reached it
 * without running it, with the list or the constraint that stopped it.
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
  Stack,
  UiButton,
  UiCode,
  UiDialog,
  UiDot,
  UiEmptyState,
  UiLink,
  UiModal,
  UiTable,
  UiText,
} from '../../ui';
import AutomationAbout from './AutomationAbout.vue';
import AutomationActions from './AutomationActions.vue';
import AutomationName from './AutomationName.vue';
import EventOutcomes from './EventOutcomes.vue';
import LastRun from './LastRun.vue';
import { NarrowMixin } from '../../design/narrow';
import { narrowed } from '../../issue-table';
import {
  listAgents, listRuns, runAutomation, deleteAgent, saveAgent, skillOf, triggersOf, DEFS_PATH, defsOf
} from '../../agent-defs';
import { watch } from '../../events';
import { subscribeNow } from '../../now';
import { STATUS_PATH, duration, stamp } from '../../automations';
import {
  runLine, runNote, runSaid, triggerWords
} from '../../automation-words.mjs';
import { exitNote } from '../../dev-api/automation-rules.mjs';
import { RUN_LIVE_STATES } from '../../automation-run-state.mjs';
import { room, takeOut, watchRoom } from '../../room';
import { ROOM_RUN } from '../../room-words.mjs';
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
    name: 'actions', label: '', align: 'right', width: 120
  },
];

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
    Stack,
    UiButton,
    UiCode,
    UiDialog,
    UiDot,
    UiEmptyState,
    UiLink,
    UiModal,
    UiTable,
    UiText,
    AutomationAbout,
    AutomationActions,
    AutomationName,
    EventOutcomes,
    LastRun,
  },

  mixins: [NarrowMixin],

  emits: ['run'],

  data() {
    return {
      HEADERS,
      agents:   [],
      status:   { runs: {}, attempts: {} },
      /** The definitions were read once: until then there is no saying there are none. */
      loaded:   false,
      /** The first read failed, and nothing has arrived since. */
      failed:   false,
      now:      Date.now(),
      /** The automation whose runs are open: its name, and every run once read. */
      open:     null,
      /** What the last press on an automation came to, by name, said in its own row (AutomationActions). */
      said:     {},
      removing: null,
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

    // A run that starts or ends while its automation is open is in the list at once.
    'openRow.last'(now, was) {
      if (this.open?.runs && now && `${ now.id } ${ now.state }` !== `${ was?.id } ${ was?.state }`) {
        this.readRuns();
      }
    },
  },

  computed: {
    /** No team set, once dev-api has said so: not while the status is still on its way. */
    teamUnset() {
      return Array.isArray(this.status?.team) && !this.status.team.length;
    },

    /** The open automation as it is now; none once it is deleted, here or anywhere else. */
    openRow() {
      return this.open ? this.rows.find((row) => row.name === this.open.name) || null : null;
    },

    runHeaders() {
      return this.narrow ? narrowed(RUN_HEADERS, NARROW_RUN) : RUN_HEADERS;
    },

    /** The open automation's runs, as rows: each run's own words for the columns above. */
    runRows() {
      return (this.open?.runs || []).map((run) => ({ run, said: runSaid(run, this.runLineOf(run)) })).map(({ run, said }) => ({
        key:     run.id,
        run,
        said,
        state:   said.word,
        when:    stamp(run.startedAt),
        trigger: this.runTrigger(run),
        outcome: this.runOutcome(run),
        took:    duration(run),
      }));
    },

    /** The events that reached the open automation without running it, for EventOutcomes. */
    attemptRows() {
      return (this.openRow?.attempts || []).slice(0, ATTEMPTS_SHOWN).map((a) => ({
        key: a.event.id, at: a.at, name: a.event.name, subject: a.event.subject, outcome: a.outcome, condition: a.condition, reason: a.reason,
      }));
    },

    rows() {
      return this.agents.map((def) => {
        const runs = this.status.runs?.[def.name] || [];
        const inLine = runs.find((r) => this.runLineOf(r)) || null;
        const live = runs.filter((r) => RUN_LIVE_STATES.includes(r.state) && !this.runLineOf(r)).length;
        const last = runs[0] || null;
        const state = def.enabled === false ? 'Off' : live ? `${ live } running` : 'On';

        return {
          key:       def.name,
          name:      def.name,
          def,
          kind:      def.action === 'script' ? 'Script' : 'Agent',
          last,
          inLine,
          lastMs:    last ? Date.parse(last.startedAt) || 0 : 0,
          stateWord: state,
          stateTone: state === 'Off' ? 'muted' : live ? 'accent' : 'done',
          triggers:  triggerWords(triggersOf(def), def.tz),
          does:      this.doesWords(def),
          whatText:  `${ def.description || '' } ${ this.doesWords(def) }`,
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
        this.failed = false;
      }
    }, { every: 60000 });
    this.unwatch = watch(STATUS_PATH, (value) => {
      this.status = value || { runs: {}, attempts: {} };
    }, { every: 5000 });
    this.stopClock = subscribeNow(30_000, (t) => {
      this.now = t;
    });
    this.stopRoom = watchRoom();
  },

  beforeUnmount() {
    this.stopDefs?.();
    this.unwatch?.();
    this.stopClock?.();
    this.stopRoom?.();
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
      this.failed = false;
      try {
        this.agents = await listAgents();
        this.loaded = true;
      } catch {
        this.failed = !this.loaded;
      }
    },

    /** What it does, in a phrase: the skill or the start of the prompt, or the script's first meaningful line. */
    doesWords(def) {
      const short = (text) => (text.length > 70 ? `${ text.slice(0, 70) }…` : text);

      if (def.action === 'script') {
        return short(String(def.script || '')
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l && !l.startsWith('#') && !/^set\s+-[a-zA-Z]+(\s|$)/.test(l) && !/^set\s+-o\s+/.test(l)) || 'Script automation');
      }
      const skill = skillOf(def.prompt);

      return skill ? `/${ skill }` : short(def.prompt || '');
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

    /** Say in an automation's own row what a press came to; nothing takes it off again. */
    say(name, said = null) {
      this.said = { ...this.said, [name]: said };
    },

    async run({ name }) {
      this.say(name, { tone: 'muted', text: 'Starting…' });
      try {
        const run = await runAutomation(name, { trigger: 'manual' });
        // In line, its own words say so: the run's here, and its log's.
        const started = run?.line ? { tone: 'waiting', text: ROOM_RUN } : { tone: 'done', text: 'Started ✓' };

        this.say(name, started);
        setTimeout(() => {
          if (this.said[name]?.text === started.text) {
            this.say(name);
          }
        }, 2000);
        if (run?.id) {
          this.$emit('run', run.id);
        }
      } catch (e) {
        this.say(name, { tone: 'error', text: `Not started: ${ e.message || e }` });
      }
    },

    /** The team is edited on Settings, with the rest of what you set up once. */
    teamTo() {
      return { name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: '#team' };
    },

    onPick(row, id) {
      if (id === 'run') {
        this.run(row);
      } else if (id === 'take-out') {
        this.takeRunOut(row);
      } else if (id === 'edit') {
        this.$router.push(this.editTo(row.name));
      } else if (id === 'toggle') {
        this.setEnabled(row, row.def.enabled === false);
      } else if (id === 'delete') {
        this.removing = row.def;
      }
    },

    /** What a run waits in line as, at its place now, or null. */
    runLineOf(run) {
      return runLine(run, room.state === 'read' ? room.capacity : null);
    },

    /** Its waiting run out of line: the run then says so itself, as one that was skipped. */
    async takeRunOut({ name, inLine }) {
      const line = this.runLineOf(inLine);

      if (!line) {
        return;
      }
      this.say(name, { tone: 'muted', text: 'Taking it out of line…' });
      try {
        await takeOut([line.id]);
        await this.refresh();
        if (this.open?.name === name) {
          await this.readRuns();
        }
        this.say(name);
      } catch (e) {
        this.say(name, { tone: 'error', text: `Not taken out of line: ${ e.message || e }` });
      }
    },

    /** On or off, saved back as it is otherwise; an automation that is off listens to nothing. */
    async setEnabled({ name, def }, enabled) {
      this.say(name, { tone: 'muted', text: enabled ? 'Enabling…' : 'Disabling…' });
      try {
        await saveAgent({ ...def, enabled });
        await this.refresh();
        this.say(name);
      } catch (e) {
        this.say(name, { tone: 'error', text: `Not ${ enabled ? 'enabled' : 'disabled' }: ${ e.message || e }` });
      }
    },

    show(row) {
      this.open = { name: row.name, runs: null, failed: false };

      return this.readRuns();
    },

    /** The open automation's runs, all of them; a list already drawn stands while it is read again, or when that fails. */
    async readRuns() {
      const open = this.open;

      open.failed = false;
      try {
        open.runs = await listRuns(open.name);
      } catch {
        open.failed = !open.runs;
      }
    },

    async reallyRemove() {
      const { name } = this.removing;

      this.removing = null;
      this.say(name, { tone: 'muted', text: 'Deleting…' });
      try {
        await deleteAgent(name);
        await this.refresh();
        this.say(name);
      } catch (e) {
        this.say(name, { tone: 'error', text: `Not deleted: ${ e.message || e }` });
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

      return [exit, run.result || runNote(run, this.runLineOf(run)) || (run.workspace ? `in ${ run.workspace }` : '')].filter(Boolean).join(' · ');
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="automations-list"
  >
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

    <UiEmptyState
      v-if="failed"
      state="error"
      title="Your automations could not be read."
      data-testid="automations-unread"
    >
      <template #actions>
        <UiButton
          variant="secondary"
          @click="refresh"
        >
          Try again
        </UiButton>
      </template>
    </UiEmptyState>
    <Stack
      v-else-if="!teamUnset && narrow && rows.length"
      gap="3"
      data-testid="automations-mobile-list"
    >
      <Card
        v-for="row in rows"
        :key="row.key"
        tone="plain"
      >
        <Stack gap="3">
          <Row
            gap="2"
            align="center"
          >
            <UiDot
              :tone="row.stateTone"
              :pulse="row.stateTone === 'accent'"
            />
            <AutomationName
              :row="row"
              @open="show(row)"
            />
          </Row>
          <AutomationAbout :row="row" />
          <Divider />
          <LastRun
            :run="row.last"
            :now="now"
            labeled
            @open="$emit('run', $event)"
          />
          <AutomationActions
            :row="row"
            :said="said[row.name]"
            block
            @pick="onPick(row, $event)"
          />
        </Stack>
      </Card>
    </Stack>

    <UiTable
      v-else-if="!teamUnset"
      :headers="HEADERS"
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
            :tone="row.stateTone"
            :pulse="row.stateTone === 'accent'"
          />
          <UiText
            size="xs"
            :tone="row.stateTone"
          >
            {{ row.stateWord }}
          </UiText>
        </Row>
      </template>
      <template #cell:name="{ row }">
        <Row
          gap="2"
          align="center"
          wrap
        >
          <AutomationName
            :row="row"
            @open="show(row)"
          />
        </Row>
      </template>
      <template #cell:what="{ row }">
        <AutomationAbout :row="row" />
      </template>
      <template #cell:last="{ row }">
        <LastRun
          :run="row.last"
          :now="now"
          @open="$emit('run', $event)"
        />
      </template>
      <template #cell:actions="{ row }">
        <AutomationActions
          :row="row"
          :said="said[row.name]"
          @pick="onPick(row, $event)"
        />
      </template>
    </UiTable>

    <UiModal
      v-if="openRow"
      size="wide"
      :title="openRow.name"
      :subtitle="`${ openRow.kind } · ${ openRow.triggers.join(' · ') }`"
      @close="open = null"
    >
      <Box
        pad="4"
        scroll="both"
        data-testid="agent-history-modal"
      >
        <Stack gap="3">
          <UiText
            v-if="openRow.def.description"
            as="p"
            size="sm"
          >
            {{ openRow.def.description }}
          </UiText>
          <UiText
            v-if="hasApiTrigger(openRow.def)"
            as="p"
            size="sm"
            tone="muted"
          >
            From inside the cluster: <UiCode>POST {{ apiUrl(openRow.def) }}</UiCode>
          </UiText>

          <Section
            level="4"
            title="Runs"
            :count="open.runs ? open.runs.length : '…'"
            gap="3"
          >
            <UiText
              v-if="open.failed"
              size="sm"
              tone="muted"
            >
              Its runs could not be read.
              <UiButton
                variant="link"
                size="small"
                @click="readRuns"
              >
                Try again
              </UiButton>
            </UiText>
            <UiTable
              v-else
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
                    :tone="row.said.tone"
                    :pulse="row.said.tone !== 'waiting' && (row.run.state === 'running' || row.run.state === 'starting')"
                  />
                  <UiText
                    size="xs"
                    weight="semibold"
                    :tone="row.said.tone"
                  >
                    {{ row.said.word }}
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
                  @click.prevent="$emit('run', row.run.id)"
                >
                  log
                </UiLink>
              </template>
            </UiTable>
          </Section>

          <Section
            level="4"
            title="Did not run on"
            :count="attemptRows.length"
            gap="3"
          >
            <EventOutcomes
              :rows="attemptRows"
              empty="Every event it listens to has run it."
            />
          </Section>

          <Divider />
          <AutomationActions
            :row="openRow"
            :said="said[openRow.name]"
            :block="narrow"
            @pick="onPick(openRow, $event)"
          />
        </Stack>
      </Box>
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
