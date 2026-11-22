<script>
// Making or changing an automation: what it does - an agent conversation or a script - and what
// sets it off. dev-api runs it (agent-defs.ts says how); constraints on an event trigger are tried
// here, in the browser, against the events already recorded, before anything is saved.
import { Banner } from '@components/Banner';
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import { Checkbox } from '@components/Form/Checkbox';
import { RcButton } from '@components/RcButton';
import DevModal from '../components/DevModal.vue';
import ScriptEditor from '../components/ScriptEditor.vue';
import Page from '../design/Page.vue';
import Section from '../design/Section.vue';
import Card from '../design/Card.vue';
import Stack from '../design/Stack.vue';
import EventOutcomes from '../components/automations/EventOutcomes.vue';
import {
  getAgent, saveAgent, validName, cronValid, CRON_PRESETS, triggersOf, compileFilter, filterError, PROMPT_KEYS
} from '../agent-defs';
import { devFetch, clusterBase, readRegistrarDoc } from '../api';
import { listSkills, readSkill } from '../skills';
import { EVENT_NAMES as PINNED_EVENT_NAMES } from '../dev-api/automation-events.mjs';
import { WORKSPACE_COST_EVENT } from '../dev-api/workspace-cost-events.mjs';

// The names each source emits: automation-events.mjs's, whose bytes step B4c pins, and the ones kept
// beside it since (workspace-cost-events.mjs). Only until dev-api's events answer has said its own list,
// which also has every name it has recorded (automation-event-names.mjs).
const EVENT_NAMES = { ...PINNED_EVENT_NAMES, workspace: [...PINNED_EVENT_NAMES.workspace, WORKSPACE_COST_EVENT] };
import {
  conditionLines, nameMatches, SCRIPT_TIMEOUT_S, SCRIPT_TIMEOUT_MAX_S
} from '../dev-api/automation-rules.mjs';
import {
  recentEvents, tryDefinition, readTeam, readEventNames
} from '../automations';
import {
  DEV_PRODUCT, BLANK_CLUSTER, AGENTS_ROUTE, DEV_API_IN_CLUSTER
} from '../config/constants';

import {
  REVIEW_NEW_COMMITS_SCRIPT, REVIEW_NEW_COMMITS_CONDITION, REVIEW_PR_SCRIPT, REVIEW_PR_CONDITION, ADDRESS_FEEDBACK_SCRIPT, ADDRESS_FEEDBACK_CONDITION, FIX_ASSIGNED_SCRIPT, FIX_ASSIGNED_CONDITION
} from '../automation-scripts.mjs';

const SCRIPT_EXAMPLE_STAGE = `# $EVENT_WORKSPACE reached $(jq -r .payload.toLabel "$EVENT_FILE").
echo "$EVENT_WORKSPACE: $EVENT_TITLE"`;

const SCRIPT_EXAMPLE = `# The event is on stdin as JSON, and in $EVENT_FILE.
# $EVENT_NAME, $EVENT_SUBJECT, $EVENT_URL, $EVENT_WORKSPACE and $EVENT_ACTOR are set,
# and $TEAM is your team's GitHub logins (the Automations page's Team), space-separated.
echo "$EVENT_NAME on $EVENT_SUBJECT"
jq -r '.payload.comment.body // empty' < "$EVENT_FILE"`;

/**
 * Ready-made starts, offered as "Start from" when a new automation is made. The review one is the
 * one asked for: every pull request you are asked to review, reviewed the way the Review button
 * does it (a script asking dev-api, REVIEW_PR_SCRIPT), narrowed to the repositories and the
 * people you name.
 */
const TEMPLATES = {
  'review-requests': {
    label: "Review PRs I'm asked to review",
    def: {
      name: 'review-requests', description: 'Reviews each pull request I am asked to review, the first time and once it is ready - what My Work\'s Review button does.', action: 'script', script: REVIEW_PR_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.review-requested, pr.ready-for-review', repos: 'rancher/dashboard', authors: '', condition: REVIEW_PR_CONDITION,
    },
  },
  // A second pass: the commits pushed since my review, when I am asked to review again.
  'review-new-commits': {
    label: "Review new commits when I'm asked again",
    def: {
      name: 'review-new-commits', description: 'Reviews the new commits on a pull request I reviewed before, when I am asked to review it again or the push dismissed my review - the workspace\'s "Review the new commits" button.', action: 'script', script: REVIEW_NEW_COMMITS_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.review-requested, pr.pushed', repos: '', authors: '', condition: REVIEW_NEW_COMMITS_CONDITION,
    },
  },
  // My side of a review: the changes asked for, addressed in the workspace the PR came from.
  'address-feedback': {
    label: 'Address feedback when a review asks for changes',
    def: {
      name: 'address-feedback', description: 'Addresses the feedback when a review asks for changes on a pull request of mine - the developer workspace\'s "Address the feedback" button.', action: 'script', script: ADDRESS_FEEDBACK_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.reviewed', repos: '', authors: '', condition: ADDRESS_FEEDBACK_CONDITION,
    },
  },
  // An issue assigned to me: its workspace made and the fix started, as My Work's "Start fix" does.
  'fix-when-assigned': {
    label: "Fix issues I'm assigned",
    def: {
      name: 'fix-when-assigned', description: 'Starts the fix of each issue I am assigned - what My Work\'s "Start fix" does: the issue\'s workspace, and a Fix #N conversation with the fix as its first message.', action: 'script', script: FIX_ASSIGNED_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'issue.assigned', repos: '', authors: '', condition: FIX_ASSIGNED_CONDITION,
    },
  },
  'stage-script': {
    label: 'Run a script when a workspace changes stage',
    def: {
      name: 'stage-merged', description: 'Runs a script when a workspace reaches Merged.', action: 'script', script: SCRIPT_EXAMPLE_STAGE,
    },
    evt: {
      source: 'workspace', names: 'stage.changed', repos: '', authors: '', condition: "p.to === 'merged'",
    },
  },
};

