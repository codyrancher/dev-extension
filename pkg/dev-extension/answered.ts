// The person's answers in this browser (answered.mjs): dismissed notices, integrations put off with
// "Later" until dev-api keeps `setupLater` in their preferences, and integration asks already shown.
// Per person, since two people may share a browser; reactive, so a dismissal in one tab hides the thing
// in the others too (the `storage` event).
import { reactive } from 'vue';
import { readKept, writeKept } from './page-memory.mjs';
import { answeredRead, answeredHas, answeredSet } from './answered.mjs';
import { currentOwner } from './api';

export const answeredState = reactive<{ ready: boolean; owner: string; map: Record<string, { fp: string; at: number }> }>({
  ready: false, owner: '', map: {},
});

let loading: Promise<void> | null = null;

function keyOf(owner: string): string {
  return `answered.${ owner || 'anyone' }`;
}

/** Read this person's answers once per page; `ready` turns true even when the person cannot be read. */
export function loadAnswered(): Promise<void> {
  if (!loading) {
    loading = currentOwner().catch(() => '').then((owner) => {
      answeredState.owner = owner;
      answeredState.map = answeredRead(readKept(keyOf(owner)));
      answeredState.ready = true;
      try {
        window.addEventListener('storage', (event) => {
          if (event.key === `dev-extension.${ keyOf(answeredState.owner) }`) {
            answeredState.map = answeredRead(event.newValue || '');
          }
        });
      } catch {
        // No window: nothing to follow.
      }
    });
  }

  return loading;
}

/** Whether `id` was answered for `fp` (any fingerprint when undefined). */
export function isAnswered(id: string, fp?: string): boolean {
  return answeredHas(answeredState.map, id, fp);
}

/** Answer `id` at `fp`, in this tab and every other tab of this browser: onto what is stored, so no other tab's answer is lost. */
export function markAnswered(id: string, fp = ''): void {
  answeredState.map = answeredSet(answeredStored(), id, fp, Date.now());
  writeKept(keyOf(answeredState.owner), JSON.stringify(answeredState.map));
}

/** The answers as this browser's storage holds them now, not this tab's copy: what tells which tab claimed something. */
export function answeredStored(): Record<string, { fp: string; at: number }> {
  return answeredRead(readKept(keyOf(answeredState.owner)));
}
