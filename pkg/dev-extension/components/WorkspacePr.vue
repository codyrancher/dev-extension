<script setup lang="ts">
// The pull request a workspace is for: everything GitHub shows of it, and the review of it.
//
// One scroller, top to bottom (the pr-modal design, 2026-11-27, its second design, 2026-11-30, the split of
// 2026-12-04 and the walk of 2026-12-05): one line of what blocks the merge and who; the tabs, whose bar sticks once
// it reaches the top (a phone's is one section switcher). Each thing is in the one tab that owns it (pr-view.mjs
// entryTab): Overview the reviewers, the facts, the description and the activity that changed them; Conversation what
// was said, as one walk through it (the workspace's own FindingsSection, `walk`): a box for each thing that needs the
// person, every such thread drawn whole with their staged findings and drafted replies in it, what is new since their
// review marked, and the threads that need nothing folded after them; Commits the pushes and what is new since the
// person's review; then the checks, and the files changed (the diff's size at their top) with every thread beside its
// line. The header is the number (a link to GitHub), the
// author, the title and its state, and one split button whose face is the most likely next press (pr-view.mjs
// prFace), and its caret the rest.
//
// What it does is the harness's review surface, ported: the review agent docked over the view, a discussion with
// an agent under any comment or thread, line comments filed from the diff, and the marked-good findings posted to
// GitHub as one review. Comments and the review's progress are in the in-cluster API (reviews.ts); a thread is drawn
// by the card the workspace rail draws it with (pr/ThreadCard); the agent and every discussion are conversations in
// the agent pod; and GitHub is reached through dev-api with the person's own token.
//
// Two things are the rail's and stay there, because it owns the viewer and the page: a press on a picture or a
// recording (`shot`), and a ticked box in the description or "Ready for review" (`body-click`, `ready`). So are the
// skills it runs for a press here (`action`).
import {
  computed, onBeforeUnmount, onMounted, provide, reactive, ref, watch, nextTick
} from 'vue';
import { useStore } from 'vuex';
import { watchPopouts } from '../md-popout.mjs';
import {
  parseHunks, highlightRows, hl
} from './pr/diff';
import type { DiffRow } from './pr/diff';
import {
  Box, Card, Row, Spacer, SplitLayout, Stack, StickyBar, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiIcon, UiIconButton, UiLink, UiModal, UiPopover,
  UiRichText, UiSkeleton, UiSpinner, UiTabBar, UiText, UiTextarea, UiToast, UiFacts, UiDot, UiModalHead, UiFeedRow, Divider, UiAttentionStrip
} from '../ui';
import { useNarrow } from '../design/narrow';
import { UiCodeLines, UiPath } from '../ui/code';
import StudioTerminal from './StudioTerminal.vue';
import ConversationModal from './ConversationModal.vue';
import ConversationViewSwitch from './ConversationViewSwitch.vue';
import { CONVERSATION_HEAD, createConversationHead } from '../conversation-head';
import { UiDialog as DevDialog } from '../ui'; // ── workspace design ── from the library
import ActionButton from './actions/ActionButton.vue';
import {
  actionButton, actionPrompt, prActionId, editedTemplate,
} from '../action-registry.mjs';
import { actionsDoc } from '../actions-store';
import { editedPrompt, runPromptAction } from '../home/run-action';
import { bumpOf, readBumpReviews } from '../home/home-data';
import { pressBump } from '../bump-press';
import { feedbackFacts, reviewFacts } from '../stage-facts.mjs';
import { mergeWay, mergeQuestion, mergeNotice } from '../merge-ways.mjs';
import { allowedMerges } from '../merge-ways';
import type { MergeWayId } from '../merge-ways';
import CommentDiscussion from './pr/CommentDiscussion.vue';
import CodeDiscussion from './code/CodeDiscussion.vue';
import DiscussionContext from './code/DiscussionContext.vue';
import { vGrow } from './pr/grow';
import Reviewers from './pr/Reviewers.vue';
import ThreadCard from './pr/ThreadCard.vue';
import FindingsSection from './review/FindingsSection.vue';
import FileTree from './code/FileTree.vue';
import { withGaps, gapLabel, GAP_CHUNK } from './code/diff-gaps.mjs';
import { discussionTitle } from '../branch-review.mjs';
import { closingRefs, issueFilers, refKey } from '../linked-refs.mjs';
import ApprovalDetails from './ApprovalDetails.vue';
import { useAsk } from './ask';
import {
  prDetail, holdPr, addComment, approveWithNothing, mergePr, rerunPrCi,
  prFile, commitsDiff, ciFailures, ciFailureDetail, reviewRun, cancelReview,
  startPrReview, startCiTriage, prReviews, checkRunsOf, prThreads, amendPrReviewers, ghAssetKind, prEvents, prOnGithub, issueFiler, prReviewIds, DEFAULT_REPO,
  sendReplyDrafts
} from '../reviews';
import type { LocalComment as LocalCommentData, ReviewRun } from '../reviews';
import {
  agentOriginal, agentReady, paneCommand, listConversations, heardConversations, onConversations
} from '../conversations';
import { workspaceRepo, knownStatus } from '../workspace-status';
import {
  threads as railThreads, findingsItem, reviewerSuggestions, checklist, renderBody, bodyAssetUrls, ago
} from '../workspace-rail';
import { githubStore } from '../github-store';
import { numberTaskBoxes } from '../pr-body.mjs';
import { readCommentStyle } from '../comment-style';
import { takeConversationFocus } from '../chat-focus';
import {
  attend, announce, attended, clearAttention,
} from '../design/attention';
import { taskDone } from '../task-done';
import { requireSetup } from '../setup-status';
import { readKept, writeKept } from '../page-memory.mjs';
import { LINK_WAIT_MS } from '../workspace-link.mjs';
import { conversationUnread } from '../conversation-unread.mjs';
import { discussionSessionsKnown } from '../discussion-button.mjs';
import {
  discussionSpot, discussionRef, landsInPlace, awayOf, anchorLookup, anchorShown, anchorWhere, entryBelongs,
} from '../discussion-anchor.mjs';
import { keptAnchor } from '../discussion-anchor';
import { onReadMarks, markConversationRead } from '../conversation-reads';
import {
  repliesTally, itemTally, shipWithoutQuestion, shippedLine, postFindings, uploadsIn, uploadBlocker
} from '../review-findings';
import {
  walkThreads, walkBoxes, walkCounts, walkTitle, reviewCardOf, walkMode, yoursBoxes, yoursHeadline, WALK_MODES
} from './review/walk.mjs';
import { postBothAsComments, bothQuestion } from '../review-post.mjs';
import { rangeCountsAsWhole } from '../review-anchors.mjs';
import {
  openDiscussions as sharedDiscussions, discussionsOf, onDiscussions, rememberDiscussion as shareDiscussion, forgetDiscussion as unshareDiscussion
} from '../open-discussions';
import {
  prState, reviewerStates, checkRows, threadStates, timeline, discussionsFound, draftsBeyondThreads, sinceReviewOf,
  prStatusLine, prFace, prMenu, viewFacts, feedEntries, rerequestEligible, collapsedDiscussions,
  feedRow, entryKind, FEED_KINDS, entryTab, linkHome, prTabs, tabName, focusTab
} from './pr/pr-view.mjs';
import { keyedRead } from './pr/keyed-read.mjs';
import PrViewLoading from './pr/PrViewLoading.vue';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type LocalComment = LocalCommentData;
/** The Conversation walk's views (walk.mjs WALK_MODES). */
type WalkModeId = 'needs' | 'yours' | 'all';

const props = defineProps<{
  workspace: Json;
  /**
   * The workspace's pull request, or 0: the one its name carries, else the one dev-api's status
   * names for a fix (its `issue-<n>` branch's, or its checkout branch's). The rail passes the
   * status's. Until step B4a this panel asked GitHub which pull request closes the issue itself.
   */
  pr: number;
  /** The issue number it carries instead, or 0. */
  issue: number;
  /**
   * Where to open it: an index entry's key (`t:<thread>`, `l:<your comment>`), for a row elsewhere
   * that names one thread - the rail's "Since you last spoke" - so it opens on that thread.
   */
  focus?: string;
  /** The stage's own verdict for posting the findings (the rail's findingVerdict); '' asks for changes. */
  verdict?: string;
  /** Looked at by somebody it is shared with to view: an agent of their own is asked for nothing. */
  viewer?: boolean;
}>();

const emit = defineEmits<{
  /** A press inside a rendered body that may be a picture or a recording: the rail's viewer opens it. */
  (e: 'shot', event: Event): void;
  /** A press in the description, which may be a task box to tick on GitHub: the rail writes it. */
  (e: 'body-click', event: Event, item: Json): void;
  /** "Ready for review", which the rail does with the rest of what marking ready means; `done` gets its error. */
  (e: 'ready', done: (error: string) => void): void;
  /** `focus` has been gone to: it is spent, and a reload should bring back where the person is now instead. */
  (e: 'update:focus', key: string): void;
  /** A press whose work is the host's (it runs a skill in the workspace): 'review-new-commits', 'address-feedback'. */
  (e: 'action', id: string): void;
  /** A prompt or a script of the person's (Edit actions), for the host to send into the workspace's conversation. */
  (e: 'prompt', sent: { title: string; text: string }): void;
}>();

const store = useStore();
/** In a workspace, where agents can be started; the no-workspace host (WorkspaceModal) passes `{ name: '', repo }`. */
const hosted = computed(() => !!props.workspace?.name);

// ── notifications: said in this view, not as a Rancher growl (the notification rules) ──
/** An action's error, kept at the top of the view until the person closes it or the next one replaces it. */
const prError = ref('');
/** What an action did elsewhere ("Posted 3 comments to GitHub"), as a toast: one at a time, six seconds, role=status. */
const prNotice = ref('');

function toast(message: string, kind: 'success' | 'error' | 'info' = 'success', title = '') {
  if (kind === 'error') {
    prError.value = title ? `${ title }: ${ message }` : message;

    return;
  }
  prNotice.value = message;
}
// ── end notifications ──

// Every yes/no question this panel asks goes through DevDialog (see components/ask.ts): the
// browser's own confirm() cannot be themed, blocks the event loop, and is suppressed outright
// in an embedded or sandboxed iframe - where it returns false with nothing drawn, so Cancel the
// review or Delete this comment would quietly do nothing at all.
const { asking, ask, askText } = useAsk();

// ── Which PR, in which repo ──
const number = ref(0);
const repo = ref(DEFAULT_REPO);
const resolving = ref(true);
const resolveMessage = ref('');

async function resolveRepo() {
  repo.value = await workspaceRepo(store, props.workspace);
}

async function resolveNumber() {
  resolving.value = true;
  resolveMessage.value = '';
  try {
    await resolveRepo();
    number.value = props.pr || 0;
    if (!number.value) {
      resolveMessage.value = props.issue ? `No pull request closes #${ props.issue } yet. One will show up here when it does.` : 'This workspace has no pr-<n> or issue-<n> in its name.';
    }
  } catch (e: Json) {
    resolveMessage.value = e?.message || String(e);
  } finally {
    resolving.value = false;
  }
}

// ── The PR ──
const detail = ref<Json | null>(null);
const localComments = ref<LocalComment[]>([]);
const loading = ref(false);
const error = ref('');
const startingReview = ref(false);
// ── Commit range selection ──
const selectedShas = ref<Set<string>>(new Set());
const lastPicked = ref<string | null>(null);
const combinedDiff = ref(true);
const rangeFiles = ref<Json[] | null>(null);
const rangeLoading = ref(false);
/** Which pick of commits is the latest: a slower answer for an earlier one is never drawn under its name. */
let rangeSeq = 0;
/** The commits whose files are drawn, in the pull request's order; none for all of them. */
let rangeShas: string[] = [];
/** This pull request as dev-api pushes it: its item and its review document (holdPr, step 14). */
let stopPr: (() => void) | null = null;
/** Set before the hub is touched, so the awaited half of `onMounted` cannot subscribe after this is gone. */
let unmounted = false;

/**
 * The tab on show, and the views' extra reads: each review's words, every check, each thread's state. A link that names
 * a place opens on that place's tab from the first frame (pr-view.mjs focusTab), never on another first.
 */
const tab = ref<'overview' | 'conversation' | 'commits' | 'checks' | 'files'>((focusTab(props.focus) || 'conversation') as 'conversation');
/**
 * Whether the tab is settled: named by the link, kept from the last visit, picked, or decided once the pull request is
 * read (a first look opens on Overview). Until it is, the tab bar the view loads under marks none, rather than mark one
 * it will move off.
 */
const tabDecided = ref(!!focusTab(props.focus));
const shownTab = computed(() => (tabDecided.value || detail.value ? tab.value : ''));
const ghReviews = ref<Json[] | null>(null);
const runs = ref<Json[] | null>(null);
const threadList = ref<Json[]>([]);
/** Whether the threads' resolved and outdated states have been read: what the walk's Yours view waits for. */
const threadsRead = ref<'loading' | 'ok' | 'error'>('loading');
/** What each attachment in the bodies is (`video/mp4`, `image/png`), so a recording is drawn as one. */
const kinds = ref<Record<string, string>>({});
const commentStyle = ref<Json | null>(null);
/** GitHub's events on the pull request and what its own page says of it (milestone), beyond the store. */
const events = ref<Json[]>([]);
const ghMeta = ref<Json | null>(null);
/** The workspace's conversations, for the discussions this pull request has had (`discussionsFound`). */
const conversations = ref<Json[]>([]);

