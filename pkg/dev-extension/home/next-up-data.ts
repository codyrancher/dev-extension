// What Next up reads, beyond the page's own sources (home-data.ts): the agent conversations, the workspace
// statuses, Focus's tasks and scope (read again when they change, not once a bundle: defect 9), the Jira
// queue only on interrupt duty, and, for the rows on show, what their PR holds (drafted replies, findings,
// the CI verdict), at most 8 subjects and each at most once a minute. It only reads.
import { reactive, watch } from 'vue';
import { onConversations } from '../conversations';
import { workspaceStatuses, statusDoc } from '../workspace-status';
import { readFocusConfig } from '../focus';
import { devApi, ciVerdict, approvalsOf } from '../reviews';
import { topReviewers } from '../github';
import { draftRows, sinceYourReview } from '../components/home/next-up/next-up-sheets.mjs';
import { everyWhileShown } from '../read-pacing.mjs';
import { home, readJira, liveJira, REFRESH_MS } from './home-data';
import { duty } from './interrupt-duty';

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
  focus:         null as Json,
  /** What each subject's PR holds, by `owner/repo#n` (next-up.mjs workspaceItems / mineItems `context`). */
  context:       {} as Record<string, Json>,
});

/** At most this many PRs are read for their context on one pass, and each at most this often. */
export const CONTEXT_MAX = 8;
export const CONTEXT_EVERY_MS = 60_000;
const contextAt = new Map<string, number>();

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

async function readFocus() {
  nextUpData.focus = await readFocusConfig().catch(() => nextUpData.focus);
}

/** Follow everything Next up draws while it is on the page; the last one out stops. */
export function watchNextUp(): () => void {
  if (!watchers++) {
    stops = [
      onConversations(takeConversations),
      everyWhileShown(() => readStatuses(), REFRESH_MS),
      // The status document lands after the first read on a cold tab: read again the moment it does, so
      // the order is right before the list is drawn rather than 30 seconds later (criterion 137).
      watch(() => statusDoc.at || statusDoc.failed, () => readStatuses()),
    ];
    readStatuses();
    readFocus();
  }

  return () => {
    if (!--watchers) {
      stops.forEach((stop) => stop());
      stops = [];
      stopJira();
    }
  };
}

/** Focus's tasks and scope again: when the prefs push says Focus changed (a task written on the deck). */
export function focusChanged() {
  return readFocus();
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
  drafts:   ['replyDrafts', 'reviewComments', 'reviews', 'viewer'],
  findings: ['localComments'],
  threads:  ['threads'],
  since:    ['commits', 'reviewComments', 'discussion', 'reviews', 'viewer'],
  reviews:  ['reviews', 'viewer'],
};

/** Who a re-request asks: those whose last review commented or asked for changes, never the author, you or a bot (dev-api's replyDraftsRerequest). */
function askedAgain(reviews: Json[] = [], author = '', viewer = ''): string[] {
  const latest = new Map<string, string>();

  for (const r of [...reviews].sort((a, b) => (Date.parse(a.submittedAt || '') || 0) - (Date.parse(b.submittedAt || '') || 0))) {
    if (r?.author) {
      latest.set(r.author, r.state);
    }
  }

  return [...latest].filter(([who, state]) => who !== author && who !== viewer && !/\[bot\]$/i.test(who) && ['CHANGES_REQUESTED', 'COMMENTED'].includes(state)).map(([who]) => who);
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

export async function readContext(rows: Json[], now = Date.now()) {
  const due = rows.filter((r) => r.number && r.repo && now - (contextAt.get(r.subject) || 0) > CONTEXT_EVERY_MS).slice(0, CONTEXT_MAX);

  due.forEach((r) => contextAt.set(r.subject, now));
  await Promise.all(due.map(async(r) => {
    const out: Json = { ...(nextUpData.context[r.subject] || {}) };
    const fields = [...new Set((r.need as string[]).flatMap((need) => CONTEXT_FIELDS[need] || []))];

    if (fields.length) {
      // One read for every part (the PM: 11 reads against a cap of 8): the PR's own context answers them together.
      const d = await devApi(`/my-work/pr/${ r.repo }/${ Number(r.number) }?fields=${ fields.join(',') }`).catch(() => null);

      if (d && Array.isArray(d.threads)) {
        out.threads = d.threads.map((t: Json) => ({
          id: t.commentId || t.threadId || t.id, body: t.body || t.thread?.[0]?.body || '', resolved: !!(t.resolved ?? t.state?.resolved), lastAuthor: t.lastAuthor || '',
        }));
      }

      if (d && r.need.includes('findings')) {
        const open = (d.localComments || []).filter((c: Json) => !c.submitted_at);

        out.findingsPending = open.filter((c: Json) => c.status !== 'approved').length;
        out.findingsGood = open.filter((c: Json) => c.status === 'approved').length;
      }
      if (d && r.need.includes('drafts')) {
        // Each draft with the comment it answers and who wrote that: the card's quote (cardContent).
        const answered = new Map<string, Json>(draftRows(d).map((row: Json) => [row.id, row]));

        out.drafts = (d.replyDrafts || []).map((draft: Json) => ({
          ...draft, who: answered.get(draft.id)?.author || '', said: answered.get(draft.id)?.said?.text || '',
        }));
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
