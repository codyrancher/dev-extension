// Marking a pull request ready for review, as the workspace rail does it and My Work does it (mark-ready.ts):
// the description's checklist ticked, out of draft, and the issue it closes moved to Review on its board.
// The steps that need no network are here, so a node test holds both callers to the same three things.
import { tickAllTasks } from './pr-body.mjs';
import { closingRefs } from './linked-refs.mjs';

/** The board statuses an issue moves to once its PR is up for review, in the order they are tried. */
export const READY_BOARD_STATUSES = ['review', 'in review'];

/**
 * What marking ready will do to a PR whose description is `body`: the description with every task box
 * ticked (`tick` when that changes it), and the issue whose board moves - the workspace's own issue when
 * it has one, else the first one the description closes.
 */
export function readyPlan({ repo, issue = 0, body = '' }) {
  const checked = tickAllTasks(body || '');

  return {
    body:     checked,
    tick:     checked !== (body || ''),
    issueRef: Number(issue) > 0 ? { repo, number: Number(issue) } : closingRefs(body || '', repo)[0] || null,
  };
}

/**
 * What the rail's notice and My Work's toast say once it is done, the board's move or its failure included.
 *
 * @param {{ number: number, issueRef?: { number: number } | null, board?: { changed?: boolean, name?: string, project?: string } | null, boardError?: string }} done
 */
export function readyNotice({
  number, issueRef = null, board = null, boardError = '',
}) {
  return [
    `PR #${ number } checklist checked and marked ready for review.`,
    board?.changed && issueRef ? `#${ issueRef.number } is now ${ board.name } on ${ board.project || 'its board' }.` : '',
    boardError && issueRef ? `Issue #${ issueRef.number } board status could not be set to Review: ${ boardError }` : '',
  ].filter(Boolean).join(' ');
}
