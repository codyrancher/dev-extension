// What My Work's widgets read, held once for the page however many widgets read it.
//
// Each widget names its sources (home/widgets.ts), and each source has one subscription while any
// widget on the page uses it, counted, and stopped when the last one goes. The store is module-level,
// so a return visit draws what was last read at once and refreshes behind it, as the old page's
// cross-visit cache did.
//
// The queue is the one read that matters for load time: it is heard by `watchMyWorkQueue` alone,
// whose subscription dev-api answers with the frame it holds, so opening the page asks for it once
// rather than four times. Only when nothing is heard in a few seconds is it read directly, which is
// also how a queue that cannot be had says why (a push carries only answers).
import { reactive, watch as watchVue } from 'vue';
import { everyWhileShown } from '../read-pacing.mjs';
import { storeScopeRun } from '../store-scope.mjs';
import { readMyWorkQueue, refreshMyWorkQueue, watchMyWorkQueue, issuesByNumberRead } from '../github';
import { queueSyncing, queueSyncRetry, QUEUE_SYNC_RETRY_MS, QUEUE_SYNC_MAX_MS } from '../my-work-standing.mjs';
import {
  listAllWorkspaces, takeRegistrar, meNow, readMe,
} from '../api';
import { meRecordKeeps } from '../me-record.mjs';
import { watch as watchPath } from '../events';
import { listApps } from '../apps';
import { readPrefs, onPrefs } from '../prefs';
import { identityOf, identityIs } from '../workspace-identity.mjs';
import { notedRepo } from '../workspace-repos.mjs';
import { DEFAULT_APP } from '../config/constants';
import {
  DEFAULT_REPO, dependabotData, dependabotReviews, refreshDependabotReview, listConversations,
} from '../reviews';
import { markMerged, queueWithMerged, onMerged } from '../merged-prs.mjs';
import { jiraQueue, watchJiraQueue } from '../jira';
import { watchSetupStatus as watchSetup } from '../setup-status';
import { whenAdminKnown } from '../install-gate';
import type { SetupStatus } from '../setup-status';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The four sections dev-api's queue answers at once. */
const QUEUE_SECTIONS = ['reviewing', 'mine', 'issues', 'unassigned'];

/** How long the queue's push is waited for before it is read directly. */
const QUEUE_HEAR_MS = 5000;

/** How often what is not pushed is read again while the page is seen: the old page's 30 s. */
export const REFRESH_MS = 30000;

export interface HomeWorkspace {
  name: string;
  repo: string;
  identity: Json;
  createdAt: string;
  state: string;
  title: string;
  /** The App it was made from; '' for a tree left after its workspace was deleted. */
  app?: string;
  /** Who it is (its `dev.rancher.io/owner`), '' for nobody: kept so the list can be the viewer's own. */
  owner?: string;
  /** Taken out of line before anything of it began (room.ts): no agent has been in it, whatever is registered there. */
  takenOut?: boolean;
}

export const home = reactive({
  queue: {
    work:     null as Json,
    standing: null as Json,
    checkedAt: '',
    /** Whether anything has been heard this visit or before: until then widgets show skeletons. */
    heard:    false,
    reading:  false,
    /** When GitHub was connected in this tab (ms): until a read after it, the lists are loading (queueSyncing, W2). */
    connectedAt: 0,
  },
  /** Counts the page's Refresh presses, so what is read outside the queue (the skills notice) reads again too. */
  refreshes:        0,
  workspaces:       [] as HomeWorkspace[],
  workspacesLoaded: false,
  apps:             [] as Json[],
  prefs:            null as Json,
  setup:            null as SetupStatus | null,
  /** Issues followed by number, read for the ones the queue does not hand over. */
  followed:         [] as Json[],
  /** How many of them the person's own token cannot read (GET /github/issues' `unreadable`, design 2.8). */
  followedUnreadable: 0,
  /** Each repository's advisories and Dependabot pull requests, read on demand (dependabotOf). */
  dependabot:       {} as Record<string, { groups: Json[]; prs: Json[]; error: string; loaded: boolean; loading: boolean }>,
  /** The Dependabot reviews this person has started, by pull request number. */
  botReviews:       {} as Record<string, Json>,
  /** The SURE queue, read when a Jira widget is shown, and pushed while one is open. */
  jira:             { queue: null as Json, error: '', loaded: false, loading: false },
  /** Counts a widget worked out itself (Next up's ranking), kept for when it is collapsed. */
  counts:           {} as Record<string, number>,
  /** A notice for the page's toast after an action started something. */
  notice:           null as { text: string; workspace?: string; open?: (() => void) | null } | null,
  /** A question the page asks with its dialog before something is sent (Merge). */
  asking:           null as { title: string; message: string; note?: string; confirmLabel: string; answer: (yes: boolean) => void } | null,
});

