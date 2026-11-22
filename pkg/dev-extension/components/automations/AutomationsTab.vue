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
import { Banner } from '@components/Banner';
import { RcButton } from '@components/RcButton';
import DevDialog from '../DevDialog.vue';
import DevModal from '../DevModal.vue';
import RunLog from './RunLog.vue';
import EventOutcomes from './EventOutcomes.vue';
import DevTable from '../ui/DevTable.vue';
import SMenu from '../ui/SMenu.vue';
import Section from '../../design/Section.vue';
import '../../design/studio';
import { NarrowMixin } from '../../design/narrow';
import { narrowed } from '../../issue-table';
import {
  listAgents, listRuns, runAutomation, deleteAgent, saveAgent, skillOf, triggersOf, DEFS_PATH, defsOf
} from '../../agent-defs';
import { watch } from '../../events';
import { STATUS_PATH, duration, stamp } from '../../automations';
import { exitNote } from '../../dev-api/automation-rules.mjs';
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
    DevTable, Banner, RcButton, DevDialog, DevModal, EventOutcomes, RunLog, SMenu, Section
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
      removing: null,
      starting: '',
      /** The automation being switched on or off, while that is saved. */
      toggling: '',
      KIND_WORDS,
    };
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
        state:   run.state === 'requested' ? 'queued' : run.state,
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
        const live = runs.filter((r) => ['requested', 'starting', 'running', 'waiting'].includes(r.state)).length;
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
      this.starting = row.name;
      this.error = '';
      try {
        const run = await runAutomation(row.name, { trigger: 'manual' });

        this.runId = run?.id || '';
      } catch (e) {
        this.error = e.message || String(e);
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
  },
};
</script>

