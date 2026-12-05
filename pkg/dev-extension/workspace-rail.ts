// The stage rail: the stages a workspace's work moves through, what there is to look at in
// each of them, and what pressing the one button does. The page (WorkspaceRail.vue) draws it;
// this decides it.
//
// The first column is the point of the rail: at every stage it holds what is needed to judge
// the work, drawn from where the work actually is - the agent's last report out of its
// transcript, the branch's commits and diff out of the checkout, the recordings out of the
// workspace's artifacts, the PR with its body, checklist, CI and comments out of GitHub. Every
// stage can be looked at again after it has passed: the evidence is composed per stage, from
// what that stage left behind, so a past step on the rail is a way back to its artifacts.
import {
  prDetail, prReviews, commitsDiff, ciFailures, ghAssetUrl, ghAssetKind, artifactUrl, devApiUrl, DEFAULT_REPO
} from './reviews';
import type { LocalAttachment } from './reviews';
import { FINDINGS_SECTIONS, repliesTally, itemTally } from './review-findings';
import {
  draftsBeyondThreads, feedEntries, isOutside, sinceReviewOf
} from './components/pr/pr-view.mjs';
import { issueBody } from './github';
import { readInWorkspace } from './workspace-tools';
import { sharedRead } from './read-pacing.mjs';
import {
  parseHunks, highlightRows, highlightLines, hl, renderMd, escapeHtml
} from './components/pr/diff';
import type { DiffRow } from './components/pr/diff';
import { latestAgentReport } from './conversations';
import { devFetch, workspaceMediaListUrl, workspaceMediaFileUrl } from './api';
import { isBot, repoOf, STAGE_LABELS } from './workspace-status';
import type { WorkspaceStatus, Stage } from './workspace-status';
import { artifactKind } from './artifact-kind';
import { jiraDetail, jiraProposal, jiraBase } from './jira';
import { conclusionOf } from './jira-steps.mjs';
import type { JiraDetail, JiraProposal } from './jira';
import { ago as agoOf } from './chat-state.mjs';
import type { ArtifactKind } from './artifact-kind';
import { threadsTitle } from './rail-titles.mjs';
import { ANSWER_FEEDBACK_TEMPLATE } from './review-prompt.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface RailStep {
  key: Stage;
  label: string;
}

// The stages themselves are named in workspace-status, which is also where the sidebar reads
// them from: a workspace that reads "In review" here reads "In review" in the list.
const step = (key: Stage): RailStep => ({ key, label: STAGE_LABELS[key] });

export const FIX_STEPS: RailStep[] = ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'].map((k) => step(k as Stage));

export const REVIEW_STEPS: RailStep[] = ['agent', 'findings', 'submitted', 'response', 'approved', 'merged'].map((k) => step(k as Stage));

/*
 * A bug's: the positions of the triage document, which is the line the work moves along.
 *
 * See BugStage. They were one step for a while, and the reason that was wrong is the nav: one
 * Jira role carries every bug somebody is triaging, so the stepper is where "which part of it
 * is this one on" gets answered, as it is for a fix and for a review.
 *
 * The moves do not belong to the positions. Every one the document allows is on the Actions
 * row at every step, which is the half of the one-stage version worth keeping.
 */
export const BUG_STEPS: RailStep[] = ['bug-new', 'bug-triage', 'bug-waiting', 'bug-prioritized', 'bug-done'].map((k) => step(k as Stage));

export function stepsFor(kind: WorkspaceStatus['kind']): RailStep[] {
  if (kind === 'review') {
    return REVIEW_STEPS;
  }
  if (kind === 'jira') {
    return BUG_STEPS;
  }

  return kind === 'fix' ? FIX_STEPS : [];
}

// ── Evidence ────────────────────────────────────────────────────────────────────────────────

export type EvidenceItem =
  /**
   * `taskBody` marks the one text item that can be written back: the pull request's own
   * description, whose task boxes are live. It carries the markdown the boxes were counted in,
   * because toggling one rewrites that source rather than the rendered HTML.
   */
  | { kind: 'text'; text: string; html?: string; at?: string; who?: string; taskBody?: string; pr?: number; repo?: string }
  /** Labelled facts, for components/ui/Facts.vue: `tone` is `ok`, `bad` or `warn`. */
  | { kind: 'kv'; rows: { k: string; v: string; tone?: string }[] }
  /** The workspace's artifacts directory: every top-level directory in it, and the loose files. */
  | { kind: 'artifacts'; groups: ArtifactGroup[]; total: number; truncated: boolean; lead: string[] }
  /**
   * `skipped`: findings set aside by "Ship it without comments", drawn folded under the rest, never paged through.
   * `links`: a findings section's Your threads and Comments (findingsLinks).
   */
  | { kind: 'comments'; items: Comment[]; paged?: boolean; skipped?: Comment[]; links?: FindingsLinks }
  | { kind: 'commits'; pr: number; items: { sha: string; message: string; who: string; at: string }[]; since?: string }
  /**
   * What was SAID since your review, beside what was pushed: one row per thread somebody else
   * spoke in, or an agent drafted an answer for, each opening that thread in `to` (a section id)
   * at `index`. A reply with a question in it and no commit behind it is a round of its own, and
   * "No new commits since your review" was all this section had to say about one.
   */
  | { kind: 'replies'; items: { thread: number; where: string; who: string; what: string; body: string; at: string; drafted: boolean }[] }
  | { kind: 'files'; items: { path: string; note: string }[]; open?: boolean }
  /** A way into the review tool, for a change that is read there rather than listed here. */
  | { kind: 'review'; label: string }
  | { kind: 'links'; items: { label: string; url: string }[] }
  /** Who is looking at it, and who to ask. `draft` is what the ready-for-review press needs. */
  | { kind: 'reviewers'; asked: string[]; approved: string[]; suggested: { who: string; why: string }[]; author: string; draft: boolean; pr: number; repo: string }
  | { kind: 'empty'; text: string };

/** One file under a workspace's artifacts. `path` is from the artifacts root; `label` is its path inside its group. */
export interface Artifact {
  path: string;
  label: string;
  url: string;
  type: ArtifactKind;
  size: number;
  at: string;
}

/** A top-level directory of the artifacts (`dir: ''` is the files beside them), with its newest files. */
export interface ArtifactGroup {
  dir: string;
  /** How many files it holds in all, however deep - `files` is only the newest of them. */
  count: number;
  size: number;
  at: string;
  files: Artifact[];
}

/** One run of a section's title, with the tone it is drawn in. See rail-titles.mjs. */
export interface TitlePart {
  text: string;
  tone?: 'good' | 'warn' | 'new';
}

export interface EvidenceSection {
  /**
   * What this section IS, which its title is not.
   *
   * Several titles carry a count - `Findings (5 to go through)`, `Your threads (2 answered, 1
   * waiting…)` - and the rail held an opened section by its title, so deleting one finding
   * renamed the section out from under the modal showing it and the modal closed. An id is
   * the same string before and after whatever the section is about changes.
   */
  id: string;
  title: string;
  /**
   * The title in pieces, where part of it is worth colouring - the counts in `Your threads
   * (5 answered, 0 waiting…)`. The strip draws these when they are there and the plain title
   * when they are not; `rail-titles.mjs` holds both to each other.
   */
  parts?: TitlePart[];
  items: EvidenceItem[];
  /**
   * What in the section is still the person's to go through, for a section whose title carries no count: the
   * Pull request's drafted replies and findings (prToGo). Its link draws `count` as the badge after the title,
   * and its accessible name says `said` ("3 drafted replies to go"), since a bare number names nothing.
   */
  attention?: { count: number; said: string };
  /**
   * The pull request's count once its link stands for the sections its view covers (PR_VIEW_SECTIONS): the
   * findings and drafted replies to go and the comments new to the person, all of them. Null with none.
   */
  covered?: { count: number; said: string } | null;
  /** Drawn shut, for a section that is reference rather than news. The page remembers the rest. */
  collapsed?: boolean;
  /**
   * A bug's proposal only: what the triage step concluded, as the move it amounts to and the words
   * the Actions row's press says it in (conclusionOf, jira-steps.mjs).
   */
  conclusion?: { move: string; label: string } | null;
}

/** One row of a diff as the page draws it: highlighted code, and whether it is the commented line. */
export interface CodeRow {
  type: DiffRow['type'];
  oldN: number | null;
  newN: number | null;
  html: string;
  marked: boolean;
}

/**
 * A review thread, as a card: where it is, the code it is on (the whole hunk of the PR's diff
 * around the line, not one line), and every message in it, oldest first, rendered.
 */
export interface Comment {
  id: number | string;
  who: string;
  where: string;
  path: string;
  line: number;
  body: string;
  at: string;
  /** Whether the last word is the viewer's side's - nothing waits on them here. */
  answered: boolean;
  /** Who spoke last, and whether that was the PR's author. */
  lastBy: string;
  lastByAuthor: boolean;
  thread: { id: number; who: string; author: boolean; body: string; html: string; at: string; isNew: boolean; pending: boolean }[];
  /**
   * Whether the PR's author has spoken in this thread at all. Not the same as answered: a
   * thread where they replied twice and the reviewer then raised something new is still
   * waiting on them, which is what `lastByAuthor` says.
   */
  replied: boolean;
  /** Whether the person reading this page has a message in the thread. */
  mine: boolean;
  /** Whether the thread holds a message of yours that is drafted and not yet on GitHub. */
  pending: boolean;
  /**
   * Whether the last message on GitHub is yours: what you had to say is sent and nobody has
   * answered it since. A draft does not count until it is posted.
   */
  sent?: boolean;
  /**
   * Whether somebody else has said something in it since your last review: the developer
   * answering, or another reviewer. What a new round of a review is read for.
   */
  fresh?: boolean;
  /** Replies an agent drafted into this thread, for you to send. See dev-api's `reply-draft`. */
  drafts?: { id: number; inReplyTo: number; body: string; html: string; who: string; at: string; status: 'pending' | 'approved' }[];
  /** The PR's head, for reading more of the file around the hunk. */
  headSha: string;
  /** GitHub's position in the diff, for its order. */
  position: number;
  /** @deprecated the old one-line context; `rows` is the hunk. */
  context: string;
  rows: CodeRow[];
  /** The file's patch was not in the PR's data (too large, or binary): the code cannot be shown. */
  noPatch: boolean;
  /**
   * A finding of yours that has not been submitted: it can still be marked good, edited,
   * discussed with the agent or dropped, the way the PR panel's cards can.
   */
  local?: boolean;
  /**
   * Replies drafted to what has no thread - a review's own summary - held in a card of their own, which
   * draws only them (ThreadCard's `bare`) with `label` saying what they answer.
   */
  reviewReply?: boolean;
  label?: string;
  status?: string;
  /** What the agent attached to it: the evidence, shown the way the PR panel shows it. */
  attachments?: Json[];
  url: string;
  /** Where the file sits in the PR's file list, for GitHub's order. */
  order: number;
}

/**
 * How much of the file to show around a commented line.
 *
 * Three each way. It was a window of thirty - eighteen above and twelve below - and the whole
 * hunk whenever the hunk was under forty rows, which on a Vue template is most of them: a
 * comment about one attribute opened with a hundred-odd lines of code above the sentence making
 * the claim, and the claim itself below the fold. The lines either side are there to place the
 * one being talked about, not to re-read the change - and `more above` / `more below` are right
 * there for when they are not enough.
 */
const CONTEXT_ROWS = 3;

/**
 * The hunk of a file's patch that holds one line - the code a review comment is about, with
 * the lines around it, numbered on both sides and highlighted in the file's language, the
 * commented line marked. New-side numbers for a comment on the right, old-side on the left.
 * Empty when the line is not in the patch any more (the file changed since).
 */
export function hunkRows(path: string, patch: string, line: number, side = 'RIGHT'): CodeRow[] {
  if (!patch || !line) {
    return [];
  }
  const hunks = parseHunks(patch);
  const hit = hunks.find((h) => h.rows.some((r) => (side === 'LEFT' ? r.oldN : r.newN) === line));

  if (!hit) {
    return [];
  }
  highlightRows(path, hit.rows);
  const at = hit.rows.findIndex((r) => (side === 'LEFT' ? r.oldN : r.newN) === line);
  const rows = hit.rows.slice(Math.max(0, at - CONTEXT_ROWS), at + CONTEXT_ROWS + 1);

  return rows.map((r) => ({
    type: r.type, oldN: r.oldN, newN: r.newN, html: r.type === 'hunk' ? escapeHtml(r.text) : hl(r), marked: (side === 'LEFT' ? r.oldN : r.newN) === line && r.type !== 'hunk',
  }));
}

/** GitHub's own hunk for a comment (`diff_hunk`), highlighted, its last line - the commented one - marked. */
export function ownHunkRows(path: string, diffHunk: string): CodeRow[] {
  const hunks = parseHunks(diffHunk);
  const rows = hunks.flatMap((h) => {
    highlightRows(path, h.rows);

    return h.rows;
  });
  const last = [...rows].reverse().find((r) => r.type !== 'hunk');

  // There is nothing below the commented line in a diff_hunk - GitHub ends it there - so the
  // whole window goes above it.
  return rows.slice(-((CONTEXT_ROWS * 2) + 1)).map((r) => ({
    type: r.type, oldN: r.oldN, newN: r.newN, html: r.type === 'hunk' ? escapeHtml(r.text) : hl(r), marked: r === last,
  }));
}

