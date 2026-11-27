/**
 * What My Work, Focus and the pull request pages know of GitHub, and the changes they make to it.
 *
 * From dev-api, not from GitHub. Until step B4b of the data-model refactor this file asked
 * api.github.com itself with the person's own token - the queue's five searches, the board
 * statuses, the pickers, a description before a box in it was ticked - beside dev-api asking the same
 * questions with the same person's token on clocks of its own. Since B4b every read is dev-api's
 * (through external-services-api, which holds the token): the queue is the events poll's answer,
 * pushed when it moves (GET /my-work/queue), and everything else is a route of dev-api's with a cache
 * its use allows. Every change was already dev-api's (github-store.ts, writeGithub). The page holds
 * the token on Settings and nowhere else; tests/refactor-stepB4b.test.mjs fails on a direct call.
 */
import { DEV_API, devFetch } from './api';
import {
  itemOfPath, writeGithub, markReady, readGithubItem, setBoardStatus
} from './github-store';
import { watch } from './events';
import {
  MY_WORK_QUEUE_PATH, queueStanding, queueTrouble, workOfQueue, scopeWork
} from './my-work-standing.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** One of dev-api's GitHub reads: its JSON, or the error with the status devFetch carries. */
function devApi(path: string): Promise<Json> {
  return devFetch(`${ DEV_API }${ path }`);
}

/**
 * The repository whose collaborators the login pickers offer first.
 *
 * Its own constant rather than `DEFAULT_REPO` from reviews.ts, which imports this file - taking it
 * from there would close a cycle.
 */
const POOL_REPO = 'rancher/dashboard';

/**
 * The checks on the head commit.
 *
 * `state` is GitHub's own rollup - SUCCESS, PENDING, FAILURE, ERROR - which is what the tick or
 * the cross is. The counts are worked out here rather than asked for, because GitHub counts check
 * runs by *status* (queued, in progress, completed) and what a person wants to know is how many
 * came back red, which is a conclusion. A run with no conclusion has not finished, so it is
 * pending; a status context has no conclusion at all and reports a state instead.
 */
export interface GithubChecks {
  state: string;
  failing: number;
  pending: number;
  total: number;
}

/** What a Rerun needs: the workflow runs behind the failing checks. */
export interface GithubRun {
  id: number;
  url: string;
}

export interface GithubPr {
  /** Unique across both lists and across repositories, which the number alone is not. */
  key: string;
  number: number;
  url: string;
  title: string;
  repo: string;
  /** The PR author's GitHub login, for the reviewer table where the PR is somebody else's. */
  author: string;
  draft: boolean;
  /** Whether the review the PR is waiting on has been given, from GitHub's own decision. */
  approved: boolean;
  /**
   * GitHub's own decision, unreduced: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or ''.
   *
   * `approved` is this flattened to a boolean, which cannot tell "nobody has decided" from "the
   * change was asked for and not yet given" - and the difference is whether a pull request is
   * blocked on the reader. The queue needs the second one; see `reviewing-pushed`.
   */
  reviewDecision: string;
  /** The issue this closes, where the PR says so. Null is the ordinary case, not an error. */
  issue: { number: number; url: string } | null;
  /**
   * How big the change is, which the search that built the queue already knows.
   *
   * Here so a card wanting the fact strip does not read the pull request for three integers it
   * has already been told. Null only if GitHub did not answer with them.
   */
  stat: { files: number; added: number; removed: number } | null;
  checks: GithubChecks | null;
  /** The failing workflow runs, which is what Rerun acts on. Empty when nothing is red. */
  runs: GithubRun[];
  /** When it was opened, for age. */
  createdAt: string;
  updatedAt: string;
  /** When its head commit was pushed, for "has it changed since I reviewed" without counting comments as changes. '' if unknown. */
  pushedAt: string;
  /** When you last reviewed it, for the list of things waiting on you. '' when you never have. */
  reviewedAt: string;
  /** Who has been asked for a review: logins, and team names for a team request. */
  reviewers: string[];
  /** The description, as much of it as matters for telling whether there is one. */
  body: string;
  /**
   * Whether GitHub is currently asking *you* for a review (the `user-review-requested:@me`
   * search - you by name, not a team you happen to be in; see SEARCHES).
   * True the first time you are added, and again when a reviewer re-requests you after changes -
   * so it is the strongest "this wants me now" signal the list has. A PR you reviewed and are
   * only waiting on is false.
   */
  reviewRequested: boolean;
  /** The last comment on it, which is the other clock a person watches. */
  commentedAt: string;
}