async function load() {
  if (!number.value) {
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    detail.value = await prDetail(number.value, repo.value);
    localComments.value = detail.value.localComments || [];
    if (bumpOf(detail.value.meta?.author || '', repo.value, number.value)) {
      // Its review's verdict is kept with My Work's list of bumps, which may not be open.
      readBumpReviews();
    }
    firstReadAt = firstReadAt || Date.now();
    readExtras();
  } catch (e: Json) {
    error.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

// ── Watching ──
/*
 * The pull request is followed as two pushes on the page's one socket, composed (reviews.ts, holdPr;
 * step 14): its item, when anything moves on GitHub, and its review document, when a finding, a
 * drafted reply or the run changes - the page's own writes and an agent's alike, the moment dev-api
 * makes them. Until step 14 this page polled a `stat` of the comments, read them again when it moved,
 * subscribed to the run on its own, and read the whole pull request again on every push of its item.
 */
function sameComments(a: LocalComment[], b: LocalComment[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; const y = b[i];

    if (x.id !== y.id || x.status !== y.status || x.body !== y.body ||
      x.line !== y.line || x.updated_at !== y.updated_at || x.submitted_at !== y.submitted_at ||
      (x.attachments?.length || 0) !== (y.attachments?.length || 0)) {
      return false;
    }
  }

  return true;
}

/** A push of either half: the composite drawn, its findings and run with it, and the failing checks read when they appear. */
function pushed(d: Json) {
  detail.value = d;
  if (!sameComments(d.localComments || [], localComments.value)) {
    localComments.value = d.localComments || [];
  }
  run.value = d.run || null;
  askedNow.value = null;
  readExtras();
}

/*
 * What the store does not keep, read when what it does keep says it has changed: the words of each
 * review (its verdicts are in the store; a request for changes is mostly what it said), every check
 * on the head (the store has the counts), each thread's resolved state with the comment that starts
 * it (the store has the states in GitHub's order, with nothing to match them to), and what each
 * attachment is. Each read is keyed on the part of the store it follows (keyed-read.mjs), so a push
 * that moved something else reads nothing. One that fails leaves what is drawn: the store's verdicts
 * without their words, the failing checks dev-api read, the timeline without its events, the threads
 * placed by time (pr-view.mjs reviewThreadRoots).
 */
const readReviews = keyedRead(() => prReviews(number.value, repo.value), (got: Json[]) => {
  ghReviews.value = got;
  readKinds();
});
const readChecks = keyedRead(() => checkRunsOf(repo.value, detail.value?.meta?.headSha), (got: Json[]) => {
  runs.value = got;
});
const readFailures = keyedRead(() => ciFailures(number.value, repo.value), (got: Json) => {
  failures.value = got;
});
const readThreads = keyedRead(() => prThreads(number.value, repo.value), (got: Json[]) => {
  threadList.value = got;
  threadsRead.value = 'ok';
}, () => {
  // Yours says it marks only replies, until a read works.
  if (threadsRead.value !== 'ok') {
    threadsRead.value = 'error';
  }
});
const readEvents = keyedRead(() => prEvents(number.value, repo.value), (got: Json[]) => {
  events.value = got;
});
const readMeta = keyedRead(() => prOnGithub(number.value, repo.value), (got: Json) => {
  ghMeta.value = got;
});
const readReviewIds = keyedRead(() => prReviewIds(number.value, repo.value), (got: Record<string, number>) => {
  reviewIds.value = got;
});

function readExtras() {
  const d = detail.value;

  if (!d || !number.value) {
    return;
  }
  const ci = d.meta?.ci || {};
  const head = d.meta?.headSha || '';
  // The events and the milestone move with the pull request's own update time; the review ids with its comments.
  const updated = `${ d.meta?.updatedAt || '' }:${ (d.reviews || []).length }`;

  readReviews(JSON.stringify((d.reviews || []).map((r: Json) => r.submittedAt)));
  readChecks(head && `${ head }:${ ci.total }:${ ci.pending }:${ ci.failing }`);
  readFailures(ci.failing ? `${ head }:${ ci.failing }` : '');
  readThreads(JSON.stringify([(d.reviewComments || []).length, d.threads || []]));
  readEvents(updated);
  readMeta(updated);
  readReviewIds(String((d.reviewComments || []).length));
  readKinds();
}

/** What each attachment not yet asked about is, asked once (ghAssetKind keeps its answers). */
function readKinds() {
  const d = detail.value;

  if (!d) {
    return;
  }
  const urls = bodyAssetUrls({ ...d, localComments: localComments.value }, ghReviews.value).slice(0, 60).filter((u) => !(u in kinds.value));

  if (urls.length) {
    Promise.all(urls.map((u) => ghAssetKind(u))).then((got) => {
      kinds.value = { ...kinds.value, ...Object.fromEntries(urls.map((u, i) => [u, got[i]])) };
    });
  }
}

/** Whether what needs the pull request has started: once, when its number is known. */
let begun = false;

/**
 * Everything that needs the pull request's number: on mount when it is known, else when dev-api's
 * status names it - a fix whose pull request is opened while this panel is up.
 */
async function begin() {
  if (begun || !number.value || unmounted) {
    return;
  }
  begun = true;
  restoreUiState();
  await load();
  // With something unsent the view opens on the Conversation tab, where the staged items are, not as it was left.
  if (walkUnsent.value && !props.focus && !linked) {
    tab.value = 'conversation';
  } else if ((firstReview.value || nothingSaid.value) && !tabRestored && !props.focus && !linked) {
    // A first look, or a pull request nobody has said anything on, opens on the description, which is Overview's (§7.3).
    tab.value = 'overview';
  }
  tabDecided.value = true;
  readCommentStyle().then((style: Json) => {
    commentStyle.value = style;
  }).catch(() => {});
  readConversations(true);
  mergeShared(await sharedDiscussions(repo.value, number.value).catch(() => ({})));
  pruneDiscussions();
  /*
   * Nothing is subscribed if this instance is already gone.
   *
   * `onMounted` is async and everything above it is awaited - apps, the pull request, its detail -
   * which is long enough for the modal holding this to be closed first. `onBeforeUnmount` has
   * then already run, with both handles still null, and a subscription made here would be one
   * nothing can ever release: the hub's watches are module-level, so it would outlive the page's
   * every live component and keep reading on a dead instance.
   */
  if (unmounted) {
    return;
  }
  // Both halves pushed from here on; the first is what `load` just read, held.
  stopPr = holdPr(repo.value, number.value, (d) => pushed(d));
  sizeReviewPanel();
  rootObserver = new ResizeObserver(sizeReviewPanel);
  if (elOf(rootEl.value)) {
    rootObserver.observe(elOf(rootEl.value)!);
  }
  nextTick(() => {
    sizeFiles();
    bodyObserver = new ResizeObserver(sizeFiles);
    if (elOf(scrollEl.value)) {
      bodyObserver.observe(elOf(scrollEl.value)!);
    }
  });
  // Comments on this page are drawn with `renderMd` straight into `v-html` rather than through
  // the Markdown component, so the popouts are armed here as well: one watcher over the whole
  // panel, covering every comment it has now and every one it loads later.
  stopPopouts = watchPopouts(elOf(rootEl.value));

  // Two screens of margin: files render before they scroll into view.
  nearObserver = new IntersectionObserver((entries) => {
    const next = new Set(nearFiles.value);

    for (const e of entries) {
      const path = (e.target as HTMLElement).dataset.path;

      if (!path) {
        continue;
      }
      if (e.isIntersecting) {
        next.add(path);
      } else if (next.has(path)) {
        rememberHeight(path); next.delete(path);
      }
    }
    nearFiles.value = next;
  }, { rootMargin: '1500px 0px' });
  for (const el of fileEls.values()) {
    nearObserver.observe(el);
  }
  setTimeout(updateActiveFile, 400);
  // The keys are heard on the view: it takes the focus the dialog gave its own panel, and nothing else's.
  nextTick(() => {
    const view = elOf(rootEl.value);
    const on = document.activeElement as HTMLElement | null;

    if (view && (!on || on === document.body || on.getAttribute('role') === 'dialog')) {
      view.focus({ preventScroll: true });
    }
  });
  // And again once the discussions put back with it have drawn, which each ask for the cursor - but
  // not after any press or key anywhere on the page, which says where the person wants to be. Heard
  // as they bubble, not captured: catching presses outside is the layers' business (layers.ts).
  window.addEventListener('pointerdown', noteInteraction);
  window.addEventListener('keydown', noteInteraction);
  for (const ms of [0, 600, 1500, 4000]) {
    setTimeout(settleRestoredFocus, ms);
  }
  setTimeout(stopNoting, 4500);
  if (props.focus) {
    linked = true;
    jumpToKey(props.focus);
    emit('update:focus', '');
  } else {
    setTimeout(landDefault, 600);
  }
}

onMounted(async() => {
  await resolveNumber();
  await begin();
});

// The status names a fix's pull request later than the panel can open: taken when it does.
watch(() => props.pr, async(pr) => {
  if (pr && !begun && !unmounted) {
    await resolveNumber();
    await begin();
  }
});

watch(() => props.focus, (key) => {
  if (key && begun) {
    linked = true;
    jumpToKey(key);
    emit('update:focus', '');
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  // The view is this pull request view's: a closed one leaves the address as it found it, so the next one starts in Needs you.
  if (walkModeFromUrl() !== 'needs') {
    window.history.replaceState(window.history.state, '', walkUrl('needs'));
  }
  stopNoting();
  stopShared();
  stopPr?.();
  nearObserver?.disconnect();
  nearObserver = null;
  stopPopouts();
  rootObserver?.disconnect();
  rootObserver = null;
  bodyObserver?.disconnect();
  bodyObserver = null;
  stopHeard();
  stopMarks();
});

// Full file contents, fetched lazily for gap expansion, by the commit they were read at and the path (contentKey).
const fileContents = reactive(new Map<string, string[]>());
/** The commit the diff's new side is: the head, or the last of the commits picked. A push, or a pick, is other lines. */
const contentRef = computed(() => (rangeFiles.value && rangeShas[rangeShas.length - 1]) || detail.value?.meta?.headSha || '');
const contentKey = (path: string) => `${ contentRef.value }:${ path }`;
/** How many of each gap's hidden lines are open, by its gapId; Infinity is all of it (diff-gaps.mjs). */
const expandedGaps = reactive(new Map<string, number>());

/**
 * A file's rows, with the stretches between its hunks folded or opened: diff-gaps.mjs, shared with the review of a branch.
 * Commits picked apart are each commit's own patch, whose line numbers are no one file's, so nothing between is offered.
 */
function buildRows(file: Json): DiffRow[] {
  return withGaps(parseHunks(file.patch), {
    path: file.path, expandable: file.status !== 'removed' && combinedDiff.value, content: fileContents.get(contentKey(file.path)) ?? null, expanded: expandedGaps,
  }) as DiffRow[];
}

async function expandGap(file: Json, row: DiffRow) {
  if (!row.gapId) {
    return;
  }
  const key = contentKey(file.path);

  if (!fileContents.get(key)) {
    try {
      const content = await prFile(number.value, file.path, contentRef.value, repo.value);

      fileContents.set(key, content.split('\n'));
    } catch (e: Json) {
      toast(`Could not load ${ file.path }: ${ e?.message || e }`, 'error');

      return;
    }
  }
  // Twenty more lines a press, nearest the change first; the rest of the file at once when its end was not known.
  expandedGaps.set(row.gapId, row.count == null ? Infinity : (expandedGaps.get(row.gapId) || 0) + GAP_CHUNK);
}

interface RowView {
  row: DiffRow;
  /** The threads whose first comment is on this line, as the rail's cards. */
  threads: Json[];
  local: LocalComment[];
}

interface FileView {
  file: Json;
  rows: RowView[];
  unanchoredThreads: Json[];
  unanchoredLocal: LocalComment[];
  ghCount: number;
  localCount: number;
}

function matchesRow(row: DiffRow, side: string, line: number | null): boolean {
  if (line == null) {
    return false;
  }

  return side === 'LEFT' ? row.oldN === line : row.newN === line;
}

function normPath(p: string): string {
  return (p || '').replace(/^(\.\/|a\/|b\/)/, '');
}

const activeFiles = computed<Json[]>(() => rangeFiles.value ?? detail.value?.files ?? []);

const commitLabel = computed(() => {
  const n = selectedShas.value.size;
  const total = detail.value?.commits?.length || 0;

  if (!n || n === total) {
    return 'All commits';
  }

  return n === 1 ? `commit ${ [...selectedShas.value][0].slice(0, 7) }` : `${ n } of ${ total } commits`;
});

async function applySelection() {
  const commits = detail.value?.commits || [];
  const shas = commits.filter((c: Json) => selectedShas.value.has(c.sha)).map((c: Json) => c.sha);

  const seq = ++rangeSeq;

  if (!shas.length || shas.length === commits.length) {
    drawRange(null);

    return;
  }
  rangeLoading.value = true;
  try {
    const r = await commitsDiff(number.value, shas, repo.value);

    if (seq === rangeSeq) {
      drawRange(r, shas);
    }
  } catch (e: Json) {
    if (seq === rangeSeq) {
      // The files on show are still the last pick's, so its commits are the ones named.
      selectedShas.value = new Set(rangeShas);
      rangeLoading.value = false;
      toast(`Could not load those commits: ${ e?.message || e }`, 'error');
    }
  }
}

function drawRange(r: Json | null, shas: string[] = []) {
  rangeShas = shas;
  rangeFiles.value = r?.files || null;
  combinedDiff.value = r ? r.combined : true;
  rangeLoading.value = false;
}

function toggleCommit(sha: string, e: MouseEvent) {
  const commits = detail.value?.commits || [];
  const next = new Set(selectedShas.value);

  if (e.shiftKey && lastPicked.value) {
    let a = commits.findIndex((c: Json) => c.sha === lastPicked.value);
    let b = commits.findIndex((c: Json) => c.sha === sha);

    if (a > b) {
      [a, b] = [b, a];
    }
    for (let i = a; i <= b; i++) {
      next.add(commits[i].sha);
    }
  } else if (next.has(sha)) {
    next.delete(sha);
  } else {
    next.add(sha);
  }
  lastPicked.value = sha;
  selectedShas.value = next;
  applySelection();
}

// ── Since your last review (Next up's findings modal, 2026-11-27): the index filter and the range preset ──
/** Whose token dev-api reads GitHub with: the composed detail says it as a login (pr-frames.mjs prCompose). */
function viewerLogin(): string {
  const v = detail.value?.viewer;

  return typeof v === 'string' ? v : String(v?.login || '');
}

const sinceReview = computed(() => sinceReviewOf({ reviews: reviewList.value, commits: detail.value?.commits || [], viewer: viewerLogin() }));
/** The first commit pushed after the person's last review: the Commits tab's "New since your review" starts there. */
const firstNewCommit = computed(() => sinceReview.value?.shas?.[0] || '');

/**
 * The paths the commits since the person's last review changed (walk.mjs sinceOf's `changed`, "Code changed"), read
 * once per head and set of commits: none since is an empty set, and null while it is read or when it could not be, when
 * nothing is said to have changed.
 */
const sinceFiles = ref<Set<string> | null>(null);
const sinceFilesRead = ref<'idle' | 'loading' | 'ok' | 'error'>('idle');
let sinceFilesKey = '';

// ── The walk's view: Needs you, Yours or All, kept in the address as `?walk=` (replaced, never a new entry) ──
/** The view the address names; Needs you when it names none. */
function walkModeFromUrl(): WalkModeId {
  const want = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('walk') || '';

  return (WALK_MODES as string[]).includes(want) ? want as WalkModeId : 'needs';
}

/** This address with `walk` set to a view, or taken off for Needs you. */
function walkUrl(mode: WalkModeId): string {
  const url = new URL(window.location.href);

  if (mode === 'needs') {
    url.searchParams.delete('walk');
  } else {
    url.searchParams.set('walk', mode);
  }

  return `${ url.pathname }${ url.search }${ url.hash }`;
}

const walkView = ref<WalkModeId>(walkModeFromUrl());

/**
 * Another view, said in the address without a new history entry and without the router, whose every change of route
 * closes a workspace's modal: a reload, a link copied from here and the workspace modal's link land in it.
 */
function setWalkView(mode: WalkModeId) {
  if (!(WALK_MODES as string[]).includes(mode) || mode === walkView.value) {
    return;
  }
  walkView.value = mode;
  window.history.replaceState(window.history.state, '', walkUrl(mode));
}

/** The range picker's preset: the commits pushed after your last review, read as one diff. */
function selectSinceReview() {
  const shas = sinceReview.value?.shas || [];

  if (!shas.length) {
    selectAllCommits();

    return;
  }
  tab.value = 'files';
  selectedShas.value = new Set(shas);
  lastPicked.value = shas[shas.length - 1];
  applySelection();
}
// ── end of since your last review ──

function selectAllCommits() {
  selectedShas.value = new Set();
  lastPicked.value = null;
  applySelection();
}

function commitSelected(sha: string): boolean {
  return selectedShas.value.has(sha);
}

// The local comments that are still this review's: submitted ones are history, and skipped ones ("Ship it without
// comments") are set aside, kept only in the tracker's Skipped row.
const openComments = computed(() => localComments.value.filter((c) => !c.submitted_at && c.status !== 'skipped'));

/**
 * Every thread and every comment under the pull request, as the rail draws them (workspace-rail.ts
 * `threads`): each with its messages, the replies drafted into it and the hunk it is on.
 */
const allCards = computed<Json[]>(() => (detail.value ? railThreads(detail.value, 0, kinds.value, true) : []));
// Without the rail's cards of drafts alone: in the feed such a draft is a row under the review it answers.
const threadCards = computed<Json[]>(() => allCards.value.filter((c: Json) => !c.reviewReply));
/** GitHub's review id for each review comment, once read (prReviewComments): which review a thread is in, exactly. */
const reviewIds = ref<Record<string, number>>({});
const reviewComments = computed<Json[]>(() => (detail.value?.reviewComments || []).map((c: Json) => (reviewIds.value[c.id] ? { ...c, reviewId: reviewIds.value[c.id] } : c)));
const threadById = computed(() => new Map(threadCards.value.map((c) => [Number(c.id), c])));
const states = computed<Record<string, { resolved: boolean; outdated: boolean; resolvedBy: string }>>(() => threadStates(threadList.value));

const fileViews = computed<FileView[]>(() => {
  if (!detail.value) {
    return [];
  }
  // Each thread at its first comment's place: the line it was written against, on its side.
  const rootsByFile = new Map<string, { card: Json; side: string; line: number | null }[]>();

  for (const c of detail.value.reviewComments || []) {
    const card = threadById.value.get(Number(c.id));

    if (!card || card.where === 'discussion') {
      continue;
    }
    const key = normPath(c.path);

    if (!rootsByFile.has(key)) {
      rootsByFile.set(key, []);
    }
    rootsByFile.get(key)!.push({ card, side: c.side || 'RIGHT', line: c.line ?? null });
  }
  const localByFile = new Map<string, LocalComment[]>();

  for (const c of openComments.value) {
    const key = normPath(c.path);

    if (!localByFile.has(key)) {
      localByFile.set(key, []);
    }
    localByFile.get(key)!.push(c);
  }

  return activeFiles.value.map((file: Json) => {
    const roots = rootsByFile.get(normPath(file.path)) || [];
    const local = localByFile.get(normPath(file.path)) || [];
    const placed = new Set<string>();
    const placedLocal = new Set<number>();
    const built = buildRows(file);

    highlightRows(file.path, built);
    const rows: RowView[] = built.map((row) => {
      const here = roots.filter((r) => matchesRow(row, r.side, r.line)).map((r) => r.card);
      const localHere = local.filter((c) => matchesRow(row, c.side || 'RIGHT', c.line));

      here.forEach((c) => placed.add(String(c.id)));
      localHere.forEach((c) => placedLocal.add(c.id));

      return { row, threads: here, local: localHere };
    });

    return {
      file,
      rows,
      unanchoredThreads: roots.map((r) => r.card).filter((c) => !placed.has(String(c.id))),
      unanchoredLocal:   local.filter((c) => !placedLocal.has(c.id)),
      ghCount:           roots.reduce((n, r) => n + (r.card.thread || []).length, 0),
      localCount:        local.length,
    };
  });
});

/**
 * A file's rows cut where something is drawn between them - a thread, a comment of yours, the box a
 * new comment is written in - so each run of lines is one set (UiCodeLines) and the comments sit
 * between runs, under the line they are on, the way GitHub draws them.
 */
interface Segment {
  key: string;
  rows: RowView[];
  lines: Json[];
  /** The row whose threads, comments of yours and composer are drawn under the run. */
  after: RowView | null;
}

function segmentsOf(fv: FileView): Segment[] {
  const out: Segment[] = [];
  let rows: RowView[] = [];
  const close = (after: RowView | null) => {
    if (rows.length) {
      out.push({
        key: `${ fv.file.path }#${ out.length }`, rows, lines: rows.map((rv) => codeLine(rv.row)), after,
      });
    }
    rows = [];
  };

  for (const rv of fv.rows) {
    rows.push(rv);
    if (rv.threads.length || rv.local.length || composerMatches(fv.file.path, rv.row)) {
      close(rv);
    }
  }
  close(null);

  return out;
}

/** A diff row as UiCodeLines draws it: the highlighted code, or the words of an expand row. */
function codeLine(row: DiffRow): Json {
  if (row.type === 'expand') {
    return {
      kind: 'expand', old: null, new: null, text: gapLabel(row), meta: row,
    };
  }
  if (row.type === 'hunk') {
    return {
      kind: 'hunk', old: null, new: null, text: row.text, meta: row,
    };
  }

  return {
    kind: row.type, old: row.oldN, new: row.newN, text: row.text, html: hl(row), meta: row,
  };
}

/** Which rows of a run the composer covers, as UiCodeLines' picked range. */
function pickedIn(path: string, seg: Segment): [number, number] | null {
  if (!composer.value || composer.value.path !== path) {
    return null;
  }
  const hit = seg.rows.map((rv, i) => (inComposerRange(path, rv.row) ? i : -1)).filter((i) => i >= 0);

  return hit.length ? [hit[0], hit[hit.length - 1]] : null;
}

/**
 * A line or a run picked in the diff: the composer opened on it, or stretched to it. A run picked in
 * one go is its first line and then a shift-press on its last, which is what lineClick makes a range of.
 */
function onPick(path: string, seg: Segment, range: [number, number], how: { extend: boolean }) {
  const first = seg.rows[range[0]]?.row;
  const last = seg.rows[range[1]]?.row;

  if (!last) {
    return;
  }
  const whole = { commits: detail.value?.commits || [], headSha: detail.value?.meta?.headSha };

  // A comment is posted by its number in the pull request's own diff, which another line can have in these commits'.
  if (rangeFiles.value && !rangeCountsAsWhole(last.newN != null ? 'RIGHT' : 'LEFT', { shas: rangeShas, combined: combinedDiff.value }, whole)) {
    toast('Choose All commits to comment on this line.', 'error');

    return;
  }
  if (how.extend && first && first !== last && !composer.value) {
    lineClick(path, first, { shiftKey: false } as MouseEvent);
  }
  lineClick(path, last, { shiftKey: how.extend } as MouseEvent);
}

// ── File collapsing + sidebar navigation ──

const collapsedFiles = reactive(new Set<string>());
const fileEls = new Map<string, HTMLElement>();

function setFileEl(path: string, el: unknown) {
  if (el instanceof HTMLElement) {
    fileEls.set(path, el);
    el.dataset.path = path;
    nearObserver?.observe(el);
  } else {
    const old = fileEls.get(path);

    if (old) {
      nearObserver?.unobserve(old);
    }
    fileEls.delete(path);
  }
}

// ── Only render the diffs you can nearly see ──
const nearFiles = ref<Set<string>>(new Set());
const fileHeights = new Map<string, number>();
let nearObserver: IntersectionObserver | null = null;

function isNear(path: string): boolean {
  return nearFiles.value.has(path);
}

function rememberHeight(path: string): void {
  const el = fileEls.get(path);
  const lines = el?.querySelector('[data-diff-body]') as HTMLElement | null;

  if (lines?.offsetHeight) {
    fileHeights.set(path, lines.offsetHeight);
  }
}

function spacerHeight(fv: FileView): number {
  const known = fileHeights.get(fv.file.path);

  if (known) {
    return known;
  }

  return Math.max(40, fv.rows.length * 19);
}

// ── Scroll spy: which file is currently in view ──
const activeFile = ref<string | null>(null);
// Narrow screens: the file navigator is opened from a button.
const filesOpen = ref(false);
/** Each file's view by its path, for the tree's badges and the lines listed under the current file. */
const fileViewByPath = computed(() => new Map(fileViews.value.map((fv) => [fv.file.path, fv])));

// Refs to library components (Box, Stack): `elOf` is the element each draws.
const bodyEl = ref<Json>(null);

/** The element a ref names: a library component's root, or the element itself. */
function elOf(ref: Json): HTMLElement | null {
  return ref?.$el || (ref instanceof HTMLElement ? ref : null);
}

function updateActiveFile() {
  const scroller = elOf(bodyEl.value);

  if (!scroller) {
    return;
  }
  const top = scroller.getBoundingClientRect().top;
  let best: string | null = null;
  let bestDist = Infinity;

  for (const [path, el] of fileEls) {
    const r = el.getBoundingClientRect();
    const dist = r.top - top;
    const score = dist <= 60 ? Math.abs(dist) : dist + 1000;

    if (score < bestDist) {
      bestDist = score; best = path;
    }
  }
  // The tree keeps the current file's row in view itself (FileTree).
  if (best && best !== activeFile.value) {
    activeFile.value = best;
  }
}

// ── Commented lines shown under the active file ──
interface CommentLine {
  key: string;
  line: number | null;
  side: string;
  tone: 'approved' | 'pending' | 'github';
  preview: string;
  localId?: number;
  ghId?: number;
}

function commentLines(fv: FileView): CommentLine[] {
  const out: CommentLine[] = [];

  for (const c of openComments.value) {
    if (normPath(c.path) !== normPath(fv.file.path)) {
      continue;
    }
    out.push({
      key:     `l${ c.id }`,
      line:    c.line,
      side:    c.side || 'RIGHT',
      tone:    c.status === 'approved' ? 'approved' : 'pending',
      preview: c.body.replace(/\s+/g, ' ').slice(0, 60),
      localId: c.id,
    });
  }
  // A thread once, at its first comment: its replies are in it.
  for (const c of (detail.value?.reviewComments || [])) {
    if (normPath(c.path) !== normPath(fv.file.path) || !threadById.value.has(Number(c.id))) {
      continue;
    }
    out.push({
      key:     `g${ c.id }`,
      line:    c.line,
      side:    c.side || 'RIGHT',
      tone:    'github',
      preview: (c.author ? `${ c.author }: ` : '') + c.body.replace(/\s+/g, ' ').slice(0, 50),
      ghId:    c.id,
    });
  }

  return out.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

function commentTone(fv: FileView): string {
  const locals = openComments.value.filter((c) => normPath(c.path) === normPath(fv.file.path));

  if (!locals.length) {
    return 'github';
  }

  return locals.every((c) => c.status === 'approved') ? 'approved' : 'pending';
}

function scrollToComment(path: string, cl: CommentLine) {
  const fileEl = fileEls.get(path);

  if (!fileEl) {
    return;
  }
  collapsedFiles.delete(path);
  const sel = cl.localId != null ? `[data-local-comment="${ cl.localId }"]` : `[data-gh-comment="${ cl.ghId }"]`;
  // A file's lines are drawn only once it is near the view (nearFiles), so the comment may not be
  // there yet: the file is brought up first, and the comment looked for again as its lines arrive.
  const find = (tries: number) => {
    const target = fileEl.querySelector(sel) as HTMLElement | null;

    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (tries > 0) {
      if (tries === 12) {
        fileEl.scrollIntoView({ block: 'start' });
      }
      setTimeout(() => find(tries - 1), 100);
    }
  };

  // A timer rather than a frame: a frame never comes in a tab that is not on show, and a jump
  // asked for there (a link from another window) should still land.
  setTimeout(() => find(12), 0);
}

function toggleCollapse(path: string) {
  if (collapsedFiles.has(path)) {
    collapsedFiles.delete(path);
  } else {
    collapsedFiles.add(path);
  }
}

function scrollToFile(path: string) {
  filesOpen.value = false;
  collapsedFiles.delete(path);
  setTimeout(() => {
    fileEls.get(path)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 0);
}

// Comments whose path doesn't match any changed file - shown under the files, not lost.
const orphanedComments = computed(() => {
  const withPath = openComments.value.filter((c) => c.path);

  if (!detail.value) {
    return withPath;
  }
  const filePaths = new Set((detail.value.files || []).map((f: Json) => normPath(f.path)));

  return withPath.filter((c) => !filePaths.has(normPath(c.path)));
});

// ── The review agent ──
// A conversation in this workspace, in the Studio's agent pod, running the full review skill.
// Closing the panel keeps it running; the button toggles it back.
const reviewSession = ref<string | null>(null);
const showReviewPanel = ref(false);
const reviewTermState = ref('');

// The docked panel's height: a share of the pane rather than a fixed number, because the pane is
// whatever a tab inside Rancher's chrome gets - and with the Studio's drawer open that can be
// under 500px, where a fixed 380px panel would leave the diff a 40px slot. Measured, not a
// percentage: a percentage height inside a flex column resolves against nothing definite here.
const rootEl = ref<Json>(null);
/** Stops the popout watcher; see md-popout.mjs. */
let stopPopouts = () => {};
const reviewPanelHeight = ref(320);
let rootObserver: ResizeObserver | null = null;

function sizeReviewPanel() {
  const total = elOf(rootEl.value)?.clientHeight || 0;

  if (total) {
    reviewPanelHeight.value = Math.max(160, Math.min(420, Math.round(total * 0.45)));
  }
}

// ── Full review run ──
// The run is minutes of work in phases; the skill reports its phase to the API and the chip
// says which, including "starting" before anything has attached to the conversation.
const run = ref<ReviewRun | null>(null);

const runActive = computed(() => !!run.value && ['starting', 'waiting-for-sidecars', 'running'].includes(run.value.state));
const runIdle = computed(() => run.value?.state === 'idle');
const runQueued = computed(() => !!run.value && run.value.state === 'starting' && reviewTermState.value !== 'open');

const runLabel = computed(() => {
  if (!run.value) {
    return null;
  }
  if (run.value.state === 'complete') {
    return 'Review complete';
  }
  if (run.value.state === 'failed') {
    return 'Review failed';
  }
  if (run.value.state === 'cancelled') {
    return run.value.note || 'Review cancelled';
  }
  if (run.value.state === 'idle') {
    return 'Agent idle';
  }
  if (run.value.state === 'starting') {
    return reviewTermState.value === 'open' ? 'Starting…' : 'Queued - opens with the pane';
  }

  return run.value.note || 'Working…';
});

/**
 * The run, read now, for the moment straight after this page started one.
 *
 * Not polling: a subscription says when something changed, and this is the one case where the
 * page already knows it did and has to wait for the answer before it opens the panel over it.
 */
async function readRun() {
  try {
    run.value = await reviewRun(number.value, repo.value);
  } catch { /* transient; the subscription says so next */ }
}

async function cancelRun() {
  if (!await ask({
    title:        'Cancel the review?',
    message:      'The agent and every subagent it started are stopped. Comments already filed are kept.',
    confirmLabel: 'Cancel the review',
    cancelLabel:  'Keep reviewing',
    danger:       true,
  })) {
    return;
  }
  try {
    run.value = await cancelReview(number.value, props.workspace.name, reviewSession.value, repo.value);
    reviewSession.value = null;
    showReviewPanel.value = false;
    persistUiState();
    toast('Review cancelled');
  } catch (e: Json) {
    toast(`Cancel failed: ${ e?.message || e }`, 'error');
  }
}

// True while there's a live conversation worth toggling back into.
const reviewLive = computed(() => !!reviewSession.value && !['cancelled', 'failed'].includes(run.value?.state || ''));

/**
 * On a phone, the review agent is in the conversation dialog every conversation opens in (ConversationModal) rather than
 * a box inside this dialog: "Show the agent" puts it up, and back takes it down. Not kept: a reload does not put it up.
 */
const reviewSheet = ref(false);

/** The review agent's panel's header, where its pane's Terminal/Chat switch goes (conversation-head.ts). */
const reviewHead = createConversationHead();

provide(CONVERSATION_HEAD, reviewHead);

/** "Show the agent": the dialog on a phone, the panel otherwise. */
function showReview(on: boolean) {
  if (sheetNarrow.value) {
    reviewSheet.value = on;

    return;
  }
  showReviewPanel.value = on;
  persistUiState();
}

async function startReview() {
  if (startingReview.value) {
    return;
  }
  if (reviewLive.value) {
    showReview(!(sheetNarrow.value ? reviewSheet.value : showReviewPanel.value));

    return;
  }
  // A review is the coding agent's work on GitHub's pull request: both are set up first, in place.
  startingReview.value = true;
  try {
    // A review already there is continued, by the assistant that holds it.
    const { cli = '' } = conversations.value.find((c: Json) => c.title === `Review #${ number.value }`) || {};

    if (!await requireSetup(['github', 'agent'], `Reviewing #${ number.value } needs GitHub and your coding agent.`, { cli })) {
      return;
    }
    reviewSession.value = null;
    await agentReady();
    const started = await startPrReview(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name, editedPrompt('full-review', prVars.value));

    // None yet while its first message waits on agents-api (W5): the workspace's setup says so, and starts it.
    reviewSession.value = started.conversation?.id || null;
    await readRun();
    showReview(true);
  } catch (e: Json) {
    // Closing the "which Rancher?" picker is a quiet abort, not a failure - no toast for it.
    if (e?.name !== 'RancherPickCancelled') {
      toast(`Failed to start the review agent: ${ e?.message || e }`, 'error');
    }
  } finally {
    startingReview.value = false;
  }
}

// A review started from My Work is a conversation titled for the PR; attach to it if it is there.
async function adoptExistingReview() {
  if (reviewSession.value) {
    return;
  }
  const conversations = props.viewer && !agentOriginal() ? [] : await listConversations(props.workspace.name).catch(() => []);
  const review = conversations.find((c) => c.title === `Review #${ number.value }`);

  if (review) {
    reviewSession.value = review.id;
    if (runActive.value) {
      showReviewPanel.value = true;
    }
  }
}

// ── Red CI, spelled out, and the agent that triages it ──
const failures = ref<Json | null>(null);
const failureOpen = ref<number | null>(null);
const failureDetail = ref<Json | null>(null);
const triaging = ref(false);

async function openFailure(check: Json) {
  if (failureOpen.value === check.id) {
    failureOpen.value = null;

    return;
  }
  failureOpen.value = check.id;
  failureDetail.value = null;
  const got = await ciFailureDetail(number.value, check.id, repo.value).catch((e: Json) => ({ error: e?.message || String(e) }));

  // Another check opened meanwhile has its own read.
  if (failureOpen.value === check.id) {
    failureDetail.value = got;
  }
}

async function triageCi() {
  if (triaging.value) {
    return;
  }
  triaging.value = true;
  try {
    if (!await requireSetup(['github', 'agent', 'author'], `Fixing #${ number.value }'s checks needs GitHub and your coding agent.`, { repo: repo.value })) {
      return;
    }
    await agentReady();
    const started = await startCiTriage(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name, editedTemplate('fix-ci', actionsDoc()), prVars.value);

    finished('agent-started', started?.conversation?.id || '');
    if (started.conversation) {
      toast(`Checks triage opened as "${ started.conversation.title }" in Conversations. It decides whether the failures are this PR's and fixes or re-runs accordingly.`);
    }
  } catch (e: Json) {
    toast(`Could not start checks triage: ${ e?.message || e }`, 'error');
  } finally {
    triaging.value = false;
  }
}

// ── Merging, squashed or with a merge commit (merge-ways.mjs) ──
const merging = ref(false);

/** A press on a bot's bump (bump-press.ts): merged, reviewed by the agent, or its review forgotten. */
async function runBump(id: string) {
  if (merging.value || !detail.value) {
    return;
  }
  merging.value = true;
  try {
    const done = await pressBump(store, id, { number: number.value, repo: repo.value, title: detail.value.meta.title }, ask, prVars.value);

    if (done?.merged) {
      finished('merged');
    }
    if (done) {
      toast(done.said);
      await load();
    }
  } catch (e: Json) {
    // Closing the "which Rancher?" picker is a quiet abort, not a failure.
    if (e?.name !== 'RancherPickCancelled') {
      toast(e?.message || String(e), 'error');
    }
  } finally {
    merging.value = false;
  }
}

async function doMerge(way: MergeWayId) {
  if (merging.value || !detail.value || !mergeWay(way)) {
    return;
  }
  // The head on show when it was pressed: commits pushed while the question is up are not merged unread.
  const seen = detail.value.meta.headSha || '';

  if (!await requireSetup(['github'], `Merging #${ number.value } is done on GitHub as you.`)) {
    return;
  }
  if (!await ask(mergeQuestion(way, { number: number.value, title: detail.value.meta.title, replies: repliesCount.value?.all || 0 }))) {
    return;
  }
  merging.value = true;
  try {
    await mergePr(number.value, repo.value, way, seen);
    finished('merged');
    toast(mergeNotice(way, { number: number.value, workspace: hosted.value }));
    await load();
  } catch (e: Json) {
    toast(e?.message || String(e), 'error');
  } finally {
    merging.value = false;
  }
}

// ── Ship it without comments (the caret's row on someone else's pull request, §3.3) ──
const approving = ref(false);

/**
 * The caret's "Ship it without comments": the findings section's own `shipWithout()` while it is drawn, so this row
 * and the section's footer run one implementation; with no findings, the same question and the same approval, with
 * nothing to mark skipped.
 */
async function shipWithout() {
  if (approving.value || ownPr.value) {
    return;
  }
  if (!await requireSetup(['github'], `Approving #${ number.value } is done on GitHub as you.`)) {
    return;
  }
  if (findingsCount.value && !walkRef.value) {
    tab.value = 'conversation';
    await nextTick();
  }
  if (walkRef.value && findingsCount.value) {
    await walkRef.value.shipWithout();

    return;
  }
  const note = await askText(shipWithoutQuestion(number.value, 0));

  if (note === null) {
    return;
  }
  approving.value = true;
  try {
    const r = await approveWithNothing(number.value, repo.value, note);

    finished('review-submitted');
    toast(`${ shippedLine(0) }${ r.url ? ` ${ r.url }` : '' }`);
    await load();
  } catch (e: Json) {
    toast(`Not approved: ${ e?.message || e }`, 'error');
  } finally {
    approving.value = false;
  }
}

// ── Post as comments only, findings and drafted replies together (the person, 2026-12-04) ──
const postingBoth = ref(false);

/**
 * The caret's "Post N findings and M replies as comments only", once both are marked good: one question naming both
 * and their two reviews, then review-post.mjs postBothAsComments, findings first. The same writes the walk's own
 * post and send make, and the same upload check before asking.
 */
async function postAllAsComments() {
  const f = findingsCount.value;
  const r = repliesCount.value;

  if (postingBoth.value || !f?.ready || !r?.ready) {
    return;
  }
  if (!await requireSetup(['github'], `Posting to #${ number.value } is done on GitHub as you.`)) {
    return;
  }
  const blocked = await uploadBlocker(uploadsIn((walkItem.value?.items || []).filter((c: Json) => c.local)));

  if (blocked) {
    toast(blocked, 'error');

    return;
  }
  // The box's words go at the top of the findings' review; the replies' review goes without.
  const note = await askText(bothQuestion(number.value, f.all, r.all));

  if (note === null) {
    return;
  }
  postingBoth.value = true;
  try {
    // An edit or a mark still queued goes first, or the review carries the words from before it.
    await walkRef.value?.writes;
    const done = await postBothAsComments(number.value, { findings: f.all, replies: r.all }, {
      post: (event: 'COMMENT') => postFindings(number.value, repo.value, event, note),
      send: (opts: Json) => sendReplyDrafts(number.value, repo.value, opts),
    });

    if (done.findings) {
      finished('findings-posted');
    }
    if (done.replies) {
      finished('replies-sent');
    }
    toast(done.notice, done.failed ? 'error' : undefined);
    await load();
  } finally {
    postingBoth.value = false;
  }
}

// ── Add a summary (the caret's row while findings have no PR-level one): a finding for the whole pull request ──
const summaryOpen = ref(false);
const summaryText = ref('');
const summarySaving = ref(false);

async function saveSummary() {
  const body = summaryText.value.trim();

  if (!body || summarySaving.value) {
    return;
  }
  summarySaving.value = true;
  try {
    const created = await addComment(number.value, body, undefined, 'you', repo.value);

    localComments.value = [...localComments.value, created];
    summaryOpen.value = false;
    summaryText.value = '';
    toast('The summary is in the tracker. It goes at the top of the review when the findings are posted.');
  } catch (e: Json) {
    toast(`Could not add the summary: ${ e?.message || e }`, 'error');
  } finally {
    summarySaving.value = false;
  }
}

// ── Re-run the failed checks (own pull request, a check failing) ──
async function rerunFailed() {
  if (!await requireSetup(['github'], `Re-running #${ number.value }'s checks is done on GitHub as you.`)) {
    return;
  }
  if (!await ask({
    title: `Re-run the failed checks on #${ number.value }?`, message: 'GitHub runs each failed job again on the same commit.', confirmLabel: 'Re-run failed checks',
  })) {
    return;
  }
  try {
    const runs = await rerunPrCi(number.value, repo.value);

    if (runs) {
      finished('ci-rerun');
    }
    toast(runs ? `The failed jobs of ${ runs } run${ runs === 1 ? '' : 's' } are running again.` : 'Nothing failed that GitHub can run again.');
  } catch (e: Json) {
    toast(`The checks were not re-run: ${ e?.message || e }`, 'error');
  }
}

// ── Inline discussions: one per comment, adjacent to the comment's card ──
// Which comments have a discussion open, and which conversation each belongs to - the latter
// persisted, so closing and reopening (or a reload) reattaches rather than starting another.
const openDiscussions = reactive(new Set<number>());
// Comment id -> the conversation discussing it. The API hands a deleted comment's id to the next
// one filed, so each entry also remembers when its comment was made and is dropped when the
// comment with that id is a different comment.
const discussionSessions = reactive(new Map<number, string>());
const discussionMade = reactive(new Map<number, string>());

function pruneDiscussions() {
  const byId = new Map(localComments.value.map((c) => [c.id, c.created_at]));

  for (const id of [...openDiscussions]) {
    if (!byId.has(id)) {
      openDiscussions.delete(id);
    }
  }
  for (const id of [...discussionSessions.keys()]) {
    // No record of which comment it was for, or a record of a different one: not this one's.
    if (!discussionMade.has(id) || byId.get(id) !== discussionMade.get(id)) {
      discussionSessions.delete(id);
      discussionMade.delete(id);
      openDiscussions.delete(id);
    }
  }
}
// A conversation about the composer's line selection (no comment filed).
const composerDiscussion = ref<{ path: string; line: number; startLine: number | null; side: string; code: string; seed: string; session?: string } | null>(null);

async function discuss(c: LocalComment) {
  if (openDiscussions.has(c.id)) {
    openDiscussions.delete(c.id);
    unshareDiscussion(repo.value, number.value, c.id);
  } else {
    // A new discussion is a conversation with the coding agent; one it had before is only opened again.
    if (!discussionSessions.get(c.id) && !await requireSetup(['agent'], 'Discussing a comment starts a conversation with your coding agent.')) {
      return;
    }
    openDiscussions.add(c.id);
    saveShared(c.id, discussionSessions.get(c.id) || '');
  }
  persistUiState();
}

/**
 * The conversation a discussion under `key` already has in this workspace, found by its title
 * (discussionsFound). CommentDiscussion starts a new one when it is given none, which would leave the
 * old one behind and the talk split in two. Used without asking only for a GitHub thread or message,
 * whose id is GitHub's and never reused; a comment of yours gets its id from dev-api, which hands a
 * deleted comment's id to the next one, so for those it is only the person's own "reopen".
 */
function earlierDiscussion(key: string): string {
  return discussionsFound(conversations.value, { threads: threadCards.value, local: localComments.value }).find((d: Json) => d.key === key)?.conversation || '';
}

function closeDiscussion(id: number) {
  openDiscussions.delete(id);
  unshareDiscussion(repo.value, number.value, id);
  persistUiState();
}

function rememberDiscussion(id: number, session: string) {
  noteSession(session);
  discussionSessions.set(id, session);
  discussionMade.set(id, localComments.value.find((c) => c.id === id)?.created_at || '');
  if (openDiscussions.has(id)) {
    saveShared(id, session);
  }
  persistUiState();
}

/*
 * The person's open discussions, on any device (open-discussions.ts): merged in once the comments are
 * read, and followed after - a Discuss or a close on the phone opens or shuts the same one here. Only
 * one this panel heard was open is shut by its absence. Each is remembered against the comment it is
 * under now, which is what pruneDiscussions checks a reused id against.
 */
let sharedHeard: Record<string, unknown> = {};
// The ones this panel is saving: never shut for being missing from a push while the save is out, and if it
// fails, open here and forgotten as heard, so the save's own undo cannot close it either.
const sharedSaving = new Set<string>();

function saveShared(id: number | string, session: string) {
  sharedSaving.add(String(id));
  shareDiscussion(repo.value, number.value, id, session).then((kept) => {
    sharedSaving.delete(String(id));
    if (!kept) {
      delete sharedHeard[String(id)];
    }
  });
}

function mergeShared(open: Record<string, { session: string; at?: string }>) {
  const shut = Object.keys(sharedHeard).filter((id) => !open[id] && !sharedSaving.has(id));

  sharedHeard = { ...open };
  for (const id of shut) {
    openDiscussions.delete(Number(id));
    if (threadDiscussing[id]) {
      threadDiscussing[id] = false;
    }
  }
  for (const [id, d] of Object.entries(open)) {
    // A thread's or a message's (`gh<id>`, `rd<id>`), which ThreadCard draws.
    noteSession(d.session);
    if (/^(gh|rd)\d+$/.test(id)) {
      threadDiscussing[id] = true;
      if (d.session) {
        threadSessions[id] = d.session;
      }
      continue;
    }
    const num = Number(id);
    const made = localComments.value.find((c) => c.id === num)?.created_at;

    if (!Number.isFinite(num) || made === undefined) {
      continue;
    }
    const row = ((heardDoc.value?.conversations || []) as Json[]).find((r) => String(r?.id) === d.session);

    // An entry from before this finding was made is the one its number had before (entryBelongs): opened here, it put
    // that conversation under a finding never discussed. It stays in the preferences; its conversation keeps its links.
    if (!entryBelongs({ at: d.at, born: row?.bornAt, made })) {
      continue;
    }
    openDiscussions.add(num);
    if (d.session) {
      discussionSessions.set(num, d.session);
      discussionMade.set(num, made);
    }
  }
}

/**
 * The discussions under threads and their messages, by the key the rail keeps them under too
 * (`gh<id>` for a thread or a pending reply, `rd<id>` for a drafted one): opened or closed here,
 * they are opened or closed in the rail and on every other device.
 */
const threadDiscussing = reactive<Record<string, boolean>>({});
const threadSessions = reactive<Record<string, string>>({});

/**
 * The discussions opened by a press here, which alone put their sheet up on a phone: one opened
 * again with the view, after a reload or from another device, waits as a row (CommentDiscussion).
 */
const raised = reactive<Record<string, boolean>>({});

async function pressDiscuss(key: string, open: boolean) {
  if (open && !threadSessions[key] && !earlierDiscussion(key) && !await requireSetup(['agent'], 'Discussing a thread starts a conversation with your coding agent.')) {
    return;
  }
  raised[key] = open;
  setThreadDiscussing(key, open);
}

function setThreadDiscussing(key: string, open: boolean) {
  // As for a comment of yours (`discuss`): the conversation it had before, rather than a second one.
  if (open && !threadSessions[key]) {
    const before = earlierDiscussion(key);

    if (before) {
      threadSessions[key] = before;
    }
  }
  threadDiscussing[key] = open;
  if (open) {
    saveShared(key, threadSessions[key] || '');
  } else {
    unshareDiscussion(repo.value, number.value, key);
  }
}

function rememberThreadSession(key: string, session: string) {
  noteSession(session);
  threadSessions[key] = session;
  if (threadDiscussing[key]) {
    saveShared(key, session);
  }
  readConversations();
}

const stopShared = onDiscussions((all) => {
  if (begun && number.value) {
    mergeShared(discussionsOf(all, repo.value, number.value));
  }
});

// ── Persisted panel state ──
/*
 * What this view was showing, kept in this browser (page-memory.mjs) by workspace and pull request, so
 * a reload brings it back as it was: the tab, the index's filter and the entry last gone to, where each
 * tab was scrolled to, the discussions that were open and the conversation each is, the composer's
 * discussion and the review agent's panel. Until the view had tabs this was one key by the number
 * alone, which two repositories' pull requests of the same number shared; that key is still read once.
 */
const STATE_KEY = () => `pr-view.${ props.workspace?.name || '' }.${ repo.value }#${ number.value }`;
const LEGACY_STATE_KEY = () => `pr-review.${ number.value }`;
function persistUiState() {
  if (!number.value) {
    return;
  }
  const kept = new Set([...discussionSessions.values(), ...Object.values(threadSessions), composerDiscussion.value?.session || '']);

  sessionSeen = Object.fromEntries(Object.entries(sessionSeen).filter(([session]) => kept.has(session)));
  writeKept(STATE_KEY(), JSON.stringify({
    discussions:        [...openDiscussions],
    discussionSessions: [...discussionSessions.entries()],
    discussionMade:     [...discussionMade.entries()],
    threads:            Object.entries(threadDiscussing).filter(([, open]) => open).map(([key]) => [key, threadSessions[key] || '']),
    composerDiscussion: composerDiscussion.value,
    reviewSession:      reviewSession.value,
    showReviewPanel:    showReviewPanel.value,
    tab:                tab.value,
    current:            currentKey.value,
    details:            detailsOpen.value,
    seen:               sessionSeen,
    reviewOf:           reviewOf.value?.login || '',
  }));
}

/** Whether the view was put back on the tab it was left on, which a first look's Overview then leaves alone. */
let tabRestored = false;

function restoreUiState() {
  try {
    const raw = readKept(STATE_KEY()) || readKept(LEGACY_STATE_KEY());

    if (!raw) {
      return;
    }
    const s = JSON.parse(raw);

    for (const id of s.discussions || []) {
      openDiscussions.add(Number(id));
    }
    for (const [id, session] of s.discussionSessions || []) {
      discussionSessions.set(Number(id), String(session));
    }
    for (const [id, made] of s.discussionMade || []) {
      discussionMade.set(Number(id), String(made));
    }
    if (s.composerDiscussion?.path) {
      composerDiscussion.value = s.composerDiscussion;
      composer.value = {
        path: s.composerDiscussion.path, side: s.composerDiscussion.side, line: s.composerDiscussion.line, startLine: s.composerDiscussion.startLine,
      };
    }
    if (typeof s.reviewSession === 'string') {
      reviewSession.value = s.reviewSession;
    }
    if (s.showReviewPanel) {
      showReviewPanel.value = true;
    }
    // The Findings and Replies tabs kept before 2026-12-05 are the Conversation tab's now (pr-view.mjs tabName). A
    // link's place is on a tab of its own, which the kept one does not override.
    if (tabName(s.tab) && !focusTab(props.focus)) {
      tab.value = tabName(s.tab) as typeof tab.value;
      tabRestored = true;
      tabDecided.value = true;
    }
    for (const [key, session] of s.threads || []) {
      threadDiscussing[key] = true;
      if (session) {
        threadSessions[key] = String(session);
      }
    }
    currentKey.value = typeof s.current === 'string' ? s.current : '';
    detailsOpen.value = !!s.details;
    // Whose reviews were open in full: opened again once the reviews are known (reviewerRows).
    keptReviewOf = typeof s.reviewOf === 'string' ? s.reviewOf : '';
    sessionSeen = s.seen && typeof s.seen === 'object' ? { ...s.seen } : {};
  } catch { /* a kept state that cannot be read is a view that opens as new */ }
}

/*
 * When this browser first knew each discussion's conversation, kept with the rest of the state, for
 * a conversation dev-api's document does not date. The workspace's list of conversations is read from
 * the agent pod and lags a conversation started a moment ago, so absence from it says "gone" only of
 * one that started a while back: one forgotten for being missing seconds after it started shut its
 * own panel and left the conversation behind, and every press made another. A conversation the
 * document calls gone is gone, whenever it started.
 */
const GONE_AFTER_MS = 3 * 60_000;
let sessionSeen: Record<string, number> = {};

function noteSession(session: string | undefined) {
  if (session && !sessionSeen[session]) {
    sessionSeen[session] = Date.now();
  }
}

/**
 * Discussions whose conversation is gone, forgotten: one ended in the agent pod would otherwise be
 * reopened under its comment on every load, empty, and started again as a new conversation. Only
 * once the workspace's conversations were read, and only one that had a conversation: one just
 * opened has none yet.
 */
function forgetGoneDiscussions(ids: Set<string>, heard: Json | null) {
  const known = new Map<string, Json>(((heard?.conversations || []) as Json[]).map((c) => [String(c?.id), c]));
  const gone = (session: string) => {
    if (!session) {
      return false;
    }
    const doc = known.get(session);

    if (doc?.state === 'gone') {
      return true;
    }
    const born = Date.parse(doc?.bornAt || '') || sessionSeen[session] || 0;

    return !ids.has(session) && Date.now() - born > GONE_AFTER_MS;
  };

  for (const id of [...openDiscussions]) {
    const session = discussionSessions.get(id) || '';

    if (gone(session)) {
      closeDiscussion(id);
      discussionSessions.delete(id);
      discussionMade.delete(id);
    }
  }
  for (const [key, open] of Object.entries(threadDiscussing)) {
    const session = threadSessions[key] || '';

    if (open && gone(session)) {
      setThreadDiscussing(key, false);
      delete threadSessions[key];
    }
  }
  // And a closed one's conversation, kept to reattach to: gone, a Discuss would open its dead pane.
  for (const [id, session] of [...discussionSessions.entries()]) {
    if (!openDiscussions.has(id) && gone(session)) {
      discussionSessions.delete(id);
      discussionMade.delete(id);
    }
  }
  for (const [key, session] of Object.entries(threadSessions)) {
    if (!threadDiscussing[key] && gone(session)) {
      delete threadSessions[key];
    }
  }
  persistUiState();
}

watch(number, (n) => {
  if (n) {
    adoptExistingReview();
  }
});

// ── Manual line comments: click a line number to open a composer there;
// Shift+click another line (same file/side) extends it to a range. ──

const composer = ref<{ path: string; side: 'LEFT' | 'RIGHT'; line: number; startLine: number | null } | null>(null);
const composerDraft = ref('');
const composerSaving = ref(false);

function lineClick(path: string, row: DiffRow, e: MouseEvent) {
  const side: 'LEFT' | 'RIGHT' | null = row.newN != null ? 'RIGHT' : row.oldN != null ? 'LEFT' : null;

  if (!side) {
    return;
  }
  const line = (side === 'RIGHT' ? row.newN : row.oldN)!;
  const cur = composer.value;

  if (e.shiftKey && cur && cur.path === path && cur.side === side) {
    const lo = Math.min(cur.startLine ?? cur.line, line);
    const hi = Math.max(cur.startLine ?? cur.line, line);

    composer.value = { path, side, line: hi, startLine: lo === hi ? null : lo };
  } else if (cur && cur.path === path && cur.side === side && cur.line === line && !cur.startLine) {
    composer.value = null;
  } else {
    composer.value = { path, side, line, startLine: null };
  }
}

function composerMatches(path: string, row: DiffRow): boolean {
  const cmp = composer.value;

  if (!cmp || cmp.path !== path) {
    return false;
  }

  return cmp.side === 'RIGHT' ? row.newN === cmp.line : row.oldN === cmp.line;
}

function inComposerRange(path: string, row: DiffRow): boolean {
  const cmp = composer.value;

  if (!cmp || cmp.path !== path) {
    return false;
  }
  const n = cmp.side === 'RIGHT' ? row.newN : row.oldN;

  if (n == null) {
    return false;
  }

  return n >= (cmp.startLine ?? cmp.line) && n <= cmp.line;
}

function cancelComposer() {
  composer.value = null;
  composerDraft.value = '';
  composerDiscussion.value = null;
  persistUiState();
}

// The lines the composer covers, as plain text for the agent's context.
function selectedCode(cmp: { path: string; side: 'LEFT' | 'RIGHT'; line: number; startLine: number | null }): string {
  const fv = fileViews.value.find((f) => normPath(f.file.path) === normPath(cmp.path));

  if (!fv) {
    return '';
  }
  const lo = cmp.startLine ?? cmp.line;
  const out: string[] = [];

  for (const rv of fv.rows) {
    const n = cmp.side === 'RIGHT' ? rv.row.newN : rv.row.oldN;

    if (n != null && n >= lo && n <= cmp.line) {
      out.push(rv.row.text);
    }
  }

  return out.join('\n');
}

/** Whether the composer's discussion was opened by Discuss with AI here, rather than put back after a reload. */
const composerRaised = ref(false);

async function discussComposer() {
  const cmp = composer.value;

  if (!cmp) {
    return;
  }
  if (!composerDiscussion.value?.session && !await requireSetup(['agent'], 'Discussing these lines starts a conversation with your coding agent.')) {
    return;
  }
  composerRaised.value = true;
  const seed = composerDraft.value.trim();
  let session = '';

  /*
   * These lines' conversation again, if they had one and nothing new is being said: closing the
   * discussion leaves its conversation running, and Discuss with AI on the same lines started a second
   * one beside it. Found by the title CommentDiscussion gives a discussion of lines (discussionTitle),
   * before the discussion is drawn, since drawing it without one starts one. Something typed is a new
   * question, and starts a conversation of its own with it.
   */
  if (!seed) {
    await readConversations();
    const title = discussionTitle({
      path: cmp.path, line: cmp.line, startLine: cmp.startLine, side: cmp.side,
    });

    session = [...conversations.value].reverse().find((c: Json) => c.title === title)?.id || '';
  }
  if (composer.value !== cmp) {
    return;
  }
  composerDiscussion.value = {
    path:      cmp.path,
    line:      cmp.line,
    startLine: cmp.startLine,
    side:      cmp.side,
    code:      selectedCode(cmp),
    seed,
    ...(session ? { session } : {}),
  };
  persistUiState();
}

function rememberComposerDiscussion(session: string) {
  if (composerDiscussion.value) {
    composerDiscussion.value = { ...composerDiscussion.value, session };
    persistUiState();
  }
}

async function saveComposer() {
  const cmp = composer.value;
  const body = composerDraft.value.trim();

  if (!cmp || !body || composerSaving.value) {
    return;
  }
  composerSaving.value = true;
  try {
    const created = await addComment(number.value, body, {
      path: cmp.path, line: cmp.line, startLine: cmp.startLine ?? undefined, side: cmp.side,
    }, 'you', repo.value);

    localComments.value = [...localComments.value, created];
    cancelComposer();
  } catch (e: Json) {
    toast(`Failed to add comment: ${ e?.message || e }`, 'error');
  } finally {
    composerSaving.value = false;
  }
}

// ── What the header says ──
const state = computed(() => prState(detail.value?.meta || {}));
const checklistDone = computed(() => checklist(String(detail.value?.meta?.body || '')));
/** The reviews, with their words once GitHub has answered, and the store's verdicts until then. */
const reviewList = computed<Json[]>(() => ghReviews.value || (detail.value?.reviews || []).map((r: Json, i: number) => ({ ...r, id: `s${ i }`, body: '' })));

// Read once per head and set of commits since the review (sinceFiles above). Here rather than beside sinceReview: an
// immediate watch reads sinceReview at once, and sinceReview reads reviewList, which is not defined until this line.
watch(() => [number.value, sinceReview.value?.at || '', (sinceReview.value?.shas || []).join(','), detail.value?.meta?.headSha || ''].join('|'), (key) => {
  const shas: string[] = sinceReview.value?.shas || [];

  if (key === sinceFilesKey || !number.value) {
    return;
  }
  sinceFilesKey = key;
  if (!sinceReview.value) {
    sinceFiles.value = null;
    sinceFilesRead.value = 'idle';

    return;
  }
  if (!shas.length) {
    sinceFiles.value = new Set();
    sinceFilesRead.value = 'ok';

    return;
  }
  sinceFiles.value = null;
  sinceFilesRead.value = 'loading';
  commitsDiff(number.value, shas, repo.value).then((r) => {
    if (sinceFilesKey === key) {
      sinceFiles.value = new Set((r?.files || []).map((f: Json) => normPath(f.path)));
      sinceFilesRead.value = 'ok';
    }
  }).catch(() => {
    if (sinceFilesKey === key) {
      sinceFilesRead.value = 'error';
    }
  });
}, { immediate: true });

const reviewerRows = computed(() => reviewerStates(detail.value?.meta || {}, reviewList.value));
/** The reviewer whose reviews are open in full (ApprovalDetails), from their chip in the header. */
const reviewOf = ref<Json | null>(null);
/** Whose reviews were open before a reload, until the reviewers are known to open them for. */
let keptReviewOf = '';

watch(reviewOf, () => persistUiState());
watch(reviewerRows, (rows) => {
  if (keptReviewOf) {
    reviewOf.value = rows.find((r) => r.login === keptReviewOf) || null;
    keptReviewOf = rows.length ? '' : keptReviewOf;
  }
});

// ── The conversation ──
/** The description, as the rail's description item: its task boxes numbered, so a tick can be written back. */
const description = computed(() => {
  const body = String(detail.value?.meta?.body || '');

  return {
    kind: 'text', text: body, taskBody: body, pr: number.value, repo: repo.value, html: numberTaskBoxes(renderBody(body || '_(no description)_', kinds.value, undefined, repo.value), body),
  };
});

/**
 * The replies drafted for the person that no thread holds: one answering a review's own summary goes
 * under that review, and one answering nothing here any more is listed under Your review to be
 * discarded (pr-view.mjs, draftsBeyondThreads). The same objects everywhere they are drawn, so a mark
 * made on one card shows on the other.
 */
const beyond = computed(() => {
  const placed = draftsBeyondThreads(detail.value?.replyDrafts || [], threadCards.value, ghReviews.value || []);
  const drawn = (d: Json) => ({ ...d, html: bodyHtml(d.body) });

  return {
    byReview: new Map([...placed.byReview].map(([id, list]) => [id, list.map(drawn)])),
    unplaced: placed.unplaced.map(drawn),
  };
});
const timelineItems = computed(() => timeline({
  threads: threadCards.value, reviews: reviewList.value, commits: detail.value?.commits || [], author: detail.value?.meta?.author || '', comments: reviewComments.value, events: events.value, reviewDrafts: beyond.value.byReview,
}));
/** The issues the description says it closes ("Fixes #13537"), as GitHub links them. */
const linkedIssues = computed(() => closingRefs(String(detail.value?.meta?.body || ''), repo.value));
/** Who filed each of them, by refKey, null while it is read: each issue is asked about once, again only after a failure. */
const filed = ref<Record<string, { login: string; url: string } | null>>({});
const filers = computed(() => issueFilers(linkedIssues.value, filed.value));

watch(linkedIssues, (refs) => {
  for (const issue of refs as Json[]) {
    const key = refKey(issue);

    if (!(key in filed.value)) {
      filed.value[key] = null;
      issueFiler(issue.number, issue.repo).then((by) => {
        filed.value[key] = by;
      }).catch(() => {
        delete filed.value[key];
      });
    }
  }
}, { immediate: true });

// ── The header's state badge ──
const STATE_TONE: Record<string, string> = {
  open: 'done', merged: 'accent', closed: 'error', neutral: 'muted',
};
const stateTone = computed(() => STATE_TONE[state.value.tone] || 'muted');

function bodyHtml(body: string): string {
  return renderBody(body, kinds.value, undefined, repo.value);
}

/** Whether the person is the pull request's author: their own pull request, which they never approve or review. */
const ownPr = computed(() => {
  const me = viewerLogin().toLowerCase();

  return !!me && String(detail.value?.meta?.author || '').toLowerCase() === me;
});

// ── Reviewers: once, in the status block, drawn by Reviewers.vue's strip (§4.3) ──
/** Who was just asked here, drawn until GitHub's push says it. */
const askedNow = ref<string[] | null>(null);
const reviewerError = ref('');
const readying = ref(false);
const reviewersRef = ref<Json>(null);

/** The reviewers strip, drawn on the Overview tab only while it is open (so its ref is a function's). */
function setReviewersRef(el: Json) {
  reviewersRef.value = el;
}

/** The other pull requests GitHub's store holds, for the picker's "asked on your other pull requests". */
const suggestions = computed(() => reviewerSuggestions(detail.value, Object.values(githubStore.items || {}).map((e: Json) => e?.detail).filter(Boolean)));

/**
 * What the strip is given: every non-author review's latest state (a dismissed one included, which is how #19667
 * said "No reviewers assigned yet" beside a strip naming a reviewer), who is asked now, and who approved. On
 * someone else's pull request the person is left out when the sentence already names their own review.
 */
const reviewerProps = computed(() => {
  const m = detail.value?.meta || {};
  const me = viewerLogin().toLowerCase();
  const named = !ownPr.value && /^(Your review|You |\d+ commits? since your review)/.test(statusLine.value.lead);
  const keep = (login: string) => !named || String(login).toLowerCase() !== me;

  return {
    asked:    ((askedNow.value || m.reviewers || []) as string[]).map(String).filter(keep),
    approved: ((m.approvedBy || []) as string[]).map(String).filter(keep),
    reviewed: reviewerRows.value.filter((r: Json) => r.state !== 'REQUESTED' && keep(r.login)).map((r: Json) => ({ who: r.login, state: r.state })),
    author:   String(m.author || ''),
  };
});

function reviewersChanged(picked: string[]) {
  // The strip was not given the person's own name when the sentence above says it, so it is not theirs to take off.
  const asked = [...picked, ...(askedNow.value || detail.value?.meta?.reviewers || []).filter((login: string) => !reviewerProps.value.asked.includes(login))];

  reviewerError.value = '';
  askedNow.value = asked;
  amendPrReviewers(number.value, asked, repo.value);
}

/** A reviewer's name pressed in the strip: their reviews, whole (ApprovalDetails). */
function openReviewsOf(login: string) {
  reviewOf.value = reviewerRows.value.find((r: Json) => r.login === login) || { login };
}

/** "Mark ready for review", asked first; the rail does what marking ready means, and says its error back. */
async function readyForReview() {
  if (readying.value) {
    return;
  }
  if (!await ask({
    title: `Mark #${ number.value } ready for review?`, message: 'GitHub asks its reviewers to look.', confirmLabel: 'Mark ready for review',
  })) {
    return;
  }
  readying.value = true;
  reviewerError.value = '';
  emit('ready', (problem: string) => {
    readying.value = false;
    reviewerError.value = problem || '';
    if (problem) {
      toast(problem, 'error');
    }
  });
}

// ── The Conversation tab as one walk (2026-12-05): every thread whole, the person's staged items in them, a box each ──
/** Comments of yours in a review on GitHub you have not submitted: only you can see them there. */
const pendingOnGithub = computed(() => (detail.value?.reviewComments || []).filter((c: Json) => c.pending).length);
const walkRef = ref<Json>(null);
/** The walk's current box and whether its grid is in view (FindingsSection's `walk`): the sticky bar's condensed strip. */
const walkAt = ref(-1);
const walkGrid = ref(true);

function onWalk(at: Json) {
  walkAt.value = Number.isInteger(at?.at) ? at.at : -1;
  walkGrid.value = at?.grid !== false;
}

/** The rail's cards of replies drafted to a review's summary, by their id (`review-<id>`). */
const railReviewCards = computed(() => new Map(allCards.value.filter((c: Json) => c.reviewReply).map((c: Json) => [String(c.id), c])));

/** Each review with words of its own, or replies drafted to its summary, as a thread of the walk (walk.mjs reviewCardOf). */
const reviewCards = computed(() => {
  const out = new Map<number, Json>();

  for (const item of timelineItems.value as Json[]) {
    if (item.kind === 'review') {
      const card = reviewCardOf(item, { html: item.review?.body ? bodyHtml(item.review.body) : '', rail: railReviewCards.value.get(`review-${ item.review?.id }`) || null });

      if (card) {
        out.set(Number(item.review.id), card);
      }
    }
  }

  return out;
});

/**
 * The walk (FindingsSection `walk`): the threads that need the person in the order they were said (walk.mjs
 * walkThreads), with the replies drafted for them inside; then the drafts whose comment is gone (`gone`, which can
 * only be discarded and keep Send back until they are); then the findings, staged as the review they go out in, at
 * the end of the conversation where it will land. The threads that need nothing are folded after them, and the
 * findings "Ship it without comments" set aside are last. Reactive, so that Mark good, which changes an item in
 * place, moves the boxes, the counts and the face at once. An item whose discussion asks the person something, or has
 * an unread answer, carries it to its box (§5.6). Which drafts are gone is known once GitHub's reviews are read;
 * until then a summary's drafts stay in their own card.
 */
const walkItem = computed<Json>(() => {
  if (!detail.value) {
    return null;
  }
  const findings: Json = localComments.value.some((c) => !c.submitted_at) ? findingsItem({ ...detail.value, localComments: localComments.value }, { pr: number.value, repo: repo.value, kinds: kinds.value }) : { items: [], skipped: [] };
  const gone = ghReviews.value ? beyond.value.unplaced : [];
  const goneIds = new Set(gone.map((d: Json) => Number(d.id)));
  const extra = allCards.value.filter((c: Json) => c.reviewReply && (c.drafts || []).length && !c.drafts.every((d: Json) => goneIds.has(Number(d.id))));
  const { attention, quiet, all } = walkThreads({
    items: timelineItems.value, states: states.value, viewer: viewerLogin(), own: ownPr.value, since: sinceReview.value?.at || '', marks: marks.value, reviewCards: reviewCards.value, extra, sinceFiles: sinceFiles.value,
  });
  const goneCards = gone.map((d: Json) => ({
    id: `gone-${ d.id }`, gone: true, reviewReply: true, who: d.who, where: 'review', path: '', line: 0, body: '', at: d.at, answered: false, lastBy: d.who, lastByAuthor: false, thread: [], fresh: false,
    drafts: [{ ...d, status: 'pending' }], replied: false, mine: true, pending: false, sent: false, rows: [], noPatch: false, url: '', walk: { key: `t:gone-${ d.id }`, reason: 'staged', why: '' },
  }));

  for (const c of attention) {
    markItem(c, c.walk.key);
  }
  for (const c of findings.items) {
    markItem(c, `l:${ c.id }`);
  }

  // `attention`, `all`, `gone` and `findings` are the parts the walk's other views are drawn from (walk.mjs walkMode).
  return reactive({
    kind: 'walk', paged: false, items: [...attention, ...goneCards, ...findings.items], quiet, skipped: findings.skipped || [], attention, all, gone: goneCards, findings: findings.items,
  });
});

/** One box per thing that needs the person (walk.mjs walkBoxes), as the walk draws them, and what they add up to. */
const walkBoxList = computed<Json[]>(() => (walkItem.value ? walkBoxes(walkItem.value.items, (walkItem.value.skipped || []).filter((c: Json) => c.status === 'skipped')) : []));
const walkSaid = computed(() => walkCounts(walkBoxList.value, walkItem.value?.items || []));
/** Whether the Conversation tab has nothing to draw. */
const nothingSaid = computed(() => !!walkItem.value && !['items', 'quiet', 'skipped'].some((list) => walkItem.value[list].length));
/** Something of the person's not sent: a finding or a drafted reply, or comments in a review on GitHub. */
const walkUnsent = computed(() => walkSaid.value.staged > 0 || pendingOnGithub.value > 0);

/** Whether Yours is offered (walk.mjs walkSwitch): with the person's login, and not on their own pull request. */
const yoursOffered = computed(() => !!viewerLogin() && !ownPr.value);
/** Whether what Yours counts from has been read: the threads' states, and the files the commits since the review changed. */
const yoursReady = computed(() => !sinceReview.value || (threadsRead.value !== 'loading' && sinceFilesRead.value !== 'loading'));
/** What Yours could not read, each said in one muted line over its list. */
const yoursNotes = computed(() => [
  sinceFilesRead.value === 'error' ? { id: 'files', text: 'Couldn\'t read the commits since your review, so changed code isn\'t marked.' } : null,
  threadsRead.value === 'error' ? { id: 'states', text: 'Couldn\'t read which threads are resolved or outdated, so only replies are marked.' } : null,
].filter(Boolean));
/**
 * The header's clause about the person's threads (pr-view.mjs prStatusLine `yours`), in Yours's numbers: how many
 * threads they have said something in, what is new in them since their review, who mentioned them, and whether something
 * it counts from could not be read. Null where Yours says nothing yet: not offered, before their first review, or while
 * it is read.
 */
const yoursHead = computed(() => {
  if (!yoursOffered.value || !sinceReview.value || !yoursReady.value || !walkItem.value) {
    return null;
  }

  return { ...yoursHeadline(walkItem.value.all || []), unread: yoursNotes.value.length > 0 };
});
/** The boxes of the view on show, for the sticky bar's condensed strip: FindingsSection draws the same. */
const viewBoxes = computed<Json[]>(() => {
  if (walkView.value !== 'yours' || !yoursOffered.value || !walkItem.value) {
    return walkBoxList.value;
  }
  if (!sinceReview.value || !yoursReady.value) {
    return [];
  }
  const it = walkItem.value;

  return yoursBoxes(walkMode('yours', {
    attention: it.attention, quiet: it.quiet, all: it.all, gone: it.gone, findings: it.findings, since: true,
  }).items);
});

/** An item's marker carries its discussion's question (`asking`) or unread answer (`fresh`). */
function markItem(c: Json, key: string) {
  if (marks.value[key] === 'asks') {
    c.asking = true;
  } else if (marks.value[key] === 'new') {
    c.fresh = true;
  }
}

const findingsCount = computed(() => itemTally(walkItem.value));
const repliesCount = computed(() => (walkItem.value ? repliesTally(walkItem.value.items) : null));
const githubPendingSaid = computed(() => `${ pendingOnGithub.value } comment${ pendingOnGithub.value === 1 ? '' : 's' } in your review on GitHub, not submitted`);

/** The discussions open in the tracker, by the keys FindingsSection and ThreadCard keep them under. */
const sectionDiscussing = computed(() => ({ ...threadDiscussing, ...Object.fromEntries([...openDiscussions].map((id) => [id, true])) }));

/**
 * The conversation every item's discussion already is, closed ones too, by its key: found by title, a finding's only from
 * a conversation born after it (discussion-button.mjs). What the Discuss buttons show ("Discussion", "Working", ...),
 * and what a press opens again rather than starting a second.
 */
const knownSessions = computed<Record<string, string>>(() => {
  const rows = Object.fromEntries(((heardDoc.value?.conversations || []) as Json[]).map((r) => [String(r?.id), r]));

  return discussionSessionsKnown(discussionsFound(conversations.value, { threads: threadCards.value, local: localComments.value }), rows, localComments.value);
});
const sectionSessions = computed(() => ({ ...knownSessions.value, ...threadSessions, ...Object.fromEntries(discussionSessions) }));
const threadSessionsShown = computed(() => ({ ...knownSessions.value, ...threadSessions }));

/** A finding's Discuss in the tracker: its discussion opened or closed, as the person's on every device. */
function onFindingDiscuss(id: number) {
  const c = localComments.value.find((x) => x.id === Number(id));

  if (c) {
    // The conversation it had, found by its title, rather than a second one.
    const known = knownSessions.value[String(c.id)];

    if (!openDiscussions.has(c.id) && !discussionSessions.get(c.id) && known) {
      rememberDiscussion(c.id, known);
    }
    raised[String(c.id)] = true;
    discuss(c);
  }
}

/** The conversation a discussion in the tracker turned out to be: a finding's (by its id) or a thread's or draft's. */
function onSectionSession(key: string | number, session: string) {
  if (/^\d+$/.test(String(key))) {
    rememberDiscussion(Number(key), session);
    readConversations();
  } else {
    rememberThreadSession(String(key), session);
  }
}

/** The findings went out as a review, or the pull request was approved without them ('review-submitted'): said here, and to Next up. */
function findingsPosted(notice: string, task: 'findings-posted' | 'review-submitted' = 'findings-posted') {
  toast(notice);
  finished(task);
}

// ── Questions and unread answers in discussions (§5.6, conversation-unread.mjs) ──
/** The conversations document (each conversation's state) and the person's read marks, as they change. */
const heardDoc = ref<Json>(null);
const readMarks = ref<{ discussions: Json; since: number }>({ discussions: {}, since: 0 });
const stopHeard = onConversations((doc: Json) => {
  heardDoc.value = doc;
});
const stopMarks = onReadMarks((m: Json) => {
  readMarks.value = { discussions: m?.discussions || {}, since: Number(m?.since) || 0 };
});

/** Each discussion on this pull request that asks the person something or has an answer they have not read: `mark` is `asks` or `new`. */
const unreadDiscussions = computed<Json[]>(() => {
  const rows = new Map(((heardDoc.value?.conversations || []) as Json[]).map((r) => [String(r?.id), r]));

  return (discussionsFound(conversations.value, { threads: allCards.value, local: openComments.value }) as Json[]).map((d) => {
    const kind = conversationUnread(rows.get(String(d.conversation)), readMarks.value.discussions, readMarks.value.since);

    return kind ? { ...d, mark: kind === 'question' ? 'asks' : 'new' } : null;
  }).filter(Boolean);
});

/** `asks` or `new`, by the key of the item or entry each discussion is under (`l:<finding>`, `t:<thread>`). */
const marks = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};

  for (const d of unreadDiscussions.value) {
    if (out[d.anchor] !== 'asks') {
      out[d.anchor] = d.mark;
    }
  }

  return out;
});

/** The discussions a link named (`discussion:<key>`): drawn whole when they arrive, as one pressed open here is. */
const linkedDiscussions = reactive<Record<string, boolean>>({});

/**
 * The tracker's open discussions drawn as their one row until the person opens them (§5.4): every one put back with
 * the view, unless it asks the person something or holds an unread answer, or a press or a link opened it.
 */
const trackerCollapsed = computed(() => collapsedDiscussions(sectionDiscussing.value, {
  marks:  Object.fromEntries(unreadDiscussions.value.map((d) => [d.key, d.mark])),
  opened: { ...raised, ...linkedDiscussions },
}));

// ── The feed: what Overview's activity is drawn from (pr-view.mjs feedEntries) ──
const feed = computed<Json[]>(() => (detail.value ? feedEntries({
  items: timelineItems.value, states: states.value, viewer: viewerLogin(), own: ownPr.value, since: ownPr.value ? null : sinceReview.value, marks: marks.value,
}) : []));
const kindLook = Object.fromEntries(FEED_KINDS.map((k: Json) => [k.id, k]));

/** An entry as a row draws it: its kind's icon and hue, and what its one line says. */
function feedRowOf(e: Json): Json {
  const line = feedRow(e);

  return { ...e, look: kindLook[entryKind(e)], line: { ...line, said: [line.title, line.place, ...line.badges.map((b: Json) => b.label), line.age].filter(Boolean).join(', ') } };
}
/** Overview's activity, oldest first: who was asked, labels, assignments, title and base changes, force-pushes. */
const activity = computed<Json[]>(() => feed.value.filter((e) => entryTab(e) === 'overview').map(feedRowOf));

/** Whether a row is open: as the person left it, else closed. */
function rowOpen(e: Json): boolean {
  return !!openRows[e.key];
}

/** The Overview tab, where the reviewers, the facts and the description are (the sentence is over the tabs). */
function openSummary() {
  tab.value = 'overview';
}
/** The folded rows opened in place, by entry key. */
const openRows = reactive<Record<string, boolean>>({});
/** The entry last gone to, for J and K. */
const currentKey = ref('');
/** The keyboard's ⓘ popover. */
const keysOpen = ref(false);
const keysButton = ref<Json>(null);
/** The person's latest review of it, if they have one: what "since your review" and "You asked for changes" are about. */
const myReview = computed(() => {
  const me = viewerLogin().toLowerCase();
  const mine = reviewList.value
    .filter((r: Json) => !!me && String(r.author || '').toLowerCase() === me && String(r.state || '').toUpperCase() !== 'PENDING' && r.submittedAt)
    .sort((a: Json, b: Json) => (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0))
    .pop();

  return mine ? { state: String(mine.state).toUpperCase(), at: mine.submittedAt } : null;
});
/** A first review with nothing filed and no run: the one time the view opens on the description (§7.3). */
const firstReview = computed(() => !ownPr.value && !localComments.value.length && !run.value && !myReview.value);

function setRow(key: string, open: boolean) {
  openRows[key] = open;
}

// ── The status block: one sentence naming the blocker (§4.1), the reviewers, Details (§4.5) ──
/** When each reviewer was last asked, from GitHub's events. */
const requestedAt = computed(() => {
  const out: Record<string, string> = {};

  for (const e of events.value) {
    const who = e?.requested_reviewer?.login;

    if (e?.event === 'review_requested' && who && String(e.created_at || '') > String(out[who] || '')) {
      out[who] = e.created_at;
    }
  }

  return out;
});
const threadCounts = computed(() => {
  const open = feed.value.filter((e) => e.thread && e.kind === 'thread' && e.counted && !e.resolved);

  return { open: open.length, waitOnYou: open.filter((e) => e.needsYou).length };
});
/** When the newest commit since the person's review was made; 0 with none. */
const newestSince = computed(() => {
  const shas = new Set(sinceReview.value?.shas || []);

  return Math.max(0, ...(detail.value?.commits || []).filter((c: Json) => shas.has(c.sha)).map((c: Json) => Date.parse(c.date || '') || 0));
});
/** Whether an unsent finding was filed after the newest commit since the person's review: a pass over them has run. */
const findingAfterNewCommits = computed(() => !!newestSince.value && openComments.value.some((c) => (Date.parse(c.created_at || '') || 0) > newestSince.value));
/** Everything the sentence, the face and the caret are worked out from (pr-view.mjs). */
const viewState = computed(() => ({
  repo:                   repo.value,
  own:                    ownPr.value,
  hosted:                 hosted.value,
  merges:                 () => allowedMerges(repo.value),
  ...(detail.value ? feedbackFacts(detail.value) : {}),
  viewer:                 viewerLogin(),
  meta:                   detail.value?.meta || {},
  reviewers:              reviewerRows.value,
  requestedAt:            requestedAt.value,
  mergedBy:               ([...events.value].reverse().find((e: Json) => e?.event === 'merged') as Json)?.actor?.login || '',
  since:                  ownPr.value ? null : sinceReview.value,
  myReview:               myReview.value,
  threads:                threadCounts.value,
  yours:                  yoursHead.value,
  checklist:              checklistDone.value,
  runFailed:              run.value?.state === 'failed',
  replies:                repliesCount.value,
  findings:               findingsCount.value,
  needsYou:               walkBoxList.value.filter((b: Json) => b.kind === 'thread').length,
  eligible:               rerequestEligible(reviewerRows.value, detail.value?.meta?.author || ''),
  everReviewed:           reviewerRows.value.some((r: Json) => r.state !== 'REQUESTED'),
  runActive:              runActive.value,
  runIdle:                runIdle.value,
  runShown:               sheetNarrow.value ? reviewSheet.value : showReviewPanel.value,
  runExists:              runActive.value || runIdle.value || reviewLive.value,
  runOnNewCommits:        runActive.value && (Date.parse(run.value?.updatedAt || '') || 0) > newestSince.value,
  findingAfterNewCommits: findingAfterNewCommits.value,
  githubPending:          pendingOnGithub.value,
  filed:                  localComments.value.length > 0,
  // What waits on a reviewer, by the one reading every place has, with this view's own newer findings and run.
  review:                 detail.value && !ownPr.value ? reviewFacts({ ...detail.value, localComments: localComments.value }, { viewer: viewerLogin(), agent: hosted.value ? knownStatus(props.workspace.name)?.agent || '' : '', run: run.value }) : null,
  bump:                   bumpOf(detail.value?.meta?.author || '', repo.value, number.value),
  verdict:                props.verdict || '',
  prLevelFinding:         openComments.value.some((c) => !c.path),
  now:                    Date.now(),
}));
const statusLine = computed(() => prStatusLine(viewState.value));
const face = computed(() => prFace(viewState.value));
const menuRows = computed(() => prMenu(viewState.value));
/** The phone's caret: the same rows as an action sheet. */
/** The placeholders' values for this pull request (action-registry.mjs), by name. */
const prVars = computed(() => {
  const n = number.value;

  return {
    repo: repo.value, pr: `#${ n }`, prNumber: String(n), prUrl: detail.value?.meta?.url || `https://github.com/${ repo.value }/pull/${ n }`, subject: `${ repo.value } PR #${ n }`, title: detail.value?.meta?.title || '', context: `$CLAUDE_HARNESS_API/my-work/pr/${ n }`, contextClause: ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ n }.`, failures: `(read them from $CLAUDE_HARNESS_API/my-work/pr/${ n }/ci)`, workspace: props.workspace?.name || '', bump: viewState.value.bump ? `$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ n }/review-context` : '',
  };
});
/** The rows of the caret that are the agent's, a group of their own (pr-view.mjs prMenu). */
const AGENT_ROWS = ['address-feedback', 'fix-ci', 'start-review', 'review-new-commits', 'see-new-commits', 'bot-review', 'bot-forget', 'show-agent', 'hide-agent', 'stop-agent'];
/**
 * The header's action button (action-registry.mjs): the face and caret pr-view.mjs picks as the view's own presses,
 * and every other action a pull request view can run now, in the person's order.
 */
const prButton = computed(() => {
  // Resolving conflicts is a prompt sent into the workspace's conversation (pressAction), no press of this view's own.
  const offered = [face.value, ...menuRows.value.filter((r: Json) => !r.divider)].filter((r: Json) => r.id !== 'resolve-conflicts').map((r: Json) => ({
    id: prActionId(r.id), host: r.id, label: r.label, description: r.description, disabled: r.disabled, group: r.id === 'open-github' ? 'place' : (AGENT_ROWS.includes(r.id) ? 'agent' : ''),
  })).filter((r: Json) => r.id);

  return actionButton('pr-view', {
    vars: prVars.value, facts: viewFacts(viewState.value), offered, face: prActionId(face.value.id), doc: actionsDoc(), groups: true,
  });
});
/**
 * The checks' button: fix them with the agent, or run the failed jobs again, and what else fits the checks. A docs
 * repository's pull request has no agent fix (action-applies.mjs fix-ci): its failed checks are run again.
 */
const checksButton = computed(() => {
  const facts = viewFacts(viewState.value);
  const fix = !facts.docsPr;

  return actionButton('pr-checks', {
    vars:    prVars.value,
    facts,
    offered: [...(fix ? [{ id: 'fix-ci', host: 'fix-ci', label: triaging.value ? 'Opening…' : 'Fix checks with the agent' }] : []), { id: 'rerun-ci', host: 'rerun-failed' }],
    face:    fix ? 'fix-ci' : 'rerun-ci',
    doc:     actionsDoc(),
  });
});

/**
 * A press of one of the view's action buttons: the view's own press as it always ran, or a prompt or a script of the
 * person's, sent into the workspace's conversation by the host, or started in a workspace for this pull request.
 */
async function pressAction(button: Json, id: string, run: (host: string) => void, vars: Json = prVars.value) {
  const item = (button?.items || []).find((one: Json) => one.id === id);

  if (!item) {
    return;
  }
  if (item.own) {
    run(item.host);

    return;
  }
  const sent = actionPrompt(id, vars, actionsDoc());

  if (!sent) {
    return;
  }
  if (hosted.value) {
    emit('prompt', sent);
  } else {
    const done = await runPromptAction(ownPr.value ? 'mine' : 'review', { repo: repo.value, number: number.value, title: detail.value?.meta?.title || '' }, { router: null, vars }, sent);

    if (!done.ok && !done.cancelled) {
      toast(done.error || `${ sent.title } did not start.`, 'error');
    }
  }
}

function checksRun(host: string) {
  if (host === 'rerun-failed') {
    rerunFailed();
  } else {
    triageCi();
  }
}
/** What the face says while its press works. */
const faceBusy = computed(() => {
  if (merging.value) {
    return 'Merging…';
  }
  // Which upload of how many the walk's post is on (review-submit.mjs), so a post with screenshots never looks stuck.
  if (walkRef.value?.posting && walkRef.value.postingLabel) {
    return walkRef.value.postingLabel;
  }
  if (walkRef.value?.posting || postingBoth.value) {
    return 'Posting…';
  }
  if (walkRef.value?.shipping || approving.value) {
    return 'Approving…';
  }
  if (walkRef.value?.sending) {
    return 'Sending…';
  }
  if (startingReview.value) {
    return 'Starting…';
  }
  if (triaging.value) {
    return 'Opening…';
  }

  return readying.value ? 'Marking…' : '';
});
/** Details (§4.5): the facts nothing is decided by, behind one disclosure. */
const detailsOpen = ref(false);
const detailFacts = computed(() => {
  const m = detail.value?.meta;

  if (!m) {
    return [];
  }
  const rows: Json[] = [];

  if (!sheetNarrow.value && !ownPr.value && m.author) {
    rows.push({
      k: 'By', v: `@${ m.author }`, slot: 'author',
    });
  }
  rows.push({
    k: 'Branches', v: `${ m.headRef } → ${ m.baseRef }`, slot: 'branches', bare: true,
  });
  if (linkedIssues.value.length) {
    rows.push({ k: 'Closes', v: linkedIssues.value.map((ref: Json) => `#${ ref.number }`).join(', '), slot: 'closes' });
  }
  if (filers.value.length) {
    rows.push({ k: 'Filed by', v: filers.value.map((by) => `@${ by.login }`).join(', '), slot: 'filed' });
  }
  if (ghMeta.value?.milestone) {
    rows.push({ k: 'Milestone', v: ghMeta.value.milestone.title, slot: 'milestone' });
  }
  if ((m.labels || []).length) {
    rows.push({ k: 'Labels', v: m.labels.join(', ') });
  }
  if ((m.assignees || []).some((a: string) => a !== m.author)) {
    rows.push({ k: 'Assigned', v: m.assignees.join(', ') });
  }
  if (checklistDone.value.total && checklistDone.value.ticked === checklistDone.value.total) {
    rows.push({ k: 'Checklist', v: `${ checklistDone.value.ticked }/${ checklistDone.value.total }` });
  }

  return rows;
});

