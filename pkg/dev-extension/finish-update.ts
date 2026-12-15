// Finish the update, run from the page (multi-user phase 2, P2.13 part 3; design B1, design review 2.1 and R3-B1).
//
// Finish is dev-api's migrations, pressed by an administrator: each step not applied is planned (POST plan), the sheet
// shows what becomes whose from the plans' counts, and the press applies each in registry order (POST apply with the
// plan's hash, and the chooser's pick for person-adopt), following each until it stops running. /system/counts is read
// before and after, and each step is verified (`?verify=1`). Undo restores what phase 2's steps applied, last first,
// or since multi-user phase 3 only phase 3's two (decision 14).
// The words are finish-update.mjs's; the sheet is components/version/FinishUpdateSheet.vue.
//
// The run lives here, not in the sheet: × closes the sheet and the run goes on, and opening it again shows where it is.
import { reactive } from 'vue';
import { devFetch, DEV_API, readMe, meNow } from './api';
import { markFinish } from './install-state';
import { meRecordFinishForm } from './me-record.mjs';
import {
  finishUpdatePending, finishUpdateWhole, finishUpdateTiles, finishUpdateChoice, finishUpdateAdopted, finishUpdateCountsDiffer, finishUpdateFormFrom, finishUpdateUndoAsk, finishUpdateUndoFailed,
  finishUpdateUndoSteps, finishUpdateOwnSteps, finishUpdateOrdered, FINISH_UPDATE_UNDO, FINISH_UPDATE_PHASE2,
} from './finish-update.mjs';
import { readKept, writeKept } from './page-memory.mjs';
import { setFinishProbe } from './page-calls';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How often a running step is read while it runs, and how long one is followed before it is called stopped. */
const FINISH_POLL_MS = 1500;
const FINISH_FOLLOW_MS = 15 * 60_000;
/**
 * The pauses before each read again of a step whose read failed or answered something that is not its state (N=27),
 * about half a minute in all, longer than dev-api takes to come back: only then is it a stop.
 */
const FINISH_UNCLEAR_PAUSE_MS = [500, 1000, 2000, 4000, 8000, 15_000];
/** How many of this tab's Finish notes `window.__devCalls.finish()` keeps. */
const FINISH_NOTES_KEPT = 40;
/** This browser has opened the sheet once: the version section's face stops pulsing. */
const FINISH_SEEN = 'finish.seen';

/** `at`: the step's place in the whole Finish, counted from 1 (design review R5-S1). */
interface FinishStep { name: string; label: string; hash: string; at: number }

export const finishRun = reactive<{
  open: boolean;
  form: 'needed' | 'setup' | 'agent' | 'browser';
  state: string;
  steps: FinishStep[];
  /** How many steps the whole Finish has, those applied before this plan included. */
  total: number;
  done: number;
  failedAt: number;
  reason: string;
  tiles: Record<string, number>;
  choice: Json;
  picked: string;
  changed: boolean;
  differ: Json;
  /** The pressing administrator's user id, so "yours" is said to them. */
  me: string;
  undo: boolean;
  backTo: string;
  /** GET /system/migrations' entries as last read, null unread (or not this person's to read). */
  migrations: Json[] | null;
  /**
   * The person person-adopt's record is for, `{ userId, name }`, read once phase 3's form is left (null unread): whose
   * agent the version section's line names (design review of phase 3, 6.4).
   */
  adopted: Json;
  seen: boolean;
  /** `?finish-preview=` draws this instead, and nothing is pressed. */
  preview: string;
  busy: boolean;
}>({
  open:       false,
  form:       'needed',
  state:      '',
  steps:      [],
  total:      0,
  done:       0,
  failedAt:   0,
  reason:     '',
  tiles:      {},
  choice:     null,
  picked:     '',
  changed:    false,
  differ:     null,
  me:         '',
  // The release's own (R2-F2): R2 has no Undo, so neither has its run.
  undo:       FINISH_UPDATE_UNDO,
  backTo:     '',
  migrations: null,
  adopted:    null,
  seen:       readKept(FINISH_SEEN) === '1',
  preview:    '',
  busy:       false,
});

/** What runs when the sheet is done and closed: the ready card's Continue goes on to My Work (design review R3-B1). */
let afterDone: (() => void) | null = null;
/** Counts as read before the press, for after it (M8). */
let countsBefore: Json = null;

const api = (path: string, init?: RequestInit) => devFetch(`${ DEV_API }${ path }`, init);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const why = (e: Json) => String(e?.message || e || '').slice(0, 300);

/** Each call of this tab's Finish runs that failed or answered unclearly, and each stop, with why (N=27). */
const finishNotes: { at: string; step: string; what: string; why: string }[] = [];