/** One issue assigned to you, which is the other half of what a person comes to My Work for. */
/** Where an issue sits on its GitHub project board: the board's "Status" single-select field. */
export interface GithubBoardStatus {
  name: string;
  /**
   * Whether setIssueStatus moved it, on its answer only: false when the issue was already in
   * that column or past it, and the status is the one it already had.
   */
  changed?: boolean;
  /** The board's own colour for that column: GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK or PURPLE. */
  color: string;
  project: string;
  url: string;
}

export interface GithubIssue {
  key: string;
  number: number;
  url: string;
  title: string;
  repo: string;
  /** The labels, which is what the harness calls Area. */
  labels: string[];
  createdAt: string;
  /** The milestone's title, or '' for an issue on none. */
  milestone: string;
  /** Its page on GitHub, so the column can be a link where there is one. */
  milestoneUrl: string;
  /** When the milestone is due, or '' - a title alone does not say whether it has passed. */
  milestoneDue: string;
  /**
   * When this issue became yours, from the timeline's last ASSIGNED_EVENT naming you.
   *
   * '' when nothing says: an issue older than GitHub's timeline, or one assigned by a route
   * that logs no event. Distinct from a date, so a column can draw an em dash rather than
   * claim an issue was assigned at the epoch.
   */
  assignedAt: string;
  /** OPEN or CLOSED, where it was asked for. Absent from the assigned search, which is open-only. */
  state?: string;
  /** Null when the issue is on no board - or when the token cannot read boards; see GithubWork. */
  projectStatus: GithubBoardStatus | null;
  /** How much has been said on it, which is the cheapest signal of whether it is well specified. */
  comments?: number;
}

/**
 * One Dependabot advisory, with every alert it raised folded into it.
 *
 * GitHub reports an alert per package per manifest, so one advisory about a transitive
 * dependency arrives three times for a repository with three lockfiles. What a person acts on is
 * the advisory, and how many files it touches is a number on it rather than three rows.
 */
export interface GithubAlert {
  key: string;
  severity: string;
  summary: string;
  ghsa: string;
  cve: string;
  packages: string[];
  url: string;
  /** How many alerts, and how many distinct manifests they are in. */
  alerts: number;
  files: number;
  /** The version that fixes it, or '' when there is not one yet. */
  patched: string;
}

export interface GithubWork {
  login: string;
  /**
   * Why every issue came back without a board status, when that is the reason. Reading a
   * board's fields needs the read:project scope, which a token scoped for repositories alone
   * does not have - and that is a missing scope, not an empty board.
   */
  projectStatusError: string;
  /** Waiting on you: review requested, or reviewed by you and still open. */
  reviewing: GithubPr[];
  mine: GithubPr[];
  issues: GithubIssue[];
  /** Open issues in this repository that nobody has taken. The pool to pick the next one from. */
  unassigned: GithubIssue[];
  /** Why the pool could not be read, when it could not: an empty pool and an unread one differ. */
  unassignedError?: string;
}

/**
 * How My Work's queue stands, beside its sections: `fresh`, `stale` (drawn under `note`), `setup`
 * (no token yet) or `unavailable` (nothing to draw, and `note` says why). See my-work-standing.mjs.
 */
export interface QueueStanding {
  state: 'fresh' | 'stale' | 'setup' | 'unavailable';
  note: string;
}

/** The queue as a page draws it: the sections, how they stand, and dev-api's whole answer. */
export interface GithubQueue {
  work: GithubWork | null;
  standing: QueueStanding;
  /** What each of the four searches said it held, for comparing with GitHub. */
  counts: Record<string, number>;
  /** When dev-api's poll last answered, or '' when it never has. */
  checkedAt: string;
}

