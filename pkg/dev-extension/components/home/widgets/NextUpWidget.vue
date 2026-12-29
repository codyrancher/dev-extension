<script>
// Next up: everything waiting on the person, in the order they asked for (the PM's spec, Order v2 and its
// addenda, 2026-11-27): issue and review work first, in five groups, and everything else (the drawer, the
// live build, Dev's own repositories) last, visible but never above them. next-up.mjs decides the items,
// their groups and their order; this draws them and runs what is pressed.
//
// No card resolves anything inside itself (the person, 2026-11-27: "I don't want inline resolutions right now,
// we should still open the workspace in a large modal"). Each card has one action control, a split button
// (nextup-cards-v3.md §1), whose face does one of five things (nextup-workspace-modal.md §2): opens the card's
// workspace in a modal at the item that needs the person, starts the work and then opens it, opens a pull
// request's view when there is no workspace, opens the agent drawer, or acts in place (Done, Pick one). Only the
// caret's last item, "Go to the workspace page", leaves My Work. Nothing writes, starts or marks without a press
// (home/next-up-run.ts): opening, refreshing and reading only read.
import { defineAsyncComponent, reactive } from 'vue';
import { meNow } from '../../../api';
import {
  Box, Row, Spacer, Stack, StickyBar, UiBadge, UiButton, UiChip, UiDecisionStack, UiDot, UiHeading, UiIcon, UiImage, UiItemCard, UiLink, UiList, UiNoticeRow, UiQuote, UiSkeleton, UiSplitButton,
  UiText,
} from '../../../ui';
import ActionButton from '../../actions/ActionButton.vue';
import NextUpFilterBar from '../NextUpFilterBar.vue';
import TitleWords from '../../TitleWords.vue';
import QueueSyncLine from '../QueueSyncLine.vue';
import NextUpSkeleton from '../NextUpSkeleton.vue';
import {
  actionButton, actionOf, actionPrompt, placeActionId, prActionId, SHIPPED_ACTIONS, OWN_PR_TASKS, REVIEW_PR_TASKS,
} from '../../../action-registry.mjs';
import { actionsDoc } from '../../../actions-store';
import { queueFacts, bumpFacts } from '../../../stage-facts.mjs';
import { reviewNext, bumpNext, reviewGoesTo } from '../../../review-next.mjs';
import { ownNext, goesTo } from '../../../own-next.mjs';
import { allowedMerges } from '../../../merge-ways';
import { advisoryOf, alertWorkspaceName } from '../../../reviews';
import { ATTENTION_RANK } from '../../../stage-derive.mjs';
import {
  agentItems, discussionItems, workspaceItems, mineItems, reviewingItems, startedReviews, myReviewOf, otherItems, dependabotItems, jiraItems, nextUp, nextUpRowActions, workspaceLinkOf, isAgent, factsOf, groupOf, prepLineOf, agentFigure, placedAs, ownFactsOf,
  snoozeKeyOf, doneMatches,
  orderSettled, ORDER_HOLD_MS, faceDoes, stepPress,
} from '../../../next-up.mjs';
import {
  NEXT_UP_FILTER_PREF, nextUpFilterId, nextUpEmptySentence, issuesWithMyPr, nextUpFilterCounts, filterNextUpGroups,
  NEXT_UP_REPO_PREF, nextUpRepoId, nextUpRepoOf, NEXT_UP_HIDDEN_PREF, nextUpHidden, withoutHidden, issueHasMyPr,
  NEXT_UP_MILESTONE_PREF, NEXT_UP_NO_MILESTONE, nextUpMilestoneChoice,
} from '../../../next-up-filter.mjs';
import {
  nextUpRefs, repoBadge, prReviewers, prDecision, updatedLine, codePrs, nextUpMilestone, milestoneDue, REVIEWER_STATES,
} from '../../../next-up-refs.mjs';
import { nextUpTone } from '../../../next-up-tone.mjs';
import { nextUpBoards, issueLabels, nextUpBoardStatus } from '../../../next-up-labels.mjs';
import {
  parseView, viewFacts, viewKeeps, viewId, VIEW_SEARCH_PREF, VIEW_ID_PREF, VIEWS_PREF, viewChoice, withViewChoice, withViewValue, viewDiff,
} from '../../../workbench-views.mjs';
import WorkbenchViews from '../WorkbenchViews.vue';
import WorkbenchFilterField from '../WorkbenchFilterField.vue';
import {
  provideWorkbenchSnapshot, provideWorkbenchCard, assistantLive, assistantRefs,
} from '../../../assistant';
import { snapshotText } from '../../../assistant-prompts.mjs';
import { devApi } from '../../../http';
import { agoSpaced, agoWords } from '../../../time-format.mjs';
import { issueTracks, openPrsByIssue, isDocsRepo } from '../../../link-rules.mjs';
import {
  attentionTone, attentionReason, agentBackgroundOf, attentionRank, knownStatus,
} from '../../../workspace-status';
import {
  workbenchRank, workbenchOrder, workbenchSections, workbenchWithin, workbenchEpic, WORKBENCH_STEP, WORKBENCH_SECTIONS,
} from '../../../workbench-order.mjs';
import { room, watchRoom, linesNow, openRoom } from '../../../room';
import {
  roomCanMake, roomFailedWords, roomInLine, roomOutcomeWords, ROOM_LINE,
} from '../../../room-words.mjs';
import {
  givesWay, neverBegun, pressedLine, pressStarted, pressUndone, waitingWork,
} from '../../../home/work-in-line.mjs';
import RoomAction from '../../room/RoomAction.vue';
import RoomLine from '../../room/RoomLine.vue';

/** The two kinds of snooze, captioned in the caret's menu and the phone's sheet (snooze-reasons.mjs). */
const SNOOZE_CAPTIONS = { reasons: 'Snooze until it changes', later: 'Snooze for a while' };

/** A snooze row's words under its caption: "Snooze: Waiting on the backend" → "Waiting on the backend", "Snooze 1 hour" → "1 hour". */
const snoozeWords = (label) => {
  const rest = String(label || '').replace(/^Snooze:? /, '');
  const words = { 'with a reason…': 'Pick or name a reason…', 'with a new reason…': 'Name a reason…' }[rest] || rest;

  return `${ words.charAt(0).toUpperCase() }${ words.slice(1) }`;
};

const NO_LINES = [];

/** Each section's dot, in its cards' edge color (UiItemCard's tones). */
const SECTION_COLORS = {
  cleanup: 'var(--status-done)',
  asking: 'var(--status-asking)', mine: 'var(--status-attention)', theirs: 'var(--status-waiting)', 'in-line': 'var(--status-waiting)', moving: 'var(--status-working)', done: 'var(--status-done)',
};
import { patchPrefs } from '../../../prefs';
import { TRIAGE_ACTIONS, actionForBug } from '../../../jira';
import { emptySentence } from '../../../first-run-copy.mjs';
import { srSentences } from '../../../sr-text.mjs';
import { firstStepsShown } from '../../../home/first-steps';
import {
  home, homeRepo, dependabotOf, readDependabot, readBumpReviews, workspaceOf, prWork, refreshHome, serviceState, queueSyncingNow,
} from '../../../home/home-data';
import { connectionWidgetLine } from '../../../connections.mjs';
import { ask as askConnect } from '../../../connect';
import {
  nextUpData, watchNextUp, readContext, followJira, statusesChanged,
} from '../../../home/next-up-data';
import { duty, watchDuty } from '../../../home/interrupt-duty';
import {
  startNextUp, startNextUpPrompt, markNextUp, unsnoozeNextUp, undoDoneNextUp, saveSnoozeReasons, makeNextUpWorkspace,
} from '../../../home/next-up-run';
import {
  snoozeReasons, newReasonId, nextReasonColor, wokeBy, wokeParts, wokeExcerpt, doneFromSnoozedOps, reasonSnoozable, snoozeForOps, clearSnoozeOps, editReasonsOps, withReasonRows, snoozedGroups,
} from '../../../snooze-reasons.mjs';
import SnoozeReasonsModal from '../SnoozeReasonsModal.vue';
import SnoozedSection from '../SnoozedSection.vue';
import DeleteWorkspace from '../DeleteWorkspace.vue';
import { workspaceEmbeds } from '../../../home/open-workspace';
import { markConversationRead } from '../../../conversation-reads';
import { taskDone } from '../../../task-done';
import { listenForPresses, pressNow } from '../../../home/next-up-presses';
import { workspaceRoute, runAction as runRowAction } from '../../../home/run-action';
import { machineConversationRoute } from '../../../machines-api';
import { WORKSPACE_ROUTE } from '../../../config/constants';
import { NarrowMixin } from '../../../design/narrow';
import { identityFromName, identityQuoted, identityTitle } from '../../../workspace-identity.mjs';
import { docsWorkspaceOf, docsWorkSkillFor } from '../../../docs-work.mjs';

// Loaded on the first press that opens a workspace: nothing of the workspace page is fetched while nobody asks.
const loadWorkspaceModal = () => import('../../WorkspaceModal.vue');
const WorkspaceModal = defineAsyncComponent(loadWorkspaceModal);

/** How long an outcome row stays before the space it keeps collapses, and how long the collapse takes (resolve-in-card.md §2). */
const OUTCOME_MS = 6000;
const COLLAPSE_MS = 200;

/**
 * Whether the first card's button is the page's one filled button (cards-grid.md §5). One flag: the
 * coordinator is still confirming it with the person.
 */
const HERO_FILLED = true;

/** The caret's menu, every row one line (nextup-cards-v3.md §1.1): its right edge on the caret's, 200 to 320 wide. */
const MENU_MIN = '200px';
const MENU_MAX = '320px';

/** Next up's own starts (home/next-up-run.ts startNextUp), by action id: a shipped prompt a card starts its own way. */
const NEXT_UP_STARTS = {
  'full-review': 'review', 'fix-issue': 'fix', 'doc-issue': 'doc', 'review-new-commits': 'review-again', 'fix-ci': 'fix-ci', 'address-feedback': 'address-feedback', 'create-pr': 'create-pr', 'resolve-conflicts': 'resolve-conflicts', describe: 'describe', 'alert-fix': 'alert-fix', 'bot-review': 'bot-review', 'jira-triage': 'jira-triage',
};

/**
 * What a press started, is making, made or could not do, by card key, and the starts awaiting their answers: one record
 * for every board in the tab, My Work's and the one that draws nothing for the Assistant, so a press survives the board it
 * was made on (review round 1, 14). `waits` is what a press put in line instead, `{ line, at }` (home/work-in-line.mjs).
 */
const presses = reactive({
  started: {}, made: {}, making: {}, errors: {}, notes: {}, busy: '', merging: '', starting: {}, waits: {},
});
const pressShared = (name) => ({
  get() {
    return presses[name];
  },
  set(value) {
    presses[name] = value;
  },
});

/** Cards about the person's own pull request, and about someone else's they review: what decides `own` in the facts. */
const OWN_TASKS = new Set(['changes-requested', 'fix-feedback', 'pr-red', 'conflicts', 'needs-reviewers', 'no-pr', 'draft-to-read', 'draft-green', 'behind', 'thin', 'merge', 'rerequest']);
const REVIEW_TASKS = new Set(['review-post', 'review-findings', 'review-response', 'review-look-again', 'review-asked', 'review-unstarted', 'dependabot']);

/** The host of a card's step of its pull request (stepsOf), which runAction runs by its id. */
const STEP = '__step';

