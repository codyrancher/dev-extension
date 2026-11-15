// How the page makes a change through ui-aggregator-api while it is still being rolled out (step C2
// onwards): the aggregator first, and the path the change took before it only while the aggregator is
// not there to ask. A plain module with no imports, so the tests run it with fakes.
//
// "Not there" is exactly two answers. A 404 is the apiserver saying the group is not served (a cluster
// the aggregator was never installed on, or one whose APIService was removed), or an older aggregator
// pod in a roll that does not know the resource yet. A 503 is the apiserver saying the APIService is
// installed and not available (no Ready pod), or the aggregator saying it may not act as its callers
// yet (impersonate.mjs). Every other failure is an answer: a 403 is the person not having the right,
// which the old path would have routed around with dev-api's own account, so it is shown, not retried.

/** The statuses that mean ui-aggregator-api is not there to ask, and only those. */
export const UI_AGG_ABSENT = [404, 503];

/** Whether a failed call to ui-aggregator-api means it is not there, rather than that it said no. */
export function uiAggAbsent(error) {
  return UI_AGG_ABSENT.includes(Number(error?.status));
}

/**
 * Make one change: `viaAggregator()` first, and `viaFallback()` only when that failed as absent. Answers
 * which path made it, `ui-aggregator-api` or `dev-api`, and throws what the path that answered threw.
 * `note` hears each attempt's outcome: `{ action, name, path, status, why, at }`, where `path` is the
 * path that made (or refused) the change and `why` says why the fallback was taken.
 *
 * @param {{
 *   action: string, name: string,
 *   viaAggregator: () => Promise<unknown>, viaFallback: () => Promise<unknown>,
 *   note?: (write: { action: string, name: string, path: 'ui-aggregator-api' | 'dev-api', status: number, why: string, at: string }) => void,
 *   now?: () => number,
 * }} options
 * @returns {Promise<'ui-aggregator-api' | 'dev-api'>}
 */
export async function uiAggWriteOr({
  action, name, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(),
}) {
  const at = () => new Date(now()).toISOString();

  try {
    await viaAggregator();
  } catch (e) {
    const status = Number(e?.status) || 0;

    if (!uiAggAbsent(e)) {
      note({
        action, name, path: 'ui-aggregator-api', status, why: String(e?.message || e), at: at(),
      });
      throw e;
    }
    note({
      action, name, path: 'dev-api', status, why: `ui-aggregator-api answered ${ status }: ${ String(e?.message || e) }`, at: at(),
    });
    await viaFallback();

    return 'dev-api';
  }
  note({
    action, name, path: 'ui-aggregator-api', status: 200, why: '', at: at(),
  });

  return 'ui-aggregator-api';
}
