<script setup lang="ts">
// The pull request a workspace is for: everything GitHub shows of it, and the review of it.
//
// One scroller, top to bottom (the pr-modal design, 2026-11-27, and its second design, 2026-11-30): the tabs, whose bar
// sticks once it reaches the top; the tracker, only while something of the person's is unsent (the findings and the
// drafted replies, each gone through in the workspace's own FindingsSection). The conversation is a view (Needs you,
// Waiting, Everything) drawn in sections, Context first (the summary: what blocks the merge and who, the reviewers,
// the facts and the description; the checks; the commits since the person's review), each section with its own
// filters, a chip a kind of row in that kind's hue, and every entry one line opened in place; then the commits, the
// checks, and the files changed with every thread beside its line. The header is the number (a link to GitHub), the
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
  computed, onBeforeUnmount, onMounted, reactive, ref, watch, nextTick
} from 'vue';
import { useStore } from 'vuex';
import { watchPopouts } from '../md-popout.mjs';
import {
  parseHunks, highlightRows, hl
} from './pr/diff';
import type { DiffRow } from './pr/diff';
import {
  Box, Row, Spacer, SplitLayout, Stack, StickyBar, UiBadge, UiBanner, UiButton, UiChip, UiCode, UiIcon, UiIconButton, UiLink, UiModal, UiPopover,
  UiRichText, UiSpinner, UiTabBar, UiText, UiTextarea, UiToast, UiFacts, UiDot, UiModalHead, UiDisclosure, UiFeedRow, Divider
} from '../ui';
// Aliased: this file already has an `isNarrow` ref (the Files tab's media query), which shadowed the import.
import { isNarrow as viewportIsNarrow, onNarrowChange } from '../design/narrow';
import { UiCodeLines, UiPath } from '../ui/code';
import StudioTerminal from './StudioTerminal.vue';
import { UiDialog as DevDialog } from '../ui'; // ── workspace design ── from the library
import ActionButton from './actions/ActionButton.vue';
import {
  actionButton, actionPrompt, prActionId, editedTemplate,
} from '../action-registry.mjs';
import { actionsDoc } from '../actions-store';
import { editedPrompt, runPromptAction } from '../home/run-action';
import CommentDiscussion from './pr/CommentDiscussion.vue';
import { vGrow } from './pr/grow';
import Reviewers from './pr/Reviewers.vue';
import ThreadCard from './pr/ThreadCard.vue';
import FindingsSection from './review/FindingsSection.vue';
import FileTree from './code/FileTree.vue';
import { withGaps, gapLabel, GAP_CHUNK } from './code/diff-gaps.mjs';
import { discussionTitle } from '../branch-review.mjs';
import { closingRefs } from '../linked-refs.mjs';
import ApprovalDetails from './ApprovalDetails.vue';
import { useAsk } from './ask';
import {
  prDetail, holdPr, addComment, approveWithNothing, mergePr, rerunPrCi,
  prFile, commitsDiff, ciFailures, ciFailureDetail, reviewRun, cancelReview,
  startPrReview, startCiTriage, prReviews, checkRunsOf, prThreads, amendPrReviewers, ghAssetKind, prEvents, prOnGithub, prReviewIds, DEFAULT_REPO
} from '../reviews';
import type { LocalComment as LocalCommentData, ReviewRun } from '../reviews';
import {
  paneCommand, listConversations, heardConversations, onConversations
} from '../conversations';
import { workspaceRepo } from '../workspace-status';
import {
  threads as railThreads, findingsItem, reviewerSuggestions, checklist, renderBody, assetUrls, ago, yourThreads, yourThreadsCounts, reviewMoment
} from '../workspace-rail';
import { githubStore } from '../github-store';
import { numberTaskBoxes } from '../pr-body.mjs';
import { readCommentStyle } from '../comment-style';
import { takeConversationFocus } from '../chat-focus';
import { attend, announce } from '../design/attention';
import { taskDone } from '../task-done';
import { requireSetup } from '../setup-status';
import { readKept, writeKept } from '../page-memory.mjs';
import { LINK_WAIT_MS } from '../workspace-link.mjs';
import { conversationUnread } from '../conversation-unread.mjs';
import { onReadMarks } from '../conversation-reads';
import {
  repliesTally, markState, itemTally, shipWithoutQuestion, shippedLine
} from '../review-findings';
import {
  openDiscussions as sharedDiscussions, discussionsOf, onDiscussions, rememberDiscussion as shareDiscussion, forgetDiscussion as unshareDiscussion
} from '../open-discussions';
import {
  prState, reviewerStates, checkRows, threadStates, timeline, filterEntries, stepEntry, discussionsFound, draftsBeyondThreads, sinceReviewOf,
  prStatusLine, prFace, prMenu, viewFacts, feedEntries, chipCounts, filterName, rerequestEligible, collapsedDiscussions,
  feedSections, sectionShown, setSectionKinds, feedRow, checksTabCount, entryKind, FEED_KINDS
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
  /** The stage's own verdict for posting the findings (the rail's findingVerdict); '' asks for changes. */
  verdict?: string;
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
/** This pull request as dev-api pushes it: its item and its review document (holdPr, step 14). */
let stopPr: (() => void) | null = null;
/** Set before the hub is touched, so the awaited half of `onMounted` cannot subscribe after this is gone. */
let unmounted = false;

/** The tab on show, and the views' extra reads: each review's words, every check, each thread's state. */
const tab = ref<'findings' | 'replies' | 'conversation' | 'commits' | 'checks' | 'files'>('conversation');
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
    firstReadAt = firstReadAt || Date.now();
    readExtras();
    if (detail.value?.meta?.ci?.failing && !failures.value) {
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

  if (d.meta?.headSha && runsKey !== readKeys.runs) {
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
  // With something unsent the view opens on the first unsent section tab (findings, else replies), not as it was left.
  if (trackerShown.value && !props.focus) {
    tab.value = findingsBox.value ? 'findings' : repliesBox.value ? 'replies' : 'conversation';
    filter.value = '';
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
  bodyObserver?.disconnect();
  bodyObserver = null;
  stopHeard();
  stopMarks();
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
/** The first commit pushed after the person's last review: the Commits tab's "New since your review" starts there. */
const firstNewCommit = computed(() => sinceReview.value?.shas?.[0] || '');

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
    const started = await startPrReview(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name, editedPrompt('full-review', prVars.value));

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
  if (!await requireSetup(['github', 'agent', 'author'], `Fixing #${ number.value }'s checks needs GitHub and your coding agent.`, { repo: repo.value })) {
    return;
  }
  triaging.value = true;
  try {
    const started = await startCiTriage(store, { number: number.value, issue: props.issue ? { number: props.issue } : null }, repo.value, props.workspace.name, editedTemplate('fix-ci', actionsDoc()), prVars.value);

    finished('agent-started', started?.conversation?.id || '');
    toast(`Checks triage opened as "${ started.conversation.title }" in Conversations. It decides whether the failures are this PR's and fixes or re-runs accordingly.`);
  } catch (e: Json) {
    toast(`Could not start checks triage: ${ e?.message || e }`, 'error');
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
    return `Waiting for checks - ${ ci.pending } check${ ci.pending === 1 ? '' : 's' } still running`;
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
    finished('merged');
    toast(`#${ number.value } squashed and merged. The workspace stays until you delete it.`);
    await load();
  } catch (e: Json) {
    toast(`Merge failed: ${ e?.message || e }`, 'error');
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
  if (findingsBox.value && !findingsRef.value) {
    tab.value = 'findings';
    await nextTick();
  }
  if (findingsRef.value) {
    await findingsRef.value.shipWithout();

    return;
  }
  if (!await ask(shipWithoutQuestion(number.value, 0))) {
    return;
  }
  approving.value = true;
  try {
    const r = await approveWithNothing(number.value, repo.value);

    finished('review-submitted');
    toast(`${ shippedLine(0) }${ r.url ? ` ${ r.url }` : '' }`);
    await load();
  } catch (e: Json) {
    toast(`Not approved: ${ e?.message || e }`, 'error');
  } finally {
    approving.value = false;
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
    filter:             filter.value,
    sections:           sectionFilters.value,
    current:            currentKey.value,
    details:            detailsOpen.value,
    pages:              { ...trackerPage },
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
    if (['findings', 'replies', 'conversation', 'commits', 'checks', 'files'].includes(s.tab)) {
      tab.value = s.tab;
    }
    for (const [key, session] of s.threads || []) {
      threadDiscussing[key] = true;
      if (session) {
        threadSessions[key] = String(session);
      }
    }
    // The old index's filters are Needs you now (pr-view.mjs filterName).
    if (typeof s.filter === 'string' && s.filter) {
      filter.value = filterName(s.filter);
    }
    currentKey.value = typeof s.current === 'string' ? s.current : '';
    sectionFilters.value = s.sections && typeof s.sections === 'object' ? s.sections : {};
    detailsOpen.value = !!s.details;
    for (const kind of ['findings', 'replies']) {
      trackerPage[kind] = Number.isInteger(s.pages?.[kind]) ? s.pages[kind] : null;
    }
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
const timelineItems = computed(() => timeline({
  threads: threadCards.value, reviews: reviewList.value, commits: detail.value?.commits || [], author: detail.value?.meta?.author || '', comments: reviewComments.value, events: events.value, reviewDrafts: beyond.value.byReview,
}));
/** The issues the description says it closes ("Fixes #13537"), as GitHub links them. */
const linkedIssues = computed(() => closingRefs(String(detail.value?.meta?.body || ''), repo.value));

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

/** The reviewers strip, drawn inside the summary's row (a list's child, so its ref is a function's). */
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

function reviewersChanged(asked: string[]) {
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

// ── The tracker: what of the person's is not sent yet (§5), FindingsSection once per kind ──
/** Comments of yours in a review on GitHub you have not submitted: only you can see them there. */
const pendingOnGithub = computed(() => (detail.value?.reviewComments || []).filter((c: Json) => c.pending).length);
const findingsRef = ref<Json>(null);
const repliesRef = ref<Json>(null);
const trackerEl = ref<Json>(null);
/** The item each kind shows, as the person left it; null for where FindingsSection opens (the first to go). */
const trackerPage = reactive<Record<string, number | null>>({ findings: null, replies: null });

/**
 * The findings as the rail's Findings sheet draws them (workspace-rail.ts findingsItem), reactive so that Mark good,
 * which changes the item in place, moves the head and the face at once. A finding whose discussion asks the person
 * something, or has an unread answer, carries it to its marker (§5.6).
 */
const findingsBox = computed<Json>(() => {
  if (!detail.value || !localComments.value.some((c) => !c.submitted_at)) {
    return null;
  }
  const item: Json = findingsItem({ ...detail.value, localComments: localComments.value }, { pr: number.value, repo: repo.value, kinds: kinds.value });

  for (const c of item.items) {
    markItem(c, `l:${ c.id }`);
  }

  return item.items.length || item.skipped.length ? reactive(item) : null;
});

/**
 * The drafted replies: every thread card holding one, a review summary's included, then one card per draft whose
 * comment is gone (`gone`, which can only be discarded and keeps Send back until it is). Which drafts are gone is
 * known once GitHub's reviews are read; until then a summary's drafts stay in their own card.
 */
const repliesBox = computed<Json>(() => {
  if (!detail.value) {
    return null;
  }
  const gone = ghReviews.value ? beyond.value.unplaced : [];
  const goneIds = new Set(gone.map((d: Json) => Number(d.id)));
  const cards = allCards.value.filter((c: Json) => (c.drafts || []).length && !(c.reviewReply && c.drafts.every((d: Json) => goneIds.has(Number(d.id)))));
  const items: Json[] = [
    ...cards.map((c: Json) => ({ ...c })),
    ...gone.map((d: Json) => ({
      id: `gone-${ d.id }`, gone: true, reviewReply: true, who: d.who, where: 'review', path: '', line: 0, body: '', at: d.at, answered: false, lastBy: d.who, lastByAuthor: false, thread: [], fresh: false,
      drafts: [{ ...d, status: 'pending' }], replied: false, mine: true, pending: false, sent: false, rows: [], noPatch: false, url: '',
    })),
  ];

  for (const c of items) {
    markItem(c, `t:${ c.id }`);
  }

  return items.length ? reactive({ kind: 'comments', paged: true, items }) : null;
});

/** An item's marker carries its discussion's question (`asking`) or unread answer (`fresh`). */
function markItem(c: Json, key: string) {
  if (marks.value[key] === 'asks') {
    c.asking = true;
  } else if (marks.value[key] === 'new') {
    c.fresh = true;
  }
}

const findingsCount = computed(() => itemTally(findingsBox.value));
const repliesCount = computed(() => (repliesBox.value ? repliesTally(repliesBox.value.items) : null));
const trackerShown = computed(() => !!findingsBox.value || !!repliesBox.value || pendingOnGithub.value > 0);
const findingsHeading = computed(() => {
  const n = findingsCount.value?.all || 0;

  // Every one skipped: the shipped line under it says how many.
  return n ? `${ n } finding${ n === 1 ? '' : 's' }${ runActive.value ? ' so far' : '' }` : 'Findings';
});
const repliesHeading = computed(() => {
  const n = repliesCount.value?.all || 0;

  return `${ n } drafted repl${ n === 1 ? 'y' : 'ies' }`;
});
const githubPendingSaid = computed(() => `${ pendingOnGithub.value } comment${ pendingOnGithub.value === 1 ? '' : 's' } in your review on GitHub, not submitted`);
/** The tracker box's name for a screen reader: "Not sent yet: 4 drafted replies". */
const trackerLabel = computed(() => `Not sent yet: ${ [
  findingsBox.value ? findingsHeading.value : '', repliesBox.value ? repliesHeading.value : '', pendingOnGithub.value ? githubPendingSaid.value : '',
].filter(Boolean).join(', ') }`);

/** The discussions open in the tracker, by the keys FindingsSection and ThreadCard keep them under. */
const sectionDiscussing = computed(() => ({ ...threadDiscussing, ...Object.fromEntries([...openDiscussions].map((id) => [id, true])) }));
const sectionSessions = computed(() => ({ ...threadSessions, ...Object.fromEntries(discussionSessions) }));

/** A finding's Discuss in the tracker: its discussion opened or closed, as the person's on every device. */
function onFindingDiscuss(id: number) {
  const c = localComments.value.find((x) => x.id === Number(id));

  if (c) {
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

/**
 * The tracker's Your threads and Comments links (workspace-rail.ts FindingsLinks): the threads counted as the
 * workspace's Your threads section counts them, the comments outside them as this view's own feed classifies them.
 */
const trackerLinks = computed(() => {
  if (!detail.value) {
    return null;
  }
  const d = { ...detail.value, localComments: localComments.value };
  const mine = yourThreads(d, reviewMoment(d), kinds.value);

  return { threads: mine.length ? yourThreadsCounts(mine) : null, outside: counts.value.outside ?? null };
});

/**
 * A tracker link pressed: a workspace section is the host's (the view closes onto it), else a place in this view:
 * the conversation's first that needs the person, or its "Not in your threads".
 */
function onFindingsLink(target: Json) {
  if (target?.section && hosted.value) {
    emit('action', `section:${ target.section }${ target.focus ? `@${ target.focus }` : '' }`);

    return;
  }
  jumpToKey(String(target?.pr || ''));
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

// ── The conversation's feed: settled things folded to a row (§7.2), the chips over it (§7.1) ──
const feed = computed<Json[]>(() => (detail.value ? feedEntries({
  items: timelineItems.value, states: states.value, viewer: viewerLogin(), own: ownPr.value, since: ownPr.value ? null : sinceReview.value, marks: marks.value,
}) : []));
const counts = computed(() => chipCounts(feed.value, { own: ownPr.value, since: ownPr.value ? null : sinceReview.value }));
/** What a link last asked for (kept with the view's state); the conversation itself always shows everything. */
const filter = ref('');
const filterNow = computed(() => 'all');
/**
 * The names a link's view is said with when it lands (`filter:<name>`): the conversation itself has no view picker,
 * it shows everything in its sections.
 */
const chips = computed(() => [
  { id: 'needs-you', label: 'Needs you', count: counts.value.needsYou },
  { id: 'waiting', label: 'Waiting', count: counts.value.waiting },
  { id: 'all', label: 'Everything', count: counts.value.all },
  ...(filter.value === 'since-review' && counts.value.since !== null ? [{ id: 'since-review', label: 'Since your review', count: counts.value.since }] : []),
  ...(filter.value === 'outside' ? [{ id: 'outside', label: 'Not in your threads', count: counts.value.outside || 0 }] : []),
]);
/** The row the page makes for Context: the summary (the blocker's sentence, the size). The checks are the Checks tab's. */
const contextRows = computed<Json[]>(() => {
  const m = detail.value?.meta;

  if (!m) {
    return [];
  }
  const files = Number(m.changedFiles) || 0;

  return [
    {
      key: 'summary', kind: 'summary', title: 'Summary', place: `+${ m.additions ?? 0 } −${ m.deletions ?? 0 } · ${ files } file${ files === 1 ? '' : 's' }`, words: sentenceWords(), badges: [],
    },
  ];
});
/** Each section's filters, by section and kind (pr-view.mjs kindOn): the person's presses over the defaults. */
const sectionFilters = ref<Json>({});
const kindLook = Object.fromEntries(FEED_KINDS.map((k: Json) => [k.id, k]));
/** The view's sections as drawn: each with its chips, its parts, and its rows with what each says on its line. */
const sections = computed<Json[]>(() => feedSections({
  entries: feed.value, view: filterNow.value, since: sinceReview.value, context: contextRows.value,
}).map((sec: Json) => {
  const shown = sectionShown(sec, sectionFilters.value);

  return {
    ...sec,
    ...shown,
    rows: shown.rows.map((e: Json) => {
      const line = feedRow(e);

      return { ...e, look: kindLook[entryKind(e)], line: { ...line, said: [line.title, line.place, ...line.badges.map((b: Json) => b.label), line.age].filter(Boolean).join(', ') } };
    }),
  };
}));
/** The rows drawn now, in order: what J, K and N go through. */
const shownFeed = computed<Json[]>(() => sections.value.flatMap((sec: Json) => sec.rows));

/** Turn kinds (or a thread's parts) of one section on or off: a chip, All, Clear. */
function setKinds(section: string, keys: string[], on: boolean) {
  sectionFilters.value = setSectionKinds(sectionFilters.value, section, keys, on);
}

/** Whether a section's threads show a part: their `code`, and their `earlier` replies. */
function partOn(section: string, part: string): boolean {
  return !!sections.value.find((sec: Json) => sec.id === section)?.parts?.find((x: Json) => x.id === part)?.on;
}

/** Whether a row is open: as the person left it, else closed (the summary opens for a link to the description). */
function rowOpen(e: Json): boolean {
  return e.key in openRows ? !!openRows[e.key] : (e.kind === 'summary' && descOpen.value);
}

/**
 * Bring an entry into view under the filters: its view's section with its kind on, else Everything's. A link or a
 * key never lands on a row the filters hide.
 */
function revealEntry(key: string) {
  if (shownFeed.value.some((e) => e.key === key)) {
    return;
  }
  const holding = (view: string) => feedSections({
    entries: feed.value, view, since: sinceReview.value, context: contextRows.value,
  }).find((sec: Json) => sec.entries.some((e: Json) => e.key === key));
  let sec = holding(filterNow.value);

  if (!sec) {
    filter.value = 'all';
    sec = holding('all');
  }
  const entry = sec?.entries.find((e: Json) => e.key === key);

  if (sec && entry) {
    sectionFilters.value = setSectionKinds(sectionFilters.value, sec.id, [entryKind(entry)], true);
  }
}

/** The summary open and in view, where the sentence, the reviewers and the description now are. */
function openSummary() {
  tab.value = 'conversation';
  revealEntry('summary');
  openRows.summary = true;
}
/** The folded rows opened in place, by entry key. */
const openRows = reactive<Record<string, boolean>>({});
/** The entry last gone to, for J and K. */
const currentKey = ref('');
/** The keyboard's ⓘ popover. */
const keysOpen = ref(false);
const keysButton = ref<Json>(null);
/** The description opened whole by a link (`description`, `checklist`). */
const descOpen = ref(false);
/** The person's latest review of it, if they have one: what "since your review" and "You asked for changes" are about. */
const myReview = computed(() => {
  const me = viewerLogin().toLowerCase();
  const mine = reviewList.value
    .filter((r: Json) => !!me && String(r.author || '').toLowerCase() === me && String(r.state || '').toUpperCase() !== 'PENDING' && r.submittedAt)
    .sort((a: Json, b: Json) => (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0))
    .pop();

  return mine ? { state: String(mine.state).toUpperCase(), at: mine.submittedAt } : null;
});
/** A first review with nothing filed and no run: the one time the description is drawn whole and landed on (§7.3). */
const firstReview = computed(() => !ownPr.value && !localComments.value.length && !run.value && !myReview.value);
const descWhole = computed(() => descOpen.value || firstReview.value);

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

  return {
    open: open.length, waitOnYou: open.filter((e) => e.needsYou).length, mine: open.filter((e) => e.thread.mine).length, mineAnswered: open.filter((e) => e.thread.mine && e.needsYou).length,
  };
});
/** Whether an unsent finding was filed after the newest commit since the person's review: a pass over them has run. */
const findingAfterNewCommits = computed(() => {
  const shas = new Set(sinceReview.value?.shas || []);
  const newest = Math.max(0, ...(detail.value?.commits || []).filter((c: Json) => shas.has(c.sha)).map((c: Json) => Date.parse(c.date || '') || 0));

  return !!newest && openComments.value.some((c) => (Date.parse(c.created_at || '') || 0) > newest);
});
/** Everything the sentence, the face and the caret are worked out from (pr-view.mjs). */
const viewState = computed(() => ({
  repo:                   repo.value,
  own:                    ownPr.value,
  hosted:                 hosted.value,
  viewer:                 viewerLogin(),
  meta:                   detail.value?.meta || {},
  reviewers:              reviewerRows.value,
  requestedAt:            requestedAt.value,
  mergedBy:               ([...events.value].reverse().find((e: Json) => e?.event === 'merged') as Json)?.actor?.login || '',
  since:                  ownPr.value ? null : sinceReview.value,
  myReview:               myReview.value,
  threads:                threadCounts.value,
  checklist:              checklistDone.value,
  runFailed:              run.value?.state === 'failed',
  replies:                repliesCount.value,
  findings:               findingsCount.value,
  needsYou:               counts.value.needsYou,
  eligible:               rerequestEligible(reviewerRows.value, detail.value?.meta?.author || ''),
  everReviewed:           reviewerRows.value.some((r: Json) => r.state !== 'REQUESTED'),
  runActive:              runActive.value,
  runIdle:                runIdle.value,
  runShown:               showReviewPanel.value,
  runExists:              runActive.value || runIdle.value || reviewLive.value,
  findingAfterNewCommits: findingAfterNewCommits.value,
  githubPending:          pendingOnGithub.value,
  filed:                  localComments.value.length > 0,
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
    repo: repo.value, pr: `#${ n }`, prNumber: String(n), prUrl: detail.value?.meta?.url || `https://github.com/${ repo.value }/pull/${ n }`, subject: `${ repo.value } PR #${ n }`, title: detail.value?.meta?.title || '', context: `$CLAUDE_HARNESS_API/my-work/pr/${ n }`, contextClause: ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ n }.`, failures: `(read them from $CLAUDE_HARNESS_API/my-work/pr/${ n }/ci)`, workspace: props.workspace?.name || '',
  };
});
/**
 * The header's action button (action-registry.mjs): the face and caret pr-view.mjs picks as the view's own presses,
 * and every other action a pull request view can run now, in the person's order.
 */
const prButton = computed(() => {
  const offered = [face.value, ...menuRows.value.filter((r: Json) => !r.divider)].map((r: Json) => ({ id: prActionId(r.id), host: r.id, label: r.label })).filter((r: Json) => r.id);

  return actionButton('pr-view', {
    vars: prVars.value, facts: viewFacts(viewState.value), offered, face: prActionId(face.value.id), doc: actionsDoc(),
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
  if (findingsRef.value?.posting) {
    return findingsRef.value.postingLabel || 'Posting…';
  }
  if (findingsRef.value?.shipping || approving.value) {
    return 'Approving…';
  }
  if (repliesRef.value?.sending) {
    return 'Sending…';
  }
  if (startingReview.value) {
    return 'Starting…';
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
  if (!sheetNarrow.value || ownPr.value) {
    rows.push({
      k: 'Changes', v: `+${ m.additions } −${ m.deletions }`, slot: 'changes', bare: true,
    });
  }
  if (linkedIssues.value.length) {
    rows.push({ k: 'Closes', v: linkedIssues.value.map((ref: Json) => `#${ ref.number }`).join(', '), slot: 'closes' });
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

/** "Go through N": switch to the tracker's section tab and focus the next item to go's Mark good. */
function goThrough(kind: 'findings' | 'replies') {
  tab.value = kind;
  nextTick(() => {
    const box = elOf(trackerEl.value);
    const scroller = elOf(scrollEl.value);

    if (box && scroller) {
      scroller.scrollTo({ top: scroller.scrollTop + box.getBoundingClientRect().top - scroller.getBoundingClientRect().top, behavior: 'smooth' });
    }
    (kind === 'findings' ? findingsRef : repliesRef).value?.next?.();
  });
}

/** A press on the face or a caret row, by its id (pr-view.mjs prFace and prMenu). */
function runAction(id: string) {
  const row: Json = id === face.value.id ? face.value : menuRows.value.find((r: Json) => r.id === id);

  if (row?.href) {
    openOutside(row.href);

    return;
  }
  if (id.startsWith('post:')) {
    tab.value = 'findings';
    nextTick(() => findingsRef.value?.decide?.(id.slice('post:'.length)));

    return;
  }
  switch (id) {
  case 'go-replies':
    goThrough('replies');
    break;
  case 'go-findings':
    goThrough('findings');
    break;
  case 'send-replies':
    tab.value = 'replies';
    nextTick(() => repliesRef.value?.send?.('send'));
    break;
  case 'send-rerequest':
    tab.value = 'replies';
    nextTick(() => repliesRef.value?.send?.('sendRerequest'));
    break;
  case 'rerequest-only':
    tab.value = 'replies';
    nextTick(() => repliesRef.value?.send?.('rerequest'));
    break;
  case 'post-findings':
    tab.value = 'findings';
    nextTick(() => findingsRef.value?.decide?.(props.verdict || 'requestChanges'));
    break;
  case 'mark-all':
    tab.value = 'findings';
    nextTick(() => findingsRef.value?.markAll?.());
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
    doMerge();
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
  } else if (to === 'description') {
    jumpToKey('description');
  } else if (to === 'agent') {
    startReview();
  }
}

async function readConversations() {
  if (!hosted.value) {
    return;
  }
  const [read, heard] = await Promise.all([listConversations(props.workspace.name).catch(() => null), heardConversations().catch(() => null)]);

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

/** Which tracker item a key names: `l:<finding>`, `u:<gone draft>`, `rd:<draft>`, or a card's id (`t:<id>`, `review-<id>`). */
function trackerSpot(key: string): { kind: 'findings' | 'replies'; index: number } | null {
  const findings: Json[] = findingsBox.value?.items || [];
  const replies: Json[] = repliesBox.value?.items || [];
  const at = (kind: 'findings' | 'replies', index: number) => (index >= 0 ? { kind, index } : null);

  if (key.startsWith('l:')) {
    return at('findings', findings.findIndex((c) => String(c.id) === key.slice(2)));
  }
  if (key.startsWith('u:')) {
    return at('replies', replies.findIndex((c) => c.id === `gone-${ key.slice(2) }`));
  }
  if (key.startsWith('rd:')) {
    return at('replies', replies.findIndex((c) => (c.drafts || []).some((d: Json) => String(d.id) === key.slice(3))));
  }

  return at('replies', replies.findIndex((c) => String(c.id) === key.replace(/^t:/, '')));
}

/** The first item of a kind still to go (a gone draft always is), else -1. */
function firstToGo(kind: 'findings' | 'replies'): number {
  return ((kind === 'findings' ? findingsBox : repliesBox).value?.items || []).findIndex((c: Json) => c.gone || markState(c) === 'todo');
}

/** What landing on a tracker item says: "Drafted reply 1 of 4: shell/x.vue:56". */
function trackerSaid(spot: { kind: 'findings' | 'replies'; index: number }): string {
  const items: Json[] = (spot.kind === 'findings' ? findingsBox : repliesBox).value?.items || [];
  const c = items[spot.index] || {};
  const place = c.gone ? 'a comment that\'s gone' : c.where === 'discussion' ? 'the conversation' : c.where === 'review' ? 'a review\'s summary' : (c.where || '');

  return `${ spot.kind === 'findings' ? 'Finding' : 'Drafted reply' } ${ spot.index + 1 } of ${ items.length }: ${ place }`;
}

/** Show one tracker item and land on it: its Mark good focused, or a gone draft's Discard. */
function landTracker(spot: { kind: 'findings' | 'replies'; index: number }, said = '', tries = 0) {
  tab.value = spot.kind;
  trackerPage[spot.kind] = spot.index;
  nextTick(() => setTimeout(() => {
    const section = elOf(rootEl.value)?.querySelector?.(`[data-testid="findings-section"][data-section="${ spot.kind === 'findings' ? 'findings' : 'pr-replies' }"]`);
    const item = section?.querySelector?.('[data-pr-tracker-item]') as HTMLElement | null;

    if (!item) {
      if (tries < 15 && !unmounted) {
        landTracker(spot, said, tries + 1);
      }

      return;
    }
    const focus = (item.querySelector('[data-testid="finding-mark-good"]') || item.querySelector('[data-testid="dev-draft-good"][aria-pressed="false"]') ||
      item.querySelector('[data-testid="dev-draft-good"]') || item.querySelector('[data-testid="dev-draft-discard"]')) as HTMLElement | null;
    const box = elOf(trackerEl.value);

    // Where it lands: with the tracker's head at the top, never the item's top under it.
    attend(item, {
      label: said || trackerSaid(spot), focus, block: 'start', reveal: box,
    });
  }, tries ? 300 : 60));
}

/** A tracker item by key, landed; false when there is no such item. */
function toTracker(key: string): boolean {
  const spot = trackerSpot(key);

  if (spot) {
    landTracker(spot);
  }

  return !!spot;
}

/** The first of a kind still to go (else its first), waited for while the pull request is read. */
function landFirst(kind: 'findings' | 'replies', fallback: () => void) {
  const box = (kind === 'findings' ? findingsBox : repliesBox).value;

  if (!box?.items?.length) {
    if (stillWaiting()) {
      setTimeout(() => landFirst(kind, fallback), 300);
    } else {
      fallback();
    }

    return;
  }
  landTracker({ kind, index: Math.max(0, firstToGo(kind)) });
}

/** What landing on an entry says: its place and who. */
function entrySaid(e: Json): string {
  return `${ e.place || 'Conversation' }${ e.who ? `, @${ e.who }` : '' }`;
}

/**
 * Land on a feed entry, opened if folded, under a filter that shows it. A thread holding a drafted reply lands on its
 * tracker item instead (`follow`), so Mark good exists once. A key that does not come within the wait falls back to
 * the first entry that needs the person, and says so.
 */
function landEntry(key: string, said = '', follow = true, tries = 0) {
  const entry = feed.value.find((e) => e.key === key);

  if (!entry) {
    if (stillWaiting()) {
      setTimeout(() => landEntry(key, said, follow, tries + 1), 300);
    } else {
      landNeedsYou('Couldn\'t find that comment; showing the first that needs you.');
    }

    return;
  }
  if (follow && entry.draft && entry.trackerId != null && toTracker(String(entry.trackerId))) {
    return;
  }
  tab.value = 'conversation';
  revealEntry(key);
  // A link, J and K only go to a row and highlight it: every row stays closed until it is clicked or Enter opens it.
  currentKey.value = key;
  nextTick(() => setTimeout(() => {
    const el = elOf(rootEl.value)?.querySelector?.(`[data-anchor="${ key }"]`) as HTMLElement | null;

    if (!el) {
      if (tries < 15 && !unmounted) {
        landEntry(key, said, follow, tries + 1);
      }

      return;
    }
    attend(el, { label: said || entrySaid(entry), focus: el.matches('button') ? el : el.querySelector('button') });
  }, tries ? 300 : 60));
}

/** The first entry that needs the person, under Needs you (`first:needs-you`). */
function landNeedsYou(said = '') {
  whenRead(() => {
    const first = filterEntries(feed.value, 'needs-you').find((e) => e.kind !== 'review');

    tab.value = 'conversation';
    if (first) {
      landEntry(first.key, said || `Needs you: @${ first.who } on ${ first.place || 'the conversation' }`);
    } else if (stillWaiting() && !threadList.value.length) {
      setTimeout(() => landNeedsYou(said), 400);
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

/** The sentence as one line of words, its clauses stopped as the status row stops them (the summary's row). */
function sentenceWords(): string {
  const clauses = statusLine.value.clauses.map((c: Json, i: number) => `${ c.text }${ i < statusLine.value.clauses.length - 1 ? '.' : '' }`);

  return [statusLine.value.lead, ...clauses].join(' ');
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
      openSummary();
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

/** The description, whole, landed (`description`, `summary`, `checklist`). */
function landDescription() {
  whenRead(() => {
    descOpen.value = true;
    openSummary();
    landEl(() => elOf(rootEl.value)?.querySelector?.('[aria-label="Description"]') as HTMLElement | null, String(description.value?.text || '').trim() ? 'Description' : 'Description is empty');
  });
}

/** A discussion's item or entry, with the discussion open (`discussion:<key>`): `12` a finding's, `rd<id>` a draft's, `gh<id>` a thread's or message's. */
function landDiscussion(key: string) {
  linkedDiscussions[key] = true;
  whenRead(() => {
    let spot = '';

    if (/^\d+$/.test(key)) {
      const c = localComments.value.find((x) => x.id === Number(key));

      if (c && !openDiscussions.has(c.id)) {
        discuss(c);
      }
      spot = `l:${ key }`;
    } else {
      if (!threadDiscussing[key]) {
        setThreadDiscussing(key, true);
      }
      const id = Number(key.slice(2));
      const card = key.startsWith('rd') ? allCards.value.find((c: Json) => (c.drafts || []).some((d: Json) => d.id === id)) : allCards.value.find((c: Json) => Number(c.id) === id || (c.thread || []).some((m: Json) => m.id === id));

      spot = card ? `t:${ card.id }` : '';
    }
    const mark = marks.value[spot] || '';
    const place = spot.startsWith('l:') ? (findingsBox.value?.items || []).find((c: Json) => `l:${ c.id }` === spot)?.where || 'a finding' : (feed.value.find((e) => e.key === spot)?.place || 'the conversation');
    const said = mark === 'asks' ? `The agent asks you something in ${ place }` : `New reply in the discussion of ${ place }`;

    if (spot && toTracker(spot)) {
      announce(said, elOf(rootEl.value));
    } else if (spot) {
      landEntry(spot, said);
    } else {
      landNeedsYou('Couldn\'t find that comment; showing the first that needs you.');
    }
  });
}

/**
 * Where the view lands with no link (§10.3): the tracker's first item to go; else the first entry that needs the
 * person; else the blocker's control in the status block (a Re-request, the checks clause); else the face. A first
 * review with nothing filed stays at the top, on the description.
 */
function landDefault() {
  whenRead(() => {
    if (interacted || unmounted || firstReview.value) {
      return;
    }
    for (const kind of ['findings', 'replies'] as const) {
      const at = firstToGo(kind);

      if (at >= 0) {
        landTracker({ kind, index: at });

        return;
      }
    }
    const first = filterEntries(feed.value, 'needs-you').find((e) => e.kind !== 'review');

    if (first) {
      landEntry(first.key);

      return;
    }
    // Nothing needs the person: the summary, where the blocker's sentence and the reviewers are.
    if (tab.value === 'conversation') {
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

    if (['findings', 'replies', 'conversation', 'commits', 'checks', 'files'].includes(name)) {
      tab.value = name as typeof tab.value;
    }
    if (name === 'checks') {
      openFirstFailingCheck();
    }

    return;
  }
  if (key.startsWith('filter:')) {
    const name = filterName(key.slice('filter:'.length));

    whenRead(() => {
      tab.value = 'conversation';
      const first = filterEntries(feed.value, name, sinceReview.value).find((e) => e.kind !== 'review');
      const chip = chips.value.find((c) => c.id === name);

      // The conversation shows everything; a link for one view lands on that view's first entry in it.
      if (first?.key) {
        landEntry(first.key, `${ chip?.label || 'All' } ${ chip?.count ?? '' }`.trim(), false);
      }
    });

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
    landFirst('replies', () => landNeedsYou('Couldn\'t find that comment; showing the first that needs you.'));

    return;
  }
  if (key === 'first:finding') {
    landFirst('findings', () => landNeedsYou('Couldn\'t find that comment; showing the first that needs you.'));

    return;
  }
  if (key === 'post' || key === 'verdict') {
    whenRead(() => {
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
      if (face.value.id === 'send-replies') {
        landEl(() => faceEl()?.parentElement || null, `All ${ repliesCount.value?.all || 0 } marked good. Send the replies.`, () => faceEl());
      } else {
        jumpToKey('first:draft');
      }
    });

    return;
  }
  if (key === 'your-review') {
    whenRead(() => {
      tab.value = findingsBox.value ? 'findings' : repliesBox.value ? 'replies' : tab.value;
      landEl(
        () => elOf(trackerEl.value)?.querySelector?.('[data-testid="findings-position"]') as HTMLElement | null,
        String(elOf(trackerEl.value)?.querySelector?.('[data-testid="findings-position"]')?.textContent || '').replace(/\s+/g, ' ').trim(),
        (el) => el.querySelector('button'),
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
    landFaceOr(['merge', 'update-branch'], '');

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
  // ── end of the deep links ──
  // An item of the tracker (`l:`, `u:`), else an entry of the feed (`t:`, `r:`).
  whenRead(() => {
    if ((key.startsWith('l:') || key.startsWith('u:')) && toTracker(key)) {
      return;
    }
    if (key.startsWith('l:') || key.startsWith('u:')) {
      landFirst(key.startsWith('l:') ? 'findings' : 'replies', () => landNeedsYou('Couldn\'t find that comment; showing the first that needs you.'));

      return;
    }
    landEntry(key);
  });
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
  const items: Json[] = findingsBox.value?.items || [];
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
 * The keyboard (§7.5): J and K walk the feed's entries under the filter, folded or not, and N goes to the next that
 * needs the person; Enter opens a focused folded row (its own button). Inside the tracker FindingsSection's own keys
 * apply, and in Files changed the brackets go file to file. Never while something is being typed, and never with a
 * modifier held, which is somebody else's shortcut.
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
  if (tab.value !== 'conversation' || el.closest?.('[data-pr-tracker-box]')) {
    return;
  }
  const walkable = shownFeed.value.filter((e) => e.kind !== 'who');
  const walk = (list: Json[], step: number) => {
    const next = stepEntry(list, currentKey.value, step);

    if (next) {
      event.preventDefault();
      landEntry(next.key, '', false);
    }
  };

  if (event.key === 'j' || event.key === 'k') {
    walk(walkable, event.key === 'j' ? 1 : -1);
  } else if (event.key === 'n') {
    walk(walkable.filter((e) => e.needsYou || e.key === currentKey.value), 1);
  }
}

// ── The tabs ──
const checkList = computed(() => (runs.value ? checkRows(runs.value) : null));
/** A phone: the dialog's decisions are its pinned footer, and the PR's facts are behind Details. */
const sheetNarrow = ref(viewportIsNarrow());
const stopSheetNarrow = onNarrowChange((now) => {
  sheetNarrow.value = now;
});

onBeforeUnmount(stopSheetNarrow);

/**
 * The tabs (§6): a count only for what needs attention (the findings/replies still to go, the Needs you count, the
 * commits new since the person's review, the failing or running checks), never a total; the totals are each tab's title.
 */
const tabs = computed(() => {
  const d = detail.value;
  const ci = d?.meta?.ci || {};
  const c = counts.value;
  const fresh = ownPr.value ? 0 : (sinceReview.value?.shas?.length || 0);
  const commits = (d?.commits || []).length;
  const files = (d?.files || []).length;
  const passed = Math.max(0, (ci.total || 0) - (ci.failing || 0) - (ci.pending || 0));
  const checksTab = checksTabCount(ci, sheetNarrow.value);
  const f = findingsCount.value;
  const r = repliesCount.value;
  const fToGo = f ? Math.max(0, f.all - f.good) : 0;
  const rToGo = r ? Math.max(0, r.all - r.good) : 0;

  return [
    ...(findingsBox.value ? [{
      id: 'findings', label: 'Findings', count: fToGo ? (sheetNarrow.value ? fToGo : `${ fToGo } to go`) : (f?.all ? (sheetNarrow.value ? '✓' : 'ready') : ''), countTone: fToGo ? 'attention' : 'done', title: f ? `${ f.all } finding${ f.all === 1 ? '' : 's' }: ${ f.good } marked good, ${ fToGo } to go` : 'Findings',
    }] : []),
    ...(repliesBox.value ? [{
      id: 'replies', label: 'Replies', count: rToGo ? (sheetNarrow.value ? rToGo : `${ rToGo } to go`) : (r?.all ? (sheetNarrow.value ? '✓' : 'ready') : ''), countTone: rToGo ? 'attention' : 'done', title: r ? `${ r.all } drafted repl${ r.all === 1 ? 'y' : 'ies' }: ${ r.good } marked good, ${ rToGo } to go` : 'Replies',
    }] : []),
    {
      id: 'conversation', label: 'Conversation', count: c.needsYou || '', countTone: 'attention', title: `${ c.needsYou } need${ c.needsYou === 1 ? 's' : '' } you · ${ c.waiting } waiting on others · ${ c.all } in all`,
    },
    {
      id: 'commits', label: 'Commits', count: fresh ? (sheetNarrow.value ? fresh : `${ fresh } new`) : '', countTone: 'accent', title: `${ commits } commit${ commits === 1 ? '' : 's' }`,
    },
    {
      id: 'checks', label: 'Checks', count: checksTab.count, countTone: checksTab.tone, title: ci.total ? `${ ci.total } checks: ${ passed } passed, ${ ci.failing || 0 } failing, ${ ci.pending || 0 } running` : 'No checks have reported',
    },
    {
      id: 'files', label: 'Files changed', short: 'Files', title: `${ files } file${ files === 1 ? '' : 's' }`,
    },
  ];
});

watch(tabs, (list) => {
  if (list.length && !list.some((t) => t.id === tab.value)) {
    tab.value = list[0].id as typeof tab.value;
  }
});

watch(tab, () => persistUiState());
watch([filter, currentKey, detailsOpen, sectionFilters], () => persistUiState(), { deep: true });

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
          The dialog's own header (UiModalHead): "#19955 <title>" and its one state badge, then one split button
          right before ×, whose face is the most likely press (pr-view.mjs prFace) and whose caret holds the rest,
          Open on GitHub last. On a phone the split button is the sheet's pinned footer instead, its caret a sheet.
        -->
        <UiModalHead
          :label="`Pull request #${ number }${ detail ? `: ${ detail.meta.title }` : '' }`"
          :footer="sheetNarrow && !!detail && !(tab === 'findings' && face.id === 'go-findings' && (findingsCount?.all || 0) <= 1) && !(tab === 'replies' && face.id === 'go-replies' && (repliesCount?.all || 0) <= 1)"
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
              :variant="prButton.face && prButton.face.own && prButton.face.id === prActionId(face.id) ? face.variant : 'secondary'"
              :busy="!!faceBusy"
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
          </template>
          <template #footer>
            <ActionButton
              v-if="detail && sheetNarrow"
              :button="prButton"
              :vars="prVars"
              :label="prButton.face ? prButton.face.label : 'Edit actions…'"
              :variant="prButton.face && prButton.face.own && prButton.face.id === prActionId(face.id) ? face.variant : 'secondary'"
              :busy="!!faceBusy"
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
                    :tone="run?.state === 'failed' ? 'error' : 'muted'"
                    truncate
                  >
                    {{ runLabel || `PR #${ number }` }} · conversation {{ reviewSession }} in {{ workspace.name }}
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

            <!-- The tabs (§6): attention counts only, the totals in each tab's title; the bar sticks at the top. -->
            <StickyBar
              v-if="detail"
              controls
            >
              <Row
                gap="2"
                align="center"
              >
                <UiTabBar
                  v-model="tab"
                  :tabs="tabs"
                  size="sm"
                  aria-label="Views of the pull request"
                  id-prefix="pr-view"
                />
                <Spacer />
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
            </StickyBar>

            <!--
              ── The tracker (§5): only while something of the person's is unsent. The workspace's own FindingsSection
              once per kind, their decisions made by the header's face through refs (`decision="host"`).
            -->
            <Box
              v-if="detail && trackerShown && (tab === 'findings' || tab === 'replies' || (!findingsBox && !repliesBox && pendingOnGithub))"
              ref="trackerEl"
              as="section"
              tone="raised"
              bordered
              radius="card"
              :shrink="false"
              :aria-label="trackerLabel"
              data-pr-tracker-box
            >
              <Stack gap="0">
                <FindingsSection
                  v-if="findingsBox && tab === 'findings'"
                  ref="findingsRef"
                  :workspace="workspace.name || ''"
                  :pr="number"
                  :repo="repo"
                  :section="{ id: 'findings', title: findingsHeading }"
                  :item="findingsBox"
                  :verdict="verdict || ''"
                  :comment-style="commentStyle"
                  :page="trackerPage.findings"
                  :discussing="sectionDiscussing"
                  :sessions="sectionSessions"
                  :heading="findingsHeading"
                  decision="host"
                  :position-attrs="{ 'data-pr-tracker': 'findings' }"
                  :collapsed="trackerCollapsed"
                  :thread-actions="false"
                  :own="ownPr"
                  :links="trackerLinks"
                  @page="(p) => { trackerPage.findings = p; persistUiState(); }"
                  @discuss="pressDiscuss"
                  @discuss-finding="onFindingDiscuss"
                  @session="onSectionSession"
                  @changed="pollComments"
                  @refresh="load"
                  @link="onFindingsLink"
                  @posted="findingsPosted"
                  @notice="toast($event)"
                  @error="toast($event, 'error')"
                  @shot="emit('shot', $event)"
                />
                <FindingsSection
                  v-if="repliesBox && tab === 'replies'"
                  ref="repliesRef"
                  :workspace="workspace.name || ''"
                  :pr="number"
                  :repo="repo"
                  :section="{ id: 'pr-replies', title: repliesHeading }"
                  :item="repliesBox"
                  :comment-style="commentStyle"
                  :page="trackerPage.replies"
                  :discussing="sectionDiscussing"
                  :sessions="sectionSessions"
                  :heading="repliesHeading"
                  decision="host"
                  :position-attrs="{ 'data-pr-tracker': 'replies' }"
                  :collapsed="trackerCollapsed"
                  :thread-actions="false"
                  @page="(p) => { trackerPage.replies = p; persistUiState(); }"
                  @discuss="pressDiscuss"
                  @discuss-finding="onFindingDiscuss"
                  @session="onSectionSession"
                  @changed="load"
                  @refresh="load"
                  @notice="toast($event)"
                  @error="toast($event, 'error')"
                  @shot="emit('shot', $event)"
                />
                <Divider v-if="pendingOnGithub && ((findingsBox && tab === 'findings') || (repliesBox && tab === 'replies'))" />
                <!-- Comments in the person's unsubmitted review on GitHub: said apart, never added to dev-api's counts. -->
                <Box
                  v-if="pendingOnGithub"
                  pad="4"
                  data-testid="pr-github-pending"
                >
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiDot tone="attention" />
                    <UiText>
                      {{ githubPendingSaid }}
                    </UiText>
                  </Row>
                </Box>
              </Stack>
            </Box>

            <!--
              ── Conversation (the pull request view's second design, 2026-11-30): the view (Needs you, Waiting, Everything), then
              its sections, each with its own filters and its rows one line each, opened in place (pr-view.mjs feedSections,
              sectionShown, feedRow) ──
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
                      J, K: the next and previous entry under this filter, folded or not
                    </UiText>
                    <UiText size="sm">
                      N: the next entry that needs you
                    </UiText>
                    <UiText size="sm">
                      Enter: open or close the row
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      Inside the tracker, J, K and N go through its items.
                    </UiText>
                  </Stack>
                </Box>
              </UiPopover>

              <Stack
                gap="5"
                role="feed"
                aria-label="The conversation, by section"
              >
                <Box
                  v-for="sec in sections"
                  :key="sec.id"
                  as="section"
                  :aria-label="sec.label"
                  :data-pr-section="sec.id"
                >
                  <Stack gap="1">
                    <!-- The section's name, then its own filters: a chip a kind, in the kind's hue while it is on. -->
                    <Row
                      role="group"
                      :aria-label="`Show in ${ sec.label }`"
                      gap="2"
                      align="center"
                      wrap
                      data-pr-section-filters
                    >
                      <UiText
                        size="xs"
                        weight="semibold"
                        tone="muted"
                        uppercase
                        nowrap
                      >
                        {{ sec.label }}
                      </UiText>
                      <UiText
                        size="xs"
                        tone="muted"
                        tabular
                      >
                        {{ sec.rows.length }}
                      </UiText>
                      <UiChip
                        v-for="k in sec.kinds"
                        :key="k.id"
                        size="xs"
                        :hue="k.on ? k.hue : ''"
                        :aria-pressed="k.on ? 'true' : 'false'"
                        :data-kind="k.id"
                        :title="`${ k.on ? 'Hide' : 'Show' } ${ k.label.toLowerCase() } in ${ sec.label.toLowerCase() }`"
                        @click="setKinds(sec.id, [k.id], !k.on)"
                      >
                        <UiIcon
                          :name="k.icon"
                          size="xs"
                          :hue="k.on ? k.hue : ''"
                          :tone="k.on ? 'default' : 'muted'"
                        />
                        <UiText
                          size="xs"
                          :tone="k.on ? 'default' : 'muted'"
                        >
                          {{ k.label }}
                        </UiText>
                        <UiText
                          v-if="k.count !== null"
                          size="xs"
                          tone="muted"
                          tabular
                        >
                          {{ k.count }}
                        </UiText>
                      </UiChip>
                      <template v-if="sec.parts.length">
                        <Divider orientation="vertical" />
                        <UiText
                          size="xs"
                          tone="muted"
                          nowrap
                        >
                          In threads
                        </UiText>
                        <UiChip
                          v-for="k in sec.parts"
                          :key="k.id"
                          size="xs"
                          :hue="k.on ? k.hue : ''"
                          :aria-pressed="k.on ? 'true' : 'false'"
                          :data-kind="k.id"
                          :title="`${ k.on ? 'Hide' : 'Show' } ${ k.label.toLowerCase() } in ${ sec.label.toLowerCase() }`"
                          @click="setKinds(sec.id, [k.id], !k.on)"
                        >
                          <UiIcon
                            :name="k.icon"
                            size="xs"
                            :hue="k.on ? k.hue : ''"
                            :tone="k.on ? 'default' : 'muted'"
                          />
                          <UiText
                            size="xs"
                            :tone="k.on ? 'default' : 'muted'"
                          >
                            {{ k.label }}
                          </UiText>
                        </UiChip>
                      </template>
                      <Spacer />
                      <UiButton
                        v-if="!sec.allOn"
                        variant="link"
                        size="xs"
                        :aria-label="`Show everything in ${ sec.label.toLowerCase() }`"
                        @click="setKinds(sec.id, sec.keys, true)"
                      >
                        All
                      </UiButton>
                      <UiText
                        v-else
                        size="xs"
                        tone="muted"
                      >
                        All
                      </UiText>
                      <UiText
                        size="xs"
                        tone="muted"
                        aria-hidden="true"
                      >
                        ·
                      </UiText>
                      <UiButton
                        v-if="!sec.allOff"
                        variant="link"
                        size="xs"
                        :aria-label="`Hide everything in ${ sec.label.toLowerCase() }`"
                        @click="setKinds(sec.id, sec.keys, false)"
                      >
                        Clear
                      </UiButton>
                      <UiText
                        v-else
                        size="xs"
                        tone="muted"
                      >
                        Clear
                      </UiText>
                    </Row>
                    <UiText
                      v-if="!sec.rows.length"
                      size="sm"
                      tone="muted"
                    >
                      Everything in {{ sec.label.toLowerCase() }} is hidden. Turn a filter on, or press All.
                    </UiText>
                    <UiFeedRow
                      v-for="e in sec.rows"
                      :key="e.key"
                      :open="rowOpen(e)"
                      :icon="e.look.icon"
                      :hue="e.look.hue"
                      :title="e.line.title"
                      :place="e.line.place"
                      :words="e.line.words"
                      :age="e.line.age"
                      :current="currentKey === e.key"
                      :go="!!e.draft"
                      :label="e.line.said"
                      :data-anchor="e.key"
                      :data-kind="e.look.id"
                      tabindex="-1"
                      @update:open="setRow(e.key, $event)"
                      @go="toTracker(String(e.trackerId))"
                    >
                      <template #badges>
                        <UiBadge
                          v-for="b in e.line.badges"
                          :key="b.label"
                          size="sm"
                          :tone="b.tone"
                        >
                          {{ b.label }}
                        </UiBadge>
                      </template>
                      <!-- The summary: what blocks the merge, the reviewers, the facts, then the description. -->
                      <Stack
                        v-if="e.kind === 'summary'"
                        gap="3"
                        data-testid="pr-status-block"
                      >
                        <Row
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
                        <Reviewers
                          :ref="setReviewersRef"
                          layout="strip"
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
                            <UiText
                              v-if="!sheetNarrow"
                              tone="muted"
                            >
                              in {{ detail.meta.changedFiles }} file{{ detail.meta.changedFiles === 1 ? '' : 's' }}
                            </UiText>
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
                              :key="descWhole ? 'whole' : 'clamped'"
                              :html="description.html"
                              :clamp="descWhole ? '' : '160px'"
                              clamp-label="Show the whole description"
                              @click="emit('body-click', $event, description)"
                              @keydown.enter="emit('shot', $event)"
                            />
                          </Stack>
                        </Box>
                      </Stack>
                      <!-- A review: its words clamped; its threads are rows of their own. -->
                      <Stack
                        v-else-if="e.kind === 'review'"
                        gap="2"
                      >
                        <UiRichText
                          v-if="e.review.body"
                          :html="bodyHtml(e.review.body)"
                          clamp="72px"
                          clamp-label="Show the whole review"
                          @click="emit('shot', $event)"
                        />
                        <UiText
                          v-else
                          size="sm"
                          tone="muted"
                        >
                          A review without words of its own.
                        </UiText>
                        <Row v-if="e.review.url">
                          <UiLink
                            :href="e.review.url"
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
                      <Stack
                        v-else-if="e.kind === 'updates'"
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
                      <Stack
                        v-else-if="e.kind === 'push'"
                        gap="1"
                      >
                        <Row
                          v-for="c in e.commits"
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
                        <Row>
                          <UiButton
                            variant="tertiary"
                            size="small"
                            @click="tab = 'commits'"
                          >
                            Open in Commits
                          </UiButton>
                        </Row>
                      </Stack>
                      <UiText
                        v-else-if="e.kind === 'who'"
                        size="sm"
                        tone="muted"
                      >
                        {{ e.text }} · {{ ago(e.lastAt || e.at) }}
                      </UiText>
                      <UiRichText
                        v-else-if="e.kind === 'bot' && e.review"
                        :html="bodyHtml(e.review.body)"
                      />
                      <!-- A thread or a comment: the workspace's own card, its code and earlier replies as the section's filters say. -->
                      <ThreadCard
                        v-else-if="e.thread"
                        :thread="e.thread"
                        :pr="number"
                        :repo="repo"
                        :workspace="workspace.name"
                        :comment-style="commentStyle"
                        :discussing="threadDiscussing"
                        :sessions="threadSessions"
                        :raised="raised"
                        :state="states[e.thread.id] || null"
                        :selected="currentKey === e.key"
                        :in-diff="!!e.thread.path"
                        :code="partOn(sec.id, 'code')"
                        :latest="!partOn(sec.id, 'earlier')"
                        @discuss="pressDiscuss"
                        @session="rememberThreadSession"
                        @error="toast($event, 'error')"
                        @shot="emit('shot', $event)"
                        @in-diff="threadInDiff(e.thread)"
                      />
                    </UiFeedRow>
                  </Stack>
                </Box>
                <UiText
                  v-if="!sections.length"
                  size="sm"
                  tone="muted"
                >
                  Nothing has been said on it yet.
                </UiText>
              </Stack>
            </Stack>

            <!-- ── Commits: which of them Files changed shows ── -->
            <Box
              v-else-if="detail && tab === 'commits'"
              id="pr-view-commits"
              role="tabpanel"
              aria-labelledby="pr-view-tab-commits"
            >
              <Stack gap="2">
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
                  <ActionButton
                    v-if="detail.meta.ci?.failing"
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
                <UiText
                  v-if="!sheetNarrow"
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
                                  @click="toTracker(`t:${ t.id }`)"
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
                                  :sessions="threadSessions"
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
                                @click="toTracker(`l:${ c.id }`)"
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
                                      @click="toTracker(`t:${ t.id }`)"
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
                                      :sessions="threadSessions"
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
                                    @click="toTracker(`l:${ c.id }`)"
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
    <!-- The phone's caret: the desktop caret's rows, in the same order. -->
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