function noteFinish(step: string, what: string, cause = ''): void {
  finishNotes.push({
    at: new Date().toISOString(), step, what, why: cause.slice(0, 300),
  });
  if (finishNotes.length > FINISH_NOTES_KEPT) {
    finishNotes.shift();
  }
}

setFinishProbe(() => ({
  state: finishRun.state, done: finishRun.done, failedAt: finishRun.failedAt, reason: finishRun.reason, notes: finishNotes.slice(),
}));

/** A failed call as `window.__devCalls.finish()` names it: its status and its message. */
const failedCall = (e: Json) => [e?.status ? `HTTP ${ e.status }` : '', why(e)].filter(Boolean).join(': ');

/** person-adopt's kept plan run: whose its record is (finish-update.mjs finishUpdateAdopted). */
async function readAdopted(): Promise<Json> {
  return finishUpdateAdopted((await api('/system/migrations/person-adopt').catch(() => null))?.report);
}

/**
 * GET /system/migrations, kept for the version section and the install hold. A refusal (not an administrator) is null.
 * With only phase 3's steps left, whose agent they are is read once too, for the version section's line.
 */
export async function readMigrations(): Promise<Json[] | null> {
  try {
    const answer = await api('/system/migrations');

    finishRun.migrations = Array.isArray(answer?.migrations) ? answer.migrations : null;
  } catch (e: Json) {
    if (e?.status === 403 || e?.status === 404) {
      finishRun.migrations = null;
    }
  }
  if (!finishRun.adopted && finishRun.migrations && ['agent', 'browser'].includes(finishUpdateFormFrom(finishRun.migrations, null))) {
    finishRun.adopted = (await readAdopted()).adopt;
  }

  return finishRun.migrations;
}

/**
 * Open the sheet. `form` is which Finish (the gate's or the version section's); `undo` opens it in its Undo state;
 * `after` runs when a done sheet is closed. A run already going is shown as it is.
 */
export function openFinish({
  form = 'needed', undo = false, after = null, backTo = '',
}: { form?: string; undo?: boolean; after?: (() => void) | null; backTo?: string } = {}): void {
  finishRun.open = true;
  finishRun.preview = '';
  finishRun.backTo = backTo;
  afterDone = after;
  if (!finishRun.seen) {
    finishRun.seen = true;
    writeKept(FINISH_SEEN, '1');
  }
  if (finishRun.busy) {
    return;
  }
  finishRun.form = form === 'setup' || form === 'agent' || form === 'browser' ? form : 'needed';
  if (undo) {
    finishRun.state = 'undo';

    return;
  }
  void planFinish();
}

/** Close the sheet; a run goes on (design 2.1, Running). A done sheet runs what was waiting on it. */
export function closeFinish(): void {
  finishRun.open = false;
  finishRun.preview = '';
  if (['done', 'someone-finished', 'undone'].includes(finishRun.state)) {
    const after = afterDone;

    afterDone = null;
    after?.();
  }
}

/** Plan every step that is not applied, and draw what Finish would do. */
export async function planFinish(changed = false): Promise<void> {
  finishRun.state = 'loading';
  finishRun.reason = '';
  finishRun.changed = false;
  finishRun.differ = null;
  try {
    const me = await readMe();

    finishRun.me = String(me?.userId || '');
    countsBefore = await api('/system/counts').catch(() => null);
    const first = await readMigrations();

    if (!first) {
      throw new Error('Workbench could not read its steps.');
    }
    const plans: Record<string, Json> = {};

    for (const entry of finishUpdatePending(first)) {
      plans[entry.name] = await api(`/system/migrations/${ entry.name }/plan`, { method: 'POST', body: '{}' });
    }
    // A plan with nothing to do is applied once it is made (2.8), so the steps are what is still left after planning,
    // the gate's five first (finishUpdateOrdered).
    const list = finishUpdateOrdered(await readMigrations() || first);
    const left = finishUpdatePending(list);

    finishRun.form = finishUpdateFormFrom(list, me) as 'needed' | 'setup' | 'agent' | 'browser';
    // Counted in the whole Finish (design review R5-S1): carried on after a stop at step 4, the sheet runs "Step 4 of 5";
    // phase 3's and phase 4's forms count their own steps.
    const whole = finishUpdateWhole(list, finishUpdateOwnSteps(list, finishRun.form));

    finishRun.steps = left.map((e: Json) => ({
      name: e.name, label: String(e.label || e.name), hash: String(plans[e.name]?.hash || e.planned?.hash || ''), at: whole.indexOf(e.name) + 1,
    }));
    finishRun.total = whole.length;
    finishRun.done = 0;
    finishRun.failedAt = 0;
    // Phase 3's and phase 4's forms move no tile kind: person-adopt's old count would be read as this step's.
    finishRun.tiles = finishRun.form === 'agent' || finishRun.form === 'browser' ? {} : finishUpdateTiles(list) as Record<string, number>;
    // Carried on after a stop, person-adopt is applied and not planned again: the sheet still names whose the work
    // becomes, the person its record is for (design review R4-M4), as phase 3's form names whose agent it is.
    finishRun.choice = plans['person-adopt'] ? finishUpdateChoice(plans['person-adopt'].report) : await readAdopted();
    finishRun.picked = finishRun.choice.picked;
    finishRun.changed = changed;
    finishRun.state = !left.length ? 'someone-finished' : finishRun.choice.candidates.length ? 'choose' : 'planned';
  } catch (e: Json) {
    finishRun.reason = why(e);
    finishRun.state = 'could-not-plan';
  }
}

