<script setup lang="ts">
// The change: everything on the branch an agent is working on, before it is anybody's pull request.
//
// The PR tab is GitHub's view of a branch somebody pushed. This is the view before that: every
// change on the branch the agent is working on, committed or not, read straight out of the
// checkout the agent works in. By default the diff runs from where the branch left the default
// branch to the working tree, so what the agent has not committed yet is in it too; the range
// chip narrows it to a commit, or to only what is uncommitted.
//
// It is built to be read: a tree of the files with what each gained and lost, the diff with its
// indentation and syntax, next and previous change and file from the keyboard, a filter on the
// tree and a search through the diff. And to be asked about: pick a line or a run of them and
// ask, and the question opens a conversation with an agent in this workspace, docked beside the
// diff, that knows which checkout, which range and which lines. Every discussion of the change is
// listed in the dock and opens again where it was left.
//
// Reading the checkout and naming the discussions is branch-review.mjs; the tree, the lines, the
// hidden context between hunks and the discussion pane are components/code, shared with the
// pull request tab's pieces.
import {
  computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch,
} from 'vue';
import { useStore } from 'vuex';
import {
  Box, Divider, Grid, Row, Spacer, Stack, UiBadge, UiBanner, UiCheckbox, UiChip, UiCode, UiEmptyState, UiIcon, UiIconButton,
  UiInput, UiSpinner, UiText, UiTextarea, UiToast,
  UiButton, UiModalHead, UiSplitButton, // ── workspace design ── the header, one button set, the Ask split
} from '../ui';
import { PaneLayout, Sticky, UiPath } from '../ui/code';
import { parseHunks, highlightRows, hl } from './pr/diff';
import type { DiffRow } from './pr/diff';
import CodeView from './code/CodeView.vue';
import FileTree from './code/FileTree.vue';
import FileModal from './code/FileModal.vue';
import { fromDiffRows } from './code/rows';
import type { CodeRow } from './code/rows';
import {
  withGaps, gapLabel, gapAllLabel, GAP_CHUNK,
} from './code/diff-gaps.mjs';
import { filterFiles } from './code/file-tree.mjs';
import { findInRows, markHtml } from './code/code-search.mjs';
import RangePanel from './review/RangePanel.vue';
import DiscussionDock from './review/DiscussionDock.vue';
import type { DiscussionItem, DiscussionPlace, OpenDiscussion } from './review/types';
import { openLayer } from './layers';
import { useNarrow } from '../design/narrow';
import { agentOriginal, listConversations } from '../conversations';
import type { ProjectConversation } from '../conversations';
import { readInWorkspace } from '../workspace-tools';
import { askWorkspace, deepenReviewVia } from '../workspace-service';
import { everyWhileShown } from '../read-pacing.mjs';
import { workspaceRepo } from '../workspace-status';
import { workspaceWorkdir } from '../config/constants';
import { DEFAULT_REPO, quietContext } from '../reviews';
import { isDiscussion, pickConversation } from '../conversation-pick.mjs';
import { readKept, writeKept, draftSaver } from '../page-memory.mjs';
import {
  changeScript, parseChange, fileScript, parseFile, rangeOptions, rangeLabel, discussionTitle, parseDiscussionTitle,
  discussionOnPath, pickedLines, branchContext, linesLabel, stepTarget, shortSha, readReviewView, SHA_RE, BRANCH_START, WORKING_TREE,
  UNTRACKED_MAX,
} from '../branch-review.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = defineProps<{
  workspace: Json;
  /** Looked at by somebody it is shared with to view: an agent of their own is asked for nothing. */
  viewer?: boolean;
}>();
const store = useStore();

/**
 * This tab's view of this workspace's change before a reload (page-memory.mjs): the range, the
 * filter, the search, the picked lines, where the diff was scrolled to and the discussion that was
 * open. Read once, here, so the first read of the checkout is already of the range it was on.
 */
const VIEW_KEY = `review.${ props.workspace.name }`;
const kept = readReviewView(readKept(VIEW_KEY, 'session'));

