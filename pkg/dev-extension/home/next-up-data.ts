// What Next up reads, beyond the page's own sources (home-data.ts): the agent conversations, the workspace
// statuses, the Jira queue only on interrupt duty, and, for the rows on show, what their PR holds (drafted replies, findings,
// the CI verdict), at most 8 subjects and each at most once a minute. It only reads.
import { reactive, watch } from 'vue';
import { onConversations } from '../conversations';
import { workspaceStatuses, statusDoc } from '../workspace-status';
import { ciVerdict, approvalsOf } from '../reviews';
import { devApi } from '../http';
import { topReviewers } from '../github';
import { sinceYourReview } from './next-up-since.mjs';
import { findingsCounts } from '../next-up.mjs';
import { everyWhileShown } from '../read-pacing.mjs';
import { home, readJira, liveJira, REFRESH_MS } from './home-data';
import { duty } from './interrupt-duty';
import { readPrefs } from '../prefs';
import { modalStack } from '../components/modal-stack';
import { taskDoneFollower } from './task-done-follow.mjs';
import { TASK_DONE_EVENT } from '../task-done';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const nextUpData = reactive({
  /** Every conversation in the agent pod, the drawer's too, as dev-api pushes them. */
  conversations: [] as Json[],
  heard:         false,
  statuses:      {} as Record<string, Json>,
  statusesRead:  false,
  /** The workspace names (sorted, one per line) the last status read was for, and whether dev-api's document had landed by then. */
  statusesFor:   null as string | null,
  statusesDoc:   false,
  /** What each subject's PR holds, by `owner/repo#n` (next-up.mjs workspaceItems / mineItems `context`). */
  context:       {} as Record<string, Json>,
  /**
   * Tasks the workspace said it finished (`dev:task-done`, nextup-done-removal.md), `{ detail, at }`: each hides its
   * card at once until a read shows a newer reason for it (next-up.mjs finishedHides).
   */
  finished:      [] as { detail: Json; at: number }[],
  /** How many times a finished task's subject was read again, for a test that counts them. */
  rereads:       0,
});

/** The rows last asked to be read for their context, so a finished task's subject can be read again on its own. */
let lastRows: Json[] = [];

/** A finished task's subject read again at once, its PR's throttle ignored: the workspace statuses, its PR, the prefs. */
async function rereadFinished(details: Json[]) {
  const wanted = (r: Json) => details.some((d: Json) => (d.number && Number(r.number) === Number(d.number) && (!d.repo || String(r.repo).toLowerCase() === String(d.repo).toLowerCase())));
  const rows = lastRows.filter(wanted);

  nextUpData.rereads += 1;
  await Promise.all([
    readStatuses(),
    rows.length ? readContext(rows, Date.now(), { force: true }) : Promise.resolve(),
    readPrefs().then((prefs) => {
      home.prefs = prefs;
    }).catch(() => undefined),
  ]);
}

const taskDone = taskDoneFollower({
  finish: (detail: Json, at: number) => {
    // Kept for a day at most: by then every read has long shown whether the task came back.
    nextUpData.finished = [...nextUpData.finished.filter((m) => at - m.at < 24 * 3600_000), { detail, at }];
  },
  reread:    (details: Json[]) => rereadFinished(details),
  modalOpen: () => modalStack.pages > 0,
});

/**
 * At most this many PRs are read for their context in any minute, every pass together (a pass for each change of what
 * is on show, My Work's board's and the Assistant's), and each at most this often (review round 1, 6).
 */
export const CONTEXT_MAX = 8;
export const CONTEXT_EVERY_MS = 60_000;
const contextAt = new Map<string, number>();
/** When each read of the last minute went out, oldest first; and the pass waiting for room, if one is. */
const contextSent: number[] = [];
let contextLater: ReturnType<typeof setTimeout> | null = null;

let watchers = 0;
let stops: (() => void)[] = [];

function takeConversations(answer: Json) {
  const list = Array.isArray(answer?.conversations) ? answer.conversations : Object.values(answer?.conversations || {});

  nextUpData.conversations = list as Json[];
  nextUpData.heard = true;
}

async function readStatuses() {
  const names = home.workspacesLoaded ? home.workspaces.map((w) => w.name).sort().join('\n') : null;

  nextUpData.statuses = { ...await workspaceStatuses(home.workspaces).catch(() => nextUpData.statuses) };
  nextUpData.statusesRead = true;
  nextUpData.statusesFor = names;
  nextUpData.statusesDoc = !!statusDoc.at || !!statusDoc.failed;
}