/** dev-api's answer, or why there is none, as the page draws it. */
function queueOf(answer: Json, error?: unknown): GithubQueue {
  if (error) {
    return {
      work: null, standing: { state: 'unavailable', note: queueTrouble(error) }, counts: {}, checkedAt: '',
    };
  }
  const standing = queueStanding(answer) as QueueStanding;
  // Nothing to draw: not readable, or never read for want of a token - neither is an empty queue.
  const none = standing.state === 'unavailable' || (standing.state === 'setup' && !answer?.checkedAt);

  return {
    work:      none ? null : workOfQueue(answer) as GithubWork,
    standing,
    counts:    answer?.counts || {},
    checkedAt: String(answer?.checkedAt || ''),
  };
}

/**
 * My Work's GitHub queue, from dev-api (GET /my-work/queue): one read, every section. Never throws -
 * a queue that cannot be had is `unavailable` with the reason (a dev-api older than this page answers
 * 404), so no caller can mistake it for an empty one.
 */
export async function readMyWorkQueue(): Promise<GithubQueue> {
  try {
    return queueOf(await devApi(MY_WORK_QUEUE_PATH));
  } catch (e) {
    return queueOf(null, e);
  }
}

/** Ask dev-api to read GitHub for the queue now - a page's Refresh - and answer it. */
export async function refreshMyWorkQueue(): Promise<GithubQueue> {
  try {
    return queueOf(await devFetch(`${ DEV_API }${ MY_WORK_QUEUE_PATH }/refresh`, { method: 'POST', timeoutMs: 120_000 }));
  } catch (e) {
    return queueOf(null, e);
  }
}

/**
 * Hear the queue each time dev-api's poll moves it, pushed on the page's event socket. The first
 * read and anything that fails are the caller's, by `readMyWorkQueue`: a push carries only answers.
 */
export function watchMyWorkQueue(onQueue: (queue: GithubQueue) => void): () => void {
  return watch(MY_WORK_QUEUE_PATH, (value: Json) => onQueue(queueOf(value)), { every: 60_000 });
}

/**
 * The work as Focus draws it: the queue, narrowed to the repositories its config names (`repos`, and
 * not `without`). Null with the queue's standing when there is nothing to draw.
 */
export function scopedWork(queue: GithubQueue, repos?: string[], without?: string[]): GithubWork | null {
  return queue.work ? scopeWork(queue.work, repos, without) as GithubWork : null;
}

/**
 * Move an issue's board Status forward to the first of `wanted` its board offers, and answer the
 * status it ends up with (`changed` says whether this moved it), or null for an issue on no board
 * with such a column. Made by dev-api (POST /github/write, `set-issue-status`) since step B4b, as
 * every other change is; a token without the `project` scope makes it throw, and the caller decides
 * what that costs (startIssueFix: nothing, the fix still starts, and the error is handed back).
 */
export async function setIssueStatus(repo: string, number: number, wanted: string[] = ['working', 'in progress']): Promise<GithubBoardStatus | null> {
  return setBoardStatus(repo, number, wanted);
}

/**
 * Ask GitHub to run the failed jobs again.
 *
 * `rerun-failed-jobs` rather than `rerun`, which is the difference between running the two that
 * went red and running all fifty again. It is a REST call because there is no mutation for it,
 * and it answers 201 with no body.
 */
export async function rerunFailed(repo: string, run: GithubRun, pr = 0): Promise<void> {
  // Through dev-api, which reads the pull request's checks again as they start rather than when the
  // clock next looks.
  await writeGithub('POST', `/repos/${ repo }/actions/runs/${ run.id }/rerun-failed-jobs`, undefined, pr > 0 ? { repo, number: pr } : null);
}

/**
 * The queue's sections, scoped as `repos` and `without` say - what the page's own searches answered
 * before step B4b. Throws the reason when the queue cannot be had, as those searches did.
 */
export async function myWork(repos?: string[], without?: string[]): Promise<GithubWork> {
  const queue = await readMyWorkQueue();
  const work = scopedWork(queue, repos, without);

  if (!work) {
    throw new Error(queue.standing.note);
  }

  return work;
}

// ── One pull request, and the rest of GitHub ───────────────────────────────────────────────

/**
 * A change to GitHub, which is dev-api's to make: it puts GitHub's answer on its store at once and
 * pushes it. See github-store.ts, writeGithub. Every write here goes this way; there is no read.
 */
async function rest(method: string, path: string, body?: unknown): Promise<Json> {
  return (await writeGithub(method, path, body, itemOfPath(path))) || {};
}