/** Open a page on GitHub in a tab of its own. */
function openOutside(href: string) {
  if (href) {
    window.open(href, '_blank', 'noopener');
  }
}

/** The walk, once the Conversation tab has drawn it: `then` with it, or nothing once the view is gone. */
function withWalk(then: (walk: Json) => void, tries = 0) {
  tab.value = 'conversation';
  nextTick(() => setTimeout(() => {
    if (walkRef.value) {
      then(walkRef.value);
    } else if (tries < 15 && !unmounted) {
      withWalk(then, tries + 1);
    }
  }, tries ? 300 : 30));
}

/** "Review N": the Conversation tab, landed on the box in view if it is still to go, else the next one, its Mark good focused. */
function goThrough() {
  withWalk((walk) => walk.toGo());
}

/** A press on the face or a caret row, by its id (pr-view.mjs prFace and prMenu). */
function runAction(id: string) {
  const row: Json = id === face.value.id ? face.value : menuRows.value.find((r: Json) => r.id === id);

  if (row?.href) {
    openOutside(row.href);

    return;
  }
  if (id.startsWith('post:')) {
    withWalk((walk) => walk.decide(id.slice('post:'.length)));

    return;
  }
  switch (id) {
  case 'go-replies':
  case 'go-findings':
    goThrough();
    break;
  case 'send-replies':
    withWalk((walk) => walk.send('send'));
    break;
  case 'send-rerequest':
    withWalk((walk) => walk.send('sendRerequest'));
    break;
  case 'rerequest-only':
    withWalk((walk) => walk.send('rerequest'));
    break;
  case 'post-all-comments':
    postAllAsComments();
    break;
  case 'post-findings':
    withWalk((walk) => walk.decide(props.verdict || 'requestChanges'));
    break;
  case 'mark-all':
    withWalk((walk) => walk.markAll());
    break;
  case 'add-summary':
    summaryOpen.value = true;
    break;
  case 'ship-without':
    shipWithout();
    break;
  case 'rerequest':
    // The reviewers are in the summary: open it, then press once they are drawn.
    openSummary();
    nextTick(() => setTimeout(() => reviewersRef.value?.rerequest?.(), 60));
    break;
  case 'request-reviewers':
    openSummary();
    nextTick(() => setTimeout(() => reviewersRef.value?.show?.(), 60));
    break;
  case 'ready':
    readyForReview();
    break;
  case 'see-checks':
    tab.value = 'checks';
    openFirstFailingCheck();
    break;
  case 'read-feedback':
  case 'read-replies':
    jumpToKey('first:needs-you');
    break;
  case 'rerun-failed':
    rerunFailed();
    break;
  case 'merge':
  case 'merge-commit':
    doMerge(id);
    break;
  case 'bot-merge':
  case 'bot-merge-commit':
  case 'bot-review':
  case 'bot-forget':
    runBump(id);
    break;
  case 'look-again':
    jumpToKey('filter:since-review');
    break;
  case 'show-agent':
  case 'hide-agent':
  case 'start-review':
    startReview();
    break;
  case 'stop-agent':
    cancelRun();
    break;
  case 'review-new-commits':
    if (hosted.value) {
      emit('action', 'review-new-commits');
    } else {
      jumpToKey('commits:since-review');
    }
    break;
  case 'see-new-commits':
    jumpToKey('commits:since-review');
    break;
  case 'address-feedback':
    emit('action', 'address-feedback');
    break;
  case 'fix-ci':
    triageCi();
    break;
  }
}