/** A whole file's patch as rows, highlighted: what a commit opens to. */
export function fileRows(path: string, patch: string, limit = 400): CodeRow[] {
  const rows: CodeRow[] = [];
  const hunks = parseHunks(patch);
  const total = hunks.reduce((n, h) => n + h.rows.length, 0);

  for (const h of hunks) {
    highlightRows(path, h.rows);
    for (const r of h.rows) {
      rows.push({
        type: r.type, oldN: r.oldN, newN: r.newN, html: r.type === 'hunk' ? escapeHtml(r.text) : hl(r), marked: false,
      });
      if (rows.length >= limit) {
        // Cut, and said so: a long file must not read as complete.
        rows.push({
          type: 'hunk', oldN: null, newN: null, html: escapeHtml(`… ${ total - rows.length } more lines - open the file on GitHub`), marked: false,
        });

        return rows;
      }
    }
  }

  return rows;
}

export function hunkAround(patch: string, line: number, side = 'RIGHT'): string {
  if (!patch || !line) {
    return '';
  }
  const rows: { no: number; text: string }[] = [];
  let oldNo = 0;
  let newNo = 0;

  for (const l of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);

    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      rows.push({ no: -1, text: l });
      continue;
    }
    if (l.startsWith('+')) {
      rows.push({ no: side === 'LEFT' ? -1 : newNo, text: l });
      newNo++;
    } else if (l.startsWith('-')) {
      rows.push({ no: side === 'LEFT' ? oldNo : -1, text: l });
      oldNo++;
    } else {
      rows.push({ no: side === 'LEFT' ? oldNo : newNo, text: l });
      oldNo++;
      newNo++;
    }
  }
  const at = rows.findIndex((r) => r.no === line);

  return at < 0 ? '' : rows.slice(Math.max(0, at - 8), at + 6).map((r) => r.text).join('\n');
}

interface Branch {
  branch: string;
  commits: { sha: string; message: string; who: string; at: string }[];
  stat: string;
  files: string[];
}

/**
 * Re-exported, not reimplemented: see `ago` in chat-state.mjs.
 *
 * This said `5 min ago` and `3 h ago` where My Work said `5m ago` and `2mo ago`, which is one
 * product speaking two dialects about the same fact, sometimes on one screen. The compact one
 * won because it is the one that fits where these are drawn.
 */
export { ago } from './chat-state.mjs';

/**
 * The branch as the checkout has it: its commits over upstream, the diff's size, the files.
 *
 * An exec into the workspace's own pod, about one a minute while a rail is open, and it stays one.
 * The agent pod has this tree too and could answer over HTTP, but git run on a tree runs what that
 * tree says: `.home/.local/bin` is on the pane's PATH, and a clean filter or `gpg.program` in its
 * config names a command. Whatever a PR's install script wrote there is confined to a pod with
 * `edit` on one namespace here, and would be cluster-admin's neighbour in the agent pod, on nothing
 * more than somebody opening this page. git has no switch that ignores a repository's config.
 */
async function readBranchNow(workspace: string): Promise<Branch | null> {
  const script = [
    'cd $WS/dashboard 2>/dev/null || { echo "@@NOREPO"; exit 0; }',
    'base=$(git merge-base upstream/master HEAD 2>/dev/null || git merge-base origin/master HEAD 2>/dev/null || git rev-parse HEAD)',
    'echo "@@BRANCH $(git rev-parse --abbrev-ref HEAD 2>/dev/null)"',
    'echo "@@COMMITS"',
    'git log --format="%H%x09%s%x09%an%x09%aI" "$base"..HEAD 2>/dev/null | head -30',
    'echo "@@STAT"',
    'git diff --shortstat "$base" 2>/dev/null',
    'echo "@@FILES"',
    'git diff --name-only "$base" 2>/dev/null | head -80',
    'echo "@@END"',
  ].join('\n');
  // Not caught to '': an exec that did not land is not a workspace without a branch, and the
  // two were the same `null` here - so "The change" disappeared whenever the workspace pod was
  // busy. `@@NOREPO` is the real nothing-here, and it arrives as an answer, not as a failure.
  const out = await readInWorkspace(workspace, script);

  if (!out.trim()) {
    throw new Error('The workspace did not answer the branch read.');
  }
  if (out.includes('@@NOREPO')) {
    return null;
  }
  const section = (name: string, next: string) => out.slice(out.indexOf(`@@${ name }`) + name.length + 3, out.indexOf(`@@${ next }`)).trim();

  return {
    branch:  /@@BRANCH (\S*)/.exec(out)?.[1] || '',
    commits: section('COMMITS', 'STAT').split('\n').filter(Boolean).map((line) => {
      const [sha, message, who, at] = line.split('\t');

      return {
        sha, message: message || '', who: who || '', at: at || '',
      };
    }),
    stat:  section('STAT', 'FILES'),
    files: section('FILES', 'END').split('\n').filter(Boolean),
  };
}

/** How many of a group's newest files arrive with the listing; the rest are read a page at a time. */
const ARTIFACTS_PER_GROUP = 12;

const artifact = (workspace: string, dir: string, f: Json): Artifact => ({
  path:  f.path,
  label: dir ? String(f.path).slice(dir.length + 1) : f.path,
  url:   workspaceMediaFileUrl(workspace, f.path),
  type:  artifactKind(f.path),
  size:  Number(f.size) || 0,
  at:    new Date(f.mtimeMs || 0).toISOString(),
});

export async function readArtifacts(workspace: string): Promise<{ groups: ArtifactGroup[]; total: number; truncated: boolean }> {
  // Not caught to an empty list. The route answers 200 with nothing in it for a workspace that
  // has no artifacts, so every failure here is the API being away - and an empty list is drawn
  // as "there are none", which deleted the section out from under whoever was watching a
  // recording in it. Thrown instead, and the column keeps what it already had.
  const data = await devFetch(`${ workspaceMediaListUrl(workspace) }?groups=${ ARTIFACTS_PER_GROUP }`);
  let groups: Json[] = data?.groups;

  // An in-cluster API from before the directory was listed as one answers with its flat list,
  // which is the same files without the counts: grouped here, for the minute until it restarts.
  if (!groups) {
    const byDir = new Map<string, Json>();

    for (const f of (data?.files || []) as Json[]) {
      const dir = String(f.path).includes('/') ? String(f.path).split('/')[0] : '';
      const g = byDir.get(dir) || {
        dir, count: 0, size: 0, mtimeMs: 0, files: [],
      };

      g.count++;
      g.size += Number(f.size) || 0;
      g.mtimeMs = Math.max(g.mtimeMs, f.mtimeMs || 0);
      g.files.push(f);
      byDir.set(dir, g);
    }
    groups = [...byDir.values()].map((g) => ({ ...g, files: g.files.sort((a: Json, b: Json) => (b.mtimeMs || 0) - (a.mtimeMs || 0)).slice(0, ARTIFACTS_PER_GROUP) }));
  }

  return {
    groups: groups.map((g) => ({
      dir: g.dir || '', count: Number(g.count) || 0, size: Number(g.size) || 0, at: new Date(g.mtimeMs || 0).toISOString(), files: (g.files || []).map((f: Json) => artifact(workspace, g.dir || '', f)),
    })),
    total:     Number(data?.total) || groups.reduce((n, g) => n + (Number(g.count) || 0), 0),
    truncated: !!data?.truncated,
  };
}

/**
 * More of one group than the listing carried: its newest `limit` files, and how many there are.
 * Asked for when somebody opens a directory up, so a recording's frames cost nothing until then.
 */
export async function artifactsIn(workspace: string, dir: string, limit: number): Promise<{ files: Artifact[]; count: number }> {
  const data = await devFetch(`${ workspaceMediaListUrl(workspace) }?dir=${ encodeURIComponent(dir) }&offset=0&limit=${ limit }`);

  if (!Array.isArray(data?.files) || typeof data?.count !== 'number') {
    throw new Error('The in-cluster API is restarting; try again in a moment.');
  }

  return { files: data.files.map((f: Json) => artifact(workspace, dir, f)), count: data.count };
}

export function checklist(body: string): { ticked: number; total: number } {
  const ticked = (body.match(/- \[x\]/gi) || []).length;
  const open = (body.match(/- \[ \]/g) || []).length;

  return { ticked, total: ticked + open };
}

function prRows(d: Json): { k: string; v: string; tone?: string }[] {
  const m = d.meta || {};
  const ci = m.ci || {};
  const state = m.merged ? 'merged' : m.draft ? 'draft' : String(m.state || '').toLowerCase();
  const rows: { k: string; v: string; tone?: string }[] = [
    { k: 'PR', v: `#${ m.number } · ${ state }${ m.approved ? ` · approved by ${ (m.approvedBy || []).join(', ') }` : '' }` },
    { k: 'Size', v: `${ m.changedFiles ?? d.files?.length ?? 0 } files · +${ m.additions ?? 0 } −${ m.deletions ?? 0 }` },
  ];

  if (ci.total) {
    const state = ci.failing ? `${ ci.failing } failing` : ci.pending ? `${ ci.pending } running` : 'passing';

    rows.push({ k: 'Checks', v: `${ state } · ${ ci.total } checks`, tone: ci.failing ? 'bad' : ci.pending ? '' : 'ok' });
  }
  const list = checklist(m.body || '');

  if (list.total) {
    rows.push({ k: 'Checklist', v: `${ list.ticked } of ${ list.total } boxes ticked` });
  }

  return rows;
}

/**
 * Every thread on a PR, one card each, in GitHub's "Files changed" order: by the file's place
 * in the PR, then the line; the discussion under the PR after them, oldest first. Each with
 * the whole hunk it is on and every message rendered.
 */
/**
 * Everything said on the pull request after `since` by somebody other than you, oldest first:
 * replies in threads, comments on the conversation, and other people's verdicts. With a row for
 * any thread an agent has drafted an answer in, said or not, because that is waiting on you too.
 *
 * `thread` is the thread's root comment, which is how the panel finds the card to open; a
 * conversation comment has none and opens the conversation.
 */
function saidSince(d: Json, since: number, mine: Comment[]): Extract<EvidenceItem, { kind: 'replies' }> | null {
  const viewer = d?.viewer || '';
  const review: Json[] = d?.reviewComments || [];
  const byId = new Map(review.map((c) => [c.id, c]));
  const rootOf = (c: Json): Json => {
    let cur = c;

    for (let n = 0; n < 50 && cur.inReplyTo && byId.has(cur.inReplyTo); n++) {
      cur = byId.get(cur.inReplyTo);
    }

    return cur;
  };
  const after = (at: string, who: string) => (Date.parse(at || '') || 0) > since && !!who && who !== viewer && !isBot(who);
  const flat = (text: string) => String(text || '').replace(/\s+/g, ' ').slice(0, 160);
  const rows: Extract<EvidenceItem, { kind: 'replies' }>['items'] = [];

  for (const c of review) {
    if (!c.pending && after(c.createdAt, c.author)) {
      const root = rootOf(c);

      rows.push({
        thread: Number(root.id) || 0, where: root.path ? `${ root.path }${ root.line ? `:${ root.line }` : '' }` : 'PR', who: c.author, what: root.id === c.id ? 'commented on' : 'replied on', body: flat(c.body), at: c.createdAt, drafted: false,
      });
    }
  }
  for (const c of d?.discussion || []) {
    if (after(c.createdAt, c.author)) {
      rows.push({
        thread: 0, where: 'the conversation', who: c.author, what: 'commented on', body: flat(c.body), at: c.createdAt, drafted: false,
      });
    }
  }
  for (const r of d?.reviews || []) {
    const verdict = r.state === 'APPROVED' ? 'approved' : (r.state === 'CHANGES_REQUESTED' ? 'requested changes on' : '');

    if (verdict && after(r.submittedAt, r.author)) {
      rows.push({
        thread: 0, where: 'the pull request', who: r.author, what: verdict, body: '', at: r.submittedAt, drafted: false,
      });
    }
  }
  // A thread with an agent's answer drafted in it and nothing new said: still something to do.
  for (const c of mine) {
    if (c.drafts?.length && !rows.some((r) => r.thread === Number(c.id))) {
      rows.push({
        thread: Number(c.id) || 0, where: c.where, who: c.drafts[0].who, what: 'drafted a reply on', body: flat(c.drafts[0].body), at: c.drafts[0].at, drafted: true,
      });
    }
  }
  for (const r of rows) {
    r.drafted = r.drafted || !!mine.find((c) => Number(c.id) === r.thread)?.drafts?.length;
  }
  rows.sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0));

  return rows.length ? { kind: 'replies', items: rows } : null;
}

/** `Since you last spoke (2 commits, 3 messages)`: both halves of a round, in the strip, before it is opened. */
function sinceTitle(commits: number, said: Extract<EvidenceItem, { kind: 'replies' }> | null): string {
  const messages = said?.items.length || 0;
  const parts = [
    commits ? `${ commits } commit${ commits === 1 ? '' : 's' }` : '',
    messages ? `${ messages } message${ messages === 1 ? '' : 's' }` : '',
  ].filter(Boolean);

  return parts.length ? `Since you last spoke (${ parts.join(', ') })` : 'Since you last spoke';
}

