// What a page decides from the cluster's setup facts (P2's R12, R31, A2, A5), here so node tests run it: whether Dev
// was never set up (the consent card), an earlier Dev is still here (the card with its choice), another tab is setting
// up (follow it), a tab that started setup went away (carry it on), a removal is under way (resume it), or Dev is set
// up as before P2 (an administrator's page brings it up to date, with no card). install-setup.ts reads the facts.
//
// Plain JavaScript; imports only other plain modules.
import { installLeftover } from './install-checks.mjs';

/** The annotation on dev-system that records setup: `{ startedAt, beat, tab, doneAt, pluginUid }`. */
export const SETUP_MARKER = 'dev.rancher.io/setup';

/** How long a silent beat is believed: three of the running tab's fifteen-second beats. */
export const SETUP_BEAT_STALE_MS = 45_000;

/** The marker on a namespace, or null. */
export function markerOf(ns) {
  const text = ns?.metadata?.annotations?.[SETUP_MARKER];

  if (!text) {
    return null;
  }
  try {
    const m = JSON.parse(text);

    return m && typeof m === 'object' && m.startedAt ? m : null;
  } catch {
    return null;
  }
}

/** Whether another tab is running setup right now: a marker with no `doneAt` and a fresh beat from a tab not `tab`. */
export function markerHeldElsewhere(marker, { now = Date.now(), tab = '' } = {}) {
  return !!marker && !marker.doneAt && marker.tab !== tab && now - Number(marker.beat || marker.startedAt || 0) < SETUP_BEAT_STALE_MS;
}

/**
 * What the facts mean: `{ kind, leftover }` with kind `removing` (a removal recorded on the UIPlugin, A2), `fresh`
 * (nothing of Dev's: the consent card), `leftover` (an earlier Dev, R31: the card with its choice), `following`
 * (another tab is setting up), `resume` (setup started and its tab went away, A5), or `set-up` (a cluster set up
 * before P2 has no marker, and stays exactly as it was: no card, the page brings it up to date).
 *
 * `facts`: devSystem, devAgents, devApi, apiService, plugin, marker, services, workspaces, keptFolders, removal.
 */
export function setupSituationOf(facts, {
  now = Date.now(), tab = '', ours = '', apiService = '',
} = {}) {
  const f = facts || {};

  if (f.removal) {
    return { kind: 'removing', leftover: null };
  }
  const reinstalled = !!f.marker?.doneAt && !!f.marker?.pluginUid && !!f.plugin?.metadata?.uid && f.plugin.metadata.uid !== f.marker.pluginUid;
  const leftover = installLeftover({
    devSystem:   f.devSystem,
    devAgents:   f.devAgents,
    devApi:      f.devApi,
    apiService:  f.apiService,
    ours,
    services:    f.services,
    workspaces:  f.workspaces,
    keptFolders: f.keptFolders,
    holder:      f.apiService && f.devSystem?.metadata?.deletionTimestamp ? `APIService ${ apiService }` : '',
  });

  if (leftover.kind === 'terminating') {
    return { kind: 'leftover', leftover };
  }
  if ((!f.devSystem && !f.devAgents && !f.apiService) || (!f.devApi && !f.marker && !f.devAgents && !f.apiService)) {
    return { kind: 'fresh', leftover: leftover.kind === 'folders' ? leftover : { kind: 'none', line: null } };
  }
  if (f.marker && !f.marker.doneAt) {
    return { kind: markerHeldElsewhere(f.marker, { now, tab }) ? 'following' : 'resume', leftover: null };
  }
  if (reinstalled || (!f.devSystem && (f.devAgents || f.apiService))) {
    return { kind: 'leftover', leftover };
  }

  return { kind: 'set-up', leftover: null };
}