/** A clause of the sentence pressed: the place it names. */
function goClause(to: string) {
  if (to === 'checks') {
    jumpToKey('tab:checks');
  } else if (to === 'needs-you') {
    jumpToKey('first:needs-you');
  } else if (to === 'yours') {
    // The person's threads: the Conversation tab, in Yours.
    tab.value = 'conversation';
    setWalkView('yours');
  } else if (to === 'description') {
    jumpToKey('description');
  } else if (to === 'agent') {
    startReview();
  }
}

/** The view's first read of the conversations, which starts the person's agent when it rests; one asked for meanwhile is that one. */
let firstList: Promise<void> | null = null;

function readConversations(first = false): Promise<void> {
  if (first && hosted.value) {
    firstList = readList(true).finally(() => {
      firstList = null;
    });
  }

  return firstList || readList();
}

async function readList(wake = false): Promise<void> {
  if (!hosted.value) {
    return;
  }
  const mine = props.viewer && !agentOriginal() ? Promise.resolve(null) : listConversations(props.workspace.name, { wake }).catch(() => null);
  const [read, heard] = await Promise.all([mine, heardConversations().catch(() => null)]);

  if (heard) {
    heardDoc.value = heard;
  }
  if (read) {
    conversations.value = read;
    forgetGoneDiscussions(new Set(read.map((c: Json) => String(c.id))), heard);
  }
}

