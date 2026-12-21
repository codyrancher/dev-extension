// What a machine removal could not end (M9, W6): the shell's one notice for it (components/machines/MachineNotice.vue,
// drawn by pages/DevShell.vue), so it outlives the page it was asked from, which the removal may take away. dev-api's
// answer names the chats that stayed (`notEnded`) and says so (`said`). No page reaches a chat whose machine workspace
// is gone, so the notice's one action is the fix: end them again.
import { reactive } from 'vue';
import { machineNotEndedSaid } from './machine-words.mjs';

/** The notice on screen, or null: `{ id, said, notEnded }`. One at a time. */
export const machineNotice = reactive({ toast: null });

let made = 0;

/** Put up `notEnded` with what is said of it. */
function put(said, notEnded) {
  made += 1;
  machineNotice.toast = { id: made, said, notEnded };
}

/**
 * A removal's answer as the notice, or null when every chat ended. Only a string id is kept, and only a sentence that
 * dev-api gave: a notice with nothing to say, or nothing to act on, is none.
 */
export function machineNoticeOf(answer) {
  const notEnded = Array.isArray(answer?.notEnded) ? answer.notEnded.filter((id) => typeof id === 'string' && id) : [];
  const said = typeof answer?.said === 'string' ? answer.said.trim() : '';

  return notEnded.length && said ? { said, notEnded } : null;
}

/** Show what a removal answered, when it left chats; whether it did. */
export function showMachineNotice(answer) {
  const notice = machineNoticeOf(answer);

  if (notice) {
    put(notice.said, notice.notEnded);
  }

  return !!notice;
}

/** The person closed it. */
export function closeMachineNotice() {
  machineNotice.toast = null;
}

/**
 * Try again: each chat ended once more by `end` (agent.ts endAgentSession), and the notice goes. One that is not there
 * any more (404) has ended. Any still left come back as the notice, with what is said of them now, beside any that a
 * removal finished meanwhile put up.
 */
export async function retryMachineNotice(end) {
  const asked = machineNotice.toast;

  if (!asked) {
    return;
  }
  machineNotice.toast = null;
  const ended = await Promise.all(asked.notEnded.map((id) => Promise.resolve().then(() => end(id)).then(() => true, (e) => e?.status === 404)));
  const left = asked.notEnded.filter((id, i) => !ended[i]);

  if (left.length) {
    const ids = [...new Set([...(machineNotice.toast?.notEnded || []), ...left])];

    put(machineNotEndedSaid(ids.length), ids);
  }
}