/** The repository My Work is about: the default app's, or the first app that names one. */
export function homeRepo(): string {
  const preferred = home.apps.find((app: Json) => app.id === DEFAULT_APP && app.repo);

  return (preferred || home.apps.find((app: Json) => !!app.repo))?.repo || DEFAULT_REPO;
}

// ── The workspace a row has ─────────────────────────────────────────────────────────────────────

/** Lookups made against the current list, so a row's workspace is found once per list, not per render. */
let found = new Map<string, string>();

/** Every workspace as dev-api last listed it, before the viewer's own are kept; null until the first list. */
let listed: Json[] | null = null;

/**
 * The list My Work reads: from Finish on, only the viewer's own workspaces and those with no owner (P2.13 part 2,
 * me-record.mjs meRecordKeeps), so Next up, First steps and the Workspaces widget count nobody else's work; before
 * Finish, every one, as it always was.
 */
function takeWorkspaces(list: Json[]) {
  listed = list || [];
  home.workspaces = listed.filter((w: Json) => w && meRecordKeeps(meNow.record, w.owner)).map((w: Json) => ({
    name: w.name, repo: w.repo || '', identity: w.identity, createdAt: w.createdAt || '', state: w.state || '', title: w.title || '', owner: String(w.owner || ''),
    // '' for a tree left on disk after its workspace was deleted ("on disk; nothing running"); absent when not said.
    ...(typeof w.app === 'string' ? { app: w.app } : {}),
    ...(w.takenOut ? { takenOut: true } : {}),
  }));
  home.workspacesLoaded = true;
  found = new Map();
}

/**
 * The workspace that is this work, or '': the newest whose identity says it is that issue's fix or
 * that pull request's review, in the row's repository (step 17).
 */
export function workspaceOf(context: { issue?: number; pr?: number; bug?: string }, repo = ''): string {
  const key = `${ repo || homeRepo() }|${ context.issue || '' }|${ context.pr || '' }|${ context.bug || '' }`;

  if (!found.has(key)) {
    found.set(key, home.workspaces
      .filter((w) => w && typeof w === 'object' && identityIs(identityOf(w), w.repo || '', { repo: repo || homeRepo(), ...context }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0]?.name || '');
  }

  return found.get(key) || '';
}

/** A pull request row's work: the fix of the issue it closes, else a review of it. */
export function prWork(pr: Json): { base: string; context: { issue?: number; pr?: number } } {
  return pr.issue ? { base: `issue-${ pr.issue.number }`, context: { issue: pr.issue.number } } : { base: `pr-${ pr.number }`, context: { pr: pr.number } };
}

/** Until the next list says so, the workspace an action just made: its row shows it at once. */
export function noteWorkspace(row: HomeWorkspace) {
  if (!home.workspaces.some((w) => w.name === row.name)) {
    home.workspaces = [...home.workspaces, row];
    found = new Map();
  }
}

// ── Sources ─────────────────────────────────────────────────────────────────────────────────────

/**
 * `?queue-preview=syncing` on My Work draws the lists as they are right after GitHub is connected on a new Rancher
 * (W2): dev-api's poll has not yet run with the token, so the queue is heard as "no token" and nothing else.
 * `?queue-preview=reading` draws the moment after, the poll reading 93 items it has found (N7). Both count their seconds
 * from 25 s before the page loaded. Read once when this loads; it writes nothing, and only that tab's lists are affected.
 */
const QUEUE_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('queue-preview') || '');

/** dev-api's queue, as heard: drawn when there is one; a queue that cannot be had keeps what was drawn. */
export function takeQueue(queue: Json) {
  if (QUEUE_PREVIEW === 'syncing' || QUEUE_PREVIEW === 'reading') {
    home.queue.connectedAt = home.queue.connectedAt || Date.now() - 25_000;
    home.queue.standing = QUEUE_PREVIEW === 'syncing' ? { state: 'setup', note: 'Connect GitHub to see the pull requests and issues waiting on you.' } : { state: 'fresh', note: '' };
    home.queue.work = QUEUE_PREVIEW === 'reading' ? {
      login: '', reviewing: [], mine: [], issues: [], assignedPrs: [], unassigned: [], missing: 93,
    } : null;
    home.queue.heard = true;

    return;
  }
  home.queue.standing = queue.standing;
  home.queue.heard = true;
  if (!queue.work) {
    return;
  }
  home.queue.work = queueWithMerged(queue.work);
  home.queue.checkedAt = queue.checkedAt || '';
}