/** The chooser's pick. */
export function pickFinishPerson(userId: string): void {
  finishRun.picked = String(userId || '');
}

/**
 * Follow one step until it stops running; answers its entry with its newest report. Only the step's own state decides
 * (N=27): a read that failed, or answered something else (a body that is not JSON reads as `{}`), is read again after
 * each of FINISH_UNCLEAR_PAUSE_MS's pauses, and throws once they are spent, naming what failed.
 */
async function followStep(name: string): Promise<Json> {
  const until = Date.now() + FINISH_FOLLOW_MS;
  let unclear = 0;

  while (Date.now() < until) {
    let entry: Json = null;
    let cause = '';

    try {
      entry = await api(`/system/migrations/${ name }`);
    } catch (e: Json) {
      cause = failedCall(e);
    }
    if (entry && typeof entry === 'object' && entry.name === name && typeof entry.applied === 'boolean') {
      if (!entry.running) {
        return entry;
      }
      unclear = 0;
      await pause(FINISH_POLL_MS);
      continue;
    }
    cause ||= `the answer was not ${ name }'s state`;
    noteFinish(name, 'read', cause);
    if (unclear >= FINISH_UNCLEAR_PAUSE_MS.length) {
      throw new Error(`${ name } could not be read: ${ cause }`);
    }
    await pause(FINISH_UNCLEAR_PAUSE_MS[unclear++]);
  }
  throw new Error(`${ name } was still running after ${ FINISH_FOLLOW_MS / 60_000 } minutes.`);
}

/** The first failed item's reason in an entry's newest report, as the sheet may quote it: the step's own words first. */
function failureOf(entry: Json): string {
  const failed = Object.values(entry?.report?.results || {}).find((r: Json) => r?.state === 'failed') as Json;

  return [entry?.label, failed?.why].filter(Boolean).join(': ') || String(entry?.label || '');
}

/** The press: apply each step left, in order, then check that everything is where it was. */
export async function pressFinish(): Promise<void> {
  if (finishRun.busy || finishRun.preview) {
    return;
  }
  finishRun.busy = true;
  finishRun.reason = '';
  try {
    // Someone may have finished while the sheet was open: nothing is left, and nothing is pressed.
    const list = await readMigrations();
    // Try again after this sheet's own run stopped, maybe where only a call failed (N=27).
    const stopped = finishRun.failedAt > 0;

    finishRun.failedAt = 0;
    if (list && !finishUpdatePending(list).length) {
      // That run, which the server finished after all: it is finished, and checked as any is.
      if (stopped) {
        finishRun.state = 'running';
        finishRun.done = finishRun.steps.length;
        await checkAfter();

        return;
      }
      finishRun.state = 'someone-finished';
      await finished();

      return;
    }
    finishRun.state = 'running';
    for (let k = finishRun.done; k < finishRun.steps.length; k++) {
      const step = finishRun.steps[k];
      const person = step.name === 'person-adopt' && finishRun.choice?.candidates?.length ? finishRun.picked : '';
      let sent = '';

      try {
        await api(`/system/migrations/${ step.name }/apply`, { method: 'POST', body: JSON.stringify({ hash: step.hash, ...(person ? { person } : {}) }) });
      } catch (e: Json) {
        if (e?.status === 409) {
          // The source changed after it was planned: planned again, and the person sees the new numbers.
          finishRun.busy = false;
          await planFinish(true);
          if (finishRun.state !== 'could-not-plan') {
            finishRun.state = 'changed';
          }

          return;
        }
        // The press may have reached dev-api, and a step that is applied is applied (N=27): its state decides.
        sent = failedCall(e);
        noteFinish(step.name, 'apply', sent);
      }
      let entry = await followStep(step.name);

      // Said twice, a pause apart, before it is a stop: one answer is not the step's last word (N=27).
      if (entry.applied !== true) {
        await pause(FINISH_POLL_MS);
        entry = await followStep(step.name);
      }
      if (entry.applied !== true) {
        finishRun.failedAt = k + 1;
        finishRun.reason = sent ? `${ step.label }: ${ sent }` : failureOf(entry);
        finishRun.state = 'failed';
        noteFinish(step.name, 'stopped', finishRun.reason);
        // A step after the gate's five (finishUpdateOrdered): those are applied, so GET /me is read again and the card lifts.
        if (!FINISH_UPDATE_PHASE2.includes(step.name)) {
          await finished().catch(() => undefined);
        }

        return;
      }
      finishRun.done = k + 1;
    }
    await checkAfter();
  } catch (e: Json) {
    finishRun.failedAt = finishRun.done + 1;
    finishRun.reason = why(e);
    finishRun.state = 'failed';
    noteFinish(finishRun.steps[finishRun.done]?.name || '', 'stopped', finishRun.reason);
  } finally {
    finishRun.busy = false;
  }
}

