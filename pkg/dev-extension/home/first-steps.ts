// First steps on My Work (onboarding P4, design section 1): the page's half of first-steps.mjs. It reads the record
// from the person's preferences, the offers from the queue, the workspaces and their statuses, and writes the record:
// started by a press (Connect GitHub with no workspace), marked when the page sees a step happen (on a person's visit
// only, visit-gate.mjs), hidden by a press. Nothing here is drawn; FirstSteps.vue draws `firstStepsNow()`.
import { reactive } from 'vue';
import { home, homeRepo } from './home-data';
import { firstWork } from '../row-actions.mjs';
import { patchPrefs } from '../prefs';
import { knownStatus, workspaceStatuses } from '../workspace-status';
import { pageVisit } from '../visit-gate.mjs';
import {
  firstStepsRecord, firstStepsView, firstStepsObserved, firstStepsShouldStart, firstStepsStartOps, firstStepsMarkOps, firstStepsPreview,
} from '../first-steps.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What lasts the visit: the list closed in it, and which ready rows were opened (they stop pulsing). */
export const firstStepsVisit = reactive({ closedHere: false, seen: {} as Record<string, boolean>, writing: '' });

/**
 * `?first=<state>` on My Work draws that state of the list from example data (first-steps.mjs FIRST_STEPS_PREVIEWS),
 * read once when this loads, and writes nothing: a capture's and visual-parity's way to see every state.
 */
const PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('first') || '');

export function firstStepsPreviewing(): boolean {
  return !!PREVIEW && !!firstStepsPreview(PREVIEW);
}

/** The record as stored, or null (the preview's, while previewing). */
export function firstStepsRecordNow(): Json {
  return firstStepsPreviewing() ? firstStepsPreview(PREVIEW)?.record : firstStepsRecord(home.prefs);
}

function statusesNow(): Record<string, Json> {
  const out: Record<string, Json> = {};

  for (const w of home.workspaces || []) {
    const s = knownStatus(w.name);

    if (s) {
      out[w.name] = s;
    }
  }

  return out;
}

/** The list as drawn now (first-steps.mjs firstStepsView), or null when it is not drawn. */
export function firstStepsNow(): Json {
  if (firstStepsPreviewing()) {
    return firstStepsView({ ...(firstStepsPreview(PREVIEW, Date.now()) as Json), seen: firstStepsVisit.seen });
  }
  const record = firstStepsRecordNow();

  if (!record) {
    return null;
  }
  const offers = firstWork(home.queue.work);

  return firstStepsView({
    record,
    offers:      { issue: offers.find((o: Json) => o.kind === 'issue')?.row || null, review: offers.find((o: Json) => o.kind === 'review')?.row || null },
    workspaces:  home.workspaces as Json,
    statuses:    statusesNow(),
    defaultRepo: homeRepo(),
    now:         Date.now(),
    closedHere:  firstStepsVisit.closedHere,
    seen:        firstStepsVisit.seen,
  });
}

/** Whether the setup widget draws First steps rather than being absent: the record exists and is not finished. */
export function firstStepsShown(): boolean {
  return !!firstStepsNow();
}

/** Ask for the statuses of the workspaces a row may follow; the store's pushes keep them current after that. */
export function readFirstStepsStatuses(): void {
  if (firstStepsRecordNow() && home.workspaces?.length) {
    workspaceStatuses(home.workspaces as Json).catch(() => undefined);
  }
}

/**
 * GitHub was just connected: start the list when this person has no workspace and no record (G-8). A press wrote the
 * token, so this write is the person's too. Never throws.
 */
export async function startFirstStepsIfNew(): Promise<void> {
  try {
    const firstWorkStep = (home.setup?.steps || []).find((s: Json) => s.id === 'first-work');

    if (!home.workspacesLoaded || (firstWorkStep && firstWorkStep.state === 'done')) {
      return;
    }
    if (firstStepsShouldStart(home.prefs || {}, home.workspaces)) {
      await patchPrefs(firstStepsStartOps() as Json);
    }
  } catch {
    // The list is a guide; a failed write leaves My Work as it was before P4.
  }
}

/** One mark the person pressed for (Hide first steps). */
export function markFirstSteps(key: string, value: Json): Promise<unknown> {
  if (firstStepsPreviewing()) {
    return Promise.resolve();
  }

  return patchPrefs(firstStepsMarkOps(key, value) as Json).catch(() => undefined);
}

let pendingFor = '';

/**
 * What the page has seen happen, written once and only on a person's visit (a capture or an automated tab writes
 * nothing): a draft pull request on the fix's workspace, a posted review on the review's, and the closing mark when
 * the last row is done.
 */
export function noteFirstSteps(): void {
  const record = firstStepsRecordNow();

  if (!record || firstStepsPreviewing()) {
    return;
  }
  const ops: Json[] = firstStepsObserved(record, { workspaces: home.workspaces as Json, statuses: statusesNow(), now: new Date() });

  if (record.fix && record.review && record.ask && !record.closed) {
    firstStepsVisit.closedHere = true;
    ops.push(...firstStepsMarkOps('closed', new Date().toISOString()));
  }
  const key = ops.map((o) => o.path).join(',');

  if (!ops.length || key === pendingFor) {
    return;
  }
  pendingFor = key;
  pageVisit().onVisit(() => {
    patchPrefs(ops).catch(() => undefined).finally(() => {
      pendingFor = '';
    });
  });
}
