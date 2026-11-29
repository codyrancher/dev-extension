// The third First steps row (onboarding P4, R1): done when the person sends their first message to the agent in the
// side panel, from whatever page they are on. The drawer is on every page, so this listens where the drawer is
// registered (overlay.ts) rather than on My Work. It writes only for a message a person sent: task-done.ts says
// nothing for an automated tab.
import { TASK_DONE_EVENT } from './task-done';
import { isDrawerConversationId } from './conversation-id.mjs';
import { readPrefs, patchPrefs } from './prefs';
import { firstStepsRecord, firstStepsMarkOps } from './first-steps.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

let marking = false;

async function markAsked(): Promise<void> {
  if (marking) {
    return;
  }
  marking = true;
  try {
    const record = firstStepsRecord(await readPrefs());

    if (record && !record.ask) {
      await patchPrefs(firstStepsMarkOps('ask', new Date().toISOString()) as Json);
    }
  } catch {
    // A guide's mark: a failed write leaves the row to be done by the next message.
  } finally {
    marking = false;
  }
}

function onTaskDone(event: Event): void {
  const done = (event as CustomEvent<Json>).detail || {};

  if (done.task === 'replied' && isDrawerConversationId(done.conversation)) {
    markAsked();
  }
}

/** Listen for the first message; answers the way to stop. */
export function listenFirstStepsAsk(): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener(TASK_DONE_EVENT, onTaskDone);

  return () => window.removeEventListener(TASK_DONE_EVENT, onTaskDone);
}