/**
 * When you last said anything on the pull request: a review, a comment, a reply. What "since
 * you last spoke" is measured from - later than your last review whenever you have answered
 * somebody since, which is exactly when "since your review" showed answers you had already read.
 */
function lastSpoke(d: Json, submittedAt: number): number {
  const viewer = d?.viewer || '';
  const mine = [
    ...(d?.reviewComments || []).filter((c: Json) => !c.pending && c.author === viewer).map((c: Json) => c.createdAt),
    ...(d?.discussion || []).filter((c: Json) => c.author === viewer).map((c: Json) => c.createdAt),
    ...(d?.reviews || []).filter((r: Json) => r.author === viewer).map((r: Json) => r.submittedAt),
  ];

  return Math.max(submittedAt, ...(viewer ? mine.map((at: string) => Date.parse(at || '') || 0) : [0]));
}

export function threads(d: Json, since = 0, kinds: Record<string, string> = {}, bots = false): Comment[] {
  const m = { ...(d.meta || {}), viewer: d.viewer || '' };
  const repo = String(m.repo || DEFAULT_REPO);
  const author = m.author || '';
  const files: Json[] = d.files || [];
  /*
   * Pending comments stay in.
   *
   * A pending comment is one of yours in a review you have not submitted, and GitHub shows them
   * to nobody but you - which is exactly why dev-api goes and fetches them separately and flags
   * them. Dropping them here meant a reply you had drafted was invisible on the one surface you
   * drafted it from: the thread showed the comment you were answering, an empty space where your
   * answer was, and a Reply button inviting you to write it again.
   *
   * They are kept apart rather than merged in: `pending` travels on the message, so the column
   * can say this one is not on GitHub yet, and the counts that mean "somebody is waiting on an
   * answer" do not treat an unsent draft as the answer.
   */
  // A bot's comments are left out of what waits on somebody; the pull request view, which is the pull
  // request as GitHub shows it, asks for them (`bots`).
  const review: Json[] = (d.reviewComments || []).filter((c: Json) => bots || !isBot(c.author));
  const byId = new Map(review.map((c) => [c.id, c]));
  const rootOf = (c: Json): Json => {
    let cur = c;

    for (let i = 0; i < 50 && cur.inReplyTo && byId.has(cur.inReplyTo); i++) {
      cur = byId.get(cur.inReplyTo);
    }

    return cur;
  };
  const roots = review.filter((c) => rootOf(c).id === c.id);
  const msg = (c: Json) => ({
    id: Number(c.id) || 0, who: c.author || '?', author: c.author === author, body: String(c.body || ''), html: renderBody(String(c.body || ''), kinds, undefined, repo), at: c.createdAt || '', isNew: since > 0 && (Date.parse(c.createdAt) || 0) > since, pending: !!c.pending,
  });
  const card = (root: Json, members: Json[], where: string, path: string, line: number, rows: CodeRow[], order: number, url: string): Comment => {
    const thread = members.sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)).map(msg);
    const last = thread[thread.length - 1];
    const viewer = m.viewer || '';
    const posted = thread.filter((t) => !t.pending);

    const ids = new Set(thread.map((t) => t.id));
    const drafts = (d.replyDrafts || [])
      .filter((r: Json) => ids.has(Number(r.in_reply_to)))
      .map((r: Json) => ({
        id: Number(r.id), inReplyTo: Number(r.in_reply_to), body: String(r.body || ''), html: renderBody(String(r.body || ''), kinds, undefined, repo), who: r.author || 'agent', at: r.created_at || '', status: r.status === 'approved' ? 'approved' as const : 'pending' as const,
      }));

    return {
      id: root.id, who: root.author || '?', where, path, line, body: String(root.body || '').slice(0, 400), at: last?.at || root.createdAt || '', answered: false, lastBy: last?.who || '', lastByAuthor: !!last?.author, thread,
      fresh: thread.some((t) => t.isNew && !t.pending && (!viewer || t.who !== viewer)),
      drafts,
      // An unsent draft is not a reply: `replied` is what says the author has spoken, and a
      // message GitHub has never seen has not been spoken to anyone.
      replied: thread.some((t) => t.author && !t.pending), mine: !!viewer && thread.some((t) => t.who === viewer), pending: thread.some((t) => t.pending), sent: !!viewer && posted[posted.length - 1]?.who === viewer, headSha: m.headSha || '', position: Number(root.position) || 0, context: '', rows, noPatch: false, url, order,
    };
  };
  const out = roots.map((root) => {
    const members = review.filter((c) => rootOf(c).id === root.id);
    const file = files.findIndex((f) => f.path === root.path);
    const line = Number(root.line) || Number(root.originalLine) || 0;
    const patch = files[file]?.patch || '';
    // The current diff when the line is still in it; else GitHub's own hunk for the comment,
    // whose last line is the commented one.
    let rows = root.outdated ? [] : hunkRows(root.path || '', patch, line, root.side);

    if (!rows.length && root.diffHunk) {
      rows = ownHunkRows(root.path || '', root.diffHunk);
    }
    const c = card(root, members, root.path ? `${ root.path }${ line ? `:${ line }` : '' }` : 'review', root.path || '', line, rows, file < 0 ? 9999 : file, m.url ? `${ m.url }#discussion_r${ root.id }` : '');

    c.noPatch = !!root.path && !rows.length && !patch && !root.diffHunk;

    return c;
  }).sort((a, b) => a.order - b.order || (a.position && b.position ? a.position - b.position : a.line - b.line) || (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));

  for (const c of ((d.discussion || []) as Json[]).filter((c) => bots || !isBot(c.author))) {
    out.push(card(c, [c], 'discussion', '', 0, [], 10000, m.url ? `${ m.url }#issuecomment-${ c.id }` : ''));
  }
  /*
   * A reply drafted to what is in no card - a review's own summary, which has no thread (2026-11-26).
   * It was in none, so every section dropped it and its counts and "Send the replies" left it out, while
   * the send waited on it being marked good. A card of its own per review it answers, holding only the
   * drafts: GitHub has no reply to a summary, so the send quotes it in the review's body instead. The
   * drafts are this person's own replies, so the card is theirs (`mine`) for a reviewer's sections too.
   */
  const held = new Set(out.flatMap((c) => (c.drafts || []).map((r) => r.id)));
  const loose = new Map<number, Json[]>();

  for (const r of (d.replyDrafts || []) as Json[]) {
    if (!held.has(Number(r.id))) {
      loose.set(Number(r.in_reply_to), [...(loose.get(Number(r.in_reply_to)) || []), r]);
    }
  }
  for (const [to, list] of loose) {
    const drafts = list.map((r: Json) => ({
      id: Number(r.id), inReplyTo: to, body: String(r.body || ''), html: renderBody(String(r.body || ''), kinds, undefined, repo), who: r.author || 'agent', at: r.created_at || '', status: r.status === 'approved' ? 'approved' as const : 'pending' as const,
    }));
    const at = drafts.map((r) => r.at).sort().pop() || '';

    out.push({
      id: `review-${ to }`, who: drafts[0].who, where: 'review', path: '', line: 0, body: '', at, answered: false, lastBy: drafts[0].who, lastByAuthor: false, thread: [],
      fresh: false, drafts, replied: false, mine: true, pending: false, sent: false, headSha: m.headSha || '', position: 0, context: '', rows: [], noPatch: false,
      url: m.url ? `${ m.url }#pullrequestreview-${ to }` : '', order: 10001, reviewReply: true, label: "Drafted in answer to a review's summary",
    } as Comment);
  }

  return out;
}

/**
 * The threads that wait on the viewer, after a moment: on a fix, someone other than the author
 * spoke last (the author is the viewer); on a review, the author spoke last (the viewer is the
 * reviewer). `since` keeps only threads with a word after it.
 */
function feedback(d: Json, since: number, viewerIsAuthor = true, kinds: Record<string, string> = {}): Comment[] {
  return threads(d, since, kinds)
    .filter((c) => (Date.parse(c.at) || 0) > since)
    .map((c) => ({ ...c, answered: viewerIsAuthor ? c.lastByAuthor : !c.lastByAuthor }));
}

const pushedAt = (d: Json) => Math.max(0, ...(d.commits || []).map((c: Json) => Date.parse(c.date || '') || 0));

/**
 * How long a branch read answers the next one to ask.
 *
 * A rail reads its evidence as it mounts and again once the first status lands, which is a second
 * or several behind depending on GitHub, and that was two execs for one answer. Well under the
 * minute the column re-reads on, so the beat always reads for real.
 */
const BRANCH_FRESH_MS = 10_000;

const readBranch: { (workspace: string): Promise<Branch | null>; forget(workspace: string): void } = sharedRead(readBranchNow, BRANCH_FRESH_MS);

/** The branch may have just moved: an agent working in it has stopped. */
export function forgetBranch(workspace: string): void {
  readBranch.forget(workspace);
}

/**
 * What there is to look at for one stage of a workspace's work - the current one, or one that
 * has passed. Everything is read fresh: the branch, the recordings, the PR, the agent's report.
 */
export async function gatherEvidence(workspace: string, status: WorkspaceStatus, stage: Stage, onUpdate?: (sections: EvidenceSection[], done: boolean) => void, out?: { failed: Failed }, issue = 0): Promise<EvidenceSection[]> {
  // Each source arrives when it does - the checkout in a second, GitHub in a few - and the
  // column is redrawn from whatever has arrived so far rather than waiting for the slowest.
  // `issue` is the one the workspace is for, as its labels say (step 17), from the page that has them.
  const have: Sources = {};
  const t0 = Date.now();
  const timed = <T>(name: string, p: Promise<T>) => p.then((v) => {
    console.debug(`[rail] ${ workspace } ${ stage }: ${ name } in ${ Date.now() - t0 } ms`); // eslint-disable-line no-console

    return v;
  });
  have.failed = {};
  // A read that threw is not a read that found nothing. Caught to null and handed to compose,
  // the two are indistinguishable, and every section helper below drops its section on falsy
  // data - so one slow minute from the in-cluster API deleted the report, the recordings and
  // the change out from under whoever was reading them. Each read now says which it was.
  const tried = async<T>(name: string, p: Promise<T>): Promise<{ ok: boolean; v: T | null }> => {
    try {
      return { ok: true, v: await timed(name, p) };
    } catch {
      return { ok: false, v: null };
    }
  };
  const reads: Promise<void>[] = [
    tried('report', latestAgentReport(workspace)).then((r) => {
      have.report = r.v;
      have.failed = { ...have.failed, report: !r.ok };
    }),
    tried('branch', readBranch(workspace)).then((r) => {
      have.branch = r.v;
      have.failed = { ...have.failed, branch: !r.ok };
      // Whether the branch has commits (assess vs code) is dev-api's status's to say too: it reads the
      // checkout itself (branch-state.mjs), and since step 9 the page works no stage out to need it.
    }),
    tried('artifacts', readArtifacts(workspace)).then((r) => {
      have.artifacts = r.v;
      have.failed = { ...have.failed, media: !r.ok };
    }),
    tried('pr', status.pr ? prDetail(status.pr, repoOf(workspace)) : Promise.resolve(null)).then((r) => {
      have.d = r.v;
      have.failed = { ...have.failed, pr: !!status.pr && !r.v };
    }),
    tried('issue', issue && status.kind === 'fix' ? issueBody(repoOf(workspace), issue) : Promise.resolve(null)).then((r) => { have.issue = r.v; }),
    /*
     * The ticket, and whatever a triage step concluded about it.
     *
     * Two reads rather than one because they answer different questions and one of them can fail
     * on its own: `detail` is the report as the customer wrote it, and `recommendation` is what
     * is waiting on a person - a bug nobody has run a step on has the first and not the second.
     */
    tried('bug', status.bug ? jiraDetail(status.bug) : Promise.resolve(null)).then((r) => {
      have.bug = r.v;
      have.failed = { ...have.failed, bug: !r.ok };
    }),
    tried('proposal', status.bug ? jiraProposal(status.bug).catch(() => null) : Promise.resolve(null)).then((r) => { have.proposal = r.v; }),
  ];
  let pending = reads.length;
  const emit = (done: boolean) => {
    if (out) {
      out.failed = have.failed || {};
    }
    onUpdate?.(compose(status, stage, have), done);
  };

  // What the comments' attachments are, once the PR is here: asked in parallel, kept, and
  // drawn as images or players when the column is composed again.
  // What the comments' attachments are, once the PR is here. Awaited with the rest: the
  // bodies are composed with these, and a compose without them turns a recording back into a
  // link - which is what happened when this chain was left to land on its own.
  const kindsRead = reads[3].then(async() => {
    const d = have.d;

    if (!d) {
      return;
    }
    // The description as well as the comments. It was only the comments, so a recording in the
    // pull request's own body - which is where the demo of the change usually is - stayed a bare
    // link while the same recording in a comment under it played.
    const urls = bodyAssetUrls(d).slice(0, 40);

    if (!urls.length) {
      return;
    }
    const kinds = await Promise.all(urls.map((u) => ghAssetKind(u)));

    have.kinds = Object.fromEntries(urls.map((u, i) => [u, kinds[i]]));
    emit(pending === 0);
  }).catch(() => { /* an attachment whose type is unknown stays a link */ });

  for (const read of reads) {
    read.then(() => {
      pending--;
      emit(pending === 0);
    });
  }
  await Promise.all([...reads, kindsRead]);
  // Which CI jobs fail, once the PR says some do: one more read, worth it only then.
  if (have.d?.meta?.ci?.failing && status.pr) {
    have.ci = await ciFailures(status.pr, repoOf(workspace)).catch(() => null);
  }
  // The reviews by id, once a drafted reply answers no thread: one more read, worth it only then, since only they
  // tell a reply to a review's summary from one whose comment is gone (prToGo).
  if (have.d && status.pr && looseDrafts(have.d).length) {
    have.reviews = await reviewsFor(have.d, status.pr, repoOf(workspace));
  }

  if (out) {
    out.failed = have.failed || {};
  }
  lastSources.set(workspace, { stage, have });

  return compose(status, stage, have);
}