/** After the last step: the counts again and each step's own check (M8, M11, M12). */
async function checkAfter(): Promise<void> {
  const after = await api('/system/counts').catch(() => null);
  const differ = countsBefore && after ? finishUpdateCountsDiffer(countsBefore, after) : null;
  let verified = true;

  for (const step of finishRun.steps) {
    const entry = await api(`/system/migrations/${ step.name }?verify=1`).catch(() => null);

    if (entry?.verify && entry.verify.ok === false) {
      verified = false;
    }
  }
  finishRun.differ = differ;
  finishRun.state = differ || !verified ? 'counts-differ' : 'done';
  await finished();
}

/**
 * Finish is done (or undone): this person's record and every step are read again, so the gate and Settings follow. A
 * GET /me still answering 409 (a step left unapplied, N=21) keeps its form, so the card stays, as the probe has it.
 */
async function finished(): Promise<void> {
  const me = await readMe(true);

  markFinish(meRecordFinishForm(me) || meNow.finish);
  await readMigrations();
}

/**
 * Undo (R1): restore what the update's steps applied, last first (design 2.1): phase 3's two where the registry has
 * them, never person-adopt then (decision 14), else phase 2's (finish-update.mjs finishUpdateUndoSteps). Each step is
 * asked for exactly what its runner says is restorable (finish-update.mjs's `finishUpdateUndoAsk`), so a step that
 * stopped partway is undone, one applied before a later plan of it is still put back, and a restore that failed is
 * asked again by Try again.
 */
export async function pressUndo(): Promise<void> {
  if (finishRun.busy || finishRun.preview) {
    return;
  }
  finishRun.busy = true;
  finishRun.state = 'undoing';
  finishRun.reason = '';
  try {
    const steps = finishUpdateUndoSteps(await readMigrations() || finishRun.migrations);

    for (const name of [...steps].reverse()) {
      let entry = await api(`/system/migrations/${ name }`).catch((e: Json) => (e?.status === 404 ? null : Promise.reject(e)));

      if (entry?.running) {
        entry = await followStep(name);
      }
      const ids = finishUpdateUndoAsk(entry);

      if (!ids.length) {
        continue;
      }
      // A 409 is a step that changed under the press (someone else's restore): what is still restorable says.
      await api(`/system/migrations/${ name }/restore`, { method: 'POST', body: JSON.stringify({ ids }) })
        .catch((e: Json) => (e?.status === 409 ? null : Promise.reject(e)));
      const failed = finishUpdateUndoFailed(await followStep(name), ids);

      if (failed.length) {
        throw new Error([entry?.label, failed[0].why].filter(Boolean).join(': '));
      }
    }
    finishRun.state = 'undone';
    finishRun.done = 0;
    await finished();
  } catch (e: Json) {
    finishRun.reason = why(e);
    finishRun.state = 'undo-failed';
  } finally {
    finishRun.busy = false;
  }
}

/** Draw a preview's run (`?finish-preview=<state>`): nothing is read, and the sheet's presses do nothing. */
export function previewFinish(run: Json): void {
  Object.assign(finishRun, {
    open: true, preview: String(run.preview || ''), form: run.form, state: run.state, steps: run.steps, total: run.total || 0, done: run.done, failedAt: run.failedAt, reason: run.reason, tiles: run.tiles, choice: run.choice, picked: run.picked, changed: run.changed, differ: run.differ, me: run.me, backTo: run.backTo,
  });
}
