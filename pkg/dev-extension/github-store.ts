/**
 * The page's copy of dev-api's GitHub store, kept by what dev-api pushes.
 *
 * One copy of every issue and pull request a workspace is about (and any a page has asked for
 * lately) is held and kept current from GitHub's event feeds and a clock read every twenty seconds -
 * by external-services-api since step B1 (ext-api/github-store.mjs), whose change stream dev-api
 * follows - and dev-api pushes an item down the event socket the moment it moves. This is the
 * receiving end: a reactive map a component can read, and a subscription that tells it when the
 * item it shows has moved, so it redraws then rather than on a timer of its own.
 *
 * dev-api is the authority. A page never decides an item is stale and asks GitHub. A change it makes
 * goes through dev-api too (`writeGithub`), which puts GitHub's answer on the item before any read
 * could and pushes it, so the page that made the change sees it at once - and so does every other.
 */
import { reactive } from 'vue';
import { clusterBase, devFetch } from './api';
import { watch } from './events';
import { versionedStore } from './versioned-store.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const DEV_API = `${ clusterBase('local') }/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy`;

/** One line of GET /github/items. Every field after `rev` is absent until the item has been read. */
export interface GithubLine {
  key: string;
  repo: string;
  number: number;
  kind: 'pr' | 'issue' | '';
  rev: number;
  checkedAt: string | null;
  changedAt: string | null;
  error: string;
  /** The workspaces this is the work of. */
  workspaces: string[];
  /** The person's part in it, as the events poll found it. */
  watch: { assigned?: boolean; requested?: boolean; reviewed?: boolean; authored?: boolean };
  viewed: boolean;
  title?: string;
  url?: string;
  author?: string;
  state?: 'open' | 'closed' | 'merged';
  draft?: boolean;
  approved?: boolean;
  approvedBy?: string[];
  reviewers?: string[];
  labels?: string[];
  assignees?: string[];
  ci?: { pending: number; failing: number; total: number; failingUrl: string | null } | null;
  headSha?: string;
  headRef?: string;
  comments?: number;
  lastCommitAt?: string | null;
  lastCommentAt?: string | null;
  updatedAt?: string | null;
}

/** GET /github/items/{owner}/{name}/{num}. */
export interface GithubItem {
  key: string;
  repo: string;
  number: number;
  kind: 'pr' | 'issue' | '';
  rev: number;
  /** When dev-api first held it: an item let go and held again starts its revs over. */
  gen: string;
  checkedAt: string | null;
  changedAt: string | null;
  error: string;
  detail: Json;
}

export const githubStore = reactive({
  /** key -> its line, while something on the page watches the list. */
  lines: {} as Record<string, GithubLine>,
  /** key -> the whole item, for each item something on the page watches. */
  items: {} as Record<string, GithubItem>,
});

/**
 * How an item gets into `githubStore.items`: in rev order within its gen (versioned-store.mjs). A
 * frame that brings only a newer `checkedAt` or `error` is not taken - nothing here draws those, and
 * the rev is what says the item moved.
 */
const items = versionedStore((item: GithubItem) => item.key, { values: githubStore.items });

export function itemKey(repo: string, number: number): string {
  return `${ repo }#${ Number(number) }`;
}

function itemPath(repo: string, number: number): string {
  return `/github/items/${ repo }/${ Number(number) }`;
}

/**
 * Watch every held item's line. Lines are replaced only where they changed, so a component
 * reading one item's line redraws when that item moves and not when another does.
 */
export function watchGithubLines(onChange?: (lines: GithubLine[]) => void): () => void {
  return watch('/github/items', (value: Json) => {
    const lines: GithubLine[] = Array.isArray(value?.items) ? value.items : [];
    const keep = new Set<string>();

    for (const line of lines) {
      keep.add(line.key);
      const held = githubStore.lines[line.key];

      if (!held || JSON.stringify(held) !== JSON.stringify(line)) {
        githubStore.lines[line.key] = line;
      }
    }
    for (const key of Object.keys(githubStore.lines)) {
      if (!keep.has(key)) {
        delete githubStore.lines[key];
      }
    }
    onChange?.(lines);
  }, { every: 60_000 });
}

