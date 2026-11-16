// Stopping a workspace nobody is using (step 11 of the data-model refactor, CO-11).
//
// A workspace from before leasing runs its own dev server, two to three gigabytes the cluster does not
// get back until its pod goes, and most of the time it sits between conversations. Every open sidebar
// used to stop such a workspace once its agent had been idle for 45 minutes and the tab was not looking
// at it (workspace-status.ts, autoStopIdle). That was a reconciler per tab: each kept its own idle
// clocks in sessionStorage and knew only its own page, so tab B stopped the workspace tab A was looking
// at. Now dev-api does it once, on the lease holder, from what it already holds: the registrar's rows
// and each workspace's agent state from the conversation listing. What only a page knows - that someone
// is looking at the workspace - it is told: a workspace page says so every few minutes while it is
// shown (`POST /workspaces/<name>/presence`), and a workspace said to be looked at within
// IDLE_VIEW_MS is not stopped.
//
// A leased workspace is never stopped: its pod holds the tree and runs nothing, and its tools have leases
// of their own, which dev-api ends. Leased is what the row's identity says (step 17: its Installation's
// label), not whether the name starts with `lte-`, which a leased workspace with a long name does not. Only local workspaces are looked at, as only theirs are
// in the listing; a preview has no agent.
//
// Pure: the clock and the stop are server.mjs's (idleStopTick). Inlined into server.mjs, so every
// top-level name starts with `idle`/`IDLE_`.
import { identityOf } from '../workspace-identity.mjs';

/** How long a workspace's agent must have been idle, with nobody looking, before it is stopped: the page's figure since it began. */
export const IDLE_STOP_MS = 45 * 60_000;

/** How long a page's word that it is looking at a workspace stands: past two of its five-minute reminders. */
export const IDLE_VIEW_MS = 12 * 60_000;

/**
 * Which of the registrar's rows to stop now. `agents` is each workspace's busiest agent state
 * (`working`, `input`, `idle`, `none`); `since` (name -> when it was first seen idle) is the one idle
 * clock, moved here; `viewed` (name -> when a page last said it was looking) and `stopping` (names
 * whose stop is in flight) are read. A workspace that is not a candidate, or is busy, or is looked at,
 * has its clock cleared, so the next idle spell starts from nothing.
 */
export function idleStops(rows, agents, {
  now, since, viewed, stopping,
}) {
  const due = [];
  const listed = new Set();

  for (const row of rows || []) {
    const name = String(row?.name || '');

    listed.add(name);
    const running = row?.state === 'running' || (row?.replicas || 0) > 0;
    const candidate = name && !identityOf(row).leased && !row?.preview && (row?.cluster || 'local') === 'local' && running;
    const looked = viewed.has(name) && now - viewed.get(name) < IDLE_VIEW_MS;
    const state = agents?.[name] || 'none';

    // `none` on a running workspace is a dev server whose conversation is gone: what this is for.
    if (!candidate || looked || stopping.has(name) || state === 'working' || state === 'input') {
      since.delete(name);
      continue;
    }
    if (!since.has(name)) {
      since.set(name, now);
    }
    if (now - since.get(name) >= IDLE_STOP_MS) {
      since.delete(name);
      due.push(name);
    }
  }
  // A workspace that has gone from the list takes its clock with it.
  for (const name of [...since.keys()]) {
    if (!listed.has(name)) {
      since.delete(name);
    }
  }

  return due;
}
