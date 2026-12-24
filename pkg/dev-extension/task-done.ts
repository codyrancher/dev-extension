/**
 * A task the person finished inside a workspace, said once so Next up can take its card away at once rather than
 * after its next read (nextup-done-removal.md). Dispatched on `window` after the completing write succeeded, never
 * for one that failed or was refused, and never from an automated tab (whose writes the visit gate holds back).
 *
 *   window.addEventListener(TASK_DONE_EVENT, (e) => { const done = (e as CustomEvent<TaskDone>).detail; ... });
 */
import { automationOf } from './visit-gate.mjs';

/** The event's name on `window`. */
export const TASK_DONE_EVENT = 'dev:task-done';

/** What was finished: the write that succeeded. */
export type TaskDoneKind =
  | 'read'                // a conversation's read mark was written (a click, Enter or Space, or typing in it)
  | 'answered'            // a question, permission or dialog in a conversation was answered (or dismissed)
  | 'replied'             // a message was sent to a conversation's agent
  | 'findings-posted'     // the findings went out as a review
  | 'replies-sent'        // the drafted replies were sent (and or a review asked for again)
  | 'review-submitted'    // a review of the person's was submitted on the pull request (an approval among them)
  | 'merged'              // the pull request was merged
  | 'marked-ready'        // the draft was marked ready for review
  | 'reviewers-requested' // reviewers were asked (or asked again)
  | 'ci-rerun'            // the failed checks were run again
  | 'workspace-deleted'   // a merged pull request's workspace was deleted
  | 'agent-started';      // an agent was started on the work (a red PR's fix, feedback to address)

/** The event's detail: what it was about, with whichever of these the place that wrote knows. */
export interface TaskDone {
  task: TaskDoneKind;
  workspace?: string;
  repo?: string;
  number?: number;
  conversation?: string;
}

/** Say that a task was finished: once, after its write succeeded. Nothing from an automated tab. */
export function taskDone(detail: TaskDone): void {
  if (typeof window === 'undefined' || !detail?.task || automationOf(window)) {
    return;
  }
  const clean = Object.fromEntries(Object.entries(detail).filter(([, v]) => v !== undefined && v !== '' && v !== 0)) as unknown as TaskDone;

  window.dispatchEvent(new CustomEvent(TASK_DONE_EVENT, { detail: clean }));
}
