// Reviews, fixes and merges: what My Work's buttons do, and what the PR tab is made of.
//
// Every action here has a twin in the harness, and does the same thing by the same route:
//
//   review a PR       -> a conversation in the PR's workspace running /my-pr-full-review, which
//                        files its comments through the in-cluster API (as the harness's did
//                        through the harness API)
//   fix an issue      -> a conversation running /my-issue-fix
//   fix a Dependabot  -> a conversation running my-dependabot-fix, in a workspace named for
//   alert                the package
//   review a bot PR   -> a conversation running my-dependabot-review, whose verdict (MERGE or
//                        STOP on its last line) is read off the pane
//   triage red CI     -> a conversation running /my-ci-triage with the failures pasted in
//   approve, submit,  -> GitHub, from the browser, with the person's own token; the same calls
//   merge, rerun         the harness made from its API
//
// The comments a review produces are local until somebody submits them: pending, then approved
// ("marked good"), then posted to GitHub as one review. That is the harness's flow exactly, and
// the local store is the in-cluster API's ConfigMaps rather than the harness's sqlite.

import { listAllWorkspaces } from './api';
import { devApi as api, devApiUrl } from './http';
import {
  listConversations, endConversation, conversationHandle, Attachment, ProjectConversation
} from './conversations';
import type { ConversationOrigin } from './agent';
import { sessionPane } from './agent';
import { askWorkspace, prepareWorkspaceNow } from './workspace-service';
import type { WorkspaceAnswer, WorkspaceRequest } from './workspace-service';
import type { RoomLine } from './room';
import { ciFromRest } from './ci-runs.mjs';
import {
  MERGE_HELD, mergeWay, mergeRefused, refusedMethod,
} from './merge-ways.mjs';
import { noteRefusedMerge } from './merge-ways';
import { noteMerged } from './merged-prs.mjs';
import type { MergeWayId } from './merge-ways';
import {
  rerunFailed, setIssueStatus, githubReadNow, githubLogin
} from './github';
import type { GithubBoardStatus } from './github';
import { ownPrPlaceOf } from './own-pr-workspace.mjs';
import { DEV_API_IN_CLUSTER } from './config/constants';
import {
  identityOf, identityIs, identityAsked, identityLeasedName,
} from './workspace-identity.mjs';
import { defaultRancherValues, lastRancherValues } from './ranchers';
import { reviewPrompt as sharedReviewPrompt, fixPrompt as sharedFixPrompt } from './review-prompt.mjs';
import {
  docsWorkCodeRepoOf, docsWorkName, docsWorkPrompt, docsWorkPressPrompt, docsWorkSkillFor,
} from './docs-work.mjs';
import { fillTemplate, editedTemplate } from './action-registry.mjs';
import { actionsDoc } from './actions-doc';
import { TRIAGE_ACTIONS, jiraWorkspaceName, roleForStep } from './jira-steps.mjs';
import {
  itemOfPath, writeGithub, watchGithubItem, readGithubItem
} from './github-store';
import { watch, socketUp } from './events';
import { prFramesFor } from './pr-frames.mjs';
import { setPrFramesProbe } from './page-calls';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Store = any;

export { DEV_API_IN_CLUSTER };

export const DEFAULT_REPO = 'rancher/dashboard';

/** A GitHub comment attachment, through the API with the token: what an <img> or <video> can load. */
export function ghAssetUrl(url: string): string {
  return devApiUrl(`/my-work/gh-asset?url=${ encodeURIComponent(url) }`);
}

const assetKinds = new Map<string, Promise<string>>();

/**
 * What an attachment is, asked once per URL: the type GitHub sent (`image/png`, `video/webm`), `too-large <type>` when
 * dev-api will not send its bytes (it answers them 413), or `failed` when dev-api could not read it. renderBody draws
 * each: a picture, a player, or a link to it on GitHub.
 */
export function ghAssetKind(url: string): Promise<string> {
  let kind = assetKinds.get(url);

  if (!kind) {
    kind = api(`/my-work/gh-asset?meta=1&url=${ encodeURIComponent(url) }`).then((r: Json) => {
      const type = String(r?.type || '');

      return r?.tooBig ? `too-large ${ type }` : type || 'failed';
    }).catch(() => 'failed');
    assetKinds.set(url, kind);
  }

  return kind;
}

// ── Pull request state ──────────────────────────────────────────────────────────────────────

export interface LocalComment {
  id: number;
  pr: number;
  path: string;
  line: number | null;
  start_line: number | null;
  side: string;
  body: string;
  status: 'pending' | 'approved' | 'skipped';
  author: string;
  level: 'pr' | 'line';
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  attachments: LocalAttachment[];
}

export interface ReviewRun {
  pr: number;
  project: string | null;
  state: string;
  note: string;
  startedAt: string;
  updatedAt: string;
}

/**
 * The pull requests this page holds, as dev-api pushes them (pr-frames.mjs, step 14): the GitHub
 * store's item and the review document, each followed on the page's socket and composed into what
 * GET /my-work/pr/{n} answers. This replaced a 25-second cache of that composite, which every change
 * threw away and read again whole.
 */
const prFrames = prFramesFor({
  watchItem: watchGithubItem,
  watchPath: watch,
  readItem:  readGithubItem,
  readPath:  (path: string) => api(path),
  viewer:    githubLogin,
  live:      socketUp,
});

setPrFramesProbe(() => prFrames.report());

/** A pull request with everything on it: composed from the two frames, read once when nothing holds them yet. */
export function prDetail(num: number, repo: string = DEFAULT_REPO): Promise<Json> {
  return prFrames.read(repo, num);
}

/**
 * Follow a pull request: `listener(detail, why)` hears the composite every time its item or its review
 * document is pushed (`why` says which). The answer lets go. What the rail and the PR tab draw from.
 */
export function holdPr(repo: string, num: number, listener: (detail: Json, why: string) => void): () => void {
  return prFrames.hold(repo, num, listener);
}

/** A pull request and its review, by repository: every route under it (`/my-work/pr/{owner}/{name}/{n}`). */
function prPath(repo: string, num: number, rest = ''): string {
  return `/my-work/pr/${ repo }/${ Number(num) }${ rest }`;
}

/**
 * Whether the shared browser can upload evidence to GitHub as you.
 *
 * A cookie read in the browser, no page loaded; see dev-api's githubBrowserSession. Worth
 * asking before a review with attachments is submitted, because the alternative is finding out
 * from the upload - sixty seconds per image, after the dialog, as "nothing was submitted".
 *
 * A failure to ask is `signedIn: true`. This is a warning in front of something the person
 * already chose to do, and a probe that cannot answer must not be the thing that stops them.
 */
export async function githubBrowserSession(): Promise<{ signedIn: boolean; reachable: boolean; detail: string }> {
  const answer = await api('/github/session').catch(() => null);

  if (!answer) {
    return { signedIn: true, reachable: false, detail: '' };
  }

  return { signedIn: answer.signedIn !== false, reachable: answer.reachable !== false, detail: String(answer.detail || '') };
}

export async function listComments(num: number, repo = DEFAULT_REPO): Promise<LocalComment[]> {
  return api(prPath(repo, num, '/comments'));
}

export async function addComment(num: number, body: string, at?: { path: string; line?: number | null; startLine?: number | null; side?: string }, author = 'you', repo = DEFAULT_REPO): Promise<LocalComment> {
  return api(prPath(repo, num, '/comments'), {
    method: 'POST',
    body:   JSON.stringify({
      body, level: at?.path ? 'line' : 'pr', path: at?.path || '', line: at?.line ?? null, startLine: at?.startLine ?? null, side: at?.side || 'RIGHT', author,
    }),
  });
}

/**
 * A draft comment changed, in the copy of the pull request the page holds, ahead of the push that
 * will say the same: the write answered with the comment it wrote, so the page draws it now. `comment`
 * null removes it. Answers whether anything was held to change.
 */
export function amendPrComment(num: number, id: number, comment: LocalComment | null, repo = DEFAULT_REPO): boolean {
  return prFrames.amend(repo, num, 'review', (doc: Json) => {
    if (!Array.isArray(doc?.comments)) {
      return undefined;
    }

    return {
      ...doc,
      comments: comment ? doc.comments.map((c: LocalComment) => (c.id === id ? { ...c, ...comment } : c)) : doc.comments.filter((c: LocalComment) => c.id !== id),
    };
  });
}

/**
 * The same for a comment that lives on GitHub rather than here: a pending reply in `reviewComments`,
 * GitHub's own list, changed or (null) dropped in the held item until its push arrives.
 */
