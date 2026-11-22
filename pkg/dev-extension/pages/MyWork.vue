<script>
// My Work: the harness's landing page, and the first thing a person looks for.
//
// Two lists, in the order the harness has them: what is waiting on you, then what you wrote.
// Both come from dev-api's queue (GET /my-work/queue, step B4b of the data-model refactor): the
// events poll's four searches, read every three minutes and sooner when something moves, pushed to
// this page when they change. The page holds no GitHub token; external-services-api does.
//
// The queue is the default owner's: one person per cluster, as the code has always described
// itself. When it cannot be had - a dev-api older than this page, a poll that has stopped - the page
// says why rather than drawing empty tables (my-work-standing.mjs).
import { everyWhileShown } from '../read-pacing.mjs';
import Tabbed from '@shell/components/Tabbed';
import Tab from '@shell/components/Tabbed/Tab';
import { Banner } from '@components/Banner';
import { RcButton } from '@components/RcButton';
import AsyncButton from '@shell/components/AsyncButton';
import { readMyWorkQueue, refreshMyWorkQueue, watchMyWorkQueue } from '../github';
// The assigned-issues table, shared with the Issue tracker page. See issue-table.js.
import {
  issueHeadersFor, issueRowsFrom, narrowed,
  // Aliased: the templates call these as methods of the same name, and a method shorthand
  // does not shadow a module binding - but a reader should not have to know that to be sure.
  statusHue as hueOfStatus, milestoneDue as dueOfMilestone
} from '../issue-table';
import {
  startPrReview, startIssueFix, startAlertFix, startDependabotReview, startCiTriage, startJiraTriage, mergePr, approveAndMerge,
  rerunFailedJobs, dependabotData, dependabotReviews, refreshDependabotReview, closeDependabotReview, listConversations,
  ensureWorkspace, DEFAULT_REPO
} from '../reviews';
import {
  listAllWorkspaces
} from '../api';
import { ago as agoOf } from '../chat-state.mjs';
import { listApps } from '../apps';
import {
  jiraQueue, watchJiraQueue, actionForBug, TRIAGE_ACTIONS
} from '../jira';
import StageSteps from '../components/StageSteps.vue';
import DevTable from '../components/ui/DevTable.vue';
import { issuesByNumber } from '../github';
import { issueStage } from '../issue-stage.mjs';
import { stepsFor as stagesFor } from '../workspace-rail';
import {
  issueWorkspaceName, issueWorkspaceLocation, hasIssueWorkspace
} from '../issue-table';
import { priorityQueue, rankInputs } from '../priority';
import { readFocusConfig } from '../focus';
import {
  workspaceStatuses, readStatusNow, agentOf, storedStages
} from '../workspace-status';
import { readPrefs, patchPrefs } from '../prefs';
import { promptForSecret } from '../secret-prompt';
import {
  DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE, WORKSPACE_ROUTE, DEFAULT_APP
} from '../config/constants';
import { identityOf, identityIs } from '../workspace-identity.mjs';
import { NarrowMixin } from '../design/narrow';
import DevDialog from '../components/DevDialog.vue';
import SplitButton from '../components/SplitButton.vue';
import Page from '../design/Page.vue';
import Section from '../design/Section.vue';
import ask from '../components/ask';

/**
 * What a phone shows of each table: what the row is, what it is called, and the way in.
 *
 * One list per table rather than one shared list, because the identifying column is a different
 * column in each: a pull request is known by its number, an advisory by its severity and its
 * title. The rule is the same everywhere - three columns, and one of them is Actions, because
 * the only question a phone holds these tables to answer is which row to press.
 */
/*
 * What survives at phone width.
 *
 * `ci` and `updated` because they are what a reviewer triages on - which of nineteen pull
 * requests to open is answered by "this one is failing" and "this one moved an hour ago", and
 * neither was on the phone at all.
 *
 * `workspace` because dropping it dropped a BUTTON, not a fact: "Start workspace" is rendered
 * in that column's own cell, so a phone could not provision a workspace from this page. A
 * column that carries an action is not a column you can shed for space.
 */
const NARROW_COLUMNS = ['state', 'pr', 'title', 'ci', 'updated', 'actions'];
const NARROW_ALERT_COLUMNS = ['severity', 'advisory', 'actions'];
const NARROW_BOT_COLUMNS = ['pr', 'package', 'actions'];

/**
 * Columns shared by both tables, since the two differ only at their right-hand end.
 *
 * At phone width most of them go. Nine columns in 390px is nine columns of ellipsis, and the
 * question a phone is holding this table to answer is which pull request to open.
 */
function columns(extra, narrow = false, withAuthor = false) {
  const all = [
    {
      name: 'state', label: 'State', value: 'draft', width: 90
    },
    {
      name: 'approved', label: 'Approved', value: 'approved', width: 90
    },
    {
      name: 'pr', label: 'PR', value: 'number', sort: ['number'], width: 90
    },
    {
      name: 'issue', label: 'Issue', value: 'issue.number', width: 90
    },
    { name: 'title', label: 'Title', value: 'title' },
    // Only where the PR is somebody else's: the reviewer table. On your own PRs the author is
    // always you, so it is a column of one repeated name.
    ...(withAuthor ? [{
      name: 'author', label: 'Author', value: 'author', sort: ['author'], width: 130
    }] : []),
    {
      name: 'ci', label: 'CI', value: 'checks.state', width: 190
    },
    ...extra,
    // The workspace for this pull request, which is the harness's Project column under the name
    // this product uses for the same thing.
    {
      name: 'workspace', label: 'Workspace', value: 'key', width: 130
    },
    {
      name: 'actions', label: 'Actions', align: 'right', width: 100
    },
  ];

  return narrow ? narrowed(all, NARROW_COLUMNS) : all;
}

const BOT_COLUMNS = [
  { name: 'pr', label: 'PR', value: 'number', width: 90 },
  { name: 'ci', label: 'CI', value: 'ci', width: 130 },
  { name: 'package', label: 'Package', value: 'packageName' },
  { name: 'updated', label: 'Updated', value: 'updatedAt', sort: ['updatedAt:desc'], width: 110 },
  { name: 'review', label: 'Review', value: 'number', width: 260 },
  { name: 'actions', label: '', align: 'right', width: 230 },
];

const ALERT_COLUMNS = [
  {
    name: 'severity', label: 'Severity', value: 'severity', sort: ['severity'], width: 100
  },
  { name: 'advisory', label: 'Advisory', value: 'summary' },
  {
    name: 'package', label: 'Package', value: 'packages', width: 160
  },
  {
    name: 'alerts', label: 'Alerts', value: 'alerts', width: 120
  },
  {
    name: 'fix', label: 'Fix', value: 'patched', width: 140
  },
  {
    name: 'actions', label: 'Action', align: 'right', width: 110
  },
];

/**
 * A Jira queue's bugs, in the order the team's filter returns them: no column sorts, because that
 * order is the filter's own and the reason it was saved.
 */
const JIRA_COLUMNS = [
  {
    name: 'bug', label: 'Bug', value: 'key', width: 110
  },
  { name: 'summary', label: 'Summary', value: 'summary' },
  {
    name: 'status', label: 'Status', value: 'status', width: 130
  },
  {
    name: 'priority', label: 'Priority', value: 'priority', width: 100
  },
  {
    name: 'assignee', label: 'Assignee', value: 'assignee.displayName', width: 150
  },
  {
    name: 'age', label: 'Age', value: 'ageDays', width: 60
  },
  { name: 'triage', label: 'Triage', width: 120 },
];
const NARROW_JIRA_COLUMNS = ['bug', 'summary', 'status', 'age', 'triage'];

/**
 * The last results, kept across visits.
 *
 * My Work is a page somebody leaves and comes back to, and its data is a slow GitHub round trip;
 * without this, every return was a blank page and a spinner for a few seconds. Module-level so it
 * outlives the component (the same thing DevSidebar does), it lets a return render the last
 * results at once while a refresh runs behind them. Only the very first load, before anything has
 * ever arrived, still waits.
 */
const cache = {
  work: null, apps: [], workspaces: [], alerts: [], botPrs: [], botReviews: {}, alertError: '', alertsLoaded: false, queue: [], queueLoaded: false, statuses: {},
  /** Which sections of `work` have been drawn: all of them once dev-api's queue has answered. */
  sections: {},
  /** How the queue stood when it was last heard: see my-work-standing.mjs. */
  queueStanding: null,
};

/** The four sections dev-api's queue answers at once. */
const QUEUE_SECTIONS = ['reviewing', 'mine', 'issues', 'unassigned'];

// How often the open page reads again what is not pushed to it: the advisories, the tracker's stages
// and the Priority tab's local half. The GitHub sections and the Jira tab are pushed when they move.
const REFRESH_MS = 30000;

/**
 * The two tabs, and the two questions they answer.
 *
 * `reviewing`, `mine` and `issues` were one `daily` tab holding all three tables. They came from
 * one GraphQL request, so opening the page paid for all of them however few you looked at -
 * measured against the live account at three rows each, the two pull request searches are 104KB
 * and 55KB and the assigned issues are 1.6KB. The issues table was waiting on a hundred and
 * sixty kilobytes of pull requests it does not show.
 *
 * `dependabot` is the rota - advisories to fix and Dependabot bumps to wave through - which
 * somebody goes through when it is their turn. It was `interrupt-duty`, which named the rota
 * rather than the work: what is on the tab is the bot's pull requests and GitHub's advisories,
 * and whose turn it is to look is not something the tab can tell you. They are named here
 * because the name is in the address, so a link to one is a link somebody can send.
 */
const TABS = ['reviewing', 'mine', 'issues', 'tracker', 'jira', 'dependabot', 'priority'];