/** An @login in a prep line, at the start or after a space, a bracket or a quote: drawn as the person it names. */
const LOGIN = /(?<=^|[\s(“"])(@[A-Za-z0-9][A-Za-z0-9-]*(?:\[bot\])?)/;

/** How many of the person's own PRs with a workspace are read for their drafts beyond those on show (contextRows). */
const OWN_PR_READS = 12;

/**
 * This browser's copy of the filter's choices (`{ filter, repo, hidden }`), as interrupt duty keeps one
 * (home/interrupt-duty.ts): the page opens on it before the person's preferences land, and keeps it where a dev-api
 * refuses the keys. The preferences win once they hold a choice.
 */
const FILTER_LOCAL_KEY = 'dev.nextUp.filter';

function readLocalChoices() {
  try {
    const kept = JSON.parse(window.localStorage.getItem(FILTER_LOCAL_KEY) || '{}');

    return kept && typeof kept === 'object' ? kept : {};
  } catch {
    // Storage blocked, or what is there is not ours: no browser copy.
    return {};
  }
}

function writeLocalChoices(change) {
  try {
    window.localStorage.setItem(FILTER_LOCAL_KEY, JSON.stringify({ ...readLocalChoices(), ...change }));
  } catch {
    // Storage blocked: the choice lasts this visit and in the preferences.
  }
}

/** How many reviewers a card names before "+N more". */
const REVIEWERS_SHOWN = 4;

/** How long the list holds still while focus is in it, before an update moves it anyway. */
const HOLD_MS = 10_000;

const ago = (when) => agoSpaced(when, Date.now(), { suffix: '', dayThresholdHours: 48, dayUnit: 'd' });

export default {
  name: 'HomeNextUpWidget',

  mixins: [NarrowMixin],

  components: {
    Box, Row, Spacer, Stack, StickyBar, UiBadge, UiButton, UiChip, UiDecisionStack, UiDot, UiHeading, UiIcon, UiImage, UiItemCard, UiLink, UiList, UiNoticeRow, UiQuote, UiSkeleton, ActionButton, UiSplitButton,
    UiText, WorkspaceModal, TitleWords, RoomAction, RoomLine,
    NextUpFilterBar, NextUpSkeleton, QueueSyncLine, WorkbenchViews, WorkbenchFilterField, SnoozeReasonsModal, SnoozedSection, DeleteWorkspace,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
    /**
     * Draws nothing: the board kept for the Assistant where My Work's is not drawn (WorkbenchCards.vue), lending its
     * cards and opening a workspace over the page it was pressed on.
     */
    headless: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return {
      data: nextUpData, duty, meNow, room,
      /** What was done this visit, by key: done rows leave at once. */
      cleared: {},
      /** Cards just resolved, each its outcome row a few seconds: `{ label, undo, open, gone }` by key. */
      resolved: {},
      /** The section under the jump bar (its chip marked), '' before the list is drawn. */
      inView: '',
      /** Whether the jump bar is pinned: only then is a chip marked "you are here" (at rest the chips are a contents list). */
      pinned: false,
      // The order right from first paint (criterion 137): the list is drawn once what ranks it has landed.
      /** Whether the list has been drawn (latched: after that only the 6-second outcome rule moves a card). */
      drawn: false,
      /** The hold's end: past ORDER_HOLD_MS the list is drawn whatever is still on its way. */
      orderWaited: false,
      HERO_FILLED, MENU_MIN, MENU_MAX, REVIEWER_STATES, REVIEWERS_SHOWN, SECTION_COLORS,
      /** How many times each section's Show more was pressed. */
      whole: {},
      /** Snooze with a reason (snooze-reasons.mjs): the modal, `{ mode: 'pick' | 'edit', item }` or null, and its write. */
      reasonModal: null, reasonBusy: false, reasonError: '',
      /** A snooze that did not save, by card key, for its Try again; and the Snoozed section's last outcome, with Undo. */
      retries: {}, snoozedNote: null,
      /** The list as it was when focus went into it, held still (criterion 29), and its order then. */
      frozen: null, frozenFlat: null, frozenRanks: null,
      /** What the live regions say: a new agent asking, and "N new" per group. */
      said: '', heard: {},
      /** The workspace open over My Work (WorkspaceModal): `{ item, name, link, pr, title, url }`, or null. */
      modal: null, scrollWas: null,
      /** The filter chip pressed this visit, shown at once while the person's preferences save it ('' until then). */
      filterChosen: '',
      /** The repository chosen this visit ('' is every repository), null until one is. */
      repoChosen: null,
      /** The repositories and owners left out this visit, null until the picker changes them. */
      hiddenChosen: null,
      /** The milestones chosen this visit (`owner/title`, '~none'), null until the picker changes them. */
      milestonesChosen: null,
      /** The view the field's × let go of, offered back on the line until another choice is made. */
      lastView: '',
      /** The view this visit (workbench-views.mjs): the filter typed, the saved view chosen, the saved views as changed. */
      searchChosen: null, viewChosen: null, viewsChanged: null, importing: false, importError: '',
      /** This browser's copy of the choices, read once on opening (readLocalChoices). */
      localChoices: readLocalChoices(),
    };
  },

  mounted() {
    // Cards are drawn, and lent, once what ranks them has landed or this hold is over (orderReady).
    this.orderTimer = setTimeout(() => {
      this.orderWaited = true;
    }, ORDER_HOLD_MS);
    listenForPresses();
    if (this.headless) {
      this.stops = [watchNextUp(), watchDuty(), watchRoom(), provideWorkbenchCard((ref) => this.assistantCard(ref), { drawn: false, ready: () => this.drawn })];

      return;
    }
    // The jump bar's "you are here": whichever scroller moves the list (captured), read once a frame.
    this.onScrolled = () => {
      if (!this.spyFrame) {
        this.spyFrame = requestAnimationFrame(() => {
          this.spyFrame = 0;
          this.spy();
        });
      }
    };
    window.addEventListener('scroll', this.onScrolled, { capture: true, passive: true });
    // The Assistant's asks take the Workbench as the person sees it while it is drawn (assistant.ts).
    this.stops = [watchNextUp(), watchDuty(), watchRoom(), provideWorkbenchSnapshot((scope) => this.assistantSnapshot(scope)), provideWorkbenchCard((ref) => this.assistantCard(ref), { ready: () => this.drawn })];
  },

  beforeUnmount() {
    window.removeEventListener('scroll', this.onScrolled, { capture: true });
    cancelAnimationFrame(this.spyFrame);
    this.stops?.forEach((stop) => stop());
    // The drawn board follows Jira on duty; the one that draws nothing leaves it to that one.
    if (!this.headless) {
      followJira(false);
    }
    clearTimeout(this.holdTimer);
    clearTimeout(this.orderTimer);
  },

  computed: {
    /** What a press started, by card key: its row says so. Shared by every board in the tab (`presses`). */
    started: pressShared('started'),
    /** The workspace Open workspace made, by card key: its badge and its menu row, until a read carries it. */
    made:    pressShared('made'),
    /** The workspace Open workspace is making, by card key: '' until its name is known (the badge line says "a workspace"). */
    making:  pressShared('making'),
    /** What a press could not do, by card key. */
    errors:  pressShared('errors'),
    /** The card whose mark or deletion awaits its answer. */
    busy:    pressShared('busy'),
    merging: pressShared('merging'),
    /** The cards whose starts await their answers: several at once, when they are pressed one after another. */
    starting: pressShared('starting'),
    /** What a press put in line, by card key: `{ line, at }`, until its card is offered again. */
    waits:   pressShared('waits'),
    /** What Open workspace said it did, by card key: the Assistant says it where no toast is drawn. */
    notes:   pressShared('notes'),

    config() {
      return this.widget.config || {};
    },

    work() {
      return home.queue.work || {
        reviewing: [], mine: [], issues: [], assignedPrs: [], unassigned: [],
      };
    },

    scope() {
      return { repos: this.config.repos || [], without: this.config.without || [] };
    },

    /** The PRs the person has submitted a review on (next-up.mjs myReviewOf): no start is offered on them. */
    reviewedByMe() {
      const context = this.data.context || {};

      const subject = (pr) => `${ String(pr.repo || '').toLowerCase() }#${ Number(pr.number) }`;

      return new Set([...(this.work.reviewing || []), ...(this.work.assignedPrs || [])]
        .filter((pr) => myReviewOf(pr, context[subject(pr)])?.at || pr.myReviewState)
        .map(subject));
    },

    /** Every item every source gives, before order, scope, Done and Snooze (next-up.mjs). */
    items() {
      const statuses = this.data.statuses;
      const context = this.data.context;
      const dependabot = dependabotOf(homeRepo());
      // Its fix workspace (prWork), else the workspace whose status read it as that pull request and is not a review
      // of it: a developer workspace on its branch (own-pr-workspace.mjs), whose pull request Dev reads off the branch.
      const workspaceOfPr = (pr) => workspaceOf(prWork(pr).context, pr.repo) || Object.keys(statuses || {}).find((ws) => Number(statuses[ws]?.pr) === Number(pr.number) && statuses[ws]?.kind !== 'review'
        && String(this.workspaceRows[ws]?.repo || 'rancher/dashboard').toLowerCase() === String(pr.repo || '').toLowerCase()) || '';
      // A review's workspace (`pr-<n>`), else the review-kind status that read it as that pull request: a review card
      // keeps the workspace made for it whatever stage it is at.
      const workspaceOfReview = (pr) => workspaceOf({ pr: pr.number }, pr.repo) || Object.keys(statuses || {}).find((ws) => Number(statuses[ws]?.pr) === Number(pr.number) && statuses[ws]?.kind === 'review'
        && String(this.workspaceRows[ws]?.repo || 'rancher/dashboard').toLowerCase() === String(pr.repo || '').toLowerCase()) || '';

      const discussions = home.prefs?.discussions || {};
      // The viewer's own conversations only, once their record is finished (multi-user P2.13 part 2, F9.1).
      const viewer = this.meNow.record;
      const agents = agentItems(this.data.conversations, {
        statuses, workspaces: home.workspaces, discussions, workspacesLoaded: home.workspacesLoaded, viewer,
      });
      const workspaceCards = workspaceItems({
        statuses,
        workspaces:   home.workspaces,
        conversations: this.data.conversations,
        context,
        reviewed:     this.reviewedByMe,
        // A fix workspace whose issue's code is done elsewhere has nothing left in it (link-rules.mjs issueTracks).
        issueDone:    (w) => this.issueDoneFor(w),
        // Stalled and the agent's draft only where an agent is known to have run (agentStartedIn).
        agentStarted: (name) => this.agentStartedIn(name) === true,
        // A running fix is its issue's card: the queue's row of that issue, for its labels, milestone and board.
        issueOf:      (w) => this.issueRowFor(w),
        viewer,
      });

      return [
        ...agents,
        // The rest of what needs the person in a workspace's conversations, one card per workspace (conversation-unread.md).
        ...discussionItems(this.data.conversations, {
          discussions, seenSince: home.prefs?.seenSince || 0, statuses, workspaces: home.workspaces, covered: new Set(agents.map((i) => i.conversation)), viewer,
        }),
        ...workspaceCards,
        ...mineItems(this.work.mine, { workspaceOf: workspaceOfPr, context }),
        // A review begun in its workspace is that workspace's card, never a start again (startedReviews).
        ...reviewingItems(this.work.reviewing, this.work.assignedPrs, {
          context, workspaceOf: workspaceOfReview, started: startedReviews(workspaceCards), statusesRead: this.statusesRead,
        }),
        // An issue with a PR of the person's (open: that PR's card; merged: nothing left for them) has no card of its own.
        ...otherItems({
          issues:       this.work.issues,
          // An issue's card gives way to its workspace's once that is the work's card (workspaceTaken); one made with no
          // agent and nothing in it keeps the card, with the workspace on it (open-workspace-brief spec v1).
          hasWorkspace: (issue) => this.workspaceTaken(workspaceOf({ issue: issue.number }, issue.repo)),
          workspaceOf:  (issue) => workspaceOf({ issue: issue.number }, issue.repo) || '',
          // Start doc's workspace on the docs repository (docs-work.mjs): its docs card gives way the same way.
          hasDocsWorkspace: (issue) => this.workspaceTaken(docsWorkspaceOf(home.workspaces, issue)?.name),
          docsWorkspaceOf:  (issue) => docsWorkspaceOf(home.workspaces, issue)?.name || '',
          hasPr:        (issue) => issueHasMyPr(issue, this.filterContext.withPr),
          // The special rules (link-rules.mjs): the code track, and the docs one for require/doc.
          tracksOf:     (issue) => issueTracks(issue, this.openByIssue),
          unassigned:   this.work.unassigned,
          poolRepo:     homeRepo(),
        }),
        ...dependabotItems({
          groups: dependabot.groups, prs: dependabot.prs, reviews: home.botReviews, repo: homeRepo(),
        }),
        ...jiraItems(home.jira.queue, { triageOf: (bug, cat) => TRIAGE_ACTIONS[actionForBug(bug, cat)]?.label || '', interruptDuty: this.duty.on }),
      ];
    },

    /** The last reading of the room on this Rancher (room.ts), or null while there is none to go by. */
    roomRead() {
      return this.room.state === 'read' ? this.room.capacity : null;
    },

    /**
     * The person's own waiting things, in place order: the In line section's rows. None while there is no reading, and
     * then always the same empty list, so that a reading every few seconds redraws nothing.
     */
    lines() {
      const lines = linesNow();

      return lines.length ? lines : NO_LINES;
    },

    /** The work that waits, by its workspace. */
    waiting() {
      return waitingWork(this.lines);
    },

    /**
     * The items in two (home/work-in-line.mjs): those offered, and those whose work waits in line, which are rows of In
     * line and never a start again. With no reading, only what was pressed here is known to wait. Null when nothing does.
     */
    split() {
      if (!this.waiting.size && !Object.keys(this.waits).length) {
        return null;
      }
      const offered = [];
      const inLine = [];

      for (const item of this.items) {
        const line = this.lineOf(item);

        (line && (pressedLine(this.waits[item.key], this.roomRead) || givesWay(item, line, { moving: this.rankOf(item) === ATTENTION_RANK.moving })) ? inLine : offered).push(item);
      }

      return { offered, inLine };
    },

    /** The items offered: all of them while nothing waits. */
    offered() {
      return this.split ? this.split.offered : this.items;
    },

    /** The workspaces taken out of line before anything of them began, by name, as one string: the same one draws nothing again. */
    undone() {
      return neverBegun(this.roomRead).sort().join(' ');
    },

    /** What each waiting workspace is about, by name, where its row's own words do not say it. */
    lineTitles() {
      return Object.fromEntries(this.lines.map((line) => {
        const row = this.workspaceRows[line.workspace];
        const title = this.issueRowFor(row)?.title || row?.title || '';

        return [line.workspace, title === line.what ? '' : title];
      }));
    },

    /** Whether Make room is drawn over the line. */
    canMakeRoom() {
      return roomCanMake(this.roomRead);
    },

    /** The repositories and owners the person left out of Next up: this visit's change, else their preferences. */
    hiddenRepos() {
      const list = this.hiddenChosen || home.prefs?.focus?.nextUpHidden || this.localChoices.hidden;

      return Array.isArray(list) ? list.map(nextUpRepoId).filter(Boolean) : [];
    },

    /** Next up as it lists everything, before the repositories the person left out (the picker lists those too). */
    listedAll() {
      // Snooze and Done are kept under the preferences' `focus` key, where they were first stored.
      const marks = home.prefs?.focus || {};

      return nextUp(this.offered, {
        ...this.scope, hideRules: this.config.hideRules || [], snoozed: marks.snoozed || {}, snoozedFor: marks.snoozedFor || {}, me: this.work.login || '', done: marks.done || {}, finished: this.data.finished, interruptDuty: this.duty.on,
      });
    },

    /** Next up without the repositories the person left out: what the counts, the announcements and the cards read. */
    listed() {
      return withoutHidden(this.listedAll, this.hiddenRepos, this.filterContext);
    },

    /** The filter on show (next-up-filter.mjs): the chip pressed this visit, else the person's saved choice, else All. */
    filter() {
      return nextUpFilterId(this.filterChosen || home.prefs?.focus?.nextUpFilter || this.localChoices.filter);
    },

    /** The repository on show ('' is All repos): the chip pressed this visit, else the person's saved choice. */
    repoFilter() {
      const saved = home.prefs?.focus?.nextUpRepo;

      return nextUpRepoId(this.repoChosen !== null ? this.repoChosen : (typeof saved === 'string' ? saved : this.localChoices.repo));
    },

    /** The milestones on show (none is any milestone): this visit's choice, else the person's saved one. */
    milestoneFilter() {
      const list = this.milestonesChosen || home.prefs?.focus?.nextUpMilestones || this.localChoices.milestones;

      return Array.isArray(list) ? [...new Set(list.map(nextUpMilestoneChoice).filter(Boolean))] : [];
    },

    /**
     * The filter in use (GitHub's project syntax, workbench-views.mjs): this visit's, else the person's saved one. A
     * repository or milestones chosen before the pickers wrote into the filter (2026-12-02) are folded in as its
     * `repo:` and `milestone:` terms, until the next choice saves the filter with them and lets the old keys go.
     */
    viewSearch() {
      const text = this.searchChosen ?? home.prefs?.focus?.nextUpSearch ?? this.localChoices.search;

      return this.withOldChoices(typeof text === 'string' ? text : '');
    },

    /** The saved view in use, by id ('' for none). */
    viewInUse() {
      const id = this.viewChosen ?? home.prefs?.focus?.nextUpView ?? this.localChoices.view;

      return typeof id === 'string' && this.savedViews[id] ? id : '';
    },

    /** The person's saved views by id, `{ name, filter, project?, source? }`. */
    savedViews() {
      const views = this.viewsChanged || home.prefs?.focus?.nextUpViews || this.localChoices.views;

      return views && typeof views === 'object' && !Array.isArray(views) ? views : {};
    },

    /** The filter read; its board is the saved view's project, when it came from one (status: reads that board). */
    viewParsed() {
      return parseView(this.viewSearch);
    },

    /** A new cache of the cards' facts whenever what they are read from changes (viewFactsFor). */
    viewFactsCache() {
      // Read for their dependency: the facts come from these.
      void [this.refsContext, this.work, this.data.statuses];

      return new Map();
    },

    /**
     * The line under the filters while one is in use: how many cards it keeps of all of them, the view it is and
     * whether it was changed since it was saved (its Save and Revert beside it), or Save as a view for a filter of the
     * person's own.
     */
    viewLine() {
      if (!this.viewParsed.terms.length) {
        return null;
      }
      const view = this.savedViews[this.viewInUse] || null;
      const diff = view ? viewDiff(view.filter || '', this.viewSearch) : { added: [], removed: [] };
      const edited = diff.added.length + diff.removed.length > 0;
      // What changed, as terms: two of each at most, then how many more (the review, round 2: "changed" said nothing).
      const few = (list, sign) => [...list.slice(0, 2).map((t) => `${ sign } ${ t }`), ...(list.length > 2 ? [`${ sign } ${ list.length - 2 } more`] : [])];

      return {
        count:   `${ this.filterCounts.all } of ${ this.listed.items.length } cards${ this.narrow ? '' : ' in all tabs' }`,
        name:    view?.name || '',
        edited,
        changes: edited ? [...few(diff.added, '+'), ...few(diff.removed, '−')].join(' ') : '',
      };
    },

    /**
     * What the filters read a card by: its workspace's status and repository, and the issues the person's own PRs
     * close. A workspace that names no repository is rancher/dashboard's, as next-up.mjs workspaceItems takes it.
     */
    /** The person's open pull requests by the issue they close or name (link-rules.mjs openPrsByIssue). */
    openByIssue() {
      return openPrsByIssue(this.work.mine);
    },

    /** The workspaces by name, for a workspace's or an agent's card references (next-up-refs.mjs). */
    workspaceRows() {
      return Object.fromEntries((home.workspaces || []).map((w) => [w.name, w]));
    },

    /** The queue's pull requests and issues by `owner/name#n`, for a workspace's work: its review and when it changed. */
    queueRows() {
      const key = (row) => `${ String(row.repo || '').toLowerCase() }#${ Number(row.number) }`;

      return {
        prRows:    Object.fromEntries([...(this.work.reviewing || []), ...(this.work.assignedPrs || []), ...(this.work.mine || [])].map((r) => [key(r), r])),
        issueRows: Object.fromEntries((this.work.issues || []).map((r) => [key(r), r])),
      };
    },

    /** What next-up-refs.mjs reads a card's references by. */
    refsContext() {
      return { statuses: this.data.statuses || {}, workspaceRows: this.workspaceRows, ...this.queueRows };
    },

    /**
     * What each card on show draws beside its title, worked out once a change rather than at every read of the
     * template: `{ repo, refs, review, code, milestone, updated, tone }` by key (next-up-refs.mjs).
     */
    cardInfo() {
      return Object.fromEntries(this.visible.map((item) => [item.key, this.infoOf(item)]));
    },

    filterContext() {
      return this.contextFor(this.viewParsed);
    },

    /**
     * Every card by its issue's and its pull request's reference (`owner/repo#n`, lower case), for the Assistant: in the
     * board's own order over every tab, so a pull request with two cards lends the face of the one drawn first.
     */
    assistantRefIndex() {
      return this.refIndexOf(workbenchOrder(this.listedAll.items, (item) => this.rankOf(item), (item) => this.withinOf(item)));
    },

    /** The cards whose work waits in line, likewise: the Assistant says its place and offers no start. */
    assistantInLineIndex() {
      return this.refIndexOf(this.split?.inLine || []);
    },

    /** Every snoozed card likewise: the Assistant holds its message out of Needs you while it sleeps. */
    assistantAsleepIndex() {
      return this.refIndexOf(this.listedAll.groups.flatMap((g) => g.snoozed));
    },

    /** The saved view in use, by name ('' for none or a filter of the person's own). */
    assistantViewName() {
      return this.savedViews[this.viewInUse]?.name || '';
    },

    /**
     * How many cards each of the Assistant's choices has to rank, in the view and in everything shown: develop (the
     * Development, New work and docs tabs), review (the Review tab) and attention (agents asking and your turn), so
     * its chips say them and the ask opens on one with cards (assistant-prompts.mjs defaultIntent).
     */
    assistantCounts() {
      const urgent = WORKBENCH_SECTIONS.filter((s) => s.id === 'asking' || s.id === 'mine').map((s) => s.rank);
      const of = (context, tabs) => {
        const items = filterNextUpGroups(this.listed.groups, 'all', context).flatMap((g) => g.items).filter((item) => item.task !== 'pick-up');

        const parts = [['Development', tabs.development], ['New work', tabs.new], ['Documentation', tabs.documentation], ['New doc', tabs.newdoc]].filter(([, n]) => n);

        return {
          develop:   (tabs.development || 0) + (tabs.new || 0) + (tabs.documentation || 0) + (tabs.newdoc || 0),
          review:    tabs.review || 0,
          attention: items.filter((item) => urgent.includes(this.rankOf(item))).length,
          // As the Workbench counts them, the unassigned issues' line too: "22 of 91" and the header's 91 agree.
          cards:     tabs.all || 0,
          // What each choice's number is made of, for its chip's hover: no one tab is Develop or Catch up.
          why:       {
            develop:   parts.length ? parts.map(([tab, n]) => `${ n } in ${ tab }`).join(' + ') : 'No card in Development, New work or the docs tabs',
            review:    'The Review tab',
            attention: 'Agents asking you and Your turn, in every tab',
          },
        };
      };
      const everything = this.contextFor(parseView(''));

      return { view: of(this.filterContext, this.filterCounts), all: of(everything, nextUpFilterCounts(this.listed.items, everything)) };
    },

    /** How many repositories with cards the person left out of the Workbench: said on the line, as a way to them. */
    hiddenRepoCount() {
      if (!this.hiddenRepos.length) {
        return 0;
      }
      const repos = new Set(this.listedAll.items.map((i) => nextUpRepoOf(i, this.filterContext)).filter(Boolean));

      return [...repos].filter((r) => nextUpHidden(r, this.hiddenRepos)).length;
    },

    /** The view to go back to after the field's ×, while it is still saved. */
    backTo() {
      return this.lastView && !this.viewInUse && !this.viewParsed.terms.length ? (this.savedViews[this.lastView]?.name || '') : '';
    },

    /** The repository picker's counts: the filter less its `repo:` terms, as GitHub counts a suggestion. */
    repoPickerContext() {
      return this.contextFor(parseView(withViewChoice(this.viewSearch, 'repo', [])));
    },

    /** The milestone picker's: the filter less its `milestone:` terms and `no:milestone`. */
    milestonePickerContext() {
      return this.contextFor(parseView(withViewValue(withViewChoice(this.viewSearch, 'milestone', []), 'no', 'milestone', false)));
    },

    /** Each filter chip's count, within the filter: the widget's own count stays the whole list. */
    filterCounts() {
      return nextUpFilterCounts(this.listed.items, this.filterContext);
    },

    /** The filter's line, once there is a list to filter: on the whole list, so a choice that empties it can be undone. */
    filterShown() {
      return !this.loading && !this.githubLine && this.listedAll.items.length > 0;
    },

    /** The listed groups with only the cards both rows keep; announcements and the widget's count still read `listed`. */
    filteredGroups() {
      return filterNextUpGroups(this.listed.groups, this.filter, this.filterContext);
    },

    /** The groups as drawn: less what was done this visit, held still while focus is in the list. */
    live() {
      return this.filteredGroups.map((group) => ({
        ...group,
        items: group.items.filter((item) => !this.cleared[item.key] || this.cleared[item.key].stamp !== this.stampOf(item) || pressUndone(this.waits[item.key], this.roomRead)),
      }));
    },

    groups() {
      return this.frozen || this.live;
    },

    /**
     * The Workbench's order (workbench-order.mjs): the sidebar's ranks - an agent asking, the person's to move,
     * somebody else's, moving, done - by each card's workspace and its own state; each rank in the order it came.
     */
    ordered() {
      return workbenchOrder(this.live.flatMap((g) => g.items), (item) => this.rankOf(item), (item) => this.withinOf(item));
    },

    /** The list as drawn: the Workbench's order, or the order it had when focus came in, held still. */
    flat() {
      return this.frozen ? (this.frozenFlat || this.groups.flatMap((g) => g.items)) : this.ordered;
    },

    /**
     * The list in its sections (workbench-order.mjs workbenchSections): Ready to delete, Agents asking you, Your turn, Waiting on
     * others, In progress, Ready to wrap up - each its first cards, the rest behind its own Show more (`whole` by
     * section). While focus holds the list still, each card stays in the section it was in.
     */
    sections() {
      const held = this.frozen && this.frozenRanks;
      const rankOf = (item) => (held && this.frozenRanks[item.key]) || this.rankOf(item);
      // Unassigned work is an offer, not a state of the person's work: its own line after the sections (pickUp).
      // No more than three of one kind among a section's first cards (workbench-order.mjs spread).
      const sections = workbenchSections(this.flat.filter((item) => item.task !== 'pick-up'), rankOf, this.whole, (item) => this.withinOf(item).kind, this.lines);

      // A card just resolved stays where it was a moment ("Sent", "Done · Undo"), before the card it was before, even once
      // the data drops it, and though its section has no other card left: thirteen pressed in a row are thirteen rows.
      for (const { item, rank, after } of Object.values(this.resolved)) {
        if (!item || sections.some((s) => s.shown.some((one) => one.key === item.key))) {
          continue;
        }
        let section = sections.find((s) => s.rank === rank);

        if (!section) {
          section = { ...WORKBENCH_SECTIONS.find((s) => s.rank === rank), items: [], shown: [] };
          sections.push(section);
          sections.sort((a, b) => a.rank - b.rank);
        }
        const at = section.shown.findIndex((one) => after.includes(one.key));

        section.shown = [...section.shown];
        section.shown.splice(at < 0 ? section.shown.length : at, 0, item);
      }

      return sections;
    },

    /** The unassigned issues to pick from (next-up.mjs otherItems' pool card), drawn as one quiet line after the sections. */
    pickUp() {
      return this.loading ? null : this.flat.find((item) => item.task === 'pick-up') || null;
    },

    /**
     * How many chips the jump bar would hold: a section's each, and Snoozed's. One is no bar: Snoozed alone sat 40 above
     * the section it jumps to (the review, 2026-12-04).
     */
    jumpTargets() {
      return this.sections.length + (this.allSnoozed.length ? 1 : 0);
    },

    /** The sections drawn, by id: what the jump bar's marked chip is read again for. */
    sectionIds() {
      return this.sections.map((s) => s.id).join(',');
    },

    /** Every card on show, in order: what the page reads its cards' details for. */
    visible() {
      return this.sections.flatMap((s) => s.shown);
    },

    /** The person's snooze reasons (snooze-reasons.mjs), the most recently used first. */
    reasons() {
      return snoozeReasons(home.prefs?.focus || {});
    },

    /** How many cards each reason has asleep, in every tab: the modal's "3 snoozed". */
    asleepByReason() {
      const marks = home.prefs?.focus?.snoozedFor || {};
      const out = {};

      for (const item of this.listedAll.groups.flatMap((g) => g.snoozed)) {
        const id = marks[item.key]?.reason;

        if (id) {
          out[id] = (out[id] || 0) + 1;
        }
      }

      return out;
    },

    /** The Snoozed section: the snoozed cards of this tab and filter, under their reasons, then those snoozed for a while. */
    snoozedSections() {
      return snoozedGroups(this.allSnoozed.map((item) => ({ ...item, snoozeKey: snoozeKeyOf(item) })), home.prefs?.focus || {}, this.reasons);
    },

    /**
     * The cards back from a snooze for a reason, by key: `{ name, ago, why }`, said on the card ("Snoozed for “X” 3 days
     * ago · back: a new comment by @ana") until it is snoozed again or cleared.
     */
    wokeMap() {
      const marks = home.prefs?.focus?.snoozedFor || {};
      const byId = Object.fromEntries(this.reasons.map((r) => [r.id, r]));
      const out = {};

      for (const item of this.listed.items) {
        const mark = marks[item.key];
        const woke = mark && byId[mark.reason] && reasonSnoozable(item) ? wokeBy(item, mark, this.work.login || '') : [];

        if (woke.length) {
          out[item.key] = {
            name: byId[mark.reason].name, color: byId[mark.reason].color, reason: mark.reason, ago: agoWords(mark.at), parts: wokeParts(woke), excerpt: wokeExcerpt(woke),
          };
        }
      }

      return out;
    },

    allSnoozed() {
      return this.filteredGroups.flatMap((g) => g.snoozed);
    },

    /** How many arrived while focus held the list still. */
    newCount() {
      if (!this.frozen) {
        return 0;
      }
      const held = new Set(this.frozen.flatMap((g) => g.items).map((i) => i.key));

      return this.live.flatMap((g) => g.items).filter((i) => !held.has(i.key)).length;
    },

    hero() {
      return this.flat[0] || null;
    },

    loading() {
      return (!home.queue.work && !this.data.heard) || !this.drawn;
    },

    /** Whether every workspace's status has been read: until then a review's workspace may hold a review begun. */
    statusesRead() {
      return home.workspacesLoaded && this.data.statusesFor === home.workspaces.map((w) => w.name).sort().join('\n');
    },

    /** Whether what ranks the list has landed (next-up.mjs orderSettled): until then, skeletons. */
    orderReady() {
      return orderSettled({
        workspacesLoaded: home.workspacesLoaded,
        names:            home.workspaces.map((w) => w.name),
        readFor:          this.data.statusesFor,
        docHeard:         this.data.statusesDoc,
        onShow:           this.onShow.slice(0, 8),
        context:          this.data.context,
        timedOut:         this.orderWaited,
        // Whether an agent was started in a workspace decides an issue's card and a stalled one (agentStartedIn).
        conversationsHeard: this.data.heard,
      });
    },

    /**
     * The rows on show, whose PRs are read for their drafts, findings and CI verdict (at most 8 a minute, next-up-data.ts),
     * and the cards the Assistant shows (its messages and picks, by reference): the dock's button is the card's whatever
     * tab the board is on, and the board that draws nothing reads those alone (review round 1, 5).
     */
    onShow() {
      const dock = assistantRefs().map((ref) => this.assistantRefIndex.get(ref)).filter(Boolean);
      const items = new Map([...(this.headless ? [] : this.visible), ...dock].map((item) => [item.subject, item]));

      return this.contextReadsOf([...items.values()]);
    },

    /**
     * What is read for context: the rows on show first, then each of the person's own open PRs that has a workspace,
     * for its drafted replies and who would be asked again, whether or not a card of it is on show - a draft makes
     * its card, so waiting for one on show never found it (rancher/dashboard#19955, at "In review"). In rank order;
     * readContext reads at most CONTEXT_MAX a pass and each at most once a minute.
     */
    contextRows() {
      const shown = new Set(this.onShow.map((r) => r.subject));
      const rank = new Map(this.flat.map((item, index) => [item.subject, index]));
      // The board that draws nothing reads an own pull request's drafts only where the Assistant shows it.
      const dock = this.headless ? new Set(assistantRefs()) : null;
      const own = (this.work.mine || [])
        .filter((pr) => workspaceOf(prWork(pr).context, pr.repo))
        .map((pr) => ({
          subject: `${ String(pr.repo || '').toLowerCase() }#${ Number(pr.number) }`, repo: pr.repo, number: pr.number, need: ['drafts'], author: pr.author || '',
        }))
        .filter((r) => !shown.has(r.subject) && (!dock || dock.has(r.subject)))
        .sort((a, b) => (rank.get(a.subject) ?? Infinity) - (rank.get(b.subject) ?? Infinity));

      return [...this.onShow, ...own.slice(0, OWN_PR_READS)];
    },

    /** A new agent asking, said once (criterion 36). */
    asking() {
      return this.listed.items.filter((item) => isAgent(item) && ['agent-plan', 'agent-permission', 'agent-question'].includes(item.task));
    },

    workspaceNames() {
      return home.workspaces.map((w) => w.name).join('\n');
    },

    /**
     * Why the GitHub half is missing when GitHub could not be read: then a short list is not a finished one. No
     * token, or a token that stopped working, is not a failure to read: it is the one quiet line below (P3).
     */
    queueMissing() {
      return !home.queue.work && home.queue.standing?.state === 'unavailable' && !this.githubLine && !this.syncing ? home.queue.standing.note : '';
    },

    /**
     * GitHub is connected and has not been read with it yet (W2): the list says it is loading, never that nothing is
     * waiting, and keeps its skeletons until GitHub's half is there.
     */
    syncing() {
      return queueSyncingNow();
    },

    /** GitHub not connected, or disconnected: "Connect GitHub to see this." or "GitHub is disconnected.", in place. */
    githubLine() {
      const state = serviceState('github');

      return state === 'todo' || state === 'failed' ? connectionWidgetLine('github', state) : '';
    },

    /** First steps is on the page: its row holds My Work's one primary (onboarding P4, R7), so the hero is secondary. */
    firstStepsShown() {
      return firstStepsShown();
    },

    /** No card waits in this tab and filter (what is snoozed aside): the empty sentence is said above the list. */
    nothingWaits() {
      return !this.loading && !this.hero && !this.queueMissing && !this.syncing;
    },

    /**
     * What Next up is, said when it is empty (first-run-copy.mjs); with cards it only hides, why: the filter (with how
     * many it keeps under All, and Show all your work beside it), or the tab; and what is snoozed here, listed below.
     */
    emptySentence() {
      return nextUpEmptySentence({
        filter: this.filter, cards: this.listed.items.length, filtered: this.viewParsed.terms.length > 0, all: this.filterCounts.all, snoozed: this.allSnoozed.length, firstRun: emptySentence(this.widget),
      });
    },

    /** The empty list's way out when it is the filter that empties it: back to the view it changed, else all the work. */
    emptyAction() {
      if (!(this.listed.items.length > 0 && this.viewParsed.terms.length)) {
        return '';
      }

      return this.viewLine?.edited ? `Revert to ${ this.viewLine.name }` : 'Show all your work';
    },

    /**
     * The repository whose Dependabot half is read, '' while there is no token to read it with. The board that draws
     * nothing stands on pages that follow no setup status, so it reads unless GitHub is known not to be connected.
     */
    dependabotRepo() {
      const state = serviceState('github');

      return state === 'done' || (this.headless && state !== 'todo') ? homeRepo() : '';
    },
  },

  watch: {
    /**
     * Once the list is drawn, the code a card's press opens (the workspace modal and the page in it) is fetched, so a
     * press opens the modal at once rather than after a download (the person, 2026-12-06).
     */
    loading: {
      immediate: true,
      handler(now) {
        if (!now) {
          loadWorkspaceModal();
          workspaceEmbeds();
        }
      },
    },

    /** Dependabot's half, read once: when GitHub is connected, and again when the apps land and name another repository. */
    dependabotRepo: {
      immediate: true,
      handler(repo) {
        if (repo && !dependabotOf(repo).loaded) {
          readDependabot(repo);
        }
      },
    },

    /** The saved view in use, by name, for the Assistant's "This view · Fleet". */
    assistantViewName: {
      handler(name) {
        if (this.headless) {
          return;
        }
        assistantLive.view = name;
      },
      immediate: true,
    },

    /** The Assistant's choices' counts, as the Workbench's own change. */
    assistantCounts: {
      handler(counts) {
        if (this.headless) {
          return;
        }
        assistantLive.counts = counts;
      },
      immediate: true,
    },

    /** The jump bar's marked chip, once the sections are drawn or change. */
    sectionIds() {
      if (!this.headless) {
        this.$nextTick(() => this.spy());
      }
    },

    /** What was in line and has started stays away as any started card does, once the reading no longer tells of it. */
    roomRead(now) {
      const over = Object.keys(this.waits).filter((key) => pressStarted(this.waits[key], now));

      if (over.length) {
        this.waits = Object.fromEntries(Object.entries(this.waits).filter(([key]) => !over.includes(key)));
      }
    },

    'listed.items': {
      immediate: true,
      handler(items) {
        if (this.headless) {
          return;
        }
        home.counts = { ...home.counts, [this.widget.id]: items.length };
      },
    },

    orderReady: {
      immediate: true,
      handler(ready) {
        if (ready) {
          this.drawn = true;
        }
      },
    },

    'duty.on': {
      immediate: true,
      handler(on) {
        if (!this.headless) {
          followJira(on);
        }
      },
    },

    workspaceNames() {
      statusesChanged();
    },

    contextRows: {
      immediate: true,
      handler(rows) {
        // Not before the workspaces' statuses are read: until then a review with a workspace is a placeholder, and what
        // is read for it is not what its card needs once they are, so the minute's reads went to nothing (review round 1, 5).
        if (rows.length && this.statusesRead) {
          readContext(rows);
        }
      },
    },

    statusesRead(read) {
      if (read && this.contextRows.length) {
        readContext(this.contextRows);
      }
    },

    /**
     * A task the workspace just finished (`dev:task-done`): its card leaves at once. One still on screen behind the
     * modal says so for its six seconds ("✓ Done", no Undo), as a press on the card would.
     */
    'data.finished'(now, before) {
      const fresh = now.filter((mark) => !(before || []).includes(mark));
      // The cards as they were on screen: the finished one has already left `visible` by the time this runs.
      const shown = this.shownBefore || [];

      shown.forEach((item, index) => {
        if (!this.resolved[item.key] && fresh.some((mark) => doneMatches(item, mark.detail))) {
          this.settle(item, '✓ Done', null, null, index);
        }
      });
    },

    /** What was on screen before the last change, kept for the finished-task watcher above. */
    visible: {
      immediate: true,
      handler(now, before) {
        this.shownBefore = before || now;
      },
    },

    asking(now, before) {
      const was = new Set((before || []).map((i) => i.key));
      const fresh = now.find((i) => !was.has(i.key) && !this.heard[i.key]);

      if (fresh && before) {
        this.heard = { ...this.heard, [fresh.key]: true };
        this.said = `${ fresh.workspace || 'A drawer conversation' } is asking: ${ fresh.needs }.`;
      }
    },
  },

  methods: {
    ago,

    /** Whether a press of the card's awaits its answer. */
    isBusy(item) {
      return this.busy === item.key || !!this.starting?.[item.key];
    },

    /** The entry a card's work waits as (room.ts): what its own press was answered, else its workspace's. Null when nothing does. */
    lineOf(item) {
      const pressed = pressedLine(this.waits[item.key], this.roomRead);

      if (pressed || !this.waiting.size) {
        return pressed;
      }
      const group = item.data?.group;
      const names = [
        this.workspaceNameOf(item),
        item.data?.bug?.key ? workspaceOf({ bug: String(item.data.bug.key).toUpperCase() }) : '',
        item.task === 'dependabot' && item.number ? workspaceOf({ pr: item.number }, item.repo) : '',
        ...(group ? [alertWorkspaceName(group), `lte-${ alertWorkspaceName(group) }`] : []),
      ];

      return names.map((name) => name && this.waiting.get(name)).find(Boolean) || null;
    },

    /** The state line: what the card needs, or that it started, or that an agent outside issue work asks. */
    stateOf(item, group) {
      if (this.started[item.key]) {
        return `Started in ${ this.started[item.key].workspace } · working`;
      }

      return group.id === 'other' && this.isAsking(item) ? `Asking · ${ item.needs }` : item.needs;
    },

    /** Whether a press of the card's face starts the agent, rather than going to where it worked: its icon says so. */
    faceStarts(item) {
      const { face } = this.buttonOf(item);

      if (!face || face.kind === 'builtin') {
        return false;
      }
      const step = face.host === STEP && this.actionsOf(item).steps.find((row) => row.id === face.id);

      return !face.own || !!(step ? stepPress(item, step) : this.primaryOf(item)).starts;
    },

    /**
     * What a press of the card's face does (next-up.mjs faceDoes), as runAction decides it: the card's own primary,
     * or, when the person put another action on the face (Edit actions), a start of that prompt or script.
     */
    faceDoesOf(item) {
      const face = this.buttonOf(item).face;

      if (!face || face.own) {
        return faceDoes(item, this.primaryOf(item));
      }

      return face.kind === 'builtin' ? '' : faceDoes(item, { rule: 'start' });
    },

    /** The quiet line's one action: the same ask as everywhere, in replace mode. */
    replaceGithub() {
      askConnect('github', { mode: 'replace' });
    },

    /**
     * A filter chip's press: shown at once, and kept in the person's preferences beside Snooze and Done, so the
     * next visit opens on it. A save that fails leaves this visit's choice and nothing else.
     */
    chooseFilter(id) {
      const next = nextUpFilterId(id);

      if (next === this.filter) {
        return;
      }
      this.filterChosen = next;
      writeLocalChoices({ filter: next });
      patchPrefs([{ op: 'set', path: NEXT_UP_FILTER_PREF, value: next }]).catch(() => {});
    },

    /**
     * The repositories and owners left out of Next up, from the picker's checkboxes: gone from the list at once, and
     * kept in the person's preferences. A chosen repository that is now left out lets go of the choice.
     */
    chooseHidden(list) {
      const next = (list || []).map(nextUpRepoId).filter(Boolean);

      this.hiddenChosen = next;
      writeLocalChoices({ hidden: next });
      patchPrefs([{ op: 'set', path: NEXT_UP_HIDDEN_PREF, value: next }]).catch(() => {});
      const asked = viewChoice(this.viewSearch, 'repo');
      const still = asked.filter((r) => !nextUpHidden(String(r).toLowerCase().replace(/\/\*$/, '/'), next));

      if (still.length !== asked.length) {
        this.chooseSearch(withViewChoice(this.viewSearch, 'repo', still));
      }
    },

    /** A card's facts as a view reads them (workbench-views.mjs viewFacts), from what the card shows; kept until its data changes. */
    viewFactsFor(item) {
      const cache = this.viewFactsCache;

      if (!cache.has(item.key)) {
        const { issue, pr, prRow } = nextUpRefs(item, this.refsContext);
        const issueRow = issue ? this.refsContext.issueRows?.[issue.ref] : null;
        const status = nextUpBoardStatus(item, this.refsContext, issue?.ref || '', prRow);

        cache.set(item.key, viewFacts({
          title:     this.cardTitle(item),
          // Its own repository, the one its label shows, which the Repo picker counts it under.
          repo:      nextUpRepoOf(item, this.filterContext),
          // Its own labels and its issue's: a pull request's card is in the view its issue is.
          labels:    [item.data?.issue?.labels, issueRow?.labels, prRow?.labels, prRow?.issue?.labels, prRow?.relatedIssue?.labels].flatMap((l) => l || []),
          boards:    status ? ((status.boards || []).length ? status.boards : [status]) : [],
          milestone: nextUpMilestone(item, this.refsContext)?.title || '',
          // The queue's issues are the ones the person is assigned: theirs, and a pull request for one.
          assignees: item.origin === 'issue' || issueRow ? [this.work.login || ''] : [],
          kind:      pr ? 'pr' : (issue ? 'issue' : ''),
          draft:     !!(prRow?.draft || item.data?.draft),
        }));
      }

      return cache.get(item.key);
    },

    /**
     * What the filters read a card by, for a filter read (workbench-views.mjs parseView): its workspace's status and
     * repository, the issues the person's own PRs close, its milestone as its card draws it, and the filter, one lens
     * over every tab and count (none: no lens).
     */
    contextFor(parsed) {
      return {
        statuses:       this.data.statuses || {},
        withPr:         issuesWithMyPr(this.work.mine),
        workspaceRepos: Object.fromEntries((home.workspaces || []).map((w) => [w.name, w.repo || 'rancher/dashboard'])),
        milestoneOf:    (item) => nextUpMilestone(item, this.refsContext),
        ...(parsed.terms.length ? {
          viewKeeps: (item) => viewKeeps(parsed, this.viewFactsFor(item), { project: this.savedViews[this.viewInUse]?.project || null, me: this.work.login || '' }),
        } : {}),
      };
    },

    /**
     * A filter with the repository and milestones chosen before the pickers wrote into it (focus.nextUpRepo and
     * focus.nextUpMilestones), as its terms: `repo:owner/name` or `repo:owner/*`, a milestone's title (`owner/title`
     * kept), `no:milestone` for "No milestone". The filter's own terms win.
     */
    withOldChoices(text) {
      let out = text;
      const repo = this.repoFilter;
      const titles = this.milestoneFilter.filter((m) => m !== NEXT_UP_NO_MILESTONE).map((m) => m.slice(m.indexOf('/') + 1));

      if (repo && !viewChoice(out, 'repo').length) {
        out = withViewChoice(out, 'repo', [repo]);
      }
      if (titles.length && !viewChoice(out, 'milestone').length) {
        out = withViewChoice(out, 'milestone', titles);
      } else if (this.milestoneFilter.includes(NEXT_UP_NO_MILESTONE) && !titles.length) {
        out = withViewValue(out, 'no', 'milestone', true);
      }

      return out;
    },

    /** The old keys let go of once the filter is saved with them in it. */
    oldChoiceOps() {
      const ops = [];

      if (this.repoFilter) {
        this.repoChosen = '';
        writeLocalChoices({ repo: '' });
        ops.push({ op: 'set', path: NEXT_UP_REPO_PREF, value: '' });
      }
      if (this.milestoneFilter.length) {
        this.milestonesChosen = [];
        writeLocalChoices({ milestones: [] });
        ops.push({ op: 'set', path: NEXT_UP_MILESTONE_PREF, value: [] });
      }

      return ops;
    },

    /** The view's choices kept: this browser's copy, and the person's preferences (the old pickers' keys let go of). */
    keepView(change, ops) {
      writeLocalChoices(change);
      patchPrefs([...ops, ...this.oldChoiceOps()]).catch(() => {});
    },

    /** The field's ×: everything let go of, the view in use offered back on the line ("Back to Fleet"). */
    clearAll() {
      const was = this.viewInUse;

      this.chooseView('');
      this.lastView = was;
    },

    /**
     * The Workbench as the Assistant's agent is given it (assistant-prompts.mjs snapshotText): `view`, the view or
     * filter in use over every tab - the ask's intent says which kind of work, not the tab the person happened to be
     * on; `all`, every card. In their sections, each card one line - its reference, title, next step, milestone,
     * board, labels and why - as the card itself says them.
     */
    assistantSnapshot(scope = 'view') {
      const all = scope === 'all';
      const context = all ? this.contextFor(parseView('')) : this.filterContext;
      const items = workbenchOrder(filterNextUpGroups(this.listed.groups, 'all', context).flatMap((g) => g.items), (item) => this.rankOf(item), (item) => this.withinOf(item));
      const every = Object.fromEntries(WORKBENCH_SECTIONS.map((section) => [section.id, true]));
      const sections = workbenchSections(items.filter((item) => item.task !== 'pick-up'), (item) => this.rankOf(item), every)
        .map((section) => ({ title: section.title, items: section.items.map((item) => this.snapshotCard(item)) }));
      const view = all ? '' : this.assistantViewName;

      return {
        view,
        count: sections.reduce((n, section) => n + section.items.length, 0),
        text:  snapshotText({ view, filter: all ? '' : this.viewSearch.trim(), sections }),
      };
    },

    /**
     * A card for the Assistant (assistant.ts WorkbenchCard), by its issue or pull request, as the board draws the first
     * card it has for it: its face's words ('' while the card shows none; `counting` while it waits for a count, as the
     * board's placeholder), whether a press starts an agent and what it does (next-up.mjs faceDoes), whether that start
     * is under way, the press itself, its section with the board's words for it, the card's own line, and its Open
     * workspace row - exactly the card's, through `pick`. A snoozed card lends what the Snoozed section offers,
     * Unsnooze, never a start. Null for a card the Workbench does not have, and until the board is drawn.
     */
    assistantCard(ref) {
      if (!this.drawn) {
        return null;
      }
      const key = String(ref || '').toLowerCase();
      const shown = this.assistantRefIndex.get(key);
      const waits = shown ? null : this.assistantInLineIndex?.get(key);

      // Its work waits in line: said as the board's row says it, with nothing to press that would start it again.
      if (waits) {
        return {
          label: '', starts: false, does: '', busy: false, press: () => {}, section: 'in-line', sectionTitle: ROOM_LINE.title, line: roomOutcomeWords(this.lineOf(waits)), openWorkspace: null, error: '', note: '',
        };
      }
      const item = shown || this.assistantAsleepIndex.get(key);

      if (!item) {
        return null;
      }
      const actions = this.actionsOf(item);
      const at = actions.menu.findIndex((m) => m.id === 'open-workspace');
      const open = actions.menu[at];
      const card = {
        section:       'snoozed',
        sectionTitle:  this.asleepSay(item),
        line:          this.prepOf(item)?.text || item.why || '',
        busy:          this.isBusy(item),
        // Its Open workspace row, pressed as on the card (openWorkspaceRow: the setup gate first). One that makes a
        // workspace says so in the card's own words.
        openWorkspace: open ? {
          label: open.label, makes: !!open.makes, hint: open.makes ? open.description || '' : '', making: item.key in this.making, press: () => this.pick(item, `m${ at }`),
        } : null,
        error: this.errors[item.key] || '',
        note:  this.notes[item.key] || '',
      };

      if (!shown) {
        return {
          ...card, label: 'Unsnooze', starts: false, does: '', press: () => this.unsnoozeFromSnoozed(item),
        };
      }
      const { primary } = actions;
      const face = !!primary?.label && !primary.disabled;
      const section = WORKBENCH_SECTIONS.find((s) => s.rank === this.rankOf(item));

      return {
        ...card,
        label:        face ? primary.label : '',
        counting:     !face && !!item.data?.counting,
        starts:       face && primary.rule === 'start',
        does:         face ? faceDoes(item, primary) : '',
        press:        () => this.pick(item, '__primary'),
        section:      section?.id || '',
        sectionTitle: section?.title || '',
      };
    },

    /** Where a snoozed card sleeps, in the Snoozed section's words: its reason, or until when. */
    asleepSay(item) {
      const focus = home.prefs?.focus || {};
      const reason = this.reasons.find((r) => r.id === focus.snoozedFor?.[item.key]?.reason);
      const until = new Date(focus.snoozed?.[snoozeKeyOf(item)] || '');

      if (reason) {
        return `Snoozed: ${ reason.name }`;
      }

      return Number.isNaN(until.getTime()) ? 'Snoozed' : `Snoozed until ${ until.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }`;
    },

    /** One card as the snapshot's line: what the card says of it. */
    snapshotCard(item) {
      const info = this.cardOf(item);
      const ref = (info.refs || []).map((r) => r.ref).join(' + ') || (item.workspace ? `workspace ${ item.workspace }` : item.key);
      const milestone = info.milestone?.title ? `${ info.milestone.title }${ info.milestone.when?.text ? ` (${ info.milestone.when.text })` : '' }` : '';

      return {
        ref,
        title:  this.cardTitle(item),
        next:   this.primaryOf(item)?.label || '',
        milestone,
        board:  (info.board || []).map((b) => b.title || b.name).join(', '),
        labels: (info.labels || []).map((l) => l.name).join(', '),
        why:    item.why || item.needs || '',
      };
    },

    /** The line's way to the repositories left out: the repository picker opened on Manage repositories. */
    manageRepos() {
      this.$refs.bar?.openManage?.();
    },

    /** The line's Save: the view in use takes the filter as it is now. */
    saveEdited() {
      const view = this.savedViews[this.viewInUse];

      if (view) {
        this.saveView({ name: view.name, filter: this.viewSearch.trim() });
      }
    },

    /** The line's Save as a view (or Save as new, for a changed view): the Views panel opened on an empty name. */
    saveAsView() {
      this.$refs.views?.saveFromLine?.(true);
    },

    /** A filter typed: in use at once, no saved view's unless it still is one's. */
    chooseSearch(text) {
      this.lastView = '';
      this.searchChosen = String(text || '');
      this.keepView({ search: this.searchChosen }, [{ op: 'set', path: VIEW_SEARCH_PREF, value: this.searchChosen }]);
    },

    /** A saved view chosen ('' for all the person's work): its filter in use. */
    chooseView(id) {
      const view = this.savedViews[id];

      this.lastView = '';
      this.viewChosen = view ? id : '';
      this.searchChosen = view ? String(view.filter || '') : '';
      this.keepView({ view: this.viewChosen, search: this.searchChosen }, [
        { op: 'set', path: VIEW_ID_PREF, value: this.viewChosen }, { op: 'set', path: VIEW_SEARCH_PREF, value: this.searchChosen },
      ]);
    },

    /** A view saved by name (the same name updates it), and in use; a project view's board kept with it. */
    saveView({ name, filter, project = null, source = '' }) {
      const id = viewId(name);
      const view = { name: String(name).trim(), filter: String(filter || ''), ...(project ? { project } : (this.savedViews[id]?.project ? { project: this.savedViews[id].project } : {})), ...(source ? { source } : {}) };

      this.viewsChanged = { ...this.savedViews, [id]: view };
      this.viewChosen = id;
      this.searchChosen = view.filter;
      this.keepView({ views: this.viewsChanged, view: id, search: view.filter }, [
        { op: 'set', path: `${ VIEWS_PREF }.${ id }`, value: view }, { op: 'set', path: VIEW_ID_PREF, value: id }, { op: 'set', path: VIEW_SEARCH_PREF, value: view.filter },
      ]);
    },

    /** A saved view removed; in use, all the person's work is shown again. */
    removeView(id) {
      const { [id]: _gone, ...rest } = this.savedViews;
      const ops = [{ op: 'delete', path: `${ VIEWS_PREF }.${ id }` }];

      this.viewsChanged = rest;
      if (this.viewInUse === id) {
        this.viewChosen = '';
        this.searchChosen = '';
        ops.push({ op: 'set', path: VIEW_ID_PREF, value: '' }, { op: 'set', path: VIEW_SEARCH_PREF, value: '' });
      }
      this.keepView({ views: rest, view: this.viewChosen ?? this.viewInUse, search: this.searchChosen ?? this.viewSearch }, ops);
    },

    /** A GitHub project view brought in by its link (dev-api GET /github/project-view): saved under its name, and in use. */
    async importView(link) {
      this.importing = true;
      this.importError = '';
      try {
        const answer = await devApi(`/github/project-view?url=${ encodeURIComponent(link) }`);

        this.saveView({
          name: answer?.name || 'Project view', filter: answer?.filter || '', project: answer?.project || null, source: link,
        });
      } catch (e) {
        this.importError = String(e?.message || e || 'It could not be read.');
      } finally {
        this.importing = false;
      }
    },

    /** Try reading GitHub again: one press, the page's own refresh. */
    async retry() {
      this.busy = 'retry';
      await refreshHome(true).catch(() => {});
      this.busy = '';
    },

    // ── The caret's sheet on a phone: the action button draws it (ActionButton), from these rows ──

    /**
     * The caret's rows as the phone's sheet has them (nextup-workspace-modal.md §2.3): Look first where there is one,
     * "Snooze…" with its lengths inside it, Done, Open on GitHub, and "Go to the workspace page"; the sheet adds Cancel.
     * Open workspace is above them all, as the action button's leading row (leadOf).
     */
    sheetItems(item) {
      const { menu, steps } = this.actionsOf(item);
      const row = (m) => ({
        id: `m${ menu.indexOf(m) }`, label: m.label, icon: m.external ? 'icon-external-link' : '', ...(m.description ? { description: m.description } : {}),
      });
      // The reasons first, then the lengths (snooze-reasons.mjs reasonRows): "Waiting on backend", "With a reason…", "1 hour".
      const snoozing = (m) => String(m.id).startsWith('snooze') || String(m.id).startsWith('reason');
      const snoozes = menu.filter(snoozing);
      // Each row as a sentence starts: "Pick or name a reason…", "Until tomorrow 9:00", "A week".
      const short = snoozeWords;

      return [
        // Open workspace is the action button's leading row (leadOf), above its actions, on the sheet as in the menu.
        // Under a pull request's own steps it comes after them, with the other ways to open the work.
        ...(steps ? [...menu.filter((m) => ['workspace', 'leave'].includes(m.group)).map(row), { id: 'divider-later', divider: true }] : []),
        ...menu.filter((m) => m.group === 'look').map(row),
        // One length is a row of its own ("Snooze 1 hour"); several open in place under "Snooze…".
        ...(snoozes.length === 1 ? [{ ...row(snoozes[0]), icon: 'icon-pause' }] : []),
        // The reasons, then the lengths, each kind under its caption as on a desktop (the design review's third round).
        ...(snoozes.length > 1 ? [{ id: 'snooze', label: 'Snooze…', icon: 'icon-pause', children: snoozes.flatMap((m, n) => [
          ...(n && m.group !== snoozes[n - 1].group ? [{ id: `snooze-divider-${ n }`, divider: true }] : []),
          {
            ...row(m), label: short(m.label), ariaLabel: `${ SNOOZE_CAPTIONS[m.group] || 'Snooze' }: ${ short(m.label) }`, ...(snoozes.some((x) => x.group === 'reasons') && (!n || m.group !== snoozes[n - 1].group) ? { caption: SNOOZE_CAPTIONS[m.group] } : {}),
          },
        ]) }] : []),
        ...menu.filter((m) => !['look', 'workspace', ...(steps ? ['leave'] : [])].includes(m.group) && !snoozing(m)).map(row),
      ];
    },

    /**
     * The caret's first rows, above the actions and in a group of their own (open-workspace-brief spec v1): Open
     * workspace, with "None yet: makes one, starts no agent" under it when the card has no workspace yet. The same rows
     * on the phone's sheet. One that would make something is not where the menu's focus starts (`noFirstFocus`), so
     * caret, Enter, Enter never makes a workspace; one that only opens may be. None on a card whose pull request has
     * steps of its own (stepsOf): those come first, and Open workspace after them (menuOf).
     */
    leadOf(item) {
      const { menu, steps } = this.actionsOf(item);

      return menu.filter((m) => m.group === 'workspace' && !steps).map((m) => ({
        id: `m${ menu.indexOf(m) }`, label: m.label, ...(m.description ? { description: m.description } : {}), ...(m.makes ? { noFirstFocus: true } : {}), testid: `next-up-menu-${ m.id }`,
      }));
    },

    /**
     * The desktop caret's menu (nextup-workspace-modal.md §2.3): its groups in order, a divider only between two that
     * have rows, each row one short line. No facts and no why: those are the title's hidden description, and the
     * face is the way in. The menu opens with its first row focused.
     */
    menuOf(item) {
      const { menu, steps } = this.actionsOf(item);
      const rows = [];
      let group = '';
      // Open workspace is drawn above the actions (leadOf); under a pull request's own steps, first of the ways to open it.
      const opens = steps ? menu.filter((m) => ['workspace', 'leave'].includes(m.group)).map((m) => ({ m, group: 'leave' })) : [];
      const drawn = [...opens, ...menu.filter((m) => m.group !== 'workspace' && !opens.some((one) => one.m === m)).map((m) => ({ m, group: m.group }))];

      const reasons = menu.some((m) => m.group === 'reasons');

      for (const { m, group: at } of drawn) {
        if (rows.length && at !== group) {
          rows.push({ id: `divider-${ rows.length }`, divider: true });
        }
        // The two kinds of snooze captioned (the design review's second round: the menu said how long only on a phone).
        if (reasons && at !== group && ['reasons', 'later'].includes(at)) {
          rows.push({ id: `caption-${ m.group }`, caption: SNOOZE_CAPTIONS[m.group], testid: `next-up-menu-caption-${ m.group }` });
        }
        group = at;
        // Under its caption a snooze is said without "Snooze": "Waiting on the backend", "1 hour".
        const captioned = reasons && ['reasons', 'later'].includes(m.group) && /^snooze|^reason/.test(m.id);

        // A caption is not read out with the row under it: the row says its kind itself to a screen reader.
        rows.push({
          id: `m${ menu.indexOf(m) }`, label: captioned ? snoozeWords(m.label) : m.label, ...(captioned ? { ariaLabel: `${ SNOOZE_CAPTIONS[m.group] }: ${ snoozeWords(m.label) }` } : {}), icon: m.external ? 'icon-external-link' : '', ...(m.description ? { description: m.description } : {}), testid: `next-up-menu-${ m.id }`,
        });
      }

      return rows;
    },

    /** The agent mark before an agent's prep line (next-up.mjs agentFigure), or null. */
    figureOf(item) {
      return agentFigure(item);
    },

    /** A prep line in parts, each @login marked so it is drawn as the person it names. */
    prepParts(item) {
      return String(this.prepOf(item)?.text || '').split(LOGIN).filter(Boolean).map((text) => ({ text, login: /^@/.test(text) && LOGIN.test(text) }));
    },

    isAsking(item) {
      return ['agent-plan', 'agent-permission', 'agent-question'].includes(item.task);
    },

    /**
     * What a card draws beside its title: its repository (the owner's color and the repository's name), its
     * references (the issue over its pull request) and its pull request's review `{ badges, people }`, or null.
     */
    infoOf(item) {
      const { issue, pr, prRow } = nextUpRefs(item, this.refsContext);

      const refs = [issue, pr].filter(Boolean);
      // The person is not one of the names: the badge already says where they stand (Your review needed, You reviewed).
      const me = String(this.work.login || '').toLowerCase();
      const review = prRow ? { badges: prDecision(prRow, { me }), people: prReviewers(prRow, { me }).filter((p) => String(p.login || '').toLowerCase() !== me) } : null;
      // The sidebar's answer for its workspace (workspace-status.ts), when it has one: the edge's first say.
      const status = item.workspace ? this.data.statuses?.[item.workspace] : null;
      const workspace = status ? { tone: attentionTone(status), reason: attentionReason(status) } : null;

      // Red checks are drawn as asking in the sidebar; here only an agent that asks is, and they are the card's own.
      if (workspace?.tone === 'asking' && status.agent !== 'input') {
        workspace.tone = 'attention';
      }

      // Working for its subagents alone, its main agent stopped: running too, in the darker blue (next-up-tone.mjs).
      if (workspace?.tone === 'working' && agentBackgroundOf(item.workspace)) {
        Object.assign(workspace, { tone: 'background', reason: '' });
      }

      const docsIssue = this.docsIssueOf(item);
      // A workspace to delete: the work is over, so its plan (milestone, board) is not what the card is about.
      const over = item.task === 'workspace-merged';
      const milestone = over ? null : nextUpMilestone(item, this.refsContext);
      const named = this.workspaceNameOf(item);

      return {
        repo:    repoBadge(nextUpRepoOf(item, this.filterContext)),
        refs,
        review: over ? { badges: [{ label: 'Merged', tone: 'done', title: 'Its pull request is merged' }], people: [] } : review,
        // A docs card's code pull requests and where they stand, the line above its review (next-up-refs.mjs codePrs).
        code:    docsIssue ? codePrs(issueTracks(docsIssue, this.openByIssue), { prRows: this.queueRows.prRows, me: this.work.login || '' }) : null,
        // Its milestone on every GitHub or Jira card, "No milestone" said too (next-up-refs.mjs nextUpMilestone).
        milestone: milestone ? { ...milestone, when: milestoneDue(milestone.due) } : null,
        // The workspace it is worked in, or none (the person, 2026-12-01: "clear which ones do not have a workspace").
        workspace: named ? { name: named.replace(/^lte-/, ''), full: named } : null,
        // Its issue's board column(s), and an issue card's labels, a running fix's too (next-up-labels.mjs).
        board:     over ? [] : nextUpBoards(item, this.refsContext, issue?.ref || '', prRow),
        labels:    item.origin === 'issue' || item.task === 'fix-running' ? issueLabels(item.data?.issue) : [],
        updated: updatedLine(refs),
        tone:    nextUpTone(item, { started: !!this.started[item.key], workspace, review }),
      };
    },

    /**
     * The issue a docs card is the docs of: its own (a New doc or Documentation card), or, on the person's own pull
     * request in a docs repository, the assigned issue it closes or names. Null for every other card, and when the
     * issue is not one of the person's (its code pull requests are not read).
     */
    docsIssueOf(item) {
      if (item?.origin === 'docs') {
        return item.data?.issue || null;
      }
      if (item?.origin !== 'pr' || !isDocsRepo(item.repo)) {
        return null;
      }
      const row = this.queueRows.prRows[`${ String(item.repo || '').toLowerCase() }#${ Number(item.number) }`];
      const link = row?.issue?.number ? row.issue : row?.relatedIssue;
      const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(link?.url || ''));

      return at ? this.queueRows.issueRows[`${ at[1].toLowerCase() }#${ Number(at[2]) }`] || null : null;
    },

    /** A card's place in the Workbench's order (workbench-order.mjs): its tone's rank, or its workspace's when sooner. */
    rankOf(item) {
      // A running fix is the agent's to move, never the person's turn, whatever its status says before it catches up.
      const status = item.workspace && item.task !== 'fix-running' ? this.data.statuses?.[item.workspace] : null;
      const asks = status?.agent === 'input';
      // The queue says nothing is left to do on it (a review just asked for): a status read before that does not say otherwise.
      // Nor does the workspace of a bump's review, once it said merge: the bump is ready, or waits for its checks.
      const over = item.task === 'pr-ongoing' || (item.task === 'dependabot' && item.data?.kind === 'cleared' && (item.data.green || item.data.waits) && status?.agent !== 'working');
      const its = !status || (over && !asks) ? null : (status.tone === 'asking' && !asks ? { ...status, tone: 'attention' } : status);

      return workbenchRank(this.infoOf(item).tone.tone, its ? attentionRank(its) : 0, item.task);
    },

    /**
     * Whether an agent was ever started in workspace `name`: a conversation of its own in the agents' document. null
     * until that document is heard, when nothing is decided for a workspace with no agent (no Stalled, no card given
     * way): the board waits for it to draw (orderSettled), so this is only while it is slower than ORDER_HOLD_MS.
     */
    agentStartedIn(name) {
      if (!name) {
        return false;
      }
      if (!this.data.heard) {
        return null;
      }

      // Taken out of line before anything of it began: what is registered there never ran, and its start is offered again.
      return this.data.conversations.some((c) => c.workspace === name) && !this.workspaceRows?.[name]?.takenOut && !(this.undone || '').split(' ').includes(name);
    },

    /**
     * Whether an issue's (or its docs') workspace `name` is the work's own card now, so the issue's gives way to it:
     * an agent is known to have started in it, or it shows work, its stage past a workspace just made (commits, a pull
     * request). Never both cards for one issue (review round 1), and never none: while the conversations are not heard
     * (or never answer) only the work decides, since the workspace's Stalled card waits for them too (review round 2).
     */
    workspaceTaken(name) {
      if (!name) {
        return false;
      }
      const status = this.data.statuses?.[name];
      const showsWork = !!status && (!!status.pr || !['', 'assess'].includes(status.stage || ''));

      return this.agentStartedIn(name) === true || showsWork;
    },

    /**
     * Whether a fix workspace's issue has its code done without it: a merged pull request closes it, whoever wrote it,
     * or QA has it (link-rules.mjs issueTracks). Only for an issue the person is assigned (the queue's rows).
     */
    issueDoneFor(w) {
      const row = this.issueRowFor(w);

      return !!row && issueTracks(row, this.openByIssue).code?.state === 'done';
    },

    /** A fix workspace's issue as the queue holds it (an issue the person is assigned), or null. */
    issueRowFor(w) {
      const number = identityFromName(w?.name).issue;
      const repo = String(w?.repo || 'rancher/dashboard').toLowerCase();

      return number ? (this.work.issues || []).find((r) => Number(r.number) === number && String(r.repo || '').toLowerCase() === repo) || null : null;
    },

    /** What orders a card inside its section (workbench-order.mjs workbenchWithin): its milestone, its kind of work, its last change. */
    withinOf(item) {
      const info = this.infoOf(item);

      return workbenchWithin({
        milestone: info.milestone, refs: info.refs, task: placedAs(item), epic: workbenchEpic(item),
      });
    },

    /** A card's workspace: its own, or the one Open workspace made for it this visit before a read carries it ('' for none). */
    workspaceNameOf(item) {
      return String(item.workspace || this.made[item.key] || '');
    },

    /**
     * What the caption under a card's button says of its workspace (the person, 2026-12-01: "good to know if there is
     * one close to the button"): its name and, while its agent is busy, what the agent is doing; or that it has none
     * yet (the button's own words say whether the press makes one). `{ name, agent, tone }`.
     */
    workspaceCaptionOf(item) {
      const ws = this.cardOf(item).workspace;

      if (!ws) {
        return { name: '', agent: '', tone: '' };
      }
      const line = this.waiting?.get(ws.full);

      if (line && line.kind !== 'agent') {
        return { name: ws.name, agent: roomInLine(line, { inside: true }), tone: 'waiting' };
      }
      const agent = this.data.statuses?.[ws.full]?.agent || '';
      const busy = agent === 'input' ? ['asking you', 'asking'] : agent === 'working' ? (agentBackgroundOf(ws.full) ? ['subagents working', 'background'] : ['agent working', 'working']) : ['', ''];

      return { name: ws.name, agent: busy[0], tone: busy[1] };
    },

    /** What a card draws beside its title (infoOf), from the cache of the cards on show. */
    cardOf(item) {
      return this.cardInfo[item.key] || this.infoOf(item);
    },

    /** A card's title: the subject in the person's words, its number moved to the context line (§3.3). */
    cardTitle(item) {
      return String(item.title || '').replace(/^#\d+\s+/, '') || item.title;
    },

    /**
     * The card becomes its outcome row (resolve-in-card.md §2): what happened, with Undo only where it is
     * true and "Open it" for a started agent. It keeps the card's place for six seconds, so nothing below
     * moves; then the place collapses over 200ms (at once under reduced motion) and the cards below move up. `at` is
     * where it was, for a card that has left the list already; `line` what it waits in line as.
     */
    settle(item, label, undo = null, open = null, at = -1, line = null) {
      const cards = at >= 0 ? (this.shownBefore || []) : this.visible;
      const index = at >= 0 ? at : cards.findIndex((one) => one.key === item.key);
      const after = cards.slice(index + 1).map((one) => one.key);
      const rank = (this.frozen && this.frozenRanks?.[item.key]) || this.rankOf(item);

      clearTimeout(this.outcomeTimers?.[item.key]);
      this.resolved = { ...this.resolved, [item.key]: { label, undo, open, item, rank, after, line, gone: false } };
      this.outcomeTimers = { ...(this.outcomeTimers || {}), [item.key]: setTimeout(() => this.collapseOutcome(item), OUTCOME_MS) };
    },

    /**
     * A section's Show more, in words that add up (the design review, 2026-12-01: "Show 20 more of 20"): the rest when a
     * step holds them ("Show the other 12"), else a step of what is left ("Show 20 more of 50").
     */
    moreLabel(section) {
      const left = section.items.length - section.shown.length;

      if (left === 1) {
        return 'Show 1 more';
      }

      return left <= WORKBENCH_STEP ? `Show the other ${ left }` : `Show ${ WORKBENCH_STEP } more of ${ left }`;
    },

    /** The jump bar's height while it is pinned, and the room under it a jumped-to heading lands in. */
    jumpRoom() {
      const bar = this.$refs.list?.$el?.querySelector?.('[data-testid="workbench-jump-bar"]');

      return (bar?.offsetHeight || 0) + 16;
    },

    /** Which section is under the jump bar: the last whose heading has reached it. */
    spy() {
      const root = this.$refs.list?.$el;

      if (!root?.querySelector || this.jumpTargets < 2) {
        this.inView = '';

        return;
      }
      // A section is the one in view once its heading is a third of the way up the window (the design review's
      // second round: just under the bar, the last section's cards filled the screen before it was marked).
      const line = Math.max((root.querySelector('[data-testid="workbench-jump-bar"]')?.getBoundingClientRect().bottom || 0) + 24, window.innerHeight * 0.35);
      let current = '';

      // Snoozed last, after the sections (snooze-reasons.mjs).
      for (const section of [...this.sections, ...(this.allSnoozed.length ? [{ id: 'snoozed' }] : [])]) {
        const at = root.querySelector(`[data-testid="workbench-section-${ section.id }"]`);

        if (at && at.getBoundingClientRect().top <= line) {
          current = section.id;
        }
      }
      this.inView = current || this.sections[0].id;
    },

    /**
     * A jump chip's press: its section's heading just under the pinned bar (at once when motion is reduced), the
     * keyboard's place moved there, its chip marked.
     */
    jumpTo(id) {
      const at = this.$refs.list?.$el?.querySelector?.(`[data-testid="workbench-section-${ id }"]`);

      if (!at) {
        return;
      }
      const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      let scroller = at.parentElement;

      while (scroller && scroller !== document.body && !(/(auto|scroll|overlay)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) {
        scroller = scroller.parentElement;
      }
      const page = !scroller || scroller === document.body;
      const box = page ? document.scrollingElement || document.documentElement : scroller;
      const top = at.getBoundingClientRect().top - (page ? 0 : box.getBoundingClientRect().top) + box.scrollTop - this.jumpRoom();

      box.scrollTo?.({ top: Math.max(0, top), behavior: still ? 'auto' : 'smooth' });
      at.focus?.({ preventScroll: true });
      this.inView = id;
    },

    /** The outcome row's end: its place collapses, then the card is gone from the list. */
    collapseOutcome(item) {
      if (!this.resolved[item.key]) {
        return;
      }
      // Its action asks something, or waits for its answer: the row stays under it.
      if (this.resolved[item.key].line && [].concat(this.$refs.lineActions || []).some((one) => one?.line?.id === this.resolved[item.key].line.id && (one.asking || one.busy))) {
        this.outcomeTimers = { ...(this.outcomeTimers || {}), [item.key]: setTimeout(() => this.collapseOutcome(item), OUTCOME_MS) };

        return;
      }
      const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

      this.resolved = { ...this.resolved, [item.key]: { ...this.resolved[item.key], gone: true } };
      setTimeout(() => {
        const { [item.key]: _, ...rest } = this.resolved;

        this.resolved = rest;
      }, still ? 0 : COLLAPSE_MS);
    },

    /** The card back in its outcome row's place. */
    putBack(item) {
      const { [item.key]: _, ...rest } = this.resolved;

      clearTimeout(this.outcomeTimers?.[item.key]);
      this.resolved = rest;
      const { [item.key]: __, ...cleared } = this.cleared;

      this.cleared = cleared;
    },

    /** Undo a mark (Snooze or Done): the mark taken away, on this press. */
    async undo(item) {
      const undoIt = this.resolved[item.key]?.undo;

      this.putBack(item);
      await undoIt?.(pressNow());
    },

    // ── What waits in line (designs/capacity) ──

    /**
     * What a press put in line: the card says its place for a moment and goes to In line. Nothing opens over My Work: the
     * one sheet about a busy Rancher speaks for everything pressed (room.ts startAnswered).
     */
    queued(item, done) {
      this.notice(done.message);
      // Its place is taken from the cards on show, which it leaves as soon as it is known to wait.
      this.settle(item, '', null, null, -1, done.line);
      this.waits = { ...this.waits, [item.key]: { line: done.line, at: Date.now() } };
      this.clear(item);
      this.focusAfter(item, true);
    },

    /**
     * What an outcome row says, `{ text, tone, line, open }`. One that waits says its place as it is now, with its action;
     * once it started, where; and why, when it could not.
     */
    outcomeOf(item) {
      const was = this.resolved[item.key];

      if (!was?.line) {
        return {
          text: was?.label || '', tone: 'default', line: null, open: !!was?.open,
        };
      }
      if (was.failed) {
        return {
          text: was.failed, tone: 'error', line: was.line, open: false,
        };
      }
      const line = pressedLine({ line: was.line, at: Date.now() }, this.roomRead);
      const ended = (this.roomRead?.ended || []).find((entry) => entry.id === was.line.id);

      if (ended?.how === 'failed') {
        return {
          text: roomFailedWords(ended), tone: 'error', line: null, open: false,
        };
      }
      // Start now takes it out of the line's list before anything says that it started.
      const started = ended?.how === 'started' || (was.startNow && !(this.roomRead?.line || []).some((one) => one.id === was.line.id));

      return started || !line ? {
        text: `✓ Started in ${ was.line.workspace || 'its workspace' }`, tone: 'default', line: null, open: true,
      } : {
        text: roomOutcomeWords(line), tone: 'waiting', line, open: false,
      };
    },

    /** An outcome row's own action done: taken out, the card is back where it was; started, the row says so. */
    lineChanged(item, id) {
      const was = this.resolved[item.key];

      if (id === 'take-out') {
        const { [item.key]: _, ...waits } = this.waits;

        this.waits = waits;
        this.putBack(item);
      } else if (was) {
        this.resolved = { ...this.resolved, [item.key]: { ...was, startNow: true, failed: '' } };
      }
    },

    /** Why an outcome row's action was refused, for as long as an outcome is shown. */
    lineRefused(item, why) {
      const was = this.resolved[item.key];

      if (was) {
        clearTimeout(this.outcomeTimers?.[item.key]);
        this.resolved = { ...this.resolved, [item.key]: { ...was, failed: why, gone: false } };
        this.outcomeTimers = { ...(this.outcomeTimers || {}), [item.key]: setTimeout(() => this.collapseOutcome(item), OUTCOME_MS) };
      }
    },

    openRoom() {
      openRoom();
    },

    /** What a cleared row is compared with: when its source says something new, it comes back. */
    stampOf(item) {
      return `${ item.task }|${ item.changedAt }|${ isAgent(item) ? this.data.conversations.length : '' }`;
    },

    actionsOf(item) {
      // Snooze with a reason: the last few reasons one press each, and "Snooze with a reason…" (snooze-reasons.mjs).
      const actions = this.withMade(withReasonRows(nextUpRowActions(item), item, this.reasons), item);

      if (this.started[item.key]) {
        return { ...actions, primary: { id: 'open-started', label: 'Open it', opens: true } };
      }
      const steps = this.stepsOf(item);

      if (steps) {
        const face = steps.rows.find((row) => row.id === steps.face);

        return { ...actions, steps: steps.rows, ...(face ? { primary: stepPress(item, face) } : {}) };
      }

      return actions;
    },

    /**
     * What a card's pull request asks next, `{ face, rows }`, as its workspace's and its own window have it (own-next.mjs):
     * the person's own, somebody else's they review and a bot's bump (review-next.mjs), once what they wait on is read.
     * Null for any other card.
     */
    stepsOf(item) {
      const merges = () => allowedMerges(item.repo);

      if (OWN_PR_TASKS.includes(item.task) && this.prOf(item) && !item.data?.discussion) {
        return ownNext(this.factsFor(item), { merges });
      }
      const review = REVIEW_PR_TASKS.includes(item.task) && !item.data?.discussion && !!this.askContextOf(item).review;
      const next = review ? reviewNext(this.factsFor(item), { marks: false }) : (item.task === 'dependabot' && item.data?.pr ? bumpNext(this.factsFor(item), { merges }) : null);

      return next && {
        face: prActionId(next.face), rows: next.rows.map((r) => ({ ...r, step: r.id, id: prActionId(r.id), label: reviewGoesTo(r) })), why: next.why || '',
      };
    },

    /** A card whose workspace Open workspace made this visit: its Open workspace row opens that one, with no second line. */
    withMade(actions, item) {
      const made = !item.workspace && this.made[item.key];

      if (!made) {
        return actions;
      }
      const opens = (m) => (m.id === 'open-workspace' ? {
        id: m.id, label: m.label, group: m.group, workspace: made,
      } : m);

      return { ...actions, menu: actions.menu.map(opens), groups: actions.groups.map((g) => g.map(opens)) };
    },

    /** A card's prep line, with what was read for it (its approvals). */
    prepOf(item) {
      // The person's login, so a feedback card quotes the reviewer, not the person's own last reply.
      return prepLineOf(this.withPr(item), { ...this.askContextOf(item), me: this.work.login || '', why: this.stepsOf(item)?.why || '' });
    },

    /** What was read for a card, less the reviewers asked since: nobody is offered to be asked twice. */
    askContextOf(item) {
      const context = this.data.context[item.subject] || {};
      const asked = (this.prOf(item)?.reviewers || []).map((who) => String(who).toLowerCase());

      return Array.isArray(context.again) ? { ...context, again: context.again.filter((who) => !asked.includes(String(who).toLowerCase())) } : context;
    },

    /** The rank's group an item is in, for what its hidden facts say (no group is drawn). */
    groupFor(item) {
      return groupOf(item) || { id: '' };
    },

    /** A card's id for its hidden description: unique on the page. */
    idOf(item) {
      return String(item.key).replace(/[^\w-]/g, '-');
    },

    /**
     * What a card does not draw at rest, said to a screen reader as the title's description: what it needs, what its
     * button does, how long it has waited, its number, workspace, author and repository.
     */
    hiddenFacts(item, group) {
      return srSentences([this.stateOf(item, group), this.faceDoesOf(item), item.at ? `waiting ${ ago(item.at) }` : '', factsOf(item), (item.chips || []).length ? `also ${ item.chips.join(', ') }` : '']);
    },

    // ── What a card is about ──

    /** The PR a card is about, from its own data or the queue's copy (a workspace's review has none of its own). */
    prOf(item) {
      if (item?.data?.pr) {
        return item.data.pr;
      }
      const key = `${ String(item?.repo || '').toLowerCase() }#${ Number(item?.number) }`;

      return item?.number ? [...(this.work.reviewing || []), ...(this.work.mine || []), ...(this.work.assignedPrs || [])]
        .find((pr) => `${ String(pr.repo || '').toLowerCase() }#${ Number(pr.number) }` === key) || null : null;
    },

    /** The item with its PR filled in, for the prep line and the card's content. */
    withPr(item) {
      const pr = this.prOf(item);

      return pr && !item.data?.pr ? { ...item, data: { ...item.data, pr } } : item;
    },

    /** The card's primary as drawn, its split button's face (next-up.mjs nextUpRowActions). */
    primaryOf(item) {
      return this.actionsOf(item).primary;
    },

    /** The placeholders' values for a card (action-registry.mjs), by name. */
    varsOf(item) {
      const repo = item.repo || homeRepo();
      const n = Number(item.number) || 0;
      const subject = String(item.subject || '');
      const vars = {
        repo, title: this.cardTitle(item), workspace: item.workspace || '', step: this.primaryOf(item).label || '', subject: item.what || this.cardTitle(item),
      };

      if (item.data?.bug?.key) {
        const key = item.data.bug.key;

        Object.assign(vars, {
          bug: key, bugUrl: item.url || '', bugContext: `$CLAUDE_HARNESS_API/my-work/jira/${ key }`, subject: key,
        });
      } else if (subject.startsWith('issue:') || item.task === 'docs-not-started' || (item.origin === 'issue' && n)) {
        Object.assign(vars, {
          issue: `#${ n }`, issueNumber: String(n), issueUrl: item.url || '', subject: `${ repo } issue #${ n }`,
        });
        // Start doc's words name the project's own writing skill (docs-work.mjs).
        if (item.task === 'docs-not-started') {
          vars.docsSkill = docsWorkSkillFor(repo);
        }
      } else if (n) {
        Object.assign(vars, {
          pr: `#${ n }`, prNumber: String(n), prUrl: item.url || `https://github.com/${ repo }/pull/${ n }`, subject: `${ repo } PR #${ n }`, context: `$CLAUDE_HARNESS_API/my-work/pr/${ n }`, contextClause: ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ n }.`, failures: `(read them from $CLAUDE_HARNESS_API/my-work/pr/${ n }/ci)`,
        });
      }
      if (item.task === 'dependabot' && n) {
        vars.bump = `$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ n }/review-context`;
      }
      if (item.data?.group) {
        vars.advisory = advisoryOf(item.data.group);
      }

      return vars;
    },

    /** What decides which actions a card offers now (action-applies.mjs): its pull request as read, and its task. */
    factsFor(item) {
      const task = item.task;

      return {
        // With the card's repository when its pull request row has none, so a docs pull request is known as one.
        ...(item.number ? queueFacts({ repo: item.repo, ...(this.prOf(item) || {}) }) : { pr: 0 }),
        ...(OWN_TASKS.has(task) || OWN_PR_TASKS.includes(task) ? { own: true } : (REVIEW_TASKS.has(task) ? { own: false } : {})),
        responded: ['review-response', 'review-look-again'].includes(task),
        feedback:  ['changes-requested', 'fix-feedback'].includes(task) ? 1 : 0,
        ...(OWN_PR_TASKS.includes(task) && this.prOf(item) ? this.ownFactsOf(item) : {}),
        // The person's reviews and what is new to them, by the one read of it (stage-facts.mjs reviewFacts).
        ...(REVIEW_PR_TASKS.includes(task) && this.askContextOf(item).review ? { ...this.askContextOf(item).review, askedAgain: !!(this.askContextOf(item).review.askedAgain || this.prOf(item)?.reviewRequested), own: false } : {}),
        ...(task === 'dependabot' ? bumpFacts(item.data?.pr, item.data?.review) : {}),
        // An issue's docs, with where Start doc writes them (action-applies.mjs start-doc). Its number is the issue's,
        // so a pull request of the same number in its repository is not its pull request.
        ...(task === 'docs-not-started' ? { pr: 0, docs: true, docsRepo: item.data?.docsRepo || '' } : {}),
        // A docs pull request is the person's when it is one of their open ones (link-rules.mjs openPrsByIssue), which
        // nobody starts a review of; anyone else's they may review.
        ...(task === 'docs-in-progress' ? { own: !!item.data?.docsPr?.mine } : {}),
        // Merged, so it has left the queue that would say so: nothing starts a review of it.
        ...(task === 'workspace-merged' ? { open: false } : {}),
      };
    },

    /** What decides the button of a card about an own pull request (next-up.mjs ownFactsOf): its queue row, and the read of it. */
    ownFactsOf(item) {
      const context = this.askContextOf(item);
      const facts = ownFactsOf({ repo: item.repo, ...this.prOf(item) }, { ...context, drafts: context.drafts || item.data?.drafts || [] });

      // Its workspace knows of feedback the row does not say, until the pull request itself is read.
      return context.feedback === undefined && ['changes-requested', 'fix-feedback'].includes(item.task) ? { ...facts, feedback: facts.feedback || 1 } : facts;
    },

    /**
     * A card's action button (action-registry.mjs): its face as nextUpRowActions picks it, and every action of its
     * kind of card that can run now. The face's own words stay its own ("Go through 3 findings").
     */
    buttonOf(item) {
      const { primary, steps = [] } = this.actionsOf(item);
      const face = primary.id === 'open-started' ? 'open-at-item' : placeActionId(primary.id);
      const offered = steps.map((row) => ({
        id: row.id, host: STEP, label: goesTo(row), description: row.description, disabled: row.disabled, group: row.group || (row.agent ? 'agent' : ''),
      }));

      if (face && !offered.some((one) => one.id === face)) {
        offered.push({ id: face, host: '__primary', label: primary.label });
      }

      return actionButton(`next-${ item.task }`, {
        vars: this.varsOf(item), facts: this.factsFor(item), offered, face, doc: actionsDoc(), groups: steps.length > 0,
      });
    },

    /**
     * A press of a card's action: its face as it always ran; a shipped start the card does not lead with, started
     * Next up's own way; else a prompt or a script of the person's, in the card's workspace.
     */
    runAction(item, id) {
      const button = this.buttonOf(item);
      const one = button.items.find((i) => i.id === id);

      if (!one) {
        return;
      }
      if (one.host === STEP) {
        this.runPrimary(item, stepPress(item, this.actionsOf(item).steps.find((row) => row.id === id)));

        return;
      }
      if (one.own) {
        this.pick(item, '__primary');

        return;
      }
      const action = actionOf(id, actionsDoc());
      const start = NEXT_UP_STARTS[id];

      if (start && !action.custom && action.kind === SHIPPED_ACTIONS[id]?.kind) {
        this.begin(item, { id: start });

        return;
      }
      const sent = actionPrompt(id, this.varsOf(item), actionsDoc());

      if (sent) {
        this.begin(item, { id: '', sent });
      }
    },

    /** The face's accessible name (§2.2): "<label>: <title>, <what a press does>". */
    faceName(item) {
      const does = this.faceDoesOf(item);

      return `${ this.primaryOf(item).label || 'Counting the findings' }: ${ this.cardTitle(item) }${ does ? `, ${ does }` : '' }`;
    },

    /**
     * "Open it" on a started agent's outcome row, or on a started card (its face, its workspace badge): its workspace
     * over My Work, on the conversation it started; `back` is the test id focus goes back to when it closes.
     */
    openStarted(item, back = '') {
      const s = this.resolved[item.key]?.open || this.resolved[item.key]?.line || this.started[item.key];

      if (s?.workspace) {
        this.openWorkspace(item, s.workspace, workspaceLinkOf(item, s), back);
      }
    },
    // ── end: what a card is about ──

    // ── Pressing ──

    pick(item, id) {
      const { primary, menu } = this.actionsOf(item);

      if (id === '__primary') {
        this.runPrimary(item, primary);

        return;
      }
      const m = menu[Number(String(id).slice(1))];

      if (m) {
        this.runMenu(item, m);
      }
    },

    /**
     * The face (nextup-workspace-modal.md §2.1): the card's workspace in the modal at its item; a start, then the
     * modal on what it started; a pull request with no workspace, its PR view in the modal; a drawer agent, the
     * drawer at its conversation; Done in place; Pick one on GitHub. Nothing opens inside the card.
     */
    async runPrimary(item, primary) {
      if (primary.disabled) {
        return;
      }
      if (primary.id === 'open-started') {
        this.openStarted(item);

        return;
      }
      if (primary.views) {
        this.viewed(item);
      }
      switch (primary.rule) {
      case 'workspace':
        this.openWorkspace(item, item.workspace, primary.link);

        return;
      case 'pr':
        this.openPr(item, primary.pr, primary.link);

        return;
      case 'drawer':
        await this.openDrawer(item);

        return;
      case 'machine-workspace': {
        // Its machine workspace's page at the chat (spec C11); that page is not one the modal embeds.
        const to = machineConversationRoute(String(item.conversation || ''));

        if (to) {
          this.$router.push(to);
        }

        return;
      }
      case 'start':
        await this.begin(item, primary);

        return;
      case 'delete':
        await this.deleteWorkspaceOf(item);

        return;
      case 'merge':
        await this.mergeOf(item, primary.id);

        return;
      case 'rerun':
        await this.rerunOf(item);

        return;
      case 'ready':
        await this.readyOf(item);

        return;
      case 'forget':
        if ((await this.pressRow(item, 'bot-forget')).ok) {
          await readBumpReviews();
        }

        return;
      default:
        if (primary.external && primary.url) {
          window.open(primary.url, '_blank', 'noopener');
        }
      }
    },

    async runMenu(item, m) {
      if (m.id === 'open-workspace') {
        await this.openWorkspaceRow(item, m);
      } else if (m.id === 'look-first') {
        // Looking without starting anything: its pull request's view (its workspace, when it has one, is Open workspace).
        if (m.pr) {
          this.openPr(item, m.pr, null);
        }
      } else if (m.id === 'open-drawer') {
        await this.openDrawer(item);
      } else if (m.id === 'reason-pick') {
        this.openReasons(item);
      } else if (m.reason) {
        await this.snoozeFor(item, { id: m.reason });
      } else if (m.id.startsWith('snooze')) {
        await this.mark(item, { snoozeUntil: m.until, label: String(m.label || '').replace(/^Snooze /, '') });
      } else if (m.id === 'done') {
        await this.mark(item, { done: true });
      } else if (m.id === 'url' && item.url) {
        window.open(item.url, '_blank', 'noopener');
      } else if (m.id === 'go-workspace' && item.workspace) {
        this.$router.push(workspaceRoute(item.workspace, m.link?.open ? m.link : undefined));
      }
    },

    /** What each card's pull request is read for (its drafts, findings, CI verdict and the rest), cards with nothing to read left out. */
    contextReadsOf(items) {
      return items.filter((item) => item.number && item.repo).map((item) => ({
        subject: item.subject,
        repo:    item.repo,
        number:  item.number,
        need:    [
          ...(['fix-feedback', 'changes-requested', 'reply-drafts'].includes(item.task) || item.chips?.includes('Changes requested') ? ['drafts'] : []),
          ...(['fix-feedback', 'changes-requested', 'rerequest'].includes(item.task) ? ['threads'] : []),
          ...(['review-findings', 'review-post'].includes(item.task) ? ['findings'] : []),
          ...(item.task === 'pr-red' ? ['ci'] : []),
          ...(item.task === 'merge' || (item.task === 'dependabot' && item.data?.kind === 'cleared') ? ['approvals'] : []),
          // The button of an own pull request: the replies drafted on it, and what waits on the person (stepsOf).
          ...(OWN_PR_TASKS.includes(item.task) && this.prOf(item) ? ['drafts', 'own'] : []),
          // The button of somebody else's: the findings, the drafts and what is new to the person (stepsOf).
          ...(REVIEW_PR_TASKS.includes(item.task) ? ['review'] : []),
          // The prep lines of a re-review and a re-request.
          ...(['review-response', 'review-look-again'].includes(item.task) ? ['since'] : []),
          // Who reviewed before: a re-request rather than new reviewers (rancher/dashboard#19667).
          ...(['rerequest', 'needs-reviewers'].includes(item.task) || item.data?.checking ? ['reviews'] : []),
        ],
        author: this.prOf(item)?.author || '',
        asked:  this.prOf(item)?.reviewers || [],
        agent:  item.workspace ? knownStatus(item.workspace)?.agent || '' : '',
      })).filter((r) => r.need.length);
    },

    /** Cards by their issue's and their pull request's references (`owner/repo#n`, lower case), the first card each. */
    refIndexOf(items) {
      const index = new Map();

      // Not a workspace to delete: it comes first, and an issue's own card would lose its place to it.
      for (const item of items.filter((i) => i.task !== 'workspace-merged')) {
        const { issue, pr } = nextUpRefs(item, this.refsContext);

        for (const r of [pr, issue].filter(Boolean)) {
          if (!index.has(r.ref.toLowerCase())) {
            index.set(r.ref.toLowerCase(), item);
          }
        }
      }

      return index;
    },

    /**
     * Open workspace (open-workspace-brief spec v1): the card's workspace in the modal, where its badge opens it; with
     * none, made first the way a start would make it, with no agent and nothing sent, behind the setup gate, then opened
     * the same way. Nothing else changes: the card keeps its face, its state and its place. While it is made the badge
     * says so and the face stays still (it is not merging or starting anything); a second press then does nothing.
     */
    async openWorkspaceRow(item, m) {
      if (m.workspace) {
        this.openCardWorkspace(item);

        return;
      }
      if (item.key in this.making) {
        return;
      }
      this.errors = { ...this.errors, [item.key]: '' };
      this.making = { ...this.making, [item.key]: '' };
      const done = await makeNextUpWorkspace(item, pressNow(), (name) => {
        this.making = { ...this.making, [item.key]: name };
      }).finally(() => {
        const rest = { ...this.making };

        delete rest[item.key];
        this.making = rest;
      });

      if (!done.ok) {
        if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: done.error || 'The workspace was not made.' };
        }

        return;
      }
      // In line, it opens nothing: a card about work not begun goes to In line, any other says the place beside its workspace.
      if (done.line && givesWay({ ...item, workspace: done.workspace }, done.line)) {
        this.queued(item, done);

        return;
      }
      this.made = { ...this.made, [item.key]: done.workspace };
      if (done.line) {
        this.notes = { ...this.notes, [item.key]: done.message || '' };
        this.notice(done.message);

        return;
      }
      // Its status read now, so the card and the Assistant's follow the new workspace without the 30 s wait (review round 1, 12).
      statusesChanged();
      this.notes = { ...this.notes, [item.key]: done.message || '' };
      this.notice(done.message);
      this.openCardWorkspace(item);
    },

    /**
     * What Open workspace is making for a card: its workspace, without `lte-`, once the name is known, and "a workspace"
     * before (the setup gate, the skills check, the own pull request's read); '' when it is making none.
     */
    makingOf(item) {
      if (!(item.key in this.making)) {
        return '';
      }

      return String(this.making[item.key] || '').replace(/^lte-/, '') || 'a workspace';
    },

    /** A start: one press, behind the gate, and the row says where it runs. */
    async begin(item, primary) {
      if (this.starting?.[item.key]) {
        return;
      }
      this.errors = { ...this.errors, [item.key]: '' };
      // Each card's own mark: a second card is pressed while the first still waits for its answer.
      this.starting = { ...this.starting, [item.key]: true };
      const press = pressNow();
      const done = await (primary.sent ? startNextUpPrompt(item, primary.sent, press) : startNextUp(NEXT_UP_STARTS[primary.id] || primary.id, item, press, this.varsOf(item))).finally(() => {
        const { [item.key]: _, ...rest } = this.starting;

        this.starting = rest;
      });

      if (!done.ok) {
        if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: done.error || 'That did not start.' };
        }

        return;
      }
      if (done.line) {
        this.queued(item, done);

        return;
      }
      this.started = { ...this.started, [item.key]: done };
      this.notice(done.message);
      // Said like every finished task (task-done.ts): the card leaves, and its subject is read again on the modal's close.
      taskDone({
        task: 'agent-started', workspace: done.workspace || item.workspace || undefined, repo: item.repo || undefined, number: Number(item.number) || undefined, conversation: done.conversation || undefined,
      });
      // The outcome row: where it started and "Open it"; a started agent has no Undo.
      this.settle(item, `✓ Started in ${ done.workspace || 'its workspace' }`, null, done);
      this.clear(item);
      // The workspace comes up in its own starting state, over My Work, on the conversation just started.
      if (done.workspace) {
        this.openWorkspace(item, done.workspace, workspaceLinkOf(item, done));
      } else {
        this.focusAfter(item, true);
      }
    },

    /**
     * A row's own press for a card's pull request (home/run-action.ts), so My Work's lists and its cards merge the same
     * way: `{ ok, said }`, the notice it would have made; a failure is said on the card.
     */
    async pressRow(item, id, extra = {}) {
      const pr = this.prOf(item) || {};

      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const done = await runRowAction(item.task === 'dependabot' ? 'bot' : 'mine', id, { ...pr, repo: item.repo, number: Number(item.number) }, { router: this.$router, workspace: item.workspace, ...extra }).finally(() => {
        this.busy = '';
        this.merging = '';
      });
      const said = done.ok ? home.notice?.text || '' : '';

      if (done.ok) {
        // Said by the card's own outcome.
        home.notice = null;
      } else if (!done.cancelled) {
        this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
      }

      return { ok: done.ok, said };
    },

    /** Merge a card's pull request the way `way` names (merge-ways.mjs), after the question; its card is then what happened, for a moment. */
    async mergeOf(item, way) {
      if (this.busy) {
        return;
      }
      const done = await this.pressRow(item, way, {
        replies: this.factsFor(item).replies || 0,
        onSend:  () => {
          this.merging = item.key;
        },
      });

      if (!done.ok) {
        return;
      }
      taskDone({
        task: 'merged', repo: item.repo, number: Number(item.number), workspace: item.workspace || undefined,
      });
      this.settle(item, `✓ ${ done.said }`);
      this.clear(item);
      this.notice(done.said);
      this.focusAfter(item, true);
    },

    /** Take a card's draft out of draft, as its workspace does (mark-ready.ts); its card is then what happened, for a moment. */
    async readyOf(item) {
      const done = this.busy ? { ok: false } : await this.pressRow(item, 'mark-ready');

      if (!done.ok) {
        return;
      }
      taskDone({
        task: 'marked-ready', repo: item.repo, number: Number(item.number), workspace: item.workspace || undefined,
      });
      this.settle(item, `✓ ${ done.said }`);
      this.clear(item);
      this.notice(done.said);
      this.focusAfter(item, true);
    },

    /** Run a card's failed checks again; the card stays until they are read. */
    async rerunOf(item) {
      const done = this.busy ? { ok: false } : await this.pressRow(item, 'rerun');

      if (done.ok) {
        this.notes = { ...this.notes, [item.key]: done.said };
        this.notice(done.said);
      }
    },

    /** Delete a merged pull request's workspace: checked, asked, then its card is what happened for a moment (DeleteWorkspace.vue). */
    async deleteWorkspaceOf(item) {
      const name = item.workspace;
      // Its title, as Workspaces has it: the card is the pull request's, and what is deleted is the workspace.
      const title = identityTitle({ name, title: home.workspaces.find((w) => w.name === name)?.title }, this.data.statuses?.[name]?.title);

      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const gone = await this.$refs.remover.remove(name, title, { repo: item.repo, pr: Number(item.number) }).finally(() => {
        this.busy = '';
      });

      if (!gone) {
        return;
      }
      // Said like every finished task, so the card does not come back before the list has dropped its workspace.
      taskDone({ task: 'workspace-deleted', workspace: name });
      this.settle(item, `✓ Deleted ${ title }`);
      this.clear(item);
      this.notice(`The workspace ${ identityQuoted(title) } is deleted.`);
      this.focusAfter(item, true);
    },

    async mark(item, mark) {
      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      // A snooze is kept under the card's snooze key: a question's is that question's, so a new one is not hidden.
      const marked = mark.done ? item : { ...item, key: snoozeKeyOf(item) };
      const done = await markNextUp(marked, mark, pressNow()).finally(() => {
        this.busy = '';
      });

      if (done.ok) {
        // A card is snoozed one way at a time: a timed snooze takes its reason off.
        if (!mark.done && home.prefs?.focus?.snoozedFor?.[item.key]) {
          await saveSnoozeReasons(clearSnoozeOps(item.key), pressNow());
        }
        // Done on a discussion's card is reading it, as of what the agent last said: its tab and highlight clear too.
        if (mark.done) {
          for (const result of item.data?.discussion?.results || []) {
            markConversationRead(result.id, result.at);
          }
        }
        this.settle(item, mark.done ? '✓ Done: off your list until it changes' : `✓ Snoozed ${ mark.label || '' }`.trim(), (press) => (mark.done ? undoDoneNextUp(item, press) : unsnoozeNextUp(marked, press)));
        this.clear(item);
        this.notice(done.message);
        this.focusAfter(item, true);
      } else if (!done.cancelled) {
        this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
      }
    },

    async unsnooze(item) {
      // Under the key it was snoozed by (a question's is that question's); one for a reason, by its own key.
      const snoozed = { ...item, key: snoozeKeyOf(item) };
      const focus = home.prefs?.focus || {};

      if (focus.snoozedFor?.[item.key]) {
        await saveSnoozeReasons(clearSnoozeOps(item.key), pressNow());
      }
      if (focus.snoozed?.[snoozed.key] || !focus.snoozedFor?.[item.key]) {
        await unsnoozeNextUp(snoozed, pressNow());
      }
    },

    // ── Snooze with a reason (snooze-reasons.mjs, 2026-12-02) ──

    /** The reasons for a card: one press snoozes it until it changes. */
    openReasons(item) {
      this.reasonError = '';
      this.reasonModal = { mode: 'pick', item };
    },

    /** Edit reasons, from the Snoozed section. */
    openEditReasons() {
      this.reasonError = '';
      this.reasonModal = { mode: 'edit', item: null };
    },

    /** A card snoozed for a reason (`id`), or for a new one (`name`), until it changes; again for a card that is back. */
    async snoozeFor(item, { id = '', name = '' }) {
      if (!item) {
        return;
      }
      const reasonId = id || newReasonId(name, this.reasons);
      const label = name || this.reasons.find((r) => r.id === id)?.name || '';
      const ops = snoozeForOps(item, {
        id: reasonId, name, color: id ? '' : nextReasonColor(this.reasons), isNew: !id, me: this.work.login || '',
      });

      this.errors = { ...this.errors, [item.key]: '' };
      this.reasonError = '';
      this.reasonBusy = true;
      this.busy = item.key;
      const done = await saveSnoozeReasons(ops, pressNow()).finally(() => {
        this.reasonBusy = false;
        this.busy = '';
      });

      if (!done.ok) {
        // Said as what did not happen, not as the store's words (the design review's fifth round), with a way to try again.
        const why = 'Couldn’t snooze it: Workbench can’t save right now.';

        if (this.reasonModal) {
          this.reasonError = why;
        } else if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: why };
          this.retries = { ...this.retries, [item.key]: () => this.snoozeFor(item, { id, name }) };
        }

        return;
      }
      const { [item.key]: _, ...retries } = this.retries;

      this.retries = retries;
      this.reasonModal = null;
      this.settle(item, `✓ Snoozed: ${ label }, until it changes`, (press) => saveSnoozeReasons(clearSnoozeOps(item.key), press));
      this.clear(item);
      this.notice(`${ item.title } is in Snoozed until it changes.`);
      this.focusAfter(item, true);
    },

    /** Done on a snoozed card, from Snoozed: off the list until it changes, its snoozes taken off in the same save. */
    async doneFromSnoozed(item) {
      const undo = this.snoozedUndo(item, [{ op: 'delete', path: `focus.done.${ item.key }` }]);
      const done = await saveSnoozeReasons(doneFromSnoozedOps(item, snoozeKeyOf(item)), pressNow());

      if (done.ok) {
        this.noteSnoozed(`✓ Done: ${ this.cardTitle(item) }, off your list until it changes`, undo);
      } else {
        this.noteSnoozed('Couldn’t mark it done: Workbench can’t save right now.');
      }
    },

    /** The Undo of a change made in Snoozed: its snoozes put back as they were, and `extra` (a Done taken off). */
    snoozedUndo(item, extra = []) {
      const focus = home.prefs?.focus || {};
      const mark = focus.snoozedFor?.[item.key];
      const until = focus.snoozed?.[snoozeKeyOf(item)];

      return (press) => saveSnoozeReasons([
        ...extra,
        ...(mark ? [{ op: 'set', path: `focus.snoozedFor.${ item.key }`, value: mark }] : []),
        ...(until ? [{ op: 'set', path: `focus.snoozed.${ snoozeKeyOf(item) }`, value: until }] : []),
      ], press).then(() => {
        this.snoozedNote = null;
      });
    },

    /** What a press in Snoozed did, said at the top of the section a few seconds, with its Undo. */
    noteSnoozed(text, undo = null) {
      clearTimeout(this.snoozedNoteTimer);
      this.snoozedNote = { text, undo };
      this.snoozedNoteTimer = setTimeout(() => {
        this.snoozedNote = null;
      }, 8000);
    },

    /** Unsnooze from Snoozed: the card back in its section, said in Snoozed with Undo. */
    async unsnoozeFromSnoozed(item) {
      const undo = this.snoozedUndo(item);

      await this.unsnooze(item);
      this.noteSnoozed(`✓ Unsnoozed: ${ this.cardTitle(item) }`, undo);
    },

    /** A snooze that did not save, tried again from its card. */
    retrySnooze(item) {
      const again = this.retries[item.key];
      const { [item.key]: _, ...retries } = this.retries;

      this.retries = retries;
      this.errors = { ...this.errors, [item.key]: '' };
      again?.();
    },

    /** A card back from a snooze: its "snoozed before" line taken off, the card staying. */
    async clearWoke(item) {
      await saveSnoozeReasons(clearSnoozeOps(item.key), pressNow());
    },

    /** Edit reasons' Save: names changed, reasons deleted with their cards' marks. */
    async saveReasonEdits(edits) {
      this.reasonBusy = true;
      this.reasonError = '';
      const done = await saveSnoozeReasons(editReasonsOps(home.prefs?.focus || {}, edits), pressNow()).finally(() => {
        this.reasonBusy = false;
      });

      if (done.ok) {
        this.reasonModal = null;
      } else {
        this.reasonError = 'Couldn’t save your reasons: Workbench can’t save right now.';
      }
    },

    /**
     * What a press did, said where it happened (the notifications rules, 2026-11-27: a result shows at the
     * thing that did it, never in a toast): the line over the list, which is a polite live region. A start's
     * row says "Started in … · working" itself, and its primary becomes "Open it".
     */
    notice(text) {
      if (text) {
        this.said = text;
      }
    },

    clear(item) {
      this.cleared = { ...this.cleared, [item.key]: { stamp: this.stampOf(item) } };
    },

    // ── The workspace over My Work (WorkspaceModal) ──

    scroller() {
      let el = this.$el?.parentElement;

      while (el && el !== document.body) {
        const style = window.getComputedStyle(el);

        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
          return el;
        }
        el = el.parentElement;
      }

      return document.scrollingElement;
    },

    /** Where My Work was scrolled, for putting it back when the modal closes. */
    keepScroll() {
      const scroller = this.scroller();

      this.scrollWas = { el: scroller, top: scroller?.scrollTop || 0 };
    },

    /**
     * A workspace in the modal, at `link`. Until the workspace page can be drawn embedded (home/open-workspace.ts),
     * its page with the same link, which lands on the same item.
     */
    async openWorkspace(item, name, link, back = '') {
      if (!name) {
        return;
      }
      // On that workspace's own page it opens there, never over itself in the modal (review round 1, 16).
      const here = this.$route?.name === WORKSPACE_ROUTE && this.$route?.params?.workspace === name;

      if (here || !await workspaceEmbeds()) {
        this.$router.push(workspaceRoute(name, link?.open ? link : undefined));

        return;
      }
      this.keepScroll();
      this.modal = {
        item, name, link: link || null, pr: null, title: this.cardTitle(item), url: item.url || '', back,
      };
    },

    /**
     * The workspace badge under a card's button does what Open it does (the person, 2026-12-04): the card's workspace
     * in the modal, where the face lands (its findings, its conversation), with the read mark an agent's report gets
     * when opened, and once the card was started here, the conversation that start began; focus back on the badge
     * when it closes, since the badge is what was pressed. Open workspace in the caret opens it the same way, focus
     * back on the badge too: it names the workspace, where the face may be a start one Enter away (review round 1).
     */
    openCardWorkspace(item) {
      const primary = this.primaryOf(item);

      if (primary.id === 'open-started') {
        return this.openStarted(item, 'next-up-workspace-open');
      }
      if (primary.views) {
        this.viewed(item);
      }

      return this.openWorkspace(item, this.workspaceNameOf(item), primary.link, 'next-up-workspace-open');
    },

    /** A pull request with no workspace: the workspace page's own PR view, in the same modal (§2.1 rule 3). */
    openPr(item, pr, link) {
      if (!pr?.number) {
        return;
      }
      this.keepScroll();
      this.modal = {
        item, name: '', link: link || null, pr, title: this.cardTitle(item), url: item.url || '',
      };
    },

    /**
     * An agent's report opened from its card is viewed (the person, 2026-11-27: cleared "after I view the
     * conversation"): the conversation's read mark is written, as a click on it in the workspace writes it, so its tab
     * clears too, and the card leaves until the agent's next turn. Only on a person's visit (conversation-reads.ts).
     */
    viewed(item) {
      const id = String(item.conversation || '');

      markConversationRead(id, String(item.data?.convChangedAt || item.changedAt || '')).then((written) => {
        if (written) {
          taskDone({ task: 'read', conversation: id });
        }
      });
    },

    /** A drawer agent: the agent drawer, at its conversation (§2.1 rule 4). */
    async openDrawer(item) {
      const { openAgentPanel } = await import('../../../overlay');

      await openAgentPanel(String(item.conversation || ''));
    },

    /**
     * The modal closed: My Work where it was, and focus on the same card's face, or on what opened it there (its
     * workspace badge); the next card's face if it left.
     */
    closed() {
      const item = this.modal?.item;
      const back = this.modal?.back || '';

      this.modal = null;
      this.restore(item, !!item && !this.visible.some((one) => one.key === item.key), back);
    },

    /** Back where the person was: the same scroll, and focus on the next row's primary (or this row's, or its `back`). */
    restore(item, next, back = '') {
      // No card here to go back to: the modal gives focus back to what opened it, the Assistant's button.
      if (this.headless) {
        return;
      }
      const was = this.scrollWas;

      this.$nextTick(() => {
        if (was?.el) {
          was.el.scrollTop = was.top;
        }
        this.focusAfter(item, next, back);
      });
    },

    focusAfter(item, next, back = '') {
      if (!item) {
        return;
      }
      // The next card on show after this one that is still a card (not an outcome row), else the one before.
      const keys = this.visible.map((i) => i.key);
      const at = keys.indexOf(item.key);
      const open = (key) => key && key !== item.key && !this.resolved[key];
      const key = next ? (keys.slice(at + 1).find(open) || [...keys.slice(0, Math.max(0, at))].reverse().find(open) || '') : item.key;

      this.$nextTick(() => {
        const row = this.$el?.querySelector?.(`[data-next-up-key="${ CSS.escape(key || '') }"]`);
        const button = (!next && back && row?.querySelector(`[data-testid="${ back }"]`)) || row?.querySelector('[data-testid="next-up-primary"]');

        button?.focus({ preventScroll: true });
      });
    },

    // ── Holding still while focus is in the list ──

    focusIn() {
      if (!this.frozen) {
        this.frozen = this.live;
        this.frozenFlat = this.ordered;
        this.frozenRanks = Object.fromEntries(this.ordered.map((item) => [item.key, this.rankOf(item)]));
        clearTimeout(this.holdTimer);
        this.holdTimer = setTimeout(() => this.thaw(), HOLD_MS);
      }
    },

    focusOut(event) {
      if (!this.$refs.list?.$el?.contains?.(event.relatedTarget)) {
        this.thaw();
      }
    },

    thaw() {
      clearTimeout(this.holdTimer);
      this.frozen = null;
      this.frozenFlat = null;
      this.frozenRanks = null;
    },
  },
};
</script>