/**
 * One GitHub read made live by dev-api for this page (GET /github/read): a pull request, its files,
 * a commit's check runs or status - the few a review or a merge needs as GitHub has them this moment.
 * GitHub's answer, or its refusal thrown.
 */
export function githubReadNow(path: string): Promise<Json> {
  return devApi(`/github/read?path=${ encodeURIComponent(path) }`);
}

/** Put the issue in your name, which is what taking a piece of work means to everybody else. */
export async function assignToMe(repo: string, issue: number, login: string): Promise<void> {
  await rest('POST', `/repos/${ repo }/issues/${ issue }/assignees`, { assignees: [login] });
}

/**
 * Ask people to review it.
 *
 * This used to be left to GitHub's own UI on purpose. It is here now because "nobody has been
 * asked" turned out to be the state a pull request of yours dies in most quietly, and a card that
 * can name the people who already know the change but cannot ask them is a card that has done
 * the hard half and left the easy one.
 *
 * A login that is not a collaborator is refused by GitHub for the whole call, so each is sent on
 * its own and what failed is reported by name rather than losing the ones that would have worked.
 */
/**
 * Everyone this repository could be asked to review, for the picker beside the suggestions.
 *
 * The suggestions are people who have already touched the pull request - commented on the
 * diff, reviewed it before, been asked on another of yours. That is a good list and it is
 * empty on exactly the pull request that needs it most: a new one nobody has looked at yet,
 * where there is nobody to suggest and, until now, no way to name anybody either.
 *
 * Collaborators with push are the right pool: GitHub refuses a review request from anyone
 * without it, so offering a name that cannot be asked would be offering an error. One page of
 * a hundred, which is every team this is used by; a repository larger than that still takes a
 * typed name, because the field is free text and this only fills the suggestions under it.
 */
export async function reviewerPool(repo: string): Promise<string[]> {
  // dev-api's read (GET /github/collaborators), held there ten minutes for every page.
  const answer = await devApi(`/github/collaborators?repo=${ encodeURIComponent(repo) }`).catch(() => null);
  const rows: Json[] = Array.isArray(answer?.collaborators) ? answer.collaborators : [];

  return rows.map((r: Json) => String(r?.login || '')).filter(Boolean).sort((a, b) => a.localeCompare(b));
}

const TOP_REVIEWERS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOP_REVIEWERS_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const TOP_REVIEWERS_KEY = 'dev.topReviewers.v2:';
const BOT_LOGIN = /\[bot\]$|^(dependabot|renovate|github-actions|codecov)$/i;

export interface TopReviewer {
  who: string;
  count: number;
}

/**
 * The top people this user asks for review in `repo` (default 5), biased toward PRs from the
 * last 3 months (90 days) and cached in localStorage for a week.
 */
export async function topReviewers(repo: string, limit = 5): Promise<TopReviewer[]> {
  const key = `${ TOP_REVIEWERS_KEY }${ repo }`;

  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');

    if (cached && Array.isArray(cached.items) && cached.items.length && Date.now() - Number(cached.at || 0) < TOP_REVIEWERS_TTL_MS) {
      return cached.items.slice(0, limit);
    }
  } catch {
    // Ignore corrupt or unavailable localStorage.
  }

  const queue = await readMyWorkQueue().catch(() => null);
  const mine = queue?.work?.mine || [];
  const now = Date.now();
  const recentSame = new Map<string, { count: number; score: number }>();
  const recentOther = new Map<string, { count: number; score: number }>();
  const older = new Map<string, { count: number; score: number }>();

  for (const pr of mine) {
    const ts = Date.parse(pr.updatedAt || pr.createdAt || '') || 0;
    const age = ts ? Math.max(0, now - ts) : TOP_REVIEWERS_WINDOW_MS;
    const isRecent = ts > 0 && age <= TOP_REVIEWERS_WINDOW_MS;
    // Linear recency weight inside the 90-day window (2.0 today -> 1.0 at 90 days).
    const weight = isRecent ? 1 + (1 - age / TOP_REVIEWERS_WINDOW_MS) : 0.5;
    const target = isRecent ? (pr.repo === repo ? recentSame : recentOther) : older;

    for (const r of (pr.reviewers || [])) {
      const login = String(r || '').trim();

      if (!login || login.includes('/') || BOT_LOGIN.test(login)) {
        continue;
      }
      const prev = target.get(login) || { count: 0, score: 0 };

      target.set(login, { count: prev.count + 1, score: prev.score + weight });
    }
  }

  const rank = (m: Map<string, { count: number; score: number }>) => [...m.entries()]
    .sort((a, b) => b[1].score - a[1].score || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([who, { count }]) => ({ who, count }));

  const picked: TopReviewer[] = [];
  const seen = new Set<string>();

  for (const bucket of [recentSame, recentOther, older]) {
    for (const item of rank(bucket)) {
      if (picked.length >= limit) {
        break;
      }
      if (!seen.has(item.who)) {
        seen.add(item.who);
        picked.push(item);
      }
    }
    if (picked.length >= limit) {
      break;
    }
  }

  const items = picked.slice(0, limit);

  if (items.length) {
    try {
      localStorage.setItem(key, JSON.stringify({ at: now, items }));
    } catch {
      // Ignore quota / storage errors.
    }
  }

  return items;
}

