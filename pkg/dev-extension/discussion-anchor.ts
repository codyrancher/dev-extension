/**
 * A discussion's anchor, kept and read back (discussion-anchor.mjs says what it is and why it is kept where it is).
 *
 * The snapshot is taken once, when the discussion starts (CodeDiscussion), and written only on a person's visit
 * (visit-gate.mjs), like every write to the preferences: an automated tab writes nothing. A discussion from before
 * snapshots, or one started in a tab that wrote nothing, is read from the pull request as it is now instead.
 */
import { readPrefs, patchPrefs } from './prefs';
import { pageVisit } from './visit-gate.mjs';
import { prDetail, prThreads, prFile } from './reviews';
import {
  anchorSnapshot, anchorPrefKey, anchorLookup, rowsOfPatch,
} from './discussion-anchor.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** A snapshot, as discussion-anchor.mjs `anchorSnapshot` makes it. */
export type DiscussionAnchor = ReturnType<typeof anchorSnapshot>;

/** What the pull request says of an anchor now (discussion-anchor.mjs `anchorLookup`). */
export interface AnchorLookup {
  anchor: DiscussionAnchor;
  since: '' | 'posted' | 'resolved' | 'deleted';
  present: boolean;
}

/** The snapshot kept for a conversation, or null for none. */
export async function keptAnchor(conversation: string): Promise<DiscussionAnchor> {
  if (!conversation) {
    return null;
  }
  const prefs = await readPrefs().catch(() => ({} as Json));

  return anchorSnapshot((prefs.discussions || {})[anchorPrefKey(conversation)]?.anchor || null);
}

/**
 * What a snapshot's caller could not give, from the pull request as it is now: the code around the line, the comment
 * a draft or a reply answers, and the place itself when the caller knew only the comment.
 */
async function filledFromPr(snap: Json): Promise<Json> {
  const detail = await prDetail(snap.pr, snap.repo).catch(() => null);

  if (!detail) {
    return snap;
  }
  const now: Json = ['finding', 'draft', 'reply', 'thread'].includes(snap.kind)
    ? anchorLookup({ kind: snap.kind, id: Number(snap.commentId) }, { repo: snap.repo, pr: snap.pr, detail }).anchor
    : null;
  const path = snap.path || now?.path || '';
  const line = snap.line || now?.line || 0;
  const patch = (detail.files || []).find((f: Json) => (f.path || f.filename) === path)?.patch || '';
  const rows = snap.rows.length ? snap.rows : now?.rows?.length ? now.rows : rowsOfPatch(patch, line, snap.side);

  return anchorSnapshot({
    ...snap, path, line, side: snap.path ? snap.side : now?.side || snap.side, rows, replyTo: snap.replyTo || now?.replyTo || null,
  });
}

/**
 * Keep what a discussion that just started is about, under its conversation. Once per conversation: a snapshot
 * already kept is the comment as it was when it started, and is never replaced. Answers whether one is kept.
 */
export async function keepAnchor(conversation: string, input: Json): Promise<boolean> {
  if (!conversation || !input || !pageVisit().visited()) {
    return false;
  }
  if (await keptAnchor(conversation)) {
    return true;
  }
  const snap: Json = anchorSnapshot(input);

  if (!snap) {
    return false;
  }
  const kept = snap.pr && (!snap.rows.length || (['draft', 'reply'].includes(snap.kind) && !snap.replyTo))
    ? await filledFromPr(snap).catch(() => snap)
    : snap;

  return patchPrefs([{
    op: 'set', path: `discussions.${ anchorPrefKey(conversation) }`, value: { session: conversation, at: new Date().toISOString(), anchor: kept },
  }]).then(() => true, () => false);
}

/** A promise that gives up after `ms`, so a slow read never holds a landing. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

/**
 * The anchor as the pull request has it now, and what happened to it since: reads only (the pull request, its
 * threads, and the file at the head for a discussion of lines or a file). Null when nothing could be read in time.
 */
export async function lookAnchor(repo: string, pr: number, want: Json, ms = 6000): Promise<AnchorLookup | null> {
  if (!want || !pr) {
    return null;
  }
  const detail = await within(prDetail(pr, repo), ms).catch(() => null);

  if (!detail) {
    return null;
  }
  const threads = ['draft', 'reply', 'thread'].includes(want.kind) ? await within(prThreads(pr, repo), ms).catch(() => []) : [];
  const head = detail?.meta?.headSha || '';
  const needsFile = ['lines', 'file'].includes(want.kind) && want.path && head &&
    !(want.kind === 'lines' && rowsOfPatch((detail.files || []).find((f: Json) => (f.path || f.filename) === want.path)?.patch || '', want.line, want.side).length);
  const file = needsFile ? await within(prFile(pr, want.path, want.side === 'LEFT' ? (detail?.meta?.baseRef || head) : head, repo), ms).catch(() => null) : null;

  return anchorLookup(want, {
    repo, pr, detail, threads: threads || [], file: typeof file === 'string' ? file : null,
  }) as AnchorLookup;
}
