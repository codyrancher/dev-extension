<script setup lang="ts">
// The pull request a workspace is for: everything GitHub shows of it, and the review of it.
//
// Four views of one pull request, as GitHub has them: the conversation (the description, every
// comment, review and thread in the order they were said, with the commits pushed between them),
// the commits, the checks, and the files changed with every thread beside its line. Over all of it,
// what is the person's and not on GitHub yet - their pending comments, the replies an agent drafted
// for them, the comments in a GitHub review they have not submitted - and an index that finds any
// comment, open thread or pending item in a press, or with J, K, N and P.
//
// What it does is the harness's review surface, ported: the review agent docked over the view, a
// discussion with an agent under any comment or thread, line comments filed from the diff, and the
// marked-good comments submitted to GitHub as one review. Comments and the review's progress are in
// the in-cluster API (reviews.ts); a thread is drawn by the card the workspace rail draws it with
// (pr/ThreadCard); the agent and every discussion are conversations in the agent pod; and GitHub is
// reached through dev-api with the person's own token.
//
// Two things are the rail's and stay there, because it owns the viewer and the page: a press on a
// picture or a recording (`shot`), and a ticked box in the description or "Ready for review"
// (`body-click`, `ready`). This view is only drawn in the rail's dialog, so it says what was pressed.
import {
  computed, onBeforeUnmount, onMounted, reactive, ref, watch, nextTick
} from 'vue';
import { useStore } from 'vuex';
import { watchPopouts } from '../md-popout.mjs';
import { movedNote } from '../review-anchors.mjs';
import {
  parseHunks, highlightRows, hl
} from './pr/diff';
import type { DiffRow } from './pr/diff';
import {
  Box, Row, Spacer, SplitLayout, Stack, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiIcon, UiLink, UiRichText, UiSpinner, UiTabBar, UiText, UiTextarea, UiToast,
  UiIconButton, UiMenu, UiRadioGroup, UiActionSheet, UiFacts, UiModal,
  UiDot, UiModalHead, UiDisclosure, Divider, UiLinkAction // ── workspace design ── the dialog's own header, the state line, a phone's Details
} from '../ui';
// Aliased: this file already has an `isNarrow` ref (the Files tab's media query), which shadowed the import.
import { isNarrow as viewportIsNarrow, onNarrowChange } from '../design/narrow';
import { UiCodeLines, UiPath } from '../ui/code';
import StudioTerminal from './StudioTerminal.vue';
import { UiSplitButton as SplitButton, UiDialog as DevDialog } from '../ui'; // ── workspace design ── from the library
import CommentDiscussion from './pr/CommentDiscussion.vue';
import { vGrow } from './pr/grow';
import Reviewers from './pr/Reviewers.vue';
import ThreadCard from './pr/ThreadCard.vue';
import LocalComment from './pr/LocalComment.vue';
import PrIndex from './pr/PrIndex.vue';
import FileTree from './code/FileTree.vue';
import { withGaps, gapLabel, GAP_CHUNK } from './code/diff-gaps.mjs';
import { discussionTitle } from '../branch-review.mjs';
import { closingRefs } from '../linked-refs.mjs';
import ApprovalDetails from './ApprovalDetails.vue';
import { useAsk } from './ask';
import {
  prDetail, holdPr, addComment, updateComment, deleteComment, approvePr, submitReview, mergePr,
  prFile, commitsDiff, ciFailures, ciFailureDetail, reviewRun, cancelReview,
  startPrReview, startCiTriage, sendReplyDrafts, prReviews, checkRunsOf, prThreads, amendPrReviewers, ghAssetKind, prEvents, prOnGithub, prReviewIds, DEFAULT_REPO
} from '../reviews';
import type { LocalComment as LocalCommentData, ReviewRun } from '../reviews';
import { paneCommand, listConversations, heardConversations } from '../conversations';
import { workspaceRepo } from '../workspace-status';
import {
  threads as railThreads, reviewersItem, checklist, renderBody, assetUrls, ago
} from '../workspace-rail';
import { numberTaskBoxes } from '../pr-body.mjs';
import { readCommentStyle } from '../comment-style';
import { takeConversationFocus } from '../chat-focus';
import { requireSetup } from '../setup-status';
import { readKept, writeKept } from '../page-memory.mjs';
import {
  openDiscussions as sharedDiscussions, discussionsOf, onDiscussions, rememberDiscussion as shareDiscussion, forgetDiscussion as unshareDiscussion
} from '../open-discussions';
import {
  prState, mergeability, reviewerStates, reviewWords, checkRows, threadStates, timeline, indexEntries, filterEntries, stepEntry, discussionsFound, draftsBeyondThreads, sinceReviewOf
} from './pr/pr-view.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type LocalComment = LocalCommentData;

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
  // ── Next up's findings sheet (2026-11-27, the designer's §7.1 and the PM's A7.1) ──
  /**
   * `findings`: the tab bar is Findings, Comments, Code and CI, over this view's own index, timeline,
   * Files changed and Checks; Checks' runs are read when CI is first pressed. `full` (the default) is
   * the view as the rail draws it.
   */
  layout?: 'full' | 'findings';
  // ── end of Next up's ──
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
  // ── Next up's context modal (My Work, 2026-11-27): a decision made here, so the modal can close ──
  (e: 'done', message: string): void;
  // ── end of Next up's ──
}>();

const store = useStore();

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
const submitting = ref(false);
// ── Commit range selection ──
const selectedShas = ref<Set<string>>(new Set());
const lastPicked = ref<string | null>(null);
const combinedDiff = ref(true);
const rangeFiles = ref<Json[] | null>(null);
const rangeLoading = ref(false);
/** This pull request as dev-api pushes it: its item and its review document (holdPr, step 14). */
let stopPr: (() => void) | null = null;
/** Set before the hub is touched, so the awaited half of `onMounted` cannot subscribe after this is gone. */
let unmounted = false;

/** The tab on show, and the views' extra reads: each review's words, every check, each thread's state. */
const tab = ref<'conversation' | 'commits' | 'checks' | 'files'>('conversation');
const ghReviews = ref<Json[] | null>(null);
const runs = ref<Json[] | null>(null);
const threadList = ref<Json[]>([]);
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
    readExtras();
    if (detail.value?.meta?.ci?.failing && !failures.value && ciWanted()) {
      failures.value = await ciFailures(number.value, repo.value).catch(() => null);
    }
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
async function pollComments() {
  try {
    const d = await prDetail(number.value, repo.value);

    if (!sameComments(d.localComments || [], localComments.value)) {
      localComments.value = d.localComments || [];
    }
  } catch { /* transient: the next push says */ }
}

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
  if (d?.meta?.ci?.failing && !failures.value) {
    ciFailures(number.value, repo.value).then((got) => {
      failures.value = failures.value || got;
    }).catch(() => {});
  }
}

/*
 * What the store does not keep, read when what it does keep says it has changed: the words of each
 * review (its verdicts are in the store; a request for changes is mostly what it said), every check
 * on the head (the store has the counts), each thread's resolved state with the comment that starts
 * it (the store has the states in GitHub's order, with nothing to match them to), and what each
 * attachment is. Each read is keyed on the part of the store it follows, so a push that moved
 * something else reads nothing.
 */
const readKeys = {
  reviews: '', runs: '', threads: '', events: '', ids: '',
};

function readExtras() {
  const d = detail.value;

  if (!d || !number.value) {
    return;
  }
  const reviewsKey = JSON.stringify((d.reviews || []).map((r: Json) => r.submittedAt));

  if (reviewsKey !== readKeys.reviews) {
    readKeys.reviews = reviewsKey;
    prReviews(number.value, repo.value).then((got) => {
      ghReviews.value = got;
      readKinds();
    }).catch(() => { /* the store's verdicts are drawn without their words */ });
  }
  const ci = d.meta?.ci || {};
  const runsKey = `${ d.meta?.headSha }:${ ci.total }:${ ci.pending }:${ ci.failing }`;

  if (d.meta?.headSha && runsKey !== readKeys.runs && ciWanted()) {
    readKeys.runs = runsKey;
    checkRunsOf(repo.value, d.meta.headSha).then((got) => {
      runs.value = got;
    }).catch(() => { /* the failing checks dev-api read are drawn instead */ });
  }
  const threadsKey = JSON.stringify([(d.reviewComments || []).length, d.threads || []]);

  if (threadsKey !== readKeys.threads) {
    readKeys.threads = threadsKey;
    prThreads(number.value, repo.value).then((got) => {
      threadList.value = got;
    }).catch(() => { /* threads are drawn without their resolved state */ });
  }
  // The events and the milestone move with the pull request's own update time; the review ids with its comments.
  const eventsKey = `${ d.meta?.updatedAt || '' }:${ (d.reviews || []).length }`;

  if (eventsKey !== readKeys.events) {
    readKeys.events = eventsKey;
    prEvents(number.value, repo.value).then((got) => {
      events.value = got;
    }).catch(() => { /* a dev-api older than this read draws the timeline without its events */ });
    prOnGithub(number.value, repo.value).then((got) => {
      ghMeta.value = got;
    }).catch(() => {});
  }
  const idsKey = String((d.reviewComments || []).length);

  if (idsKey !== readKeys.ids) {
    readKeys.ids = idsKey;
    prReviewIds(number.value, repo.value).then((got) => {
      reviewIds.value = got;
    }).catch(() => { /* placed by time instead (pr-view.mjs, reviewThreadRoots) */ });
  }
  readKinds();
}

/** What each attachment not yet asked about is, asked once (ghAssetKind keeps its answers). */
function readKinds() {
  const d = detail.value;

  if (!d) {
    return;
  }
  const urls = [...new Set([
    ...assetUrls(String(d.meta?.body || '')),
    ...[...(d.reviewComments || []), ...(d.discussion || [])].flatMap((c: Json) => assetUrls(String(c.body || ''))),
    ...(ghReviews.value || []).flatMap((r: Json) => assetUrls(String(r.body || ''))),
  ])].slice(0, 60).filter((u) => !(u in kinds.value));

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
  if (findingsLayout.value) {
    applySheetTab(); // Next up's findings sheet: its first tab over what the restored state left
  }
  readCommentStyle().then((style: Json) => {
    commentStyle.value = style;
  }).catch(() => {});
  readConversations();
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
  // Comments on this page are drawn with `renderMd` straight into `v-html` rather than through
  // the Markdown component, so the popouts are armed here as well: one watcher over the whole
  // panel, covering every comment it has now and every one it loads later.
  stopPopouts = watchPopouts(elOf(rootEl.value));
  narrowMq = window.matchMedia('(max-width: 760px)');
  isNarrow.value = narrowMq.matches;
  narrowMq.addEventListener('change', onNarrow);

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
    jumpToKey(props.focus);
    emit('update:focus', '');
  } else {
    restoreScroll();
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
    jumpToKey(key);
    emit('update:focus', '');
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  stopNoting();
  stopShared();
  stopPr?.();
  narrowMq?.removeEventListener('change', onNarrow);
  nearObserver?.disconnect();
  nearObserver = null;
  stopPopouts();
  rootObserver?.disconnect();
  rootObserver = null;
});

// Full file contents (lines at the PR head), fetched lazily for gap expansion.
const fileContents = reactive(new Map<string, string[] | null>());
/** How many of each gap's hidden lines are open, by its gapId; Infinity is all of it (diff-gaps.mjs). */
const expandedGaps = reactive(new Map<string, number>());

/** A file's rows, with the stretches between its hunks folded or opened: diff-gaps.mjs, shared with the review of a branch. */
function buildRows(file: Json): DiffRow[] {
  return withGaps(parseHunks(file.patch), {
    path: file.path, expandable: file.status !== 'removed', content: fileContents.get(file.path) ?? null, expanded: expandedGaps,
  }) as DiffRow[];
}

