// How the page makes a change through ui-aggregator-api while it is still being rolled out (step C2
// onwards): the aggregator first, and the path the change took before it only while the aggregator is
// not there to ask. A plain module, importing only plain modules, so the tests run it with fakes.
//
// "Not there" is exactly two answers. A 404 is the apiserver saying the group is not served (a cluster
// the aggregator was never installed on, or one whose APIService was removed), or an older aggregator
// pod in a roll that does not know the resource yet. A 503 is the apiserver saying the APIService is
// installed and not available (no Ready pod), or the aggregator saying it may not act as its callers
// yet (impersonate.mjs). Every other failure is an answer: a 403 is the person not having the right,
// which the old path would have routed around with dev-api's own account, so it is shown, not retried.
//
// Since C4a, every write the page makes to dev-api goes the same way (`uiAggDevApiWriteOr`, which
// api.ts's devFetch calls for any write to dev-api's service proxy): to the aggregator's devapis/proxy,
// which forwards it to dev-api with the person, and by the service proxy only when it never reached
// dev-api. A 404 or a 503 that dev-api itself answered is marked so by the aggregator
// (UI_AGG_ANSWERED_BY) and is shown like any answer: dev-api has run the route, and sending it again by
// the other road could make the change twice.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_DEVAPIS, UI_AGG_PROXY, UI_AGG_ANSWERED_BY,
} from './ui-aggregator-api/names.mjs';
import { shapeOf } from './call-counter.mjs';

/** The statuses that mean ui-aggregator-api is not there to ask, and only those. */
export const UI_AGG_ABSENT = [404, 503];

/** Whether a failed call to ui-aggregator-api means it is not there, rather than that it said no. */
export function uiAggAbsent(error) {
  return UI_AGG_ABSENT.includes(Number(error?.status));
}

/** Whether a failed write through devapis/proxy never reached dev-api: absent, and not dev-api's own answer. */
export function uiAggDevApiAbsent(error) {
  return uiAggAbsent(error) && error?.[UI_AGG_ANSWERED_BY] !== 'dev-api';
}

/**
 * Try `viaAggregator()`, and `viaFallback()` only when that failed as `absent` says: `{ via, answer }`,
 * or what the path that answered threw. `note` hears each attempt's outcome as `{ action, name, path,
 * status, why, at }`, where `why` says why the fallback was taken.
 */
async function uiAggTry({
  action, name, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(), absent = uiAggAbsent,
}) {
  const at = () => new Date(now()).toISOString();
  let answer;

  try {
    answer = await viaAggregator();
  } catch (e) {
    const status = Number(e?.status) || 0;

    if (!absent(e)) {
      note({
        action, name, path: 'ui-aggregator-api', status, why: String(e?.message || e), at: at(),
      });
      throw e;
    }
    note({
      action, name, path: 'dev-api', status, why: `ui-aggregator-api answered ${ status }: ${ String(e?.message || e) }`, at: at(),
    });

    return { via: 'dev-api', answer: await viaFallback() };
  }
  note({
    action, name, path: 'ui-aggregator-api', status: 200, why: '', at: at(),
  });

  return { via: 'ui-aggregator-api', answer };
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
export async function uiAggWriteOr(options) {
  return (await uiAggTry(options)).via;
}

/** dev-api's service proxy on the local cluster, as the page addresses it: the route's first segment, the rest, the query. */
const UI_AGG_DEV_API_PROXY = /^\/k8s\/clusters\/local\/api\/v1\/namespaces\/dev-system\/services\/http:dev-api:8080\/proxy\/([a-z0-9][a-z0-9-]*)(\/[^?#]*)?(\?[^#]*)?$/;

/**
 * The same write through ui-aggregator-api, `/k8s/clusters/local/apis/<group>/<version>/namespaces/
 * dev-system/devapis/<first segment>/proxy<the rest><query>` (dev-api-writes.mjs), and dev-api's own
 * route; or null when `url` is not on dev-api's service proxy.
 */
export function uiAggDevApiUrl(url) {
  const match = UI_AGG_DEV_API_PROXY.exec(String(url || ''));

  if (!match) {
    return null;
  }
  const [, area, rest = '', query = ''] = match;

  return {
    url:   `/k8s/clusters/local/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_DEVAPIS }/${ area }/${ UI_AGG_PROXY }${ rest }${ query }`,
    route: `/${ area }${ rest }`,
  };
}

/**
 * Make one write to dev-api: through ui-aggregator-api, and by dev-api's service proxy only when it
 * never reached dev-api. Answers dev-api's answer, and throws what the path that answered threw. Each
 * attempt is noted as `{ action: '<METHOD> <route's shape>', name: <route>, path, status, why, at }`.
 *
 * @param {{
 *   method: string, route: string,
 *   viaAggregator: () => Promise<any>, viaFallback: () => Promise<any>,
 *   note?: (write: { action: string, name: string, path: 'ui-aggregator-api' | 'dev-api', status: number, why: string, at: string }) => void,
 *   now?: () => number,
 * }} options
 * @returns {Promise<any>}
 */
export async function uiAggDevApiWriteOr({
  method, route, viaAggregator, viaFallback, note = () => {}, now = () => Date.now(),
}) {
  return (await uiAggTry({
    action: `${ method } ${ shapeOf(route) }`, name: route, viaAggregator, viaFallback, note, now, absent: uiAggDevApiAbsent,
  })).answer;
}