onMerged(() => {
  home.queue.work = queueWithMerged(home.queue.work);
  for (const [repo, held] of Object.entries(home.dependabot)) {
    held.prs = markMerged(held.prs, repo);
  }
});

function queueSource(): () => void {
  let heard = false;
  const unwatch = watchMyWorkQueue((queue) => {
    heard = true;
    takeQueue(queue);
  });
  const timer = setTimeout(() => {
    if (!heard) {
      readMyWorkQueue().then(takeQueue);
    }
  }, QUEUE_HEAR_MS);

  return () => {
    clearTimeout(timer);
    unwatch();
  };
}

function workspacesSource(): () => void {
  // Whose rows are kept is GET /me's to say: its first answer, and Finish, take the list as last listed again.
  readMe().catch(() => null);
  const stopMe = watchVue(() => meNow.record, () => {
    if (listed) {
      takeWorkspaces(listed);
    }
  });

  listAllWorkspaces().then(takeWorkspaces).catch(() => {
    home.workspacesLoaded = true;
  });
  if (!home.apps.length) {
    listApps(storeRef).then((apps) => {
      home.apps = apps;
    }).catch(() => {});
  }
  const stopList = watchPath('/registrar', (doc: Json) => {
    const rows = takeRegistrar(doc);

    if (rows) {
      takeWorkspaces(rows);
    }
  }, { every: 5000 });

  return () => {
    stopMe();
    stopList();
  };
}

function prefsSource(): () => void {

  readPrefs().then((prefs) => {
    home.prefs = prefs;
  }).catch(() => {
    home.prefs = home.prefs || {};
  });

  return onPrefs((prefs) => {
    home.prefs = prefs;
  });
}

function setupSource(): () => void {
  return watchSetup((status) => {
    home.setup = status;
  });
}

/** The followed issues the queue does not hand over, read by number whenever the list changes. */
let followedKeys = '';
let followedRead: Promise<void> = Promise.resolve();

/** Read them; a list already read, or being read, is not asked for again unless it is `force`d. */
export function readFollowed(force = false): Promise<void> {
  const keys: string[] = home.prefs?.trackedIssues || [];
  const text = keys.join('\n');

  if (force || text !== followedKeys) {
    followedKeys = text;
    followedRead = readIssues(keys, () => text === followedKeys);
  }

  return followedRead;
}

/** The issues of `keys` (`owner/name#n`), drawn only while they are still the list followed (`current`). */
async function readIssues(keys: string[], current: () => boolean): Promise<void> {
  const byRepo: Record<string, number[]> = {};

  for (const key of keys) {
    const [repo, number] = String(key).split('#');

    if (repo && number) {
      (byRepo[repo] = byRepo[repo] || []).push(Number(number));
    }
  }
  // A repository that could not be read says nothing of its issues: none drawn, and none counted as unreadable.
  const reads = await Promise.all(Object.entries(byRepo).map(([repo, numbers]) => issuesByNumberRead(repo, numbers).catch(() => ({ issues: [], unreadable: 0 }))));

  if (!current()) {
    return;
  }
  home.followed = reads.flatMap((read) => read.issues);
  home.followedUnreadable = reads.reduce((sum, read) => sum + read.unreadable, 0);
}

function followedSource(): () => void {
  readFollowed(true);

  return watchVue(() => home.prefs?.trackedIssues, () => {
    readFollowed();
  });
}

const SOURCES: Record<string, () => () => void> = {
  queue:      queueSource,
  workspaces: workspacesSource,
  prefs:      prefsSource,
  setup:      setupSource,
  followed:   followedSource,
};

const users = new Map<string, number>();
const stops = new Map<string, () => void>();

/**
 * Use these sources until the returned release is called: each is started on its first user and
 * stopped after its last. A name this file does not know is ignored.
 */
export function useSources(names: string[]): () => void {
  const mine = names.filter((name) => SOURCES[name]);

  for (const name of mine) {
    const count = users.get(name) || 0;

    users.set(name, count + 1);
    if (!count) {
      // In the tab's scope: what a source watches outlives the component that asked first while another still uses it.
      stops.set(name, storeScopeRun(SOURCES[name]));
    }
  }
  let released = false;

  return () => {
    if (released) {
      return;
    }
    released = true;
    for (const name of mine) {
      const count = (users.get(name) || 1) - 1;

      users.set(name, count);
      if (!count) {
        stops.get(name)?.();
        stops.delete(name);
      }
    }
  };
}