const REFRESH_MS = 15000;
/** A file with more diff rows than this starts folded, the way GitHub folds a large diff. */
const LARGE_DIFF = 600;
/** A lockfile, which untracked is what an install leaves rather than what the agent changed. */
const LOCKFILE = /(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/;
const EXPLAIN = 'Explain what these lines do, and why the change needed them.';

interface ChangedFile {
  path: string;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  patch: string;
  binary: boolean;
  /** Not known to git yet: a file the agent made and has not added. */
  untracked?: boolean;
}

interface FileView { file: ChangedFile; rows: DiffRow[]; code: CodeRow[] }

interface Lines { path: string; line: number; startLine: number | null; side: string; code: string }

/**
 * Said in this view rather than as a Rancher growl (the notification rules): an error stays where the change is drawn,
 * in its error line, until it is closed or the next thing goes through; what went somewhere else ("Sent to ...") is a
 * toast with role=status. A read that fails says so in `missing`, which the next one that works clears.
 */
const sentNotice = ref('');

function toast(message: string, kind: 'success' | 'error' = 'success') {
  if (kind === 'error') {
    error.value = message;

    return;
  }
  error.value = '';
  sentNotice.value = message;
}

// ── Reading the change out of the checkout ──

const repo = ref(DEFAULT_REPO);
/** Where the agents work: the workspace's own checkout, which is where its dev server runs from too. */
const dir = computed(() => workspaceWorkdir(props.workspace.name));
const branch = ref('');
const headSha = ref('');
const defaultBase = ref('');
/** The commit the diff is taken from, as the checkout resolved it. */
const resolvedBase = ref('');
const commits = ref<{ sha: string; subject: string }[]>([]);
/** The branch the change was found to come from, e.g. `upstream/master`. */
const baseRef = ref('');
/** What was looked for when no branch to have come from was found; null when one was. */
const noBase = ref<string[] | null>(null);
/** How many untracked files there are, of which the diff reads at most UNTRACKED_MAX. */
const untracked = ref(0);
/**
 * A shallow clone with no base found: 'untried', or how the last deepening went ('failed'); ''
 * when that is not the case. `deepening` is while history is being fetched.
 */
const shallow = ref('');
const deepening = ref(false);
/** Deepened by itself once a view at most; after that only when asked (fetchHistory). */
let deepenedHere = false;
const files = ref<ChangedFile[]>([]);
const loading = ref(true);
const error = ref('');
const missing = ref('');

/** What the diff is between: BRANCH_START and WORKING_TREE, or commit ids. */
const fromId = ref(kept.from || BRANCH_START);
const toId = ref(kept.to || WORKING_TREE);
const baseSel = computed(() => (SHA_RE.test(fromId.value) ? fromId.value : ''));
const headSel = computed(() => (SHA_RE.test(toId.value) ? toId.value : ''));
const rangeOpen = ref(false);
const range = computed(() => rangeOptions({
  commits: commits.value, defaultBase: defaultBase.value, headSha: headSha.value, baseRef: baseRef.value,
}));
const fromLabel = computed(() => rangeLabel(range.value.from, fromId.value, shortSha(fromId.value)));
const toLabel = computed(() => rangeLabel(range.value.to, toId.value, shortSha(toId.value)));

/** The range a read is of: an answer for one the reader has since left is dropped, and theirs has its own read. */
const rangeKey = computed(() => `${ baseSel.value }|${ headSel.value }`);
/** The last answer drawn, so a poll that finds nothing new redraws nothing. */
let lastRead = '';

async function readChanges() {
  const asked = rangeKey.value;
  let out = '';
  let failed = '';

  try {
    out = await readInWorkspace(props.workspace.name, changeScript({ dir: dir.value, base: baseSel.value, head: headSel.value }));
  } catch (e: Json) {
    // Rancher lets the owner and a collaborator in within a minute (V74), and this is read again well before that is up.
    failed = e?.notYet ? 'The change can\'t be read yet. This page asks again by itself.' : e?.message || String(e);
  }
  if (asked !== rangeKey.value) {
    return;
  }
  if (failed) {
    missing.value = failed;

    return;
  }
  const change = parseChange(out);

  if (change.noRepo) {
    missing.value = `There is no checkout of ${ repo.value } in the workspace yet - it is cloned when the workspace starts.`;
    files.value = [];

    return;
  }
  missing.value = '';
  branch.value = change.branch || '';
  headSha.value = change.headSha || '';
  defaultBase.value = change.defaultBase || '';
  resolvedBase.value = change.base || '';
  commits.value = change.commits || [];
  baseRef.value = change.baseRef || '';
  noBase.value = change.noBase || null;
  untracked.value = change.untracked || 0;
  shallow.value = change.shallow || '';
  // A shallow clone whose default branch does not meet the branch: fetch more of it, once, by itself.
  if (shallow.value === 'untried' && !deepenedHere) {
    fetchHistory();
  }

  // A range kept from before a reload whose commit is no longer on the branch (rebased, amended)
  // goes back to the default; the watch on the range reads again.
  if (fromId.value !== BRANCH_START && !range.value.from.some((o) => o.id === fromId.value)) {
    fromId.value = BRANCH_START;
  }
  if (toId.value !== WORKING_TREE && !range.value.to.some((o) => o.id === toId.value)) {
    toId.value = WORKING_TREE;
  }

  const read = `${ rangeKey.value }|${ change.diffText }`;

  if (read === lastRead) {
    return;
  }
  lastRead = read;
  forgetStale(change.files as ChangedFile[]);
  files.value = change.files as ChangedFile[];
  nextTick(restoreScroll);
}

/**
 * Fetch more of the default branch's history until it meets the branch's (review-deepen.mjs,
 * deepenScript, which moves no branch), then read the change again against what it found. dev-api
 * runs it under a setup proof, so a private repository's fetch is answered (deepenReviewVia).
 */
async function fetchHistory() {
  if (deepening.value) {
    return;
  }
  deepenedHere = true;
  deepening.value = true;
  try {
    const outcome = await deepenReviewVia(props.workspace.name);

    if (outcome === 'found') {
      lastRead = '';
      await readChanges();
    } else if (outcome === 'failed') {
      shallow.value = 'failed';
    }
  } catch (e: Json) {
    toast(e?.message || String(e), 'error');
  } finally {
    deepening.value = false;
  }
}

async function refresh(first = false) {
  const asked = rangeKey.value;

  try {
    const listed = loadConversations(first);

    // The first read of the conversations may wait a minute for the person's agent: the change is drawn meanwhile.
    await Promise.all([readChanges(), first ? null : listed]);
  } catch (e: Json) {
    missing.value = e?.message || String(e);
  } finally {
    // An older range's read ending is not this one's.
    if (asked === rangeKey.value) {
      loading.value = false;
    }
  }
}

// Re-read the moment the range changes, rather than waiting for the poll.
watch([fromId, toId], () => {
  loading.value = true;
  contents.clear();
  expanded.clear();
  clearPick();
  refresh();
});

const totals = computed(() => ({
  additions: files.value.reduce((t, f) => t + f.additions, 0),
  deletions: files.value.reduce((t, f) => t + f.deletions, 0),
}));

// ── Each file's rows ──

/** Files read for the lines between hunks, by path. */
const contents = reactive(new Map<string, string[]>());
/** How much of each gap between hunks has been opened, by its id (diff-gaps.mjs); Infinity is all of it. */
const expanded = reactive(new Map<string, number>());
const collapsed = reactive(new Set<string>());
/** Folded because they were large, rather than by the reader: said in their header. */
const foldedLarge = reactive(new Set<string>());
const seen = new Set<string>();

/** A file's text and opened gaps are dropped when its patch changes: the lines they hold have moved. */
function forgetStale(next: ChangedFile[]) {
  const before = new Map(files.value.map((f) => [f.path, f.patch]));

  for (const file of next) {
    if (before.has(file.path) && before.get(file.path) !== file.patch) {
      contents.delete(file.path);
      for (const gap of [...expanded.keys()]) {
        if (gap.startsWith(`${ file.path }@`)) {
          expanded.delete(gap);
        }
      }
    }
    if (!seen.has(file.path)) {
      seen.add(file.path);
      if (file.patch.split('\n').length > LARGE_DIFF) {
        collapsed.add(file.path);
        foldedLarge.add(file.path);
      } else if (file.untracked && LOCKFILE.test(file.path)) {
        // What installing dependencies leaves in a repository that does not track a lockfile.
        collapsed.add(file.path);
      }
    }
  }
}

const views = computed<FileView[]>(() => files.value.map((file) => {
  // Context can only be read from a file both sides have: an added file is all one hunk already,
  // and a removed one is not in the checkout to read.
  const rows = withGaps(parseHunks(file.patch), {
    path: file.path, expandable: file.status === 'modified' || file.status === 'renamed', content: contents.get(file.path) ?? null, expanded,
  }) as DiffRow[];

  highlightRows(file.path, rows);
  const code: CodeRow[] = fromDiffRows(rows).map((row, n) => ({
    ...row,
    text: rows[n].type === 'expand' ? gapLabel(rows[n]) : row.text,
    all:  rows[n].type === 'expand' ? gapAllLabel(rows[n]) : '',
    html: rows[n].type === 'hunk' || rows[n].type === 'expand' ? undefined : hl(rows[n]),
  }));

  return { file, rows, code };
}));

const fileFilter = ref(kept.filter || '');
const shownViews = computed(() => {
  const keep = new Set(filterFiles(files.value, fileFilter.value).map((f) => f.path));

  return views.value.filter((view) => keep.has(view.file.path));
});
const shownFiles = computed(() => shownViews.value.map((view) => view.file));

function viewOf(path: string): FileView | undefined {
  return views.value.find((view) => view.file.path === path);
}

const STATUS: Record<string, { letter: string; tone: string; word: string }> = {
  added:    { letter: 'A', tone: 'done', word: 'added' },
  removed:  { letter: 'D', tone: 'error', word: 'deleted' },
  renamed:  { letter: 'R', tone: 'accent', word: 'renamed' },
  // In the body's own colour: the attention colour on a light page is 3.4:1 at this size.
  modified:  { letter: 'M', tone: 'default', word: 'modified' },
  untracked: { letter: 'U', tone: 'muted', word: 'untracked: not added to git yet' },
};

function statusOf(file: ChangedFile) {
  return file.untracked ? STATUS.untracked : STATUS[file.status] || STATUS.modified;
}

// ── Search in the diff ──

// Set from what was kept rather than typed, so the search is back without jumping to its first match.
const searchInput = ref(kept.search || '');
const query = ref(kept.search || '');
const hitAt = ref(kept.hit || 0);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

watch(searchInput, (value) => {
  if (searchTimer) {
    clearTimeout(searchTimer);
  }
  searchTimer = setTimeout(() => {
    query.value = value;
    hitAt.value = 0;
    // To the first match as the search settles, the way a find bar goes; Enter goes on from there.
    nextTick(() => {
      const first = hits.value[0];

      if (first) {
        showRow(first.path, first.row, 'center');
      }
    });
  }, 150);
});

interface Hit { path: string; row: number; start: number; end: number }

/** Every match, in the order the files and their lines are drawn; a folded file's count too. */
const hits = computed<Hit[]>(() => {
  if (!query.value.trim()) {
    return [];
  }

  return shownViews.value.flatMap((view) => findInRows(
    view.code.map((row) => (row.kind === 'hunk' || row.kind === 'expand' ? { text: '' } : row)),
    query.value,
  ).map((hit) => ({ path: view.file.path, ...hit })));
});

const currentHit = computed(() => (hits.value.length ? hits.value[Math.min(hitAt.value, hits.value.length - 1)] : null));

/** Each file's rows as drawn: the search's matches marked into the ones that have any. */
const drawn = computed(() => {
  const marks = new Map<string, Map<number, { start: number; end: number; current: boolean }[]>>();
  const current = currentHit.value;

  for (const hit of hits.value) {
    const byRow = marks.get(hit.path) || new Map();
    const list = byRow.get(hit.row) || [];

    list.push({ start: hit.start, end: hit.end, current: hit === current });
    byRow.set(hit.row, list);
    marks.set(hit.path, byRow);
  }
  const out = new Map<string, CodeRow[]>();

  for (const view of shownViews.value) {
    const byRow = marks.get(view.file.path);
    const flagged = flaggedRows(view);

    out.set(view.file.path, !byRow && !flagged.size ? view.code : view.code.map((row, i) => {
      const here = byRow?.get(i);
      const flag = flagged.get(i);

      if (!here && !flag) {
        return row;
      }

      return {
        ...row,
        html: here ? markHtml(row.html ?? '', here, here.findIndex((m) => m.current)) : row.html,
        flag,
      };
    }));
  }

  return out;
});

/** The rows of a file that a discussion of lines is about, with what to call that. */
function flaggedRows(view: FileView): Map<number, string> {
  const out = new Map<number, string>();

  for (const d of discussionsOn(view.file.path)) {
    const span = rowsOf(d.at, view.code);

    for (let i = span ? span[0] : 0; span && i <= span[1]; i++) {
      if (view.code[i].kind !== 'hunk' && view.code[i].kind !== 'expand') {
        out.set(i, 'has a discussion');
      }
    }
  }

  return out;
}

function stepHit(direction: 1 | -1) {
  const count = hits.value.length;

  if (!count) {
    return;
  }
  hitAt.value = (Math.min(hitAt.value, count - 1) + direction + count) % count;
  const hit = currentHit.value;

  if (hit) {
    showRow(hit.path, hit.row, 'center');
  }
}

// ── Where the reader is ──

const rootEl = ref<Json>(null);
const scroller = ref<Json>(null);
const fileEls = new Map<string, HTMLElement>();
const activeFile = ref('');
/** Where the diff is scrolled to, as the file at the top and how far into it: what a reload goes back to. */
const scrolled = ref({ file: '', offset: 0 });
/** Which change the keyboard last went to, as "3 of 12", for the toolbar to say; cleared once the reader moves on their own. */
const position = ref('');
/** When `position` was said, so the scroll a step makes is not taken for the reader's own. */
let positionAt = 0;

function sayPosition(text: string) {
  position.value = text;
  positionAt = Date.now();
}
let spyFrame = 0;

const elOf = (r: Json): HTMLElement | null => (r?.$el || r || null) as HTMLElement | null;
const scrollEl = () => elOf(scroller.value);
const smooth = (): ScrollBehavior => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function setFileEl(path: string, el: unknown) {
  const node = elOf(el);

  if (node instanceof HTMLElement) {
    fileEls.set(path, node);
  } else {
    fileEls.delete(path);
  }
}

function onScroll() {
  if (position.value && Date.now() - positionAt > 400) {
    position.value = '';
  }
  if (spyFrame) {
    return;
  }
  spyFrame = requestAnimationFrame(() => {
    spyFrame = 0;
    updateActive();
  });
}

/** The file whose header is at or above the top of the diff: the one being read. */
function updateActive() {
  const sc = scrollEl();

  if (!sc) {
    return;
  }
  const top = sc.getBoundingClientRect().top;
  let best = shownViews.value[0]?.file.path || '';

  for (const view of shownViews.value) {
    const el = fileEls.get(view.file.path);

    if (!el) {
      continue;
    }
    if (el.getBoundingClientRect().top - top > 56) {
      break;
    }
    best = view.file.path;
  }
  activeFile.value = best;
  const el = fileEls.get(best);

  scrolled.value = { file: best, offset: el ? Math.max(0, Math.round(sc.scrollTop - contentTop(el))) : 0 };
}

/** A position in the scroller's content, from an element's place on screen. */
function contentTop(el: Element): number {
  const sc = scrollEl();

  return sc ? el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop : 0;
}

/** How tall the header that sticks over a file's lines is, so a jump lands below it. */
function headOf(el: Element): number {
  return (el.closest('[data-file]')?.querySelector('[data-file-head]') as HTMLElement | null)?.offsetHeight || 0;
}

const navOpen = ref(false);
/**
 * Phone-width. What changes is what is said and offered, not how it is laid out (that is
 * PaneLayout's): on a phone the header and the toolbar are a third of the screen before the first
 * line of code, so they say less, and drop what a phone has no use for - the keyboard's list, a
 * refresh the view does by itself, and folding every file at once.
 */
const narrow = useNarrow();

async function goToFile(path: string) {
  navOpen.value = false;
  collapsed.delete(path);
  activeFile.value = path;
  await nextTick();
  const el = fileEls.get(path);
  const sc = scrollEl();

  if (el && sc) {
    sc.scrollTo({ top: Math.max(0, contentTop(el)), behavior: smooth() });
  }
  focusFile(path);
}

/** Put the keyboard on a file's heading, so what is read next is that file. */
function focusFile(path: string) {
  (fileEls.get(path)?.querySelector('[data-file-heading]') as HTMLElement | null)?.focus({ preventScroll: true });
}

/** Scroll a file's row into view, opening the file first if it is folded. */
async function showRow(path: string, row: number, block: ScrollLogicalPosition = 'center') {
  collapsed.delete(path);
  await nextTick();
  const el = fileEls.get(path)?.querySelector(`[data-row="${ row }"]`) as HTMLElement | null;

  el?.scrollIntoView({ block, behavior: smooth() });
}

/** The next or previous `@@` hunk, under the file's sticky header, with the keyboard on its first line. */
function stepChange(direction: 1 | -1) {
  const sc = scrollEl();

  if (!sc) {
    return;
  }
  const hunks = [...sc.querySelectorAll('[data-kind="hunk"]')] as HTMLElement[];
  const tops = hunks.map((el) => contentTop(el) - headOf(el));
  const at = stepTarget(tops, sc.scrollTop, direction);

  if (at < 0) {
    sayPosition(hunks.length ? (direction > 0 ? 'Last change' : 'First change') : 'No changes');

    return;
  }
  sc.scrollTo({ top: Math.max(0, tops[at]) });
  sayPosition(`Change ${ at + 1 } of ${ hunks.length }`);
  // The line after the header, so Enter picks it and the arrows go on from there.
  const line = hunks[at].nextElementSibling as HTMLElement | null;

  if (line?.hasAttribute('tabindex')) {
    line.focus({ preventScroll: true });
  }
}

function stepFile(direction: 1 | -1) {
  const sc = scrollEl();

  if (!sc) {
    return;
  }
  const order = shownViews.value.map((view) => view.file.path).filter((path) => fileEls.has(path));
  const tops = order.map((path) => contentTop(fileEls.get(path)!));
  const at = stepTarget(tops, sc.scrollTop, direction);

  if (at >= 0) {
    sc.scrollTo({ top: Math.max(0, tops[at]) });
    activeFile.value = order[at];
    sayPosition(`File ${ at + 1 } of ${ order.length }`);
    focusFile(order[at]);
  }
}

function toggleFile(path: string) {
  if (collapsed.has(path)) {
    collapsed.delete(path);
  } else {
    collapsed.add(path);
  }
}

const allFolded = computed(() => shownViews.value.length > 0 && shownViews.value.every((view) => collapsed.has(view.file.path)));

function foldAll(fold: boolean) {
  for (const view of shownViews.value) {
    if (fold) {
      collapsed.add(view.file.path);
    } else {
      collapsed.delete(view.file.path);
    }
  }
}

// ── Picking lines, and asking about them ──

/** A row by what it is rather than where it is, so a pick survives the rows around it opening. */
const rowKey = (row: CodeRow) => `${ row.kind }:${ row.old ?? '' }:${ row.new ?? '' }`;

const pick = ref<{ path: string; from: string; to: string } | null>(kept.pick || null);
/** Whether the question box is open under the picked lines. */
const composing = ref(false);
const draft = ref('');

function pickedRange(path: string): [number, number] | null {
  const picked = pick.value;
  const rows = picked?.path === path ? drawn.value.get(path) : null;

  if (!picked || !rows) {
    return null;
  }
  const a = rows.findIndex((row) => rowKey(row) === picked.from);
  const b = rows.findIndex((row) => rowKey(row) === picked.to);

  return a < 0 || b < 0 ? null : [Math.min(a, b), Math.max(a, b)];
}

function onPick(view: FileView, range: [number, number], how?: { pointer?: boolean }) {
  const rows = view.code;
  const before = pickedRange(view.file.path);

  // The one picked line, pressed again: put it down.
  if (before && composing.value && range[0] === range[1] && before[0] === range[0] && before[1] === range[1]) {
    clearPick();

    return;
  }
  pick.value = { path: view.file.path, from: rowKey(rows[range[0]]), to: rowKey(rows[range[1]]) };
  composing.value = true;
  // From the pointer, the box takes the cursor; from the keyboard it stays on the lines, so
  // Shift+arrow can go on stretching the run and Tab reaches the box.
  if (how?.pointer) {
    focusComposer();
  }
}

function clearPick() {
  pick.value = null;
  composing.value = false;
}

/** The picked lines, as the agent is told them. */
const picked = computed<Lines | null>(() => {
  const at = pick.value;
  const view = at ? viewOf(at.path) : undefined;
  const range = at ? pickedRange(at.path) : null;

  return view && range ? pickedLines(view.file.path, drawn.value.get(view.file.path) || view.code, range) as Lines : null;
});

function focusComposer() {
  nextTick(() => {
    (elOf(rootEl.value)?.querySelector('[data-review-composer] textarea') as HTMLTextAreaElement | null)?.focus();
  });
}

/** Ask about the picked lines: their discussion if they have one, else a new one. */
function askPicked(preset = '') {
  const at = picked.value;

  if (!at) {
    return;
  }
  openTalk({
    kind: 'lines', path: at.path, line: at.line, startLine: at.startLine,
  }, (preset || draft.value).trim(), at);
  draft.value = '';
  composing.value = false;
}

/**
 * Say the picked lines and the question to the conversation already working on the branch,
 * rather than start a discussion: a change asked of the agent that is making the changes.
 */
const workingConversation = computed(() => pickConversation(conversations.value.filter((c) => !isDiscussion(c.title))) as ProjectConversation | null);
const sending = ref(false);

async function sendToWorking() {
  const at = picked.value;
  const target = workingConversation.value;
  const body = draft.value.trim();

  if (!at || !target || !body || sending.value) {
    return;
  }
  sending.value = true;
  try {
    const prompt = [
      `Review feedback on your changes on branch ${ branch.value || '(current)' } in ${ dir.value }, from the person reviewing them in the Rancher dashboard. Address it: make the change if it asks for one, answer it here if it is a question, and say what you did. Do not open a pull request unless asked.`,
      '',
      `${ at.path } ${ linesLabel(at) }${ at.side === 'LEFT' ? ' (removed lines)' : '' }:`,
      '```diff',
      at.code.slice(0, 4000),
      '```',
      body,
    ].join('\n');

    await askWorkspace({ name: props.workspace.name, create: false, message: { conversation: target.id, prompt } });
    toast(`Sent to "${ target.title }". Its answer is in that conversation, on the workspace page.`);
    draft.value = '';
    composing.value = false;
  } catch (e: Json) {
    toast(e?.message || String(e), 'error');
  } finally {
    sending.value = false;
  }
}

// ── Discussions ──

const conversations = ref<ProjectConversation[]>([]);
const active = ref<OpenDiscussion | null>(null);
let opened = 0;

// Whether the dock is shown is this browser's habit rather than one tab's, so it is kept for the browser.
const dockOpen = ref(readKept('review.dock') === '1');

watch(dockOpen, (open) => writeKept('review.dock', open ? '1' : '0'));

/**
 * Discussions started here that the list has not caught up with yet. The workspace's list is fed
 * from the agent pod's registry, which can take a beat longer than the answer that made one; a
 * discussion that appeared and then vanished at the next read would look like it had failed.
 */
const madeHere = new Map<string, ProjectConversation>();

async function loadConversations(wake = false) {
  if (props.viewer && !agentOriginal()) {
    return;
  }
  const listed = await listConversations(props.workspace.name, { wake }).catch(() => null);

  if (!listed) {
    return;
  }
  for (const id of [...madeHere.keys()]) {
    if (listed.some((c) => c.id === id)) {
      madeHere.delete(id);
    }
  }
  conversations.value = [...listed, ...madeHere.values()];
  restoreDiscussion();
}

function whereOf(at: DiscussionPlace | null): string {
  if (!at || at.kind === 'change') {
    return at?.topic ? `The whole change: ${ at.topic }` : 'The whole change';
  }
  if (at.kind === 'file') {
    return at.path;
  }

  return `${ at.path } ${ linesLabel(at) }`;
}

/** The workspace's discussions of code, newest first, read back from their titles. */
const discussions = computed<DiscussionItem[]>(() => conversations.value
  .map((c) => ({ c, at: parseDiscussionTitle(c.title) as DiscussionPlace | null }))
  .filter((x): x is { c: ProjectConversation; at: DiscussionPlace } => !!x.at)
  .map(({ c, at }) => ({
    id: c.id, title: c.title, at, where: whereOf(at),
  }))
  .reverse());

const allPaths = computed(() => files.value.map((f) => f.path));

function discussionsOn(path: string): DiscussionItem[] {
  return discussions.value.filter((d) => d.at.kind !== 'change' && discussionOnPath(d.at, path, allPaths.value));
}

/** The rows of `rows` a discussion of lines is about, on the side of the diff it was asked on. */
function rowsOf(at: DiscussionPlace, rows: CodeRow[]): [number, number] | null {
  if (at.kind !== 'lines') {
    return null;
  }
  const left = at.side === 'LEFT';
  const on = (row: CodeRow, n: number) => (left ? row.kind !== 'add' && row.old === n : row.kind !== 'del' && row.new === n);
  const first = rows.findIndex((row) => on(row, at.startLine || at.line));
  const last = rows.findIndex((row) => on(row, at.line));

  return first < 0 || last < 0 ? null : [first, last];
}

function sameLines(a: DiscussionPlace, b: DiscussionPlace): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'change') {
    return true;
  }
  if (a.kind === 'file' && b.kind === 'file') {
    return a.path === b.path;
  }

  return a.kind === 'lines' && b.kind === 'lines' && a.path === b.path && a.line === b.line && (a.startLine || null) === (b.startLine || null) && a.side === b.side;
}