export function amendPrReviewComment(num: number, id: number, body: string | null, repo = DEFAULT_REPO): boolean {
  return prFrames.amend(repo, num, 'item', (detail: Json) => {
    const held = detail?.reviewComments;

    if (!Array.isArray(held)) {
      return undefined;
    }

    return { ...detail, reviewComments: body === null ? held.filter((c: Json) => c.id !== id) : held.map((c: Json) => (c.id === id ? { ...c, body } : c)) };
  });
}

/** Who is being asked to review, in the held item, on the press: a one-field change, shown before its push. */
export function amendPrReviewers(num: number, reviewers: string[], repo = DEFAULT_REPO): boolean {
  return prFrames.amend(repo, num, 'item', (detail: Json) => (detail?.meta ? { ...detail, meta: { ...detail.meta, reviewers } } : undefined));
}

/** The description as it was just written, in the held item: a ticked box drawn ticked before its push. */
export function amendPrBody(num: number, body: string, repo = DEFAULT_REPO): boolean {
  return prFrames.amend(repo, num, 'item', (detail: Json) => (detail?.meta ? { ...detail, meta: { ...detail.meta, body } } : undefined));
}

export async function updateComment(num: number, id: number, changes: Partial<Pick<LocalComment, 'body' | 'status' | 'line' | 'path'>> & { attachments?: { path: string; caption?: string }[] }, repo = DEFAULT_REPO): Promise<LocalComment> {
  return api(prPath(repo, num, `/comments/${ id }`), { method: 'PUT', body: JSON.stringify(changes) });
}

export async function deleteComment(num: number, id: number, repo = DEFAULT_REPO): Promise<void> {
  await api(prPath(repo, num, `/comments/${ id }`), { method: 'DELETE' });
}

export async function reviewRun(num: number, repo = DEFAULT_REPO): Promise<ReviewRun | null> {
  return (await api(prPath(repo, num, '/review-run')))?.run || null;
}

export async function setReviewRun(num: number, state: string, note = '', project?: string, repo = DEFAULT_REPO): Promise<ReviewRun> {
  return (await api(prPath(repo, num, '/review-run'), { method: 'POST', body: JSON.stringify({ state, note, project }) })).run;
}

/** A file at a ref - the PR head - for expanding the context between a diff's hunks. */
export async function prFile(num: number, path: string, ref: string, repo = DEFAULT_REPO): Promise<string> {
  return (await api(prPath(repo, num, `/file?path=${ encodeURIComponent(path) }&ref=${ encodeURIComponent(ref) }`))).content;
}

/** The files a subset of the PR's commits changed. */
export async function commitsDiff(num: number, shas: string[], repo = DEFAULT_REPO): Promise<{ combined: boolean; files: Json[] }> {
  return api(prPath(repo, num, `/commits-diff?shas=${ shas.join(',') }`));
}

/** Where one attached piece of evidence can be looked at: a file in the agent's workspace, through the API. */
export function artifactUrl(num: number, path: string): string {
  return devApiUrl(`/my-work/pr/${ num }/artifact?path=${ encodeURIComponent(path) }`);
}

/** Comments as the API keeps them, with everything a reader needs about their evidence. */
export interface LocalAttachment {
  path: string;
  caption: string;
  name: string;
  kind: 'image' | 'video' | 'file';
  found: boolean;
}

export async function ciFailures(num: number, repo = DEFAULT_REPO): Promise<Json> {
  return api(prPath(repo, num, '/ci'));
}

export async function ciFailureDetail(num: number, checkId: number, repo = DEFAULT_REPO): Promise<Json> {
  return api(prPath(repo, num, `/ci/${ checkId }`));
}

// ── GitHub, through dev-api ─────────────────────────────────────────────────────────────────

async function gh(method: string, path: string, body?: Json, item?: { repo: string; number: number } | null): Promise<Json> {
  // A change is dev-api's to make: it puts GitHub's answer on its store at once and pushes it, so
  // whatever this page reads next - and every other page watching - already has it.
  if (method !== 'GET') {
    const target = itemOfPath(path) || item || null;

    // dev-api pushes the item it changed, which is what every page holding it redraws from: there is
    // no copy here to forget since step 14 (pr-frames.mjs).
    return writeGithub(method, path, body, target);
  }

  // A read made live by dev-api since step B4b, which allows the few a review and a merge make (a
  // pull request, its files, a commit's checks): the page holds no GitHub token to make it with.
  return githubReadNow(path);
}

/**
 * Post every approved local comment to GitHub as one review, as comments (the default), as a
 * request for changes, or as an approval with the comments on it.
 *
 * All of them have to be approved first - that is what marking a comment good is for - and the
 * PR-level ones become the review's body while the line ones ride as inline comments, their anchors
 * settled against the diff and their evidence uploaded or inlined. Since step 14 that is dev-api's,
 * in one write (dev-api/review-submit.mjs): it posts the review and stamps every finding at once,
 * with an idempotency key in the review, so a retry after a failure part-way finds the review it made
 * rather than posting a second one. The answer carries the document as it now is, which the page
 * takes at once; every other page hears it from the one push.
 */
export async function submitReview(num: number, repo = DEFAULT_REPO, event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' = 'COMMENT', note = ''): Promise<{ url: string | null; posted: number; moved: string[] }> {
  const answer = await api(prPath(repo, num, '/review/submit'), { method: 'POST', body: JSON.stringify({ event, note }) });

  if (answer?.review) {
    prFrames.take(repo, num, answer.review);
  }

  return { url: answer?.url || null, posted: Number(answer?.posted) || 0, moved: Array.isArray(answer?.moved) ? answer.moved : [] };
}

/**
 * Approve with no finding posted: the verdict, and `body` at the top when the person wrote one.
 *
 * Separate from `submitReview` because that one refuses an empty review - rightly: posting a
 * review with no comments and no verdict is a no-op that looks like a success. Here the verdict
 * *is* the content, so there is nothing to refuse.
 *
 * Findings left in the workspace are not touched. They are drafts, they are yours, and a button
 * labelled Approve has no business deleting them - so they stay where they are and the card
 * says they were not sent. The old prompt told an agent they were "discarded", which an agent
 * could have read as `rm`.
 */
export async function approveWithNothing(num: number, repo = DEFAULT_REPO, body = ''): Promise<{ url: string | null; unsent: number }> {
  const unsent = (await listComments(num, repo).catch(() => [] as LocalComment[])).filter((c) => !c.submitted_at).length;
  const note = String(body || '').trim();
  const review = await gh('POST', `/repos/${ repo }/pulls/${ num }/reviews`, note ? { event: 'APPROVE', body: note } : { event: 'APPROVE' });

  return { url: review?.html_url || null, unsent };
}

/**
 * Change or drop a review comment on GitHub, yours, wherever it is in its thread.
 *
 * These are the two halves a pending reply needs that a filed one does not have here: a draft
 * is something you are still writing, and until the review goes out it is yours to fix or throw
 * away. GitHub takes both on a comment in a pending review exactly as it does on a posted one -
 * same endpoints, no separate pending API - so this is the whole of it.
 *
 * `id` is the comment's, not the pull request's: `/pulls/comments/:id` is addressed by comment
 * across the repository, which is why the number here is nothing like the one in the paths above.
 * `num` is the pull request the comment is on: the path does not say, and the store has to be told.
 */
export async function editReviewComment(id: number, body: string, repo = DEFAULT_REPO, num = 0): Promise<void> {
  await gh('PATCH', `/repos/${ repo }/pulls/comments/${ id }`, { body }, num ? { repo, number: num } : null);
}

export async function deleteReviewComment(id: number, repo = DEFAULT_REPO, num = 0): Promise<void> {
  await gh('DELETE', `/repos/${ repo }/pulls/comments/${ id }`, undefined, num ? { repo, number: num } : null);
}

/** What another review would have to read: commits and others' comments or reviews since the last one (dev-api's review-scope.mjs). */
export interface ReviewScope {
  unchanged: boolean;
  since: string;
  by: 'run' | 'review' | '';
  commits: number;
  comments: number;
  reviews: number;
  head: string;
}

export function reviewScope(num: number, repo: string): Promise<ReviewScope> {
  return api(prPath(repo, num, '/review-scope'));
}

/** Mark a drafted reply good, or take the mark off. Nothing is posted. */
export async function markReplyDraft(num: number, id: number, status: 'pending' | 'approved', repo = DEFAULT_REPO): Promise<void> {
  await api(prPath(repo, num, `/reply-drafts/${ id }`), { method: 'PUT', body: JSON.stringify({ status }) });
}

