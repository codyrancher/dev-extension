/**
 * The person's read marks on conversations (conversation-unread.mjs): written on a click on the conversation or a
 * keystroke in it, never because it was on screen, and only on a person's visit (visit-gate.mjs), so a capture or
 * an automated tab writes nothing.
 */
import { readPrefs, patchPrefs, onPrefs } from './prefs';
import type { DevPrefs } from './prefs';
import { pageVisit } from './visit-gate.mjs';
import { CONV_READ_PREFIX, conversationReadAt } from './conversation-unread.mjs';
import { taskDone } from './task-done';

/** The marks as the preferences hold them now and on every change: `{ discussions, since }`. */
export function onReadMarks(listener: (marks: { discussions: DevPrefs['discussions']; since: number }) => void): () => void {
  readPrefs().then((prefs) => listener({ discussions: prefs.discussions || {}, since: Number(prefs.seenSince) || 0 })).catch(() => {});

  return onPrefs((prefs) => listener({ discussions: prefs.discussions || {}, since: Number(prefs.seenSince) || 0 }));
}

/** The marks on their way, so a press that reaches two listeners is still one write. */
const writing = new Map<string, Promise<boolean>>();

/**
 * Mark a conversation read as of `at` (its changedAt): one write, and none when it was read as of then already.
 * Once written, Next up hears it (task-done.ts); `where` is what the caller knows of where it was.
 */
export function markConversationRead(id: string, at: string, where: { workspace?: string; repo?: string; number?: number } = {}): Promise<boolean> {
  if (!id || !at || !pageVisit().visited()) {
    return Promise.resolve(false);
  }
  const key = `${ id }@${ at }`;

  if (!writing.has(key)) {
    writing.set(key, writeRead(id, at).then((wrote) => {
      if (wrote) {
        taskDone({ ...where, conversation: id, task: 'read' });
      }

      return wrote;
    }).finally(() => setTimeout(() => writing.delete(key), 5000)));
  }

  return writing.get(key) as Promise<boolean>;
}

async function writeRead(id: string, at: string): Promise<boolean> {
  const prefs = await readPrefs().catch(() => ({} as DevPrefs));
  const was = conversationReadAt(prefs.discussions || {}, id);

  if (was && was >= at) {
    return true;
  }

  return patchPrefs([{
    op: 'set', path: `discussions.${ CONV_READ_PREFIX }${ id }`, value: { session: id, at: new Date().toISOString(), seenAt: at },
  }]).then(() => true, () => false);
}