/** What a discussion is told about the change it is in. */
function changeInfo() {
  return {
    repo: repo.value, branch: branch.value, dir: dir.value, base: baseSel.value || resolvedBase.value, head: headSel.value, fromLabel: fromLabel.value, toLabel: toLabel.value,
  };
}

/**
 * Open the discussion of `at`: the one there is, with `message` said into it, or a new one.
 *
 * A new one with a message starts with it. One with nothing said yet - a question about the whole
 * change, or about a file - waits in the dock for the question, and starts when it is sent: a
 * conversation opened and never spoken to is one more thing in the list that means nothing. A
 * question about the whole change is named by its first words, so two of them can be told apart.
 */
function openTalk(at: DiscussionPlace, message: string, lines: Lines | null = null, fresh = false) {
  dockOpen.value = true;
  const existing = fresh ? undefined : discussions.value.find((d) => sameLines(d.at, at));

  if (existing) {
    // The one already open stays as it is, rather than its pane being drawn again.
    if (active.value?.id !== existing.id) {
      active.value = {
        key: existing.id, id: existing.id, title: existing.title, where: existing.where, context: '', from: '', seed: '',
      };
    }
    if (message) {
      askWorkspace({ name: props.workspace.name, create: false, message: { conversation: existing.id, prompt: message } })
        .catch((e: Json) => toast(e?.message || String(e), 'error'));
    }

    return;
  }
  const place = at.kind === 'change' ? null : at.kind === 'file' ? { path: at.path } : (lines || { ...at, code: '' });

  active.value = {
    key:         `new-${ ++opened }`,
    id:          '',
    title:       discussionTitle(place),
    titleFor:    at.kind === 'change' ? (said: string) => discussionTitle(null, said) : null,
    where:       whereOf(at),
    context:     quietContext(branchContext(changeInfo(), place)),
    from:        at.kind === 'change' ? { label: 'the-change' } : { path: at.path, line: at.kind === 'lines' ? at.line : 0, label: 'change' },
    seed:        message,
    opener:      true,
    placeholder: at.kind === 'change' ? 'What do you want to know about the change?' : `What do you want to know about ${ at.kind === 'file' ? at.path.split('/').pop() : 'these lines' }?`,
  };
}