/**
 * Every drafted reply, each marked good, posted together as one review of yours (dev-api's
 * replyDraftsSend); `rerequest` also asks the reviewers who commented or asked for changes to review
 * again, and `'only'` does just that.
 */
export async function sendReplyDrafts(num: number, repo: string, opts: { rerequest?: boolean | 'only'; body?: string } = {}): Promise<{ sent: number; url: string; rerequested: string[]; rerequestError?: string }> {
  return api(prPath(repo, num, '/reply-drafts/send'), { method: 'POST', body: JSON.stringify(opts) });
}

/** Change a drafted reply's wording. It stays a draft: this posts nothing. */
export async function updateReplyDraft(num: number, id: number, body: string, repo = DEFAULT_REPO): Promise<void> {
  await api(prPath(repo, num, `/reply-drafts/${ id }`), { method: 'PUT', body: JSON.stringify({ body }) });
}

export async function discardReplyDraft(num: number, id: number, repo = DEFAULT_REPO): Promise<void> {
  await api(prPath(repo, num, `/reply-drafts/${ id }`), { method: 'DELETE' });
}

/** Reply to a comment on GitHub. There is no draft for a reply: it lands in the thread now. */
export async function replyToComment(num: number, commentId: number, body: string, repo = DEFAULT_REPO): Promise<{ id: number; url: string }> {
  const reply = await gh('POST', `/repos/${ repo }/pulls/${ num }/comments/${ commentId }/replies`, { body });

  return { id: reply?.id, url: reply?.html_url || '' };
}

/**
 * A message on the pull request itself, under the conversation rather than on a line.
 *
 * A separate call because GitHub keeps the two in separate places: a review comment is on a
 * line and replies go into its thread (above), while the discussion under a pull request is
 * issue comments and has no threads at all. Replying to one through the review-comment endpoint
 * is a 404, which is what a single "reply" would have done for every message in the discussion.
 */
export async function commentOnPr(num: number, body: string, repo = DEFAULT_REPO): Promise<{ id: number; url: string }> {
  const made = await gh('POST', `/repos/${ repo }/issues/${ num }/comments`, { body });

  return { id: made?.id, url: made?.html_url || '' };
}

/**
 * One message as a markdown quote, the way GitHub's own Quote reply writes it.
 *
 * Every line prefixed, empty lines included - a blank line without the marker ends the
 * blockquote, so a quoted two-paragraph comment would come out as one quote and one reply of
 * somebody else's words. A blank line after it, so what gets typed next is not inside it.
 */
export function quoted(body: string): string {
  return `${ String(body || '').replace(/\r/g, '').split('\n').map((line) => `> ${ line }`.trimEnd())
    .join('\n') }\n\n`;
}

/** The newest head a refused merge told the person about, by pull request. */
const toldHeads = new Map<string, string>();

/**
 * The pull request's head, once CI is not red or still running: the newest run of each check, as the
 * CI beside the button and GitHub's own page read it (ci-runs.mjs), not every run the commit has had.
 * `seen` is the head the person was looking at: commits pushed since are not merged unread.
 */
async function headToMerge(num: number, repo: string, seen = ''): Promise<Json> {
  const meta = await gh('GET', `/repos/${ repo }/pulls/${ num }`);
  const sha = meta.head?.sha;
  const key = `${ repo }#${ num }`.toLowerCase();

  // A list the page read earlier may still offer it: nothing is sent, and a bot's is not approved once more.
  if (meta.merged || meta.state === 'closed') {
    if (meta.merged) {
      noteMerged(repo, num);
    }
    throw new Error(meta.merged ? MERGE_HELD.merged(num) : MERGE_HELD.closed(num));
  }

  // Said once per head: the page may still draw the old one, and the person who presses again has been told.
  if (seen && sha && seen !== sha && toldHeads.get(key) !== sha) {
    toldHeads.set(key, sha);
    throw new Error(MERGE_HELD.moved(num));
  }
  if (sha) {
    const [checks, status] = await Promise.all([
      gh('GET', `/repos/${ repo }/commits/${ sha }/check-runs?per_page=100`).catch(() => null),
      gh('GET', `/repos/${ repo }/commits/${ sha }/status`).catch(() => null),
    ]);
    const ci = ciFromRest(checks, status);

    if (ci?.failing) {
      throw new Error(MERGE_HELD.failing(num));
    }
    if (ci?.pending) {
      throw new Error(MERGE_HELD.running(num));
    }
  }

  return meta.head;
}

/** The pull requests being merged now, from any window of this page: a second press while the first runs sends nothing. */
const mergesUnderWay = new Set<string>();

/** One merge of a pull request at a time. */
async function mergeOnce<T>(num: number, repo: string, work: () => Promise<T>): Promise<T> {
  const key = `${ repo }#${ num }`.toLowerCase();

  if (mergesUnderWay.has(key)) {
    throw new Error(MERGE_HELD.twice(num));
  }
  mergesUnderWay.add(key);
  try {
    const done = await work();

    noteMerged(repo, num);

    return done;
  } finally {
    mergesUnderWay.delete(key);
  }
}

/** The merge itself, the way `way` names (merge-ways.mjs), at the head whose checks were read; GitHub's refusal in plain words. */
async function sendMerge(num: number, repo: string, way: MergeWayId, sha: string, approved = false): Promise<void> {
  const method = mergeWay(way)?.method;

  // A merge can't be undone, so one that names no way is not sent as whichever GitHub would take it for.
  if (!method || !sha) {
    throw new Error(`#${ num } isn't merged: ${ method ? 'its newest commit could not be read' : 'nothing says how to merge it' }.`);
  }
  try {
    await gh('PUT', `/repos/${ repo }/pulls/${ num }/merge`, { merge_method: method, sha });
  } catch (e: Json) {
    const refused = refusedMethod(e);

    if (refused) {
      noteRefusedMerge(repo, refused);
    }
    throw e?.status === 401 && !approved ? e : Object.assign(new Error(mergeRefused(way, e, { number: num, approved })), { status: e?.status });
  }
}

/** Merge the person's own pull request the way they chose (`way`, an action id of merge-ways.mjs), unless its checks say not to. */
export async function mergePr(num: number, repo: string, way: MergeWayId, seen = ''): Promise<void> {
  await mergeOnce(num, repo, async() => sendMerge(num, repo, way, (await headToMerge(num, repo, seen))?.sha));
}

export interface MergeStep { step: string; ok: boolean; note?: string }

/**
 * Approve, merge the way they chose, delete the branch: a bot's pull request. The checks are read before the approval,
 * so one that cannot be merged is not left approved in the person's name.
 */
export async function approveAndMerge(num: number, repo: string, way: MergeWayId): Promise<{ steps: MergeStep[] }> {
  return mergeOnce(num, repo, async() => {
    const steps: MergeStep[] = [];
    const head = await headToMerge(num, repo);

    await gh('POST', `/repos/${ repo }/pulls/${ num }/reviews`, { event: 'APPROVE' });
    steps.push({ step: 'approve', ok: true });
    await sendMerge(num, repo, way, head?.sha, true);
    steps.push({ step: 'merge', ok: true });

    const branch = head?.ref;
    const fork = head?.repo?.full_name && head.repo.full_name !== repo;

    if (branch && !fork) {
      try {
        await gh('DELETE', `/repos/${ repo }/git/refs/heads/${ branch }`);
        steps.push({ step: 'delete-branch', ok: true });
      } catch (e: Json) {
        const gone = /422|Reference does not exist/.test(String(e?.message));

        steps.push({ step: 'delete-branch', ok: gone, note: gone ? 'already deleted' : String(e?.message || e).slice(0, 120) });
      }
    } else {
      steps.push({ step: 'delete-branch', ok: true, note: 'branch is on a fork - left alone' });
    }

    return { steps };
  });
}

/**
 * Restart a pull request's red CI from its workspace: the failed jobs of every workflow run behind a
 * failing check, read from dev-api's held checks, whose links name their run. Answers how many runs
 * were restarted; 0 when nothing is red.
 */
export async function rerunPrCi(num: number, repo: string): Promise<number> {
  // dev-api's rerun (2026-11-20), the one the agents' CI watch shares: each known flake it reruns is counted.
  const done = await api(prPath(repo, num, '/ci/rerun'), { method: 'POST', body: '{}' });

  return (done?.rerun || []).length;
}