/** Follow everything Next up draws while it is on the page; the last one out stops. */
export function watchNextUp(): () => void {
  if (!watchers++) {
    const onTaskDone = (event: Event) => taskDone.heard((event as CustomEvent).detail);

    window.addEventListener(TASK_DONE_EVENT, onTaskDone);
    stops = [
      () => window.removeEventListener(TASK_DONE_EVENT, onTaskDone),
      // A finished task inside the workspace modal: its subject read again the moment the modal closes.
      watch(() => modalStack.pages, (pages, was) => {
        if (was > 0 && pages === 0) {
          taskDone.modalClosed();
        }
      }),
      onConversations(takeConversations),
      everyWhileShown(() => readStatuses(), REFRESH_MS),
      // The status document lands after the first read on a cold tab: read again the moment it does, so
      // the order is right before the list is drawn rather than 30 seconds later (criterion 137).
      watch(() => statusDoc.at || statusDoc.failed, () => readStatuses()),
    ];
    readStatuses();
  }

  return () => {
    if (!--watchers) {
      stops.forEach((stop) => stop());
      stops = [];
      stopJira();
    }
  };
}

let jiraStop: (() => void) | null = null;

/** The Jira queue, only on interrupt duty: off duty, Next up reads none of it. */
export function followJira(on: boolean) {
  if (on && !jiraStop) {
    if (!home.jira.loaded && !home.jira.loading) {
      readJira();
    }
    jiraStop = liveJira();
  } else if (!on) {
    stopJira();
  }
}

function stopJira() {
  jiraStop?.();
  jiraStop = null;
}

export { duty };

/** The statuses again, for the workspaces the list now names. */
export function statusesChanged() {
  return readStatuses();
}

/**
 * Each row on show's PR, read for what decides its row and what its card shows (resolve-in-card.md §3):
 * the drafted replies with the comments they answer (a fix's feedback), the findings and how many are
 * marked good (a review's), the threads, what changed since the person's review (a re-review), who a
 * re-request would ask, approvals, and the CI verdict (a red PR: flakes only or not). One read of the PR's
 * context answers every part it holds, with only the fields its card needs.
 * `rows` is `{ subject, repo, number, author?, need: ('drafts'|'findings'|'threads'|'since'|'reviews'|'ci'|'approvals'|'reviewers')[] }`.
 */
/** The PR context's fields each need reads, in the one read (dev-api's PR_CONTEXT_FIELDS). */
const CONTEXT_FIELDS: Record<string, string[]> = {
  drafts:   ['replyDrafts', 'reviewComments', 'reviews', 'viewer', 'commits'],
  findings: ['localComments'],
  threads:  ['threads'],
  since:    ['commits', 'reviewComments', 'discussion', 'reviews', 'viewer'],
  reviews:  ['reviews', 'viewer'],
};

/**
 * Who a re-request asks: those whose last review commented, asked for changes or was dismissed (the pull request
 * view's rerequestEligible), never the author, you or a bot.
 */
function askedAgain(reviews: Json[] = [], author = '', viewer = ''): string[] {
  const latest = new Map<string, string>();

  for (const r of [...reviews].sort((a, b) => (Date.parse(a.submittedAt || '') || 0) - (Date.parse(b.submittedAt || '') || 0))) {
    if (r?.author) {
      latest.set(r.author, r.state);
    }
  }

  return [...latest].filter(([who, state]) => who !== author && who !== viewer && !/\[bot\]$/i.test(who) && ['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'].includes(state)).map(([who]) => who);
}

/** The person's own submitted review in a PR's reviews, `{ at, state }` (next-up.mjs myReviewOf), or null: the last of any kind, and the last that took a side. */
function myReviewIn(reviews: Json[] = [], viewer = ''): Json | null {
  const own = reviews.filter((r) => r?.author && viewer && String(r.author).toLowerCase() === viewer.toLowerCase() && r.submittedAt && r.state !== 'PENDING')
    .sort((a, b) => (Date.parse(a.submittedAt) || 0) - (Date.parse(b.submittedAt) || 0));
  const sided = own.filter((r) => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state));

  return own.length ? { at: String(own[own.length - 1].submittedAt), state: String((sided[sided.length - 1] || own[own.length - 1]).state || '') } : null;
}

/** Who the person asks most, per repository, read at most once a minute (github.ts keeps it a week in this browser). */
const frequentOf = new Map<string, { at: number; list: Promise<Json[]> }>();

function frequentFor(repo: string, now: number): Promise<Json[]> {
  const held = frequentOf.get(repo);

  if (held && now - held.at < CONTEXT_EVERY_MS) {
    return held.list;
  }
  const list = topReviewers(repo, 5).catch(() => []);

  frequentOf.set(repo, { at: now, list });

  return list;
}

