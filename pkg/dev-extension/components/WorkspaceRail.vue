<script>
// The stage rail: where a workspace's work is, what there is to look at, and the one thing to
// press. The default view of a workspace (WorkspaceDetail); the tabs are a link away.
//
// Every agent action here is a conversation in the agents extension - started with a prompt, or
// a prompt queued into the newest one - so it shows in the Conversations tab and can be talked
// to afterwards. Nothing runs an agent any other way.
import Tab from '@shell/components/Tabbed/Tab';
// The conversation tabs carry the agent status and the open-larger/close controls in the tab
// header itself (see ConversationTabbed), which is why there is no ConversationHeader bar below.
import ConversationTabbed from './tabbed/ConversationTabbed.vue';
import ConversationTab from './tabbed/ConversationTab.vue';
import StudioTerminal from './StudioTerminal.vue';
import AgentStateBody from './agent/AgentStateBody.vue';
import {
  agentNow, agentPress, agentNoteDownstream, readAgent,
} from '../agent-now';
import { agentStartBody, agentStartDownstream } from '../agent-start.mjs';
import { openAgentPanel } from '../overlay';
import WorkspaceReview from './WorkspaceReview.vue';
import WorkspacePr from './WorkspacePr.vue';
import WorkspaceBrowser from './WorkspaceBrowser.vue';
import WorkspaceShare from './WorkspaceShare.vue';
import { computed, createApp } from 'vue';
// ── workspace design ── the library's own components from '../ui', never by file or from Rancher.
import { UiModal as DevModal, UiDialog as DevDialog, UiSplitButton as SplitButton, UiBanner } from '../ui';
import ConversationModal from './ConversationModal.vue';
import ConversationAskChips from './ConversationAskChips.vue';
import ConversationViewSwitch from './ConversationViewSwitch.vue';
import { CONVERSATION_HEAD, createConversationHead } from '../conversation-head';
import { conversationModalDiscussionHeading } from '../conversation-modal.mjs';
import ApprovalDetails from './ApprovalDetails.vue';
import VideoPlayer from './VideoPlayer.vue';
import { CLI_CHOICES, NEW_CONVERSATION_CHOICES, cliMark } from '../agent-clis.mjs';
import NewConversationModal from './NewConversationModal.vue';
import { focusConversation } from '../chat-focus';
import { adminHold } from '../admin-hold.mjs';
import { chatInLine } from '../chat-line';
import { conversationLine } from '../room';
import { ROOM_RUN } from '../room-words.mjs';
import { readPrefs, onPrefs, patchPrefs } from '../prefs';
import ask from './ask';
import Facts from './ui/Facts.vue';
import {
  FINDING_VERDICTS, postFindings, uploadBlocker, shipWithoutQuestion, shipWithoutComments,
} from '../review-findings';
import ArtifactViewer from './pr/ArtifactViewer.vue';
import WorkspaceArtifacts from './WorkspaceArtifacts.vue';
import StageSteps from './StageSteps.vue';
import TrustSheet from './trust/TrustSheet.vue';
import TitleWords from './TitleWords.vue';
import CodeView from './code/CodeView.vue';
import { fromRailRows } from './code/rows';
import {
  readStatusNow, knownStatus, provisionalStatus, agentLabel, displayTone, setManualStage, clearManualStage, workspaceTitle, markSeen, noteRepo, statusNote
} from '../workspace-status';
import { identityQuoted } from '../workspace-identity.mjs';
import { deleteQuestion } from '../workspace-inventory.mjs';
import {
  stepsFor, gatherEvidence, recomposeEvidence, forgetBranch, ago, commitFiles, combinedFiles, skillsFor, skillPrompt, skillTemplate, contextClause, promptVars, expandPrompt, ACTION_TEMPLATES, sectionTitle, PR_VIEW_SECTIONS
} from '../workspace-rail';
import { openConversation } from '../reviews';
// ── onboarding: the just-in-time setup gate (setup-status.ts) ──
import { requireSetup } from '../setup-status';
// ── end onboarding ──
import { stageAction, sayInWorkspace, sendTarget } from '../stage-actions';
import { docsWorkIssueOf, docsWorkPressPrompt } from '../docs-work.mjs';
import WorkspaceSetupStage from './WorkspaceSetupStage.vue';
import { postEffect, REVIEW_NOTE_BOX, REVIEW_NOTE_LINE } from '../review-post.mjs';
import { applicableAction, actionApplies, withDelete } from '../action-applies.mjs';
import { stageFacts } from '../stage-facts.mjs';
import { ownNext, goesTo } from '../own-next.mjs';
import { reviewNext, bumpNext, reviewGoesTo } from '../review-next.mjs';
import { bumpOf, readBumpReviews } from '../home/home-data';
import { pressBump } from '../bump-press';
import { mergeQuestion, mergeNotice } from '../merge-ways.mjs';
import { allowedMerges } from '../merge-ways';
import { setTask, taskPositions } from '../pr-body.mjs';
import { isProjectConversationId } from '../conversation-id.mjs';
// Which conversation an action's prompt goes to, and what counts as a discussion rather than one
// of the workspace's own. Pure and tested, because this has been wrong three times and each time
// it looked like the button doing nothing. See conversation-pick.mjs.
import { isDiscussion } from '../conversation-pick.mjs';
import { closingRefs } from '../linked-refs.mjs';
import { markPrReady } from '../mark-ready'; // Mark ready, shared with My Work (2026-11-27)
import {
  listConversations, startPaneDetached, workspaceAgentStates, renameConversation, forkConversation, createConversation, onConversations,
  restConversation, conversationsHeard, conversationCliOf, conversationClisIn, whileHeld, agentOriginal, agentReady,
} from '../conversations';
import { updateWords } from '../chat-state.mjs';
import { firstWaitsWords, keepsFirstMessage, setupNeedsWords } from '../setup-stage.mjs';
import { startHeldOf } from '../start-holds.mjs';
import {
  closedPreviewOf, closedOf, closeQuestion, stopQuestion, closedLine, unmarkMade,
} from '../conversation-close.mjs';
import {
  saveArtifact, devServerState, stopDevServer, workspaceHolds,
} from '../workspace-tools';
import { questionCheckingHolds } from '../workspace-holds.mjs';
import { MEMBERS_ROW } from '../workspace-start-view.mjs';
import {
  prepareWorkspaceNow, workspaceSetups, setupActive, watchSetup, retrySetup
} from '../workspace-service';
import { everyWhileShown } from '../read-pacing.mjs';
import { pageVisit } from '../visit-gate.mjs'; // ── workspace design ── the page writes only on a person's visit

import WorkspaceLinks from './WorkspaceLinks.vue'; // ── workspace design ── the review links, one look
import { watchPopouts } from '../md-popout.mjs';
import { identityOf } from '../workspace-identity.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import {
  linkOf, linkedConversation, sectionFallback, conversationFocus, discussionKey, LINK_WAIT_MS, SECTION_FALLBACK_SAID, CONVERSATION_SECTIONS,
} from '../workspace-link.mjs';
import { attend, announce, attended, clearAttention } from '../design/attention';
import DiscussionContext from './code/DiscussionContext.vue';
import { keptAnchor, lookAnchor } from '../discussion-anchor';
import {
  anchorOfTitle, anchorReach, anchorShown, discussionKeyOf,
} from '../discussion-anchor.mjs';
import { onReadMarks, markConversationRead } from '../conversation-reads';
import { taskDone } from '../task-done';
import {
  conversationUnread, conversationReadAt, isAnchored, DISCUSSION_LOOKBACK_MS,
} from '../conversation-unread.mjs';
import { readTabOrder, writeTabOrder, orderedBy } from '../tab-order.mjs';
import {
  startIssueFix, startPrReview, startJiraTriage, approveWithNothing, listComments, updateComment, amendPrComment, mergePr, rerunPrCi, ciVerdict,
  approvalsOf, reviewScope, holdPr, amendPrBody, DEFAULT_REPO
} from '../reviews';
import ActionButton from './actions/ActionButton.vue';
import {
  actionButton, actionPrompt, legacyPromptsOf, railContextId, railActionId, prActionId, LEGACY_PROMPT_KEYS,
} from '../action-registry.mjs';
import { actionsDoc } from '../actions-store';
import {
  describePr, githubLogin, setIssueStatus, prBodyNow
} from '../github';
import { TRIAGE_ACTIONS, jiraBase } from '../jira';
import { TRIAGE_MOVES, jiraStageOf, actionForStatus } from '../jira-steps.mjs';
import { watch } from '../events';
import { watchGithubItem, githubStore } from '../github-store';
import JiraTriage from './JiraTriage.vue';
import AsyncButton from '@shell/components/AsyncButton';
import { deleteWorkspace } from '../api';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACES_ROUTE, WORKSPACE_ROUTE, AGENTS_ROUTE,
} from '../config/constants';
// `this.narrow`: on a phone the conversations are a card of buttons and the chat is a sheet,
// which is not something a media query can express.
import { NarrowMixin } from '../design/narrow';
import {
  Box, Card, CliMark, Grid, Row, Spacer, Stack, StickyBar, UiBadge, UiButton, UiChip, UiCode, UiEmptyState, UiHeading, UiIcon, UiIconButton, UiInput, UiLink, UiResultLine, UiRichText, UiSkeleton, UiSpinner, UiText, Divider,
} from '../ui';

const STATUS_MS = 15000;
const EVIDENCE_MS = 60000;
/**
 * The runs that file a verdict on the pull request.
 *
 * They are one decision with four answers - send it back, approve with the findings attached,
 * approve, or just file the comments - and they were four buttons of equal weight in a row of
 * seven, which is a row nobody reads as "choose one of these". One split button: the stage's
 * own answer on the press, the other three behind the caret.
 *
 * A set of run names rather than a flag on each definition, because the definitions are inline
 * literals spread across two kinds of work and five stages apiece, and the thing that actually
 * makes one of these a verdict is the method it calls. Adding a verdict means adding its name
 * here, next to the reason why.
 */
/**
 * What the process says about where this bug is, one sentence each.
 *
 * On the stage rather than on each button, because the buttons say what they do and this says
 * why now: the deadlines are the part of the document that turns a queue into a work list, and
 * they run from when the bug was raised rather than from when it reached the state.
 */
/** Which method each step of the process is, so the row can key its prompt on the run name. */
const JIRA_STEP_RUN = {
  review: 'jiraReview', reproduce: 'jiraReproduce', unstick: 'jiraUnstick', fix: 'jiraFix',
};

const BUG_DETAIL = {
  'bug-new':         'Read it over: is it a UI bug, is it a duplicate, is it already fixed, and is there enough here for an engineer to reproduce. The process allows three business days from when it was raised.',
  'bug-triage':      'Reviewed, and somebody has to reproduce it - on the latest Rancher first, then on the version the reporter named. The process allows seven business days from when it was raised to reach To Prioritize.',
  'bug-waiting':     'Parked on the reporter: nothing moves until they answer. One that has been here too long, or that is bouncing between the customer and engineering, is a stuck bug - the document says to raise those with your triage lead.',
  'bug-prioritized': 'Reproduced and handed on. It has left this team\'s triage, and fixing it is ordinary development from here in this same workspace.',
  'bug-done':        'Nothing is waiting on you. The ticket and the conversations outlive the workspace.',
};

const GITHUB_VERDICTS = ['requestChanges', 'shipWithComments', 'openApprove', 'postComments'];
/** Grace window holding a previously-live conversation mounted across a transient state-api restart. */
const REATTACH_GRACE_MS = 8_000;

/** The stage button's own way into the pull request, by its action's id. */
const OPEN_PR = 'open-pr-view';

/** A step of the workspace's pull request, before its id: a press this page runs itself (runStep). */
const STEP = 'step:';
const OPEN_GITHUB = 'open-github';
/** The steps this page runs itself, by the method that does; the rest are in the pull request's window (runStep). */
const STEP_RUNS = {
  merge: 'merge', 'merge-commit': 'merge', 'mark-ready': 'markReady', 'rerun-ci': 'rerunCi', 'address-feedback': 'answerFeedback', 'start-review': 'startReview', 'new-commits': 'reviewAgain', 'post:requestChanges': 'requestChanges', 'post:shipWithComments': 'shipWithComments', 'post:postComments': 'postComments', 'ship-without': 'openApprove', 'bot-merge': 'runBump', 'bot-merge-commit': 'runBump', 'bot-review': 'runBump', 'bot-forget': 'runBump',
};
/** Where in that window each of the rest is (workspace-link.mjs). */
const STEP_AT = {
  'go-replies': 'first:draft', 'send-replies': 'send', 'send-rerequest': 'send', 'rerequest-only': 'reviewers', 'see-checks': 'tab:checks', 'read-feedback': 'first:needs-you', rerequest: 'reviewers', 'request-reviewers': 'reviewers', 'go-findings': 'first:finding', 'read-replies': 'first:needs-you', 'look-again': 'filter:since-review', 'post-all-comments': 'post', 'add-summary': 'add-summary',
};

/** What a verdict of the Actions row records on GitHub, as its second line (review-post.mjs, R27). */
function verdictEffect(run, findings = 0) {
  return run === 'openApprove' ? postEffect('ship', 0) : postEffect(run, Number(findings) || 0);
}

