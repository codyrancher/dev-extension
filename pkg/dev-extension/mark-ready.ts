/**
 * Mark a pull request ready for review: tick its description's checklist, take it out of draft, and move
 * the issue it closes to Review on its board. The workspace rail's step button and reviewers block and
 * My Work's Mark ready both call this, so the two cannot drift apart (they had: My Work only marked it
 * ready). The pure steps are mark-ready.mjs's.
 */
import { prBodyNow, describePr, markReadyForReview, setIssueStatus } from './github';
import { amendPrBody } from './reviews';
import { readyPlan, readyNotice, READY_BOARD_STATUSES } from './mark-ready.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface MarkReadyResult {
  ok: boolean;
  /** Why it failed, as the step that failed said it; '' when it did not. */
  error: string;
  /** What was done, for a notice or a toast: the board's move, or why the board could not move. */
  notice: string;
}

/**
 * `number` in `repo`, marked ready. `issue` is the workspace's own issue when there is one (0 reads the
 * issue the description closes); `workspace` is who asked, kept for the callers' symmetry. Never throws:
 * a failure of the checklist or the mark comes back as `error`, and the board's is only part of `notice`,
 * since the PR is ready either way.
 */
export async function markPrReady(_store: unknown, {
  repo, number, issue = 0,
}: { repo: string; number: number; issue?: number; workspace?: string }): Promise<MarkReadyResult> {
  if (!number) {
    return { ok: false, error: 'There is no PR to mark ready yet.', notice: '' };
  }
  try {
    const plan = readyPlan({ repo, issue, body: await prBodyNow(repo, number) });

    if (plan.tick) {
      await describePr(repo, number, { body: plan.body });
      amendPrBody(number, plan.body, repo);
    }
    await markReadyForReview(repo, number);
    let board: Json = null;
    let boardError = '';

    if (plan.issueRef) {
      board = await setIssueStatus(plan.issueRef.repo, plan.issueRef.number, READY_BOARD_STATUSES).catch((e: Json) => {
        boardError = e?.message || String(e);

        return null;
      });
    }

    return {
      ok: true, error: '', notice: readyNotice({
        number, issueRef: plan.issueRef, board, boardError,
      }),
    };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || String(e), notice: '' };
  }
}