/** A red check as dev-api reads it: its failing assertion, and the known flake it is (see dev-api's ci-flakes.mjs). */
export interface CiFailure {
  id: number;
  name: string;
  url: string;
  assertion: string;
  flake: { id: string; note: string } | null;
}

/** The PR's CI as a verdict, with each red check's assertion and known flake. */
export function ciVerdict(num: number, repo: string): Promise<{ sha: string; state: string; flakesOnly: boolean; failing: CiFailure[] }> {
  return api(prPath(repo, num, '/ci/verdict'));
}

/** What each approval of a pull request said, newest first: who, their words ('' for none), and the review's link. */
export async function approvalsOf(num: number, repo: string): Promise<{ author: string; body: string; url: string; at: string }[]> {
  const reviews = await gh('GET', `/repos/${ repo }/pulls/${ num }/reviews?per_page=100`);

  return (Array.isArray(reviews) ? reviews : []).filter((r: Json) => r?.state === 'APPROVED')
    .map((r: Json) => ({
      author: String(r.user?.login || ''), body: String(r.body || '').trim(), url: String(r.html_url || ''), at: String(r.submitted_at || ''),
    })).reverse();
}

/**
 * Every review of a pull request with its words, oldest first: what its conversation shows.
 *
 * The store keeps each review's verdict but not what it said, and a request for changes is mostly
 * what it said. A read only, through the same allowed GitHub read as `approvalsOf`.
 */
export async function prReviews(num: number, repo: string): Promise<{ id: number; author: string; state: string; body: string; url: string; submittedAt: string }[]> {
  const reviews = await gh('GET', `/repos/${ repo }/pulls/${ num }/reviews?per_page=100`);

  return (Array.isArray(reviews) ? reviews : []).map((r: Json) => ({
    id: Number(r.id) || 0, author: String(r.user?.login || ''), state: String(r.state || ''), body: String(r.body || ''), url: String(r.html_url || ''), submittedAt: String(r.submitted_at || ''),
  }));
}

/**
 * Every check on a commit, as GitHub has them this moment: the store keeps only the counts. Its check
 * runs, every page of them (a later page is refused by a dev-api older than 2026-11-26, and the first is
 * drawn alone), and its commit statuses - the older kind of check, which some CI still reports - as
 * check runs, so they are drawn the same way. A read.
 */
export async function checkRunsOf(repo: string, sha: string): Promise<Json[]> {
  const first = await gh('GET', `/repos/${ repo }/commits/${ sha }/check-runs?per_page=100`);
  const runs: Json[] = Array.isArray(first?.check_runs) ? [...first.check_runs] : [];
  const total = Number(first?.total_count) || runs.length;

  for (let page = 2; runs.length < total && page <= 5; page++) {
    const more = await gh('GET', `/repos/${ repo }/commits/${ sha }/check-runs?per_page=100&page=${ page }`).catch(() => null);

    if (!Array.isArray(more?.check_runs) || !more.check_runs.length) {
      break;
    }
    runs.push(...more.check_runs);
  }
  const status = await gh('GET', `/repos/${ repo }/commits/${ sha }/status`).catch(() => null);

  for (const st of status?.statuses || []) {
    runs.push({
      id:           `status:${ st.context }`,
      name:         st.context,
      status:       st.state === 'pending' ? 'in_progress' : 'completed',
      conclusion:   ({ success: 'success', failure: 'failure', error: 'failure' } as Record<string, string>)[st.state] || '',
      html_url:     st.target_url || '',
      completed_at: st.updated_at || st.created_at || '',
      started_at:   st.created_at || '',
    });
  }

  return runs;
}

/**
 * What GitHub's pull request page says about it beyond the store: its milestone, and who is asked to
 * review it now. A read of the pull request itself.
 */
export async function prOnGithub(num: number, repo: string): Promise<{ milestone: { title: string; url: string } | null; requested: string[] }> {
  const pull = await gh('GET', `/repos/${ repo }/pulls/${ num }`);

  return {
    milestone: pull?.milestone ? { title: String(pull.milestone.title || ''), url: String(pull.milestone.html_url || '') } : null,
    requested: (pull?.requested_reviewers || []).map((u: Json) => String(u?.login || '')).filter(Boolean),
  };
}

/** Who filed an issue, or null when GitHub names nobody. Throws when the issue cannot be read. */
export async function issueFiler(num: number, repo: string): Promise<{ login: string; url: string } | null> {
  const user = (await gh('GET', `/repos/${ repo }/issues/${ num }`))?.user;

  return user?.login ? { login: String(user.login), url: String(user.html_url || `https://github.com/${ user.login }`) } : null;
}

/**
 * The pull request's events, oldest first: asked to review, marked ready, force-pushed, assigned,
 * milestoned, labeled - GitHub's timeline beside the comments. A dev-api older than 2026-11-26 refuses
 * the read; the view draws without them then.
 */
export async function prEvents(num: number, repo: string): Promise<Json[]> {
  return allPages(`/repos/${ repo }/issues/${ num }/events`);
}

/**
 * Every page of a GitHub list, oldest first as GitHub gives them, up to ten pages (a thousand items):
 * the first page alone lost a long pull request's newest. A page the read refuses or that comes back
 * short is the last; a refused first page throws, as one read does.
 */
async function allPages(path: string, cap = 10): Promise<Json[]> {
  const out: Json[] = [];

  for (let page = 1; page <= cap; page++) {
    const got = page === 1 ? await gh('GET', `${ path }?per_page=100`) : await gh('GET', `${ path }?per_page=100&page=${ page }`).catch(() => null);

    if (!Array.isArray(got)) {
      break;
    }
    out.push(...got);
    if (got.length < 100) {
      break;
    }
  }

  return out;
}

/** Which review each review comment was written in (GitHub's pull_request_review_id), by comment id. A read. */
export async function prReviewIds(num: number, repo: string): Promise<Record<string, number>> {
  const comments = await allPages(`/repos/${ repo }/pulls/${ num }/comments`);

  return Object.fromEntries(comments
    .filter((c: Json) => c?.id && c?.pull_request_review_id)
    .map((c: Json) => [String(c.id), Number(c.pull_request_review_id)]));
}

/** Each review thread on GitHub, resolved or not, by the comment that starts it (dev-api's `/threads`). A read. */
export async function prThreads(num: number, repo: string): Promise<Json[]> {
  return (await api(prPath(repo, num, '/threads')))?.threads || [];
}

/** Re-run every failed workflow run behind a PR's red checks. */
export async function rerunFailedJobs(pr: { repo: string; runs: Json[]; number?: number }): Promise<number> {
  await Promise.all((pr.runs || []).map((run) => rerunFailed(pr.repo, run, pr.number || 0)));

  return (pr.runs || []).length;
}

// ── Agent actions ───────────────────────────────────────────────────────────────────────────

/**
 * The harness's prompts, verbatim.
 *
 * The harness built its project containers so that these were all a skill needed to be told;
 * workspace-tools.ts builds the workspace's pod the same way, so they are the same words here,
 * em dashes and all. `$CLAUDE_HARNESS_API` is set in the pod (the App's env and the seed's
 * settings.json) to the in-cluster API, which answers the same routes.
 */
const API_HINT = '$CLAUDE_HARNESS_API/my-work/pr';

/**
 * The person's words for a shipped prompt this module sends (Edit actions, action-registry.mjs), filled with `vars`;
 * '' when they kept what shipped, or turned it into something this press does not send.
 */
function storedPrompt(id: string, vars: Record<string, string>): string {
  const template = editedTemplate(id, actionsDoc());

  return template ? fillTemplate(template, vars) : '';
}

/** A pull request's placeholders, as the prompts here are filled. */
function prVarsOf(pr: number, repo: string, workspace = ''): Record<string, string> {
  return {
    repo, pr: `#${ pr }`, prNumber: String(pr), prUrl: `https://github.com/${ repo }/pull/${ pr }`, subject: `${ repo } PR #${ pr }`, context: `${ API_HINT }/${ pr }`, contextClause: ` - its context: ${ API_HINT }/${ pr }.`, workspace,
  };
}

export function reviewPrompt(pr: number, repo = DEFAULT_REPO): string {
  // review-prompt.mjs, which dev-api starts automated reviews with too.
  return sharedReviewPrompt(pr, repo);
}

export function fixPrompt(num: number, repo = DEFAULT_REPO): string {
  // review-prompt.mjs, which dev-api starts the fix of an assigned issue with too.
  return sharedFixPrompt(num, repo);
}

