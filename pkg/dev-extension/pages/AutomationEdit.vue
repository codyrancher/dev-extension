<script>
// Making or changing an automation: what it does - an agent conversation or a script - and what
// sets it off. dev-api runs it (agent-defs.ts says how); constraints on an event trigger are tried
// here, in the browser, against the events already recorded, before anything is saved.
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import ScriptEditor from '../components/ScriptEditor.vue';
import EventOutcomes from '../components/automations/EventOutcomes.vue';
import {
  Box, Card, Divider, Grid, Page, Row, Section, Stack, StickyBar, UiButton, UiCheckbox, UiChip, UiCode, UiDot, UiEmptyState, UiIcon, UiLink, UiModal, UiSkeleton, UiSplitButton, UiText, UiTextarea
} from '../ui';
import { NarrowMixin } from '../design/narrow';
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
      name: 'review-requests', description: 'Reviews pull requests you are asked to review once they are ready.', action: 'script', script: REVIEW_PR_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.review-requested, pr.ready-for-review', repos: 'rancher/dashboard', authors: '', condition: REVIEW_PR_CONDITION,
    },
  },
  // A second pass: the commits pushed since my review, when I am asked to review again. A draft is skipped, so the
  // push and the request that come while it is one need its "ready for review" to be looked at again.
  'review-new-commits': {
    label: "Review new commits when I'm asked again",
    def: {
      name: 'review-new-commits', description: 'Reviews new commits pushed after your previous review.', action: 'script', script: REVIEW_NEW_COMMITS_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.review-requested, pr.pushed, pr.ready-for-review', repos: '', authors: '', condition: REVIEW_NEW_COMMITS_CONDITION,
    },
  },
  // My side of a review: the changes asked for, addressed in the workspace the PR came from.
  'address-feedback': {
    label: 'Address feedback when a review asks for changes',
    def: {
      name: 'address-feedback', description: 'Addresses requested changes on your pull requests in their workspace.', action: 'script', script: ADDRESS_FEEDBACK_SCRIPT, timeoutSec: 1800,
    },
    evt: {
      source: 'github', names: 'pr.reviewed', repos: '', authors: '', condition: ADDRESS_FEEDBACK_CONDITION,
    },
  },
  // An issue assigned to me: its workspace made and the fix started, as My Work's "Start fix" does.
  'fix-when-assigned': {
    label: "Fix issues I'm assigned",
    def: {
      name: 'fix-when-assigned', description: 'Starts a workspace and fix conversation when an issue is assigned to you.', action: 'script', script: FIX_ASSIGNED_SCRIPT, timeoutSec: 1800,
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
  name: 'AutomationEdit',

  components: {
    AsyncButton, Box, Card, Divider, EventOutcomes, Grid, LabeledInput, LabeledSelect, Page, Row, ScriptEditor, Section, Stack, StickyBar, UiButton, UiCheckbox, UiChip, UiCode, UiDot, UiEmptyState, UiIcon, UiLink, UiModal, UiSkeleton, UiSplitButton, UiText, UiTextarea
  },

  mixins: [NarrowMixin],

  data() {
    return {
      // The skills' names, from the skills repository through dev-api: not in this bundle.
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
      /** Triggers its definition has that this form has no place for: another of a kind, or a kind it does not know. */
      more:     [],
      /** The event trigger: names as typed, comma-separated, and the constraints. */
      evt:      {
        source: 'github', names: 'pr.*', repos: '', authors: '', condition: '!p.self'
      },
      /** What trying the constraints against recorded events found, or null. */
      triedEvents: null,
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
      /** The automation the address names: '' once it is in the form, `reading`, `unread`, or `missing`. */
      asked:    this.$route.params.name ? 'reading' : '',
      saving:   false,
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

    /** The triggers kept as they are: another of a kind goes with its kind, when that is unticked. */
    kept() {
      return this.more.filter((t) => this.on[t.type] !== false);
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

      triggers.push(...this.kept);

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

    await this.read();
  },

  methods: {
    /** The automation the address names, into the form. A blank form in its place would be saved over it. */
    async read() {
      const { name } = this.$route.params;

      if (!name) {
        return;
      }
      this.asked = 'reading';
      try {
        const found = await getAgent(name);

        if (!found) {
          this.asked = 'missing';

          return;
        }
        this.fill(found);
        this.editing = true;
        this.asked = '';
      } catch {
        this.asked = 'unread';
      }
    },

    fill(found) {
      this.def = {
        name:        found.name,
        description: found.description || '',
        action:      found.action === 'script' ? 'script' : 'agent',
        prompt:      found.prompt || '',
        script:      found.script || '',
        timeoutSec:  found.timeoutSec || SCRIPT_TIMEOUT_S,
        enabled:     found.enabled !== false,
      };
      this.more = [];
      this.on = { ...this.$options.data.call(this).on };
      for (const t of triggersOf(found)) {
        if (t.type === 'manual') {
          continue;
        }
        if (this.on[t.type] !== false) {
          this.more.push(t);
        } else if (t.type === 'cron') {
          this.on.cron = true;
          this.cron = t.cron || this.cron;
          // Its own zone, not this browser's: 09:00 stays the same hour when it is edited from somewhere else.
          this.tz = found.tz || 'UTC';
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
    },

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
        const el = this.$refs.prompt?.$el || this.$refs.prompt;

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
      }
    },

    async save() {
      this.error = this.problems.join(' ');
      if (this.error) {
        return;
      }
      this.saving = true;
      try {
        // Saving writes over whatever has the name.
        if (!this.editing && await getAgent(this.draft.name)) {
          throw new Error(`there is an automation called ${ this.draft.name } already.`);
        }
        await saveAgent(this.draft);
        this.$router.push(this.backTo);
      } catch (e) {
        this.error = `Not saved: ${ e.message || e }`;
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <Page
    :title="$route.params.name ? `Edit ${ $route.params.name }` : 'New automation'"
    lede="What it does, and what sets it off."
  >
    <UiLink
      :to="backTo"
      data-testid="automation-back"
    >
      <Row gap="2">
        <UiIcon
          name="icon-chevron-left"
          size="sm"
        />
        <UiText tone="accent">
          Automations
        </UiText>
      </Row>
    </UiLink>

    <Stack
      v-if="asked === 'reading'"
      gap="4"
      aria-busy="true"
      data-testid="automation-reading"
    >
      <Section
        v-for="title in ['What it is', 'What it does', 'What sets it off']"
        :key="title"
        boxed
        :title="title"
      >
        <UiSkeleton width="62%" />
      </Section>
    </Stack>
    <UiEmptyState
      v-else-if="asked"
      state="error"
      :title="asked === 'missing' ? `There is no automation called ${ $route.params.name }.` : 'This automation could not be read.'"
      data-testid="automation-unread"
    >
      <template
        v-if="asked === 'unread'"
        #actions
      >
        <UiButton
          variant="secondary"
          @click="read"
        >
          Try again
        </UiButton>
      </template>
    </UiEmptyState>
    <Stack
      v-else
      gap="4"
    >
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
        <UiCheckbox
          v-model="def.enabled"
          label="Enabled - a disabled automation keeps its definition and history and starts nothing"
          data-testid="automation-enabled"
        />
      </Section>

      <Section
        boxed
        title="What it does"
        icon="icon-code"
      >
        <Grid
          min-col-width="260px"
          gap="3"
          role="radiogroup"
          aria-label="What it does"
        >
          <Card
            as="button"
            type="button"
            role="radio"
            :aria-checked="def.action === 'agent'"
            row
            interactive
            :selected="def.action === 'agent'"
            pad="3"
            gap="2"
            data-testid="automation-kind-agent"
            @click="def.action = 'agent'"
          >
            <UiDot :tone="def.action === 'agent' ? 'accent' : 'muted'" />
            <UiText size="sm">
              <UiText weight="bold">
                An agent
              </UiText> - a conversation in the agents drawer, opened with a prompt or a skill
            </UiText>
          </Card>
          <Card
            as="button"
            type="button"
            role="radio"
            :aria-checked="def.action === 'script'"
            row
            interactive
            :selected="def.action === 'script'"
            pad="3"
            gap="2"
            data-testid="automation-kind-script"
            @click="def.action = 'script'"
          >
            <UiDot :tone="def.action === 'script' ? 'accent' : 'muted'" />
            <UiText size="sm">
              <UiText weight="bold">
                A script
              </UiText> - run in the agent pod, with gh, git, kubectl and claude to hand
            </UiText>
          </Card>
        </Grid>

        <template v-if="def.action === 'script'">
          <UiText
            as="label"
            size="sm"
            tone="muted"
          >
            Script - bash, unless it starts with <UiCode>#!</UiCode>. The event is on stdin as JSON; its output is the run's log, and its last line is the run's summary.
          </UiText>
          <ScriptEditor
            v-model:value="def.script"
            data-testid="automation-script"
          />
          <template v-if="!def.script.trim()">
            <UiText
              as="p"
              size="sm"
              tone="muted"
            >
              For example:
            </UiText>
            <UiCode block>
              {{ SCRIPT_EXAMPLE }}
            </UiCode>
          </template>
          <Stack gap="2">
            <Box max-width="200px">
              <LabeledInput
                v-model:value="def.timeoutSec"
                type="number"
                label="Time limit (seconds)"
                :min="5"
                :max="SCRIPT_TIMEOUT_MAX_S"
              />
            </Box>
            <UiText
              as="p"
              size="sm"
              tone="muted"
            >
              Set for it: <UiCode>EVENT_FILE</UiCode>, <UiCode>EVENT_ID</UiCode>, <UiCode>EVENT_SOURCE</UiCode>, <UiCode>EVENT_NAME</UiCode>, <UiCode>EVENT_SUBJECT</UiCode>, <UiCode>EVENT_TITLE</UiCode>, <UiCode>EVENT_URL</UiCode>, <UiCode>EVENT_ACTOR</UiCode>, <UiCode>EVENT_WORKSPACE</UiCode>, <UiCode>TEAM</UiCode>, <UiCode>TRIGGER</UiCode>, <UiCode>RUN_ID</UiCode>, <UiCode>RUN_DIR</UiCode> and <UiCode>DEV_API</UiCode>. It runs as the pane user, from <UiCode>/workspace/conversations</UiCode>.
            </UiText>
          </Stack>
        </template>
        <template v-else-if="def.action === 'agent'">
          <Row
            gap="3"
            align="baseline"
            wrap
          >
            <UiText
              as="label"
              size="sm"
              tone="muted"
            >
              Prompt - what the conversation opens with; start with <UiCode>/</UiCode> for a skill
            </UiText>
            <UiLink
              v-if="command && known"
              href="#"
              :title="`Read the ${ command } skill`"
              data-testid="agent-skill-link"
              @click.prevent="showSkill(command)"
            >
              <UiText
                size="sm"
                weight="semibold"
                tone="done"
                mono
              >
                /{{ command }}
              </UiText>
            </UiLink>
            <UiText
              v-else-if="command && !typing"
              size="sm"
              tone="error"
              mono
            >
              /{{ command }} is not a skill the agents have
            </UiText>
          </Row>
          <Stack gap="2">
            <UiTextarea
              ref="prompt"
              v-model="def.prompt"
              mono
              :rows="6"
              placeholder="/my-pr-full-review Review rancher/dashboard PR #&lt;n&gt; - harness portal context, file through $CLAUDE_HARNESS_API/my-work/pr/&lt;n&gt;."
              data-testid="agent-prompt"
              @keydown="onKey"
            />
            <Box
              v-if="suggestions.length"
              pad="2"
              tone="surface"
              bordered
              radius="ctl"
              data-testid="agent-suggest"
            >
              <Row
                gap="2"
                wrap
              >
                <UiChip
                  v-for="(name, i) in suggestions"
                  :key="name"
                  :selected="i === cursor"
                  size="sm"
                  @mousedown.prevent="complete(name)"
                >
                  /{{ name }}
                </UiChip>
              </Row>
            </Box>
          </Stack>
          <UiText
            as="p"
            size="sm"
            tone="muted"
          >
            On an event, the prompt can name it: <UiCode>{{ placeholder('event.subject') }}</UiCode>, <UiCode>{{ placeholder('event.title') }}</UiCode>, <UiCode>{{ placeholder('event.url') }}</UiCode>, <UiCode>{{ placeholder('payload.comment.body') }}</UiCode> - any path into the event - and <UiCode>{{ placeholder('event.file') }}</UiCode> is a file holding all of it.
          </UiText>
        </template>
      </Section>

      <Section
        boxed
        title="What sets it off"
        icon="icon-play"
      >
        <Row
          gap="2"
          align="center"
        >
          <UiIcon
            name="icon-checkmark"
            tone="done"
            size="sm"
          />
          <UiText>By hand, always: Run now on the Automations tab, or Run an automation on this on any event in the log</UiText>
        </Row>

        <!-- Each trigger is its checkbox, and while it is ticked its fields, set in under it. -->
        <Divider />
        <Stack gap="2">
          <UiCheckbox
            v-model="on.event"
            label="On an event - a workspace's stage moving, or something happening on an issue or PR you are part of"
            data-testid="automation-on-event"
          />
          <Box
            v-if="on.event"
            pad="4"
            tone="sunk"
            bordered
            radius="ctl"
          >
            <Stack gap="3">
              <Grid
                min-col-width="220px"
                gap="3"
                align="end"
              >
                <LabeledSelect
                  v-model:value="evt.source"
                  :options="sourceOptions"
                  label="From"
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
              </Grid>
              <UiText
                v-if="sourceMismatch"
                as="p"
                size="sm"
                tone="error"
                data-testid="automation-source-mismatch"
              >
                {{ sourceMismatch }}
              </UiText>
              <Grid
                min-col-width="220px"
                gap="3"
                align="end"
              >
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
              </Grid>
              <UiText
                as="label"
                size="sm"
                tone="muted"
              >
                Constraints - one JavaScript expression per line, and every one must hold. They read <UiCode>event</UiCode> (<UiCode>e</UiCode>), its <UiCode>payload</UiCode> (<UiCode>p</UiCode>) and <UiCode>me</UiCode>, your GitHub login.
              </UiText>
              <ScriptEditor
                v-model:value="evt.condition"
                mode="javascript"
                compact
                :invalid="!!eventProblem"
                data-testid="automation-constraints"
              />
              <UiText
                v-if="eventProblem"
                as="p"
                size="sm"
                tone="error"
              >
                {{ eventProblem }}
              </UiText>
              <template v-if="!evt.condition.trim()">
                <UiText
                  as="p"
                  size="sm"
                  tone="muted"
                >
                  For example:
                </UiText>
                <UiCode block>!p.self
p.comment.author !== 'dependabot[bot]'
e.workspace !== ''
p.labels.includes('QA/manual-test')</UiCode>
              </template>
              <Row
                gap="3"
                align="center"
                wrap
              >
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
                <UiText
                  v-if="triedEvents && triedEvents.error"
                  size="sm"
                  tone="error"
                >
                  {{ triedEvents.error }}
                </UiText>
                <UiText
                  v-else-if="triedEvents"
                  size="sm"
                  tone="muted"
                  data-testid="automation-try-result"
                >
                  Of the last {{ triedEvents.total }} events, {{ triedEvents.reached }} {{ triedEvents.reached === 1 ? 'is' : 'are' }} ones it listens to, and {{ triedEvents.ran }} would have run it.
                </UiText>
              </Row>
              <EventOutcomes
                v-if="triedEvents && triedEvents.rows && triedEvents.rows.length"
                :rows="triedEvents.rows"
              />
              <UiText
                as="p"
                size="sm"
                tone="muted"
              >
                Every event it listens to is put to it as it is recorded, and the Events tab shows what happened: that it ran, or which constraint stopped it. At most three runs start from one batch of events. A muted workspace's events start nothing.
              </UiText>
            </Stack>
          </Box>
        </Stack>

        <Divider />
        <Stack gap="2">
          <UiCheckbox
            v-model="on.cron"
            label="On a schedule"
          />
          <Box
            v-if="on.cron"
            pad="4"
            tone="sunk"
            bordered
            radius="ctl"
          >
            <Stack gap="3">
              <LabeledInput
                v-model:value="cron"
                :label="`Schedule (cron, five fields, in ${ tz })`"
                placeholder="0 9 * * 1-5"
              />
              <Row
                gap="2"
                wrap
              >
                <UiChip
                  v-for="p in CRON_PRESETS"
                  :key="p.cron"
                  :selected="cron.trim() === p.cron"
                  size="sm"
                  @click="preset(p.cron)"
                >
                  {{ p.label }}
                </UiChip>
              </Row>
              <UiText
                as="p"
                size="sm"
                tone="muted"
              >
                Kept by the in-cluster API, in the zone this browser is in, so it runs whether or not a dashboard is open.
              </UiText>
            </Stack>
          </Box>
        </Stack>

        <Divider />
        <Stack gap="2">
          <UiCheckbox
            v-model="on.api"
            label="On an API call"
          />
          <Box
            v-if="on.api"
            pad="4"
            tone="sunk"
            bordered
            radius="ctl"
          >
            <Stack gap="3">
              <UiCode block>
                curl -s -X POST {{ apiUrl }} -H 'Content-Type: application/json' -d '{"note":"why"}'
              </UiCode>
              <UiText
                as="p"
                size="sm"
                tone="muted"
              >
                Anything in the cluster can call it. The run starts at once.
              </UiText>
            </Stack>
          </Box>
        </Stack>

        <Divider />
        <Stack gap="2">
          <UiCheckbox
            v-model="on.resource"
            label="When a resource changes"
          />
          <Box
            v-if="on.resource"
            pad="4"
            tone="sunk"
            bordered
            radius="ctl"
          >
            <Stack gap="3">
              <Grid
                min-col-width="220px"
                gap="3"
                align="end"
              >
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
              </Grid>
              <UiText
                as="label"
                size="sm"
                tone="muted"
              >
                Which ones, as a JavaScript expression like <UiCode>r.spec.displayName === 'prod'</UiCode>: <UiCode>r</UiCode> is the resource and <UiCode>event</UiCode> what happened to it. Leave it empty for all of them.
              </UiText>
              <ScriptEditor
                v-model:value="resource.filter"
                mode="javascript"
                compact
                :invalid="!!filterProblem"
                data-testid="agent-filter"
              />
              <UiText
                v-if="filterProblem"
                as="p"
                size="sm"
                tone="error"
                data-testid="agent-filter-error"
              >
                {{ filterProblem }}
              </UiText>
              <Row
                gap="3"
                align="center"
                wrap
              >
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
                <UiText
                  v-if="tried && tried.error"
                  size="sm"
                  tone="error"
                >
                  {{ tried.error }}
                </UiText>
                <UiText
                  v-else-if="tried"
                  size="sm"
                  tone="muted"
                  data-testid="agent-filter-result"
                >
                  {{ tried.hits }} of {{ tried.total }} match now<template v-if="tried.names.length">: <UiCode>{{ tried.names.join(', ') }}</UiCode></template>
                </UiText>
              </Row>
              <UiCheckbox
                v-model="resource.edge"
                label="Only when it starts matching, rather than on every change while it matches"
              />
              <UiText
                as="p"
                size="sm"
                tone="muted"
              >
                It runs on changes from now on, not on what is there already, and at most three times in twenty seconds. The prompt can say what changed: <template
                  v-for="(k, idx) in PROMPT_KEYS"
                  :key="k"
                ><UiCode>{{ placeholder(k) }}</UiCode><template v-if="idx < PROMPT_KEYS.length - 1">&nbsp;</template></template>
              </UiText>
            </Stack>
          </Box>
        </Stack>
        <UiText
          v-if="kept.length"
          as="p"
          size="sm"
          tone="muted"
          data-testid="automation-more-triggers"
        >
          It has {{ kept.length === 1 ? 'one more trigger' : `${ kept.length } more triggers` }} this form can't show. Saving keeps {{ kept.length === 1 ? 'it' : 'them' }}.
        </UiText>
      </Section>

      <!-- Held at the foot of the page's scrolling frame, so Save is in reach from anywhere in a long form. -->
      <StickyBar edge="bottom">
        <Row
          gap="3"
          align="center"
          justify="end"
          wrap
        >
          <UiText
            v-if="error"
            size="sm"
            tone="error"
            role="alert"
            data-testid="automation-save-error"
          >
            {{ error }}
          </UiText>
          <UiSplitButton
            variant="primary"
            :block="narrow"
            :busy="saving"
            :options="[{ id: 'save', label: editing ? 'Save' : 'Create' }]"
            testid="automation-save"
            @pick="save"
          >
            {{ editing ? 'Save' : 'Create' }}
          </UiSplitButton>
        </Row>
      </StickyBar>
    </Stack>

    <UiModal
      v-if="doc"
      size="wide"
      :title="`/${ doc.name }`"
      subtitle="the skill, as the agents carry it"
      @close="doc = null"
    >
      <UiCode block>
        {{ doc.text }}
      </UiCode>
    </UiModal>
  </Page>
</template>