/** The Rancher store, for the reads and actions that need it; set by the page on mount. */
let storeRef: Json = null;

export function setHomeStore(store: Json) {
  storeRef = store;
}

export function homeStore(): Json {
  return storeRef;
}

/**
 * Refresh: read again what dev-api holds for every source in use. `github` also asks dev-api to read
 * GitHub now, which waits for its poll (up to two minutes), so the page offers it on its own. `pressed` is the
 * page's own Refresh, which what is read outside these sources (the skills notice) follows too.
 */
export async function refreshHome(github = false, pressed = false): Promise<void> {
  if (pressed) {
    home.refreshes++;
  }
  home.queue.reading = true;
  try {
    await Promise.all([
      (github ? refreshMyWorkQueue() : readMyWorkQueue()).then(takeQueue),
      users.get('workspaces') ? listAllWorkspaces().then(takeWorkspaces).catch(() => {}) : null,
      users.get('followed') ? readFollowed(true) : null,
    ]);
  } finally {
    home.queue.reading = false;
  }
}

/**
 * Whether the lists are still waiting on their first GitHub read with the token that is connected (W2): they show
 * skeletons and "Loading your issues and pull requests from GitHub…", never their empty state.
 */
export function queueSyncingNow(): boolean {
  return queueSyncing({
    github:      serviceState('github'),
    standing:    home.queue.standing,
    work:        home.queue.work,
    checkedAt:   home.queue.checkedAt,
    connectedAt: home.queue.connectedAt,
  });
}

/**
 * Nothing true to say of the queue yet, so a list draws skeletons: it was not heard, the person's token is still being
 * checked, or GitHub has not been read with it once.
 */
export function queueLoading(): boolean {
  return (!home.queue.work && (!home.queue.heard || (!!home.setup && !home.setup.checked))) || queueSyncingNow();
}

/**
 * GitHub was just connected in this tab: what dev-api last read was without it, so the lists load rather than say
 * nothing, and dev-api is asked to read GitHub now rather than at its poll's next turn (up to three minutes).
 */
export function noteGithubConnected(): void {
  home.queue.connectedAt = Date.now();
  refreshHome(true).catch(() => undefined);
  followFirstRead();
}

let following: ReturnType<typeof setTimeout> | null = null;

/**
 * Until the lists have their first read with the token, ask dev-api again every QUEUE_SYNC_RETRY_MS while its poll
 * last ran without one (queueSyncRetry, 2026-12-01b N7), rather than wait three minutes for its next turn.
 */
function followFirstRead(): void {
  if (following) {
    clearTimeout(following);
  }
  following = setTimeout(() => {
    following = null;
    if (!queueSyncingNow() || Date.now() - home.queue.connectedAt >= QUEUE_SYNC_MAX_MS) {
      return;
    }
    if (queueSyncRetry({
      syncing: true, standing: home.queue.standing, connectedAt: home.queue.connectedAt, reading: home.queue.reading,
    })) {
      refreshHome(true).catch(() => undefined);
    }
    followFirstRead();
  }, QUEUE_SYNC_RETRY_MS);
}

/** Every section of the queue was drawn: what the widgets wait on before they say "nothing". */
export function queueDrawn(): boolean {
  return !!home.queue.work && QUEUE_SECTIONS.every((section) => Array.isArray(home.queue.work[section]));
}

/** Say what an action started; the page shows it in a toast with a link to the workspace. */
export function announce(text: string, workspace = '') {
  home.notice = { text, workspace };
}

/** Ask before sending; the page draws the dialog. */
export function confirmAction(question: { title: string; message: string; note?: string; confirmLabel: string }): Promise<boolean> {
  return new Promise((resolve) => {
    home.asking?.answer(false);
    home.asking = {
      ...question,
      answer: (yes: boolean) => {
        home.asking = null;
        resolve(yes);
      },
    };
  });
}

/**
 * Whether a credential a widget needs is there: `done`, `todo` (never connected), `failed` (refused),
 * or `unknown` when nothing says. From the setup status when there is one; the queue's own "no token"
 * otherwise.
 */
export function serviceState(id: 'github' | 'jira'): 'done' | 'todo' | 'failed' | 'unknown' {
  // Nothing said before setup has read its sources: a connected person's token is still being checked.
  if (home.setup && !home.setup.checked) {
    return 'unknown';
  }
  const step = home.setup?.steps?.find((one) => one.id === id);

  if (step) {
    return step.state === 'done' ? 'done' : (step.state === 'failed' ? 'failed' : 'todo');
  }
  if (id === 'github' && home.queue.standing?.state === 'setup') {
    return 'todo';
  }

  return 'unknown';
}


