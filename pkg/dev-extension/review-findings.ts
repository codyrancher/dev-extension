// A review's findings and drafted replies, as the workspace's findings section (components/review/FindingsSection.vue)
// goes through them, in the workspace's Findings sheet, on the page and in the workspace modal. What the section
// counts, how its markers read, and the one write that posts every finding as a review.
import { githubBrowserSession, submitReview } from './reviews';
import { movedNote } from './review-anchors.mjs';

/** The verdicts the findings go out as: the stage's own words for each, and the review event it sends. */
export const FINDING_VERDICTS = [
  { id: 'requestChanges', label: 'Ask for changes', event: 'REQUEST_CHANGES' },
  { id: 'shipWithComments', label: 'Ship it with comments', event: 'APPROVE' },
  { id: 'postComments', label: 'Post comments', event: 'COMMENT' },
];

/**
 * The ways the drafted replies go out, once every one is marked good: the replies as one review, the replies and a
 * review asked for again, or only the asking. Three different sends, so a split button, not a verdict.
 */
export const REPLY_SENDS = [
  { id: 'send', label: 'Send the replies', icon: 'icon-github' },
  { id: 'sendRerequest', label: 'Send and re-request review', icon: 'icon-github' },
  { id: 'rerequest', label: 'Only re-request review', icon: 'icon-github' },
];

/** The two sections that hold the findings: "so far" while the agent reviews, "to go through" once it is done. */
export const FINDINGS_SECTIONS = ['findings', 'findings-so-far'];

type Thread = {
  id?: number | string;
  local?: boolean;
  answered?: boolean;
  status?: string;
  fresh?: boolean;
  where?: string;
  drafts?: { status?: string }[];
  attachments?: { path?: string; name?: string }[];
};

/** Every unposted finding and how many are marked good; ready when all of them are. Null with none. */
export function findingsTally(items: Thread[] = []): { all: number; good: number; ready: boolean } | null {
  const findings = items.filter((c) => c.local && !c.answered);

  if (!findings.length) {
    return null;
  }
  const good = findings.filter((c) => c.status === 'approved').length;

  return { all: findings.length, good, ready: good === findings.length };
}

/** Every drafted reply in a run of threads and how many are marked good. Null with none. */
export function repliesTally(items: Thread[] = []): { all: number; good: number; ready: boolean } | null {
  const drafts = items.filter((c) => !c.local).flatMap((c) => c.drafts || []);

  if (!drafts.length) {
    return null;
  }
  const good = drafts.filter((d) => d.status === 'approved').length;

  return { all: drafts.length, good, ready: good === drafts.length };
}

/**
 * Whether one item still needs the person: a finding until it is marked good, a thread while a drafted reply in it
 * is not. '' for a thread with nothing of yours to mark.
 */
export function markState(c: Thread): 'todo' | 'good' | '' {
  if (c.local) {
    return c.answered ? '' : c.status === 'approved' ? 'good' : 'todo';
  }
  if (c.drafts?.length) {
    return c.drafts.every((d) => d.status === 'approved') ? 'good' : 'todo';
  }

  return '';
}

/** The pager's markers (UiPager `items`). */
export function markersOf(items: Thread[] = []): { key: number | string; label: number; state: string; fresh: boolean; name: string }[] {
  return items.map((c, n) => ({
    key: c.id || n, label: n + 1, state: markState(c), fresh: !!c.fresh, name: c.where || '',
  }));
}

/** The next item still to go after `from`, going round; -1 when none is. */
export function nextToGo(items: Thread[] = [], from = -1): number {
  for (let step = 1; step <= items.length; step++) {
    const i = (from + step) % items.length;

    if (markState(items[i]) === 'todo') {
      return i;
    }
  }

  return -1;
}

/** "1 marked good · 1 to go", or "All 2 marked good"; `short` for a phone: "1 good · 1 to go". */
export function countLine(tally: { all: number; good: number } | null, short = false): string {
  if (!tally) {
    return '';
  }
  if (tally.good === tally.all) {
    return `All ${ tally.all } marked good`;
  }

  return `${ tally.good } ${ short ? 'good' : 'marked good' } · ${ tally.all - tally.good } to go`;
}

/** How many images or recordings posting would upload: a text file is inlined and needs no browser session. */
export function uploadsIn(items: Thread[] = []): number {
  return items
    .filter((c) => c.local && !c.answered)
    .reduce((total, c) => total + (c.attachments || []).filter((a) => !/\.(txt|log|md|json|ya?ml)$/i.test(String(a.path || a.name || ''))).length, 0);
}

/**
 * What stops a review from posting before it is asked for: with evidence to upload, a shared browser signed out of
 * GitHub, because a review whose evidence fails to upload is refused whole, after a minute per image. '' when nothing
 * does; a probe that cannot answer says nothing, since this is a warning in front of something already chosen.
 */
export async function uploadBlocker(uploads = 0): Promise<string> {
  if (uploads <= 0) {
    return '';
  }
  const session = await githubBrowserSession();

  return session.signedIn ? '' : `${ session.detail } Nothing has been submitted.`;
}

/** Every finding marked good, as one review on GitHub with `event` and `note` at its top; answers what to say. */
export async function postFindings(pr: number, repo: string, event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES', note = ''): Promise<string> {
  const what = event === 'REQUEST_CHANGES' ? 'as changes to make' : event === 'APPROVE' ? 'as an approval' : 'as review comments';
  const { url, posted, moved } = await submitReview(pr, repo, event, note);

  return `${ posted } comment${ posted === 1 ? '' : 's' } posted to PR #${ pr } ${ what }.${ movedNote(moved) }${ url ? ` ${ url }` : '' }`;
}