/** A GitHub account, as the login pickers show one. */
export interface GithubIdentity {
  login: string;
  avatar: string;
  /** Where it came from: one of the repository's collaborators, or a search of all of GitHub. */
  from: 'collaborator' | 'search';
}

const identityOf = (row: Json, from: GithubIdentity['from']): GithubIdentity => ({ login: String(row?.login || ''), avatar: String(row?.avatar || ''), from });
let collaboratorCache: { repo: string; at: number; list: Promise<GithubIdentity[]> } | null = null;

/**
 * The people a team is most likely made of: the repository's collaborators with push, read once
 * per page for ten minutes. The login pickers offer these first, as you type.
 */
export function collaboratorIdentities(repo = POOL_REPO): Promise<GithubIdentity[]> {
  if (!collaboratorCache || collaboratorCache.repo !== repo || Date.now() - collaboratorCache.at > 10 * 60_000) {
    collaboratorCache = {
      repo,
      at:   Date.now(),
      // dev-api's read (GET /github/collaborators); kept here too, so a picker opened twice is not two asks.
      list: devApi(`/github/collaborators?repo=${ encodeURIComponent(repo) }`)
        .then((answer: Json) => (Array.isArray(answer?.collaborators) ? answer.collaborators.map((r: Json) => identityOf(r, 'collaborator')).filter((i: GithubIdentity) => i.login) : []))
        .catch(() => []),
    };
  }

  return collaboratorCache.list;
}

/** Anyone on GitHub whose login has `query` in it, for a name the collaborators do not cover. */
export async function searchGithubUsers(query: string, limit = 8): Promise<GithubIdentity[]> {
  const q = query.trim().replace(/^@/, '');

  if (q.length < 2 || !/^[A-Za-z0-9-]+$/.test(q)) {
    return [];
  }
  // dev-api's search (GET /github/users), held there ten minutes per question.
  const found = await devApi(`/github/users?q=${ encodeURIComponent(q) }&limit=${ limit }`).catch(() => null);

  return Array.isArray(found?.users) ? found.users.map((r: Json) => identityOf(r, 'search')).filter((i: GithubIdentity) => i.login) : [];
}

export async function requestReviewers(repo: string, pr: number, logins: string[]): Promise<{ asked: string[]; refused: Record<string, string> }> {
  const asked: string[] = [];
  const refused: Record<string, string> = {};

  // Several people go to GitHub as one request, so they are notified together. GitHub refuses the
  // whole request when one of them cannot review, so a refusal is retried one person at a time below,
  // and what comes back names who was refused and why.
  if (logins.length > 1) {
    try {
      await rest('POST', `/repos/${ repo }/pulls/${ pr }/requested_reviewers`, { reviewers: logins });

      return { asked: [...logins], refused };
    } catch { /* retried one at a time */ }
  }
  for (const login of logins) {
    try {
      await rest('POST', `/repos/${ repo }/pulls/${ pr }/requested_reviewers`, { reviewers: [login] });
      asked.push(login);
    } catch (e) {
      refused[login] = (e as Error)?.message || String(e);
    }
  }

  return { asked, refused };
}

/** One released Rancher server version, as a tag anyone can pull. */
export interface RancherRelease {
  /** The image tag: `v2.12.3`. */
  tag: string;
  /** An alpha, rc or patch candidate. Offered, but not as a default. */
  prerelease: boolean;
  at: string;
}