async function expandGap(file: Json, row: DiffRow) {
  if (!row.gapId) {
    return;
  }
  if (!fileContents.has(file.path)) {
    try {
      const content = await prFile(number.value, file.path, detail.value?.meta.headSha || '', repo.value);

      fileContents.set(file.path, content.split('\n'));
    } catch (e: Json) {
      fileContents.set(file.path, null);
      toast(`Could not load ${ file.path }: ${ e?.message || e }`, 'error');

      return;
    }
  }
  if (!Array.isArray(fileContents.get(file.path))) {
    toast(`No content available for ${ file.path }`, 'error');

    return;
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

  if (!shas.length || shas.length === commits.length) {
    rangeFiles.value = null;
    combinedDiff.value = true;

    return;
  }
  rangeLoading.value = true;
  try {
    const r = await commitsDiff(number.value, shas, repo.value);

    rangeFiles.value = r.files;
    combinedDiff.value = r.combined;
  } catch (e: Json) {
    toast(`Could not load those commits: ${ e?.message || e }`, 'error');
  } finally {
    rangeLoading.value = false;
  }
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
  rangeFiles.value = null;
  combinedDiff.value = true;
}

function commitSelected(sha: string): boolean {
  return selectedShas.value.has(sha);
}

// The local comments that are still this review's: submitted ones are history.
const openComments = computed(() => localComments.value.filter((c) => !c.submitted_at));
const submittedComments = computed(() => localComments.value.filter((c) => !!c.submitted_at));

/**
 * Every thread and every comment under the pull request, as the rail draws them (workspace-rail.ts
 * `threads`): each with its messages, the replies drafted into it and the hunk it is on.
 */
// Without the rail's cards of drafts alone: here such a draft is drawn under the review it answers.
const threadCards = computed<Json[]>(() => (detail.value ? railThreads(detail.value, 0, kinds.value, true).filter((c: Json) => !c.reviewReply) : []));
/** GitHub's review id for each review comment, once read (prReviewComments): which review a thread is in, exactly. */
const reviewIds = ref<Record<string, number>>({});
const reviewComments = computed<Json[]>(() => (detail.value?.reviewComments || []).map((c: Json) => (reviewIds.value[c.id] ? { ...c, reviewId: reviewIds.value[c.id] } : c)));
const threadById = computed(() => new Map(threadCards.value.map((c) => [Number(c.id), c])));
const states = computed<Record<string, { resolved: boolean; outdated: boolean }>>(() => threadStates(threadList.value));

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

const pendingCount = computed(() => openComments.value.filter((c) => c.status === 'pending').length);
const approvedCount = computed(() => openComments.value.filter((c) => c.status === 'approved').length);
const canSubmit = computed(() => openComments.value.length > 0 && pendingCount.value === 0);

// A comment with no path belongs to the review itself: what GitHub shows at the top of the PR.
const prLevelComments = computed(() => openComments.value.filter((c) => !c.path));

// Comments whose path doesn't match any changed file - shown under the files, not lost.
const orphanedComments = computed(() => {
  const withPath = openComments.value.filter((c) => c.path);

  if (!detail.value) {
    return withPath;
  }
  const filePaths = new Set((detail.value.files || []).map((f: Json) => normPath(f.path)));

  return withPath.filter((c) => !filePaths.has(normPath(c.path)));
});

const prLevelDraft = ref('');
const prLevelSaving = ref(false);

async function addPrLevelComment() {
  const body = prLevelDraft.value.trim();

  if (!body || prLevelSaving.value) {
    return;
  }
  prLevelSaving.value = true;
  try {
    const created = await addComment(number.value, body, undefined, 'you', repo.value);

    localComments.value = [...localComments.value, created];
    prLevelDraft.value = '';
  } catch (e: Json) {
    toast(`Could not add: ${ e?.message || e }`, 'error');
  } finally {
    prLevelSaving.value = false;
  }
}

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

async function startReview() {
  if (startingReview.value) {
    return;
  }
  if (reviewLive.value) {
    showReviewPanel.value = !showReviewPanel.value;
    persistUiState();

    return;
  }
  // A review is the coding agent's work on GitHub's pull request: both are set up first, in place.
  if (!await requireSetup(['github', 'agent'], `Reviewing #${ number.value } needs GitHub and your coding agent.`)) {
    return;
  }
  reviewSession.value = null;
  startingReview.value = true;
  try {
    const started = await startPrReview(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name);

    reviewSession.value = started.conversation.id;
    await readRun();
    showReviewPanel.value = true;
    persistUiState();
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
  const conversations = await listConversations(props.workspace.name).catch(() => []);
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
  failureDetail.value = await ciFailureDetail(number.value, check.id, repo.value).catch((e: Json) => ({ error: e?.message || String(e) }));
}

async function triageCi() {
  if (triaging.value) {
    return;
  }
  if (!await requireSetup(['github', 'agent'], `Fixing #${ number.value }'s CI needs GitHub and your coding agent.`)) {
    return;
  }
  triaging.value = true;
  try {
    const started = await startCiTriage(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name);

    toast(`CI triage opened as "${ started.conversation.title }" in Conversations. It decides whether the failures are this PR's and fixes or re-runs accordingly.`);
  } catch (e: Json) {
    toast(`Could not start CI triage: ${ e?.message || e }`, 'error');
  } finally {
    triaging.value = false;
  }
}

// ── Squash-merge ──
const merging = ref(false);

const mergeBlocker = computed(() => {
  const ci = detail.value?.meta.ci;

  if (!ci) {
    return null;
  }
  if (ci.failing) {
    return `${ ci.failing } check${ ci.failing === 1 ? '' : 's' } failing`;
  }
  if (ci.pending) {
    return `Waiting for CI - ${ ci.pending } check${ ci.pending === 1 ? '' : 's' } still running`;
  }

  return null;
});

async function doMerge() {
  if (merging.value || !detail.value) {
    return;
  }
  if (!await requireSetup(['github'], `Merging #${ number.value } is done on GitHub as you.`)) {
    return;
  }
  if (!await ask({
    title: `Squash and merge #${ number.value }?`, message: detail.value.meta.title, confirmLabel: 'Squash and merge'
  })) {
    return;
  }
  merging.value = true;
  try {
    await mergePr(number.value, repo.value);
    toast(`#${ number.value } squashed and merged. The workspace stays until you delete it.`);
    emit('done', `#${ number.value } squashed and merged.`); // Next up's context modal
    await load();
  } catch (e: Json) {
    toast(`Merge failed: ${ e?.message || e }`, 'error');
  } finally {
    merging.value = false;
  }
}

// ── Ship It ──
const shipOpen = ref(false);
const shipBody = ref('');
const shipping = ref(false);

async function shipIt() {
  if (shipping.value) {
    return;
  }
  if (!await requireSetup(['github'], `Approving #${ number.value } is done on GitHub as you.`)) {
    return;
  }
  shipping.value = true;
  try {
    const r = await approvePr(number.value, shipBody.value.trim(), repo.value);

    shipOpen.value = false;
    shipBody.value = '';
    toast(r.discarded ? `Approved - ${ r.discarded } pending comment${ r.discarded === 1 ? '' : 's' } discarded` : 'Approved');
    emit('done', `#${ number.value } approved.`); // Next up's context modal
    await load();
  } catch (e: Json) {
    toast(`Approve failed: ${ e?.message || e }`, 'error');
  } finally {
    shipping.value = false;
  }
}

// Shown at once and put back if the write fails, rather than drawn from the write's answer: the
// button is the thing being looked at, and it should not wait on a round trip to say it worked.
async function toggleApprove(c: LocalComment) {
  const next = c.status === 'approved' ? 'pending' : 'approved';
  const swap = (status: LocalComment['status']) => {
    localComments.value = localComments.value.map((x) => (x.id === c.id ? { ...x, status } : x));
  };

  swap(next);
  try {
    const updated = await updateComment(number.value, c.id, { status: next }, repo.value);

    localComments.value = localComments.value.map((x) => (x.id === c.id ? updated : x));
  } catch (e: Json) {
    swap(c.status);
    toast(`Update failed: ${ e?.message || e }`, 'error');
  }
}

async function approveAll() {
  for (const c of openComments.value.filter((x) => x.status !== 'approved')) {
    await updateComment(number.value, c.id, { status: 'approved' }, repo.value).catch(() => {});
  }
  await pollComments();
}

// ── Narrow screens: the file tree is opened from a button rather than sitting above the diff ──
const isNarrow = ref(false);
let narrowMq: MediaQueryList | null = null;
const onNarrow = (e: MediaQueryListEvent | MediaQueryList) => {
  isNarrow.value = e.matches;
};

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
const discussionSeeds = reactive(new Map<number, string>());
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

function mergeShared(open: Record<string, { session: string }>) {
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
/** Where each tab was scrolled to, kept as it is scrolled and put back when the tab is shown again. */
const scrolled = reactive<Record<string, number>>({});
let scrollSave: ReturnType<typeof setTimeout> | null = null;

function noteScroll(which: string, event: Event) {
  scrolled[which] = (event.target as HTMLElement)?.scrollTop || 0;
  if (scrollSave) {
    clearTimeout(scrollSave);
  }
  scrollSave = setTimeout(persistUiState, 300);
}

/** The shown tab's scroller put back where it was, once what it scrolls has been drawn. */
function restoreScroll() {
  const at = scrolled[tab.value];

  if (!at) {
    return;
  }
  setTimeout(() => {
    const scroller = elOf(tab.value === 'files' ? bodyEl.value : convEl.value);

    if (scroller && tab.value !== 'commits' && tab.value !== 'checks') {
      scroller.scrollTop = at;
    }
  }, 150);
}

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
    filter:             indexFilter.value,
    current:            currentKey.value,
    scrolled:           { ...scrolled },
    seen:               sessionSeen,
    reviewOf:           reviewOf.value?.login || '',
  }));
}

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
    if (['conversation', 'commits', 'checks', 'files'].includes(s.tab)) {
      tab.value = s.tab;
    }
    for (const [key, session] of s.threads || []) {
      threadDiscussing[key] = true;
      if (session) {
        threadSessions[key] = String(session);
      }
    }
    if (['all', 'unresolved', 'pending'].includes(s.filter)) {
      indexFilter.value = s.filter;
    }
    currentKey.value = typeof s.current === 'string' ? s.current : '';
    Object.assign(scrolled, s.scrolled || {});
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

// ── A comment of yours, its words changed (LocalComment's Edit, which keeps the box) ──
async function saveEdit(c: LocalComment, text: string) {
  const body = text.trim();

  if (!body) {
    return;
  }
  try {
    const updated = await updateComment(number.value, c.id, { body }, repo.value);

    localComments.value = localComments.value.map((x) => (x.id === c.id ? updated : x));
  } catch (e: Json) {
    toast(`Update failed: ${ e?.message || e }`, 'error');
  }
}

async function removeAttachment(c: LocalComment, path: string) {
  const keep = (c.attachments || []).filter((a) => a.path !== path);

  try {
    const updated = await updateComment(number.value, c.id, { attachments: keep.map((a) => ({ path: a.path, caption: a.caption })) }, repo.value);

    localComments.value = localComments.value.map((x) => (x.id === c.id ? updated : x));
  } catch (e: Json) {
    toast(`Could not remove the attachment: ${ e?.message || e }`, 'error');
  }
}

async function removeComment(c: LocalComment) {
  if (!await ask({
    title:        'Delete this pending comment?',
    message:      'It has not been submitted to GitHub, so it is only removed from here.',
    confirmLabel: 'Delete',
    danger:       true,
  })) {
    return;
  }
  try {
    await deleteComment(number.value, c.id, repo.value);
    localComments.value = localComments.value.filter((x) => x.id !== c.id);
  } catch (e: Json) {
    toast(`Delete failed: ${ e?.message || e }`, 'error');
  }
}

// The rail's verdicts (WorkspaceRail FINDING_VERDICTS), for the post at the foot of your review (Next up, 2026-11-27).
const SUBMIT_VERDICTS = [
  { id: 'postComments', label: 'Post comments', event: 'COMMENT', icon: 'icon-github' },
  { id: 'requestChanges', label: 'Ask for changes', event: 'REQUEST_CHANGES', icon: 'icon-github' },
  { id: 'shipWithComments', label: 'Ship it with comments', event: 'APPROVE', icon: 'icon-github' },
];

async function doSubmit(verdict = 'postComments') {
  const event = (SUBMIT_VERDICTS.find((v) => v.id === verdict) || SUBMIT_VERDICTS[0]).event as 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE';

  if (!canSubmit.value || submitting.value) {
    return;
  }
  if (!await requireSetup(['github'], `Submitting your review of #${ number.value } posts it on GitHub as you.`)) {
    return;
  }
  /*
   * The same box the rail's three give: what the review says above its line comments.
   *
   * Empty is an answer and the commonest one - the review goes with its comments and says
   * nothing at the top. `null` is the cancel, which is why this reads the string rather than a
   * boolean: a caller that cannot tell the two apart posts a public review on a cancel.
   */
  const note = await askText({
    // `openComments`, not `pendingCount`: pending means "not marked good yet", and `canSubmit`
    // requires it to be zero - so the count in the title would always have been nought.
    title:        `Post ${ openComments.value.length || 'the' } comment${ openComments.value.length === 1 ? '' : 's' } to PR #${ number.value }?`,
    message:      'They become public comments on GitHub, and there is no unsending them. Anything you write here goes at the top of the review.',
    input:        true,
    optional:     true,
    placeholder:  'A word about the change as a whole - optional',
    confirmLabel: { COMMENT: 'Post comments', REQUEST_CHANGES: 'Ask for changes', APPROVE: 'Approve with comments' }[event],
  });

  if (note === null) {
    return;
  }
  submitting.value = true;
  try {
    const r = await submitReview(number.value, repo.value, event, note);

    toast(`Posted ${ r.posted } comment${ r.posted === 1 ? '' : 's' } to GitHub as one review.${ movedNote(r.moved) }${ r.url ? ` ${ r.url }` : '' }`);
    emit('done', `Review posted on #${ number.value }: ${ r.posted } comment${ r.posted === 1 ? '' : 's' }.`); // Next up's context modal
    await load();
  } catch (e: Json) {
    toast(`Submit failed: ${ e?.message || e }`, 'error');
  } finally {
    submitting.value = false;
  }
}