// ── Dependabot and Jira: read when a widget wants them, never on a timer of their own when collapsed ──

/** A repository's Dependabot half as held, read once if it never was. */
export function dependabotOf(repo: string) {
  if (!home.dependabot[repo]) {
    home.dependabot = {
      ...home.dependabot,
      [repo]: {
        groups: [], prs: [], error: '', loaded: false, loading: false,
      },
    };
  }

  return home.dependabot[repo];
}

/**
 * Read a repository's advisories and Dependabot pull requests, and the reviews started on them. The
 * open reviews' panes are read one at a time for their verdict, as the old tab did.
 */
export async function readDependabot(repo: string): Promise<void> {
  const held = dependabotOf(repo);

  if (held.loading || serviceState('github') === 'todo') {
    return;
  }
  held.loading = true;
  try {
    /*
     * Dependabot's lists are an administrator's (decision 17): another page never asks, whichever widget is drawn or
     * primed, and neither does one before Rancher has said (U1's dry run, at phone size, where the landing opens My Work).
     */
    if (!(await whenAdminKnown().catch(() => false))) {
      held.error = 'Dependabot is read for an administrator only.';

      return;
    }
    const data = await dependabotData(repo);

    held.groups = (data.groups || []).map((group: Json) => ({ ...group, key: group.slug }));
    held.prs = markMerged((data.prs || []).map((pr: Json) => ({ ...pr, key: pr.number, repo })));
    held.error = '';
    await readBumpReviews();
  } catch (e) {
    held.error = (e as Error)?.message || String(e);
  } finally {
    held.loading = false;
    held.loaded = true;
  }
}

/** What the agent said of Dependabot's bumps: read with My Work's list of them, and by the window of one. */
export async function readBumpReviews(): Promise<void> {
  home.botReviews = await dependabotReviews().catch(() => home.botReviews);
  readBotVerdicts().catch(() => {});
}

/**
 * What the agent's review of a bump said, for its button (review-next.mjs bumpNext), or null for a pull request that is
 * not Dependabot's. Reviews are kept by number alone, so one of another repository's bump is none of this one's.
 */
export function bumpOf(author = '', repo = '', number = 0): { verdict: string; reviewed: boolean } | null {
  if (!/^(app\/)?dependabot(\[bot\])?$/i.test(author)) {
    return null;
  }
  const kept = home.botReviews[String(number)];
  // A window opened from a link has not read My Work's repository: the workspace the review was done in says whose it is.
  const review = kept && (notedRepo(kept.workspace) || homeRepo()).toLowerCase() === repo.toLowerCase() ? kept : null;

  return { verdict: String(review?.verdict || '').toLowerCase(), reviewed: !!review };
}

async function readBotVerdicts(): Promise<void> {
  for (const review of Object.values(home.botReviews)) {
    if (review.verdict) {
      continue;
    }
    const conversations = await listConversations(review.workspace).catch(() => []);
    // One started while agents-api could not take its message (W5) has no id yet, and is the conversation of its title.
    const conversation = conversations.find((c: Json) => (review.conversation ? c.id === review.conversation : !!review.title && c.title === review.title));

    if (conversation) {
      const next = await refreshDependabotReview({ ...review, conversation: conversation.id }, conversation.attach).catch(() => review);

      home.botReviews = { ...home.botReviews, [String(review.pr)]: next };
    }
  }
}

/** Read a repository's Dependabot half, if it never was, and again every 30 s while the page is seen; stop with the answer. */
export function liveDependabot(repo: string): () => void {
  if (!dependabotOf(repo).loaded) {
    readDependabot(repo);
  }

  return everyWhileShown(() => {
    readDependabot(repo);
  }, REFRESH_MS);
}

/**
 * The SURE queue. A queue already drawn stays drawn when a read fails, under the reason: Jira not
 * answering for a rollout's few seconds is not an empty queue.
 */
export async function readJira(fresh = false): Promise<void> {
  if (home.jira.loading) {
    return;
  }
  home.jira.loading = true;
  home.jira.error = '';
  try {
    home.jira.queue = await jiraQueue(fresh);
  } catch (e) {
    home.jira.error = (e as Error)?.message || String(e);
  } finally {
    home.jira.loading = false;
    home.jira.loaded = true;
  }
}

/** Hear the SURE queue while a Jira widget is open: dev-api reads it once a minute for a page that watches. */
export function liveJira(): () => void {
  return watchJiraQueue((queue) => {
    home.jira.queue = queue;
    home.jira.error = '';
  });
}