// ── workspace design ── the toolbar's one Ask split: asking about the change, or the discussions.
const askOptions = computed(() => [
  { id: 'ask', label: 'Ask about the change', icon: 'icon-ai', what: 'A conversation with an agent about the whole change (a)' },
  { id: 'discussions', label: `Discussions${ discussions.value.length ? ` (${ discussions.value.length })` : '' }`, icon: 'icon-comment', what: 'Show or hide the discussions (d)' },
]);

function pickAsk(id: string) {
  if (id === 'discussions') {
    dockOpen.value = !dockOpen.value;
  } else {
    askChange();
  }
}

function askChange(fresh = false) {
  openTalk({ kind: 'change' }, '', null, fresh);
}

function askFile(view: FileView) {
  openTalk({ kind: 'file', path: view.file.path }, '');
}

/** A discussion just made: listed at once, rather than at the next poll, under the title it was given. */
function onSession(id: string, title = '') {
  if (!active.value) {
    return;
  }
  const named = title || active.value.title;
  const at = parseDiscussionTitle(named) as DiscussionPlace | null;

  active.value = {
    ...active.value, id, title: named, where: at ? whereOf(at) : active.value.where,
  };
  madeHere.set(id, { id, title: named } as ProjectConversation);
  if (!conversations.value.some((c) => c.id === id)) {
    conversations.value = [...conversations.value, madeHere.get(id)!];
  }
}