/** Next up hears that a task on this pull request is finished (task-done.ts): only once its write succeeded. */
function finished(task: Parameters<typeof taskDone>[0]['task'], conversation = '') {
  taskDone({
    task, workspace: props.workspace?.name || '', repo: repo.value, number: number.value, conversation,
  });
}

// ── Landing (§10): where a link, or none, puts the person, highlighted, focused and said ──
/** When the first read of the pull request came: a link's target waits for its data up to LINK_WAIT_MS from then. */
let firstReadAt = 0;

function stillWaiting(): boolean {
  return !unmounted && (!firstReadAt || Date.now() - firstReadAt < LINK_WAIT_MS);
}

/** Run `then` once the pull request has been read, or not at all once the view is gone. */
function whenRead(then: () => void) {
  if (unmounted) {
    return;
  }
  if (detail.value) {
    then();
  } else {
    setTimeout(() => whenRead(then), 300);
  }
}

/** The face (the header's split button's main half), in the dialog round this view. */
function faceEl(): HTMLElement | null {
  const dialog = elOf(rootEl.value)?.closest?.('[role="dialog"]') || document;

  return dialog.querySelector('[data-testid="pr-face"]') as HTMLElement | null;
}

/**
 * The walk's key for a link's: a review with no words of its own is no thread of the walk, so its link (`r:<id>`)
 * lands on the first thread it started.
 */
function walkKeyOf(key: string): string {
  const m = /^r:(.+)$/.exec(key);

  if (!m || reviewCards.value.has(Number(m[1]))) {
    return key;
  }
  const item = (timelineItems.value as Json[]).find((one) => one.kind === 'review' && String(one.review?.id) === m[1]);

  return item?.threads?.[0] ? `t:${ item.threads[0].id }` : key;
}

/**
 * Land on what a key names in the walk (FindingsSection's `land`, walk.mjs walkTarget): a finding (`l:`), a drafted
 * reply (`rd:`, a gone one's `u:`), a thread (`t:`) or a review (`r:`, `review-<id>`), a folded one opened first. One
 * that does not come within the wait falls back to the first thing that needs the person, and says so.
 */
function landWalk(key: string, said = '', tries = 0, missed: (() => void) | null = null) {
  const want = walkKeyOf(key);

  withWalk((walk) => {
    if (walk.land(want, said)) {
      return;
    }
    if (stillWaiting() && tries < 20) {
      setTimeout(() => landWalk(key, said, tries + 1, missed), 300);
    } else if (missed) {
      missed();
    } else {
      landNeedsYou('Couldn\'t find that comment; showing the first that needs you.');
    }
  });
}

/** One box of the walk landed: its item in view, its Mark good focused, said. Its index is Needs you's, so it goes there. */
function landBox(index: number, said = '') {
  if (walkView.value === 'yours') {
    setWalkView('needs');
  }
  withWalk((walk) => walk.goBox(index, said));
}

/** The first box of a kind (`finding`, `reply`) still to go, else its first, waited for while the pull request is read. */
function landFirst(kind: 'finding' | 'reply', fallback: () => void) {
  const boxes = walkBoxList.value;
  const todo = boxes.findIndex((b: Json) => b.kind === kind && b.state === 'todo');
  const at = todo >= 0 ? todo : boxes.findIndex((b: Json) => b.kind === kind);

  if (at < 0) {
    if (stillWaiting()) {
      setTimeout(() => landFirst(kind, fallback), 300);
    } else {
      fallback();
    }

    return;
  }
  landBox(at);
}

/** What landing on an entry says: its place and who. */
function entrySaid(e: Json): string {
  return `${ e.place || (entryTab(e) === 'overview' ? 'Activity' : 'Conversation') }${ e.who ? `, @${ e.who }` : '' }`;
}

/**
 * Land on a feed entry in the tab that draws it (pr-view.mjs linkHome), opened if folded, under a filter that shows it:
 * a push on its commit in Commits, an activity line in Overview, anything said in Conversation. A thread holding a
 * drafted reply lands on its tracker item instead (`follow`), so Mark good exists once. A key that does not come
 * within the wait falls back to the first entry that needs the person, and says so.
 */
function landEntry(key: string, said = '', tries = 0) {
  // What was said is the walk's: a finding, a drafted reply, a thread, a review.
  if (/^(l|rd|t|r):|^review-/.test(key) || (/^u:/.test(key) && !/^u:e:/.test(key))) {
    landWalk(key, said);

    return;
  }
  const home = linkHome(key, { entries: feed.value, commits: detail.value?.commits || [] });
  const entry = feed.value.find((e) => e.key === key);

  if (!home) {
    if (stillWaiting()) {
      setTimeout(() => landEntry(key, said, tries + 1), 300);
    } else {
      landNeedsYou('Couldn\'t find that comment; showing the first that needs you.');
    }

    return;
  }
  if (home.tab === 'commits') {
    landCommit(home.sha, said);

    return;
  }
  if (home.tab === 'conversation') {
    landWalk(key, said);

    return;
  }
  tab.value = home.tab as typeof tab.value;
  // A link only goes to a row and highlights it: every row stays closed until it is clicked or Enter opens it.
  currentKey.value = key;
  nextTick(() => setTimeout(() => {
    const el = elOf(rootEl.value)?.querySelector?.(`[data-anchor="${ key }"]`) as HTMLElement | null;

    if (!el) {
      if (tries < 15 && !unmounted) {
        landEntry(key, said, tries + 1);
      }

      return;
    }
    attend(el, { label: said || (entry ? entrySaid(entry) : ''), focus: el.matches('button') ? el : el.querySelector('button') });
  }, tries ? 300 : 60));
}

/** One commit's row on the Commits tab, landed and said: a push's, or a link's (`c:<sha>`). */
function landCommit(sha: string, said = '', tries = 0) {
  tab.value = 'commits';
  nextTick(() => setTimeout(() => {
    const row = elOf(rootEl.value)?.querySelector?.(`[data-commit="${ sha }"]`) as HTMLElement | null;

    if (!row) {
      if (tries < 15 && !unmounted) {
        landCommit(sha, said, tries + 1);
      }

      return;
    }
    const commit = (detail.value?.commits || []).find((c: Json) => c.sha === sha);

    attend(row, { label: said || `Commit ${ sha.slice(0, 7) }${ commit ? `: ${ String(commit.message || '').split('\n')[0] }` : '' }`, focus: row.querySelector('button') });
  }, tries ? 300 : 60));
}

/** The newest approving review with words of its own, by its id; 0 for none. */
const approvalSaid = computed(() => [...timelineItems.value].reverse().find((e: Json) => e.kind === 'review' && !e.review?.byAuthor && e.review?.body && String(e.review.state || '').toUpperCase() === 'APPROVED')?.review.id || 0);

/**
 * The first thing in the walk that needs the person (`first:needs-you`): a thread with new comments or waiting on their
 * answer, else a staged item still to go.
 */
function landNeedsYou(said = '') {
  whenRead(() => {
    const boxes = walkBoxList.value;
    const thread = boxes.findIndex((b: Json) => b.state === 'new' || b.state === 'reply');
    const at = thread >= 0 ? thread : boxes.findIndex((b: Json) => b.state === 'todo');

    tab.value = 'conversation';
    if (at >= 0) {
      landBox(at, said);
    } else if (stillWaiting() && !threadList.value.length) {
      setTimeout(() => landNeedsYou(said), 400);
    } else if (approvalSaid.value) {
      // Nothing to answer, but an approval came with words: they are what there is to read.
      landWalk(`r:${ approvalSaid.value }`, said, 0, () => announce('Nothing in the conversation needs you.', elOf(rootEl.value)));
    } else {
      announce('Nothing in the conversation needs you.', elOf(rootEl.value));
    }
  });
}

/** Land on an element outside the feed: the face, the sentence, the reviewers, the description. */
function landEl(find: () => HTMLElement | null, said: string, focus: (el: HTMLElement) => HTMLElement | null = () => null, tries = 0) {
  nextTick(() => setTimeout(() => {
    const el = find();

    if (el) {
      attend(el, { label: said, focus: focus(el) });
    } else if (tries < 15 && !unmounted) {
      landEl(find, said, focus, tries + 1);
    }
  }, tries ? 300 : 60));
}

/** The sentence, as said: its lead and clauses. */
function sentenceSaid(): string {
  return [statusLine.value.lead, ...statusLine.value.clauses.map((c: Json) => c.text)].join(' ');
}

/** The face when it is one of `ids`, else the sentence, its first link focused. */
function landFaceOr(ids: string[], said: string) {
  whenRead(() => {
    if (ids.includes(face.value.id)) {
      landEl(() => faceEl()?.parentElement || null, said, () => faceEl());
    } else {
      landEl(() => elOf(rootEl.value)?.querySelector?.('[data-testid="pr-status"]') as HTMLElement | null, said || sentenceSaid(), (el) => el.querySelector('a, button'));
    }
  });
}

/** A "Re-request" in the strip, when there is one. */
function rerequestButton(strip: Element | null): HTMLElement | null {
  return (strip?.querySelector?.('[data-testid="pr-reviewer-rerequest"]') as HTMLElement | null) || null;
}

/** The reviewers strip: its first Re-request; with nobody asked and nobody reviewed, the picker; else the gear. */
function landReviewers() {
  whenRead(() => {
    openSummary();
    const rows = reviewerRows.value;
    const said = `Reviewers: ${ rows.length ? rows.map((r: Json) => `@${ r.login }, ${ r.label }`).join('; ') : 'nobody yet' }.`;
    const nobody = !rows.length;

    landEl(() => elOf(rootEl.value)?.querySelector?.('[data-testid="pr-reviewers"]') as HTMLElement | null, said, (strip) => {
      const again = rerequestButton(strip);

      if (again) {
        return again;
      }
      if (nobody) {
        setTimeout(() => reviewersRef.value?.show?.(), 50);
      }

      return strip.querySelector('[aria-label="Edit reviewers"]') as HTMLElement | null;
    });
    if (rows.some((r: Json) => rerequestEligible([r], detail.value?.meta?.author || '').length)) {
      setTimeout(() => announce(`${ said } Re-request review.`, elOf(rootEl.value)), 400);
    }
  });
}