/**
 * Watch one item. `onChange` hears the item each time its revision moves, and once when it first
 * arrives (`first` true) - which is when a component that already drew from something else can
 * tell the two apart and not redraw for nothing. What it hears is what the store holds, which a
 * second watcher of the same item may have taken first.
 */
export function watchGithubItem(repo: string, number: number, onChange?: (item: GithubItem, first: boolean) => void): () => void {
  if (!repo || !(number > 0)) {
    return () => undefined;
  }
  let seen: string | null = null;

  return watch(itemPath(repo, number), (value: Json) => {
    if (!value?.key) {
      return;
    }
    items.take(value);
    const item = githubStore.items[value.key];
    const version = item ? `${ item.gen }/${ item.rev }` : '';

    if (item && version !== seen) {
      const first = seen === null;

      seen = version;
      onChange?.(item, first);
    }
  }, { every: 60_000 });
}

/** The item as last pushed, if something is watching it. */
export function githubItem(repo: string, number: number): GithubItem | undefined {
  return githubStore.items[itemKey(repo, number)];
}

/** The item from dev-api, whether or not anything watches it: held there, or read from GitHub now. */
export function readGithubItem(repo: string, number: number): Promise<GithubItem> {
  return devFetch(`${ DEV_API }${ itemPath(repo, number) }`);
}

/**
 * Tell dev-api these items have just been changed on GitHub, and wait for it to have read them.
 * Every page watching one hears the change from the push that follows. Never throws: the change
 * itself has been made, and an older dev-api without the route only means the push comes later.
 */
export async function refreshGithub(refs: { repo: string; number: number }[]): Promise<void> {
  const items = refs.filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r?.repo || '') && Number(r?.number) > 0);

  if (!items.length) {
    return;
  }
  try {
    await devFetch(`${ DEV_API }/github/refresh`, { method: 'POST', body: JSON.stringify({ items }), timeoutMs: 30_000 });
  } catch {
    // See above.
  }
}

/** The item a GitHub REST path is about - `/repos/{owner}/{name}/(pulls|issues)/{n}...` - if any. */
export function itemOfPath(path: string): { repo: string; number: number } | null {
  const m = /^\/repos\/([\w.-]+\/[\w.-]+)\/(?:pulls|issues)\/(\d+)(?:[/?]|$)/.exec(String(path || ''));

  return m ? { repo: m[1], number: Number(m[2]) } : null;
}

/**
 * A change to GitHub, made by dev-api (POST /github/write): a review, a reply, a comment edited or
 * removed, a merge, reviewers, a re-run. dev-api puts GitHub's answer on the item it is about at
 * once and pushes it, then reads it again over the next half minute to take what GitHub settled on.
 * Answers GitHub's own answer, as a direct call would have. `item` names the pull request or issue
 * when the path does not (a comment is addressed by its own id). Throws GitHub's refusal as it was.
 */
export async function writeGithub(method: string, path: string, body?: unknown, item?: { repo: string; number: number } | null): Promise<Json> {
  const answer = await devFetch(`${ DEV_API }/github/write`, {
    method:    'POST',
    body:      JSON.stringify({
      method, path, ...(body === undefined ? {} : { body }), ...(item && item.number > 0 ? { item } : {}),
    }),
    timeoutMs: 120_000,
  });

  return answer?.answer ?? null;
}

/** Take a draft pull request out of draft, through dev-api, which puts it on the store at once. */
export async function markReady(repo: string, number: number): Promise<void> {
  await devFetch(`${ DEV_API }/github/write`, { method: 'POST', body: JSON.stringify({ action: 'mark-ready', item: { repo, number } }), timeoutMs: 120_000 });
}

/**
 * Move an issue's board Status forward to the first of `wanted` its board offers, through dev-api
 * (`set-issue-status`, since step B4b), which shows it on My Work's queue at once. Answers the status
 * it ends up with, or null for an issue on no such board; throws GitHub's refusal as it was.
 */
export async function setBoardStatus(repo: string, number: number, wanted: string[]): Promise<Json> {
  const answer = await devFetch(`${ DEV_API }/github/write`, {
    method: 'POST', body: JSON.stringify({ action: 'set-issue-status', item: { repo, number }, wanted }), timeoutMs: 120_000,
  });

  return answer?.answer ?? null;
}