const SOURCE_LABELS = { github: 'GitHub', workspace: 'Workspaces', kubernetes: 'Kubernetes' };

const EVENTS = [
  { value: 'any', label: 'any change' }, { value: 'created', label: 'created' }, { value: 'updated', label: 'updated' }, { value: 'deleted', label: 'deleted' },
];

export default {
  name: 'AgentEdit',

  components: {
    Banner, AsyncButton, LabeledSelect, LabeledInput, Checkbox, RcButton, DevModal, Page, Section, Card, Stack, ScriptEditor, EventOutcomes
  },

  data() {
    return {
      // The skills' names, from codyrancher/ai-skills-priv through dev-api: not in this bundle.
      skillNames: [],
      /** What the Authors and Repositories dropdowns offer: the team, and the workspaces' repositories. */
      teamLogins:     [],
      workspaceRepos: [],
      /** What is being typed into the Events dropdown: a typed name is kept only when it is a wildcard. */
      nameSearch:     '',
      /** dev-api's event names by source, once it has said them (readEventNames). */
      liveNames:      {},
      def: {
        name:        '',
        description: '',
        action:      'agent',
        prompt:      '',
        script:      '',
        timeoutSec:  SCRIPT_TIMEOUT_S,
        enabled:     true,
      },
      // The triggers, as a form: by hand is always there; the rest are ticked on.
      on:       {
        cron: false, api: false, resource: false, event: false
      },
      /** The event trigger: names as typed, comma-separated, and the constraints. */
      evt:      {
        source: 'github', names: 'pr.*', repos: '', authors: '', condition: '!p.self'
      },
      /** What trying the constraints against recorded events found, or null. */
      triedEvents: null,
      trying:   false,
      SCRIPT_EXAMPLE,
      SCRIPT_TIMEOUT_MAX_S,
      tz:       Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      cron:     '0 9 * * 1-5',
      resource: {
        type: '', namespace: '', event: 'any', filter: '', edge: true,
      },
      /** What a Test of the filter found, or null. */
      tried:    null,
      PROMPT_KEYS,
      editing:  false,
      /** The template a new automation was started from; '' for a blank one. */
      startedFrom: '',
      error:    '',
      /** The skill whose definition is open, or null. */
      doc:      null,
      /** Which suggestion Tab would take. */
      cursor:   0,
      CRON_PRESETS,
      EVENTS,
    };
  },

  computed: {
    /** "Start from", for a new automation: a blank one, or one of the ready-made ones. */
    templateOptions() {
      return [{ value: '', label: 'Blank' }, ...Object.entries(TEMPLATES).map(([value, t]) => ({ value, label: t.label }))];
    },

    /** The skills the agents carry, by name. */
    skills() {
      return this.skillNames;
    },

    /** The `/name` the prompt opens with, if it opens with one. */
    command() {
      return (/^\s*\/([a-z0-9-]+)/i.exec(this.def.prompt) || [])[1] || '';
    },

    /** Whether the prompt is still just that word, with nothing after it. */
    typing() {
      return /^\s*\/[a-z0-9-]*$/i.test(this.def.prompt);
    },

    known() {
      return !!this.command && this.skills.includes(this.command);
    },

    /** Typeahead: the skills the word so far could become, while it is being typed. */
    suggestions() {
      if (!this.typing || !/^\s*\//.test(this.def.prompt)) {
        return [];
      }
      const word = this.command.toLowerCase();

      return this.skills.filter((s) => s.startsWith(word) && s !== word).slice(0, 8);
    },

    apiUrl() {
      return `${ DEV_API_IN_CLUSTER }/agents/${ this.def.name || '<name>' }/trigger`;
    },

    problems() {
      const out = [];

      if (!validName(this.def.name)) {
        out.push('The name is lowercase letters, digits and dashes.');
      }
      if (this.def.action === 'script' && !this.def.script.trim()) {
        out.push('Write the script it runs.');
      }
      if (this.def.action === 'agent' && !this.def.prompt.trim()) {
        out.push('Say what the conversation should open with.');
      }
      if (this.on.event && this.eventProblem) {
        out.push(this.eventProblem);
      }
      if (this.on.event && this.sourceMismatch) {
        out.push(this.sourceMismatch);
      }
      if (this.on.cron && !cronValid(this.cron)) {
        out.push('The schedule is five cron fields: minute hour day month weekday.');
      }
      if (this.on.resource && !this.resource.type.trim()) {
        out.push('Say which resource type sets it off.');
      }
      if (this.on.resource && this.filterProblem) {
        out.push(`The filter does not compile: ${ this.filterProblem }`);
      }

      return out;
    },

    filterProblem() {
      return filterError(this.resource.filter);
    },

    /** The event names as a list, from what was typed. */
    eventNames() {
      return this.evt.names.split(/[,\s]+/).map((n) => n.trim()).filter(Boolean);
    },

    /**
     * Every name either source has, offered by the Events dropdown whatever From says: picking one
     * from the other source widens From (pickedNames), rather than the name being nowhere to find.
     */
    knownNames() {
      return Object.values(this.namesBySource).flat();
    },

    /** The built-in names, with every name dev-api says each source has added under it. */
    namesBySource() {
      const out = {};

      for (const [source, names] of [...Object.entries(EVENT_NAMES), ...Object.entries(this.liveNames || {})]) {
        out[source] = [...new Set([...(out[source] || []), ...(names || [])])];
      }

      return out;
    },

    /** From's choices: GitHub, Workspaces and Either, and Kubernetes once a resource trigger has recorded an event. */
    sourceOptions() {
      return [
        { value: 'github', label: SOURCE_LABELS.github },
        { value: 'workspace', label: SOURCE_LABELS.workspace },
        ...(this.namesBySource.kubernetes?.length || this.evt.source === 'kubernetes' ? [{ value: 'kubernetes', label: SOURCE_LABELS.kubernetes }] : []),
        { value: '', label: 'Either' },
      ];
    },

    /** A name picked that the source in From never sends, so the trigger could never fire on it. */
    sourceMismatch() {
      const from = this.evt.source;
      const other = from && this.eventNames.find((n) => this.sourceOf(n) && this.sourceOf(n) !== from);

      return other ? `${ other } is a ${ SOURCE_LABELS[this.sourceOf(other)] || this.sourceOf(other) } event, and From is ${ SOURCE_LABELS[from] || from } only.` : '';
    },

    /*
     * The three lists as the dropdowns hold them. The form keeps each as the comma-separated text it
     * always was, so the templates, a definition read back and the draft are unchanged.
     */
    pickedNames: {
      get() {
        return this.eventNames;
      },
      set(names) {
        const list = this.listOf((names || []).join(','));
        const from = this.evt.source;
        const needed = new Set(list.map((n) => this.sourceOf(n)).filter(Boolean));

        // A name from the other source widens From: to that source when it is the only one picked,
        // else to Either.
        if (from && [...needed].some((src) => src !== from)) {
          this.evt.source = needed.size > 1 ? '' : [...needed][0];
        }
        this.evt.names = list.join(', ');
      },
    },

    pickedRepos: {
      get() {
        return this.listOf(this.evt.repos);
      },
      set(repos) {
        this.evt.repos = this.listOf((repos || []).join(',')).join(', ');
      },
    },

    pickedAuthors: {
      get() {
        return this.listOf(this.evt.authors).map((a) => a.replace(/^@/, ''));
      },
      set(authors) {
        this.evt.authors = this.listOf((authors || []).join(',')).map((a) => a.replace(/^@/, '')).join(', ');
      },
    },

    /** The repositories the workspaces are in, and any already named here that none is. */
    repoOptions() {
      return [...new Set([...this.workspaceRepos, ...this.pickedRepos])].sort((a, b) => a.localeCompare(b));
    },

    /** The team, whose work most automations are for, and anyone already named here. */
    authorOptions() {
      return [...new Set([...this.teamLogins, ...this.pickedAuthors])].sort((a, b) => a.localeCompare(b));
    },

    /** A constraint that will not even parse, said before it is saved. */
    eventProblem() {
      for (const line of conditionLines(this.evt.condition)) {
        const problem = filterError(line);

        if (problem) {
          return `The constraint ${ line } does not parse: ${ problem }`;
        }
      }

      return '';
    },

    /** The definition as the form has it now, for trying and for saving. */
    draft() {
      const triggers = [{ type: 'manual' }];

      if (this.on.cron) {
        triggers.push({ type: 'cron', cron: this.cron.trim() });
      }
      if (this.on.api) {
        triggers.push({ type: 'api' });
      }
      if (this.on.resource) {
        triggers.push({
          type:     'resource',
          resource: {
            ...this.resource, type: this.resource.type.trim(), namespace: this.resource.namespace.trim(), filter: (this.resource.filter || '').trim(),
          },
        });
      }
      if (this.on.event) {
        triggers.push({
          type:  'event',
          event: {
            source: this.evt.source, names: this.eventNames, repos: this.listOf(this.evt.repos), authors: this.listOf(this.evt.authors).map((a) => a.replace(/^@/, '')), condition: this.evt.condition.trim(),
          },
        });
      }

      return {
        ...JSON.parse(JSON.stringify(this.def)),
        name:       this.def.name.trim().toLowerCase(),
        timeoutSec: Math.max(5, Math.min(SCRIPT_TIMEOUT_MAX_S, Number(this.def.timeoutSec) || SCRIPT_TIMEOUT_S)),
        tz:         this.tz,
        triggers,
      };
    },

    backTo() {
      return { name: AGENTS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: '#automations' };
    },
  },

  watch: {
    suggestions() {
      this.cursor = 0;
    },
  },

  async fetch() {
    const name = this.$route.params.name;

    listSkills().then(({ skills }) => {
      this.skillNames = skills.map((s) => s.name).sort();
    }).catch(() => {});
    readEventNames().then((names) => {
      this.liveNames = names;
    }).catch(() => {});
    readTeam().then((team) => {
      this.teamLogins = team;
    }).catch(() => {});
    // A workspace with no repository of its own is a rancher/dashboard one.
    readRegistrarDoc().then((doc) => {
      this.workspaceRepos = [...new Set((doc?.workspaces || []).map((w) => w.repo || 'rancher/dashboard'))];
    }).catch(() => {});

    if (name) {
      const found = await getAgent(name).catch(() => null);

      if (found) {
        this.def = {
          name:        found.name,
          description: found.description || '',
          action:      found.action === 'script' ? 'script' : 'agent',
          prompt:      found.prompt || '',
          script:      found.script || '',
          timeoutSec:  found.timeoutSec || SCRIPT_TIMEOUT_S,
          enabled:     found.enabled !== false,
        };
        for (const t of triggersOf(found)) {
          if (t.type === 'cron') {
            this.on.cron = true;
            this.cron = t.cron || this.cron;
          } else if (t.type === 'api') {
            this.on.api = true;
          } else if (t.type === 'resource') {
            this.on.resource = true;
            this.resource = { ...this.resource, ...(t.resource || {}) };
          } else if (t.type === 'event') {
            this.on.event = true;
            this.evt = {
              source: t.event?.source || '', names: (t.event?.names || []).join(', '), repos: (t.event?.repos || []).join(', '), authors: (t.event?.authors || []).join(', '), condition: t.event?.condition || '',
            };
          }
        }
        this.editing = true;
      }
    }
  },

  methods: {
    /**
     * Start a new automation from a template, or from nothing: what it is, what it does and what
     * sets it off, all from the template, over a blank form - so switching from one to another
     * does not leave the last one's trigger behind.
     */
    startFrom(id) {
      const blank = this.$options.data.call(this);
      const template = TEMPLATES[id];

      this.startedFrom = id || '';
      this.def = { ...blank.def, ...(template?.def || {}) };
      this.evt = { ...blank.evt, ...(template?.evt || {}) };
      this.on = { ...blank.on, event: !!template };
    },

    /** A suggestion taken: the prompt opens with that skill, and the cursor is after it. */
    complete(name) {
      this.def.prompt = `/${ name } `;
      this.$nextTick(() => {
        const el = this.$refs.prompt;

        if (el) {
          el.focus();
          el.selectionStart = el.selectionEnd = el.value.length;
        }
      });
    },

    onKey(event) {
      if (!this.suggestions.length) {
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        this.complete(this.suggestions[this.cursor] || this.suggestions[0]);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.cursor = (this.cursor + 1) % this.suggestions.length;
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.cursor = (this.cursor + this.suggestions.length - 1) % this.suggestions.length;
      }
    },

    async showSkill(name) {
      const text = await readSkill(name).then((s) => s.content).catch(() => '');

      this.doc = { name, text: text || `There is no skill called /${ name }.` };
    },

    /** A placeholder as it is written, without putting `{{` in a template that reads it as one. */
    placeholder(key) {
      return `{${ '{' }${ key }}${ '}' }`;
    },

    preset(cron) {
      this.cron = cron;
    },

    /**
     * The filter against what is in the cluster now: how many of that type it accepts, and
     * which. A filter is a line of code somebody has to be able to check before an agent
     * starts opening conversations on the strength of it.
     */
    async testFilter(done) {
      this.tried = null;
      try {
        const type = this.resource.type.trim();
        const url = `${ clusterBase('local') }/v1/${ type }${ this.resource.namespace.trim() ? `/${ this.resource.namespace.trim() }` : '' }`;
        const list = await devFetch(url);
        const all = Array.isArray(list?.data) ? list.data : [];
        const match = compileFilter(this.resource.filter);
        const hits = all.filter((r) => match(r, 'updated'));

        this.tried = {
          total: all.length,
          hits:  hits.length,
          names: hits.slice(0, 6).map((r) => r.id || r.metadata?.name),
        };
        done(true);
      } catch (e) {
        this.tried = { error: e.message || String(e) };
        done(false);
      }
    },

    /** Which source sends a known name: `github`, `workspace`, `kubernetes`, or '' for a wildcard or one none has. */
    sourceOf(name) {
      return Object.keys(this.namesBySource).find((src) => this.namesBySource[src].includes(name)) || '';
    },

    /** A comma- or space-separated field as a list. */
    listOf(text) {
      return String(text || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    },

    /** Whether a known name is already covered by a wildcard in the list, without being in it. */
    covered(name) {
      return !this.eventNames.includes(name) && this.eventNames.some((p) => p.includes('*')) && nameMatches(this.eventNames.filter((p) => p.includes('*')), name);
    },

    /**
     * The trigger against what has been recorded: which events it listens to, and of those which
     * would have run it and which a constraint would have stopped. In this browser, on the form as
     * it stands - nothing is saved, and nothing runs.
     */
    async tryEvents() {
      this.trying = true;
      try {
        const { events, me } = await recentEvents(300);
        const found = tryDefinition({ ...this.draft, triggers: this.draft.triggers.filter((t) => t.type === 'event') }, events, me);

        this.triedEvents = {
          total:   events.length,
          reached: found.length,
          ran:     found.filter((f) => f.match.outcome === 'run').length,
          rows:    found.slice(0, 12).map(({ event, match }) => ({
            key: event.id, at: event.at, name: event.name, subject: event.subject, outcome: match.outcome, condition: match.condition, reason: match.reason,
          })),
        };
      } catch (e) {
        this.triedEvents = { error: e.message || String(e) };
      } finally {
        this.trying = false;
      }
    },

    async save(done) {
      this.error = '';
      if (this.problems.length) {
        this.error = this.problems.join(' ');
        done(false);

        return;
      }
      try {
        await saveAgent(this.draft);
        done(true);
        this.$router.push(this.backTo);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },
  },
};
</script>

<template>
  <Page
    :title="editing ? `Edit ${ def.name }` : 'New automation'"
    lede="Configure what this automation runs and which events or schedules trigger it."
    class="agent-edit"
  >
    <Banner
      v-if="error"
      color="error"
      :label="error"
    />

    <Stack gap="4">
      <Section
        boxed
        title="What it is"
        icon="icon-info"
      >
        <LabeledSelect
          v-if="!editing"
          :value="startedFrom"
          label="Start from"
          :options="templateOptions"
          option-label="label"
          option-key="value"
          :reduce="(entry) => entry.value"
          :clearable="false"
          data-testid="automation-start-from"
          @update:value="startFrom"
        />
        <LabeledInput
          v-model:value="def.name"
          label="Name"
          placeholder="morning-pr-review"
          :disabled="editing"
          required
        />
        <!-- Keyed on the load: the auto-growing textarea sizes itself when it mounts, not when its text arrives. -->
        <LabeledInput
          :key="`description-${ editing }`"
          v-model:value="def.description"
          type="multiline"
          label="Description"
          placeholder="Reviews every PR that asks for me, first thing."
          :min-height="40"
        />
        <Checkbox
          v-model:value="def.enabled"
          label="Enabled - a disabled automation keeps its definition and history and starts nothing"
          data-testid="automation-enabled"
        />
      </Section>

      <Section
        boxed
        title="What it does"
        icon="icon-code"
      >
        <div
          class="agent-edit__kinds"
          role="radiogroup"
          aria-label="What it does"
        >
          <Card
            as="label"
            row
            interactive
            :selected="def.action === 'agent'"
            pad="3"
            gap="2"
            class="agent-edit__kind"
          >
            <input
              v-model="def.action"
              type="radio"
              value="agent"
              data-testid="automation-kind-agent"
            >
            <span><strong>An agent</strong> - a conversation in the agents drawer, opened with a prompt or a skill</span>
          </Card>
          <Card
            as="label"
            row
            interactive
            :selected="def.action === 'script'"
            pad="3"
            gap="2"
            class="agent-edit__kind"
          >
            <input
              v-model="def.action"
              type="radio"
              value="script"
              data-testid="automation-kind-script"
            >
            <span><strong>A script</strong> - run in the agent pod, with gh, git, kubectl and claude to hand</span>
          </Card>
        </div>

        <template v-if="def.action === 'script'">
          <label class="agent-edit__label">Script - bash, unless it starts with <code>#!</code>. The event is on stdin as JSON; its output is the run's log, and its last line is the run's summary.</label>
          <ScriptEditor
            v-model:value="def.script"
            data-testid="automation-script"
          />
          <template v-if="!def.script.trim()">
            <p class="text-muted agent-edit__hint">
              For example:
            </p>
            <pre class="agent-edit__example">{{ SCRIPT_EXAMPLE }}</pre>
          </template>
          <div class="agent-edit__row agent-edit__timeout">
            <LabeledInput
              v-model:value="def.timeoutSec"
              type="number"
              label="Time limit (seconds)"
              :min="5"
              :max="SCRIPT_TIMEOUT_MAX_S"
            />
            <p class="text-muted agent-edit__hint">
              Set for it: <code>EVENT_FILE</code>, <code>EVENT_ID</code>, <code>EVENT_SOURCE</code>, <code>EVENT_NAME</code>, <code>EVENT_SUBJECT</code>, <code>EVENT_TITLE</code>, <code>EVENT_URL</code>, <code>EVENT_ACTOR</code>, <code>EVENT_WORKSPACE</code>, <code>TEAM</code>, <code>TRIGGER</code>, <code>RUN_ID</code>, <code>RUN_DIR</code> and <code>DEV_API</code>. It runs as the pane user, from <code>/workspace/conversations</code>.
            </p>
          </div>
        </template>
        <template v-else-if="def.action === 'agent'">
          <div class="agent-edit__prompt-head">
            <label class="agent-edit__label">Prompt - what the conversation opens with; start with <code>/</code> for a skill</label>
            <span
              v-if="command"
              class="agent-edit__command"
              :class="{ 'agent-edit__command--known': known, 'agent-edit__command--unknown': !known && !typing }"
            >
              <a
                v-if="known"
                href="#"
                :title="`Read the ${ command } skill`"
                data-testid="agent-skill-link"
                @click.prevent="showSkill(command)"
              >/{{ command }}</a>
              <template v-else-if="!typing">/{{ command }} is not a skill the agents have</template>
            </span>
          </div>
          <div class="agent-edit__prompt-wrap">
            <textarea
              ref="prompt"
              v-model="def.prompt"
              class="agent-edit__prompt"
              :class="{ 'agent-edit__prompt--skill': known }"
              rows="6"
              placeholder="/my-pr-full-review Review rancher/dashboard PR #<n> - harness portal context, file through $CLAUDE_HARNESS_API/my-work/pr/<n>."
              data-testid="agent-prompt"
              @keydown="onKey"
            />
            <ul
              v-if="suggestions.length"
              class="agent-edit__suggest"
              data-testid="agent-suggest"
            >
              <li
                v-for="(name, i) in suggestions"
                :key="name"
                :class="{ 'agent-edit__suggest--on': i === cursor }"
                @mousedown.prevent="complete(name)"
              >
                /{{ name }}
              </li>
            </ul>
          </div>
          <p class="text-muted agent-edit__hint">
            On an event, the prompt can name it: <code>{{ placeholder('event.subject') }}</code>, <code>{{ placeholder('event.title') }}</code>, <code>{{ placeholder('event.url') }}</code>, <code>{{ placeholder('payload.comment.body') }}</code> - any path into the event - and <code>{{ placeholder('event.file') }}</code> is a file holding all of it.
          </p>
        </template>
      </Section>

      <Section
        boxed
        title="What sets it off"
        icon="icon-play"
      >
        <p class="agent-edit__always">
          <i class="icon icon-checkmark" /> By hand, always: Run now on the Automations tab, or Run an automation on this on any event in the log
        </p>

        <!-- Each trigger is its checkbox, and while it is ticked its fields, set in under it. -->
        <div class="agent-edit__trigger">
          <Checkbox
            v-model:value="on.event"
            label="On an event - a workspace's stage moving, or something happening on an issue or PR you are part of"
            data-testid="automation-on-event"
          />
          <div
            v-if="on.event"
            class="agent-edit__trigger-body"
          >
            <div class="agent-edit__row">
              <LabeledSelect
                v-model:value="evt.source"
                :options="sourceOptions"
                label="From"
                class="agent-edit__source"
              />
              <!--
                Taggable only while what is typed has a *, so a wildcard - pr.*, *.closed - is kept like a
                name, and Enter on "work" takes workspace.cost-update rather than a tag called "work".
              -->
              <LabeledSelect
                v-model:value="pickedNames"
                :options="knownNames"
                :multiple="true"
                :taggable="nameSearch.includes('*')"
                :searchable="true"
                :selectable="(name) => !covered(name)"
                label="Events - * for any part; none for all"
                placeholder="Pick, or type a wildcard such as pr.*"
                data-testid="automation-event-names"
                @search="(q) => nameSearch = q || ''"
              />
            </div>
            <p
              v-if="sourceMismatch"
              class="agent-edit__bad"
              data-testid="automation-source-mismatch"
            >
              {{ sourceMismatch }}
            </p>
            <div class="agent-edit__row">
              <LabeledSelect
                v-model:value="pickedRepos"
                :options="repoOptions"
                :multiple="true"
                :taggable="true"
                :searchable="true"
                label="Repositories - only these; none for all"
                placeholder="rancher/dashboard, rancher/ui-*"
                data-testid="automation-event-repos"
              />
              <LabeledSelect
                v-model:value="pickedAuthors"
                :options="authorOptions"
                :multiple="true"
                :taggable="true"
                :searchable="true"
                label="Authors - only work by these people; none for anyone"
                placeholder="A GitHub login"
                data-testid="automation-event-authors"
              />
            </div>
            <label class="agent-edit__label">Constraints - one JavaScript expression per line, and every one must hold. They read <code>event</code> (<code>e</code>), its <code>payload</code> (<code>p</code>) and <code>me</code>, your GitHub login.</label>
            <ScriptEditor
              v-model:value="evt.condition"
              mode="javascript"
              compact
              :invalid="!!eventProblem"
              data-testid="automation-constraints"
            />
            <p
              v-if="eventProblem"
              class="agent-edit__bad"
            >
              {{ eventProblem }}
            </p>
            <template v-if="!evt.condition.trim()">
              <p class="text-muted agent-edit__hint">
                For example:
              </p>
              <pre class="agent-edit__example">!p.self
p.comment.author !== 'dependabot[bot]'
e.workspace !== ''
p.labels.includes('QA/manual-test')</pre>
            </template>
            <div class="agent-edit__row agent-edit__try">
              <AsyncButton
                mode="apply"
                action-color="role-secondary"
                action-label="Try it on recent events"
                waiting-label="Trying"
                success-label="Tried"
                size="sm"
                data-testid="automation-try"
                @click="async (done) => { await tryEvents(); done(!(triedEvents && triedEvents.error)); }"
              />
              <span
                v-if="triedEvents && triedEvents.error"
                class="agent-edit__bad"
              >{{ triedEvents.error }}</span>
              <span
                v-else-if="triedEvents"
                class="text-muted agent-edit__hint"
                data-testid="automation-try-result"
              >Of the last {{ triedEvents.total }} events, {{ triedEvents.reached }} {{ triedEvents.reached === 1 ? 'is' : 'are' }} ones it listens to, and {{ triedEvents.ran }} would have run it.</span>
            </div>
            <EventOutcomes
              v-if="triedEvents && triedEvents.rows && triedEvents.rows.length"
              :rows="triedEvents.rows"
            />
            <p class="text-muted agent-edit__hint">
              Every event it listens to is put to it as it is recorded, and the Events tab shows what happened: that it ran, or which constraint stopped it. At most three runs start from one batch of events. A muted workspace's events start nothing.
            </p>
          </div>
        </div>
        <div class="agent-edit__trigger">
          <Checkbox
            v-model:value="on.cron"
            label="On a schedule"
          />
          <div
            v-if="on.cron"
            class="agent-edit__trigger-body"
          >
            <LabeledInput
              v-model:value="cron"
              :label="`Schedule (cron, five fields, in ${ tz })`"
              placeholder="0 9 * * 1-5"
            />
            <div class="agent-edit__presets">
              <button
                v-for="p in CRON_PRESETS"
                :key="p.cron"
                type="button"
                class="agent-edit__preset"
                :class="{ 'agent-edit__preset--on': cron.trim() === p.cron }"
                @click="preset(p.cron)"
              >
                {{ p.label }}
              </button>
            </div>
            <p class="text-muted agent-edit__hint">
              Kept by the in-cluster API, in the zone this browser is in, so it runs whether or not a dashboard is open.
            </p>
          </div>
        </div>
        <div class="agent-edit__trigger">
          <Checkbox
            v-model:value="on.api"
            label="On an API call"
          />
          <div
            v-if="on.api"
            class="agent-edit__trigger-body"
          >
            <pre class="agent-edit__code">curl -s -X POST {{ apiUrl }} -H 'Content-Type: application/json' -d '{"note":"why"}'</pre>
            <p class="text-muted agent-edit__hint">
              Anything in the cluster can call it. The run starts at once.
            </p>
          </div>
        </div>
        <div class="agent-edit__trigger">
          <Checkbox
            v-model:value="on.resource"
            label="When a resource changes"
          />
          <div
            v-if="on.resource"
            class="agent-edit__trigger-body"
          >
            <div class="agent-edit__row">
              <LabeledInput
                v-model:value="resource.type"
                label="Resource type"
                placeholder="management.cattle.io.cluster"
                data-testid="agent-resource-type"
              />
              <LabeledInput
                v-model:value="resource.namespace"
                label="Namespace (optional)"
              />
              <LabeledSelect
                v-model:value="resource.event"
                :options="EVENTS"
                label="On"
              />
            </div>
            <label class="agent-edit__label">Which of them - a JavaScript expression over <code>resource</code> (or <code>r</code>) and <code>event</code>. Empty means all of them, for example <code>r.spec.displayName === 'prod'</code>.</label>
            <ScriptEditor
              v-model:value="resource.filter"
              mode="javascript"
              compact
              :invalid="!!filterProblem"
              data-testid="agent-filter"
            />
            <p
              v-if="filterProblem"
              class="agent-edit__bad"
              data-testid="agent-filter-error"
            >
              {{ filterProblem }}
            </p>
            <div class="agent-edit__row agent-edit__try">
              <AsyncButton
                mode="apply"
                action-color="role-secondary"
                action-label="Test it"
                waiting-label="Listing"
                success-label="Listed"
                size="sm"
                :disabled="!resource.type.trim()"
                data-testid="agent-filter-test"
                @click="testFilter"
              />
              <span
                v-if="tried && tried.error"
                class="agent-edit__bad"
              >{{ tried.error }}</span>
              <span
                v-else-if="tried"
                class="text-muted agent-edit__hint"
                data-testid="agent-filter-result"
              >{{ tried.hits }} of {{ tried.total }} match now<template v-if="tried.names.length">: <code>{{ tried.names.join(', ') }}</code></template></span>
            </div>
            <Checkbox
              v-model:value="resource.edge"
              label="Only when it starts matching, rather than on every change while it matches"
            />
            <p class="text-muted agent-edit__hint">
              Watched by the in-cluster API, live, whether or not a dashboard is open; the filter reads the resource as Kubernetes returns it. Nothing fires the first time a type is looked at: that pass records what is already there, and after a restart what changed in between still fires. Each change that fires is in the Events log. The prompt can carry <code
                v-for="k in PROMPT_KEYS"
                :key="k"
                class="agent-edit__key"
              >{{ placeholder(k) }}</code>, filled with what changed. At most three runs start in any twenty seconds.
            </p>
          </div>
        </div>
      </Section>

      <!-- Held at the foot of the page's scrolling frame, so Save is in reach from anywhere in a long form. -->
      <div class="agent-edit__actions">
        <RcButton
          variant="tertiary"
          @click="$router.push(backTo)"
        >
          Cancel
        </RcButton>
        <AsyncButton
          mode="edit"
          :action-label="editing ? 'Save' : 'Create'"
          waiting-label="Saving"
          success-label="Saved"
          @click="save"
        />
      </div>
    </Stack>

    <DevModal
      v-if="doc"
      size="wide"
      :title="`/${ doc.name }`"
      subtitle="the skill, as the agents carry it"
      @close="doc = null"
    >
      <pre class="agent-edit__modal-body">{{ doc.text }}</pre>
    </DevModal>
  </Page>
</template>

<style lang="scss" scoped>
.agent-edit {
  // The frame grows with the form and Rancher's main scrolls it, so a frame that clipped its own
  // overflow would be the sticky action bar's scroller and the bar would never stick.
  overflow-y: visible;

  &__row { display: flex; gap: var(--dev-space-3); align-items: flex-end; flex-wrap: wrap; > * { flex: 1 1 220px; } }
  &__hint { font-size: 12px; margin: 0; flex: 1 1 100%; }
  /* Rancher boxes every <code>; inside a sentence of help it is a word, not a field. */
  &__hint code, &__label code { border: 0; padding: 0 2px; }
  &__label { font-size: 12px; color: var(--muted); }

  &__prompt {
    width:         100%;
    min-height:    120px;
    font-family:   monospace;
    font-size:     12px;
    padding:       var(--dev-space-3);
    background:    var(--body-bg);
    color:         var(--body-text);
    border:        1px solid var(--border);
    border-radius: var(--r-sm);
    resize:        vertical;
  }

  &__presets { display: flex; flex-wrap: wrap; gap: var(--dev-space-2); }
  &__preset {
    min-height:    0;
    padding:       3px 10px;
    font-size:     12px;
    border-radius: var(--r-md);
    border:        1px solid var(--border);
    background:    transparent;
    color:         var(--body-text);
    cursor:        pointer;

    &:hover, &--on { border-color: var(--dev-accent); color: var(--dev-accent); }
  }

  &__code {
    margin:        0;
    padding:       var(--dev-space-3);
    font-size:     12px;
    white-space:   pre-wrap;
    word-break:    break-all;
    background:    color-mix(in srgb, var(--body-text) 5%, transparent);
    border-radius: var(--r-sm);
  }

  // Stuck to the foot of what scrolls, over the form that scrolls under it, and flush with the page's
  // foot once the form ends.
  &__actions {
    position:        sticky;
    bottom:          0;
    z-index:         2;
    display:         flex;
    gap:             var(--dev-space-3);
    justify-content: flex-end;
    margin-bottom:   calc(var(--dev-inset) * -1);
    padding:         var(--dev-space-3) 0 var(--dev-inset);
    background:      var(--body-bg);
    border-top:      1px solid var(--border);
  }
}

.agent-edit {
  &__prompt-head { display: flex; align-items: baseline; gap: var(--dev-space-3); flex-wrap: wrap; }

  &__command {
    font-family: monospace;
    font-size:   12px;

    a { color: var(--success); font-weight: 600; text-decoration: underline dotted; }
    &--unknown { color: var(--error); }
  }

  &__prompt-wrap { position: relative; }
  &__prompt--skill { border-color: var(--success) !important; }

  &__suggest {
    position:      absolute;
    left:          0;
    top:           calc(1.6em + 14px);
    z-index:       5;
    margin:        0;
    padding:       4px 0;
    list-style:    none;
    min-width:     260px;
    background:    var(--body-bg);
    border:        1px solid var(--border);
    border-radius: var(--r-sm);
    box-shadow:    0 8px 24px rgba(0, 0, 0, 0.25);
    font-family:   monospace;
    font-size:     13px;

    li { padding: 4px 12px; cursor: pointer; }
    li:hover, &--on { background: var(--accent-btn); color: var(--link); }
  }

  &__bad { color: var(--error); font-size: 12px; margin: 0; }
  &__key { margin-right: 4px; }
  &__try { align-items: center; > * { flex: 0 0 auto; } }

  &__always { display: flex; align-items: center; gap: var(--dev-space-2); margin: 0; font-size: 13px; .icon { color: var(--success); } }
  &__trigger { display: flex; flex-direction: column; gap: var(--dev-space-2); padding: var(--dev-space-3) 0; border-top: 1px solid var(--border); }

  // A ticked trigger's fields, set in under its checkbox so it is plain which trigger they belong to.
  &__trigger-body {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
    margin:         var(--dev-space-2) 0 0 7px;
    padding-left:   var(--dev-space-4);
    border-left:    2px solid var(--border);
  }

  &__kinds { display: flex; gap: var(--dev-space-3); flex-wrap: wrap; }

  // An option card each (design/Card): the radio, and what choosing it means.
  &__kind {
    flex:      1 1 260px;
    margin:    0;
    font-size: 12px;

    input { margin-top: 2px; }
    strong { font-size: 13px; }
  }

  &__example {
    margin:    0;
    font-size: 12px;
    color:     var(--muted);
  }
  &__timeout { align-items: flex-start; > :first-child { flex: 0 0 180px; } }
  &__source { flex: 0 0 180px !important; }

  &__modal-body { flex: 1 1 auto; margin: 0; padding: 14px 18px; border: 0; border-radius: 0; background: transparent; overflow: auto; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
}

/* ── Phones: the form is one column and the buttons are full width. ── */
@media (max-width: 760px) {
  .agent-edit {
    &__row { flex-direction: column; align-items: stretch; }
    &__row > * { flex: 1 1 auto; }
    // Their fixed 180px is a width in a row, and would be a height in this column.
    &__source, &__timeout > :first-child { flex: 0 0 auto !important; }
    &__actions { flex-direction: column-reverse; }
    &__trigger-body { margin-left: 0; padding-left: var(--dev-space-3); }
    &__actions > * { width: 100%; }
    &__suggest { width: 100%; min-width: 0; }
  }
}
</style>