/** The description, landed (`description`, `summary`, `checklist`). */
function landDescription() {
  whenRead(() => {
    openSummary();
    landEl(() => elOf(rootEl.value)?.querySelector?.('[aria-label="Description"]') as HTMLElement | null, String(description.value?.text || '').trim() ? 'Description' : 'Description is empty');
  });
}

/**
 * A discussion's item or entry, with the discussion open (`discussion:<key>@<conversation>`, or `discussion:<key>`):
 * `12` a finding's, `rd<id>` a draft's, `gh<id>` a thread's or message's. One the tab has no place for (posted,
 * deleted, its card gone, a conversation's id for lines, a file, the change or a bug, or a place that is now another
 * finding's, landsInPlace) is drawn at the tab's top with what it was about (showAway). Landing on the first thing
 * that needs the person instead left the discussion unopened behind a "Couldn't find that comment".
 */
function landDiscussion(ref: string) {
  const { key, conversation } = discussionRef(ref);

  linkedDiscussions[key] = true;
  whenRead(async() => {
    // When the conversation began tells a finding from the one with its number before it (landsInPlace).
    if (conversation && /^\d+$/.test(key) && !heardDoc.value) {
      await readConversations();
    }
    const spot = discussionSpot(key, { local: localComments.value, cards: allCards.value });
    const session = String(sectionSessions.value[key] || '');
    const row = ((heardDoc.value?.conversations || []) as Json[]).find((r) => String(r?.id) === conversation);
    const made = Date.parse(localComments.value.find((c) => String(c.id) === key)?.created_at || '') || 0;

    if (!landsInPlace({
      spot, conversation, session, born: Date.parse(row?.bornAt || '') || 0, made,
    })) {
      showAway(key, conversation);

      return;
    }
    // Another discussion at the top would read as the one this link named.
    if (topDiscussion.value?.key !== key) {
      topDiscussion.value = null;
    }
    // A place with no discussion yet takes the linked conversation as its own, rather than starting another under it.
    if (spot.startsWith('l:')) {
      const c = localComments.value.find((x) => x.id === Number(key));

      if (c && conversation && !session) {
        rememberDiscussion(c.id, conversation);
      }
      if (c && !openDiscussions.has(c.id)) {
        discuss(c);
      }
    } else {
      if (conversation && !session) {
        threadSessions[key] = conversation;
      }
      if (!threadDiscussing[key]) {
        setThreadDiscussing(key, true);
      }
    }
    const mark = marks.value[spot] || '';
    const place = spot.startsWith('l:') ? (walkItem.value?.items || []).find((c: Json) => `l:${ c.id }` === spot)?.where || 'a finding' : (allCards.value.find((c: Json) => `t:${ c.id }` === spot)?.where || 'the conversation');
    const said = mark === 'asks' ? `The agent asks you something in ${ place }` : `New reply in the discussion of ${ place }`;

    // A place the walk cannot bring up: at the top, unless its discussion is drawn somewhere for landTurn to find.
    landWalk(spot, said, 0, () => {
      if (!elOf(rootEl.value)?.querySelector?.(`[data-discussion-key="${ CSS.escape(key) }"]`)) {
        showAway(key, conversation);
      }
    });
    landTurn(key);
  });
}

/**
 * The discussion a link named that the Conversation tab has no place for, drawn at its top (discussion-anchor.mjs
 * awayOf): what it was about, as kept when it started, over the pull request as it is now for what happened since, and
 * its conversation open under it, as a finding's is under its card (the person, 2026-12-22: "not a separate modal ...
 * when it's in a pr"). With no conversation to open, the first thing that needs the person, said.
 */
async function showAway(key: string, conversation = '') {
  const find = () => awayOf(key, { sessions: sectionSessions.value, conversations: conversations.value, conversation });
  let found = find();

  if (!found) {
    await readConversations();
    found = find();
  }
  if (!found) {
    landNeedsYou('That discussion isn\'t in this workspace any more; showing the first that needs you.');

    return;
  }
  tab.value = 'conversation';
  const row = ((heardDoc.value?.conversations || []) as Json[]).find((r) => String(r?.id) === found.session);
  const lookup = found.want ? anchorLookup(found.want, {
    repo: repo.value, pr: number.value, detail: detail.value, threads: threadList.value, born: Date.parse(row?.bornAt || '') || 0,
  }) : null;

  topDiscussion.value = {
    ...found, ...anchorShown(null, lookup, found.want), loading: true, kept: false,
  };
  const kept = await keptAnchor(found.session).catch(() => null);

  if (topDiscussion.value?.key !== key) {
    return;
  }
  topDiscussion.value = {
    ...topDiscussion.value, ...anchorShown(kept, lookup, found.want), loading: false, kept: !!kept,
  };
  landTurn(key);
}

/** The discussion at the tab's top, from showAway; null for none. Closing it leaves its conversation running. */
const topDiscussion = ref<Json | null>(null);

/** Where the discussion at the tab's top is about, as its header says it. */
const topWhere = computed(() => anchorWhere(topDiscussion.value?.anchor) || 'What this discussion is about');

/**
 * A discussion a link named, switched to once the walk has landed its item (the workspace's findings sheet did this
 * until it went, 2026-12-06): its first turn the person has not read under the "New" divider, its card's code and
 * comment kept in view above it, else the discussion itself; on a phone its dialog brought up, since nothing is drawn
 * under the item there. Held until read (a press or Enter on it reads it) or, a question, until answered.
 */
function landTurn(key: string, tries = 0, raised = false) {
  if (unmounted) {
    return;
  }
  const root = elOf(rootEl.value);
  const box = root?.querySelector?.(`[data-discussion-key="${ CSS.escape(key) }"] [data-testid="code-discussion"], [data-ask="finding-${ CSS.escape(key) }"] [data-testid="code-discussion"]`) as HTMLElement | null;

  if (!box) {
    if (tries < 40) {
      setTimeout(() => landTurn(key, tries + 1, raised), 200);
    }

    return;
  }
  const raise = raised || sheetNarrow.value;

  if ((raise && !raised) || (!raise && !tries && box.getAttribute('data-shown') !== 'true')) {
    box.dispatchEvent(new CustomEvent('dev-discussion-open'));
  }
  const id = box.getAttribute('data-conversation') || '';
  const sheet = raise ? [...document.querySelectorAll('[data-testid="discussion-sheet"]')].filter((el) => !id || el.getAttribute('data-conversation') === id).pop() as HTMLElement | undefined : null;
  const scope = raise ? sheet || (tries >= 20 ? box : null) : box;
  const fresh = scope?.querySelector?.('[data-turn-new="first"]') as HTMLElement | null;
  let pane = fresh?.parentElement || null;

  while (pane && pane !== scope && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) {
    pane = pane.parentElement;
  }
  // Its transcript scrolling yet: landed before it overflows, it would pin itself to its end under the landing.
  const settled = !!fresh && (!pane || pane === scope || pane.scrollHeight > pane.clientHeight + 1 || tries >= 10);

  if (scope && (settled || tries >= 20)) {
    const row = ((heardDoc.value?.conversations || []) as Json[]).find((r) => String(r?.id) === id);
    const kind = row ? conversationUnread(row, readMarks.value.discussions, readMarks.value.since) : '';
    const title = conversations.value.find((c: Json) => c.id === id)?.title || 'the discussion';

    attend(fresh || scope, {
      label:  kind === 'question' ? `The agent is asking you a question in ${ title }` : kind === 'results' ? `Unread reply from the agent in ${ title }` : title,
      block:  fresh ? 'start' : 'center',
      reveal: fresh ? scope.querySelector('[data-testid="chat-new-divider"]') as HTMLElement | null : null,
      anchor: raise ? null : discussionAround(box),
      hold:   kind === 'question' ? 'answer' : kind === 'results' ? 'read' : 'time',
      onRead: () => readTurn(id, row),
    });

    return;
  }
  if (tries < 75) {
    setTimeout(() => landTurn(key, tries + 1, raise), 200);
  }
}

/** A press or a keystroke in a discussion a link landed on reads it: one write, only while it holds an unread answer. */
function readTurn(id: string, row: Json) {
  if (!id || !row || conversationUnread(row, readMarks.value.discussions, readMarks.value.since) !== 'results') {
    return;
  }
  markConversationRead(id, String(row.changedAt || ''), { workspace: props.workspace?.name || '', repo: repo.value, number: number.value });
  if (attended()?.closest?.('[data-conversation]')?.getAttribute('data-conversation') === id) {
    clearAttention();
  }
}

/**
 * What a discussion drawn under its finding or thread is about, for its landing (design/attention.ts `anchor`): each
 * box from its card down to the discussion, outermost first, and the card's code when that is above the discussion.
 */
function discussionAround(box: HTMLElement): HTMLElement[] | null {
  const card = box.closest('[data-ask^="finding-"], [data-walk-thread], article');
  const host = box.closest('[data-discussion]') || box;

  if (!card) {
    return null;
  }
  const around: HTMLElement[] = [];

  for (let at = host.parentElement; at && at !== card.parentElement; at = at.parentElement) {
    around.unshift(at);
  }
  const code = card.querySelector('.ui-cl') as HTMLElement | null;

  if (code && (code.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING)) {
    around.push(code);
  }

  return around;
}

/**
 * Where the view lands with no link (§10.3): the tracker's first item to go; else the first entry that needs the
 * person; else the blocker's control in the status block (a Re-request, the checks clause); else the face. A first
 * review with nothing filed stays at the top, on the description.
 */
function landDefault() {
  whenRead(() => {
    // Opened in Yours (a reload, a link): it stays there, at the top of the pass, rather than going to Needs you's first box.
    if (linked || interacted || unmounted || firstReview.value || walkView.value === 'yours') {
      return;
    }
    // The walk's first box still to go, else its first thread with new comments or waiting on an answer.
    const boxes = walkBoxList.value;
    const at = [boxes.findIndex((b: Json) => b.state === 'todo'), boxes.findIndex((b: Json) => b.state === 'new' || b.state === 'reply')].find((i) => i >= 0);

    if (at !== undefined) {
      landBox(at);

      return;
    }
    // Nothing needs the person: a Re-request in the reviewers on Overview, else the sentence over the tabs.
    if (tab.value === 'conversation' && viewState.value.eligible?.length) {
      openSummary();
    }
    nextTick(() => setTimeout(() => {
      const root = elOf(rootEl.value);
      const strip = root?.querySelector?.('[data-testid="pr-reviewers"]') as HTMLElement | null;
      const again = rerequestButton(strip);

      if (strip && again) {
        attend(strip, { label: `${ sentenceSaid() } Re-request review.`, focus: again });

        return;
      }
      const status = root?.querySelector?.('[data-testid="pr-status"]') as HTMLElement | null;
      const checks = status?.querySelector?.('[data-clause="checks"]') as HTMLElement | null;

      if (status && checks) {
        attend(status, { label: sentenceSaid(), focus: checks });

        return;
      }
      const f = faceEl();

      if (f?.parentElement) {
        attend(f.parentElement, { label: `${ sentenceSaid() } ${ face.value.label }.`, focus: f });
      }
    }, 300));
  });
}

/**
 * Go where a link says (§10.2): a tracker item, an entry, a filter, a tab, a check, the commits since the person's
 * review, the reviewers, the face, the description. Every landing is design/attention.ts `attend`.
 */
function jumpToKey(key: string) {
  if (!key) {
    return;
  }
  // ── Deep links (My Work's buttons, workspace-link.mjs): a tab, a filter, a failing check ──
  if (key.startsWith('tab:')) {
    const name = key.slice('tab:'.length);

    // The Findings and Replies tabs are the Conversation tab's since 2026-12-05: a link to either lands on its first to go.
    if (name === 'findings' || name === 'replies') {
      whenRead(() => landFirst(name === 'findings' ? 'finding' : 'reply', () => {
        tab.value = 'conversation';
      }));

      return;
    }
    if (tabName(name)) {
      tab.value = tabName(name) as typeof tab.value;
    }
    if (name === 'checks') {
      openFirstFailingCheck();
    }

    return;
  }
  // The old index's views (Needs you, Waiting, Since your review, Not in your threads): the walk shows everything,
  // so each lands on its first thing that needs the person.
  if (key.startsWith('filter:')) {
    landNeedsYou();

    return;
  }
  if (key.startsWith('check:')) {
    tab.value = 'checks';
    openNamedCheck(key.slice('check:'.length));

    return;
  }
  if (key.startsWith('discussion:')) {
    landDiscussion(key.slice('discussion:'.length));

    return;
  }
  if (key === 'first:needs-you' || key === 'first:unresolved' || key === 'first:changes') {
    landNeedsYou();

    return;
  }
  if (key === 'first:draft') {
    landFirst('reply', () => landNeedsYou('Couldn\'t find that comment; showing the first that needs you.'));

    return;
  }
  if (key === 'first:finding') {
    landFirst('finding', () => landNeedsYou('Couldn\'t find that comment; showing the first that needs you.'));

    return;
  }
  // The face is over every tab; its findings and drafted replies are the Conversation tab's, so that is the tab it lands on.
  if (key === 'post' || key === 'verdict') {
    whenRead(() => {
      tab.value = 'conversation';
      if (face.value.id === 'post-findings') {
        landEl(() => faceEl()?.parentElement || null, `All ${ findingsCount.value?.all || 0 } marked good. Post the review.`, () => faceEl());
      } else {
        jumpToKey('first:finding');
      }
    });

    return;
  }
  if (key === 'send') {
    whenRead(() => {
      tab.value = 'conversation';
      if (face.value.id === 'send-replies') {
        landEl(() => faceEl()?.parentElement || null, `All ${ repliesCount.value?.all || 0 } marked good. Send the replies.`, () => faceEl());
      } else {
        jumpToKey('first:draft');
      }
    });

    return;
  }
  // The walk's boxes, said as their summary ("4 of 6 marked good · 2 new"), the current box focused.
  if (key === 'your-review') {
    whenRead(() => {
      tab.value = 'conversation';
      landEl(
        () => elOf(rootEl.value)?.querySelector?.('[data-walk-grid]') as HTMLElement | null,
        walkSaid.value.summary,
        (el) => (el.querySelector('[aria-current="true"]') || el.querySelector('[data-testid="attention-strip-box"]')) as HTMLElement | null,
      );
    });

    return;
  }
  // The commits pushed since the person's last review, on the Commits tab: the first of them landed, under a
  // "New since your review" divider (Next up's "See the new commits" on a PR with no workspace).
  if (key === 'commits:since-review') {
    if ((!detail.value || !sinceReview.value) && retries < 15) {
      retries += 1;
      setTimeout(() => jumpToKey(key), 400);

      return;
    }
    tab.value = 'commits';
    landOnNewCommits();

    return;
  }
  if (key === 'since-review') {
    // The code since your review, in view and focused (the PM, round 4): the range preset, else the Since your review filter.
    if (sinceReview.value?.shas?.length) {
      selectSinceReview();

      return;
    }
    jumpToKey('filter:since-review');

    return;
  }
  if (key === 'reviewers' || key === 'approvals') {
    landReviewers();

    return;
  }
  if (key === 'merge' || key === 'mergeability') {
    landFaceOr(['merge', 'merge-commit', 'merge-github', 'update-branch'], '');

    return;
  }
  if (key === 'ready') {
    landFaceOr(['ready'], 'Draft. Mark ready for review.');

    return;
  }
  if (key === 'description' || key === 'summary' || key === 'checklist') {
    landDescription();

    return;
  }
  // Two steps of a review pressed elsewhere: the summary's box, and approving with nothing posted, which asks first.
  if (key === 'add-summary' || key === 'ship-without') {
    whenRead(() => runAction(key));

    return;
  }
  // ── end of the deep links ──
  // What was said (a finding `l:`, a drafted reply `rd:` or a gone one's `u:`, a thread `t:`, a review `r:`) in the
  // walk, else an entry of the feed (a push's `c:`, an update row's `u:e:`) or any commit (`c:<sha>`), each in the tab
  // that draws it.
  whenRead(() => landEntry(key));
}

/** How many times a Next up focus has waited for its data (the commits since a review) to arrive. */
let retries = 0;

/** The first commit after the person's last review, once the Commits tab has drawn it, landed and said. */
function landOnNewCommits(tries = 0) {
  nextTick(() => setTimeout(() => {
    const sha = firstNewCommit.value;
    const count = sinceReview.value?.shas?.length || 0;
    const root = elOf(rootEl.value);
    const row = sha ? root?.querySelector?.(`[data-commit="${ sha }"]`) as HTMLElement | null : null;

    if (row) {
      attend(row, {
        label:  `${ count } commit${ count === 1 ? '' : 's' } since your review`,
        reveal: root?.querySelector?.('[data-testid="pr-commits-new-divider"]') as HTMLElement | null,
        block:  'start',
      });
    } else if (!sha) {
      announce(count ? '' : 'No commits since your review', root);
    } else if (tries < 15 && !unmounted) {
      landOnNewCommits(tries + 1);
    }
  }, tries ? 300 : 0));
}

/** One check by name, on the Checks tab: its failure open, its row landed (`check:<name>`). */
function openNamedCheck(name: string, tries = 0) {
  const rows = checkList.value || [];
  const row = rows.find((r: Json) => String(r.name) === name) || rows.find((r: Json) => String(r.name).toLowerCase().includes(name.toLowerCase()));

  if (!row) {
    if (tries < 15 && !unmounted) {
      setTimeout(() => openNamedCheck(name, tries + 1), 400);
    } else {
      openFirstFailingCheck();
    }

    return;
  }
  if (row.state === 'failing' && failureOpen.value !== row.id) {
    openFailure(failingCheck(row));
  }
  focusFailing(String(row.id), 0, `Failing check: ${ row.name }`);
}


/** A thread's place in Files changed: its file opened and the thread brought into view. */
function threadInDiff(c: Json) {
  tab.value = 'files';
  nextTick(() => scrollToComment(c.path, {
    key: `g${ c.id }`, line: c.line, side: 'RIGHT', tone: 'github', preview: '', ghId: Number(c.id),
  }));
}

/** A finding's row in Files changed: "Finding 3 of 9 · to go", landing on its tracker item. */
function findingRow(c: LocalComment): string {
  const items: Json[] = (walkItem.value?.items || []).filter((x: Json) => x.local);
  const at = items.findIndex((x) => x.id === c.id);

  return `Finding ${ at + 1 } of ${ items.length } · ${ c.status === 'approved' ? 'good' : 'to go' }`;
}

/** A thread with a drafted reply, in Files changed: one row, "Drafted reply · to go", landing on its tracker item. */
function draftRow(t: Json): string {
  return `Drafted reply · ${ (t.drafts || []).every((d: Json) => d.status === 'approved') ? 'good' : 'to go' }`;
}

/**
 * A discussion put back with the view - after a reload, or open on another device - does not take the
 * cursor: only one opened by a press here does (`raised`). Each asks for it as it mounts (chat-focus.ts),
 * and its pane can draw seconds later and take it then; so the asks of the ones put back are spent here,
 * and if one has already taken the cursor it goes back to the view, so J and K work without a click.
 * Never once the person has pressed or typed anything since the view opened.
 */
let interacted = false;
/**
 * A link's place has been gone to (`focus`): the view's own landing (landDefault, begin's tab) does not follow it. A link
 * that arrives while the view is still opening, as a workspace page's `?open=conversation` does once it has read
 * where the conversation lands, was taken and then undone: the default landing's Re-request opened Overview over it.
 */
let linked = false;

function settleRestoredFocus() {
  if (interacted || unmounted) {
    return;
  }
  const restored = [
    ...[...openDiscussions].filter((id) => !raised[String(id)]).map((id) => discussionSessions.get(id) || ''),
    ...Object.entries(threadDiscussing).filter(([key, open]) => open && !raised[key]).map(([key]) => threadSessions[key] || ''),
    composerRaised.value ? '' : composerDiscussion.value?.session || '',
  ].filter(Boolean);

  restored.forEach((session) => takeConversationFocus(session));
  const view = elOf(rootEl.value);
  const on = document.activeElement as HTMLElement | null;
  // In a discussion put back with the view, or behind the dialog altogether (a composer on the page
  // under it took the cursor as the page loaded): either way, not where a dialog that just opened
  // should leave it. A layer opened over the view is the person's doing, and they have pressed.
  const astray = !on || on === document.body || (view && !view.contains(on) && !on.closest?.('[role="dialog"], .dev-popover')) || !!on.closest?.('[data-discussion]');

  if (view && on !== view && astray) {
    view.focus({ preventScroll: true });
  }
}

function noteInteraction() {
  interacted = true;
  stopNoting();
}

function stopNoting() {
  window.removeEventListener('pointerdown', noteInteraction);
  window.removeEventListener('keydown', noteInteraction);
}

/** The next or previous file in Files changed. */
function stepFile(step: number) {
  const paths = fileViews.value.map((fv) => fv.file.path);

  if (!paths.length) {
    return;
  }
  const here = paths.indexOf(activeFile.value || '');
  const next = paths[here < 0 ? (step > 0 ? 0 : paths.length - 1) : (here + step + paths.length) % paths.length];

  activeFile.value = next;
  scrollToFile(next);
}

/**
 * The keyboard (§7.5): on the Conversation tab J and K step through the walk's boxes, as ‹ and › do, and N goes to the
 * next one still to go; in Files changed the brackets go file to file. Never while something is being typed, and
 * never with a modifier held, which is somebody else's shortcut.
 */
function onKey(event: KeyboardEvent) {
  const el = event.target as HTMLElement | null;

  noteInteraction();
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !el || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
    return;
  }
  if ((event.key === ']' || event.key === '[') && tab.value === 'files') {
    event.preventDefault();
    stepFile(event.key === ']' ? 1 : -1);

    return;
  }
  if (tab.value !== 'conversation' || !walkRef.value || !['j', 'k', 'n'].includes(event.key)) {
    return;
  }
  event.preventDefault();
  if (event.key === 'n') {
    walkRef.value.next();
  } else {
    walkRef.value.step(event.key === 'j' ? 1 : -1);
  }
}

// ── The tabs ──
const checkList = computed(() => (runs.value ? checkRows(runs.value) : null));
/** A phone: the dialog's decisions are its pinned footer, and the PR's facts are behind Details. */
const sheetNarrow = useNarrow();

/**
 * The tabs (§6, split by what owns each thing on 2026-12-04; pr-view.mjs prTabs): a count only for what needs
 * attention, each thing in one tab, never a total; the totals are each tab's title. A phone draws them as one section
 * switcher (UiTabBar), so the counts keep their words there too.
 */
const tabs = computed(() => {
  const d = detail.value;
  const m = d?.meta || {};

  return prTabs({
    walk:      { count: walkSaid.value.count, title: walkTitle(walkSaid.value, (walkItem.value?.items || []).filter((c: Json) => !c.local).length + (walkItem.value?.quiet || []).length) },
    entries:   feed.value,
    own:       ownPr.value,
    since:     sinceReview.value,
    commits:   (d?.commits || []).length,
    files:     Number(m.changedFiles) || (d?.files || []).length,
    additions: Number(m.additions) || 0,
    deletions: Number(m.deletions) || 0,
    ci:        m.ci || {},
  });
});

watch(tabs, (list) => {
  if (list.length && !list.some((t) => t.id === tab.value)) {
    tab.value = list[0].id as typeof tab.value;
  }
});