/** The tab an address names, or the default when it names none or one that does not exist. */
function tabFromHash(hash) {
  const asked = String(hash || '').replace(/^#/, '');

  // What a tab used to be called still opens it: `daily` was the three section tabs, so a link
  // to it opens the first of them, and `interrupt-duty` is what Dependabot was. A link somebody
  // sent last week is not a reason to leave the name wrong, nor to break the link.
  if (asked === 'interrupt-duty') {
    return 'dependabot';
  }

  return TABS.includes(asked) ? asked : 'reviewing';
}

export default {
  name: 'DevMyWork',

  mixins: [NarrowMixin, ask],

  watch: {
    /**
     * Put the banner where the person who caused it is looking.
     *
     * Every action here reports its failure into one banner at the top of the page, and the
     * buttons that raise it are in five tables below it - Start fix on an issue is most of a
     * screen down on a desktop and several on a phone. So the button went red and the sentence
     * saying why was scrolled off, which is indistinguishable from a button that fails
     * silently, and is what it was taken for.
     */
    error(message) {
      if (!message) {
        return;
      }

      this.$nextTick(() => {
        // `ref` on a component hands back the instance, and Banner is a component, so the
        // element is one hop further in.
        const banner = this.$refs.banner;
        const element = banner?.$el || banner;

        element?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      });
    },
  },

  components: {
    DevTable, Tabbed, Tab, Banner, RcButton, AsyncButton, StageSteps, DevDialog, SplitButton, Page, Section,
  },

  async fetch() {
    await this.refresh(false);
  },

  mounted() {
    // The queue, pushed whenever dev-api's poll moves it: the GitHub tables keep up without a timer
    // of their own. Its first read is `fetch`'s, which says why when there is none.
    this.unwatchQueue = watchMyWorkQueue((queue) => this.takeQueue(queue));
    // What is not pushed is read again while the page is open, so those tables keep up without a
    // manual Refresh: only while the tab is seen (everyWhileShown), and only the tab on screen.
    this.refreshTimer = everyWhileShown(() => this.tick().catch(() => {}), REFRESH_MS);
  },

  beforeUnmount() {
    this.refreshTimer?.();
    this.unwatchQueue?.();
    this.unwatchJira?.();
  },

  data() {
    return {
      // Seeded from the cross-visit cache, so a return renders the last results immediately and
      // refreshes behind them; a first-ever load starts empty and shows the spinner.
      apps:       cache.apps,
      work:       cache.work,
      error:      '',
      // Whether the GitHub request is in flight, and whether the advisories' separate one is.
      //
      // Two flags rather than one because they are two requests with two failure modes: the
      // page's own is a single GraphQL call, and the Dependabot half needs a scope the rest of
      // the page does not and is allowed to fail on its own. `$fetchState.pending` is not
      // enough for either: it covers the first load and says nothing about Refresh, which is
      // the press most likely to be waited on.
      loading:    !cache.work,
      loadingAlerts: false,
      // Whether the advisories have been read at least once (even to nothing). Its spinner shows
      // only until then; after that the table stands and refreshes behind it, empty or not.
      alertsLoaded: cache.alertsLoaded,
      /**
       * The row whose secondary actions are open, on a phone.
       *
       * A Dependabot row has three: review it, merge it, and forget the review. Three buttons
       * in a cell of a three-column table at 390px is three buttons on three lines, each too
       * narrow to read - so the first one is the button and the rest are behind it. One row at
       * a time, because two open at once is the wrapping this exists to stop.
       */
      openActions: '',
      rowBusy:     {},
      // The workspaces that exist, so a row can say whether it already has one: each one's name,
      // repository and what it is for (step 17), which is how a row finds its own (workspaceOf).
      workspaces: cache.workspaces,
      /**
       * Which tab is showing, from the address so that a link opens on it - and read here in
       * `data` so the first fetch already knows which half of GitHub to read.
       */
      tab:        tabFromHash(this.$route?.hash),
      /**
       * Which sections of `work` have been read.
       *
       * `work` is no longer all-or-nothing: each tab fills its own part of it, so "is it loaded"
       * is a question per section rather than per page, and a tab that has not been opened is
       * not an empty table - it is one that has not been asked for.
       */
      sections:   { ...cache.sections },
      /**
       * How dev-api's GitHub queue stands: `fresh`, `stale` (drawn under a note), `setup` (no token)
       * or `unavailable` (nothing to draw, and why). Never an empty table that means "could not read".
       */
      queueStanding: cache.queueStanding,
      /** The one queue: everything waiting on this person, most pressing first. See priority.ts. */
      queue:        cache.queue,
      loadingQueue: false,
      queueLoaded:  cache.queueLoaded,
      // This person's own prompts, which is what a queued conversation opens on.
      // The repository's open Dependabot advisories, and why they could not be read when they
      // could not be. A token without the security tab is an ordinary thing, not a page error.
      /** The tracker tab: stored stages, followed issues, and the follow box. */
      stages:      {},
      /**
       * The workspace statuses the priority queue reads, kept rather than dropped.
       *
       * The tracker's stage comes from the same place the workspace column's does (see
       * issueStage), and that place is a status. They were read here, used once for the
       * queue's ranking and thrown away.
       */
      statuses:    cache.statuses,
      tracked:     [],
      followed:    [],
      adding:      '',
      addError:    '',
      trackerBusy: false,
      trackerLoaded: false,
      loadingTracker: false,
      /** The Jira queue: the SURE bugs this team owns, by the filters the team maintains. */
      jira:        null,
      loadingJira: false,
      jiraLoaded:  false,
      jiraError:   '',
      alerts:     cache.alerts,
      botPrs:     cache.botPrs,
      botReviews: cache.botReviews,
      alertError: cache.alertError,
      notice:     '',
      settingsTo: { name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } },
    };
  },

  computed: {
    /**
     * The stages an issue goes through, which are a fix's stages. The same `stepsFor` the
     * workspace rail uses, so an issue reads the same here as on its own workspace page.
     */
    trackerSteps() {
      return stagesFor('fix');
    },

    /**
     * The assigned issues and the followed ones as one list.
     *
     * One table, because the question this tab answers - what am I following through its stages
     * - does not care how an issue got here. A followed one carries `followed` so its row can
     * say so and offer to stop.
     */
    trackerRows() {
      const mine = new Set((this.work?.issues || []).map((issue) => issue.key));
      const extra = this.followed.filter((issue) => !mine.has(issue.key));

      return issueRowsFrom([...(this.work?.issues || []), ...extra.map((issue) => ({ ...issue, followed: true }))]);
    },

    /** Whether the tab on screen is reading: what Refresh says and whether it can be pressed. */
    busy() {
      return {
        dependabot: this.loadingAlerts, priority: this.loadingQueue, jira: this.loadingJira, tracker: this.loadingTracker,
      }[this.tab] ?? this.loading;
    },

    // The two tables' own last columns: when you last reviewed something that is waiting on
    // you, and when anyone last said anything on something you wrote. Computed rather than
    // fixed, because which columns there are depends on how wide the window is.
    reviewHeaders() {
      return columns([
        {
          name: 'reviewed', label: 'My last review', value: 'reviewedAt', width: 130
        },
        {
          name: 'updated', label: 'Updated', value: 'updatedAt', sort: ['updatedAt:desc'], width: 110
        },
      ], this.narrow, true);
    },

    /**
     * The queue's columns: where it is in the order, what it is, what it wants, and why.
     *
     * `rank` is sortable and sorted by default so the table keeps the order the heuristic put
     * the rows in - a SortableTable with no sort of its own sorts by its first column, which
     * would throw the whole point away. Sorting by another column is still allowed: "show me
     * everything that wants a review" is a fair question to ask of it.
     */
    queueHeaders() {
      const all = [
        {
          name: 'rank', label: '#', value: 'rank', sort: ['rank'], width: 44
        },
        {
          name: 'what', label: 'Work', value: 'what', sort: ['what'], width: 150
        },
        {
          name: 'title', label: 'What it is', value: 'title', sort: ['title']
        },
        {
          name: 'needs', label: 'What it needs from you', value: 'needs', sort: ['needs'], width: 250
        },
        {
          name: 'why', label: 'Why', value: 'why', sort: ['why'], width: 300
        },
      ];

      // A phone keeps the three that answer the only question it is held to: how urgent, what,
      // and what to do. The widths go with the dropped columns, for the reason `narrowed` gives.
      return this.narrow ? narrowed(all, ['rank', 'what', 'needs']) : all;
    },

    mineHeaders() {
      return columns([
        {
          name: 'updated', label: 'Last update', value: 'updatedAt', sort: ['updatedAt:desc'], width: 110
        },
        {
          name: 'commented', label: 'Last comment', value: 'commentedAt', width: 120
        },
      ], this.narrow);
    },

    issueHeaders() {
      return issueHeadersFor(this.narrow);
    },

    /**
     * What each table sorts by, which cannot be a column the phone has just dropped.
     *
     * SortableTable is told a column name, and the two most useful defaults here - the board
     * status and when a bump was last touched - are exactly the columns not worth a phone's
     * width. Naming a column that is not in the headers leaves the table unsorted.
     */
    issueSort() {
      return this.narrow ? 'number' : 'status';
    },

    botSort() {
      return this.narrow ? 'pr' : 'updated';
    },

    botHeaders() {
      return this.narrow ? narrowed(BOT_COLUMNS, NARROW_BOT_COLUMNS) : BOT_COLUMNS;
    },

    alertHeaders() {
      return this.narrow ? narrowed(ALERT_COLUMNS, NARROW_ALERT_COLUMNS) : ALERT_COLUMNS;
    },

    jiraHeaders() {
      return this.narrow ? narrowed(JIRA_COLUMNS, NARROW_JIRA_COLUMNS) : JIRA_COLUMNS;
    },

    /** The issues with their board rank on them, zero-padded so the table sorts it as text. */
    issueRows() {
      return issueRowsFrom(this.work?.issues);
    },

    projectStatusError() {
      return this.work?.projectStatusError || '';
    },

    /**
     * What to say about the GitHub queue, when there is something: why it is not current, or why
     * there is none. Empty when it is fresh.
     */
    queueNote() {
      const standing = this.queueStanding;

      if (!standing || standing.state === 'fresh') {
        return '';
      }
      // Rows from before are kept on screen under the reason, so the reason says they are old.
      const kept = standing.state === 'unavailable' && this.work ? ' What is shown was read before.' : '';

      return `${ standing.note }${ kept }`;
    },

    /** Whether the GitHub half cannot be had at all: nothing from it is a finished queue. */
    queueMissing() {
      return !this.work && ['unavailable', 'setup'].includes(this.queueStanding?.state);
    },

    /**
     * The repository My Work is about: the one the default app clones, or the first app that
     * declares one. Apps Plus apps carry it as a `repo` value.
     */
    repo() {
      const preferred = this.apps.find((app) => app.id === DEFAULT_APP && app.repo);

      return (preferred || this.apps.find((app) => !!app.repo))?.repo || '';
    },

    /**
     * What is waiting on you, in the order it wants your attention.
     *
     * The trouble with the old sort was its tiebreaker: oldest-updated-first, which buried a PR
     * you were asked to review a minute ago under ones that have sat untouched for days - so the
     * thing that most needs you was at the bottom. This orders by how much each is actually on
     * your desk, and breaks ties by *recent* activity rather than stale age:
     *
     *   1. approved by you sinks to the bottom - it is off your desk whatever else is true;
     *   2. on your desk first: GitHub is requesting your review, or it changed since you reviewed,
     *      or you have never reviewed it - versus one you reviewed and are only waiting on;
     *   3. an explicit (re-)review request beats the rest, since that is GitHub asking you by name;
     *   4. then one that changed since your last review (they answered you), over one that has not;
     *   5. green CI before red, because reviewing a branch that does not build gets asked for again;
     *   6. most recently active first - the one just pushed or just requested is the live one;
     *   7. oldest opened as the final tiebreak, so nothing waits for ever.
     */
    reviewing() {
      const changedSince = (pr) => !!pr.reviewedAt && Date.parse(pr.pushedAt || pr.updatedAt || 0) > Date.parse(pr.reviewedAt || 0);
      const onDesk = (pr) => !pr.approved && (pr.reviewRequested || changedSince(pr) || !pr.reviewedAt);
      const recency = (pr) => Date.parse(pr.updatedAt || pr.createdAt || 0);

      return [...(this.work?.reviewing || [])].sort((a, b) => (
        Number(a.approved) - Number(b.approved) ||
        Number(onDesk(b)) - Number(onDesk(a)) ||
        Number(!!b.reviewRequested) - Number(!!a.reviewRequested) ||
        Number(changedSince(b)) - Number(changedSince(a)) ||
        Number(!!a.checks?.failing) - Number(!!b.checks?.failing) ||
        recency(b) - recency(a) ||
        Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0)
      ));
    },

    /**
     * Your own, most urgent first.
     *
     * What these want from you is work rather than judgement: something red is something to fix,
     * a draft is further from done than an open one, and approved-and-green is the bottom, where
     * a pull request that only needs merging belongs. Ties break by recent activity, so the one
     * you (or CI) touched last is the one in front of you.
     */
    mine() {
      const recency = (pr) => Date.parse(pr.updatedAt || pr.createdAt || 0);

      return [...(this.work?.mine || [])].sort((a, b) => (
        Number(!!b.checks?.failing) - Number(!!a.checks?.failing) ||
        Number(a.approved) - Number(b.approved) ||
        Number(a.draft) - Number(b.draft) ||
        recency(b) - recency(a)
      ));
    },

    /**
     * The repositories the two lists span, for the subtitle.
     *
     * Capped, because this is a line under a heading rather than a list: someone who reviews
     * widely has a dozen of them and the page's own title ends up on the second line.
     */
    repos() {
      const all = [...(this.work?.reviewing || []), ...(this.work?.mine || [])].map((pr) => pr.repo);
      const unique = [...new Set(all)];
      const shown = unique.slice(0, 3).join(', ');

      return unique.length > 3 ? `${ shown } and ${ unique.length - 3 } more` : shown;
    },
  },

  methods: {
    /**
     * Read what the tab on screen shows, and nothing else.
     *
     * It used to read both halves on every load and every poll: the person's own pull requests
     * and issues in one GraphQL round trip, and the repository's advisories and Dependabot pull
     * requests in another - the second needing a token scope the first does not. Most visits are
     * to one half. So each tab reads its own, the poll refreshes whichever is showing, and the
     * Refresh button means "this tab".
     */
    async refresh(force) {
      // The Refresh button passes its click, which asks dev-api to read GitHub now; a load or a tab
      // change passes false and reads what dev-api has.
      const now = !!force;

      if (this.tab === 'priority') {
        await this.refreshPriority();

        return;
      }
      if (this.tab === 'dependabot') {
        await this.refreshDependabot();

        return;
      }
      if (this.tab === 'jira') {
        await this.refreshJira(now);

        return;
      }
      if (this.tab === 'tracker') {
        await this.refreshTracker();

        return;
      }
      await this.refreshQueue(now);
    },

    /**
     * The timer's read: only what is not pushed. The GitHub sections and the Jira tab hear dev-api
     * when they move, so reading them again on a timer would be the polling step B4b took away.
     */
    async tick() {
      if (['priority', 'dependabot', 'tracker'].includes(this.tab)) {
        await this.refresh(false);
      }
    },

    /**
     * dev-api's queue, as heard: drawn when there is one, and how it stands either way. A queue that
     * cannot be had leaves what was drawn on screen (stale, under the reason) rather than clearing it.
     */
    takeQueue(queue) {
      this.queueStanding = queue.standing;
      cache.queueStanding = queue.standing;
      if (!queue.work) {
        return;
      }
      this.work = queue.work;
      cache.work = queue.work;
      if (!QUEUE_SECTIONS.every((section) => this.sections[section])) {
        this.sections = { ...this.sections, ...Object.fromEntries(QUEUE_SECTIONS.map((section) => [section, true])) };
        cache.sections = this.sections;
      }
    },

    /**
     * The queue: every source, because it is the one view that is about all of them.
     *
     * It is the heaviest read on the page and it is the only one that has to be - the point of
     * it is the comparison. It reuses whatever the other tabs have already read this visit, so
     * arriving here after looking at either of them costs only the half that is missing, and the
     * workspace stages come from the same cache the sidebar fills.
     */
    async refreshPriority() {
      this.loadingQueue = true;
      this.error = '';

      try {
        const workspaces = await listAllWorkspaces().catch(() => []);
        // The GitHub half is dev-api's queue, read once whatever the section tabs have read; Focus's
        // config is what the deck ranks with, so this tab ranks with it too (rankInputs).
        const [queue, dependabot, cached, focus] = await Promise.all([
          QUEUE_SECTIONS.every((section) => this.sections[section]) ? Promise.resolve(null) : readMyWorkQueue(),
          this.alertsLoaded ? Promise.resolve(null) : dependabotData(this.repo).catch(() => null),
          workspaceStatuses(workspaces).catch(() => ({})),
          readFocusConfig().catch(() => null),
        ]);

        if (queue) {
          this.takeQueue(queue);
        }

        // The stages are the best signal this list has, and `workspaceStatuses` hands back
        // whatever has been read so far - it starts a read for the rest and returns. On a cold
        // tab that is nothing, so the queue would rank a review workspace by what GitHub alone
        // can see and miss that its agent has already finished and left findings waiting. So the
        // ones with no read yet are read now, in parallel: a handful of memoised PR reads, on the
        // one tab that is explicitly the expensive one.
        const statuses = { ...cached };
        const unread = Object.entries(statuses).filter(([, status]) => !status.readAt).map(([name]) => name);

        await Promise.all(unread.map(async(name) => {
          statuses[name] = await readStatusNow(name).catch(() => statuses[name]);
        }));

        if (dependabot) {
          this.alerts = (dependabot.groups || []).map((group) => ({ ...group, key: group.slug }));
          this.botPrs = (dependabot.prs || []).map((pr) => ({ ...pr, key: pr.number, repo: this.repo }));
          this.alertsLoaded = true;
          cache.alerts = this.alerts;
          cache.botPrs = this.botPrs;
          cache.alertsLoaded = true;
        }
        if (!Object.keys(this.botReviews || {}).length) {
          this.botReviews = await dependabotReviews().catch(() => ({}));
          cache.botReviews = this.botReviews;
        }

        this.takeWorkspaces(workspaces);

        this.statuses = statuses;
        cache.statuses = statuses;
        this.queue = priorityQueue(rankInputs({
          work:       this.work,
          statuses,
          workspaces: this.workspaces,
          dependabot: { groups: this.alerts, prs: this.botPrs },
          botReviews: this.botReviews,
          repo:       this.repo,
          agentOf,
          weights:    focus?.weights,
          tasks:      focus?.tasks,
          repos:      focus?.repos,
          without:    focus?.without,
        })).map((item, index) => ({ ...item, rank: index + 1 }));
        cache.queue = this.queue;
        cache.queueLoaded = true;
        this.queueLoaded = true;
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loadingQueue = false;
      }
    },

    /**
     * The GitHub tabs' tables: dev-api's queue, which answers every section at once, and the
     * workspace names and apps beside it. `now` (Refresh) asks dev-api to read GitHub first.
     *
     * The three local reads stay shared: they are in-cluster lists, they are needed by every tab,
     * and they are what `repo` is derived from.
     */
    async refreshQueue(now = false) {
      this.error = '';
      this.loading = true;

      try {
        const [queue, workspaces, apps] = await Promise.all([
          now ? refreshMyWorkQueue() : readMyWorkQueue(),
          listAllWorkspaces().catch(() => []),
          listApps(this.$store).catch(() => []),
        ]);

        this.apps = apps;
        this.takeWorkspaces(workspaces);
        // Kept for the next visit; see the module-level cache.
        cache.apps = this.apps;
        // A queue that cannot be had keeps the last-good results on screen under the reason, rather
        // than blanking the page; a first load with nothing cached draws the reason alone.
        this.takeQueue(queue);
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
      }
    },

    // ── The tracker tab ───────────────────────────────────────────────────────────────────
    //
    // Moved here from a page of its own. It is the same issues the Issues tab lists, followed
    // one at a time rather than glanced at, so it belongs beside them: a person looking for an
    // issue should not have to know which of two places this product put it.

    /**
     * How far along an issue is, from the one place that decides it.
     *
     * This used to look the issue up in the stored stages and show nothing when it found
     * nothing - so an issue whose workspace had been deleted, or that was fixed before this
     * product existed, had no stages at all even with its pull request merged. issueStage.mjs
     * holds the order now, and the workspace column asks the same thing.
     */
    trackerStage(issue) {
      return issueStage(issue, {
        workspace: issueWorkspaceName(this.workspaces, issue),
        statuses:  this.statuses,
        stages:    this.stages,
        steps:     this.trackerSteps.map((step) => step.key),
      });
    },

    trackerStageFor(issue) {
      return this.trackerStage(issue).index;
    },

    trackerRoundFor(issue) {
      return this.trackerStage(issue).round;
    },

    trackerHasWorkspace(issue) {
      return hasIssueWorkspace(this.workspaces, issue);
    },

    trackerWorkspaceTo(issue) {
      return issueWorkspaceLocation(this.workspaces, issue);
    },

    /**
     * An issue key from whatever was typed: `19152`, `#19152`, a GitHub URL, or
     * `owner/repo#19152`. Null when there is no number in it.
     */
    parseIssueKey(text) {
      const raw = String(text || '').trim();
      const url = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(raw);

      if (url) {
        return `${ url[1] }#${ Number(url[2]) }`;
      }
      const qualified = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(raw);

      if (qualified) {
        return `${ qualified[1] }#${ Number(qualified[2]) }`;
      }
      const bare = /^#?(\d+)$/.exec(raw);

      return bare ? `${ DEFAULT_REPO }#${ Number(bare[1]) }` : null;
    },

    async readFollowed() {
      const byRepo = {};

      for (const key of this.tracked) {
        const [repo, number] = String(key).split('#');

        if (repo && number) {
          (byRepo[repo] = byRepo[repo] || []).push(Number(number));
        }
      }

      const lists = await Promise.all(Object.entries(byRepo)
        .map(([repo, numbers]) => issuesByNumber(repo, numbers).catch(() => [])));

      this.followed = lists.flat();
    },

    async follow() {
      this.addError = '';
      const key = this.parseIssueKey(this.adding);

      if (!key) {
        this.addError = 'An issue number, or a link to one.';

        return;
      }
      if (this.tracked.includes(key)) {
        this.addError = `${ key } is already followed.`;

        return;
      }
      this.trackerBusy = true;

      try {
        const [repo, number] = key.split('#');
        const found = await issuesByNumber(repo, [Number(number)]);

        // Checked before it is saved: a number nobody can resolve would otherwise be followed
        // for ever as a row that never appears.
        if (!found.length) {
          this.addError = `${ key } could not be read. Check the number, and that the token can see that repository.`;

          return;
        }
        this.tracked = [...this.tracked, key];
        // The one key, not this page's list: a follow made in another tab meanwhile stays (step 13).
        await patchPrefs([{ op: 'add', path: 'trackedIssues', value: key }]);
        this.followed = [...this.followed.filter((issue) => issue.key !== key), ...found];
        this.adding = '';
      } catch (e) {
        this.addError = e.message || String(e);
      } finally {
        this.trackerBusy = false;
      }
    },

    async unfollow(issue) {
      this.tracked = this.tracked.filter((key) => key !== issue.key);
      this.followed = this.followed.filter((one) => one.key !== issue.key);
      await patchPrefs([{ op: 'remove', path: 'trackedIssues', value: issue.key }]).catch((e) => {
        this.error = e.message || String(e);
      });
    },

    /**
     * The tracker needs the issues this page already reads, plus the stored stages and whatever
     * is followed. The issues come from the `issues` section, so opening this tab after the
     * Issues tab costs nothing more: the stages are dev-api's status document, which this tab
     * follows anyway (step 9), where they were a read of the stage store.
     */
    async refreshTracker() {
      this.error = '';
      this.loadingTracker = true;

      try {
        if (!this.sections.issues) {
          await this.refreshQueue();
        }

        const [stages, prefs] = await Promise.all([
          storedStages().catch(() => ({})),
          readPrefs().catch(() => ({ trackedIssues: [] })),
        ]);

        this.stages = stages;
        this.tracked = prefs.trackedIssues || [];
        await this.readFollowed();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loadingTracker = false;
        this.trackerLoaded = true;
      }
    },

    /**
     * The Jira queue, which is its own tab for the reason the others are: it is a different
     * system, on a different credential, and most visits do not want it.
     *
     * Its own error too. Jira is reached through dev-api with a token this page cannot see, so
     * a token that has expired costs this tab and says so, rather than reading as an empty
     * queue - which is what "no bugs" and "no token" look like to each other.
     *
     * A queue already drawn stays drawn when a read fails, under the reason: dev-api, or
     * external-services-api behind it (which makes the Jira calls since step B2), not answering for
     * a rollout's few seconds is not an empty queue, and the next visit reads it again.
     */
    async connectJira() {
      if (await promptForSecret('jira')) {
        await this.refreshJira(true);
      }
    },

    async refreshJira(now = false) {
      this.jiraError = '';
      this.loadingJira = true;
      this.followJira();

      try {
        this.jira = await jiraQueue(now);
      } catch (e) {
        this.jiraError = e.message || String(e);
      } finally {
        this.loadingJira = false;
        this.jiraLoaded = true;
      }
    },

    /**
     * Hear the Jira queue while its tab is open: dev-api reads it once a minute for a page that
     * watches it, and pushes it when it moved. A dev-api older than the route never pushes it, and
     * the tab's own read (refreshJira) still works against it.
     */
    followJira() {
      this.unwatchJira ||= watchJiraQueue((queue) => {
        this.jira = queue;
        this.jiraError = '';
      });
    },

    /**
     * The rota: advisories and Dependabot pull requests.
     *
     * Its own error, because the alerts belong to a repository and need a permission the rest of
     * this page does not - so a token without it costs this tab and nothing else. It also reads
     * the workspace names, since its rows say whether a fix already has one and this tab can be
     * the first thing opened.
     */
    async refreshDependabot() {
      this.alertError = '';
      this.loadingAlerts = true;

      try {
        const [dependabot, workspaces] = await Promise.all([
          dependabotData(this.repo),
          listAllWorkspaces().catch(() => []),
        ]);

        this.alerts = (dependabot.groups || []).map((group) => ({ ...group, key: group.slug }));
        this.botPrs = (dependabot.prs || []).map((pr) => ({ ...pr, key: pr.number, repo: this.repo }));
        this.takeWorkspaces(workspaces);
        this.botReviews = await dependabotReviews().catch(() => ({}));
        this.refreshBotReviews().catch(() => {});
      } catch (e) {
        this.alerts = [];
        this.botPrs = [];
        this.alertError = e.message || String(e);
      } finally {
        this.loadingAlerts = false;
        this.alertsLoaded = true;
        cache.alertsLoaded = true;
        cache.alerts = this.alerts;
        cache.botPrs = this.botPrs;
        cache.botReviews = this.botReviews;
        cache.alertError = this.alertError;
      }
    },

    /**
     * The tab changed: remember it, and read its half if this visit has not.
     *
     * Tabbed puts the name in the address itself, so nothing here touches the route - which is
     * also why a link to `#dependabot` lands on that tab with that tab's data and never
     * reads the other half at all.
     */
    async onTab(tab) {
      const name = tab?.selectedName || tab || 'daily';

      this.tab = tabFromHash(name);
      // The Jira queue is pushed only while its tab is open: dev-api reads Jira once a minute for a
      // page that watches it, and a page on another tab has no use for that.
      if (this.tab === 'jira' && this.jiraLoaded) {
        this.followJira();
      } else if (this.tab !== 'jira' && this.unwatchJira) {
        this.unwatchJira();
        this.unwatchJira = null;
      }

      const loaded = {
        dependabot: this.alertsLoaded, priority: this.queueLoaded, jira: this.jiraLoaded, tracker: this.trackerLoaded,
      }[this.tab] ?? !!this.sections[this.tab];

      if (!loaded) {
        await this.refresh();
      }
    },

    /** The workspaces as listed, kept as rows: a name, a repository and what it is for (step 17). */
    takeWorkspaces(workspaces) {
      this.workspaces = (workspaces || []).map((w) => ({
        name: w.name, repo: w.repo || '', identity: w.identity, createdAt: w.createdAt || '',
      }));
      cache.workspaces = this.workspaces;
    },

    /**
     * The work a pull request's row is about: the fix of the issue it closes, else a review of the
     * pull request itself - `issue-<n>` or `pr-<n>`, as the harness named its projects, with the
     * number in `context` so dev-api labels the workspace with it whatever it ends up called.
     */
    prWork(pr) {
      return pr.issue
        ? { base: `issue-${ pr.issue.number }`, context: { issue: pr.issue.number } }
        : { base: `pr-${ pr.number }`, context: { pr: pr.number } };
    },

    /**
     * The workspace that is this work, or '' for none: the newest listed workspace whose identity
     * says it is that issue's fix or that pull request's review, in the row's repository (step 17).
     * Not a name guessed from the number, which missed a leased workspace whose name had no room for
     * `lte-` and found another repository's workspace of the same number.
     */
    workspaceOf(context, repo) {
      return this.workspaces
        .filter((w) => w && typeof w === 'object' && identityIs(identityOf(w), w.repo || '', { repo: repo || this.repo, ...context }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0]?.name || '';
    },

    /** The workspace a pull request's row has, or ''. */
    workspaceName(pr) {
      return this.workspaceOf(this.prWork(pr).context, pr.repo);
    },

    /** A workspace by name, for the queue's second line. */
    workspaceRouteFor(name) {
      return {
        name:   WORKSPACE_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name },
      };
    },

    /** Where its workspace is: only offered when it has one (hasWorkspace). */
    workspaceTo(pr) {
      return this.workspaceRouteFor(this.workspaceName(pr));
    },

    hasWorkspace(pr) {
      return !!this.workspaceName(pr);
    },

    /**
     * What every action here says when it has started something.
     *
     * None of them navigate any more. They used to open the workspace they had just made, which
     * is one press per visit: the second row you wanted was on the page you had just left, and
     * getting back to it meant the sidebar and a scroll. Launching four reviews is a normal
     * thing to want to do from this page, so the page stays put and says what it started; the
     * row itself becomes a link to it, and the sidebar lists it.
     */
    started(name, what, row = null) {
      this.notice = `${ what } in ${ name }. It is in the sidebar; this page stays where it is so you can start another.`;
      // Until the next list says what it is for, what it was started for: the row it came from.
      if (row && !this.workspaces.some((w) => w.name === name)) {
        this.workspaces = [...this.workspaces, row];
        cache.workspaces = this.workspaces;
      }
    },

    /**
     * Start a workspace and nothing else: create it if it is not there, then open it. Unlike
     * Review and Start fix, it queues no conversation - it is just the environment, for when you
     * want to work in it yourself. Asks which Rancher to run on with the default app, the same as
     * the two actions that do open a conversation.
     *
     * `row` is the pull request or issue the button is on, and the workspace clones its
     * repository, through the same ensureWorkspace Review and Start fix use. It was made with the
     * Rancher values alone, so a row from rancher/security-ui-exts got a rancher/dashboard
     * checkout. `base` is the name asked for and `context` what the work is (step 17): dev-api
     * labels the workspace with it and answers the name it made it under, which is the one said.
     */
    async startWorkspace(base, context, row, done) {
      this.error = '';

      try {
        const repo = row.repo || this.repo;
        const name = this.workspaceOf(context, repo) || await ensureWorkspace(this.$store, base, row.title || '', repo, true, context);

        this.started(name, 'Workspace ready', { name, repo, identity: { kind: context.issue ? 'fix' : 'review', ...context } });
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** Start a pull request's row's workspace: its issue's fix, or its own review (prWork). */
    startPrWorkspace(pr, done) {
      const { base, context } = this.prWork(pr);

      return this.startWorkspace(base, context, pr, done);
    },

    /** Start an issue's row's workspace: its fix. */
    startIssueWorkspace(issue, done) {
      return this.startWorkspace(`issue-${ issue.number }`, { issue: issue.number }, issue, done);
    },

    /** The same two, for an issue, whose workspace is named for the issue rather than the PR. */
    hasIssueWorkspace(issue) {
      return !!this.workspaceOf({ issue: issue.number }, issue.repo);
    },

    issueWorkspaceTo(issue) {
      return this.workspaceRouteFor(this.workspaceOf({ issue: issue.number }, issue.repo));
    },

    /**
     * Review: make the workspace for this pull request, and open a conversation about it.
     *
     * Two halves, and the second is the point. A workspace with a checkout in it is a place to
     * work; a workspace with a conversation already asking about the right pull request is the
     * thing this page exists to save. The prompt is this person's own (see prompts.ts), and it
     * waits in the pod until the pane opens, so this does not have to wait for a workspace that
     * is still cloning.
     *
     * It ends on the workspace's Conversations tab, because that is where what it just queued
     * will appear.
     */
    /** Review a PR: a workspace for it and a conversation running the review skill. */
    async review(pr, done) {
      this.error = '';

      try {
        const started = await startPrReview(this.$store, pr, pr.repo || this.repo);

        this.started(started.workspace, `Reviewing #${ pr.number }`);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /**
     * Open a conversation in the workspace with a prompt queued for it.
     *
     * In the agent pod, namespaced by the workspace (see conversations.ts), so it is there the
     * moment the workspace exists rather than minutes later when its own pod has compiled. The
     * conversation opens with the prompt as its first message when its pane is first attached.
     */

    /**
     * Start fix on an issue: the workspace for it, and a conversation already about it.
     *
     * The same two steps Review takes on a pull request, with the other prompt. The workspace is
     * named for the issue, which is what the harness calls the project for one, so pressing this
     * twice lands in the same workspace rather than making a second.
     */
    async startFix(issue, done) {
      this.error = '';

      try {
        // Which also moves the issue to its board's Working column unless it is further along
        // (startIssueFix, setIssueStatus). The row shows what the board now says; a refusal is
        // said beside the fix having started, because a status that silently stays Backlog
        // reads as the button not having worked.
        const started = await startIssueFix(this.$store, issue, issue.repo || this.repo);

        if (started.board) {
          this.applyIssueStatus(issue.key, started.board);
        }
        if (started.boardError) {
          this.error = `The fix started, but its board status could not be set to Working: ${ started.boardError }`;
        }

        this.started(started.workspace, `Fixing #${ issue.number }`);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /**
     * Set an issue's board status in place, in the list and the cross-visit cache both (they are
     * the same object), so the change shows the moment it lands rather than after the next poll.
     */
    applyIssueStatus(key, status) {
      for (const issue of this.work?.issues || []) {
        if (issue.key === key) {
          issue.projectStatus = status;
        }
      }
    },

    /**
     * Run one step of the team's triage process on a bug.
     *
     * Which step is the bug's own status's, not the queue's - see actionForBug: "All Team Bugs"
     * holds every unresolved state at once, and the step a row offers has to be the step that
     * row is waiting on.
     *
     * It ends in the bug's workspace, like Review and Start fix do, because that is where the
     * conversation it just queued will appear - and where the reproduction's recordings land.
     */
    async startTriage(bug, cat, done) {
      this.error = '';

      try {
        const action = actionForBug(bug, cat);
        const started = await startJiraTriage(this.$store, bug, action);

        this.started(started.workspace, `${ TRIAGE_ACTIONS[action].label } ${ bug.key }`);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** What the triage button on this row says, or nothing where no step covers the status. */
    triageLabel(bug, cat) {
      return TRIAGE_ACTIONS[actionForBug(bug, cat)]?.label || '';
    },

    /**
     * Start fix on a Dependabot advisory.
     *
     * Named for the advisory rather than the package, because one advisory is one piece of work
     * however many packages and files it touches. GHSA ids are lowercase-safe and already look
     * like a name.
     */
    async startAlertFix(group, done) {
      this.error = '';

      try {
        const started = await startAlertFix(this.$store, group, this.repo);

        this.started(started.workspace, `Fixing ${ group.slug || 'the advisory' }`);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /**
     * The two steps every one of these actions is: make the workspace, queue the conversation.
     *
     * One function because the difference between fixing an issue, reviewing a pull request and
     * clearing an advisory is which prompt and what is substituted into it. Everything else -
     * creating the workspace if it is not there, waiting for its pod, going to it - is the same.
     */

    /** How severe, in the one word GitHub uses, coloured the way the rest of the page is. */
    statusHue(status) {
      return hueOfStatus(status);
    },

    /**
     * The milestone's due date, for the column's tooltip.
     *
     * A title alone does not say whether the date it is named for has passed, and `25.01` means
     * nothing to anybody who does not already know the release calendar.
     */
    milestoneDue(row) {
      return dueOfMilestone(row);
    },

    severityTone(severity) {
      return {
        critical: 'error', high: 'error', medium: 'warning', low: 'muted'
      }[severity] || 'muted';
    },

    /**
     * Run the failed jobs again, on every workflow that has one.
     *
     * The rows are not refreshed afterwards, deliberately: GitHub takes a moment to move a rerun
     * job out of its failed state, and a table that redrew immediately would show the same red
     * counts and read as a button that did nothing. The next Refresh shows it.
     */
    async rerun(pr, done) {
      this.error = '';

      try {
        await rerunFailedJobs(pr);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** Red CI on my PR: the harness's smart rerun, as a triage conversation. */
    async fixCi(pr, done) {
      this.error = '';

      try {
        const started = await startCiTriage(this.$store, pr, pr.repo || this.repo);

        this.started(started.workspace, `Triaging CI on #${ pr.number }`);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    async merge(pr, done) {
      this.error = '';

      if (!await this.askQuestion({
        title: `Squash and merge #${ pr.number }?`, message: pr.title, confirmLabel: 'Squash and merge'
      })) {
        done(false);

        return;
      }

      try {
        await mergePr(pr.number, pr.repo || this.repo);
        done(true);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /**
     * Whether this row has anything worth putting behind a caret.
     *
     * A row with no review has one action - Review - and nothing to hide. A row with one
     * always has at least "forget this review", and Approve & merge as well when the verdict
     * came back MERGE. So the question is simply whether it has been reviewed.
     */
    hasMoreActions(row) {
      return !!this.botReview(row);
    },

    /** Mobile split-button options: primary action first, secondary actions in the caret menu. */
    reviewingActions(row) {
      return [
        { id: 'review', label: 'Review', icon: 'icon-eye' },
        { id: 'workspace', label: this.hasWorkspace(row) ? 'Open workspace' : 'Start workspace', icon: 'icon-folder' },
        ...(row.runs?.length ? [{ id: 'rerun', label: 'Rerun failed jobs', icon: 'icon-refresh' }] : []),
      ];
    },

    mineActions(row) {
      const failing = !!(row.checks && row.checks.failing);
      const mergeDisabled = !!(row.draft || (row.checks && (row.checks.failing || row.checks.pending)));
      const primary = failing
        ? { id: 'fix-ci', label: 'Fix CI', icon: 'icon-ai' }
        : { id: 'merge', label: 'Merge', icon: 'icon-checkmark', disabled: mergeDisabled };

      return [
        primary,
        ...(row.runs?.length ? [{ id: 'rerun', label: 'Rerun failed jobs', icon: 'icon-refresh' }] : []),
        ...(!failing ? [] : [{ id: 'merge', label: 'Merge', icon: 'icon-checkmark', disabled: mergeDisabled }]),
        { id: 'workspace', label: this.hasWorkspace(row) ? 'Open workspace' : 'Start workspace', icon: 'icon-folder' },
      ];
    },

    issueActions(row, tracker = false) {
      const hasWs = tracker ? this.trackerHasWorkspace(row) : this.hasIssueWorkspace(row);

      return [
        { id: 'fix', label: 'Start fix', icon: 'icon-ai' },
        { id: 'workspace', label: hasWs ? 'Open workspace' : 'Start workspace', icon: 'icon-folder' },
        ...(tracker && row.followed ? [{ id: 'unfollow', label: 'Unfollow', icon: 'icon-close' }] : []),
      ];
    },

    botActions(row) {
      const review = this.botReview(row);
      const canMerge = review && review.verdict === 'merge';
      const mergeDisabled = !!(row.ci && (row.ci.failing || row.ci.pending));

      if (canMerge) {
        return [
          { id: 'merge', label: 'Approve & merge', icon: 'icon-checkmark', disabled: mergeDisabled },
          { id: 'review', label: 'Review again', icon: 'icon-eye' },
          { id: 'forget', label: 'Forget review', icon: 'icon-close' },
        ];
      }

      return [
        { id: 'review', label: review ? 'Review again' : 'Review', icon: 'icon-eye' },
        ...(review ? [{ id: 'forget', label: 'Forget review', icon: 'icon-close' }] : []),
      ];
    },

    runRowAction(kind, row, id) {
      const key = `${ kind }:${ row.key || row.number }`;

      if (this.rowBusy[key]) {
        return;
      }

      const run = (fn) => {
        this.rowBusy = { ...this.rowBusy, [key]: true };
        const done = () => {
          const next = { ...this.rowBusy };

          delete next[key];
          this.rowBusy = next;
        };

        Promise.resolve(fn(done)).catch(done);
      };

      if (kind === 'reviewing') {
        if (id === 'review') {
          return run((done) => this.review(row, done));
        }
        if (id === 'rerun') {
          return run((done) => this.rerun(row, done));
        }
        if (id === 'workspace') {
          return this.hasWorkspace(row) ? this.$router.push(this.workspaceTo(row)) : run((done) => this.startPrWorkspace(row, done));
        }
      } else if (kind === 'mine') {
        if (id === 'fix-ci') {
          return run((done) => this.fixCi(row, done));
        }
        if (id === 'merge') {
          if (row.draft || (row.checks && (row.checks.failing || row.checks.pending))) {
            return;
          }

          return run((done) => this.merge(row, done));
        }
        if (id === 'rerun') {
          return run((done) => this.rerun(row, done));
        }
        if (id === 'workspace') {
          return this.hasWorkspace(row) ? this.$router.push(this.workspaceTo(row)) : run((done) => this.startPrWorkspace(row, done));
        }
      } else if (kind === 'issue' || kind === 'tracker') {
        if (id === 'fix') {
          return run((done) => this.startFix(row, done));
        }
        if (id === 'unfollow') {
          return this.unfollow(row);
        }
        if (id === 'workspace') {
          const hasWs = kind === 'tracker' ? this.trackerHasWorkspace(row) : this.hasIssueWorkspace(row);
          const to = kind === 'tracker' ? this.trackerWorkspaceTo(row) : this.issueWorkspaceTo(row);

          return hasWs ? this.$router.push(to) : run((done) => this.startIssueWorkspace(row, done));
        }
      } else if (kind === 'bot') {
        if (id === 'merge') {
          if (row.ci && (row.ci.failing || row.ci.pending)) {
            return;
          }

          return run((done) => this.mergeBotPr(row, done));
        }
        if (id === 'review') {
          return run((done) => this.reviewBotPr(row, done));
        }
        if (id === 'forget') {
          return this.closeBotReview(row);
        }
      }
    },

    botReview(pr) {
      return this.botReviews[String(pr.number)] || null;
    },

    botVerdictLabel(pr) {
      const review = this.botReview(pr);

      if (!review) {
        return '';
      }
      if (review.verdict) {
        return review.verdict.toUpperCase();
      }

      return review.state === 'ended' ? 'no verdict' : 'reviewing';
    },

    botVerdictTone(pr) {
      const review = this.botReview(pr);

      if (!review || !review.verdict) {
        return 'muted';
      }

      return review.verdict === 'merge' ? 'success' : 'error';
    },

    async reviewBotPr(pr, done) {
      this.error = '';

      try {
        await startDependabotReview(this.$store, pr, this.repo);
        this.botReviews = await dependabotReviews().catch(() => this.botReviews);
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** Read every open bot review's pane and record what it says. */
    async refreshBotReviews() {
      for (const review of Object.values(this.botReviews)) {
        if (review.verdict) {
          continue;
        }

        const conversations = await listConversations(review.workspace).catch(() => []);
        const conversation = conversations.find((c) => c.id === review.conversation);

        if (conversation) {
          const next = await refreshDependabotReview(review, conversation.attach).catch(() => review);

          this.botReviews = { ...this.botReviews, [String(review.pr)]: next };
        }
      }
    },

    botConversationTo(pr) {
      const review = this.botReview(pr);

      return review ? {
        name:   WORKSPACE_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: review.workspace },
      } : null;
    },

    async closeBotReview(pr) {
      await closeDependabotReview(pr.number).catch(() => {});
      const next = { ...this.botReviews };

      delete next[String(pr.number)];
      this.botReviews = next;
    },

    async mergeBotPr(pr, done) {
      this.error = '';

      if (!await this.askQuestion({
        title:        `Approve and merge #${ pr.number }?`,
        message:      `${ pr.title } - approves, squash-merges, then deletes ${ pr.branch }.`,
        confirmLabel: 'Approve and merge',
      })) {
        done(false);

        return;
      }

      try {
        const r = await approveAndMerge(pr.number, this.repo);
        const branch = r.steps.find((step) => step.step === 'delete-branch');

        this.notice = `#${ pr.number } approved, merged${ branch?.ok ? ', branch deleted' : '' }.`;
        done(true);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /**
     * How long ago, in the one unit that is worth reading at a glance.
     *
     * The format is `5m ago`, `48d ago`, `2mo ago`: a pull request nobody has touched for two
     * months and one touched for forty-eight days are different in a way a date does not show
     * and this does. It was written here first and lives in chat-state.mjs now, where the rail
     * and the conversation read it too - `never` stays this page's word for no date at all.
     */
    ago(when) {
      return when ? agoOf(when) : 'never';
    },

    /**
     * What the CI cell says, as the harness says it: the counts that are the reason it is not a
     * tick, both of them, rather than whichever is worse.
     *
     * Nine pending and four failing are two different things to know and they are true at the
     * same time. The version that showed one number showed the failures and hid the fact that
     * half the run had not finished, which is the difference between "this is broken" and "this
     * is broken so far".
     */
    badges(checks) {
      if (!checks || !checks.total) {
        return [];
      }

      const out = [];

      if (checks.pending) {
        out.push({ label: `${ checks.pending } pending`, tone: 'warning' });
      }

      if (checks.failing) {
        out.push({ label: `${ checks.failing } failing`, tone: 'error' });
      }

      return out.length ? out : [{ label: '✓', tone: checks.state === 'SUCCESS' ? 'success' : 'muted' }];
    },
  },
};
</script>

<template>
  <Page
    title="My Work"
    lede="Pull requests, assigned issues, Jira bugs, and Dependabot alerts waiting on you."
    class="dev-my-work"
  >
    <template #lede>
      <span v-if="work">@{{ work.login }}<span v-if="repos"> &middot; {{ repos }}</span></span>
      <span v-else>What you wrote and what is waiting on you, from GitHub.</span>
    </template>
    <template #actions>
      <RcButton
        variant="tertiary"
        size="small"
        :left-icon="busy ? 'spinner' : 'refresh'"
        :disabled="busy"
        @click="refresh"
      >
        {{ busy ? 'Refreshing' : 'Refresh' }}
      </RcButton>
    </template>

    <!--
      A token that is missing and a token that is refused are different problems with the same
      shape, so the message says which and the button goes where either is fixed.
    -->
    <Banner
      v-if="notice"
      color="success"
      :closable="true"
      :label="notice"
      @close="notice = ''"
    />
    <!--
      How dev-api's GitHub queue stands, when it is not simply current: late, failing, not served yet
      by an older dev-api, or never read for want of a token. Over the tables it last drew, or where
      they would be - never in place of a reason, an empty table.
    -->
    <Banner
      v-if="queueNote"
      color="warning"
      data-testid="my-work-queue-standing"
    >
      <div class="dev-my-work__error">
        <span>{{ queueNote }}</span>
        <RcButton
          v-if="queueStanding && queueStanding.state === 'setup'"
          variant="secondary"
          size="small"
          @click="$router.push(settingsTo)"
        >
          Go to Settings
        </RcButton>
      </div>
    </Banner>
    <Banner
      v-if="error"
      ref="banner"
      color="warning"
    >
      <div class="dev-my-work__error">
        <span>{{ error }}</span>
        <RcButton
          variant="secondary"
          size="small"
          @click="$router.push(settingsTo)"
        >
          Go to Settings
        </RcButton>
      </div>
    </Banner>

    <!--
      Two tabs, because the page answers two different questions on two different rhythms.
      Daily is your own work - what you wrote and what is waiting on you. Dependabot is the
      rota: advisories to fix and bot bumps to wave through, which somebody looks at when it
      is their turn and nobody looks at otherwise.

      Tabbed keeps the chosen tab in the address (`#dependabot`), so a link goes straight
      to it and a reload comes back to it - and each tab reads only what it shows, so opening
      the page no longer waits on the half of GitHub you are not looking at.
    -->
    <Tabbed
      :default-tab="tab"
      class="dev-my-work__tabs"
      @changed="onTab"
    >
      <Tab
        name="reviewing"
        label="Reviewing"
        :weight="4"
      >
        <div
          v-if="loading && !sections.reviewing"
          class="dev-my-work__loading"
        >
          <i class="icon icon-spinner icon-spin" />
          <span>Reading the pull requests waiting on you&hellip;</span>
        </div>
        <Section
          v-if="sections.reviewing"
          title="PRs with me as a reviewer"
          :count="reviewing.length"
        >
          <DevTable
            :headers="reviewHeaders"
            :rows="reviewing"
            :rows-per-page="5"
          >
            <template #cell:state="{ row }">
              <span :class="row.draft ? 'text-muted' : 'dev-my-work__ok'">{{ row.draft ? 'Draft' : 'Open' }}</span>
            </template>
            <template #cell:approved="{ row }">
              <span :class="row.approved ? 'dev-my-work__ok' : 'text-muted'">{{ row.approved ? '✓' : '' }}</span>
            </template>
            <template #cell:pr="{ row }">
              <a
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ row.number }}</a>
            </template>
            <template #cell:repo="{ row }">
              <span class="dev-my-work__repo">{{ row.repo }}</span>
            </template>
            <template #cell:issue="{ row }">
              <a
                v-if="row.issue"
                :href="row.issue.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ row.issue.number }}</a>
              <span
                v-else
                class="text-muted"
              >&ndash;</span>
            </template>
            <template #cell:ci="{ row }">
              <div class="dev-my-work__ci">
                <span
                  v-for="badge in badges(row.checks)"
                  :key="badge.label"
                  class="dev-my-work__badge"
                  :class="`dev-my-work__badge--${ badge.tone }`"
                >{{ badge.label }}</span>
              </div>
            </template>
            <!--
              The workspace for this pull request. One that exists is a link to it; one that does not
              is a link to the create page with the name already filled in, which is the harness's
              "Start project" under the word this product uses.
            -->
            <template #cell:workspace="{ row }">
              <RcButton
                v-if="hasWorkspace(row)"
                variant="tertiary"
                size="small"
                @click="$router.push(workspaceTo(row))"
              >
                Workspace
              </RcButton>
              <AsyncButton
                v-else
                mode="apply"
                action-color="role-secondary"
                action-label="Start workspace"
                waiting-label="Starting"
                success-label="Started"
                size="sm"
                @click="(done) => startPrWorkspace(row, done)"
              />
            </template>
            <template #cell:actions="{ row }">
              <SplitButton
                v-if="narrow"
                variant="secondary"
                :options="reviewingActions(row)"
                :disabled="!!rowBusy[`reviewing:${ row.key || row.number }`]"
                @pick="(id) => runRowAction('reviewing', row, id)"
              >
                Review
              </SplitButton>
              <div
                v-else
                class="dev-my-work__actions"
              >
                <!-- Rerun the failed jobs, moved out of the CI column to sit with the row's actions. -->
                <AsyncButton
                  v-if="row.runs.length"
                  mode="apply"
                  action-color="role-secondary"
                  action-label="Rerun"
                  waiting-label="Asking"
                  success-label="Asked"
                  size="sm"
                  @click="(done) => rerun(row, done)"
                />
                <AsyncButton
                  mode="apply"
                  action-label="Review"
                  waiting-label="Opening"
                  success-label="Opened"
                  size="sm"
                  @click="(done) => review(row, done)"
                />
              </div>
            </template>
            <template #cell:reviewed="{ row }">
              <span :class="row.reviewedAt ? '' : 'text-muted'">{{ ago(row.reviewedAt) }}</span>
            </template>
            <template #cell:updated="{ row }">
              {{ ago(row.updatedAt) }}
            </template>
          </DevTable>

        </Section>
      </Tab>

      <Tab
        name="mine"
        label="My PRs"
        :weight="3"
      >
        <div
          v-if="loading && !sections.mine"
          class="dev-my-work__loading"
        >
          <i class="icon icon-spinner icon-spin" />
          <span>Reading the pull requests you wrote&hellip;</span>
        </div>
        <Section
          v-if="sections.mine"
          title="My PRs"
          :count="mine.length"
        >
          <DevTable
            :headers="mineHeaders"
            :rows="mine"
            :rows-per-page="5"
          >
            <template #cell:state="{ row }">
              <span :class="row.draft ? 'text-muted' : 'dev-my-work__ok'">{{ row.draft ? 'Draft' : 'Open' }}</span>
            </template>
            <template #cell:approved="{ row }">
              <span :class="row.approved ? 'dev-my-work__ok' : 'text-muted'">{{ row.approved ? '✓' : '' }}</span>
            </template>
            <template #cell:pr="{ row }">
              <a
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ row.number }}</a>
            </template>
            <template #cell:repo="{ row }">
              <span class="dev-my-work__repo">{{ row.repo }}</span>
            </template>
            <template #cell:issue="{ row }">
              <a
                v-if="row.issue"
                :href="row.issue.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ row.issue.number }}</a>
              <span
                v-else
                class="text-muted"
              >&ndash;</span>
            </template>
            <template #cell:ci="{ row }">
              <div class="dev-my-work__ci">
                <span
                  v-for="badge in badges(row.checks)"
                  :key="badge.label"
                  class="dev-my-work__badge"
                  :class="`dev-my-work__badge--${ badge.tone }`"
                >{{ badge.label }}</span>
              </div>
            </template>
            <template #cell:updated="{ row }">
              {{ ago(row.updatedAt) }}
            </template>
            <!--
              The workspace for this pull request. One that exists is a link to it; one that does not
              is a link to the create page with the name already filled in, which is the harness's
              "Start project" under the word this product uses.
            -->
            <template #cell:workspace="{ row }">
              <RcButton
                v-if="hasWorkspace(row)"
                variant="tertiary"
                size="small"
                @click="$router.push(workspaceTo(row))"
              >
                Workspace
              </RcButton>
              <AsyncButton
                v-else
                mode="apply"
                action-color="role-secondary"
                action-label="Start workspace"
                waiting-label="Starting"
                success-label="Started"
                size="sm"
                @click="(done) => startPrWorkspace(row, done)"
              />
            </template>
            <!--
              Nothing to do to your own pull request from here that GitHub does not do better, and the
              harness's own row says the same by leaving it empty.
            -->
            <template #cell:actions="{ row }">
              <SplitButton
                v-if="narrow"
                variant="secondary"
                :options="mineActions(row)"
                :disabled="!!rowBusy[`mine:${ row.key || row.number }`]"
                @pick="(id) => runRowAction('mine', row, id)"
              >
                {{ row.checks && row.checks.failing ? 'Fix CI' : 'Merge' }}
              </SplitButton>
              <div
                v-else
                class="dev-my-work__actions"
              >
                <!--
                  Rerun the failed jobs as they are, next to Fix CI which opens an agent to fix them:
                  the two CI actions sit together here rather than one in the CI column and one here.
                -->
                <AsyncButton
                  v-if="row.runs.length"
                  mode="apply"
                  action-color="role-secondary"
                  action-label="Rerun"
                  waiting-label="Asking"
                  success-label="Asked"
                  size="sm"
                  @click="(done) => rerun(row, done)"
                />
                <AsyncButton
                  v-if="row.checks && row.checks.failing"
                  mode="apply"
                  action-label="Fix CI"
                  waiting-label="Opening"
                  success-label="Opened"
                  size="sm"
                  @click="(done) => fixCi(row, done)"
                />
                <AsyncButton
                  mode="apply"
                  :action-color="row.checks && row.checks.failing ? 'role-secondary' : 'role-primary'"
                  action-label="Merge"
                  waiting-label="Merging"
                  success-label="Merged"
                  size="sm"
                  :disabled="!!(row.draft || (row.checks && (row.checks.failing || row.checks.pending)))"
                  @click="(done) => merge(row, done)"
                />
              </div>
            </template>
            <template #cell:commented="{ row }">
              <span :class="row.commentedAt ? '' : 'text-muted'">{{ ago(row.commentedAt) }}</span>
            </template>
          </DevTable>
        </Section>
      </Tab>

      <Tab
        name="issues"
        label="Issues"
        :weight="2"
      >
        <div
          v-if="loading && !sections.issues"
          class="dev-my-work__loading"
        >
          <i class="icon icon-spinner icon-spin" />
          <span>Reading the issues assigned to you&hellip;</span>
        </div>
        <Section
          v-if="sections.issues"
          title="Issues assigned to me"
          :count="work.issues.length"
        >
          <!--
            A blank Status column is almost always a missing scope rather than an untriaged board,
            and a tooltip on a dash is not where anyone looks for that. Said once, above the table.
          -->
          <Banner
            v-if="projectStatusError"
            color="warning"
          >
            {{ projectStatusError }}
            <a
              href="https://github.com/settings/tokens"
              target="_blank"
              rel="noopener noreferrer"
            >Edit the token</a>
          </Banner>
          <DevTable
            :headers="issueHeaders"
            :rows="issueRows"
            :default-sort-by="issueSort"
            :rows-per-page="5"
          >
            <template #cell:number="{ row }">
              <a
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ row.number }}</a>
            </template>
            <template #cell:repo="{ row }">
              <span class="dev-my-work__repo">{{ row.repo }}</span>
            </template>
            <!-- The labels, as the chips the harness draws them as. -->
            <template #cell:area="{ row }">
              <span
                v-for="label in row.labels"
                :key="label"
                class="dev-my-work__area"
              >{{ label }}</span>
            </template>
            <template #cell:status="{ row }">
              <a
                v-if="row.projectStatus && row.projectStatus.url"
                :href="row.projectStatus.url"
                target="_blank"
                rel="noopener noreferrer"
                class="dev-my-work__status"
                :class="`dev-my-work__status--${ statusHue(row.projectStatus) }`"
                :title="row.projectStatus.project"
              >{{ row.projectStatus.name }}</a>
              <span
                v-else-if="row.projectStatus"
                class="dev-my-work__status"
                :class="`dev-my-work__status--${ statusHue(row.projectStatus) }`"
                :title="row.projectStatus.project"
              >{{ row.projectStatus.name }}</span>
              <span
                v-else
                class="text-muted"
                :title="projectStatusError || 'Not on a project board'"
              >—</span>
            </template>
            <template #cell:milestone="{ row }">
              <a
                v-if="row.milestone && row.milestoneUrl"
                :href="row.milestoneUrl"
                target="_blank"
                rel="noopener noreferrer"
                :title="milestoneDue(row)"
              >{{ row.milestone }}</a>
              <span
                v-else-if="row.milestone"
                :title="milestoneDue(row)"
              >{{ row.milestone }}</span>
              <span
                v-else
                class="text-muted"
                title="Not in a milestone"
              >—</span>
            </template>
            <template #cell:age="{ row }">
              {{ ago(row.createdAt) }}
            </template>
            <!--
              An em dash where nothing says, rather than `ago('')`.

              `ago` reads an unparseable date as now - `Date.parse('') || Date.now()` - so an
              issue whose timeline carries no assignment event would have read "just now", which
              is the one answer that is certainly wrong.
            -->
            <template #cell:assigned="{ row }">
              <span
                v-if="row.assignedAt"
                :title="row.assignedAt"
              >{{ ago(row.assignedAt) }}</span>
              <span
                v-else
                class="text-muted"
                title="Nothing in the issue's timeline says when it was assigned"
              >—</span>
            </template>
            <template #cell:workspace="{ row }">
              <RcButton
                v-if="hasIssueWorkspace(row)"
                variant="tertiary"
                size="small"
                @click="$router.push(issueWorkspaceTo(row))"
              >
                Workspace
              </RcButton>
              <AsyncButton
                v-else
                mode="apply"
                action-color="role-secondary"
                action-label="Start workspace"
                waiting-label="Starting"
                success-label="Started"
                size="sm"
                @click="(done) => startIssueWorkspace(row, done)"
              />
            </template>
            <template #cell:actions="{ row }">
              <SplitButton
                v-if="narrow"
                variant="secondary"
                :options="issueActions(row, false)"
                :disabled="!!rowBusy[`issue:${ row.key || row.number }`]"
                @pick="(id) => runRowAction('issue', row, id)"
              >
                Start fix
              </SplitButton>
              <AsyncButton
                v-else
                mode="apply"
                action-label="Start fix"
                waiting-label="Opening"
                success-label="Opened"
                size="sm"
                @click="(done) => startFix(row, done)"
              />
            </template>
          </DevTable>
        </Section>
      </Tab>

      <!--
        The tracker: the same issues the Issues tab lists, followed through their stages.

        A tab rather than a page of its own. They are the same issues read at two depths - the
        glance, and the one being followed - and a person looking for an issue should not have to
        know which of two places this product put it.
      -->
      <Tab
        name="tracker"
        label="Tracker"
        :weight="1.8"
      >

      <!--
        Follow an issue GitHub will not hand over: somebody else's, or nobody's. A number is what
        a person has to hand; a pasted link is the other half of the time, so both work.
      -->
      <form
        class="dev-my-work__tracker__follow"
        @submit.prevent="follow"
      >
        <input
          v-model="adding"
          type="text"
          class="dev-my-work__tracker__follow-input"
          placeholder="Follow an issue: 19152, or a link to it"
          aria-label="Follow an issue"
          :disabled="trackerBusy"
        >
        <RcButton
          variant="secondary"
          size="small"
          type="submit"
          :disabled="trackerBusy || !adding.trim()"
        >
          {{ trackerBusy ? 'Reading…' : 'Follow' }}
        </RcButton>
        <span
          v-if="addError"
          class="dev-my-work__tracker__follow-error"
        >{{ addError }}</span>
      </form>

      <div
        v-if="loadingTracker && !trackerLoaded"
        class="dev-my-work__tracker__loading"
      >
        <i class="icon icon-spinner icon-spin" />
        <span>Reading the stages&hellip;</span>
      </div>

      <DevTable
        v-else
        :headers="issueHeaders"
        :rows="trackerRows"
        default-sort-by="status"
        :search="true"
        :rows-per-page="25"
        :sub-rows="true"
        :sub-expandable="true"
        :sub-expand-column="true"
      >
        <template #cell:number="{ row }">
          <a
            :href="row.url"
            target="_blank"
            rel="noopener noreferrer"
          >#{{ row.number }}</a>
          <span
            v-if="row.followed"
            class="dev-my-work__tracker__followed"
            title="Followed; not assigned to you"
          >followed</span>
        </template>

        <template #cell:status="{ row }">
          <a
            v-if="row.projectStatus && row.projectStatus.url"
            :href="row.projectStatus.url"
            target="_blank"
            rel="noopener noreferrer"
            class="dev-my-work__status"
            :class="`dev-my-work__status--${ statusHue(row.projectStatus) }`"
            :title="row.projectStatus.project"
          >{{ row.projectStatus.name }}</a>
          <span
            v-else-if="row.projectStatus"
            class="dev-my-work__status"
            :class="`dev-my-work__status--${ statusHue(row.projectStatus) }`"
            :title="row.projectStatus.project"
          >{{ row.projectStatus.name }}</span>
          <span
            v-else
            class="text-muted"
            title="Not on a project board"
          >&mdash;</span>
        </template>

        <template #cell:milestone="{ row }">
          <a
            v-if="row.milestone && row.milestoneUrl"
            :href="row.milestoneUrl"
            target="_blank"
            rel="noopener noreferrer"
            :title="milestoneDue(row)"
          >{{ row.milestone }}</a>
          <span
            v-else-if="row.milestone"
            :title="milestoneDue(row)"
          >{{ row.milestone }}</span>
          <span
            v-else
            class="text-muted"
            title="Not in a milestone"
          >&mdash;</span>
        </template>

        <template #cell:age="{ row }">
          {{ ago(row.createdAt) }}
        </template>

        <!-- An em dash where nothing says, rather than `ago('')`, which reads an unparseable
             date as now and would answer "just now". See MyWork's Assigned column. -->
        <template #cell:assigned="{ row }">
          <span
            v-if="row.assignedAt"
            :title="row.assignedAt"
          >{{ ago(row.assignedAt) }}</span>
          <span
            v-else
            class="text-muted"
            title="Nothing in the issue's timeline says when it was assigned"
          >&mdash;</span>
        </template>

        <template #cell:workspace="{ row }">
          <RcButton
            v-if="trackerHasWorkspace(row)"
            variant="tertiary"
            size="small"
            @click="$router.push(trackerWorkspaceTo(row))"
          >
            Workspace
          </RcButton>
          <AsyncButton
            v-else
            mode="apply"
            action-color="role-secondary"
            action-label="Start workspace"
            waiting-label="Starting"
            success-label="Started"
            size="sm"
            @click="(done) => startIssueWorkspace(row, done)"
          />
        </template>

        <template #cell:actions="{ row }">
          <SplitButton
            v-if="narrow"
            variant="secondary"
            :options="issueActions(row, true)"
            :disabled="!!rowBusy[`tracker:${ row.key || row.number }`]"
            @pick="(id) => runRowAction('tracker', row, id)"
          >
            Start fix
          </SplitButton>
          <div
            v-else
            class="dev-my-work__tracker__actions"
          >
            <AsyncButton
              mode="apply"
              action-label="Start fix"
              waiting-label="Opening"
              success-label="Opened"
              size="sm"
              @click="(done) => startFix(row, done)"
            />
            <RcButton
              v-if="row.followed"
              variant="link"
              size="small"
              title="Stop following this issue"
              @click="unfollow(row)"
            >
              Unfollow
            </RcButton>
          </div>
        </template>
        <!--
          The stages, under the issue they belong to.

          The same stepper the workspace rail draws (StageSteps) and the same stored stages, so
          an issue reads the same here as it does on its own workspace page. Read-only: this page
          lists stages, the rail is where one is moved.
        -->
        <template #sub-row="{ row, fullColspan }">
          <tr class="dev-my-work__tracker__stages-row">
            <td :colspan="fullColspan">
              <!--
                The workspace column's stepper, drawn tighter: this sits inside an expanded
                table row, where the column's vertical rhythm would be most of the row.
              -->
              <StageSteps
                class="stage-steps--tight"
                :steps="trackerSteps"
                :current-index="trackerStageFor(row)"
                :round="trackerRoundFor(row)"
              />
              <p
                v-if="trackerStageFor(row) < 0"
                class="dev-my-work__tracker__not-started"
              >
                Not started. Starting a workspace or a fix is what puts this issue on its first stage.
              </p>
            </td>
          </tr>
        </template>
      </DevTable>
      </Tab>

      <!--
        Jira: the SURE bugs this team owns, in the queues the team's own saved filters define.
        Lifted from the harness along with the data; see jira.ts.
      -->
      <Tab
        name="jira"
        label="Jira"
        :weight="1.5"
      >
        <div
          v-if="loadingJira && !jiraLoaded"
          class="dev-my-work__loading"
        >
          <i class="icon icon-spinner icon-spin" />
          <span>Reading the SURE queue from Jira&hellip;</span>
        </div>

        <template v-else>
          <!-- Above the queue it could not read again, which stays as it was last read. -->
          <Banner
            v-if="jiraError"
            color="warning"
            data-testid="my-work-jira-error"
          >
            {{ jiraError }}<template v-if="jira">
              The queue below is as it was last read.
            </template>
          </Banner>

          <!--
            One message for both halves of the same answer. A token that was never set and one
            Jira has stopped accepting are indistinguishable from here, and both are fixed in the
            same place, so saying "no token" alone would send somebody looking for a field that is
            already filled in.
          -->
          <Banner
            v-if="jira && !jira.configured"
            color="info"
            data-testid="my-work-jira-unconfigured"
          >
            <span>No Jira token, or Jira would not accept the one that is set.</span>
            <RcButton
              variant="secondary"
              size="small"
              style="margin-left: 12px;"
              data-testid="my-work-connect-jira"
              @click="connectJira"
            >
              Connect Jira
            </RcButton>
          </Banner>

          <template v-else-if="jira">
            <p
              class="dev-my-work__jira-who"
              data-testid="my-work-jira-who"
            >
              <span v-if="jira.login">Signed in to Jira as {{ jira.login }}</span>
              <a
                :href="jira.dashboardUrl"
                target="_blank"
                rel="noopener noreferrer"
              >Open the team dashboard</a>
            </p>

            <Section
              v-for="cat in jira.categories"
              :key="cat.id"
              :count="cat.total"
            >
              <template #title>
                <a
                  :href="cat.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ cat.label }}</a>
              </template>
              <template #badges>
                <span class="dev-my-work__jira-hint">{{ cat.hint }}</span>
              </template>

              <Banner
                v-if="cat.error"
                color="warning"
              >
                This filter could not be read: {{ cat.error }}
              </Banner>

              <p
                v-else-if="!cat.bugs.length"
                class="text-muted dev-my-work__jira-empty"
              >Nothing in this queue.</p>

              <DevTable
                v-else
                :headers="jiraHeaders"
                :rows="cat.bugs"
              >
                <template #cell:bug="{ row }">
                  <a
                    :href="row.url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >{{ row.key }}</a>
                </template>
                <template #cell:priority="{ row }">
                  {{ row.priority || '—' }}
                </template>
                <template #cell:assignee="{ row }">
                  {{ row.assignee ? row.assignee.displayName : '—' }}
                </template>
                <!-- Business days, and red once the status's own deadline has passed. -->
                <template #cell:age="{ row }">
                  <span
                    :class="{ 'dev-my-work__jira-overdue': row.overdue }"
                    :title="row.overdue ? 'Past the deadline for this status' : 'Business days since it was raised'"
                  >{{ row.ageDays }}d</span>
                </template>
                <!--
                  The step this bug is waiting on, as one button: a workspace named for the bug
                  and a conversation in it running that step's skill. A status no step of this
                  team's process covers - To Test, QA Working, anything downstream - gets
                  nothing rather than a button that would start the wrong step.
                -->
                <template #cell:triage="{ row }">
                  <AsyncButton
                    v-if="triageLabel(row, cat)"
                    mode="apply"
                    :action-label="triageLabel(row, cat)"
                    waiting-label="Opening"
                    success-label="Opened"
                    size="sm"
                    @click="(done) => startTriage(row, cat, done)"
                  />
                  <span
                    v-else
                    class="text-muted"
                  >&mdash;</span>
                </template>
              </DevTable>
            </Section>
          </template>
        </template>
      </Tab>

      <Tab
        name="dependabot"
        label="Dependabot"
        :weight="1"
      >
        <div
          v-if="loadingAlerts && !alertsLoaded"
          class="dev-my-work__loading"
        >
          <i class="icon icon-spinner icon-spin" />
          <span>Reading advisories and Dependabot pull requests from GitHub&hellip;</span>
        </div>
        <Section
          title="Dependabot alerts"
          :count="alerts.length"
        >
          <template #badges>
            <a
              v-if="repo"
              class="dev-my-work__link"
              :href="`https://github.com/${ repo }/security/dependabot`"
              target="_blank"
              rel="noopener noreferrer"
            >on GitHub</a>
          </template>
          <!--
            One row per advisory rather than per alert: GitHub raises one alert per package per
            manifest, so a transitive dependency in three lockfiles is three alerts about one thing to
            do. The count says how many, and how many files they are in.
          -->
          <Banner
            v-if="alertError"
            color="info"
            :label="alertError"
          />
          <!--
            A second request, made after the page has already drawn: an empty table here means "not
            read yet" for a few seconds and "nothing to fix" afterwards, which are opposite things.
          -->
          <div
            v-else-if="loadingAlerts && !alertsLoaded"
            class="dev-my-work__loading"
          >
            <i class="icon icon-spinner icon-spin" />
            <span>Reading the repository&rsquo;s advisories&hellip;</span>
          </div>
          <DevTable
            v-else
            :headers="alertHeaders"
            :rows="alerts"
            default-sort-by="severity"
            :rows-per-page="5"
          >
            <template #cell:severity="{ row }">
              <span
                class="dev-my-work__badge"
                :class="`dev-my-work__badge--${ severityTone(row.severity) }`"
              >{{ row.severity }}</span>
            </template>
            <template #cell:advisory="{ row }">
              <a
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
              >{{ row.title }}</a>
              <span class="dev-my-work__ids">{{ row.ghsaId }}<template v-if="row.cveId"> &middot; {{ row.cveId }}</template></span>
            </template>
            <template #cell:package="{ row }">
              <span class="dev-my-work__repo">{{ row.packages.join(', ') }}</span>
            </template>
            <template #cell:alerts="{ row }">
              {{ row.alerts.length }} in {{ row.manifests.length }} file{{ row.manifests.length === 1 ? '' : 's' }}
              <template v-if="row.prs.length"> &middot; <a
                v-for="pr in row.prs"
                :key="pr.number"
                :href="pr.url"
                target="_blank"
                rel="noopener noreferrer"
              >#{{ pr.number }}</a></template>
            </template>
            <template #cell:fix="{ row }">
              <span :class="row.patchedVersion ? '' : 'text-muted'">{{ row.patchedVersion || 'no patch yet' }}</span>
            </template>
            <template #cell:actions="{ row }">
              <AsyncButton
                mode="apply"
                action-label="Start fix"
                waiting-label="Opening"
                success-label="Opened"
                size="sm"
                @click="(done) => startAlertFix(row, done)"
              />
            </template>
          </DevTable>
        </Section>

        <Section
          title="Dependabot PRs"
          :count="botPrs.length"
        >
          <!--
            The bot's open bumps as a merge queue, as the harness had them. Review runs the merge
            checklist in a conversation and reads its verdict off the pane; a MERGE verdict is what
            the Approve & merge button is for, so it lives on that verdict rather than on every row.
          -->
          <div
            v-if="loadingAlerts && !alertsLoaded"
            class="dev-my-work__loading"
          >
            <i class="icon icon-spinner icon-spin" />
            <span>Reading Dependabot&rsquo;s open pull requests&hellip;</span>
          </div>
          <DevTable
            v-else
            :headers="botHeaders"
            :rows="botPrs"
            :default-sort-by="botSort"
            :rows-per-page="8"
          >
            <template #cell:pr="{ row }">
              <a
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
                :title="row.title"
              >#{{ row.number }}</a>
            </template>
            <template #cell:ci="{ row }">
              <span
                v-for="badge in badges(row.ci)"
                :key="badge.label"
                class="dev-my-work__badge"
                :class="`dev-my-work__badge--${ badge.tone }`"
              >{{ badge.label }}</span>
              <span
                v-if="row.ci && !row.ci.pending && !row.ci.failing"
                class="dev-my-work__badge dev-my-work__badge--success"
              >green</span>
            </template>
            <template #cell:package="{ row }">
              <span class="dev-my-work__repo">{{ row.packageName || row.title }}</span>
              <span
                v-if="row.fromVersion"
                class="dev-my-work__ids"
              >{{ row.fromVersion }} → {{ row.toVersion }}</span>
            </template>
            <template #cell:updated="{ row }">
              {{ ago(row.updatedAt) }}
            </template>
            <template #cell:review="{ row }">
              <template v-if="botReview(row)">
                <span
                  class="dev-my-work__badge"
                  :class="`dev-my-work__badge--${ botVerdictTone(row) }`"
                >{{ botVerdictLabel(row) }}</span>
                <span
                  v-if="botReview(row).reason"
                  class="dev-my-work__reason"
                  :title="botReview(row).reason"
                >{{ botReview(row).reason }}</span>
                <router-link
                  v-if="botConversationTo(row)"
                  :to="botConversationTo(row)"
                  class="dev-my-work__ids"
                >conversation</router-link>
              </template>
              <span
                v-else
                class="text-muted"
              >not reviewed</span>
            </template>
            <!--
              A split button on a phone: the action you came for, and a caret for the rest.

              Opened downwards inside the cell rather than as a floating menu, because the cell is
              in a table with its own overflow and a popover positioned out of one is a popover
              that gets clipped by it.
            -->
            <template #cell:actions="{ row }">
              <SplitButton
                v-if="narrow"
                variant="secondary"
                :options="botActions(row)"
                :disabled="!!rowBusy[`bot:${ row.key || row.number }`]"
                @pick="(id) => runRowAction('bot', row, id)"
              >
                {{ botReview(row) && botReview(row).verdict === 'merge' ? 'Approve & merge' : (botReview(row) ? 'Review again' : 'Review') }}
              </SplitButton>
              <div
                v-else
                class="dev-my-work__actions"
              >
                <AsyncButton
                  mode="apply"
                  :action-color="botReview(row) && botReview(row).verdict === 'merge' ? 'role-secondary' : 'role-primary'"
                  :action-label="botReview(row) ? 'Review again' : 'Review'"
                  waiting-label="Opening"
                  success-label="Opened"
                  size="sm"
                  @click="(done) => reviewBotPr(row, done)"
                />
                <AsyncButton
                  v-if="botReview(row) && botReview(row).verdict === 'merge'"
                  mode="apply"
                  action-label="Approve & merge"
                  waiting-label="Merging"
                  success-label="Merged"
                  size="sm"
                  :disabled="!!(row.ci && (row.ci.failing || row.ci.pending))"
                  @click="(done) => mergeBotPr(row, done)"
                />
                <RcButton
                  v-if="botReview(row)"
                  variant="tertiary"
                  size="small"
                  title="Forget this review"
                  @click="closeBotReview(row)"
                >
                  ×
                </RcButton>
              </div>
            </template>
          </DevTable>
        </Section>
      </Tab>

      <!--
        The queue, and the one thing worth saying about it: it is a reading of the other views
        rather than a source of its own, so anything wrong with it is wrong in the heuristic
        (priority.ts) and not in GitHub.
      -->
      <Tab
        name="priority"
        label="Priority"
        :weight="0"
      >
        <Section
          title="What needs you"
          :count="queue.length"
        >
          <template #badges>
            <span class="dev-my-work__experimental">experimental</span>
          </template>
          <p class="dev-my-work__note">
            Everything waiting on you, most pressing first, read from the same places the other
            tabs read: a workspace's stage, your pull requests, the reviews you owe, the
            advisories and the bumps. Work that is running, waiting on somebody else, or finished
            is not here - that is what makes it a queue rather than a list.
          </p>
          <div
            v-if="loadingQueue && !queueLoaded"
            class="dev-my-work__loading"
          >
            <i class="icon icon-spinner icon-spin" />
            <span>Working out what is waiting on you&hellip;</span>
          </div>
          <DevTable
            v-else
            :headers="queueHeaders"
            :rows="queue"
            :rows-per-page="25"
            default-sort-by="rank"
            :empty="queueMissing ? 'Nothing from your workspaces or the advisories, and the GitHub half could not be read: see above.' : 'Nothing is waiting on you.'"
          >
            <template #cell:rank="{ row }">
              <span class="text-muted">{{ row.rank }}</span>
            </template>
            <template #cell:what="{ row }">
              <a
                v-if="row.url"
                :href="row.url"
                target="_blank"
                rel="noopener noreferrer"
              >{{ row.what }}</a>
              <span v-else>{{ row.what }}</span>
              <router-link
                v-if="row.workspace"
                :to="workspaceRouteFor(row.workspace)"
                class="dev-my-work__ids"
              >{{ row.workspace }}</router-link>
            </template>
            <template #cell:needs="{ row }">
              <span class="dev-my-work__needs">{{ row.needs }}</span>
            </template>
            <template #cell:why="{ row }">
              <span class="text-muted">{{ row.why }}</span>
            </template>
          </DevTable>
        </Section>
      </Tab>
    </Tabbed>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Page>
</template>

<style lang="scss" scoped>
  // Said quietly, next to the heading: the numbers are a guess and the page should say so
  // where the guess is, not in a banner somebody dismisses once.
  .dev-my-work__experimental {
    padding:        1px 6px;
    border:         1px solid var(--border);
    border-radius:  var(--r-sm);
    font-size:      10px;
    font-weight:    400;
    letter-spacing: .04em;
    text-transform: uppercase;
    color:          var(--muted);
  }

  .dev-my-work__note {
    max-width:     70ch;
    margin-bottom: var(--dev-space-4);
    color:         var(--muted);
    font-size:     12px;
  }

  // The one column somebody reads down, so it is the one that is not grey.
  .dev-my-work__needs {
    color: var(--body-text);
  }

  .dev-my-work__actions {
    display:         flex;
    justify-content: flex-end;
    gap:             var(--dev-space-2);
  }

  // Open, the extra actions go under the one that opened them rather than beside it: at this
  // width there is no beside.
  .dev-my-work__actions--split {
    flex-wrap:   wrap;
    align-items: center;
  }

  .dev-my-work__more {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    width:           28px;
    height:          28px;
    min-height:      0;
    padding:         0;
    border:          1px solid var(--border);
    border-radius:   var(--r-sm);
    background:      transparent;
    color:           var(--muted);
    cursor:          pointer;

    &:hover { border-color: var(--link); color: var(--body-text); }
  }

  .dev-my-work__reason {
    display:       block;
    max-width:     240px;
    overflow:      hidden;
    white-space:   nowrap;
    text-overflow: ellipsis;
    color:         var(--muted);
    font-size:     12px;
  }

  .dev-my-work__status {
    display:         inline-block;
    padding:         1px 8px;
    border-radius: var(--r-md);
    font-size:       11px;
    letter-spacing:  0.04em;
    text-transform:  uppercase;
    text-decoration: none;
    background:      var(--tabbed-container-bg);
    color:           var(--muted);

    &--info    { background: var(--info-banner-bg);    color: var(--status-info); }
    &--success { background: var(--success-banner-bg); color: var(--status-done); }
    &--warning { background: var(--warning-banner-bg); color: var(--status-input); }
    &--error   { background: var(--error-banner-bg);   color: var(--status-error); }
    &--accent  { background: rgba(155, 191, 253, 0.16); color: var(--dev-accent); }
  }

  // State ("Open") and Approved ("✓"). A local class rather than the shell's text-success,
  // which carries !important and cannot be softened from here - this draws them in the status
  // palette so the page reads in the same pastel as everywhere else.
  .dev-my-work__ok { color: var(--status-done); }

  .dev-my-work {
    // A section per table, a step below the tabs and a block apart.
    .dev-section {
      margin-top: var(--dev-space-5);
    }

    // The owner is the same for nearly every row, so it is there to be read when it differs
    // rather than to be read every time.
    &__repo {
      color:     var(--muted);
      font-size: 12px;
    }

    &__ci {
      display:     flex;
      align-items: center;
      gap:         var(--dev-space-3);
    }

    // The harness's own pill, in Rancher's colours. Not BadgeState, which takes a Rancher state
    // name and would have to be told that "4 failing" is one.
    &__badge {
      padding:       1px var(--dev-space-3);
      border-radius: var(--r-md);
      font-size:     11px;
      white-space:   nowrap;

      &--warning {
        background: var(--warning-banner-bg, var(--warning));
        color:      var(--status-input);
      }

      &--error {
        background: var(--error-banner-bg, var(--error));
        color:      var(--status-error);
      }

      &--success,
      &--muted {
        color: var(--status-done);
      }

      &--muted {
        color: var(--status-idle);
      }
    }

    // A label, as a chip. Several to a cell and they wrap, because an issue can carry four.
    &__area {
      display:       inline-block;
      margin:        1px var(--dev-space-2) 1px 0;
      padding:       1px var(--dev-space-3);
      border:        1px solid var(--border);
      border-radius: var(--r-md);
      color:         var(--muted);
      font-size:     11px;
      white-space:   nowrap;
    }

    // The advisory's identifiers, under its own title, where the harness has them.
    &__ids {
      display:     block;
      color:       var(--muted);
      font-family: monospace;
      font-size:   11px;
    }

    &__link {
      font-size: 12px;
    }

    &__error {
      display:     flex;
      align-items: center;
      gap:         var(--dev-space-4);
    }

    // Said in the place the thing being waited for will appear, so the spinner is where the
    // eye already is rather than at the top of the page.
    &__loading {
      display:     flex;
      align-items: center;
      gap:         var(--dev-space-3);
      padding:     var(--dev-space-5) 0;
      color:       var(--muted);
    }
  }

/* ── Phones: a table of pull requests is wider than the screen, so it scrolls inside its own
   box; the page never does. See design/mobile.css for the shared half of this. ── */
@media (max-width: 760px) {
  .dev-my-work {
    :deep(.sortable-table-header) { flex-wrap: wrap; }

    :deep(.sortable-table-wrapper) { overflow-x: auto; }

    /* Every table here drops to three columns at this width now, so the 640px floor
       design/mobile.css puts under every table in this product would be the only reason these
       ones scroll sideways. Overridden rather than removed: it is right for a table that has
       not been narrowed, and several in this product have not been. */
    :deep(table.sortable-table) { min-width: 0; }

    /* The title column should absorb the leftover room, and a long unbreakable cell is what
       stops it: a bump's package is `@types/node`, a PR title is a sentence. */
    :deep(table.sortable-table td) {
      overflow-wrap: anywhere;
      white-space:   normal;
    }

    /* Two buttons in a right-aligned cell sit on two lines, which is correct; this stops the
       second one hanging off the edge while it does. */
    &__actions { flex-wrap: wrap; }
  }
}

.dev-my-work__jira-who {
  display: flex;
  gap: 12px;
  align-items: baseline;
  color: var(--muted);
  font-size: 12px;
}

.dev-my-work__jira-hint {
  color: var(--muted);
  font-size: 12px;
}

.dev-my-work__jira-empty { font-size: 12px; }

.dev-my-work__jira-overdue { color: var(--error); font-weight: 600; }

/* ── The tracker tab, moved here from the page it used to be ── */
.dev-my-work__tracker__stages-row td {
  padding: 8px 12px 12px 40px;
  background: var(--sortable-table-top-divider, var(--default));
}

.dev-my-work__tracker__not-started {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
}

.dev-my-work__tracker__follow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 12px;
}

.dev-my-work__tracker__follow-input {
  width: 320px;
  max-width: 100%;
}

.dev-my-work__tracker__follow-error { color: var(--error); font-size: 12px; }

.dev-my-work__tracker__followed {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: var(--r-sm);
  background: var(--default);
  color: var(--muted);
  font-size: 10px;
}

.dev-my-work__tracker__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
}

.dev-my-work__tracker__loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--muted);
}
</style>