<template>
  <!-- Drawing nothing (WorkbenchCards.vue), it still opens a workspace over the page an Assistant card was pressed on. -->
  <WorkspaceModal
    v-if="headless && modal"
    :name="modal.name"
    :link="modal.link"
    :pr="modal.pr"
    :title="modal.title"
    :url="modal.url"
    @close="closed"
  />
  <!-- The same frame as every My Work widget (the person, 2026-11-27: Next up must not stick out): no band. -->
  <Stack
    v-else-if="!headless"
    gap="3"
    data-testid="next-up"
  >
    <!--
      The Workbench the box's full width, as every My Work section is (the person, 2026-12-01: a capped column left
      an empty band and "GitHub as of …" alone in the corner); a wide card uses the width for a column of its own state
      (UiItemCard `stacked`). "GitHub as of …" is in the widget's header (HomeFrame). Off duty, nothing here says so (§9).
    -->
    <Box data-testid="workbench-column">
      <Stack gap="3">
        <UiText
          role="status"
          aria-live="polite"
          sr-only
        >
          {{ said }}
        </UiText>

        <!--
          The filters (NextUpFilterBar): the type of work as tabs, and under them the view and its filter, the repository
          and the milestone pickers writing into that filter.
        -->
        <NextUpFilterBar
          v-if="filterShown"
          ref="bar"
          :filter="filter"
          :search="viewSearch"
          :counts="filterCounts"
          :items="listedAll.items"
          :hidden="hiddenRepos"
          :context="filterContext"
          :repo-context="repoPickerContext"
          :milestone-context="milestonePickerContext"
          @update:filter="chooseFilter"
          @update:hidden="chooseHidden"
          @update:search="chooseSearch"
        >
          <!-- The views (workbench-views.mjs): the saved ones, and bringing in a GitHub project view. -->
          <template #views>
            <WorkbenchViews
              ref="views"
              :search="viewSearch"
              :view-id="viewInUse"
              :views="savedViews"
              :importing="importing"
              :import-error="importError"
              @choose="chooseView"
              @save="saveView"
              @remove="removeView"
              @import="importView"
            />
          </template>
          <!-- The filter, GitHub's project syntax over every tab and count: every choice is a term of it. -->
          <template #field>
            <WorkbenchFilterField
              :search="viewSearch"
              @search="chooseSearch"
              @clear="clearAll"
            />
          </template>
        </NextUpFilterBar>
        <!--
          Loading: the filter bar's lines where the bar will be, so the list under them does not move when it lands. Not
          without GitHub: no bar is coming then.
        -->
        <NextUpSkeleton
          v-else-if="loading && !syncing && !githubLine"
          part="filters"
        />
        <!--
          While a filter is in use: how much of the work it keeps, the view it is and whether it was changed (Save,
          Revert), or Save as a view for a filter of the person's own; and what in it is not read.
        -->
        <Row
          v-if="filterShown && (viewLine || viewParsed.problems.length || hiddenRepoCount || backTo)"
          gap="2"
          wrap
          data-testid="workbench-views-line"
        >
          <template v-if="viewLine">
            <UiText
              size="xs"
              tone="muted"
              role="status"
            >
              {{ viewLine.edited ? `${ viewLine.name } ${ viewLine.changes } · ` : '' }}{{ viewLine.count }}
            </UiText>
            <template v-if="viewLine.edited">
              <UiButton
                variant="secondary"
                size="xs"
                data-testid="workbench-views-line-save"
                @click="saveEdited"
              >
                Update {{ viewLine.name }}
              </UiButton>
              <UiButton
                variant="link"
                flush
                size="xs"
                data-testid="workbench-views-line-save-as"
                @click="saveAsView"
              >
                Save as new…
              </UiButton>
              <UiButton
                variant="link"
                flush
                size="xs"
                data-testid="workbench-views-line-revert"
                @click="chooseView(viewInUse)"
              >
                Revert
              </UiButton>
            </template>
            <UiButton
              v-else-if="!viewLine.name"
              variant="link"
              flush
              size="xs"
              data-testid="workbench-views-line-save-as"
              @click="saveAsView"
            >
              Save as a view…
            </UiButton>
          </template>
          <UiButton
            v-else-if="backTo"
            variant="link"
            flush
            size="xs"
            data-testid="workbench-views-line-back"
            @click="chooseView(lastView)"
          >
            Back to {{ backTo }}
          </UiButton>
          <!-- What is left out of the Workbench altogether, so no filter is hidden (the review's third round). -->
          <UiButton
            v-if="hiddenRepoCount"
            variant="link"
            flush
            size="xs"
            data-testid="workbench-views-line-hidden"
            @click="manageRepos"
          >
            {{ hiddenRepoCount }} {{ narrow ? (hiddenRepoCount === 1 ? 'repo' : 'repos') : (hiddenRepoCount === 1 ? 'repository' : 'repositories') }} hidden
          </UiButton>
          <!-- What is snoozed is left out of the list too: on a phone, which has no jump bar, the way to it (the design review). -->
          <template v-if="allSnoozed.length && narrow">
            <UiText
              v-if="hiddenRepoCount"
              size="xs"
              tone="muted"
              aria-hidden="true"
            >
              ·
            </UiText>
            <UiButton
              variant="link"
              flush
              size="xs"
              data-testid="workbench-views-line-snoozed"
              @click="jumpTo('snoozed')"
            >
              {{ allSnoozed.length }} snoozed
            </UiButton>
          </template>
          <UiText
            v-for="problem in viewParsed.problems"
            :key="problem"
            size="xs"
            tone="attention"
          >
            {{ problem }}
          </UiText>
        </Row>

        <UiNoticeRow
          v-if="githubLine"
          as="div"
          tone="muted"
          quiet-message
          :message="githubLine"
          :action="githubLine.startsWith('GitHub is disconnected') ? 'Replace token' : ''"
          data-testid="next-up-github-line"
          @action="replaceGithub"
        />
        <!-- Empty (onboarding P4, R10): what Next up is and what a card's press does, then that nothing waits. -->
        <UiNoticeRow
          v-else-if="nothingWaits"
          as="div"
          tone="muted"
          quiet-message
          :wrap="allSnoozed.length > 0"
          :message="emptySentence"
          :action="emptyAction"
          data-testid="next-up-nothing"
          @action="chooseView(viewLine?.edited ? viewInUse : '')"
        />

        <!-- Under the empty sentence too while this tab and filter have snoozed cards: Snoozed stays where they went. -->
        <Stack
          v-if="!githubLine && (!nothingWaits || allSnoozed.length)"
          :id="filterShown ? `next-up-${ filter }` : undefined"
          ref="list"
          gap="4"
          :role="filterShown ? 'tabpanel' : undefined"
          :aria-labelledby="filterShown ? `next-up-tab-${ filter }` : undefined"
          :aria-busy="loading ? 'true' : undefined"
          @focusin="focusIn"
          @focusout="focusOut"
        >
          <!-- One polite, hidden line for the whole list: how many arrived while focus held it still (AC29). -->
          <UiText
            role="status"
            aria-live="polite"
            sr-only
          >
            {{ newCount ? `${ newCount } new` : '' }}
          </UiText>

          <!--
            Loading: the layout's `rows` decision cards in the card's own shape (NextUpSkeleton), under the filter bar's
            lines drawn above, the same picture the frame drew before this widget's code had loaded, so nothing moves
            when the list lands.
          -->
          <!-- The first read after Connect GitHub, with its seconds so far (2026-12-01b, N7). -->
          <QueueSyncLine v-if="syncing" />
          <NextUpSkeleton
            v-if="loading || (syncing && !flat.length)"
            part="list"
            :rows="config.rows"
          />

            <!-- GitHub could not be read: said over what was there (the designer's §10), agents still listed. -->
            <UiItemCard
              v-if="queueMissing"
              as="div"
              tone="error"
              data-testid="next-up-queue-missing"
            >
              <template #title>
                Couldn't read GitHub.
              </template>
              <template #excerpt>
                {{ queueMissing }} Agents and workspaces are still listed.
              </template>
              <template #footer>
                <UiSplitButton
                  block
                  variant="secondary"
                  :options="[{ id: 'retry', label: 'Try again' }]"
                  value="retry"
                  label="Try reading GitHub again"
                  :busy="busy === 'retry'"
                  @pick="retry"
                >
                  Try again
                </UiSplitButton>
              </template>
            </UiItemCard>

          <!--
            One ordered list, no groups (the person, 2026-11-27): what needs you next, whatever its source, in
            the rank's order (NEXT_UP_ORDER), the first two rows and every waiting agent, then "Show N more".
          -->
          <!-- One card per row, full width (the person, 2026-11-27): each card is where the item is resolved. -->
          <!--
            In sections (the designer's pass, 2026-12-01): each rank its heading, count and few words - Ready to delete, Agents asking
            you, Your turn, Waiting on others, In progress, Ready to wrap up - its first cards, and its own Show more.
          -->
          <!--
            The sections at a glance and a way to each (the design review, 2026-12-01): a chip a section, its dot, title
            and count, that scrolls to it - so a long Your turn does not hide what waits behind it. Kept at the top while
            the list scrolls, the section in view marked ("you are here"). Not on a phone (the design review's third
            round): there the list is scrolled anyway and its headings say where it is, and the first card is what the
            screen is for.
          -->
          <StickyBar
            v-if="!loading && jumpTargets > 1 && !narrow"
            controls
            tone="raised"
            data-testid="workbench-jump-bar"
            @stuck="pinned = $event"
          >
            <Box
              as="nav"
              fill
              min-width="0"
              aria-label="Workbench sections"
              data-testid="workbench-jump"
            >
              <Row
                gap="2"
                wrap
              >
                <!-- Named for what they do, so they are not read as more filters under the filter's line (the review, round 2). -->
                <UiText
                  size="xs"
                  tone="muted"
                  aria-hidden="true"
                >
                  Jump to
                </UiText>
                <UiChip
                  v-for="section in sections"
                  :key="section.id"
                  size="sm"
                  :selected="pinned && section.id === inView"
                  :aria-current="pinned && section.id === inView ? 'location' : null"
                  :data-testid="`workbench-jump-${ section.id }`"
                  @click="jumpTo(section.id)"
                >
                  <UiDot
                    size="sm"
                    :color="SECTION_COLORS[section.id]"
                  />
                  {{ section.title }}
                  <UiText
                    as="span"
                    size="xs"
                    tone="muted"
                  >
                    {{ section.items.length }}
                  </UiText>
                </UiChip>
                <!-- Snoozed, last: where a snoozed card went (snooze-reasons.mjs). -->
                <UiChip
                  v-if="allSnoozed.length"
                  size="sm"
                  :selected="pinned && inView === 'snoozed'"
                  data-testid="workbench-jump-snoozed"
                  @click="jumpTo('snoozed')"
                >
                  <UiDot
                    size="sm"
                    color="var(--status-idle)"
                  />
                  Snoozed
                  <UiText
                    as="span"
                    size="xs"
                    tone="muted"
                  >
                    {{ allSnoozed.length }}
                  </UiText>
                </UiChip>
              </Row>
            </Box>
          </StickyBar>
          <!-- Room above the first heading, off the tab bar, and between sections, so each reads as its own block. -->
          <Box
            v-if="!loading && sections.length"
            pad="4"
            pad-inline="0"
            :flush-top="jumpTargets > 1 && !narrow"
          >
          <Stack gap="6">
            <Stack
              v-for="section in sections"
              :key="section.id"
              gap="3"
              tabindex="-1"
              :aria-label="section.title"
              :data-testid="`workbench-section-${ section.id }`"
            >
              <Row
                gap="2"
                align="center"
                wrap
              >
                <!-- The section's dot in its cards' edge color: the heading teaches what the edges mean. -->
                <UiDot :color="SECTION_COLORS[section.id]" />
                <UiHeading :level="3">
                  {{ section.title }}
                </UiHeading>
                <UiBadge size="sm">
                  {{ section.items.length }}
                </UiBadge>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ section.hint }}
                </UiText>
                <template v-if="section.id === 'in-line' && canMakeRoom && !narrow">
                  <Spacer />
                  <UiButton
                    variant="secondary"
                    size="small"
                    data-testid="workbench-make-room"
                    @click="openRoom"
                  >
                    Make room
                  </UiButton>
                </template>
              </Row>
              <!-- What waits for room on this Rancher (room.ts): thin rows, no cards. Nothing here is the person's to move. -->
              <template v-if="section.id === 'in-line'">
                <RoomLine
                  :lines="section.items"
                  :about="lineTitles"
                />
                <UiButton
                  v-if="canMakeRoom && narrow"
                  variant="secondary"
                  block
                  data-testid="workbench-make-room"
                  @click="openRoom"
                >
                  Make room
                </UiButton>
              </template>
              <UiList
                v-else
                grid
                :max-cols="1"
                :label="section.title"
              >
                <!--
                  At rest only what performing the action needs (the person, 2026-11-27): the title, the action,
                  and an agent's question or last words. The facts are the title's description and the caret's Why.
                -->
                <UiItemCard
                  v-for="item in section.shown"
                  :key="item.key"
                  layout="decision"
                  stacked
                  :tone="cardOf(item).tone.tone"
                  edge
                  :edge-title="cardOf(item).tone.reason"
                  :outcome="!!resolved[item.key]"
                  :gone="!!resolved[item.key]?.gone"
                  :data-next-up-key="item.key"
                  :data-next-up-hero="item === hero ? 'true' : null"
                >
                  <!--
                    The card's identity (the person, 2026-12-01): its repository, a dot in its owner's color and the
                    repository's name, then its issue over its pull request, each a link to GitHub, then its milestone, then
                    when the work last changed in words ("Updated 42 days ago"). Its only tooltip is that line's, each reference's date on a line
                    of its own (the person, 2026-12-01). The one set of links on a card, a row above its title (`stacked`, the design
                    review, 2026-12-01: the title the text's whole width); the title itself stays plain text.
                  -->
                  <template #lead>
                    <!-- On the row's baseline, as every part of it is (centered, the name sat a pixel low). -->
                    <Row
                      v-if="cardOf(item).repo"
                      gap="1"
                      align="baseline"
                      data-testid="next-up-repo"
                    >
                      <UiDot
                        size="sm"
                        :color="cardOf(item).repo.color"
                      />
                      <UiText
                        size="xs"
                        tone="secondary"
                        truncate
                      >
                        {{ cardOf(item).repo.name }}
                      </UiText>
                    </Row>
                    <UiLink
                      v-for="r in cardOf(item).refs"
                      :key="r.kind"
                      :href="r.url"
                      external
                      tone="default"
                      :aria-label="`${ r.kind === 'pr' ? 'Pull request' : 'Issue' } ${ r.ref } on GitHub`"
                      :data-testid="`next-up-ref-${ r.kind }`"
                    >
                      {{ r.kind === 'pr' ? 'PR' : 'Issue' }} #{{ r.number }}
                    </UiLink>
                    <!--
                      The milestone, on every GitHub or Jira card in this one place (the person, 2026-12-01: "an important
                      piece of data"): its name, a link to it on GitHub, and when it is due in words, amber within two weeks
                      and red once past; "No milestone" when it has none, so a gap shows too.
                    -->
                    <Row
                      v-if="cardOf(item).milestone"
                      gap="1"
                      row-gap="0"
                      align="baseline"
                      wrap
                      data-testid="next-up-milestone"
                    >
                      <!-- A tag, the font's nearest to a release (icon-version-alt read as "ı□" at this size). -->
                      <UiIcon
                        name="icon-tag-alt"
                        size="xs"
                        tone="muted"
                      />
                      <UiLink
                        v-if="cardOf(item).milestone.url"
                        :href="cardOf(item).milestone.url"
                        external
                        tone="default"
                        :aria-label="`Milestone ${ cardOf(item).milestone.title } on GitHub`"
                      >
                        {{ cardOf(item).milestone.title }}
                      </UiLink>
                      <UiText
                        v-else
                        size="xs"
                        :tone="cardOf(item).milestone.title ? 'secondary' : 'muted'"
                      >
                        {{ cardOf(item).milestone.title || cardOf(item).milestone.none }}
                      </UiText>
                      <UiText
                        v-if="cardOf(item).milestone.title && cardOf(item).milestone.when"
                        size="xs"
                        :tone="cardOf(item).milestone.when.tone"
                      >
                        · {{ cardOf(item).milestone.when.text }}
                      </UiText>
                    </Row>
                    <!-- The column's one tooltip: each reference's date, one line each. -->
                    <UiText
                      v-if="cardOf(item).updated"
                      v-clean-tooltip="cardOf(item).updated.title.split('\n').join('<br>')"
                      size="xs"
                      tone="muted"
                      data-testid="next-up-updated"
                    >
                      {{ cardOf(item).updated.text }}
                    </UiText>
                    <!-- Back from Snoozed: said where the eye lands first, the why under the title (the design review). -->
                    <UiBadge
                      v-if="wokeMap[item.key]"
                      size="sm"
                      tone="attention"
                      data-testid="next-up-woke-badge"
                    >
                      Back from Snoozed
                    </UiBadge>
                  </template>
                  <!-- The title is not a control: the split button's face is the one way in (nextup-workspace-modal.md §2). -->
                  <template #title>
                    <UiText
                      as="span"
                      weight="semibold"
                      :data-testid="item === hero ? 'next-up-hero-title' : 'next-up-title'"
                    >
                      <TitleWords :text="cardTitle(item)" />
                    </UiText>
                    <UiText
                      :id="`next-up-facts-${ idOf(item) }`"
                      sr-only
                    >
                      {{ hiddenFacts(item, groupFor(item)) }}
                    </UiText>
                    <UiText sr-only>
                      {{ cardOf(item).tone.reason }}
                    </UiText>
                  </template>
                  <!--
                    The pull request's review, under the title: badges said from where the person stands (next-up-refs.mjs
                    prDecision: "Your review needed", "Re-review requested", "You reviewed", or on their own "Waiting for
                    review", with GitHub's verdict when it is one), then each reviewer by name after their state's icon, as the pull request
                    view's reviewers list draws them (next-up-refs.mjs prReviewers: changes first, then approvals, then
                    whoever is waited on), flowing on the badge's line.
                  -->
                  <template
                    v-if="cardOf(item).review || cardOf(item).code || cardOf(item).board.length || cardOf(item).labels.length"
                    #meta
                  >
                    <Stack gap="1">
                      <!--
                        Its place in the plan (the person, 2026-12-01): the board column, in the board's own color with a
                        dot, named by its board on hover; then an issue's labels as GitHub colors them, a scoped one
                        (kind/bug) as its two halves, in the order a person reads them (next-up-labels.mjs).
                      -->
                      <!-- The board's state on a line of its own, the labels' tags on the next (the person, 2026-12-01). -->
                      <Stack
                        v-if="cardOf(item).board.length || cardOf(item).labels.length"
                        gap="1"
                        data-testid="next-up-plan"
                      >
                        <Row
                          v-if="cardOf(item).board.length"
                          gap="1"
                          align="center"
                          data-testid="next-up-status"
                        >
                          <UiBadge
                            v-for="b in cardOf(item).board"
                            :key="`${ b.project }:${ b.name }`"
                            :title="b.title"
                            :dot-color="b.color"
                            dot
                            size="xs"
                            data-testid="next-up-board"
                          >
                            {{ b.name }}
                          </UiBadge>
                        </Row>
                        <Row
                          v-if="cardOf(item).labels.length"
                          gap="1"
                          row-gap="1"
                          align="center"
                          wrap
                          data-testid="next-up-labels"
                        >
                          <UiBadge
                            v-for="l in cardOf(item).labels"
                            :key="l.name"
                            :title="l.title"
                            :color="l.color"
                            :scope="l.scope"
                            size="xs"
                            data-testid="next-up-label"
                          >
                            {{ l.value }}
                          </UiBadge>
                        </Row>
                      </Stack>
                      <!--
                        A docs card's code first, on a line of its own above the docs' review (the person, 2026-12-01):
                        each code pull request linked, then where it stands - Merged, or as its own card says it.
                      -->
                      <Row
                        v-if="cardOf(item).code"
                        gap="3"
                        row-gap="1"
                        align="center"
                        wrap
                        data-testid="next-up-code"
                      >
                        <UiText
                          size="xs"
                          tone="muted"
                        >
                          Code PR
                        </UiText>
                        <Row
                          v-for="c in cardOf(item).code"
                          :key="c.url || 'board'"
                          gap="2"
                          align="center"
                        >
                          <UiLink
                            v-if="c.url"
                            :href="c.url"
                            external
                            :aria-label="`Code pull request ${ c.repo }#${ c.number }`"
                          >
                            <UiText size="xs">
                              {{ c.text }}
                            </UiText>
                          </UiLink>
                          <UiBadge
                            v-for="b in c.badges"
                            :key="b.label"
                            v-clean-tooltip="b.title"
                            :tone="b.tone"
                            size="xs"
                            data-testid="next-up-code-state"
                          >
                            {{ b.label }}
                          </UiBadge>
                        </Row>
                        <UiText
                          v-if="!cardOf(item).code.length"
                          size="xs"
                          tone="muted"
                        >
                          Not started
                        </UiText>
                      </Row>
                      <Row
                        v-if="cardOf(item).review"
                        gap="3"
                        row-gap="1"
                        align="center"
                        wrap
                      >
                        <UiText
                          v-if="cardOf(item).code"
                          size="xs"
                          tone="muted"
                        >
                          Docs PR
                        </UiText>
                        <UiBadge
                          v-for="b in cardOf(item).review.badges"
                          :key="b.label"
                          v-clean-tooltip="b.title"
                          :tone="b.tone"
                          size="xs"
                          data-testid="next-up-decision"
                        >
                          {{ b.label }}
                        </UiBadge>
                        <Row
                          v-for="p in cardOf(item).review.people.slice(0, REVIEWERS_SHOWN)"
                          :key="p.login"
                          v-clean-tooltip="p.title"
                          gap="1"
                          data-testid="next-up-reviewer"
                        >
                          <UiIcon
                            :name="REVIEWER_STATES[p.state].icon"
                            size="xs"
                            :tone="REVIEWER_STATES[p.state].tone"
                            :label="REVIEWER_STATES[p.state].label"
                          />
                          <UiText
                            size="xs"
                            tone="secondary"
                          >
                            {{ p.name }}
                          </UiText>
                        </Row>
                        <UiText
                          v-if="cardOf(item).review.people.length > REVIEWERS_SHOWN"
                          v-clean-tooltip="cardOf(item).review.people.slice(REVIEWERS_SHOWN).map((p) => p.title).join(', ')"
                          size="xs"
                          tone="muted"
                        >
                          +{{ cardOf(item).review.people.length - REVIEWERS_SHOWN }} more
                        </UiText>
                        <UiText
                          v-if="!cardOf(item).review.people.length && !cardOf(item).review.badges.length"
                          size="xs"
                          tone="muted"
                        >
                          No reviewers yet
                        </UiText>
                      </Row>
                    </Stack>
                  </template>
                  <!--
                    The prep line, by type (next-up.mjs prepLineOf): a review's author, a merge's approval, an agent's
                    words. Its figure is the agent mark on an agent's card (nextup-cards-v3.md §3), the author's avatar on
                    a PR's, in one column with a hanging indent; an @login in it is drawn as the person it names.
                  -->
                  <template
                    v-if="prepOf(item) && (figureOf(item) || cardOf(item).tone.tone === 'error' || prepOf(item).avatar)"
                    #figure
                  >
                    <UiIcon
                      v-if="figureOf(item)"
                      :name="figureOf(item).icon"
                      size="xl"
                      :tone="figureOf(item).tone"
                      :label="figureOf(item).label"
                      data-testid="next-up-agent-mark"
                    />
                    <!-- A red card's line is why it is red (the design review, 2026-12-01): marked so, not only by its edge. -->
                    <UiIcon
                      v-else-if="cardOf(item).tone.tone === 'error'"
                      name="icon-error"
                      tone="error"
                      data-testid="next-up-error-mark"
                    />
                    <UiImage
                      v-else
                      :src="prepOf(item).avatar"
                      alt=""
                      width="20px"
                      height="20px"
                      radius="pill"
                    />
                  </template>
                  <template
                    v-if="prepOf(item)"
                    #excerpt
                  >
                    <template
                      v-for="(part, n) in prepParts(item)"
                      :key="n"
                    >
                      <!-- Each part's words inline, so no space is added around a login: "@a, @b", not "@a , @b". -->
                      <UiText
                        v-if="part.login"
                        as="strong"
                        weight="semibold"
                      >{{ part.text }}</UiText>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </template>
                  <!-- What a press here said back: a refusal, or that what was read has not caught up yet. -->
                  <template
                    v-if="errors[item.key] || cleared[item.key] || wokeMap[item.key]"
                    #detail
                  >
                    <!--
                      Back from a snooze for a reason: why first, on a line of its own, then the reason as its label, when, and
                      Snooze again or Dismiss (the note goes, the card stays), until one is pressed (the design review: two lines,
                      the label never inside a sentence).
                    -->
                    <Stack
                      v-if="wokeMap[item.key]"
                      gap="1"
                      data-testid="next-up-woke"
                    >
                      <UiText
                        size="sm"
                        tone="secondary"
                      >
                        Back:
                        <template
                          v-for="part in wokeMap[item.key].parts"
                          :key="part.text"
                        >
                          <UiLink
                            v-if="part.url"
                            :href="part.url"
                            external
                          >{{ part.text }}</UiLink><template v-else>{{ part.text }}</template>{{ part.after }}
                        </template>.
                      </UiText>
                      <!-- What the comment said, so Snooze again or Dismiss is decided here (the design review's fifth round). -->
                      <Box
                        v-if="wokeMap[item.key].excerpt"
                        max-width="72ch"
                      >
                        <UiQuote
                          :lines="2"
                          data-testid="next-up-woke-excerpt"
                        >
                          <UiText
                            size="sm"
                            tone="secondary"
                          >
                            {{ wokeMap[item.key].excerpt }}
                          </UiText>
                        </UiQuote>
                      </Box>
                      <!-- Two groups that wrap only between them: the reason and when, then its two buttons side by side. -->
                      <Row
                        gap="3"
                        align="center"
                        wrap
                      >
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiBadge
                            size="sm"
                            :color="wokeMap[item.key].color"
                          >
                            {{ wokeMap[item.key].name }}
                          </UiBadge>
                          <UiText
                            size="xs"
                            tone="muted"
                            nowrap
                          >
                            snoozed {{ wokeMap[item.key].ago }}
                          </UiText>
                        </Row>
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiButton
                            variant="secondary"
                            size="xs"
                            data-testid="next-up-woke-again"
                            @click="snoozeFor(item, { id: wokeMap[item.key].reason })"
                          >
                            Snooze again
                          </UiButton>
                          <UiButton
                            variant="secondary"
                            size="xs"
                            :aria-label="`Dismiss the note that ${ cardTitle(item) } is back from Snoozed`"
                            data-testid="next-up-woke-clear"
                            @click="clearWoke(item)"
                          >
                            Dismiss
                          </UiButton>
                        </Row>
                      </Row>
                    </Stack>
                    <Row
                      v-if="errors[item.key]"
                      gap="2"
                      align="baseline"
                      wrap
                    >
                      <UiText
                        v-if="errors[item.key]"
                        size="sm"
                        tone="error"
                        role="alert"
                      >
                        {{ errors[item.key] }}
                      </UiText>
                      <UiButton
                        v-if="retries[item.key]"
                        variant="link"
                        size="small"
                        flush
                        data-testid="next-up-retry"
                        @click="retrySnooze(item)"
                      >
                        Try again
                      </UiButton>
                    </Row>
                    <UiText
                      v-if="cleared[item.key]"
                      size="sm"
                      tone="muted"
                    >
                      Still waiting: what was read has not caught up yet.
                    </UiText>
                  </template>
                  <!--
                    The card's one action control (nextup-cards-v3.md §1): a split button whose face is the primary and
                    whose caret holds everything else. Nothing resolves inside the card: the face opens the workspace over
                    My Work, at what needs the person (nextup-workspace-modal.md §2).
                  -->
                  <template #footer>
                    <UiDecisionStack>
                      <ActionButton
                        :button="buttonOf(item)"
                        :vars="varsOf(item)"
                        :lead="leadOf(item)"
                        :extra="menuOf(item)"
                        :sheet-extra="sheetItems(item)"
                        block
                        :variant="item === hero && HERO_FILLED && !firstStepsShown ? 'primary' : 'secondary'"
                        :menu-min="MENU_MIN"
                        :menu-max="MENU_MAX"
                        :sheet="narrow"
                        :sheet-title="cardTitle(item)"
                        :more-label="`More for ${ cardTitle(item) }`"
                        :label="faceName(item)"
                        :agent="faceStarts(item)"
                        :busy="isBusy(item)"
                        :face-disabled="!!primaryOf(item).disabled && !!buttonOf(item).face && buttonOf(item).face.own"
                        :right-icon="primaryOf(item).external && buttonOf(item).face && buttonOf(item).face.own ? 'icon-external-link' : ''"
                        testid="next-up-primary"
                        @run="runAction(item, $event)"
                        @extra="pick(item, $event)"
                      >
                        <template #default="{ face }">
                          <!-- A count not read yet is a placeholder, never a label without it ("Review findings"). -->
                          <UiSkeleton
                            v-if="face && !face.label"
                            width="120px"
                            data-testid="next-up-face-counting"
                          />
                          <template v-else>
                            {{ merging === item.key ? 'Merging…' : face ? face.label : 'Edit actions…' }}
                          </template>
                        </template>
                      </ActionButton>
                      <!--
                        Its workspace, right under the button that opens it (the person, 2026-12-01): the sidebar's folder and
                        the workspace's name, with what its agent is doing while it is busy; or "No workspace yet".
                      -->
                      <template #link>
                        <Row
                          gap="1"
                          align="center"
                          data-testid="next-up-workspace"
                        >
                          <!--
                            One there: an accent badge with its name, so a card with one stands out, which opens it in the
                            modal Open it uses (the person, 2026-12-04); none: quiet words.
                          -->
                          <!-- Open workspace making one: said here, where it will be, and not on the face (review round 1). -->
                          <template v-if="makingOf(item)">
                            <UiIcon
                              name="icon-folder"
                              size="xs"
                              tone="working"
                            />
                            <UiText
                              size="xs"
                              tone="working"
                              role="status"
                              aria-busy="true"
                              data-testid="next-up-workspace-making"
                            >
                              Making {{ makingOf(item) }}…
                            </UiText>
                          </template>
                          <UiBadge
                            v-else-if="workspaceCaptionOf(item).name"
                            as="button"
                            tone="accent"
                            size="xs"
                            :aria-label="`Open the workspace ${ workspaceCaptionOf(item).name }`"
                            :title="`Open ${ workspaceCaptionOf(item).name }`"
                            data-testid="next-up-workspace-open"
                            @click="openCardWorkspace(item)"
                          >
                            <UiIcon
                              name="icon-folder"
                              size="xs"
                              tone="accent"
                            />
                            {{ workspaceCaptionOf(item).name }}
                          </UiBadge>
                          <template v-else>
                            <UiIcon
                              name="icon-folder"
                              size="xs"
                              tone="muted"
                            />
                            <UiText
                              size="xs"
                              tone="muted"
                            >
                              No workspace yet
                            </UiText>
                          </template>
                          <UiText
                            v-if="workspaceCaptionOf(item).agent"
                            size="xs"
                            :tone="['asking', 'waiting'].includes(workspaceCaptionOf(item).tone) ? workspaceCaptionOf(item).tone : 'working'"
                          >
                            · {{ workspaceCaptionOf(item).agent }}
                          </UiText>
                        </Row>
                      </template>
                    </UiDecisionStack>
                  </template>
                  <!--
                    Resolved (resolve-in-card.md §2): the card is a 40px outcome row that says what happened, a polite
                    live region, with Undo only where it is true and "Open it" for a started agent. It keeps the
                    card's place for six seconds, so nothing below moves under the pointer.
                  -->
                  <template
                    v-if="resolved[item.key]"
                    #outcome
                  >
                    <UiText
                      role="status"
                      aria-live="polite"
                      :truncate="!narrow"
                      data-testid="next-up-resolved"
                      :tone="outcomeOf(item).tone"
                    >
                      {{ outcomeOf(item).text }}
                    </UiText>
                    <Spacer />
                    <RoomAction
                      v-if="outcomeOf(item).line"
                      ref="lineActions"
                      :line="outcomeOf(item).line"
                      variant="tertiary"
                      @done="lineChanged(item, $event)"
                      @failed="lineRefused(item, $event)"
                    />
                    <UiButton
                      v-if="outcomeOf(item).open"
                      variant="link"
                      size="small"
                      data-testid="next-up-open-started"
                      @click="openStarted(item)"
                    >
                      Open it
                    </UiButton>
                    <UiButton
                      v-if="resolved[item.key].undo"
                      variant="link"
                      size="small"
                      data-testid="next-up-undo"
                      @click="undo(item)"
                    >
                      Undo
                    </UiButton>
                  </template>
                </UiItemCard>
              </UiList>
              <!-- Twenty more at a time (workbench-order.mjs WORKBENCH_STEP), and back to the first few once asked. -->
              <Row
                v-if="section.items.length > section.cap"
                gap="2"
              >
                <UiButton
                  v-if="section.shown.length < section.items.length"
                  variant="tertiary"
                  size="small"
                  right-icon="chevron-down"
                  :data-testid="`workbench-more-${ section.id }`"
                  @click="whole = { ...whole, [section.id]: (Number(whole[section.id]) || 0) + 1 }"
                >
                  {{ moreLabel(section) }}
                </UiButton>
                <UiButton
                  v-if="whole[section.id]"
                  variant="tertiary"
                  size="small"
                  right-icon="chevron-up"
                  :data-testid="`workbench-fewer-${ section.id }`"
                  @click="whole = { ...whole, [section.id]: 0 }"
                >
                  Show fewer
                </UiButton>
              </Row>
            </Stack>
          </Stack>
          </Box>

          <!--
            Unassigned work is an offer, not a state of the person's work (the design review, 2026-12-01): one quiet
            line after the sections rather than a card in In progress, so a section's count is the person's work.
          -->
          <Row
            v-if="pickUp"
            gap="2"
            align="center"
            wrap
            data-testid="workbench-pick-up"
          >
            <UiText
              size="sm"
              tone="muted"
            >
              Nothing else to start? <TitleWords :text="pickUp.title" />.
            </UiText>
            <UiLink
              :href="pickUp.url"
              external
            >
              Pick one
            </UiLink>
          </Row>

          <!-- Snoozed (snooze-reasons.mjs, 2026-12-02): its own section, the cards under their reasons, each with Unsnooze. -->
          <SnoozedSection
            v-if="!loading && snoozedSections.length"
            :groups="snoozedSections"
            :title-of="cardTitle"
            :editable="reasons.length > 0"
            :note="snoozedNote"
            @unsnooze="unsnoozeFromSnoozed"
            @edit="openEditReasons"
            @change="openReasons"
            @done="doneFromSnoozed"
          />
        </Stack>
      </Stack>
    </Box>


    <SnoozeReasonsModal
      v-if="reasonModal"
      :mode="reasonModal.mode"
      :title="reasonModal.item ? cardTitle(reasonModal.item) : ''"
      :reasons="reasons"
      :asleep="asleepByReason"
      :busy="reasonBusy"
      :error="reasonError"
      @snooze="snoozeFor(reasonModal.item, $event)"
      @save="saveReasonEdits"
      @close="reasonModal = null"
    />
    <DeleteWorkspace ref="remover" />
    <WorkspaceModal
      v-if="modal"
      :name="modal.name"
      :link="modal.link"
      :pr="modal.pr"
      :title="modal.title"
      :url="modal.url"
      @close="closed"
    />
  </Stack>
</template>