watch(tab, () => {
  tabDecided.value = true;
  persistUiState();
});
watch([currentKey, detailsOpen], () => persistUiState());

// ── The body: one scroller, the Files panel as tall as it under the pinned tab bar (§2.1) ──
const scrollEl = ref<Json>(null);
const filesHeight = ref(480);
let bodyObserver: ResizeObserver | null = null;

function sizeFiles() {
  const el = elOf(scrollEl.value);

  if (el?.clientHeight) {
    filesHeight.value = Math.max(240, el.clientHeight - 32 - 10);
  }
}

/**
 * A deep link to the Checks tab (`tab:checks`): open the first failing check's failure once the list has
 * been read, which is a few seconds on a cold view. Gives up after that, leaving the tab open.
 */
function openFirstFailingCheck(tries = 0) {
  const rows = checkList.value || (failures.value?.checks || []).map((c: Json) => ({ ...c, state: 'failing' }));
  const failing = rows.find((row: Json) => row.state === 'failing' && !String(row.id).startsWith('status:'));

  if (failing) {
    if (failureOpen.value !== failing.id) {
      openFailure(failingCheck(failing));
    }
    // Next up's decision source (2026-11-27): the failing check itself in view and focused, not just the tab.
    focusFailing(String(failing.id));

    return;
  }
  if (tries < 20 && !unmounted) {
    setTimeout(() => openFirstFailingCheck(tries + 1), 400);
  }
}

/** The failing check's row, once drawn: brought into view and given the cursor (Next up's red CI, 2026-11-27). */
function focusFailing(id: string, tries = 0, label = '') {
  nextTick(() => setTimeout(() => {
    const button = elOf(rootEl.value)?.querySelector?.(`[data-check-id="${ id }"]`) as HTMLElement | null;

    if (button) {
      attend(button, { label: label || `Failing check: ${ button.textContent?.trim().split('\n')[0] || '' }` });
    } else if (tries < 15 && !unmounted) {
      focusFailing(id, tries + 1, label);
    }
  }, 200));
}

/** The failing check a row of the Checks tab is, for its failure: GitHub's check run id is dev-api's. */
function failingCheck(row: Json): Json {
  return (failures.value?.checks || []).find((c: Json) => Number(c.id) === Number(row.id)) || {
    id: row.id, name: row.name, conclusion: row.conclusion, url: row.url,
  };
}

function commitUrl(sha: string): string {
  return detail.value?.meta?.url ? `${ detail.value.meta.url }/commits/${ sha }` : `https://github.com/${ repo.value }/commit/${ sha }`;
}
</script>

