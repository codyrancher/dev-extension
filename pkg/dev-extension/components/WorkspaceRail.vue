<script>
// The stage rail: where a workspace's work is, what there is to look at, and the one thing to
// press. The default view of a workspace (WorkspaceDetail); the tabs are a link away.
//
// Every agent action here is a conversation in the agents extension - started with a prompt, or
// a prompt queued into the newest one - so it shows in the Conversations tab and can be talked
// to afterwards. Nothing runs an agent any other way.
import { Banner } from '@components/Banner';
import { RcButton } from '@components/RcButton';
import Tab from '@shell/components/Tabbed/Tab';
// The conversation tabs carry the agent status and the open-larger/close controls in the tab
// header itself (see ConversationTabbed), which is why there is no ConversationHeader bar below.
import ConversationTabbed from './tabbed/ConversationTabbed.vue';
import ConversationTab from './tabbed/ConversationTab.vue';
import StudioTerminal from './StudioTerminal.vue';
import WorkspaceReview from './WorkspaceReview.vue';
import WorkspacePr from './WorkspacePr.vue';
import WorkspaceBrowser from './WorkspaceBrowser.vue';
import WorkspaceShare from './WorkspaceShare.vue';
import { createApp } from 'vue';
import DevModal from './DevModal.vue';
import ApprovalDetails from './ApprovalDetails.vue';
import VideoPlayer from './VideoPlayer.vue';
import DevDialog from './DevDialog.vue';
import SplitButton from './SplitButton.vue';
import { CLI_CHOICES, NEW_CONVERSATION_CHOICES } from '../agent-clis.mjs';
import NewConversationModal from './NewConversationModal.vue';
import { focusConversation } from '../chat-focus';
import { readPrefs } from '../prefs';
import ask from './ask';
import PromptEditor from './PromptEditor.vue';
import Facts from './ui/Facts.vue';
import Pager from './ui/Pager.vue';
import { swipeDirection, isSwipeExcluded } from '../design/swipe-page.mjs';
import PrButton from './pr/PrButton.vue';
import CommentDiscussion from './pr/CommentDiscussion.vue';
import CommentAttachments from './pr/CommentAttachments.vue';
import Reviewers from './pr/Reviewers.vue';
import ArtifactViewer from './pr/ArtifactViewer.vue';
import WorkspaceArtifacts from './WorkspaceArtifacts.vue';
import StageSteps from './StageSteps.vue';
import CodeView from './code/CodeView.vue';
import { fromRailRows } from './code/rows';
import {
  readStatusNow, knownStatus, provisionalStatus, agentLabel, displayTone, setManualStage, clearManualStage, workspaceTitle, markSeen, noteRepo, statusNote
} from '../workspace-status';
import {
  stepsFor, gatherEvidence, recomposeEvidence, forgetBranch, ago, commitFiles, combinedFiles, contextRows, skillsFor, skillPrompt, skillTemplate, promptVars, expandPrompt, ACTION_TEMPLATES
} from '../workspace-rail';
import { prFile, openConversation } from '../reviews';
import { stageAction, sayInWorkspace } from '../stage-actions';
import { setTask, tickAllTasks } from '../pr-body.mjs';
import { isProjectConversationId } from '../conversation-id.mjs';
// Which conversation an action's prompt goes to, and what counts as a discussion rather than one
// of the workspace's own. Pure and tested, because this has been wrong three times and each time
// it looked like the button doing nothing. See conversation-pick.mjs.
import { isDiscussion } from '../conversation-pick.mjs';
import { closingRefs } from '../linked-refs.mjs';
import {
  listConversations, startPaneDetached, workspaceAgentStates, renameConversation, endConversation, forkConversation, createConversation,
  heardConversations
} from '../conversations';
import { conversationsCostIn } from '../conversation-cost.mjs';
import { saveArtifact, devServerState, stopDevServer } from '../workspace-tools';
import {
  prepareWorkspaceNow, workspaceSetups, setupActive, watchSetup, retrySetup
} from '../workspace-service';
import { everyWhileShown } from '../read-pacing.mjs';
import WorkspaceTools from './WorkspaceTools.vue';
import { watchPopouts } from '../md-popout.mjs';
import { identityOf } from '../workspace-identity.mjs';
import {
  openDiscussions, discussionsOf, onDiscussions, rememberDiscussion as rememberOpenDiscussion, forgetDiscussion
} from '../open-discussions';
import { readKept, writeKept } from '../page-memory.mjs';
import { readTabOrder, writeTabOrder, orderedBy } from '../tab-order.mjs';
import { readCommentStyle } from '../comment-style';
import { commentStyleProblems } from '../comment-style.mjs';
import {
  startIssueFix, startPrReview, startJiraTriage, approvePr, mergePr, rerunPrCi, ciVerdict, approvalsOf, reviewScope, submitReview, updateComment, deleteComment, holdPr, amendPrComment, amendPrReviewers, amendPrBody,
  replyToComment, discardReplyDraft, updateReplyDraft, markReplyDraft, sendReplyDrafts, commentOnPr, quoted, githubBrowserSession, editReviewComment, deleteReviewComment, amendPrReviewComment, DEFAULT_REPO
} from '../reviews';
import {
  readSkill, saveSkill, readPrompts, savePromptTemplate, resetPromptTemplate
} from '../skills';
import {
  markReadyForReview, describePr, setIssueStatus, prBodyNow
} from '../github';
import { TRIAGE_ACTIONS, JIRA_BASE } from '../jira';
import { TRIAGE_MOVES, jiraStageOf, actionForStatus } from '../jira-steps.mjs';
import { movedNote } from '../review-anchors.mjs';
import { watch } from '../events';
import { watchGithubItem, githubStore } from '../github-store';
import JiraTriage from './JiraTriage.vue';
import AsyncButton from '@shell/components/AsyncButton';
import { deleteWorkspace } from '../api';
import { DEV_PRODUCT, BLANK_CLUSTER, WORKSPACES_ROUTE } from '../config/constants';
// `this.narrow`: on a phone the conversations are a card of buttons and the chat is a sheet,
// which is not something a media query can express.
import { NarrowMixin } from '../design/narrow';
import {
  Box, Card, Grid, Row, Section, Spacer, Stack, UiBadge, UiButton, UiChip, UiCode, UiDot, UiEmptyState, UiHeading, UiIcon, UiIconButton, UiInput, UiLink, UiRichText, UiSpinner, UiText, UiTextarea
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
  'bug-waiting':     'Parked on the reporter: nothing moves until they answer. One that has been here too long, or that is bouncing between the customer and engineering, is a stuck bug - the document says to raise those with Gary or Neil.',
  'bug-prioritized': 'Reproduced and handed on. It has left this team\'s triage, and fixing it is ordinary development from here in this same workspace.',
  'bug-done':        'Nothing is waiting on you. The ticket and the conversations outlive the workspace.',
};

const GITHUB_VERDICTS = ['requestChanges', 'shipWithComments', 'openApprove', 'postComments'];
/**
 * The verdicts a batch of findings can go out as, for the findings pager's split button: the
 * stage's own words for each, and the review event it sends. Not "Ship it" - an approval with
 * nothing said would leave the findings just marked good behind.
 */
/**
 * The ways the drafted replies go out, once every one is marked good: the replies as one review, the
 * replies and a review asked for again, or only the asking. The press sends; the rest is behind the caret.
 */
const REPLY_SENDS = [
  { id: 'send', label: 'Send the replies', icon: 'icon-github' },
  { id: 'sendRerequest', label: 'Send and re-request review', icon: 'icon-github' },
  { id: 'rerequest', label: 'Only re-request review', icon: 'icon-github' },
];

const FINDING_VERDICTS = [
  { id: 'requestChanges', label: 'Ask for changes', event: 'REQUEST_CHANGES' },
  { id: 'shipWithComments', label: 'Ship it with comments', event: 'APPROVE' },
  { id: 'postComments', label: 'Post comments', event: 'COMMENT' },
];