/**
 * The Rancher server versions there are, newest first.
 *
 * Asked of GitHub's releases rather than of a registry's tag list, and that is not a detail:
 * `rancher/rancher` on Docker Hub has 25,308 tags - every rc, every per-commit `vX.Y-<sha>-head`
 * - with no ordering the API will honour, so a list built from it is unusable. GitHub's releases
 * are the versions that were actually released, in order, each already saying whether it is a
 * prerelease. The same tags exist in the Prime registries, which publish the same builds under
 * the same names, so one list serves both.
 *
 * A tag not in the list can still be typed: `head`, a `vX.Y-head` floating tag, a build nobody
 * released. The list is a convenience, never the limit.
 */
export async function rancherReleases(limit = 30): Promise<RancherRelease[]> {
  // dev-api's read (GET /github/releases), which leaves the drafts out and holds it ten minutes.
  const answer = await devApi(`/github/releases?repo=rancher/rancher&limit=${ Math.min(100, Math.max(1, limit)) }`).catch(() => null);

  return Array.isArray(answer?.releases) ? answer.releases : [];
}

/** A version offered in the create form: the tag, and why it is on the list. */
export interface RancherVersion {
  tag: string;
  note: string;
}

/**
 * The versions a Rancher can be built from: the floating tags first, then the releases.
 *
 * A release list alone is not the answer, and the form that offered one was wrong in the way
 * that matters most here - the newest thing is not a release. `head` is the line being
 * developed on main and is published as a plain tag; older branched lines get a `vX.Y-head`
 * alias that moves with the branch (see remuda's `backendImageForBranch`, which works the same
 * thing out for a dashboard branch). Neither appears among the releases, and both are what
 * somebody testing a change actually wants.
 *
 * The `vX.Y-head` ones are derived from the releases rather than guessed: the minor versions
 * that have actually shipped are the lines that exist, newest three, which is as far back as
 * anybody builds. A tag not on the list can still be typed - this is a convenience, and the
 * field stays free text.
 */
export async function rancherVersions(): Promise<RancherVersion[]> {
  const releases = await rancherReleases(60).catch(() => [] as RancherRelease[]);
  const minors: string[] = [];

  for (const release of releases) {
    const minor = /^v?(\d+\.\d+)\./.exec(release.tag)?.[1];

    if (minor && !minors.includes(minor)) {
      minors.push(minor);
    }
  }

  return [
    { tag: 'head', note: 'the line being developed on main' },
    ...minors.slice(0, 3).map((minor) => ({ tag: `v${ minor }-head`, note: `the ${ minor } branch as it is now` })),
    ...releases.map((release) => ({ tag: release.tag, note: release.prerelease ? 'prerelease' : '' })),
  ];
}

/**
 * Take a review request back.
 *
 * One call for the lot, unlike requestReviewers: a DELETE either removes every login named or
 * fails, and there is no per-login refusal to report - GitHub ignores a login that is not
 * currently requested rather than erroring on it. Somebody who has already reviewed is no longer
 * a requested reviewer, so removing them is that same no-op; their review stays, which is right.
 */
export async function removeReviewers(repo: string, pr: number, logins: string[]): Promise<void> {
  if (!logins.length) {
    return;
  }
  await rest('DELETE', `/repos/${ repo }/pulls/${ pr }/requested_reviewers`, { reviewers: logins });
}

/** Say what it does, after the fact. The title and the description, either or both. */
export async function describePr(repo: string, pr: number, changes: { title?: string; body?: string }): Promise<void> {
  await rest('PATCH', `/repos/${ repo }/pulls/${ pr }`, changes);
}

/**
 * A pull request's description as GitHub has it this moment.
 *
 * What a ticked box is written against, so an edit made elsewhere since the page read it - an agent
 * working through the checklist, say - is not put back. One call, where the whole detail is half a
 * dozen, read live by dev-api (GET /github/read), which holds nothing of it: the store's copy can
 * trail GitHub by its clock's twenty seconds, and this is the read that must not.
 */
export async function prBodyNow(repo: string, pr: number): Promise<string> {
  const pull = await githubReadNow(`/repos/${ repo }/pulls/${ pr }`);

  return String(pull?.body || '');
}