/** Open a listed discussion, and take the diff to what it is about. */
function openItem(item: DiscussionItem) {
  if (active.value?.id !== item.id) {
    active.value = {
      key: item.id, id: item.id, title: item.title, where: item.where, context: '', from: '', seed: '',
    };
  }
  if (item.at.kind === 'change') {
    return;
  }
  const view = views.value.find((v) => discussionOnPath(item.at, v.file.path, allPaths.value));

  if (!view) {
    return;
  }
  const rows = view.code;
  const span = rowsOf(item.at, rows);

  if (!span) {
    goToFile(view.file.path);

    return;
  }
  pick.value = { path: view.file.path, from: rowKey(rows[span[0]]), to: rowKey(rows[span[1]]) };
  composing.value = false;
  showRow(view.file.path, span[0], 'center');
}

// ── What a reload brings back ──

/** What was kept and is still waiting for its data: the discussion for the list, the scroll for the files. */
const keptDiscussion = ref(kept.discussion || '');
const keptScroll = ref(kept.file ? { file: kept.file, offset: kept.offset || 0 } : null);

/**
 * The discussion that was open, open again once the list says it is still there; one whose
 * conversation has ended is forgotten. Not over one the person has opened since.
 */
function restoreDiscussion() {
  const id = keptDiscussion.value;

  if (!id) {
    return;
  }
  keptDiscussion.value = '';
  const item = discussions.value.find((d) => d.id === id);

  if (item && !active.value) {
    dockOpen.value = true;
    active.value = {
      key: item.id, id: item.id, title: item.title, where: item.where, context: '', from: '', seed: '', sheetOnMount: false,
    };
  }
}

/** The diff back where it was scrolled to, once its files are drawn. */
function restoreScroll() {
  const at = keptScroll.value;
  const sc = scrollEl();

  if (!at || !sc || !files.value.length) {
    return;
  }
  keptScroll.value = null;
  const el = fileEls.get(at.file);

  if (el) {
    sc.scrollTop = Math.max(0, contentTop(el) + at.offset);
  }
  updateActive();
}

/** The view as it is kept: what was kept stands in for what has not been restored yet. */
const keptView = computed(() => JSON.stringify({
  discussion: active.value?.id || keptDiscussion.value,
  from:       fromId.value,
  to:         toId.value,
  filter:     fileFilter.value,
  search:     searchInput.value,
  hit:        hitAt.value,
  file:       keptScroll.value?.file ?? scrolled.value.file,
  offset:     keptScroll.value?.offset ?? scrolled.value.offset,
  pick:       pick.value,
}));
/** Write the view, with where the diff is scrolled to measured now rather than at the last frame. */
function saveView() {
  if (!keptScroll.value) {
    updateActive();
  }
  writeKept(VIEW_KEY, keptView.value, 'session');
}
const viewSaver = draftSaver(saveView, 300);

watch(keptView, () => viewSaver.schedule());

// ── More of a file ──

async function readFile(path: string): Promise<string> {
  const text = parseFile(await readInWorkspace(props.workspace.name, fileScript({ dir: dir.value, path, head: headSel.value })));

  if (text === null) {
    throw new Error(`${ path } could not be read from the checkout.`);
  }

  return text;
}

/** Open hidden lines: the next chunk of a gap, or `all` of it, the file read first if it has not been. */
async function expandGap(view: FileView, index: number, how: 'more' | 'all' = 'more') {
  const row = view.rows[index];

  if (!row?.gapId) {
    return;
  }
  if (!contents.get(view.file.path)) {
    const asked = rangeKey.value;

    try {
      const text = await readFile(view.file.path);

      // The range or the file moved on while it was read: these lines are not the ones on show now.
      if (asked !== rangeKey.value || viewOf(view.file.path)?.file.patch !== view.file.patch) {
        return;
      }
      contents.set(view.file.path, text.split('\n'));
    } catch (e: Json) {
      toast(e?.message || String(e), 'error');

      return;
    }
  }
  expanded.set(row.gapId, how === 'all' ? Infinity : (expanded.get(row.gapId) || 0) + GAP_CHUNK);
}

const wholeFile = ref<{ path: string; patch: string; mark: [number, number] | null } | null>(null);

function canOpenWhole(view: FileView): boolean {
  return !view.file.binary && (view.file.status === 'modified' || view.file.status === 'renamed');
}

function openWhole(view: FileView) {
  if (!canOpenWhole(view)) {
    return;
  }
  const at = picked.value?.path === view.file.path && picked.value.side === 'RIGHT' ? picked.value : null;
  // Else the first line the change touches: an added line, or the line a removal sits before.
  const changed = view.rows.findIndex((row) => row.type === 'add' || row.type === 'del');
  const line = changed < 0 ? null : view.rows.slice(changed).find((row) => row.newN != null)?.newN ?? null;

  wholeFile.value = {
    path:  view.file.path,
    patch: view.file.patch,
    mark:  at ? [at.startLine || at.line, at.line] : line ? [line, line] : null,
  };
}

async function loadWhole() {
  const open = wholeFile.value;

  if (!open) {
    return '';
  }

  return { text: await readFile(open.path), patch: open.patch };
}

// ── The keyboard ──

const showKeys = ref(false);
/**
 * Whether the single-letter keys are on (WCAG 2.1.4): somebody whose speech input or keyboard
 * types letters they did not mean as commands turns them off, and this browser remembers.
 */
const keysOn = ref(readKept('review.keys') !== 'off');

watch(keysOn, (on) => writeKept('review.keys', on ? '' : 'off'));
const KEYS: [string, string][] = [
  ['j  k', 'Next and previous change'],
  [']  [', 'Next and previous file'],
  ['/', 'Search the diff (Enter, Shift+Enter: next and previous match)'],
  ['t', 'Filter the files'],
  ['↑ ↓  Enter', 'Move through the lines; pick one'],
  ['Shift+↑ ↓  Shift+click', 'Pick a run of lines'],
  ['a', 'Ask about the picked lines, or the whole change'],
  ['x  X', 'Fold or unfold this file, or every file'],
  ['o', 'Open the whole file'],
  ['d', 'Show or hide the discussions'],
  ['Esc', 'Put down the picked lines, or clear the search'],
  ['?', 'These keys'],
];

function focusIn(selector: string) {
  (elOf(rootEl.value)?.querySelector(`${ selector } input`) as HTMLInputElement | null)?.focus();
}