export async function readContext(rows: Json[], now = Date.now(), { force = false }: { force?: boolean } = {}) {
  if (!force) {
    lastRows = rows;
  }
  // A findings card's face waits on its count, so those are read first.
  // Read again by what is needed, not only by the PR: a card that changes task (a re-review that became a findings
  // pass once its workspace's status landed) needs its new part now, not a minute later.
  const readKey = (r: Json) => `${ r.subject }|${ [...(r.need as string[])].sort().join(',') }`;

  while (contextSent.length && now - contextSent[0] >= CONTEXT_EVERY_MS) {
    contextSent.shift();
  }
  const wanted = rows.filter((r) => r.number && r.repo && (force || now - (contextAt.get(readKey(r)) || 0) > CONTEXT_EVERY_MS))
    .sort((a, b) => Number((b.need as string[]).includes('findings')) - Number((a.need as string[]).includes('findings')));
  // A press's own read again (`force`) is the person's, and goes whatever the minute has sent; it still counts.
  const due = wanted.slice(0, force ? CONTEXT_MAX : Math.max(0, CONTEXT_MAX - contextSent.length));

  due.forEach((r) => {
    contextAt.set(readKey(r), now);
    contextSent.push(now);
  });
  // What did not fit is read once the minute has room: the oldest read leaving it.
  if (wanted.length > due.length && !force && !contextLater && contextSent.length) {
    contextLater = setTimeout(() => {
      contextLater = null;
      readContext(lastRows);
    }, Math.max(1000, contextSent[0] + CONTEXT_EVERY_MS - now));
  }
  await Promise.all(due.map(async(r) => {
    const out: Json = { ...(nextUpData.context[r.subject] || {}) };
    const fields = [...new Set((r.need as string[]).flatMap((need) => CONTEXT_FIELDS[need] || []))];

    if (fields.length) {
      // One read for every part (the PM: 11 reads against a cap of 8): the PR's own context answers them together.
      const d = await devApi(`/my-work/pr/${ r.repo }/${ Number(r.number) }?fields=${ fields.join(',') }`).catch(() => null);

      // A read that failed is not a read: the next pass tries it again rather than in a minute.
      if (!d) {
        contextAt.delete(readKey(r));
      }

      if (d && Array.isArray(d.threads)) {
        out.threads = d.threads.map((t: Json) => ({
          id: t.commentId || t.threadId || t.id, body: t.body || t.thread?.[0]?.body || '', resolved: !!(t.resolved ?? t.state?.resolved), lastAuthor: t.lastAuthor || '',
        }));
      }

      if (d && r.need.includes('findings')) {
        // Skipped findings (shipped without comments) are neither pending nor to post (next-up.mjs findingsCounts).
        const counts = findingsCounts(d.localComments || []);

        out.findingsPending = counts.pending;
        out.findingsGood = counts.good;
        out.findingsSkipped = counts.skipped;
      }
      if (d && r.need.includes('drafts')) {
        // The drafts and whether each is marked good: the replies card's prep line and its face's count.
        out.drafts = d.replyDrafts || [];
        // Where the rail lists the threads they answer at Feedback (workspace-rail.ts): a thread whose last comment is
        // newer than the last push is "Since your last push", the rest "Earlier rounds". The card's link opens the
        // section that holds one, on its first unsent draft.
        const pushed = Math.max(0, ...(d.commits || []).map((c: Json) => Date.parse(c.date || '') || 0));
        const comments = new Map<number, Json>((d.reviewComments || []).map((c: Json) => [Number(c.id), c]));
        const rootOf = (id: number) => {
          let c = comments.get(id);

          while (c?.inReplyTo && comments.has(Number(c.inReplyTo))) {
            c = comments.get(Number(c.inReplyTo));
          }

          return c ? Number(c.id) : id;
        };
        const lastAt = new Map<number, number>();

        for (const c of comments.values()) {
          const root = rootOf(Number(c.id));

          lastAt.set(root, Math.max(lastAt.get(root) || 0, Date.parse(c.createdAt || '') || 0));
        }
        out.draftsIn = out.drafts.some((draft: Json) => (lastAt.get(rootOf(Number(draft.inReplyTo ?? draft.in_reply_to))) || 0) > pushed) ? 'since-push' : 'earlier-rounds';
        out.again = askedAgain(d.reviews || [], r.author || '', d.viewer || '');
      }
      if (d && r.need.includes('since')) {
        const since = sinceYourReview({ ...d, meta: { author: r.author || '' } });
        const newest = since.replies[since.replies.length - 1] || null;

        out.since = {
          commits: since.commits.length, replies: since.replies.length, newest: newest ? String(newest.text || '').split('\n')[0] : '', newestBy: newest?.author || '',
        };
      }
      if (d && r.need.includes('reviews')) {
        out.again = askedAgain(d.reviews || [], r.author || '', d.viewer || '');
      }
      // Whether the person reviewed it, and when: what decides a review card's task (next-up.mjs reviewingItems).
      if (d && Array.isArray(d.reviews) && d.viewer) {
        out.mine = myReviewIn(d.reviews, String(d.viewer));
      }
    }
    if (r.need.includes('reviewers')) {
      out.frequent = await frequentFor(r.repo, now);
    }
    if (r.need.includes('approvals')) {
      // Who approved, and what they said: a merge card's prep line (prepLineOf).
      const approvals = await approvalsOf(Number(r.number), r.repo).catch(() => null);

      if (approvals) {
        out.approvals = approvals.slice(0, 3);
      }
    }
    if (r.need.includes('ci')) {
      const v = await ciVerdict(Number(r.number), r.repo).catch(() => null);

      if (v) {
        out.verdict = { flakesOnly: !!v.flakesOnly, failing: v.failing || [] };
      }
    }
    nextUpData.context = { ...nextUpData.context, [r.subject]: out };
  }));
}