let loginSoon: Promise<string> | null = null;

/**
 * The GitHub login this dashboard acts as, asked once a page.
 *
 * What decides whether a pull request is yours, which decides what a review of it may say:
 * GitHub refuses an approval, or a request for changes, on your own.
 */
export function githubLogin(): Promise<string> {
  // dev-api's word on whose token its calls are made with (GET /github/viewer); never the token.
  loginSoon = loginSoon || devApi('/github/viewer').then((user: Json) => String(user?.login || '')).catch(() => {
    loginSoon = null;

    return '';
  });

  return loginSoon;
}

/**
 * Take a draft PR out of draft. The person's own act - the skills never do it - and the one
 * thing GitHub's UI is otherwise needed for at the draft stage.
 */
export async function markReadyForReview(repo: string, number: number): Promise<void> {
  // dev-api asks GitHub and puts the answer on its store at once, so the stage moves on now.
  await markReady(repo, number);
}

/**
 * An issue's title and text, for judging a fix against what was asked - and the four facts
 * beside it that decide whether to start at all.
 *
 * The labels, the age, how much has been said, and whether somebody already has it. This asked
 * for `title body url` only, so the card about one issue was its prose and nothing else while
 * the card that *browses* issues showed all four for thirty of them at once. They are in the
 * same selection set as the body, so they cost no extra round trip.
 */
/**
 * Named issues, in the shape the assigned-issues table already draws.
 *
 * For the Issue tracker's followed issues: ones GitHub will never hand over from
 * `assignee:@me`, because they are somebody else's or nobody's. One read of dev-api's (GET
 * /github/issues), which asks for them aliased into one query and holds the answer a minute - a
 * person following a dozen should cost a dozen fields, not a dozen round trips.
 *
 * No `assignedAt`: that is when an issue became *yours*, and these are not. The column reads as
 * an em dash, which is the truth rather than a gap.
 *
 * An issue that has been deleted, or that the token cannot see, is left out. A key that no longer
 * resolves is not an error worth a banner - the issue is gone, and the row with it.
 */
export async function issuesByNumber(repo: string, numbers: number[]): Promise<GithubIssue[]> {
  const wanted = [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))];

  if (!wanted.length) {
    return [];
  }
  const answer = await devApi(`/github/issues?repo=${ encodeURIComponent(repo) }&numbers=${ wanted.join(',') }`);

  return Array.isArray(answer?.issues) ? answer.issues : [];
}

export async function issueBody(repo: string, number: number): Promise<{
  title: string;
  body: string;
  url: string;
  labels: string[];
  comments: number;
  /**
   * And what was actually said, which is where an issue's evidence usually is.
   *
   * This returned `comments` - the count - and nothing else, so the Focus card that asks you to
   * commit a workspace to one issue printed "2 comments" in its header and had no way to open
   * them. On #13888 that withheld the entire content of the issue: its body is "There is clearly a
   * margin error. Check the screenshot." and the screenshot is in MSpencer87's reply. Same
   * selection set as the body, so it is one round trip either way.
   *
   * Twenty, newest last, which is how a thread reads. A long thread is a different problem and not
   * this card's.
   */
  comments_list: { author: string; body: string; at: string }[];
  createdAt: string;
  /** Every assignee. Who counts as "somebody else" is the caller's business; see readArtifacts. */
  assignees: string[];
}> {
  // From dev-api's GitHub store, which holds the issues the workspaces are about and keeps them
  // current; one it does not hold yet is read once and kept while it is asked about.
  const item = await readGithubItem(repo, number);

  if (item.kind !== 'issue' || !item.detail) {
    throw new Error(`${ repo }#${ number } is not an issue.`);
  }
  const meta = item.detail.meta || {};
  const comments: Json[] = item.detail.comments || [];

  return {
    title:         meta.title || '',
    body:          meta.body || '',
    url:           meta.url || '',
    labels:        meta.labels || [],
    comments:      Number(item.detail.commentCount || 0),
    comments_list: comments.slice(-20).map((one: Json) => ({
      author: String(one?.author || 'somebody'),
      body:   String(one?.body || ''),
      at:     String(one?.createdAt || ''),
    })).filter((one: { body: string }) => one.body),
    createdAt: meta.createdAt || '',
    assignees: meta.assignees || [],
  };
}