/**
 * Whether the work asked for already has a workspace: a new one is asked which Rancher to run on, and
 * one that exists is not. The name as asked, or as dev-api's resolveName would make it (the shared
 * identityLeasedName, so the page never guesses a name dev-api would not make); or, for a review or a
 * fix, a workspace whose identity says it is that work in that repository (step 17), whatever it is
 * called.
 */
async function workspaceThere(request: WorkspaceRequest): Promise<boolean> {
  const rows = await listAllWorkspaces().catch(() => []);
  const names = new Set(rows.map((workspace) => workspace.name));
  const want = identityAsked(request.name, request.context || null);

  if (names.has(request.name) || names.has(identityLeasedName(request.name, request.app || undefined))) {
    return true;
  }

  return (want.kind === 'review' || want.kind === 'fix') && rows.some((workspace) => identityIs(identityOf(workspace), workspace.repo || DEFAULT_REPO, {
    repo: request.repo || DEFAULT_REPO, pr: want.pr, issue: want.issue,
  }));
}

/**
 * What a new workspace is made with: the Rancher the person picks (ranchers.ts), defaulting to the
 * last choice, or - `ask` false, an automation - the last choice with no picker. Nothing for a
 * workspace that is there. Cancelling the picker throws RancherPickCancelled, which aborts the start
 * before anything is made.
 */
async function creationValues(store: Store | undefined, request: WorkspaceRequest, ask: boolean): Promise<{ rancherUrl?: string }> {
  if (!store || await workspaceThere(request)) {
    return {};
  }

  return ask ? defaultRancherValues(store) : lastRancherValues();
}

/** Called with what a start came to, for a caller that is answered only the name or the conversation. */
type HearsLine = (answer: { line?: RoomLine | null }) => void;

/**
 * The workspace this work needs, made if it is not there - by dev-api, which is the one place
 * workspaces are made (workspace-service.ts). `repo` is written into its Installation, and that is
 * the whole of what makes a workspace for another repository work: everything downstream reads it
 * from there, and nothing can infer it, because `pr-1208` says a number and not whose. `onAnswer` hears whether it
 * waits in line.
 */
export async function ensureWorkspace(store: Store, name: string, title = '', repo = DEFAULT_REPO, ask = true, context: WorkspaceRequest['context'] = undefined, more: Pick<WorkspaceRequest, 'role' | 'branch' | 'branchRepo'> = {}, onAnswer: HearsLine = () => {}): Promise<string> {
  const request: WorkspaceRequest = {
    name, title, repo, ...(context ? { context } : {}), ...more,
  };
  const answer = await askWorkspace({ ...request, ...(await creationValues(store, request, ask)) });

  onAnswer(answer);

  // The name dev-api made or found it under (step 17): another repository's workspace of the same
  // number means a name of its own, so the name asked for is not always the one there is.
  return answer.name || name;
}

/**
 * A started conversation, as the page holds one: what dev-api answered, ready to show in a pane. None when its first
 * message waits on agents-api (W5's `deferred`): the workspace's page says that, and there is nothing to open yet.
 */
async function handleOf(answer: WorkspaceAnswer, cli = ''): Promise<ProjectConversation | null> {
  const c = answer.conversation;

  if (!c) {
    return null;
  }

  // The CLI dev-api made it with (Settings' default, when nobody said), over the one the caller assumed.
  return conversationHandle(answer.name, c.id, c.title, c.cli || cli);
}

/**
 * Work started in a workspace: the workspace made if it is not there, and a conversation in it with
 * its first message - found by title and typed into or queued, or registered new. dev-api answers
 * once the conversation exists and carries the rest itself: the pod up and prepared, the pane
 * started, the message seen taken. Nothing here waits for any of that, so a page closed the moment
 * after the button was pressed loses nothing.
 */
async function startWork(store: Store | undefined, request: WorkspaceRequest & { ask?: boolean }): Promise<Started> {
  const { ask = true, ...asked } = request;
  const answer = await askWorkspace({
    ...asked, ...(asked.create === false ? {} : await creationValues(store, asked, ask)),
  });

  return {
    workspace: answer.name, conversation: await handleOf(answer, asked.message?.cli || ''), created: answer.created, reused: !!answer.conversation?.reused, deferred: answer.deferred, ...(answer.line ? { line: answer.line } : {}),
  };
}

/**
 * A conversation to talk in, for a workspace: the one called that if there is one, else the
 * newest it has, else a new one with nothing said to it - so "Ask the agent" opens on something
 * rather than an empty black rectangle, and never mints a new empty conversation in a workspace
 * that has one. Not the review's own by default: a general question does not belong mid-pass.
 */
export async function openConversation(workspace: string): Promise<ProjectConversation | null> {
  return (await startWork(undefined, {
    name: workspace, create: false, message: {
      title: 'Conversation', prompt: '', find: 'any',
    },
  })).conversation;
}

/** What a run's record says until it begins, on the review panel too: true while it waits in line and after. */
const NOT_BEGUN_NOTE = 'It starts by itself once its workspace is ready.';

export interface Started {
  workspace: string;
  /** None yet while its first message waits on agents-api (W5): open the workspace, whose setup says so. */
  conversation: ProjectConversation | null;
  created: boolean;
  /** Its conversation was there already, and was sent the prompt again. */
  reused?: boolean;
  deferred?: boolean;
  /** It waits in line and starts by itself (room.ts): there is nothing running to open yet. */
  line?: RoomLine;
  /**
   * Start fix only: the issue's board status once starting moved it to Working (or found it
   * further along), null when it is on no board with a Working column, and `boardError` when
   * GitHub refused - a token without `project` scope, most often.
   */
  board?: GithubBoardStatus | null;
  boardError?: string;
}

/**
 * The workspace a PR action (review, CI triage) works in: named for the PR, always.
 *
 * It used to fold a PR that closes an issue into that issue's workspace, `issue-<n>`, so a fix
 * and the review of its PR shared one pod. But a review is its own piece of work and reads as its
 * own project - `pr-<n>` - so reviewing #123 makes `pr-123` whether or not it happens to close an
 * issue, rather than reopening the issue's workspace under a name that does not mention the PR.
 */
export function prWorkspaceName(pr: { number: number; issue?: { number: number } | null }): string {
  return `pr-${ pr.number }`;
}

/**
 * Review a PR: the harness's "Review" button. A `Review #<n>` the workspace already has is sent the
 * prompt again - typed in if it is running, resumed with it if it stopped.
 */
export async function startPrReview(store: Store, pr: { number: number; title?: string; issue?: { number: number } | null }, repo = DEFAULT_REPO, inWorkspace = '', prompt = ''): Promise<Started> {
  const started = await startWork(store, {
    name:    inWorkspace || prWorkspaceName(pr),
    title:   pr.title || '',
    repo,
    context: { pr: pr.number, issue: pr.issue?.number || null },
    // `prompt`: the person's words for it (Edit actions), filled in; else what shipped. A docs repository's pull request
    // is reviewed by the docs review skill whatever the code's words are (docs-work.mjs).
    message: {
      title: `Review #${ pr.number }`, prompt: docsWorkPressPrompt('full-review', { repo, pr: pr.number }) || prompt || storedPrompt('full-review', prVarsOf(pr.number, repo, inWorkspace)) || reviewPrompt(pr.number, repo), from: `pr-${ pr.number }-review`,
    },
  });

  if (!started.reused) {
    await setReviewRun(pr.number, 'starting', NOT_BEGUN_NOTE, started.workspace, repo).catch(() => {});
  }

  return started;
}

/**
 * Fix an issue: the harness's "Start fix". A `Fix #<n>` already there is sent the prompt again, so
 * pressing it twice does not leave two panes racing each other over one checkout.
 */
export async function startIssueFix(store: Store, issue: { number: number; title: string }, repo = DEFAULT_REPO, prompt = ''): Promise<Started> {
  // The board says somebody has picked it up: Working, unless it is already past that (see
  // setIssueStatus). Here rather than in one page, because a fix is started from My Work and from
  // the workspace itself, and the board should not depend on which. Asked for
  // first and awaited last, so it costs the button no time; it never fails the fix.
  const boardSoon = setIssueStatus(repo, issue.number).then(
    (board) => ({ board, boardError: '' }),
    (e: Json) => ({ board: null, boardError: e?.message || String(e) }),
  );
  const started = await startWork(store, {
    name:    `issue-${ issue.number }`,
    title:   issue.title || '',
    repo,
    context: { issue: issue.number },
    message: {
      title:  `Fix #${ issue.number }`,
      prompt: prompt || storedPrompt('fix-issue', {
        repo, issue: `#${ issue.number }`, issueNumber: String(issue.number), issueUrl: `https://github.com/${ repo }/issues/${ issue.number }`, subject: `${ repo } issue #${ issue.number }`, title: issue.title || '',
      }) || fixPrompt(issue.number, repo),
      from: `issue-${ issue.number }-fix`,
    },
  });

  return { ...started, ...await boardSoon };
}