/** What each workspace's column was last read from, by stage: what a pushed pull request is composed with. */
const lastSources = new Map<string, { stage: Stage; have: Sources }>();

/**
 * The column again with a pushed pull request in place of the one the last read had (step 14): the
 * item or the review document moved, and nothing else did, so nothing else is read - not the pull
 * request, the branch, the report or the recordings. What attachments are is asked only for a link not
 * seen before (ghAssetKind keeps its answers), and the failing checks only when the head or the
 * failing count moved. Null when there is no read of this stage to compose with: read it instead.
 */
export async function recomposeEvidence(workspace: string, status: WorkspaceStatus | null, stage: Stage, d: Json): Promise<EvidenceSection[] | null> {
  const held = lastSources.get(workspace);

  if (!status || !d || !held || held.stage !== stage) {
    return null;
  }
  const before = held.have.d;
  const have: Sources = { ...held.have, d, failed: { ...held.have.failed, pr: false } };
  const urls = bodyAssetUrls(d).slice(0, 40).filter((u) => !(u in (have.kinds || {})));

  if (urls.length) {
    const kinds = await Promise.all(urls.map((u) => ghAssetKind(u)));

    have.kinds = { ...(have.kinds || {}), ...Object.fromEntries(urls.map((u, i) => [u, kinds[i]])) };
  }
  const failing = Number(d.meta?.ci?.failing) || 0;

  if (!failing) {
    have.ci = null;
  } else if (status.pr && (failing !== (Number(before?.meta?.ci?.failing) || 0) || d.meta?.headSha !== before?.meta?.headSha || !have.ci)) {
    have.ci = await ciFailures(status.pr, repoOf(workspace)).catch(() => have.ci || null);
  }
  // Read again only when a review was submitted since they were, and only while a draft needs them.
  if (status.pr && looseDrafts(d).length && have.reviews?.key !== reviewsKey(d)) {
    have.reviews = await reviewsFor(d, status.pr, repoOf(workspace));
  }
  held.have = have;

  return compose(status, stage, have);
}

/** Which of the reads behind a column threw, as opposed to finding nothing. */
export interface Failed {
  pr?: boolean;
  report?: boolean;
  branch?: boolean;
  media?: boolean;
  bug?: boolean;
}

interface Sources {
  report?: Awaited<ReturnType<typeof latestAgentReport>>;
  branch?: Branch | null;
  artifacts?: Awaited<ReturnType<typeof readArtifacts>> | null;
  d?: Json;
  issue?: { title: string; body: string; url: string } | null;
  /** The Jira ticket and the proposal waiting on somebody, for a bug's workspace. */
  bug?: JiraDetail | null;
  proposal?: JiraProposal | null;
  ci?: Json;
  /** Which reads failed, so the column says so rather than quietly leaving a section out. */
  failed?: Failed;
  /** Attachment URL -> content type, for the bodies. */
  kinds?: Record<string, string>;
  /** GitHub's reviews with their ids, read only while a drafted reply answers no thread (reviewsFor). */
  reviews?: { key: string; list: Json[] | null } | null;
}

/**
 * Who has been asked to look at it, who already has, and who to ask next.
 *
 * The state a pull request of yours gets stuck in most quietly is open, green, and nobody
 * asked - and the column showed none of it: the facts strip said "draft", and finding a
 * reviewer meant opening GitHub and picking from a list that does not know who has touched
 * these files. The candidates are whoever has commented on the diff, then on the pull request,
 * then reviewed it before - in that order, because that is how well each of them knows the change.
 *
 * Anyone already asked or already approving is left out of the suggestions rather than listed
 * twice, and the asking is a press on the row.
 */
export function reviewersItem(d: Json): EvidenceItem {
  const asked: string[] = (d.meta?.reviewers || []).map(String);
  const approved: string[] = (d.meta?.approvedBy || []).map(String);
  // The author rather than the viewer: GitHub refuses a review request to the author, and on
  // these pull requests the author is usually the person reading this anyway.
  const author = String(d.meta?.author || '');
  const seen = new Set([...asked, ...approved, author].filter(Boolean));
  const named = (rows: Json[], why: string) => (rows || [])
    .map((row: Json) => ({ who: String(row?.author || ''), why }));

  const suggested = [
    ...named(d.reviewComments, 'already commented on the diff'),
    ...named(d.discussion, 'already commented on it'),
    ...named(d.reviews, 'has reviewed it before'),
  ]
    .filter((row) => row.who && !seen.has(row.who) && !isBot(row.who))
    // First reason wins: the sources are in order of how well each knows the change, and one
    // person appearing twice would read as two candidates.
    .filter((row, n, all) => all.findIndex((other) => other.who === row.who) === n)
    .slice(0, 5);

  return {
    kind:  'reviewers',
    asked,
    approved,
    suggested,
    // The picker leaves the author out of its list rather than offering a name GitHub refuses.
    author,
    draft: !!d.meta?.draft,
    pr:    Number(d.meta?.number) || 0,
    repo:  String(d.meta?.repo || DEFAULT_REPO),
  };
}

/**
 * Who to suggest in the reviewers picker, as `{ who, why }`, most likely first: whoever commented on the
 * diff, then on the pull request, then reviewed it before, then whoever is asked on the other open pull
 * requests of the same repository (`peers`), the most asked first.
 *
 * It was the rail's own, for its Add reviewers dialog; the pull request view's picker takes it now, so
 * the picker suggests the same people from any host. `peers` is the other pull requests' details (or
 * their `meta`), such as the GitHub store's: this one is left out of them, and so are closed ones and
 * another repository's. The author and bots are never suggested: GitHub refuses a request to the author,
 * and a bot's review is not a person's word.
 */
