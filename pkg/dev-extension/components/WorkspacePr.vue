<script setup lang="ts">
// The pull request a workspace is for, and the review of it.
//
// The harness's PR review surface, ported: the full diff with GitHub's comments and the local
// pending ones inline, a file tree that is also the index of every comment, the review agent
// docked over the diff, a discussion under any comment, and submission of the approved comments
// to GitHub as one review. Same layout, same interactions, same names for things; what differs
// is where the pieces live. Comments and the review's progress are in the in-cluster API
// (reviews.ts), the agent and every discussion are conversations in Extension Studio's agent
// pod drawn by the Studio's own terminal (StudioTerminal), and GitHub is reached from the
// browser with the person's own token.
import {
  computed, onBeforeUnmount, onMounted, reactive, ref, watch, nextTick
} from 'vue';
import { useStore } from 'vuex';
import { watchPopouts } from '../md-popout.mjs';
import { movedNote } from '../review-anchors.mjs';
import {
  parseHunks, highlightRows, hl, renderMd
} from './pr/diff';
import type { DiffRow } from './pr/diff';
import { Banner } from '@components/Banner';
import {
  Box, Card, Row, Spacer, SplitLayout, Stack, UiBadge, UiButton, UiChip, UiCode, UiIcon, UiLink, UiRichText, UiSpinner, UiText, UiTextarea
} from '../ui';
import StudioTerminal from './StudioTerminal.vue';
import CommentDiscussion from './pr/CommentDiscussion.vue';
import CommentAttachments from './pr/CommentAttachments.vue';
import PrButton from './pr/PrButton.vue';
import { vGrow } from './pr/grow';
import PrBadge from './pr/PrBadge.vue';
import DevDialog from './DevDialog.vue';
import { useAsk } from './ask';
import {
  prDetail, holdPr, addComment, updateComment, deleteComment, approvePr, submitReview, mergePr,
  replyToComment, prFile, commitsDiff, ciFailures, ciFailureDetail, reviewRun, cancelReview,
  startPrReview, startCiTriage, DEFAULT_REPO
} from '../reviews';
import type { LocalComment, ReviewRun } from '../reviews';
import { paneCommand } from '../conversations';
import { workspaceRepo } from '../workspace-status';
import {
  openDiscussions as sharedDiscussions, discussionsOf, onDiscussions, rememberDiscussion as shareDiscussion, forgetDiscussion as unshareDiscussion
} from '../open-discussions';
import { listConversations } from '../conversations';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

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
}>();

const store = useStore();

function toast(message: string, kind: 'success' | 'error' | 'info' = 'success', title = '') {
  store.dispatch(`growl/${ kind }`, { title: title || (kind === 'error' ? 'Pull request' : ''), message, timeout: kind === 'error' ? 8000 : 4000 }, { root: true });
}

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
const showConversation = ref(false);
// ── Commit range selection ──
const showCommits = ref(false);
const selectedShas = ref<Set<string>>(new Set());
const lastPicked = ref<string | null>(null);
const combinedDiff = ref(true);
const rangeFiles = ref<Json[] | null>(null);
const rangeLoading = ref(false);
/** This pull request as dev-api pushes it: its item and its review document (holdPr, step 14). */
let stopPr: (() => void) | null = null;
/** Set before the hub is touched, so the awaited half of `onMounted` cannot subscribe after this is gone. */
let unmounted = false;