/**
 * Write an issue's docs: My Work's "Start doc" (docs-work.mjs). A workspace on the docs repository, named for the issue,
 * with no context: the issue is in another repository, so the workspace is for no number of its own one, and with the
 * developer role, so its stage follows the pull request its branch opens. The issue's board is left as it is: its code
 * moved it. A `Docs #<n>` already there is sent the prompt again, as Start fix's is.
 */
export async function startIssueDocs(store: Store, issue: { number: number; title: string }, repo: string, docsRepo: string, prompt = ''): Promise<Started> {
  const started = await startWork(store, {
    name:    docsWorkName(issue.number, docsRepo),
    title:   issue.title || '',
    repo:    docsRepo,
    role:    'developer',
    message: {
      title:  `Docs #${ issue.number }`,
      prompt: prompt || storedPrompt('doc-issue', {
        repo, issue: `#${ issue.number }`, issueNumber: String(issue.number), issueUrl: `https://github.com/${ repo }/issues/${ issue.number }`, subject: `${ repo } issue #${ issue.number }`, title: issue.title || '', docsSkill: docsWorkSkillFor(repo),
      }) || docsWorkPrompt(issue.number, repo),
      from: `issue-${ issue.number }-doc`,
    },
  });

  return started;
}

/**
 * Run one step of Jira triage on a bug: the harness's "Review", "Reproduce", "Unstick", "Fix".
 *
 * A workspace named for the bug, and a conversation in it running that step's skill; what
 * separates reproducing and fixing from the other two is the tools they attach once they are in
 * it. A second press on the same step sends the prompt to the conversation already doing it.
 */
export async function startJiraTriage(store: Store, bug: { key: string; summary?: string; status?: string }, action: string, repo = DEFAULT_REPO, prompt = ''): Promise<Started> {
  const step = TRIAGE_ACTIONS[action];

  if (!step) {
    throw new Error(`"${ action }" is not a triage step.`);
  }
  const key = bug.key.toUpperCase();
  // The role - which nav group it is in - is written on every run rather than at create: the same
  // workspace is a review this morning and a reproduction this afternoon. See roleForStep.
  const started = await startWork(store, {
    name:    jiraWorkspaceName(key),
    title:   bug.summary || key,
    repo,
    // What the workspace is for, which its labels say (step 17) whatever its name.
    context: { bug: key },
    role:    roleForStep(action),
    message: {
      title: `${ step.label } ${ key }`, prompt: prompt || storedPrompt(`jira-${ action }`, { bug: key, bugContext: `$CLAUDE_HARNESS_API/my-work/jira/${ key }`, subject: key, title: bug.summary || key, repo }) || jiraPrompt(key, action), from: `${ key.toLowerCase() }-${ action }`,
    },
  });

  if (!started.reused) {
    // Started, so the queue's row can say so before the pane has drawn anything. The skill reports
    // its own states over the same route from then on.
    await api(`/my-work/jira/${ key }/run/${ action }`, {
      method:  'POST',
      headers: { 'content-type': 'application/json' },
      body:    JSON.stringify({ state: 'starting', workspace: started.workspace, note: started.line ? NOT_BEGUN_NOTE : `${ step.label } started from My Work` }),
    }).catch(() => {});
  }

  return started;
}

/**
 * What the step is told, in prose rather than as `/my-jira-bug-…` - see reviewPrompt: a leading
 * slash is swallowed as an unknown CLI command when this is typed into a running pane.
 */
export function jiraPrompt(key: string, action: string): string {
  const step = TRIAGE_ACTIONS[action];
  const api = `$CLAUDE_HARNESS_API/my-work/jira/${ key }`;

  return `Use the ${ step.skill } skill on ${ key }. The ticket, its comments and its attachments: ${ api }/detail. `
    + `File what you conclude for a person to approve with POST ${ api }/recommendation, and report where you are with POST ${ api }/run/${ action }.`;
}