export function reviewerSuggestions(detail: Json, peers: Json[] = []): { who: string; why: string }[] {
  // Until the pull request is read, which one it is and who wrote it are unknown, and the peers alone would
  // suggest its own author.
  if (!detail?.meta) {
    return [];
  }
  const m = detail.meta;
  const author = String(m.author || '');
  const number = Number(m.number) || 0;
  const repo = String(m.repo || DEFAULT_REPO);
  const named = (rows: Json[], why: string) => (rows || []).map((r: Json) => ({ who: String(r?.author || ''), why }));
  const peerCounts = new Map<string, number>();
  const peerPr = new Map<string, number>();

  for (const peer of (Array.isArray(peers) ? peers : [])) {
    const pm = peer?.meta || peer;

    if (!pm || pm.state !== 'OPEN' || Number(pm.number) === number || (pm.repo && pm.repo !== repo)) {
      continue;
    }
    for (const r of (pm.reviewers || [])) {
      const who = String(r || '');

      if (!who || who === author || isBot(who)) {
        continue;
      }
      peerCounts.set(who, (peerCounts.get(who) || 0) + 1);
      if (!peerPr.has(who)) {
        peerPr.set(who, pm.number);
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
    ...named(detail?.reviewComments, 'already commented on the diff'),
    ...named(detail?.discussion, 'already commented on it'),
    ...named(detail?.reviews, 'has reviewed it before'),
    ...fromOtherPrs,
  ]
    .filter((row) => row.who && row.who !== author && !isBot(row.who))
    // First reason wins: the sources are in order of how well each knows the change.
    .filter((row, n, all) => all.findIndex((other) => other.who === row.who) === n)
    .slice(0, 6);
}

/**
 * The review's unsent findings as one paged comments item: every local comment of the pull request's
 * detail `d` that is not submitted yet, in file order and then by line, each drawn with its hunk.
 *
 * The rail's Findings sheet and the pull request view's tracker both draw these, so they are built in
 * one place. The findings skipped by "Ship it without comments" are `skipped`, apart from the ones paged through,
 * so every page number, marker and "to go" counts only the findings still in play. `pr` is the number the attachments are placed by, `repo` renders the references, and
 * `kinds` is attachment URL to content type.
 */
export function findingsItem(d: Json, { pr, repo = DEFAULT_REPO, kinds = {} }: { pr: number; repo?: string; kinds?: Record<string, string> }): Extract<EvidenceItem, { kind: 'comments' }> {
  const files: Json[] = d?.files || [];
  const pending: Json[] = (d?.localComments || []).filter((c: Json) => !c.submitted_at);
  const card = (c: Json): Comment => {
      const file = files.findIndex((f) => f.path === c.path);
      const body = String(c.body || '');
      // Placed inline by the body, so the list underneath is what is left over rather than the
      // same picture a second time.
      const placed = new Set(attachedNames(body));
      const attachments: LocalAttachment[] = c.attachments || [];
      const evidence = { pr, attachments };

      return {
        local: !c.submitted_at, status: c.status || 'pending', attachments: attachments.filter((a) => !(placed.has(a.name) || placed.has(a.path)) || !a.found), id: c.id, who: c.author || 'agent', where: c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : 'PR', path: c.path || '', line: Number(c.line) || 0, body: body.slice(0, 400), at: c.created_at || '', answered: !!c.submitted_at, lastBy: c.author || 'agent', lastByAuthor: false, thread: [{ id: c.id, who: c.author || 'agent', author: false, body, html: renderBody(body, kinds, evidence, repo), at: c.created_at || '', isNew: false, pending: false }], replied: false, mine: true,
        // `pending` is for a GitHub draft of yours inside somebody else's thread. A local
        // finding is also unsent, but it is marked as one already - `local` and `status` draw
        // its edge - and two markers arguing about one comment is how neither gets read.
        pending: false, headSha: d?.meta?.headSha || '', position: 0, context: '', rows: hunkRows(c.path || '', files[file]?.patch || '', Number(c.line) || 0, c.side), noPatch: !!c.path && file >= 0 && !files[file]?.patch, url: '', order: file < 0 ? 9999 : file,
      };
  };
  const cards = pending.map(card).sort((a, b) => a.order - b.order || a.line - b.line);

  return {
    kind:    'comments',
    paged:   true,
    items:   cards.filter((c) => c.status !== 'skipped'),
    skipped: cards.filter((c) => c.status === 'skipped'),
  };
}

/**
 * The threads the person is in on the pull request `d`, as the Your threads section draws them: each with its
 * messages after `submittedAt` (their last review) marked new. Without a viewer (no token, an older API) it falls
 * back to every thread somebody other than the author opened.
 */
export function yourThreads(d: Json, submittedAt = 0, kinds: Record<string, string> = {}): Comment[] {
  if (!d) {
    return [];
  }
  const all = threads(d, submittedAt, kinds);
  const ours = all.filter((c) => c.mine);

  return ours.length || d.viewer ? ours : all.filter((c) => c.thread.some((t) => !t.author));
}

/**
 * The moment of the person's last review: their last submission here, or on GitHub itself (only theirs; without a
 * viewer, anyone's but the author's and bots'), the same rule the column and the stage use.
 */
export function reviewMoment(d: Json): number {
  const viewer = d?.viewer || '';
  const submitted = (d?.localComments || []).filter((c: Json) => c.submitted_at);
  const ghReviews: Json[] = (d?.reviews || []).filter((r: Json) => r.submittedAt && (viewer ? r.author === viewer : r.author && r.author !== d?.meta?.author && !isBot(r.author)));

  return Math.max(0, ...submitted.map((c: Json) => Date.parse(c.submitted_at) || 0), ...ghReviews.map((r: Json) => Date.parse(r.submittedAt) || 0));
}

/**
 * The Your threads section's counts (rail-titles.mjs threadsTitle), from its threads: `fresh` replied since the
 * review, `answered` earlier by the author, `waiting` on the author; the three add up to `all`.
 */
export function yourThreadsCounts(mine: Comment[]): { all: number; fresh: number; answered: number; waiting: number } {
  const marked = mine.map((c) => ({ fresh: !!c.fresh, answered: !!c.lastByAuthor }));

  return {
    all:      marked.length,
    fresh:    marked.filter((c) => c.fresh).length,
    answered: marked.filter((c) => c.answered && !c.fresh).length,
    waiting:  marked.filter((c) => !c.answered && !c.fresh).length,
  };
}

/** A findings section's two links: Your threads (null with none) and comments outside them (null before a review). */
export interface FindingsLinks {
  threads: { all: number; fresh: number; answered: number; waiting: number } | null;
  outside: number | null;
}

/**
 * What a findings section links to beside the findings (the person, 2026-11-28): the threads they are in, with what
 * came back in them, and whether anyone said anything since their review outside those threads. The outside count is
 * the pull request view's own (pr-view.mjs `isOutside` over its feed's entries), so the link and the filter agree.
 */
export function findingsLinks(d: Json, kinds: Record<string, string> = {}): FindingsLinks {
  if (!d) {
    return { threads: null, outside: null };
  }
  const mine = yourThreads(d, reviewMoment(d), kinds);
  const viewer = String(d.viewer || '');
  const own = !!viewer && String(d.meta?.author || '').toLowerCase() === viewer.toLowerCase();
  const since = own ? null : sinceReviewOf({ reviews: d.reviews || [], commits: d.commits || [], viewer });
  const cards = threads(d, 0, kinds, true).filter((c) => !c.reviewReply);
  // pr-view.mjs is plain JavaScript, whose defaults (`items = []`, `since = null`) are all TypeScript reads of its types.
  const entries: Json[] = since && viewer ? feedEntries({
    items: cards.map((thread) => ({ kind: 'thread', thread })), viewer, own, since,
  } as Json) : [];

  return {
    threads: mine.length ? yourThreadsCounts(mine) : null,
    outside: since && viewer ? entries.filter(isOutside).length : null,
  };
}

/**
 * A findings section's title, counted the way its sheet's count line counts (review-findings.ts `findingsTally`,
 * over the items FindingsSection draws): `Findings (8 to go through)`, "to go" being the findings not marked good,
 * or `Findings (all 9 marked good)` once none is; `Findings so far (9)` while the agent is still filing them. It
 * counted every unsent finding, so one review's title, count line and link said 9, 8 and 9.
 */
export function findingsTitle(id: string, tally: { all: number; good: number; skipped?: number } | null): string {
  if (id === 'findings-so-far') {
    return `Findings so far (${ tally?.all || 0 })`;
  }
  if (tally && !tally.all && tally.skipped) {
    return `Findings (${ tally.skipped } skipped)`;
  }
  if (tally && tally.good === tally.all) {
    return `Findings (all ${ tally.all } marked good)`;
  }

  return `Findings (${ tally ? tally.all - tally.good : 0 } to go through)`;
}

/**
 * A section's title as it reads now. FindingsSection marks a finding good in place, a moment before the pushed
 * pull request composes the column again, so a findings section's title is counted again from its items here
 * and its header and link never trail its count line. Every other section keeps the title it was composed with.
 */
export function sectionTitle(section: EvidenceSection | null): string {
  if (!section) {
    return '';
  }
  const item = FINDINGS_SECTIONS.includes(section.id) ? section.items.find((i) => i.kind === 'comments') : null;

  return item?.kind === 'comments' ? findingsTitle(section.id, itemTally(item)) : section.title;
}

/**
 * The drafted replies that answer no thread: neither a comment on the diff nor one under the pull request, bots'
 * included. Those are exactly the drafts the pull request view's thread cards do not hold (`threads(d, 0, kinds,
 * true)` puts every such comment in a card), found without rendering every comment on the pull request. Each
 * answers a review's own summary or something no longer there, and only the reviews' ids tell which.
 */
function looseDrafts(d: Json): Json[] {
  const said = new Set([...(d?.reviewComments || []), ...(d?.discussion || [])].map((c: Json) => Number(c.id)));

  return (d?.replyDrafts || []).filter((r: Json) => !said.has(Number(r.in_reply_to)));
}

/**
 * What on a pull request is still the person's to go through, as the pull request view's tracker counts it
 * (review-findings.ts): the drafted replies not marked good, and the unsent findings not marked good.
 *
 * A draft whose comment is gone (pr-view.mjs `draftsBeyondThreads`, `unplaced`) can only be discarded, so it is
 * to go whatever its mark. Telling it from a reply to a review's summary takes GitHub's reviews with their ids
 * (`reviews`, prReviews); until they are read (null) a draft is counted by its mark, as the view counts it before
 * its own read. `findings: false` leaves the findings out, for a stage whose Findings link already counts them.
 * `said` is what the count is, for a link's accessible name: "3 drafted replies and 1 finding to go".
 */
export function prToGo(d: Json, { reviews = null, findings = true, comments = 0 }: { reviews?: Json[] | null; findings?: boolean; comments?: number } = {}): { replies: number; findings: number; comments: number; count: number; said: string } {
  const gone = new Set(reviews ? draftsBeyondThreads(looseDrafts(d), [], reviews).unplaced.map((r: Json) => Number(r.id)) : []);
  const replies = repliesTally((d?.replyDrafts || []).map((r: Json) => ({ drafts: [{ status: gone.has(Number(r.id)) ? 'pending' : r.status }] })));
  const unsent = findings ? itemTally(findingsItem(d, { pr: Number(d?.meta?.number) || 0, repo: String(d?.meta?.repo || DEFAULT_REPO) })) : null;
  const r = replies ? replies.all - replies.good : 0;
  const f = unsent ? unsent.all - unsent.good : 0;
  const c = Math.max(0, Number(comments) || 0);
  const parts = [r ? `${ r } drafted repl${ r === 1 ? 'y' : 'ies' }` : '', f ? `${ f } finding${ f === 1 ? '' : 's' }` : ''].filter(Boolean);
  const toGo = parts.length ? `${ parts.join(' and ') } to go` : '';
  const fresh = c ? `${ c } new comment${ c === 1 ? '' : 's' }` : '';

  return {
    replies: r, findings: f, comments: c, count: r + f + c, said: [toGo, fresh].filter(Boolean).join(', '),
  };
}

/**
 * The sections the pull request view shows itself - its Conversation, Commits and Findings tabs - which the
 * workspace's links leave out once there is a pull request to open (the person, 2026-12-01: "All the ones that
 * are covered in the pr can be removed from the workspace"). They stay in the evidence, for a link into one.
 */
export const PR_VIEW_SECTIONS = ['your-threads', 'since-push', 'round-commits', 'earlier-rounds', 'since-review', ...FINDINGS_SECTIONS];

/** The comments new to the person in those sections: the ones since their last push, and new replies in their threads. */
export function newComments(sections: EvidenceSection[]): number {
  const comments = (id: string) => (sections.find((s) => s.id === id)?.items || []).filter((i: Json) => i.kind === 'comments').flatMap((i: Json) => i.items || []);

  return comments('since-push').length + comments('your-threads').filter((c: Json) => c.fresh).length;
}

/** What the reviews were read at: their submissions, so a review submitted since is a reason to read them again. */
const reviewsKey = (d: Json) => JSON.stringify((d?.reviews || []).map((r: Json) => r.submittedAt));

/** GitHub's reviews of `d` with their ids (prToGo), and what they were read at; a failed read is null, counted as unread. */
async function reviewsFor(d: Json, pr: number, repo: string): Promise<{ key: string; list: Json[] | null }> {
  return { key: reviewsKey(d), list: await prReviews(pr, repo).catch(() => null) };
}

function compose(status: WorkspaceStatus, stage: Stage, have: Sources): EvidenceSection[] {
  const report = have.report || null;
  const branch = have.branch || null;
  const artifacts = have.artifacts || null;
  const d = have.d || null;
  const kinds = have.kinds || {};
  const repo = String(d?.meta?.repo || DEFAULT_REPO);
  const sections: EvidenceSection[] = [];

  // A read that failed - the in-cluster API restarting, GitHub rate-limiting - is said here.
  // Leaving the PR's sections out silently read as "there is nothing", which is a lie about
  // fifteen comment threads.
  if (have.failed?.pr) {
    sections.push({ id: 'pr-unread', title: 'The pull request could not be read', items: [{ kind: 'empty', text: 'GitHub or the in-cluster API did not answer. Trying again in a moment.' }] });
  }
  // The same for a bug, and more often: a missing JIRA_TOKEN reads exactly like a ticket with
  // nothing on it, and those are opposite things.
  if (have.failed?.bug) {
    sections.push({ id: 'bug-unread', title: 'The ticket could not be read', items: [{ kind: 'empty', text: 'Jira did not answer, or Jira is not connected yet. Trying again in a moment.' }] });
  }
  /*
   * The agent's report is not drawn, at any stage.
   *
   * It was the agent's prose summary of what it had just done, at the top of the column - and
   * what it summarised is on the same page in a form you can act on: the findings are cards,
   * the commits are a list, the recordings are playable, the pull request is below it. The
   * report restated them at length, so the first screenful of every stage was the part with
   * nothing to click.
   *
   * The report itself is still written and still kept with the conversation; this only stops
   * the column opening with it.
   */
  const reportSection = (_title = '') => undefined;
  /*
   * Everything in the workspace's artifacts directory, as the directory it is. The directories
   * this stage's own work writes into come first; then the loose files; then the rest, the most
   * recently written first.
   *
   * Called from every stage, which it was not: only a fix's first three stages asked for it, so
   * a review workspace - where the screenshots, the recordings and the share's evidence are
   * written - had no way to any of them, and an approved one offered a single row reading "Pull
   * request". Artifacts are not a stage's output, they are the workspace's, and the section
   * opens over the page like every other one, so there is no cost to it being there.
   */
  const artifactsSection = (...first: string[]) => {
    if (!artifacts?.groups.length) {
      return;
    }
    const rank = (g: ArtifactGroup) => (first.includes(g.dir) ? first.indexOf(g.dir) : g.dir ? first.length + 1 : first.length);
    const groups = [...artifacts.groups].sort((a, b) => rank(a) - rank(b) || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));

    sections.push({ id: 'artifacts', title: `Artifacts (${ artifacts.truncated ? `${ artifacts.total }+` : artifacts.total })`, items: [{
        kind: 'artifacts', groups, total: artifacts.total, truncated: artifacts.truncated, lead: first,
      }] });
  };
  /**
   * The way into the change, and nothing else.
   *
   * This used to list the commits, then the branch name, the diff stat and every test file
   * touched - four facts above one button. None of them is what somebody opening "The change"
   * came for: the branch name is in the header, the stat is in the card's own lede, and a list
   * of test paths is the longest line on the page and the least use. The button is the section.
   *
   * Nothing is lost that is not somewhere else: the review tool it opens shows the file tree,
   * the whole-file context and the diff options, which is where all of this reads properly.
   */
  const branchSection = () => {
    const count = branch?.files.length || d?.files?.length || 0;

    if (!count) {
      return;
    }
    sections.push({
      id:    'the-change',
      title: 'The change',
      items: [{ kind: 'review', label: `Review the change: ${ count } file${ count === 1 ? '' : 's' }` }],
    });
  };
  /*
   * The pull request, as the way into its own view (WorkspacePr, opened by this section's button):
   * the description, the reviewers, the whole conversation, the commits, the checks and the diff are
   * all drawn there, so the section holds only the facts strip it opens with.
   */
  const prSection = () => {
    if (!d) {
      return;
    }
    // First, and shut: what the PR is, the frame everything else in the column is read inside.
    sections.unshift({
      id: 'pull-request', title: 'Pull request', items: [{ kind: 'kv', rows: prRows(d) }], collapsed: true,
    });
  };
  /*
   * The bug, as the customer wrote it, and what the process says is still missing from it.
   *
   * Two sections and not one. The report is reference - it is read once and then referred back
   * to - and the gaps are a list of things to do, each of them a line of the triage document that
   * this ticket's own fields say has not been done. A gaps list buried under a wall of
   * description is a gaps list nobody reads.
   */
  const bugSections = () => {
    const bug = have.bug;

    if (!bug) {
      return;
    }
    const checks = bug.checks || [];

    if (checks.length) {
      sections.push({
        id:    'bug-checks',
        title: `The ticket's own fields (${ checks.length } to put right)`,
        items: [{
          kind: 'text',
          text: checks.map((c) => `${ c.field }: ${ c.problem }`).join('\n'),
          html: renderMd(checks.map((c) => `- **${ c.field }** - ${ c.problem }`).join('\n')),
        }],
      });
    }

    // `tone` marks the fields the process says should be set and are not, so the strip itself
    // says what the gaps section spells out.
    const rows: { k: string; v: string; tone?: string }[] = [
      { k: 'Status', v: bug.status },
      { k: 'Priority', v: bug.priority || 'none' },
      { k: 'Assignee', v: bug.assignee || 'nobody', ...(bug.assignee ? {} : { tone: 'warn' }) },
      { k: 'Reporter', v: bug.reporter || 'unknown' },
      { k: 'Rancher Team', v: bug.team || 'unset', ...(bug.team ? {} : { tone: 'warn' }) },
      { k: 'Affects', v: bug.affectsVersions.join(', ') || 'unset', ...(bug.affectsVersions.length ? {} : { tone: 'warn' }) },
      { k: 'Fix version', v: bug.fixVersions.join(', ') || 'none' },
      { k: 'Raised', v: `${ bug.ageDays } business day${ bug.ageDays === 1 ? '' : 's' } ago` },
    ];
    const items: EvidenceItem[] = [
      { kind: 'kv', rows },
      {
        kind: 'text', text: bug.description, html: renderMd(bug.description || '_(no description)_'),
      },
    ];

    // Where the HAR files and the screenshots that decide a reproduction are. Through dev-api,
    // because Jira wants a bearer token and a browser cannot attach one.
    if (bug.attachments.length) {
      items.push({
        kind:  'links',
        items: bug.attachments.map((a) => ({ label: `${ a.filename } (${ a.author || 'unknown' })`, url: `${ devApiUrl(a.url) }` })),
      });
    }
    if (bug.links.length) {
      items.push({
        kind:  'links',
        items: bug.links.map((l) => ({ label: `${ l.type } ${ l.key }: ${ l.summary }`, url: `${ jiraBase() }/browse/${ l.key }` })),
      });
    }
    sections.push({
      id: 'bug-report', title: `The bug: ${ bug.summary }`, items, collapsed: true,
    });

    // Everything said on the ticket, oldest first, which is how a conversation with a customer
    // reads. Not as comment threads - a Jira comment has no thread and no line, and borrowing
    // the pull request's shape for it would promise a reply box that is not here.
    if (bug.comments.length) {
      sections.push({
        id:    'bug-comments',
        title: `On the ticket (${ bug.comments.length })`,
        items: [{
          kind: 'text',
          text: bug.comments.map((c) => `${ c.author }: ${ c.body }`).join('\n\n'),
          html: renderMd(bug.comments.map((c) => `**${ c.author }** &middot; ${ agoOf(c.created) }\n\n${ c.body }`).join('\n\n---\n\n')),
        }],
      });
    }
  };

  /** What a triage step concluded, where it is still waiting on somebody to say yes. */
  const proposalSection = () => {
    const rec = have.proposal?.recommendation;

    if (!rec) {
      return;
    }
    const lines = [
      rec.toStatus ? `- Move to **${ rec.toStatus }**` : '',
      rec.assignee ? `- Assign to **${ rec.assigneeLabel || rec.assignee }**` : '',
      rec.fields?.team ? `- Rancher Team = **${ rec.fields.team }**` : '',
      rec.fields?.fixVersions?.length ? `- Fix version = **${ rec.fields.fixVersions.join(', ') }**` : '',
      rec.fields?.affectsVersions?.length ? `- Affects version = **${ rec.fields.affectsVersions.join(', ') }**` : '',
      rec.fields?.resolution ? `- Resolution = **${ rec.fields.resolution }**` : '',
      ...(rec.fields?.links || []).map((l) => `- Link ${ l.type } to **${ l.key }**`),
      // Only where there is no reason: with one, the reason IS the comment (JiraTriage's `conclusion`).
      !rec.reason && rec.comment ? `\n**The comment it would leave**\n\n> ${ rec.comment.split('\n').join('\n> ') }` : '',
    ].filter(Boolean);
    const items: EvidenceItem[] = [{
      kind: 'text',
      text: rec.reason || '',
      html: renderMd([rec.reason || '', '', ...lines].join('\n')),
    }];

    // The evidence it produced, which is the half of a reproduction that is worth reading.
    if (rec.attachments.length) {
      items.push({
        kind:  'links',
        items: rec.attachments.filter((a) => a.url).map((a) => ({ label: a.caption || a.name, url: devApiUrl(a.url as string) })),
      });
    }
    if (rec.github?.url || rec.github?.existingUrl) {
      items.push({
        kind:  'links',
        items: [rec.github.url
          ? { label: 'File the GitHub issue it drafted', url: rec.github.url }
          : { label: 'The issue that already covers it', url: rec.github.existingUrl as string }],
      });
    }
    sections.push({
      id: 'bug-proposal', title: `What the ${ rec.action } step concluded`, items, conclusion: conclusionOf(rec),
    });
  };

  const issueSection = () => have.issue && sections.push({ id: 'issue-body', title: `The issue: ${ have.issue.title }`, items: [{ kind: 'text', text: have.issue.body, html: renderMd(have.issue.body || '_(no description)_') }, { kind: 'links', items: [{ label: 'On GitHub', url: have.issue.url }] }] });

  if (status.kind === 'fix') {
    switch (stage) {
    case 'assess':
      reportSection(report && branch?.commits.length ? 'Agent\'s latest report' : 'Agent\'s assessment');
      branchSection();
      artifactsSection('reproduce');
      if (have.issue) {
        issueSection();
      } else {
        sections.push({ id: 'issue-links', title: 'The issue', items: [{ kind: 'links', items: status.links.filter((l) => l.label.startsWith('Issue')) }] });
      }
      break;
    case 'code':
      branchSection();
      artifactsSection('verify', 'reproduce');
      reportSection();
      break;
    case 'draft':
      prSection();
      branchSection();
      artifactsSection('verify', 'reproduce');
      reportSection();
      break;
    case 'review':
      // The agent's report and the change come first: after feedback, this is what it pushed.
      // No "Reviewers" section: its threads and drafts are the pull request view's feed and
      // tracker, and its people are that view's reviewers strip.
      reportSection();
      prSection();
      branchSection();
      artifactsSection('verify', 'reproduce');
      break;
    case 'feedback':
      if (d) {
        // New since the last push: the messages after it are marked as such.
        const all = feedback(d, 0, true, kinds).map((c) => ({ ...c, thread: c.thread.map((t) => ({ ...t, isNew: (Date.parse(t.at) || 0) > pushedAt(d) })) }));
        const fresh = all.filter((c) => (Date.parse(c.at) || 0) > pushedAt(d));
        const older = all.filter((c) => !fresh.includes(c));

        sections.push({ id: 'since-push', title: 'Since your last push', items: fresh.length ? [{ kind: 'comments', items: fresh, paged: true }] : [{ kind: 'empty', text: 'Nothing new since the last push.' }] });
        // And the commits of this round, so the change the feedback is about can be read as one.
        const roundCommits = (d.commits || []).filter((c: Json) => (Date.parse(c.date || '') || 0) > Math.min(...all.map((x) => Date.parse(x.thread[0]?.at || '') || Date.now()))).map((c: Json) => ({
          sha: String(c.sha || ''), message: c.message, who: c.author, at: c.date,
        }));

        if (roundCommits.length) {
          sections.push({ id: 'round-commits', title: 'Your commits this round', items: [{ kind: 'commits', pr: status.pr, items: roundCommits, since: 'the first comment of this round' }] });
        }
        if (older.length) {
          sections.push({ id: 'earlier-rounds', title: 'Earlier rounds', items: [{ kind: 'comments', items: older, paged: true }] });
        }
      }
      prSection();
      branchSection();
      reportSection();
      artifactsSection('verify', 'reproduce');
      break;
    case 'approved':
    case 'merged':
      prSection();
      branchSection();
      artifactsSection('verify', 'reproduce');
      break;
    }
  } else if (status.kind === 'jira') {
    /*
     * One column whatever the stage, because a bug's "stage" is not a stage of work here - it is
     * where Jira says the ticket is, and the same three things are what a person reads at every
     * one of them: what is waiting on them (the proposal), what the ticket's own fields still
     * need, and the report itself.
     *
     * The order is the order they are acted on. A fix's column leads with the change and a
     * review's with the findings; this one leads with whatever somebody has to say yes or no to.
     */
    proposalSection();
    bugSections();
    artifactsSection('jira', 'reproduce');
  } else if (status.kind === 'review') {
    const local: Json[] = d?.localComments || [];
    const pending = local.filter((c) => !c.submitted_at);
    const submitted = local.filter((c) => c.submitted_at);
    // The review's moment: the last submission here, or on GitHub itself - the same rule the
    // status uses, so the column and the stage agree.
    const viewer = d?.viewer || '';
    const ghReviews: Json[] = (d?.reviews || []).filter((r: Json) => r.submittedAt && (viewer ? r.author === viewer : r.author && r.author !== d?.meta?.author && !isBot(r.author)));
    const submittedAt = Math.max(0, ...submitted.map((c) => Date.parse(c.submitted_at) || 0), ...ghReviews.map((r) => Date.parse(r.submittedAt) || 0));
    // What was submitted, as threads: the review's own comments here, else the PR's threads a
    // reviewer opened (a review left on GitHub directly).
    // The threads this person is in - not every thread on the PR. Without a viewer (no token,
    // an older API) it falls back to every thread somebody other than the author opened.
    const reviewThreads = () => yourThreads(d, submittedAt, kinds);
    // The unsent findings, which are `pending` above: findingsItem filters the detail the same way.
    const findings = () => findingsItem(d, { pr: status.pr, repo, kinds });

    switch (stage) {
    case 'agent':
      if (pending.length) {
        const item = findings();

        sections.push({ id: 'findings-so-far', title: findingsTitle('findings-so-far', itemTally(item)), items: [{ ...item, links: findingsLinks(d, kinds) }] });
      }
      reportSection(status.agent === 'working' ? 'Where the agent is' : 'Agent\'s report');
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    case 'findings': {
      // Titled from the tally of the very items the sheet draws, so its header, its count line and its link agree.
      const item = pending.length ? findings() : null;

      sections.push({ id: 'findings', title: findingsTitle('findings', itemTally(item)), items: item ? [{ ...item, links: findingsLinks(d, kinds) }] : [{ kind: 'empty', text: submitted.length ? 'All submitted.' : 'None yet.' }] });
      // The report under the findings: it is the agent saying what it looked at and why it
      // filed what it filed, which is half of judging any of them.
      reportSection(status.reviewed && (Date.parse(report?.at || '') || 0) > submittedAt ? 'What the agent found in the developer\'s changes' : 'Agent\'s report');
      // A pass after a review of yours has a round behind it, and the round is how the
      // findings are read: what the developer changed since you last spoke, and what you and
      // they have already said to each other. Without that, a second pass is judged as if it
      // were the first.
      if (status.reviewed && d) {
        const spoke = lastSpoke(d, submittedAt);
        const since = (d.commits || []).filter((c: Json) => (Date.parse(c.date || '') || 0) > spoke).map((c: Json) => ({
          sha: String(c.sha || ''), message: c.message, who: c.author, at: c.date,
        }));
        const mine = reviewThreads().map((c) => ({ ...c, answered: c.lastByAuthor }));
        const said = saidSince(d, spoke, mine);

        sections.push({ id: 'since-review', title: sinceTitle(since.length, said), items: [...(since.length ? [{ kind: 'commits' as const, pr: status.pr, items: since, since: 'you last spoke' }] : [{ kind: 'empty' as const, text: 'No new commits since you last spoke on it.' }]), ...(said ? [said] : [])] });
        if (mine.length) {
          sections.push({ id: 'your-threads', ...threadsTitle(mine.filter((c) => c.answered && !c.fresh).length, mine.filter((c) => !c.answered && !c.fresh).length, mine.filter((c) => c.fresh).length), items: [{ kind: 'comments', items: mine, paged: true }] });
        }
      }
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    }
    case 'submitted': {
      // Waiting on the developer, as far as the stage can tell - which is a reading, and readings
      // miss things: another reviewer, an answer to your answer. So whatever was said or pushed
      // since you last spoke is listed here as well, whenever there is any.
      if (d) {
        const spoke = lastSpoke(d, submittedAt);
        const pushed = (d.commits || []).filter((c: Json) => (Date.parse(c.date || '') || 0) > spoke).map((c: Json) => ({
          sha: String(c.sha || ''), message: c.message, who: c.author, at: c.date,
        }));
        const said = saidSince(d, spoke, reviewThreads());

        if (pushed.length || said) {
          sections.push({ id: 'since-review', title: sinceTitle(pushed.length, said), items: [...(pushed.length ? [{ kind: 'commits' as const, pr: status.pr, items: pushed, since: 'you last spoke' }] : []), ...(said ? [said] : [])] });
        }
      }

      // No "Your review" section: the Pull request section below now carries every comment on
      // the pull request, yours among them, laid out as the pull request has them. A second
      // list of the same comments filtered to the ones you wrote was a slice of it, and the
      // slice is what made people check both.
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    }
    case 'response':
      if (d) {
        const spoke = lastSpoke(d, submittedAt);
        const newCommits = (d.commits || []).filter((c: Json) => (Date.parse(c.date || '') || 0) > spoke).map((c: Json) => ({
          sha: String(c.sha || ''), message: c.message, who: c.author, at: c.date,
        }));
        // Every thread of the review in GitHub's own order, the unanswered ones marked, so what
        // the developer addressed and what they did not are both on the page where they are.
        // Answered means the developer had the last word: a thread they replied in twice and
        // then heard something new in is still waiting on them.
        const mine = reviewThreads().map((c) => ({ ...c, answered: c.lastByAuthor }));
        const said = saidSince(d, spoke, mine);

        sections.push({ id: 'since-review', title: sinceTitle(newCommits.length, said), items: [...(newCommits.length ? [{ kind: 'commits' as const, pr: status.pr, items: newCommits, since: 'you last spoke' }] : []), ...(!newCommits.length ? [{ kind: 'empty' as const, text: 'No new commits since you last spoke on it.' }] : []), ...(said ? [said] : [])] });
        sections.push({ id: 'your-threads', ...threadsTitle(mine.filter((c) => c.answered && !c.fresh).length, mine.filter((c) => !c.answered && !c.fresh).length, mine.filter((c) => c.fresh).length), items: mine.length ? [{ kind: 'comments', items: mine, paged: true }] : [{ kind: 'empty', text: 'You have no threads on this PR.' }] });
      }
      if (report) {
        reportSection((Date.parse(report.at) || 0) > submittedAt ? 'What the agent found in the new commits' : 'Agent\'s review report (before the developer responded)');
      }
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    case 'approved':
      // Approved without comments: the findings it skipped stay one press away, to restore and post after all.
      if (pending.some((c) => c.status === 'skipped')) {
        const item = findings();

        sections.push({ id: 'findings', title: findingsTitle('findings', itemTally(item)), items: [{ ...item, links: findingsLinks(d, kinds) }] });
      }
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    case 'merged':
      artifactsSection('review');
      prSection();
      branchSection();
      break;
    }
  } else {
    /*
     * A workspace with no stages - Other in the nav. What it holds is what any workspace holds:
     * the change on its branch, a pull request if it is named for one, and its artifacts. One
     * column, since there is no stage to choose between columns.
     */
    branchSection();
    prSection();
    artifactsSection();
  }

  // The pull request's link counts what is still to go on it, which its title does not: the drafted replies
  // waiting to be sent, and the findings too unless a Findings link on the same row already counts them.
  const pull = sections.find((s) => s.id === 'pull-request');

  if (pull && d) {
    const toGo = prToGo(d, { reviews: have.reviews?.list ?? null, findings: !sections.some((s) => FINDINGS_SECTIONS.includes(s.id)) });

    if (toGo.count) {
      pull.attention = { count: toGo.count, said: toGo.said };
    }
    // And once its link stands for the sections its view covers, everything in them that needs the person.
    const all = prToGo(d, { reviews: have.reviews?.list ?? null, findings: true, comments: newComments(sections) });

    pull.covered = all.count ? { count: all.count, said: all.said } : null;
  }

  return sections;
}

/** GitHub's `#123` references as links into `repo`, in rendered markdown (outside tags and code). */
export function linkRefs(html: string, repo = DEFAULT_REPO): string {
  return html.split(/(<[^>]+>)/).map((part, i) => (i % 2 ? part : part.replace(/(^|[\s(])#(\d{2,7})\b/g, `$1<a href="https://github.com/${ repo }/issues/$2" target="_blank" rel="noopener noreferrer">#$2</a>`))).join('');
}

// One source, two uses: `ASSET_SOURCE` builds a fresh regex each time it is needed. A shared
// /g/ regex carries `lastIndex` between calls, so `test()` answered true and false in turn -
// which is why half the images in a comment kept pointing at github.com and stayed broken.
const ASSET_SOURCE = 'https:\\/\\/(?:github\\.com\\/user-attachments\\/(?:assets|files)\\/[\\w.-]+|github\\.com\\/[\\w.-]+\\/[\\w.-]+\\/assets\\/[\\w./-]+|private-user-images\\.githubusercontent\\.com\\/[^\\s"\'<)]+|user-images\\.githubusercontent\\.com\\/[^\\s"\'<)]+)';

const isAsset = (url: string) => new RegExp(`^${ ASSET_SOURCE }$`).test(url) || /githubusercontent\.com\//.test(url);

/**
 * The attachment URLs a body carries, for asking what they are before drawing them. Without the punctuation after
 * one ("…/assets/<id>."), which GitHub's autolink leaves out of the link too, so the two agree on the address.
 */
export function assetUrls(text: string): string[] {
  return [...new Set(((text || '').match(new RegExp(ASSET_SOURCE, 'g')) || []).map((u) => u.replace(/[?!.,:;*_~]+$/, '')))];
}

/**
 * Every attachment URL in the bodies a pull request is drawn with: the description, the reviews' summaries, the threads
 * and the comments under it, and what is not on GitHub yet, the replies an agent drafted and the findings. The drafts
 * and findings were left out, so a recording in a drafted reply stayed a bare address on the Replies tab while the
 * same recording, once posted, played (2026-12-04).
 */
export function bodyAssetUrls(d: Json, reviews: Json[] | null = null): string[] {
  const bodies = [
    d?.meta?.body,
    ...[...(reviews || d?.reviews || []), ...(d?.reviewComments || []), ...(d?.discussion || []), ...(d?.replyDrafts || []), ...(d?.localComments || [])].map((c: Json) => c?.body),
  ];

  return [...new Set(bodies.flatMap((body) => assetUrls(String(body || ''))))];
}

/**
 * A comment body as HTML: markdown rendered, references linked, and GitHub's attachments
 * drawn - an image as an image, a recording as a player, through the API with the token,
 * since the browser cannot load them from GitHub itself. A bare attachment URL on a line of
 * its own is what GitHub turns into a player, and it is turned into one here too, when the
 * API said it is a video; one that cannot be shown here is a link to it on GitHub, named.
 */
/** The marker an agent writes to place its own evidence in a comment: `[[attach:name.png]]`. */
const ATTACHED = /\[\[attach:([^\]]+)\]\]/g;

/** The names a body places inline, so whatever draws the rest can leave those out. */
export function attachedNames(text: string): string[] {
  return [...new Set([...String(text || '').matchAll(ATTACHED)].map((m) => m[1].trim()))];
}

/**
 * The agent's own evidence, drawn where the comment put it.
 *
 * `[[attach:name.png]]` is a marker, not prose: it is how a comment says "the screenshot goes
 * here". Nothing read it, so it reached the reader as its own source text - six words of
 * punctuation in the middle of a sentence - while the file it names was drawn in a list
 * underneath, away from the claim it was evidence for.
 *
 * Not wrapped in a link, deliberately. The click that opens the viewer is delegated from the
 * body (see openShot in WorkspaceRail), and it ignores an image inside an `a` so that a picture
 * which is genuinely a link still navigates. The caption rides along on the element, because by
 * the time that handler runs the only thing it has is the element it was clicked on.
 *
 * A marker naming something the agent never wrote, or a file that has since gone, keeps its own
 * text: an empty space where evidence was promised says less than the promise does.
 */
function placeAttached(html: string, pr: number, attachments: LocalAttachment[]): string {
  return html.replace(ATTACHED, (whole, raw) => {
    const name = String(raw).trim();
    const found = attachments.find((a) => a.name === name || a.path === name);

    if (!found || !found.found) {
      return whole;
    }
    const url = artifactUrl(pr, found.path);
    const caption = escapeHtml(found.caption || '');
    const alt = escapeHtml(found.name || name);

    if (found.kind === 'video') {
      return videoFrame(url, found.name || name, found.caption || '');
    }
    if (found.kind === 'image') {
      return `<img src="${ url }" alt="${ alt }" data-caption="${ caption }" loading="lazy">`;
    }

    return `<a target="_blank" rel="noopener" href="${ url }">${ alt }</a>`;
  });
}

/** A recording's type as the extension ArtifactViewer names its kind by. */
const VIDEO_EXT: Record<string, string> = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
};

/**
 * A recording in a rendered body: a still of it with a play mark, and a Fill screen button.
 *
 * It was a `<video controls>` in the HTML, the browser's player as it came, playing from a source
 * that could not seek - so a recording in a pull request could be watched but not scrubbed, and it
 * was a different player from the one every viewer uses. A body is `v-html`, which cannot hold a
 * component, so it holds the still, and a press mounts VideoPlayer in its place (the rail's
 * `playInline`): it plays where it is, so a finding's before and after can play at once. Fill
 * screen opens every recording in the same body side by side, filling the window. `#t=2`, because
 * the first frames of a recording of a page are usually the page before it has painted.
 */
export function videoFrame(src: string, name: string, caption: string, github = '', type = ''): string {
  const ext = (/\.(\w+)$/.exec(name)?.[1] || '').toLowerCase();
  const playable = VIDEO_EXT[type] ? type : Object.keys(VIDEO_EXT).find((t) => VIDEO_EXT[t] === ext) || '';

  // `data-type` and the hidden way out are for UiRichText, which puts the way out in the frame's place when this
  // browser cannot play the type (WebM on an iPhone) or the recording fails to load: never an empty frame.
  return `<span class="md-video" role="button" tabindex="0" data-video="${ attrText(src) }" data-name="${ attrText(name) }" data-caption="${ attrText(caption) }" data-type="${ playable }" title="Play the recording"><video src="${ attrText(src) }#t=2" preload="metadata" muted playsinline></video><span class="md-video__play" aria-hidden="true"></span><button type="button" class="md-video__fill" data-fill title="Fill the screen with the recordings in this comment, side by side">&#x2922; Fill screen</button><span class="md-video__fallback" hidden>${ mediaFallback(github || src, github ? 'Open the video on GitHub' : 'Open the recording', name) }</span></span>`;
}

/** Text for an attribute value: escapeHtml leaves quotes alone, and a name or a caption can hold one. */
function attrText(text: string): string {
  return escapeHtml(String(text || '')).replace(/"/g, '&quot;');
}

/** Text as marked wrote it, entities and all, back to the text, so it can be escaped once for where it goes. */
function markedText(html: string): string {
  return String(html || '').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * An attachment that cannot be shown here, as a way to it: what to press and the file's name, in place of the picture or
 * the player. Never the bare address, and never an empty frame, which is what a recording too large to send, one dev-api
 * could not read, or WebM on an iPhone used to leave.
 */
export function mediaFallback(href: string, label: string, name: string): string {
  return `<a class="md-media-fallback" target="_blank" rel="noopener" href="${ attrText(href) }"><span class="md-media-fallback__label">${ escapeHtml(label) }</span><span class="md-media-fallback__name">${ escapeHtml(name) }</span></a>`;
}

/**
 * An attachment's file name: the last part of its address, with the extension its type gives when it has none. `kind` is
 * a type or what ghAssetKind answered (`too-large video/webm`).
 */
export function assetName(url: string, kind = ''): string {
  const last = decodeURIComponent(url.replace(/[?#].*$/, '').split('/').pop() || '') || 'attachment';
  const ext = VIDEO_EXT[String(kind).split(' ').pop() || ''] || '';

  return ext && !/\.\w{2,5}$/.test(last) ? `${ last }.${ ext }` : last;
}

/**
 * A GitHub attachment that is a recording, as what draws it: the player, or the way to it on GitHub when dev-api will
 * not send it. Null for anything else, which its caller draws.
 */
function recordingOf(href: string, kind: string, name: string): string | null {
  const [, large, type] = /^(too-large )?(.*)$/.exec(kind) || [];

  if (!/^video\//.test(type || '')) {
    return null;
  }

  return large ? mediaFallback(href, 'Open the video on GitHub', name) : videoFrame(ghAssetUrl(href), name, '', href, type);
}

/** Whether an address is one of GitHub's attachments, as assetUrls finds them: what dev-api is asked about. */
const isAttachment = (url: string) => new RegExp(`^${ ASSET_SOURCE }$`).test(url);

/**
 * `kinds` is what ghAssetKind answered for each attachment: a picture is drawn as one and a recording as a player,
 * anywhere in the body - a bare address, a link with a name, or image syntax around a recording. One too large to send,
 * one dev-api could not read (`failed`), or one not asked about yet is a link to it on GitHub with its name, where a
 * bare address used to be left.
 */
export function renderBody(text: string, kinds: Record<string, string> = {}, evidence?: { pr: number; attachments: LocalAttachment[] }, repo = DEFAULT_REPO): string {
  let html = linkRefs(renderMd(text || ''), repo);

  if (evidence && evidence.pr) {
    html = placeAttached(html, evidence.pr, evidence.attachments || []);
  }

  html = html.replace(/<img([^>]*?)\ssrc="(https:\/\/[^"]+)"([^>]*)>/g, (m, before, escaped, after) => {
    const src = markedText(escaped);

    if (!isAsset(src)) {
      return m;
    }
    const kind = kinds[src] || '';
    const name = markedText(/\salt="([^"]*)"/.exec(`${ before }${ after }`)?.[1] || '') || assetName(src, kind);

    if (kind.startsWith('too-large image/')) {
      return mediaFallback(src, 'Open the image on GitHub', name);
    }

    return recordingOf(src, kind, name) ?? `<img${ before } src="${ ghAssetUrl(src) }" loading="lazy"${ after }>`;
  });
  // An attachment's address - what GitHub itself turns into a player or a picture when it is bare.
  html = html.replace(/<a target="_blank" rel="noopener" href="(https:\/\/[^"]+)">([^<]*)<\/a>/g, (m, escaped, label) => {
    const href = markedText(escaped);

    if (!isAsset(href)) {
      return m;
    }
    const bare = label === escaped;
    const kind = kinds[href] || '';
    const recording = recordingOf(href, kind, bare ? assetName(href, kind) : markedText(label));

    if (recording) {
      return recording;
    }
    if (!bare) {
      return m;
    }
    if (/^image\//.test(kind)) {
      return `<a target="_blank" rel="noopener" href="${ escaped }"><img src="${ ghAssetUrl(href) }" alt="attachment" loading="lazy"></a>`;
    }
    if (isAttachment(href) && (!kind || kind === 'failed' || kind.startsWith('too-large '))) {
      return mediaFallback(href, `Open the ${ kind.startsWith('too-large image/') ? 'image' : 'attachment' } on GitHub`, assetName(href, kind));
    }

    return m;
  });

  return html;
}

/** One commit's patch, out of the checkout: what a commit row expands to. Bounded. */
export async function commitPatch(workspace: string, sha: string): Promise<string> {
  if (!/^[0-9a-f]{6,40}$/i.test(sha)) {
    return '';
  }
  const out = await readInWorkspace(workspace, `cd $WS/dashboard 2>/dev/null || exit 0; git show --no-color --format='%H%n%an · %aI%n%n%B%n---' --stat=100 -p ${ sha } 2>/dev/null | head -1500`);

  return out.trim();
}

/**
 * A commit's diff, file by file, as rows the page draws. From GitHub when the commit is on a
 * PR - the checkout of a review workspace can be behind the branch - and from the checkout
 * otherwise. Bounded per file.
 */
export async function commitFiles(workspace: string, pr: number, sha: string): Promise<{ path: string; rows: CodeRow[]; status: string }[]> {
  if (pr) {
    const diff = await commitsDiff(pr, [sha], repoOf(workspace)).catch(() => null);
    const files: Json[] = diff?.files || [];

    if (files.length) {
      const out = files.slice(0, 40).map((f) => ({ path: f.path || f.filename || '', rows: fileRows(f.path || f.filename || '', f.patch || '', 300), status: f.status || '' }));

      if (files.length > 40) {
        out.push({ path: `… ${ files.length - 40 } more files - open the commit on GitHub`, rows: [], status: '' });
      }

      return out;
    }
  }
  const raw = await commitPatch(workspace, sha);
  const out: { path: string; rows: CodeRow[]; status: string }[] = [];
  const parts = raw.split(/^diff --git a\/(\S+) b\/\S+$/m);

  for (let i = 1; i < parts.length; i += 2) {
    out.push({ path: parts[i], rows: fileRows(parts[i], parts[i + 1] || '', 300), status: '' });
  }

  return out;
}

/**
 * More of a file around a hunk, from the file as it is at the PR's head: the lines above the
 * hunk's first new-side line, or below its last, as context rows numbered on the new side.
 */
export function contextRows(path: string, fileText: string, fromLine: number, toLine: number): CodeRow[] {
  const lines = (fileText || '').split('\n');
  const first = Math.max(1, fromLine);
  const last = Math.min(lines.length, toLine);

  if (last < first) {
    return [];
  }
  const slice = lines.slice(first - 1, last);
  const html = highlightLines(path, slice);

  return slice.map((_, i) => ({
    type: 'ctx', oldN: null, newN: first + i, html: html[i], marked: false,
  }));
}

/** Every commit of a list as one diff - what changed since a moment, read at once. */
export async function combinedFiles(pr: number, shas: string[], repo = DEFAULT_REPO): Promise<{ path: string; rows: CodeRow[]; status: string }[]> {
  const diff = await commitsDiff(pr, shas.filter((s) => /^[0-9a-f]{7,40}$/i.test(s)), repo).catch(() => null);
  const files: Json[] = diff?.files || [];
  const out = files.slice(0, 60).map((f) => ({ path: f.path || f.filename || '', rows: fileRows(f.path || f.filename || '', f.patch || '', 400), status: f.status || '' }));

  if (files.length > 60) {
    out.push({ path: `… ${ files.length - 60 } more files - open the PR on GitHub`, rows: [], status: '' });
  }

  return out;
}

/**
 * The prompt each non-skill action sends, as a template. Keyed like the skills are, so an edit
 * is kept and shared the same way.
 */
// Named skills are invoked in prose ("Use the <skill> skill"), never as a `/slash` command: a
// pane's claude answers "Unknown command" to a `/<skill>` it has no command registered for, and the
// prompt never reaches the model. See skillTemplate.
export const ACTION_TEMPLATES: Record<string, string> = {
  startFix:       'Use the my-issue-fix skill to fix {{ repo }} issue {{ issue }} - this project was created for it.',
  startReview:    'Use the my-pr-full-review skill to review {{ repo }} PR {{ pr }} - harness portal context, file through {{ context }}.',
  // Shared with dev-api, which sends it when an automation asks (review-prompt.mjs).
  answerFeedback: ANSWER_FEEDBACK_TEMPLATE,
  /*
   * Putting a branch up for review: the my-pr-create skill, which pushes the branch, uploads the
   * recordings, opens the draft pull request and checks the body it rendered. The same words the
   * skill's own button sent, now the code stage's primary: opening the PR straight through the
   * API skipped all of that, and could not push a branch that was not on GitHub yet.
   */
  openPr:         'Use the my-pr-create skill. {{ subject }}{{ contextClause }}',
  reviewAgain:    'Use the my-pr-review-new-commits skill on {{ repo }} PR {{ pr }} - the developer pushed new commits or replied since your review was submitted. File through {{ context }}.',
  /*
   * The four steps of the bug-triage process, one template each.
   *
   * One per step rather than one with the skill substituted in, because these are the editable
   * prompts: somebody who wants a reproduction to always try the customer's version first edits
   * the reproduce one, and a shared template with a `{{ skill }}` hole in it would make that edit
   * apply to reviewing a report as well.
   */
  jiraReview:    'Use the my-jira-bug-review skill on {{ bug }}. The ticket, its comments and its attachments: {{ bugContext }}/detail. File what you conclude for a person to approve with POST {{ bugContext }}/recommendation, and report where you are with POST {{ bugContext }}/run/review.',
  jiraReproduce: 'Use the my-jira-bug-reproduce skill on {{ bug }}. The ticket, its comments and its attachments: {{ bugContext }}/detail. File what you conclude for a person to approve with POST {{ bugContext }}/recommendation, and report where you are with POST {{ bugContext }}/run/reproduce.',
  jiraUnstick:   'Use the my-jira-bug-stuck skill on {{ bug }}. The ticket, its comments and its attachments: {{ bugContext }}/detail. File what you conclude for a person to approve with POST {{ bugContext }}/recommendation, and report where you are with POST {{ bugContext }}/run/unstick.',
  jiraFix:       'Use the my-jira-bug-fix skill on {{ bug }}. The ticket, its comments and its attachments: {{ bugContext }}/detail. File what you conclude for a person to approve with POST {{ bugContext }}/recommendation, and report where you are with POST {{ bugContext }}/run/fix.',
};

/**
 * The skills worth running at each stage, as buttons beside the one primary action.
 *
 * Every one of them is a prompt into the workspace's conversation - the same path everything
 * else here takes - so what a button starts can be watched and talked to. Only the skills that
 * make sense where the work is: a review's own passes while reviewing, the PR's while the PR
 * is the thing being worked on.
 */
export interface SkillButton {
  label: string;
  skill: string;
  /** What it does, for the button's title. */
  note: string;
  /** Whether it wants its own conversation rather than the one about this work. */
  fresh?: boolean;
}

export function skillsFor(kind: WorkspaceStatus['kind'], stage: Stage): SkillButton[] {
  // `my-pr-checklist` is not here on the review side: the PR template's checklist is the
  // author's work, and a reviewer ticking it is doing somebody else's job. It belongs to the
  // fix stages below, where this person is the author.
  if (kind === 'review') {
    switch (stage) {
    case 'agent':
      // Two, not three. `my-pr-review` ("Comments only") is the first half of what Full review
      // already does, and offering both at the stage where a review has not started yet is
      // asking somebody to choose between a review and most of a review.
      /*
       * None. The stage's own primary is the review - "Full review", or "Review this PR" before
       * one has run - and a skill button of the same name beside it started the same pass in a
       * conversation of its own: two buttons for one thing, on the row a person reads to decide.
       * "Demo the change" went with it, at the user's word: it is a pass of the review, and the
       * skill is still there to be asked for from a conversation.
       */
      return [];
    case 'findings':
      /*
       * Nothing, on either round. This row is for deciding what happens to the findings, and the
       * stage's own buttons are those decisions.
       *
       * Sharpen the wording and Final pass went first: both rewrite comments that are already
       * written, and a pass that wants different words edits the finding in the card under it.
       * Verify the findings went after them, at the user's word: the full review already runs it
       * on every comment it files before this stage, so the button offered the same proof again.
       * On a second round all three would rewrite what the developer is already reading, and
       * `reviewAgain` on the stage is the one question worth asking. The skills are still there
       * to be run from a conversation.
       */
      return [];
    case 'submitted':
      // Nothing. The review is filed and it is the developer's turn, so there is no pass over
      // the diff worth starting here - a second set of pending comments on a PR you have
      // already submitted on is work nobody asked for. "Read the diff again" lived here on the
      // theory that it might still be useful; it was not, and an unused button at a stage whose
      // whole content is "wait, or approve" is just something to read past.
      return [];
    case 'response':
      /*
       * Nothing, and `my-pr-review` least of all - the stage's own action asks for exactly
       * that, and two buttons with one meaning is worse than one.
       *
       * The developer has answered; the thing worth doing is reading what they changed, which
       * is `reviewAgain` and is already the first button in the row. Verifying, sharpening and
       * final-passing all act on PENDING comments, and by this stage there are none - the
       * review went to the developer a step ago - so the three of them offered to polish
       * comments somebody else is already reading.
       */
      return [];
    default:
      return [];
    }
  }
  if (kind === 'fix') {
    switch (stage) {
    case 'assess':
      return [];
    case 'code':
      // Only the stage's own action, "Put it up for review" (2026-11-26): verifying and demonstrating
      // are what my-issue-fix does on the way to a commit, so two more buttons for them were noise.
      return [];
    case 'draft':
      return [];
    case 'review':
      // Nothing. The PR is with a reviewer and the stage's own words are "nothing here is yours
      // until someone comments" - so the one button offered here was Checklist, which ticks
      // boxes on a body the reviewer is already reading. A pass over your own PR while somebody
      // else reviews it is work that lands as a force-push under them.
      return [];
    case 'feedback':
      return [
        { label: 'Address the feedback', skill: 'my-pr-address-feedback', note: 'Fix what has merit, answer what does not, push' },
      ];
    default:
      return [];
    }
  }

  return [];
}

/**
 * What goes into a prompt, and what each one means: shown beside the template so the person
 * editing it knows what they may write, and filled in when the prompt is sent.
 *
 * `$CLAUDE_HARNESS_API` is deliberately not one of these - it is an environment variable of
 * the workspace's own shell, which the agent expands when it runs a command.
 */
export interface PromptVar {
  name: string;
  value: string;
  about: string;
}

export function promptVars(status: WorkspaceStatus | null, issue: number, workspace: string, repo = repoOf(workspace)): PromptVar[] {
  const pr = status?.pr || 0;

  return [
    { name: 'repo', value: repo, about: 'The repository this workspace works in' },
    { name: 'pr', value: pr ? `#${ pr }` : '', about: 'The pull request, when there is one' },
    { name: 'prNumber', value: pr ? String(pr) : '', about: 'Its number alone' },
    { name: 'issue', value: issue ? `#${ issue }` : '', about: 'The issue this workspace is for' },
    { name: 'issueNumber', value: issue ? String(issue) : '', about: 'Its number alone' },
    { name: 'subject', value: pr ? `${ repo } PR #${ pr }` : issue ? `${ repo } issue #${ issue }` : 'this workspace', about: 'The PR if there is one, else the issue' },
    { name: 'title', value: status?.title || '', about: 'Its title on GitHub' },
    { name: 'workspace', value: workspace, about: 'This workspace\'s name' },
    { name: 'stage', value: status?.stage || '', about: 'Where the work is on the rail' },
    { name: 'context', value: pr ? `$CLAUDE_HARNESS_API/my-work/pr/${ pr }` : '', about: 'Where the agent reads the PR from, inside the workspace' },
    { name: 'bug', value: status?.bug || '', about: 'The Jira bug this workspace is for' },
    { name: 'bugContext', value: status?.bug ? `$CLAUDE_HARNESS_API/my-work/jira/${ status.bug }` : '', about: 'Where the agent reads the ticket from, and files what it concludes' },
  ];
}

/** A template with its variables filled in. An unknown `{{ name }}` is left as it is. */
export function expandPrompt(template: string, vars: PromptVar[]): string {
  return (template || '').replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (whole, name) => {
    const found = vars.find((v) => v.name === name);

    return found ? found.value : whole;
  });
}

/** What a skill button sends, before the variables go in. */
export function skillTemplate(button: SkillButton): string {
  // Name the skill in prose, not as a `/slash` command. A pane's claude treats leading-`/` input
  // as a CLI slash command and, since skills are not registered as commands, answers "Unknown
  // command: /<skill>" without the prompt ever reaching the model - so nothing ran. Asking it to
  // use the skill by name reaches the model, which invokes it through the Skill tool.
  return `Use the ${ button.skill } skill. {{ subject }}{{ contextClause }}`;
}

/** The clause a PR adds; empty without one, so the sentence still ends properly. */
export function contextClause(status: WorkspaceStatus | null): PromptVar {
  return { name: 'contextClause', value: status?.pr ? ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ status.pr }.` : '.', about: 'Where to read the PR, or just a full stop' };
}

export function skillPrompt(button: SkillButton, status: WorkspaceStatus, issue: number, workspace = '', template = '', repo = repoOf(workspace)): string {
  const vars = [...promptVars(status, issue, workspace, repo), contextClause(status)];

  return expandPrompt(template || skillTemplate(button), vars);
}