export default {
  name: 'WorkspaceRail',

  components: {
    Box, Card, Grid, Row, Section, Spacer, Stack, UiBadge, UiButton, UiChip, UiCode, UiDot, UiEmptyState, UiHeading, UiIcon, UiIconButton, UiInput, UiLink, UiRichText, UiSpinner, UiText, UiTextarea, ApprovalDetails, NewConversationModal, Banner, RcButton, PromptEditor, ConversationTabbed, ConversationTab, SplitButton, Tab, StudioTerminal, WorkspaceReview, WorkspacePr, WorkspaceBrowser, WorkspaceShare, DevModal, DevDialog, PrButton, CommentDiscussion, CommentAttachments, Reviewers, ArtifactViewer, WorkspaceArtifacts, WorkspaceTools, CodeView, StageSteps, JiraTriage, AsyncButton, VideoPlayer, Facts, Pager,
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
    logTail: {
      type:    String,
      default: '',
    },
  },

  data() {
    return {
      /** What this pull request's approvals said, once read (approvalsOf): `{ key, notes }`, or null. */
      approvalNotes: null,
      /** The comment-style profile (comment-style.mjs), for the notes under unsent findings and replies. */
      commentStyle:  null,
      /** The red checks as dev-api reads them, for the CI chip: `{ key: repo#pr@sha, verdict }`, read once per head. */
      ciRead:        null,
      /** The approvals' modal, opened from "Approved by ...": its loading and error while open, null while shut. */
      approvalOpen:  null,
      /** The discussions last heard to be open on this pull request, by comment (applyDiscussions). */
      discussionsHeard: {},
      /** The discussions this tab is saving as open, by comment (saveDiscussion). */
      discussSaving: {},
      /**
       * Which conversation the phone is showing full screen, or '' for none.
       *
       * Only ever set while `narrow`. The id rather than the object, so a refresh that
       * replaces the list does not leave the sheet holding a conversation that is gone.
       */
      phoneChat: '',
      /** Whether the sheet open before a reload has been looked for (page-memory.mjs); once per workspace. */
      phoneRestored: false,
      /** Whether this page pushed a history entry for the sheet, so back closes it. */
      sheetInHistory: false,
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
      /** The Add reviewers modal, opened from Draft PR actions or the For review row. */
      reviewerModal: false,
      /** The thread a reply is being written in, by its root comment's id; '' when none is. */
      replyTo:   '',
      /** The agent's draft the reply box was opened from, so posting it also clears the draft. */
      /** The draft being sent or discarded. */
      /** Why the last Send it, Save or Discard on a draft failed, by thread: shown under it. */
      draftErrors:    {},
      /** The pending reply being edited, by its GitHub comment id; 0 for none. */
      editingMsg:   0,
      editMsgDraft: '',
      msgBusy:      0,
      replyDraft: '',
      replySending: false,
      readying:      false,
      /** A box being written back, by its index, so it cannot be pressed twice. */
      // The task-box writes, one after another: see onBodyClick.
      taskWrites:    null,
      /** The stage the column currently shows, so a refresh of it is not allowed to shrink it. */
      evidenceStage: '',
      /** The same for the status: one read at a time, and an older one landing cannot regress the stage. */
      statusSeq:   0,
      statusBusy:  false,
      /** A GitHub read that failed is tried again soon: the in-cluster API restarts for a minute after a publish. */
      statusRetry: 0,
      statusRetryTimer: 0,
      /** The same for the column: a PR that would not read is asked for again rather than left out. */
      evidenceRetry: 0,
      evidenceRetryTimer: 0,
      busy:        '',
      error:       '',
      notice:      '',
      timers:      [],
      /** The view open over the page: review, pr, browser or share. */
      modal:       '',
      /** The prompt a button would send, opened with a middle click: what runs, and the skill behind it. */
      inspecting:  null,
      skillDraft:  '',
      skillSaving: '',
      /** The approval being written: its message, what is attached to it, and any trouble. */
      approving:   null,
      /** How loudly to say what went wrong: an API that is restarting is not a failure. */
      errorTone:   'error',
      /** The second look after a change to the PR; cleared when the page goes. */
      settleTimer: null,
      /** Clears the `flash` an "answer this" link set. */
      flashTimer: null,
      /** A pushed pull request that arrived while the column was being read: composed once the read lands. */
      prPending:  null,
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
      /** The conversation being forked, by id, while its copy is being made. */
      forking:     '',
      /** Approving, for the spinner. */
      approveBusy: '',
      /** The edited prompt templates, shared through the API, by the action's key. */
      prompts:     {},
      promptDraft: '',
      promptSaving: '',
      /** Whether the findings' Post is sending them. */
      /** How the drafted replies are being sent, while they are (REPLY_SENDS); '' otherwise. */
      postingReplies: '',
      /** The verdict the findings are being posted as, while they are; '' otherwise. */
      postingFindings: '',
      /** Which thread each paged section is showing, by that section's title. */
      pages:       {},
      /** Rows opened to look closer: commits (their patch, read once) and comments (their chain and code). */
      openCommits: {},
      /** A commit's files, read once when it is opened. */
      commitFiles: {},
      /** Every commit of a "since" list as one diff, when asked for. */
      combined: {},
      /** Lines read above and below a thread's hunk, when the person asks for more context. */
      moreAbove: {},
      moreBelow: {},
      openComments: {},
      /**
       * A finding of yours, being worked on here rather than over on the PR page: which one is
       * being edited and its draft, which have a discussion open with the agent and the
       * conversation each one is attached to, and which is mid-request.
       */
      editingId:  0,
      editDraft:  '',
      discussing: {},
      discussSession: {},
      commentBusy: 0,
      /** This workspace's conversations, and the one shown - the newest unless another is picked. */
      conversations: [],
      currentConversation: '',
      /**
       * The conversations whose pane is up right now, by id, with the state each one is in.
       * A running agent is watched on the page rather than behind a button: the panel under
       * the action bar shows it at every stage, for a fix and for a review both.
       */
      live:     {},
      /** Which live conversation the panel is showing, when more than one is running. */
      liveShown: '',
      /** This workspace's tabs in the order they were dragged into, in this browser (tab-order.mjs). */
      tabOrder:  readTabOrder(`rail:${ this.workspace?.name || '' }`),
      /**
       * What this workspace's conversations have cost together, from dev-api's document: the sum
       * in US dollars, and how many of them it had a figure for. Null until the document answers.
       */
      chatCost:  null,
      /** Which conversation is being brought back up right now, by id, so its button can wait. */
      resuming:  '',
      /** A conversation is being started from the strip's + button. */
      starting:  false,
      /** Which CLI the plain press of the + uses; the drawer's choice, read from the prefs. */
      defaultCli: '',
      /** The new-conversation dialog, open (NewConversationModal). */
      choosing:   false,
      /**
       * What the last "answer this" link pointed at, so the thing it opened says so for a
       * moment. A key rather than a boolean: the strip and each finding's discussion are
       * different boxes and only the one that was asked for lights up. See goToAsk.
       */
      flash:     '',
    };
  },

  computed: {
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

      if (!setup || setup.state === 'done') {
        return null;
      }
      const which = (setup.conversations || []).map((c) => c.title || c.id).filter(Boolean).join(', ');

      if (setup.state === 'failed') {
        return { color: 'error', text: `Setting this workspace up stopped at "${ setup.step }": ${ setup.error }${ which ? ` ${ which } has not started.` : '' }`, retry: true };
      }
      if (setup.state === 'waiting') {
        return {
          color: 'warning',
          text:  setup.needs === 'rancher-token' ? `Waiting for a Rancher token, which this page is handing over: ${ setup.error }` : `Waiting: ${ setup.error }`,
          retry: true,
        };
      }

      return {
        color: 'info',
        text:  `Setting up: ${ setup.note }${ setup.error ? ` (the last try failed: ${ setup.error }; trying again)` : '' }.${ which ? ` ${ which } starts by itself when it is ready.` : '' }`,
        retry: false,
      };
    },

    /** The drafted replies' ways out, as the split button takes them. */
    replySends() {
      return REPLY_SENDS;
    },

    /** The findings pager's verdicts, as the split button takes them. */
    findingVerdicts() {
      return FINDING_VERDICTS.map(({ id, label }) => ({ id, label, icon: 'icon-github' }));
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

    /** That verdict's label, for the press. */
    findingVerdictLabel() {
      return FINDING_VERDICTS.find((v) => v.id === this.findingVerdict)?.label || '';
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
      { id: 'close', label: 'End', icon: 'icon-close', what: 'End this conversation' },
    ],

    /**
     * Whether this stage has nothing to serve: a fix whose PR is up and waiting on a person, or
     * one already merged. The dev server is released once when it does - a webpack compiling
     * for somebody who is not coming back is the most expensive idle thing on this node.
     */
    idleStage() {
      return this.status?.kind === 'fix' && ['review', 'approved', 'merged'].includes(this.status?.stage);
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

    /** Every finding currently drawn, for the discussion prune below. */
    shownComments() {
      return this.evidence
        .flatMap((section) => section.items)
        .filter((item) => item.kind === 'comments')
        .flatMap((item) => item.items);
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
      return stepsFor(this.status?.kind || 'other');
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
      return this.status?.kind === 'review' || this.status?.kind === 'fix';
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

    /**
     * The last chip of "For review": what every conversation in this workspace has cost so far.
     * '' while none of them has a figure, so a workspace nobody has spoken to says nothing.
     */
    chatCostLabel() {
      return this.chatCost?.known ? `Chats $${ this.chatCost.usd.toFixed(2) }` : '';
    },

    chatCostTitle() {
      const known = this.chatCost?.known || 0;

      return `What ${ known === 1 ? 'the 1 conversation' : `the ${ known } conversations` } in this workspace with a recorded cost have cost so far`;
    },

    /** The workspace's pull request as the store holds it (meta: its state, CI, approvals), or null. */
    prMeta() {
      const pr = this.status?.pr;

      return pr ? githubStore.items[`${ this.repo }#${ pr }`]?.detail?.meta || null : null;
    },

    /** Full PR detail from the store (reviewComments, discussion, reviews, meta), or null. */
    prDetail() {
      const pr = this.status?.pr;

      return pr ? githubStore.items[`${ this.repo }#${ pr }`]?.detail || null : null;
    },

    /** Evidence chips shown in the "For review" row — artifacts are hidden from it across all stages. */
    forReviewEvidence() {
      return (this.evidence || []).filter((section) => section.id !== 'artifacts');
    },

    /**
     * "For review"'s reviewers chip on the Draft PR stage: shows who is assigned for review
     * (or that nobody is assigned yet), and opens the Add reviewers modal on click.
     */
    reviewersChip() {
      const m = this.prMeta;

      if (!this.status?.pr || !m || m.merged || (this.shown !== 'draft' && !m.draft)) {
        return null;
      }
      const assigned = [...new Set([...(m.approvedBy || []), ...(m.reviewers || [])].map(String).filter(Boolean))];

      if (assigned.length) {
        return {
          label: `${ assigned.length === 1 ? 'Reviewer' : 'Reviewers' }: ${ assigned.join(', ') }`,
          tone:  '',
          title: `Assigned for review: ${ assigned.join(', ') } — click to manage reviewers`,
        };
      }

      return {
        label: 'No reviewers',
        tone:  'attention',
        title: 'No reviewer assigned yet — click to add reviewers',
      };
    },

    /**
     * Recommended reviewers for the Add reviewers modal: people who commented on the diff,
     * commented on the PR, reviewed it before, or were requested on other open PRs in this repo.
     */
    recommendedReviewers() {
      const d = this.prDetail;
      const m = this.prMeta;
      const author = String(m?.author || '');
      const isBotLogin = (u) => /\[bot\]$/i.test(u) || /^(dependabot|renovate|github-actions|codecov)$/i.test(u);
      const named = (rows, why) => (rows || []).map((r) => ({ who: String(r?.author || ''), why }));

      const currentPr = Number(this.status?.pr) || 0;
      const peerCounts = new Map();
      const peerPr = new Map();

      for (const entry of Object.values(githubStore.items || {})) {
        const em = entry?.detail?.meta;

        if (!em || em.state !== 'OPEN' || Number(em.number) === currentPr || (em.repo && em.repo !== this.repo)) {
          continue;
        }
        for (const r of (em.reviewers || [])) {
          const who = String(r || '');

          if (!who || who === author || isBotLogin(who)) {
            continue;
          }
          peerCounts.set(who, (peerCounts.get(who) || 0) + 1);
          if (!peerPr.has(who)) {
            peerPr.set(who, em.number);
          }
        }
      }
      const fromOtherPrs = [...peerCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([who, count]) => ({
          who,
          why: count > 1 ? `requested on ${ count } of your open PRs` : `requested on #${ peerPr.get(who) }`,
        }));

      return [
        ...named(d?.reviewComments, 'already commented on the diff'),
        ...named(d?.discussion, 'already commented on it'),
        ...named(d?.reviews, 'has reviewed it before'),
        ...fromOtherPrs,
      ]
        .filter((row) => row.who && row.who !== author && !isBotLogin(row.who))
        .filter((row, n, all) => all.findIndex((other) => other.who === row.who) === n)
        .slice(0, 6);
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
          label: `CI ${ ci.failing } failing${ read?.flakesOnly ? ' · known flake' : '' }`,
          tone:  'error',
          url:   ci.failingUrl || checks,
          title: [`${ ci.failing } of ${ ci.total } checks failed${ ci.pending ? `, ${ ci.pending } still running` : '' }`, ...said].join('\n'),
        };
      }
      if (ci.pending) {
        return {
          label: `CI ${ ci.pending } running`, tone: 'working', url: checks, title: `${ ci.pending } of ${ ci.total } checks still running`,
        };
      }

      return {
        label: 'CI passing', tone: 'done', url: checks, title: `All ${ ci.total } checks passed`,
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
     * `button` is carried on a skill because runSkill and onAux want the skill itself, not the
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
        options:   verdicts.map((a) => ({ id: a.run, label: a.label, icon: 'icon-github' })),
      };
      // Where the first of them was, so the row keeps the order the stage decided.
      const at = ordered.findIndex((a) => GITHUB_VERDICTS.includes(a.run));
      const rest = ordered.filter((a) => !GITHUB_VERDICTS.includes(a.run));

      return [...rest.slice(0, at), split, ...rest.slice(at)];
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
       * Matched on the title because that is what survives a reload: `discussSession` is this
       * component's memory of the discussions IT opened, and a second tab, or this one after a
       * refresh, knows nothing about them.
       */
      // In the order the strip was dragged into; one it has not met goes at the end, where new tabs appear.
      return orderedBy(this.mine(this.conversations), this.tabOrder)
        .map((c) => ({
          ...c, alive: !!this.live[c.id], agent: this.live[c.id] || 'idle',
        }));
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
     * a reload (discussSession is this component's memory of the ones IT opened).
     */
    asks() {
      return this.conversations
        .filter((c) => this.live[c.id] === 'input')
        .map((c) => {
          // `comment` for a finding, `reply` for a draft of yours on GitHub - which the rail
          // keys `gh<id>`, so the key is rebuilt here rather than the bare id being handed on
          // to maps that do not hold it.
          const discussed = /^Discuss (comment|reply|draft|thread) #(\d+)/.exec(String(c.title || ''));
          const comment = discussed ? `${ ({ reply: 'gh', draft: 'rd', thread: 'gh' })[discussed[1]] || '' }${ discussed[2] }` : '';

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

        return {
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
            ...(this.bugPosition === 'bug-done' ? [{ label: 'Delete the workspace', run: 'remove' }] : []),
          ],
        };
      }

      return stageAction(s, stage, this.issue);
    },
  },

  watch: {
    /** The conversation picked, kept for this workspace in this browser, so a reload comes back to it. */
    currentConversation(id) {
      if (id && this.workspace?.name) {
        writeKept(`conversation.${ this.workspace.name }`, id);
      }
    },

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

    /*
     * The scroll lock belongs to the state, not to the button that changed it.
     *
     * It was set in the open handler and cleared in the close handler, which is correct until
     * something closes the sheet without going through either: a back gesture, a route change,
     * a workspace switch, a throw inside the transcript. Any of those left the page locked.
     * Here there is one way for the lock to be on, and it is "the sheet is open".
     */
    phoneChat(open) {
      /*
       * Lock the element that actually scrolls, which is not `body`.
       *
       * design/mobile.css pins the shell at phone width and makes `.dashboard-content > main`
       * the page's one scroller, so `document.body.style.overflow` was setting a property on a
       * box that was never going to scroll anyway - a lock that locked nothing. Both are set:
       * `main` because it is the scroller today, `body` because it is the one every other
       * codebase means and costs nothing if the shell changes under us.
       */
      const main = document.querySelector('.dev-root .dashboard-content > main');

      if (main) {
        main.style.overflow = open ? 'hidden' : '';
      }
      document.body.style.overflow = open ? 'hidden' : '';
    },

    /** Findings came or went: a discussion whose finding is gone is no longer open. */
    shownComments() {
      this.pruneDiscussions();
    },

    evidence() {
      this.$nextTick(() => this.watchMedia());
    },

    /**
     * A different workspace: everything about the last one goes, and that includes its
     * conversations.
     *
     * This called `load()` alone, which reads the stage and the evidence. The conversations were
     * read in `mounted` and never again - so moving between two workspaces (the same route, a
     * different param, one component) left the strip showing the PREVIOUS workspace's tab with a
     * terminal attached to the previous workspace's pane. A tab reading `Fix #7468` on a page
     * about something else, and the scrollback of whatever was last resumed under it.
     *
     * The 15-second poll did not save it either: `refreshLive` sets which panes are up and only
     * re-reads the list when the set of live ids CHANGES, which between two workspaces that each
     * have one running conversation it does not.
     *
     * Cleared before the reads rather than after, so there is no tick where the new workspace is
     * drawn with the old one's tabs.
     */
    'workspace.name'() {
      // The sheet belongs to the workspace that opened it, and so does the order of its tabs.
      this.tabOrder = readTabOrder(`rail:${ this.workspace?.name || '' }`);
      this.phoneChat = '';
      this.phoneRestored = false;
      this.viewing = '';
      this.conversations = [];
      this.live = {};
      this.liveShown = '';
      this.currentConversation = '';
      this.popped = false;
      this.prPending = null;
      this.load();
      this.loadConversations();
      this.refreshLive();
    },

    /** A workspace whose record arrives with its repository later still reads from the right one. */
    'workspace.repo'(repo) {
      noteRepo(this.workspace.name, repo);
    },
  },

  mounted() {
    readCommentStyle().then((style) => {
      this.commentStyle = style;
    });
    // The phone's back gesture is the sheet's other way out; see openPhoneChat.
    window.addEventListener('popstate', this.onSheetPop);
    // A discussion opened or shut on another device: the person's preferences are pushed to every tab.
    this.stopDiscussions = onDiscussions((all) => {
      if (this.status?.pr) {
        this.applyDiscussions(discussionsOf(all, this.repo, this.status.pr));
      }
    });
    // Which CLI this person holds conversations with, for the split button's plain press. The
    // same preference the drawer reads, so the + means the same thing in both places.
    readPrefs().then((prefs) => {
      this.defaultCli = prefs.cli || '';
    }).catch(() => undefined);
    this.load();
    this.loadConversations();
    readPrompts().then((p) => {
      this.prompts = p;
    }).catch(() => {});
    this.refreshLive();
    this.timers = [
      // The agents every fifteen seconds; GitHub every five minutes and after an action - not
      // on every tick, which overlapped itself on a big PR.
      everyWhileShown(() => this.refreshStatus(false), STATUS_MS),
      // Which panes are up, on the same beat as the status: the panel under the action bar
      // appears and goes on its own as agents start and stop.
      everyWhileShown(() => this.refreshLive(), STATUS_MS),
    ];
    /*
     * GitHub arrives rather than being asked for. dev-api's store holds this workspace's pull
     * request and issue and pushes them the moment either moves (github-store.ts), and derives
     * the stage from the same copy and pushes that too - so the two-minute "read GitHub again"
     * this used to run is gone, and a review posted elsewhere shows here within seconds.
     */
    this.stopStatusPush = watch('/workspaces/status', () => setTimeout(() => this.refreshStatus(false), 0), { every: STATUS_MS });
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

  beforeUnmount() {
    this.stopDiscussions?.();
    const main = document.querySelector('.dev-root .dashboard-content > main');

    if (main) {
      main.style.overflow = '';
    }
    document.body.style.overflow = '';
    window.removeEventListener('popstate', this.onSheetPop);
    this.stopPopouts?.();
    this.stopPr?.();
    this.stopStatusPush?.();
    this.stopSetup?.();
    this.stopGithub.forEach((stop) => stop());
    // Each is everyWhileShown's stop: only while the tab is seen.
    this.timers.forEach((stop) => stop());
    this.stopEvidenceBeat?.();
    clearTimeout(this.statusRetryTimer);
    clearTimeout(this.evidenceRetryTimer);
    clearTimeout(this.settleTimer);
    clearTimeout(this.agentSettleTimer);
    clearTimeout(this.flashTimer);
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
      this.openPhoneChat(conversation);
    },

    async savePhoneRename(conversation) {
      const title = this.phoneRenameDraft.trim();

      this.phoneRenaming = '';
      if (title && title !== conversation.title) {
        await this.renameLive(conversation, title);
      }
    },

    openPhoneChat(conversation) {
      this.phoneChat = conversation.id;
      writeKept(`phone-chat.${ this.workspace.name }`, conversation.id, 'session');
      try {
        // Spread, because vue-router keeps its position in this object and reads it back.
        history.pushState({ ...history.state, devSheet: conversation.id }, '');
        this.sheetInHistory = true;
      } catch {
        // A browser that will not take the entry still gets a working sheet; it just closes
        // by the chevron alone.
        this.sheetInHistory = false;
      }
    },

    closePhoneChat() {
      if (this.sheetInHistory) {
        // Back, so the entry goes with the sheet rather than piling up behind it. `popstate`
        // does the closing, which keeps one path for every way out.
        history.back();

        return;
      }
      this.phoneChat = '';
      writeKept(`phone-chat.${ this.workspace.name }`, '', 'session');
    },

    onSheetPop() {
      this.sheetInHistory = false;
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
      // Before the first read, so a discussion that was open is open again as the column
      // draws rather than a beat later; the PR number is already known from the cached status.
      this.restoreDiscussions();
      this.refreshEvidence();
      this.ensureTunnel();
      await this.refreshStatus();
      // And again once the status is fresh: a column opened on a workspace whose PR was not
      // yet known had nothing to key the discussions by the first time.
      this.restoreDiscussions();
      await this.refreshEvidence();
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
       * refused write puts its box back and says so.
       */
      const n = Number(box.getAttribute('data-task'));
      const want = !!box.checked;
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
          await describePr(item.repo, item.pr, { body: setTask(await prBodyNow(item.repo, item.pr), n, want) });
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
     * Open or shut the reply box on a thread. Shutting it drops what was typed, which is what
     * Cancel means; the second press on Reply is the same thing.
     */
    toggleReply(c) {
      const open = this.replyTo !== String(c.id);

      this.replyTo = open ? String(c.id) : '';
      this.replyDraft = '';
    },

    /**
     * Quote one message into the reply box, as GitHub's own Quote reply does.
     *
     * It appends rather than replaces, so two messages of a thread can be answered in one reply
     * - GitHub behaves the same way, and a second press that wiped the first quote would be a
     * surprise with somebody's typing in it. The box opens if it is not open.
     */
    quoteReply(c, message) {
      const quote = quoted(message.body || '');

      this.replyTo = String(c.id);
      this.replyDraft = this.replyDraft ? `${ this.replyDraft.replace(/\n*$/, '') }\n\n${ quote }` : quote;
      this.$nextTick(() => {
        const box = this.$el?.querySelector?.(`[data-reply="${ c.id }"] textarea`);

        if (box) {
          box.focus();
          box.selectionStart = box.selectionEnd = box.value.length;
        }
      });
    },

    /**
     * Post the reply. It goes to GitHub now - there is no draft for a reply, unlike a finding.
     *
     * Which call depends on what the thread is, and the two are not interchangeable: a thread on
     * a line is a review comment and the reply goes into that thread; the discussion under a
     * pull request is issue comments, which have no threads, so a message there is a new comment
     * on the pull request. `where` is what tells them apart (see `threads` in workspace-rail.ts).
     */
    async sendReply(c) {
      const body = this.replyDraft.trim();

      if (!body || this.replySending) {
        return;
      }
      this.replySending = true;
      this.error = '';
      try {
        if (c.where === 'discussion') {
          await commentOnPr(this.status.pr, body, this.repo);
        } else {
          await replyToComment(this.status.pr, Number(c.id), body, this.repo);
        }
        this.replyTo = '';
        this.replyDraft = '';
        // A new message in a thread, rendered by GitHub: dev-api puts it on the item and pushes it,
        // and the column is drawn from that push (prPushed).
      } catch (e) {
        this.error = `The reply was not posted: ${ e?.message || e }`;
      } finally {
        this.replySending = false;
      }
    },

    /**
     * A reviewer asked or un-asked in the block above, in the column's own copy of the PR.
     *
     * The list has to change on the press. A fresh read of the pull request is the only other
     * way to get it, and that is the commits, the diff and every comment thread for a one-field
     * change - which is why `amendPrReviewers` exists; GitHub's own answer replaces it when its push
     * arrives. The amend draws the column again from the amended copy (prPushed).
     *
     * And the block itself is changed first, rather than when that rebuild lands: the rebuild
     * re-reads the report, the branch and the recordings too, and draws only once enough of them
     * are in, so the list waited seconds on reads that have nothing to do with it.
     */
    async reviewersChanged(item, asked) {
      this.reviewerError = '';
      item.asked = asked;
      // The held copy changed, which draws the column again from it (prPushed); GitHub's push follows.
      amendPrReviewers(item.pr, asked, item.repo);
    },

    openAddReviewer() {
      if (!this.status?.pr) {
        throw new Error('There is no PR to add a reviewer to yet.');
      }
      this.reviewerError = '';
      this.reviewerModal = true;
    },

    modalReviewersChanged(asked) {
      this.reviewerError = '';
      if (this.status?.pr) {
        amendPrReviewers(this.status.pr, asked, this.repo);
      }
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
        await this.refreshEvidence();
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
      if (this.leased) {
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
      const idle = ['review', 'approved', 'merged'];
      let kept = false;

      try {
        kept = !!sessionStorage.getItem(`dev-extension.dev-server-kept.${ this.workspace.name }`);
      } catch { /* no storage: the stop applies, which is the old behaviour */ }

      // Never against a person who has just started it, and never twice in one visit.
      if (kept || this.autoStopped || !this.devServer.running || this.status?.kind !== 'fix' || !idle.includes(this.status?.stage)) {
        return;
      }
      this.autoStopped = true;
      try {
        await stopDevServer(this.workspace.name);
        this.devServer = { running: false, paused: true };
        this.notice = 'The dev server is stopped while this waits on a reviewer; start it again from the button when you need it.';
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
    async ensureTunnel() {
      if (this.tunnelChecked || !this.workspace?.name) {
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

      if (/no endpoints available for service/i.test(message)) {
        this.error = 'The in-cluster API is restarting after an update. This page picks itself up in a moment.';
        this.errorTone = 'warning';

        return;
      }
      this.error = message;
      this.errorTone = 'error';
    },

    async refreshStatus(github = true) {
      if (this.statusBusy) {
        return;
      }
      const seq = ++this.statusSeq;

      this.statusBusy = true;
      try {
        const t0 = Date.now();

        // Into the store, which `status` is read from: nothing is copied back here, and a stage
        // that moved - by this read, a push or the sidebar's poll - is followed by the watchers
        // on `status.stage` and `status.agent`.
        await readStatusNow(this.workspace.name, github);

        if (seq !== this.statusSeq) {
          return;
        }
        console.debug(`[rail] status ${ this.status?.stage } in ${ Date.now() - t0 } ms (github=${ github })`); // eslint-disable-line no-console
        // A read that worked clears what an earlier one said: a dev-api restart is a minute.
        if (github) {
          this.error = '';
          this.statusRetry = 0;
        }
        this.loadConversations();
      } catch (e) {
        console.debug(`[rail] status read failed (github=${ github }): ${ e?.message || e }`); // eslint-disable-line no-console
        this.noteError(e);
        // Tried again in a moment, a few times: the failure is usually the API's own restart.
        if (github && this.statusRetry < 4) {
          this.statusRetry++;
          clearTimeout(this.statusRetryTimer);
          this.statusRetryTimer = setTimeout(() => this.refreshStatus(true), 5000 * this.statusRetry);
        }
      } finally {
        if (seq === this.statusSeq) {
          this.statusBusy = false;
        }
      }
    },

    /**
     * @param {boolean} shrinkable Allow the rebuild to be smaller than what is drawn.
     *
     * The guards below never let a refresh replace the column with fewer sections, because a
     * read whose source was briefly away composes fewer of them and would empty the column
     * under whoever is reading it. A deletion is the one case where fewer is the truth: removing
     * your only message from a thread removes the thread, and without this the draft stayed on
     * screen after GitHub had already accepted the delete.
     */
    async refreshEvidence(shrinkable = false) {
      // A workspace with no stages reads its column all the same, as stage '' (see compose).
      if (!this.status || (!this.shown && this.steps.length)) {
        return;
      }
      // Open and on screen is seen: what is on the pull request now is on this page. A tab in the
      // background is not somebody reading it.
      if (this.workspace?.name && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        markSeen(this.workspace.name);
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
        }, out, this.issue);
        // A section that says it could not be read is asked for again in a few seconds, a
        // few times: the usual cause is the in-cluster API restarting, which is a minute.
        const failed = Object.values(out.failed || {}).some(Boolean) || sections.some((x) => x.title === 'The pull request could not be read');

        // The same rule the partials follow, which this line used to skip - and skipping it is
        // what made the report and the recordings vanish mid-read: a read whose source was
        // away composes fewer sections, and this wrote those over the ones being read. A stage
        // already on the page is never replaced by less than it has; the failed read is tried
        // again below, and the fuller answer lands then. Not `!failed`, deliberately: a PR that
        // stays unreadable would freeze the column on its first draw for as long as it is open.
        if (current() && (fresh || shrinkable || sections.length >= this.evidence.length)) {
          this.evidence = sections;
          this.evidenceStage = stage;
        }

        clearTimeout(this.evidenceRetryTimer);
        if (failed && this.evidenceRetry < 5) {
          this.evidenceRetry++;
          this.evidenceRetryTimer = setTimeout(() => this.refreshEvidence(), 4000 * this.evidenceRetry);
        } else if (!failed) {
          this.evidenceRetry = 0;
        }
      } catch (e) {
        if (current()) {
          this.error = e?.message || String(e);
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

    /**
     * A step this review went through in an earlier round: after a first review, Submitted and
     * Developer responded are behind you as well as ahead, so they keep their ticks rather than
     * going back to being plain numbers.
     */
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
      this.busy = action.run;
      try {
        await this[action.run](action.arg);
      } catch (e) {
        this.noteError(e);
      } finally {
        this.busy = '';
      }
    },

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
      this.opened = section.id;
      // Its pager's numbers, centered on the page it opens at, once the dialog has drawn them.
      this.$nextTick(() => setTimeout(() => this.centerPages(), 60));
    },

    /**
     * Scroll each pager's strip of numbers so the page being read sits in its middle. The browser holds
     * the strip at either end, so the first and last pages sit at the edge rather than the middle. By the
     * strip's own scroll, not scrollIntoView, which would move every scroller around it too. Looked
     * for in the document because the findings are in a dialog, which is not inside this component.
     */
    centerPages() {
      for (const strip of document.querySelectorAll('.workspace-rail__page-nums')) {
        const on = strip.querySelector('.workspace-rail__page-num--on');

        if (!on || strip.scrollWidth <= strip.clientWidth) {
          continue;
        }
        const s = strip.getBoundingClientRect();
        const b = on.getBoundingClientRect();

        strip.scrollLeft += (b.left + b.width / 2) - (s.left + s.width / 2);
      }
    },

    openTab(name) {
      // A conversation is its own window now, so "go to the conversation" opens it rather
      // than scrolling to a pane that is no longer on the page.
      if (name === 'conversations') {
        this.popped = true;

        return;
      }
      this.modal = name;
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
        this.busy = 'focusAsk';
        this.error = '';
        try {
          const conversation = await openConversation(this.workspace.name, 'Conversation', (note) => {
            this.notice = note;
          });

          this.conversations = [...this.conversations, conversation];
          this.currentConversation = conversation.id;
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
      return { review: 'Review the branch', pr: `PR${ this.status?.pr ? ` #${ this.status.pr }` : '' }`, browser: 'Browser', share: 'Share a build' }[this.modal] || '';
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
        { name: 'contextClause', value: this.status?.pr ? ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ this.status.pr }.` : '.', about: 'Where to read the PR, or just a full stop' },
      ];
    },

    /**
     * The prompt an action sends, with the variables filled in. '' for the actions that are
     * not an agent's: marking a PR ready, merging, opening a view.
     */
    promptOf(run) {
      const template = this.prompts[run] || ACTION_TEMPLATES[run] || '';

      return template ? expandPrompt(template, this.varsNow()) : '';
    },

    /**
     * The middle button, on `mousedown` (so the browser's autoscroll never starts) and again
     * on `auxclick` (which is where a click of it lands). Either one opens what the button
     * sends; the second is ignored because the first already opened it.
     */
    onAux(action, event) {
      if (event.button !== 1 || !this.startsAgent(action)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'mousedown') {
        this.inspect(action, event);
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

    /** The skill a prompt runs, if it opens with one. */
    skillIn(prompt) {
      return /^\/([a-z0-9-]+)/.exec(prompt || '')?.[1] || '';
    },

    /**
     * Middle click: what this button actually sends, and the skill behind it, read from the
     * seed the workspaces are laid out from - editable here, saved for every workspace and
     * optionally committed, the same way the Skills page does it.
     */
    async inspect(action, event) {
      if (event) {
        event.preventDefault();
      }
      const template = this.templateOf(action);

      if (!template) {
        return;
      }
      const key = this.keyOf(action);
      const skill = action.skill || this.skillIn(expandPrompt(template, this.varsNow()));

      this.inspecting = {
        label: action.label, action, key, skill, content: '', error: '', edited: !!this.prompts[key],
      };
      this.promptDraft = template;
      this.skillDraft = '';
      if (skill) {
        try {
          const read = await readSkill(skill);

          this.inspecting = { ...this.inspecting, content: read.content, overridden: read.overridden };
          this.skillDraft = read.content;
        } catch (e) {
          this.inspecting = { ...this.inspecting, error: `The skill ${ skill } could not be read: ${ e?.message || e }` };
        }
      }
    },

    /** A variable as it is written in a template, and putting one into the draft. */
    varToken(v) {
      return `{${ '{' } ${ v.name } }${ '}' }`;
    },

    /** What this button shipped with, ignoring any edit - the target of "back to the shipped". */
    shippedPrompt(action) {
      return action?.skill ? skillTemplate(action) : ACTION_TEMPLATES[action?.run] || '';
    },

    /** The skill section's two buttons, which differ only in whether the save is committed. */
    onSaveSkill(text, commit) {
      this.skillDraft = text;

      return this.saveInspected(commit === true);
    },

    insertVar(v) {
      this.promptDraft = `${ this.promptDraft }${ this.promptDraft.endsWith(' ') || !this.promptDraft ? '' : ' ' }${ this.varToken(v) }`;
    },

    /** The prompt as it would be sent right now, with the draft's variables filled in. */
    promptPreview() {
      return expandPrompt(this.promptDraft, this.varsNow());
    },

    /** Send the draft as it stands, without keeping it. */
    async sendDraft() {
      const action = this.inspecting?.action;

      if (!action || this.promptSaving) {
        return;
      }
      this.promptSaving = 'send';
      try {
        const title = action.fresh ? `${ action.label } #${ this.status?.pr || this.issue }` : '';

        await this.say(title, this.promptPreview(), !action.fresh, title, `${ action.label }: as edited`);
        this.inspecting = null;
      } catch (e) {
        this.inspecting = { ...this.inspecting, error: e?.message || String(e) };
      } finally {
        this.promptSaving = '';
      }
    },

    /** Keep the draft as what this button sends, for every workspace and everyone. */
    async savePrompt() {
      if (!this.inspecting || this.promptSaving) {
        return;
      }
      this.promptSaving = 'save';
      try {
        await savePromptTemplate(this.inspecting.key, this.promptDraft);
        this.prompts = { ...this.prompts, [this.inspecting.key]: this.promptDraft };
        this.inspecting = { ...this.inspecting, edited: true };
        this.notice = `${ this.inspecting.label }: this is what the button sends from now on.`;
      } catch (e) {
        this.inspecting = { ...this.inspecting, error: e?.message || String(e) };
      } finally {
        this.promptSaving = '';
      }
    },

    async resetPrompt() {
      if (!this.inspecting || this.promptSaving) {
        return;
      }
      this.promptSaving = 'reset';
      try {
        await resetPromptTemplate(this.inspecting.key);
        const { [this.inspecting.key]: gone, ...rest } = this.prompts;

        this.prompts = rest;
        this.promptDraft = this.templateOf(this.inspecting.action);
        this.inspecting = { ...this.inspecting, edited: false };
      } catch (e) {
        this.inspecting = { ...this.inspecting, error: e?.message || String(e) };
      } finally {
        this.promptSaving = '';
      }
    },

    async saveInspected(commit) {
      if (!this.inspecting?.skill || this.skillSaving) {
        return;
      }
      this.skillSaving = commit ? 'commit' : 'save';
      try {
        await saveSkill(this.inspecting.skill, this.skillDraft, commit, `Skill ${ this.inspecting.skill }: edited from a workspace`);
        this.inspecting = { ...this.inspecting, content: this.skillDraft, overridden: true };
        this.notice = `${ this.inspecting.skill } saved${ commit ? ' and committed' : '' }; every workspace picks it up.`;
      } catch (e) {
        this.inspecting = { ...this.inspecting, error: e?.message || String(e) };
      } finally {
        this.skillSaving = '';
      }
    },

    /** The skills worth running where the work is; each one is a prompt into its conversation. */
    skillButtons() {
      return this.status ? skillsFor(this.status.kind, this.shown) : [];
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
      // No Focus here any more, at the user's word: the deck is a page of its own, reached from
      // the sidebar, and a button on every stage's row was one more thing to read past.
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

      return all.filter((a) => (kind === 'agent' ? this.agentSide(a) : !this.agentSide(a)));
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

    /** Whether something a split entry offers is running now, for its spinner. */
    splitBusy(entry) {
      if (!this.busy) {
        return false;
      }

      return entry.actions ? entry.actions.some((a) => this.busy === (a.skill || a.run)) : entry.options.some((o) => o.id === this.busy);
    },

    async runSkill(button) {
      if (this.busy) {
        return;
      }
      this.busy = button.skill;
      this.error = '';
      this.notice = '';
      try {
        const text = skillPrompt(button, this.status, this.issue, this.workspace.name, this.templateOf(button), this.repo);

        const title = button.fresh ? `${ button.label } #${ this.status.pr || this.issue }` : '';

        await this.say(title, text, !button.fresh, title, button.label);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    /*
     * A finding of yours, acted on where it is read. These are the PR panel's own actions on a
     * pending comment - mark it good, edit the wording, talk it over with the agent, drop it -
     * because going through the findings is the whole of this stage, and sending someone to
     * another page to do it is the thing the rail exists to stop.
     */

    /** Mark a finding good, or take the mark off: the same toggle the PR panel has. */
    /**
     * Mark a finding good, or take that back - shown the moment it is pressed.
     *
     * The write is a file on dev-api and answers in a few tens of milliseconds, but the label
     * waited for more than the write: it is drawn from the column's evidence, and the evidence
     * changed only when the read that follows every write (the pull request, its threads, the
     * artifacts - a second or more) came back. So the button sat on "Mark good" for as long as
     * that took. The card's own copy changes now and goes back if the write fails.
     */
    async markGood(c) {
      const before = c.status;
      const next = before === 'approved' ? 'pending' : 'approved';

      c.status = next;
      if (await this.changeComment(c, () => updateComment(this.status.pr, c.id, { status: next }, this.repo)) === false) {
        c.status = before;
      }
    },

    startEdit(c) {
      this.editingId = c.id;
      this.editDraft = c.thread?.[0]?.body || c.body || '';
    },

    cancelEdit() {
      this.editingId = 0;
      this.editDraft = '';
    },

    /**
     * Save an edit, and keep it on screen if it did not save.
     *
     * This closed the editor and cleared the draft unconditionally, because `changeComment`
     * catches its own failures - so a save that threw looked exactly like a save that worked,
     * and the typing went with it. There was a banner, which is not where somebody is looking
     * when the box they were typing in has just closed on its own.
     *
     * It is not a hypothetical. For seven hours the service could not write its store at all
     * (a read-only mount), every edit failed, and the next thing anybody saw was the old text
     * back in the card - and then posted to GitHub, because the store never changed.
     */
    async saveEdit(c) {
      const body = this.editDraft.trim();

      if (!body) {
        return;
      }
      if (!await this.changeComment(c, () => updateComment(this.status.pr, c.id, { body }, this.repo))) {
        return;
      }
      this.editingId = 0;
      this.editDraft = '';
    },

    async dropFinding(c) {
      if (!await this.askQuestion({
        title:        'Delete this finding?',
        message:      'It has not been submitted to GitHub, so it only goes from here.',
        confirmLabel: 'Delete',
        danger:       true,
      })) {
        return;
      }
      await this.changeComment(c, () => deleteComment(this.status.pr, c.id, this.repo));
    },

    /*
     * ── A pending reply of yours ──────────────────────────────────────────────────────────
     *
     * The same three actions a finding gets, against GitHub instead of dev-api, and keyed by
     * the message rather than the card: a draft reply lives inside somebody else's thread, so
     * there is no card of its own to hang them on.
     */

    /**
     * How an unsent finding or drafted reply breaks the comment-style profile, before it is marked good:
     * the person's own rules (Settings), checked as the skills check them. Nothing for anything posted.
     */
    styleNotes(c, t) {
      if (!this.commentStyle) {
        return [];
      }
      if (t.rd) {
        return commentStyleProblems(t.rd.body, this.commentStyle);
      }
      if (c.local && !c.answered && t.id === c.thread?.[0]?.id) {
        return commentStyleProblems(t.body, this.commentStyle, { review: true });
      }

      return [];
    },

    /** A discussion key that cannot collide with a finding's: GitHub's ids are not dev-api's. */
    msgKey(t) {
      return t.rd ? t.id : `gh${ t.id }`;
    },

    /**
     * A card's messages, with the replies an agent drafted into it on the end as messages too.
     *
     * Keyed `rd<id>`: a draft's id is dev-api's counter, which would collide with nothing on
     * GitHub in practice but is not GitHub's to begin with, and the same key is what Edit and
     * Discuss are tracked by. `rd` carries the draft itself, for Send it and Discard.
     */
    threadOf(c) {
      const drafts = (c.drafts || []).map((r) => ({
        id: `rd${ r.id }`, rd: r, who: r.who, body: r.body, html: r.html, at: r.at, pending: false, isNew: false, author: false,
      }));

      return drafts.length ? [...(c.thread || []), ...drafts] : (c.thread || []);
    },

    /**
     * A thread already on GitHub, talked over in the same panel as a finding: keyed `gh<id>` like
     * the GitHub messages, by the thread's own id, which is its first comment's.
     */
    threadKey(c) {
      return `gh${ c.id }`;
    },

    threadComment(c) {
      const first = (c.thread || [])[0] || {};

      return {
        id: c.id, body: first.body || c.body || '', path: c.path || '', line: c.line || null, author: first.who || '',
      };
    },

    toggleDiscussThread(c) {
      const key = this.threadKey(c);
      const open = !this.discussing[key];

      this.discussing = { ...this.discussing, [key]: open };
      if (open) {
        this.saveDiscussion(key, this.discussSession[key] || '');
      } else {
        forgetDiscussion(this.repo, this.status?.pr || 0, key);
      }
    },

    rememberThreadDiscussion(c, session) {
      const key = this.threadKey(c);

      this.discussSession = { ...this.discussSession, [key]: session };
      if (this.discussing[key]) {
        this.saveDiscussion(key, session);
      }
    },

    startMsgEdit(t) {
      this.editingMsg = t.id;
      this.editMsgDraft = t.body || '';
    },

    cancelMsgEdit() {
      this.editingMsg = 0;
      this.editMsgDraft = '';
    },

    async saveMsgEdit(c, t) {
      const body = this.editMsgDraft.trim();

      if (!body || this.msgBusy) {
        return;
      }
      this.msgBusy = t.id;
      this.error = '';
      try {
        await editReviewComment(t.id, body, this.repo, this.status?.pr || 0);
        amendPrReviewComment(this.status.pr, t.id, body, this.repo);
        /*
         * Only if the box is still this message's.
         *
         * Every other message's Edit stays live while this one saves - the buttons disable per
         * message, deliberately - so the person can open another editor during the round trip.
         * Clearing unconditionally closed that one and threw away what they had typed in it.
         */
        if (this.editingMsg === t.id) {
          this.editingMsg = 0;
          this.editMsgDraft = '';
        }
      } catch (e) {
        // The typing stays in the box on a failure: it is the thing that would be lost.
        this.error = e?.message || String(e);
        this.msgBusy = 0;

        return;
      }
      // The amend above drew the column from the held copy (prPushed): no read waits on it, which
      // is what `changeComment` learned - awaiting a rebuild is what made saving a comment feel slow.
      this.msgBusy = 0;
    },

    async dropMsg(c, t) {
      // Before the question, not after it. Asking and then returning silently on a busy flag is
      // a confirmed delete that does nothing and says nothing - the one outcome a confirmation
      // dialog is supposed to make impossible.
      if (this.msgBusy) {
        return;
      }
      if (!await this.askQuestion({
        title:        'Delete this reply?',
        message:      'It is in a review you have not submitted, so it has not been seen by anyone. Deleting it removes it from GitHub.',
        confirmLabel: 'Delete',
        danger:       true,
      })) {
        return;
      }
      // Asked again: the dialog was open for as long as it took to read, and something else may
      // have started writing in the meantime.
      if (this.msgBusy) {
        return;
      }
      this.msgBusy = t.id;
      this.error = '';
      try {
        await deleteReviewComment(t.id, this.repo, this.status?.pr || 0);
        amendPrReviewComment(this.status.pr, t.id, null, this.repo);
        if (this.discussing[this.msgKey(t)]) {
          this.toggleDiscussMsg(c, t);
        }
        if (this.editingMsg === t.id) {
          this.editingMsg = 0;
          this.editMsgDraft = '';
        }
      } catch (e) {
        this.error = e?.message || String(e);
        this.msgBusy = 0;

        return;
      }
      // The amend above drew the column from the held copy (prPushed), which may be smaller now: a
      // composed column is whole, not a half-read one, so it is drawn as it is.
      this.msgBusy = 0;
    },

    toggleDiscussMsg(c, t) {
      const key = this.msgKey(t);
      const open = !this.discussing[key];

      this.discussing = { ...this.discussing, [key]: open };
      if (open) {
        this.saveDiscussion(key, this.discussSession[key] || '');
      } else {
        forgetDiscussion(this.repo, this.status?.pr || 0, key);
      }
    },

    rememberMsgDiscussion(t, session) {
      const key = this.msgKey(t);

      this.discussSession = { ...this.discussSession, [key]: session };
      if (this.discussing[key]) {
        this.saveDiscussion(key, session);
      }
    },

    /**
     * Talk one finding over with the agent, in a conversation of its own under the card.
     *
     * Opening is remembered and closing is the only thing that forgets. A discussion used to
     * live as long as this component did, so a refresh - or any navigation that remounted the
     * column - shut every one of them: the conversation itself survived in the agent pod, but
     * you had to know that, find the finding again and press Discuss a second time to get back
     * to something you were in the middle of. See recent.ts.
     */
    toggleDiscuss(c) {
      const open = !this.discussing[c.id];

      this.discussing = { ...this.discussing, [c.id]: open };
      if (open) {
        this.saveDiscussion(c.id, this.discussSession[c.id] || '');
      } else {
        forgetDiscussion(this.repo, this.status?.pr || 0, c.id);
      }
    },

    /** The conversation this discussion is, kept with the fact that it is open. */
    rememberDiscussion(c, session) {
      this.discussSession = { ...this.discussSession, [c.id]: session };
      if (this.discussing[c.id]) {
        this.saveDiscussion(c.id, session);
      }
    },

    /**
     * Forget a remembered discussion whose finding is no longer here.
     *
     * The API hands a deleted comment's id to the next one filed, so a record left behind
     * would one day reopen under a different finding - the same trap WorkspacePr guards with
     * `discussionMade`. Only run once findings have actually been read: an empty list during
     * the first second of a load is not evidence that anything was deleted.
     */
    pruneDiscussions() {
      const pr = this.status?.pr || 0;
      const open = Object.keys(this.discussing).filter((id) => this.discussing[id]);

      if (!pr || !open.length || !this.shownComments.length) {
        return;
      }
      /*
       * Cards AND the pending replies inside them.
       *
       * A discussion on a draft reply is keyed by the message, which is in no card's `id`, so a
       * set built from cards alone called every one of them deleted and shut it a second after
       * it opened.
       */
      const here = new Set(this.shownComments.flatMap((c) => [
        String(c.id),
        ...(c.thread || []).filter((t) => t.pending).map((t) => this.msgKey(t)),
        ...(c.drafts || []).map((r) => `rd${ r.id }`),
      ]));
      const gone = open.filter((id) => !here.has(String(id)));

      if (!gone.length) {
        return;
      }
      this.discussing = { ...this.discussing, ...Object.fromEntries(gone.map((id) => [id, false])) };
      gone.forEach((id) => forgetDiscussion(this.repo, pr, id));
    },

    /**
     * Keep a discussion this tab opened (or the conversation it turned out to be) in the person's
     * preferences. While the save is out it is never shut for being missing from a push; if it fails it
     * stays open here and is forgotten as heard, so the save's own undo cannot close it either.
     */
    saveDiscussion(key, session) {
      this.discussSaving = { ...this.discussSaving, [key]: true };
      rememberOpenDiscussion(this.repo, this.status?.pr || 0, key, session).then((kept) => {
        const { [key]: done, ...saving } = this.discussSaving;

        this.discussSaving = saving;
        if (!kept) {
          const { [key]: lost, ...heard } = this.discussionsHeard;

          this.discussionsHeard = heard;
        }
      });
    },

    /** The discussions this person has open on this pull request, on any device, reopened as they are. */
    async restoreDiscussions() {
      const pr = this.status?.pr || 0;

      if (!pr) {
        return;
      }
      this.applyDiscussions(await openDiscussions(this.repo, pr).catch(() => ({})));
    },

    /**
     * What the person has open on this pull request, opened here as it is there and shut here once it
     * is shut there: another device's Discuss or close arrives as a push of their preferences. Only a
     * discussion this column had heard was open is shut by its absence, so one opened here a moment
     * ago and not yet in a push is left alone.
     */
    applyDiscussions(open) {
      const ids = Object.keys(open || {});
      // Not one this tab is still saving: its save may be on its way, or failing, and either way it is open here.
      const shut = Object.keys(this.discussionsHeard).filter((id) => !open[id] && !this.discussSaving[id]);

      this.discussionsHeard = { ...open };
      if (!ids.length && !shut.length) {
        return;
      }
      this.discussing = {
        ...this.discussing,
        ...Object.fromEntries(shut.map((id) => [id, false])),
        ...Object.fromEntries(ids.map((id) => [id, true])),
      };
      this.discussSession = {
        ...this.discussSession,
        ...Object.fromEntries(ids.filter((id) => open[id].session).map((id) => [id, open[id].session])),
      };
    },

    /** One change to a finding: run it, forget the memoised PR, and read the column again. */
    /**
     * One change to one draft comment, and nothing more than that.
     *
     * Every one of these - edit the text, mark it good, delete it - is a local write. The
     * comment does not go near GitHub until the review is submitted, and the API answers in
     * about forty milliseconds.
     *
     * What made saving an edit feel slow was everything after it: the page forgot the whole
     * pull request and then AWAITED a full re-read, which is half a dozen GitHub calls behind
     * the API and up to twenty seconds on a large pull request, with the button disabled and
     * the spinner up the entire time. All of it to get one field it had just been handed back
     * into the copy it was holding.
     *
     * So the held copy is amended with the answer instead (`amendPrComment`), and the only
     * thing left to wait for is the write. The evidence is rebuilt from that copy - local, no
     * network - and the stage is refreshed without forcing GitHub, because none of these
     * changes can alter anything GitHub knows. The ordinary poll still corrects everything on
     * its own schedule.
     */
    async changeComment(c, run) {
      if (this.commentBusy) {
        return;
      }
      this.commentBusy = c.id;
      this.error = '';
      try {
        const updated = await run();

        // `deleteComment` answers with nothing, which is how a removal is told from an edit.
        //
        // With the repository, which this was missing. The cache is keyed `<repo>#<number>`, so
        // on a workspace that is not rancher/dashboard the amend landed under a key nothing
        // reads and the edit stayed invisible until the next full read of the pull request -
        // the comment on screen still saying what it said before it was changed.
        amendPrComment(this.status.pr, c.id, updated?.id ? updated : null, this.repo);
      } catch (e) {
        this.error = e?.message || String(e);
        this.commentBusy = 0;

        // A write that failed leaves the page exactly as it was; re-reading would only redraw
        // the same thing, and the error above is what there is to say about it. `false` is the
        // part the caller needs: see saveEdit, which used to throw the typing away regardless.
        return false;
      }
      this.commentBusy = 0;

      // The amend above drew the column from the held copy (prPushed), and the write's own push
      // follows it; only the stage is asked for. Not awaited: the button is already free.
      this.refreshStatus(false);

      return true;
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
     * More of the file around a thread's hunk, read from the PR's head and put above or below
     * the rows it already has.
     */
    async extend(c, where) {
      const store = where === 'up' ? this.moreAbove : this.moreBelow;
      const had = store[c.id] || 0;
      const rows = c.rows.filter((r) => r.newN);

      if (!rows.length || !c.headSha || !c.path) {
        return;
      }
      const first = rows[0].newN - had;
      const last = rows[rows.length - 1].newN + had;
      const from = where === 'up' ? Math.max(1, first - 20) : last + 1;
      const to = where === 'up' ? first - 1 : last + 20;

      if (to < from) {
        return;
      }
      try {
        const text = await prFile(this.status.pr, c.path, c.headSha, this.repo);
        const extra = contextRows(c.path, text, from, to);

        if (where === 'up') {
          this.moreAbove = { ...this.moreAbove, [c.id]: had + extra.length, [`${ c.id }-rows`]: [...extra, ...(this.moreAbove[`${ c.id }-rows`] || [])] };
        } else {
          this.moreBelow = { ...this.moreBelow, [c.id]: had + extra.length, [`${ c.id }-rows`]: [...(this.moreBelow[`${ c.id }-rows`] || []), ...extra] };
        }
      } catch (e) {
        this.error = `More of ${ c.path } could not be read: ${ e?.message || e }`;
      }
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

    /** Which thread a paged section is on, clamped to what it holds. */
    /** "6 threads · 2 waiting", for the Conversation heading: how much, and how much is yours. */
    threadSummary(item) {
      const all = item.items || [];
      const waiting = all.filter((c) => !c.answered && !c.sent).length;

      return `${ all.length } thread${ all.length === 1 ? '' : 's' }${ waiting ? ` · ${ waiting } waiting` : ' · all answered' }`;
    },

    /**
     * A page number's colour: yellow while something of yours is written and not on GitHub, green
     * once it is (yours is the last word there), plain otherwise.
     *
     * A finding is the agent's comment for your review, so its unsent state is the finding itself:
     * yellow until the review goes out, green when approved to go with it. A thread is GitHub's:
     * an agent's draft reply or a pending review comment is the unsent thing in it.
     */
    /** Items for Pager's numbered status pills on a paged review/comments section. */
    pagerItems(item) {
      return (item?.items || []).map((c, n) => ({
        key:   c.id || n,
        label: n + 1,
        tone:  this.pageTone(c),
        fresh: !!c.fresh,
        title: `${ c.where }${ c.fresh ? ' · replied since your review' : '' }${ this.pageNote(c) }`,
      }));
    },

    onThreadTouchStart(event) {
      if (!event.touches || event.touches.length !== 1 || isSwipeExcluded(event.target, event.currentTarget)) {
        this._threadSwipe = null;

        return;
      }
      this._threadSwipe = {
        x:    event.touches[0].clientX,
        y:    event.touches[0].clientY,
        axis: '',
        el:   event.currentTarget,
      };
    },

    onThreadTouchMove(section, item, event) {
      const s = this._threadSwipe;

      if (!s || !item?.paged || (item.items?.length || 0) <= 1 || !event.touches || event.touches.length !== 1) {
        return;
      }
      const dx = event.touches[0].clientX - s.x;
      const dy = event.touches[0].clientY - s.y;

      if (!s.axis) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
          return;
        }
        s.axis = Math.abs(dx) >= Math.abs(dy) * 1.1 ? 'x' : 'y';
      }
      if (s.axis !== 'x' || !s.el?.style) {
        return;
      }
      const at = this.pageOf(section, item);
      const blocked = (dx < 0 && at >= item.items.length - 1) || (dx > 0 && at <= 0);
      const offset = blocked
        ? Math.sign(dx) * Math.min(40, Math.abs(dx) * 0.25)
        : dx;

      s.el.style.transition = 'none';
      s.el.style.transform = `translate3d(${ offset.toFixed(1) }px, 0, 0)`;
    },

    onThreadTouchEnd(section, item, event) {
      const s = this._threadSwipe;

      this._threadSwipe = null;
      if (!s || !item?.paged || (item.items?.length || 0) <= 1 || !event.changedTouches?.length) {
        if (s?.el?.style) {
          s.el.style.transition = '';
          s.el.style.transform = '';
        }

        return;
      }
      const dx = event.changedTouches[0].clientX - s.x;
      const dy = event.changedTouches[0].clientY - s.y;
      const dir = swipeDirection(dx, dy);
      const el = s.el;
      const at = this.pageOf(section, item);
      const canTurn = (dir > 0 && at < item.items.length - 1) || (dir < 0 && at > 0);

      if (dir && canTurn) {
        if (el?.style) {
          const width = Math.max(el.clientWidth || 320, 240);
          const exitX = dir > 0 ? -width : width;
          const enterX = dir > 0 ? Math.round(width * 0.55) : -Math.round(width * 0.55);

          el.style.transition = 'transform 130ms cubic-bezier(0.4, 0, 1, 1), opacity 130ms ease';
          el.style.transform = `translate3d(${ exitX }px, 0, 0)`;
          el.style.opacity = '0';
          setTimeout(() => {
            this.turn(section, item, dir, event);
            el.style.transition = 'none';
            el.style.transform = `translate3d(${ enterX }px, 0, 0)`;
            el.style.opacity = '0';
            void el.offsetWidth;
            el.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease';
            el.style.transform = 'translate3d(0, 0, 0)';
            el.style.opacity = '1';
            setTimeout(() => {
              el.style.transition = '';
              el.style.transform = '';
              el.style.opacity = '';
            }, 230);
          }, 130);
        } else {
          this.turn(section, item, dir, event);
        }
      } else if (s.axis === 'x' && el?.style) {
        el.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = 'translate3d(0, 0, 0)';
        setTimeout(() => {
          el.style.transition = '';
          el.style.transform = '';
        }, 230);
      }
    },

    pageTone(c) {
      if (c.local) {
        return c.answered ? '' : c.status === 'approved' ? 'sent' : 'pending';
      }
      // A thread with a drafted reply wears the reply's state, as a finding does: amber until it is
      // marked good, green once it is (every one, where there are two).
      if (c.drafts?.length) {
        return c.drafts.every((d) => d.status === 'approved') ? 'sent' : 'pending';
      }
      if (c.pending) {
        return 'pending';
      }

      return c.sent || c.answered ? 'sent' : '';
    },

    pageNote(c) {
      const tone = this.pageTone(c);

      if (c.local) {
        return tone === 'sent' ? ' · approved' : tone === 'pending' ? ' · not sent yet' : '';
      }

      if (c.drafts?.length) {
        return tone === 'sent' ? ' · reply marked good' : ' · reply to mark good';
      }

      return tone === 'pending' ? ' · has an unsent reply' : tone === 'sent' ? ' · your reply is sent' : ' · waiting';
    },

    /**
     * Which thread a paged section is on. Until somebody turns a page, the first one with
     * something new in it - a reply since your review, or an answer an agent drafted - because
     * that is what the section was opened to read, and page 1 of 14 in file order was rarely it.
     */
    pageOf(section, item) {
      const chosen = this.pages[section.id] ?? this.pages[section.title];
      const start = chosen ?? Math.max(0, (item.items || []).findIndex((c) => c.fresh || (c.drafts && c.drafts.length)));

      return Math.min(start, Math.max(0, item.items.length - 1));
    },

    /**
     * Open the thread a "Since you last spoke" row is about, wherever this stage lists it: your
     * threads first, then the whole conversation, then any other section that has it. A row with
     * no thread - a comment on the conversation, a verdict - opens the conversation.
     */
    openThreadById(thread) {
      const order = ['your-threads', 'pull-request'];
      const sections = [...this.evidence].sort((a, b) => {
        const rank = (s) => (order.includes(s.id) ? order.indexOf(s.id) : order.length);

        return rank(a) - rank(b);
      });

      for (const section of sections) {
        for (const item of section.items || []) {
          const index = thread && item.kind === 'comments' ? (item.items || []).findIndex((c) => Number(c.id) === Number(thread) || (c.thread || []).some((t) => Number(t.id) === Number(thread))) : -1;

          if (index >= 0) {
            this.opened = section.id;
            this.goTo(section, index);

            return;
          }
        }
      }
      if (this.evidence.some((s) => s.id === 'pull-request')) {
        this.opened = 'pull-request';
      }
    },

    /**
     * Mark an agent's draft good, or take the mark off - shown at once, put back if the write fails.
     *
     * A draft is no longer sent on its own (2026-11-19): each is marked good, and once every one is
     * they go out together as one review (sendReplies), as the findings do.
     */
    async markDraft(t) {
      const rd = t.rd;
      const before = rd.status === 'approved' ? 'approved' : 'pending';
      const next = before === 'approved' ? 'pending' : 'approved';

      if (this.msgBusy) {
        return;
      }
      this.msgBusy = t.id;
      this.draftError(t, '');
      rd.status = next;
      try {
        await markReplyDraft(this.status.pr, rd.id, next, this.repo);
      } catch (e) {
        rd.status = before;
        this.draftError(t, `The draft was not marked: ${ e?.message || e }`);
      } finally {
        this.msgBusy = 0;
      }
    },

    /**
     * The drafted replies in a section, and how many are marked good: every one must be before they
     * can go out together. Null where there is none.
     */
    repliesToSend(section, item) {
      if (!this.status?.pr || item?.kind !== 'comments') {
        return null;
      }
      const drafts = (item.items || []).filter((c) => !c.local).flatMap((c) => c.drafts || []);

      if (!drafts.length) {
        return null;
      }
      const good = drafts.filter((d) => d.status === 'approved').length;

      return { all: drafts.length, good, ready: good === drafts.length };
    },

    /**
     * Every drafted reply as one review of yours, and or a review asked for again - `how` is a
     * REPLY_SENDS id, what the split button picked. Nothing is sent one comment at a time.
     */
    async sendReplies(how = 'send') {
      const pr = this.status?.pr;

      if (this.postingReplies || !pr) {
        return;
      }
      this.postingReplies = how;
      this.error = '';
      try {
        const done = await sendReplyDrafts(pr, this.repo, how === 'send' ? {} : { rerequest: how === 'rerequest' ? 'only' : true });
        const said = [
          done.sent ? `${ done.sent } repl${ done.sent === 1 ? 'y' : 'ies' } sent as one review` : '',
          done.rerequested?.length ? `review asked of ${ done.rerequested.join(', ') } again` : '',
        ].filter(Boolean).join('; ');

        this.notice = `${ said ? `${ said[0].toUpperCase() }${ said.slice(1) }` : 'Nothing was sent' } on PR #${ pr }.${ done.rerequestError ? ` The review was not asked for again: ${ done.rerequestError }` : '' }`;
        await this.refreshEvidence(true);
      } catch (e) {
        this.noteError(e);
      } finally {
        this.postingReplies = '';
      }
    },

    /** Set or clear the banner under a draft. */
    draftError(t, text) {
      const next = { ...this.draftErrors };

      if (text) {
        next[t.id] = text;
      } else {
        delete next[t.id];
      }
      this.draftErrors = next;
    },

    /** Edit on a draft saves back into the draft; nothing goes to GitHub until Send it. */
    async saveDraftEdit(t) {
      const body = this.editMsgDraft.trim();

      if (!body || this.msgBusy) {
        return;
      }
      this.msgBusy = t.id;
      this.draftError(t, '');
      try {
        await updateReplyDraft(this.status.pr, t.rd.id, body, this.repo);
        // Drawn with the new text now, ahead of the rebuild that will say the same.
        t.rd.body = body;
        if (this.editingMsg === t.id) {
          this.editingMsg = 0;
          this.editMsgDraft = '';
        }
      } catch (e) {
        this.draftError(t, `The draft was not saved: ${ e?.message || e }`);
        this.msgBusy = 0;

        return;
      }
      // The review document's push draws the column with the new wording (prPushed).
      this.msgBusy = 0;
    },

    async dropDraft(c, t) {
      if (this.msgBusy) {
        return;
      }
      this.msgBusy = t.id;
      this.draftError(t, '');
      try {
        await discardReplyDraft(this.status.pr, t.rd.id, this.repo);
        this.closeDraft(t);
        await this.refreshEvidence(true);
      } catch (e) {
        this.draftError(t, `The draft was not discarded: ${ e?.message || e }`);
      } finally {
        this.msgBusy = 0;
      }
    },

    /** A draft that is gone takes its editor and its discussion with it. */
    closeDraft(t) {
      if (this.editingMsg === t.id) {
        this.editingMsg = 0;
        this.editMsgDraft = '';
      }
      if (this.discussing[t.id]) {
        this.discussing = { ...this.discussing, [t.id]: false };
        forgetDiscussion(this.repo, this.status?.pr || 0, t.id);
      }
    },

    shownThreads(section, item) {
      return item.paged && item.items.length > 1 ? [item.items[this.pageOf(section, item)]] : item.items;
    },

    turn(section, item, by, event) {
      this.goTo(section, Math.min(Math.max(0, this.pageOf(section, item) + by), item.items.length - 1), event);
    },

    /*
     * By id: several titles carry a count, and a count that changes would lose the page.
     *
     * From the pager itself (`event`), the new thread is brought up to start under it. The pager
     * stays pinned at the top of the scroll now (see `__pager`), so a turn made from deep in one long
     * thread opened the next that far down; only when the list's top is above the view, so a turn
     * made from the top of the list moves nothing. The scroller's own offset rather than
     * scrollIntoView, which also moves every scrollable ancestor.
     */
    goTo(section, index, event) {
      this.pages = { ...this.pages, [section.id || section.title]: index };
      this.$nextTick(() => this.centerPages());
      const list = event?.currentTarget?.closest?.('.workspace-rail__comments');

      if (!list) {
        return;
      }
      this.$nextTick(() => {
        let box = list.parentElement;

        while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) {
          box = box.parentElement;
        }
        if (!box) {
          return;
        }
        const above = list.getBoundingClientRect().top - box.getBoundingClientRect().top - (parseFloat(getComputedStyle(box).paddingTop) || 0);

        if (above < 0) {
          box.scrollTop += above;
        }
      });
    },

    rowsAround(c) {
      return [...(this.moreAbove[`${ c.id }-rows`] || []), ...c.rows, ...(this.moreBelow[`${ c.id }-rows`] || [])];
    },

    async toggleCommit(c, item) {
      const open = !this.openCommits[c.sha];

      this.openCommits = { ...this.openCommits, [c.sha]: open };
      if (open && !(c.sha in this.commitFiles)) {
        this.commitFiles = { ...this.commitFiles, [c.sha]: null };
        this.commitFiles = { ...this.commitFiles, [c.sha]: await commitFiles(this.workspace.name, item.pr || 0, c.sha).catch(() => []) };
      }
    },

    toggleComment(c) {
      this.openComments = { ...this.openComments, [c.id]: !(this.openComments[c.id] ?? !c.answered) };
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
      if (tab.name && this.conversations.some((c) => c.id === tab.name)) {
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
     *   - a finding's discussion, which is drawn under that finding and may be closed, and on a
     *     column that is paged may not even be the finding on show.
     *   - the strip, where it is a tab that might be a screen below the fold.
     *   - the larger view, when that is already up: the person asked for the big window, so the
     *     window is what switches rather than something behind it.
     */
    async goToAsk(ask) {
      if (ask.comment) {
        const place = this.placeOfFinding(ask.comment);

        if (place) {
          this.goTo(place.section, place.index);
          if (!this.discussing[ask.comment]) {
            this.discussing = { ...this.discussing, [ask.comment]: true };
            this.saveDiscussion(ask.comment, this.discussSession[ask.comment] || '');
          }
          await this.$nextTick();
          this.showAsk(`finding-${ ask.comment }`);

          return;
        }

        /*
         * Its finding is not drawn on this stage - a discussion left from a round this view is
         * not looking at, or a comment that has since gone. There is nowhere on the page to
         * point at, so the window is the honest answer: a link that scrolls to nothing is worse
         * than one that opens something.
         */
        this.currentConversation = ask.id;
        this.popped = true;

        return;
      }

      this.liveShown = ask.id;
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
     * pull request, the branch or the report for it. Until step 14 an item's push threw the held
     * pull request away and read the whole column again, and a comment's change marker, polled, did
     * the same: once per finding a submit stamped.
     */
    holdPrFrames() {
      this.stopPr?.();
      this.stopPr = null;
      const pr = this.status?.pr || 0;

      if (pr) {
        this.stopPr = holdPr(this.repo, pr, (d, why) => {
          // The frames already held are what the column's read composed: nothing has moved.
          if (why !== 'held') {
            this.prPushed(d);
          }
        });
      }
    },

    /** The column drawn again from a pushed pull request, with everything else as the last read had it. */
    async prPushed(d) {
      if (this.reading) {
        this.prPending = d;

        return;
      }
      const stage = this.shown;
      const sections = await recomposeEvidence(this.workspace?.name || '', this.status, stage, d);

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

    /** Where a finding is drawn: its section, and its page in that section's pager. */
    placeOfFinding(id) {
      const want = String(id);
      // A `gh<id>` key is a draft reply, which is a message inside a card rather than a card:
      // the place to go is the card holding it, so the pager turns to the thread the person's
      // question is actually about instead of finding nothing and staying where it is.
      const reply = /^gh(\d+)$/.exec(want);

      for (const section of this.evidence) {
        for (const item of section.items) {
          if (item.kind !== 'comments') {
            continue;
          }
          const index = reply
            ? item.items.findIndex((c) => (c.thread || []).some((t) => t.pending && String(t.id) === reply[1]))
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
    showAsk(key) {
      this.flash = key;
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => {
        this.flash = '';
      }, 2400);

      const box = this.$el;
      const el = box?.querySelector?.(`[data-ask="${ key }"]`);

      if (!el) {
        return;
      }
      if (box.scrollHeight <= box.clientHeight + 4) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

        return;
      }
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;

      box.scrollTo({ top: Math.max(0, top - 16), behavior: 'smooth' });
    },

    /** The live conversation a tab is for; its `name` is the conversation id (see the Tab loop). */
    liveByTab(name) {
      return this.liveConversations.find((c) => c.id === name) || null;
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

    /**
     * Bring a conversation whose pane is gone back up, and show it. The pane is started detached
     * in the agent pod on the same id, so the transcript, the name and the scrollback are all
     * still there - the terminal below attaches to it once the next `refreshLive` sees it alive.
     * Nothing is started until this is pressed: opening the workspace never revives an agent.
     */
    async resumeConversation(conversation) {
      if (this.resuming) {
        return;
      }
      this.resuming = conversation.id;
      try {
        const workspace = conversation.workspace || this.workspace.name;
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
        await prepareWorkspaceNow(workspace);
        await startPaneDetached(workspace, conversation.id);
        this.showConversation(conversation.id);
        focusConversation(conversation.id);
        await this.refreshLive();
      } catch (e) {
        this.noteError(e);
      } finally {
        this.resuming = '';
      }
    },

    /** The larger view, on the conversation the panel is showing rather than the select's. */
    popLive() {
      if (this.shownLive) {
        this.currentConversation = this.shownLive.id;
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
        const forked = await forkConversation(conversation.workspace || this.workspace.name, conversation);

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
      const renamed = await renameConversation(conversation.workspace || this.workspace.name, conversation.id, title).then(() => true).catch(() => false);

      if (renamed) {
        this.conversations = this.conversations.map((c) => (c.id === conversation.id ? { ...c, title } : c));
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
      this.error = '';
      try {
        const holder = typeof cli === 'string' ? cli : '';
        const started = await createConversation({
          ...launch, workspace: this.workspace.name, cli: holder, start: true, prepare: true,
        });

        this.choosing = false;

        await this.loadConversations();
        // On its tab, with the cursor in its box: the strip has to be told, or the new tab sat behind the old one.
        this.showConversation(started.id);
        focusConversation(started.id);
        await this.refreshLive();
      } catch (e) {
        this.noteError(e);
      } finally {
        this.starting = false;
      }
    },

    /** Close a live conversation from its tab header; the next tick drops it from the strip. */
    async closeLive(conversation) {
      await endConversation(conversation.workspace || this.workspace.name, conversation.id).catch(() => {});
      await this.refreshLive();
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
      const states = await workspaceAgentStates(this.workspace.name).catch(() => null);

      if (!states) {
        return;
      }
      // Over the same conversations as the tabs, so the total is of the ones this page shows.
      const heard = await heardConversations().catch(() => null);

      if (heard) {
        this.chatCost = conversationsCostIn(heard, Object.keys(states));
      }

      const next = {};

      for (const [id, state] of Object.entries(states)) {
        if (state !== 'none') {
          next[id] = state;
        }
      }
      const before = Object.keys(this.live).sort().join(',');
      const after = Object.keys(next).sort().join(',');

      this.live = next;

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

    async loadConversations() {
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
      const found = await listConversations(this.workspace.name).catch(() => null);

      if (!found) {
        return;
      }

      this.conversations = found;
      /*
       * A conversation that has gone is not one to keep pointing at - but what replaces it is
       * this workspace's own newest, not the raw list's.
       *
       * The raw list holds every discussion opened under a finding, and those are newer than
       * the review nearly by definition: so on a PR with six of them this defaulted, on every
       * poll, to a thread about one line of one file - which is where `say` then sent the next
       * thing any button asked for. See `mine`.
       */
      if (!this.conversations.some((c) => c.id === this.currentConversation)) {
        // The one picked before the page was loaded again, while it is still there (page-memory.mjs).
        const kept = readKept(`conversation.${ this.workspace.name }`);
        const own = this.mine(this.conversations);

        this.currentConversation = this.conversations.some((c) => c.id === kept) ? kept : own[own.length - 1]?.id || '';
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
      // Where it goes and how is stage-actions.ts's, so the Focus deck sends the same way; the
      // strip on show is the first choice, which is what "into the conversation" means here.
      const { conversation, running, started } = await sayInWorkspace(this.workspace.name, title, text, {
        reuse, from, focused: this.liveShown, current: this.currentConversation, pr: this.status?.pr || 0,
      });

      await this.loadConversations();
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

      let board = null;
      let boardError = '';

      if (edited) {
        // An edited prompt goes round startIssueFix, so the board move it makes is made here.
        const moved = setIssueStatus(this.repo, this.issue).catch((e) => {
          boardError = e?.message || String(e);

          return null;
        });

        await this.say(`Fix #${ this.issue }`, expandPrompt(edited, this.varsNow()), true);
        board = await moved;
      } else {
        ({ board = null, boardError = '' } = await startIssueFix(this.$store, { number: this.issue, title: this.workspace.title || '' }, this.repo));
      }
      this.notice = [
        'The fix is running; it opens the PR when it is done.',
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
        return;
      }
      const editedReview = this.prompts.startReview;

      if (editedReview) {
        await this.say(`Review #${ this.pr }`, expandPrompt(editedReview, this.varsNow()), true);
      } else {
        // This workspace's repository, not the product's: a review started on a pull request in
        // another repository asked GitHub about rancher/dashboard and got somebody else's number.
        await startPrReview(this.$store, { number: this.pr, title: this.workspace.title || '' }, this.repo, this.workspace.name);
      }
      this.notice = 'The review has started; its findings land on the left as it goes.';
      await this.loadConversations();
      await this.refreshStatus();
    },

    async markReady() {
      const pr = this.status?.pr;

      if (!pr) {
        throw new Error('There is no PR to mark ready yet.');
      }
      const body = await prBodyNow(this.repo, pr);
      const checked = tickAllTasks(body);

      if (checked !== body) {
        await describePr(this.repo, pr, { body: checked });
        amendPrBody(pr, checked, this.repo);
      }
      await markReadyForReview(this.repo, pr);
      const issueRef = this.issue ? { repo: this.repo, number: this.issue } : closingRefs(body, this.repo)[0] || null;
      let board = null;
      let boardError = '';

      if (issueRef) {
        board = await setIssueStatus(issueRef.repo, issueRef.number, ['review', 'in review']).catch((e) => {
          boardError = e?.message || String(e);

          return null;
        });
      }
      this.notice = [
        `PR #${ pr } checklist checked and marked ready for review.`,
        board?.changed ? `#${ issueRef.number } is now ${ board.name } on ${ board.project || 'its board' }.` : '',
        boardError ? `Issue #${ issueRef.number } board status could not be set to Review: ${ boardError }` : '',
      ].filter(Boolean).join(' ');
      await this.settle();
    },

    async answerFeedback() {
      const pr = this.status?.pr;

      if (!pr) {
        throw new Error('There is no PR to answer feedback on.');
      }
      // Into the fix's own conversation when there is one - it has the context of every round -
      // and a new one named for the PR otherwise.
      await this.say(`Feedback on #${ pr }`, this.promptOf('answerFeedback'), true, `Feedback on #${ pr }`, 'Answering the feedback');
    },

    /** The branch up for review: push, the recordings, the draft PR - the my-pr-create skill. */
    async openPr() {
      await this.say('', this.promptOf('openPr'), true, '', 'Putting it up for review: the agent pushes the branch, uploads the recordings and opens the draft PR');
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

      if (edited) {
        // The person's own words, into a conversation named for the step - the same path
        // startFix and startReview take when their prompt has been edited.
        await this.say(`${ TRIAGE_ACTIONS[action].label } ${ this.bug }`, expandPrompt(edited, this.varsNow()), true);
      } else {
        await startJiraTriage(this.$store, { key: this.bug, summary: this.workspace.title || '' }, action, this.repo);
      }
      this.notice = `${ TRIAGE_ACTIONS[action].label } is running on ${ this.bug }; what it concludes comes back here for you to apply.`;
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

    openBugInJira() {
      window.open(`${ JIRA_BASE }/browse/${ this.bug }`, '_blank', 'noopener');
    },

    /**
     * Something was written to the ticket, so everything drawn from it is now wrong.
     *
     * Both halves: the status is what the stepper and the headline are built from, and the column
     * holds the proposal that has just been taken. `true` forces the read rather than taking what
     * was last known, which is the copy that still says the old status.
     */
    async bugChanged() {
      await this.refreshStatus(true);
      await this.refreshEvidence();
    },

    async reviewAgain() {
      if (!await this.reviewWorthStarting(this.status?.pr || this.pr)) {
        return;
      }
      // The notice is `say`'s now, because it is the only one that knows where the prompt went.
      // This said "in the review conversation" whatever happened, which is how six discussions
      // came to be reviewing new commits with the page reporting otherwise. See sentNotice.
      await this.say('', this.promptOf('reviewAgain'), true, '', 'Reviewing the new commits');
    },

    /** The approval, written rather than fired: a message, and the evidence for it. */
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
      if (this.evidenceToUpload() > 0) {
        const session = await githubBrowserSession();

        if (!session.signedIn) {
          this.error = `${ session.detail } Nothing has been submitted.`;

          return;
        }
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
        message:      'They become public comments on GitHub, and there is no unsending them. Anything you write here goes at the top of the review.',
        input:        true,
        // Leaving it empty is an answer: the review goes with its line comments and says
        // nothing at the top, which is what most reviews do. Without this the dialog refused to
        // confirm an empty box and there was no way past it at all.
        optional:     true,
        placeholder:  'A word about the change as a whole - optional',
        confirmLabel: event === 'REQUEST_CHANGES' ? 'Ask for changes' : (event === 'APPROVE' ? 'Ship it' : 'Post comments'),
      });

      if (note === null) {
        return;
      }
      const { url, posted, moved } = await submitReview(this.status.pr, this.repo, event, note);

      this.notice = `${ posted } comment${ posted === 1 ? '' : 's' } posted to PR #${ this.status.pr } ${ what }.${ movedNote(moved) }${ url ? ` ${ url }` : '' }`;
      await this.settle();
    },

    /**
     * How far the findings section is through being marked: every finding and how many are
     * marked good, and whether all of them are - which is when they can go out together. Null for
     * any other section, and for one with nothing left to send.
     */
    findingsToPost(section, item) {
      // Both of the findings' sections: "so far", while the agent is still reviewing, and "to go
      // through" once it is done. Going through them can start in either.
      if (!['findings', 'findings-so-far'].includes(section?.id) || !this.status?.pr) {
        return null;
      }
      const findings = (item.items || []).filter((c) => c.local && !c.answered);

      if (!findings.length) {
        return null;
      }
      const good = findings.filter((c) => c.status === 'approved').length;

      return { all: findings.length, good, ready: good === findings.length };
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

    /**
     * Every finding, marked good, as one review with a verdict: the comments posted together, in
     * one go, as changes to make, an approval or plain comments - `verdict` is a FINDING_VERDICTS
     * id, what the pager's split button picked.
     */
    async postAllFindings(verdict = this.findingVerdict) {
      if (this.postingFindings) {
        return;
      }
      const event = FINDING_VERDICTS.find((v) => v.id === verdict)?.event;

      if (!event) {
        return;
      }
      this.postingFindings = verdict;
      this.error = '';
      try {
        await this.submitFindings(event);
      } catch (e) {
        this.noteError(e);
      } finally {
        this.postingFindings = '';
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

    async openApprove() {
      if (!this.status?.pr) {
        throw new Error('This workspace is not named for a PR.');
      }
      this.approving = { message: '', error: '' };
    },

    async approve() {
      if (this.approveBusy) {
        return;
      }
      this.approveBusy = 'approve';
      try {
        const { url, discarded } = await approvePr(this.status.pr, this.approving.message.trim(), this.repo);

        this.approving = null;
        this.notice = `PR #${ this.status.pr } approved${ discarded ? `; ${ discarded } unsubmitted comment${ discarded === 1 ? '' : 's' } dropped` : '' }.${ url ? ` ${ url }` : '' }`;
        await this.settle();
      } catch (e) {
        this.approving = { ...this.approving, error: e?.message || String(e) };
      } finally {
        this.approveBusy = '';
      }
    },

    /** Restart CI, for an approved fix whose checks went red: the failed jobs of each run behind a failing check. */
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

    async rerunCi() {
      const pr = this.status?.pr;

      if (!pr) {
        return;
      }
      const runs = await rerunPrCi(pr, this.repo);

      this.notice = runs ? `Restarted the failed jobs of ${ runs } workflow run${ runs === 1 ? '' : 's' } on PR #${ pr }. CI under For review follows them.` : `Nothing has failed on PR #${ pr }: there is no CI to restart.`;
    },

    /** Merging, for a fix whose PR is the person's own. A reviewer never sees this. */
    async merge() {
      const pr = this.status?.pr;

      if (!pr || !await this.askQuestion({
        title: `Merge PR #${ pr }?`, confirmLabel: 'Merge',
      })) {
        return;
      }
      await mergePr(pr, this.repo);
      this.notice = `PR #${ pr } merged.`;
      await this.settle();
    },

    async remove() {
      if (!await this.askQuestion({
        title:        `Delete the workspace ${ this.workspace.name }?`,
        message:      "The PR and the conversations' transcripts stay.",
        confirmLabel: 'Delete',
        danger:       true,
      })) {
        return;
      }
      await deleteWorkspace(this.$store, this.workspace.name);
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

  },
};
</script>

<template>
  <Box
    inset
    :fill="!narrow"
    :scroll="narrow ? 'none' : 'y'"
  >
    <Stack
      gap="4"
      :fill="!narrow"
    >
    <Banner
      v-if="error"
      :color="errorTone"
      :label="error"
    />
    <Banner
      v-if="notice"
      color="info"
      :label="notice"
    />
    <Banner
      v-if="setupBanner"
      :color="setupBanner.color"
      data-testid="dev-setup-banner"
    >
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiText as="p">
          {{ setupBanner.text }}
        </UiText>
        <UiButton
          v-if="setupBanner.retry"
          variant="secondary"
          size="small"
          :disabled="retryingSetup"
          @click="retrySetupNow"
        >
          {{ retryingSetup ? 'Retrying…' : 'Retry now' }}
        </UiButton>
      </Row>
    </Banner>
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

    <template v-if="status">
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiHeading :level="1">
          {{ title }}
        </UiHeading>
        <Row
          v-if="asks.length"
          gap="2"
          align="center"
          wrap
        >
          <UiChip
            v-for="ask in asks"
            :key="ask.id"
            size="sm"
            tone="attention"
            @click="goToAsk(ask)"
          >
            <UiIcon
              name="icon-chat"
              size="xs"
            />
            <UiText weight="medium">
              {{ ask.title }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              needs an answer
            </UiText>
          </UiChip>
        </Row>
      </Row>

      <StageSteps
        v-if="steps.length"
        :steps="steps"
        :current-index="currentIndex"
        :round="round"
        :shown="shown"
        :repeated="repeatedSteps"
        interactive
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

      <Section
        v-if="narrow"
        boxed
        inline
        variant="label"
        tone="raised"
        title="Conversations"
        data-ask="live"
      >
        <Stack gap="2">
          <Row
            v-for="c in railConversations"
            :key="c.id"
            gap="2"
            align="center"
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
              <RcButton
                variant="secondary"
                @click="savePhoneRename(c)"
              >
                Save
              </RcButton>
            </template>
            <SplitButton
              v-else
              :label="c.title || 'Conversation'"
              :options="CONVERSATION_ACTIONS"
              value="open"
              @pick="(what) => conversationAction(c, what)"
            >
              <UiDot
                size="xs"
                :tone="c.state === 'working' ? 'working' : c.state === 'waiting' ? 'waiting' : c.state === 'error' ? 'error' : 'muted'"
              />
              <UiText truncate>
                {{ c.title || 'Conversation' }}
              </UiText>
              <UiIcon
                name="icon-chevron-right"
                size="xs"
              />
            </SplitButton>
          </Row>
          <SplitButton
            label="New conversation"
            testid="dev-conversation-new-phone"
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
            New conversation
          </SplitButton>
        </Stack>
      </Section>

      <Stack
        v-if="action && steps.length"
        gap="2"
        role="group"
        :aria-label="action.headline"
      >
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
        <Section
          v-if="actionRow.length"
          boxed
          inline
          variant="label"
          tone="raised"
          title="Actions"
        >
          <component
            :is="narrow ? 'Stack' : 'Row'"
            :gap="narrow ? 2 : 3"
            :align="narrow ? 'stretch' : 'center'"
            :wrap="!narrow"
          >
            <template
              v-for="a in actionRow"
              :key="a.key"
            >
              <SplitButton
                v-if="a.split"
                :options="a.options"
                :value="a.value"
                :label="a.chosen.label"
                :disabled="!!busy"
                :variant="a.variant || 'secondary'"
                @pick="(id) => pickSplit(a, id)"
              >
                <UiSpinner
                  v-if="splitBusy(a)"
                  size="sm"
                />
                {{ a.chosen.label }}
              </SplitButton>
              <UiButton
                v-else
                variant="secondary"
                min-width="150px"
                :disabled="!!busy"
                :title="a.title"
                @click="a.skill ? runSkill(a.button) : run(a)"
                @mousedown="a.ai ? onAux(a.button || a, $event) : undefined"
                @auxclick="a.ai ? onAux(a.button || a, $event) : undefined"
              >
                <UiSpinner
                  v-if="busy === (a.skill || a.run)"
                  size="sm"
                />
                <UiIcon
                  v-else-if="a.ai"
                  name="icon-ai"
                  size="sm"
                />
                {{ a.label }}
              </UiButton>
            </template>
          </component>
        </Section>
      </Stack>

      <WorkspaceTools
        v-if="!workspace.preview"
        :workspace="workspace.name"
        :idle-stage="idleStage"
        :server="!leased"
        :repo="repo"
        @notice="notice = $event"
        @error="noteError"
      />

      <Section
        boxed
        inline
        variant="label"
        tone="raised"
        :title="lookingAhead ? `Ahead: ${ shownLabel }` : lookingBack ? `From ${ shownLabel }` : current || !steps.length ? 'For review' : 'Reading…'"
      >
        <UiText
          v-if="!forReviewEvidence.length && !linkedItems.length && !chatCostLabel && !ciChip && !approvalChip && !reviewersChip"
          size="sm"
          tone="muted"
        >
          {{ reading ? 'Reading…' : steps.length ? 'Nothing to show for this stage yet.' : 'Nothing to show yet.' }}
        </UiText>
        <Row
          v-else
          gap="2"
          align="center"
          wrap
        >
          <UiChip
            v-for="section in forReviewEvidence"
            :key="section.title"
            size="sm"
            subtle
            :data-section="section.id"
            @click="openCameBack(section)"
          >
            <template v-if="section.parts">
              <UiText
                v-for="(part, p) in section.parts"
                :key="p"
                size="xs"
                :tone="part.tone || 'default'"
              >
                {{ part.text }}
              </UiText>
            </template>
            <UiText
              v-else
              size="xs"
            >
              {{ section.title }}
            </UiText>
            <UiIcon
              name="icon-chevron-right"
              size="xs"
            />
          </UiChip>
          <UiChip
            v-for="link in linkedItems"
            :key="link.key"
            size="sm"
            subtle
            :href="link.url"
            external
            data-testid="dev-for-review-link"
            :title="`Open ${ link.label } on GitHub`"
          >
            <UiText size="xs">
              {{ link.label }}
            </UiText>
            <UiIcon
              name="icon-external-link"
              size="xs"
            />
          </UiChip>
          <UiChip
            v-if="ciChip"
            size="sm"
            subtle
            :tone="ciChip.tone || 'default'"
            :href="ciChip.url || ''"
            external
            data-testid="dev-for-review-ci"
            :title="ciChip.title"
          >
            <UiText
              size="xs"
              :tone="ciChip.tone || 'default'"
            >
              {{ ciChip.label }}
            </UiText>
            <UiIcon
              name="icon-external-link"
              size="xs"
            />
          </UiChip>
          <UiChip
            v-if="approvalChip"
            size="sm"
            subtle
            tone="done"
            data-testid="dev-for-review-approval"
            :title="approvalChip.title"
            @click="openApproval"
          >
            <UiText
              size="xs"
              tone="done"
            >
              {{ approvalChip.label }}
            </UiText>
            <UiIcon
              name="icon-chevron-right"
              size="xs"
            />
          </UiChip>
          <ApprovalDetails
            v-if="approvalOpen"
            :approvals="approvalNotes && approvalNotes.key === `${ repo }#${ status && status.pr }` ? approvalNotes.notes : []"
            :loading="approvalOpen.loading"
            :error="approvalOpen.error"
            :pr-url="(prMeta && prMeta.url) || ''"
            @close="approvalOpen = null"
          />
          <UiChip
            v-if="reviewersChip"
            size="sm"
            subtle
            :tone="reviewersChip.tone || 'default'"
            data-testid="dev-for-review-reviewers"
            :title="reviewersChip.title"
            @click="openAddReviewer"
          >
            <UiText
              size="xs"
              :tone="reviewersChip.tone || 'default'"
            >
              {{ reviewersChip.label }}
            </UiText>
            <UiIcon
              name="icon-chevron-right"
              size="xs"
            />
          </UiChip>
          <UiText
            v-if="chatCostLabel"
            size="xs"
            tone="muted"
            mono
            data-testid="dev-for-review-cost"
            :title="chatCostTitle"
          >
            {{ chatCostLabel }}
          </UiText>
        </Row>
        <Spacer v-if="lookingBack || reading" />
        <UiButton
          v-if="lookingBack"
          variant="link"
          size="small"
          @click="backToNow"
        >
          Back to now
        </UiButton>
        <UiSpinner
          v-else-if="reading"
          size="sm"
        />
      </Section>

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
      >
        <ConversationTabbed
          ref="liveTabs"
          flat
          :default-tab="shownConversation ? shownConversation.id : ''"
          reorderable
          @changed="onLiveTab"
          @reorder="reorderTabs"
        >
          <template #tab-header="{ tab }">
            <ConversationTab
              v-if="byTab(tab.name)"
              :conversation="byTab(tab.name)"
              :agent="byTab(tab.name).agent"
              :active="tab.active"
              :busy="forking === tab.name"
              @rename="renameLive(byTab(tab.name), $event)"
              @popout="popLive"
              @fork="forkLive(byTab(tab.name))"
              @close="closeLive(byTab(tab.name))"
            />
          </template>
          <template #tab-row-extras>
            <Box>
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
              </SplitButton>
            </Box>
          </template>
          <Tab
            v-for="(c, i) in railConversations"
            :key="c.id"
            :name="c.id"
            :label="c.title || 'Conversation'"
            :weight="railConversations.length - i"
          >
            <StudioTerminal
              v-if="shownConversation && shownConversation.id === c.id && c.alive && !popped"
              :key="c.id"
              :session="c.id"
              :command="c.attach.command"
            />
            <UiEmptyState
              v-else-if="shownConversation && shownConversation.id === c.id && !c.alive"
              description="This conversation is not running right now. Open it to start the agent here; anything already said in it is kept."
            >
              <template #actions>
                <RcButton
                  primary
                  :disabled="resuming === c.id"
                  @click="resumeConversation(c)"
                >
                  <UiSpinner
                    v-if="resuming === c.id"
                    size="sm"
                  />
                  {{ resuming === c.id ? 'Opening…' : 'Open conversation' }}
                </RcButton>
              </template>
            </UiEmptyState>
          </Tab>
        </ConversationTabbed>
        <UiEmptyState
          v-if="!railConversations.length"
          description="No conversation has been started in this workspace yet."
          fill
        >
          <template #actions>
            <RcButton
              primary
              data-testid="dev-conversation-new-first"
              :disabled="starting"
              @click="newConversation"
            >
              {{ starting ? 'Starting…' : 'New conversation' }}
            </RcButton>
          </template>
        </UiEmptyState>
      </Box>

      <DevModal
        v-if="shownSection"
        size="large"
        :padded="true"
        :title="shownSection.title"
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
              <PrButton
                size="sm"
                variant="primary"
                @click="openTab('review')"
              >
                {{ item.label }}
              </PrButton>
            </Row>
            <WorkspaceArtifacts
              v-if="item.kind === 'artifacts'"
              :workspace="workspace.name"
              :groups="item.groups"
              :truncated="item.truncated"
              :lead="item.lead"
              @open="shot = $event"
            />
            <Stack
              v-else-if="item.kind === 'comments'"
              gap="3"
            >
              <Section
                v-if="shownSection.id === 'pull-request'"
                level="4"
                title="Conversation"
                :count="threadSummary(item)"
              />
              <Row
                v-if="(item.paged && item.items.length > 1) || findingsToPost(shownSection, item)?.ready || repliesToSend(shownSection, item)?.ready"
                gap="3"
                align="center"
                justify="between"
                wrap
              >
                <Pager
                  v-if="item.paged && item.items.length > 1"
                  :page="pageOf(shownSection, item) + 1"
                  :total="item.items.length"
                  :items="pagerItems(item)"
                  @page="(p, ev) => goTo(shownSection, p - 1, ev)"
                />
                <Row
                  v-if="findingsToPost(shownSection, item)?.ready"
                  gap="2"
                  align="center"
                  data-testid="dev-findings-post"
                >
                  <SplitButton
                    :options="findingVerdicts"
                    :value="findingVerdict"
                    :label="findingVerdictLabel"
                    :disabled="!!postingFindings"
                    variant="primary"
                    data-testid="dev-findings-verdict"
                    @pick="postAllFindings"
                  >
                    <UiSpinner
                      v-if="postingFindings"
                      size="sm"
                    />
                    {{ postingFindings ? 'Posting…' : findingVerdictLabel }}
                  </SplitButton>
                </Row>
                <Row
                  v-if="repliesToSend(shownSection, item)?.ready"
                  gap="2"
                  align="center"
                  data-testid="dev-replies-post"
                >
                  <SplitButton
                    :options="replySends"
                    value="send"
                    label="Send the replies"
                    :disabled="!!postingReplies"
                    variant="primary"
                    data-testid="dev-replies-send"
                    @pick="sendReplies"
                  >
                    <UiSpinner
                      v-if="postingReplies"
                      size="sm"
                    />
                    {{ postingReplies ? 'Sending…' : 'Send the replies' }}
                  </SplitButton>
                </Row>
              </Row>

              <Card
                v-for="(c, j) in shownThreads(shownSection, item)"
                :key="c.id || j"
                as="article"
                pad="3"
                :selected="flash === `finding-${ c.id }`"
                :data-ask="`finding-${ c.id }`"
                @touchstart.passive="onThreadTouchStart"
                @touchmove.passive="(e) => onThreadTouchMove(shownSection, item, e)"
                @touchend.passive="(e) => onThreadTouchEnd(shownSection, item, e)"
                @touchcancel.passive="(e) => onThreadTouchEnd(shownSection, item, e)"
              >
                <Stack gap="3">
                  <Box
                    pad="2"
                    tone="raised"
                    bordered
                    radius="ctl"
                  >
                    <Stack gap="2">
                      <Row
                        gap="2"
                        align="center"
                      >
                        <UiButton
                          variant="tertiary"
                          size="small"
                          :title="(openComments[c.id] ?? !c.answered) ? 'Hide the code' : 'Show the code it is on'"
                          @click="toggleComment(c)"
                        >
                          <Row
                            gap="1"
                            align="center"
                          >
                            <UiIcon
                              :name="(openComments[c.id] ?? !c.answered) ? 'icon-chevron-down' : 'icon-chevron-right'"
                              size="xs"
                            />
                            <UiCode>{{ c.where }}</UiCode>
                          </Row>
                        </UiButton>
                        <UiBadge
                          v-if="c.thread.length > 1"
                          size="xs"
                          tone="muted"
                        >
                          {{ c.thread.length }} messages
                        </UiBadge>
                        <Spacer />
                        <UiLink
                          v-if="c.url"
                          :href="c.url"
                          external
                          tone="muted"
                        >
                          on GitHub
                        </UiLink>
                      </Row>
                      <Stack
                        v-if="openComments[c.id] ?? !c.answered"
                        gap="1"
                      >
                        <template v-if="c.rows.length">
                          <UiButton
                            v-if="c.path && c.headSha && status.pr"
                            variant="tertiary"
                            size="small"
                            title="Show the lines above"
                            @click="extend(c, 'up')"
                          >
                            ↑ more above
                          </UiButton>
                          <CodeView :rows="fromRailRows(rowsAround(c))" />
                          <UiButton
                            v-if="c.path && c.headSha && status.pr"
                            variant="tertiary"
                            size="small"
                            title="Show the lines below"
                            @click="extend(c, 'down')"
                          >
                            ↓ more below
                          </UiButton>
                        </template>
                        <UiText
                          v-else
                          as="p"
                          size="sm"
                          tone="muted"
                        >
                          {{ c.noPatch ? 'The diff is too large for GitHub to send; open it there.' : c.path ? 'The line is not in the PR\'s diff any more.' : 'A comment on the PR as a whole.' }}
                        </UiText>
                      </Stack>
                    </Stack>
                  </Box>

                  <Stack gap="2">
                    <Box
                      v-for="(t, k) in threadOf(c)"
                      :key="t.id || `at${ k }`"
                      pad="3"
                      :tone="t.pending || t.rd ? 'sunk' : 'surface'"
                      bordered
                      radius="ctl"
                    >
                      <Stack gap="2">
                        <Row
                          gap="2"
                          align="center"
                          wrap
                        >
                          <UiBadge
                            size="xs"
                            tone="accent"
                          >
                            {{ (t.who || '?').slice(0, 1).toUpperCase() }}
                          </UiBadge>
                          <UiText
                            size="xs"
                            weight="semibold"
                          >
                            {{ t.who }}
                          </UiText>
                          <UiBadge
                            v-if="t.author"
                            size="xs"
                            tone="muted"
                          >
                            author
                          </UiBadge>
                          <UiText
                            size="xs"
                            tone="muted"
                          >
                            {{ ago(t.at) }}
                          </UiText>
                          <UiBadge
                            v-if="t.isNew && !t.pending"
                            size="xs"
                            tone="attention"
                          >
                            new
                          </UiBadge>
                          <UiBadge
                            v-if="t.pending"
                            size="xs"
                            tone="attention"
                            title="Drafted in a review you have not submitted. Only you can see it."
                          >
                            pending
                          </UiBadge>
                          <UiBadge
                            v-if="t.rd"
                            size="xs"
                            :tone="t.rd.status === 'approved' ? 'done' : 'attention'"
                            title="Drafted for you to send. Nothing is on GitHub until every reply is marked good and they are sent together."
                          >
                            {{ t.rd.status === 'approved' ? 'draft · marked good' : 'draft · not posted' }}
                          </UiBadge>
                          <Spacer />
                          <UiButton
                            v-if="!c.local && !t.pending && !t.rd && status.pr"
                            variant="tertiary"
                            size="small"
                            :title="`Quote ${ t.who } in a reply`"
                            :aria-label="`Quote ${ t.who } in a reply`"
                            @click="quoteReply(c, t)"
                          >
                            <UiIcon
                              name="icon-chat"
                              size="xs"
                            />
                            Quote
                          </UiButton>
                        </Row>
                        <Stack
                          v-if="editingMsg === t.id"
                          gap="2"
                        >
                          <UiTextarea
                            v-model="editMsgDraft"
                            :rows="6"
                            @keydown.esc.prevent="cancelMsgEdit"
                          />
                          <Row gap="2">
                            <PrButton
                              size="sm"
                              variant="primary"
                              :disabled="!editMsgDraft.trim() || msgBusy === t.id"
                              @click="t.rd ? saveDraftEdit(t) : saveMsgEdit(c, t)"
                            >
                              Save
                            </PrButton>
                            <PrButton
                              size="sm"
                              :disabled="msgBusy === t.id"
                              @click="cancelMsgEdit"
                            >
                              Cancel
                            </PrButton>
                          </Row>
                        </Stack>
                        <UiRichText
                          v-else
                          :html="t.html"
                          @click="openShot"
                          @keydown.enter="openShot"
                        />
                        <Row
                          v-if="editingMsg !== t.id && styleNotes(c, t).length"
                          gap="1"
                          align="center"
                          data-testid="dev-comment-style"
                        >
                          <UiIcon
                            name="icon-info"
                            size="xs"
                            tone="muted"
                          />
                          <UiText
                            size="xs"
                            tone="muted"
                          >
                            {{ styleNotes(c, t).join(' · ') }}
                          </UiText>
                        </Row>
                        <Row
                          v-if="t.rd && editingMsg !== t.id"
                          gap="2"
                          wrap
                        >
                          <PrButton
                            size="sm"
                            :variant="t.rd.status === 'approved' ? 'success' : 'primary'"
                            data-testid="dev-draft-good"
                            :disabled="msgBusy === t.id"
                            @click="markDraft(t)"
                          >
                            {{ t.rd.status === 'approved' ? 'Marked good' : 'Mark good' }}
                          </PrButton>
                          <PrButton
                            size="sm"
                            :disabled="msgBusy === t.id"
                            @click="startMsgEdit(t)"
                          >
                            Edit
                          </PrButton>
                          <PrButton
                            size="sm"
                            :variant="discussing[msgKey(t)] ? 'accent' : 'default'"
                            @click="toggleDiscussMsg(c, t)"
                          >
                            {{ discussing[msgKey(t)] ? 'Discussing' : 'Discuss' }}
                          </PrButton>
                          <PrButton
                            size="sm"
                            variant="danger"
                            :disabled="msgBusy === t.id"
                            @click="dropDraft(c, t)"
                          >
                            Discard
                          </PrButton>
                        </Row>
                        <Banner
                          v-if="t.rd && draftErrors[t.id]"
                          color="error"
                          data-testid="dev-draft-error"
                          :label="draftErrors[t.id]"
                          :closable="true"
                          @close="draftError(t, '')"
                        />
                        <Row
                          v-if="t.pending && editingMsg !== t.id"
                          gap="2"
                          wrap
                        >
                          <PrButton
                            size="sm"
                            :disabled="msgBusy === t.id"
                            @click="startMsgEdit(t)"
                          >
                            Edit
                          </PrButton>
                          <PrButton
                            size="sm"
                            :variant="discussing[msgKey(t)] ? 'accent' : 'default'"
                            @click="toggleDiscussMsg(c, t)"
                          >
                            {{ discussing[msgKey(t)] ? 'Discussing' : 'Discuss' }}
                          </PrButton>
                          <PrButton
                            size="sm"
                            variant="danger"
                            :disabled="msgBusy === t.id"
                            @click="dropMsg(c, t)"
                          >
                            Delete
                          </PrButton>
                        </Row>
                        <CommentDiscussion
                          v-if="(t.pending || t.rd) && discussing[msgKey(t)]"
                          :pr="status.pr"
                          :repo="repo"
                          :workspace="workspace.name"
                          :comment="{ id: t.rd ? t.rd.id : t.id, body: t.body, path: c.path, line: c.line }"
                          :lives="t.rd ? 'draft' : 'github'"
                          :session="discussSession[msgKey(t)] || ''"
                          @session="rememberMsgDiscussion(t, $event)"
                          @close="toggleDiscussMsg(c, t)"
                        />
                      </Stack>
                    </Box>
                  </Stack>

                  <CommentAttachments
                    v-if="c.attachments && c.attachments.length"
                    :pr="status.pr"
                    :attachments="c.attachments"
                  />

                  <template v-if="!c.local && status.pr">
                    <Row
                      v-if="replyTo !== String(c.id)"
                      gap="2"
                      wrap
                    >
                      <PrButton
                        size="sm"
                        @click="toggleReply(c)"
                      >
                        {{ c.where === 'discussion' ? 'Comment' : 'Reply' }}
                      </PrButton>
                      <PrButton
                        size="sm"
                        :variant="discussing[threadKey(c)] ? 'accent' : 'default'"
                        data-testid="dev-thread-discuss"
                        @click="toggleDiscussThread(c)"
                      >
                        {{ discussing[threadKey(c)] ? 'Discussing' : 'Discuss' }}
                      </PrButton>
                    </Row>
                    <Stack
                      v-else
                      gap="2"
                      :data-reply="c.id"
                    >
                      <UiTextarea
                        v-model="replyDraft"
                        :rows="4"
                        :placeholder="c.where === 'discussion' ? 'A comment on the pull request — it posts to GitHub straight away' : 'A reply in this thread — it posts to GitHub straight away'"
                        @keydown.esc.prevent="toggleReply(c)"
                      />
                      <Row gap="2">
                        <PrButton
                          size="sm"
                          variant="primary"
                          :disabled="!replyDraft.trim() || replySending"
                          @click="sendReply(c)"
                        >
                          {{ replySending ? 'Posting…' : 'Post' }}
                        </PrButton>
                        <PrButton
                          size="sm"
                          :disabled="replySending"
                          @click="toggleReply(c)"
                        >
                          Cancel
                        </PrButton>
                      </Row>
                    </Stack>
                  </template>
                  <CommentDiscussion
                    v-if="!c.local && status.pr && discussing[threadKey(c)]"
                    :pr="status.pr"
                    :repo="repo"
                    :workspace="workspace.name"
                    :comment="threadComment(c)"
                    lives="thread"
                    :session="discussSession[threadKey(c)] || ''"
                    @session="rememberThreadDiscussion(c, $event)"
                    @close="toggleDiscussThread(c)"
                  />

                  <Stack
                    v-if="c.local && editingId === c.id"
                    gap="2"
                  >
                    <UiTextarea
                      v-model="editDraft"
                      :rows="6"
                    />
                    <Row gap="2">
                      <PrButton
                        size="sm"
                        variant="primary"
                        :disabled="commentBusy === c.id"
                        @click="saveEdit(c)"
                      >
                        Save
                      </PrButton>
                      <PrButton
                        size="sm"
                        @click="cancelEdit"
                      >
                        Cancel
                      </PrButton>
                    </Row>
                  </Stack>
                  <Row
                    v-else-if="c.local"
                    gap="2"
                    wrap
                  >
                    <PrButton
                      size="sm"
                      :variant="c.status === 'approved' ? 'success' : 'primary'"
                      :disabled="commentBusy === c.id"
                      @click="markGood(c)"
                    >
                      {{ c.status === 'approved' ? 'Approved' : 'Mark good' }}
                    </PrButton>
                    <PrButton
                      size="sm"
                      @click="startEdit(c)"
                    >
                      Edit
                    </PrButton>
                    <PrButton
                      size="sm"
                      :variant="discussing[c.id] ? 'accent' : 'default'"
                      @click="toggleDiscuss(c)"
                    >
                      {{ discussing[c.id] ? 'Discussing' : 'Discuss' }}
                    </PrButton>
                    <PrButton
                      size="sm"
                      variant="danger"
                      :disabled="commentBusy === c.id"
                      @click="dropFinding(c)"
                    >
                      Delete
                    </PrButton>
                  </Row>
                  <CommentDiscussion
                    v-if="c.local && discussing[c.id]"
                    :pr="status.pr"
                    :repo="repo"
                    :workspace="workspace.name"
                    :comment="c"
                    :session="discussSession[c.id] || ''"
                    @session="rememberDiscussion(c, $event)"
                    @close="toggleDiscuss(c)"
                  />
                </Stack>
              </Card>
            </Stack>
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
            <Stack
              v-else-if="item.kind === 'reviewers'"
              gap="3"
            >
              <Reviewers
                :repo="item.repo"
                :pr="item.pr"
                :asked="item.asked"
                :approved="item.approved"
                :suggested="item.suggested"
                :author="item.author"
                @changed="reviewersChanged(item, $event)"
                @error="reviewerError = $event"
              />

              <Row
                v-if="item.draft"
                gap="3"
                align="center"
                wrap
              >
                <RcButton
                  variant="primary"
                  size="small"
                  :disabled="readying"
                  @click="readyForReview()"
                >
                  {{ readying ? 'Marking…' : 'Ready for review' }}
                </RcButton>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  It is a draft, so nobody is being asked to look at it yet.
                </UiText>
              </Row>
              <UiText
                v-if="reviewerError"
                as="p"
                size="sm"
                tone="error"
              >
                {{ reviewerError }}
              </UiText>
            </Stack>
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
        :save="shot.path ? saveShot : null"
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
          <RcButton
            variant="secondary"
            size="small"
            data-testid="dev-fill-together"
            @click="fillPlay(true)"
          >
            Play together
          </RcButton>
          <RcButton
            variant="secondary"
            size="small"
            @click="fillPlay(false)"
          >
            Pause
          </RcButton>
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

      <DevModal
        v-if="approving"
        size="medium"
        :title="`Approve PR #${ status.pr }`"
        @close="approving = null"
      >
        <Stack gap="3">
          <Banner
            v-if="approving.error"
            color="error"
            :label="approving.error"
          />
          <Banner
            v-if="findingCount"
            color="warning"
            :label="`${ findingCount } finding${ findingCount === 1 ? '' : 's' } here ${ findingCount === 1 ? 'has' : 'have' } not been submitted. Approving drops ${ findingCount === 1 ? 'it' : 'them' }; to send ${ findingCount === 1 ? 'it' : 'them' } instead, close this and use Ship it with comments.`"
          />
          <Section
            level="4"
            title="Your message"
            gap="3"
          >
            <UiTextarea
              v-model="approving.message"
              placeholder="What convinced you. Markdown."
            />
          </Section>
        </Stack>
        <template #footer>
          <RcButton
            variant="primary"
            :disabled="!!approveBusy"
            @click="approve"
          >
            <UiSpinner
              v-if="approveBusy === 'approve'"
              size="sm"
            />
            Approve
          </RcButton>
          <RcButton
            variant="tertiary"
            :disabled="!!approveBusy"
            @click="approving = null"
          >
            Cancel
          </RcButton>
        </template>
      </DevModal>

      <DevModal
        v-if="inspecting"
        size="medium"
        :title="`${ inspecting.label }: what it runs`"
        @close="inspecting = null"
      >
        <PromptEditor
          :template="promptDraft"
          :shipped="shippedPrompt(inspecting.action)"
          :vars="varsNow()"
          :token="(name) => `{${ '{' } ${ name } }${ '}' }`"
          :skill="inspecting.skill || ''"
          :skill-content="inspecting.content || ''"
          :skill-overridden="!!inspecting.overridden"
          :busy="promptSaving || skillSaving || ''"
          :error="inspecting.error || ''"
          @close="inspecting = null"
          @send="promptDraft = $event; sendDraft()"
          @save="promptDraft = $event; savePrompt()"
          @reset="resetPrompt"
          @save-skill="onSaveSkill"
        />
      </DevModal>

      <DevModal
        v-if="modal"
        size="large"
        :title="modalTitle()"
        @close="modal = ''; loadConversations()"
      >
        <WorkspaceReview
          v-if="modal === 'review'"
          :workspace="workspace"
        />
        <WorkspacePr
          v-else-if="modal === 'pr'"
          :workspace="workspace"
          :pr="(status && status.pr) || pr"
          :issue="issue"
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
          <RcButton
            variant="tertiary"
            @click="triaging = false"
          >
            Close
          </RcButton>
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

    <DevModal
      v-if="reviewerModal && status && status.pr"
      size="medium"
      :title="`Add reviewers · PR #${ status.pr }`"
      data-testid="dev-add-reviewer-modal"
      @close="reviewerModal = false"
    >
      <Stack gap="2">
        <Reviewers
          inline
          :repo="repo"
          :pr="status.pr"
          :asked="(prMeta && prMeta.reviewers) || []"
          :approved="(prMeta && prMeta.approvedBy) || []"
          :suggested="recommendedReviewers"
          :author="(prMeta && prMeta.author) || ''"
          @changed="modalReviewersChanged"
          @error="reviewerError = $event"
        />
        <UiText
          v-if="reviewerError"
          as="p"
          size="sm"
          tone="error"
        >
          {{ reviewerError }}
        </UiText>
      </Stack>
      <template #footer>
        <RcButton
          variant="primary"
          size="small"
          @click="reviewerModal = false"
        >
          Done
        </RcButton>
      </template>
    </DevModal>

    <DevModal
      v-if="popped"
      size="large"
      :title="`${ workspace.name } · ${ (conversations.find((c) => c.id === currentConversation) || {}).title || 'conversation' }`"
      @close="popped = false"
    >
      <Box fill>
        <template
          v-for="c in conversations"
          :key="c.id"
        >
          <StudioTerminal
            v-if="c.id === currentConversation"
            :session="c.id"
            :command="c.attach.command"
          />
        </template>
      </Box>
    </DevModal>

    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
    </Stack>
  </Box>

  <Box
    v-if="narrow && phoneChat"
    tone="surface"
    fill
    role="dialog"
    aria-modal="true"
    :aria-label="`Conversation: ${ phoneChatName }`"
  >
    <Stack
      gap="2"
      fill
    >
      <Row
        gap="2"
        align="center"
      >
        <UiIconButton
          icon="icon-chevron-left"
          aria-label="Close the conversation"
          size="md"
          @click="closePhoneChat"
        />
        <UiText weight="semibold">
          {{ phoneChatName }}
        </UiText>
      </Row>
      <StudioTerminal
        v-if="phoneChatConversation && phoneChatConversation.alive"
        :key="phoneChat"
        :session="phoneChat"
        :command="phoneChatConversation.attach.command"
      />
      <UiEmptyState
        v-else-if="phoneChatConversation"
        description="This conversation is not running right now. Its history is kept — open it to read it and carry on."
      >
        <template #actions>
          <RcButton
            primary
            :disabled="resuming === phoneChat"
            @click="resumeConversation(phoneChatConversation)"
          >
            {{ resuming === phoneChat ? 'Opening…' : 'Open conversation' }}
          </RcButton>
        </template>
      </UiEmptyState>
    </Stack>
  </Box>

  <NewConversationModal
    v-if="choosing"
    :initial-cli="defaultCli"
    :busy="starting"
    @start="(asked) => newConversation(asked.cli, asked)"
    @close="choosing = false"
  />
</template>