export function alertWorkspaceName(group: { packages: string[]; slug: string }): string {
  const pkg = (group.packages[0] || group.slug).replace(/^@/, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();

  return `dependabot-${ pkg }`.replace(/-+$/, '').slice(0, 40);
}

/** An advisory and its open alerts in a line: what the fix of it is told it is about (the `advisory` placeholder). */
export function advisoryOf(group: Json): string {
  const alertList = (group?.alerts || []).map((a: Json) => `#${ a.number } ${ a.packageName } in ${ a.manifest }`).join('; ');

  return `${ JSON.stringify(group?.title || '') } — ${ (group?.alerts || []).length } open alert(s): ${ alertList }`;
}

/**
 * Fix a Dependabot advisory: the harness's "Start fix" on an alert group. The skill is named in prose: a leading
 * `/my-dependabot-fix` typed into a running pane is swallowed as an unknown CLI command (see reviewPrompt).
 */
export async function startAlertFix(store: Store, group: Json, repo = DEFAULT_REPO, prompt = ''): Promise<Started> {
  const alertPrompt = prompt || storedPrompt('alert-fix', { repo, advisory: advisoryOf(group), subject: group?.title || '' }) || `Use the my-dependabot-fix skill on ${ advisoryOf(group) }. The advisories: $CLAUDE_HARNESS_API/my-work/dependabot.`;
  const started = await startWork(store, {
    name:    alertWorkspaceName(group),
    repo,
    message: { title: `Fix ${ group.packages[0] || group.slug }`, prompt: alertPrompt, from: `alert-${ group.slug || group.packages?.[0] || '' }-fix` },
  });

  return started;
}

/** Review a Dependabot PR: the harness's merge checklist, ending in MERGE or STOP. The skill named in prose, as above. */
export async function startDependabotReview(store: Store, pr: { number: number }, repo = DEFAULT_REPO, prompt = ''): Promise<Started> {
  const reviewText = prompt || storedPrompt('bot-review', { ...prVarsOf(pr.number, repo), bump: `$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ pr.number }/review-context` }) || `Use the my-dependabot-review skill to review ${ repo } PR #${ pr.number } — a dependabot bump. Its full context: curl -s "$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ pr.number }/review-context". Finish with MERGE or STOP alone on the last line.`;
  const title = `Dependabot review #${ pr.number }`;
  const started = await startWork(store, {
    name:    `pr-${ pr.number }`,
    repo,
    context: { pr: pr.number },
    message: { title, prompt: reviewText, from: `dependabot-pr-${ pr.number }-review` },
  });

  // The title too: a review whose first message waits on agents-api (W5) has no conversation yet, and is found by it.
  await api(`/my-work/dependabot/reviews/${ pr.number }`, {
    method: 'PUT',
    body:   JSON.stringify({
      workspace: started.workspace, conversation: started.conversation?.id || '', title, state: started.reused ? 'running' : 'starting', verdict: null, reason: '', startedAt: new Date().toISOString(),
    }),
  }).catch(() => {});

  return started;
}

/**
 * Where the person's own work on a pull request goes, when it is theirs (own-pr-workspace.mjs): its fix workspace
 * when its branch is `issue-<n>`, else a developer workspace on its branch. null for somebody else's, or when its
 * branch cannot be read - the caller keeps its review workspace then.
 */
export async function ownPrRequest(pr: { number: number }, repo = DEFAULT_REPO): Promise<(Pick<WorkspaceRequest, 'name' | 'context' | 'role' | 'branch' | 'branchRepo'>) | null> {
  const [item, me] = await Promise.all([readGithubItem(repo, pr.number).catch(() => null), githubLogin().catch(() => '')]);

  return ownPrPlaceOf(item, me);
}

/** Triage red CI: the first step of the harness's smart rerun, as a conversation of its own each time. */
export async function startCiTriage(store: Store, pr: { number: number; title?: string; issue?: { number: number } | null }, repo = DEFAULT_REPO, inWorkspace = '', template = '', vars: Record<string, string> = {}): Promise<Started> {
  // Never on a docs pull request, whatever offered it (action-applies.mjs fix-ci): the CI skills build the dashboard and
  // commit without the sign-off its checks require. Its failed checks are run again instead.
  if (docsWorkCodeRepoOf(repo)) {
    throw new Error(`Fix checks does not run on ${ repo } pull requests: re-run their failed checks instead.`);
  }
  const failures = await ciFailures(pr.number, repo).catch(() => ({ checks: [] }));
  const details = (failures.checks || []).slice(0, 6).map((c: Json) => `- ${ c.name }: ${ c.conclusion }${ c.title ? ` - ${ c.title }` : '' }${ c.summary ? `\n  ${ c.summary.slice(0, 300) }` : '' } (${ c.url })`).join('\n');
  const read = details || '(read them from $CLAUDE_HARNESS_API/my-work/pr/' + pr.number + '/ci)';
  const words = template || editedTemplate('fix-ci', actionsDoc());
  // The person's own pull request is fixed where their work on it is, not in a review of it (own-pr-workspace.mjs).
  const own = inWorkspace ? null : await ownPrRequest(pr, repo);
  const started = await startWork(store, {
    name:    inWorkspace || own?.name || prWorkspaceName(pr),
    title:   pr.title || '',
    repo,
    ...(own ? { context: own.context, ...(own.role ? { role: own.role } : {}), branch: own.branch, branchRepo: own.branchRepo } : { context: { pr: pr.number, issue: pr.issue?.number || null } }),
    message: {
      title:  `CI #${ pr.number }`,
      find:   'none',
      from:   `pr-${ pr.number }-ci-triage`,
      // Named in prose, not as `/my-ci-triage`: a pane's claude answers "Unknown command" to a
      // `/<skill>` it has no registered command for, and the prompt never reaches the model. Same for
      // the my-ci-fix reference below. See workspace-rail's skillTemplate.
      // `template`: the person's words for it (Edit actions), with the failing checks read here put in.
      prompt: words ? fillTemplate(words, { ...prVarsOf(pr.number, repo, inWorkspace), ...vars, failures: read }) : `Use the my-ci-triage skill. ${ repo } PR #${ pr.number } is red. The failing checks:\n\n${ read }\n\nDecide whether this PR's own change caused them. If they are ours, fix them with the my-ci-fix skill, verify, commit and push; if not, re-run the failed jobs with gh. Finish with OURS or FLAKE alone on the last line.`,
    },
  });

  return started;
}

/**
 * What a discussion opened quietly says where the visible one said "anything after this sentence
 * is their question": the person's messages arrive on their own, after this, as the conversation.
 */
const QUIET_OPENER = ' The user\'s messages in this conversation are their side of it: answer what they say, and do not repeat this context back to them.';

/** A discussion's opening, marked as context the dashboard gave rather than words the person typed. */
export function quietContext(text: string): string {
  return `Context for this conversation, set by the dashboard it was opened from - the user did not type this and does not see it. ${ text }`;
}

/**
 * The opening prompt of a discussion about one pending comment: the harness's, with this API in it.
 *
 * Typed to the four fields it reads, so a caller that has a note rather than a comment can pass one.
 *
 * It took a whole `LocalComment`, and one caller had a note rather than a comment - so that call
 * site cast with `as never`, and the cast silenced the argument check as well as the shape check.
 * Its arguments were the wrong way round: the comment went in as `num` and the pull request number
 * went in as `comment`. Every Discuss on every review card sent the agent "pending review comment
 * #undefined on rancher/dashboard PR #[object Object] - a PR-level comment: \"undefined\"", with a
 * `curl` for PR `[object Object]` and a `PUT` to `comments/undefined`. Nothing it was told was
 * true, and the type that would have said so had been cast away.
 *
 * A `Pick` rather than the whole interface is what lets the cast go, which is the part that
 * matters: the other two callers were always correct, so it was never the order that was fragile.
 */
export function discussPrompt(
  num: number,
  comment: Pick<LocalComment, 'id' | 'body' | 'path' | 'line'> & { author?: string },
  message: string,
  repo = DEFAULT_REPO,
  /**
   * Where this comment actually lives, because the agent is told how to change it.
   *
   * `'local'` is a finding in dev-api's own store, which the agent can edit and drop over the
   * harness API - the routes below. `'github'` is a reply of yours drafted in an unsubmitted
   * GitHub review, and the harness API does not hold it: the same `PUT` would 404 on an id that
   * store has never seen, and - far worse - the `DELETE` would match nothing, delete nothing and
   * answer `{"ok":true}`, so the agent would tell you it had dropped a draft that is still on
   * GitHub for you to submit. An agent that reports work it did not do is the one failure here
   * that costs more than doing nothing, so a GitHub comment is given no write routes at all and
   * told plainly to hand the wording back.
   */
  lives: 'local' | 'github' | 'draft' | 'thread' = 'local',
  /** Given as hidden context rather than said as the first message: see stageSessionContext. */
  quiet = false,
): string {
  const oneline = String(comment.body).replace(/\s+/g, ' ').slice(0, 400);
  const where = comment.path ? `file ${ comment.path }${ comment.line ? `, line ${ comment.line }` : '' }` : 'a PR-level comment';
  const opener = quiet
    ? QUIET_OPENER
    : message
      ? ` The user's opening message about it: "${ message.replace(/\s+/g, ' ').slice(0, 600) }" — address that directly first.`
      : ' Anything after this sentence is their question — answer that; if there is nothing there, start with your read of the code in question and whether the comment holds up.';
  const apiHint = API_HINT;
  const subject = lives === 'thread'
    ? `a review thread already on GitHub, started by ${ comment.author ? `@${ comment.author }` : 'someone' } (GitHub comment #${ comment.id })`
    : lives === 'github'
    ? `the user's own unsubmitted reply (GitHub review comment #${ comment.id })`
    : lives === 'draft'
      ? `reply draft #${ comment.id }, an unposted answer drafted into a review thread for the user to send`
      : `pending review comment #${ comment.id }`;
  /*
   * A drafted reply is in the harness API's own store (reply-drafts), so unlike a GitHub draft
   * the agent can rewrite it - and must not post it: sending is the person's, from the panel.
   *
   * A thread already on GitHub is the reviewers' as much as the user's: it can be talked over -
   * whether it holds up, what answering it would take - and the answer is the user's to post.
   */
  const ending = lives === 'thread'
    ? ` The whole thread: curl -s ${ apiHint }/${ num }/threads. It is posted and partly somebody else's, so do not edit, resolve or reply to it yourself. When the user settles on what to say, give them the reply in a fenced block to post with Reply on that thread.`
    : lives === 'draft'
    ? ` The draft and the thread it answers: curl -s ${ apiHint }/${ num }/reply-drafts and curl -s ${ apiHint }/${ num }/threads. When the user settles on improved wording, update the draft: curl -s -X PUT ${ apiHint }/${ num }/reply-drafts/${ comment.id } -H 'Content-Type: application/json' -d '{"body":"<new text>"}'. If they decide to drop it: curl -s -X DELETE ${ apiHint }/${ num }/reply-drafts/${ comment.id }. Never post it or any other reply to GitHub yourself — the user sends it from the panel.`
    : lives === 'github'
    ? ` This comment is a draft in the user's unsubmitted review on GitHub, not in the harness API, so you cannot change or delete it yourself and must not try — there is no route that would work, and the delete route for harness findings answers "ok" without deleting anything of GitHub's. When the user settles on improved wording, give them the final text in a fenced block and tell them to paste it into Edit on that reply.`
    : ` When the user settles on improved wording, update the comment: curl -s -X PUT ${ apiHint }/${ num }/comments/${ comment.id } -H 'Content-Type: application/json' -d '{"body":"<new text>"}'. If they decide to drop it: curl -s -X DELETE ${ apiHint }/${ num }/comments/${ comment.id }.`;

  const said = `The user wants to discuss ${ subject } on ${ repo } PR #${ num } — ${ where }: "${ oneline }". Fetch the PR for context with: curl -s ${ apiHint }/${ num } (find the relevant hunk in files[].patch${ comment.path ? ` for ${ comment.path }` : '' }).${ opener } Keep responses conversational and concise — this is a live discussion.${ ending }`;

  return quiet ? quietContext(said) : said;
}

/** The opening prompt of a discussion about some lines, with no comment filed. */
export function linesPrompt(num: number, lines: { path: string; line: number; startLine: number | null; side: string; code?: string }, message: string, repo = DEFAULT_REPO, quiet = false): string {
  const range = lines.startLine ? `lines ${ lines.startLine }-${ lines.line }` : `line ${ lines.line }`;
  const apiHint = API_HINT;
  const code = (lines.code || '').slice(0, 4000);
  const opener = quiet
    ? QUIET_OPENER
    : message
      ? ` Their opening message: "${ message.replace(/\s+/g, ' ').slice(0, 600) }" — address it directly.`
      : ' Anything after this sentence is their question — answer that; if there is nothing there, start with your read of that code.';
  const said = `The user is reviewing ${ repo } PR #${ num } and wants to discuss ${ lines.path } ${ range } (${ lines.side } side of the diff). Fetch the PR with: curl -s ${ apiHint }/${ num } and find that file in files[].patch for context.${ code ? ` The selected lines are:\n\n${ code }\n` : '' }${ opener } Keep it conversational. Do NOT file a review comment unless the user asks; if they do, run: curl -s -X POST ${ apiHint }/${ num }/comments -H 'Content-Type: application/json' -d '{"path":"${ lines.path }","line":${ lines.line }${ lines.startLine ? `,"startLine":${ lines.startLine }` : '' },"side":"${ lines.side }","body":"<comment>"}'`;

  return quiet ? quietContext(said) : said;
}

/**
 * The opening prompt of a discussion about the conclusion a triage step reached.
 *
 * The conclusion was read-only, then editable by hand (`amendJiraRecommendation`), and neither
 * covers the case that actually comes up: it is nearly right, and what is wrong about it is a
 * thing the agent knows and the person does not - which version it reproduced on, what the
 * reporter's log actually said. That is a conversation, not a textarea.
 *
 * So the agent is told what it concluded and given the route that corrects it. The two halves
 * then compose: talk it through, let the agent put the proposal right, and "Fill the form in
 * with it" picks up the corrected text. Nothing here may touch the ticket - the approval step is
 * the one the process requires, and an agent that commented during a discussion about whether to
 * comment is the crossover the runbook forbids.
 */
export function conclusionPrompt(key: string, rec: { action?: string; reason?: string; comment?: string } | null, message: string, quiet = false): string {
  const api = `$CLAUDE_HARNESS_API/my-work/jira/${ key }`;
  const flat = (text: string, cap: number) => String(text || '').replace(/\s+/g, ' ').slice(0, cap);
  const opener = quiet
    ? QUIET_OPENER
    : message
      ? ` The user's opening message about it: "${ flat(message, 600) }" - address that directly first.`
      : ' Anything after this sentence is their question - answer that; if there is nothing there, start with the part of your conclusion you are least sure of.';
  const said = [
    `The user wants to discuss the conclusion a triage step reached about ${ key }, which is pending their approval.`,
    rec?.action ? ` It proposes: ${ flat(rec.action, 120) }.` : '',
    rec?.reason ? ` Its conclusion, which Apply posts to the ticket verbatim as the comment the reporter reads: "${ flat(rec.reason, 1200) }".` : '',
    ` Read the ticket for context with: curl -s ${ api }/detail`,
    `, and the proposal as stored with: curl -s ${ api }/recommendation.`,
    opener,
    ' Keep it conversational and concise - this is a live discussion, and nothing said here reaches the reporter.',
    ` When the user settles on better wording, correct the proposal in place: curl -s -X PUT ${ api }/recommendation -H 'Content-Type: application/json' -d '{"reason":"<the conclusion, written for the reporter>"}'. It is posted word for word, so keep anything only the user needs in this conversation.`,
    ' That amends the proposal and nothing else - the person still presses Apply, which is what writes to the ticket.',
    ` Do NOT move ${ key }, comment on it, or POST a new recommendation yourself.`,
  ].join('');

  return quiet ? quietContext(said) : said;
}

/**
 * A discussion: a conversation in the workspace that knows what it is about, the pod made ready.
 *
 * `context` is what the agent is told - the comment, the lines, the routes it may use - and it is
 * given quietly (stageSessionContext), so the chat opens on nothing but what the person says.
 * `message` is the person's own first words when they typed some before it opened; it is queued
 * as the opening prompt and is all the chat shows of the start. With no message the conversation
 * waits for one, and the context goes with it. `onAnswer` hears whether it waits in line.
 */
export async function startDiscussion(workspace: string, title: string, context: string, from: ConversationOrigin = '', message = '', onAnswer: HearsLine = () => {}): Promise<ProjectConversation | null> {
  const started = await startWork(undefined, {
    name: workspace, create: false, message: {
      title, prompt: message.trim(), context, from, find: 'none',
    },
  });

  onAnswer(started);

  return started.conversation;
}

/**
 * The workspace made ready for whatever a person types, as its page opens: the same preparation
 * an action gets, unless the workspace's stamp says it has had it.
 */
export async function prepareWorkspace(workspace: string): Promise<void> {
  await prepareWorkspaceNow(workspace);
}

/**
 * End a review: the conversation and every process in it, and the run marked cancelled so the
 * panel stops waiting. The comments it filed stay.
 */
export async function cancelReview(num: number, workspace: string, conversationId: string | null, repo = DEFAULT_REPO): Promise<ReviewRun> {
  if (conversationId) {
    await endConversation(workspace, conversationId).catch(() => {});
  }

  return setReviewRun(num, 'cancelled', 'Cancelled - the agent and its subagents were stopped', workspace, repo);
}

// ── Verdicts, read off a pane ───────────────────────────────────────────────────────────────

function cleanPaneLine(line: string): string {
  return line
    .replace(/[─-╿]/g, ' ')
    .replace(/^[\s>·*⏺●✻✽◯◉⎿→←]+/, '')
    .replace(/\s+$/, '')
    .trim();
}

export function verdictFromPane(pane: string, words: string[] = ['MERGE', 'STOP']): { verdict: string | null; reason: string } {
  const all = pane.split('\n').map(cleanPaneLine);
  const verdictRe = new RegExp(`^(${ words.join('|') })[.!]?$`);
  const furniture = (t: string) => /^(esc to interrupt|\? for shortcuts|bypass permissions|\/my-|Churned for|Cooked for|✻|●|Try ")/i.test(t);
  const listItem = (t: string) => /^\d+\.\s/.test(t) || /^#{1,6}\s/.test(t) || /^[-*]\s/.test(t);

  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i].match(verdictRe);

    if (!m) {
      continue;
    }

    let j = i - 1;
    const skippable = (t: string) => !t || furniture(t) || verdictRe.test(t);

    while (j >= 0 && skippable(all[j])) {
      j--;
    }

    const para: string[] = [];

    for (; j >= 0; j--) {
      const text = all[j];

      if (!text || furniture(text) || verdictRe.test(text)) {
        break;
      }
      para.unshift(text);
      if (listItem(text)) {
        break;
      }
    }

    return { verdict: m[1].toLowerCase(), reason: para.join(' ').replace(/\s+/g, ' ').trim().slice(0, 500) };
  }

  return { verdict: null, reason: '' };
}