// ── What the header says ──
const state = computed(() => prState(detail.value?.meta || {}));
const merge = computed(() => (detail.value ? mergeability(detail.value.meta || {}) : null));
const checklistDone = computed(() => checklist(String(detail.value?.meta?.body || '')));
/** The reviews, with their words once GitHub has answered, and the store's verdicts until then. */
const reviewList = computed<Json[]>(() => ghReviews.value || (detail.value?.reviews || []).map((r: Json, i: number) => ({ ...r, id: `s${ i }`, body: '' })));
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
    kind: 'text', text: body, taskBody: body, pr: number.value, repo: repo.value, html: numberTaskBoxes(renderBody(body || '_(no description)_', kinds.value, undefined, repo.value)),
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
const reviewsAnswered = computed(() => (ghReviews.value || []).filter((r: Json) => beyond.value.byReview.has(Number(r.id))));

/** A review's drafted replies as the card that draws drafts takes them (ThreadCard, bare). */
function draftsCard(id: number | string, list: Json[], url = ''): Json {
  return {
    id, where: 'discussion', path: '', line: 0, thread: [], drafts: list, url, rows: [], local: false, answered: true,
  };
}

const timelineItems = computed(() => timeline({
  threads: threadCards.value, reviews: reviewList.value, commits: detail.value?.commits || [], author: detail.value?.meta?.author || '', comments: reviewComments.value, events: events.value, reviewDrafts: beyond.value.byReview,
}));
/** The issues the description says it closes ("Fixes #13537"), as GitHub links them. */
const linkedIssues = computed(() => closingRefs(String(detail.value?.meta?.body || ''), repo.value));

// ── workspace design (2026-11-27) ──
// The pull request's number and title are the dialog's title, its decisions are in the dialog's header,
// and what used to be a card of twelve facts in five looks is one UiFacts strip and, only when something
// blocks or waits, one state line under it.
const STATE_TONE: Record<string, string> = {
  open: 'done', merged: 'accent', closed: 'error', neutral: 'muted',
};
const stateTone = computed(() => STATE_TONE[state.value.tone] || 'muted');
const prStripFacts = computed(() => {
  const m = detail.value?.meta;

  if (!m) {
    return [];
  }
  const rows: Json[] = [
    {
      k: 'Branches', v: `${ m.headRef } → ${ m.baseRef }`, slot: 'branches', bare: true
    },
    {
      k: 'Changes', v: `+${ m.additions } −${ m.deletions }`, slot: 'changes', bare: true
    },
  ];

  if (checklistDone.value.total) {
    rows.push({ k: 'Checklist', v: `${ checklistDone.value.ticked }/${ checklistDone.value.total }` });
  }
  if (linkedIssues.value.length) {
    rows.push({ k: 'Closes', v: linkedIssues.value.map((ref: Json) => `#${ ref.number }`).join(', '), slot: 'closes' });
  }
  if ((m.labels || []).length) {
    rows.push({ k: 'Labels', v: m.labels.join(', ') });
  }
  if ((m.assignees || []).length) {
    rows.push({ k: 'Assigned', v: m.assignees.join(', ') });
  }
  if (ghMeta.value?.milestone) {
    rows.push({ k: 'Milestone', v: ghMeta.value.milestone.title, slot: 'milestone' });
  }
  rows.push({ k: 'Reviewers', v: 'none yet', slot: reviewerRows.value.length ? 'reviewers' : '' });

  return rows;
});
/** The decision the stage leads with, filled: posting your marked comments, else merging an approved pull request. */
const prLead = computed(() => {
  const m = detail.value?.meta;

  if (canSubmit.value) {
    return 'submit';
  }

  return m?.approved && !m.merged && m.state === 'OPEN' ? 'merge' : '';
});
/** Whether anything blocks or waits, which is when the state line is drawn. */
const prStateShown = computed(() => {
  const m = detail.value?.meta;

  return !!m && (!!(merge.value && merge.value.tone !== 'done') || !!m.ci?.failing || !!m.ci?.pending || !!drafts.value.length || !!pendingOnGithub.value || !!runLabel.value || !!openComments.value.length);
});
function openChecksTab() {
  tab.value = 'checks';
}
// ── end workspace design ──

function bodyHtml(body: string): string {
  return renderBody(body, kinds.value, undefined, repo.value);
}

/** Who is asked to review, as Reviewers takes it; what was just asked here is drawn until GitHub's push says it. */
const askedNow = ref<string[] | null>(null);
const reviewers = computed(() => {
  const item: Json = detail.value ? reviewersItem(detail.value) : null;

  return item && askedNow.value ? { ...item, asked: askedNow.value } : item;
});
const reviewerError = ref('');
const readying = ref(false);

function reviewersChanged(asked: string[]) {
  reviewerError.value = '';
  askedNow.value = asked;
  amendPrReviewers(number.value, asked, repo.value);
}

function readyForReview() {
  readying.value = true;
  reviewerError.value = '';
  emit('ready', (problem: string) => {
    readying.value = false;
    reviewerError.value = problem || '';
  });
}

// ── The replies an agent drafted, sent together ──
const REPLY_SENDS = [
  { id: 'send', label: 'Send the replies', icon: 'icon-github' },
  { id: 'sendRerequest', label: 'Send and re-request review', icon: 'icon-github' },
  { id: 'rerequest', label: 'Only re-request review', icon: 'icon-github' },
];
const drafts = computed<Json[]>(() => [
  ...threadCards.value.flatMap((c) => c.drafts || []),
  ...[...beyond.value.byReview.values()].flat(),
  ...beyond.value.unplaced,
]);
const draftsGood = computed(() => drafts.value.filter((d: Json) => d.status === 'approved').length);
/** Comments of yours in a review on GitHub you have not submitted: only you can see them there. */
const pendingOnGithub = computed(() => (detail.value?.reviewComments || []).filter((c: Json) => c.pending).length);
const sendingReplies = ref('');

/**
 * Every drafted reply, each marked good, as one review of yours - and, as the split button picks, the
 * reviewers who commented or asked for changes asked to look again. Nothing goes one at a time.
 */
async function sendReplies(how = 'send') {
  if (sendingReplies.value || !number.value) {
    return;
  }
  if (!await requireSetup(['github'], `Sending the replies on #${ number.value } posts them on GitHub as you.`)) {
    return;
  }
  // ── Next up (2026-11-27): a send asks first, naming the PR, the count and who is asked again ──
  const again = how === 'send' ? '' : ` and ask ${ [...new Set(reviewList.value.map((r: Json) => r.author).filter(Boolean))].map((a) => `@${ a }`).join(', ') || 'its reviewers' } to review again`;
  const count = draftsGood.value;

  if (!await ask({
    title:        how === 'rerequest' ? `Re-request review on #${ number.value }?` : `Send ${ count } repl${ count === 1 ? 'y' : 'ies' } on #${ number.value }?`,
    message:      how === 'rerequest' ? `This asks ${ again.replace(/^ and ask /, '').replace(/ to review again$/, '') } to review #${ number.value } again, on GitHub as you.` : `They go to GitHub as one review of yours${ again }. There is no unsending them.`,
    confirmLabel: how === 'rerequest' ? 'Re-request review' : (how === 'send' ? 'Send' : 'Send and re-request'),
  })) {
    return;
  }
  // ── end of Next up's ──
  sendingReplies.value = how;
  try {
    const done = await sendReplyDrafts(number.value, repo.value, how === 'send' ? {} : { rerequest: how === 'rerequest' ? 'only' : true });
    const said = [
      done.sent ? `${ done.sent } repl${ done.sent === 1 ? 'y' : 'ies' } sent as one review` : '',
      done.rerequested?.length ? `review asked of ${ done.rerequested.join(', ') } again` : '',
    ].filter(Boolean).join('; ');

    toast(`${ said ? `${ said[0].toUpperCase() }${ said.slice(1) }` : 'Nothing was sent' } on PR #${ number.value }.${ done.rerequestError ? ` The review was not asked for again: ${ done.rerequestError }` : '' }`);
    if (said) {
      emit('done', `${ said[0].toUpperCase() }${ said.slice(1) } on #${ number.value }.`); // Next up's context modal
    }
  } catch (e: Json) {
    toast(`The replies were not sent: ${ e?.message || e }`, 'error');
  } finally {
    sendingReplies.value = '';
  }
}

// ── The index, and going to what it lists ──
const indexFilter = ref('all');
const currentKey = ref('');
const entries = computed(() => indexEntries({
  threads: threadCards.value, states: states.value, local: openComments.value, reviews: reviewsAnswered.value, reviewDrafts: beyond.value.byReview, unplaced: beyond.value.unplaced,
}));
const convEl = ref<Json>(null);

/** Discussions this pull request has had, open or not, found by their conversations' titles. */
const discussions = computed(() => discussionsFound(conversations.value, { threads: threadCards.value, local: openComments.value }).map((d: Json) => ({
  ...d, open: /^\d+$/.test(d.key) ? openDiscussions.has(Number(d.key)) : !!threadDiscussing[d.key],
})));

async function readConversations() {
  const [read, heard] = await Promise.all([listConversations(props.workspace.name).catch(() => null), heardConversations().catch(() => null)]);

  if (read) {
    conversations.value = read;
    forgetGoneDiscussions(new Set(read.map((c: Json) => String(c.id))), heard);
  }
}

/** How many times a Next up focus has waited for its data (a draft, a finding, the PR) to arrive. */
let retries = 0;

/** Go to an index entry in the conversation: bring it to the top, mark it, and put focus on it. */
function jumpToKey(key: string) {
  if (!key) {
    return;
  }
  // ── Deep links (My Work's buttons, workspace-link.mjs): a tab, the index's filter, a failing check ──
  // `tab:checks` opens the Checks tab on its first failing check; `tab:<name>` any other tab;
  // `filter:unresolved` or `filter:pending` filters the index and goes to its first entry. Any other key
  // is an index entry, as before.
  if (key.startsWith('tab:')) {
    const name = key.slice('tab:'.length);

    if (['conversation', 'commits', 'checks', 'files'].includes(name)) {
      tab.value = name as typeof tab.value;
    }
    if (name === 'checks') {
      openFirstFailingCheck();
    }

    return;
  }
  if (key.startsWith('filter:')) {
    const filter = key.slice('filter:'.length);

    if (['all', 'unresolved', 'pending', 'since-review'].includes(filter)) {
      indexFilter.value = filter;
      const first = filterEntries(entries.value, filter, sinceReview.value)[0];

      if (first?.key) {
        jumpToKey(first.key);
      } else {
        tab.value = 'conversation';
      }
    }

    return;
  }
  // Next up's decision sources (2026-11-27): the first finding not marked good, the first draft not
  // marked good, the change request, and a place in the header or the description.
  if (findingsLayout.value && (key === 'first:finding' || key === 'verdict' || key === 'your-review')) {
    // The findings sheet shows one finding at a time: the first unmarked one, or the post.
    if (!openComments.value.length && retries < 15) {
      retries += 1;
      setTimeout(() => jumpToKey(key), 400);

      return;
    }
    pickSheetTab('findings');

    return;
  }
  if (key === 'first:finding') {
    const first = openComments.value.find((c) => c.status !== 'approved') || openComments.value[0];

    if (!first && retries < 15) {
      retries += 1;
      setTimeout(() => jumpToKey(key), 400);

      return;
    }

    jumpToKey(first ? `l:${ first.id }` : 'your-review');

    return;
  }
  if (key === 'first:draft') {
    const first = drafts.value.find((d: Json) => d.status !== 'approved') || drafts.value[0];

    // The drafts come with the threads, a read after the PR's: wait for them rather than land on the page.
    if (!first && retries < 15) {
      retries += 1;
      setTimeout(() => jumpToKey(key), 400);

      return;
    }

    // A draft is drawn under its thread (or its review): that is the anchor to land on; `u:` is only a draft with no thread here.
    const card = first && threadCards.value.find((t: Json) => (t.drafts || []).some((d: Json) => d.id === first.id));
    const review = first && [...beyond.value.byReview].find(([, list]) => list.some((d: Json) => d.id === first.id))?.[0];

    jumpToKey(card ? `t:${ card.id }` : (review ? `r:${ review }` : (first ? `u:${ first.id }` : 'your-review')));

    return;
  }
  if (key === 'first:changes') {
    const asked = reviewList.value.filter((r: Json) => r.state === 'CHANGES_REQUESTED').pop();

    jumpToKey(asked?.id ? `r:${ asked.id }` : 'filter:unresolved');

    return;
  }
  if (key === 'verdict') {
    jumpToKey('your-review');

    return;
  }
  if (key === 'since-review') {
    // The code since your review, in view and focused (the PM, round 4): the range preset, else your review.
    if (sinceReview.value?.shas?.length) {
      selectSinceReview();
      nextTick(() => setTimeout(() => {
        const files = elOf(rootEl.value)?.querySelector?.('[aria-label="Files changed"]') as HTMLElement | null;

        files?.setAttribute('tabindex', files.getAttribute('tabindex') || '-1');
        files?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        files?.focus({ preventScroll: true });
      }, 300));

      return;
    }
    if (!detail.value && retries < 15) {
      retries += 1;
      setTimeout(() => jumpToKey(key), 400);

      return;
    }
    const me = viewerLogin();
    const mine = reviewList.value.filter((r: Json) => !!me && r.author === me).pop();

    jumpToKey(mine?.id ? `r:${ mine.id }` : 'filter:since-review');

    return;
  }
  const HEADER: Record<string, string> = {
    summary: 'Description', checklist: 'Description', reviewers: 'Reviewers', approvals: 'Reviewers', mergeability: 'Reviewers',
  };

  if (HEADER[key]) {
    tab.value = 'conversation';
    nextTick(() => setTimeout(() => {
      const target = elOf(rootEl.value)?.querySelector?.(`[aria-label="${ HEADER[key] }"]`) as HTMLElement | null;

      if (target) {
        target.setAttribute('tabindex', target.getAttribute('tabindex') || '-1');
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.focus({ preventScroll: true });
      }
    }));

    return;
  }
  // ── end of the deep links ──
  tab.value = 'conversation';
  currentKey.value = key;
  landOn(key);
}