<template>
  <div
    class="autos"
    data-testid="automations-list"
  >
    <Banner
      v-if="error"
      color="error"
      :label="error"
      :closable="true"
      @close="error = ''"
    />

    <!--
      Automations start agents for your team's work ($TEAM to a script), so until there is a team
      there is nothing here to run: the banner says what to do, in place of the list.
    -->
    <Banner
      v-if="teamUnset"
      color="info"
      data-testid="automation-team"
    >
      <span>
        Set your team before using automations: they start an agent for the work of the people on it.
        <router-link
          :to="teamTo()"
          data-testid="automation-team-edit"
        >Set your team in Settings</router-link>
      </span>
    </Banner>

    <DevTable
      v-if="!teamUnset"
      :headers="headers"
      :rows="rows"
      :search="rows.length > 8"
      :rows-per-page="20"
      :loading="!loaded"
      default-sort-by="name"
      empty="No automations yet. A review that starts when you are asked for one, a script that posts somewhere when a workspace reaches Merged, a check every morning: each is one automation."
    >
      <template #cell:state="{ row }">
        <span
          class="autos__state"
          :class="`autos__state--${ row.stateWord }`"
        >
          <span class="autos__dot" />
          {{ row.stateWord === 'running' ? `${ row.live } running` : row.stateWord }}
        </span>
      </template>
      <template #cell:name="{ row }">
        <a
          href="#"
          class="autos__name"
          :data-testid="`agent-card-${ row.name }`"
          @click.prevent="show(row)"
        >{{ row.name }}</a>
        <span
          class="autos__kind"
          :class="`autos__kind--${ row.kind }`"
        >{{ KIND_WORDS[row.kind] }}</span>
      </template>
      <template #cell:what="{ row }">
        <div class="autos__what">
          <span
            v-if="row.def.description"
            class="autos__summary"
          >{{ row.def.description }}</span>
          <span
            v-else
            class="autos__does"
          >{{ row.does }}</span>
          <span
            v-for="w in row.triggers"
            :key="w"
            class="autos__when"
          >{{ w }}</span>
        </div>
      </template>
      <template #cell:last="{ row }">
        <a
          v-if="row.last"
          href="#"
          class="autos__last"
          :class="`autos__last--${ row.last.state }`"
          :title="lastNote(row.last)"
          @click.prevent="runId = row.last.id"
        >
          <span class="autos__last-top">
            <span class="autos__last-state">{{ row.last.state === 'requested' ? 'queued' : row.last.state }}</span>
            <span class="autos__last-time">{{ lastStamp(row.last) }}</span>
          </span>
          <span
            v-if="lastNote(row.last)"
            class="autos__last-note"
          >{{ lastNote(row.last) }}</span>
        </a>
        <span
          v-else
          class="text-muted"
        >Never run</span>
      </template>
      <template #cell:actions="{ row }">
        <div class="autos__actions">
          <SMenu
            :items="rowMenu(row)"
            :aria-label="`Actions for ${ row.name }`"
            data-testid="automation-actions"
            @select="onRowMenu(row, $event)"
          >
            <template #trigger>
              <i class="icon icon-actions" />
            </template>
          </SMenu>
        </div>
      </template>
    </DevTable>

    <DevModal
      v-if="open"
      size="wide"
      :title="open.def.name"
      :subtitle="`${ KIND_WORDS[open.kind] } · ${ open.triggers.join(' · ') }`"
      @close="open = null"
    >
      <div
        class="autos__detail"
        data-testid="agent-history-modal"
      >
        <p
          v-if="open.def.description"
          class="autos__desc"
        >
          {{ open.def.description }}
        </p>
        <p
          v-if="hasApiTrigger(open.def)"
          class="text-muted autos__api"
        >
          From inside the cluster: <code>POST {{ apiUrl(open.def) }}</code>
        </p>

        <Section
          level="4"
          title="Runs"
          :count="open.runs ? open.runs.length : '…'"
          gap="3"
        >
          <DevTable
            :headers="runHeaders"
            :rows="runRows"
            :loading="!open.runs"
            empty="Never run."
          >
            <template #cell:state="{ row }">
              <span
                class="autos__run"
                :class="`autos__run--${ row.run.state }`"
              >
                <span class="autos__dot" />
                {{ row.state }}
              </span>
            </template>
            <template #cell:when="{ row }">
              <span class="autos__run-when">{{ row.when }}</span>
            </template>
            <template #cell:trigger="{ row }">
              <span
                class="autos__run-trigger"
                :title="row.run.event ? row.run.event.title : (row.run.context ? JSON.stringify(row.run.context) : '')"
              >{{ row.trigger }}</span>
            </template>
            <template #cell:outcome="{ row }">
              <span
                :class="{ 'autos__run-failed': row.run.state === 'failed' }"
                :title="row.outcome || row.run.note || ''"
              >{{ row.outcome }}</span>
            </template>
            <template #cell:took="{ row }">
              <span class="autos__run-when">{{ row.took }}</span>
            </template>
            <template #cell:log="{ row }">
              <a
                href="#"
                data-testid="automation-run-row"
                @click.prevent="runId = row.run.id"
              >log</a>
            </template>
          </DevTable>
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

        <div class="autos__detail-actions">
          <RcButton
            variant="tertiary"
            size="small"
            @click="$router.push(editTo(open.def.name))"
          >
            Edit
          </RcButton>
          <RcButton
            variant="tertiary"
            size="small"
            class="autos__delete"
            @click="removing = open.def"
          >
            Delete
          </RcButton>
        </div>
      </div>
    </DevModal>

    <DevModal
      v-if="runId"
      size="wide"
      title="Run"
      @close="runId = ''"
    >
      <RunLog :run-id="runId" />
    </DevModal>

    <DevDialog
      v-if="removing"
      :title="`Delete the automation ${ removing.name }?`"
      message="Its definition, its run history and the output of its runs go; the conversations and workspaces it made stay."
      confirm-label="Delete"
      danger
      @confirm="reallyRemove"
      @cancel="removing = null"
    />
  </div>
</template>