export default {
  name: 'WorkspaceRail',

  components: {
    Box, Card, CliMark, Grid, Row, Spacer, Stack, StickyBar, Divider, UiBadge, UiButton, UiChip, UiCode, UiEmptyState, UiHeading, UiIcon, UiIconButton, UiInput, UiLink, UiResultLine, UiRichText, UiSkeleton, UiSpinner, UiText, ApprovalDetails, NewConversationModal, UiBanner, ActionButton, ConversationTabbed, ConversationTab, SplitButton, Tab, StudioTerminal, AgentStateBody, ConversationModal, ConversationAskChips, ConversationViewSwitch, WorkspaceReview, WorkspacePr, WorkspaceBrowser, WorkspaceShare, DevModal, DevDialog, ArtifactViewer, WorkspaceArtifacts, WorkspaceLinks, CodeView, StageSteps, JiraTriage, AsyncButton, VideoPlayer, Facts, DiscussionContext, WorkspaceSetupStage, TitleWords, TrustSheet,
  },

  // Every question this rail asks goes through DevDialog (components/ask.ts). The browser's
  // own confirm() cannot be themed, blocks the event loop, and is suppressed outright in an
  // embedded or sandboxed iframe - where it returns false with nothing drawn, so Ask for
  // changes or Delete the workspace would quietly do nothing while the person watched.
  // `askQuestion`, not `ask`: this component already has an `ask` for asking a reviewer.
  mixins: [ask, NarrowMixin],

  props: {
    workspace: {
      type:     Object,
      required: true,
    },
    pr: {
      type:    Number,
      default: 0,
    },
    issue: {
      type:    Number,
      default: 0,
    },
    /**
     * Where to land, `{ open, focus }` (workspace-link.mjs), when a host hands it rather than the address:
     * the workspace modal. Read once, as the address's is, through the same path.
     */
    link: {
      type:    Object,
      default: null,
    },
    /** Drawn inside a host (the workspace modal): it leaves the address alone, and a conversation is shown in place. */
    embedded: {
      type:    Boolean,
      default: false,
    },
    /**
     * The host opened it straight onto its pull request view (a card's press on My Work): nothing else of the workspace
     * is drawn or read behind that view (`prOnly`) until it is closed and the person is back on the workspace.
     */
    prFirst: {
      type:    Boolean,
      default: false,
    },
    /** The workspace is the viewer's own, so who else can see it is theirs to say: Members is in the stage button's caret. */
    canShare: {
      type:    Boolean,
      default: false,
    },
  },

  /**
   * `rest`: the pull request view opened on its own has closed, and the rest of the workspace is drawn. `members`: Members
   * was picked, which the host opens. `deleted`: it is gone.
   */
  emits: ['rest', 'members', 'deleted'],

  /*
   * The conversation on show gets a "New" divider over what the person has not read (ChatPane), from their read
   * mark; a discussion's own CodeDiscussion provides its own, nearer.
   */
  /*
   * And the header the tab strip's conversation draws its Terminal/Chat switch in (conversation-head.ts): the strip's
   * own row. A conversation in a dialog, a discussion and the review agent's panel each provide their own, nearer.
   */
  provide() {
    return { devTurnsNewSince: computed(() => this.newSinceShown), [CONVERSATION_HEAD]: this.tabHead };
  },

  data() {
    return {
      /** The person's own agent (multi-user phase 3, agent-now.ts): its start, restart and waiting states. */
      agentNow,
      /** Why you can trust it (components/trust/TrustSheet.vue), open over this workspace at its stage. */
      trustOpen: false,
      /** The GitHub login this dashboard acts as (github.ts githubLogin): whether the pull request is the person's own. */
      ghLogin:   '',
      /** A merge is being sent: the button says so. */
      merging:   false,
      /** The conversations document's rows for this workspace, by id: state, event, changedAt (conversation-unread.mjs). */
      convRows:  {},
      /** The person's read marks (`discussions`) and when they began (`seenSince`). */
      readMarks: {},
      readSince: 0,
      /** What this pull request's approvals said, once read (approvalsOf): `{ key, notes }`, or null. */
      approvalNotes: null,
      /** The red checks as dev-api reads them, for the CI chip: `{ key: repo#pr@sha, verdict }`, read once per head. */
      ciRead:        null,
      /** The approvals' modal, opened from "Approved by ...": its loading and error while open, null while shut. */
      approvalOpen:  null,
      /** The approvals' dialog was open before a reload: opened again once the pull request is known. */
      approvalAgain: false,
      /**
       * Which conversation the phone is showing full screen, or '' for none.
       *
       * Only ever set while `narrow`. The id rather than the object, so a refresh that
       * replaces the list does not leave the sheet holding a conversation that is gone.
       */
      phoneChat: '',
      /** Whether the sheet open before a reload has been looked for (page-memory.mjs); once per workspace. */
      phoneRestored: false,
      /** The header the tab strip's conversation claims for its Terminal/Chat switch (conversation-head.ts). */
      tabHead:      createConversationHead(),
      /** The conversation being renamed in the phone card, and the text so far. */
      phoneRenaming:  '',
      phoneRenameDraft: '',
      /** What the name alone says - kind, steps, links - until the store has this workspace. */
      provisional: null,
      evidence:    [],
      /** The stage being looked at: the current one unless a past step was clicked. */
      viewing:     '',
      /**
       * The file open in the viewer, if any: `{ src, name, caption }`, and `path` when it is one
       * of the workspace's own artifacts - which is what makes it something that can be saved.
       */
      shot:        null,
      /** Fill screen: a comment's recordings side by side over the whole window, `{ title, videos }`. */
      fill:        null,
      /** Whether this visit has already made sure the workspace can be worked in. */
      tunnelChecked: false,
      /**
       * The workspace's dev server: whether one is up, and whether it was stopped on purpose.
       * Read behind the page, so the button that stops it only appears when there is one.
       */
      devServer:     { running: false, paused: false },
      /** Whether this visit has already stopped the server for a stage that does not need it. */
      autoStopped:   false,
      /** What the triage panel's footer draws: see JiraTriage's `state`. */
      triageState: { ready: false, hasChange: false, attachments: 0 },
      /** Whether the stage picker is open. Whether a stage is held by hand is the status's (`manual`). */
      stagePicker: false,
      loading:     true,
      reading:     false,
      /** Which read of the first column is the current one; an older one landing is ignored. */
      readSeq:     0,
      /** What the reviewers block could not do, said under it. */
      reviewerError: '',
      readying:      false,
      /** Where the pull request view opens: an index key from WorkspacePr, or '' for the top. */
      prFocus:       '',
      /**
       * A section or conversation an address asked for, until it has arrived (workspace-link.mjs), and when
       * its wait is over: LINK_WAIT_MS from the column's first read, so a workspace still starting keeps it.
       */
      linkWant:      null,
      linkUntil:     0,
      /**
       * Whether the column has read its stage on a fresh status: before that, a section a link names may
       * be missing only because the stage the cached status gave was an older one.
       */
      columnRead:    false,
      /** The first read of the workspace's conversations: '' while it is out, 'ok', or 'failed' until one answers. */
      conversationsRead: '',
      /** A read of them waits for the person's agent, which is started for it: a minute, for one that rests. */
      listWaits:     false,
      /** What `error` says when it is about the agent not coming up: it goes once the agent is up. */
      agentError:    '',
      // The task-box writes, one after another: see onBodyClick.
      taskWrites:    null,
      /** The stage the column currently shows, so a refresh of it is not allowed to shrink it. */
      evidenceStage: '',
      /** The status's read while one runs, and the one asked for meanwhile, which follows it (refreshStatus). */
      statusReading: null,
      statusNext:    null,
      /** The same for the column: a PR that would not read is asked for again rather than left out. */
      evidenceRetry: 0,
      evidenceRetryTimer: 0,
      busy:        '',
      error:       '',
      /**
       * What the last thing done says about itself. Never a banner (2026-11-26): an action's result
       * is the button's own `done` below, said aloud by the hidden status line, and only an error
       * takes the banner's place.
       */
      notice:      '',
      /** The action that just finished, `{ key, text }`: its button shows a tick and "Done"/"Sent" for a moment. */
      done:        null,
      timers:      [],
      /** The view open over the page: review, pr, browser or share. */
      modal:       '',
      /** The view was opened by the address or kept from before a reload, not by a press: in place at once (DevModal `instant`). */
      modalInstant: false,
      /**
       * Only the pull request view, which the host opened (`prFirst`): the title, the stepper, the conversations and the
       * column are neither drawn nor read until it closes (`startRest`), since nobody can see them behind it.
       */
      prOnly:      this.prFirst,
      /** How loudly to say what went wrong: an API that is restarting is not a failure. */
      errorTone:   'error',
      /** The second look after a change to the PR; cleared when the page goes. */
      settleTimer: null,
      /** A pushed pull request that arrived while the column was being read: composed once the read lands. */
      prPending:  null,
      /** Which push is the newest, so one that waits on GitHub's failing checks never draws over a later one. */
      pushSeq:    0,
      /** A GitHub read queued because the agent just stopped; cleared when the page goes. */
      agentSettleTimer: null,
      /** Which section of what came back is open over the page, by title; '' is none. */
      opened:      '',
      /** The triage panel for a bug's workspace, open over the page, and the move it opens on. */
      triaging:    false,
      triageMove:  '',
      /** Stops the popout watcher over this page's comments; see md-popout.mjs. */
      stopPopouts: null,
      // This workspace's pull request as dev-api pushes it, its item and its review document; see holdPrFrames.
      stopPr:         null,
      // It, composed of both; null until both are here. GitHub's item alone knows no finding, drafted reply or run.
      prWhole:        null,
      // The GitHub store's subscription for this workspace's issue; see watchGithub.
      stopGithub:     [],
      // The unwatch for the pushed workspace statuses; see mounted.
      stopStatusPush: null,
      /** dev-api's setup of this workspace, pushed as it moves; null when there is none. */
      setup:          null,
      /** A Retry now on the setup's banner is in flight. */
      retryingSetup:  false,
      stopSetup:      null,
      /** The conversation, in its own window over the page. */
      popped:      false,
      /**
       * What the discussion in the window is about, at its top (DiscussionContext): `{ id, anchor, since, missing,
       * loading, kept }`, or null for a conversation that is not a discussion.
       */
      windowAnchor: null,
      /** The conversation being forked, by id, while its copy is being made. */
      forking:     '',
      /** Approving, for the spinner. */
      approveBusy: '',
      /** Rows opened to look closer: commits (their patch, read once) and comments (their chain and code). */
      openCommits: {},
      /** A commit's files, read once when it is opened. */
      commitFiles: {},
      /** Every commit of a "since" list as one diff, when asked for. */
      combined: {},
      /** This workspace's conversations, and the one shown - the newest unless another is picked. */
      conversations: [],
      currentConversation: '',
      /**
       * The conversations whose pane is up right now, by id, with the state each one is in.
       * A running agent is watched on the page rather than behind a button: the panel under
       * the action bar shows it at every stage, for a fix and for a review both.
       */
      live:     {},
      /** Which live conversation the panel is showing, restored per workspace from browser storage. */
      liveShown: this.workspace?.name ? readKept(`conversation.${ this.workspace.name }`) : '',
      /** This workspace's tabs in the order they were dragged into, in this browser (tab-order.mjs). */
      tabOrder:  readTabOrder(`rail:${ this.workspace?.name || '' }`),
      /** Which conversation is being brought back up right now, by id, so its button can wait. */
      resuming:  '',
      /** A start held for running replies: when it goes, beside the dialog's Start, or Open conversation's (UP-4). */
      startHeld:  '',
      resumeHeld: '',
      /**
       * The conversations closed from their tab, id to when (the person's preferences): rested and kept, listed as
       * closed and opened again from there (W6). `?closed-preview=1` draws this workspace's as closed, for a capture.
       */
      closedMarks: {},
      /**
       * The person's discussion entries (`<repo>#<pr>:<key>`, `anchor:<id>`), which say what comment a conversation a link
       * names is about when its title does not (discussionKeyOf); `prefsRead` once they have been read, or could not be.
       */
      discussionPrefs: {},
      prefsRead:       false,
      closedPreview: closedPreviewOf(typeof window === 'undefined' ? '' : window.location.search),
      /** A tab's Stop or Close is under way, by conversation id. */
      stopping:  '',
      /** The conversations whose agent was stopped and kept (rested), by id, from dev-api's document: nothing to stop. */
      resting:   {},
      /** Previously-live conversations held mounted briefly while reattaching across a state-api restart. */
      recentLive: {},
      /**
       * Structured chats seen running on this visit that went to rest without this page resting them (C4, M2): kept on
       * screen, saying they rest, for the next message to wake. Never a viewer's, whose open chat must not wake them.
       */
      keptChats:  {},
      /** A conversation is being started from the strip's + button. */
      starting:  false,
      /** Which CLI the plain press of the + uses; the drawer's choice, read from the prefs. */
      defaultCli: '',
      /** The new-conversation dialog, open (NewConversationModal). */
      choosing:   false,
    };
  },

  computed: {
    /** The story the trust sheet tells here: a fix's or a review's, and none for any other workspace. */
    trustFlowKind() {
      const kind = this.status?.kind;

      return kind === 'fix' || kind === 'review' ? kind : '';
    },

    /** What each conversation needs from the person: 'question', 'results' (unread) or '' (conversation-unread.mjs). */
    unread() {
      return Object.fromEntries(Object.values(this.convRows).map((row) => [row.id, conversationUnread(this.withTitle(row), this.readMarks, this.readSince)]));
    },

    /**
     * Where the "New" divider goes in the conversation on show, while it is unread: after the read mark, or without
     * one, after how far back unread goes for it (`seenSince` for the workspace's own, the lookback for a discussion).
     */
    newSinceShown() {
      const id = this.popped ? this.currentConversation : (this.shownConversation?.id || this.liveShown);

      if (!id || this.unread[id] !== 'results') {
        return null;
      }
      const read = Date.parse(conversationReadAt(this.readMarks, id)) || 0;
      const from = isAnchored(this.withTitle(this.convRows[id] || { id }), this.readMarks) ? Date.now() - DISCUSSION_LOOKBACK_MS : this.readSince;

      return new Date(Math.max(read, Number(from) || 0)).toISOString();
    },

    /**
     * What dev-api's setup of this workspace is doing, while it is doing anything: setting up
     * (and which conversations start by themselves once it is ready), waiting on something, or
     * stopped at a step - the two of those with a Retry now. Null once it is done.
     *
     * It was the Conversations tab's, which only Other workspaces opened on, so a staged
     * workspace whose setup failed said nothing about it anywhere. Every workspace has this page
     * now, and the banner is on it.
     */
    setupBanner() {
      const setup = this.setup;

      // One whose agent waits in line for room is said by its conversation, with its place (designs/capacity).
      if (!setup || setup.state === 'done' || setup.line) {
        return null;
      }
      const which = (setup.conversations || []).map((c) => c.title || c.id).filter(Boolean).join(', ');
      // What dev-api says for a person (`said`), only when the page has no sentence of its own for what the setup needs; its
      // `error` is for logs, and no line here draws it (setup-stage.mjs).
      const own = setupNeedsWords(setup);
      const said = own ? '' : String(setup.said || '');

      if (setup.state === 'failed') {
        return { color: 'error', text: `Setting this workspace up stopped at "${ setup.step }"${ said ? `: ${ said }` : '.' }${ which ? ` ${ which } has not started.` : '' }`, retry: true };
      }
      // A step waiting on the hold on restarts (CC-5): when it goes, in the designer's words (UP-2, UP-3), not the hold's.
      const held = setup.held || null;
      // A first message waiting on agents-api with no known end (W5, UP-3n) sends by itself: setting up, in a try or
      // between tries (UP-3n-slow), with no failed try said over it.
      const waits = keepsFirstMessage(setup);

      if (setup.state === 'waiting' && !waits) {
        const why = held ? updateWords('banner', held) : said || 'Setup is waiting on something before it can go on.';

        return {
          color: 'warning',
          text:  !held && own ? own : `Waiting: ${ why }`,
          retry: true,
        };
      }
      const failed = said && !held && !waits ? ` (the last try failed: ${ said.replace(/\.$/, '') }; trying again)` : '';
      const note = held ? updateWords('note', held) : waits ? firstWaitsWords(setup, this.defaultCli) : setup.note;

      return {
        color: 'info',
        text:  `Setting up: ${ note }${ failed }.${ which ? ` ${ which } starts by itself when it is ready.` : '' }`,
        retry: false,
      };
    },

    /**
     * What the pager's press does: the stage's own verdict where it is one of these - "Ask for
     * changes" on Your pass, as on the Actions row - else asking for changes. Not remembered from
     * the last pick, for the Actions row's reason: these are ways of ending somebody's review.
     */
    findingVerdict() {
      const primary = this.actionsFor('you').find((a) => a.isPrimary)?.run;

      return FINDING_VERDICTS.some((v) => v.id === primary) ? primary : FINDING_VERDICTS[0].id;
    },

    /**
     * This workspace's status, from the one store the sidebar's rows read too (workspace-status.ts):
     * whatever writes it - dev-api's push, this page's read after an action, the agents' poll -
     * this redraws, and the nav with it. What the name says stands in until the first read.
     */
    status() {
      return knownStatus(this.workspace.name) || this.provisional;
    },

    /**
     * Under the stage, when it may be behind: why, and as of when (statusNote). The stage stays the
     * one dev-api last gave; this page no longer works one out itself in its place.
     */
    staleLine() {
      const { error, asOf } = statusNote(this.status);
      const t = new Date(asOf);
      const when = asOf && Number.isFinite(t.getTime()) ? `as of ${ t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }` : '';

      return [error, when].filter(Boolean).join(' · ');
    },

    /** The conversation the sheet is showing, looked up fresh so a refresh cannot strand it. */
    phoneChatConversation() {
      return this.railConversations.find((c) => c.id === this.phoneChat) || null;
    },

    phoneChatName() {
      return this.phoneChatConversation?.title || 'Conversation';
    },

    /** The CLIs a conversation can be held with. A constant is not on the component. */
    CLI_CHOICES:              () => CLI_CHOICES,
    NEW_CONVERSATION_CHOICES: () => NEW_CONVERSATION_CHOICES,

    /**
     * What a conversation row offers on a phone: the same set the desktop tab carries.
     *
     * `open` first, so it is what the main press does - SplitButton takes the option named by
     * `value` as the main action and puts the rest behind the caret.
     */
    CONVERSATION_ACTIONS: () => [
      { id: 'open', label: 'Open', icon: 'icon-chevron-right', what: 'Open this conversation full screen' },
      { id: 'rename', label: 'Rename', icon: 'icon-edit', what: 'Give this conversation a name' },
      { id: 'fork', label: 'Fork', icon: 'icon-copy', what: 'Carry on from here in a new conversation' },
      { id: 'stop', label: 'Stop the agent', icon: 'icon-pause', what: 'Stop the agent; the conversation is kept and can be resumed' },
      { id: 'close', label: 'Close', icon: 'icon-close', what: 'Close it; the conversation is kept and can be opened again' },
    ],

    /**
     * Whether this stage has nothing to serve: a fix whose PR is up and waiting on a person, or
     * one already merged. The dev server is released once when it does - a webpack compiling
     * for somebody who is not coming back is the most expensive idle thing on this node. Only on
     * its owner's visit: anybody else opening the page would stop a server the owner is using.
     */
    idleStage() {
      return this.isOwner && this.status?.kind === 'fix' && ['review', 'approved', 'merged'].includes(this.status?.stage);
    },

    /**
     * Whether this is a leased workspace: tools outside the pod, each on a lease. Its identity's
     * `leased` (step 17, its Installation's label), which a leased workspace whose name had no room
     * for `lte-` still says.
     */
    leased() {
      return identityOf(this.workspace || {}).leased;
    },

    /** Which time round the work is at this step: 1 unless a review of yours has already gone. */
    round() {
      return this.status?.round || 1;
    },

    /** The findings on the page that have not been submitted: what an action here acts on. */
    findingCount() {
      return this.evidence
        .flatMap((section) => section.items)
        .filter((item) => item.kind === 'comments')
        .flatMap((item) => item.items)
        .filter((c) => c.local).length;
    },

    /** Every finding and thread in the column: what a post checks for evidence still to upload (evidenceToUpload). */
    shownComments() {
      return this.evidence
        .flatMap((section) => section.items)
        .filter((item) => item.kind === 'comments')
        .flatMap((item) => item.items);
    },

    /**
     * The window's header: a discussion's place ("Discussing: <file>:<line>", conversation-modal.mjs) when it is one and
     * the place is known, else the conversation's name; under it the workspace's title, as the phone's dialog and the
     * page heading name it, never its internal name.
     */
    poppedHeading() {
      const anchor = this.windowAnchor && this.windowAnchor.id === this.currentConversation ? this.windowAnchor.anchor : null;
      const name = (this.conversations.find((c) => c.id === this.currentConversation) || {}).title || 'Conversation';

      if (anchor?.path) {
        const { title } = conversationModalDiscussionHeading(`${ anchor.path }${ anchor.line ? `:${ anchor.line }` : '' }`);

        return { title, about: `${ anchor.path } · ${ this.title }` };
      }

      return { title: name, about: this.title };
    },

    /** The repository these workspaces are of. One, for now, as everywhere else here. */
    /**
     * The repository this workspace is for, which is not always rancher/dashboard.
     *
     * This returned the constant, so every GitHub read for every workspace asked about
     * rancher/dashboard - and a workspace made for a pull request in another repository
     * answered `GET /repos/rancher/dashboard/pulls/1202 -> 404` and then said it was "not
     * named for an issue or a PR, so it has no stages". The App has always had a `repo` value
     * and it has always been overridable; nothing read it.
     */
    repo() {
      return this.workspace?.repo || DEFAULT_REPO;
    },

    steps() {
      const list = stepsFor(this.status?.kind || 'other');

      if (this.isOwner || !this.ownerFirstName) {
        return list;
      }

      // F18.7: owner-named stage words when viewing another person's workspace.
      return list.map((s) => ({
        ...s,
        label: String(s.label || '')
          .replace(/\bYour pass\b/g, `${ this.ownerFirstName }'s pass`)
          .replace(/\bYour review\b/g, `${ this.ownerFirstName }'s review`),
      }));
    },

    shareRole() {
      if (this.workspace?.ownerRemoved || this.workspace?.ownerState === 'removed') {
        return 'viewer';
      }
      if (this.workspace?.shareRole) {
        return this.workspace.shareRole;
      }
      if (this.workspace?.role === 'collaborator' || this.workspace?.role === 'viewer') {
        return this.workspace.role;
      }

      return 'owner';
    },

    isOwner() {
      return this.shareRole === 'owner';
    },

    isCollaborator() {
      return this.shareRole === 'collaborator';
    },

    isViewer() {
      return this.shareRole === 'viewer';
    },

    /** Whether New conversation is offered: not to a viewer, nor to someone whose agent isn't theirs to open anymore (Q24). */
    canStart() {
      return !this.isViewer && this.agentNow.agent?.state !== 'refused';
    },

    /** A viewer has no conversation here, so an agent of their own is neither started for the page nor asked for any. */
    asksNothing() {
      return this.isViewer && !agentOriginal();
    },

    /** The person's agent as it is drawn here: one that rests is on its way from the press that starts it. */
    agentHere() {
      const agent = this.agentNow.agent;

      return agent?.state === 'stopped' && this.agentNow.pressing === 'start' ? { ...agent, state: 'starting', since: '' } : agent;
    },

    /**
     * The agent's own words while it is not up (starting, waiting for room, failed), where the conversations are; null
     * while it runs, or rests with nothing asked of it. A viewer's page asks nothing of theirs, and says nothing of it.
     */
    agentAway() {
      const agent = this.agentHere;

      return !agent || agent.adopted || this.isViewer || agent.state === 'refused' ? null : agentStartBody(agent, { now: this.agentNow.now, pressed: this.agentNow.pressed });
    },

    /** Why there is nothing to press in an empty strip, in the agent's own words; null when there is something. */
    refusedBody() {
      return this.canStart || this.isViewer || this.railConversations.length || this.closedConversations.length ? null : this.agentBodyOf(null);
    },

    ownerRemoved() {
      return Boolean(this.workspace?.ownerRemoved || this.workspace?.ownerState === 'removed');
    },

    ownerDisplayName() {
      return String(this.workspace?.ownerDisplayName || this.workspace?.ownerName || this.workspace?.owner || '').trim();
    },

    ownerFirstName() {
      return this.ownerDisplayName ? this.ownerDisplayName.split(/\s+/)[0] : 'the owner';
    },

    sharedSubtitle() {
      if (this.isOwner || !this.ownerDisplayName) {
        return '';
      }
      if (this.ownerRemoved) {
        return `${ this.ownerDisplayName }'s workspace. ${ this.ownerFirstName } no longer has access; you can still see it.`;
      }
      if (this.isCollaborator) {
        return `${ this.ownerDisplayName }'s workspace. You work in it as yourself.`;
      }

      return `${ this.ownerDisplayName }'s workspace. You can follow it, but not work in it.`;
    },

    /** Exact Designer N2.12 warning shown while a collaborator has 0 conversations in this workspace (the list is their own pod's, so all of it is theirs). */
    collaboratorFirstConvWarning() {
      if (!this.isCollaborator || this.railConversations.length) {
        return '';
      }

      return `Your commands here, and the pages you open from this workspace, run code ${ this.ownerFirstName } and other collaborators can change, with your GitHub and Rancher access.`;
    },

    /** The Jira key this workspace is for, where it is for one. */
    bug() {
      return this.status?.bug || '';
    },

    /**
     * Which position of the process this column is about.
     *
     * The step being SHOWN, not the one the ticket is at, so clicking a past node reads that
     * step's sentence - the same thing `shown` does for a fix and a review. It falls back to
     * deriving the position from the ticket's status for the moment before the first read
     * lands, when there is no stage yet.
     */
    bugPosition() {
      if (!this.bug) {
        return '';
      }

      return /^bug-/.test(this.shown) ? this.shown : jiraStageOf(this.status?.stageLabel || '', null);
    },

    /** The step of the process this position is waiting on, or '' where none of them is. */
    bugAction() {
      return actionForStatus(this.status?.stageLabel || '');
    },

    /**
     * What the triage dialog is called: the bug, and the move when it was opened on one.
     *
     * "Triage SURE-12180" over a dialog that only asks which team to move it to is a title about
     * the wrong thing - the dialog is one move now, not the whole form (see JiraTriage's
     * `focused`), so the title says which.
     */
    triageTitle() {
      const move = this.triageMove ? TRIAGE_MOVES.find((m) => m.id === this.triageMove) : null;

      return move ? `${ this.bug } · ${ move.label }` : `Triage ${ this.bug }`;
    },

    /** The moves the document offers from here. A move this ticket cannot make is not offered. */
    bugMoves() {
      const status = this.status?.stageLabel || '';

      return this.bug ? TRIAGE_MOVES.filter((m) => m.when.includes(status)) : [];
    },

    /**
     * The proposal a triage step left, if it is still waiting on somebody.
     *
     * Off the column rather than fetched again: `compose` already reads it for the Jira sections,
     * and a second read here would be a second request per tick saying the same thing. By id,
     * like shownSection, so this follows the column rather than holding a stale copy of it.
     */
    proposal() {
      const section = this.evidence.find((e) => e.id === 'bug-proposal');

      return section ? section.items : null;
    },

    /** What that proposal concluded, as a move and the words the Actions row's press says it in (conclusionOf). */
    bugConclusion() {
      return this.evidence.find((e) => e.id === 'bug-proposal')?.conclusion || null;
    },

    current() {
      return this.status?.stage || '';
    },

    /**
     * Whether the person is holding the stage by hand: dev-api's status says so, as every view reads
     * it (step 9). It was this page's own minute-old copy of the stage store, which said "Stage set by
     * hand." beside a stage the tick had already put back.
     */
    manual() {
      return !!this.status?.manual;
    },

    /**
     * Whether the stage can be held by hand: a review's or a fix's, which dev-api derives and a person
     * may know better. A bug's is its Jira ticket's status, moved in Jira (the moves below).
     */
    holdable() {
      return !this.isViewer && (this.status?.kind === 'review' || this.status?.kind === 'fix');
    },

    currentIndex() {
      return this.steps.findIndex((s) => s.key === this.current);
    },

    /**
     * The steps this round has already been through and will go through again.
     *
     * The rail used to decide this per step as it drew them; StageSteps takes the list, so the
     * rule moves here unchanged: on a second or later pass, the two steps a review round
     * repeats keep their ticks even though they are ahead of where the work is.
     */
    repeatedSteps() {
      return this.round > 1 ? ['submitted', 'response'] : [];
    },

    /**
     * The stage being looked at: the one clicked, else the current one, else - while the
     * status is still being read - the kind's middle stage, whose column (the change, the
     * report, the PR) is what there is to look at whatever the stage turns out to be.
     */
    shown() {
      return this.viewing || this.current || (this.status?.kind === 'review' ? 'agent' : this.status?.kind === 'fix' ? 'code' : '');
    },

    shownLabel() {
      return this.steps.find((s) => s.key === this.shown)?.label || '';
    },

    lookingBack() {
      return !!this.viewing && this.viewing !== this.current;
    },

    /** The workspace's pull request as the store holds it (meta: its state, CI, approvals), or null. */
    prMeta() {
      const pr = this.status?.pr;

      return pr ? githubStore.items[`${ this.repo }#${ pr }`]?.detail?.meta || null : null;
    },

    /** Full PR detail from the store (reviewComments, discussion, reviews, meta), or null. */
    prDetail() {
      const pr = this.status?.pr;

      return pr ? this.prWhole || githubStore.items[`${ this.repo }#${ pr }`]?.detail || null : null;
    },

    /** What decides which of the stage's actions are offered now (action-applies.mjs): the status and the pull request read. */
    actionFacts() {
      return stageFacts({
        status: this.status, detail: this.prDetail, viewer: this.ghLogin, findings: this.findingCount, drafted: this.draftedReplies, repo: this.repo,
      });
    },

    /** The pull request's drafted replies, `{ all, good }`, as its link counts them; null with none. */
    draftedReplies() {
      return this.evidence?.find((section) => section.id === 'pull-request')?.drafted || null;
    },

    /** The agent's review of the bump this workspace is about (home-data.ts bumpOf); null for any other pull request. */
    bump() {
      return bumpOf(this.prDetail?.meta?.author || '', this.repo, this.status?.pr || 0);
    },

    /**
     * What the workspace's pull request asks next (own-next.mjs, and review-next.mjs for somebody else's and a bot's), as
     * its window and My Work's card have it: the button's face and first rows at the stage it is at. Null with no open
     * pull request read, and at a stage looked back at.
     */
    prSteps() {
      const s = this.status;

      if (!s?.pr || this.lookingBack || !['fix', 'review'].includes(s.kind)) {
        return null;
      }
      const merges = () => allowedMerges(this.repo);

      if (s.kind === 'fix') {
        return ownNext(this.actionFacts, { merges });
      }
      const reviewed = () => (this.prWhole ? reviewNext(this.actionFacts, { verdict: this.findingVerdict, marks: false }) : null);
      const next = this.bump ? bumpNext({ ...this.actionFacts, ...this.bump }, { merges }) : reviewed();

      return next && {
        face: prActionId(next.face), rows: next.rows.map((r) => ({ ...r, step: r.id, id: prActionId(r.id), label: reviewGoesTo(r, { posts: true }) })),
      };
    },

    /**
     * Evidence chips shown in the "For review" row — artifacts are hidden from it across all stages. Each titled as
     * it reads now (sectionTitle), so the Findings link's count moves with a finding marked good in its sheet.
     */
    forReviewEvidence() {
      return (this.evidence || []).filter((section) => section.id !== 'artifacts').map((section) => ({ ...section, title: sectionTitle(section) }));
    },

    /** Whether "For review" links the pull request, whose view has the person's threads and the checks in it. */
    forReviewHasPr() {
      return this.forReviewEvidence.some((section) => section.id === 'pull-request');
    },

    /**
     * "For review"'s links. Once there is a pull request to open, what its view shows itself (its Conversation,
     * Commits and Findings: PR_VIEW_SECTIONS) is left out, and the Pull request link counts what in them needs you.
     */
    forReviewLinks() {
      if (!this.forReviewHasPr) {
        return this.forReviewEvidence;
      }

      return this.forReviewEvidence
        .filter((section) => !PR_VIEW_SECTIONS.includes(section.id))
        .map((section) => (section.id === 'pull-request' ? { ...section, attention: section.covered || undefined } : section));
    },

    /** "For review"'s CI chip, while there is no pull request link: with one, its view's Checks tab says it. */
    forReviewCi() {
      return this.forReviewHasPr ? null : this.ciChip;
    },

    /**
     * "For review"'s CI chip: what the pull request's checks are doing, from the store's count of them,
     * linked to the first failing check or else the checks tab. Null with no pull request or no checks.
     */
    ciChip() {
      const m = this.prMeta;
      const ci = m?.ci;

      if (!ci?.total || m.merged) {
        return null;
      }
      const checks = m.url ? `${ m.url }/checks` : '';

      if (ci.failing) {
        // What dev-api made of the red checks (ciVerdict): which are known flakes, and what each one said.
        const read = this.ciRead?.key === this.ciKey ? this.ciRead.verdict : null;
        const said = (read?.failing || []).map((f) => `${ f.name }: ${ f.flake ? `known flake (${ f.flake.note.split('.')[0] })` : f.assertion || 'no assertion in its log' }`);

        return {
          label: `Checks ${ ci.failing } failing${ read?.flakesOnly ? ' · known flake' : '' }`,
          badge: `${ ci.failing } failing${ read?.flakesOnly ? ' · flake' : '' }`,
          tone:  'error',
          url:   ci.failingUrl || checks,
          title: [`${ ci.failing } of ${ ci.total } checks failed${ ci.pending ? `, ${ ci.pending } still running` : '' }`, ...said].join('\n'),
        };
      }
      if (ci.pending) {
        return {
          label: `Checks ${ ci.pending } running`, badge: `${ ci.pending } running`, tone: 'working', url: checks, title: `${ ci.pending } of ${ ci.total } checks still running`,
        };
      }

      return {
        label: 'Checks passing', badge: 'passing', tone: 'done', url: checks, title: `All ${ ci.total } checks passed`,
      };
    },

    /**
     * "For review"'s approval chip, once the pull request is approved: who approved it, with what they
     * said as its title when they said something (read once, approvalsOf).
     */
    approvalChip() {
      const m = this.prMeta;

      if (!m?.approved || m.merged) {
        return null;
      }
      const notes = this.approvalNotes?.key === `${ this.repo }#${ this.status?.pr }` ? this.approvalNotes.notes : [];
      const by = (m.approvedBy || []).length ? m.approvedBy : notes.map((n) => n.author);
      const said = notes.filter((n) => n.body);

      return {
        label: by.length ? `Approved by ${ by.join(', ') }` : 'Approved',
        badge: by.length > 2 ? String(by.length) : by.join(', '),
        url:   notes[0]?.url || m.url || '',
        title: said.length ? said.map((n) => `${ n.author }: ${ n.body }`).join('\n\n') : 'Approved with no message',
      };
    },

    /** Which red CI the chip is about: the head it failed on, so a push reads it again. */
    ciKey() {
      const m = this.prMeta;

      return m?.ci?.failing && this.status?.pr ? `${ this.repo }#${ this.status.pr }@${ m.headSha || '' }` : '';
    },

    /** Whether an approval said something the store does not hold the words of, so they are read. */
    approvalSaid() {
      const pr = this.status?.pr;
      const reviews = pr ? githubStore.items[`${ this.repo }#${ pr }`]?.detail?.reviews || [] : [];

      return !!this.prMeta?.approved && reviews.some((r) => r.state === 'APPROVED' && r.said);
    },

    /** The stage being looked at is one that has not come yet: said as ahead, not back. */
    lookingAhead() {
      return this.lookingBack && this.steps.findIndex((s) => s.key === this.viewing) > this.currentIndex;
    },

    /**
     * The pull requests and issues this work is linked to, as the last buttons of "For review":
     * for a review, the issues its pull request says it closes ("Fixes #19752", read off the
     * description the store holds); for a fix, the pull request it became. Each opens on GitHub.
     * The workspace's own issue or pull request is not here - the header links it.
     */
    linkedItems() {
      const s = this.status;

      if (!s) {
        return [];
      }
      const out = [];

      if (s.kind === 'review' && s.pr) {
        const body = githubStore.items[`${ this.repo }#${ s.pr }`]?.detail?.meta?.body || '';

        for (const ref of closingRefs(body, this.repo)) {
          out.push({
            key:   `issue:${ ref.repo }#${ ref.number }`,
            label: ref.repo === this.repo ? `Issue #${ ref.number }` : `${ ref.repo }#${ ref.number }`,
            url:   `https://github.com/${ ref.repo }/issues/${ ref.number }`,
          });
        }
      } else {
        for (const link of s.links || []) {
          if (/^PR #\d+/.test(link.label)) {
            out.push({ key: `pr:${ link.url }`, label: link.label, url: link.url });
          }
        }
      }

      return out;
    },

    /**
     * Everything there is to do at this stage, as one row.
     *
     * Two strips became one - see the note in the template - so the ordering has to carry what
     * the two labels used to. The one thing to press leads, whichever side it came from: a
     * stage's primary is the sentence the headline just made, and burying it behind three
     * secondaries because it happens to be the agent's would be the old split in a new form.
     * After it, the decisions, then the agent's actions, then the skills, which is the order
     * the two strips read in top to bottom.
     *
     * `ai` is what draws the mark, and it is the whole of what the "Ask the agent" label said.
     * `button` is carried on a skill because runSkill wants the skill itself, not the
     * row built around it.
     */
    actionRow() {
      const mine = this.actionsFor('you').map((a) => ({
        ...a, key: `you:${ a.label }`, ai: false, title: '',
      }));
      const theirs = this.actionsFor('agent').map((a) => ({
        ...a, key: `agent:${ a.label }`, ai: true, title: 'Middle click to see the prompt and the skill',
      }));
      const skills = this.skillButtons().map((button) => ({
        label:   button.label,
        skill:   button.skill,
        button,
        key:     `skill:${ button.skill }`,
        ai:      true,
        title:   `${ button.note } · middle click to see the prompt and the skill`,
      }));
      const all = [...mine, ...theirs, ...skills];
      const ordered = [...all.filter((a) => a.isPrimary), ...all.filter((a) => !a.isPrimary)];

      /*
       * A bug's row is one control (the owner's word, 2026-11-16): the press is the agent's
       * conclusion, or the step the ticket is waiting on, and everything else is behind the caret.
       * Eight buttons of the same weight made the one that mattered one of eight. Keyed by the
       * row's own keys rather than by `run`, because most of them are `openTriage` with a move.
       */
      if (this.status?.kind === 'jira' && ordered.length > 1) {
        return [{
          key:       'jira',
          split:     true,
          variant:   'primary',
          isPrimary: true,
          chosen:    ordered[0],
          value:     ordered[0].key,
          actions:   ordered,
          options:   ordered.map((a) => ({
            id: a.key, label: a.label, icon: a.ai ? 'icon-ai' : '', what: a.title || '',
          })),
        }];
      }
      const verdicts = ordered.filter((a) => GITHUB_VERDICTS.includes(a.run));

      // One verdict is a button; it takes two before a caret is worth anything.
      if (verdicts.length < 2) {
        return ordered;
      }

      /*
       * The press is the stage's own answer and stays that way: `value` is a computed, so
       * picking "Ship it" from the menu runs it and does not quietly become what the button
       * does next time. A split button that remembers is right for "which CLI to open"; it is
       * not right for four ways of ending somebody's review.
       */
      const split = {
        key:       'verdict',
        split:     true,
        isPrimary: verdicts.some((a) => a.isPrimary),
        chosen:    verdicts[0],
        value:     verdicts[0].run,
        // Each with what it records on GitHub on its second line (onboarding P4, R27).
        options:   verdicts.map((a) => ({
          id: a.run, label: a.label, icon: 'icon-github', description: verdictEffect(a.run, this.findingCount),
        })),
      };
      // Where the first of them was, so the row keeps the order the stage decided.
      const at = ordered.findIndex((a) => GITHUB_VERDICTS.includes(a.run));
      const rest = ordered.filter((a) => !GITHUB_VERDICTS.includes(a.run));

      return [...rest.slice(0, at), split, ...rest.slice(at)];
    },

    /**
     * The edited prompts the stage's own presses send instead of what shipped, by their old keys (startFix,
     * reviewAgain, my-pr-address-feedback, ...): the person's edits of those actions, in Edit actions.
     */
    prompts() {
      return legacyPromptsOf(actionsDoc());
    },

    /** The placeholders' values for this workspace, by name: what its actions' labels and prompts are filled with. */
    railVars() {
      const vars = Object.fromEntries(this.varsNow().map((v) => [v.name, v.value]));
      const pr = this.status?.pr || 0;

      return {
        ...vars,
        prUrl:    pr ? `https://github.com/${ this.repo }/pull/${ pr }` : '',
        issueUrl: this.issue ? `https://github.com/${ this.repo }/issues/${ this.issue }` : '',
        bugUrl:   this.bug ? `${ jiraBase() }/browse/${ this.bug }` : '',
        failures: pr ? `(read them from $CLAUDE_HARNESS_API/my-work/pr/${ pr }/ci)` : '',
        bump:     this.bump ? `$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ pr }/review-context` : '',
      };
    },

    /**
     * The stage's action button (the person, 2026-12-01: every automated action a split button, nothing hidden): the
     * row below as the stage's own presses, its lead's face as the face, and every other action of this kind of
     * stage that can run now (action-registry.mjs), in the person's order, each run the way its button runs it.
     * `last` is the rows under them: Members, for the workspace's owner, and Delete the workspace.
     */
    railButton() {
      const context = this.status ? railContextId(this.status.kind, this.shown) : '';

      if (!context) {
        return null;
      }
      const lead = this.actionLayout.lead;
      const steps = this.prSteps;
      // A pull request's steps are the one list its window and My Work's card have too; of the stage's own row
      // only deleting the workspace is left. The agent's prompts are not presses of this page's, but for the feedback's.
      const stage = (lead?.actions || []).map((a) => ({
        id: railActionId(a), host: a.key, label: a.label, description: a.description || '', group: 'workspace',
      })).filter((a) => a.id && (!steps || a.id === 'delete-workspace'));
      const offered = [
        ...(steps?.rows || []).filter((r) => !r.agent || STEP_RUNS[r.step || r.id]).map((r) => ({
          id: r.id, host: `${ STEP }${ r.step || r.id }`, label: goesTo(r), description: r.description, disabled: r.disabled, group: r.group || (r.agent ? 'agent' : ''),
        })),
        ...stage,
      ];

      if (this.status.pr) {
        offered.push({ id: OPEN_PR, host: OPEN_PR, group: 'place' });
      }
      if (steps) {
        offered.push({ id: OPEN_GITHUB, host: `${ STEP }${ OPEN_GITHUB }`, group: 'place' });
      }

      const face = steps ? steps.face || OPEN_PR : (lead ? railActionId(lead.chosen) : '');
      const button = actionButton(context, {
        vars: this.railVars, facts: { ...this.actionFacts, stage: this.shown, bump: !!this.bump }, offered, face, doc: actionsDoc(), groups: !!steps,
      });

      // Deleting it stands apart from what moves the work, until it is the face or the person has put it in an order of their own.
      const deletes = actionsDoc()?.contexts?.[context] ? [] : button.items.filter((item) => item.id === 'delete-workspace' && !item.isFace);
      const last = [
        ...(this.canShare && (button.items.length || button.empty) ? [MEMBERS_ROW] : []),
        ...deletes.map((item) => ({ ...item, testid: `action-${ item.id }` })),
      ];
      const items = button.items.filter((item) => !deletes.includes(item));

      // With nothing else on it the button is still there, as Edit actions…, for the sake of its last rows.
      return { ...button, items, last, empty: button.empty || (!!deletes.length && !items.length) };
    },

    /**
     * Whether what the button is judged by is still being read: the status itself, or the pull request it names. Its
     * place is held until then, so it neither says one thing and then another nor moves the page as it arrives. A
     * review is judged by its findings too, which come beside the pull request.
     */
    railReading() {
      const pull = this.status?.kind === 'review' ? this.prWhole : this.prDetail;
      const read = this.status?.pr ? !!pull : !!this.status && this.status !== this.provisional;

      return !this.isViewer && !this.columnRead && !read;
    },

    /** Whether the stage has a button: anything that can run now, or one the person emptied (its face is Edit actions…). */
    railShown() {
      if (this.isViewer || this.railReading) {
        return false;
      }

      return !!this.railButton && (this.railButton.items.length > 0 || this.railButton.empty);
    },

    /** What every drawing of the button is given: beside the stage, on a phone's bar, and under a conversation. */
    railGiven() {
      return {
        vars:      this.railVars,
        busy:      !!this.busy,
        done:      this.railDone,
        doneLabel: this.doneLabel(),
        // With only deleting left there is nothing to put forward, and the button says Edit actions….
        variant:   this.railButton.face ? 'primary' : 'secondary',
        agent:     !!this.railButton.face && this.railButton.face.kind !== 'builtin',
        moreLabel: `More actions for ${ identityQuoted(this.title) }`,
        extra:     this.railButton.last,
      };
    },

    /** Whether what just finished was one of the button's, for its tick. */
    railDone() {
      return !!this.done && (this.splitDone(this.actionLayout.lead || {}) || (this.railButton?.items || []).some((i) => i.id === this.done.key));
    },

    // ── workspace design ──
    /**
     * The row as it is drawn: one lead, the stage's next step, as the primary split, and at most two
     * secondary buttons after it. The lead is the stage's primary when it has one, else the agent's
     * action (the stage's work), else the first; whatever is left past two goes behind the lead's caret,
     * so the row never grows a fourth button.
     */
    actionLayout() {
      const row = this.actionRow;

      if (!row.length) {
        return { lead: null, rest: [] };
      }
      const primary = row.findIndex((a) => a.isPrimary);
      const agent = row.findIndex((a) => a.ai);
      const at = primary >= 0 ? primary : agent >= 0 ? agent : 0;
      const lead = row[at];
      const others = row.filter((_, i) => i !== at);
      const asActions = (a) => (a.split ? (a.actions || a.options.map((o) => ({
        key: o.id, run: o.id, label: o.label, icon: o.icon, description: o.description || '',
      }))) : [a]);
      // Every action in the one split button: the face first, then the rest of the row in its order.
      const actions = [...asActions(lead), ...others.flatMap(asActions)];
      const chosen = lead.split ? lead.chosen : lead;

      return {
        lead: {
          key:       `lead:${ lead.key }`,
          split:     true,
          isPrimary: true,
          chosen,
          value:     lead.split ? lead.value : lead.key,
          actions,
          options:   actions.map((a) => ({
            id: a.key, label: a.label, icon: a.icon || (a.ai ? 'icon-ai' : ''), what: a.title || '', description: a.description || '',
          })),
        },
        rest: [],
      };
    },

    // ── end workspace design ──

    /** What a pending deep link waits on, as one string a watcher hears change (workspace-link.mjs). */
    linkProgress() {
      if (!this.linkWant) {
        return '';
      }

      return `${ this.evidence.map((e) => e.id).join() }|${ this.railConversations.map((c) => `${ c.id }:${ c.agent }:${ c.title || '' }`).join() }|${ this.reading }|${ this.columnRead }|${ this.status ? this.status.pr || 0 : '-' }|${ this.prefsRead }|${ this.listWaits }`;
    },

    /**
     * The section of what came back that is open over the page, or null.
     *
     * Held by id rather than as the object: `evidence` is rebuilt on every status read, and a
     * modal holding the old object would go on showing what the page no longer believes.
     *
     * By ID, and not by title, which is what this used to be. Several titles carry a count -
     * `Findings (5 to go through)` - so deleting a finding renamed the section, the lookup
     * found nothing, and the modal you deleted it from closed under you. An id is the same
     * string whatever the section is about does.
     */
    shownSection() {
      return this.evidence.find((s) => s.id === this.opened) || null;
    },

    /** The open section's header, counted as its link and its count line are (sectionTitle). */
    shownTitle() {
      return sectionTitle(this.shownSection);
    },

    /**
     * What to call this workspace, which is what the sidebar row calls it.
     *
     * `workspaceTitle` owns the rule; the status's title is passed as the fallback because a
     * downstream workspace carries none of its own. See workspace-status.ts.
     */
    title() {
      return workspaceTitle(this.workspace, this.status?.title || '');
    },

    /**
     * The conversations with a pane up, newest last, each carrying the state its agent is in.
     *
     * `live` is the states poll; `conversations` is what they are called and how to attach to
     * one. A conversation only appears here once both know about it, which is what stops a
     * pane being drawn for an id whose command is not loaded yet.
     */
    liveConversations() {
      return this.conversations
        .filter((c) => this.live[c.id])
        .map((c) => ({ ...c, agent: this.live[c.id] }));
    },

    /** The one the panel draws: the picked tab while it is still running, else the newest. */
    shownLive() {
      const live = this.liveConversations;

      return live.find((c) => c.id === this.liveShown) || live[live.length - 1] || null;
    },

    /**
     * Every conversation this workspace has, running or not, newest last - so the strip is there
     * on every stage the moment the work has a conversation, not only while a pane is up. A
     * conversation with no pane (the agent finished, or the pod was restarted) still shows as a
     * tab; opening it resumes it (resumeConversation), rather than a conversation that plainly
     * exists being invisible until something happens to be running.
     */
    railConversations() {
      /*
       * A discussion about one finding is not a conversation of the workspace's.
       *
       * Pressing Discuss on a finding opens a conversation under that finding, which is where
       * it belongs and where it is read - but it is a conversation in the agent pod like any
       * other, so it also appeared as a tab up here. A review of ten findings put ten
       * `Discuss comment #N` tabs across the strip, between the two conversations that are
       * actually about the workspace, and closing one from the strip ends a thread somebody is
       * reading further down the page.
       *
       * Matched on the title because that is what survives a reload and what every tab knows.
       */
      // In the order the strip was dragged into; one it has not met goes at the end, where new tabs appear. One
      // closed from its tab is listed under the strip instead (closedConversations), until it is opened again.
      return closedOf(orderedBy(this.mine(this.conversations), this.tabOrder), this.closedMarks, { preview: this.closedPreview, rows: this.convRows }).open
        .map((c) => ({
          ...c, alive: !!this.live[c.id], agent: this.live[c.id] || 'idle',
        }));
    },

    /** The workspace's conversations closed from their tab, newest first: rested and kept, opened again from here. */
    closedConversations() {
      return closedOf(this.mine(this.conversations), this.closedMarks, { preview: this.closedPreview, rows: this.convRows }).closed;
    },

    /** "1 closed conversation", for the line under the strip and the empty state. */
    closedWords() {
      return closedLine(this.closedConversations.length);
    },

    /** How many rows the phone's list holds while its first read is out: as many as this browser last saw here. */
    rowsHeld() {
      return this.conversationsRead ? 0 : Math.max(1, Number(readKept(`conversation-rows.${ this.workspace.name }`)) || 1);
    },

    /**
     * What the empty strip says: the closed ones when there are any, else that none was ever started. The list is of the
     * person's own agent alone, so in somebody else's workspace it says nothing of whether its owner has any.
     */
    emptyWords() {
      if (!this.isOwner && !this.closedConversations.length) {
        if (!this.isViewer) {
          return 'You have no conversations here yet.';
        }

        return `You have no conversations here.${ this.ownerRemoved ? '' : ` To start one, ask ${ this.ownerFirstName } to make you a collaborator.` }`;
      }

      return this.closedConversations.length
        ? `${ this.closedWords }. Everything said in ${ this.closedConversations.length === 1 ? 'it' : 'them' } is kept.`
        : 'No conversation has been started in this workspace yet.';
    },

    /** The closed conversations as a split button's rows: the newest is its face. */
    closedChoices() {
      return this.closedConversations.map((c) => ({ id: c.id, label: `Open ${ c.title || 'Conversation' }` }));
    },

    /** The discussion the window shows, as `<id>\n<title>`, or '' for none: what its context block is read for. */
    windowDiscussion() {
      const id = this.popped ? this.currentConversation : '';
      const title = id ? (this.conversations.find((c) => c.id === id) || {}).title || '' : '';

      return id && anchorOfTitle(title) ? `${ id }\n${ title }` : '';
    },

    /** The one the panel draws, across running and not: the picked tab, else the newest. */
    shownConversation() {
      const all = this.railConversations;

      return all.find((c) => c.id === this.liveShown) || all[all.length - 1] || null;
    },

    /**
     * The conversations that asked something and stopped, with where each one is drawn.
     *
     * The header links to these (see goToAsk). A question is the one thing on this page that
     * nothing else can move: the agent will sit there until it hears back, and the only sign of
     * it was an amber dot on a tab that may be a screen further down, or inside a finding's
     * discussion that is closed. The link is at the top because that is where a page is read
     * from; the conversation stays where it is, because answering a question means reading what
     * it is about, and what it is about is the page around it.
     *
     * `comment` is the finding a discussion belongs to, taken from its title: `Discuss comment
     * #<id>` is what CommentDiscussion names one, and the title is the only part that survives
     * a reload.
     */
    asks() {
      return this.conversations
        .filter((c) => this.live[c.id] === 'input')
        .map((c) => {
          // `comment` for a finding, `reply` for a draft of yours on GitHub - which the rail
          // keys `gh<id>`, so the key is rebuilt here rather than the bare id being handed on
          // to maps that do not hold it.
          const comment = discussionKey(c.title);

          return { id: c.id, title: c.title || 'Conversation', comment };
        });
    },

    /**
     * The one thing to press now, and the tools beside it, by stage. `run` names the method.
     * A fix with no conversation at all is the stage before the rail: start it.
     */
    /**
     * The whole action box follows the step being looked at, not only its buttons: a past
     * stage that kept the current one's headline read as if the page had not moved at all.
     */
    action() {
      const s = this.status;

      if (!s) {
        return null;
      }
      const stage = this.shown;
      // No "open on GitHub" among these: the header already links the issue and the PR, and
      // what belongs here is what the page itself can do - the steps that would otherwise be
      // taken by hand.
      /*
       * There is no "Open the conversation" action any more, at any stage.
       *
       * It was the primary at three of them and a tool at a fourth, and it never did anything
       * the page was not already doing: the conversation strip is directly below these buttons,
       * with the running pane in it. A button whose whole effect is "look slightly lower" is a
       * button that makes the row longer and the real decision harder to find.
       */

      /*
       * A bug's workspace: one stage, with everything the triage document asks for on it.
       *
       * It was five stages with one move each, and that was a line drawn through something that
       * is not a line - a bug goes to Waiting for Reporter from either of the first two and comes
       * back to either. What a person does is the same job at all of them, so the position only
       * decides which moves make sense and which step the agent would run; it does not decide
       * which buttons exist.
       *
       * Each move fills the panel's form in rather than writing anything. Every one of them puts
       * a comment on a customer's ticket, and the step between pressing and sending is the step
       * the document requires.
       */
      if (s.kind === 'jira') {
        const waiting = !!this.proposal;
        // The agent's own step for where the ticket is, where the process has one for it.
        const step = this.bugAction;
        const concluded = waiting ? this.bugConclusion : null;
        // The move the conclusion amounts to is the press itself, filled in from the proposal; the
        // same move again in the menu would be the runbook's empty version of it.
        const moves = this.bugMoves.filter((m) => m.id !== concluded?.move).map((m) => ({
          label: m.short || m.label, run: 'openTriage', arg: m.id, title: m.about,
        }));

        if (s.agent === 'input') {
          return {
            headline: 'The agent is waiting for an answer',
            detail:   'It asked something in its conversation and stopped until it hears back.',
            primary:  { label: 'Answer it', run: 'openTab', arg: 'conversations' },
            tools:    [{ label: 'Triage it', run: 'openTriage' }, ...moves],
          };
        }

        return withDelete({
          headline: waiting
            ? 'A triage step has something for you'
            : `${ this.bug }: ${ s.stageLabel || 'an unknown state' }`,
          detail: waiting
            ? 'What it concluded is on the left, with the comment it would leave and the evidence behind it. Nothing is written to the customer\'s ticket until you apply it.'
            : BUG_DETAIL[this.bugPosition] || 'The ticket is on the left.',
          // Whatever is most waiting on a person: the agent's conclusion, said as what it is and
          // opening on the form filled in from it, else the step of the process this status is
          // waiting on, else nothing and the moves alone. Nothing is written until Apply.
          primary: waiting
            ? {
              label: concluded?.label || 'Read it and apply',
              run:   'openTriage',
              arg:   'recommendation',
              title: 'What the agent concluded: opens with the form filled in from it, and nothing is written to the ticket until you apply it',
            }
            : (step ? { label: `${ TRIAGE_ACTIONS[step].label } it`, run: JIRA_STEP_RUN[step] } : null),
          tools: [
            { label: 'Triage it', run: 'openTriage' },
            ...moves,
          ],
        });
      }

      // Only what makes sense now (the person, 2026-11-29): no Restart CI over a passing CI, no Merge before it can merge.
      return withDelete(applicableAction(stageAction(s, stage, this.issue, docsWorkIssueOf(this.workspace), this.actionFacts.docsPr, this.prDetail ? this.actionFacts : null), this.actionFacts));
    },
  },

  watch: {
    /** What the agent said of a bump is My Work's to read, which may not be open. */
    bump: {
      immediate: true,
      handler(now, was) {
        if (now && !was) {
          readBumpReviews();
        }
      },
    },

    /** Hold a previously-live conversation mounted across a transient alive drop (e.g. state-api restart). */
    conversations(list) {
      const seen = this._seenAlive || (this._seenAlive = {});
      const timers = this._recentLiveTimers || (this._recentLiveTimers = {});

      for (const c of (list || [])) {
        if (!c?.id) {
          continue;
        }
        if (!c.alive && seen[c.id] && !this.keptChats[c.id] && this.keepsChat(c)) {
          this.keptChats = { ...this.keptChats, [c.id]: true };
        }
        if (c.alive) {
          seen[c.id] = true;
          if (timers[c.id]) {
            clearTimeout(timers[c.id]);
            delete timers[c.id];
          }
          if (this.recentLive[c.id]) {
            const next = { ...this.recentLive };

            delete next[c.id];
            this.recentLive = next;
          }
        } else if (seen[c.id] && !this.resting[c.id] && this.stopping !== c.id && !timers[c.id]) {
          this.recentLive = { ...this.recentLive, [c.id]: true };
          timers[c.id] = setTimeout(() => {
            delete timers[c.id];
            delete seen[c.id];
            if (this.recentLive[c.id]) {
              const next = { ...this.recentLive };

              delete next[c.id];
              this.recentLive = next;
            }
          }, REATTACH_GRACE_MS);
        }
      }
    },

    /** The window on a discussion: what it is about is read for its top (loadWindowAnchor). */
    windowDiscussion() {
      this.loadWindowAnchor();
    },

    /** Reset and restore the remembered conversation tab if this rail instance switches workspaces. */
    'workspace.name'(name) {
      this.liveShown = name ? readKept(`conversation.${ name }`) : '';
      this.currentConversation = '';
    },

    /** The conversation picked, kept for this workspace in this browser, so a reload comes back to it. */
    currentConversation(id) {
      if (id && this.workspace?.name) {
        writeKept(`conversation.${ this.workspace.name }`, id);
      }
    },

    // ── The view open over the page, across a reload (page-memory.mjs) ──
    // Kept for this tab and this workspace, and read once on mount: a refresh opens again the
    // view that was open (The change, the pull request, the browser, a share), and closing it
    // forgets it. What each view shows inside is its own to keep.
    modal(name) {
      if (this.workspace?.name) {
        writeKept(`modal.${ this.workspace.name }`, name || '', 'session');
      }
      if (!name) {
        this.modalInstant = false;
      }
      // Back from a pull request view opened on its own: the rest of the workspace now, drawn and read.
      if (!name && this.prOnly) {
        this.prOnly = false;
        this.startRest();
        this.$emit('rest');
      }
      // The pull request view's place goes with it: one it has not yet gone to is not for another view.
      if (name !== 'pr') {
        this.prFocus = '';
      }
    },
    // Where the pull request view is to open, until it has gone there (it says so: `update:focus`).
    prFocus(key) {
      if (this.workspace?.name) {
        writeKept(`pr-focus.${ this.workspace.name }`, key || '', 'session');
      }
    },
    // The approvals' dialog, open or not ("Approved by …"): a reload opens it again, read fresh.
    approvalOpen(open) {
      if (this.workspace?.name) {
        writeKept(`approval-open.${ this.workspace.name }`, open ? '1' : '', 'session');
      }
    },
    'status.pr': {
      immediate: true,
      handler(pr) {
        if (pr && this.approvalAgain) {
          this.approvalAgain = false;
          this.openApproval();
        }
      },
    },
    // A view an address asked for (workspace-link.mjs), opened once what it names has arrived.
    linkProgress() {
      this.followLink();
    },
    // A question answered (its conversation no longer waiting): its highlight goes with it.
    unread(now, was) {
      const el = attended();
      const id = el?.closest?.('[data-conversation]')?.getAttribute('data-conversation') || el?.getAttribute?.('data-landed-conversation');

      if (id && was[id] && !now[id]) {
        clearAttention();
      }
    },
    // A host's link changed while it is open (the workspace modal pressed again): land there too.
    link(now, was) {
      if (now && JSON.stringify(now) !== JSON.stringify(was)) {
        this.takeLink();
      }
    },
    // ── end of the kept view ──

    /** An approval with words: read them once, for the approval chip's title. */
    /** Red CI on a head not read yet: what dev-api makes of it, once (it reads each job's log). */
    ciKey: {
      immediate: true,
      handler(key) {
        if (!key || this.ciRead?.key === key) {
          return;
        }
        this.ciRead = { key, verdict: null };
        ciVerdict(this.status.pr, this.repo).then((verdict) => {
          if (this.ciRead?.key === key) {
            this.ciRead = { key, verdict };
          }
        }).catch(() => {});
      },
    },

    approvalSaid: {
      immediate: true,
      handler(said) {
        const pr = this.status?.pr;
        const key = `${ this.repo }#${ pr }`;

        if (!said || !pr || this.approvalNotes?.key === key) {
          return;
        }
        this.approvalNotes = { key, notes: [] };
        approvalsOf(pr, this.repo).then((notes) => {
          if (this.approvalNotes?.key === key) {
            this.approvalNotes = { key, notes, read: true };
          }
        }).catch(() => {});
      },
    },

    /** A stage that moved on is what the page is for; follow it unless a past one is open. */
    'status.stage'(now, before) {
      if (before && now !== before && !this.lookingBack) {
        this.viewing = '';
        this.refreshEvidence();
      }
    },

    /**
     * An agent that has just stopped working may have opened a PR or sent a review this second;
     * rather than wait for the clock, ask now. The short wait lets GitHub reflect what it did.
     */
    'status.agent'(now, before) {
      if (before === 'working' && now !== 'working') {
        forgetBranch(this.workspace.name);
        clearTimeout(this.agentSettleTimer);
        this.agentSettleTimer = setTimeout(() => this.refreshStatus(true), 2500);
      }
    },

    evidence() {
      this.$nextTick(() => this.watchMedia());
    },

    /** The person's agent is up again: what could not be asked of it meanwhile is. */
    'agentNow.agent.state'(state, was) {
      if (state !== 'running' || !was || !this.restStarted || this.isViewer) {
        return;
      }
      if (this.error && this.error === this.agentError) {
        this.error = '';
      }
      if (!this.listWaits) {
        this.conversationsRead = this.conversationsRead === 'failed' ? '' : this.conversationsRead;
        this.loadConversations();
      }
      this.refreshLive();
    },

    /** A workspace whose record arrives with its repository later still reads from the right one. */
    'workspace.repo'(repo) {
      noteRepo(this.workspace.name, repo);
    },
  },

  mounted() {
    githubLogin().then((login) => {
      this.ghLogin = login;
    });
    this.stopReadMarks = onReadMarks(({ discussions, since }) => {
      this.readMarks = discussions || {};
      this.readSince = since;
    });
    this.stopConvRows = onConversations((answer) => {
      const name = this.workspace?.name || '';

      this.convRows = Object.fromEntries((answer?.conversations || []).filter((c) => c?.workspace === name).map((c) => [c.id, c]));
    });
    // The view that was open over this workspace before a reload, open again (see the `modal` watcher).
    this.modal = this.mayOpen(readKept(`modal.${ this.workspace?.name || '' }`, 'session'));
    this.prFocus = this.modal === 'pr' ? readKept(`pr-focus.${ this.workspace?.name || '' }`, 'session') : '';
    // An address that names a view opens it over the kept one (workspace-link.mjs).
    this.takeLink();
    this.modalInstant = !!this.modal;
    // A link that did not open the pull request view leaves nothing to wait for.
    this.prOnly = this.prOnly && this.modal === 'pr';
    if (readKept(`approval-open.${ this.workspace?.name || '' }`, 'session')) {
      // Now if the status already says which pull request, else once it does: openApproval reads that one.
      if (this.status?.pr) {
        this.openApproval();
      } else {
        this.approvalAgain = true;
      }
    }
    // Which CLI this person holds conversations with, for the split button's plain press. The
    // same preference the drawer reads, so the + means the same thing in both places.
    readPrefs().then((prefs) => {
      this.defaultCli = prefs.cli || '';
      this.closedMarks = prefs.closedConversations || {};
      this.discussionPrefs = prefs.discussions || {};
    }).catch(() => undefined).finally(() => {
      this.prefsRead = true;
    });
    // Closed or opened again in another tab or on another device: the person's preferences are pushed to every tab.
    this.stopClosedMarks = onPrefs((prefs) => {
      this.closedMarks = prefs?.closedConversations || {};
      this.discussionPrefs = prefs?.discussions || {};
    });
    this.load();
    // The agent's state for this workspace's bodies; a preview draws its own (multi-user phase 3).
    readAgent().catch(() => undefined);
    this.timers = [
      // The agents every fifteen seconds; GitHub every five minutes and after an action - not
      // on every tick, which overlapped itself on a big PR.
      everyWhileShown(() => this.refreshStatus(false), STATUS_MS),
    ];
    /*
     * GitHub arrives rather than being asked for. dev-api's store holds this workspace's pull
     * request and issue and pushes them the moment either moves (github-store.ts), and derives
     * the stage from the same copy and pushes that too - so the two-minute "read GitHub again"
     * this used to run is gone, and a review posted elsewhere shows here within seconds.
     */
    this.stopStatusPush = watch('/workspaces/status', () => setTimeout(() => this.refreshStatus(false), 0), { every: STATUS_MS });
    if (!this.prOnly) {
      this.startRest();
    }
  },

  beforeUnmount() {
    this.stopClosedMarks?.();
    this.stopReadMarks?.();
    this.stopConvRows?.();
    this.stopVisitWait?.();
    this.stopPopouts?.();
    this.stopPr?.();
    this.stopStatusPush?.();
    this.stopSetup?.();
    this.stopGithub.forEach((stop) => stop());
    // Each is everyWhileShown's stop: only while the tab is seen.
    this.timers.forEach((stop) => stop());
    this.stopEvidenceBeat?.();
    clearTimeout(this.evidenceRetryTimer);
    clearTimeout(this.settleTimer);
    clearTimeout(this.agentSettleTimer);
    clearTimeout(this.linkTimer);
    if (this._recentLiveTimers) {
      Object.values(this._recentLiveTimers).forEach((t) => clearTimeout(t));
      this._recentLiveTimers = {};
    }
    this.sweepInline(true);
  },

  /*
   * A body is v-html, and a re-render that changes it replaces the players mounted inside it:
   * those are their own small apps, so each is unmounted here, which is what gives back the copy
   * of the file a player may have read into the page (VideoPlayer's object URL).
   */
  updated() {
    this.sweepInline();
  },

  methods: {
    /**
     * Everything but the status, which the pull request view reads its stage's verdict and actions from: the
     * conversations and their panes, dev-api's setup of the workspace, the column and its beat. At mount, or once a
     * pull request view opened on its own (`prOnly`) has closed.
     */
    startRest() {
      if (this.restStarted) {
        return;
      }
      this.restStarted = true;
      if (this.statusRead) {
        this.readColumn();
      }
      this.openConversations();
      this.refreshLive();
      // Which panes are up, on the same beat as the status: the panel under the action bar
      // appears and goes on its own as agents start and stop.
      this.timers.push(everyWhileShown(() => this.refreshLive(), STATUS_MS));
      // dev-api's setup of this workspace: a conversation it is still starting is not started here,
      // and one it has just started shows up in the strip.
      this.stopSetup = watchSetup(this.workspace.name, (setup) => {
        const started = (setup?.conversations || []).filter((c) => c.startedAt).length;
        const before = (this.setup?.conversations || []).filter((c) => c.startedAt).length;

        this.setup = setup;
        if (started !== before) {
          this.loadConversations().catch(() => {});
        }
      });
      this.$watch(() => [this.status?.pr || 0, this.repo], () => {
        this.watchGithub();
        this.holdPrFrames();
      }, { immediate: true });
      // The column carries the one read on this page that is still an exec on a beat, the branch, so
      // it rests while nobody can see it and catches up once on their return.
      this.stopEvidenceBeat = everyWhileShown(() => this.refreshEvidence(), EVIDENCE_MS);
      // A way out of a comment, for the parts of one that do not fit: a table or a fenced block
      // wider than the column gets a button that opens it over the page. One watcher over the
      // page, so the evidence modal's comments are covered as they are drawn. See md-popout.mjs.
      this.stopPopouts = watchPopouts(this.$el);
    },

    /*
     * Opening the sheet puts an entry in history, so the phone's own back gesture closes it.
     *
     * Without that, Android's back button and iOS's edge swipe leave the page entirely - from
     * a sheet, which is the one surface where back obviously means "out of this". And they
     * would leave by a path that never runs the close handler, which used to be the only thing
     * that released the scroll lock. A page that renders perfectly and will not move, with no
     * scrollbar to hint why, is the same class of fault as the one this sheet was built to fix.
     */
    /** One place the phone card's menu lands, so the row and the desktop tab do the same things. */
    conversationAction(conversation, what) {
      if (what === 'rename') {
        this.phoneRenaming = conversation.id;
        this.phoneRenameDraft = conversation.title || '';
        this.$nextTick(() => {
          const box = this.$refs.phoneRenameInput;

          (Array.isArray(box) ? box[0] : box)?.focus();
        });

        return;
      }
      if (what === 'fork') {
        this.forkLive(conversation);

        return;
      }
      if (what === 'close') {
        this.closeLive(conversation);

        return;
      }
      if (what === 'stop') {
        this.stopLive(conversation);

        return;
      }
      this.openPhoneChat(conversation);
    },

    /** A conversation's accessible name: its title, and what it needs from the person. */
    conversationSaid(c) {
      const needs = this.unread[c.id];

      return `${ c.title || 'Conversation' }${ needs === 'question' ? ', asking you a question' : needs ? ', unread reply' : '' }`;
    },

    /** What a phone's row says of its conversation, in the words a discussion's button uses (discussion-button.mjs), or null. */
    phoneMark(c) {
      const needs = this.unread[c.id];

      if (needs === 'question') {
        return { label: 'Needs you', tone: 'asking' };
      }
      if (c.agent === 'working') {
        return { label: 'Working', tone: 'working' };
      }
      if (needs) {
        return { label: 'New reply', tone: 'accent' };
      }

      return conversationLine(c.id) ? { label: ROOM_RUN, tone: 'waiting' } : null;
    },

    /** A phone row's menu: the desktop tab's set, Stop the agent only while it runs. */
    phoneActions(conversation) {
      return this.CONVERSATION_ACTIONS.filter((a) => a.id !== 'stop' || this.agentRunning(conversation));
    },

    async savePhoneRename(conversation) {
      const title = this.phoneRenameDraft.trim();

      this.phoneRenaming = '';
      if (title && title !== conversation.title) {
        await this.renameLive(conversation, title);
      }
    },

    /** On a phone, a conversation opens in the conversation dialog (ConversationModal), which keeps its history entry. */
    openPhoneChat(conversation) {
      this.phoneChat = conversation.id;
      writeKept(`phone-chat.${ this.workspace.name }`, conversation.id, 'session');
    },

    /** Its dialog went: back, ×, Escape, or another conversation took its place. */
    closePhoneChat() {
      this.phoneChat = '';
      writeKept(`phone-chat.${ this.workspace.name }`, '', 'session');
    },

    /** The rail's own row shape, as the shared code view takes it. See components/code/rows.ts. */
    fromRailRows,

    ago,
    agentLabel,
    displayTone,

    async load() {
      // The repository first: every read below asks repoOf, and on a page loaded straight onto
      // this workspace the sidebar has not told it anything yet, so it was rancher/dashboard.
      noteRepo(this.workspace.name, this.workspace.repo);
      // What the sidebar last read is drawn now, or what the name alone says - the kind, the
      // steps, the links - and the fresh read lands behind it. The page is never blank for
      // GitHub's sake.
      this.provisional = provisionalStatus(this.workspace.name);
      this.loading = false;
      this.columnRead = false;
      this.statusRead = false;
      if (!this.prOnly) {
        this.refreshEvidence();
      }
      // ── workspace design ── prepare (and what a read deferred) once a person is here, never for a capture.
      this.stopVisitWait?.();
      this.stopVisitWait = pageVisit().onVisit(() => this.onVisited());
      await this.refreshStatus();
      this.statusRead = true;
      // Behind a pull request view opened on its own, the column waits for it to close (startRest).
      if (!this.prOnly) {
        await this.readColumn();
      }
    },

    /** The column's read after the status's, and the dev server's state: the page's, not the pull request view's. */
    async readColumn() {
      await this.refreshEvidence();
      this.columnRead = true;
      this.readDevServer();
    },

    /**
     * A press inside a rendered body.
     *
     * Two things can be pressed in there: an image, which opens the viewer, and - in the pull
     * request's own description - a task box. The box is handled here because ticking one means
     * rewriting the description and PUTting it back: the rendered HTML is a picture of the
     * markdown, so the Nth box maps to the Nth bracket in the source (pr-body.mjs).
     */
    async onBodyClick(event, item) {
      const box = event.target?.closest?.('input[type="checkbox"][data-task]');

      if (!box || !item?.taskBody || !item.pr) {
        this.openShot(event);

        return;
      }
      /*
       * The tick the browser has drawn is the one meant, and it stays.
       *
       * This put the box back, wrote, and then re-read the whole column - the report, the branch,
       * the recordings and the pull request - before the box could move; and the pull request was
       * answered from a copy held for twenty-five seconds, taken before the write, so the box came
       * back unticked and stayed so until that copy aged out. A press made meanwhile was dropped.
       *
       * Now the description changes here and in the held copy at once (`amendPrBody`, so a refresh
       * draws it ticked too), and the writes go one after another behind it, each against the
       * description as GitHub has it at that moment and as a state, not a flip (`setTask`): an edit
       * made elsewhere is not put back, and a box somebody else ticked in between stays ticked. A
       * press whose box is no longer the Nth there is refused. A refused write puts its box back and
       * says so.
       */
      const n = Number(box.getAttribute('data-task'));
      const want = !!box.checked;
      const { label } = taskPositions(item.taskBody)[n] || {};
      const settle = (body) => {
        item.taskBody = body;
        item.text = body;
        amendPrBody(item.pr, body, item.repo);
      };

      settle(setTask(item.taskBody, n, want));
      box.setAttribute('aria-busy', 'true');
      this.reviewerError = '';
      this.taskWrites = (this.taskWrites || Promise.resolve()).then(async() => {
        try {
          await describePr(item.repo, item.pr, { body: setTask(await prBodyNow(item.repo, item.pr), n, want, label) });
        } catch (e) {
          settle(setTask(item.taskBody, n, !want));
          box.checked = !want;
          this.reviewerError = `The box could not be ${ want ? 'ticked' : 'unticked' }: ${ e.message || e }`;
        } finally {
          box.removeAttribute('aria-busy');
        }
      });
    },

    /**
     * Add reviewer, from the Draft PR stage's tools: the pull request view, landed on its reviewers strip,
     * whose picker is the one editor of reviewers (pr-modal design 4.4). The strip says task-done itself.
     */
    openAddReviewer() {
      if (!this.status?.pr) {
        throw new Error('There is no PR to add a reviewer to yet.');
      }
      this.modal = 'pr';
      this.prFocus = 'reviewers';
    },

    /**
     * Out of draft, from the reviewers block.
     *
     * `markReady` already exists for the step button and does the whole of it - the mark, the
     * notice and the settle - so this is only what a button inside the column needs around it:
     * something to disable while it runs, and somewhere for the failure to be read.
     */
    async readyForReview() {
      this.readying = true;
      this.reviewerError = '';
      try {
        await this.markReady();
      } catch (e) {
        this.reviewerError = `It could not be marked ready: ${ e.message || e }`;
      } finally {
        this.readying = false;
      }
    },

    /** What the workspace's dev server is doing, for the button and the automatic stop. */
    async readDevServer() {
      if (!this.workspace?.name) {
        return;
      }
      // A leased workspace has no server of its own to ask about: what it has is tools, and
      // WorkspaceTools reads and releases those on its own.
      if (this.leased || this.viewsOnly()) {
        return;
      }
      this.devServer = await devServerState(this.workspace.name).catch(() => ({ running: false, paused: false }));
      await this.stopForStage();
    },

    /**
     * Stop the dev server for a stage that cannot use it.
     *
     * A fix whose PR is up is waiting on a person, not on a page: there is nothing to look at
     * in a dev server until somebody comes back with a comment, and a webpack holding two
     * gigabytes in the meantime is the most expensive idle thing on the node. The same is true
     * once the work is merged. Done once per visit, and never for a stage where the server is
     * the point - assessing, coding, reading a draft, answering feedback, or any review, where
     * the reviewer may well want the app in front of them.
     */
    async stopForStage() {
      // ── workspace design ── a stop is a write: not until a person is here.
      if (!pageVisit().visited()) {
        this.stopDeferred = true;

        return;
      }
      // Never twice in one visit.
      if (this.autoStopped || !this.devServer.running || !this.idleStage) {
        return;
      }
      this.autoStopped = true;
      try {
        await stopDevServer(this.workspace.name);
        this.devServer = { running: false, paused: true };
        this.notice = 'The dev server is stopped while this waits on a reviewer.';
      } catch (e) {
        console.debug(`[rail] stopping the dev server: ${ e?.message || e }`); // eslint-disable-line no-console
      }
    },

    /**
     * Make sure this workspace can be worked in, once per visit, behind the page.
     *
     * A workspace made for an issue that had one before starts on whatever its old tree left
     * on the node, and nothing else asks for the seed until somebody starts a conversation -
     * so a workspace with a conversation already in it (inherited from the one before) had no
     * `bin/dev-shell` and every command in it failed on a missing file. Asked for here
     * instead, where opening the workspace is the thing that happens first.
     *
     * Free when the workspace's stamp says everything is in place, and never in the way: it does
     * not block the draw, and a failure is a line in the page rather than an empty page.
     */
    // ── workspace design ──
    /**
     * A person is here (visit-gate.mjs): the writes the page held back go now. Preparing the
     * workspace (which starts its pod), asking dev-api to read GitHub again, the seen mark and the
     * stop of an idle dev server each waited, so a capture or an agent's tab never makes them.
     */
    onVisited() {
      this.ensureTunnel();
      if (this.statusDeferred) {
        this.statusDeferred = false;
        this.refreshStatus(true);
      }
      if (this.seenDeferred && this.workspace?.name) {
        this.seenDeferred = false;
        markSeen(this.workspace.name);
      }
      if (this.stopDeferred) {
        this.stopDeferred = false;
        this.stopForStage();
      }
    },
    // ── end workspace design ──

    /**
     * Shared with someone who may only look: dev-api refuses them its writes and Rancher every command in its pod, so
     * none of it is asked for or offered (V74). An administrator has rights of their own, and their page stays as it was.
     */
    viewsOnly() {
      return this.isViewer && adminHold.admin !== true;
    },

    /** A view by name, or '' for one that is read out of the workspace's pod by someone who may not. */
    mayOpen(name) {
      return ['review', 'browser', 'share'].includes(name) && this.viewsOnly() ? '' : name;
    },

    async ensureTunnel() {
      if (this.tunnelChecked || !this.workspace?.name || this.viewsOnly()) {
        return;
      }
      this.tunnelChecked = true;
      try {
        await prepareWorkspaceNow(this.workspace.name);
      } catch (e) {
        console.debug(`[rail] workspace setup: ${ e?.message || e }`); // eslint-disable-line no-console
      }
    },

    /**
     * Say what went wrong, in the register it deserves.
     *
     * "no endpoints available for service dev-api" is what the cluster says for the half minute
     * after the in-cluster API is replaced, which happens on the first page load after this
     * extension is updated. Nothing is broken and nothing needs doing, so it does not get the
     * red banner an actual failure gets.
     */
    noteError(e) {
      const message = e?.message || String(e);

      // An agent that did not come up says so where the conversations are, with its Try again (agentAway).
      if (e?.agentDown) {
        this.agentError = message;
        if (this.agentAway) {
          return;
        }
      }
      if (/no endpoints available for service/i.test(message)) {
        this.error = 'The in-cluster API is restarting after an update. This page picks itself up in a moment.';
        this.errorTone = 'warning';

        return;
      }
      this.error = message;
      this.errorTone = 'error';
    },

    /**
     * The stage read again, after dev-api has read GitHub when that is `asked`. One read at a time: one asked for
     * while another runs follows it, since what it is asked about (a review just sent) is newer than that read.
     */
    refreshStatus(asked = true) {
      // ── workspace design ── dev-api's read of GitHub is a write (status/refresh): a visit's, not a capture's.
      const mine = asked && !this.viewsOnly();
      const github = mine && pageVisit().visited();

      if (mine && !github) {
        this.statusDeferred = true;
      }
      if (this.statusReading) {
        if (github && !this.statusNext) {
          this.statusNext = this.statusReading.then(() => {
            this.statusNext = null;

            return this.refreshStatus(true);
          });
        }

        return this.statusNext || this.statusReading;
      }
      this.statusReading = this.readStatus(github);

      return this.statusReading;
    },

    async readStatus(github) {
      const t0 = Date.now();

      // Into the store, which `status` is read from: nothing is copied back here, and a stage
      // that moved - by this read, a push or the sidebar's poll - is followed by the watchers
      // on `status.stage` and `status.agent`. It does not throw: a dev-api that is away is said
      // under the stage (staleLine).
      await readStatusNow(this.workspace.name, github);
      this.statusReading = null;
      console.debug(`[rail] status ${ this.status?.stage } in ${ Date.now() - t0 } ms (github=${ github })`); // eslint-disable-line no-console
      // Only "the API is restarting" goes by itself. What an action said stands until the next action.
      if (github && this.errorTone === 'warning' && !statusNote(this.status).error) {
        this.error = '';
      }
      this.loadConversations();
    },

    /**
     * @param {boolean} shrinkable Allow the rebuild to be smaller than what is drawn.
     *
     * The guards below never let a refresh replace the column with fewer sections, because a
     * read whose source was briefly away composes fewer of them and would empty the column
     * under whoever is reading it. After an action that takes a section away (a triage step's
     * conclusion applied to the ticket) fewer is the truth, once every source has answered.
     */
    async refreshEvidence(shrinkable = false) {
      // A workspace with no stages reads its column all the same, as stage '' (see compose).
      if (!this.status || (!this.shown && this.steps.length)) {
        return;
      }
      // Open and on screen is seen: what is on the pull request now is on this page. A tab in the
      // background is not somebody reading it.
      if (this.workspace?.name && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        // ── workspace design ── the seen mark is a prefs PATCH: only on a person's visit.
        if (pageVisit().visited()) {
          markSeen(this.workspace.name);
        } else {
          this.seenDeferred = true;
        }
      }
      // Every call is a new read; an older one still in flight lands and is ignored. So a step
      // clicked during a read gets its own read at once rather than waiting the read out.
      const seq = ++this.readSeq;
      const stage = this.shown;
      const current = () => seq === this.readSeq && this.shown === stage;

      this.reading = true;
      try {
        const fresh = this.evidenceStage !== stage;
        // Which of the reads threw, filled in by the read itself.
        const out = { failed: {} };

        const sections = await gatherEvidence(this.workspace.name, this.status, stage, (partial) => {
          console.debug(`[rail] evidence ${ seq } ${ stage } partial: ${ partial.map((s) => s.title).join(' | ') } current=${ current() }`); // eslint-disable-line no-console
          // A refresh of the stage already on the page never shows less than it had: the
          // column would empty and regrow every minute under whoever is reading it. That holds
          // for a shrinkable read too - its half-read partials are not the deletion it was asked
          // to show, and letting them through dropped the section a modal was open on, so the
          // Conversation modal closed and reopened under Send it. Only the finished read shrinks.
          if (current() && (fresh || partial.length >= this.evidence.length)) {
            this.evidence = partial;
            this.evidenceStage = stage;
          }
        }, out, this.issue, !this.viewsOnly());
        // A section that says it could not be read is asked for again in a few seconds, a
        // few times: the usual cause is the in-cluster API restarting, which is a minute.
        const failed = Object.values(out.failed || {}).some(Boolean) || sections.some((x) => x.title === 'The pull request could not be read');

        // The same rule the partials follow, which this line used to skip - and skipping it is
        // what made the recordings vanish mid-read: a read whose source was
        // away composes fewer sections, and this wrote those over the ones being read. A stage
        // already on the page is never replaced by less than it has; the failed read is tried
        // again below, and the fuller answer lands then. Not `!failed`, deliberately: a PR that
        // stays unreadable would freeze the column on its first draw for as long as it is open.
        if (current() && (fresh || (shrinkable && !failed) || sections.length >= this.evidence.length)) {
          this.evidence = sections;
          this.evidenceStage = stage;
        }

        clearTimeout(this.evidenceRetryTimer);
        if (failed && this.evidenceRetry < 5) {
          this.evidenceRetry++;
          this.evidenceRetryTimer = setTimeout(() => this.refreshEvidence(shrinkable), 4000 * this.evidenceRetry);
        } else if (!failed) {
          this.evidenceRetry = 0;
        }
      } catch (e) {
        if (current()) {
          this.noteError(e);
        }
      } finally {
        if (seq === this.readSeq) {
          this.reading = false;
          // A push that came while this read was on its way may be newer than what it composed.
          if (this.prPending) {
            const d = this.prPending;

            this.prPending = null;
            this.prPushed(d);
          }
        }
      }
    },

    /*
     * Any stage, ahead as well as behind: the column shows what that stage would show, and its own
     * buttons. Ahead was refused, so a review's pass could not be opened until the agent had
     * moved the stage there itself.
     */
    look(step) {
      this.viewing = step.key === this.current ? '' : step.key;
      this.evidence = [];
      this.evidenceStage = '';
      this.refreshEvidence();
    },

    backToNow() {
      this.viewing = '';
      this.evidence = [];
      this.evidenceStage = '';
      this.refreshEvidence();
    },

    /**
     * Set the stage by hand when the heuristics have it wrong. It holds against the agent-state
     * guesses and against the GitHub facts it was chosen over, and is superseded only when a new
     * one comes (the PR merges, a real one opens, a review goes out, the developer answers) - so a
     * correction sticks without freezing the work in place.
     *
     * dev-api stores the choice, runs its tick and answers the status, which lands in the store
     * `status` is read from; nothing is read again here, so no GitHub read follows a click.
     */
    async chooseStage(key) {
      this.stagePicker = false;
      if (key === this.current && this.manual) {
        return;
      }
      try {
        await setManualStage(this.workspace.name, key);
      } catch (e) {
        this.noteError(e);
      }
    },

    /** Hand the stage back to the automatic heuristics: what they say now shows at once. */
    async stageToAuto() {
      try {
        await clearManualStage(this.workspace.name);
      } catch (e) {
        this.noteError(e);
      }
    },

    /** An edit made in the viewer, written back to the file it was opened from. */
    saveShot(text, was) {
      return saveArtifact(this.workspace.name, this.shot.path, text, was);
    },

    /**
     * A click on a screenshot inside a rendered body: open it in the viewer.
     *
     * Delegated, because the bodies are markdown rendered to HTML and their images are not
     * this template's elements. Only images: a click anywhere else in a report is a click on
     * text, and a link is still a link.
     */
    openShot(event) {
      const fill = event?.target?.closest?.('[data-fill]');

      if (fill) {
        event.preventDefault();
        event.stopPropagation();
        this.openFill(fill.closest('.md-body') || fill.parentElement);

        return;
      }
      // A recording is a still in the body (videoFrame in workspace-rail.ts). A press plays it
      // where it is, in the one player, so two in a finding can play at once; once it is playing,
      // a press is on its own controls and is left to them.
      const frame = event?.target?.closest?.('[data-video]');

      if (frame) {
        if (!frame.classList.contains('md-video--inline')) {
          event.preventDefault();
          this.playInline(frame);
        }

        return;
      }
      const img = event?.target;

      if (!img || img.tagName !== 'IMG' || !img.src || img.closest('a')) {
        return;
      }
      event.preventDefault();
      // The caption rides on the element: a body is `v-html`, so by the time this runs the only
      // thing it has is the image that was clicked. See placeAttached in workspace-rail.ts.
      this.shot = { src: img.src, name: img.alt || 'screenshot', caption: img.dataset?.caption || '' };
    },

    /**
     * Swap a recording's still for the player, playing, in the same place.
     *
     * VideoPlayer is mounted as an app of its own into the body's HTML, because a v-html body
     * cannot hold a component; `inlinePlayers` keeps each so it can be unmounted (sweepInline).
     */
    playInline(frame) {
      const holder = document.createElement('span');

      holder.className = 'md-video__player';
      frame.querySelector(':scope > video')?.remove();
      frame.querySelector(':scope > .md-video__play')?.remove();
      frame.prepend(holder);
      frame.classList.add('md-video--inline');
      frame.removeAttribute('role');
      frame.removeAttribute('tabindex');
      frame.removeAttribute('title');

      const app = createApp(VideoPlayer, { src: frame.dataset.video, autoplay: true });

      app.mount(holder);
      (this.inlinePlayers ||= []).push({ app, holder });
    },

    /** Unmount the inline players whose body has been replaced, or all of them. */
    sweepInline(all = false) {
      if (!this.inlinePlayers?.length) {
        return;
      }
      this.inlinePlayers = this.inlinePlayers.filter(({ app, holder }) => {
        if (!all && holder.isConnected) {
          return true;
        }
        app.unmount();

        return false;
      });
    },

    /** Fill screen: every recording in this body, side by side, playing together. */
    openFill(body) {
      const videos = [...(body?.querySelectorAll?.('[data-video]') || [])].map((frame) => ({
        src: frame.dataset.video, name: frame.dataset.name || 'recording', caption: frame.dataset.caption || '',
      }));

      if (!videos.length) {
        return;
      }
      // The ones playing in the body stop, so the same recording is not heard twice.
      for (const video of body.querySelectorAll('.md-video--inline video')) {
        video.pause();
      }
      this.fill = { title: videos.length === 1 ? videos[0].name : `${ videos.length } recordings, side by side`, videos };
    },

    /** Both from the start at once, or both stopped. */
    fillPlay(together) {
      for (const video of this.$refs.fillGrid?.querySelectorAll('video') || []) {
        if (together) {
          video.currentTime = 0;
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      }
    },

    async run(action) {
      if (!action || this.busy) {
        return;
      }
      this.error = '';
      this.notice = '';
      this.done = null;
      this.busy = action.run;
      try {
        // `false` is a question answered no, or a press that was refused: nothing was done, so nothing says Done.
        if (await this[action.run](action.arg) !== false) {
          this.finished(action.run);
        }
      } catch (e) {
        this.noteError(e);
      } finally {
        this.busy = '';
      }
    },

    /**
     * An action finished without an error: its button says so for a few seconds, with what it did as
     * the button's title, instead of an info banner over the page.
     */
    finished(key) {
      if (this.error) {
        return;
      }
      this.done = { key, text: this.notice };
      clearTimeout(this.doneTimer);
      this.doneTimer = setTimeout(() => {
        this.done = null;
      }, 4000);
    },

    /** "Sent" when the action handed something to an agent, else "Done". */
    doneLabel() {
      return /\bsent to\b/i.test(this.done?.text || '') ? 'Sent' : 'Done';
    },

    // ── Deep links: a view named in the address (workspace-link.mjs), for buttons elsewhere such as My Work's ──

    /**
     * Read `?open=` and `?focus=` once, on arrival: a view by name opens now (and the kept view's
     * watchers keep it for a reload); a section or a conversation opens when it has arrived. Taken off
     * the address either way, so a reload or a link copied from here does not open it again.
     */
    takeLink() {
      const given = this.link || null;
      const link = linkOf(given || this.$route?.query);

      // Members is the host's to open: it needs nothing of what is drawn here.
      if (!link || link.members) {
        return;
      }
      if (link.modal) {
        this.modal = this.mayOpen(link.modal);
        this.prFocus = link.prFocus || '';
      } else {
        this.linkWant = link;
        this.linkUntil = 0;
        this.followLink();
      }
      // A host's link is the host's to keep; only the page's own address is taken off, so a reload does not reopen it.
      if (given || this.embedded) {
        return;
      }
      const query = { ...this.$route.query };

      delete query.open;
      delete query.focus;
      delete query.tab;
      this.$router.replace({ query, hash: this.$route.hash }).catch(() => {});
    },

    /** The wait for what a link names starts with the column's first read, not with the page. */
    startLinkClock() {
      if (this.linkUntil || !this.linkWant) {
        return;
      }
      if (!(this.evidence.length || this.railConversations.length || (this.readSeq > 0 && !this.reading))) {
        return;
      }
      this.linkUntil = Date.now() + LINK_WAIT_MS;
      clearTimeout(this.linkTimer);
      this.linkTimer = setTimeout(() => this.followLink(), LINK_WAIT_MS + 50);
    },

    /** Open what a pending link names, if it is here; once its wait is over, the nearest thing there is. */
    followLink() {
      const want = this.linkWant;

      if (!want) {
        return;
      }
      this.startLinkClock();
      const late = !!this.linkUntil && Date.now() >= this.linkUntil;

      if (want.section) {
        const section = this.evidence.find((e) => e.id === want.section);
        // Once the column's read has finished, so what it says (its count) is said once and right.
        const ready = section && !this.reading;
        // Not at this stage: the column has read it on a fresh status and the section is not there. A
        // column that could not read the pull request does not know yet, so that one waits out the clock.
        const absent = !section && ((this.columnRead && !this.reading && !this.evidence.some((e) => e.id === 'pr-unread')) || late);

        if (absent && this.status?.pr) {
          // The pull request view holds the same drafts, threads, findings and commits, so the link lands
          // there at once rather than waiting LINK_WAIT_MS for a section this stage never draws.
          this.linkWant = null;
          this.modal = 'pr';
          this.prFocus = sectionFallback(want.section, want.focus);
          // Said in the view's own live region, once it is drawn.
          this.$nextTick(() => setTimeout(() => announce(SECTION_FALLBACK_SAID), 300));

          return;
        }
        if (ready || late) {
          this.linkWant = null;
          if (section) {
            this.openCameBack(section);
            announce(sectionTitle(section));
          }
        }

        return;
      }
      const named = ['asking', 'stopped', 'newest'].includes(want.conversation) ? '' : want.conversation;
      const found = named && this.conversations.find((c) => c.id === named);

      // A conversation that is not one of the strip's (a discussion) is landed on itself, whatever the stage: beside
      // its finding or thread when that is on this page, else on its own (conversation-unread.md §3).
      if (found && !this.railConversations.some((c) => c.id === named)) {
        // Whether it lands in the pull request view is the status's to say, and which comment it is about the title's or
        // the person's entries': both waited for, until the link's wait is over.
        if ((!this.status || !this.prefsRead) && !late) {
          return;
        }
        this.linkWant = null;
        const key = discussionKeyOf(named, {
          title: found.title, discussions: this.discussionPrefs, repo: this.repo, pr: this.status?.pr || 0,
        });

        if (key && this.placeOfFinding(key)) {
          this.goToAsk({ id: named, comment: key });
        } else {
          this.landAway(named, found.title, key);
        }

        return;
      }
      // The list may be a minute away, while the person's agent starts: a link to a conversation waits for it.
      const last = late && !this.listWaits;
      const id = linkedConversation(this.railConversations, want.conversation, last);

      if (id || last) {
        this.linkWant = null;
        if (id) {
          // One of the strip's own: its tab switched to, in place, in the page and in the modal alike
          // (conversation-unread.md §3); on a phone, its sheet.
          this.showConversation(id);
          if (this.narrow) {
            this.phoneChat = id;
          }
          this.$nextTick(() => setTimeout(() => this.landOnConversation(id), 300));
        }
      }
    },

    /** Land on what a selector names once it is drawn (a sheet draws a moment after it opens), in any layer. */
    landInDialog(selector, label, tries = 0) {
      const el = document.querySelector(selector);

      if (el) {
        attend(el, { label });

        return;
      }
      if (tries < 30) {
        setTimeout(() => this.landInDialog(selector, label, tries + 1), 150);
      }
    },

    /**
     * A conversation a link opened, landed (conversation-unread.md §3, §4): its question, or its first turn the person
     * has not read under the "New" divider, else its last turn. An unread one holds its highlight until the person
     * clicks on it or types in it (which reads it); a question until it is answered.
     */
    landOnConversation(id, tries = 0) {
      // The element with its transcript in it: an empty one can carry the same id (the strip's tab panel).
      const box = [...document.querySelectorAll(`[data-conversation="${ CSS.escape(id) }"]`)].filter((e) => e.querySelector('[data-turn-role]')).pop() || null;
      const kind = this.unread[id] || '';
      const question = box?.querySelector('[data-testid="chat-dialog-box"]');
      const last = [...(box?.querySelectorAll('[data-turn-role="assistant"]') || [])].pop();
      // A discussion is read from its first unread turn; an agent waiting for a reply is answered from its last one,
      // with the composer under it.
      const discussion = isDiscussion((this.conversations.find((c) => c.id === id) || {}).title);
      const target = question || (discussion ? box?.querySelector('[data-turn-new="first"]') : null) || last;

      const title = (this.conversations.find((c) => c.id === id) || {}).title || 'the conversation';

      if (!target) {
        // A transcript that is slow to come still gets its landing: the conversation itself after 15 seconds, and
        // the words said either way, so a landing is never silent.
        if (tries < 60) {
          setTimeout(() => this.landOnConversation(id, tries + 1), 250);
        } else if (box) {
          attend(box, { label: kind === 'question' ? `The agent is asking you a question in ${ title }` : kind === 'results' ? `Unread reply from the agent in ${ title }` : title });
        } else {
          announce(kind === 'question' ? `The agent is asking you a question in ${ title }` : kind === 'results' ? `Unread reply from the agent in ${ title }` : title);
        }

        return;
      }
      // A question takes the keyboard on its first answer; anything else, the composer under the turn, to reply.
      const focus = question
        ? question.querySelector('button, [role="radio"], input, textarea')
        : box.querySelector('[data-testid="chat-input"] textarea, textarea[data-testid="chat-input"]');

      attend(target, {
        label:  question || kind === 'question' ? `The agent is asking you a question in ${ title }` : kind === 'results' ? `Unread reply from the agent in ${ title }` : `The agent's last reply in ${ title }`,
        block:  target.getAttribute('data-turn-new') ? 'start' : 'center',
        reveal: target.getAttribute('data-turn-new') ? box.querySelector('[data-testid="chat-new-divider"]') : null,
        // A discussion is read where it lands; a reply is written in the composer under it.
        focus:  discussion ? null : focus || null,
        hold:   kind === 'question' ? 'answer' : kind === 'results' ? 'read' : 'time',
        // A press or Enter on it reads it, like a click on the conversation: one write (deduplicated), then cleared.
        onRead: () => this.readShown(id),
      });
    },

    /**
     * A discussion whose finding or thread this page does not draw (discussion-anchor.mjs `anchorReach`). With a pull
     * request, its view's Conversation tab: at its place with the discussion open under it, or at the tab's top with what
     * it was about when the tab has no place for it. A comment's by its key (its title's, or `key` as the person's entries
     * say it, discussionKeyOf) and its conversation, which the view lands in place only on that conversation's place
     * (landsInPlace); any other by its conversation's id. With none, the window, with what it is about at the top of the
     * conversation (DiscussionContext). Nothing is read first: a read that gave up after four seconds sent a finding
     * still on the page to the window (the person, 2026-12-22).
     */
    landAway(id, title, key = discussionKey(title)) {
      if (anchorReach({ want: anchorOfTitle(title) || (key ? { key } : null), pr: !!this.status?.pr }) === 'pr') {
        this.modal = 'pr';
        this.prFocus = `discussion:${ key ? `${ key }@${ id }` : id }`;

        return;
      }
      this.currentConversation = id;
      this.popped = true;
      this.$nextTick(() => setTimeout(() => this.landOnConversation(id), 400));
    },

    /**
     * What the discussion in the window is about, however the window was opened: the snapshot kept when it started,
     * and the pull request's anchor now for what happened to it since (or for all of it, for a discussion from before
     * snapshots). Nothing for a conversation that is not a discussion. Reads only.
     */
    async loadWindowAnchor() {
      const [id, title] = String(this.windowDiscussion || '').split('\n');
      const want = anchorOfTitle(title);

      if (!id || !want) {
        this.windowAnchor = null;

        return;
      }
      this.windowAnchor = {
        id, anchor: null, since: '', missing: '', loading: true, kept: false,
      };
      const still = () => String(this.windowDiscussion || '').startsWith(`${ id }\n`);
      const reading = this.status?.pr ? lookAnchor(this.repo, this.status.pr, want).catch(() => null) : null;
      const kept = await keptAnchor(id).catch(() => null);

      // The snapshot at once, rather than after the pull request's read, which can take seconds: until then the block
      // was a spinner, and a window with nothing above the conversation.
      if (kept && still()) {
        this.windowAnchor = {
          id, ...anchorShown(kept, null, want), loading: false, kept: true,
        };
      }
      const lookup = await reading;

      if (!still()) {
        return;
      }
      // A Jira conclusion with nothing kept is on the bug's own page; there is nothing else to read it from.
      if (!kept && !lookup && !this.status?.pr) {
        this.windowAnchor = null;

        return;
      }
      this.windowAnchor = {
        id, ...anchorShown(kept, lookup, want), loading: false, kept: !!kept,
      };
    },

    /** Next up hears that a task here is finished (task-done.ts): called only once its write succeeded. */
    taskFinished(task, conversation = '') {
      taskDone({
        task, workspace: this.workspace?.name || '', repo: this.repo, number: this.status?.pr || 0, conversation,
      });
    },

    /** A row of the conversations document with the title this page knows it by, which the document lacks. */
    withTitle(row) {
      const title = row?.title || (this.conversations.find((c) => c.id === row?.id) || {}).title || '';

      return title ? { ...row, title } : row;
    },

    /** A click on a conversation, or a keystroke in it, is reading it: one write, and only while it is unread. */
    readShown(id) {
      if (!id || this.unread[id] !== 'results') {
        return;
      }
      markConversationRead(id, String(this.convRows[id]?.changedAt || ''), { workspace: this.workspace?.name || '', repo: this.repo, number: this.status?.pr || 0 });
      if (attended()?.closest?.('[data-conversation]')?.getAttribute('data-conversation') === id) {
        clearAttention();
      }
    },
    // ── end of the deep links ──

    /** The conversation is on the page; every other view opens over it. */
    /**
     * One of "what came back", pressed.
     *
     * A section whose whole content is the way into the diff viewer goes straight there, rather
     * than opening a modal whose only content is a button that opens the next modal. "The
     * change" is that section - see branchSection in workspace-rail.ts, which deliberately
     * reduced it to one button - and the test is the section's shape, not its title, so a
     * section that becomes a single link later behaves the same way without being named here.
     */
    openCameBack(section) {
      if (section?.items?.length === 1 && section.items[0].kind === 'review') {
        this.openTab('review');

        return;
      }
      // The pull request is a view of its own (WorkspacePr), with everything GitHub shows of it:
      // the section's summary of it was the description, the reviewers and the threads one page at
      // a time, and nothing of the diff, the commits or the checks.
      if (section?.id === 'pull-request') {
        this.showPullRequest();

        return;
      }
      // The findings and the threads have no sheet (the person, 2026-12-06: "We shouldn't need the findings modal any
      // longer"): the pull request view's Conversation tab holds them, at the first still to go.
      if (CONVERSATION_SECTIONS.includes(section?.id) && this.status?.pr) {
        this.showPullRequest(conversationFocus(section.id, ''));

        return;
      }
      this.opened = section.id;
    },

    openTab(name) {
      // A conversation is its own window now, so "go to the conversation" opens it rather
      // than scrolling to a pane that is no longer on the page.
      if (name === 'conversations') {
        this.popped = true;

        return;
      }
      this.modal = this.mayOpen(name);
    },

    /**
     * Open the conversation to talk in - and make one if this workspace has never had one.
     *
     * The window shows the conversations the workspace has, so on a workspace with none it
     * used to open empty and stay that way: no pane, no prompt, nothing to type into, which is
     * what "the modal pops up and nothing starts" was. A workspace made for a pull request that
     * already exists is exactly that case - it has a stage and a rail on its first morning, and
     * no agent has ever run in it.
     */
    async focusAsk() {
      if (!this.conversations.length) {
        // ── onboarding: a first conversation starts the coding agent, asked for here if it is not set up ──
        if (!await requireSetup(['agent'], 'Talking to the agent starts your coding agent.')) {
          return;
        }
        // ── end onboarding ──
        this.busy = 'focusAsk';
        this.error = '';
        try {
          const conversation = await openConversation(this.workspace.name);

          // None yet while agents-api cannot take it (W5): the setup banner says it starts by itself.
          if (conversation) {
            this.conversations = [...this.conversations, conversation];
            this.currentConversation = conversation.id;
            this.unmarkMade(conversation.id);
          }
        } catch (e) {
          this.noteError(e);
          this.busy = '';

          return;
        }
        this.busy = '';
      }
      this.openTab('conversations');
    },

    modalTitle() {
      return { review: 'The change', pr: 'Pull request', browser: 'Browser', share: 'Share a build' }[this.modal] || '';
    },

    /** What names an action's prompt in the shared store: the skill, or the method it runs. */
    keyOf(action) {
      return action?.skill || action?.run || '';
    },

    /** The template an action sends - the edited one where there is one, else what shipped. */
    templateOf(action) {
      const key = this.keyOf(action);

      return this.prompts[key] || (action?.skill ? skillTemplate(action) : ACTION_TEMPLATES[action?.run] || '');
    },

    /** Everything a template may write, with what each one is right now. */
    varsNow() {
      return [
        ...promptVars(this.status, this.issue, this.workspace.name, this.repo),
        contextClause(this.status),
      ];
    },

    /**
     * The prompt an action sends, with the variables filled in. '' for the actions that are
     * not an agent's: marking a PR ready, merging, opening a view.
     */
    promptOf(run) {
      // A docs repository's review, feedback and pull request are the docs skills' (docs-work.mjs).
      const docs = docsWorkPressPrompt(LEGACY_PROMPT_KEYS[run], { repo: this.repo, pr: this.status?.pr || this.pr, workspace: this.workspace });

      if (docs) {
        return docs;
      }
      const template = this.prompts[run] || ACTION_TEMPLATES[run] || '';

      return template ? expandPrompt(template, this.varsNow()) : '';
    },

    /**
     * A press of the stage's action button: the stage's own press as its row would run it, or a prompt or a script of
     * the person's (or one this stage does not press itself) sent into the workspace's conversation.
     */
    async runRailAction(id) {
      const item = [...(this.railButton?.items || []), ...(this.railButton?.last || [])].find((i) => i.id === id);

      if (!item || this.busy) {
        return;
      }
      if (item.host === OPEN_PR) {
        return this.showPullRequest();
      }
      if (item.id === MEMBERS_ROW.id) {
        return this.$emit('members');
      }
      if (String(item.host).startsWith(STEP)) {
        return this.runStep(item.host.slice(STEP.length));
      }
      if (item.own) {
        return this.pickSplit(this.actionLayout.lead, item.host);
      }

      return this.sendPrompt(id, actionPrompt(id, this.railVars, actionsDoc()));
    },

    /**
     * A step of the workspace's pull request (own-next.mjs, review-next.mjs): merged, marked ready, posted, run again or
     * handed to the agent from here; read, sent or asked for in its window, at its place; or done on GitHub, in a new tab.
     */
    runStep(id) {
      const url = this.railVars.prUrl;
      const page = {
        'merge-github': url, 'update-branch': url, 'conflicts-github': `${ url }/conflicts`, [OPEN_GITHUB]: url,
      }[id];
      const run = id === 'post-findings' ? this.findingVerdict : STEP_RUNS[id];

      if (page) {
        window.open(page, '_blank', 'noopener');

        return undefined;
      }

      return run ? this.run({ run, arg: id }) : this.showPullRequest(STEP_AT[id] || '');
    },

    /** A press on a bot's bump (bump-press.ts), as its window and My Work run it. */
    async runBump(id) {
      const done = await pressBump(this.$store, id, { number: this.status.pr, repo: this.repo, title: this.prDetail?.meta?.title || '' }, (question) => this.askQuestion(question), this.railVars);

      if (!done) {
        return false;
      }
      this.notice = done.said;
      if (done.merged) {
        this.taskFinished('merged');
      }

      return this.settle();
    },

    /** A prompt or a script of the person's pressed in the pull request view, or a static site sheet's example prompt: into this workspace's conversation. */
    onPrPrompt(sent) {
      return this.sendPrompt('prompt', sent);
    },

    /**
     * The assistant a prompt goes to, for its own sign-in to be asked for: that of the conversation `say` picks, or with
     * a `title` the one of that title, which dev-api continues. '' when a new conversation starts, on the default.
     */
    sendsTo(title = '') {
      const to = title ? this.conversations.find((c) => c.title === title) : sendTarget(this.workspace.name, this.conversations, {
        focused: this.liveShown, current: this.currentConversation, pr: this.status?.pr || 0,
      });

      return to?.cli || '';
    },

    /** A prompt or a script (actionPrompt's `{ title, text }`) into the workspace's conversation, as the button `key`. */
    async sendPrompt(key, sent) {
      if (!sent || this.busy) {
        return;
      }
      this.busy = key;
      try {
        if (!await requireSetup(['agent'], `${ sent.title } goes to your coding agent.`, { cli: this.sendsTo() })) {
          return;
        }
        this.error = '';
        this.notice = '';
        this.done = null;
        await this.say('', sent.text, true, '', sent.title);
        this.finished(key);
      } catch (e) {
        this.noteError(e);
      } finally {
        this.busy = '';
      }
    },

    /** Whether pressing this starts an agent - the actions that queue a prompt or run a skill. */
    startsAgent(action) {
      return !!action && (!!action.skill || !!this.promptOf(action.run));
    },

    /**
     * Which of the two groups a button belongs in. "Your call" is the decisions only the
     * person makes - mark ready, approve, merge, delete. Everything that ends up in a
     * conversation with the agent belongs on the agent's side, whether it queues a prompt
     * itself or only puts the cursor in the box below: a button reading "Ask the agent"
     * under a heading reading "Your call" says nothing at all.
     */
    agentSide(action) {
      if (!action) {
        return false;
      }

      return this.startsAgent(action) || action.run === 'focusAsk' || (action.run === 'openTab' && action.arg === 'conversations');
    },

    /** The skills worth running where the work is; each one is a prompt into its conversation. */
    skillButtons() {
      return this.status ? skillsFor(this.status.kind, this.shown).filter((b) => actionApplies(b.skill, this.actionFacts)) : [];
    },

    /**
     * The stage's own actions, split by what they are rather than by where they were written:
     * anything that sends a prompt belongs beside the skills, and "your call" holds only the
     * decisions - reading the findings, marking ready, merging, deleting.
     */
    actionsFor(kind) {
      if (!this.action) {
        return [];
      }
      /*
       * A stage may have no primary at all, and that is a real state rather than a gap.
       *
       * "Open the conversation" used to be the one thing to press at three stages, and it was
       * never a decision: the conversation is on the page, under the buttons. Taking it away
       * leaves those stages with nothing to press, which is the honest answer - the work there
       * is reading what the agent is doing. Spreading a null primary would have rendered a
       * button with no label and no action, which is the one outcome worse than no button.
       */
      const primary = this.action.primary ? [{ ...this.action.primary, isPrimary: true }] : [];
      const all = [...this.action.tools, ...primary];

      // A delete is its owner's or an administrator's: dev-api refuses everybody else it is shared with.
      return all.filter((a) => a.run !== 'remove' || this.isOwner || adminHold.admin === true)
        .filter((a) => (kind === 'agent' ? this.agentSide(a) : !this.agentSide(a)));
    },

    /*
     * "Verify the work" is gone, with `openApp` and `copyPassword`, which nothing else reached.
     *
     * It was a labelled strip of its own holding two buttons, above a strip of seven, on the one
     * row of the page a person goes to to decide something. Both of its buttons are about the
     * running build, and the running build already has a strip: the tools, directly above, which
     * is where the dev server that serves it is started and stopped. A second place to open the
     * same app, with its own heading, was a group label and a border spent on two links.
     */
    /**
     * A pick from a split entry on the Actions row. The verdicts' options are their `run`s; a bug's
     * row is keyed by each action's own key, and the action is run the way its button would have.
     */
    pickSplit(entry, id) {
      const action = (entry.actions || []).find((a) => a.key === id);

      if (!action) {
        return this.run({ run: id });
      }

      return action.skill ? this.runSkill(action.button) : this.run(action);
    },

    /** ── workspace design ── Whether what a split entry offers has just finished, for its check. */
    splitDone(entry) {
      if (!this.done) {
        return false;
      }

      return (entry.actions || []).some((a) => (a.skill || a.run) === this.done.key) || (entry.options || []).some((o) => o.id === this.done.key);
    },

    async runSkill(button) {
      if (this.busy) {
        return;
      }
      this.busy = button.skill;
      this.error = '';
      this.notice = '';
      this.done = null;
      try {
        // A docs repository's feedback is the docs review skill's mode C, not my-pr-address-feedback (docs-work.mjs).
        const docs = docsWorkPressPrompt(railActionId(button), { repo: this.repo, pr: this.status?.pr || this.pr, workspace: this.workspace });
        const text = docs || skillPrompt(button, this.status, this.issue, this.workspace.name, this.templateOf(button), this.repo);

        const title = button.fresh ? `${ button.label } #${ this.status.pr || this.issue }` : '';

        await this.say(title, text, !button.fresh, title, button.label);
        this.finished(button.skill);
      } catch (e) {
        this.noteError(e);
      } finally {
        this.busy = '';
      }
    },

    /** Everything pushed since a moment, as one diff: the commits of that section together. */
    async showCombined(item) {
      const key = item.items.map((c) => c.sha).join(',');

      if (this.combined[key]) {
        this.combined = { ...this.combined, [key]: null };

        return;
      }
      this.combined = { ...this.combined, [key]: 'reading' };
      const files = await combinedFiles(item.pr, item.items.map((c) => c.sha), this.repo).catch(() => []);

      this.combined = { ...this.combined, [key]: files.length ? files : 'none' };
    },

    /** The commits of a section that can be shown as one diff, if it has any. */
    combinedItem(section) {
      return section.items.find((item) => item.kind === 'commits' && item.items.length > 1 && item.pr) || null;
    },

    combinedFor(item) {
      return this.combined[item.items.map((c) => c.sha).join(',')];
    },

    /**
     * An attachment GitHub no longer has - some of the older ones are simply gone, and 404 to
     * the signed-in browser too - shows its caption rather than a broken picture. Attached
     * after each render, once per element; the HTML itself comes from the comment bodies, so
     * there is nowhere in it to put a handler.
     */
    watchMedia() {
      for (const img of this.$el?.querySelectorAll?.('.md-body img:not([data-watched])') || []) {
        img.dataset.watched = '1';
        img.addEventListener('error', () => {
          const gone = document.createElement('span');

          gone.className = 'workspace-rail__gone';
          gone.textContent = img.getAttribute('alt') ? `${ img.getAttribute('alt') } (the attachment is no longer on GitHub)` : 'An attachment that is no longer on GitHub';
          img.replaceWith(gone);
        }, { once: true });
      }
    },

    /** The pull request view, opened on one thread or comment of it (`focus`, an index key) or at the top. */
    // Not `openPr`: that name is the "Put it up for review" action below (stage-actions.ts run: 'openPr'),
    // and a second method of the same name replaced it, so this button sent the agent that prompt.
    showPullRequest(focus = '') {
      this.prFocus = focus;
      this.openTab('pr');
    },

    /** "Ready for review" pressed in the pull request view: the rail's own, and its error said back there. */
    async readyFromPr(done) {
      await this.readyForReview();
      done(this.reviewerError);
    },

    /**
     * An agent action the pull request view's face offers, run as the rail's own button would run it, so
     * the busy state, the error and the Done tick are the rail's. There is no rail action that fixes CI
     * (Restart CI only runs the jobs again), so `fix-ci` does nothing here.
     */
    onPrAction(id) {
      const run = { 'review-new-commits': 'reviewAgain', 'address-feedback': 'answerFeedback' }[id];

      return run ? this.run({ run }) : undefined;
    },

    /**
     * The thread a "Since you last spoke" row is about, in the pull request view's Conversation tab, where every thread
     * is drawn whole (the threads' sheets went with the findings', 2026-12-06): `thread` is its first comment's id,
     * which is the view's key for it.
     */
    openThreadById(thread) {
      if (this.evidence.some((s) => s.id === 'pull-request')) {
        this.showPullRequest(thread ? `t:${ thread }` : 'tab:conversation');
      }
    },

    async toggleCommit(c, item) {
      const open = !this.openCommits[c.sha];

      this.openCommits = { ...this.openCommits, [c.sha]: open };
      // Read once; one that could not be read, or came back with nothing, is asked for again when it is opened again.
      if (open && (!(c.sha in this.commitFiles) || this.commitFiles[c.sha]?.length === 0)) {
        this.commitFiles = { ...this.commitFiles, [c.sha]: null };
        this.commitFiles = { ...this.commitFiles, [c.sha]: await commitFiles(this.workspace.name, item.pr || 0, c.sha).catch(() => []) };
      }
    },

    /**
     * Tabbed says which conversation is on show; the terminal follows it - and so does everything
     * else that asks which conversation this page is about.
     *
     * `currentConversation` used to be left behind here, so picking a tab moved the pane and
     * nothing else: the popout opened a different conversation, and an action sent its prompt to
     * whatever the last poll had defaulted to. Changing tabs is the clearest statement a person
     * can make about which conversation they mean.
     */
    /** The strip dragged into a new order: drawn in it, and kept for this workspace in this browser. */
    reorderTabs(order) {
      this.tabOrder = order;
      writeTabOrder(`rail:${ this.workspace?.name || '' }`, order);
    },

    onLiveTab({ tab }) {
      this.liveShown = tab.name;
      // Not under the window on show: a link opened a discussion there by itself, and the strip settling its
      // own tab behind it must not swap the window to another conversation.
      if (tab.name && this.conversations.some((c) => c.id === tab.name) && !(this.popped && this.currentConversation)) {
        this.currentConversation = tab.name;
      }
    },

    /**
     * Go to the conversation that asked something, wherever on this page it is drawn.
     *
     * The conversation is not brought up here. A question is read against what it is about -
     * the finding, the diff, the stage - and that context is the page itself, so moving the
     * conversation to the top of it would cost exactly what makes the question answerable. The
     * link opens whatever box holds it instead, and says which one it opened.
     *
     * Three places, because a conversation can be in any of them:
     *
     *   - a finding's or a thread's discussion, which is drawn under it in the pull request view's
     *     Conversation tab (since 2026-12-06; it was the findings sheet), open and switched to there.
     *   - the strip, where it is a tab that might be a screen below the fold.
     *   - the larger view, when that is already up: the person asked for the big window, so the
     *     window is what switches rather than something behind it.
     */
    async goToAsk(ask) {
      if (ask.comment) {
        // Its finding or thread is on this pull request: the view lands on it when it is this conversation's place.
        if (this.status?.pr && this.placeOfFinding(ask.comment)) {
          this.showPullRequest(`discussion:${ ask.comment }@${ ask.id }`);

          return;
        }

        /*
         * Its finding is not drawn on this stage - a discussion left from a round this view is
         * not looking at, or a comment that has since gone. The pull request view, at the top of
         * its Conversation tab with what it was about; with no pull request, the window, with that
         * at its top (landAway).
         */
        this.landAway(ask.id, (this.conversations.find((c) => c.id === ask.id) || {}).title || ask.title || '', ask.comment);

        return;
      }

      this.liveShown = ask.id;
      if (this.narrow) {
        this.openPhoneChat({ id: ask.id });

        return;
      }
      if (this.popped) {
        this.currentConversation = ask.id;

        return;
      }
      // The strip owns which tab is on show; `liveShown` alone would not move it.
      this.$refs.liveTabs?.select?.(ask.id);
      await this.$nextTick();
      this.showAsk('live');
    },

    /**
     * This workspace's issue, as dev-api's store pushes it. A push that is not the first is a change
     * on GitHub, and the column is read again from it. The first is what the column was drawn from.
     * Its pull request is followed with its review document instead (holdPrFrames).
     */
    watchGithub() {
      this.stopGithub.forEach((stop) => stop());
      this.stopGithub = [];
      const repo = this.repo;
      // The issue the workspace is for, as the page read it off its labels (step 17).
      const issue = this.issue;

      if (issue) {
        this.stopGithub.push(watchGithubItem(repo, issue, (item, first) => {
          if (!first) {
            this.refreshEvidence();
          }
        }));
      }
    },

    /**
     * This workspace's pull request as two pushes, composed (reviews.ts, holdPr; step 14): its item
     * when anything moves on GitHub, its review document when a finding, a drafted reply or the run
     * changes. Each is drawn into the column from what the last read held (prPushed) - no read of the
     * pull request or the branch for it. Until step 14 an item's push threw the held
     * pull request away and read the whole column again, and a comment's change marker, polled, did
     * the same: once per finding a submit stamped.
     */
    holdPrFrames() {
      this.stopPr?.();
      this.stopPr = null;
      this.prWhole = null;
      const pr = this.status?.pr || 0;

      if (pr) {
        this.stopPr = holdPr(this.repo, pr, (d, why) => {
          // The frames already held are what the column's read composed: nothing has moved.
          if (why !== 'held') {
            this.prPushed(d);
          }
          this.prWhole = d;
        });
      }
    },

    /** The column drawn again from a pushed pull request, with everything else as the last read had it. */
    async prPushed(d) {
      if (this.reading) {
        this.prPending = d;

        return;
      }
      // A push whose failing checks are still being read is dropped for a newer one, which has drawn already.
      const seq = ++this.pushSeq;
      const stage = this.shown;
      const sections = await recomposeEvidence(this.workspace?.name || '', this.status, stage, d);

      if (seq !== this.pushSeq) {
        return;
      }

      if (!sections) {
        // Nothing read yet for this stage to compose with: the read composes the pushed copy.
        this.refreshEvidence();

        return;
      }
      if (!this.reading && this.shown === stage && this.evidenceStage === stage) {
        this.evidence = sections;
      }
    },

    /**
     * How many images or recordings this submit would have to upload.
     *
     * Only an unsubmitted finding's, because those are the ones going out; and only the kinds
     * that go through the browser - a text file is inlined as a code block and needs no session.
     */
    evidenceToUpload() {
      return this.shownComments
        .filter((c) => c.local && !c.answered)
        .reduce((total, c) => total + (c.attachments || []).filter((a) => !/\.(txt|log|md|json|ya?ml)$/i.test(String(a.path || a.name || ''))).length, 0);
    },

    /**
     * Where a finding or thread is in the column, `{ section, item, index }`, or null: whether this pull request still
     * has what a discussion is about, for the pull request view to land on it.
     */
    placeOfFinding(id) {
      const want = String(id);
      // A `gh<id>` key is a draft reply, which is a message inside a card rather than a card:
      // the place to go is the card holding it, the thread the person's question is actually about.
      const reply = /^gh(\d+)$/.exec(want);
      // An `rd<id>` key is a reply an agent drafted into a thread: the card holding the draft, as for a `gh` reply.
      const draft = /^rd(\d+)$/.exec(want);

      for (const section of this.evidence) {
        for (const item of section.items) {
          if (item.kind !== 'comments') {
            continue;
          }
          const index = reply
            ? item.items.findIndex((c) => (c.thread || []).some((t) => t.pending && String(t.id) === reply[1]))
            : draft
              ? item.items.findIndex((c) => (c.drafts || []).some((r) => String(r.id) === draft[1]))
              : item.items.findIndex((c) => String(c.id) === want);

          if (index >= 0) {
            return { section, item, index };
          }
        }
      }

      return null;
    },

    /**
     * Light the box a link opened, and bring it into view.
     *
     * Only the rail's own scroller is moved. `scrollIntoView` walks every scrollable ancestor,
     * which here scrolls the shell's content area as well and takes the header - and the link
     * just pressed - off the top of the screen. The rail is `overflow: auto`, so it is the box
     * to move; if it is not scrolling (a short page), `nearest` is enough and moves least.
     */
    showAsk(key, label = '') {
      // The one attention highlight (design/attention.ts): in its own scroller, wherever the box is drawn.
      this.landInDialog(`[data-ask="${ key }"]`, label || 'The conversation that asked');
    },

    /**
     * The conversations that are this workspace's own, which is what the strip shows and what a
     * prompt may be sent to.
     *
     * Two filters and both have cost something. The id is the only thing that says whose a
     * conversation is, and `isProjectConversationId` is what tells `p-foo-bar-2` (workspace
     * foo-bar) from `p-foo_bar-2` (workspace foo) - a prefix test claims one for the other.
     *
     * And a discussion is not one of these. Pressing Discuss on a finding opens a conversation
     * under that finding, where it is read; it is still a conversation in the agent pod, so it
     * was in the list, and `say` would hand it the next thing an action sent. Measured on PR
     * 19729: the review-new-commits prompt had gone into SIX `Discuss` threads about single
     * lines of one file, none of which is on the strip - so the button said it had worked, and
     * the conversation nobody could see was the one doing it. Matched on the title because that
     * is what survives a reload.
     */
    mine(list) {
      return (list || [])
        .filter((c) => isProjectConversationId(this.workspace.name, c.id))
        .filter((c) => !isDiscussion(c.title));
    },

    /** A tab's conversation across running and not - what the strip's headers and bodies read. */
    byTab(name) {
      return this.railConversations.find((c) => c.id === name) || null;
    },

    cliMark,

    cliOf(c) {
      return c?.cli || conversationCliOf(this.convRows[c?.id]) || conversationClisIn(conversationsHeard?.answer, this.workspace?.name || '')?.get?.(c?.id) || '';
    },

    /** What the strip's "{n} more" menu says of a tab out of view. Someone else's conversation asks this person nothing. */
    tabFacts(name) {
      const c = this.byTab(name);
      const mine = !!c && !this.isViewer && !c.readOnly;

      return c ? {
        title: c.title, mark: cliMark(this.cliOf(c)), asking: mine && this.unread[name] === 'question', unread: mine && this.unread[name] === 'results',
      } : null;
    },

    /**
     * Bring a conversation whose pane is gone back up, and show it. The pane is started detached
     * in the agent pod on the same id, so the transcript, the name and the scrollback are all
     * still there - the terminal below attaches to it once the next `refreshLive` sees it alive.
     * Nothing is started until this is pressed: opening the workspace never revives an agent.
     */
    /**
     * A conversation's body while the person's agent is not up (multi-user phase 3; design review 3.2, 4.2, 3.4, 10.1):
     * a workspace on another cluster, the restart it waits for, or the agent starting, restarting, waiting for room or
     * failed. Null draws the conversation as today, which is also what an unread GET /me/agent draws.
     */
    agentBodyOf(conversation) {
      if (this.agentNow.downstream[this.workspace.name]) {
        return agentStartDownstream('');
      }
      const restart = this.agentNow.agent?.restart;
      // A preview's restart waits for whichever workspace it is looked at on.
      const here = (restart?.workspaces || []).includes(this.workspace.name) || !!this.agentNow.preview;
      const waits = conversation?.agent === 'waiting' || (!!restart?.pending && here);

      return agentStartBody(this.agentHere, { now: this.agentNow.now, pressed: this.agentNow.pressed, waits });
    },

    /**
     * A body's press: Try again, Restart now, or a caret row opening what the restart waits for (review 3.2): a drawer
     * conversation in the drawer, one in this workspace on its tab, one in another workspace on that workspace's page on
     * its tab, never a second modal, and a run on the Automations page.
     */
    agentPick(row) {
      if (row?.id === 'start' || row?.id === 'restart') {
        agentPress(row.id).catch(() => undefined);

        return;
      }
      if (row?.kind === 'run') {
        this.$router.push({
          name: AGENTS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, query: { run: row.target }, hash: '#events',
        }).catch(() => {});
      } else if (row?.kind === 'conversation' && !row.workspace) {
        openAgentPanel(row.target);
      } else if (row?.kind === 'conversation' && row.workspace === this.workspace.name) {
        this.showConversation(row.target);
      } else if (row?.kind === 'conversation') {
        this.$router.push({
          name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: row.workspace }, query: { open: 'conversation', focus: row.target },
        }).catch(() => {});
      }
    },

    async resumeConversation(conversation) {
      if (this.resuming) {
        return;
      }
      this.resuming = conversation.id;
      this.error = '';
      try {
        const workspace = conversation.workspace || this.workspace.name;

        // A stopped agent starts when one of its conversations is opened (review 5.2), and is waited for.
        await agentReady();
        const setup = workspaceSetups.byName[workspace];

        /*
         * A conversation dev-api is still setting the workspace up for is started by dev-api, the
         * moment the workspace is prepared: starting it here would run its first message against a
         * checkout and skills that are not there yet. Anything else is prepared (dev-api skips that
         * when the workspace already is) and started now, because somebody pressed for it.
         */
        if (setupActive(setup) && (setup.conversations || []).some((c) => c.id === conversation.id && c.delivery === 'queued' && !c.startedAt)) {
          this.notice = `${ conversation.title || 'This conversation' } starts by itself once the workspace is ready: ${ setup.note }.`;

          return;
        }
        // Started once the hold on restarts lets it, saying when beside Open conversation (UP-4).
        await whileHeld(async() => {
          await prepareWorkspaceNow(workspace);
          await startPaneDetached(workspace, conversation.id);
        }, (held) => {
          this.resumeHeld = held ? updateWords('start', held) : '';
        });
        this.showConversation(conversation.id);
        focusConversation(conversation.id);
        await this.refreshLive();
      } catch (e) {
        // A workspace on another cluster is its body's to say (10.1), not an error.
        if (!agentNoteDownstream(this.workspace.name, e)) {
          this.noteError(e);
        }
      } finally {
        this.resuming = '';
      }
    },

    /** The larger view, on the tab whose menu opened it, else the conversation the panel is showing. */
    popLive(conversation = null) {
      const shown = conversation || this.shownLive;

      if (shown) {
        this.currentConversation = shown.id;
      }
      this.popped = true;
    },

    /**
     * Fork a conversation from its tab's menu: a second tab that starts with this one's history.
     *
     * The copy is shown the moment it exists, because that is what the fork is for - the
     * original keeps its tab, and the one now in front of you is the one to spend. Nothing is
     * sent into it: it comes up at a prompt with the turns above it, waiting to be steered.
     *
     * `forking` is the id being copied rather than a flag, so the tab that was pressed is the
     * one that says it is busy and a second press on it is refused while the first is running -
     * two forks of one conversation is two copies of the same history and a tab nobody meant.
     */
    async forkLive(conversation) {
      if (!conversation || this.forking) {
        return;
      }
      this.forking = conversation.id;
      this.error = '';
      try {
        // Not gated on setup: a fork continues a conversation whose CLI already ran, so it passed setup then,
        // and asking again would interrupt somebody in the middle of their work.
        const forked = await forkConversation(conversation.workspace || this.workspace.name, conversation);

        this.unmarkMade(forked.id);

        // Its pane start held (UP-4): its chat is kept on show, saying when it starts, rather than "not running".
        if (startHeldOf(forked.id)) {
          this.keptChats = { ...this.keptChats, [forked.id]: true };
        }
        await this.loadConversations();
        this.showConversation(forked.id);
        focusConversation(forked.id);
        await this.refreshLive();
      } catch (e) {
        this.noteError(e);
      } finally {
        this.forking = '';
      }
    },

    /**
     * Rename a live conversation from its tab header; the tab's label follows the rename that
     * answered rather than waiting for a re-read. `refreshLive` re-reads the list the labels come
     * from only when a conversation appears or goes, and a read of it can be served from the pod's
     * feed as it was before the rename: measured on 0.3.769, a renamed tab kept its old label until
     * something else re-listed the workspace.
     */
    async renameLive(conversation, title) {
      this.error = '';
      try {
        await renameConversation(conversation.workspace || this.workspace.name, conversation.id, title);
        this.conversations = this.conversations.map((c) => (c.id === conversation.id ? { ...c, title } : c));
      } catch (e) {
        this.noteError(`Not renamed: ${ e?.message || e }`);
      }
      await this.refreshLive();
    },

    /**
     * A new, empty conversation from the strip's + button, started and shown, in one call to dev-api
     * (POST /conversations): made by agents-api, the workspace prepared (free when it already is;
     * a pod still installing is not waited for, and the pane starts regardless, as it always did),
     * and the pane started for somebody to type in. `cli` is which program holds it, from the split
     * button; empty is the default.
     */
    async newConversation(cli = '', launch = {}) {
      if (cli === 'choose') {
        this.choosing = true;

        return;
      }
      if (this.starting) {
        return;
      }
      this.starting = true;
      const holder = typeof cli === 'string' ? cli : '';

      try {
        // ── onboarding: the coding agent, asked for here if it is not set up ──
        if (!await requireSetup(['agent'], 'A new conversation starts with your coding agent.', { cli: holder })) {
          return;
        }
        // ── end onboarding ──
        this.error = '';
        // One that meets the hold on restarts waits for it, saying when beside Start (UP-4).
        const started = await whileHeld(() => createConversation({
          ...launch, workspace: this.workspace.name, cli: holder, start: true, prepare: true,
        }), (held) => {
          this.startHeld = held ? updateWords('start', held) : '';
        });

        this.choosing = false;
        this.unmarkMade(started.id);

        await this.loadConversations();
        // On its tab, with the cursor in its box: the strip has to be told, or the new tab sat behind the old one.
        this.showConversation(started.id);
        focusConversation(started.id);
        await this.refreshLive();
      } catch (e) {
        if (!agentNoteDownstream(this.workspace.name, e)) {
          this.noteError(e);
        }
      } finally {
        this.starting = false;
      }
    },

    /**
     * Close a conversation from its tab (W6): its agent stops - rested, never ended, so everything said in it is kept -
     * and the tab goes to the closed conversations under the strip, to be opened again from there. Asked first while
     * its agent is running, which is the one thing a close can cost.
     */
    async closeLive(conversation) {
      if (!conversation || this.stopping) {
        return;
      }
      const running = this.agentRunning(conversation);
      const question = closeQuestion(conversation, { alive: running, agent: this.live[conversation.id] || '' });

      if (question && !await this.askQuestion(question)) {
        return;
      }
      this.stopping = conversation.id;
      this.error = '';
      const before = this.closedMarks;
      const at = new Date().toISOString();

      try {
        this.clearRecentLive(conversation.id);
        if (running) {
          await restConversation(conversation.id);
        }
        this.closedMarks = { ...before, [conversation.id]: at };
        await patchPrefs([{ op: 'set', path: `closedConversations.${ conversation.id }`, value: at }]);
        if (this.liveShown === conversation.id) {
          const next = this.railConversations[this.railConversations.length - 1]?.id || '';

          this.liveShown = next;
          if (next) {
            this.currentConversation = next;
          }
        }
        await this.refreshLive();
      } catch (e) {
        this.closedMarks = before;
        this.noteError(e);
      } finally {
        this.stopping = '';
      }
    },

    /** Drop any reattach grace window when a conversation is explicitly stopped or closed. */
    clearRecentLive(id) {
      if (!id) {
        return;
      }
      if (this._recentLiveTimers?.[id]) {
        clearTimeout(this._recentLiveTimers[id]);
        delete this._recentLiveTimers[id];
      }
      if (this._seenAlive?.[id]) {
        delete this._seenAlive[id];
      }
      if (this.keptChats[id]) {
        const kept = { ...this.keptChats };

        delete kept[id];
        this.keptChats = kept;
      }
      if (this.recentLive[id]) {
        const next = { ...this.recentLive };

        delete next[id];
        this.recentLive = next;
      }
    },

    /**
     * A conversation that stays on screen when its agent rests (C4): a structured chat, which says it rests and wakes on
     * the next message, for its owner or a collaborator. A rest this page made forgets it first (clearRecentLive).
     */
    keepsChat(c) {
      return !!c && (c.adapter === 'acp' || c.adapter === 'stream-json') && !this.isViewer && this.stopping !== c.id;
    },

    /** Its chat is mounted: running, held across a reattach (recentLive), kept at rest (keptChats), or in line. */
    chatMounted(c) {
      return !!c && !!(c.alive || this.recentLive[c.id] || this.keptChats[c.id] || chatInLine(c.id));
    },

    /**
     * Setup holds this conversation's first message: one kept for agents-api (W5 `pending`), or one queued for a pane it
     * has not taken yet (W4). Opening it would start the agent without that message.
     */
    setupHolds(c) {
      const setup = this.setup;

      return !!c && !!setup && (
        (setup.pending || []).some((p) => p?.id === c.id) ||
        (setup.conversations || []).some((s) => s?.id === c.id && s.delivery === 'queued' && !s.takenAt)
      );
    },

    /**
     * A not-running conversation's body while setup has it: the setup's empty state, with no button, since the stage's Try
     * again is the one action. Before a failure for any, after one for a conversation whose first message setup still
     * holds (the designer's fix 3). '' when it is an ordinary one to open.
     */
    setupTabWords(c) {
      if (!c || this.chatMounted(c) || !this.setupBanner) {
        return '';
      }
      if (this.setup.state !== 'failed') {
        return 'Your agent starts here once the workspace is set up.';
      }

      return this.setupHolds(c) ? 'This conversation starts once setup goes on. Its first message is kept.' : '';
    },

    /** Its agent is running: listed with a state, and not rested (resting is a stopped agent with its conversation kept). */
    agentRunning(conversation) {
      return !!conversation && !!this.live[conversation.id] && !this.resting[conversation.id];
    },

    /** A tab's menu: Stop the agent while it runs, then what every tab here has. */
    tabActions(conversation) {
      return this.agentRunning(conversation) ? ['stop', 'popout', 'fork'] : ['popout', 'fork'];
    },

    /**
     * "Stop the agent" (W6): the agent stops and the conversation is kept, its tab still here; Open, or a message,
     * starts it again where it was. Asked first only while the agent is in the middle of a turn.
     */
    async stopLive(conversation) {
      if (!conversation || this.stopping) {
        return;
      }
      const question = stopQuestion(conversation, { agent: this.live[conversation.id] || '' });

      if (question && !await this.askQuestion(question)) {
        return;
      }
      this.stopping = conversation.id;
      this.error = '';
      try {
        this.clearRecentLive(conversation.id);
        await restConversation(conversation.id);
        await this.refreshLive();
      } catch (e) {
        this.noteError(e);
      } finally {
        this.stopping = '';
      }
    },

    /**
     * A conversation just made under an id the person once closed (an ended one's, handed out again): its mark goes, here
     * and in their other tabs. A write that fails costs nothing: closedOf reads a mark from before it started as stale.
     */
    unmarkMade(id) {
      const unmarked = unmarkMade(this.closedMarks, id);

      if (unmarked) {
        this.closedMarks = unmarked.marks;
        patchPrefs(unmarked.ops).catch(() => undefined);
      }
    },

    /** A closed conversation opened again: back in the strip, on show; its agent starts when it is opened or sent to. */
    async reopenClosed(id = '') {
      const target = id || this.closedConversations[0]?.id || '';

      if (!target || this.closedPreview) {
        return;
      }
      const before = this.closedMarks;
      const rest = { ...before };

      delete rest[target];
      this.error = '';
      this.closedMarks = rest;
      try {
        await patchPrefs([{ op: 'delete', path: `closedConversations.${ target }` }]);
        this.showConversation(target);
      } catch (e) {
        this.closedMarks = before;
        this.noteError(e);
      }
    },

    /**
     * What each of this workspace's conversations is doing.
     *
     * THIS workspace's conversations as the pod lists them, each with its state from dev-api's
     * document (workspaceAgentStates) - the document the sidebar's dot is ranked from, so a tab and
     * the dot cannot disagree. Crossed with the pod's list because a state for a conversation the
     * pod no longer has is not this workspace's business: a tab lit by one is how a workspace with
     * nothing in it once reported an idle agent. When dev-api has not answered, the tabs stay as
     * they were.
     *
     * A conversation that has never run is `none` and is not a pane; everything else is.
     */
    async refreshLive() {
      if (this.asksNothing) {
        return;
      }
      const states = await workspaceAgentStates(this.workspace.name).catch(() => null);

      if (!states) {
        // An agent that rests runs none of them.
        if (this.agentNow.agent?.state === 'stopped' && !this.agentNow.agent.adopted) {
          this.live = {};
        }

        return;
      }
      const next = {};

      for (const [id, state] of Object.entries(states)) {
        if (state !== 'none') {
          next[id] = state;
        }
      }
      const heard = (conversationsHeard.answer?.conversations || []).filter((c) => c?.workspace === this.workspace.name);

      for (const c of heard) {
        if (c.alive && !c.resting && !next[String(c.id)]) {
          next[String(c.id)] = 'idle';
        }
      }
      const before = Object.keys(this.live).sort().join(',');
      const after = Object.keys(next).sort().join(',');

      this.live = next;
      this.resting = Object.fromEntries(heard.filter((c) => c.resting).map((c) => [String(c.id), true]));

      if (before !== after) {
        // A pane that appeared may be a conversation this page has never listed.
        await this.loadConversations();
      }
      // Keep the picked tab even when its pane dies: a conversation that stopped stays on show as
      // a resumable tab rather than vanishing. Only drop the selection if the conversation is gone
      // from the workspace altogether (ended, its record removed).
      if (this.liveShown && !next[this.liveShown] && !this.conversations.some((c) => c.id === this.liveShown)) {
        this.liveShown = '';
      }
    },

    /** "Try again" after a first read of the conversations that failed. */
    readConversationsAgain() {
      this.conversationsRead = '';

      return this.openConversations();
    },

    /** The conversations read for somebody who opened the page or pressed something on it: their agent is started for it. */
    async openConversations() {
      this.listWaits = true;
      try {
        await this.loadConversations({ wake: true });
      } finally {
        this.listWaits = false;
      }
    },

    async loadConversations({ wake = false } = {}) {
      if (this.asksNothing) {
        this.conversationsRead = 'ok';

        return;
      }
      /*
       * A read that failed is not a workspace with no conversations.
       *
       * This was `.catch(() => [])`, and this runs on a timer - so one failed request emptied the
       * list on screen and, worse, took `currentConversation` with it: the id no longer matched
       * anything, so it was reset to the last of an empty list, which closed whatever was open.
       * The next poll put it all back. What that looks like is a section of recordings or a
       * conversation that appears, vanishes, and returns - and during navigation, when these reads
       * are most likely to be interrupted, a page that shows nothing until it is reloaded.
       *
       * The page already reasons this way about the workspace itself ("absence is only believed
       * when the Installation lookup itself succeeded"); the lists it draws did not. An empty
       * answer is still honoured - a workspace really can have no conversations - but a failure
       * leaves what is on screen alone and waits for the next poll.
       */
      const found = await listConversations(this.workspace.name, { wake }).catch(() => null);

      if (!found) {
        // The beat's, while the first read waits for the person's agent, says nothing of them.
        this.conversationsRead = this.conversationsRead || (this.listWaits && !wake ? '' : 'failed');

        return;
      }

      this.conversations = found;
      this.conversationsRead = 'ok';
      writeKept(`conversation-rows.${ this.workspace.name }`, String(this.railConversations.length));
      /*
       * A conversation that has gone is not one to keep pointing at - but what replaces it is
       * this workspace's own newest, not the raw list's.
       *
       * The raw list holds every discussion opened under a finding, and those are newer than
       * the review nearly by definition: so on a PR with six of them this defaulted, on every
       * poll, to a thread about one line of one file - which is where `say` then sent the next
       * thing any button asked for. See `mine`.
       */
      const open = this.railConversations;
      const kept = this.workspace?.name ? readKept(`conversation.${ this.workspace.name }`) : '';
      const hasOpen = (id) => !!id && open.some((c) => c.id === id);

      if (!hasOpen(this.liveShown) && !this.linkWant) {
        this.liveShown = hasOpen(kept) ? kept : open[open.length - 1]?.id || '';
      }
      if (!this.conversations.some((c) => c.id === this.currentConversation)) {
        const own = this.mine(this.conversations);

        this.currentConversation = hasOpen(kept) ? kept : (hasOpen(this.liveShown) ? this.liveShown : own[own.length - 1]?.id || '');
      }
      // On a phone, the conversation that was open over the page before a reload, opened again.
      if (!this.phoneRestored) {
        this.phoneRestored = true;
        const sheet = readKept(`phone-chat.${ this.workspace.name }`, 'session');
        const open = sheet && this.narrow && !this.phoneChat && this.railConversations.find((c) => c.id === sheet);

        if (open) {
          this.openPhoneChat(open);
        }
      }
    },

    /**
     * Where a prompt goes: the conversation that is already there, or a new one.
     *
     * The one on the page comes first. An action pressed while a conversation is open belongs
     * in that conversation - that is what "ask the agent" means when there is already an agent
     * to ask - and the rail used to answer it by opening a window over itself instead, which
     * is a second place to look at work that was already in front of you. Now the prompt is
     * injected and the rail says where it went; the conversation is one button away, and stays
     * put if it was open already.
     *
     * After the one on the page: the conversation about this work - the fix's, the review's,
     * the feedback's - before a scratch one somebody opened from the pane bar. A conversation
     * whose pane is gone is started again to read what was queued for it, since a prompt
     * queued to nobody just sat there.
     *
     * `from` is what goes into the id, and by default it is the title - which here is the
     * action that was pressed, `Fix #18264` or `CI #19630` - so the conversation's directory,
     * its tmux session and its pane record all say what started it. A press with no title is
     * the reuse case and makes no conversation; the + button above passes nothing at all and
     * keeps the short id. See conversation-id.mjs.
     */
    async say(title, text, reuse = !title, from = title, what = '') {
      if (this.issue && this.current === 'assess') {
        setIssueStatus(this.repo, this.issue).catch(() => null);
      }
      // Where it goes and how is stage-actions.ts's; the strip on show is the first choice, which is what "into the conversation" means here.
      const { conversation, running, started } = await sayInWorkspace(this.workspace.name, title, text, {
        reuse, from, focused: this.liveShown, current: this.currentConversation, pr: this.status?.pr || 0,
      });

      await this.loadConversations();
      // A new conversation whose message waits on agents-api (W5) is not one yet: the setup banner says it sends by itself.
      if (!conversation) {
        this.notice = '';

        return null;
      }
      // Sent into a conversation closed from its tab: it is working again, so it is back in the strip.
      if (this.closedMarks[conversation.id]) {
        await this.reopenClosed(conversation.id);
      }
      this.showConversation(conversation.id);
      this.notice = started
        ? [what, `${ title || 'A conversation' } has started; it is the tab now on show.`].filter(Boolean).join(' - ')
        : this.sentNotice(what, conversation, running);

      return conversation;
    },

    /**
     * Bring the strip to a conversation, and keep every other reader of "which one" in step.
     *
     * `liveShown` is the strip's, `currentConversation` is the popout's, and the strip itself
     * has to be told or the tab does not move. All three were set in different places by
     * different actions, which is how the page came to disagree with itself about where a
     * prompt had just gone.
     */
    showConversation(id) {
      if (!id) {
        return;
      }
      this.liveShown = id;
      this.currentConversation = id;
      // On the next tick: a conversation that has only just been made is not a Tab yet, and
      // `select` on a name the strip has never heard of does nothing at all.
      this.$nextTick(() => this.$refs.liveTabs?.select?.(id));
    },

    /**
     * What a send says afterwards, naming the conversation it went to.
     *
     * Every caller used to overwrite this with a sentence of its own - "The agent is reviewing
     * the new commits in the review conversation" - which was a claim about WHERE rather than a
     * report of it, and it was wrong in exactly the case worth knowing about. The caller says
     * what it sent; this says where it went.
     */
    sentNotice(what, conversation, running) {
      const where = conversation.title || 'the conversation';

      return [
        what,
        running ? `sent to ${ where }.` : `sent to ${ where }; it had stopped, so it is starting again to read it.`,
      ].filter(Boolean).join(' - ');
    },

    async startFix() {
      if (!this.issue) {
        throw new Error('This workspace is not named for an issue.');
      }
      const edited = this.prompts.startFix;

      // ── onboarding: GitHub and the coding agent, asked for here if they are not set up ──
      if (!await requireSetup(['github', 'agent', 'author'], `Fixing #${ this.issue } needs GitHub and your coding agent.`, { repo: this.repo, cli: this.sendsTo(edited ? '' : `Fix #${ this.issue }`) })) {
        return;
      }
      // ── end onboarding ──

      let board = null;
      let boardError = '';
      // Its first message waiting on agents-api (W5): not running yet, and the setup banner says what it waits for.
      let waits = false;

      if (edited) {
        // An edited prompt goes round startIssueFix, so the board move it makes is made here.
        const moved = setIssueStatus(this.repo, this.issue).catch((e) => {
          boardError = e?.message || String(e);

          return null;
        });

        waits = !await this.say(`Fix #${ this.issue }`, expandPrompt(edited, this.varsNow()), true);
        board = await moved;
      } else {
        await agentReady();
        ({ board = null, boardError = '', deferred: waits = false } = await startIssueFix(this.$store, { number: this.issue, title: this.workspace.title || '' }, this.repo));
      }
      this.notice = [
        waits ? '' : 'The fix is running; it opens the PR when it is done.',
        board?.changed ? `#${ this.issue } is now ${ board.name } on ${ board.project || 'its board' }.` : '',
        boardError ? `Its board status could not be set to Working: ${ boardError }` : '',
      ].filter(Boolean).join(' ');
      await this.loadConversations();
      await this.refreshStatus();
    },

    /**
     * Whether a review is worth starting: asked of dev-api before an agent is (review-scope.mjs). When
     * nothing has landed and nobody else has said anything since the last review, the person is asked
     * first - the same button was pressed two to four times on unchanged PRs, an agent paid for each.
     * A read that fails starts the review as before.
     */
    async reviewWorthStarting(pr) {
      const scope = pr ? await reviewScope(pr, this.repo).catch(() => null) : null;

      if (!scope?.unchanged) {
        return true;
      }
      const when = new Date(scope.since).toLocaleString([], {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });

      return this.askQuestion({
        title:        'Nothing has changed since the last review',
        message:      `No commits, and no comments or reviews from anyone else, since ${ scope.by === 'run' ? 'the last review run started' : 'your last review' } (${ when }). Another run would read the same PR.`,
        confirmLabel: 'Review anyway',
      });
    },

    /** A review of the PR, as its own conversation, watched from the pane. */
    async startReview() {
      if (!this.pr) {
        throw new Error('This workspace is not named for a PR.');
      }
      if (!await this.reviewWorthStarting(this.pr)) {
        return false;
      }
      // A docs repository's review is the docs review skill's, which startPrReview sends (docs-work.mjs).
      const editedReview = docsWorkPressPrompt('full-review', { repo: this.repo, pr: this.pr }) ? '' : this.prompts.startReview;

      // ── onboarding: the just-in-time setup gate ──
      if (!await requireSetup(['github', 'agent'], `Reviewing #${ this.pr } needs GitHub and your coding agent.`, { cli: this.sendsTo(editedReview ? '' : `Review #${ this.pr }`) })) {
        return false;
      }
      // ── end onboarding ──

      await agentReady();

      // This workspace's repository, not the product's: a review started on a pull request in
      // another repository asked GitHub about rancher/dashboard and got somebody else's number.
      const waits = editedReview
        ? !await this.say(`Review #${ this.pr }`, expandPrompt(editedReview, this.varsNow()), true)
        : !!(await startPrReview(this.$store, { number: this.pr, title: this.workspace.title || '' }, this.repo, this.workspace.name)).deferred;

      // Its first message waiting on agents-api (W5) has not started: the setup banner says so.
      this.notice = waits ? '' : 'The review has started; its findings land on the left as it goes.';
      await this.loadConversations();
      await this.refreshStatus();
    },

    async markReady() {
      // ── Mark ready, shared with My Work's Next up (mark-ready.ts, 2026-11-27): the same three steps from both ──
      const done = await markPrReady(this.$store, {
        repo: this.repo, number: this.status?.pr || 0, issue: this.issue || 0, workspace: this.workspace?.name || '',
      });

      if (!done.ok) {
        throw new Error(done.error);
      }
      this.taskFinished('marked-ready');
      this.notice = done.notice;
      // ── end ──
      await this.settle();
    },

    async answerFeedback() {
      const pr = this.status?.pr;

      if (!pr) {
        throw new Error('There is no PR to answer feedback on.');
      }
      // Into the fix's own conversation when there is one - it has the context of every round -
      // and a new one named for the PR otherwise.
      const conversation = await this.say(`Feedback on #${ pr }`, this.promptOf('answerFeedback'), true, `Feedback on #${ pr }`, 'Answering the feedback');

      this.taskFinished('agent-started', conversation?.id || '');
    },

    /** The branch up for review: push, the recordings, the draft PR - the my-pr-create skill. */
    async openPr() {
      const docs = docsWorkIssueOf(this.workspace);

      await this.say('', this.promptOf('openPr'), true, '', docs ? 'Opening the docs as a draft: the agent checks them, pushes the branch to your fork and opens the draft PR' : 'Putting it up for review: the agent pushes the branch, uploads the recordings and opens the draft PR');
    },

    /*
     * One step of the triage process, as a conversation in this workspace.
     *
     * Four buttons and one method: which step is the stage's, and the stage is the ticket's own
     * status. See startJiraTriage - it reattaches, so a second press lands in the conversation
     * that is already doing it.
     */
    async jiraStep(action) {
      if (!this.bug) {
        throw new Error('This workspace is not named for a Jira bug.');
      }
      const edited = this.prompts[JIRA_STEP_RUN[action]];

      await agentReady();
      // The person's own words go into a conversation named for the step - the same path
      // startFix and startReview take when their prompt has been edited.
      const waits = edited
        ? !await this.say(`${ TRIAGE_ACTIONS[action].label } ${ this.bug }`, expandPrompt(edited, this.varsNow()), true)
        : !!(await startJiraTriage(this.$store, { key: this.bug, summary: this.workspace.title || '' }, action, this.repo)).deferred;

      // Its first message waiting on agents-api (W5) is not running yet: the setup banner says so.
      this.notice = waits ? '' : `${ TRIAGE_ACTIONS[action].label } is running on ${ this.bug }; what it concludes comes back here for you to apply.`;
      await this.loadConversations();
      await this.refreshStatus();
    },

    /*
     * One method per step rather than one taking the step as an argument.
     *
     * The row reads `ACTION_TEMPLATES[action.run]` to decide whether a button starts an agent -
     * which is what puts the mark on it and what makes middle-clicking it show the prompt - and
     * that is keyed on the run name. A single `jiraStepRun` would have been one key for four
     * different prompts, so the mark would have been wrong on all four and the prompt
     * uneditable.
     */
    jiraReview() {
      return this.jiraStep('review');
    },

    jiraReproduce() {
      return this.jiraStep('reproduce');
    },

    jiraUnstick() {
      return this.jiraStep('unstick');
    },

    jiraFix() {
      return this.jiraStep('fix');
    },

    /**
     * The triage panel, over the page.
     *
     * With a move's id it opens on that move with the form filled in, which is what the buttons
     * on the Actions row are: pressing "Another team" and landing on an empty form with the move
     * to find again would be two presses for one decision.
     */
    openTriage(move = '') {
      this.triageMove = typeof move === 'string' ? move : '';
      this.triaging = true;
    },

    /**
     * Something was written to the ticket, so everything drawn from it is now wrong.
     *
     * Both halves: the status is what the stepper and the headline are built from, and the column
     * holds the proposal that has just been taken, which has to go from it (`shrinkable`).
     */
    async bugChanged() {
      await this.refreshStatus(true);
      await this.refreshEvidence(true);
    },

    async reviewAgain() {
      if (!await this.reviewWorthStarting(this.status?.pr || this.pr)) {
        return false;
      }
      // The notice is `say`'s now, because it is the only one that knows where the prompt went.
      // This said "in the review conversation" whatever happened, which is how six discussions
      // came to be reviewing new commits with the page reporting otherwise. See sentNotice.
      await this.say('', this.promptOf('reviewAgain'), true, '', 'Reviewing the new commits');
    },

    /**
     * The stage again after changing the PR on GitHub, and once more in a moment.
     *
     * Until step 14 the read of a PR was memoised for 25 seconds and was dropped here first, or
     * Approve looked like nothing for minutes. What the page holds of it is pushed now - dev-api
     * puts the change on its store and pushes it, and a submit's stamps are one push of the review
     * document - so there is nothing to drop: the stage is asked for, the column read once, and
     * the stage asked for again a few seconds later, since GitHub takes a moment to agree with
     * itself about a review it has just accepted.
     */
    async settle() {
      await this.refreshStatus(true);
      await this.refreshEvidence();
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => this.refreshStatus(true), 6000);
    },

    /**
     * The findings, as a review on GitHub. `event` is what the review says: changes to make,
     * or an approval carrying the comments. Only findings marked good go - submitReview
     * refuses while any is still pending, which is what marking them good is for.
     *
     * It is asked for out loud first: this is the moment the comments stop being yours and
     * become public, and there is no unsending them.
     */
    async submitFindings(event) {
      if (!this.status?.pr) {
        throw new Error('This workspace is not named for a PR.');
      }
      // dev-api takes none of them while one is neither good nor set aside: they are gone through first, before
      // anything is written in the box, as the pull request's own button and My Work's card say.
      if (this.shownComments.some((c) => c.local && !['approved', 'skipped'].includes(c.status))) {
        this.showPullRequest('tab:conversation');

        return false;
      }
      const n = this.findingCount;
      const what = event === 'REQUEST_CHANGES' ? 'as changes to make' : event === 'APPROVE' ? 'as an approval' : 'as review comments';
      /*
       * Evidence is uploaded through the shared browser's GitHub session, and if that session
       * is gone the whole submit fails - deliberately, because a review that lands with its
       * evidence missing cannot be repaired. The cost was finding out afterwards: sixty seconds
       * of waiting per image, then "nothing was submitted", with the dialog already answered.
       *
       * So it is asked first, and only when there is something to upload. A cookie read, no page
       * loaded. A probe that cannot answer says yes - this is a warning in front of something
       * already chosen, not a gate.
       */
      const blocked = await uploadBlocker(this.evidenceToUpload());

      if (blocked) {
        this.noteError(blocked);

        return false;
      }
      /*
       * The box is for what the review says at the top - the sentence a person writes above
       * their line comments, which GitHub calls the review body.
       *
       * It had nowhere to go. A review could only say something at the top by having a finding
       * filed with no path, so the one thing most reviews want to say had to be filed as a
       * finding first or left unsaid. Asked here because this is the moment it is written.
       *
       * `askText` and not `askQuestion`: an empty box and a cancelled dialog are different
       * answers, and a caller that cannot tell them apart posts a review on a cancel.
       */
      const note = await this.askText({
        title:        `Submit ${ n || 'the' } finding${ n === 1 ? '' : 's' } to PR #${ this.status.pr } ${ what }?`,
        message:      `They become public comments on GitHub, and there is no unsending them. ${ REVIEW_NOTE_LINE }`,
        confirmLabel: event === 'REQUEST_CHANGES' ? 'Ask for changes' : (event === 'APPROVE' ? 'Ship it' : 'Post comments'),
        // Leaving it empty is an answer: the review goes with its line comments and says nothing at the top.
        ...REVIEW_NOTE_BOX,
      });

      if (note === null) {
        return false;
      }
      this.notice = await postFindings(this.status.pr, this.repo, event, note);
      this.taskFinished('findings-posted');
      await this.settle();
    },

    /** Try a stopped or waiting setup again now, from the step it is on. */
    async retrySetupNow() {
      this.retryingSetup = true;
      try {
        this.setup = await retrySetup(this.workspace.name) || this.setup;
      } catch (e) {
        this.noteError(e);
      } finally {
        this.retryingSetup = false;
      }
    },

    requestChanges() {
      return this.submitFindings('REQUEST_CHANGES');
    },

    shipWithComments() {
      return this.submitFindings('APPROVE');
    },

    /** File the pending comments and say nothing about the pull request itself. */
    postComments() {
      return this.submitFindings('COMMENT');
    },

    /**
     * The Actions row's Ship it and Approve: "Ship it without comments", the findings' own (review-findings.ts
     * shipWithoutComments). It asks first, naming the pull request and the findings that stay unposted (read fresh,
     * whether or not the pull request view is open), with the box for the review's top comment; then approves on GitHub
     * with no finding posted, and marks each finding
     * skipped, kept to restore from the Conversation tab's Skipped row. It used to delete them (approvePr).
     */
    async openApprove() {
      const pr = this.status?.pr;

      if (!pr) {
        throw new Error('This workspace is not named for a PR.');
      }
      if (this.approveBusy) {
        return false;
      }
      const live = (await listComments(pr, this.repo)).filter((c) => !c.submitted_at && c.status !== 'skipped');

      const note = await this.askText(shipWithoutQuestion(pr, live.length));

      if (note === null) {
        return false;
      }
      this.approveBusy = 'approve';
      try {
        const { notice } = await shipWithoutComments(pr, this.repo, live, {
          note,
          approve: approveWithNothing,
          mark:    (c) => updateComment(pr, c.id, { status: 'skipped' }, this.repo).then((done) => {
            amendPrComment(pr, c.id, done?.id ? done : null, this.repo);

            return true;
          }, (e) => {
            this.noteError(`Not marked skipped: ${ e?.message || e }`);

            return false;
          }),
        });

        this.taskFinished('review-submitted');
        this.notice = notice;
        await this.settle();
      } catch (e) {
        this.noteError(`Not approved: ${ e?.message || e }`);
      } finally {
        this.approveBusy = '';
      }
    },

    /** The approvals' modal: open at once, and its approvals read fresh from GitHub behind it. */
    async openApproval() {
      const pr = this.status?.pr;
      const key = `${ this.repo }#${ pr }`;

      this.approvalOpen = { loading: true, error: '' };
      if (!pr) {
        this.approvalOpen = { loading: false, error: 'This workspace has no pull request to read approvals from.' };

        return;
      }
      try {
        const notes = await approvalsOf(pr, this.repo);

        this.approvalNotes = { key, notes, read: true };
        if (this.approvalOpen) {
          this.approvalOpen = { loading: false, error: '' };
        }
      } catch (e) {
        if (this.approvalOpen) {
          this.approvalOpen = { loading: false, error: `The approvals could not be read from GitHub: ${ e?.message || e }` };
        }
      }
    },

    /** Restart CI, for an approved fix whose checks went red: the failed jobs of each run behind a failing check. */
    async rerunCi() {
      const pr = this.status?.pr;

      if (!pr) {
        return;
      }
      const runs = await rerunPrCi(pr, this.repo);

      if (runs) {
        this.taskFinished('ci-rerun');
      }
      this.notice = runs ? `Re-ran the failed checks of ${ runs } workflow run${ runs === 1 ? '' : 's' } on PR #${ pr }. Checks under For review follows them.` : `Nothing has failed on PR #${ pr }: there are no checks to re-run.`;
    },

    /** Merging, for a fix whose PR is the person's own. A reviewer never sees this. */
    async merge(way) {
      const pr = this.status?.pr;
      // The head on show when it was pressed: commits pushed while the question is up are not merged unread.
      const seen = this.prMeta?.headSha || '';

      if (!pr || !await this.askQuestion(mergeQuestion(way, { number: pr, title: this.prMeta?.title || '', replies: this.draftedReplies?.all || 0 }))) {
        return false;
      }
      this.merging = true;
      await mergePr(pr, this.repo, way, seen).finally(() => {
        this.merging = false;
      });
      this.taskFinished('merged');
      this.notice = mergeNotice(way, { number: pr, workspace: true });
      await this.settle();
    },

    async remove() {
      const { name } = this.workspace;

      if (!await this.askQuestion(questionCheckingHolds(deleteQuestion(this.title), () => workspaceHolds(name, { repo: this.repo, pr: this.status?.pr })))) {
        return false;
      }
      await deleteWorkspace(this.$store, name);
      // Over another page, the person goes back to that page: the host closes.
      if (this.embedded) {
        this.$emit('deleted');

        return;
      }
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

  },
};
</script>