<template>
  <!--
    A Box of its own round the view: its gutter (the dialog it opens in is flush, for the views that
    draw their own edges), and the element the keys are heard on, focused as it opens so J and K work
    without a press first.
  -->
  <Box
    ref="rootEl"
    pad="4"
    fill
    tabindex="-1"
    data-testid="pr-view"
    aria-label="Pull request"
    @keydown="onKey"
    @pointerdown="noteInteraction"
  >
    <Stack
      gap="3"
      fill
    >
      <!-- ── notifications: an action's error, in place at the top of the view (see toast) ── -->
      <UiBanner
        v-if="prError"
        color="error"
        closable
        :label="prError"
        data-testid="pr-view-error"
        @close="prError = ''"
      />
      <!-- ── end notifications ── -->
      <!-- ── workspace design ── said in place as a line, not an info banner (the notification rules). -->
      <UiText
        v-if="resolveMessage"
        size="sm"
        tone="muted"
        role="status"
      >
        {{ resolveMessage }}
      </UiText>
      <PrViewLoading
        v-else-if="resolving"
        part="all"
        :tabs="tabs"
        :tab="shownTab"
        :number="number || pr || 0"
        @update:tab="tab = $event"
      />
      <template v-else>
        <!--
          The dialog's own header (UiModalHead): "#19955 <title>" and its one state badge, then one split button
          right before ×, whose face is the most likely press (pr-view.mjs prFace) and whose caret holds the rest,
          Open on GitHub last. On a phone the split button is the sheet's pinned footer instead, its caret a sheet.
        -->
        <UiModalHead
          :label="`Pull request #${ number }${ detail ? `: ${ detail.meta.title }` : '' }`"
          :footer="sheetNarrow && !!detail && !(tab === 'conversation' && ['go-findings', 'go-replies'].includes(face.id) && walkSaid.staged <= 1)"
        >
          <template #title>
            <UiLink
              v-if="detail && !sheetNarrow"
              :href="detail.meta.url"
              external
              data-testid="pr-number"
              :title="`#${ number } on GitHub`"
            >
              #{{ number }}
            </UiLink>
            <UiLink
              v-if="detail && !sheetNarrow && detail.meta.author"
              :href="`https://github.com/${ detail.meta.author }`"
              external
              tone="muted"
              data-testid="pr-author"
              :title="`@${ detail.meta.author } on GitHub`"
            >
              <Row
                gap="1"
                align="center"
              >
                <UiBadge
                  size="xs"
                  tone="accent"
                >
                  {{ detail.meta.author.slice(0, 1).toUpperCase() }}
                </UiBadge>
                <UiText
                  size="sm"
                  tone="muted"
                  nowrap
                >
                  {{ detail.meta.author }}
                </UiText>
              </Row>
            </UiLink>
            <UiText
              truncate
              :title="detail ? `#${ number } ${ detail.meta.title }` : ''"
            >
              {{ detail || sheetNarrow ? '' : `#${ number } ` }}{{ detail?.meta.title || 'Loading…' }}
            </UiText>
            <UiBadge
              v-if="detail"
              size="sm"
              :tone="stateTone"
            >
              {{ state.label }}
            </UiBadge>
          </template>
          <template #subtitle>
            {{ sheetNarrow ? (detail ? `#${ number } · @${ detail.meta.author }` : `#${ number }`) : '' }}
          </template>
          <template #head>
            <ActionButton
              v-if="detail && !sheetNarrow"
              :button="prButton"
              :vars="prVars"
              :label="prButton.face ? prButton.face.label : 'Edit actions…'"
              :variant="prButton.face && prButton.face.id === prActionId(face.id) ? face.variant : 'secondary'"
              :busy="!!faceBusy"
              :agent="!!prButton.face && prButton.face.kind !== 'builtin'"
              :right-icon="face.external && prButton.face && prButton.face.id === prActionId(face.id) ? 'icon-external-link' : ''"
              menu-min="220px"
              menu-max="320px"
              :sheet="false"
              :more-label="`More for #${ number }`"
              testid="pr-face"
              data-pr-face
              @run="(id) => pressAction(prButton, id, runAction)"
            >
              <template #default="{ face: shown }">
                {{ faceBusy || (shown ? shown.label : 'Edit actions…') }}
              </template>
            </ActionButton>
            <!-- Its room while the pull request is read, so the header is its final height and the tabs do not drop. -->
            <UiSkeleton
              v-else-if="!detail && !sheetNarrow && !error"
              size="control"
              width="200px"
            />
          </template>
          <template #footer>
            <ActionButton
              v-if="detail && sheetNarrow"
              :button="prButton"
              :vars="prVars"
              :label="prButton.face ? prButton.face.label : 'Edit actions…'"
              :variant="prButton.face && prButton.face.id === prActionId(face.id) ? face.variant : 'secondary'"
              :busy="!!faceBusy"
              :agent="!!prButton.face && prButton.face.kind !== 'builtin'"
              :right-icon="face.external && prButton.face && prButton.face.id === prActionId(face.id) ? 'icon-external-link' : ''"
              block
              :sheet="true"
              :sheet-title="detail.meta.title"
              :more-label="`More for #${ number }`"
              testid="pr-face"
              data-pr-face
              @run="(id) => pressAction(prButton, id, runAction)"
            >
              <template #default="{ face: shown }">
                {{ faceBusy || (shown ? shown.label : 'Edit actions…') }}
              </template>
            </ActionButton>
          </template>
        </UiModalHead>

        <!-- One scroller: the status block, the agent's panel, the tracker, then the tabs, whose bar sticks at the top. -->
        <Box
          ref="scrollEl"
          scroll="y"
          fill
          scroll-pad-top="42"
          data-testid="pr-body"
        >
          <Stack gap="4">
            <!-- The review agent's panel, when the person asked to see it (today's, unchanged). -->
            <Row
              v-if="showReviewPanel && runQueued && !reviewSession"
              gap="2"
              align="center"
            >
              <UiSpinner size="sm" />
              <UiText
                size="sm"
                tone="muted"
              >
                {{ run?.note || 'Waiting for the conversation…' }}
              </UiText>
            </Row>
            <Box
              v-if="showReviewPanel && reviewSession && !sheetNarrow"
              pad="2"
              tone="raised"
              bordered
              radius="card"
              :shrink="false"
            >
              <Stack gap="2">
                <Row
                  gap="2"
                  align="center"
                >
                  <UiText weight="semibold">
                    Review agent
                  </UiText>
                  <UiText
                    size="xs"
                    :tone="run?.state === 'failed' ? 'error' : 'muted'"
                    truncate
                  >
                    {{ runLabel || `PR #${ number }` }} · conversation {{ reviewSession }} in {{ workspace.name }}
                  </UiText>
                  <Spacer />
                  <!-- Its pane's Terminal/Chat switch, in this header rather than over the transcript. -->
                  <ConversationViewSwitch
                    :head="reviewHead"
                    :session="reviewSession"
                  />
                  <UiButton
                    variant="tertiary"
                    size="xs"
                    title="Close panel (agent keeps running)"
                    aria-label="Close the review agent's panel; the agent keeps running"
                    @click="showReviewPanel = false; persistUiState()"
                  >
                    &times;
                  </UiButton>
                </Row>
                <Box
                  fill
                  :min-height="`${ reviewPanelHeight }px`"
                  :max-height="`${ reviewPanelHeight }px`"
                >
                  <StudioTerminal
                    :key="reviewSession"
                    :session="reviewSession"
                    :command="paneCommand(workspace.name, reviewSession)"
                    @state="reviewTermState = $event"
                  />
                </Box>
              </Stack>
            </Box>
            <!-- A phone: the review agent in the conversation dialog every conversation opens in. -->
            <ConversationModal
              v-if="sheetNarrow && reviewSheet && reviewSession"
              title="Review agent"
              :about="runLabel || `PR #${ number }`"
              @close="reviewSheet = false"
            >
              <StudioTerminal
                :key="reviewSession"
                :session="reviewSession"
                :command="paneCommand(workspace.name, reviewSession)"
                @state="reviewTermState = $event"
              />
            </ConversationModal>

            <UiBanner
              v-if="error"
              color="error"
              :label="error"
            />
            <!-- Read: the status line, the tabs and the first cards where they will be (PrViewLoading). -->
            <PrViewLoading
              v-else-if="!detail"
              part="status"
            />

            <!--
              The page's one line of summary, over the tabs (the person, 2026-12-04: the Conversation tab holds only what
              was said): what blocks the merge, and who, its clauses each a link to the tab that holds it.
            -->
            <Row
              v-if="detail"
              role="status"
              gap="2"
              align="baseline"
              data-testid="pr-status"
              data-pr-focus="status"
            >
              <UiDot :tone="statusLine.tone" />
              <Box>
                <UiText weight="semibold">
                  {{ statusLine.lead }}
                </UiText>
                <template
                  v-for="(c, i) in statusLine.clauses"
                  :key="c.text"
                >
                  {{ ' ' }}
                  <UiLink
                    v-if="c.to"
                    href="#"
                    :data-clause="c.to"
                    @click.prevent="goClause(c.to)"
                  >
                    <UiText :tone="c.tone">
                      {{ c.text }}{{ i < statusLine.clauses.length - 1 ? '.' : '' }}
                    </UiText>
                  </UiLink>
                  <UiText
                    v-else
                    :tone="c.tone"
                  >
                    {{ c.text }}{{ i < statusLine.clauses.length - 1 ? '.' : '' }}
                  </UiText>
                </template>
              </Box>
            </Row>

            <!-- The tabs (§6): attention counts only, the totals in each tab's title; the bar sticks at the top. A phone's is one section switcher (UiTabBar). -->
            <StickyBar
              v-if="detail || !error"
              controls
            >
              <!-- On a phone the row is the bar's whole width, so the section switcher in it is (the person, 2026-12-04). -->
              <Row
                gap="2"
                align="center"
                :fill="sheetNarrow"
              >
                <UiTabBar
                  :model-value="shownTab"
                  :tabs="tabs"
                  size="sm"
                  aria-label="Views of the pull request"
                  id-prefix="pr-view"
                  @update:model-value="tab = $event"
                />
                <Spacer v-if="!sheetNarrow" />
                <UiIconButton
                  v-if="!sheetNarrow && tab === 'conversation'"
                  ref="keysButton"
                  icon="icon-info"
                  size="md"
                  aria-label="Keyboard shortcuts"
                  :aria-expanded="keysOpen ? 'true' : 'false'"
                  @click="keysOpen = !keysOpen"
                />
              </Row>
              <!--
                The walk's boxes, condensed to one row once their grid has scrolled away: ‹, a segment each filling a row
                of its own under the tabs at every width (the person, 2026-12-21), ›. Pressing the bar opens every box
                under it.
              -->
              <Box
                v-if="tab === 'conversation' && viewBoxes.length && !walkGrid"
                fill
                min-width="100%"
                data-testid="pr-walk-condensed"
              >
                <UiAttentionStrip
                  condensed
                  :items="viewBoxes"
                  :current="walkAt"
                  :summary="walkView === 'yours' ? '' : walkSaid.summary"
                  :label="walkView === 'yours' ? 'Your threads with something new' : 'What needs you on this pull request'"
                  :view="walkView === 'yours' ? 'Your threads' : ''"
                  @go="(i) => walkRef && walkRef.goBox(i)"
                />
              </Box>
            </StickyBar>
            <PrViewLoading
              v-if="!detail && !error"
              part="body"
            />

            <!--
              ── Conversation (the walk, 2026-12-05): what was said, as one walk through what needs the person. The
              workspace's own FindingsSection (`walk`): a box for each staged finding and drafted reply and each thread
              with new comments or waiting on an answer, every such thread whole in the order it was said with the staged
              items in it, then the threads that need nothing folded to one row; its decisions are the header's face's.
            -->
            <Stack
              v-if="detail && tab === 'conversation'"
              id="pr-view-conversation"
              role="tabpanel"
              aria-labelledby="pr-view-tab-conversation"
              gap="3"
            >
              <UiPopover
                v-if="keysOpen"
                open
                :anchor="elOf(keysButton)"
                role="dialog"
                width="300px"
                :sheet="sheetNarrow"
                aria-label="Keyboard shortcuts"
                @close="keysOpen = false"
              >
                <Box pad="4">
                  <Stack gap="2">
                    <UiText weight="semibold">
                      Keyboard
                    </UiText>
                    <UiText size="sm">
                      J, K: the next and previous box, as › and ‹ are
                    </UiText>
                    <UiText size="sm">
                      N: the next one still to go
                    </UiText>
                    <UiText size="sm">
                      ← →, Home, End: between the boxes, once one has focus
                    </UiText>
                  </Stack>
                </Box>
              </UiPopover>
              <!-- Comments in the person's unsubmitted review on GitHub: said apart, never added to dev-api's counts. -->
              <Row
                v-if="pendingOnGithub"
                gap="2"
                align="center"
                data-testid="pr-github-pending"
              >
                <UiDot tone="attention" />
                <UiText>
                  {{ githubPendingSaid }}
                </UiText>
              </Row>
              <!--
                A discussion a link named that this tab has no place for (posted, deleted, its card gone, or lines, a file,
                the change or a bug): a card at the top, what it was about as kept when it started, and its conversation
                open under it, as a finding's discussion is under the finding (showAway).
              -->
              <Card
                v-if="topDiscussion"
                as="article"
                pad="3"
                flat
                data-testid="pr-discussion-away"
              >
                <Stack gap="3">
                  <DiscussionContext
                    :key="topDiscussion.session"
                    :anchor="topDiscussion.anchor"
                    :since="topDiscussion.since"
                    :missing="topDiscussion.missing"
                    :loading="topDiscussion.loading"
                    :kept="topDiscussion.kept"
                  />
                  <Box
                    data-discussion
                    :data-discussion-key="topDiscussion.key"
                  >
                    <CodeDiscussion
                      :key="topDiscussion.session"
                      :workspace="workspace.name || ''"
                      :title="topDiscussion.title"
                      :where="topWhere"
                      context=""
                      :session="topDiscussion.session"
                      :sheet-on-mount="false"
                      @close="topDiscussion = null"
                    >
                      <!-- A phone's dialog covers this card: what it was about goes at the dialog's top, the conversation under it. -->
                      <template #sheet-top>
                        <DiscussionContext
                          :anchor="topDiscussion.anchor"
                          :since="topDiscussion.since"
                          :missing="topDiscussion.missing"
                          :loading="topDiscussion.loading"
                          :kept="topDiscussion.kept"
                          brief
                        />
                        <Divider />
                      </template>
                    </CodeDiscussion>
                  </Box>
                </Stack>
              </Card>
              <FindingsSection
                v-if="walkItem"
                ref="walkRef"
                walk
                :workspace="workspace.name || ''"
                :pr="number"
                :repo="repo"
                :section="{ id: 'pr-conversation', title: 'Conversation' }"
                :item="walkItem"
                :verdict="verdict || ''"
                :comment-style="commentStyle"
                :discussing="sectionDiscussing"
                :sessions="sectionSessions"
                :states="states"
                :raised="raised"
                :mode="walkView"
                :viewer="viewerLogin()"
                :since="sinceReview ? sinceReview.at : ''"
                :yours-ready="yoursReady"
                :notes="yoursNotes"
                :collapsed="trackerCollapsed"
                :own="ownPr"
                :approved="myReview?.state === 'APPROVED'"
                @walk="onWalk"
                @discuss="pressDiscuss"
                @discuss-finding="onFindingDiscuss"
                @session="onSectionSession"
                @changed="load"
                @refresh="load"
                @posted="findingsPosted"
                @notice="toast($event)"
                @error="toast($event, 'error')"
                @shot="emit('shot', $event)"
                @in-diff="threadInDiff"
                @update:mode="setWalkView"
              />
              <UiText
                v-if="nothingSaid"
                size="sm"
                tone="muted"
              >
                Nothing has been said on it yet.
              </UiText>
            </Stack>

            <!--
              ── Overview: the reviewers, the facts and the description, then the activity that changed them (labels, assignments,
              a title or base change, ready for review, a force-push), oldest first. Not the Conversation tab's: nothing was said.
            -->
            <Stack
              v-else-if="detail && tab === 'overview'"
              id="pr-view-overview"
              role="tabpanel"
              aria-labelledby="pr-view-tab-overview"
              gap="4"
              data-testid="pr-status-block"
            >
              <Reviewers
                :ref="setReviewersRef"
                :repo="repo"
                :pr="number"
                :asked="reviewerProps.asked"
                :approved="reviewerProps.approved"
                :reviewed="reviewerProps.reviewed"
                :suggested="suggestions"
                :author="reviewerProps.author"
                :viewer="viewerLogin()"
                @changed="reviewersChanged"
                @asked="finished('reviewers-requested')"
                @error="reviewerError = $event"
                @reviews="openReviewsOf"
              />
              <UiText
                v-if="reviewerError"
                as="p"
                size="sm"
                tone="error"
              >
                {{ reviewerError }}
              </UiText>
              <UiFacts
                layout="strip"
                :rows="detailFacts"
                data-testid="pr-facts"
              >
                <template #value:author>
                  <UiLink
                    :href="`https://github.com/${ detail.meta.author }`"
                    external
                  >
                    @{{ detail.meta.author }}
                  </UiLink>
                </template>
                <template #value:branches>
                  <UiCode>{{ detail.meta.headRef }}</UiCode> → <UiCode>{{ detail.meta.baseRef }}</UiCode>
                </template>
                <template #value:closes>
                  <UiLink
                    v-for="ref in linkedIssues"
                    :key="`${ ref.repo }#${ ref.number }`"
                    :href="`https://github.com/${ ref.repo }/issues/${ ref.number }`"
                    external
                    title="The issue this closes when it merges"
                  >
                    {{ ref.repo === repo ? '' : ref.repo }}#{{ ref.number }}
                  </UiLink>
                </template>
                <template #value:filed>
                  <UiLink
                    v-for="by in filers"
                    :key="by.login"
                    :href="by.url"
                    external
                    :title="by.title"
                  >
                    @{{ by.login }}
                  </UiLink>
                </template>
                <template #value:milestone>
                  <UiLink
                    :href="ghMeta.milestone.url"
                    external
                  >
                    {{ ghMeta.milestone.title }}
                  </UiLink>
                </template>
              </UiFacts>
              <Box
                as="article"
                aria-label="Description"
                tabindex="-1"
                data-anchor="description"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiText
                      size="xs"
                      weight="semibold"
                      tone="muted"
                      uppercase
                    >
                      Description
                    </UiText>
                    <Spacer />
                    <UiLink
                      :href="detail.meta.url"
                      external
                      tone="muted"
                    >
                      <UiText
                        size="xs"
                        tone="muted"
                        nowrap
                      >
                        on GitHub
                      </UiText>
                    </UiLink>
                  </Row>
                  <UiRichText
                    :html="description.html"
                    @click="emit('body-click', $event, description)"
                    @keydown.enter="emit('shot', $event)"
                  />
                </Stack>
              </Box>
              <Box
                v-if="activity.length"
                as="section"
                aria-label="Activity"
                data-testid="pr-activity"
              >
                <Stack gap="1">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiText
                      size="xs"
                      weight="semibold"
                      tone="muted"
                      uppercase
                      nowrap
                    >
                      Activity
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                      tabular
                    >
                      {{ activity.length }}
                    </UiText>
                  </Row>
                  <UiFeedRow
                    v-for="e in activity"
                    :key="e.key"
                    :open="rowOpen(e)"
                    :icon="e.look.icon"
                    :hue="e.look.hue"
                    :title="e.line.title"
                    :place="e.line.place"
                    :words="e.line.words"
                    :age="e.line.age"
                    :current="currentKey === e.key"
                    :label="e.line.said"
                    :data-anchor="e.key"
                    :data-kind="e.look.id"
                    tabindex="-1"
                    @update:open="setRow(e.key, $event)"
                  >
                    <Stack
                      v-if="e.kind === 'updates'"
                      gap="1"
                    >
                      <UiText
                        v-for="(ev, n) in e.events"
                        :key="n"
                        size="xs"
                        tone="muted"
                      >
                        {{ ev.who }} {{ ev.what }} · {{ ago(ev.at) }}
                      </UiText>
                    </Stack>
                    <UiText
                      v-else-if="e.kind === 'who'"
                      size="sm"
                      tone="muted"
                    >
                      {{ e.text }} · {{ ago(e.lastAt || e.at) }}
                    </UiText>
                  </UiFeedRow>
                </Stack>
              </Box>
            </Stack>

            <!-- ── Commits: which of them Files changed shows ── -->
            <Box
              v-else-if="detail && tab === 'commits'"
              id="pr-view-commits"
              role="tabpanel"
              aria-labelledby="pr-view-tab-commits"
            >
              <Stack gap="2">
                <!-- What the tab counts, said once at its top: the commits, and how many came since the person's review. -->
                <Row
                  gap="2"
                  align="baseline"
                  wrap
                  data-testid="pr-commits-summary"
                >
                  <UiText
                    size="sm"
                    weight="semibold"
                  >
                    {{ (detail.commits || []).length }} commit{{ (detail.commits || []).length === 1 ? '' : 's' }}
                  </UiText>
                  <UiText
                    v-if="!ownPr && sinceReview && sinceReview.shas.length"
                    size="sm"
                    tone="accent"
                  >
                    {{ sinceReview.shas.length }} since your review
                  </UiText>
                </Row>
                <Row
                  gap="2"
                  align="center"
                  wrap
                  title="Press a commit to pick it, Shift+press another for the run between."
                >
                  <UiText
                    v-if="!sheetNarrow"
                    size="sm"
                  >
                    Files changed shows
                  </UiText>
                  <UiText
                    v-if="!sheetNarrow"
                    size="sm"
                    weight="bold"
                  >
                    {{ commitLabel }}
                  </UiText>
                  <UiText
                    v-if="rangeLoading"
                    size="xs"
                    tone="muted"
                  >
                    loading…
                  </UiText>
                  <UiText
                    v-if="!combinedDiff && rangeFiles"
                    size="xs"
                    tone="muted"
                  >
                    hunks grouped per commit
                  </UiText>
                  <Spacer />
                  <UiButton
                    size="xs"
                    @click="selectAllCommits"
                  >
                    All commits
                  </UiButton>
                  <!-- Next up's findings modal (2026-11-27): the code since your last review, one press. -->
                  <UiButton
                    v-if="sinceReview && sinceReview.shas.length"
                    size="xs"
                    data-testid="pr-range-since-review"
                    @click="selectSinceReview"
                  >
                    Since your review ({{ sinceReview.shas.length }})
                  </UiButton>
                  <UiButton
                    size="xs"
                    variant="primary"
                    @click="tab = 'files'"
                  >
                    Show in Files changed
                  </UiButton>
                </Row>
                <template
                  v-for="(c, i) in (detail.commits || [])"
                  :key="c.sha"
                >
                <!-- Where the commits since the person's last review start. -->
                <Row
                  v-if="c.sha === firstNewCommit"
                  gap="3"
                  align="center"
                  data-testid="pr-commits-new-divider"
                >
                  <UiText
                    size="sm"
                    weight="semibold"
                    tone="accent"
                    nowrap
                  >
                    New since your review
                  </UiText>
                  <Box fill>
                    <Divider tone="accent" />
                  </Box>
                </Row>
                <Row
                  gap="2"
                  align="center"
                  :data-commit="c.sha"
                >
                  <UiChip
                    size="sm"
                    :selected="commitSelected(c.sha)"
                    :aria-pressed="commitSelected(c.sha) ? 'true' : 'false'"
                    :title="`${ c.sha }\n${ c.author }`"
                    @click="toggleCommit(c.sha, $event)"
                  >
                    <UiText size="xs">
                      {{ commitSelected(c.sha) ? '☑' : '☐' }}
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ i + 1 }}
                    </UiText>
                    <UiText
                      size="xs"
                      mono
                    >
                      {{ c.sha.slice(0, 7) }}
                    </UiText>
                  </UiChip>
                  <UiText
                    size="sm"
                    truncate
                  >
                    {{ c.message.split('\n')[0] }}
                  </UiText>
                  <Spacer />
                  <UiText
                    v-if="!sheetNarrow"
                    size="xs"
                    tone="muted"
                    nowrap
                  >
                    {{ c.login || c.author }} · {{ ago(c.date) }}
                  </UiText>
                  <UiLink
                    v-if="!sheetNarrow"
                    :href="commitUrl(c.sha)"
                    external
                    tone="muted"
                  >
                    <UiText
                      size="xs"
                      tone="muted"
                      nowrap
                    >
                      on GitHub
                    </UiText>
                  </UiLink>
                </Row>
                </template>
              </Stack>
            </Box>

            <!-- ── Checks: every check on the head, failures first and open to their logs ── -->
            <Box
              v-else-if="detail && tab === 'checks'"
              id="pr-view-checks"
              role="tabpanel"
              aria-labelledby="pr-view-tab-checks"
            >
              <Stack gap="2">
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <UiText
                    v-if="!detail.meta.ci"
                    size="sm"
                    tone="muted"
                  >
                    No checks have reported on {{ detail.meta.headSha.slice(0, 7) }}.
                  </UiText>
                  <UiText
                    v-else-if="detail.meta.ci.failing"
                    size="sm"
                  >
                    {{ detail.meta.ci.failing }} of {{ detail.meta.ci.total }} check{{ detail.meta.ci.total === 1 ? '' : 's' }} failing on {{ detail.meta.headSha.slice(0, 7) }}
                  </UiText>
                  <UiText
                    v-else
                    size="sm"
                  >
                    {{ detail.meta.ci.pending ? `${ detail.meta.ci.pending } of ${ detail.meta.ci.total } checks still running` : `All ${ detail.meta.ci.total } checks passed` }} on {{ detail.meta.headSha.slice(0, 7) }}
                  </UiText>
                  <Spacer />
                  <!-- Not when the view's own button is already the fix. -->
                  <ActionButton
                    v-if="detail.meta.ci?.failing && prButton.face?.id !== 'fix-ci'"
                    :button="checksButton"
                    :vars="prVars"
                    small
                    :disabled="triaging"
                    title="A conversation that decides whether the failures are this PR's and fixes or re-runs accordingly"
                    :more-label="`More for #${ number }'s checks`"
                    testid="pr-checks-action"
                    @run="(id) => pressAction(checksButton, id, checksRun)"
                  />
                </Row>
                <UiText
                  v-if="!checkList"
                  size="xs"
                  tone="muted"
                >
                  Reading the checks…
                </UiText>
                <Stack
                  v-for="row in (checkList || (failures?.checks || []).map((c) => ({ ...c, state: 'failing' })))"
                  :key="row.id"
                  gap="1"
                >
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiIcon
                      :name="row.state === 'failing' ? 'icon-error' : row.state === 'running' ? 'icon-spinner' : row.state === 'passed' ? 'icon-checkmark' : 'icon-minus'"
                      size="xs"
                      :tone="row.state === 'failing' ? 'error' : row.state === 'running' ? 'attention' : row.state === 'passed' ? 'done' : 'muted'"
                      :spin="row.state === 'running'"
                    />
                    <UiButton
                      v-if="row.state === 'failing' && !String(row.id).startsWith('status:')"
                      variant="tertiary"
                      size="small"
                      :data-check-id="String(row.id)"
                      :aria-expanded="failureOpen === row.id ? 'true' : 'false'"
                      @click="openFailure(failingCheck(row))"
                    >
                      {{ failureOpen === row.id ? '▾' : '▸' }} {{ row.name }}
                    </UiButton>
                    <UiText
                      v-else
                      size="sm"
                      truncate
                    >
                      {{ row.name }}
                    </UiText>
                    <UiText
                      v-if="!sheetNarrow"
                      size="xs"
                      tone="muted"
                    >
                      {{ row.conclusion }}
                    </UiText>
                    <Spacer />
                    <UiLink
                      v-if="row.url"
                      :href="row.url"
                      external
                      tone="muted"
                    >
                      {{ row.state === 'failing' ? 'log' : 'details' }}
                    </UiLink>
                  </Row>
                  <Box
                    v-if="failureOpen === row.id"
                    pad="2"
                    tone="sunk"
                    radius="xs"
                  >
                    <Stack gap="1">
                      <UiText
                        v-if="!failureDetail"
                        size="xs"
                        tone="muted"
                      >
                        Reading the job log…
                      </UiText>
                      <UiText
                        v-else-if="failureDetail.error"
                        as="p"
                        size="xs"
                        tone="error"
                      >
                        {{ failureDetail.error }}
                      </UiText>
                      <template v-else>
                        <Row
                          v-for="(a, i) in (failureDetail.annotations || []).slice(0, 6)"
                          :key="i"
                          gap="2"
                          wrap
                        >
                          <UiCode>{{ a.path }}:{{ a.line }}</UiCode>
                          <UiText size="xs">
                            {{ a.message }}
                          </UiText>
                        </Row>
                        <UiCode
                          v-if="failureDetail.log"
                          block
                        >
                          {{ failureDetail.log.text }}
                        </UiCode>
                        <UiText
                          v-else-if="failureDetail.logError"
                          as="p"
                          size="xs"
                          tone="muted"
                        >
                          {{ failureDetail.logError }}
                        </UiText>
                      </template>
                    </Stack>
                  </Box>
                </Stack>
              </Stack>
            </Box>

            <!--
              ── Files changed: the tree beside the diff, every thread at its line. As tall as the body's scroller less
              the tab bar, so once the bar is pinned the diff fills the sheet and scrolls inside itself.
            -->
            <Box
              v-else-if="detail && tab === 'files'"
              id="pr-view-files"
              role="tabpanel"
              aria-labelledby="pr-view-tab-files"
              :min-height="`${ filesHeight }px`"
              :max-height="`${ filesHeight }px`"
            >
            <Stack
              gap="2"
              fill
            >
              <Row
                gap="2"
                align="center"
                wrap
              >
                <UiChip
                  v-if="!sheetNarrow"
                  size="xs"
                  :title="'Which commits the diff shows'"
                  @click="tab = 'commits'"
                >
                  {{ commitLabel }} ({{ (detail.commits || []).length }} commits)
                </UiChip>
                <!-- Next up's findings modal (2026-11-27): the code since your last review, one press. -->
                <UiChip
                  v-if="sinceReview && sinceReview.shas.length"
                  size="xs"
                  data-testid="pr-files-since-review"
                  :title="'The commits pushed after your last review, as one diff'"
                  @click="selectSinceReview"
                >
                  {{ sheetNarrow ? `Since review (${ sinceReview.shas.length })` : `Changed since your review: ${ sinceReview.shas.length } commit${ sinceReview.shas.length === 1 ? '' : 's' }` }}
                </UiChip>
                <!-- The diff's size, the Files tab's own (it was the conversation's summary row until 2026-12-04). -->
                <Row
                  gap="1"
                  align="baseline"
                  data-testid="pr-files-stat"
                >
                  <UiText
                    size="xs"
                    tone="done"
                    mono
                  >
                    +{{ detail.meta.additions }}
                  </UiText>
                  <UiText
                    size="xs"
                    tone="error"
                    mono
                  >
                    −{{ detail.meta.deletions }}
                  </UiText>
                  <UiText
                    size="xs"
                    tone="muted"
                  >
                    · {{ detail.meta.changedFiles }} file{{ detail.meta.changedFiles === 1 ? '' : 's' }}{{ sheetNarrow ? '' : ' · press a line number to comment, Shift+press for a range' }}
                  </UiText>
                </Row>
                <Spacer />
                <UiButton
                  v-if="sheetNarrow"
                  size="xs"
                  variant="secondary"
                  :aria-expanded="filesOpen ? 'true' : 'false'"
                  @click="filesOpen = !filesOpen"
                >
                  Files
                </UiButton>
                <UiButton
                  size="xs"
                  title="The previous file ([)"
                  @click="stepFile(-1)"
                >
                  {{ sheetNarrow ? '‹ Prev' : '‹ Previous file' }}
                </UiButton>
                <UiButton
                  size="xs"
                  title="The next file (])"
                  @click="stepFile(1)"
                >
                  {{ sheetNarrow ? 'Next ›' : 'Next file ›' }}
                </UiButton>
              </Row>
              <UiText
                v-if="orphanedComments.length"
                size="xs"
                tone="attention"
              >
                {{ orphanedComments.length }} finding{{ orphanedComments.length === 1 ? ' names' : 's name' }} a file this diff doesn't have. {{ orphanedComments.length === 1 ? 'It\'s' : 'They\'re' }} in the tracker.
              </UiText>
              <SplitLayout
                side-width="260px"
                gap="3"
                fill
              >
                <template #side>
                  <Box
                    v-if="!sheetNarrow || filesOpen"
                    as="nav"
                    aria-label="Files changed"
                    pad="2"
                    tone="raised"
                    bordered
                    radius="card"
                    scroll="y"
                    fill
                  >
                    <FileTree
                      :files="activeFiles"
                      :current="activeFile || ''"
                      label="Files changed"
                      @open="scrollToFile"
                    >
                      <template #trail="{ file }">
                        <UiBadge
                          v-if="(fileViewByPath.get(file.path)?.ghCount || 0) + (fileViewByPath.get(file.path)?.localCount || 0) > 0"
                          size="xs"
                          :tone="commentTone(fileViewByPath.get(file.path)!) === 'approved' ? 'done' : commentTone(fileViewByPath.get(file.path)!) === 'pending' ? 'attention' : 'muted'"
                          :title="`${ fileViewByPath.get(file.path)!.localCount } of yours not on GitHub, ${ fileViewByPath.get(file.path)!.ghCount } on GitHub`"
                        >
                          <UiIcon
                            name="icon-comment"
                            size="xs"
                          />
                          {{ fileViewByPath.get(file.path)!.ghCount + fileViewByPath.get(file.path)!.localCount }}
                        </UiBadge>
                        <UiText
                          size="xs"
                          tone="done"
                          mono
                          nowrap
                        >
                          +{{ file.additions ?? 0 }}
                        </UiText>
                        <UiText
                          size="xs"
                          tone="error"
                          mono
                          nowrap
                        >
                          −{{ file.deletions ?? 0 }}
                        </UiText>
                      </template>
                      <template #below="{ file }">
                        <Stack
                          v-if="fileViewByPath.get(file.path) && commentLines(fileViewByPath.get(file.path)!).length"
                          gap="0"
                        >
                          <UiButton
                            v-for="cl in commentLines(fileViewByPath.get(file.path)!)"
                            :key="cl.key"
                            variant="tertiary"
                            size="small"
                            :title="`Go to the comment on line ${ cl.line ?? '?' }`"
                            @click.stop="scrollToComment(file.path, cl)"
                          >
                            <Row
                              gap="1"
                              align="center"
                            >
                              <UiText
                                size="xs"
                                mono
                                tone="muted"
                              >
                                L{{ cl.line ?? '?' }}
                              </UiText>
                              <UiText
                                size="xs"
                                truncate
                              >
                                {{ cl.preview }}
                              </UiText>
                            </Row>
                          </UiButton>
                        </Stack>
                      </template>
                    </FileTree>
                  </Box>
                </template>

                <Box
                  ref="bodyEl"
                  scroll="y"
                  fill
                  @scroll.passive="updateActiveFile"
                >
                  <Stack gap="4">
                    <Box
                      v-for="fv in fileViews"
                      :key="fv.file.path"
                      :ref="(el) => setFileEl(fv.file.path, (el as Json)?.$el || el)"
                      tone="surface"
                      bordered
                      radius="card"
                      :shrink="false"
                    >
                      <Stack gap="0">
                        <Box
                          pad="2"
                          tone="raised"
                        >
                          <Row
                            gap="2"
                            align="center"
                          >
                            <UiButton
                              variant="tertiary"
                              size="small"
                              :aria-expanded="collapsedFiles.has(fv.file.path) ? 'false' : 'true'"
                              :aria-label="`${ collapsedFiles.has(fv.file.path) ? 'Show' : 'Hide' } ${ fv.file.path }`"
                              @click="toggleCollapse(fv.file.path)"
                            >
                              {{ collapsedFiles.has(fv.file.path) ? '▸' : '▾' }}
                            </UiButton>
                            <UiPath
                              :path="fv.file.path"
                              size="sm"
                              mono
                              weight="semibold"
                            />
                            <Spacer />
                            <UiBadge
                              v-if="fv.ghCount + fv.localCount > 0"
                              size="xs"
                              tone="accent"
                            >
                              <UiIcon
                                name="icon-comment"
                                size="xs"
                              />
                              {{ fv.ghCount + fv.localCount }}
                            </UiBadge>
                            <UiText
                              size="xs"
                              tone="done"
                              mono
                            >
                              +{{ fv.file.additions }}
                            </UiText>
                            <UiText
                              size="xs"
                              tone="error"
                              mono
                            >
                              −{{ fv.file.deletions }}
                            </UiText>
                            <UiBadge
                              v-if="fv.file.status !== 'modified'"
                              size="xs"
                              tone="muted"
                            >
                              {{ fv.file.status }}
                            </UiBadge>
                          </Row>
                        </Box>

                        <Stack
                          v-if="!collapsedFiles.has(fv.file.path) && (fv.unanchoredThreads.length || fv.unanchoredLocal.length)"
                          gap="2"
                        >
                          <Box pad="2">
                            <Stack gap="2">
                              <UiText
                                size="xs"
                                tone="muted"
                              >
                                Not on a line of this diff: the lines changed since, or the thread is outdated.
                              </UiText>
                              <template
                                v-for="t in fv.unanchoredThreads"
                                :key="'t' + t.id"
                              >
                                <UiButton
                                  v-if="(t.drafts || []).length"
                                  variant="tertiary"
                                  size="small"
                                  @click="landWalk(`t:${ t.id }`)"
                                >
                                  {{ draftRow(t) }}
                                </UiButton>
                                <ThreadCard
                                  v-else
                                  :thread="t"
                                  :pr="number"
                                  :repo="repo"
                                  :workspace="workspace.name"
                                  :comment-style="commentStyle"
                                  :discussing="threadDiscussing"
                                  :sessions="threadSessionsShown"
                                  :raised="raised"
                                  :state="states[t.id] || null"
                                  @discuss="pressDiscuss"
                                  @session="rememberThreadSession"
                                  @error="toast($event, 'error')"
                                  @shot="emit('shot', $event)"
                                />
                              </template>
                              <UiButton
                                v-for="c in fv.unanchoredLocal"
                                :key="'l' + c.id"
                                variant="tertiary"
                                size="small"
                                :data-local-comment="c.id"
                                @click="landWalk(`l:${ c.id }`)"
                              >
                                {{ findingRow(c) }} (the line moved)
                              </UiButton>
                            </Stack>
                          </Box>
                        </Stack>

                        <Box
                          v-if="fv.file.patch && !collapsedFiles.has(fv.file.path) && !isNear(fv.file.path)"
                          :min-height="`${ spacerHeight(fv) }px`"
                        />
                        <Box
                          v-else-if="fv.file.patch && !collapsedFiles.has(fv.file.path)"
                          data-diff-body
                        >
                          <Stack gap="0">
                            <template
                              v-for="seg in segmentsOf(fv)"
                              :key="seg.key"
                            >
                              <UiCodeLines
                                :rows="seg.lines"
                                :label="fv.file.path"
                                selectable
                                :picked="pickedIn(fv.file.path, seg)"
                                @pick="(range, how) => onPick(fv.file.path, seg, range, how)"
                                @expand="(i) => expandGap(fv.file, seg.rows[i].row)"
                              />
                              <Box
                                v-if="seg.after"
                                pad="2"
                                tone="subtle"
                              >
                                <Stack gap="2">
                                  <Box
                                    v-if="composerMatches(fv.file.path, seg.after.row)"
                                    pad="3"
                                    tone="raised"
                                    bordered
                                    radius="ctl"
                                  >
                                    <Stack gap="2">
                                      <UiText
                                        size="xs"
                                        weight="semibold"
                                      >
                                        New comment — {{ composer!.startLine ? `L${ composer!.startLine }–L${ composer!.line }` : `L${ composer!.line }` }}{{ composer!.side === 'LEFT' ? ' (old side)' : '' }}
                                      </UiText>
                                      <UiTextarea
                                        v-model="composerDraft"
                                        v-grow
                                        aria-label="A new review comment on these lines"
                                        placeholder="Write a review comment… (Shift+press another line number to make this a range)"
                                        @keydown.esc.prevent="cancelComposer"
                                      />
                                      <CommentDiscussion
                                        v-if="composerDiscussion"
                                        :pr="number"
                                        :repo="repo"
                                        :workspace="workspace.name"
                                        :lines="composerDiscussion"
                                        :session="composerDiscussion.session || ''"
                                        :raise="composerRaised"
                                        :initial-message="composerDiscussion.seed"
                                        @session="rememberComposerDiscussion($event)"
                                        @close="composerDiscussion = null; persistUiState()"
                                      />
                                      <Row
                                        gap="2"
                                        wrap
                                      >
                                        <UiButton
                                          size="xs"
                                          variant="secondary"
                                          :disabled="!composerDraft.trim() || composerSaving"
                                          @click="saveComposer"
                                        >
                                          {{ composerSaving ? 'Adding…' : 'Add comment' }}
                                        </UiButton>
                                        <UiButton
                                          size="xs"
                                          variant="secondary"
                                          :disabled="composerSaving"
                                          title="Start an AI conversation about these lines"
                                          @click="discussComposer"
                                        >
                                          Discuss with AI
                                        </UiButton>
                                        <UiButton
                                          size="xs"
                                          @click="cancelComposer"
                                        >
                                          Cancel
                                        </UiButton>
                                      </Row>
                                    </Stack>
                                  </Box>
                                  <template
                                    v-for="t in seg.after.threads"
                                    :key="'t' + t.id"
                                  >
                                    <UiButton
                                      v-if="(t.drafts || []).length"
                                      variant="tertiary"
                                      size="small"
                                      :data-gh-comment="t.id"
                                      @click="landWalk(`t:${ t.id }`)"
                                    >
                                      {{ draftRow(t) }}
                                    </UiButton>
                                    <ThreadCard
                                      v-else
                                      :thread="t"
                                      :pr="number"
                                      :repo="repo"
                                      :workspace="workspace.name"
                                      :comment-style="commentStyle"
                                      :discussing="threadDiscussing"
                                      :sessions="threadSessionsShown"
                                      :raised="raised"
                                      :state="states[t.id] || null"
                                      :code="false"
                                      @discuss="pressDiscuss"
                                      @session="rememberThreadSession"
                                      @error="toast($event, 'error')"
                                      @shot="emit('shot', $event)"
                                    />
                                  </template>
                                  <UiButton
                                    v-for="c in seg.after.local"
                                    :key="'l' + c.id"
                                    variant="tertiary"
                                    size="small"
                                    :data-local-comment="c.id"
                                    @click="landWalk(`l:${ c.id }`)"
                                  >
                                    {{ findingRow(c) }}
                                  </UiButton>
                                </Stack>
                              </Box>
                            </template>
                          </Stack>
                        </Box>
                        <Box
                          v-else-if="!collapsedFiles.has(fv.file.path)"
                          pad="3"
                        >
                          <UiText
                            size="sm"
                            tone="muted"
                          >
                            No diff available (binary or too large).
                          </UiText>
                        </Box>
                      </Stack>
                    </Box>
                  </Stack>
                </Box>
              </SplitLayout>
            </Stack>
            </Box>
          </Stack>
        </Box>
      </template>
      <ApprovalDetails
        v-if="reviewOf"
        :pr="number"
        :repo="repo"
        :workspace="workspace.name"
        :author="reviewOf.login"
        :title="`${ reviewOf.login }'s reviews`"
        :pr-url="detail?.meta?.url || ''"
        @shot="emit('shot', $event)"
        @close="reviewOf = null"
      />
    </Stack>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
    <!-- "Add a summary…": a comment for the whole pull request, which joins the tracker as the review's summary. -->
    <UiModal
      v-if="summaryOpen"
      title="Add a summary"
      :dismissible="false"
      @close="summaryOpen = false"
    >
      <Stack gap="3">
        <UiText
          size="sm"
          tone="muted"
        >
          It goes at the top of your review when the findings are posted.
        </UiText>
        <UiTextarea
          v-model="summaryText"
          :rows="6"
          aria-label="The review's summary"
          placeholder="What the change does well, what to look at first, what the recordings show."
        />
      </Stack>
      <template #footer>
        <UiButton
          variant="primary"
          :busy="summarySaving"
          :disabled="!summaryText.trim()"
          data-testid="pr-summary-save"
          @click="saveSummary"
        >
          Add summary
        </UiButton>
        <UiButton
          variant="secondary"
          :disabled="summarySaving"
          @click="summaryOpen = false"
        >
          Cancel
        </UiButton>
      </template>
    </UiModal>
    <!-- ── notifications: an outcome that landed elsewhere (see toast) ── -->
    <UiToast
      v-if="prNotice"
      :key="prNotice"
      @close="prNotice = ''"
    >
      {{ prNotice }}
    </UiToast>
    <!-- ── end notifications ── -->
  </Box>
</template>