const BUSY_RE = /esc to interrupt|Interrupt ·|tokens · esc|⏳|Thinking…|Working…/i;

export interface BotReview {
  pr: number;
  workspace: string;
  conversation: string;
  title?: string;
  state: 'starting' | 'running' | 'done' | 'ended';
  verdict: 'merge' | 'stop' | null;
  reason: string;
  startedAt: string;
  updatedAt: string;
}

export async function dependabotReviews(): Promise<Record<string, BotReview>> {
  return (await api('/my-work/dependabot/reviews'))?.reviews || {};
}

export async function closeDependabotReview(num: number): Promise<void> {
  await api(`/my-work/dependabot/reviews/${ num }`, { method: 'DELETE' });
}

/** Read one bot review's pane and record what it says. */
export async function refreshDependabotReview(review: BotReview, attach: Attachment): Promise<BotReview> {
  // The agent pod's pane: conversations run there, not in the workspace (DD §0.5).
  const pane = await sessionPane(attach.id, 80).catch(() => ({ text: '', running: false }));
  const { verdict, reason } = verdictFromPane(pane.text);
  const busy = BUSY_RE.test(pane.text);
  const state: BotReview['state'] = verdict ? 'done' : (pane.running ? (busy ? 'running' : 'ended') : review.state);
  const next = {
    ...review, state, verdict: (verdict as BotReview['verdict']) || review.verdict, reason: reason || review.reason,
  };

  if (next.state !== review.state || next.verdict !== review.verdict) {
    await api(`/my-work/dependabot/reviews/${ review.pr }`, { method: 'PUT', body: JSON.stringify(next) }).catch(() => {});
  }

  return next;
}

export async function dependabotData(repo = DEFAULT_REPO): Promise<Json> {
  return api(`/my-work/dependabot?repo=${ encodeURIComponent(repo) }`);
}

export { listConversations };