<template>
  <!-- On a phone the page scrolls, not this: it takes the screen's height, so the action bar is at its foot on a short page too. -->
  <Box
    inset
    fill
    :compact="narrow"
    :scroll="narrow ? 'none' : 'y'"
  >
    <!-- The page is the container's width (workspace-roomier.md §1): the person wanted a workspace to fill it. -->
    <Box
      fill
      :compact="narrow"
      data-ws-column
    >
    <!-- 10px between the page's rows: roomier than 0.3.863's 6, and the conversation still starts by y 200 at 1440. -->
    <Stack
      gap="4"
      fill
    >
    <UiBanner
      v-if="error"
      :color="errorTone"
      :label="error"
    />
    <!-- No info banner: what an action did is said on its button, and here for a screen reader only. -->
    <UiText
      sr-only
      role="status"
    >
      {{ notice }}
    </UiText>
    <!-- Setup (onboarding P4, design 4.3): its steps, the current one, a measured estimate, and that it can be closed. -->
    <WorkspaceSetupStage
      v-if="setupBanner && !prOnly"
      :setup="setup"
      :repo="repo"
      :kind="status && status.kind === 'review' ? 'review' : 'fix'"
      :cli="defaultCli"
      :retrying="retryingSetup"
      :read-only="isViewer"
      data-testid="dev-setup-banner"
      @retry="retrySetupNow"
    />
    <Row
      v-if="loading && !status"
      gap="2"
      align="center"
    >
      <UiSpinner size="sm" />
      <UiText tone="muted">
        Reading where this workspace is…
      </UiText>
    </Row>

    <!-- Behind a pull request view the host opened on its own, nothing: the page is drawn once that view closes (prOnly). -->
    <template v-if="status && !prOnly">
      <!-- The title alone: the stepper, the actions row's PR link and the sidebar already say what the workspace is. -->
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiHeading :level="1">
          <TitleWords :text="title" />
        </UiHeading>
        <ConversationAskChips
          :asks="asks"
          testid="dev-workspace-asks"
          @pick="goToAsk"
        />
        <Spacer v-if="trustFlowKind" />
        <UiButton
          v-if="trustFlowKind"
          variant="link"
          size="small"
          left-icon="icon-info"
          data-testid="dev-trust-open"
          @click="trustOpen = true"
        >
          How it works
        </UiButton>
      </Row>
      <TrustSheet
        v-if="trustOpen"
        :flow="trustFlowKind"
        :stage="status.stage || ''"
        back-label="Back to the workspace"
        @close="trustOpen = false"
      />
      <UiText
        v-if="sharedSubtitle"
        as="p"
        size="sm"
        tone="muted"
        data-testid="dev-workspace-shared-subtitle"
      >
        {{ sharedSubtitle }}
      </UiText>

      <StageSteps
        v-if="steps.length"
        :steps="steps"
        :current-index="currentIndex"
        :round="round"
        :shown="shown"
        :repeated="repeatedSteps"
        interactive
        tight
        @look="look($event.step)"
      >
        <template #after="{ index }">
          <UiIconButton
            v-if="index === currentIndex && !lookingBack && !manual && holdable"
            v-clean-tooltip="'Set the stage by hand'"
            icon="icon-edit"
            aria-label="Set the stage by hand"
            size="sm"
            :tone="stagePicker ? 'accent' : 'muted'"
            :aria-expanded="stagePicker ? 'true' : 'false'"
            @click="stagePicker = !stagePicker"
          />
        </template>
      </StageSteps>

      <Row
        v-if="steps.length && holdable && !lookingBack && (manual || stagePicker)"
        gap="2"
        align="center"
        wrap
      >
        <template v-if="manual">
          <UiText
            size="xs"
            tone="muted"
          >
            Stage set by hand.
          </UiText>
          <UiButton
            variant="link"
            size="small"
            @click="stageToAuto"
          >
            Back to automatic
          </UiButton>
        </template>
        <template v-else-if="stagePicker">
          <UiText
            size="xs"
            tone="muted"
          >
            Set the stage to
          </UiText>
          <UiChip
            v-for="s in steps"
            :key="s.key"
            size="xs"
            :selected="s.key === current"
            @click="chooseStage(s.key)"
          >
            {{ s.label }}
          </UiChip>
          <UiButton
            variant="link"
            size="small"
            @click="stagePicker = false"
          >
            cancel
          </UiButton>
        </template>
      </Row>

      <UiText
        v-if="steps.length && staleLine"
        as="p"
        size="xs"
        tone="muted"
        data-testid="dev-status-stale"
      >
        {{ staleLine }}
      </UiText>

      <!--
        ── workspace design ── One row: the stage's next step as the primary split, up to two secondary
        buttons, then the review links. It was two captioned cards ("ACTIONS", "FOR REVIEW") of chrome
        before the conversation. On a phone the actions come first, full width, then the conversations,
        and the links last as a list.
      -->
      <Row
        v-if="lookingBack"
        gap="2"
        align="center"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          Looking {{ lookingAhead ? 'ahead to' : 'back at' }} {{ shownLabel }} ·
        </UiText>
        <UiButton
          variant="link"
          size="small"
          @click="backToNow"
        >
          back to now
        </UiButton>
      </Row>
      <!--
        The links on the left, in their order, and the stage's actions as one split button at the right end (the
        person, 2026-11-27: "they will always be a split button with the most likely action the primary button"):
        its face is the stage's main action, and every other action of the row is in its caret, in the row's order.
        One action alone is the face with no caret, as a Next up card's. On a phone it is the row's full width, 44.
        With nothing that makes sense to press (action-applies.mjs), a phone has no row at all rather than an empty one.
      -->
      <Row
        v-if="!narrow"
        :gap="5"
        align="center"
        justify="between"
        wrap
        data-testid="dev-stage-row"
      >
        <!-- The links take what the action leaves and wrap inside it, rather than dropping to a line of their own. -->
        <Box
          fill
          min-width="240px"
        >
        <WorkspaceLinks
          :sections="forReviewLinks"
          :workspace="workspace"
          :idle-stage="idleStage"
          :role="shareRole"
          :owner-display-name="ownerDisplayName"
          :owner-removed="ownerRemoved"
          :linked="linkedItems"
          :ci="forReviewCi"
          :approval="approvalChip"
          :reading="reading"
          :unread="!columnRead"
          :empty="isViewer ? '' : (steps.length ? 'Nothing to show for this stage yet.' : 'Nothing to show yet.')"
          @open="openCameBack"
          @approval="openApproval"
          @notice="notice = $event"
          @error="noteError"
          @prompt="onPrPrompt"
        />
        </Box>
        <UiSkeleton
          v-if="railReading && steps.length"
          size="control"
          width="160px"
          data-testid="dev-stage-reading"
        />
        <Box
          v-if="railShown && steps.length"
          compact
          role="group"
          :aria-label="action ? action.headline : 'Actions'"
        >
          <ActionButton
            :button="railButton"
            v-bind="railGiven"
            data-testid="dev-stage-primary"
            @run="runRailAction"
            @extra="runRailAction"
          >
            <template #default="{ face }">
              {{ merging ? 'Merging…' : face ? face.label : 'Edit actions…' }}
            </template>
          </ActionButton>
        </Box>
      </Row>

      <!-- N2.12 collaborator first-conversation warning (desktop + phone). -->
      <UiResultLine
        v-if="collaboratorFirstConvWarning"
        tone="attention"
        data-testid="dev-collab-first-conv-warning"
      >
        {{ collaboratorFirstConvWarning }}
      </UiResultLine>

      <!--
        ── workspace design ── On a phone, one row per conversation, each a split button whose press opens
        its sheet and whose caret renames, forks, stops or closes it, and a "New conversation" split button under
        them (matching GlobalConversations).
      -->
      <Stack
        v-if="narrow"
        gap="3"
        role="list"
        aria-label="Conversations"
        data-ask="live"
      >
        <UiSkeleton
          v-for="n in (railConversations.length ? 0 : rowsHeld)"
          :key="`held-${ n }`"
          size="control"
        />
        <Row
          v-for="c in railConversations"
          :key="c.id"
          gap="2"
          align="center"
          role="listitem"
        >
          <template v-if="phoneRenaming === c.id">
            <UiInput
              ref="phoneRenameInput"
              v-model="phoneRenameDraft"
              type="text"
              :aria-label="`Rename ${ c.title || 'conversation' }`"
              @keyup.enter="savePhoneRename(c)"
              @keyup.esc="phoneRenaming = ''"
            />
            <UiButton
              variant="secondary"
              @click="savePhoneRename(c)"
            >
              Save
            </UiButton>
          </template>
          <SplitButton
            v-else
            variant="secondary"
            block
            :label="conversationSaid(c)"
            testid="dev-conversation-row-phone"
            :options="phoneActions(c)"
            :disabled="forking === c.id || stopping === c.id"
            value="open"
            @pick="(what) => conversationAction(c, what)"
          >
            <Row
              gap="2"
              align="center"
              fill
            >
              <CliMark
                v-if="cliMark(cliOf(c))"
                :mark="cliMark(cliOf(c))"
                :size="13"
                untitled
              />
              <UiText truncate>
                {{ c.title || 'Conversation' }}
              </UiText>
              <Spacer />
              <UiBadge
                v-if="phoneMark(c)"
                :tone="phoneMark(c).tone"
              >
                {{ phoneMark(c).label }}
              </UiBadge>
              <UiIcon
                :name="forking === c.id ? 'icon-spinner' : 'icon-chevron-right'"
                :spin="forking === c.id"
                size="sm"
                tone="muted"
              />
            </Row>
          </SplitButton>
        </Row>
        <!-- The conversations closed from their tab (W6), opened again from here; the newest is the face. -->
        <SplitButton
          v-if="closedConversations.length"
          variant="secondary"
          block
          :label="`${ closedWords }: open the newest`"
          testid="dev-conversation-closed-phone"
          :value="closedChoices[0].id"
          :options="closedChoices"
          @pick="reopenClosed"
        >
          <UiText>{{ closedWords }} · Open</UiText>
        </SplitButton>
        <UiEmptyState
          v-if="isViewer && conversationsRead === 'ok' && !railConversations.length && !closedConversations.length"
          :description="emptyWords"
          data-testid="dev-conversation-empty-viewer-phone"
        />
        <AgentStateBody
          v-if="refusedBody && conversationsRead === 'ok'"
          :body="refusedBody"
        />
        <!-- The person's agent on its way, waiting for room or failed: its own words, which is why there is no list. -->
        <AgentStateBody
          v-if="agentAway"
          :body="agentAway"
          :busy="!!agentNow.pressing"
          @pick="agentPick"
        />
        <UiEmptyState
          v-else-if="conversationsRead === 'failed'"
          description="The conversations could not be read."
        >
          <template #actions>
            <UiButton
              variant="secondary"
              data-testid="dev-conversations-again"
              @click="readConversationsAgain"
            >
              Try again
            </UiButton>
          </template>
        </UiEmptyState>
        <SplitButton
          v-if="canStart"
          variant="secondary"
          block
          label="New conversation"
          testid="dev-conversation-new-phone"
          :value="defaultCli"
          :options="NEW_CONVERSATION_CHOICES"
          :disabled="starting"
          @pick="newConversation"
        >
          <Row
            gap="2"
            align="center"
          >
            <UiIcon
              :name="starting ? 'icon-spinner' : 'icon-plus'"
              :spin="starting"
              size="sm"
            />
            <UiText>New conversation</UiText>
          </Row>
        </SplitButton>
        <!-- A start held for running replies: when it goes (UP-4), under the busy +. -->
        <UiText
          v-if="!isViewer && starting && startHeld"
          size="sm"
          tone="muted"
          data-testid="rail-start-held-phone"
        >
          {{ startHeld }}
        </UiText>
      </Stack>

      <!-- ── workspace design ── on a phone the review links sit below conversations, followed by the sticky action bar (F18.8). -->
      <WorkspaceLinks
        v-if="narrow"
        :sections="forReviewLinks"
        :workspace="workspace"
        :idle-stage="idleStage"
        :role="shareRole"
        :owner-display-name="ownerDisplayName"
        :owner-removed="ownerRemoved"
        :linked="linkedItems"
        :ci="forReviewCi"
        :approval="approvalChip"
        :reading="reading"
        :unread="!columnRead"
        :empty="isViewer ? '' : (steps.length ? 'Nothing to show for this stage yet.' : 'Nothing to show yet.')"
        @open="openCameBack"
        @approval="openApproval"
        @notice="notice = $event"
        @error="noteError"
        @prompt="onPrPrompt"
      />
      <Spacer v-if="narrow" />
      <StickyBar
        v-if="narrow && (railShown || railReading) && steps.length"
        edge="bottom"
        role="group"
        :aria-label="action ? action.headline : 'Actions'"
        data-testid="dev-stage-phone-bar"
      >
        <UiSkeleton
          v-if="railReading"
          size="control"
        />
        <ActionButton
          v-else
          :button="railButton"
          v-bind="railGiven"
          block
          sheet
          :sheet-title="title"
          data-testid="dev-stage-primary"
          @run="runRailAction"
          @extra="runRailAction"
        >
          <template #default="{ face }">
            {{ merging ? 'Merging…' : face ? face.label : 'Edit actions…' }}
          </template>
        </ActionButton>
      </StickyBar>
      <ApprovalDetails
        v-if="approvalOpen"
        :approvals="approvalNotes && approvalNotes.key === `${ repo }#${ status && status.pr }` ? approvalNotes.notes : []"
        :loading="approvalOpen.loading"
        :error="approvalOpen.error"
        :pr-url="(prMeta && prMeta.url) || ''"
        :pr="(status && status.pr) || 0"
        :repo="repo"
        :workspace="workspace.name"
        @shot="openShot"
        @close="approvalOpen = null"
      />

      <Box
        v-if="!narrow"
        as="section"
        fill
        bordered
        radius="ctl"
        tone="raised"
        clip
        min-height="320px"
        data-ask="live"
        :data-conversation="shownConversation ? shownConversation.id : null"
        @pointerdown.capture="readShown(shownConversation && shownConversation.id)"
        @input.capture="readShown(shownConversation && shownConversation.id)"
      >
        <ConversationTabbed
          ref="liveTabs"
          flat
          :default-tab="shownConversation ? shownConversation.id : ''"
          :tab-facts="tabFacts"
          reorderable
          @changed="onLiveTab"
          @reorder="reorderTabs"
        >
          <template #tab-header="{ tab }">
            <ConversationTab
              v-if="byTab(tab.name)"
              :conversation="byTab(tab.name)"
              :agent="byTab(tab.name).agent"
              :cli="cliOf(byTab(tab.name))"
              :unread="unread[tab.name] || ''"
              :active="tab.active"
              :busy="forking === tab.name || stopping === tab.name"
              :actions="tabActions(byTab(tab.name))"
              keeps-on-close
              @rename="renameLive(byTab(tab.name), $event)"
              @popout="popLive(byTab(tab.name))"
              @fork="forkLive(byTab(tab.name))"
              @stop="stopLive(byTab(tab.name))"
              @close="closeLive(byTab(tab.name))"
            />
          </template>
          <template #tab-row-extras>
            <Box v-if="canStart">
              <SplitButton
                label="New conversation"
                testid="dev-conversation-new"
                :value="defaultCli"
                :options="NEW_CONVERSATION_CHOICES"
                :disabled="starting"
                @pick="newConversation"
              >
                <UiSpinner
                  v-if="starting"
                  size="sm"
                />
                <UiIcon
                  v-else
                  name="icon-plus"
                  size="sm"
                />
                <!-- ── workspace design ── a word beside the glyph: "+ New", 28 tall. -->
                <UiText size="md">
                  New
                </UiText>
              </SplitButton>
            </Box>
            <!-- A start held for running replies: when it goes (UP-4), beside the busy +. -->
            <UiText
              v-if="!isViewer && starting && startHeld"
              size="sm"
              tone="muted"
              truncate
              data-testid="rail-start-held"
            >
              {{ startHeld }}
            </UiText>
            <!-- The conversations closed from their tab (W6): kept, and opened again from here, the newest first. -->
            <Box v-if="closedConversations.length && railConversations.length">
              <SplitButton
                :label="`${ closedWords }: open the newest`"
                testid="dev-conversation-closed"
                :value="closedChoices[0].id"
                :options="closedChoices"
                @pick="reopenClosed"
              >
                <UiText
                  size="md"
                  tone="secondary"
                >
                  {{ closedWords }} · Open
                </UiText>
              </SplitButton>
            </Box>
            <!-- The open conversation's Terminal/Chat switch, at the strip's right (its pane claimed tabHead). -->
            <Spacer />
            <Box
              v-if="shownConversation"
              pad-inline="2"
            >
              <ConversationViewSwitch
                :head="tabHead"
                :session="shownConversation.id"
              />
            </Box>
          </template>
          <Tab
            v-for="(c, i) in railConversations"
            :key="c.id"
            :name="c.id"
            :label="conversationSaid(c)"
            :weight="railConversations.length - i"
          >
            <AgentStateBody
              v-if="shownConversation && shownConversation.id === c.id && agentBodyOf(c)"
              :body="agentBodyOf(c)"
              :busy="!!agentNow.pressing"
              @pick="agentPick"
            />
            <StudioTerminal
              v-else-if="shownConversation && shownConversation.id === c.id && chatMounted(c) && !popped"
              :key="c.id"
              :session="c.id"
              :mode="c.cli || ''"
              :command="c.attach.command"
            />
            <!-- Setup starts this conversation itself: until it has, there is nothing to open (W4). -->
            <UiEmptyState
              v-else-if="shownConversation && shownConversation.id === c.id && setupTabWords(c)"
              :description="setupTabWords(c)"
              data-testid="rail-setup-tab"
            />
            <UiEmptyState
              v-else-if="shownConversation && shownConversation.id === c.id && !chatMounted(c) && isViewer"
              :description="`${ ownerFirstName }'s conversation is resting. It wakes when ${ ownerFirstName } opens it.`"
            />
            <UiEmptyState
              v-else-if="shownConversation && shownConversation.id === c.id && !chatMounted(c)"
              description="This conversation is not running right now. Open it to start the agent here; anything already said in it is kept."
            >
              <template #actions>
                <UiButton
                  variant="primary"
                  :disabled="resuming === c.id"
                  @click="resumeConversation(c)"
                >
                  <UiSpinner
                    v-if="resuming === c.id"
                    size="sm"
                  />
                  {{ resuming === c.id ? 'Opening…' : 'Open conversation' }}
                </UiButton>
                <UiText
                  v-if="resuming === c.id && resumeHeld"
                  size="sm"
                  tone="muted"
                  data-testid="rail-resume-held"
                >
                  {{ resumeHeld }}
                </UiText>
              </template>
            </UiEmptyState>
          </Tab>
        </ConversationTabbed>
        <!-- The person's agent on its way, waiting for room or failed: its own words, which is why there is no list. -->
        <AgentStateBody
          v-if="agentAway && !railConversations.length"
          :body="agentAway"
          :busy="!!agentNow.pressing"
          @pick="agentPick"
        />
        <!-- Nothing in the strip: the conversations closed from it when there are any (W6), else that none was started. -->
        <UiEmptyState
          v-else-if="conversationsRead === 'failed'"
          description="The conversations could not be read."
          fill
        >
          <template #actions>
            <UiButton
              variant="secondary"
              data-testid="dev-conversations-again"
              @click="readConversationsAgain"
            >
              Try again
            </UiButton>
          </template>
        </UiEmptyState>
        <Box
          v-else-if="!conversationsRead && !railConversations.length"
          fill
          pad="4"
          data-testid="dev-conversations-reading"
        >
          <UiSkeleton
            size="control"
            width="240px"
          />
        </Box>
        <AgentStateBody
          v-else-if="refusedBody"
          :body="refusedBody"
        />
        <UiEmptyState
          v-else-if="!railConversations.length"
          :description="emptyWords"
          fill
        >
          <template
            v-if="closedConversations.length || canStart"
            #actions
          >
            <SplitButton
              v-if="closedConversations.length"
              variant="primary"
              label="Open"
              testid="dev-conversation-reopen"
              :value="closedChoices[0].id"
              :options="closedChoices"
              @pick="reopenClosed"
            >
              Open
            </SplitButton>
            <UiButton
              v-if="canStart"
              :variant="closedConversations.length ? 'secondary' : 'primary'"
              data-testid="dev-conversation-new-first"
              :disabled="starting"
              @click="newConversation"
            >
              {{ starting ? 'Starting…' : 'New conversation' }}
            </UiButton>
            <!-- A start held for running replies: when it goes (UP-4), under the busy button. -->
            <UiText
              v-if="!isViewer && starting && startHeld"
              size="sm"
              tone="muted"
              data-testid="rail-start-held-first"
            >
              {{ startHeld }}
            </UiText>
          </template>
        </UiEmptyState>
      </Box>
    </template>

    <!-- The page's dialogs, the pull request view's among them, drawn with or without the page under them. -->
    <template v-if="status">
      <!--
        One of the column's sections over the page: never the findings or the threads, which are the pull request
        view's Conversation tab (openCameBack).
      -->
      <DevModal
        v-if="shownSection"
        size="large"
        :padded="true"
        :title="shownTitle"
        @close="opened = ''"
      >
        <Stack gap="3">
          <Row
            v-if="combinedItem(shownSection)"
            justify="end"
          >
            <UiButton
              variant="link"
              size="small"
              @click="showCombined(combinedItem(shownSection))"
            >
              {{ combinedFor(combinedItem(shownSection)) ? 'Hide the combined diff' : `All ${ combinedItem(shownSection).items.length } commits${ combinedItem(shownSection).since ? ` since ${ combinedItem(shownSection).since }` : '' } as one diff` }}
            </UiButton>
          </Row>
          <template
            v-for="(item, i) in shownSection.items"
            :key="i"
          >
            <Stack
              v-if="item.kind === 'text'"
              gap="1"
            >
              <UiText
                v-if="item.at"
                size="xs"
                tone="muted"
              >
                {{ ago(item.at) }}
              </UiText>
              <UiRichText
                v-if="item.html"
                :html="item.html"
                @click="(event) => onBodyClick(event, item)"
                @keydown.enter="openShot"
              />
              <UiText
                v-else
                as="p"
              >
                {{ item.text }}
              </UiText>
            </Stack>
            <Facts
              v-else-if="item.kind === 'kv'"
              :rows="item.rows"
            />
            <Stack
              v-else-if="item.kind === 'replies'"
              gap="2"
            >
              <Card
                v-for="(r, n) in item.items"
                :key="`${ r.thread }-${ r.at }-${ n }`"
                interactive
                pad="2"
                @click="openThreadById(r.thread)"
              >
                <Stack gap="1">
                  <Row
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText
                      size="xs"
                      weight="semibold"
                    >
                      {{ r.who }}
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ r.what }}
                    </UiText>
                    <UiText
                      size="xs"
                      mono
                      tone="muted"
                    >
                      {{ r.where }}
                    </UiText>
                    <UiBadge
                      v-if="r.drafted"
                      size="xs"
                      tone="accent"
                    >
                      reply drafted
                    </UiBadge>
                    <Spacer />
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ r.at ? ago(r.at) : '' }}
                    </UiText>
                  </Row>
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ r.body }}
                  </UiText>
                </Stack>
              </Card>
            </Stack>
            <template v-else-if="item.kind === 'commits'">
              <UiText
                v-if="combinedFor(item) === 'reading'"
                size="sm"
                tone="muted"
              >
                Reading the combined diff…
              </UiText>
              <UiText
                v-else-if="combinedFor(item) === 'none'"
                size="sm"
                tone="muted"
              >
                The combined diff could not be read.
              </UiText>
              <Stack
                v-else-if="combinedFor(item)"
                gap="2"
              >
                <Box
                  v-for="f in combinedFor(item)"
                  :key="f.path"
                  pad="2"
                  tone="raised"
                  bordered
                  radius="ctl"
                >
                  <Stack gap="1">
                    <Row
                      gap="2"
                      align="center"
                    >
                      <UiCode>{{ f.path }}</UiCode>
                      <UiBadge
                        v-if="f.status"
                        size="xs"
                        tone="muted"
                      >
                        {{ f.status }}
                      </UiBadge>
                    </Row>
                    <CodeView :rows="fromRailRows(f.rows)" />
                  </Stack>
                </Box>
              </Stack>
              <Stack gap="2">
                <Stack
                  v-for="c in item.items"
                  :key="c.sha"
                  gap="1"
                >
                  <UiButton
                    variant="tertiary"
                    size="small"
                    :title="openCommits[c.sha] ? 'Hide the change' : 'Show the change'"
                    @click="toggleCommit(c, item)"
                  >
                    <Row
                      gap="2"
                      align="center"
                    >
                      <UiIcon
                        :name="openCommits[c.sha] ? 'icon-chevron-down' : 'icon-chevron-right'"
                        size="xs"
                      />
                      <UiCode>{{ c.sha.slice(0, 7) }}</UiCode>
                      <UiText size="sm">
                        {{ c.message }}
                      </UiText>
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        {{ c.who }} · {{ ago(c.at) }}
                      </UiText>
                    </Row>
                  </UiButton>
                  <Stack
                    v-if="openCommits[c.sha]"
                    gap="2"
                  >
                    <UiText
                      v-if="commitFiles[c.sha] === null"
                      as="p"
                      size="sm"
                      tone="muted"
                    >
                      Reading the change…
                    </UiText>
                    <UiText
                      v-else-if="!(commitFiles[c.sha] || []).length"
                      as="p"
                      size="sm"
                      tone="muted"
                    >
                      The commit's diff could not be read.
                    </UiText>
                    <Box
                      v-for="f in commitFiles[c.sha] || []"
                      :key="f.path"
                      pad="2"
                      tone="raised"
                      bordered
                      radius="ctl"
                    >
                      <Stack gap="1">
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiCode>{{ f.path }}</UiCode>
                          <UiBadge
                            v-if="f.status"
                            size="xs"
                            tone="muted"
                          >
                            {{ f.status }}
                          </UiBadge>
                        </Row>
                        <CodeView :rows="fromRailRows(f.rows)" />
                      </Stack>
                    </Box>
                  </Stack>
                </Stack>
              </Stack>
            </template>
            <Row v-if="item.kind === 'review'">
              <UiButton
                size="small"
                variant="primary"
                @click="openTab('review')"
              >
                {{ item.label }}
              </UiButton>
            </Row>
            <WorkspaceArtifacts
              v-if="item.kind === 'artifacts'"
              :workspace="workspace.name"
              :groups="item.groups"
              :truncated="item.truncated"
              :lead="item.lead"
              @open="shot = $event"
            />
            <Row
              v-else-if="item.kind === 'links'"
              gap="3"
              wrap
            >
              <UiLink
                v-for="l in item.items"
                :key="l.url"
                :href="l.url"
                external
              >
                {{ l.label }}
              </UiLink>
            </Row>
            <UiText
              v-else-if="item.kind === 'empty'"
              as="p"
              size="sm"
              tone="muted"
            >
              {{ item.text }}
            </UiText>
          </template>
        </Stack>
      </DevModal>

      <ArtifactViewer
        v-if="shot"
        :key="shot.src"
        :src="shot.src"
        :name="shot.name"
        :caption="shot.caption"
        :save="shot.path && !viewsOnly() ? saveShot : null"
        @saved="refreshEvidence"
        @close="shot = null"
      />

      <DevModal
        v-if="fill"
        size="full"
        :title="fill.title"
        @close="fill = null"
      >
        <template #head>
          <UiButton
            variant="secondary"
            size="small"
            data-testid="dev-fill-together"
            @click="fillPlay(true)"
          >
            Play together
          </UiButton>
          <UiButton
            variant="secondary"
            size="small"
            @click="fillPlay(false)"
          >
            Pause
          </UiButton>
        </template>
        <Grid
          ref="fillGrid"
          :cols="Math.min(fill.videos.length, 2)"
          gap="3"
          data-testid="dev-fill"
        >
          <Stack
            v-for="v in fill.videos"
            :key="v.src"
            gap="1"
          >
            <UiText
              size="xs"
              tone="muted"
            >
              {{ v.caption || v.name }}
            </UiText>
            <VideoPlayer
              :src="v.src"
              autoplay
            />
          </Stack>
        </Grid>
      </DevModal>


      <!--
        ── workspace design ── On a phone the pull request is a sheet: ‹ back, its title over "#n · workspace",
        and ⋯ (Open on GitHub); its decisions are the pinned footer the view puts there (UiModalHead).
      -->
      <DevModal
        v-if="modal"
        size="large"
        :title="modalTitle()"
        :sheet-header="modal === 'pr'"
        :instant="modalInstant"
        back-label="Back to the workspace"
        @close="modal = ''; loadConversations()"
      >
        <WorkspaceReview
          v-if="modal === 'review'"
          :workspace="workspace"
          :viewer="isViewer"
        />
        <WorkspacePr
          v-else-if="modal === 'pr'"
          :workspace="workspace"
          :pr="(status && status.pr) || pr"
          :issue="issue"
          v-model:focus="prFocus"
          :verdict="findingVerdict"
          :viewer="isViewer"
          @shot="openShot"
          @body-click="onBodyClick"
          @ready="readyFromPr"
          @action="onPrAction"
          @prompt="onPrPrompt"
        />
        <WorkspaceBrowser
          v-else-if="modal === 'browser'"
          :workspace="workspace"
        />
        <WorkspaceShare
          v-else-if="modal === 'share'"
          :workspace="workspace"
          :pr="pr"
        />
      </DevModal>

      <DevModal
        v-if="triaging && bug"
        size="medium"
        :title="triageTitle"
        @close="triaging = false"
      >
        <JiraTriage
          ref="triage"
          :bug="bug"
          :move="triageMove"
          :workspace="workspace.name"
          @state="triageState = $event"
          @applied="bugChanged()"
          @close="triaging = false"
        />
        <template
          v-if="triageState.ready"
          #footer
        >
          <AsyncButton
            mode="apply"
            action-label="Apply to the ticket"
            waiting-label="Writing"
            success-label="Written"
            :disabled="!triageState.hasChange"
            @click="(done) => $refs.triage.apply(done)"
          />
          <UiButton
            variant="tertiary"
            @click="triaging = false"
          >
            Close
          </UiButton>
          <UiText
            size="xs"
            tone="muted"
          >
            <template v-if="triageState.attachments">
              {{ triageState.attachments }} file{{ triageState.attachments === 1 ? '' : 's' }} go onto the ticket first, then the comment, and the move last.
            </template>
            <template v-else>
              The comment goes on first and the move last, so a move Jira refuses never leaves a comment behind it.
            </template>
          </UiText>
        </template>
      </DevModal>
    </template>

    <ConversationModal
      v-if="popped"
      :title="poppedHeading.title"
      :about="poppedHeading.about"
      @close="popped = false"
    >
      <!--
        A discussion opened here, away from what it is about: that, at the top, and the conversation under it. Not on a
        phone, where the header names the place and the conversation keeps the screen (the person, 2026-12-05).
      -->
      <Stack
        gap="0"
        fill
      >
        <DiscussionContext
          v-if="!narrow && windowAnchor && windowAnchor.id === currentConversation"
          :key="windowAnchor.id"
          :anchor="windowAnchor.anchor"
          :since="windowAnchor.since"
          :missing="windowAnchor.missing"
          :loading="windowAnchor.loading"
          :kept="windowAnchor.kept"
        />
        <Divider v-if="!narrow && windowAnchor && windowAnchor.id === currentConversation" />
        <Box
          fill
          :data-conversation="currentConversation || null"
          @pointerdown.capture="readShown(currentConversation)"
          @input.capture="readShown(currentConversation)"
        >
          <template
            v-for="c in conversations"
            :key="c.id"
          >
            <StudioTerminal
              v-if="c.id === currentConversation"
              :session="c.id"
              :mode="c.cli || ''"
              :command="c.attach.command"
            />
          </template>
        </Box>
        <Divider v-if="railShown && steps.length" />
        <Box
          v-if="railShown && steps.length"
          compact
          pad="3"
          :safe-bottom="narrow"
          role="group"
          :aria-label="action ? action.headline : 'Actions'"
          data-testid="dev-conversation-stage-actions-popped"
        >
          <Row :justify="narrow ? undefined : 'end'">
            <ActionButton
              :button="railButton"
              v-bind="railGiven"
              :block="narrow"
              :sheet="narrow"
              :sheet-title="title"
              data-testid="dev-conversation-stage-primary-popped"
              @run="runRailAction"
              @extra="runRailAction"
            >
              <template #default="{ face }">
                {{ merging ? 'Merging…' : face ? face.label : 'Edit actions…' }}
              </template>
            </ActionButton>
          </Row>
        </Box>
      </Stack>
    </ConversationModal>

    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
    </Stack>
  </Box>

  <!--
    On a phone, the conversation dialog every conversation opens in (ConversationModal): the whole screen, over the
    page and over the workspace modal, its header ×, the conversation's name and its Terminal/Chat switch. It is taken
    to the body, so it is never a box in the page's flow, where the rail above took all the height and the conversation
    opened 0px tall below the screen (2026-11-26). `data-conversation` is what a link's landing finds it by
    (landOnConversation).
  -->
  <ConversationModal
    v-if="narrow && phoneChat"
    :title="phoneChatName"
    :about="title"
    @close="closePhoneChat"
  >
    <Stack
      gap="0"
      fill
    >
      <Box
        fill
        :data-conversation="phoneChat"
      >
        <AgentStateBody
          v-if="phoneChatConversation && agentBodyOf(phoneChatConversation)"
          :body="agentBodyOf(phoneChatConversation)"
          :busy="!!agentNow.pressing"
          @pick="agentPick"
        />
        <StudioTerminal
          v-else-if="phoneChatConversation && chatMounted(phoneChatConversation)"
          :key="phoneChat"
          :session="phoneChat"
          :mode="phoneChatConversation.cli || ''"
          :command="phoneChatConversation.attach.command"
        />
        <UiEmptyState
          v-else-if="phoneChatConversation && setupTabWords(phoneChatConversation)"
          :description="setupTabWords(phoneChatConversation)"
          data-testid="rail-setup-tab-phone"
        />
        <UiEmptyState
          v-else-if="phoneChatConversation && isViewer"
          :description="`${ ownerFirstName }'s conversation is resting. It wakes when ${ ownerFirstName } opens it.`"
        />
        <UiEmptyState
          v-else-if="phoneChatConversation"
          description="This conversation is not running right now. Its history is kept — open it to read it and carry on."
        >
          <template #actions>
            <UiButton
              variant="primary"
              :disabled="resuming === phoneChat"
              @click="resumeConversation(phoneChatConversation)"
            >
              {{ resuming === phoneChat ? 'Opening…' : 'Open conversation' }}
            </UiButton>
            <UiText
              v-if="resuming === phoneChat && resumeHeld"
              size="sm"
              tone="muted"
              data-testid="rail-resume-held"
            >
              {{ resumeHeld }}
            </UiText>
          </template>
        </UiEmptyState>
      </Box>
      <Divider v-if="railShown && steps.length" />
      <Box
        v-if="railShown && steps.length"
        compact
        pad="3"
        safe-bottom
        role="group"
        :aria-label="action ? action.headline : 'Actions'"
        data-testid="dev-conversation-stage-actions-phone"
      >
        <ActionButton
          :button="railButton"
          v-bind="railGiven"
          block
          sheet
          :sheet-title="title"
          data-testid="dev-conversation-stage-primary-phone"
          @run="runRailAction"
          @extra="runRailAction"
        >
          <template #default="{ face }">
            {{ merging ? 'Merging…' : face ? face.label : 'Edit actions…' }}
          </template>
        </ActionButton>
      </Box>
    </Stack>
  </ConversationModal>
  </Box>

  <NewConversationModal
    v-if="choosing"
    :initial-cli="defaultCli"
    :busy="starting"
    :held="startHeld"
    @start="(asked) => newConversation(asked.cli, asked)"
    @close="choosing = false"
  />
</template>