/**
 * Bring an anchor into view and give it the cursor. The conversation draws after the PR's read, and its
 * pictures load after that and push what is below them down: so it waits for the anchor (Next up's focus
 * targets, 2026-11-27), and lands once more when the layout has settled.
 */
function landOn(key: string, tries = 0) {
  nextTick(() => setTimeout(() => {
    const scroller = elOf(convEl.value);
    const target = scroller?.querySelector?.(`[data-anchor="${ key }"]`) as HTMLElement | null;

    if (target) {
      target.scrollIntoView({ behavior: tries ? 'auto' : 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
      if (tries < 2 && !interacted) {
        setTimeout(() => landOn(key, 2), 1200);
      }
    } else if (tries < 15 && !unmounted && currentKey.value === key) {
      landOn(key, tries + 1);
    }
  }, tries ? 300 : 0));
}

function reopen(d: Json) {
  if (/^\d+$/.test(d.key)) {
    if (!openDiscussions.has(Number(d.key))) {
      const c = localComments.value.find((x) => x.id === Number(d.key));

      if (c) {
        if (d.conversation && !discussionSessions.get(c.id)) {
          discussionSessions.set(c.id, d.conversation);
          discussionMade.set(c.id, c.created_at || '');
        }
        discuss(c);
      }
    }
  } else if (!threadDiscussing[d.key]) {
    setThreadDiscussing(d.key, true);
  }
  jumpToKey(d.anchor);
}

/** A thread's place in Files changed: its file opened and the thread brought into view. */
function threadInDiff(c: Json) {
  tab.value = 'files';
  nextTick(() => scrollToComment(c.path, {
    key: `g${ c.id }`, line: c.line, side: 'RIGHT', tone: 'github', preview: '', ghId: Number(c.id),
  }));
}

function localInDiff(c: LocalComment) {
  tab.value = 'files';
  nextTick(() => scrollToComment(c.path, {
    key: `l${ c.id }`, line: c.line, side: c.side || 'RIGHT', tone: c.status === 'approved' ? 'approved' : 'pending', preview: '', localId: c.id,
  }));
}

/**
 * The lines a comment of yours is on, with a few either side, for where it is listed away from the
 * diff: what it says is about these lines, and without them it is a sentence about nothing.
 */
function linesAround(c: LocalComment): Json[] {
  if (!c.path || c.line == null) {
    return [];
  }
  const fv = fileViewByPath.value.get(c.path);
  const rows = (fv?.rows || []).map((rv) => rv.row).filter((r) => r.type !== 'expand' && r.type !== 'hunk');
  const side = c.side || 'RIGHT';
  const at = rows.findIndex((r) => (side === 'LEFT' ? r.oldN : r.newN) === c.line);

  if (at < 0) {
    return [];
  }
  const from = Math.max(0, at - 3 - Math.max(0, (c.line || 0) - (c.start_line || c.line || 0)));

  return rows.slice(from, at + 3).map((r) => ({ ...codeLine(r), marked: (side === 'LEFT' ? r.oldN : r.newN) === c.line }));
}

/** What a comment of yours is called where it is listed: the review's summary, or its line. */
function localWhere(c: LocalComment): string {
  if (!c.path) {
    return 'Review summary';
  }

  return `${ c.path }${ c.line ? `:${ c.start_line ? `${ c.start_line }-` : '' }${ c.line }` : '' }`;
}

/**
 * A discussion put back with the view - after a reload, or open on another device - does not take the
 * cursor: only one opened by a press here does (`raised`). Each asks for it as it mounts (chat-focus.ts),
 * and its pane can draw seconds later and take it then; so the asks of the ones put back are spent here,
 * and if one has already taken the cursor it goes back to the view, so J and K work without a click.
 * Never once the person has pressed or typed anything since the view opened.
 */
let interacted = false;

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
 * The keyboard: J and K walk the index as it is filtered, N goes to the next open thread and P to the
 * next thing of yours not sent, and in Files changed the brackets go file to file. Never while
 * something is being typed, and never with a modifier held, which is somebody else's shortcut.
 */
function onKey(event: KeyboardEvent) {
  const el = event.target as HTMLElement | null;

  noteInteraction();
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !el || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
    return;
  }
  const walk = (list: Json[], step: number) => {
    const next = stepEntry(list, currentKey.value, step);

    if (next) {
      event.preventDefault();
      jumpToKey(next.key);
    }
  };

  if (event.key === 'j' || event.key === 'k') {
    walk(filterEntries(entries.value, indexFilter.value), event.key === 'j' ? 1 : -1);
  } else if (event.key === 'n') {
    walk(filterEntries(entries.value, 'unresolved'), 1);
  } else if (event.key === 'p') {
    walk(filterEntries(entries.value, 'pending'), 1);
  } else if ((event.key === ']' || event.key === '[') && tab.value === 'files') {
    event.preventDefault();
    stepFile(event.key === ']' ? 1 : -1);
  }
}

// ── The tabs ──
const checkList = computed(() => (runs.value ? checkRows(runs.value) : null));
// ── Next up's findings sheet (2026-11-27): four tabs over this view's own pieces, not a viewer of its own ──
const findingsLayout = computed(() => props.layout === 'findings');
/** The findings sheet's tab: each one is a place in the view below, set by applySheetTab. */
const sheetTab = ref<'findings' | 'comments' | 'code' | 'ci'>('findings');
/** Comments and Code: since your last review, or all of it. Since is the default when there was a review. */
const commentsSince = ref(true);
const codeSince = ref(true);
/** Checks' runs and the failing checks' details are read when CI is first pressed, not on open. */
const ciOpened = ref(false);

/** Whether Checks' own reads may run now: always in the full view; in the findings sheet once CI was pressed. */
function ciWanted(): boolean {
  return !findingsLayout.value || ciOpened.value;
}

const sinceCount = computed(() => filterEntries(entries.value, 'since-review', sinceReview.value).length);

// ── Next up's findings sheet: its panels name the sheet's own tab, so every aria-labelledby and aria-controls resolves ──
function panelId(view: string): string {
  return findingsLayout.value ? `pr-sheet-${ sheetTab.value }` : `pr-view-${ view }`;
}

function panelLabel(view: string): string {
  return findingsLayout.value ? `pr-sheet-tab-${ sheetTab.value }` : `pr-view-tab-${ view }`;
}
// ── end of the findings sheet's panel names ──

const sheetTabs = computed(() => {
  const d = detail.value;
  const ci = d?.meta?.ci || {};
  const toGo = openComments.value.filter((c) => c.status !== 'approved').length;
  const since = sinceReview.value;

  // A count only when it asks for something (findings.md): to go, new since your review, failing.
  const fresh = since ? filterEntries(entries.value, 'since-review', since).length : 0;

  return [
    {
      id: 'findings', label: 'Findings', count: toGo ? `${ toGo } to go` : (openComments.value.length ? '✓' : ''), tone: toGo ? 'attention' : 'done',
    },
    { id: 'comments', label: 'Comments', count: fresh ? `${ fresh } new` : '' },
    { id: 'code', label: 'Code', count: since?.shas?.length ? `${ since.shas.length } new` : '' },
    {
      id: 'ci', label: 'CI', count: ci.failing ? `${ ci.failing } failing` : '', tone: ci.failing ? 'error' : '', title: ci.failing ? `${ ci.failing } failing` : '',
    },
  ];
});

/** Put the view where the sheet's tab says: the index's filter, the range, or Checks. */
function applySheetTab() {
  const since = sinceReview.value;

  if (sheetTab.value === 'findings') {
    tab.value = 'conversation';
    indexFilter.value = 'pending';
    openFindings();
  } else if (sheetTab.value === 'comments') {
    tab.value = 'conversation';
    indexFilter.value = since && commentsSince.value ? 'since-review' : 'all';
  } else if (sheetTab.value === 'code') {
    if (since && codeSince.value && since.shas.length) {
      selectSinceReview();
    } else {
      selectAllCommits();
      tab.value = 'files';
    }
  } else {
    if (!ciOpened.value) {
      ciOpened.value = true;
      readExtras();
      if (detail.value?.meta?.ci?.failing && !failures.value) {
        ciFailures(number.value, repo.value).then((got) => {
          failures.value = got;
        }).catch(() => {});
      }
    }
    tab.value = 'checks';
    openFirstFailingCheck();
  }
}

/** A sheet tab pressed, or a segment: Since your review or All. */
function pickSheetTab(id: string) {
  sheetTab.value = id as typeof sheetTab.value;
  applySheetTab();
}

function pickSince(which: 'comments' | 'code', since: boolean) {
  if (which === 'comments') {
    commentsSince.value = since;
  } else {
    codeSince.value = since;
  }
  applySheetTab();
}

// A deep link that moves the view (`tab:checks`, a thread) moves the sheet's tab with it.
watch(tab, (now) => {
  if (!findingsLayout.value) {
    return;
  }
  const want = { checks: 'ci', files: 'code', commits: 'code' }[now as string] || (sheetTab.value === 'comments' ? 'comments' : 'findings');

  if (want !== sheetTab.value) {
    sheetTab.value = want as typeof sheetTab.value;
    if (want === 'ci' && !ciOpened.value) {
      applySheetTab();
    }
  }
});

// One finding at a time (the designer's findings.md, 2026-11-27): the decision per finding is post it as
// written, change it, or drop it, then post the review with a verdict. Mark good is the dev-api PUT
// (toggleApprove) and Discard the dev-api delete; neither writes to GitHub.
const FINDING_MORE = [
  { id: 'discard', label: 'Discard', icon: 'icon-trash' }, { id: 'discuss', label: 'Discuss', icon: 'icon-comment' }, { id: 'files', label: 'Open in Files', icon: 'icon-file' },
];
/** A phone: bare counts, 44px controls, and the verdict chosen when posting (findings.md §2). */
const sheetNarrow = ref(viewportIsNarrow());
const stopSheetNarrow = onNarrowChange((now) => {
  sheetNarrow.value = now;
});

onBeforeUnmount(stopSheetNarrow);
const findingAt = ref(0);
const findingEditing = ref(false);
const findingDraft = ref('');
const findingVerdict = ref('postComments');
/** "Marked good · Undo" and "Discarded · Undo": what the last press did, with its way back. */
const findingNote = ref<{ text: string; undo: () => void; key: number } | null>(null);
/** Findings discarded and not yet deleted: hidden at once, deleted when their Undo has gone. */
const hiddenFindings = ref<number[]>([]);
const pendingDiscards = new Map<number, ReturnType<typeof setTimeout>>();
const DISCARD_UNDO_MS = 6000;
const VERDICT_CHOICES = [
  { value: 'postComments', label: 'Comment' }, { value: 'shipWithComments', label: 'Approve' }, { value: 'requestChanges', label: 'Request changes' },
];

const findingList = computed(() => openComments.value.filter((c) => !hiddenFindings.value.includes(c.id)));
const findingsToGo = computed(() => findingList.value.filter((c) => c.status !== 'approved').length);
const finding = computed(() => findingList.value[Math.min(findingAt.value, findingList.value.length - 1)] || null);
const findingRows = computed(() => (finding.value ? linesAround(finding.value).slice(0, 6) : []));
/** The picker's rows: each finding's place, a check when it is marked good. */
const findingMenu = computed(() => findingList.value.map((c, i) => ({ id: String(i), label: `${ c.status === 'approved' ? '✓ ' : '' }${ localWhere(c) }` })));

/** The first finding not marked good, from `from` round the list; -1 when every one is. */
function firstUnmarked(from = 0): number {
  const list = findingList.value;

  for (let k = 0; k < list.length; k++) {
    const i = (from + k) % list.length;

    if (list[i].status !== 'approved') {
      return i;
    }
  }

  return -1;
}

function focusIn(selector: string) {
  nextTick(() => (elOf(rootEl.value)?.querySelector?.(selector) as HTMLElement | null)?.focus());
}

/** Show finding `i`, its Mark good focused. Navigation only. */
function showFinding(i: number) {
  findingAt.value = Math.max(0, Math.min(i, findingList.value.length - 1));
  findingEditing.value = false;
  focusIn('[data-testid="pr-finding-mark"]');
}

/** Opening the Findings tab: the first finding not marked good, or the post when none is left. */
function openFindings() {
  const i = firstUnmarked(0);

  if (i >= 0) {
    showFinding(i);
  } else {
    focusIn('[data-testid="pr-findings-post"]');
  }
}

/** Mark good (or Unmark): the PUT, then on to the next unmarked within 300ms, with an Undo. */
function markFinding() {
  const c = finding.value;

  if (!c) {
    return;
  }
  const marking = c.status !== 'approved';

  toggleApprove(c);
  if (!marking) {
    return;
  }
  findingNote.value = {
    text: 'Marked good',
    undo: () => {
      const now = findingList.value.find((x) => x.id === c.id);

      if (now && now.status === 'approved') {
        toggleApprove(now);
        showFinding(findingList.value.indexOf(now));
      }
    },
    key: Date.now(),
  };
  const next = firstUnmarked(findingAt.value + 1);

  setTimeout(() => (next >= 0 ? showFinding(next) : focusIn('[data-testid="pr-findings-post"]')), 150);
}

async function commitDiscard(c: LocalComment) {
  pendingDiscards.delete(c.id);
  try {
    await deleteComment(number.value, c.id, repo.value);
    localComments.value = localComments.value.filter((x) => x.id !== c.id);
  } catch (e: Json) {
    toast(`Discard failed: ${ e?.message || e }`, 'error');
  } finally {
    hiddenFindings.value = hiddenFindings.value.filter((id) => id !== c.id);
  }
}

/** Discard: asks first, hides it at once, and deletes it only once its Undo has passed. */
async function discardFinding() {
  const c = finding.value;

  if (!c || !await ask({
    title: 'Discard this finding?', message: 'It has not been posted, so it is only removed from here.', confirmLabel: 'Discard', danger: true,
  })) {
    return;
  }
  hiddenFindings.value = [...hiddenFindings.value, c.id];
  pendingDiscards.set(c.id, setTimeout(() => commitDiscard(c), DISCARD_UNDO_MS));
  findingNote.value = {
    text: 'Discarded',
    undo: () => {
      clearTimeout(pendingDiscards.get(c.id));
      pendingDiscards.delete(c.id);
      hiddenFindings.value = hiddenFindings.value.filter((id) => id !== c.id);
    },
    key: Date.now(),
  };
  const next = firstUnmarked(Math.min(findingAt.value, Math.max(0, findingList.value.length - 1)));

  showFinding(next >= 0 ? next : findingAt.value);
}

onBeforeUnmount(() => {
  // A discard whose Undo is still showing when the sheet closes is meant: it goes now.
  for (const [id, timer] of pendingDiscards) {
    clearTimeout(timer);
    const c = localComments.value.find((x) => x.id === id);

    if (c) {
      commitDiscard(c);
    }
  }
});

function editFinding() {
  findingDraft.value = finding.value?.body || '';
  findingEditing.value = true;
  focusIn('[data-testid="pr-finding-draft"] textarea');
}

async function saveFinding() {
  const c = finding.value;

  if (c) {
    await saveEdit(c, findingDraft.value);
  }
  findingEditing.value = false;
}

/** The finding's ⋯: Discard, Discuss, Open in Files. */
function findingMore(id: string) {
  const c = finding.value;

  if (!c) {
    return;
  }
  if (id === 'discard') {
    discardFinding();
  } else if (id === 'discuss') {
    raised[String(c.id)] = true;
    discuss(c);
  } else if (id === 'files') {
    pickSheetTab('code');
    localInDiff(c);
  }
}

/**
 * The footer's one primary, never disabled: while findings remain it goes to the next one, then it
 * posts. On a desktop the verdict is the footer's radios and a dialog confirms; on a phone the verdict
 * sheet is the confirmation (`verdict` given).
 */
const postingFindings = ref(false);
const verdictSheet = ref(false);

async function findingsPrimary(verdict = '') {
  if (findingsToGo.value) {
    openFindings();

    return;
  }
  if (postingFindings.value) {
    return;
  }
  const chosen = SUBMIT_VERDICTS.find((v) => v.id === (verdict || findingVerdict.value)) || SUBMIT_VERDICTS[0];
  const word = { COMMENT: 'Comment', APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes' }[chosen.event];

  if (!verdict && !await ask({
    title: `Post ${ /^[AEIOU]/.test(word) ? 'an' : 'a' } ${ word } review with ${ approvedCount.value } comment${ approvedCount.value === 1 ? '' : 's' } on #${ number.value }?`,
    message: 'Every finding marked good goes to GitHub as one review of yours. There is no unposting it.',
    confirmLabel: 'Post review',
  })) {
    return;
  }
  if (!await requireSetup(['github'], `Posting your review of #${ number.value } posts it on GitHub as you.`)) {
    return;
  }
  postingFindings.value = true;
  try {
    const r = await submitReview(number.value, repo.value, chosen.event as 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES', '');

    emit('done', `Review posted on #${ number.value }: ${ r.posted } comment${ r.posted === 1 ? '' : 's' }.`);
    await load();
  } catch (e: Json) {
    toast(`Posting the review failed: ${ e?.message || e }`, 'error');
  } finally {
    postingFindings.value = false;
  }
}

// What the sheet's header ⋯ opens (the host's menu calls these): the PR's facts, its description, the agent.
const detailsOpen = ref(false);
const prFacts = computed(() => {
  const m = detail.value?.meta || {};

  return [
    { k: 'Branches', v: `${ m.headRef || '' } → ${ m.baseRef || '' }` },
    { k: 'Changes', v: `+${ m.additions ?? 0 } −${ m.deletions ?? 0 } in ${ m.changedFiles ?? (detail.value?.files || []).length } files` },
    ...(checklistDone.value?.total ? [{ k: 'Checklist', v: `${ checklistDone.value.ticked } of ${ checklistDone.value.total }` }] : []),
    { k: 'Reviewers', v: reviewerRows.value.map((r: Json) => `${ r.login } (${ r.label })`).join(', ') || 'Nobody asked' },
    { k: 'Merge', v: merge.value?.label || '' },
  ].filter((f) => f.v);
});

function openDetails() {
  detailsOpen.value = true;
}

function openDescription() {
  pickSheetTab('comments');
  commentsSince.value = false;
  applySheetTab();
  nextTick(() => jumpToKey('summary'));
}

function showAgent() {
  if (runActive.value || runIdle.value || reviewLive.value) {
    startReview();
  }
}

defineExpose({ openDetails, openDescription, showAgent });
// ── end of Next up's findings sheet ──

const tabs = computed(() => {
  const d = detail.value;
  const ci = d?.meta?.ci || {};
  const unresolved = filterEntries(entries.value, 'unresolved').length;
  const pending = filterEntries(entries.value, 'pending').length;

  return [
    {
      id: 'conversation', label: 'Conversation', count: entries.value.length, tone: pending ? 'attention' : '', title: `${ unresolved } unresolved, ${ pending } of yours not on GitHub yet`,
    },
    { id: 'commits', label: 'Commits', count: (d?.commits || []).length },
    {
      id: 'checks', label: 'Checks', count: ci.total ?? '', tone: ci.failing ? 'error' : ci.pending ? 'attention' : ci.total ? 'done' : '', title: ci.failing ? `${ ci.failing } failing` : ci.pending ? `${ ci.pending } running` : '',
    },
    { id: 'files', label: 'Files changed', short: 'Files', count: (d?.files || []).length },
  ];
});

watch(tab, () => {
  persistUiState();
  nextTick(restoreScroll);
});
watch([indexFilter, currentKey], () => persistUiState());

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
function focusFailing(id: string, tries = 0) {
  nextTick(() => setTimeout(() => {
    const button = elOf(rootEl.value)?.querySelector?.(`[data-check-id="${ id }"]`) as HTMLElement | null;

    if (button) {
      button.scrollIntoView({ behavior: 'smooth', block: 'center' });
      button.focus({ preventScroll: true });
    } else if (tries < 15 && !unmounted) {
      focusFailing(id, tries + 1);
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
  <!-- The findings sheet: no bottom padding, so its pinned footer meets the sheet's bottom edge (findings.md §2). -->
  <Box
    ref="rootEl"
    pad="4"
    :flush-bottom="findingsLayout"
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
      <Row
        v-else-if="resolving"
        gap="2"
        align="center"
      >
        <UiSpinner size="sm" />
        <UiText tone="muted">
          Looking up the pull request…
        </UiText>
      </Row>
      <template v-else>
        <!--
          Next up's findings sheet (2026-11-27, the person: "Findings is also super noisy"): only what the
          decision needs. One slim line in place of the PR's facts card: the findings left, and CI when failing.
        -->
        <Row
          v-if="findingsLayout && detail"
          gap="2"
          align="center"
          wrap
          data-testid="pr-findings-line"
        >
          <UiText size="sm">
            {{ openComments.length }} finding{{ openComments.length === 1 ? '' : 's' }} · {{ openComments.filter((c) => c.status !== 'approved').length }} to go
          </UiText>
          <UiButton
            v-if="detail.meta?.ci?.failing"
            variant="link"
            data-testid="pr-findings-ci"
            @click="pickSheetTab('ci')"
          >
            CI failing
          </UiButton>
        </Row>
        <!--
          ── workspace design ── What the pull request is and what can be decided, in the dialog's own header
          (UiModalHead): "#19204 <title>" and its state as the title, the decisions before ×. On a phone the
          decisions are the sheet's pinned footer instead.
        -->
        <UiModalHead
          v-if="!findingsLayout"
          :label="`Pull request #${ number }${ detail ? `: ${ detail.meta.title }` : '' }`"
          :footer="sheetNarrow && !!detail"
        >
          <template #title>
            <UiText
              truncate
              :title="detail ? `#${ number } ${ detail.meta.title }` : ''"
            >
              {{ sheetNarrow ? '' : `#${ number } ` }}{{ detail?.meta.title || 'Loading…' }}
            </UiText>
            <UiBadge
              v-if="detail"
              size="sm"
              :tone="stateTone"
            >
              {{ state.label }}
            </UiBadge>
            <UiBadge
              v-if="detail?.meta.approved"
              size="sm"
              tone="done"
              title="Approved, with no outstanding changes requested"
            >
              approved
            </UiBadge>
          </template>
          <template #subtitle>
            {{ sheetNarrow ? `#${ number } · ${ workspace.name }` : '' }}
          </template>
          <template #head>
            <template v-if="detail && !sheetNarrow">
              <UiLinkAction :href="detail.meta.url">
                Open
              </UiLinkAction>
              <UiButton
                v-if="pendingCount && openComments.length > 1"
                variant="secondary"
                title="Mark every pending comment good"
                @click="approveAll"
              >
                Mark all good
              </UiButton>
              <UiButton
                v-if="prLead === 'submit'"
                variant="primary"
                :disabled="submitting"
                data-testid="pr-submit"
                @click="doSubmit"
              >
                {{ submitting ? 'Posting…' : `Submit ${ approvedCount } to GitHub` }}
              </UiButton>
              <UiButton
                v-if="prLead === 'merge'"
                variant="primary"
                :disabled="merging || !!mergeBlocker"
                :title="mergeBlocker || 'Squash and merge this approved pull request'"
                @click="doMerge"
              >
                {{ merging ? 'Merging…' : (mergeBlocker ? 'Waiting for CI' : 'Squash and merge') }}
              </UiButton>
              <UiButton
                v-if="detail.meta.state === 'OPEN' && !detail.meta.approved"
                variant="secondary"
                :aria-expanded="shipOpen ? 'true' : 'false'"
                title="Approve this pull request now (pending comments are discarded)"
                @click="shipOpen = !shipOpen"
              >
                Ship it
              </UiButton>
              <UiButton
                v-if="runActive || runIdle"
                variant="secondary"
                title="Stop the agent and all of its subagents"
                @click="cancelRun"
              >
                Stop the agent
              </UiButton>
              <!-- The stage's own decision is filled: posting, else merging, else the agent's review. -->
              <UiButton
                :variant="prLead ? 'secondary' : 'primary'"
                :disabled="startingReview"
                data-testid="pr-review-agent"
                @click="startReview()"
              >
                {{ startingReview ? 'Starting…' : (runActive || runIdle || reviewLive ? (showReviewPanel ? 'Hide the agent' : 'Show the agent') : 'Review') }}
              </UiButton>
            </template>
          </template>
          <template #footer>
            <Row
              v-if="detail && sheetNarrow"
              gap="3"
              fill
            >
              <UiButton
                v-if="prLead === 'submit'"
                variant="primary"
                size="large"
                min-width="100%"
                :disabled="submitting"
                @click="doSubmit"
              >
                {{ submitting ? 'Posting…' : `Submit ${ approvedCount } to GitHub` }}
              </UiButton>
              <UiButton
                v-else-if="prLead === 'merge'"
                variant="primary"
                size="large"
                min-width="100%"
                :disabled="merging || !!mergeBlocker"
                @click="doMerge"
              >
                {{ merging ? 'Merging…' : (mergeBlocker ? 'Waiting for CI' : 'Squash and merge') }}
              </UiButton>
              <UiButton
                v-else
                variant="primary"
                size="large"
                min-width="100%"
                :disabled="startingReview"
                @click="startReview()"
              >
                {{ startingReview ? 'Starting…' : (runActive || runIdle || reviewLive ? (showReviewPanel ? 'Hide the agent' : 'Show the agent') : 'Review') }}
              </UiButton>
            </Row>
          </template>
        </UiModalHead>
        <!-- The facts, and what blocks or waits: in the header's column; on a phone, behind Details. -->
        <component
          :is="sheetNarrow ? UiDisclosure : Stack"
          v-if="!findingsLayout && detail"
          gap="1"
          data-testid="pr-facts"
        >
          <template
            v-if="sheetNarrow"
            #summary
          >
            Details
          </template>
          <Stack gap="1">
            <UiFacts
              layout="strip"
              :rows="prStripFacts"
            >
              <template #value:branches>
                <UiCode>{{ detail.meta.headRef }}</UiCode> → <UiCode>{{ detail.meta.baseRef }}</UiCode>
              </template>
              <template #value:changes>
                <UiText
                  tone="done"
                  mono
                >
                  +{{ detail.meta.additions }}
                </UiText>
                <UiText
                  tone="error"
                  mono
                >
                  −{{ detail.meta.deletions }}
                </UiText>
              </template>
              <template #value:closes>
                <UiLink
                  v-for="ref in linkedIssues"
                  :key="`${ ref.repo }#${ ref.number }`"
                  :href="`https://github.com/${ ref.repo }/issues/${ ref.number }`"
                  title="The issue this closes when it merges"
                >
                  {{ ref.repo === repo ? '' : ref.repo }}#{{ ref.number }}
                </UiLink>
              </template>
              <template #value:milestone>
                <UiLink :href="ghMeta.milestone.url">
                  {{ ghMeta.milestone.title }}
                </UiLink>
              </template>
              <template #value:reviewers>
                <template
                  v-for="(r, n) in reviewerRows"
                  :key="r.login"
                >
                  <UiLink
                    v-if="r.state !== 'REQUESTED'"
                    :href="`https://github.com/${ r.login }`"
                    :title="`${ r.login }: ${ r.label }${ r.requested ? ', and asked to review again' : '' } — their reviews, whole`"
                    :aria-label="`${ r.login } ${ r.label }: read their reviews and the threads they left`"
                    @click.prevent="reviewOf = r"
                  >
                    {{ r.login }}
                  </UiLink>
                  <UiText v-else>
                    {{ r.login }}
                  </UiText>
                  <UiText tone="muted">
                    ({{ r.label }}){{ n < reviewerRows.length - 1 ? ', ' : '' }}
                  </UiText>
                </template>
              </template>
            </UiFacts>
            <!-- The state line: only when something blocks or waits. A sentence lives here, never in a badge. -->
            <Row
              v-if="prStateShown"
              gap="2"
              align="center"
              wrap
              role="status"
              data-testid="pr-state-line"
            >
              <template v-if="merge && merge.tone !== 'done'">
                <UiDot :tone="merge.tone === 'error' ? 'error' : merge.tone === 'attention' ? 'attention' : 'muted'" />
                <UiText
                  size="sm"
                  weight="semibold"
                  :tone="merge.tone === 'error' ? 'error' : merge.tone === 'attention' ? 'attention' : 'muted'"
                >
                  {{ merge.label }}
                </UiText>
              </template>
              <UiLink
                v-if="detail.meta.ci && (detail.meta.ci.failing || detail.meta.ci.pending)"
                :href="`${ detail.meta.url }/checks`"
                title="The checks, and what failed"
                @click.prevent="openChecksTab"
              >
                <UiText size="sm">
                  {{ detail.meta.ci.failing ? `${ detail.meta.ci.failing } check${ detail.meta.ci.failing === 1 ? '' : 's' } failing` : `${ detail.meta.ci.pending } check${ detail.meta.ci.pending === 1 ? '' : 's' } running` }}
                </UiText>
              </UiLink>
              <UiText
                v-if="drafts.length"
                size="sm"
              >
                · {{ drafts.length }} drafted repl{{ drafts.length === 1 ? 'y' : 'ies' }}, {{ draftsGood }} good
              </UiText>
              <UiText
                v-if="openComments.length"
                size="sm"
              >
                · {{ approvedCount }}/{{ openComments.length }} of your comments marked good
              </UiText>
              <UiText
                v-if="pendingOnGithub"
                size="sm"
                tone="muted"
                title="In a review of yours on GitHub that you have not submitted: only you can see them"
              >
                · {{ pendingOnGithub }} pending on GitHub
              </UiText>
              <UiText
                v-if="submittedComments.length"
                size="sm"
                tone="muted"
              >
                · {{ submittedComments.length }} already submitted
              </UiText>
              <UiText
                v-if="runLabel"
                size="sm"
                :tone="run?.state === 'failed' ? 'error' : runActive ? 'working' : 'muted'"
                :title="run?.note || ''"
              >
                · {{ runLabel }}
              </UiText>
            </Row>
          </Stack>
        </component>

        <Box
          v-if="shipOpen"
          pad="3"
          tone="raised"
          bordered
          radius="card"
          :shrink="false"
        >
          <Stack gap="2">
            <UiTextarea
              v-model="shipBody"
              v-grow
              aria-label="A comment to go with the approval"
              placeholder="Optional comment to go with the approval…"
            />
            <Row
              gap="2"
              align="center"
              justify="end"
              wrap
            >
              <UiText
                v-if="openComments.length"
                size="xs"
                tone="attention"
              >
                {{ openComments.length }} pending comment{{ openComments.length === 1 ? '' : 's' }} will be discarded.
              </UiText>
              <UiButton
                size="xs"
                @click="shipOpen = false"
              >
                Cancel
              </UiButton>
              <UiButton
                size="xs"
                variant="primary"
                :disabled="shipping"
                @click="shipIt"
              >
                {{ shipping ? 'Approving…' : 'Approve & submit' }}
              </UiButton>
            </Row>
          </Stack>
        </Box>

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
          v-if="showReviewPanel && reviewSession"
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
                tone="muted"
                truncate
              >
                PR #{{ number }} — files pending comments as it works · conversation {{ reviewSession }} in {{ workspace.name }}
              </UiText>
              <Spacer />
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

        <UiBanner
          v-if="error"
          color="error"
          :label="error"
        />
        <Row
          v-else-if="loading && !detail"
          gap="2"
          align="center"
        >
          <UiSpinner size="sm" />
          <UiText tone="muted">
            Loading PR #{{ number }}…
          </UiText>
        </Row>

        <UiTabBar
          v-if="detail && !findingsLayout"
          v-model="tab"
          :tabs="tabs"
          aria-label="Views of the pull request"
          id-prefix="pr-view"
        />
        <!-- Next up's findings sheet (2026-11-27): Findings, Comments, Code and CI over the same views below. -->
        <template v-if="detail && findingsLayout">
          <UiTabBar
            size="sm"
            :model-value="sheetTab"
            :tabs="sheetTabs"
            aria-label="What this review needs"
            id-prefix="pr-sheet"
            data-testid="pr-sheet-tabs"
            @update:model-value="pickSheetTab"
          />
          <Row
            v-if="sinceReview && (sheetTab === 'comments' || sheetTab === 'code')"
            gap="2"
            wrap
            role="group"
            :aria-label="sheetTab === 'comments' ? 'Which comments' : 'Which changes'"
          >
            <UiChip
              size="xs"
              :selected="sheetTab === 'comments' ? commentsSince : codeSince"
              :aria-pressed="(sheetTab === 'comments' ? commentsSince : codeSince) ? 'true' : 'false'"
              :data-testid="`pr-sheet-${ sheetTab }-since`"
              @click="pickSince(sheetTab, true)"
            >
              Since your review · {{ sheetTab === 'comments' ? sinceCount : `${ sinceReview.shas.length } commit${ sinceReview.shas.length === 1 ? '' : 's' }` }}
            </UiChip>
            <UiChip
              size="xs"
              :selected="!(sheetTab === 'comments' ? commentsSince : codeSince)"
              :aria-pressed="(sheetTab === 'comments' ? commentsSince : codeSince) ? 'false' : 'true'"
              :data-testid="`pr-sheet-${ sheetTab }-all`"
              @click="pickSince(sheetTab, false)"
            >
              All · {{ sheetTab === 'comments' ? entries.length : `${ (detail.files || []).length } files` }}
            </UiChip>
          </Row>
        </template>

        <!-- ── Conversation: the index beside everything said, in order ── -->
        <SplitLayout
          v-if="detail && tab === 'conversation'"
          :id="panelId('conversation')"
          role="tabpanel"
          :aria-labelledby="panelLabel('conversation')"
          :side-width="findingsLayout ? '0px' : '280px'"
          gap="4"
          fill
        >
          <template #side>
            <!-- The findings sheet's Findings tab is the findings alone; its tabs and segments cover the index's filters. -->
            <!-- ── workspace design ── the index on the header's left edge, not a box of its own. -->
            <Box
              v-if="!findingsLayout"
              as="nav"
              aria-label="Comments index"
              scroll="y"
              fill
            >
              <PrIndex
                v-model:filter="indexFilter"
                :compact="findingsLayout"
                :since="sinceReview"
                :entries="entries"
                :current="currentKey"
                :discussions="discussions"
                @pick="jumpToKey($event.key)"
                @reopen="reopen"
              />
            </Box>
          </template>

          <!-- ── workspace design ── the entries' text 16 past the index (gap 10, then 6 of its own). -->
          <Box
            ref="convEl"
            scroll="y"
            pad="3"
            flush-top
            fill
            @scroll.passive="noteScroll('conversation', $event)"
          >
            <Stack gap="4">
              <!-- In the findings sheet the description is under Comments; Findings opens on the findings (2026-11-27). -->
              <Box
                v-if="!(findingsLayout && sheetTab === 'findings')"
                as="article"
                aria-label="Description"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText
                      size="sm"
                      weight="semibold"
                    >
                      {{ detail.meta.author }}
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      opened this pull request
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
                    size="lg"
                    @click="emit('body-click', $event, description)"
                    @keydown.enter="emit('shot', $event)"
                  />
                </Stack>
              </Box>

              <Box
                v-if="reviewers && !findingsLayout"
                as="section"
                pad="3"
                tone="raised"
                bordered
                radius="card"
                aria-label="Review requests"
              >
                <Stack gap="3">
                  <Reviewers
                    :repo="reviewers.repo"
                    :pr="reviewers.pr"
                    :asked="reviewers.asked"
                    :approved="reviewers.approved"
                    :reviewed="reviewerRows.filter((r) => r.state === 'CHANGES_REQUESTED' || r.state === 'COMMENTED').map((r) => ({ who: r.login, state: r.state }))"
                    :suggested="reviewers.suggested"
                    :author="reviewers.author"
                    @changed="reviewersChanged"
                    @error="reviewerError = $event"
                  />
                  <Row
                    v-if="reviewers.draft"
                    gap="3"
                    align="center"
                    wrap
                  >
                    <UiButton
                      size="small"
                      variant="primary"
                      :disabled="readying"
                      @click="readyForReview"
                    >
                      {{ readying ? 'Marking…' : 'Ready for review' }}
                    </UiButton>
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
              </Box>

              <!-- What is yours and not on GitHub yet: the review you are writing, and the replies drafted for you. -->
              <!-- Next up's findings view (findings.md, 2026-11-27): one finding at a time, and what to do with it. -->
              <Stack
                v-if="findingsLayout && sheetTab === 'findings'"
                gap="3"
                data-testid="pr-finding-view"
              >
                <Row
                  gap="2"
                  align="center"
                  data-testid="pr-finding-status"
                >
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ finding ? (sheetNarrow ? `${ findingAt + 1 } of ${ findingList.length } · ${ approvedCount } good` : `Finding ${ findingAt + 1 } of ${ findingList.length } · ${ approvedCount } marked good`) : 'No findings left to go through.' }}
                  </UiText>
                  <Spacer />
                  <template v-if="findingList.length > 1">
                    <UiIconButton
                      icon="icon-chevron-left"
                      :size="sheetNarrow ? 'md' : 'sm'"
                      aria-label="Previous finding"
                      data-testid="pr-finding-prev"
                      @click="showFinding(findingAt ? findingAt - 1 : findingList.length - 1)"
                    />
                    <UiMenu
                      v-if="!sheetNarrow"
                      :items="findingMenu"
                      :value="String(findingAt)"
                      @select="showFinding(Number($event))"
                    >
                      <template #toggle="{ open, toggle }">
                        <UiButton
                          variant="secondary"
                          size="small"
                          aria-haspopup="menu"
                          :aria-expanded="open ? 'true' : 'false'"
                          data-testid="pr-finding-picker"
                          @click="toggle"
                        >
                          {{ findingAt + 1 }} of {{ findingList.length }} ▾
                        </UiButton>
                      </template>
                    </UiMenu>
                    <UiIconButton
                      icon="icon-chevron-right"
                      :size="sheetNarrow ? 'md' : 'sm'"
                      aria-label="Next finding"
                      data-testid="pr-finding-next"
                      @click="showFinding((findingAt + 1) % findingList.length)"
                    />
                  </template>
                </Row>
                <template v-if="finding">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiPath
                      :path="localWhere(finding)"
                      mono
                      size="sm"
                    />
                    <UiBadge
                      v-if="finding.status === 'approved'"
                      tone="done"
                    >
                      Good
                    </UiBadge>
                  </Row>
                  <UiCodeLines
                    v-if="findingRows.length"
                    :rows="findingRows"
                    :label="localWhere(finding)"
                    data-testid="pr-finding-code"
                  />
                  <Box
                    v-if="!findingEditing"
                    max-width="720px"
                    data-testid="pr-finding-body"
                  >
                    <UiRichText :html="bodyHtml(finding.body)" />
                  </Box>
                  <Stack
                    v-else
                    gap="2"
                    data-testid="pr-finding-draft"
                  >
                    <UiTextarea
                      v-model="findingDraft"
                      v-grow
                      aria-label="Edit this finding"
                      @keydown.esc.prevent="findingEditing = false"
                    />
                    <Row gap="2">
                      <UiButton
                        variant="primary"
                        @click="saveFinding"
                      >
                        Save
                      </UiButton>
                      <UiButton
                        variant="tertiary"
                        @click="findingEditing = false"
                      >
                        Cancel
                      </UiButton>
                    </Row>
                  </Stack>
                  <Row
                    v-if="!findingEditing"
                    gap="2"
                    align="center"
                  >
                    <UiButton
                      variant="primary"
                      data-testid="pr-finding-mark"
                      @click="markFinding"
                    >
                      {{ finding.status === 'approved' ? 'Unmark' : '✓ Mark good' }}
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      data-testid="pr-finding-edit"
                      @click="editFinding"
                    >
                      Edit
                    </UiButton>
                    <UiMenu
                      :items="FINDING_MORE"
                      value=""
                      @select="findingMore"
                    >
                      <template #toggle="{ open, toggle }">
                        <UiIconButton
                          icon="icon-actions"
                          aria-label="More for this finding"
                          aria-haspopup="menu"
                          :aria-expanded="open ? 'true' : 'false'"
                          data-testid="pr-finding-more"
                          @click="toggle"
                        />
                      </template>
                    </UiMenu>
                  </Row>
                  <CommentDiscussion
                    v-if="openDiscussions.has(finding.id)"
                    :pr="number"
                    :repo="repo"
                    :workspace="workspace.name"
                    :comment="finding"
                    :session="discussionSessions.get(finding.id) || ''"
                    :initial-message="discussionSeeds.get(finding.id) || ''"
                    :raise="!!raised[String(finding.id)]"
                    @session="(s) => { rememberDiscussion(finding.id, s); readConversations(); }"
                    @close="closeDiscussion(finding.id)"
                  />
                </template>
                <UiToast
                  v-if="findingNote"
                  :key="findingNote.key"
                  data-testid="pr-finding-toast"
                  @close="findingNote = null"
                >
                  <Row
                    gap="3"
                    align="center"
                  >
                    <UiText>{{ findingNote.text }}</UiText>
                    <UiButton
                      variant="link"
                      data-testid="pr-finding-undo"
                      @click="findingNote.undo(); findingNote = null"
                    >
                      Undo
                    </UiButton>
                  </Row>
                </UiToast>
              </Stack>

              <Box
                v-if="!findingsLayout"
                as="section"
                pad="3"
                tone="raised"
                bordered
                radius="card"
                aria-label="Your review, not submitted yet"
                data-anchor="your-review"
              >
                <Stack gap="3">
                  <Row
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText weight="semibold">
                      Your review
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ openComments.length ? `${ openComments.length } comment${ openComments.length === 1 ? '' : 's' } not on GitHub yet; they go together as one review once each is marked good.` : 'Nothing of yours is waiting to be submitted.' }}
                    </UiText>
                    <Spacer />
                    <!-- Next up's findings modal (2026-11-27): the rail's three verdicts, not COMMENT only. -->
                    <SplitButton
                      v-if="canSubmit && !findingsLayout"
                      :options="SUBMIT_VERDICTS"
                      value="postComments"
                      :label="`Submit ${ approvedCount } to GitHub`"
                      :disabled="submitting"
                      variant="primary"
                      data-testid="pr-submit-verdicts"
                      @pick="doSubmit"
                    >
                      {{ submitting ? 'Posting…' : `Submit ${ approvedCount } to GitHub` }}
                    </SplitButton>
                  </Row>
                  <LocalComment
                    v-for="c in openComments"
                    :key="c.id"
                    :comment="c"
                    :where="localWhere(c)"
                    :pr="number"
                    :repo="repo"
                    :workspace="workspace.name"
                    :discussing="openDiscussions.has(c.id)"
                    :session="discussionSessions.get(c.id) || ''"
                    :seed="discussionSeeds.get(c.id) || ''"
                    :raise="!!raised[String(c.id)]"
                    :selected="currentKey === `l:${ c.id }`"
                    :discussable="!orphanedComments.includes(c)"
                    :in-diff="!!c.path && !orphanedComments.includes(c)"
                    :lines="linesAround(c)"
                    :data-anchor="`l:${ c.id }`"
                    tabindex="-1"
                    @approve="toggleApprove(c)"
                    @save="(body) => saveEdit(c, body)"
                    @delete="removeComment(c)"
                    @discuss="raised[String(c.id)] = true; discuss(c)"
                    @session="(s) => { rememberDiscussion(c.id, s); readConversations(); }"
                    @close-discussion="closeDiscussion(c.id)"
                    @remove-attachment="removeAttachment(c, $event)"
                    @shot="emit('shot', $event)"
                    @in-diff="localInDiff(c)"
                  />
                  <UiText
                    v-if="orphanedComments.length"
                    size="xs"
                    tone="muted"
                  >
                    {{ orphanedComments.length }} of these name{{ orphanedComments.length === 1 ? 's' : '' }} a file this diff does not have: edit the path, or delete {{ orphanedComments.length === 1 ? 'it' : 'them' }}.
                  </UiText>
                  <Stack
                    v-if="!prLevelComments.length"
                    gap="2"
                  >
                    <UiTextarea
                      v-model="prLevelDraft"
                      v-grow
                      :rows="2"
                      aria-label="A comment for the review as a whole"
                      placeholder="Context for the whole PR — testing notes, what the recordings show, anything that isn't a change request. It becomes the top of your review."
                    />
                    <Row>
                      <UiButton
                        size="small"
                        variant="primary"
                        :disabled="!prLevelDraft.trim() || prLevelSaving"
                        @click="addPrLevelComment"
                      >
                        {{ prLevelSaving ? 'Adding…' : 'Add a comment for the whole PR' }}
                      </UiButton>
                    </Row>
                  </Stack>
                  <Row
                    v-if="drafts.length"
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiText size="sm">
                      {{ drafts.length }} repl{{ drafts.length === 1 ? 'y' : 'ies' }} drafted for you, {{ draftsGood }} marked good: in the threads below{{ reviewsAnswered.length ? ', and to the reviews listed here' : '' }}.
                    </UiText>
                    <Spacer />
                    <SplitButton
                      v-if="draftsGood === drafts.length"
                      :options="REPLY_SENDS"
                      value="send"
                      label="Send the replies"
                      :disabled="!!sendingReplies"
                      variant="primary"
                      @pick="sendReplies"
                    >
                      <UiSpinner
                        v-if="sendingReplies"
                        size="sm"
                      />
                      {{ sendingReplies ? 'Sending…' : 'Send the replies' }}
                    </SplitButton>
                    <UiText
                      v-else
                      size="xs"
                      tone="muted"
                    >
                      Mark each one good to send them together.
                    </UiText>
                  </Row>
                  <Stack
                    v-for="r in reviewsAnswered"
                    :key="`yr${ r.id }`"
                    gap="1"
                  >
                    <UiText
                      size="xs"
                      weight="semibold"
                    >
                      Your reply to {{ r.author }}'s review ({{ reviewWords(r.state).label }})
                    </UiText>
                    <ThreadCard
                      bare
                      :thread="draftsCard(r.id, beyond.byReview.get(Number(r.id)) || [], r.url)"
                      :pr="number"
                      :repo="repo"
                      :workspace="workspace.name"
                      :comment-style="commentStyle"
                      :discussing="threadDiscussing"
                      :sessions="threadSessions"
                      :raised="raised"
                      @discuss="pressDiscuss"
                      @session="rememberThreadSession"
                      @error="toast($event, 'error')"
                      @shot="emit('shot', $event)"
                    />
                  </Stack>
                  <Stack
                    v-for="d in beyond.unplaced"
                    :key="`yu${ d.id }`"
                    gap="1"
                    :data-anchor="`u:${ d.id }`"
                    tabindex="-1"
                  >
                    <UiText
                      size="xs"
                      tone="attention"
                    >
                      A reply drafted to a comment that is no longer on the pull request: discard it, or it stops the replies from being sent.
                    </UiText>
                    <ThreadCard
                      bare
                      :thread="draftsCard(`u${ d.id }`, [d])"
                      :pr="number"
                      :repo="repo"
                      :workspace="workspace.name"
                      :comment-style="commentStyle"
                      :discussing="threadDiscussing"
                      :sessions="threadSessions"
                      :raised="raised"
                      @discuss="pressDiscuss"
                      @session="rememberThreadSession"
                      @error="toast($event, 'error')"
                      @shot="emit('shot', $event)"
                    />
                  </Stack>
                </Stack>
              </Box>

              <!-- ── workspace design ── one list: the entries flat, a divider between them. -->
              <Stack
                v-if="!(findingsLayout && sheetTab === 'findings')"
                gap="0"
                role="feed"
                aria-label="The conversation, oldest first"
              >
                <UiText
                  v-if="!timelineItems.length"
                  size="sm"
                  tone="muted"
                >
                  Nothing has been said on it yet.
                </UiText>
                <template
                  v-for="(item, i) in timelineItems"
                  :key="item.key"
                >
                  <Divider v-if="i" />
                  <ThreadCard
                    v-if="item.kind === 'thread'"
                    :thread="item.thread"
                    :pr="number"
                    :repo="repo"
                    :workspace="workspace.name"
                    :comment-style="commentStyle"
                    :discussing="threadDiscussing"
                    :sessions="threadSessions"
                    :raised="raised"
                    :state="states[item.thread.id] || null"
                    :selected="currentKey === `t:${ item.thread.id }`"
                    :in-diff="!!item.thread.path"
                    :data-anchor="`t:${ item.thread.id }`"
                    tabindex="-1"
                    @discuss="pressDiscuss"
                    @session="rememberThreadSession"
                    @error="toast($event, 'error')"
                    @shot="emit('shot', $event)"
                    @in-diff="threadInDiff(item.thread)"
                  />
                  <Box
                    v-else-if="item.kind === 'review'"
                    as="article"
                    pad="3"
                    :aria-label="`${ item.review.author } ${ item.review.label }`"
                    :data-anchor="`r:${ item.review.id }`"
                    tabindex="-1"
                  >
                    <Stack gap="2">
                      <Row
                        gap="2"
                        align="center"
                        wrap
                      >
                        <UiText
                          size="sm"
                          weight="semibold"
                        >
                          {{ item.review.author }}
                        </UiText>
                        <UiBadge
                          size="xs"
                          :tone="item.review.tone"
                        >
                          {{ item.review.label }}
                        </UiBadge>
                        <UiText
                          size="xs"
                          tone="muted"
                        >
                          {{ ago(item.at) }}
                        </UiText>
                        <Spacer />
                        <UiLink
                          v-if="item.review.url"
                          :href="item.review.url"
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
                        v-if="item.review.body"
                        :html="bodyHtml(item.review.body)"
                        @click="emit('shot', $event)"
                      />
                      <!-- The threads this review started, under its words, as GitHub shows them. -->
                      <ThreadCard
                        v-for="t in item.threads"
                        :key="t.id"
                        :thread="t"
                        :pr="number"
                        :repo="repo"
                        :workspace="workspace.name"
                        :comment-style="commentStyle"
                        :discussing="threadDiscussing"
                        :sessions="threadSessions"
                        :raised="raised"
                        :state="states[t.id] || null"
                        :selected="currentKey === `t:${ t.id }`"
                        :in-diff="!!t.path"
                        :data-anchor="`t:${ t.id }`"
                        tabindex="-1"
                        @discuss="pressDiscuss"
                        @session="rememberThreadSession"
                        @error="toast($event, 'error')"
                        @shot="emit('shot', $event)"
                        @in-diff="threadInDiff(t)"
                      />
                      <!-- Replies drafted to the review itself: it has no thread, so they are under its words. -->
                      <ThreadCard
                        v-if="item.drafts.length"
                        bare
                        :thread="draftsCard(item.review.id, item.drafts, item.review.url)"
                        :pr="number"
                        :repo="repo"
                        :workspace="workspace.name"
                        :comment-style="commentStyle"
                        :discussing="threadDiscussing"
                        :sessions="threadSessions"
                        :raised="raised"
                        @discuss="pressDiscuss"
                        @session="rememberThreadSession"
                        @error="toast($event, 'error')"
                        @shot="emit('shot', $event)"
                      />
                    </Stack>
                  </Box>
                  <Box
                    v-else-if="item.kind === 'events'"
                    pad="3"
                  >
                    <Stack gap="1">
                      <UiText
                        v-for="(e, n) in item.events"
                        :key="n"
                        size="xs"
                        tone="muted"
                      >
                        {{ e.who }} {{ e.what }} · {{ ago(e.at) }}
                      </UiText>
                    </Stack>
                  </Box>
                  <Box
                    v-else-if="item.kind === 'commits'"
                    pad="3"
                  >
                    <Stack gap="1">
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        {{ item.commits[0].login || item.commits[0].author }} pushed {{ item.commits.length }} commit{{ item.commits.length === 1 ? '' : 's' }} · {{ ago(item.at) }}
                      </UiText>
                      <Row
                        v-for="c in item.commits"
                        :key="c.sha"
                        gap="2"
                        align="center"
                      >
                        <UiLink
                          :href="commitUrl(c.sha)"
                          external
                          tone="muted"
                        >
                          <UiCode>{{ c.sha.slice(0, 7) }}</UiCode>
                        </UiLink>
                        <UiText
                          size="xs"
                          truncate
                        >
                          {{ c.message.split('\n')[0] }}
                        </UiText>
                      </Row>
                    </Stack>
                  </Box>
                </template>
              </Stack>
            </Stack>
          </Box>
        </SplitLayout>

        <!-- ── Commits: which of them Files changed shows ── -->
        <Box
          v-else-if="detail && tab === 'commits'"
          :id="panelId('commits')"
          role="tabpanel"
          :aria-labelledby="panelLabel('commits')"
          scroll="y"
          fill
        >
          <Stack gap="2">
            <Row
              gap="2"
              align="center"
              wrap
            >
              <UiText size="sm">
                Files changed shows
              </UiText>
              <UiText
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
              <UiText
                size="xs"
                tone="muted"
              >
                Press a commit to pick it, Shift+press another for the run between.
              </UiText>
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
            <Row
              v-for="(c, i) in (detail.commits || [])"
              :key="c.sha"
              gap="2"
              align="center"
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
                size="xs"
                tone="muted"
                nowrap
              >
                {{ c.login || c.author }} · {{ ago(c.date) }}
              </UiText>
              <UiLink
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
          </Stack>
        </Box>

        <!-- ── Checks: every check on the head, failures first and open to their logs ── -->
        <Box
          v-else-if="detail && tab === 'checks'"
          :id="panelId('checks')"
          role="tabpanel"
          :aria-labelledby="panelLabel('checks')"
          scroll="y"
          fill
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
              <UiButton
                v-if="detail.meta.ci?.failing"
                size="xs"
                variant="secondary"
                :disabled="triaging"
                title="A conversation that decides whether the failures are this PR's and fixes or re-runs accordingly"
                @click="triageCi"
              >
                {{ triaging ? 'Opening…' : 'Fix CI with the agent' }}
              </UiButton>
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
                  </template>
                </Stack>
              </Box>
            </Stack>
          </Stack>
        </Box>

        <!-- ── Files changed: the tree beside the diff, every thread at its line ── -->
        <Stack
          v-else-if="detail && tab === 'files'"
          :id="panelId('files')"
          role="tabpanel"
          :aria-labelledby="panelLabel('files')"
          gap="2"
          fill
        >
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiChip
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
              Changed since your review: {{ sinceReview.shas.length }} commit{{ sinceReview.shas.length === 1 ? '' : 's' }}
            </UiChip>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ detail.meta.changedFiles }} files · press a line number to comment, Shift+press for a range
            </UiText>
            <Spacer />
            <UiButton
              v-if="isNarrow"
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
              ‹ Previous file
            </UiButton>
            <UiButton
              size="xs"
              title="The next file (])"
              @click="stepFile(1)"
            >
              Next file ›
            </UiButton>
          </Row>
          <UiText
            v-if="orphanedComments.length"
            size="xs"
            tone="attention"
          >
            {{ orphanedComments.length }} of your comments name a file this diff does not have; they are under Your review in Conversation.
          </UiText>
          <SplitLayout
            side-width="260px"
            gap="3"
            fill
          >
            <template #side>
              <Box
                v-if="!isNarrow || filesOpen"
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
              @scroll.passive="(e) => { updateActiveFile(); noteScroll('files', e); }"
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
                          <ThreadCard
                            v-for="t in fv.unanchoredThreads"
                            :key="'t' + t.id"
                            :thread="t"
                            :pr="number"
                            :repo="repo"
                            :workspace="workspace.name"
                            :comment-style="commentStyle"
                            :discussing="threadDiscussing"
                            :sessions="threadSessions"
                            :raised="raised"
                            :state="states[t.id] || null"
                            @discuss="pressDiscuss"
                            @session="rememberThreadSession"
                            @error="toast($event, 'error')"
                            @shot="emit('shot', $event)"
                          />
                          <LocalComment
                            v-for="c in fv.unanchoredLocal"
                            :key="'l' + c.id"
                            :comment="c"
                            :where="`${ localWhere(c) } (the line moved)`"
                            :pr="number"
                            :repo="repo"
                            :workspace="workspace.name"
                            :discussing="openDiscussions.has(c.id)"
                            :session="discussionSessions.get(c.id) || ''"
                            :seed="discussionSeeds.get(c.id) || ''"
                            :raise="!!raised[String(c.id)]"
                            @approve="toggleApprove(c)"
                            @save="(body) => saveEdit(c, body)"
                            @delete="removeComment(c)"
                            @discuss="raised[String(c.id)] = true; discuss(c)"
                            @session="(s) => { rememberDiscussion(c.id, s); readConversations(); }"
                            @close-discussion="closeDiscussion(c.id)"
                            @remove-attachment="removeAttachment(c, $event)"
                            @shot="emit('shot', $event)"
                          />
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
                              <ThreadCard
                                v-for="t in seg.after.threads"
                                :key="'t' + t.id"
                                :thread="t"
                                :pr="number"
                                :repo="repo"
                                :workspace="workspace.name"
                                :comment-style="commentStyle"
                                :discussing="threadDiscussing"
                                :sessions="threadSessions"
                                :raised="raised"
                                :state="states[t.id] || null"
                                :code="false"
                                @discuss="pressDiscuss"
                                @session="rememberThreadSession"
                                @error="toast($event, 'error')"
                                @shot="emit('shot', $event)"
                              />
                              <LocalComment
                                v-for="c in seg.after.local"
                                :key="'l' + c.id"
                                :comment="c"
                                :where="`${ c.author === 'you' || !c.author ? 'Your' : `${ c.author }'s` } comment`"
                                :pr="number"
                                :repo="repo"
                                :workspace="workspace.name"
                                :discussing="openDiscussions.has(c.id)"
                                :session="discussionSessions.get(c.id) || ''"
                                :seed="discussionSeeds.get(c.id) || ''"
                                :raise="!!raised[String(c.id)]"
                                @approve="toggleApprove(c)"
                                @save="(body) => saveEdit(c, body)"
                                @delete="removeComment(c)"
                                @discuss="raised[String(c.id)] = true; discuss(c)"
                                @session="(s) => { rememberDiscussion(c.id, s); readConversations(); }"
                                @close-discussion="closeDiscussion(c.id)"
                                @remove-attachment="removeAttachment(c, $event)"
                                @shot="emit('shot', $event)"
                              />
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
        <!--
          The findings sheet's footer (findings.md): pinned below the scrolling view. The verdict and one
          primary that is never disabled: "Mark N more to post" goes to the next finding, then "Post review".
          On a phone the verdict is chosen when posting, in a sheet that is the confirmation.
        -->
        <!-- Takes the room a short finding leaves, so the footer sits at the sheet's bottom edge on a phone too. -->
        <Spacer v-if="findingsLayout && detail" />
        <Box
          v-if="findingsLayout && detail"
          safe-bottom
          :shrink="false"
          data-testid="pr-findings-footer-box"
        >
          <Row
            gap="3"
            align="center"
            wrap
            data-testid="pr-findings-footer"
          >
            <template v-if="!sheetNarrow">
              <UiText
                size="sm"
                tone="muted"
              >
                Verdict
              </UiText>
              <UiRadioGroup
                v-model="findingVerdict"
                :options="VERDICT_CHOICES"
                direction="horizontal"
                data-testid="pr-findings-verdict"
              />
            </template>
            <Spacer />
            <UiButton
              variant="primary"
              data-testid="pr-findings-post"
              @click="sheetNarrow && !findingsToGo ? (verdictSheet = true) : findingsPrimary()"
            >
              {{ postingFindings ? 'Posting…' : (findingsToGo ? `Mark ${ findingsToGo } more to post` : 'Post review') }}
            </UiButton>
          </Row>
        </Box>
        <UiActionSheet
          v-if="verdictSheet"
          :title="`Post your review on #${ number }`"
          description="Every finding marked good goes with it, as one review of yours."
          :items="VERDICT_CHOICES.map((v) => ({ id: v.value, label: v.label }))"
          @pick="verdictSheet = false; findingsPrimary($event)"
          @close="verdictSheet = false"
        />
        <!-- The PR's facts, from the sheet header's ⋯ (findings.md §3): not in the view, one press away. -->
        <UiModal
          v-if="detailsOpen"
          title="Pull request details"
          testid="pr-findings-details"
          @close="detailsOpen = false"
        >
          <UiFacts :rows="prFacts" />
        </UiModal>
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
