// How the page reads through ui-aggregator-api while it is still being rolled out (step C3): the
// aggregator first, and dev-api's service proxy - the route every read took before - only while the
// aggregator is not there to ask. A plain module, so the tests run it with fakes; api.ts wires it.
//
// "Not there" is the same two answers as for a change (ui-aggregator-write.mjs): a 404 (the group is
// not served: an old cluster, or an older aggregator pod in a roll that does not know the resource)
// and a 503 (the APIService is not available, or the aggregator could not read dev-api: dev-api down
// or rolling, or its token not accepted yet). Every other failure is an answer and is shown: a 403 is
// the person not having the right to read it, which is theirs to see.
//
// What comes back is dev-api's own document, exactly as its old route and its pushed frames carry it
// (`{rev, changedAt, checkedAt, workspaces}` and `{at, checkedAt, holder, error, statuses}`, keys in
// that order), so everything that took a frame or a read before takes this unchanged, and a poll that
// brings back what a frame brought compares equal (events.ts, newsOf).

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_WORKSPACES, UI_AGG_STATUSES,
} from './ui-aggregator-api/names.mjs';
import { uiAggOnGroup } from './ui-aggregator-group.mjs';
import { uiAggAbsent } from './ui-aggregator-write.mjs';

/** The two lists under the cluster's apiserver, across every workspace's namespace. */
export let UI_AGG_WORKSPACES_PATH = '';
export let UI_AGG_STATUSES_PATH = '';

uiAggOnGroup(() => {
  UI_AGG_WORKSPACES_PATH = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/${ UI_AGG_WORKSPACES }`;
  UI_AGG_STATUSES_PATH = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/${ UI_AGG_STATUSES }`;
});

/** The workspaces List as dev-api's /registrar document, or null when it is not a List. */
export function uiAggRegistrarOf(list) {
  if (!list || !Array.isArray(list.items)) {
    return null;
  }
  const meta = list.metadata || {};

  return {
    rev: Number(meta.rev) || 0, changedAt: String(meta.changedAt || ''), checkedAt: String(meta.checkedAt || ''), workspaces: list.items.map((item) => item.status),
  };
}

/** The workspacestatuses List as dev-api's /workspaces/status document, or null when it is not a List. */
export function uiAggStatusesOf(list) {
  if (!list || !Array.isArray(list.items)) {
    return null;
  }
  const meta = list.metadata || {};

  return {
    at:        String(meta.at || ''),
    checkedAt: String(meta.checkedAt || ''),
    holder:    String(meta.holder || ''),
    error:     String(meta.error || ''),
    statuses:  Object.fromEntries(list.items.map((item) => [item.metadata?.name, item.status])),
    // Absent when dev-api's document had none to give (a replica that is not deriving).
    ...(meta.stages && typeof meta.stages === 'object' ? { stages: meta.stages } : {}),
  };
}

/**
 * Make one read: `viaAggregator()` first, and `viaFallback()` only when that failed as absent. Answers
 * what the path that served it answered, and throws what the last path tried threw. `note` hears which
 * path served, or failed, each read: `{ resource, path, status, why, at }`, where `why` says why the
 * fallback was taken (and, when it failed too, why that did).
 *
 * @param {{
 *   resource: string,
 *   viaAggregator: () => Promise<unknown>, viaFallback: () => Promise<unknown>,
 *   note?: (read: { resource: string, path: 'ui-aggregator-api' | 'dev-api', status: number, why: string, at: string }) => void,
 *   now?: () => number,
 * }} options
 */
export async function uiAggReadOr({
  resource, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(),
}) {
  const at = () => new Date(now()).toISOString();
  let absent = '';

  try {
    const doc = await viaAggregator();

    note({
      resource, path: 'ui-aggregator-api', status: 200, why: '', at: at(),
    });

    return doc;
  } catch (e) {
    if (!uiAggAbsent(e)) {
      note({
        resource, path: 'ui-aggregator-api', status: Number(e?.status) || 0, why: String(e?.message || e), at: at(),
      });
      throw e;
    }
    absent = `ui-aggregator-api answered ${ e.status }: ${ String(e?.message || e) }`;
  }
  try {
    const doc = await viaFallback();

    note({
      resource, path: 'dev-api', status: 200, why: absent, at: at(),
    });

    return doc;
  } catch (e) {
    note({
      resource, path: 'dev-api', status: Number(e?.status) || 0, why: `${ absent }; then dev-api: ${ String(e?.message || e) }`, at: at(),
    });
    throw e;
  }
}