<style lang="scss" scoped>
.autos {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);


  &__state {
    display:        inline-flex;
    align-items:    center;
    gap:            var(--dev-space-2);
    font-size:      12px;
    text-transform: capitalize;
    color:          var(--muted);

    &--running { color: var(--dev-accent); }
    &--on { color: var(--success); }
  }

  &__dot {
    width:         8px;
    height:        8px;
    border-radius: 50%;
    background:    currentColor;
  }

  &__state--running &__dot { animation: autos-pulse 1.4s infinite ease-in-out; }

  &__name { font-family: monospace; font-weight: 600; margin-right: var(--dev-space-2); }

  &__kind {
    display:        inline-block;
    padding:        0 6px;
    border:         1px solid var(--border);
    border-radius:  var(--r-sm, 4px);
    font-size:      10px;
    font-weight:    600;
    line-height:    16px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--muted);

    &--agent, &--review { color: var(--dev-accent); border-color: color-mix(in srgb, var(--dev-accent) 50%, var(--border)); }
  }

  &__what {
    display:        flex;
    flex-direction: column;
    gap:            3px;
    min-width:      0;
  }

  &__summary { line-height: 1.4; }
  &__does { font-family: monospace; font-size: 12px; overflow-wrap: anywhere; }
  &__when { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }

  &__last {
    display:         flex;
    flex-direction:  column;
    gap:             3px;
    min-width:       0;
    color:           var(--body-text);
    text-decoration: none;

    &:hover .autos__last-note,
    &:hover .autos__last-time { text-decoration: underline; }
  }

  &__last-top {
    display:     flex;
    align-items: baseline;
    gap:         var(--dev-space-2);
    white-space: nowrap;
  }

  &__last-state {
    font-size:      10px;
    font-weight:    600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--muted);
  }

  &__last-time {
    font-size:            12px;
    color:                var(--muted);
    font-variant-numeric: tabular-nums;
  }

  &__last-note {
    font-size:          12px;
    line-height:        1.35;
    color:              var(--body-text);
    display:            -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow:           hidden;
    overflow-wrap:      anywhere;
  }

  &__last--done &__last-state { color: var(--success); }
  &__last--failed &__last-state { color: var(--error); }
  &__last--running &__last-state, &__last--starting &__last-state { color: var(--dev-accent); }
  &__last--waiting &__last-state, &__last--requested &__last-state { color: var(--warning); }

  &__actions {
    display:         flex;
    justify-content: flex-end;

    // Rancher's row action button: a bordered square holding the three dots.
    :deep(.s-menu__trigger) {
      justify-content: center;
      width:           32px;
      height:          32px;
      padding:         0;
      border:          1px solid var(--border);
      border-radius:   var(--border-radius);
      color:           var(--body-text);

      &:hover, &.s-menu__trigger--open { border-color: var(--primary); color: var(--primary); }
    }
  }

  &__detail {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
    padding:        var(--dev-space-4);
    overflow:       auto;
  }

  &__desc, &__api { margin: 0; }
  &__api code { border: 0; padding: 0; }

  // A run's state, in the same dot-and-word the automation's own State column uses.
  &__run {
    display:        inline-flex;
    align-items:    center;
    gap:            var(--dev-space-2);
    font-size:      10px;
    font-weight:    600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--status-idle);

    &--running, &--starting { color: var(--status-working); }
    &--waiting, &--requested { color: var(--status-input); }
    &--done { color: var(--status-done); }
    &--failed { color: var(--status-error); }
  }

  &__run--running &__dot, &__run--starting &__dot { animation: autos-pulse 1.4s infinite ease-in-out; }

  &__run-when { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  &__run-trigger { color: var(--muted); font-family: monospace; font-size: 11px; overflow-wrap: anywhere; }
  &__run-failed { color: var(--error); }

  &__detail-actions {
    display:     flex;
    gap:         var(--dev-space-2);
    padding-top: var(--dev-space-3);
    border-top:  1px solid var(--border);
  }

  &__delete { margin-left: auto; color: var(--error); }
}

@keyframes autos-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

@media (max-width: 760px) {
  .autos :deep(table.sortable-table tbody tr) {
    position:    relative;
    align-items: center;
    gap:         4px 8px;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(1)) {
    padding: 0 !important;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(2)) {
    flex:        1 1 0 !important;
    min-width:   0;
    flex-wrap:   wrap;
    align-items: center;
    gap:         4px 6px;
    padding:     0 44px 0 0 !important;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(2) a.autos__name) {
    min-height:   32px !important;
    margin-right: 0;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(3)) {
    padding: 2px 0 !important;
  }

  .autos__what { width: 100%; }

  .autos :deep(table.sortable-table tbody td:nth-child(4)) {
    flex:        1 1 100% !important;
    align-items: baseline;
    margin-top:  4px;
    padding:     6px 0 0 !important;
    border-top:  1px solid var(--border) !important;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(4) a.autos__last) {
    flex:           1 1 0;
    min-width:      0;
    display:        flex !important;
    flex-direction: column;
    align-items:    flex-start;
    min-height:     0 !important;
    padding:        2px 0;
  }

  /* Place the single overflow menu trigger in the card's top-right corner instead of a full-width footer row. */
  .autos :deep(table.sortable-table tbody td:nth-child(5)) {
    position:   absolute;
    top:        10px;
    right:      10px;
    flex:       0 0 auto !important;
    width:      auto !important;
    margin:     0 !important;
    padding:    0 !important;
    border-top: 0 !important;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(5) .autos__actions) {
    width:           auto !important;
    justify-content: flex-end !important;
  }

  .autos :deep(table.sortable-table tbody td:nth-child(5) .s-menu__trigger) {
    width:      36px !important;
    height:     36px !important;
    min-width:  36px !important;
    min-height: 36px !important;
  }

  .autos__detail-actions { flex-wrap: wrap; }
  .autos__delete { margin-left: 0; }
}
</style>