function isEditable(el: HTMLElement): boolean {
  return !!el.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/**
 * The review's keys, on the pile of layers (layers.ts) above its dialog's: Escape puts down what
 * is picked or clears a search before it closes anything, and the rest are taken only while the
 * keyboard is in this dialog and not in a field, a terminal or a discussion.
 */
function onKey(event: KeyboardEvent): boolean {
  const root = elOf(rootEl.value);
  const target = event.target as HTMLElement | null;
  const panel = root?.closest('[role="dialog"]') || root;

  if (!root || !target || !panel?.contains(target) || target.closest?.('.xterm') || target.closest?.('[data-review-dock]')) {
    return false;
  }
  const claim = () => {
    event.preventDefault();
    event.stopPropagation();

    return true;
  };

  if (event.key === 'Escape') {
    if (target.closest('[data-review-search]') && searchInput.value) {
      searchInput.value = '';

      return claim();
    }
    if (target.closest('[data-review-filter]') && fileFilter.value) {
      fileFilter.value = '';

      return claim();
    }
    if (pick.value || composing.value) {
      clearPick();

      return claim();
    }
    if (navOpen.value || showKeys.value || rangeOpen.value) {
      navOpen.value = false;
      showKeys.value = false;
      rangeOpen.value = false;

      return claim();
    }

    return false;
  }
  if (isEditable(target) || event.ctrlKey || event.metaKey || event.altKey || !keysOn.value) {
    return false;
  }
  const current = activeFile.value || shownViews.value[0]?.file.path || '';
  const view = viewOf(current);

  switch (event.key) {
  case 'j':
  case 'n':
    stepChange(1);

    return claim();
  case 'k':
  case 'p':
    stepChange(-1);

    return claim();
  case ']':
    stepFile(1);

    return claim();
  case '[':
    stepFile(-1);

    return claim();
  case '/':
    focusIn('[data-review-search]');

    return claim();
  case 't': {
    // The tree is a sheet over the diff only when the dialog is narrow; open it then, and only then.
    const filter = elOf(rootEl.value)?.querySelector('[data-review-filter] input') as HTMLElement | null;

    if (filter && getComputedStyle(filter).visibility === 'hidden') {
      navOpen.value = true;
    }
    nextTick(() => focusIn('[data-review-filter]'));

    return claim();
  }
  case 'x':
    if (current) {
      toggleFile(current);
    }

    return claim();
  case 'X':
    foldAll(!allFolded.value);

    return claim();
  case 'o':
    if (view) {
      openWhole(view);
    }

    return claim();
  case 'a':
    if (picked.value) {
      composing.value = true;
      focusComposer();
    } else {
      askChange();
    }

    return claim();
  case 'd':
    dockOpen.value = !dockOpen.value;

    return claim();
  case '?':
    showKeys.value = !showKeys.value;

    return claim();
  default:
    return false;
  }
}

let closeLayer: () => void = () => {};
let stopBeat: (() => void) | null = null;
/** Closed while `onMounted` was still reading: nothing may start for a view that is gone. */
let gone = false;

onMounted(async() => {
  // After the dialog round this has put itself on the pile, so this is above it: its Escape is
  // asked here first.
  await nextTick();
  if (gone) {
    return;
  }
  closeLayer = openLayer({ onKey });
  // A reload does not unmount this, so the view is written as the page goes.
  window.addEventListener('pagehide', saveView);
  repo.value = await workspaceRepo(store, props.workspace);
  await refresh(true);
  if (gone) {
    return;
  }
  stopBeat = everyWhileShown(() => refresh(), REFRESH_MS);
  nextTick(updateActive);
});

onBeforeUnmount(() => {
  gone = true;
  stopBeat?.();
  closeLayer();
  window.removeEventListener('pagehide', saveView);
  viewSaver.cancel();
  saveView();
  if (searchTimer) {
    clearTimeout(searchTimer);
  }
  if (spyFrame) {
    cancelAnimationFrame(spyFrame);
  }
});

// The file being read follows the list when a filter takes it away.
watch(shownViews, () => nextTick(updateActive));
// A step's "3 of 12" is about the diff as it was: a new search or filter makes it wrong.
watch([query, fileFilter], () => {
  position.value = '';
});

defineExpose({ refresh });
</script>

<template>
  <Box
    ref="rootEl"
    fill
  >
    <!--
      ── workspace design ── The change's name and size in the dialog's own header (UiModalHead), and one
      toolbar row under it: what the diff is between, the search, fold, and the Ask split (asking about the
      change, and the discussions). Stepping through changes and files is the diff column's own header.
    -->
    <UiModalHead
      :label="`The change · ${ workspace.name }`"
      compact
    >
      <template #title>
        <UiText
          truncate
          :title="`${ repo }, read from the agent's checkout in ${ dir }`"
        >
          The change · {{ branch || workspace.name }}
        </UiText>
      </template>
      <template #subtitle>
        {{ files.length ? `${ files.length } file${ files.length === 1 ? '' : 's' } · +${ totals.additions } −${ totals.deletions }` : '' }}
      </template>
    </UiModalHead>
    <Box
      pad="4"
      :shrink="false"
    >
      <Stack gap="2">
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiChip
            size="sm"
            :selected="rangeOpen"
            :aria-expanded="rangeOpen ? 'true' : 'false'"
            aria-controls="review-range"
            title="Choose what the diff is between"
            @click="rangeOpen = !rangeOpen"
          >
            <UiText
              v-if="!narrow"
              size="sm"
              tone="muted"
              nowrap
            >
              Comparing
            </UiText>
            <UiText
              size="sm"
              weight="semibold"
              nowrap
            >
              {{ fromLabel }}
            </UiText>
            <UiIcon
              name="icon-chevron-right"
              size="xs"
              tone="muted"
            />
            <UiText
              size="sm"
              weight="semibold"
              nowrap
            >
              {{ toLabel }}
            </UiText>
            <UiIcon
              :name="rangeOpen ? 'icon-chevron-up' : 'icon-chevron-down'"
              size="xs"
              tone="muted"
            />
          </UiChip>
          <Box>
            <UiInput
              v-model="searchInput"
              icon="icon-search"
              clearable
              placeholder="Search the diff (/)"
              aria-label="Search the diff"
              aria-keyshortcuts="/"
              data-review-search
              @keydown.enter.exact.prevent="stepHit(1)"
              @keydown.enter.shift.prevent="stepHit(-1)"
            />
          </Box>
          <!-- Always there, so a screen reader hears it change: a live region made with its words says nothing. -->
          <UiText
            size="xs"
            :tone="!query.trim() || hits.length ? 'muted' : 'error'"
            nowrap
            aria-live="polite"
          >
            {{ !query.trim() ? '' : hits.length ? `${ Math.min(hitAt, hits.length - 1) + 1 } of ${ hits.length }` : 'No matches' }}
          </UiText>
          <template v-if="!narrow || query.trim()">
            <UiIconButton
              icon="icon-chevron-up"
              size="sm"
              :disabled="!hits.length"
              aria-label="Previous match"
              title="Previous match (Shift+Enter)"
              @click="stepHit(-1)"
            />
            <UiIconButton
              icon="icon-chevron-down"
              size="sm"
              :disabled="!hits.length"
              aria-label="Next match"
              title="Next match (Enter)"
              @click="stepHit(1)"
            />
          </template>
          <UiButton
            v-if="!narrow"
            size="small"
            variant="tertiary"
            aria-keyshortcuts="Shift+X"
            :title="allFolded ? 'Unfold every file (Shift+X)' : 'Fold every file (Shift+X)'"
            @click="foldAll(!allFolded)"
          >
            {{ allFolded ? 'Unfold all' : 'Fold all' }}
          </UiButton>
          <Spacer />
          <UiSplitButton
            variant="secondary"
            small
            label="Ask"
            more-label="Ask, or the discussions"
            :options="askOptions"
            value="ask"
            @pick="pickAsk"
          >
            Ask
          </UiSplitButton>
          <template v-if="!narrow">
            <UiIconButton
              icon="icon-refresh"
              size="sm"
              aria-label="Read the checkout again"
              @click="refresh"
            />
            <UiIconButton
              icon="icon-keyboard"
              size="sm"
              :active="showKeys"
              aria-label="Keyboard shortcuts (?)"
              aria-keyshortcuts="?"
              @click="showKeys = !showKeys"
            />
          </template>
        </Row>

        <RangePanel
          v-if="rangeOpen"
          :from="fromId"
          :to="toId"
          :options="range"
          @update:from="fromId = $event"
          @update:to="toId = $event"
          @done="rangeOpen = false"
        />

        <Box
          v-if="showKeys"
          pad="3"
          bordered
          radius="card"
          tone="raised"
          aria-label="Keyboard shortcuts"
          role="region"
        >
          <Stack gap="3">
            <UiCheckbox
              v-model="keysOn"
              label="Single-key shortcuts (j, k, /, x and the rest). Turn them off if letters you type or say set them off."
            />
            <Grid
              cols="3"
              min-col-width="260px"
              gap="2"
            >
              <Row
                v-for="[keys, what] in KEYS"
                :key="keys"
                gap="2"
                align="center"
              >
                <UiCode>{{ keys }}</UiCode>
                <UiText
                  size="sm"
                  :tone="keysOn || keys === 'Esc' || keys.includes('↑') ? 'default' : 'muted'"
                >
                  {{ what }}
                </UiText>
              </Row>
            </Grid>
          </Stack>
        </Box>

        <UiBanner
          v-if="error"
          color="error"
          :label="error"
          :closable="true"
          @close="error = ''"
        />
        <!-- What the diff is waiting on, said in place as a line rather than an info banner (the notification rules). -->
        <UiText
          v-else-if="missing"
          size="sm"
          tone="muted"
          role="status"
        >
          {{ missing }}
        </UiText>
        <UiText
          v-else-if="deepening"
          size="sm"
          tone="muted"
          role="status"
        >
          Fetching history to find where this branch started… This checkout was cloned shallow; nothing in it is changed but its history.
        </UiText>
        <!-- Said rather than shown as an empty diff: nothing found to compare with is not "no changes". -->
        <template v-else-if="noBase && fromId === BRANCH_START">
          <UiBanner
            color="warning"
            :label="`Could not find the branch ${ branch || 'this branch' } was started from${ noBase.length ? ` (looked at ${ noBase.join(', ') }${ shallow === 'failed' ? ', with more history fetched' : '' })` : ' (this checkout has no remote branches)' }, so this shows only what is not committed yet. Pick a commit under Comparing to see more.`"
          />
          <Row
            v-if="shallow"
            gap="2"
          >
            <UiButton
              size="small"
              @click="fetchHistory"
            >
              Fetch more history and look again
            </UiButton>
          </Row>
        </template>
        <UiText
          v-if="untracked > UNTRACKED_MAX && !headSel"
          size="sm"
          tone="muted"
        >
          {{ untracked }} files are untracked; the diff shows the first {{ UNTRACKED_MAX }} of them.
        </UiText>
      </Stack>
    </Box>
    <Divider />

    <PaneLayout
      nav-width="260px"
      dock-width="380px"
      :dock="dockOpen"
      :nav-open="navOpen"
      @close-nav="navOpen = false"
    >
      <template #nav>
        <Box
          as="nav"
          aria-label="Changed files"
          fill
        >
          <Box
            pad="2"
            :shrink="false"
          >
            <Stack gap="1">
              <UiInput
                v-model="fileFilter"
                icon="icon-search"
                clearable
                placeholder="Filter files (t)"
                aria-label="Filter the files by name"
                aria-keyshortcuts="t"
                data-review-filter
              />
              <UiText
                size="xs"
                tone="muted"
                aria-live="polite"
              >
                {{ fileFilter ? `${ shownFiles.length } of ${ files.length } files` : '' }}
              </UiText>
            </Stack>
          </Box>
          <Box
            fill
            scroll="y"
            pad="1"
          >
            <FileTree
              :files="shownFiles"
              :current="activeFile"
              label="Changed files"
              @open="goToFile"
            >
              <template #trail="{ file }">
                <UiBadge
                  v-if="discussionsOn(file.path).length"
                  size="xs"
                  tone="accent"
                  :title="`${ discussionsOn(file.path).length } discussion${ discussionsOn(file.path).length === 1 ? '' : 's' } about this file`"
                >
                  <UiIcon
                    name="icon-comment"
                    size="xs"
                  />
                  {{ discussionsOn(file.path).length }}
                </UiBadge>
                <UiText
                  v-if="file.binary"
                  size="xs"
                  tone="muted"
                  nowrap
                >
                  binary
                </UiText>
                <template v-else>
                  <UiText
                    size="xs"
                    tone="done"
                    mono
                    nowrap
                  >
                    +{{ file.additions }}
                  </UiText>
                  <UiText
                    size="xs"
                    tone="error"
                    mono
                    nowrap
                  >
                    −{{ file.deletions }}
                  </UiText>
                </template>
              </template>
            </FileTree>
            <UiText
              v-if="fileFilter && !shownFiles.length"
              as="p"
              size="sm"
              tone="muted"
            >
              No file's path has "{{ fileFilter }}" in it.
            </UiText>
          </Box>
        </Box>
      </template>

      <!-- The diff. -->
      <Box
        as="section"
        aria-label="Diff"
        fill
      >
        <Box
          pad="2"
          :shrink="false"
        >
          <Row
            gap="2"
            align="center"
            wrap
          >
            <!-- The tree's button, shown only where the tree is a sheet over the diff (PaneLayout). -->
            <Box data-pane-narrow>
              <UiButton
                size="small"
                :aria-expanded="navOpen ? 'true' : 'false'"
                @click="navOpen = !navOpen"
              >
                Files ({{ shownFiles.length }})
              </UiButton>
            </Box>
            <!-- ── workspace design ── two labeled pairs, each key in its title. -->
            <Row
              gap="1"
              align="center"
              role="group"
              aria-label="Change"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                Change
              </UiText>
              <UiIconButton
                icon="icon-chevron-left"
                size="sm"
                aria-label="Previous change"
                aria-keyshortcuts="k"
                title="Previous change (k)"
                @click="stepChange(-1)"
              />
              <UiIconButton
                icon="icon-chevron-right"
                size="sm"
                aria-label="Next change"
                aria-keyshortcuts="j"
                title="Next change (j)"
                @click="stepChange(1)"
              />
            </Row>
            <Row
              gap="1"
              align="center"
              role="group"
              aria-label="File"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                File
              </UiText>
              <UiIconButton
                icon="icon-chevron-left"
                size="sm"
                aria-label="Previous file"
                aria-keyshortcuts="["
                title="Previous file ([)"
                @click="stepFile(-1)"
              />
              <UiIconButton
                icon="icon-chevron-right"
                size="sm"
                aria-label="Next file"
                aria-keyshortcuts="]"
                title="Next file (])"
                @click="stepFile(1)"
              />
            </Row>
            <UiText
              size="xs"
              tone="muted"
              nowrap
              aria-live="polite"
            >
              {{ position }}
            </UiText>
          </Row>
        </Box>
        <Divider />

        <Box
          ref="scroller"
          fill
          scroll="y"
          pad="3"
          flush-top
          @scroll.passive="onScroll"
        >
          <!-- The room above the first file, as content: padding would leave a strip over each sticky file header. -->
          <Spacer size="3" />
          <Row
            v-if="loading && !files.length"
            gap="2"
            align="center"
          >
            <UiSpinner
              size="sm"
              :label="deepening ? 'Fetching history to find where this branch started…' : 'Reading the checkout…'"
            />
          </Row>
          <UiEmptyState
            v-else-if="!files.length && !missing"
            icon="icon-git"
            :title="`Nothing has changed on ${ branch || 'this branch' } yet`"
            :description="`Between ${ fromLabel } and ${ toLabel }. Changes appear here as the agent makes them.`"
          />
          <UiText
            v-else-if="files.length && !shownViews.length"
            as="p"
            size="sm"
            tone="muted"
          >
            No changed file matches the filter.
          </UiText>

          <Stack gap="3">
            <Box
              v-for="view in shownViews"
              :key="view.file.path"
              :ref="(el: unknown) => setFileEl(view.file.path, el)"
              :data-file="view.file.path"
              bordered
              radius="card"
              tone="surface"
              :shrink="false"
            >
              <Sticky
                tone="raised"
                rounded
                :rule="!collapsed.has(view.file.path)"
                data-file-head
              >
                <Box pad="2">
                  <Row
                    gap="2"
                    align="center"
                  >
                    <UiIconButton
                      :icon="collapsed.has(view.file.path) ? 'icon-chevron-right' : 'icon-chevron-down'"
                      size="sm"
                      :aria-label="`${ collapsed.has(view.file.path) ? 'Unfold' : 'Fold' } ${ view.file.path } (x)`"
                      :aria-expanded="collapsed.has(view.file.path) ? 'false' : 'true'"
                      @click="toggleFile(view.file.path)"
                    />
                    <UiText
                      size="xs"
                      mono
                      weight="semibold"
                      :tone="statusOf(view.file).tone"
                      :title="statusOf(view.file).word"
                    >
                      {{ statusOf(view.file).letter }}
                    </UiText>
                    <!-- The file's path is its heading: what a screen reader lists, and where a jump puts the keyboard. -->
                    <Box
                      role="heading"
                      aria-level="3"
                      tabindex="-1"
                      data-file-heading
                    >
                      <UiPath
                        :path="view.file.path"
                        mono
                        size="sm"
                        weight="semibold"
                      />
                    </Box>
                    <Spacer />
                    <UiBadge
                      v-if="discussionsOn(view.file.path).length"
                      size="xs"
                      tone="accent"
                      :title="`${ discussionsOn(view.file.path).length } discussion${ discussionsOn(view.file.path).length === 1 ? '' : 's' } about this file`"
                    >
                      <UiIcon
                        name="icon-comment"
                        size="xs"
                      />
                      {{ discussionsOn(view.file.path).length }}
                    </UiBadge>
                    <UiBadge
                      v-if="view.file.untracked"
                      size="xs"
                      tone="muted"
                      title="Not added to git yet: the agent made it, or something it ran did"
                    >
                      untracked
                    </UiBadge>
                    <UiBadge
                      v-if="view.file.binary"
                      size="xs"
                      tone="muted"
                    >
                      binary
                    </UiBadge>
                    <template v-else>
                      <UiText
                        size="xs"
                        tone="done"
                        mono
                        nowrap
                      >
                        +{{ view.file.additions }}
                      </UiText>
                      <UiText
                        size="xs"
                        tone="error"
                        mono
                        nowrap
                      >
                        −{{ view.file.deletions }}
                      </UiText>
                    </template>
                    <UiButton
                      v-if="canOpenWhole(view)"
                      size="xs"
                      variant="tertiary"
                      :title="`See all of ${ view.file.path }, with this change marked (o)`"
                      @click="openWhole(view)"
                    >
                      Whole file
                    </UiButton>
                    <UiButton
                      size="xs"
                      variant="tertiary"
                      :title="`Ask an agent about ${ view.file.path }`"
                      @click="askFile(view)"
                    >
                      Ask
                    </UiButton>
                  </Row>
                </Box>
              </Sticky>

              <Box
                v-if="collapsed.has(view.file.path) && foldedLarge.has(view.file.path)"
                pad="3"
              >
                <Row
                  gap="2"
                  align="center"
                >
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    A large diff, folded so the rest can be read.
                  </UiText>
                  <UiButton
                    size="xs"
                    @click="toggleFile(view.file.path)"
                  >
                    Show it
                  </UiButton>
                </Row>
              </Box>
              <template v-else-if="!collapsed.has(view.file.path)">
                <CodeView
                  v-if="view.code.length"
                  bare
                  selectable
                  :rows="drawn.get(view.file.path) || view.code"
                  :picked="pickedRange(view.file.path)"
                  :name="`Lines of ${ view.file.path }`"
                  @pick="(r: [number, number], how: { pointer?: boolean }) => onPick(view, r, how)"
                  @expand-row="(i: number, _row: unknown, how: 'more' | 'all') => expandGap(view, i, how)"
                >
                  <!-- The question box, under the last of the picked lines. -->
                  <template #after="{ index }">
                    <Box
                      v-if="composing && pick && pick.path === view.file.path && pickedRange(view.file.path)?.[1] === index"
                      pad="2"
                      data-review-composer
                    >
                      <Box
                        pad="3"
                        bordered
                        radius="card"
                        tone="raised"
                      >
                        <Stack gap="2">
                          <Row
                            gap="2"
                            align="center"
                          >
                            <UiIcon
                              name="icon-comment"
                              size="sm"
                              tone="accent"
                            />
                            <UiText
                              size="sm"
                              weight="semibold"
                              nowrap
                            >
                              Ask about {{ picked ? linesLabel(picked) : 'these lines' }}{{ picked?.side === 'LEFT' ? ' (removed)' : '' }}
                            </UiText>
                            <UiText
                              size="xs"
                              tone="muted"
                              truncate
                            >
                              An agent in this workspace answers in the discussions panel; it changes nothing unless you ask it to.
                            </UiText>
                          </Row>
                          <UiTextarea
                            v-model="draft"
                            :rows="2"
                            placeholder="What do you want to know about these lines? Ctrl+Enter asks."
                            aria-label="Your question about the picked lines"
                            @keydown.enter.ctrl.prevent="askPicked()"
                            @keydown.enter.meta.prevent="askPicked()"
                          />
                          <Row
                            gap="2"
                            align="center"
                            wrap
                          >
                            <UiButton
                              size="xs"
                              variant="primary"
                              :disabled="!draft.trim()"
                              @click="askPicked()"
                            >
                              Ask
                            </UiButton>
                            <UiButton
                              size="small"
                              @click="askPicked(EXPLAIN)"
                            >
                              Explain these lines
                            </UiButton>
                            <UiButton
                              v-if="workingConversation"
                              size="small"
                              :disabled="!draft.trim() || sending"
                              :busy="sending"
                              :title="`Say this to the conversation working on the branch, ${ workingConversation.title }, rather than start a discussion`"
                              @click="sendToWorking"
                            >
                              Send to "{{ workingConversation.title }}"
                            </UiButton>
                            <Spacer />
                            <UiButton
                              size="small"
                              variant="tertiary"
                              title="Put the lines down (Esc)"
                              @click="clearPick"
                            >
                              Cancel
                            </UiButton>
                          </Row>
                        </Stack>
                      </Box>
                    </Box>
                  </template>
                </CodeView>
                <Box
                  v-else
                  pad="3"
                >
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ view.file.binary ? 'A binary file: there is no text to show.' : 'Nothing in the text changed (a mode or a rename only).' }}
                  </UiText>
                </Box>
              </template>
            </Box>
            <!-- Room after the last file, so the last change and the last file can be brought to the top like any other. -->
            <Box
              v-if="shownViews.length"
              min-height="45vh"
              pad="3"
            >
              <UiText
                size="xs"
                tone="muted"
              >
                End of the change: {{ shownViews.length }} file{{ shownViews.length === 1 ? '' : 's' }}{{ fileFilter ? ` matching "${ fileFilter }"` : '' }}.
              </UiText>
            </Box>
          </Stack>
        </Box>
      </Box>

      <template #dock>
        <DiscussionDock
          :workspace="workspace.name"
          :items="discussions"
          :active="active"
          @open="openItem"
          @ask-change="askChange(true)"
          @close-active="active = null"
          @close-dock="dockOpen = false"
          @session="onSession"
        />
      </template>
    </PaneLayout>

    <FileModal
      v-if="wholeFile"
      :path="wholeFile.path"
      :load="loadWhole"
      :patch="wholeFile.patch"
      :mark="wholeFile.mark"
      :at="headSel ? `at ${ shortSha(headSel) }` : 'in the working tree'"
      @close="wholeFile = null"
    />
    <UiToast
      v-if="sentNotice"
      :key="sentNotice"
      @close="sentNotice = ''"
    >
      {{ sentNotice }}
    </UiToast>
  </Box>
</template>