async function load() {
  if (!number.value) {
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    detail.value = await prDetail(number.value, repo.value);
    localComments.value = detail.value.localComments || [];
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
  if (d?.meta?.ci?.failing && !failures.value) {
    ciFailures(number.value, repo.value).then((got) => {
      failures.value = failures.value || got;
    }).catch(() => {});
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
  if (rootEl.value) {
    rootObserver.observe(rootEl.value);
  }
  // Comments on this page are drawn with `renderMd` straight into `v-html` rather than through
  // the Markdown component, so the popouts are armed here as well: one watcher over the whole
  // panel, covering every comment it has now and every one it loads later.
  stopPopouts = watchPopouts(rootEl.value);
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

onBeforeUnmount(() => {
  unmounted = true;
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
const expandedGaps = reactive(new Set<string>());

function buildRows(file: Json): DiffRow[] {
  const hunks = parseHunks(file.patch);

  if (!hunks.length) {
    return [];
  }
  const content = fileContents.get(file.path);
  const canExpand = file.status !== 'removed';
  const rows: DiffRow[] = [];
  let nextOld = 1;
  let nextNew = 1;

  const pushGap = (endNew: number, deltaOld: number, unknownEnd = false) => {
    if (!canExpand) {
      return;
    }
    const startNew = nextNew;
    const count = unknownEnd ? null : endNew - startNew + 1;

    if (!unknownEnd && (count as number) <= 0) {
      return;
    }
    const gapId = `${ file.path }@${ startNew }`;

    if (expandedGaps.has(gapId) && Array.isArray(content) && !unknownEnd) {
      for (let n = startNew; n <= endNew; n++) {
        rows.push({ type: 'ctx', oldN: n + deltaOld, newN: n, text: content[n - 1] ?? '' });
      }
    } else {
      rows.push({ type: 'expand', oldN: null, newN: null, text: '', gapId, count, deltaOld });
    }
  };

  for (const h of hunks) {
    pushGap(h.newStart - 1, h.oldStart - h.newStart);
    rows.push(...h.rows);
    nextOld = h.oldNext;
    nextNew = h.newNext;
  }
  if (Array.isArray(content)) {
    let len = content.length;

    if (len && content[len - 1] === '') {
      len--;
    }
    pushGap(len, nextOld - nextNew);
  } else {
    pushGap(0, nextOld - nextNew, true);
  }

  return rows;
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
  expandedGaps.add(row.gapId);
}

interface RowView {
  row: DiffRow;
  gh: Json[];
  local: LocalComment[];
}

interface FileView {
  file: Json;
  rows: RowView[];
  unanchoredGh: Json[];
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

const fileViews = computed<FileView[]>(() => {
  if (!detail.value) {
    return [];
  }
  const ghByFile = new Map<string, Json[]>();

  for (const c of detail.value.reviewComments || []) {
    const key = normPath(c.path);

    if (!ghByFile.has(key)) {
      ghByFile.set(key, []);
    }
    ghByFile.get(key)!.push(c);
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
    const gh = ghByFile.get(normPath(file.path)) || [];
    const local = localByFile.get(normPath(file.path)) || [];
    const placedGh = new Set<number>();
    const placedLocal = new Set<number>();
    const built = buildRows(file);

    highlightRows(file.path, built);
    const rows: RowView[] = built.map((row) => {
      const ghHere = gh.filter((c) => matchesRow(row, c.side, c.line));
      const localHere = local.filter((c) => matchesRow(row, c.side || 'RIGHT', c.line));

      ghHere.forEach((c) => placedGh.add(c.id));
      localHere.forEach((c) => placedLocal.add(c.id));

      return { row, gh: ghHere, local: localHere };
    });

    return {
      file,
      rows,
      unanchoredGh:    gh.filter((c) => !placedGh.has(c.id)),
      unanchoredLocal: local.filter((c) => !placedLocal.has(c.id)),
      ghCount:         gh.length,
      localCount:      local.length,
    };
  });
});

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
  const table = el?.querySelector('.diff-table') as HTMLElement | null;

  if (table?.offsetHeight) {
    fileHeights.set(path, table.offsetHeight);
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
let hoveredEl: HTMLElement | null = null;

function hoverCommentEnter(path: string, cl: CommentLine) {
  hoverCommentLeave();
  const fileEl = fileEls.get(path);

  if (!fileEl) {
    return;
  }
  const sel = cl.localId != null ? `[data-local-comment="${ cl.localId }"]` : `[data-gh-comment="${ cl.ghId }"]`;
  const el = fileEl.querySelector(sel) as HTMLElement | null;

  if (!el) {
    return;
  }
  el.classList.add('nav-hover');
  hoveredEl = el;
}

function hoverCommentLeave() {
  hoveredEl?.classList.remove('nav-hover');
  hoveredEl = null;
}
const navEls = new Map<string, HTMLElement>();
const filenavEl = ref<HTMLElement | null>(null);

// The changed-files navigator as a tree rather than a column of full paths.
interface NavRow {
  kind: 'dir' | 'file';
  key: string;
  name: string;
  depth: number;
  path: string;
  fv?: FileView;
}

const collapsedDirs = ref<Set<string>>(new Set());
// Narrow screens: the file navigator is an overlay opened from a button.
const filesOpen = ref(false);

function toggleDir(path: string) {
  const next = new Set(collapsedDirs.value);

  if (next.has(path)) {
    next.delete(path);
  } else {
    next.add(path);
  }
  collapsedDirs.value = next;
}

const navRows = computed<NavRow[]>(() => {
  interface Node { children: Map<string, Node>; files: FileView[] }
  const root: Node = { children: new Map(), files: [] };

  for (const fv of fileViews.value) {
    const parts = fv.file.path.split('/');
    let node = root;

    for (const dir of parts.slice(0, -1)) {
      let next = node.children.get(dir);

      if (!next) {
        next = { children: new Map(), files: [] }; node.children.set(dir, next);
      }
      node = next;
    }
    node.files.push(fv);
  }
  const rows: NavRow[] = [];
  const walk = (node: Node, prefix: string, depth: number) => {
    for (const [name, child] of node.children) {
      let label = name;
      let path = prefix ? `${ prefix }/${ name }` : name;
      let cur = child;

      while (!cur.files.length && cur.children.size === 1) {
        const [onlyName, only] = [...cur.children][0];

        label += `/${ onlyName }`;
        path += `/${ onlyName }`;
        cur = only;
      }
      rows.push({ kind: 'dir', key: `dir:${ path }`, name: label, depth, path });
      if (!collapsedDirs.value.has(path)) {
        walk(cur, path, depth + 1);
      }
    }
    for (const fv of node.files) {
      rows.push({
        kind:  'file',
        key:   fv.file.path,
        name:  fv.file.path.split('/').pop() || fv.file.path,
        depth,
        path:  fv.file.path,
        fv,
      });
    }
  };

  walk(root, '', 0);

  return rows;
});
const bodyEl = ref<HTMLElement | null>(null);

function setNavEl(path: string, el: unknown) {
  if (el instanceof HTMLElement) {
    navEls.set(path, el);
  } else {
    navEls.delete(path);
  }
}

function updateActiveFile() {
  const scroller = bodyEl.value;

  if (!scroller) {
    return;
  }
  if (prLevelComments.value.length && scroller.scrollTop < 40) {
    activeFile.value = '';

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
  if (best && best !== activeFile.value) {
    activeFile.value = best;
    const navEl = navEls.get(best);

    if (navEl && filenavEl.value) {
      const nr = navEl.getBoundingClientRect();
      const fr = filenavEl.value.getBoundingClientRect();

      if (nr.top < fr.top || nr.bottom > fr.bottom) {
        navEl.scrollIntoView({ block: 'nearest' });
      }
    }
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
  for (const c of (detail.value?.reviewComments || [])) {
    if (normPath(c.path) !== normPath(fv.file.path)) {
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
  requestAnimationFrame(() => {
    const sel = cl.localId != null ? `[data-local-comment="${ cl.localId }"]` : `[data-gh-comment="${ cl.ghId }"]`;
    const target = fileEl.querySelector(sel) as HTMLElement | null;

    (target || fileEl).scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function toggleCollapse(path: string) {
  if (collapsedFiles.has(path)) {
    collapsedFiles.delete(path);
  } else {
    collapsedFiles.add(path);
  }
}

function scrollToTop() {
  filesOpen.value = false;
  bodyEl.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

function scrollToFile(path: string) {
  filesOpen.value = false;
  collapsedFiles.delete(path);
  requestAnimationFrame(() => {
    fileEls.get(path)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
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

function age(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60_000);

  if (mins < 60) {
    return `${ Math.max(mins, 0) }m`;
  }
  const hours = Math.floor(mins / 60);

  if (hours < 24) {
    return `${ hours }h`;
  }

  return `${ Math.floor(hours / 24) }d`;
}

function stateTone(state: string): 'open' | 'merged' | 'closed' | 'neutral' {
  const s = (state || '').toUpperCase();

  if (s === 'OPEN') {
    return 'open';
  }
  if (s === 'MERGED') {
    return 'merged';
  }
  if (s === 'CLOSED') {
    return 'closed';
  }

  return 'neutral';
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
const rootEl = ref<HTMLElement | null>(null);
/** Stops the popout watcher; see md-popout.mjs. */
let stopPopouts = () => {};
const reviewPanelHeight = ref(320);
let rootObserver: ResizeObserver | null = null;

function sizeReviewPanel() {
  const total = rootEl.value?.clientHeight || 0;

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
const showFailures = ref(false);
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
  if (!await ask({
    title: `Squash and merge #${ number.value }?`, message: detail.value.meta.title, confirmLabel: 'Squash and merge'
  })) {
    return;
  }
  merging.value = true;
  try {
    await mergePr(number.value, repo.value);
    toast(`#${ number.value } squashed and merged. The workspace stays until you delete it.`);
    await load();
  } catch (e: Json) {
    toast(`Merge failed: ${ e?.message || e }`, 'error');
  } finally {
    merging.value = false;
  }
}

// ── Replying to an existing GitHub comment ──
const replyingTo = ref<number | null>(null);
const replyDraft = ref('');
const replySending = ref(false);

function toggleReply(id: number) {
  replyingTo.value = replyingTo.value === id ? null : id;
  replyDraft.value = '';
}

async function sendReply(id: number) {
  const body = replyDraft.value.trim();

  if (!body || replySending.value) {
    return;
  }
  replySending.value = true;
  try {
    await replyToComment(number.value, id, body, repo.value);
    replyingTo.value = null;
    replyDraft.value = '';
    toast('Reply posted');
    await load();
  } catch (e: Json) {
    toast(`Reply failed: ${ e?.message || e }`, 'error');
  } finally {
    replySending.value = false;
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
  shipping.value = true;
  try {
    const r = await approvePr(number.value, shipBody.value.trim(), repo.value);

    shipOpen.value = false;
    shipBody.value = '';
    toast(r.discarded ? `Approved - ${ r.discarded } pending comment${ r.discarded === 1 ? '' : 's' } discarded` : 'Approved');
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

// ── Mobile: comments first ──
const isNarrow = ref(false);
let narrowMq: MediaQueryList | null = null;
const onNarrow = (e: MediaQueryListEvent | MediaQueryList) => {
  isNarrow.value = e.matches;
};

const mobileView = ref<'comments' | 'diff'>('comments');

interface CommentCard {
  id: number;
  kind: 'local' | 'github';
  path: string | null;
  line: number | null;
  side: string;
  body: string;
  status: string;
  comment?: LocalComment;
  author?: string;
  context: DiffRow[];
}

const CONTEXT_RADIUS = 4;

function contextFor(path: string | null, line: number | null): DiffRow[] {
  if (!path || line == null) {
    return [];
  }
  const fv = fileViews.value.find((f) => normPath(f.file.path) === normPath(path));

  if (!fv) {
    return [];
  }
  const rows = fv.rows.map((r) => r.row).filter((r) => r.type !== 'expand');
  const at = rows.findIndex((r) => r.newN === line || (r.newN == null && r.oldN === line));

  if (at === -1) {
    return rows.slice(0, CONTEXT_RADIUS * 2);
  }

  return rows.slice(Math.max(0, at - CONTEXT_RADIUS), at + CONTEXT_RADIUS + 1);
}

const commentCards = computed<CommentCard[]>(() => {
  const cards: CommentCard[] = [];

  for (const c of openComments.value) {
    cards.push({
      id:      c.id,
      kind:    'local',
      path:    c.path || null,
      line:    c.line,
      side:    c.side || 'RIGHT',
      body:    c.body,
      status:  c.status,
      comment: c,
      context: contextFor(c.path || null, c.line),
    });
  }
  for (const g of detail.value?.reviewComments || []) {
    cards.push({
      id:      g.id,
      kind:    'github',
      path:    g.path || null,
      line:    g.line,
      side:    g.side || 'RIGHT',
      body:    g.body,
      status:  g.pending ? 'pending on GitHub' : 'posted',
      author:  g.author,
      context: contextFor(g.path || null, g.line),
    });
  }

  return cards.sort((a, b) => {
    if (!a.path !== !b.path) {
      return a.path ? 1 : -1;
    }

    return (a.path || '').localeCompare(b.path || '') || (a.line || 0) - (b.line || 0);
  });
});

const expandedCard = ref<string | null>(null);

function cardKey(card: CommentCard): string {
  return `${ card.kind }-${ card.id }`;
}

function toggleCard(card: CommentCard): void {
  const key = cardKey(card);
  const opening = expandedCard.value !== key;

  expandedCard.value = opening ? key : null;
  if (opening) {
    nextTick(() => {
      document.querySelector(`[data-card="${ key }"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
}

function isExpanded(card: CommentCard): boolean {
  return expandedCard.value === cardKey(card);
}

function cardPreview(body: string): string {
  return (body || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[attach:[^\]]*\]\]/g, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

watch(() => commentCards.value.length, (n) => {
  if (n && expandedCard.value === null) {
    expandedCard.value = cardKey(commentCards.value[0]);
  }
});

function fileLabel(path: string | null): string {
  if (!path) {
    return 'PR-level';
  }
  const parts = path.split('/');

  return parts[parts.length - 1];
}

function showInDiff(card: CommentCard) {
  mobileView.value = 'diff';
  if (card.path) {
    nextTick(() => scrollToFile(card.path as string));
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
const discussionSeeds = reactive(new Map<number, string>());
// A conversation about the composer's line selection (no comment filed).
const composerDiscussion = ref<{ path: string; line: number; startLine: number | null; side: string; code: string; seed: string; session?: string } | null>(null);

function discuss(c: LocalComment) {
  if (openDiscussions.has(c.id)) {
    openDiscussions.delete(c.id);
    unshareDiscussion(repo.value, number.value, c.id);
  } else {
    openDiscussions.add(c.id);
    saveShared(c.id, discussionSessions.get(c.id) || '');
  }
  persistUiState();
}

function closeDiscussion(id: number) {
  openDiscussions.delete(id);
  unshareDiscussion(repo.value, number.value, id);
  persistUiState();
}

function rememberDiscussion(id: number, session: string) {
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

function saveShared(id: number, session: string) {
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
  }
  for (const [id, d] of Object.entries(open)) {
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

const stopShared = onDiscussions((all) => {
  if (begun && number.value) {
    mergeShared(discussionsOf(all, repo.value, number.value));
  }
});

// ── Persisted panel state ──
const STATE_KEY = () => `dev-extension.pr-review.${ number.value }`;

function persistUiState() {
  try {
    localStorage.setItem(STATE_KEY(), JSON.stringify({
      discussions:         [...openDiscussions],
      discussionSessions:  [...discussionSessions.entries()],
      discussionMade:      [...discussionMade.entries()],
      composerDiscussion:  composerDiscussion.value,
      reviewSession:       reviewSession.value,
      showReviewPanel:     showReviewPanel.value,
      showConversation:    showConversation.value,
    }));
  } catch { /* ignore */ }
}

function restoreUiState() {
  try {
    const raw = localStorage.getItem(STATE_KEY());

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
    if (s.showConversation) {
      showConversation.value = true;
    }
  } catch { /* ignore */ }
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

function discussComposer() {
  const cmp = composer.value;

  if (!cmp) {
    return;
  }
  composerDiscussion.value = {
    path:      cmp.path,
    line:      cmp.line,
    startLine: cmp.startLine,
    side:      cmp.side,
    code:      selectedCode(cmp),
    seed:      composerDraft.value.trim(),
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

// ── Manual editing of a local comment's body ──
const editingId = ref<number | null>(null);
const editDraft = ref('');

function startEdit(c: LocalComment) {
  editingId.value = c.id;
  editDraft.value = c.body;
}

function cancelEdit() {
  editingId.value = null;
}

async function saveEdit(c: LocalComment) {
  const body = editDraft.value.trim();

  if (!body) {
    return;
  }
  try {
    const updated = await updateComment(number.value, c.id, { body }, repo.value);

    localComments.value = localComments.value.map((x) => (x.id === c.id ? updated : x));
    editingId.value = null;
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

async function doSubmit() {
  if (!canSubmit.value || submitting.value) {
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
    confirmLabel: 'Post comments',
  });

  if (note === null) {
    return;
  }
  submitting.value = true;
  try {
    const r = await submitReview(number.value, repo.value, 'COMMENT', note);

    toast(`Posted ${ r.posted } comment${ r.posted === 1 ? '' : 's' } to GitHub as one review.${ movedNote(r.moved) }${ r.url ? ` ${ r.url }` : '' }`);
    await load();
  } catch (e: Json) {
    toast(`Submit failed: ${ e?.message || e }`, 'error');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Stack
    ref="rootEl"
    gap="3"
    fill
  >
    <Banner
      v-if="resolveMessage"
      color="info"
      :label="resolveMessage"
    />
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
      <Box
        pad="3"
        tone="raised"
        bordered
        radius="card"
      >
        <Stack gap="2">
          <Row
            gap="3"
            align="center"
            justify="between"
            wrap
          >
            <Row
              gap="2"
              align="center"
              wrap
            >
              <PrBadge
                v-if="detail"
                :tone="stateTone(detail.meta.state)"
              >
                {{ detail.meta.state.toLowerCase() }}
              </PrBadge>
              <UiLink
                v-if="detail"
                :href="detail.meta.url"
                external
              >
                #{{ number }}
              </UiLink>
              <UiText
                v-else
                weight="semibold"
              >
                #{{ number }}
              </UiText>
              <UiText weight="semibold">
                {{ detail?.meta.title || 'Loading...' }}
              </UiText>
              <PrBadge
                v-if="detail?.meta.approved"
                tone="success"
                title="Approved, with no outstanding changes requested"
              >
                ✓ approved
              </PrBadge>
            </Row>
            <Row
              gap="2"
              align="center"
              wrap
            >
              <PrButton
                v-if="detail && detail.meta.state === 'OPEN' && !detail.meta.approved"
                size="sm"
                :variant="shipOpen ? 'accent' : 'default'"
                title="Approve this PR now (pending comments are discarded)"
                @click="shipOpen = !shipOpen"
              >
                Ship It
              </PrButton>
              <PrButton
                v-if="detail?.meta.approved && !detail.meta.merged && detail.meta.state === 'OPEN'"
                size="sm"
                variant="success"
                :disabled="merging || !!mergeBlocker"
                :title="mergeBlocker || 'Squash and merge this approved PR'"
                @click="doMerge"
              >
                {{ merging ? 'Merging…' : (mergeBlocker ? 'Waiting for CI' : 'Squash & merge') }}
              </PrButton>
              <UiBadge
                v-if="runLabel"
                :tone="run?.state === 'failed' ? 'error' : runActive ? 'working' : 'muted'"
                :title="run?.note || ''"
              >
                <UiSpinner
                  v-if="runActive"
                  size="sm"
                />
                {{ runLabel }}
              </UiBadge>
              <PrButton
                v-if="runActive || runIdle"
                size="sm"
                variant="danger"
                title="Stop the agent and all of its subagents"
                @click="cancelRun"
              >
                Cancel
              </PrButton>
              <PrButton
                size="sm"
                :variant="showReviewPanel ? 'accent' : 'default'"
                :disabled="startingReview"
                data-testid="pr-review-agent"
                @click="startReview()"
              >
                {{ startingReview ? 'Starting…' : (runActive || runIdle || reviewLive ? (showReviewPanel ? 'Hide agent' : 'Show agent') : 'Review / Respond') }}
              </PrButton>
              <PrButton
                v-if="pendingCount && openComments.length > 1"
                size="sm"
                title="Mark every pending comment good"
                @click="approveAll"
              >
                Mark all good
              </PrButton>
              <PrButton
                v-if="canSubmit"
                size="sm"
                variant="primary"
                :disabled="submitting"
                data-testid="pr-submit"
                @click="doSubmit"
              >
                {{ submitting ? 'Posting…' : `Submit ${ approvedCount } to GitHub` }}
              </PrButton>
            </Row>
          </Row>
          <Row
            v-if="detail"
            gap="2"
            align="center"
            wrap
          >
            <UiText
              size="xs"
              tone="muted"
            >
              {{ detail.meta.author }} · {{ detail.meta.baseRef }} ← {{ detail.meta.headRef }} ·
            </UiText>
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
              · {{ detail.meta.changedFiles }} files
            </UiText>
            <UiChip
              size="xs"
              :selected="showCommits"
              @click="showCommits = !showCommits"
            >
              {{ commitLabel }} ({{ (detail.commits || []).length }} commits)
            </UiChip>
            <UiChip
              v-if="detail.meta.ci"
              size="xs"
              :selected="showFailures"
              :tone="detail.meta.ci.failing ? 'error' : detail.meta.ci.pending ? 'attention' : 'done'"
              :title="detail.meta.ci.failing ? 'Which checks failed, and why' : ''"
              @click="showFailures = !showFailures"
            >
              <template v-if="detail.meta.ci.failing">
                {{ detail.meta.ci.failing }} check{{ detail.meta.ci.failing === 1 ? '' : 's' }} failing
              </template>
              <template v-else-if="detail.meta.ci.pending">
                {{ detail.meta.ci.pending }} check{{ detail.meta.ci.pending === 1 ? '' : 's' }} running
              </template>
              <template v-else>
                CI green
              </template>
            </UiChip>
          </Row>
        </Stack>
      </Box>

      <Box
        v-if="shipOpen"
        pad="3"
        tone="raised"
        bordered
        radius="card"
      >
        <Stack gap="2">
          <UiTextarea
            v-model="shipBody"
            v-grow
            placeholder="Optional comment to go with the approval…"
          />
          <Row
            gap="2"
            align="center"
            justify="end"
          >
            <UiText
              v-if="openComments.length"
              size="xs"
              tone="attention"
            >
              {{ openComments.length }} pending comment{{ openComments.length === 1 ? '' : 's' }} will be discarded.
            </UiText>
            <PrButton
              size="mini"
              @click="shipOpen = false"
            >
              Cancel
            </PrButton>
            <PrButton
              size="mini"
              variant="primary"
              :disabled="shipping"
              @click="shipIt"
            >
              {{ shipping ? 'Approving…' : 'Approve & submit' }}
            </PrButton>
          </Row>
        </Stack>
      </Box>

      <Box
        v-if="showFailures && detail?.meta.ci"
        pad="3"
        tone="raised"
        bordered
        radius="card"
      >
        <Stack gap="2">
          <Row
            gap="2"
            align="center"
          >
            <UiText
              v-if="!detail.meta.ci.failing"
              size="sm"
            >
              {{ detail.meta.ci.pending ? 'Checks are still running.' : `All ${ detail.meta.ci.total } checks passed.` }}
            </UiText>
            <UiText
              v-else-if="!failures"
              size="sm"
              tone="muted"
            >
              Reading the failing checks…
            </UiText>
            <UiText
              v-else
              size="sm"
            >
              {{ failures.checks?.length || 0 }} failing check{{ (failures.checks?.length || 0) === 1 ? '' : 's' }} on {{ detail.meta.headSha.slice(0, 7) }}
            </UiText>
            <Spacer />
            <PrButton
              v-if="detail.meta.ci.failing"
              size="mini"
              variant="accent"
              :disabled="triaging"
              title="A conversation that decides whether the failures are this PR's and fixes or re-runs accordingly"
              @click="triageCi"
            >
              {{ triaging ? 'Opening…' : 'Fix CI with the agent' }}
            </PrButton>
            <PrButton
              size="mini"
              @click="showFailures = false"
            >
              Done
            </PrButton>
          </Row>
          <Stack
            v-for="check in (failures?.checks || [])"
            :key="check.id"
            gap="1"
          >
            <Row
              gap="2"
              align="center"
            >
              <UiButton
                variant="tertiary"
                size="small"
                @click="openFailure(check)"
              >
                <UiText size="xs">
                  {{ failureOpen !== check.id ? '▸' : '▾' }} {{ check.name }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ check.conclusion }}
                </UiText>
              </UiButton>
              <UiLink
                :href="check.url"
                external
              >
                log
              </UiLink>
            </Row>
            <Box
              v-if="failureOpen === check.id"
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
            >
              PR #{{ number }} — files pending comments as it works · conversation {{ reviewSession }} in {{ workspace.name }}
            </UiText>
            <Spacer />
            <PrButton
              variant="ghost"
              size="mini"
              title="Close panel (agent keeps running)"
              @click="showReviewPanel = false; persistUiState()"
            >
              &times;
            </PrButton>
          </Row>
          <StudioTerminal
            :key="reviewSession"
            :session="reviewSession"
            :command="paneCommand(workspace.name, reviewSession)"
            @state="reviewTermState = $event"
          />
        </Stack>
      </Box>

      <Box
        v-if="showCommits && detail"
        pad="3"
        tone="raised"
        bordered
        radius="card"
      >
        <Stack gap="2">
          <Row
            gap="2"
            align="center"
            wrap
          >
            <UiText size="sm">
              Showing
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
            <PrButton
              size="mini"
              @click="selectAllCommits"
            >
              All commits
            </PrButton>
            <PrButton
              size="mini"
              @click="showCommits = false"
            >
              Done
            </PrButton>
          </Row>
          <UiChip
            v-for="(c, i) in (detail.commits || [])"
            :key="c.sha"
            size="sm"
            :selected="commitSelected(c.sha)"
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
            <UiText
              size="xs"
              truncate
            >
              {{ c.message }}
            </UiText>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ c.author }}
            </UiText>
          </UiChip>
        </Stack>
      </Box>

      <Row
        v-if="openComments.length || submittedComments.length"
        gap="2"
        align="center"
        wrap
      >
        <template v-if="openComments.length">
          <UiText
            size="sm"
            weight="medium"
          >
            {{ approvedCount }}/{{ openComments.length }} comments approved
          </UiText>
          <UiText
            v-if="pendingCount"
            size="xs"
            tone="muted"
          >
            — approve every pending comment to enable submission
          </UiText>
        </template>
        <UiText
          v-if="submittedComments.length"
          size="xs"
          tone="muted"
        >
          {{ openComments.length ? ' · ' : '' }}{{ submittedComments.length }} already submitted to GitHub
        </UiText>
        <UiText
          v-if="orphanedComments.length"
          size="xs"
          tone="muted"
        >
          · {{ orphanedComments.length }} reference paths not in this diff
        </UiText>
      </Row>

      <Banner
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
          Loading PR #{{ number }}...
        </UiText>
      </Row>

      <SplitLayout
        v-if="detail"
        side-width="260px"
        gap="3"
        fill
      >
        <template #side>
          <Box
            ref="filenavEl"
            as="aside"
            pad="2"
            tone="raised"
            bordered
            radius="card"
            scroll="y"
            fill
          >
            <Stack gap="1">
              <Row
                v-if="prLevelComments.length"
                gap="2"
                align="center"
                justify="between"
                title="The review body, at the top of the PR"
                @click="scrollToTop()"
              >
                <UiText
                  size="sm"
                  :weight="activeFile === '' ? 'semibold' : 'normal'"
                  :tone="activeFile === '' ? 'accent' : 'default'"
                >
                  root
                </UiText>
                <UiBadge
                  size="xs"
                  :tone="prLevelComments.every(c => c.status === 'approved') ? 'done' : 'attention'"
                >
                  <UiIcon
                    name="icon-comment"
                    size="xs"
                  />
                  {{ prLevelComments.length }}
                </UiBadge>
              </Row>
              <template
                v-for="row in navRows"
                :key="row.key"
              >
                <Row
                  v-if="row.kind === 'dir'"
                  gap="1"
                  align="center"
                  :title="row.path"
                  @click="toggleDir(row.path)"
                >
                  <UiText
                    size="xs"
                    tone="muted"
                  >
                    {{ collapsedDirs.has(row.path) ? '▸' : '▾' }}
                  </UiText>
                  <UiText
                    size="xs"
                    tone="muted"
                    truncate
                  >
                    {{ row.name }}
                  </UiText>
                </Row>
                <template v-else-if="row.fv">
                  <Row
                    :ref="(el) => setNavEl(row.fv!.file.path, el)"
                    gap="2"
                    align="center"
                    justify="between"
                    :title="row.fv.file.path"
                    @click="scrollToFile(row.fv.file.path)"
                  >
                    <UiText
                      size="xs"
                      :weight="activeFile === row.fv.file.path ? 'semibold' : 'normal'"
                      :tone="activeFile === row.fv.file.path ? 'accent' : 'default'"
                      truncate
                    >
                      {{ row.name }}
                    </UiText>
                    <UiBadge
                      v-if="row.fv.ghCount + row.fv.localCount > 0"
                      size="xs"
                      :tone="commentTone(row.fv) === 'approved' ? 'done' : commentTone(row.fv) === 'pending' ? 'attention' : 'muted'"
                      :title="`${ row.fv.localCount } pending/approved local, ${ row.fv.ghCount } GitHub`"
                    >
                      <UiIcon
                        name="icon-comment"
                        size="xs"
                      />
                      {{ row.fv.ghCount + row.fv.localCount }}
                    </UiBadge>
                  </Row>
                  <Stack
                    v-if="activeFile === row.fv.file.path && commentLines(row.fv).length"
                    gap="1"
                  >
                    <UiButton
                      v-for="cl in commentLines(row.fv)"
                      :key="cl.key"
                      variant="tertiary"
                      size="small"
                      @click.stop="scrollToComment(row.fv!.file.path, cl)"
                      @mouseenter="hoverCommentEnter(row.fv!.file.path, cl)"
                      @mouseleave="hoverCommentLeave()"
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
              </template>
            </Stack>
          </Box>
        </template>

        <Stack
          gap="3"
          fill
        >
          <Row
            v-if="isNarrow"
            gap="2"
            align="center"
          >
            <PrButton
              size="sm"
              :variant="mobileView === 'comments' ? 'primary' : 'default'"
              @click="mobileView = 'comments'"
            >
              Comments <UiText v-if="commentCards.length">({{ commentCards.length }})</UiText>
            </PrButton>
            <PrButton
              size="sm"
              :variant="mobileView === 'diff' ? 'primary' : 'default'"
              @click="mobileView = 'diff'"
            >
              Diff
            </PrButton>
            <PrButton
              size="sm"
              variant="ghost"
              @click="filesOpen = !filesOpen"
            >
              Files
            </PrButton>
          </Row>

          <Stack
            v-if="isNarrow && mobileView === 'comments'"
            gap="2"
          >
            <UiText
              v-if="!commentCards.length"
              as="p"
              size="sm"
              tone="muted"
            >
              No comments on this PR yet.
            </UiText>

            <Card
              v-for="card in commentCards"
              :key="cardKey(card)"
              as="article"
              pad="3"
              :data-card="cardKey(card)"
            >
              <Stack gap="2">
                <Row
                  gap="2"
                  align="center"
                  @click="toggleCard(card)"
                >
                  <UiText size="xs">
                    {{ isExpanded(card) ? '▾' : '▸' }}
                  </UiText>
                  <UiText
                    size="sm"
                    weight="medium"
                    truncate
                  >
                    {{ fileLabel(card.path) }}<UiText
                      v-if="card.line"
                      size="xs"
                      tone="muted"
                    >:{{ card.line }}</UiText>
                  </UiText>
                  <Spacer />
                  <PrBadge :tone="card.kind === 'github' ? 'neutral' : (card.status === 'approved' ? 'success' : 'warning')">
                    {{ card.kind === 'github' ? (card.author || 'github') : card.status }}
                  </PrBadge>
                </Row>

                <UiText
                  v-if="!isExpanded(card)"
                  as="p"
                  size="sm"
                  tone="muted"
                  @click="toggleCard(card)"
                >
                  {{ cardPreview(card.body) }}
                </UiText>

                <Box
                  v-if="isExpanded(card) && card.context.length"
                  pad="2"
                  tone="sunk"
                  radius="xs"
                >
                  <Stack gap="1">
                    <Row
                      v-for="(row, i) in card.context"
                      :key="i"
                      gap="2"
                    >
                      <UiText
                        size="xs"
                        mono
                        tone="muted"
                      >
                        {{ row.newN ?? row.oldN ?? '' }}
                      </UiText>
                      <UiText
                        size="xs"
                        mono
                        :tone="row.type === 'add' ? 'done' : row.type === 'del' ? 'error' : 'default'"
                      >
                        {{ row.text }}
                      </UiText>
                    </Row>
                  </Stack>
                </Box>

                <Stack
                  v-if="isExpanded(card) && editingId === card.id"
                  gap="2"
                >
                  <UiTextarea
                    v-model="editDraft"
                    v-grow
                  />
                  <Row gap="2">
                    <PrButton
                      size="sm"
                      variant="primary"
                      @click="saveEdit(card.comment!)"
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
                <UiRichText
                  v-else-if="isExpanded(card)"
                  :html="renderMd(card.body)"
                />

                <CommentAttachments
                  v-if="isExpanded(card) && card.comment?.attachments?.length"
                  :pr="number"
                  :attachments="card.comment.attachments"
                  :removable="card.kind === 'local'"
                  @remove="removeAttachment(card.comment!, $event)"
                />

                <Row
                  v-if="isExpanded(card)"
                  gap="2"
                  wrap
                >
                  <template v-if="card.kind === 'local'">
                    <PrButton
                      size="sm"
                      :variant="card.status === 'approved' ? 'success' : 'primary'"
                      @click="toggleApprove(card.comment!)"
                    >
                      {{ card.status === 'approved' ? 'Approved' : 'Mark good' }}
                    </PrButton>
                    <PrButton
                      size="sm"
                      @click="startEdit(card.comment!)"
                    >
                      Edit
                    </PrButton>
                    <PrButton
                      size="sm"
                      :variant="openDiscussions.has(card.id) ? 'accent' : 'default'"
                      @click="discuss(card.comment!)"
                    >
                      {{ openDiscussions.has(card.id) ? 'Discussing' : 'Discuss' }}
                    </PrButton>
                    <PrButton
                      size="sm"
                      variant="danger"
                      @click="removeComment(card.comment!)"
                    >
                      Delete
                    </PrButton>
                  </template>
                  <PrButton
                    v-if="card.path"
                    size="sm"
                    variant="ghost"
                    @click="showInDiff(card)"
                  >
                    In diff ↓
                  </PrButton>
                </Row>

                <CommentDiscussion
                  v-if="isExpanded(card) && card.comment && openDiscussions.has(card.id)"
                  :pr="number"
                  :repo="repo"
                  :workspace="workspace.name"
                  :comment="card.comment"
                  :session="discussionSessions.get(card.id) || ''"
                  :initial-message="discussionSeeds.get(card.id) || ''"
                  @session="rememberDiscussion(card.id, $event)"
                  @close="closeDiscussion(card.id)"
                />
              </Stack>
            </Card>
          </Stack>

          <Box
            v-show="!isNarrow || mobileView === 'diff'"
            ref="bodyEl"
            scroll="y"
            fill
            @scroll.passive="updateActiveFile"
          >
            <Stack gap="4">
              <Box
                as="section"
                pad="3"
                tone="raised"
                bordered
                radius="card"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <PrBadge tone="accent">
                      PR-level
                    </PrBadge>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      Posted at the top of the PR, not against a line — this becomes the review body.
                    </UiText>
                  </Row>
                  <template
                    v-for="c in prLevelComments"
                    :key="c.id"
                  >
                    <Box
                      pad="3"
                      tone="surface"
                      bordered
                      radius="ctl"
                      :data-local-comment="c.id"
                    >
                      <Stack gap="2">
                        <Row
                          gap="2"
                          align="center"
                          wrap
                        >
                          <UiText
                            size="xs"
                            weight="semibold"
                          >
                            {{ c.author || 'pending' }} · PR-level
                          </UiText>
                          <PrBadge :tone="c.status === 'approved' ? 'success' : 'warning'">
                            {{ c.status }}
                          </PrBadge>
                          <Spacer />
                          <Row gap="1">
                            <PrButton
                              size="mini"
                              variant="success"
                              @click="toggleApprove(c)"
                            >
                              {{ c.status === 'approved' ? 'Unapprove' : 'Mark good' }}
                            </PrButton>
                            <PrButton
                              size="mini"
                              @click="startEdit(c)"
                            >
                              Edit
                            </PrButton>
                            <PrButton
                              size="mini"
                              :variant="openDiscussions.has(c.id) ? 'accent' : 'default'"
                              @click="discuss(c)"
                            >
                              Discuss
                            </PrButton>
                            <PrButton
                              size="mini"
                              variant="danger"
                              @click="removeComment(c)"
                            >
                              Delete
                            </PrButton>
                          </Row>
                        </Row>
                        <Stack
                          v-if="editingId === c.id"
                          gap="2"
                        >
                          <UiTextarea
                            v-model="editDraft"
                            v-grow
                            @keydown.esc.prevent="cancelEdit"
                          />
                          <Row gap="2">
                            <PrButton
                              size="mini"
                              variant="success"
                              @click="saveEdit(c)"
                            >
                              Save
                            </PrButton>
                            <PrButton
                              size="mini"
                              @click="cancelEdit"
                            >
                              Cancel
                            </PrButton>
                          </Row>
                        </Stack>
                        <UiRichText
                          v-else
                          :html="renderMd(c.body)"
                        />
                        <CommentAttachments
                          v-if="c.attachments?.length"
                          :pr="number"
                          :attachments="c.attachments"
                          removable
                          @remove="removeAttachment(c, $event)"
                        />
                      </Stack>
                    </Box>
                    <CommentDiscussion
                      v-if="openDiscussions.has(c.id)"
                      :pr="number"
                      :repo="repo"
                      :workspace="workspace.name"
                      :comment="c"
                      :session="discussionSessions.get(c.id) || ''"
                      :initial-message="discussionSeeds.get(c.id) || ''"
                      @session="rememberDiscussion(c.id, $event)"
                      @close="closeDiscussion(c.id)"
                    />
                  </template>
                  <Stack
                    v-if="!prLevelComments.length"
                    gap="2"
                  >
                    <UiTextarea
                      v-model="prLevelDraft"
                      v-grow
                      :rows="2"
                      placeholder="Context for the whole PR — testing notes, what the recordings show, anything that isn't a change request."
                    />
                    <Row>
                      <PrButton
                        size="sm"
                        variant="primary"
                        :disabled="!prLevelDraft.trim() || prLevelSaving"
                        @click="addPrLevelComment"
                      >
                        {{ prLevelSaving ? 'Adding…' : 'Add PR-level comment' }}
                      </PrButton>
                    </Row>
                  </Stack>
                </Stack>
              </Box>

              <Box
                as="section"
                pad="3"
                tone="raised"
                bordered
                radius="card"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                    @click="showConversation = !showConversation; persistUiState()"
                  >
                    <UiText size="xs">
                      {{ showConversation ? '▾' : '▸' }}
                    </UiText>
                    <UiText weight="semibold">
                      Conversation
                    </UiText>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ (detail.discussion || []).length + (detail.meta.body ? 1 : 0) }} on GitHub - the description and every comment, as they are there
                    </UiText>
                  </Row>
                  <template v-if="showConversation">
                    <Box
                      v-if="detail.meta.body"
                      pad="3"
                      tone="surface"
                      bordered
                      radius="ctl"
                    >
                      <Stack gap="1">
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiText
                            size="xs"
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
                        </Row>
                        <UiRichText :html="renderMd(detail.meta.body)" />
                      </Stack>
                    </Box>
                    <Box
                      v-for="(c, i) in (detail.discussion || [])"
                      :key="i"
                      pad="3"
                      tone="surface"
                      bordered
                      radius="ctl"
                    >
                      <Stack gap="1">
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiText
                            size="xs"
                            weight="semibold"
                          >
                            {{ c.author }}
                          </UiText>
                          <UiText
                            size="xs"
                            tone="muted"
                          >
                            {{ age(c.createdAt) }} ago
                          </UiText>
                        </Row>
                        <UiRichText :html="renderMd(c.body)" />
                      </Stack>
                    </Box>
                    <UiText
                      v-if="!(detail.discussion || []).length && !detail.meta.body"
                      size="sm"
                      tone="muted"
                    >
                      No conversation.
                    </UiText>
                  </template>
                </Stack>
              </Box>

              <Box
                v-if="orphanedComments.length"
                as="section"
                pad="3"
                tone="raised"
                bordered
                radius="card"
              >
                <Stack gap="2">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <PrBadge tone="warning">
                      Not in this diff
                    </PrBadge>
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      These name a file the diff does not have. Edit the path, or delete them.
                    </UiText>
                  </Row>
                  <Box
                    v-for="c in orphanedComments"
                    :key="c.id"
                    pad="3"
                    tone="surface"
                    bordered
                    radius="ctl"
                    :data-local-comment="c.id"
                  >
                    <Stack gap="2">
                      <Row
                        gap="2"
                        align="center"
                        wrap
                      >
                        <UiText
                          size="xs"
                          weight="semibold"
                          mono
                        >
                          {{ c.path }}{{ c.line ? `:${ c.line }` : '' }}
                        </UiText>
                        <PrBadge :tone="c.status === 'approved' ? 'success' : 'warning'">
                          {{ c.status }}
                        </PrBadge>
                        <Spacer />
                        <Row gap="1">
                          <PrButton
                            size="mini"
                            variant="success"
                            @click="toggleApprove(c)"
                          >
                            {{ c.status === 'approved' ? 'Unapprove' : 'Mark good' }}
                          </PrButton>
                          <PrButton
                            size="mini"
                            @click="startEdit(c)"
                          >
                            Edit
                          </PrButton>
                          <PrButton
                            size="mini"
                            variant="danger"
                            @click="removeComment(c)"
                          >
                            Delete
                          </PrButton>
                        </Row>
                      </Row>
                      <Stack
                        v-if="editingId === c.id"
                        gap="2"
                      >
                        <UiTextarea
                          v-model="editDraft"
                          v-grow
                          @keydown.esc.prevent="cancelEdit"
                        />
                        <Row gap="2">
                          <PrButton
                            size="mini"
                            variant="success"
                            @click="saveEdit(c)"
                          >
                            Save
                          </PrButton>
                          <PrButton
                            size="mini"
                            @click="cancelEdit"
                          >
                            Cancel
                          </PrButton>
                        </Row>
                      </Stack>
                      <UiRichText
                        v-else
                        :html="renderMd(c.body)"
                      />
                    </Stack>
                  </Box>
                </Stack>
              </Box>

              <Box
                v-for="fv in fileViews"
                :key="fv.file.path"
                :ref="(el) => setFileEl(fv.file.path, el)"
                tone="surface"
                bordered
                radius="card"
              >
                <Stack gap="0">
                  <Box
                    pad="2"
                    tone="raised"
                    @click="toggleCollapse(fv.file.path)"
                  >
                    <Row
                      gap="2"
                      align="center"
                    >
                      <UiText size="xs">
                        {{ collapsedFiles.has(fv.file.path) ? '▸' : '▾' }}
                      </UiText>
                      <UiText
                        size="sm"
                        mono
                        weight="medium"
                        truncate
                      >
                        {{ fv.file.path }}
                      </UiText>
                      <Spacer />
                      <Row
                        gap="2"
                        align="center"
                      >
                        <UiBadge
                          v-if="fv.ghCount + fv.localCount > 0"
                          size="xs"
                          tone="accent"
                        >
                          💬 {{ fv.ghCount + fv.localCount }}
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
                    </Row>
                  </Box>

                  <Stack
                    v-if="!collapsedFiles.has(fv.file.path) && (fv.unanchoredGh.length || fv.unanchoredLocal.length)"
                    gap="2"
                  >
                    <Box
                      v-for="c in fv.unanchoredGh"
                      :key="'g' + c.id"
                      pad="3"
                      tone="raised"
                      bordered
                      radius="ctl"
                      :data-gh-comment="c.id"
                    >
                      <Stack gap="2">
                        <Row
                          gap="2"
                          align="center"
                        >
                          <UiText
                            size="xs"
                            weight="semibold"
                          >
                            {{ c.author }}
                          </UiText>
                          <UiText
                            size="xs"
                            tone="muted"
                          >
                            {{ age(c.createdAt) }} ago{{ c.line ? ` · L${ c.line } (changed since)` : ' · outdated' }}
                          </UiText>
                          <PrBadge
                            v-if="c.pending"
                            tone="warning"
                          >
                            pending on GitHub
                          </PrBadge>
                        </Row>
                        <UiRichText :html="renderMd(c.body)" />
                        <Row gap="2">
                          <PrButton
                            size="mini"
                            :variant="replyingTo === c.id ? 'accent' : 'default'"
                            @click="toggleReply(c.id)"
                          >
                            Reply
                          </PrButton>
                        </Row>
                        <Stack
                          v-if="replyingTo === c.id"
                          gap="2"
                        >
                          <UiTextarea
                            v-model="replyDraft"
                            v-grow
                            placeholder="Reply — this posts to the thread on GitHub straight away"
                            @keydown.esc.prevent="toggleReply(c.id)"
                          />
                          <Row gap="2">
                            <PrButton
                              size="mini"
                              @click="toggleReply(c.id)"
                            >
                              Cancel
                            </PrButton>
                            <PrButton
                              size="mini"
                              variant="primary"
                              :disabled="!replyDraft.trim() || replySending"
                              @click="sendReply(c.id)"
                            >
                              {{ replySending ? 'Posting…' : 'Post reply' }}
                            </PrButton>
                          </Row>
                        </Stack>
                      </Stack>
                    </Box>
                    <template
                      v-for="c in fv.unanchoredLocal"
                      :key="'l' + c.id"
                    >
                      <Box
                        pad="3"
                        tone="raised"
                        bordered
                        radius="ctl"
                        :data-local-comment="c.id"
                      >
                        <Stack gap="2">
                          <Row
                            gap="2"
                            align="center"
                            wrap
                          >
                            <UiText
                              size="xs"
                              weight="semibold"
                            >
                              {{ c.author || 'pending' }}{{ c.line ? ` · L${ c.line }` : '' }}
                            </UiText>
                            <PrBadge :tone="c.status === 'approved' ? 'success' : 'warning'">
                              {{ c.status }}
                            </PrBadge>
                            <Spacer />
                            <Row gap="1">
                              <PrButton
                                size="mini"
                                variant="success"
                                @click="toggleApprove(c)"
                              >
                                {{ c.status === 'approved' ? 'Unapprove' : 'Mark good' }}
                              </PrButton>
                              <PrButton
                                size="mini"
                                @click="startEdit(c)"
                              >
                                Edit
                              </PrButton>
                              <PrButton
                                size="mini"
                                :variant="openDiscussions.has(c.id) ? 'accent' : 'default'"
                                @click="discuss(c)"
                              >
                                Discuss
                              </PrButton>
                              <PrButton
                                size="mini"
                                variant="danger"
                                @click="removeComment(c)"
                              >
                                Delete
                              </PrButton>
                            </Row>
                          </Row>
                          <Stack
                            v-if="editingId === c.id"
                            gap="2"
                          >
                            <UiTextarea
                              v-model="editDraft"
                              v-grow
                              @keydown.esc.prevent="cancelEdit"
                            />
                            <Row gap="2">
                              <PrButton
                                size="mini"
                                variant="success"
                                @click="saveEdit(c)"
                              >
                                Save
                              </PrButton>
                              <PrButton
                                size="mini"
                                @click="cancelEdit"
                              >
                                Cancel
                              </PrButton>
                            </Row>
                          </Stack>
                          <UiRichText
                            v-else
                            :html="renderMd(c.body)"
                          />
                          <CommentAttachments
                            v-if="c.attachments?.length"
                            :pr="number"
                            :attachments="c.attachments"
                            removable
                            @remove="removeAttachment(c, $event)"
                          />
                        </Stack>
                      </Box>
                      <CommentDiscussion
                        v-if="openDiscussions.has(c.id)"
                        :pr="number"
                        :repo="repo"
                        :workspace="workspace.name"
                        :comment="c"
                        :session="discussionSessions.get(c.id) || ''"
                        :initial-message="discussionSeeds.get(c.id) || ''"
                        @session="rememberDiscussion(c.id, $event)"
                        @close="closeDiscussion(c.id)"
                      />
                    </template>
                  </Stack>

                  <Box
                    v-if="fv.file.patch && !collapsedFiles.has(fv.file.path) && !isNear(fv.file.path)"
                    pad="3"
                  />
                  <Box
                    v-else-if="fv.file.patch && !collapsedFiles.has(fv.file.path)"
                    scroll="x"
                  >
                    <Stack gap="0">
                      <template
                        v-for="(rv, ri) in fv.rows"
                        :key="ri"
                      >
                        <Row
                          v-if="rv.row.type === 'expand'"
                          gap="2"
                          align="center"
                          @click="expandGap(fv.file, rv.row)"
                        >
                          <UiText
                            size="xs"
                            mono
                            tone="muted"
                          >
                            ⋯
                          </UiText>
                          <UiText
                            size="xs"
                            tone="accent"
                          >
                            {{ rv.row.count != null ? `Expand ${ rv.row.count } hidden line${ rv.row.count === 1 ? '' : 's' }` : 'Expand to end of file' }}
                          </UiText>
                        </Row>
                        <Row
                          v-else
                          gap="2"
                          align="start"
                        >
                          <UiText
                            size="xs"
                            mono
                            tone="muted"
                            title="Click to comment · Shift+click to select a range"
                            @click="lineClick(fv.file.path, rv.row, $event)"
                          >
                            {{ rv.row.oldN ?? '' }}
                          </UiText>
                          <UiText
                            size="xs"
                            mono
                            tone="muted"
                            title="Click to comment · Shift+click to select a range"
                            @click="lineClick(fv.file.path, rv.row, $event)"
                          >
                            {{ rv.row.newN ?? '' }}
                          </UiText>
                          <UiText
                            size="xs"
                            mono
                            :tone="rv.row.type === 'add' ? 'done' : rv.row.type === 'del' ? 'error' : 'muted'"
                          >
                            {{ rv.row.type === 'add' ? '+' : rv.row.type === 'del' ? '−' : ' ' }}
                          </UiText>
                          <UiText
                            v-if="rv.row.type === 'hunk'"
                            size="xs"
                            mono
                            tone="muted"
                          >
                            {{ rv.row.text }}
                          </UiText>
                          <UiRichText
                            v-else
                            mono
                            :html="hl(rv.row)"
                          />
                        </Row>
                        <Box
                          v-if="composerMatches(fv.file.path, rv.row)"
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
                              placeholder="Write a review comment… (Shift+click another line number to make this a range)"
                              @keydown.esc.prevent="cancelComposer"
                            />
                            <CommentDiscussion
                              v-if="composerDiscussion"
                              :pr="number"
                              :repo="repo"
                              :workspace="workspace.name"
                              :lines="composerDiscussion"
                              :session="composerDiscussion.session || ''"
                              :initial-message="composerDiscussion.seed"
                              @session="rememberComposerDiscussion($event)"
                              @close="composerDiscussion = null; persistUiState()"
                            />
                            <Row gap="2">
                              <PrButton
                                size="mini"
                                variant="success"
                                :disabled="!composerDraft.trim() || composerSaving"
                                @click="saveComposer"
                              >
                                {{ composerSaving ? 'Adding…' : 'Add comment' }}
                              </PrButton>
                              <PrButton
                                size="mini"
                                variant="accent"
                                :disabled="composerSaving"
                                title="Start an AI conversation about these lines"
                                @click="discussComposer"
                              >
                                Discuss with AI
                              </PrButton>
                              <PrButton
                                size="mini"
                                @click="cancelComposer"
                              >
                                Cancel
                              </PrButton>
                            </Row>
                          </Stack>
                        </Box>
                        <Box
                          v-for="c in rv.gh"
                          :key="'g' + c.id"
                          pad="3"
                          tone="raised"
                          bordered
                          radius="ctl"
                          :data-gh-comment="c.id"
                        >
                          <Stack gap="2">
                            <Row
                              gap="2"
                              align="center"
                            >
                              <UiText
                                size="xs"
                                weight="semibold"
                              >
                                {{ c.author }}
                              </UiText>
                              <UiText
                                size="xs"
                                tone="muted"
                              >
                                {{ age(c.createdAt) }} ago
                              </UiText>
                              <PrBadge
                                v-if="c.pending"
                                tone="warning"
                              >
                                pending on GitHub
                              </PrBadge>
                            </Row>
                            <UiRichText :html="renderMd(c.body)" />
                            <Row gap="2">
                              <PrButton
                                size="mini"
                                :variant="replyingTo === c.id ? 'accent' : 'default'"
                                @click="toggleReply(c.id)"
                              >
                                Reply
                              </PrButton>
                            </Row>
                            <Stack
                              v-if="replyingTo === c.id"
                              gap="2"
                            >
                              <UiTextarea
                                v-model="replyDraft"
                                v-grow
                                placeholder="Reply — this posts to the thread on GitHub straight away"
                                @keydown.esc.prevent="toggleReply(c.id)"
                              />
                              <Row gap="2">
                                <PrButton
                                  size="mini"
                                  @click="toggleReply(c.id)"
                                >
                                  Cancel
                                </PrButton>
                                <PrButton
                                  size="mini"
                                  variant="primary"
                                  :disabled="!replyDraft.trim() || replySending"
                                  @click="sendReply(c.id)"
                                >
                                  {{ replySending ? 'Posting…' : 'Post reply' }}
                                </PrButton>
                              </Row>
                            </Stack>
                          </Stack>
                        </Box>
                        <Stack
                          v-for="c in rv.local"
                          :key="'l' + c.id"
                          gap="2"
                        >
                          <Box
                            pad="3"
                            tone="raised"
                            bordered
                            radius="ctl"
                            :data-local-comment="c.id"
                          >
                            <Stack gap="2">
                              <Row
                                gap="2"
                                align="center"
                                wrap
                              >
                                <UiText
                                  size="xs"
                                  weight="semibold"
                                >
                                  {{ c.author === 'you' ? 'your' : c.author || 'pending' }} review comment
                                </UiText>
                                <PrBadge :tone="c.status === 'approved' ? 'success' : 'warning'">
                                  {{ c.status }}
                                </PrBadge>
                                <Spacer />
                                <Row gap="1">
                                  <PrButton
                                    size="mini"
                                    variant="success"
                                    @click="toggleApprove(c)"
                                  >
                                    {{ c.status === 'approved' ? 'Unapprove' : 'Mark good' }}
                                  </PrButton>
                                  <PrButton
                                    size="mini"
                                    @click="startEdit(c)"
                                  >
                                    Edit
                                  </PrButton>
                                  <PrButton
                                    size="mini"
                                    :variant="openDiscussions.has(c.id) ? 'accent' : 'default'"
                                    @click="discuss(c)"
                                  >
                                    Discuss
                                  </PrButton>
                                  <PrButton
                                    size="mini"
                                    variant="danger"
                                    @click="removeComment(c)"
                                  >
                                    Delete
                                  </PrButton>
                                </Row>
                              </Row>
                              <Stack
                                v-if="editingId === c.id"
                                gap="2"
                              >
                                <UiTextarea
                                  v-model="editDraft"
                                  v-grow
                                  @keydown.esc.prevent="cancelEdit"
                                />
                                <Row gap="2">
                                  <PrButton
                                    size="mini"
                                    variant="success"
                                    @click="saveEdit(c)"
                                  >
                                    Save
                                  </PrButton>
                                  <PrButton
                                    size="mini"
                                    @click="cancelEdit"
                                  >
                                    Cancel
                                  </PrButton>
                                </Row>
                              </Stack>
                              <UiRichText
                                v-else
                                :html="renderMd(c.body)"
                              />
                              <CommentAttachments
                                v-if="c.attachments?.length"
                                :pr="number"
                                :attachments="c.attachments"
                                removable
                                @remove="removeAttachment(c, $event)"
                              />
                            </Stack>
                          </Box>
                          <CommentDiscussion
                            v-if="openDiscussions.has(c.id)"
                            :pr="number"
                            :repo="repo"
                            :workspace="workspace.name"
                            :comment="c"
                            :session="discussionSessions.get(c.id) || ''"
                            :initial-message="discussionSeeds.get(c.id) || ''"
                            @session="rememberDiscussion(c.id, $event)"
                            @close="closeDiscussion(c.id)"
                          />
                        </Stack>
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
        </Stack>
      </SplitLayout>
    </template>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
