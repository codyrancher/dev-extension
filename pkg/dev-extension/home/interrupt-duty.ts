/**
 * Interrupt duty, the person's state across Dev (the Dev menu sets it, the Dev bar shows it). Next up reads
 * it: while it is on, SURE bugs from the Jira queue are issue work in Next up;
 * while it is off (and when it was never set), Next up shows none and does not read the queue. The
 * person's choice, so a dev-api pref (`interruptDuty`, 'on' | 'off'), written only by a press on the
 * toggle (setDuty).
 *
 * Until the release, the deployed dev-api refuses a pref it does not know, so the choice falls back to
 * this browser (interrupt-duty-state.mjs says which copy wins) and the toggle says so with
 * DUTY_LOCAL_NOTE. Another tab follows through the prefs push, or through the `storage` event while the
 * browser's copy is the one in use.
 */
import { reactive, watch } from 'vue';
import { readPrefs, onPrefs, patchPrefs } from '../prefs';
import { DUTY_LOCAL_KEY, dutyOf, dutyRefused } from './interrupt-duty-state.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The switch's one line in the Workbench menu: what turning it on changes. */
export const DUTY_WHAT = 'Adds your team\'s Jira bugs to Next up.';

/** Said beside the toggle while the choice is kept in this browser only. */
export const DUTY_LOCAL_NOTE = 'On this browser only until Workbench is updated';

/** What the toggle shows: on or off, whether that is this browser's copy, a press on its way, and a failure. */
export const duty = reactive({
  on: false, local: false, saving: false, error: '',
});

/** The pref as dev-api last said it: 'on', 'off', or anything else for never set. */
let heardPref: unknown;

function readLocal(): string {
  try {
    return window.localStorage.getItem(DUTY_LOCAL_KEY) || '';
  } catch {
    // Storage blocked (a private window, cleared site data): there is no browser copy.
    return '';
  }
}

function writeLocal(value: string): void {
  try {
    if (value) {
      window.localStorage.setItem(DUTY_LOCAL_KEY, value);
    } else {
      window.localStorage.removeItem(DUTY_LOCAL_KEY);
    }
  } catch {
    // Storage blocked: the choice lasts this visit, which is all that can be done.
  }
}

/** Show what the two copies say now, and drop the browser's copy once dev-api holds the pref. */
function settle(): void {
  const state = dutyOf(heardPref, readLocal());

  if (state.dropLocal) {
    writeLocal('');
  }
  duty.on = state.on;
  duty.local = state.local;
}

/**
 * The person's prefs, as the page heard them (home-data.ts's `home.prefs`, or a push). Held back while a
 * press is on its way, so a refusal's roll-back does not flicker the toggle before the browser's copy lands.
 */
export function takeDutyPrefs(prefs: Json): void {
  heardPref = prefs?.interruptDuty;
  if (!duty.saving) {
    settle();
  }
}

/**
 * The toggle's press: one PATCH /prefs/<owner> `{ op: 'set', path: 'interruptDuty' }`. Shown at once.
 * A dev-api that does not know the pref yet keeps it in this browser instead; any other failure puts the
 * toggle back and says why.
 */
export async function setDuty(on: boolean): Promise<void> {
  const value = on ? 'on' : 'off';

  duty.saving = true;
  duty.error = '';
  duty.on = on;
  try {
    const prefs = await patchPrefs([{ op: 'set', path: 'interruptDuty', value }]);

    heardPref = prefs?.interruptDuty === 'on' || prefs?.interruptDuty === 'off' ? prefs.interruptDuty : value;
    writeLocal('');
  } catch (e) {
    if (dutyRefused(e)) {
      writeLocal(value);
    } else {
      duty.error = `Interrupt duty was not saved: ${ (e as Error)?.message || 'dev-api did not answer' }`;
    }
  } finally {
    duty.saving = false;
    settle();
  }
}

function onStorage(event: StorageEvent): void {
  if (event.key === DUTY_LOCAL_KEY || event.key === null) {
    settle();
  }
}

let watchers = 0;
let stopPrefs: (() => void) | null = null;

/**
 * Follow both copies for as long as the returned stop is not called: this browser's at once, then the
 * prefs (a read the page has usually made already, and every push after it), and other tabs' browser
 * copies. Reads only.
 */
export function watchDuty(): () => void {
  if (!watchers++) {
    settle();
    stopPrefs = onPrefs(takeDutyPrefs);
    readPrefs().then(takeDutyPrefs).catch(() => undefined);
    try {
      window.addEventListener('storage', onStorage);
    } catch {
      // No window (a test): nothing to follow.
    }
  }
  let stopped = false;

  return () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (!--watchers) {
      stopPrefs?.();
      stopPrefs = null;
      try {
        window.removeEventListener('storage', onStorage);
      } catch {
        // As above.
      }
    }
  };
}

// ── The shared API (2026-11-27, the person: "Interrupt duty is more like a global state or action, it's
// not specific to next up"): the Dev menu's toggle and the Dev bar's indicator use these; Next up only reads. ──

/** Whether the person is on interrupt duty now. Never set is off. */
export function interruptDuty(): boolean {
  return duty.on;
}

/**
 * Hear interrupt duty: `callback(on)` now and on every change (this browser, the prefs push, another tab).
 * The answer stops it. Reads only.
 */
export function watchInterruptDuty(callback: (on: boolean) => void): () => void {
  const stopWatching = watchDuty();
  let last: boolean | null = null;
  const tell = () => {
    if (duty.on !== last) {
      last = duty.on;
      callback(duty.on);
    }
  };
  const stopTelling = watch(() => duty.on, tell, { immediate: true });

  return () => {
    stopTelling();
    stopWatching();
  };
}

/** Put interrupt duty on or off: one PATCH of the pref, from a press only (the toggle's). */
export function setInterruptDuty(on: boolean): Promise<void> {
  return setDuty(on);
}
